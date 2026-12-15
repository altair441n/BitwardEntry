'use strict';

const {
  validateServerConfig,
  validateEmail,
  validateApiKey,
  validateOpenableUrl
} = require('./security');
const {
  deriveMasterKey,
  decryptProtectedSymmetricKey,
  splitSymmetricKey,
  wrapAccountSecret,
  unwrapAccountSecret,
  wrapPinSession,
  unwrapPinSession
} = require('./crypto');
const api = require('./api');
const { generateTotp } = require('./totp');
const {
  decryptVaultPayload,
  toSummary,
  toDetail,
  getFieldValue,
  getPrimaryFieldKey,
  searchItems
} = require('./vault');

const PIN_MAX_ATTEMPTS = 5;
const MAX_RECENTS = 50;

function buildServerKey(serverConfig, email) {
  return `${serverConfig.serverType}|${serverConfig.apiBase}|${email}`;
}

function buildFaviconBaseUrl(serverConfig) {
  if (!serverConfig) return '';
  if (serverConfig.serverType === 'us' || serverConfig.serverType === 'eu') {
    return 'https://icons.bitwarden.net';
  }
  if (serverConfig.serverType === 'self' && serverConfig.webVault) {
    return `${serverConfig.webVault}/icons`;
  }
  return '';
}

