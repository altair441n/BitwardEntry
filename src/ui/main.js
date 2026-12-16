(function (global) {
  'use strict';

  const BWE = (global.BWE = global.BWE || {});

  document.addEventListener('DOMContentLoaded', () => {
    const services = global.services;
    if (!services) return;

    BWE.utils.initDarkMode();
    if (BWE.tip && typeof BWE.tip.bindAppTips === 'function') BWE.tip.bindAppTips();
    BWE.utils.bindModalDismissers();

    const fallbackBar = document.getElementById('fallback-search-bar');
    const fallbackInput = document.getElementById('fallback-search-input');
    const hasNativeSubInput = typeof global.utools !== 'undefined' && typeof global.utools.setSubInput === 'function';

    let pendingEnter = null;

    const ctx = {
      services,
      authUI: null,
      vaultUI: null,
      settingsUI: null,
      renderByStatus,
      enterReconfigMode,
      onUnlocked,
      openSettings,
      lockNow,
      focusSearch,
      hasSearchQuery,
      clearSearch
    };

    ctx.authUI = BWE.createAuthUI(ctx);
    ctx.vaultUI = BWE.createVaultUI(ctx);
    ctx.settingsUI = BWE.createSettingsUI(ctx);
    BWE.bindShortcuts(ctx);

    BWE.utils.setModalCloseHandler(() => {
      if (ctx.vaultUI.isVisible() && !BWE.utils.getOpenModalId()) {
        focusSearch({ select: false });
      }
    });

    if (!hasNativeSubInput && fallbackBar && fallbackInput) {
      fallbackBar.hidden = false;
      fallbackInput.addEventListener('input', () => {
        ctx.vaultUI.setQuery(fallbackInput.value);
      });
    }

    function enableSubInput() {
      if (hasNativeSubInput) {
        services.setSubInput(
          ({ text }) => {
            ctx.vaultUI.setQuery(text || '');
          },
          '搜索名称、用户名、域名、卡号后四位或自定义字段...',
          true
        );
      } else if (fallbackInput) {
        fallbackInput.focus();
      }
    }

    function disableSubInput() {
      if (hasNativeSubInput) {
        services.removeSubInput();
      }
    }

    function focusSearch({ select = true } = {}) {
      if (hasNativeSubInput) {
        services.subInputFocus(select);
      } else if (fallbackInput) {
        fallbackInput.focus();
        if (select) {
          fallbackInput.select();
        }
      }
    }

    function setSearchInputValue(text) {
      const value = String(text || '');
      if (hasNativeSubInput) {
        services.setSubInputValue(value);
      } else if (fallbackInput) {
        fallbackInput.value = value;
      }
    }

    function hasSearchQuery() {
      if (ctx.vaultUI && typeof ctx.vaultUI.getQuery === 'function' && ctx.vaultUI.getQuery()) {
        return true;
      }
      return Boolean(!hasNativeSubInput && fallbackInput && fallbackInput.value);
    }

    function clearSearch() {
      setSearchInputValue('');
      if (ctx.vaultUI) {
        ctx.vaultUI.setQuery('');
      }
      focusSearch({ select: false });
    }

    function applyPendingFeature() {
      if (!pendingEnter) return;
      const enter = pendingEnter;
      pendingEnter = null;

      if (enter.code === 'bitward_entry') {
        BWE.utils.closeAllModals();
        ctx.vaultUI.setFilters({ category: 'all', folderId: '', query: '' });
        setSearchInputValue('');
      } else if (enter.code === 'bitwarden_logins') {
        BWE.utils.closeAllModals();
        ctx.vaultUI.setFilters({ category: 'login', folderId: '', query: '' });
        setSearchInputValue('');
      } else if (enter.code === 'bitwarden_cards') {
        BWE.utils.closeAllModals();
        ctx.vaultUI.setFilters({ category: 'card', folderId: '', query: '' });
        setSearchInputValue('');
      } else if (enter.code === 'bitwarden_search') {
        BWE.utils.closeAllModals();
        const keyword = typeof enter.payload === 'string' ? enter.payload.trim() : '';
        ctx.vaultUI.setFilters({ category: 'all', folderId: '', query: keyword });
        setSearchInputValue(keyword);
      } else {
        ctx.vaultUI.refreshList();
      }
    }

    const AUTO_SYNC_STALE_MS = 60 * 1000;

    function renderByStatus(summary) {
      BWE.utils.applyDarkMode();
      if (!summary || summary.status === 'unconfigured') {
        BWE.utils.closeAllModals();
        disableSubInput();
        ctx.vaultUI.hide();
        ctx.authUI.showSetup(summary, { allowCancel: false, prefill: false });
        return;
      }
      if (summary.status === 'locked') {
        BWE.utils.closeAllModals();
        disableSubInput();
        ctx.vaultUI.hide();
        ctx.authUI.showLock(summary);
        return;
      }
      ctx.authUI.hideAll();
      ctx.vaultUI.show(summary, { skipRefresh: Boolean(pendingEnter) });
      enableSubInput();
      applyPendingFeature();
    }

    function enterReconfigMode(summary) {
      disableSubInput();
      ctx.vaultUI.hide();
      ctx.authUI.showSetup(summary, { allowCancel: true, prefill: true });
    }

    function onUnlocked(summary, shouldBackgroundSync) {
      renderByStatus(summary);
      if (shouldBackgroundSync) {
        ctx.vaultUI.triggerSync(true);
      }
    }

    function openSettings() {
      ctx.settingsUI.open();
    }

    function lockNow() {
      const summary = services.lock('manual');
      renderByStatus(summary);
      BWE.utils.showToast('密码库已锁定');
    }

    services.onStatusChange((snapshot) => {
      if (
        snapshot.reason === 'timeout' ||
        snapshot.reason === 'hide' ||
        snapshot.reason === 'kill' ||
        snapshot.reason === 'key-rotated'
      ) {
        renderByStatus(snapshot);
      } else if (snapshot.status === 'unlocked' && ctx.vaultUI.isVisible()) {
        ctx.vaultUI.updateHeaderMeta(snapshot);
      }
    });

    services.onPluginEnter((enter) => {
      BWE.utils.applyDarkMode();
      if (enter && enter.code) {
        pendingEnter = {
          code: enter.code,
          type: enter.type || '',
          payload: typeof enter.payload === 'string' ? enter.payload : ''
        };
      }
      const summary = services.getStatusSummary();
      renderByStatus(summary);

      // 已解锁且距上次同步超过 60 秒时，静默后台增量拉取，确保网页/客户端改密或删条目及时同步
      if (summary && summary.status === 'unlocked') {
        const age = Date.now() - Number(summary.lastSyncAt || 0);
        if (age >= AUTO_SYNC_STALE_MS) {
          ctx.vaultUI.triggerSync(true);
        }
      }
    });

    services.onPluginOut(() => {
      // 离开插件窗口时立即把展开的明文密码/卡号/CVV 重新打码
      ctx.vaultUI.clearRevealed();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      if (!ctx.vaultUI.isVisible() || BWE.utils.getOpenModalId()) return;
      focusSearch({ select: false });
    });

    // 首次启动渲染
    renderByStatus(services.getStatusSummary());
  });
})(window);
