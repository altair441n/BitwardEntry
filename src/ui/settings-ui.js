(function (global) {
  'use strict';

  const BWE = (global.BWE = global.BWE || {});

  function createSettingsUI(ctx) {
    const emailEl = document.getElementById('settings-email');
    const serverEl = document.getElementById('settings-server');
    const cloudSyncEl = document.getElementById('settings-cloud-sync');
    const lockTimeoutEl = document.getElementById('pref-lock-timeout');
    const clipboardClearEl = document.getElementById('pref-clipboard-clear');
    const showFaviconsEl = document.getElementById('pref-show-favicons');
    const showRecentsEl = document.getElementById('pref-show-recents');
    const hideAfterCopyEl = document.getElementById('pref-hide-after-copy');
    const lockOnHideEl = document.getElementById('pref-lock-on-hide');
    const settingsForm = document.getElementById('settings-form');

    const settingsTabsEl = document.getElementById('settings-tabs');
    const settingsModalEl = document.getElementById('settings-modal');
    const fixedShortcutsHint = document.getElementById('settings-fixed-shortcuts-hint');
    const pinStatusEl = document.getElementById('settings-pin-status');
    const pinMasterEl = document.getElementById('settings-pin-master');
    const pinInputEl = document.getElementById('settings-pin-input');
    const pinConfirmEl = document.getElementById('settings-pin-confirm');
    const pinPersistEl = document.getElementById('settings-pin-persist');
    const pinSaveBtn = document.getElementById('settings-pin-save-btn');
    const pinDisableBtn = document.getElementById('settings-pin-disable-btn');
    const shortcutsGrid = document.getElementById('settings-shortcuts-grid');
    const shortcutsResetBtn = document.getElementById('settings-shortcuts-reset-btn');

    let draftShortcuts = {};
    let recordingAction = null;

    function switchTab(tabName) {
      BWE.utils.closeActiveCustomSelect();
      stopShortcutRecording();
      settingsTabsEl.querySelectorAll('.seg-tab').forEach((btn) => {
        const active = btn.getAttribute('data-settings-tab') === tabName;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
      });
      settingsModalEl.querySelectorAll('[data-settings-pane]').forEach((pane) => {
        pane.hidden = pane.getAttribute('data-settings-pane') !== tabName;
      });
    }

    settingsTabsEl.addEventListener('click', (event) => {
      const btn = event.target.closest('.seg-tab');
      if (!btn) return;
      btn.blur();
      switchTab(btn.getAttribute('data-settings-tab'));
    });

    function stopShortcutRecording() {
      recordingAction = null;
      shortcutsGrid.querySelectorAll('.shortcut-record-btn').forEach((btn) => {
        btn.classList.remove('is-recording');
        const action = btn.getAttribute('data-shortcut-action');
        btn.textContent = BWE.utils.formatShortcutLabel(draftShortcuts[action] || '');
      });
    }

    function renderShortcutsDraft() {
      shortcutsGrid.querySelectorAll('.shortcut-record-btn').forEach((btn) => {
        const action = btn.getAttribute('data-shortcut-action');
        const isRec = recordingAction === action;
        btn.classList.toggle('is-recording', isRec);
        btn.textContent = isRec ? '请按键...' : BWE.utils.formatShortcutLabel(draftShortcuts[action] || '');
      });
    }

    function persistPrefs(toastMessage) {
      ctx.services.savePrefs({
        lockTimeoutMinutes: Number(lockTimeoutEl.value),
        clipboardClearSeconds: Number(clipboardClearEl.value),
        showFavicons: showFaviconsEl.checked,
        showRecents: showRecentsEl.checked,
        hideAfterCopy: hideAfterCopyEl.checked,
        lockOnHide: lockOnHideEl.checked,
        shortcuts: draftShortcuts
      });
      const latest = ctx.services.getStatusSummary();
      if (ctx.vaultUI && ctx.vaultUI.isVisible()) {
        ctx.vaultUI.updateHeaderMeta(latest);
        ctx.vaultUI.refreshList();
      }
      if (toastMessage) {
        BWE.utils.showToast(toastMessage);
      }
    }

    function renderPinState(summary) {
      const pin = summary && summary.pin ? summary.pin : { enabled: false };
      if (pin.enabled) {
        pinStatusEl.textContent = pin.persist ? '已启用（重启保留）' : '已启用（仅本次运行）';
        pinStatusEl.classList.add('active');
        pinSaveBtn.textContent = '更新 PIN';
        pinDisableBtn.hidden = false;
        pinPersistEl.checked = Boolean(pin.persist);
      } else {
        pinStatusEl.textContent = '未启用';
        pinStatusEl.classList.remove('active');
        pinSaveBtn.textContent = '启用 PIN';
        pinDisableBtn.hidden = true;
      }
      pinMasterEl.value = '';
      pinInputEl.value = '';
      pinConfirmEl.value = '';
      BWE.utils.resetPasswordToggles(settingsModalEl);
    }

    function open() {
      const summary = ctx.services.getStatusSummary();
      emailEl.textContent = summary?.account?.email || '未配置';
      serverEl.textContent = summary?.account?.server?.label || '--';
      cloudSyncEl.textContent = summary?.hasCloudSyncDb
        ? '已接入 uTools 同步库（会员多端自动同步加密配置）'
        : '本地模式（未检测到 uTools 同步库）';

      const prefs = summary?.prefs || {};
      lockTimeoutEl.value = String(prefs.lockTimeoutMinutes ?? 15);
      clipboardClearEl.value = String(prefs.clipboardClearSeconds ?? 30);
      BWE.utils.syncCustomSelect(lockTimeoutEl);
      BWE.utils.syncCustomSelect(clipboardClearEl);
      showFaviconsEl.checked = prefs.showFavicons !== false;
      showRecentsEl.checked = prefs.showRecents !== false;
      hideAfterCopyEl.checked = Boolean(prefs.hideAfterCopy);
      lockOnHideEl.checked = Boolean(prefs.lockOnHide);

      draftShortcuts = { ...(ctx.services.DEFAULT_SHORTCUTS || {}), ...(prefs.shortcuts || {}) };
      recordingAction = null;
      renderShortcutsDraft();

      if (fixedShortcutsHint) {
        const mod = BWE.utils.modKeyLabel();
        fixedShortcutsHint.textContent = `固定快捷键：↑↓ 切换 · Tab 切分类 · ↵ 复制主项 · ${mod}F 聚焦搜索 · ${mod}1-9 复制自定义字段`;
      }

      renderPinState(summary);
      switchTab('general');
      BWE.utils.openModal('settings-modal');
    }

    shortcutsGrid.addEventListener('click', (event) => {
      const btn = event.target.closest('.shortcut-record-btn');
      if (!btn) return;
      const action = btn.getAttribute('data-shortcut-action');
      recordingAction = recordingAction === action ? null : action;
      renderShortcutsDraft();
    });

    shortcutsResetBtn.addEventListener('click', () => {
      draftShortcuts = { ...(ctx.services.DEFAULT_SHORTCUTS || {}) };
      recordingAction = null;
      renderShortcutsDraft();
      persistPrefs('已恢复默认快捷键');
    });

    [lockTimeoutEl, clipboardClearEl, showFaviconsEl, showRecentsEl, hideAfterCopyEl, lockOnHideEl].forEach((el) => {
      el.addEventListener('change', () => {
        persistPrefs('设置已自动保存');
      });
    });

    window.addEventListener('keydown', (event) => {
      if (!recordingAction) return;
      if (BWE.utils.getOpenModalId() !== 'settings-modal') {
        recordingAction = null;
        return;
      }
      if (BWE.utils.isEscapeKey(event)) {
        BWE.utils.consumeEscapeEvent(event);
        stopShortcutRecording();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      const isMac = ctx.services.isMacOS();
      const mod = isMac ? event.metaKey : event.ctrlKey;
      const key = String(event.key || '');
      if (!mod || !/^[a-z]$/i.test(key)) return;

      const upper = key.toUpperCase();
      if (!event.shiftKey && ['C', 'V', 'X', 'A', 'Z', 'Q', 'W', 'F', 'H', 'M', 'P'].includes(upper)) {
        BWE.utils.showToast(`${BWE.utils.modKeyLabel()}${upper} 为系统/搜索保留快捷键，请换一个字母`, { isError: true });
        return;
      }

      const combo = event.shiftKey ? `Mod+Shift+${upper}` : `Mod+${upper}`;
      const conflictAction = Object.keys(draftShortcuts).find(
        (act) => act !== recordingAction && draftShortcuts[act] === combo
      );
      if (conflictAction) {
        BWE.utils.showToast(`快捷键 ${BWE.utils.formatShortcutLabel(combo)} 已被占用`, { isError: true });
        return;
      }

      draftShortcuts[recordingAction] = combo;
      stopShortcutRecording();
      persistPrefs(`快捷键已更新为 ${BWE.utils.formatShortcutLabel(combo)}`);
    }, true);

    settingsForm.addEventListener('submit', (event) => {
      event.preventDefault();
    });

    pinSaveBtn.addEventListener('click', async () => {
      const masterPassword = pinMasterEl.value;
      const pin = pinInputEl.value.trim();
      const confirm = pinConfirmEl.value.trim();
      if (!masterPassword) {
        BWE.utils.showToast('请先输入主密码以验证身份', { isError: true });
        pinMasterEl.focus();
        return;
      }
      if (pin.length < 4) {
        BWE.utils.showToast('PIN 码至少需要 4 位', { isError: true });
        pinInputEl.focus();
        return;
      }
      if (pin !== confirm) {
        BWE.utils.showToast('两次输入的 PIN 码不一致', { isError: true });
        pinConfirmEl.focus();
        return;
      }
      pinSaveBtn.disabled = true;
      pinSaveBtn.textContent = '验证中...';
      try {
        const updated = await ctx.services.enablePin(pin, {
          persist: pinPersistEl.checked,
          masterPassword
        });
        renderPinState(updated);
        BWE.utils.showToast('本机 PIN 码已启用');
      } catch (err) {
        BWE.utils.showToast(err && err.message ? err.message : '设置 PIN 失败', { isError: true });
      } finally {
        pinSaveBtn.disabled = false;
        const latest = ctx.services.getStatusSummary();
        pinSaveBtn.textContent = latest && latest.pin && latest.pin.enabled ? '更新 PIN' : '启用 PIN';
      }
    });

    pinDisableBtn.addEventListener('click', async () => {
      const updated = await ctx.services.disablePin();
      renderPinState(updated);
      BWE.utils.showToast('已停用本机 PIN 码');
    });

    document.getElementById('settings-clear-recents-btn').addEventListener('click', async () => {
      await ctx.services.clearRecentsOnly();
      if (ctx.vaultUI && ctx.vaultUI.isVisible()) {
        ctx.vaultUI.refreshList();
      }
      BWE.utils.showToast('已清除本机常用记录');
    });

    document.getElementById('settings-clear-cache-btn').addEventListener('click', async () => {
      await ctx.services.clearCacheOnly();
      BWE.utils.showToast('已清除本机密文缓存，下次解锁将从服务器重新同步');
    });

    document.getElementById('settings-open-vault-btn').addEventListener('click', () => {
      try {
        ctx.services.openWebVault();
      } catch (err) {
        BWE.utils.showToast(err.message || '无法打开网页端', { isError: true });
      }
    });

    document.getElementById('settings-reset-btn').addEventListener('click', () => {
      BWE.utils.closeModal('settings-modal');
      BWE.utils.openModal('confirm-reset-modal');
    });

    document.getElementById('confirm-reset-submit').addEventListener('click', async () => {
      const summary = await ctx.services.resetAccount();
      BWE.utils.closeModal('confirm-reset-modal');
      BWE.utils.showToast('已退出当前账号');
      ctx.renderByStatus(summary);
    });

    return { open };
  }

  BWE.createSettingsUI = createSettingsUI;
})(window);
