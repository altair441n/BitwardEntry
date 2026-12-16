(function (global) {
  'use strict';

  const BWE = (global.BWE = global.BWE || {});

  function createAuthUI(ctx) {
    const setupView = document.getElementById('view-setup');
    const lockView = document.getElementById('view-lock');

    const setupForm = document.getElementById('setup-form');
    const serverTypeEl = document.getElementById('setup-server-type');
    const selfGroupEl = document.getElementById('setup-self-group');
    const serverUrlEl = document.getElementById('setup-server-url');
    const allowHttpEl = document.getElementById('setup-allow-http');
    const emailEl = document.getElementById('setup-email');
    const clientIdEl = document.getElementById('setup-client-id');
    const clientSecretEl = document.getElementById('setup-client-secret');
    const setupMasterEl = document.getElementById('setup-master-password');
    const setupErrorEl = document.getElementById('setup-error');
    const setupSubmitBtn = document.getElementById('setup-submit-btn');
    const setupCancelBtn = document.getElementById('setup-cancel-btn');
    const setupSyncNote = document.getElementById('setup-sync-note');

    const lockForm = document.getElementById('lock-form');
    const lockAccountInfo = document.getElementById('lock-account-info');
    const unlockSecretLabel = document.getElementById('unlock-secret-label');
    const lockPinHint = document.getElementById('lock-pin-hint');
    const unlockMasterEl = document.getElementById('unlock-master-password');
    const lockErrorEl = document.getElementById('lock-error');
    const unlockSubmitBtn = document.getElementById('unlock-submit-btn');

    let busy = false;

    function setSetupError(msg) {
      if (!msg) {
        setupErrorEl.hidden = true;
        setupErrorEl.textContent = '';
        return;
      }
      setupErrorEl.textContent = String(msg);
      setupErrorEl.hidden = false;
    }

    function setLockError(msg) {
      if (!msg) {
        lockErrorEl.hidden = true;
        lockErrorEl.textContent = '';
        return;
      }
      lockErrorEl.textContent = String(msg);
      lockErrorEl.hidden = false;
    }

    function updateSelfHostVisibility() {
      const isSelf = serverTypeEl.value === 'self';
      selfGroupEl.hidden = !isSelf;
      serverUrlEl.required = isSelf;
    }

    function showSetup(summary, options = {}) {
      setupView.hidden = false;
      lockView.hidden = true;
      setSetupError('');

      const hasExisting = Boolean(summary && summary.account);
      setupCancelBtn.hidden = !(options.allowCancel && hasExisting);

      if (hasExisting && options.prefill) {
        const srv = summary.account.server;
        if (srv) {
          serverTypeEl.value = srv.serverType || 'us';
          BWE.utils.syncCustomSelect(serverTypeEl);
          serverUrlEl.value = srv.serverType === 'self' ? (srv.serverUrl || '') : '';
          allowHttpEl.checked = Boolean(srv.allowInsecureLocalHttp);
        }
        emailEl.value = summary.account.email || '';
      }
      clientIdEl.value = '';
      clientSecretEl.value = '';
      setupMasterEl.value = '';
      BWE.utils.resetPasswordToggles(setupView);
      updateSelfHostVisibility();

      if (summary && summary.hasCloudSyncDb) {
        setupSyncNote.textContent = 'API 密钥会用主密码本地 AES-256-GCM 加密后存入 uTools 同步数据库；换设备登录 uTools 会员后只需输入一次主密码即可解锁。';
      } else {
        setupSyncNote.textContent = 'API 密钥会用主密码本地 AES-256-GCM 加密保存；主密码永不离开本机。';
      }

      setTimeout(() => {
        if (!emailEl.value) emailEl.focus();
        else clientIdEl.focus();
      }, 20);
    }

    function applyLockModeUI(summary) {
      const pinInfo = summary && summary.pin ? summary.pin : { enabled: false };
      const pinEnabled = Boolean(pinInfo.enabled);

      unlockSecretLabel.textContent = pinEnabled ? '本机 PIN 码或主密码' : '主密码';
      unlockMasterEl.placeholder = pinEnabled
        ? '直接输入本机 PIN 码或主密码，按回车解锁'
        : '输入主密码并按回车解锁';
      unlockMasterEl.value = '';
      unlockSubmitBtn.textContent = '解锁';

      if (pinEnabled) {
        const persistText = pinInfo.persist ? '仅限本机' : '仅本次运行';
        lockPinHint.textContent = `已启用本机 PIN（${persistText}），直接输入 PIN 或主密码均可解锁；PIN 剩余 ${pinInfo.remainingAttempts}/${pinInfo.maxAttempts} 次机会。`;
        lockPinHint.hidden = false;
      } else {
        lockPinHint.hidden = true;
      }
    }

    function showLock(summary) {
      setupView.hidden = true;
      lockView.hidden = false;
      setLockError('');

      const email = summary?.account?.email || '';
      const serverLabel = summary?.account?.server?.label || '';
      lockAccountInfo.textContent = [email, serverLabel].filter(Boolean).join(' · ');

      applyLockModeUI(summary);
      BWE.utils.resetPasswordToggles(lockView);
      setTimeout(() => unlockMasterEl.focus(), 20);
    }

    function hideAll() {
      BWE.utils.closeActiveCustomSelect();
      setupView.hidden = true;
      lockView.hidden = true;
      setupMasterEl.value = '';
      clientSecretEl.value = '';
      unlockMasterEl.value = '';
      BWE.utils.resetPasswordToggles(setupView);
      BWE.utils.resetPasswordToggles(lockView);
    }

    serverTypeEl.addEventListener('change', updateSelfHostVisibility);

    document.getElementById('open-api-guide-btn').addEventListener('click', () => {
      BWE.utils.openModal('api-guide-modal');
    });

    document.getElementById('guide-open-vault-btn').addEventListener('click', () => {
      try {
        ctx.services.openWebVault({
          serverType: serverTypeEl.value,
          serverUrl: serverUrlEl.value,
          allowInsecureLocalHttp: allowHttpEl.checked
        });
      } catch (err) {
        BWE.utils.showToast(err.message || '无法打开网页端，请先填写有效的服务器地址', { isError: true });
      }
    });

    setupCancelBtn.addEventListener('click', () => {
      const summary = ctx.services.getStatusSummary();
      ctx.renderByStatus(summary);
    });

    document.getElementById('lock-reconfig-btn').addEventListener('click', () => {
      const summary = ctx.services.getStatusSummary();
      ctx.enterReconfigMode(summary);
    });

    document.getElementById('lock-reset-btn').addEventListener('click', () => {
      BWE.utils.openModal('confirm-reset-modal');
    });

    setupForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (busy) return;
      setSetupError('');

      busy = true;
      setupSubmitBtn.disabled = true;
      setupSubmitBtn.textContent = '正在验证并解密密码库...';

      try {
        const summary = await ctx.services.configureAndUnlock({
          serverType: serverTypeEl.value,
          serverUrl: serverUrlEl.value,
          allowInsecureLocalHttp: allowHttpEl.checked,
          email: emailEl.value,
          clientId: clientIdEl.value,
          clientSecret: clientSecretEl.value,
          masterPassword: setupMasterEl.value
        });
        setupMasterEl.value = '';
        clientSecretEl.value = '';
        BWE.utils.showToast('连接成功，配置已加密保存');
        ctx.onUnlocked(summary, false);
      } catch (err) {
        setSetupError(err && err.message ? err.message : '连接失败，请检查配置');
      } finally {
        busy = false;
        setupSubmitBtn.disabled = false;
        setupSubmitBtn.textContent = '连接并加密保存';
      }
    });

    lockForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (busy) return;
      setLockError('');

      busy = true;
      unlockSubmitBtn.disabled = true;
      unlockSubmitBtn.textContent = '正在解锁...';

      try {
        const res = await ctx.services.unlockAuto(unlockMasterEl.value);
        unlockMasterEl.value = '';
        ctx.onUnlocked(res, Boolean(res.shouldBackgroundSync));
      } catch (err) {
        setLockError(err && err.message ? err.message : '解锁失败');
        applyLockModeUI(ctx.services.getStatusSummary());
        unlockMasterEl.focus();
      } finally {
        busy = false;
        unlockSubmitBtn.disabled = false;
        unlockSubmitBtn.textContent = '解锁';
      }
    });

    return {
      showSetup,
      showLock,
      hideAll
    };
  }

  BWE.createAuthUI = createAuthUI;
})(window);
