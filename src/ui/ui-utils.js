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
    closeActiveCustomSelect();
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
    closeActiveCustomSelect();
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

  let modalCloseHandler = null;

  function setModalCloseHandler(handler) {
    modalCloseHandler = typeof handler === 'function' ? handler : null;
  }

  function closeModal(modalId) {
    closeActiveCustomSelect();
    const el = document.getElementById(modalId);
    if (!el || el.hidden) return;
    el.hidden = true;
    if (modalCloseHandler) {
      queueMicrotask(() => {
        if (!getOpenModalId()) {
          modalCloseHandler(modalId);
        }
      });
    }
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

  const EYE_OPEN_SVG =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>' +
    '<circle cx="12" cy="12" r="3"/>' +
    '</svg>';

  const EYE_OFF_SVG =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/>' +
    '<path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/>' +
    '<line x1="1" y1="1" x2="23" y2="23"/>' +
    '</svg>';

  function eyeIconSvg(showing) {
    return showing ? EYE_OFF_SVG : EYE_OPEN_SVG;
  }

  function syncPasswordToggleBtn(toggle, showing) {
    if (!toggle) return;
    const label = showing ? '隐藏' : '显示';
    toggle.innerHTML = eyeIconSvg(showing);
    toggle.setAttribute('aria-pressed', String(showing));
    toggle.setAttribute('aria-label', label);
    toggle.setAttribute('data-tip', label);
    if (BWE.tip && typeof BWE.tip.refreshTip === 'function') BWE.tip.refreshTip();
  }

  function resetPasswordToggles(root = document) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    root.querySelectorAll('[data-toggle-password]').forEach((toggle) => {
      const inputId = toggle.getAttribute('data-toggle-password');
      const input = document.getElementById(inputId);
      if (input && input.type !== 'password') {
        input.type = 'password';
      }
      syncPasswordToggleBtn(toggle, false);
    });
  }

  function formatColorizedSecretHtml(value) {
    return Array.from(String(value ?? ''))
      .map((ch) => {
        const escaped = escapeHtml(ch);
        if (/[0-9]/.test(ch)) return `<span class="pw-digit">${escaped}</span>`;
        if (/[A-Za-z\s]/.test(ch)) return escaped;
        return `<span class="pw-symbol">${escaped}</span>`;
      })
      .join('');
  }

  const SELECT_CHEVRON_SVG =
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<polyline points="6 9 12 15 18 9"/>' +
    '</svg>';

  const SELECT_CHECK_SVG =
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<polyline points="20 6 9 17 4 12"/>' +
    '</svg>';

  const customSelectMap = new WeakMap();
  let activeCustomSelect = null;
  let customSelectGlobalBound = false;

  function closeActiveCustomSelect(options = {}) {
    if (activeCustomSelect) {
      activeCustomSelect.close(options);
    }
  }

  function ensureCustomSelectGlobalListeners() {
    if (customSelectGlobalBound) return;
    customSelectGlobalBound = true;

    window.addEventListener('keydown', (event) => {
      if (!activeCustomSelect) return;
      if (isEscapeKey(event)) {
        consumeEscapeEvent(event);
        activeCustomSelect.close({ restoreFocus: true });
        return;
      }
      if (event.key === 'ArrowDown') {
        stopKeyEvent(event);
        activeCustomSelect.moveHighlight(1);
        return;
      }
      if (event.key === 'ArrowUp') {
        stopKeyEvent(event);
        activeCustomSelect.moveHighlight(-1);
        return;
      }
      if (event.key === 'Home') {
        stopKeyEvent(event);
        activeCustomSelect.setHighlight(0);
        return;
      }
      if (event.key === 'End') {
        stopKeyEvent(event);
        activeCustomSelect.setHighlight(-1);
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        stopKeyEvent(event);
        activeCustomSelect.selectHighlighted();
        return;
      }
      if (event.key === 'Tab') {
        activeCustomSelect.close({ restoreFocus: false });
      }
    }, true);

    document.addEventListener('mousedown', (event) => {
      if (!activeCustomSelect) return;
      if (activeCustomSelect.wrapper.contains(event.target) || activeCustomSelect.menu.contains(event.target)) {
        return;
      }
      activeCustomSelect.close({ restoreFocus: false });
    });

    window.addEventListener('resize', () => {
      closeActiveCustomSelect({ restoreFocus: false });
    });

    window.addEventListener('blur', () => {
      closeActiveCustomSelect({ restoreFocus: false });
    });

    document.addEventListener('scroll', (event) => {
      if (!activeCustomSelect) return;
      if (activeCustomSelect.menu.contains(event.target)) return;
      closeActiveCustomSelect({ restoreFocus: false });
    }, true);
  }

  function enhanceSelect(selectEl) {
    if (!selectEl || selectEl.tagName !== 'SELECT') return null;
    if (customSelectMap.has(selectEl)) {
      const existing = customSelectMap.get(selectEl);
      existing.sync();
      return existing;
    }

    ensureCustomSelectGlobalListeners();

    const isFolder = selectEl.classList.contains('folder-select');
    const isSmall = selectEl.classList.contains('form-control-sm');
    const isControl = selectEl.classList.contains('form-control');

    const wrapper = document.createElement('div');
    wrapper.className = 'custom-select';
    if (isFolder) wrapper.classList.add('custom-select-folder');
    if (isControl) wrapper.classList.add('custom-select-control');
    if (isSmall) wrapper.classList.add('custom-select-sm');

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'custom-select-trigger';
    if (isFolder) trigger.classList.add('folder-select');
    if (isControl) trigger.classList.add('form-control');
    if (isSmall) trigger.classList.add('form-control-sm');
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    if (selectEl.getAttribute('aria-label')) {
      trigger.setAttribute('aria-label', selectEl.getAttribute('aria-label'));
    }

    const valueSpan = document.createElement('span');
    valueSpan.className = 'custom-select-value';

    const chevronSpan = document.createElement('span');
    chevronSpan.className = 'custom-select-chevron';
    chevronSpan.setAttribute('aria-hidden', 'true');
    chevronSpan.innerHTML = SELECT_CHEVRON_SVG;

    trigger.appendChild(valueSpan);
    trigger.appendChild(chevronSpan);

    const menu = document.createElement('div');
    menu.className = 'custom-select-menu';
    if (isFolder) menu.classList.add('custom-select-menu-compact');
    menu.setAttribute('role', 'listbox');
    menu.hidden = true;

    selectEl.parentNode.insertBefore(wrapper, selectEl);
    wrapper.appendChild(selectEl);
    wrapper.appendChild(trigger);

    selectEl.classList.add('custom-select-native');
    selectEl.tabIndex = -1;
    selectEl.setAttribute('aria-hidden', 'true');

    let isOpen = false;
    let highlightIndex = -1;

    function getEnabledIndices() {
      const indices = [];
      for (let i = 0; i < selectEl.options.length; i += 1) {
        if (!selectEl.options[i].disabled) indices.push(i);
      }
      return indices;
    }

    function sync() {
      const opt = selectEl.options[selectEl.selectedIndex] || selectEl.options[0];
      valueSpan.textContent = opt ? opt.textContent : '';
      trigger.disabled = Boolean(selectEl.disabled);
      wrapper.hidden = Boolean(selectEl.hidden);
      if (selectEl.hidden && isOpen) {
        close({ restoreFocus: false });
      }
      const tipText = selectEl.getAttribute('data-tip') || selectEl.title;
      if (tipText) {
        trigger.setAttribute('data-tip', tipText);
      } else {
        trigger.removeAttribute('data-tip');
      }
      if (isOpen) {
        renderMenu();
        positionMenu();
      }
    }

    function renderMenu() {
      const options = Array.from(selectEl.options);
      const selectedIdx = selectEl.selectedIndex;
      menu.innerHTML = options.map((opt, idx) => {
        const selected = idx === selectedIdx;
        const highlighted = idx === highlightIndex;
        const cls = [
          'custom-select-option',
          selected ? 'is-selected' : '',
          highlighted ? 'is-highlighted' : '',
          opt.disabled ? 'is-disabled' : ''
        ].filter(Boolean).join(' ');
        const text = escapeHtml(opt.textContent || '');
        return `<button type="button" class="${cls}" role="option" data-option-index="${idx}" aria-selected="${selected}"${opt.disabled ? ' disabled' : ''}>` +
          `<span class="custom-select-option-label">${text}</span>` +
          `<span class="custom-select-option-check" aria-hidden="true">${selected ? SELECT_CHECK_SVG : ''}</span>` +
          '</button>';
      }).join('');
    }

    function updateHighlightClass() {
      const buttons = menu.querySelectorAll('.custom-select-option');
      buttons.forEach((btn, idx) => {
        const active = idx === highlightIndex;
        btn.classList.toggle('is-highlighted', active);
        if (active) {
          btn.scrollIntoView({ block: 'nearest' });
        }
      });
    }

    function positionMenu() {
      const rect = trigger.getBoundingClientRect();
      const viewportW = window.innerWidth;
      const viewportH = window.innerHeight;
      const margin = 8;

      if (isFolder) {
        menu.style.width = 'auto';
        menu.style.minWidth = `${Math.max(Math.ceil(rect.width), 156)}px`;
        menu.style.maxWidth = `${Math.min(260, viewportW - margin * 2)}px`;
      } else if (isSmall) {
        menu.style.width = 'auto';
        menu.style.minWidth = `${Math.ceil(rect.width)}px`;
        menu.style.maxWidth = `${Math.min(280, viewportW - margin * 2)}px`;
      } else {
        menu.style.width = `${Math.ceil(rect.width)}px`;
        menu.style.minWidth = `${Math.ceil(rect.width)}px`;
        menu.style.maxWidth = `${viewportW - margin * 2}px`;
      }

      menu.style.maxHeight = '260px';
      menu.style.visibility = 'hidden';
      menu.hidden = false;

      const menuW = menu.offsetWidth;
      const menuH = menu.offsetHeight;

      let left = rect.left;
      if (left + menuW > viewportW - margin) {
        left = rect.right - menuW;
      }
      left = Math.max(margin, Math.min(left, viewportW - menuW - margin));

      const spaceBelow = viewportH - rect.bottom - margin - 4;
      const spaceAbove = rect.top - margin - 4;
      const openAbove = spaceBelow < Math.min(menuH, 180) && spaceAbove > spaceBelow;

      let top;
      let maxH;
      if (openAbove) {
        maxH = Math.max(96, Math.min(260, spaceAbove));
        const usedH = Math.min(menuH, maxH);
        top = Math.max(margin, rect.top - usedH - 4);
        menu.classList.add('is-above');
      } else {
        maxH = Math.max(96, Math.min(260, spaceBelow));
        top = rect.bottom + 4;
        menu.classList.remove('is-above');
      }

      menu.style.left = `${Math.round(left)}px`;
      menu.style.top = `${Math.round(top)}px`;
      menu.style.maxHeight = `${Math.floor(maxH)}px`;
      menu.style.visibility = '';
    }

    function open() {
      if (isOpen || selectEl.disabled) return;
      if (activeCustomSelect && activeCustomSelect !== instance) {
        activeCustomSelect.close({ restoreFocus: false });
      }
      if (!menu.parentNode) {
        document.body.appendChild(menu);
      }
      isOpen = true;
      activeCustomSelect = instance;
      highlightIndex = selectEl.selectedIndex >= 0 ? selectEl.selectedIndex : 0;
      renderMenu();
      positionMenu();
      wrapper.classList.add('is-open');
      trigger.setAttribute('aria-expanded', 'true');
      const selectedBtn = menu.querySelector('.custom-select-option.is-selected');
      if (selectedBtn) {
        selectedBtn.scrollIntoView({ block: 'nearest' });
      }
    }

    function close({ restoreFocus = false } = {}) {
      if (!isOpen) return;
      isOpen = false;
      if (activeCustomSelect === instance) {
        activeCustomSelect = null;
      }
      menu.hidden = true;
      wrapper.classList.remove('is-open');
      trigger.setAttribute('aria-expanded', 'false');
      if (restoreFocus) {
        if (isFolder) trigger.blur();
        else trigger.focus({ preventScroll: true });
      }
    }

    function selectIndex(idx) {
      const opt = selectEl.options[idx];
      if (!opt || opt.disabled) return;
      const changed = selectEl.selectedIndex !== idx;
      selectEl.selectedIndex = idx;
      sync();
      close({ restoreFocus: !isFolder });
      if (isFolder) {
        trigger.blur();
      }
      if (changed) {
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }

    function moveHighlight(delta) {
      const enabled = getEnabledIndices();
      if (!enabled.length) return;
      const pos = enabled.indexOf(highlightIndex);
      const nextPos = pos === -1
        ? (delta > 0 ? 0 : enabled.length - 1)
        : (pos + delta + enabled.length) % enabled.length;
      highlightIndex = enabled[nextPos];
      updateHighlightClass();
    }

    function setHighlight(target) {
      const enabled = getEnabledIndices();
      if (!enabled.length) return;
      highlightIndex = target < 0 ? enabled[enabled.length - 1] : enabled[Math.min(target, enabled.length - 1)];
      updateHighlightClass();
    }

    function selectHighlighted() {
      if (highlightIndex >= 0 && highlightIndex < selectEl.options.length) {
        selectIndex(highlightIndex);
      } else {
        close({ restoreFocus: !isFolder });
      }
    }

    trigger.addEventListener('click', () => {
      if (isOpen) close({ restoreFocus: false });
      else open();
    });

    trigger.addEventListener('keydown', (event) => {
      if (isOpen) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        stopKeyEvent(event);
        open();
      }
    });

    menu.addEventListener('mousedown', (event) => {
      event.preventDefault();
    });

    menu.addEventListener('click', (event) => {
      const btn = event.target.closest('.custom-select-option');
      if (!btn) return;
      const idx = Number(btn.getAttribute('data-option-index'));
      if (!Number.isNaN(idx)) {
        selectIndex(idx);
      }
    });

    menu.addEventListener('mousemove', (event) => {
      const btn = event.target.closest('.custom-select-option');
      if (!btn) return;
      const idx = Number(btn.getAttribute('data-option-index'));
      if (!Number.isNaN(idx) && idx !== highlightIndex) {
        highlightIndex = idx;
        menu.querySelectorAll('.custom-select-option').forEach((el, i) => {
          el.classList.toggle('is-highlighted', i === highlightIndex);
        });
      }
    });

    selectEl.addEventListener('change', sync);
    selectEl.addEventListener('focus', () => {
      trigger.focus();
    });

    const instance = {
      wrapper,
      trigger,
      menu,
      sync,
      open,
      close,
      moveHighlight,
      setHighlight,
      selectHighlighted
    };

    customSelectMap.set(selectEl, instance);
    sync();
    return instance;
  }

  function syncCustomSelect(selectEl) {
    if (!selectEl) return;
    const instance = customSelectMap.get(selectEl);
    if (instance) {
      instance.sync();
    }
  }

  function initCustomSelects(root = document) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    root.querySelectorAll('select').forEach((el) => enhanceSelect(el));
  }

  function bindModalDismissers() {
    ensureCustomSelectGlobalListeners();
    initCustomSelects(document);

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
      const nextShowing = input.type === 'password';
      input.type = nextShowing ? 'text' : 'password';
      syncPasswordToggleBtn(toggle, nextShowing);
    });

    resetPasswordToggles(document);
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
    if (type === 5) {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>';
  }

  function itemTypeClass(type) {
    if (type === 3) return 'type-card';
    if (type === 2) return 'type-note';
    if (type === 4) return 'type-identity';
    if (type === 5) return 'type-ssh';
    return 'type-login';
  }

  function itemTypeName(type) {
    if (type === 3) return '支付卡';
    if (type === 2) return '安全笔记';
    if (type === 4) return '身份信息';
    if (type === 5) return 'SSH 密钥';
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

  function cardBrandIconHtml(brandKey) {
    if (brandKey === 'mastercard') {
      return '<svg viewBox="0 0 32 20" aria-hidden="true"><circle cx="12" cy="10" r="8" fill="#eb001b"/><circle cx="20" cy="10" r="8" fill="#f79e1b" fill-opacity="0.88"/></svg>';
    }
    if (brandKey === 'unionpay') return unionPaySvg(30, 20);
    if (brandKey === 'visa') return visaSvg(30, 20, false);
    if (brandKey === 'amex') return amexSvg(30, 20);
    if (brandKey === 'jcb') return jcbSvg(30, 20);
    if (brandKey === 'discover') return discoverSvg(30, 20);
    return '';
  }

  BWE.utils = {
    escapeHtml,
    eyeIconSvg,
    formatColorizedSecretHtml,
    resetPasswordToggles,
    applyDarkMode,
    initDarkMode,
    modKeyLabel,
    formatShortcutLabel,
    showToast,
    openModal,
    closeModal,
    closeAllModals,
    setModalCloseHandler,
    getOpenModalId,
    isEscapeKey,
    consumeEscapeEvent,
    bindModalDismissers,
    enhanceSelect,
    syncCustomSelect,
    closeActiveCustomSelect,
    formatSyncTime,
    formatTotpCode,
    itemTypeIconSvg,
    itemTypeClass,
    itemTypeName,
    cardBrandMiniHtml,
    cardBrandIconHtml
  };
})(window);
