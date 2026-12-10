(function (global) {
  'use strict';

  const BWE = (global.BWE = global.BWE || {});

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isDarkMode() {
    if (global.services && typeof global.services.isDarkColors === 'function') {
      if (global.services.isDarkColors()) return true;
    }
    return Boolean(global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function applyDarkMode() {
    document.body.classList.toggle('dark-mode', isDarkMode());
  }

  let darkMediaQuery = null;

  function initDarkMode() {
    applyDarkMode();
    if (!global.matchMedia) return;
    if (darkMediaQuery) {
      darkMediaQuery.removeEventListener('change', applyDarkMode);
    }
    darkMediaQuery = global.matchMedia('(prefers-color-scheme: dark)');
    darkMediaQuery.addEventListener('change', applyDarkMode);
  }

  function modKeyLabel() {
    const isMac = global.services && typeof global.services.isMacOS === 'function'
      ? global.services.isMacOS()
      : /Mac|iPhone|iPad/i.test(navigator.platform || '');
    return isMac ? '⌘' : 'Ctrl+';
  }

  function formatShortcutLabel(combo) {
    const isMac = global.services && typeof global.services.isMacOS === 'function'
      ? global.services.isMacOS()
      : /Mac|iPhone|iPad/i.test(navigator.platform || '');
    const parts = String(combo || '').split('+').filter(Boolean);
    if (!parts.length) return '';
    return parts
      .map((p) => {
        const lower = p.toLowerCase();
        if (lower === 'mod') return isMac ? '⌘' : 'Ctrl+';
        if (lower === 'shift') return isMac ? '⇧' : 'Shift+';
        return p.toUpperCase();
      })
      .join('');
  }

  function closeAllModals() {
    document.querySelectorAll('.app-modal').forEach((el) => {
      el.hidden = true;
    });
  }

  let toastEl = null;
  let toastTimer = null;

  function showToast(message, options = {}) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'app-toast';
      toastEl.setAttribute('role', 'status');
      document.body.appendChild(toastEl);
    }
    clearTimeout(toastTimer);
    toastEl.textContent = String(message || '');
    toastEl.classList.toggle('error', Boolean(options.isError));
    toastEl.classList.add('show');
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('show');
    }, options.duration || 1800);
  }

  function openModal(modalId) {
    const el = document.getElementById(modalId);
    if (!el) return;
    el.hidden = false;
    if (global.services && typeof global.services.subInputBlur === 'function') {
      global.services.subInputBlur();
    }
    const dialog = el.querySelector('.app-modal-dialog');
    if (dialog) {
      if (!dialog.hasAttribute('tabindex')) {
        dialog.setAttribute('tabindex', '-1');
      }
      dialog.focus({ preventScroll: true });
    }
  }

  function closeModal(modalId) {
    const el = document.getElementById(modalId);
    if (!el) return;
    el.hidden = true;
  }

  function getOpenModalId() {
    const open = document.querySelector('.app-modal:not([hidden])');
    return open ? open.id : null;
  }

  let escConsumed = false;

  function isEscapeKey(event) {
    return Boolean(event && (event.key === 'Escape' || event.keyCode === 27));
  }

  function stopKeyEvent(event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  function consumeEscapeEvent(event) {
    escConsumed = true;
    stopKeyEvent(event);
  }

  function bindModalDismissers() {
    window.addEventListener('keydown', (event) => {
      if (!escConsumed || !isEscapeKey(event)) return;
      if (event.repeat) {
        stopKeyEvent(event);
        return;
      }
      escConsumed = false;
    }, true);

    window.addEventListener('keyup', (event) => {
      if (!escConsumed || !isEscapeKey(event)) return;
      escConsumed = false;
      stopKeyEvent(event);
    }, true);

    window.addEventListener('blur', () => {
      escConsumed = false;
    });

    document.addEventListener('click', (event) => {
      const target = event.target.closest('[data-modal-dismiss]');
      if (!target) return;
      closeModal(target.getAttribute('data-modal-dismiss'));
    });

    document.addEventListener('click', (event) => {
      const toggle = event.target.closest('[data-toggle-password]');
      if (!toggle) return;
      const inputId = toggle.getAttribute('data-toggle-password');
      const input = document.getElementById(inputId);
      if (!input) return;
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      toggle.textContent = showing ? '显示' : '隐藏';
    });
  }

  function formatSyncTime(timestamp, fromCache) {
    if (!timestamp) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    let label;
    if (diffSec < 60) label = '刚刚同步';
    else if (diffSec < 3600) label = `${Math.floor(diffSec / 60)} 分钟前`;
    else if (diffSec < 86400) label = `${Math.floor(diffSec / 3600)} 小时前`;
    else label = `${Math.floor(diffSec / 86400)} 天前`;
    return fromCache ? `缓存 · ${label}` : label;
  }

  function formatTotpCode(code) {
    const raw = String(code || '');
    if (raw.length === 6 && /^\d+$/.test(raw)) {
      return `${raw.slice(0, 3)} ${raw.slice(3)}`;
    }
    return raw;
  }

  function itemTypeIconSvg(type) {
    if (type === 3) {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>';
    }
    if (type === 2) {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>';
    }
    if (type === 4) {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>';
  }

  function itemTypeClass(type) {
    if (type === 3) return 'type-card';
    if (type === 2) return 'type-note';
    if (type === 4) return 'type-identity';
    return 'type-login';
  }

  function itemTypeName(type) {
    if (type === 3) return '支付卡';
    if (type === 2) return '安全笔记';
    if (type === 4) return '身份信息';
    return '登录';
  }

  function unionPaySvg(width, height) {
    return `<svg viewBox="0 0 36 24" width="${width}" height="${height}" aria-hidden="true">` +
      '<g transform="skewX(-12) translate(5, 0)">' +
      '<rect x="1" y="2" width="11" height="20" rx="2.5" fill="#E21836"/>' +
      '<rect x="10.5" y="2" width="11" height="20" rx="2.5" fill="#00447C"/>' +
      '<rect x="20" y="2" width="11" height="20" rx="2.5" fill="#007B84"/>' +
      '</g>' +
      '<text x="18" y="15.2" text-anchor="middle" fill="#FFFFFF" font-size="8.2" font-weight="700" font-family="-apple-system, PingFang SC, Microsoft YaHei, sans-serif">银联</text>' +
      '</svg>';
  }

  function visaSvg(width, height, withBg = true) {
    const bg = withBg
      ? '<rect x="1" y="2" width="34" height="20" rx="3.5" fill="#1A1F71"/>'
      : '';
    return `<svg viewBox="0 0 36 24" width="${width}" height="${height}" aria-hidden="true">` +
      bg +
      '<text x="18" y="15.2" text-anchor="middle" fill="#FFFFFF" font-size="10.2" font-weight="800" font-style="italic" letter-spacing="0.4" font-family="-apple-system, Helvetica Neue, Arial, sans-serif">VISA</text>' +
      '<rect x="7" y="17.5" width="22" height="1.7" rx="0.85" fill="#F7B600"/>' +
      '</svg>';
  }

  function mastercardSvg(width, height) {
    return `<svg viewBox="0 0 36 24" width="${width}" height="${height}" aria-hidden="true">` +
      '<rect x="1" y="2" width="34" height="20" rx="3.5" fill="#1F2937"/>' +
      '<circle cx="14" cy="12" r="6.5" fill="#EB001B"/>' +
      '<circle cx="22" cy="12" r="6.5" fill="#F79E1B" fill-opacity="0.88"/>' +
      '</svg>';
  }

  function amexSvg(width, height) {
    return `<svg viewBox="0 0 36 24" width="${width}" height="${height}" aria-hidden="true">` +
      '<rect x="1" y="2" width="34" height="20" rx="3.5" fill="#006FCF"/>' +
      '<text x="18" y="15" text-anchor="middle" fill="#FFFFFF" font-size="8.2" font-weight="800" letter-spacing="0.3" font-family="Arial, sans-serif">AMEX</text>' +
      '</svg>';
  }

  function discoverSvg(width, height) {
    return `<svg viewBox="0 0 36 24" width="${width}" height="${height}" aria-hidden="true">` +
      '<rect x="1" y="2" width="34" height="20" rx="3.5" fill="#EA580C"/>' +
      '<text x="18" y="15" text-anchor="middle" fill="#FFFFFF" font-size="7.6" font-weight="800" letter-spacing="0.2" font-family="Arial, sans-serif">DISC</text>' +
      '</svg>';
  }

  function jcbSvg(width, height) {
    return `<svg viewBox="0 0 36 24" width="${width}" height="${height}" aria-hidden="true">` +
      '<rect x="2" y="2" width="9.8" height="20" rx="3" fill="#0E4C96"/>' +
      '<rect x="13.1" y="2" width="9.8" height="20" rx="3" fill="#E4002B"/>' +
      '<rect x="24.2" y="2" width="9.8" height="20" rx="3" fill="#007A33"/>' +
      '<text x="6.9" y="15.5" text-anchor="middle" fill="#FFFFFF" font-size="8.5" font-weight="800" font-family="Arial, sans-serif">J</text>' +
      '<text x="18" y="15.5" text-anchor="middle" fill="#FFFFFF" font-size="8.5" font-weight="800" font-family="Arial, sans-serif">C</text>' +
      '<text x="29.1" y="15.5" text-anchor="middle" fill="#FFFFFF" font-size="8.5" font-weight="800" font-family="Arial, sans-serif">B</text>' +
      '</svg>';
  }

  function cardBrandMiniHtml(brandKey) {
    switch (brandKey) {
      case 'visa':
        return visaSvg(24, 16, true);
      case 'mastercard':
        return mastercardSvg(24, 16);
      case 'unionpay':
        return unionPaySvg(24, 16);
      case 'amex':
        return amexSvg(24, 16);
      case 'jcb':
        return jcbSvg(24, 16);
      case 'discover':
        return discoverSvg(24, 16);
      default:
        return itemTypeIconSvg(3);
    }
  }

  function cardBrandBannerHtml(brandKey, brandLabel) {
    if (brandKey === 'mastercard') {
      return `<span class="card-brand-mark"><svg viewBox="0 0 32 20" aria-hidden="true"><circle cx="12" cy="10" r="8" fill="#eb001b"/><circle cx="20" cy="10" r="8" fill="#f79e1b" fill-opacity="0.88"/></svg><span>${escapeHtml(brandLabel || 'Mastercard')}</span></span>`;
    }
    if (brandKey === 'unionpay') {
      return `<span class="card-brand-mark">${unionPaySvg(30, 20)}<span>${escapeHtml(brandLabel || '银联 UnionPay')}</span></span>`;
    }
    if (brandKey === 'visa') {
      return `<span class="card-brand-mark">${visaSvg(30, 20, false)}</span>`;
    }
    if (brandKey === 'jcb') {
      return `<span class="card-brand-mark">${jcbSvg(30, 20)}<span>${escapeHtml(brandLabel || 'JCB')}</span></span>`;
    }
    return `<span class="card-brand-mark"><span>${escapeHtml(brandLabel || '支付卡')}</span></span>`;
  }

  BWE.utils = {
    escapeHtml,
    applyDarkMode,
    initDarkMode,
    modKeyLabel,
    formatShortcutLabel,
    showToast,
    openModal,
    closeModal,
    closeAllModals,
    getOpenModalId,
    isEscapeKey,
    consumeEscapeEvent,
    bindModalDismissers,
    formatSyncTime,
    formatTotpCode,
    itemTypeIconSvg,
    itemTypeClass,
    itemTypeName,
    cardBrandMiniHtml,
    cardBrandBannerHtml
  };
})(window);
