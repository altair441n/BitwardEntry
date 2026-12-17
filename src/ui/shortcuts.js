(function (global) {
  'use strict';

  const BWE = (global.BWE = global.BWE || {});

  function runAfterModifiersReleased(fn) {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.removeEventListener('keyup', onKeyUp, true);
      clearTimeout(fallbackTimer);
      setTimeout(fn, 60);
    };
    const onKeyUp = (e) => {
      if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
        finish();
      }
    };
    window.addEventListener('keyup', onKeyUp, true);
    const fallbackTimer = setTimeout(finish, 450);
  }

  function bindShortcuts(ctx) {
    window.addEventListener('keydown', (event) => {
      if (event.isComposing || !BWE.utils.isEscapeKey(event)) return;
      const openModalId = BWE.utils.getOpenModalId();
      if (openModalId) {
        BWE.utils.consumeEscapeEvent(event);
        BWE.utils.closeModal(openModalId);
        return;
      }
      if (ctx.vaultUI.isVisible() && ctx.hasSearchQuery && ctx.hasSearchQuery()) {
        BWE.utils.consumeEscapeEvent(event);
        ctx.clearSearch();
      }
    }, true);

    document.addEventListener('keydown', (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (BWE.utils.getOpenModalId()) return;

      if (!ctx.vaultUI.isVisible()) return;

      const isMac = ctx.services.isMacOS();
      const mod = isMac ? event.metaKey : event.ctrlKey;
      const targetTag = (event.target && event.target.tagName || '').toLowerCase();
      const inInput = targetTag === 'input' || targetTag === 'textarea' || targetTag === 'select';

      if (event.key === 'Tab') {
        event.preventDefault();
        if (document.activeElement && typeof document.activeElement.blur === 'function') {
          document.activeElement.blur();
        }
        ctx.vaultUI.cycleCategory(event.shiftKey ? -1 : 1);
        return;
      }

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        ctx.vaultUI.moveSelection(1, { deferDetail: Boolean(event.repeat) });
        return;
      }

      if (event.key === 'ArrowUp') {
        event.preventDefault();
        ctx.vaultUI.moveSelection(-1, { deferDetail: Boolean(event.repeat) });
        return;
      }

      if (event.key === 'Enter' && !mod && (!inInput || event.target.id === 'fallback-search-input')) {
        event.preventDefault();
        ctx.vaultUI.copyField('primary');
        return;
      }

      if (!mod) return;

      const key = event.key.toLowerCase();
      const detail = ctx.vaultUI.getSelectedDetail();

      if (key === 'f' && !event.shiftKey) {
        event.preventDefault();
        ctx.focusSearch();
        return;
      }

      if (key === ',' && !event.shiftKey) {
        event.preventDefault();
        ctx.openSettings();
        return;
      }

      const pressedCombo = /^[a-z]$/.test(key)
        ? (event.shiftKey ? `Mod+Shift+${key.toUpperCase()}` : `Mod+${key.toUpperCase()}`)
        : '';

      const shortcuts = ctx.vaultUI.getShortcuts ? ctx.vaultUI.getShortcuts() : {};

      if (pressedCombo && pressedCombo === shortcuts.lock) {
        event.preventDefault();
        ctx.lockNow();
        return;
      }

      if (pressedCombo && pressedCombo === shortcuts.sync) {
        event.preventDefault();
        ctx.vaultUI.triggerSync(false);
        return;
      }

      if (!detail) return;

      if (pressedCombo && pressedCombo === shortcuts.copyUsername) {
        event.preventDefault();
        if (detail.type === 3) ctx.vaultUI.copyField('cardholderName');
        else if (detail.type === 4) ctx.vaultUI.copyField('idFullName');
        else ctx.vaultUI.copyField('username');
        return;
      }

      if (pressedCombo && pressedCombo === shortcuts.copyTotp) {
        event.preventDefault();
        if (detail.type === 3) ctx.vaultUI.copyField('cardCode');
        else ctx.vaultUI.copyField('totp');
        return;
      }

      if (pressedCombo && pressedCombo === shortcuts.openUrl) {
        event.preventDefault();
        if (detail.type === 3) ctx.vaultUI.copyField('cardExpiry');
        else ctx.vaultUI.openUri(0);
        return;
      }

      if (pressedCombo && pressedCombo === shortcuts.copyUrl) {
        event.preventDefault();
        ctx.vaultUI.copyField('uri:0');
        return;
      }

      if (pressedCombo && pressedCombo === shortcuts.toggleReveal) {
        event.preventDefault();
        ctx.vaultUI.togglePrimaryReveal();
        return;
      }

      if (pressedCombo && pressedCombo === shortcuts.fillLogin) {
        event.preventDefault();
        runAfterModifiersReleased(() => ctx.vaultUI.typeLoginCredentials());
        return;
      }

      if (pressedCombo && pressedCombo === shortcuts.typePrimary) {
        event.preventDefault();
        runAfterModifiersReleased(() => ctx.vaultUI.typeField('primary'));
        return;
      }

      if (/^[1-9]$/.test(key) && !event.shiftKey) {
        const idx = Number(key) - 1;
        if (detail.fields && detail.fields[idx]) {
          event.preventDefault();
          ctx.vaultUI.copyField(`custom:${idx}`);
        }
      }
    });
  }

  BWE.bindShortcuts = bindShortcuts;
})(window);
