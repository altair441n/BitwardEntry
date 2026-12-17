'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const {
  KDF_TYPE_PBKDF2,
  deriveMasterKey,
  stretchMasterKey,
  splitSymmetricKey,
  encryptSymmetricType2
} = require('../src/core/crypto');
const { createStorage, sanitizeShortcuts, DEFAULT_SHORTCUTS } = require('../src/core/storage');
const { createSessionManager } = require('../src/core/session');
const {
  shouldBypassProxy,
  getEnvProxyForUrl,
  loginWithApiKey,
  syncVault,
  BITWARDEN_CLIENT_VERSION
} = require('../src/core/api');

describe('session lifecycle, proxy helpers and preload boundary', () => {
  it('completes configure -> cloud encrypted sync -> lock -> cache unlock -> copy -> reset', async () => {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bwe-test-'));
    try {
      const email = 'alice@example.com';
      const masterPass = 'StrongMaster#2026';
      const kdf = { kdf: KDF_TYPE_PBKDF2, kdfIterations: 10000 };
      const masterKey = await deriveMasterKey(masterPass, email, kdf);
      const userSymRaw = crypto.randomBytes(64);
      const userSymKey = splitSymmetricKey(userSymRaw);
      const protectedKey = encryptSymmetricType2(userSymRaw, stretchMasterKey(masterKey));

      const syncPayload = {
        profile: { key: protectedKey },
        folders: [],
        ciphers: [
          {
            id: 'c1',
            type: 1,
            name: encryptSymmetricType2('Example Site', userSymKey),
            login: {
              username: encryptSymmetricType2('alice', userSymKey),
              password: encryptSymmetricType2('s3cr3t!', userSymKey),
              uris: [{ uri: encryptSymmetricType2('https://example.com', userSymKey) }]
            },
            fields: []
          }
        ]
      };

      let syncCallCount = 0;
      const mockApi = {
        async prelogin() {
          return kdf;
        },
        async loginWithApiKey(_server, creds) {
          assert.equal(creds.clientId, 'user.alice');
          assert.equal(creds.clientSecret, 'sec_123');
          return { accessToken: 'tok_abc', expiresAt: Date.now() + 3600_000 };
        },
        async syncVault() {
          syncCallCount += 1;
          return syncPayload;
        }
      };

      let clipboardValue = '';
      let openedUrl = '';
      const storage = createStorage({ localDir: tempDir });
      const session = createSessionManager({
        storage,
        api: mockApi,
        wrapIterations: 2000,
        host: {
          copyText(t) { clipboardValue = t; },
          readClipboard() { return clipboardValue; },
          openExternal(u) { openedUrl = u; },
          hideMainWindow() {}
        }
      });

      assert.equal(session.getStatusSummary().status, 'unconfigured');

      const summary = await session.configureAndUnlock({
        serverType: 'us',
        email,
        clientId: 'user.alice',
        clientSecret: 'sec_123',
        masterPassword: masterPass
      });
      assert.equal(summary.status, 'unlocked');
      assert.equal(summary.stats.total, 1);
      assert.equal(syncCallCount, 1);

      // 验证存储中不包含明文 API Secret
      const savedAccount = storage.getAccountConfig();
      assert.equal(JSON.stringify(savedAccount).includes('sec_123'), false);
      assert.equal(JSON.stringify(savedAccount).includes(masterPass), false);

      // 复制密码 & 打开网址
      const copyRes = session.copyItemField('c1', 'primary');
      assert.equal(copyRes.ok, true);
      assert.equal(clipboardValue, 's3cr3t!');
      assert.equal(session.queryItems({})[0].lastUsedAt > 0, true);

      // 支持在设置里单独清除本机常用记录
      await session.clearRecentsOnly();
      assert.equal(session.queryItems({})[0].lastUsedAt, 0);

      session.openItemUrl('c1', 0);
      assert.equal(openedUrl, 'https://example.com/');

      // 锁定后立即清空内存态
      const locked = session.lock('manual');
      assert.equal(locked.status, 'locked');
      assert.deepEqual(session.queryItems({}), []);

      // 从本地密文缓存秒解（不额外触发网络 sync）
      const unlocked = await session.unlock(masterPass);
      assert.equal(unlocked.status, 'unlocked');
      assert.equal(unlocked.shouldBackgroundSync, true);
      assert.equal(syncCallCount, 1);

      // 后台强制同步
      await session.syncNow();
      assert.equal(syncCallCount, 2);

      // 清除账号配置
      const afterReset = await session.resetAccount();
      assert.equal(afterReset.status, 'unconfigured');
      assert.equal(storage.getAccountConfig(), null);
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
    }
  });

  it('supports local PIN unlock and wipes PIN after 5 consecutive failed attempts', async () => {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bwe-pin-test-'));
    try {
      const email = 'pin@example.com';
      const masterPass = 'MasterPin#2026';
      const kdf = { kdf: KDF_TYPE_PBKDF2, kdfIterations: 10000 };
      const masterKey = await deriveMasterKey(masterPass, email, kdf);
      const userSymRaw = crypto.randomBytes(64);
      const userSymKey = splitSymmetricKey(userSymRaw);
      const protectedKey = encryptSymmetricType2(userSymRaw, stretchMasterKey(masterKey));

      const syncPayload = {
        profile: { key: protectedKey },
        folders: [],
        ciphers: [
          {
            id: 'c1',
            type: 1,
            name: encryptSymmetricType2('GitHub', userSymKey),
            login: {
              username: encryptSymmetricType2('pinuser', userSymKey),
              password: encryptSymmetricType2('pass123', userSymKey),
              uris: [{ uri: encryptSymmetricType2('https://github.com', userSymKey) }]
            },
            fields: []
          }
        ]
      };

      const mockApi = {
        async prelogin() { return kdf; },
        async loginWithApiKey() { return { accessToken: 'tok', expiresAt: Date.now() + 3600_000 }; },
        async syncVault() { return syncPayload; }
      };

      const storage = createStorage({ localDir: tempDir });
      const session = createSessionManager({
        storage,
        api: mockApi,
        wrapIterations: 2000,
        host: { copyText() {}, hideMainWindow() {} }
      });

      await session.configureAndUnlock({
        serverType: 'us',
        email,
        clientId: 'user.pin',
        clientSecret: 'sec_pin',
        masterPassword: masterPass
      });

      // 启用本机持久化 PIN 前必须校验主密码
      await assert.rejects(
        () => session.enablePin('2468', { persist: true, masterPassword: 'WrongPassword' }),
        /主密码不正确/
      );
      const withPin = await session.enablePin('2468', { persist: true, masterPassword: masterPass });
      assert.equal(withPin.pin.enabled, true);
      assert.equal(withPin.pin.persist, true);
      assert.equal(withPin.faviconBaseUrl, 'https://icons.bitwarden.net');
      // 确认 PIN 绝未存入云同步账户文档
      assert.equal(JSON.stringify(storage.getAccountConfig()).includes('2468'), false);

      // 锁定后用 unlockAuto 输 PIN 可直接秒解
      session.lock('manual');
      const unlockedByPin = await session.unlockAuto('2468');
      assert.equal(unlockedByPin.status, 'unlocked');
      assert.equal(unlockedByPin.shouldBackgroundSync, true);

      // 锁定后输错 2 次再直接用 unlockAuto 输主密码解锁，无需切换模式，且自动清零失败计数
      session.lock('manual');
      await assert.rejects(() => session.unlockAuto('0000'), /还剩 4 次/);
      await assert.rejects(() => session.unlockAuto('0000'), /还剩 3 次/);
      const unlockedByMaster = await session.unlockAuto(masterPass);
      assert.equal(unlockedByMaster.status, 'unlocked');
      assert.equal(session.getStatusSummary().pin.failedAttempts, 0);

      // 锁定后连续输错 5 次，自动销毁本机 PIN
      session.lock('manual');
      for (let i = 1; i <= 4; i += 1) {
        await assert.rejects(() => session.unlockAuto('0000'), /还剩/);
      }
      await assert.rejects(() => session.unlockAuto('0000'), /已自动清除本机 PIN/);
      assert.equal(session.getStatusSummary().pin.enabled, false);
      assert.equal(storage.readPinRecordSync(), null);
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
    }
  });

  it('auto-reauths once on 401 token expiry and locks if remote profile.key rotated', async () => {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bwe-reauth-test-'));
    try {
      const email = 'rot@example.com';
      const masterPass = 'MasterRot#2026';
      const kdf = { kdf: KDF_TYPE_PBKDF2, kdfIterations: 10000 };
      const masterKey = await deriveMasterKey(masterPass, email, kdf);
      const userSymRaw = crypto.randomBytes(64);
      const protectedKey1 = encryptSymmetricType2(userSymRaw, stretchMasterKey(masterKey));
      const protectedKey2 = encryptSymmetricType2(crypto.randomBytes(64), stretchMasterKey(masterKey));

      let loginCount = 0;
      let syncAttempt = 0;
      let rotated = false;

      const mockApi = {
        async prelogin() { return kdf; },
        async loginWithApiKey() {
          loginCount += 1;
          return { accessToken: `tok_${loginCount}`, expiresAt: Date.now() + 3600_000 };
        },
        async syncVault(_srv, token) {
          syncAttempt += 1;
          if (syncAttempt === 2 && token === 'tok_1') {
            const err = new Error('401');
            err.status = 401;
            throw err;
          }
          return {
            profile: { key: rotated ? protectedKey2 : protectedKey1 },
            folders: [],
            ciphers: []
          };
        }
      };

      const storage = createStorage({ localDir: tempDir });
      const session = createSessionManager({
        storage,
        api: mockApi,
        wrapIterations: 2000,
        host: { copyText() {}, hideMainWindow() {} }
      });

      await session.configureAndUnlock({
        serverType: 'us',
        email,
        clientId: 'user.rot',
        clientSecret: 'sec_rot',
        masterPassword: masterPass
      });
      assert.equal(loginCount, 1);

      // 第二次同步遇到 401 应自动重签 token 并成功
      await session.syncNow();
      assert.equal(loginCount, 2);

      // 远端轮换密钥后，syncNow 应自动锁定并报错提醒
      rotated = true;
      await assert.rejects(() => session.syncNow(), /账户加密密钥已变更/);
      assert.equal(session.getStatusSummary().status, 'locked');
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
    }
  });

  it('sanitizes customizable shortcuts and blocks reserved/duplicate combos', () => {
    assert.equal(DEFAULT_SHORTCUTS.openUrl, 'Mod+G');
    assert.equal(DEFAULT_SHORTCUTS.copyUrl, 'Mod+Shift+G');
    assert.equal(DEFAULT_SHORTCUTS.toggleReveal, 'Mod+E');
    assert.equal(DEFAULT_SHORTCUTS.fillLogin, 'Mod+Shift+L');
    const clean = sanitizeShortcuts({
      copyUsername: 'Mod+C', // reserved -> fallback to Mod+U
      copyTotp: 'Mod+K',     // valid custom combo
      openUrl: 'Mod+K',      // duplicate of copyTotp -> fallback to Mod+G
      fillLogin: 'Mod+D'     // valid custom combo for fillLogin
    });
    assert.equal(clean.copyUsername, 'Mod+U');
    assert.equal(clean.copyTotp, 'Mod+K');
    assert.equal(clean.openUrl, 'Mod+G');
    assert.equal(clean.fillLogin, 'Mod+D');
  });

  it('respects HTTP_PROXY / HTTPS_PROXY and NO_PROXY rules', () => {
    assert.equal(shouldBypassProxy('vault.local', '.local,localhost'), true);
    assert.equal(shouldBypassProxy('api.bitwarden.com', '.local,localhost'), false);

    const proxy = getEnvProxyForUrl(new URL('https://api.bitwarden.com/sync'), {
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      NO_PROXY: 'localhost'
    });
    assert.equal(proxy.hostname, '127.0.0.1');
    assert.equal(proxy.port, '7890');
  });

  it('sends required Bitwarden client version and device headers on auth and sync requests', async () => {
    const seen = [];
    const mockFetch = async (url, init) => {
      seen.push({ url, headers: init.headers, body: init.body });
      if (url.includes('/connect/token')) {
        return {
          ok: true,
          status: 200,
          headers: new Map(),
          text: async () => JSON.stringify({ access_token: 'tok', expires_in: 3600 })
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        text: async () => JSON.stringify({ profile: {}, ciphers: [], folders: [] })
      };
    };

    const server = {
      identityBase: 'https://identity.bitwarden.com',
      apiBase: 'https://api.bitwarden.com',
      allowInsecureLocalHttp: false
    };

    await loginWithApiKey(
      server,
      { clientId: 'user.1', clientSecret: 'sec', deviceIdentifier: 'dev-1' },
      { fetchImpl: mockFetch, platform: 'darwin' }
    );
    await syncVault(server, 'tok', { fetchImpl: mockFetch, platform: 'darwin' });

    assert.equal(seen.length, 2);
    const tokenParams = new URLSearchParams(seen[0].body);
    assert.equal(tokenParams.get('deviceType'), '6');
    assert.equal(tokenParams.get('deviceIdentifier'), 'dev-1');
    assert.equal(tokenParams.get('deviceName'), 'BitwardEntry');
    for (const req of seen) {
      assert.equal(req.headers['Bitwarden-Client-Name'], 'desktop');
      assert.equal(req.headers['Bitwarden-Client-Version'], BITWARDEN_CLIENT_VERSION);
      assert.equal(req.headers['Device-Type'], '6');
    }
  });

  it('keeps preload.js strictly DOM-free and freezes window.services', () => {
    const preloadPath = path.join(__dirname, '..', 'src', 'preload.js');
    const source = fs.readFileSync(preloadPath, 'utf8');
    assert.equal(/\bdocument\b/.test(source), false, 'preload.js must not touch document/DOM');
    assert.equal(/Object\.freeze\(/.test(source), true, 'preload.js should freeze window.services');
  });

  it('supports disabling recents ranking and typing username -> Tab -> password', async () => {
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bwe-prefs-type-test-'));
    try {
      const email = 'type@example.com';
      const masterPass = 'MasterType#2026';
      const kdf = { kdf: KDF_TYPE_PBKDF2, kdfIterations: 10000 };
      const masterKey = await deriveMasterKey(masterPass, email, kdf);
      const userSymRaw = crypto.randomBytes(64);
      const userSymKey = splitSymmetricKey(userSymRaw);
      const protectedKey = encryptSymmetricType2(userSymRaw, stretchMasterKey(masterKey));

      const mockApi = {
        async prelogin() { return kdf; },
        async loginWithApiKey() { return { accessToken: 'tok', expiresAt: Date.now() + 3600_000 }; },
        async syncVault() {
          return {
            profile: { key: protectedKey },
            folders: [],
            ciphers: [
              {
                id: 'a-first',
                type: 1,
                name: encryptSymmetricType2('Alpha', userSymKey),
                login: {
                  username: encryptSymmetricType2('alice', userSymKey),
                  password: encryptSymmetricType2('Pass!123', userSymKey)
                }
              },
              {
                id: 'b-second',
                type: 1,
                name: encryptSymmetricType2('Beta', userSymKey),
                login: {
                  username: encryptSymmetricType2('bob', userSymKey),
                  password: encryptSymmetricType2('Secret@456', userSymKey)
                }
              }
            ]
          };
        }
      };

      const events = [];
      const storage = createStorage({ localDir: tempDir });
      const session = createSessionManager({
        storage,
        api: mockApi,
        wrapIterations: 2000,
        typeStepDelayMs: 0,
        host: {
          copyText() {},
          hideMainWindow() {},
          hideMainWindowTypeString(text) { events.push(['type', text]); },
          simulateKeyboardTap(key) { events.push(['tap', key]); }
        }
      });

      await session.configureAndUnlock({
        serverType: 'us',
        email,
        clientId: 'user.type',
        clientSecret: 'sec_type',
        masterPassword: masterPass
      });

      // 默认启用常用置顶：复制 Beta 后 Beta 排第一
      session.copyItemField('b-second', 'password');
      assert.deepEqual(session.queryItems().map((i) => i.id), ['b-second', 'a-first']);

      // 关闭 showRecents 后恢复按名称排序且不带 lastUsedAt
      session.savePrefs({ ...session.getStatusSummary().prefs, showRecents: false });
      const afterDisable = session.queryItems();
      assert.deepEqual(afterDisable.map((i) => i.id), ['a-first', 'b-second']);
      assert.equal(afterDisable[1].lastUsedAt, 0);

      // 测试填充账密顺序：username -> tab -> password
      await session.typeLoginCredentials('a-first');
      assert.deepEqual(events, [
        ['type', 'alice'],
        ['tap', 'tab'],
        ['type', 'Pass!123']
      ]);
    } finally {
      await fsp.rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
    }
  });
});