function createSessionManager(deps = {}) {
  const storage = deps.storage;
  const apiClient = deps.api || api;
  const host = deps.host || {};
  const wrapIterations = deps.wrapIterations;
  const typeStepDelayMs = Number.isFinite(deps.typeStepDelayMs) ? deps.typeStepDelayMs : 110;

  // 高敏状态全部锁死在闭包内部，绝不直接暴露给前端
  let status = 'unconfigured'; // unconfigured | locked | unlocked
  let userSymKey = null;
  let lastProtectedKey = ''; // 记录当前会话对应的 profile.key，用于检测远端密钥轮换
  let apiCredentials = null; // { clientId, clientSecret } 仅解锁态存内存
  let tokenCache = null;     // { accessToken, expiresAt }
  let activeServer = null;
  let activeEmail = '';
  let items = [];
  let itemsById = new Map();
  let folders = [];
  let orgCount = 0;
  let lastSyncAt = 0;
  let fromCache = false;
  let lockTimer = null;
  let clipboardTimer = null;
  let lastSensitiveClipboard = null;
  let activeAbortController = null;
  let statusListeners = new Set();
  let memoryPinRecord = null; // 仅本机内存态 PIN 记录（重启即失效）
  let recents = typeof storage.readRecentsSync === 'function' ? storage.readRecentsSync() : {};

  function getActivePinRecord(account) {
    const expectedKey = account ? (() => {
      const srv = validateServerConfig(account);
      return srv.ok ? buildServerKey(srv.config, account.email) : '';
    })() : '';

    if (memoryPinRecord && (!expectedKey || memoryPinRecord.serverKey === expectedKey)) {
      return { record: memoryPinRecord, persisted: false };
    }
    if (typeof storage.readPinRecordSync === 'function') {
      const disk = storage.readPinRecordSync();
      if (disk && disk.wrapped && (!expectedKey || disk.serverKey === expectedKey)) {
        return { record: disk, persisted: true };
      }
    }
    return null;
  }

  function recordItemUsage(itemId) {
    if (!itemId) return;
    if (storage.getPrefs().showRecents === false) return;
    const prev = recents[itemId];
    recents[itemId] = {
      lastUsedAt: Date.now(),
      count: (prev && Number(prev.count) ? Number(prev.count) : 0) + 1
    };
    const entries = Object.entries(recents);
    if (entries.length > MAX_RECENTS) {
      entries.sort((a, b) => (b[1].lastUsedAt || 0) - (a[1].lastUsedAt || 0));
      recents = Object.fromEntries(entries.slice(0, MAX_RECENTS));
    }
    if (typeof storage.writeRecents === 'function') {
      storage.writeRecents(recents).catch(() => {});
    }
  }

  function refreshInitialStatus() {
    const account = storage.getAccountConfig();
    if (!account) {
      status = 'unconfigured';
    } else if (status === 'unconfigured') {
      status = 'locked';
    }
    return account;
  }

  function emitStatusChange(reason) {
    const snapshot = getStatusSummary();
    snapshot.reason = reason || '';
    for (const listener of statusListeners) {
      try {
        listener(snapshot);
      } catch (_) {}
    }
  }

  function clearLockTimer() {
    if (lockTimer) {
      clearTimeout(lockTimer);
      lockTimer = null;
    }
  }

  function resetAutoLockTimer() {
    clearLockTimer();
    if (status !== 'unlocked') return;
    const prefs = storage.getPrefs();
    if (!prefs.lockTimeoutMinutes || prefs.lockTimeoutMinutes <= 0) return;
    lockTimer = setTimeout(() => {
      lock('timeout');
    }, prefs.lockTimeoutMinutes * 60 * 1000);
    if (typeof lockTimer.unref === 'function') lockTimer.unref();
  }

  function clearSensitiveClipboardTimer() {
    if (clipboardTimer) {
      clearTimeout(clipboardTimer);
      clipboardTimer = null;
    }
    lastSensitiveClipboard = null;
  }

  function cancelActiveRequest() {
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }
  }

  function wipeBufferKey(symKey) {
    if (!symKey) return;
    if (Buffer.isBuffer(symKey.encKey)) symKey.encKey.fill(0);
    if (Buffer.isBuffer(symKey.macKey)) symKey.macKey.fill(0);
  }

  function lock(reason = 'manual') {
    cancelActiveRequest();
    clearLockTimer();
    wipeBufferKey(userSymKey);
    userSymKey = null;
    lastProtectedKey = '';
    apiCredentials = null;
    tokenCache = null;
    activeServer = null;
    activeEmail = '';
    items = [];
    itemsById = new Map();
    folders = [];
    orgCount = 0;
    fromCache = false;

    const account = storage.getAccountConfig();
    status = account ? 'locked' : 'unconfigured';
    emitStatusChange(reason);
    return getStatusSummary();
  }

  function applyDecryptedVault(syncData, symKey, meta = {}) {
    const parsed = decryptVaultPayload(syncData, symKey);
    items = parsed.items;
    itemsById = new Map(items.map((it) => [it.id, it]));
    folders = parsed.folders;
    orgCount = parsed.orgCount;
    lastSyncAt = meta.savedAt || Date.now();
    fromCache = Boolean(meta.fromCache);
  }

  function getStatusSummary() {
    const account = storage.getAccountConfig();
    const prefs = storage.getPrefs();
    if (!account && status !== 'unconfigured') {
      status = 'unconfigured';
    } else if (account && status === 'unconfigured') {
      status = 'locked';
    }

    let serverSummary = null;
    if (account) {
      const checked = validateServerConfig(account);
      if (checked.ok) {
        serverSummary = {
          serverType: checked.config.serverType,
          serverUrl: checked.config.serverUrl,
          webVault: checked.config.webVault,
          label: checked.config.label,
          allowInsecureLocalHttp: checked.config.allowInsecureLocalHttp
        };
      }
    }

    const activePin = getActivePinRecord(account);
    const faviconBaseUrl = prefs.showFavicons && serverSummary
      ? buildFaviconBaseUrl(serverSummary)
      : '';

    return {
      status,
      hasCloudSyncDb: storage.hasCloudSyncDb(),
      faviconBaseUrl,
      pin: activePin
        ? {
            enabled: true,
            persist: activePin.persisted,
            failedAttempts: Number(activePin.record.failedAttempts || 0),
            maxAttempts: PIN_MAX_ATTEMPTS,
            remainingAttempts: Math.max(0, PIN_MAX_ATTEMPTS - Number(activePin.record.failedAttempts || 0))
          }
        : {
            enabled: false,
            persist: false,
            failedAttempts: 0,
            maxAttempts: PIN_MAX_ATTEMPTS,
            remainingAttempts: PIN_MAX_ATTEMPTS
          },
      account: account
        ? {
            email: account.email,
            server: serverSummary,
            kdf: account.kdf || null,
            updatedAt: account.updatedAt || 0
          }
        : null,
      prefs,
      stats: status === 'unlocked'
        ? {
            total: items.length,
            login: items.filter((i) => i.type === 1).length,
            card: items.filter((i) => i.type === 3).length,
            note: items.filter((i) => i.type === 2).length,
            identity: items.filter((i) => i.type === 4).length,
            ssh: items.filter((i) => i.type === 5).length,
            favorite: items.filter((i) => i.favorite).length,
            orgCount
          }
        : null,
      folders: status === 'unlocked' ? folders : [],
      lastSyncAt,
      fromCache
    };
  }

  async function fetchFreshSyncData(serverConfig, creds, signal) {
    const deviceIdentifier = await storage.getOrCreateDeviceId();
    const acquireToken = async () => {
      tokenCache = await apiClient.loginWithApiKey(
        serverConfig,
        {
          clientId: creds.clientId,
          clientSecret: creds.clientSecret,
          deviceIdentifier
        },
        { signal }
      );
      return tokenCache.accessToken;
    };

    const hadCachedToken = Boolean(tokenCache && Date.now() < tokenCache.expiresAt);
    const token = hadCachedToken ? tokenCache.accessToken : await acquireToken();

    try {
      return await apiClient.syncVault(serverConfig, token, { signal });
    } catch (err) {
      // 缓存的 access_token 若被服务端提前吊销（401），自动清缓存重签一次
      if (hadCachedToken && err && err.status === 401) {
        tokenCache = null;
        const refreshed = await acquireToken();
        return apiClient.syncVault(serverConfig, refreshed, { signal });
      }
      throw err;
    }
  }

  async function configureAndUnlock(input = {}) {
    const serverCheck = validateServerConfig(input);
    if (!serverCheck.ok) throw new Error(serverCheck.message);
    const emailCheck = validateEmail(input.email);
    if (!emailCheck.ok) throw new Error(emailCheck.message);
    const keyCheck = validateApiKey(input.clientId, input.clientSecret);
    if (!keyCheck.ok) throw new Error(keyCheck.message);

    const masterPassword = String(input.masterPassword || '');
    if (!masterPassword) throw new Error('请输入主密码');

    cancelActiveRequest();
    const controller = new AbortController();
    activeAbortController = controller;

    let masterKey = null;
    try {
      const serverConfig = serverCheck.config;
      const email = emailCheck.email;
      const creds = {
        clientId: keyCheck.clientId,
        clientSecret: keyCheck.clientSecret
      };

      const kdf = await apiClient.prelogin(serverConfig, email, { signal: controller.signal });
      masterKey = await deriveMasterKey(masterPassword, email, kdf);

      tokenCache = null;
      const syncData = await fetchFreshSyncData(serverConfig, creds, controller.signal);

      const protectedKey = syncData?.profile?.key || syncData?.Profile?.Key;
      const symKey = decryptProtectedSymmetricKey(protectedKey, masterKey);
      masterKey.fill(0);
      masterKey = null;

      // 先验证整库可解，再加密持久化同步配置
      applyDecryptedVault(syncData, symKey, { savedAt: Date.now(), fromCache: false });

      const encryptedApiKey = await wrapAccountSecret(
        creds,
        masterPassword,
        wrapIterations ? { iterations: wrapIterations } : {}
      );

      const prevAccount = storage.getAccountConfig();
      const prevServerCheck = prevAccount ? validateServerConfig(prevAccount) : null;
      const prevServerKey = prevAccount && prevServerCheck && prevServerCheck.ok
        ? buildServerKey(prevServerCheck.config, prevAccount.email)
        : '';
      const nextServerKey = buildServerKey(serverConfig, email);

      storage.saveAccountConfig({
        version: 1,
        serverType: serverConfig.serverType,
        serverUrl: serverConfig.serverUrl,
        allowInsecureLocalHttp: serverConfig.allowInsecureLocalHttp,
        email,
        kdf,
        encryptedApiKey,
        updatedAt: Date.now()
      });

      await storage.writeVaultCache({
        version: 1,
        serverKey: nextServerKey,
        savedAt: Date.now(),
        syncData
      });

      // 切换或重新配置账号时清除旧的本机 PIN；若换了不同账号，同时清空旧账号常用记录
      memoryPinRecord = null;
      if (typeof storage.clearPinRecord === 'function') {
        await storage.clearPinRecord();
      }
      if (prevServerKey && prevServerKey !== nextServerKey) {
        recents = {};
        if (typeof storage.clearRecents === 'function') {
          await storage.clearRecents();
        }
      }

      wipeBufferKey(userSymKey);
      userSymKey = symKey;
      lastProtectedKey = String(protectedKey || '');
      apiCredentials = creds;
      activeServer = serverConfig;
      activeEmail = email;
      status = 'unlocked';
      resetAutoLockTimer();
      emitStatusChange('configured');

      return getStatusSummary();
    } finally {
      if (masterKey) masterKey.fill(0);
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
    }
  }

  async function unlock(masterPassword) {
    const account = storage.getAccountConfig();
    if (!account) {
      throw new Error('尚未配置 Bitwarden 账号');
    }
    const serverCheck = validateServerConfig(account);
    if (!serverCheck.ok) {
      throw new Error(`已保存的服务器配置无效：${serverCheck.message}`);
    }
    const pwd = String(masterPassword || '');
    if (!pwd) throw new Error('请输入主密码');

    cancelActiveRequest();
    const controller = new AbortController();
    activeAbortController = controller;

    let masterKey = null;
    try {
      const creds = await unwrapAccountSecret(account.encryptedApiKey, pwd);
      const serverConfig = serverCheck.config;
      const email = account.email;
      const kdf = account.kdf || await apiClient.prelogin(serverConfig, email, { signal: controller.signal });

      masterKey = await deriveMasterKey(pwd, email, kdf);

      const expectedServerKey = buildServerKey(serverConfig, email);
      const cached = await storage.readVaultCache();

      let syncData = null;
      let usedCache = false;
      let savedAt = Date.now();

      if (cached && cached.serverKey === expectedServerKey && cached.syncData) {
        syncData = cached.syncData;
        usedCache = true;
        savedAt = cached.savedAt || Date.now();
      } else {
        tokenCache = null;
        syncData = await fetchFreshSyncData(serverConfig, creds, controller.signal);
        savedAt = Date.now();
        await storage.writeVaultCache({
          version: 1,
          serverKey: expectedServerKey,
          savedAt,
          syncData
        });
      }

      const protectedKey = syncData?.profile?.key || syncData?.Profile?.Key;
      const symKey = decryptProtectedSymmetricKey(protectedKey, masterKey);
      masterKey.fill(0);
      masterKey = null;

      applyDecryptedVault(syncData, symKey, { savedAt, fromCache: usedCache });

      // 使用主密码成功解锁后，若本机 PIN 曾有失败计数，顺手清零
      const activePin = getActivePinRecord(account);
      if (activePin && activePin.record.failedAttempts) {
        activePin.record.failedAttempts = 0;
        if (activePin.persisted && typeof storage.writePinRecord === 'function') {
          await storage.writePinRecord(activePin.record);
        }
      }

      wipeBufferKey(userSymKey);
      userSymKey = symKey;
      lastProtectedKey = String(protectedKey || '');
      apiCredentials = creds;
      activeServer = serverConfig;
      activeEmail = email;
      status = 'unlocked';
      resetAutoLockTimer();
      emitStatusChange('unlocked');

      return {
        ...getStatusSummary(),
        shouldBackgroundSync: usedCache
      };
    } finally {
      if (masterKey) masterKey.fill(0);
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
    }
  }

  async function syncNow() {
    if (status !== 'unlocked' || !userSymKey || !apiCredentials || !activeServer) {
      throw new Error('请先解锁密码库');
    }

    cancelActiveRequest();
    const controller = new AbortController();
    activeAbortController = controller;

    try {
      const syncData = await fetchFreshSyncData(activeServer, apiCredentials, controller.signal);
      const incomingProtectedKey = String(syncData?.profile?.key || syncData?.Profile?.Key || '');
      if (lastProtectedKey && incomingProtectedKey && incomingProtectedKey !== lastProtectedKey) {
        await disablePin();
        lock('key-rotated');
        throw new Error('检测到账户加密密钥已变更（可能修改过主密码或轮换密钥），已自动锁定，请使用最新主密码重新配置');
      }

      const savedAt = Date.now();
      applyDecryptedVault(syncData, userSymKey, { savedAt, fromCache: false });
      await storage.writeVaultCache({
        version: 1,
        serverKey: buildServerKey(activeServer, activeEmail),
        savedAt,
        syncData
      });

      resetAutoLockTimer();
      emitStatusChange('synced');
      return getStatusSummary();
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
    }
  }

  async function enablePin(pin, options = {}) {
    if (status !== 'unlocked' || !userSymKey || !apiCredentials || !activeServer) {
      throw new Error('请先解锁密码库后再设置本机 PIN 码');
    }
    const account = storage.getAccountConfig();
    if (!account || !account.encryptedApiKey) {
      throw new Error('未找到账号配置');
    }

    // 启用或修改本机 PIN 前必须复核主密码，防止他人在未锁屏时悄悄植入 PIN
    const masterPassword = String(options.masterPassword || '');
    if (!masterPassword) {
      throw new Error('请先输入主密码以验证身份');
    }
    await unwrapAccountSecret(account.encryptedApiKey, masterPassword);

    const cleanPin = String(pin || '').trim();
    if (cleanPin.length < 4 || cleanPin.length > 32) {
      throw new Error('PIN 码长度需在 4 到 32 位之间');
    }

    const persist = Boolean(options.persist);
    const serverKey = buildServerKey(activeServer, activeEmail);
    const rawKeyBuf = userSymKey.macKey
      ? Buffer.concat([userSymKey.encKey, userSymKey.macKey])
      : Buffer.from(userSymKey.encKey);

    const wrapped = await wrapPinSession(
      {
        symKeyB64: rawKeyBuf.toString('base64'),
        creds: apiCredentials
      },
      cleanPin,
      wrapIterations ? { iterations: wrapIterations } : {}
    );
    rawKeyBuf.fill(0);

    const record = {
      version: 1,
      serverKey,
      failedAttempts: 0,
      createdAt: Date.now(),
      wrapped
    };

    if (persist) {
      memoryPinRecord = null;
      if (typeof storage.writePinRecord === 'function') {
        await storage.writePinRecord(record);
      }
    } else {
      memoryPinRecord = record;
      if (typeof storage.clearPinRecord === 'function') {
        await storage.clearPinRecord();
      }
    }

    emitStatusChange('pin-updated');
    return getStatusSummary();
  }

  async function disablePin() {
    memoryPinRecord = null;
    if (typeof storage.clearPinRecord === 'function') {
      await storage.clearPinRecord();
    }
    emitStatusChange('pin-updated');
    return getStatusSummary();
  }

  async function unlockWithPin(pin) {
    const account = storage.getAccountConfig();
    if (!account) {
      throw new Error('尚未配置 Bitwarden 账号');
    }
    const serverCheck = validateServerConfig(account);
    if (!serverCheck.ok) {
      throw new Error(`已保存的服务器配置无效：${serverCheck.message}`);
    }

    const activePin = getActivePinRecord(account);
    if (!activePin) {
      throw new Error('当前未启用本机 PIN 码，请使用主密码解锁');
    }

    const cleanPin = String(pin || '').trim();
    if (!cleanPin) {
      throw new Error('请输入本机 PIN 码');
    }

    let payload;
    try {
      payload = await unwrapPinSession(activePin.record.wrapped, cleanPin);
    } catch (_) {
      const nextFailed = Number(activePin.record.failedAttempts || 0) + 1;
      if (nextFailed >= PIN_MAX_ATTEMPTS) {
        await disablePin();
        throw new Error(`PIN 码连续输错 ${PIN_MAX_ATTEMPTS} 次，已自动清除本机 PIN，请改用主密码解锁`);
      }
      activePin.record.failedAttempts = nextFailed;
      if (activePin.persisted && typeof storage.writePinRecord === 'function') {
        await storage.writePinRecord(activePin.record);
      }
      emitStatusChange('pin-failed');
      throw new Error(`PIN 码不正确（还剩 ${PIN_MAX_ATTEMPTS - nextFailed} 次尝试机会）`);
    }

    // 解密成功，重置失败计数
    if (activePin.record.failedAttempts) {
      activePin.record.failedAttempts = 0;
      if (activePin.persisted && typeof storage.writePinRecord === 'function') {
        await storage.writePinRecord(activePin.record);
      }
    }

    cancelActiveRequest();
    const controller = new AbortController();
    activeAbortController = controller;

    try {
      const serverConfig = serverCheck.config;
      const email = account.email;
      const symKey = splitSymmetricKey(Buffer.from(String(payload.symKeyB64 || ''), 'base64'));
      const creds = payload.creds;
      const expectedServerKey = buildServerKey(serverConfig, email);
      const cached = await storage.readVaultCache();

      let syncData = null;
      let usedCache = false;
      let savedAt = Date.now();

      if (cached && cached.serverKey === expectedServerKey && cached.syncData) {
        syncData = cached.syncData;
        usedCache = true;
        savedAt = cached.savedAt || Date.now();
      } else {
        tokenCache = null;
        syncData = await fetchFreshSyncData(serverConfig, creds, controller.signal);
        savedAt = Date.now();
        await storage.writeVaultCache({
          version: 1,
          serverKey: expectedServerKey,
          savedAt,
          syncData
        });
      }

      applyDecryptedVault(syncData, symKey, { savedAt, fromCache: usedCache });

      wipeBufferKey(userSymKey);
      userSymKey = symKey;
      lastProtectedKey = String(syncData?.profile?.key || syncData?.Profile?.Key || '');
      apiCredentials = creds;
      activeServer = serverConfig;
      activeEmail = email;
      status = 'unlocked';
      resetAutoLockTimer();
      emitStatusChange('unlocked');

      return {
        ...getStatusSummary(),
        shouldBackgroundSync: usedCache
      };
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
    }
  }

  /**
   * 智能解锁：启用了本机 PIN 时，用户直接输入 PIN 或完整主密码均可解锁；
   * 仅当两者都校验失败时才累计 PIN 错误次数（连续 5 次自动清除本机 PIN）。
   */
  async function unlockAuto(secret) {
    const account = storage.getAccountConfig();
    if (!account) {
      throw new Error('尚未配置 Bitwarden 账号');
    }
    const raw = String(secret || '');
    if (!raw) {
      throw new Error(getActivePinRecord(account) ? '请输入本机 PIN 码或主密码' : '请输入主密码');
    }

    const activePin = getActivePinRecord(account);
    if (!activePin) {
      return unlock(raw);
    }

    // 1. 先静默尝试本机 PIN（不在此处扣减失败次数）
    let pinMatched = false;
    try {
      await unwrapPinSession(activePin.record.wrapped, raw.trim());
      pinMatched = true;
    } catch (_) {
      pinMatched = false;
    }
    if (pinMatched) {
      return unlockWithPin(raw.trim());
    }

    // 2. 再尝试完整主密码（若匹配则直接解锁并清零 PIN 失败计数）
    let masterMatched = false;
    try {
      await unwrapAccountSecret(account.encryptedApiKey, raw);
      masterMatched = true;
    } catch (_) {
      masterMatched = false;
    }
    if (masterMatched) {
      return unlock(raw);
    }

    // 3. 两者均失败：计入 PIN 错误次数并在第 5 次自动销毁本机 PIN
    const nextFailed = Number(activePin.record.failedAttempts || 0) + 1;
    if (nextFailed >= PIN_MAX_ATTEMPTS) {
      await disablePin();
      throw new Error(`验证连续失败 ${PIN_MAX_ATTEMPTS} 次，已自动清除本机 PIN，请使用主密码解锁`);
    }
    activePin.record.failedAttempts = nextFailed;
    if (activePin.persisted && typeof storage.writePinRecord === 'function') {
      await storage.writePinRecord(activePin.record);
    }
    emitStatusChange('pin-failed');
    throw new Error(`PIN 码或主密码不正确（PIN 还剩 ${PIN_MAX_ATTEMPTS - nextFailed} 次尝试机会）`);
  }

  function queryItems(options = {}) {
    if (status !== 'unlocked') return [];
    resetAutoLockTimer();
    const showRecents = storage.getPrefs().showRecents !== false;
    const activeRecents = showRecents ? recents : {};
    return searchItems(items, { ...options, recents: activeRecents }).map((item) =>
      toSummary(item, activeRecents[item.id])
    );
  }

  function getItemDetail(itemId) {
    if (status !== 'unlocked') return null;
    resetAutoLockTimer();
    const item = itemsById.get(String(itemId || ''));
    return item ? toDetail(item) : null;
  }

  function revealItemField(itemId, fieldKey) {
    if (status !== 'unlocked') throw new Error('密码库已锁定');
    resetAutoLockTimer();
    const item = itemsById.get(String(itemId || ''));
    if (!item) throw new Error('条目不存在');
    const resolved = getFieldValue(item, fieldKey);
    if (!resolved) throw new Error('该字段为空');
    return {
      label: resolved.label,
      value: resolved.displayValue || resolved.value
    };
  }

  function getItemTotp(itemId, nowMs = Date.now()) {
    if (status !== 'unlocked') return null;
    const item = itemsById.get(String(itemId || ''));
    if (!item || !item.login || !item.login.totp) return null;
    try {
      return generateTotp(item.login.totp, nowMs);
    } catch (_) {
      return null;
    }
  }

  function scheduleClipboardClear(copiedText) {
    clearSensitiveClipboardTimer();
    const prefs = storage.getPrefs();
    if (!prefs.clipboardClearSeconds || prefs.clipboardClearSeconds <= 0) return;

    lastSensitiveClipboard = copiedText;
    clipboardTimer = setTimeout(() => {
      try {
        const current = typeof host.readClipboard === 'function' ? host.readClipboard() : null;
        if (current === null || current === lastSensitiveClipboard) {
          if (typeof host.copyText === 'function') {
            host.copyText('');
          }
        }
      } catch (_) {}
      lastSensitiveClipboard = null;
      clipboardTimer = null;
    }, prefs.clipboardClearSeconds * 1000);
    if (typeof clipboardTimer.unref === 'function') clipboardTimer.unref();
  }

  function copyItemField(itemId, fieldKey, options = {}) {
    if (status !== 'unlocked') throw new Error('密码库已锁定');
    resetAutoLockTimer();
    const item = itemsById.get(String(itemId || ''));
    if (!item) throw new Error('条目不存在');

    let resolved;
    if (fieldKey === 'totp') {
      const totp = getItemTotp(itemId);
      if (!totp || !totp.code) throw new Error('该条目未配置 TOTP');
      resolved = { value: totp.code, sensitive: true, label: 'TOTP' };
    } else if (fieldKey === 'primary') {
      const primaryKey = getPrimaryFieldKey(item);
      if (!primaryKey) throw new Error('该条目无可复制字段');
      resolved = getFieldValue(item, primaryKey);
    } else {
      resolved = getFieldValue(item, fieldKey);
    }

    if (!resolved || !resolved.value) {
      throw new Error('该字段为空');
    }

    if (typeof host.copyText === 'function') {
      host.copyText(resolved.value);
    }
    if (resolved.sensitive) {
      scheduleClipboardClear(resolved.value);
    }
    recordItemUsage(item.id);

    const prefs = storage.getPrefs();
    const shouldHide = options.hideWindow !== undefined ? Boolean(options.hideWindow) : prefs.hideAfterCopy;
    if (shouldHide && typeof host.hideMainWindow === 'function') {
      host.hideMainWindow();
    }

    return {
      ok: true,
      label: resolved.label,
      sensitive: resolved.sensitive,
      clearAfterSeconds: resolved.sensitive ? prefs.clipboardClearSeconds : 0
    };
  }

  function typeItemField(itemId, fieldKey = 'primary') {
    if (status !== 'unlocked') throw new Error('密码库已锁定');
    resetAutoLockTimer();
    const item = itemsById.get(String(itemId || ''));
    if (!item) throw new Error('条目不存在');

    let resolved;
    if (fieldKey === 'totp') {
      const totp = getItemTotp(itemId);
      if (!totp || !totp.code) throw new Error('该条目未配置 TOTP');
      resolved = { value: totp.code, label: 'TOTP' };
    } else {
      const targetKey = fieldKey === 'primary' ? getPrimaryFieldKey(item) : fieldKey;
      resolved = getFieldValue(item, targetKey);
    }

    if (!resolved || !resolved.value) {
      throw new Error('该字段为空');
    }
    if (typeof host.hideMainWindowTypeString !== 'function') {
      throw new Error('当前环境不支持直接输入');
    }
    host.hideMainWindowTypeString(resolved.value);
    recordItemUsage(item.id);
    return { ok: true, label: resolved.label };
  }

  async function typeLoginCredentials(itemId) {
    if (status !== 'unlocked') throw new Error('密码库已锁定');
    resetAutoLockTimer();
    const item = itemsById.get(String(itemId || ''));
    if (!item) throw new Error('条目不存在');
    if (item.type !== 1 || !item.login || !item.login.username || !item.login.password) {
      throw new Error('该条目缺少用户名或密码');
    }
    if (
      typeof host.hideMainWindowTypeString !== 'function' ||
      typeof host.simulateKeyboardTap !== 'function'
    ) {
      throw new Error('当前环境不支持填充');
    }

    const username = item.login.username;
    const password = item.login.password;
    recordItemUsage(item.id);

    const waitStep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    host.hideMainWindowTypeString(username);
    if (typeStepDelayMs > 0) await waitStep(typeStepDelayMs);
    host.simulateKeyboardTap('tab');
    if (typeStepDelayMs > 0) await waitStep(typeStepDelayMs);
    host.hideMainWindowTypeString(password);
    return { ok: true };
  }

  function openItemUrl(itemId, uriIndex = 0) {
    if (status !== 'unlocked') throw new Error('密码库已锁定');
    resetAutoLockTimer();
    const item = itemsById.get(String(itemId || ''));
    if (!item || !item.login || !item.login.uris || !item.login.uris[uriIndex]) {
      throw new Error('该条目未配置有效网址');
    }
    const checked = validateOpenableUrl(item.login.uris[uriIndex]);
    if (!checked.ok) {
      throw new Error(checked.message);
    }
    if (typeof host.openExternal === 'function') {
      host.openExternal(checked.url);
    }
    recordItemUsage(item.id);
    return { ok: true, url: checked.url };
  }

  function openWebVault(serverInput) {
    const target = serverInput || storage.getAccountConfig() || { serverType: 'us' };
    const checked = validateServerConfig(target);
    if (!checked.ok) throw new Error(checked.message);
    const urlCheck = validateOpenableUrl(checked.config.webVault);
    if (!urlCheck.ok) throw new Error(urlCheck.message);
    if (typeof host.openExternal === 'function') {
      host.openExternal(urlCheck.url);
    }
    return { ok: true, url: urlCheck.url };
  }

  function savePrefs(prefs) {
    const clean = storage.savePrefs(prefs);
    resetAutoLockTimer();
    emitStatusChange('prefs');
    return clean;
  }

  async function clearCacheOnly() {
    await storage.clearVaultCache();
    fromCache = false;
    return { ok: true };
  }

  async function clearRecentsOnly() {
    recents = {};
    if (typeof storage.clearRecents === 'function') {
      await storage.clearRecents();
    }
    emitStatusChange('recents-cleared');
    return { ok: true };
  }

  async function resetAccount() {
    lock('reset');
    memoryPinRecord = null;
    recents = {};
    storage.clearAccountConfig();
    await storage.clearVaultCache();
    if (typeof storage.clearPinRecord === 'function') {
      await storage.clearPinRecord();
    }
    if (typeof storage.clearRecents === 'function') {
      await storage.clearRecents();
    }
    status = 'unconfigured';
    emitStatusChange('reset');
    return getStatusSummary();
  }

  function handlePluginHide(isKill) {
    if (isKill) {
      cancelActiveRequest();
      memoryPinRecord = null;
      lock('kill');
      return;
    }
    const prefs = storage.getPrefs();
    if (prefs.lockOnHide && status === 'unlocked') {
      lock('hide');
    }
  }

  function onStatusChange(listener) {
    if (typeof listener !== 'function') return () => {};
    statusListeners.add(listener);
    return () => statusListeners.delete(listener);
  }

  refreshInitialStatus();

  return {
    getStatusSummary,
    configureAndUnlock,
    unlock,
    unlockAuto,
    enablePin,
    disablePin,
    unlockWithPin,
    syncNow,
    lock,
    queryItems,
    getItemDetail,
    revealItemField,
    getItemTotp,
    copyItemField,
    typeItemField,
    typeLoginCredentials,
    openItemUrl,
    openWebVault,
    savePrefs,
    clearCacheOnly,
    clearRecentsOnly,
    resetAccount,
    cancelActiveRequest,
    handlePluginHide,
    onStatusChange
  };
}

module.exports = {
  createSessionManager
};
