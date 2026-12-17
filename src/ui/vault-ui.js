(function (global) {
  'use strict';

  const BWE = (global.BWE = global.BWE || {});

  function createVaultUI(ctx) {
    const {
      escapeHtml,
      eyeIconSvg,
      formatColorizedSecretHtml,
      modKeyLabel,
      formatShortcutLabel,
      showToast,
      formatSyncTime,
      formatTotpCode,
      itemTypeIconSvg,
      itemTypeClass,
      itemTypeName,
      cardBrandMiniHtml,
      cardBrandIconHtml
    } = BWE.utils;

    const LIST_BATCH_SIZE = 80;

    const vaultView = document.getElementById('view-vault');
    const categoryTabs = document.getElementById('category-tabs');
    const folderFilterEl = document.getElementById('folder-filter');
    const syncStatusPill = document.getElementById('sync-status-pill');
    const btnSync = document.getElementById('btn-sync');
    const btnSettings = document.getElementById('btn-settings');
    const btnLock = document.getElementById('btn-lock');
    const listEl = document.getElementById('vault-list');
    const emptyEl = document.getElementById('vault-empty');
    const detailPlaceholder = document.getElementById('detail-placeholder');
    const detailContent = document.getElementById('detail-content');
    const shortcutBar = document.getElementById('shortcut-bar');

    let currentQuery = '';
    let currentCategory = 'all';
    let currentFolderId = '';
    let filteredItems = [];
    let renderedCount = 0;
    let selectedId = '';
    let currentDetail = null;
    let activeItemEl = null;
    const itemElMap = new Map();
    let detailRenderTimer = null;
    let faviconBaseUrl = '';
    let currentShortcuts = { ...(ctx.services.DEFAULT_SHORTCUTS || {}) };
    const FAVICON_FAIL_CACHE_KEY = 'bwe_favicon_fail_cache_v1';
    const FAVICON_FAIL_CACHE_MAX = 300;
    const FAVICON_FAIL_TTLS_MS = [
      60 * 60 * 1000,
      24 * 60 * 60 * 1000,
      7 * 24 * 60 * 60 * 1000
    ];
    const failedFaviconHosts = new Set();
    const loadedFaviconHosts = new Set();
    const faviconFailCache = new Map(); // host -> { count, until }
    let revealedMap = new Map(); // fieldKey -> plainValue (仅当前条目有效，切换/锁定即清)
    let totpTimer = null;
    let syncing = false;

    function loadFaviconFailCache(baseUrl) {
      faviconFailCache.clear();
      if (!baseUrl) return;
      try {
        const raw = window.localStorage.getItem(FAVICON_FAIL_CACHE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.baseUrl !== baseUrl || !parsed.hosts || typeof parsed.hosts !== 'object') return;
        const now = Date.now();
        const maxKeepMs = 14 * 24 * 60 * 60 * 1000;
        for (const [host, entry] of Object.entries(parsed.hosts)) {
          if (!entry || typeof entry.until !== 'number' || typeof entry.count !== 'number') continue;
          if (now - entry.until > maxKeepMs) continue;
          faviconFailCache.set(host, { count: Math.max(1, entry.count), until: entry.until });
        }
      } catch (_) {}
    }

    function saveFaviconFailCache() {
      if (!faviconBaseUrl) return;
      try {
        const entries = Array.from(faviconFailCache.entries());
        if (entries.length > FAVICON_FAIL_CACHE_MAX) {
          entries.sort((a, b) => a[1].until - b[1].until);
          const overflow = entries.length - FAVICON_FAIL_CACHE_MAX;
          for (let i = 0; i < overflow; i += 1) {
            faviconFailCache.delete(entries[i][0]);
          }
        }
        const hosts = {};
        faviconFailCache.forEach((val, key) => {
          hosts[key] = val;
        });
        window.localStorage.setItem(FAVICON_FAIL_CACHE_KEY, JSON.stringify({
          baseUrl: faviconBaseUrl,
          hosts
        }));
      } catch (_) {}
    }

    function clearFaviconFailCache() {
      failedFaviconHosts.clear();
      faviconFailCache.clear();
      try {
        window.localStorage.removeItem(FAVICON_FAIL_CACHE_KEY);
      } catch (_) {}
    }

    function isFaviconFailed(host) {
      if (!host) return false;
      if (failedFaviconHosts.has(host)) return true;
      const entry = faviconFailCache.get(host);
      return Boolean(entry && entry.until > Date.now());
    }

    function recordFaviconFailure(host) {
      if (!host || failedFaviconHosts.has(host)) return;
      failedFaviconHosts.add(host);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const prev = faviconFailCache.get(host);
      const nextCount = (prev ? prev.count : 0) + 1;
      const ttlIdx = Math.min(nextCount - 1, FAVICON_FAIL_TTLS_MS.length - 1);
      faviconFailCache.set(host, {
        count: nextCount,
        until: Date.now() + FAVICON_FAIL_TTLS_MS[ttlIdx]
      });
      saveFaviconFailCache();
    }

    function clearFaviconFailure(host) {
      if (!host) return;
      failedFaviconHosts.delete(host);
      if (faviconFailCache.delete(host)) {
        saveFaviconFailCache();
      }
    }

    function stopTotpTimer() {
      if (totpTimer) {
        clearInterval(totpTimer);
        totpTimer = null;
      }
    }

    function clearDetailRenderTimer() {
      if (detailRenderTimer) {
        clearTimeout(detailRenderTimer);
        detailRenderTimer = null;
      }
    }

    function kbdFor(action) {
      return formatShortcutLabel(currentShortcuts[action] || '');
    }

    function renderShortcutBar() {
      const mod = modKeyLabel();
      const syncKbd = kbdFor('sync');
      const lockKbd = kbdFor('lock');
      btnSync.setAttribute('data-tip', syncKbd ? `同步密码库 (${syncKbd})` : '同步密码库');
      btnSettings.setAttribute('data-tip', `设置 (${mod},)`);
      btnLock.setAttribute('data-tip', lockKbd ? `锁定密码库 (${lockKbd})` : '锁定密码库');

      const hints = [
        [`${mod}F`, '搜索'],
        [kbdFor('fillLogin'), '填充'],
        [kbdFor('typePrimary'), '输入'],
        [`${mod}1-9`, '自定义字段'],
        [syncKbd, '同步'],
        [lockKbd, '锁定']
      ];
      shortcutBar.innerHTML = hints
        .map(([k, label]) => `<span class="shortcut-item"><span class="shortcut-key">${escapeHtml(k)}</span><span>${escapeHtml(label)}</span></span>`)
        .join('');
    }

    function updateHeaderMeta(summary) {
      const nextFaviconBaseUrl = summary?.faviconBaseUrl || '';
      if (nextFaviconBaseUrl !== faviconBaseUrl) {
        faviconBaseUrl = nextFaviconBaseUrl;
        failedFaviconHosts.clear();
        loadedFaviconHosts.clear();
        loadFaviconFailCache(faviconBaseUrl);
      }
      currentShortcuts = {
        ...(ctx.services.DEFAULT_SHORTCUTS || {}),
        ...(summary?.prefs?.shortcuts || {})
      };
      renderShortcutBar();
      const stats = summary?.stats || { total: 0, login: 0, card: 0, note: 0, identity: 0, ssh: 0, favorite: 0 };
      categoryTabs.querySelectorAll('[data-count]').forEach((el) => {
        const key = el.getAttribute('data-count');
        el.textContent = String(stats[key] ?? 0);
      });

      const sshTabBtn = categoryTabs.querySelector('[data-category="ssh"]');
      if (sshTabBtn) {
        const hasSsh = (stats.ssh || 0) > 0;
        sshTabBtn.hidden = !hasSsh;
        if (!hasSsh && currentCategory === 'ssh') {
          currentCategory = 'all';
          categoryTabs.querySelectorAll('.cat-pill').forEach((btn) => {
            btn.classList.toggle('active', btn.getAttribute('data-category') === 'all');
          });
        }
      }

      const folders = summary?.folders || [];
      const hasFolders = folders.length > 0;
      folderFilterEl.hidden = !hasFolders;
      const prev = folderFilterEl.value;
      folderFilterEl.innerHTML = '<option value="">全部文件夹</option>' +
        folders.map((f) => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.name)}</option>`).join('') +
        '<option value="__none__">无文件夹</option>';
      if (hasFolders && (prev === '__none__' || folders.some((f) => f.id === prev))) {
        folderFilterEl.value = prev;
      } else {
        folderFilterEl.value = '';
        currentFolderId = '';
      }
      syncFolderFilterTitle();

      syncStatusPill.textContent = syncing
        ? '同步中...'
        : formatSyncTime(summary?.lastSyncAt, summary?.fromCache);
    }

    function syncFolderFilterTitle() {
      if (!folderFilterEl) return;
      const opt = folderFilterEl.options[folderFilterEl.selectedIndex];
      const val = folderFilterEl.value;
      folderFilterEl.setAttribute('data-tip', val && opt ? `文件夹：${opt.textContent}` : '按文件夹筛选');
      BWE.utils.syncCustomSelect(folderFilterEl);
    }

    function renderListIconHtml(it, extraClass = '', { lazy = true } = {}) {
      const clsPrefix = extraClass ? `item-type-icon ${extraClass}` : 'item-type-icon';
      const cardBrandKey = it.cardBrandKey || (it.card && it.card.brandKey) || '';
      const faviconHost = it.faviconHost || (it.login && it.login.faviconHost) || '';
      if (it.type === 3 && cardBrandKey && cardBrandKey !== 'other') {
        return `<div class="${clsPrefix} type-card has-card-brand">${cardBrandMiniHtml(cardBrandKey)}</div>`;
      }
      if (it.type === 1 && faviconBaseUrl && faviconHost && !isFaviconFailed(faviconHost)) {
        const iconUrl = `${faviconBaseUrl}/${encodeURIComponent(faviconHost)}/icon.png`;
        const isLoaded = loadedFaviconHosts.has(faviconHost);
        const stateCls = isLoaded ? 'has-favicon' : 'is-favicon-loading';
        const skeletonSvg = isLoaded ? '' : itemTypeIconSvg(1);
        const loadingAttr = lazy ? ' loading="lazy"' : '';
        return `<div class="${clsPrefix} type-login ${stateCls}" data-fallback-type="1">${skeletonSvg}<img class="item-favicon" src="${escapeHtml(iconUrl)}" data-favicon-host="${escapeHtml(faviconHost)}"${loadingAttr} referrerpolicy="no-referrer" alt=""></div>`;
      }
      return `<div class="${clsPrefix} ${itemTypeClass(it.type)}">${itemTypeIconSvg(it.type)}</div>`;
    }

    function buildListItemHtml(it) {
      const selectedCls = it.id === selectedId ? ' selected' : '';
      const badges = [];
      if (!currentQuery.trim() && it.lastUsedAt > 0 && !it.favorite) {
        badges.push('<span class="mini-tag mini-tag-recent">常用</span>');
      }
      if (it.hasTotp) badges.push('<span class="mini-tag">2FA</span>');
      if (it.favorite) badges.push('<span class="star-mark" title="已收藏">★</span>');
      return `
        <div class="list-item${selectedCls}" role="option" aria-selected="${it.id === selectedId}" data-item-id="${escapeHtml(it.id)}">
          ${renderListIconHtml(it)}
          <div class="item-main">
            <div class="item-title-row">
              <span class="item-title">${escapeHtml(it.name)}</span>
            </div>
            <div class="item-sub">${escapeHtml(it.subtitle)}</div>
          </div>
          <div class="item-badges">${badges.join('')}</div>
        </div>
      `;
    }

    function forEachFaviconImg(host, cb) {
      if (!host) return;
      [listEl, detailContent].forEach((root) => {
        if (!root) return;
        root.querySelectorAll('img.item-favicon').forEach((img) => {
          if (img.getAttribute('data-favicon-host') === host) cb(img);
        });
      });
    }

    function applyFaviconLoaded(host, fallbackImg) {
      if (host) {
        clearFaviconFailure(host);
        loadedFaviconHosts.add(host);
      }
      const markBox = (img) => {
        const box = img.parentElement;
        if (!box) return;
        box.querySelectorAll('svg').forEach((el) => el.remove());
        box.classList.remove('is-favicon-loading');
        box.classList.add('has-favicon');
      };
      if (host) forEachFaviconImg(host, markBox);
      else if (fallbackImg) markBox(fallbackImg);
    }

    function applyFaviconFailed(host, fallbackImg) {
      if (host) {
        loadedFaviconHosts.delete(host);
        recordFaviconFailure(host);
      }
      const fallbackBox = (img) => {
        const box = img.parentElement;
        if (!box) return;
        img.remove();
        box.classList.remove('is-favicon-loading', 'has-favicon');
        if (!box.querySelector('svg')) {
          box.innerHTML = itemTypeIconSvg(Number(box.getAttribute('data-fallback-type') || 1));
        }
      };
      if (host) forEachFaviconImg(host, fallbackBox);
      else if (fallbackImg) fallbackBox(fallbackImg);
    }

    function bindFaviconFallbacks(container) {
      container.querySelectorAll('img.item-favicon').forEach((img) => {
        if (img.dataset.bound) return;
        img.dataset.bound = '1';
        const host = img.getAttribute('data-favicon-host') || '';
        const isLazy = img.getAttribute('loading') === 'lazy';

        if (img.complete && img.naturalWidth > 0) {
          applyFaviconLoaded(host, img);
          return;
        }
        if (!isLazy && img.complete && img.naturalWidth === 0) {
          applyFaviconFailed(host, img);
          return;
        }

        img.addEventListener('load', () => applyFaviconLoaded(host, img), { once: true });
        img.addEventListener('error', () => applyFaviconFailed(host, img), { once: true });
      });
    }

    function renderMoreListItems(targetCount) {
      if (renderedCount >= filteredItems.length) return;
      const nextEnd = Math.min(filteredItems.length, Math.max(targetCount || 0, renderedCount + LIST_BATCH_SIZE));
      const slice = filteredItems.slice(renderedCount, nextEnd);
      if (!slice.length) return;
      const wrapper = document.createElement('div');
      wrapper.innerHTML = slice.map(buildListItemHtml).join('');
      const frag = document.createDocumentFragment();
      while (wrapper.firstElementChild) {
        const node = wrapper.firstElementChild;
        const itemId = node.getAttribute('data-item-id');
        if (itemId) itemElMap.set(itemId, node);
        frag.appendChild(node);
      }
      listEl.appendChild(frag);
      renderedCount = nextEnd;
      bindFaviconFallbacks(listEl);
    }

    function refreshList({ resetSelection = false } = {}) {
      filteredItems = ctx.services.queryItems({
        query: currentQuery,
        category: currentCategory,
        folderId: currentFolderId
      });

      listEl.innerHTML = '';
      itemElMap.clear();
      activeItemEl = null;
      renderedCount = 0;

      if (!filteredItems.length) {
        emptyEl.hidden = false;
        selectItem('');
        return;
      }

      emptyEl.hidden = true;
      const selIdx = resetSelection ? -1 : filteredItems.findIndex((it) => it.id === selectedId);
      if (selIdx === -1) {
        selectedId = filteredItems[0].id;
      }
      const initialCount = Math.max(LIST_BATCH_SIZE, (selIdx >= 0 ? selIdx + 10 : LIST_BATCH_SIZE));
      renderMoreListItems(initialCount);
      if (resetSelection) {
        listEl.scrollTop = 0;
      }
      selectItem(selectedId);
    }

    function updateListHighlight() {
      const nextEl = selectedId ? itemElMap.get(selectedId) || null : null;
      if (activeItemEl && activeItemEl !== nextEl) {
        activeItemEl.classList.remove('selected');
        activeItemEl.setAttribute('aria-selected', 'false');
      }
      activeItemEl = nextEl;
      if (activeItemEl) {
        activeItemEl.classList.add('selected');
        activeItemEl.setAttribute('aria-selected', 'true');
        activeItemEl.scrollIntoView({ block: 'nearest' });
      }
    }

    function renderSelectedDetailNow() {
      clearDetailRenderTimer();
      stopTotpTimer();
      revealedMap.clear();

      if (!selectedId) {
        currentDetail = null;
        detailContent.hidden = true;
        detailContent.innerHTML = '';
        detailPlaceholder.hidden = false;
        return;
      }

      currentDetail = ctx.services.getItemDetail(selectedId);
      if (!currentDetail) {
        detailContent.hidden = true;
        detailPlaceholder.hidden = false;
        return;
      }

      detailPlaceholder.hidden = true;
      detailContent.hidden = false;
      renderDetail(currentDetail);
    }

    function selectItem(itemId, { deferDetail = false } = {}) {
      selectedId = itemId || '';
      updateListHighlight();

      if (deferDetail && selectedId) {
        clearDetailRenderTimer();
        detailRenderTimer = setTimeout(renderSelectedDetailNow, 45);
        return;
      }
      renderSelectedDetailNow();
    }

    function renderFieldRow({ label, kbd, value, fieldKey, sensitive, isMasked, canType, colorizeSecret, multiline, extraButtons = '' }) {
      const revealedVal = revealedMap.get(fieldKey);
      const showingPlain = !isMasked || revealedVal !== undefined;
      const displayText = showingPlain ? (revealedVal !== undefined ? revealedVal : value) : '••••••••••••';
      const valClass = `field-value${sensitive || isMasked ? ' mono' : ''}${showingPlain ? '' : ' masked'}${showingPlain && multiline ? ' multiline' : ''}`;
      const valueHtml = showingPlain && colorizeSecret
        ? formatColorizedSecretHtml(displayText)
        : escapeHtml(displayText);
      const revealLabel = showingPlain ? '隐藏' : '显示';
      const revealBtn = isMasked
        ? `<button type="button" class="action-chip action-chip-icon" data-action="reveal" data-field="${escapeHtml(fieldKey)}" title="${revealLabel}" aria-label="${revealLabel}" aria-pressed="${showingPlain}">${eyeIconSvg(showingPlain)}</button>`
        : '';
      const typeBtn = canType
        ? `<button type="button" class="action-chip" data-action="type" data-field="${escapeHtml(fieldKey)}" data-tip="直接输入到当前窗口（不经剪贴板）">输入</button>`
        : '';
      const kbdHtml = kbd ? `<span class="field-kbd">${escapeHtml(kbd)}</span>` : '';

      return `
        <div class="field-row">
          <div class="field-info">
            <div class="field-label"><span>${escapeHtml(label)}</span>${kbdHtml}</div>
            <div class="${valClass}" data-field-value="${escapeHtml(fieldKey)}">${valueHtml}</div>
          </div>
          <div class="field-actions">
            ${revealBtn}
            ${typeBtn}
            ${extraButtons}
            <button type="button" class="action-chip" data-action="copy" data-field="${escapeHtml(fieldKey)}">复制</button>
          </div>
        </div>
      `;
    }

    function refreshLiveTotp() {
      if (!currentDetail || !currentDetail.login || !currentDetail.login.hasTotp) return;
      const totp = ctx.services.getItemTotp(currentDetail.id);
      const codeEl = detailContent.querySelector('[data-totp-code]');
      const fillEl = detailContent.querySelector('[data-totp-fill]');
      const secEl = detailContent.querySelector('[data-totp-sec]');
      if (!codeEl || !fillEl || !secEl) return;

      if (!totp) {
        codeEl.textContent = '密钥无效';
        fillEl.style.width = '0%';
        secEl.textContent = '--';
        return;
      }

      const expiring = totp.remaining <= 5;
      codeEl.textContent = formatTotpCode(totp.code);
      codeEl.classList.toggle('expiring', expiring);
      fillEl.style.width = `${Math.max(4, Math.round((totp.remaining / totp.period) * 100))}%`;
      fillEl.classList.toggle('expiring', expiring);
      secEl.textContent = `${totp.remaining}s`;
    }

    function renderDetail(item) {
      const mod = modKeyLabel();
      const metaChips = [
        `<span class="meta-chip meta-chip-type ${itemTypeClass(item.type)}">${escapeHtml(itemTypeName(item.type))}</span>`
      ];
      if (item.folderName) metaChips.push(`<span class="meta-chip">📁 ${escapeHtml(item.folderName)}</span>`);
      if (item.organizationName) metaChips.push(`<span class="meta-chip">🏢 ${escapeHtml(item.organizationName)}</span>`);
      if (item.reprompt) metaChips.push('<span class="meta-chip">高敏保护</span>');

      let html = '';
      if (!(item.type === 3 && item.card)) {
        html += `
          <div class="detail-header">
            <div class="detail-header-left">
              ${renderListIconHtml(item, 'detail-item-icon', { lazy: false })}
              <div class="detail-title-wrap">
                <div class="detail-title">
                  <span>${escapeHtml(item.name)}</span>
                  ${item.favorite ? '<span class="star-mark" title="已收藏">★</span>' : ''}
                </div>
                <div class="detail-meta">${metaChips.join('')}</div>
              </div>
            </div>
          </div>
        `;
      }

      // 登录详情
      if (item.type === 1 && item.login) {
        const rows = [];
        if (item.login.username) {
          rows.push(renderFieldRow({
            label: '用户名',
            kbd: kbdFor('copyUsername'),
            value: item.login.username,
            fieldKey: 'username',
            canType: true
          }));
        }
        if (item.login.hasPassword) {
          rows.push(renderFieldRow({
            label: '密码',
            kbd: '↵',
            value: '',
            fieldKey: 'password',
            sensitive: true,
            isMasked: true,
            canType: true,
            colorizeSecret: true
          }));
        }
        if (item.login.hasTotp) {
          rows.push(`
            <div class="field-row">
              <div class="field-info">
                <div class="field-label"><span>TOTP</span><span class="field-kbd">${escapeHtml(kbdFor('copyTotp'))}</span></div>
                <div class="totp-display">
                  <span class="totp-code" data-totp-code>------</span>
                  <div class="totp-timer-wrap">
                    <div class="totp-bar"><div class="totp-bar-fill" data-totp-fill style="width:100%"></div></div>
                    <span class="totp-sec" data-totp-sec>--s</span>
                  </div>
                </div>
              </div>
              <div class="field-actions">
                <button type="button" class="action-chip" data-action="type" data-field="totp" data-tip="直接输入到当前窗口（不经剪贴板）">输入</button>
                <button type="button" class="action-chip" data-action="copy" data-field="totp">复制</button>
              </div>
            </div>
          `);
        }

        if (rows.length) {
          const canFillCreds = Boolean(item.login.username && item.login.hasPassword);
          const fillKbd = kbdFor('fillLogin');
          const fillTip = fillKbd
            ? `依次向当前窗口输入：用户名 → Tab → 密码（不经剪贴板） (${fillKbd})`
            : '依次向当前窗口输入：用户名 → Tab → 密码（不经剪贴板）';
          const fillBtnHtml = canFillCreds
            ? `<button type="button" class="action-chip" data-action="type-login" data-tip="${escapeHtml(fillTip)}">填充</button>`
            : '';
          html += `
            <div class="detail-section">
              <div class="detail-section-title detail-section-title-row">
                <span>账号凭据</span>
                ${fillBtnHtml}
              </div>
              ${rows.join('')}
            </div>
          `;
        }

        if (item.login.uris && item.login.uris.length) {
          const uriRows = item.login.uris
            .map((u, idx) => {
              const openBtn = u.openable
                ? `<button type="button" class="action-chip" data-action="open-url" data-uri-index="${idx}">打开</button>`
                : '';
              return renderFieldRow({
                label: idx === 0 ? '主网址' : `网址 ${idx + 1}`,
                kbd: idx === 0 ? kbdFor('openUrl') : '',
                value: u.uri,
                fieldKey: `uri:${idx}`,
                extraButtons: openBtn
              });
            })
            .join('');
          html += `
            <div class="detail-section">
              <div class="detail-section-title">关联网址（${item.login.uris.length}）</div>
              ${uriRows}
            </div>
          `;
        }
      }

      // 支付卡详情
      if (item.type === 3 && item.card) {
        const revealedNum = revealedMap.get('cardNumber');
        const bannerNumber = revealedNum || item.card.maskedNumber || '未填写卡号';
        const brandKey = item.card.brandKey || 'other';
        const cardExtraMeta = [];
        if (item.folderName) cardExtraMeta.push(`<span class="card-meta-pill">📁 ${escapeHtml(item.folderName)}</span>`);
        if (item.organizationName) cardExtraMeta.push(`<span class="card-meta-pill">🏢 ${escapeHtml(item.organizationName)}</span>`);
        if (item.reprompt) cardExtraMeta.push('<span class="card-meta-pill">高敏保护</span>');
        const cardMetaHtml = cardExtraMeta.length
          ? `<div class="payment-card-meta">${cardExtraMeta.join('')}</div>`
          : '';
        html += `
          <div class="payment-card-banner brand-${escapeHtml(brandKey)}">
            <div class="payment-card-top">
              <span class="card-brand-mark">
                ${cardBrandIconHtml(brandKey)}
                <span class="payment-card-title">${escapeHtml(item.name)}</span>
                ${item.favorite ? '<span class="star-mark" title="已收藏">★</span>' : ''}
              </span>
              <span class="payment-card-brand-name">${escapeHtml(item.card.brand || '支付卡')}</span>
            </div>
            ${cardMetaHtml}
            <div class="payment-card-number" data-banner-card-number>${escapeHtml(bannerNumber)}</div>
            <div class="payment-card-bottom">
              <div>
                <div class="payment-card-label">持卡人</div>
                <div>${escapeHtml(item.card.cardholderName || '--')}</div>
              </div>
              <div>
                <div class="payment-card-label">有效期</div>
                <div>${escapeHtml(item.card.expiry || '--/--')}</div>
              </div>
            </div>
          </div>
        `;

        const cardRows = [];
        if (item.card.cardholderName) {
          cardRows.push(renderFieldRow({
            label: '持卡人姓名',
            kbd: kbdFor('copyUsername'),
            value: item.card.cardholderName,
            fieldKey: 'cardholderName'
          }));
        }
        if (item.card.hasNumber) {
          cardRows.push(renderFieldRow({
            label: '卡号',
            kbd: '↵',
            value: item.card.maskedNumber,
            fieldKey: 'cardNumber',
            sensitive: true,
            isMasked: true,
            canType: true
          }));
        }
        if (item.card.expiry) {
          cardRows.push(renderFieldRow({
            label: '有效期',
            kbd: kbdFor('openUrl'),
            value: item.card.expiry,
            fieldKey: 'cardExpiry'
          }));
        }
        if (item.card.hasCode) {
          cardRows.push(renderFieldRow({
            label: '安全码 CVV',
            kbd: kbdFor('copyTotp'),
            value: '',
            fieldKey: 'cardCode',
            sensitive: true,
            isMasked: true,
            canType: true
          }));
        }
        if (cardRows.length) {
          html += `
            <div class="detail-section">
              <div class="detail-section-title">支付卡信息</div>
              ${cardRows.join('')}
            </div>
          `;
        }
      }

      // 身份信息详情
      if (item.type === 4 && item.identity) {
        const idRows = [];
        const addIf = (cond, cfg) => { if (cond) idRows.push(renderFieldRow(cfg)); };
        addIf(item.identity.fullName, { label: '姓名', kbd: kbdFor('copyUsername'), value: item.identity.fullName, fieldKey: 'idFullName' });
        addIf(item.identity.username, { label: '用户名', value: item.identity.username, fieldKey: 'idUsername' });
        addIf(item.identity.company, { label: '公司', value: item.identity.company, fieldKey: 'idCompany' });
        addIf(item.identity.email, { label: '邮箱', kbd: '↵', value: item.identity.email, fieldKey: 'idEmail' });
        addIf(item.identity.phone, { label: '电话', kbd: item.identity.email ? '' : '↵', value: item.identity.phone, fieldKey: 'idPhone' });
        addIf(item.identity.address, { label: '地址', value: item.identity.address, fieldKey: 'idAddress' });
        addIf(item.identity.hasSsn, { label: '社保 / 身份证号', value: '', fieldKey: 'idSsn', sensitive: true, isMasked: true });
        addIf(item.identity.hasPassportNumber, { label: '护照号', value: '', fieldKey: 'idPassport', sensitive: true, isMasked: true });
        addIf(item.identity.hasLicenseNumber, { label: '驾照号', value: '', fieldKey: 'idLicense', sensitive: true, isMasked: true });

        if (idRows.length) {
          html += `
            <div class="detail-section">
              <div class="detail-section-title">身份信息</div>
              ${idRows.join('')}
            </div>
          `;
        }
      }

      // SSH 密钥详情
      if (item.type === 5 && item.sshKey) {
        const sshRows = [];
        if (item.sshKey.keyFingerprint) {
          sshRows.push(renderFieldRow({
            label: '指纹',
            value: item.sshKey.keyFingerprint,
            fieldKey: 'sshFingerprint',
            sensitive: true
          }));
        }
        if (item.sshKey.publicKey) {
          sshRows.push(renderFieldRow({
            label: '公钥',
            kbd: '↵',
            value: item.sshKey.publicKey,
            fieldKey: 'sshPublicKey',
            sensitive: true
          }));
        }
        if (item.sshKey.hasPrivateKey) {
          sshRows.push(renderFieldRow({
            label: '私钥',
            value: '',
            fieldKey: 'sshPrivateKey',
            sensitive: true,
            isMasked: true,
            multiline: true
          }));
        }
        if (sshRows.length) {
          html += `
            <div class="detail-section">
              <div class="detail-section-title">SSH 密钥</div>
              ${sshRows.join('')}
            </div>
          `;
        }
      }

      // 自定义字段
      if (item.fields && item.fields.length) {
        const customRows = item.fields
          .map((f, idx) => {
            const kbd = idx < 9 ? `${mod}${idx + 1}` : '';
            const typeLabel = f.hidden ? `${f.name}（隐藏）` : f.name;
            const isHiddenVal = Boolean(f.hidden && f.hasValue);
            return renderFieldRow({
              label: typeLabel,
              kbd,
              value: f.hidden ? '' : (f.value || '（空）'),
              fieldKey: `custom:${idx}`,
              sensitive: f.hidden,
              isMasked: isHiddenVal,
              canType: isHiddenVal,
              colorizeSecret: isHiddenVal
            });
          })
          .join('');
        html += `
          <div class="detail-section">
            <div class="detail-section-title">自定义字段（${item.fields.length}）</div>
            ${customRows}
          </div>
        `;
      }

      // 备注
      if (item.notes) {
        const noteKbd = item.type === 2 ? '<span class="field-kbd">↵</span>' : '';
        html += `
          <div class="detail-section">
            <div class="detail-section-title" style="display:flex;justify-content:space-between;align-items:center;">
              <span style="display:inline-flex;align-items:center;gap:6px;">备注${noteKbd}</span>
              <button type="button" class="action-chip" data-action="copy" data-field="notes">复制备注</button>
            </div>
            <div class="notes-body">${escapeHtml(item.notes)}</div>
          </div>
        `;
      }

      detailContent.innerHTML = html;
      bindFaviconFallbacks(detailContent);

      if (item.type === 1 && item.login && item.login.hasTotp) {
        refreshLiveTotp();
        totpTimer = setInterval(refreshLiveTotp, 1000);
      }
    }

    function copyField(fieldKey, options = {}) {
      if (!selectedId) return;
      try {
        const res = ctx.services.copyItemField(selectedId, fieldKey, options);
        refreshList({ resetSelection: false });
        const clearNote = res.clearAfterSeconds > 0 ? `（${res.clearAfterSeconds}秒后清空）` : '';
        showToast(`已复制${res.label}${clearNote}`);
      } catch (err) {
        showToast(err.message || '复制失败', { isError: true });
      }
    }

    function typeField(fieldKey) {
      if (!selectedId) return;
      try {
        const res = ctx.services.typeItemField(selectedId, fieldKey);
        refreshList({ resetSelection: false });
        showToast(`已直接输入${res.label}`);
      } catch (err) {
        showToast(err.message || '直接输入失败', { isError: true });
      }
    }

    async function typeLoginCredentials() {
      if (!selectedId) return;
      try {
        await ctx.services.typeLoginCredentials(selectedId);
        refreshList({ resetSelection: false });
        showToast('已依次输入用户名和密码');
      } catch (err) {
        showToast(err.message || '填充失败', { isError: true });
      }
    }

    function toggleReveal(fieldKey) {
      if (!selectedId || !currentDetail) return;
      if (revealedMap.has(fieldKey)) {
        revealedMap.delete(fieldKey);
      } else {
        try {
          const revealed = ctx.services.revealItemField(selectedId, fieldKey);
          revealedMap.set(fieldKey, revealed.value);
        } catch (err) {
          showToast(err.message || '无法显示字段', { isError: true });
          return;
        }
      }
      renderDetail(currentDetail);
    }

    function openUri(index = 0) {
      if (!selectedId) return;
      try {
        ctx.services.openItemUrl(selectedId, index);
        showToast('已在默认浏览器打开网址');
      } catch (err) {
        showToast(err.message || '无法打开网址', { isError: true });
      }
    }

    function moveSelection(delta, options = {}) {
      if (!filteredItems.length) return;
      const idx = filteredItems.findIndex((it) => it.id === selectedId);
      const next = idx === -1 ? 0 : Math.max(0, Math.min(filteredItems.length - 1, idx + delta));
      if (next >= renderedCount) {
        renderMoreListItems(next + LIST_BATCH_SIZE);
      }
      if (filteredItems[next].id !== selectedId) {
        selectItem(filteredItems[next].id, options);
      }
    }

    async function triggerSync(silent = false) {
      if (syncing) return;
      syncing = true;
      btnSync.disabled = true;
      btnSync.classList.add('is-spinning');
      syncStatusPill.textContent = '同步中...';
      try {
        const summary = await ctx.services.syncNow();
        if (!silent) clearFaviconFailCache();
        updateHeaderMeta(summary);
        refreshList();
        if (!silent) showToast(`同步完成，共 ${summary.stats.total} 条记录`);
      } catch (err) {
        if (!silent) {
          showToast(err.message || '同步失败', { isError: true });
        }
      } finally {
        syncing = false;
        btnSync.disabled = false;
        btnSync.classList.remove('is-spinning');
        const latest = ctx.services.getStatusSummary();
        syncStatusPill.textContent = formatSyncTime(latest?.lastSyncAt, latest?.fromCache);
      }
    }

    function show(summary, { skipRefresh = false } = {}) {
      vaultView.hidden = false;
      updateHeaderMeta(summary);
      renderShortcutBar();
      if (!skipRefresh) {
        refreshList();
      }
    }

    function hide() {
      BWE.utils.closeActiveCustomSelect();
      clearDetailRenderTimer();
      stopTotpTimer();
      revealedMap.clear();
      currentDetail = null;
      selectedId = '';
      activeItemEl = null;
      itemElMap.clear();
      filteredItems = [];
      listEl.innerHTML = '';
      detailContent.innerHTML = '';
      vaultView.hidden = true;
    }

    const CATEGORY_ORDER = ['all', 'login', 'card', 'note', 'identity', 'ssh', 'favorite'];

    function getVisibleCategories() {
      return CATEGORY_ORDER.filter((cat) => {
        const btn = categoryTabs.querySelector(`[data-category="${cat}"]`);
        return btn && !btn.hidden;
      });
    }

    function setFilters({ category, folderId, query } = {}) {
      if (category !== undefined) {
        currentCategory = category || 'all';
        categoryTabs.querySelectorAll('.cat-pill').forEach((btn) => {
          btn.classList.toggle('active', btn.getAttribute('data-category') === currentCategory);
        });
      }
      if (folderId !== undefined) {
        currentFolderId = String(folderId || '');
        if (folderFilterEl) {
          folderFilterEl.value = currentFolderId;
          syncFolderFilterTitle();
        }
      }
      if (query !== undefined) {
        currentQuery = String(query || '');
      }
      refreshList({ resetSelection: category !== undefined || folderId !== undefined });
    }

    function setCategory(category) {
      setFilters({ category });
    }

    function cycleCategory(delta) {
      const visible = getVisibleCategories();
      if (!visible.length) return;
      const idx = visible.indexOf(currentCategory);
      const next = idx === -1 ? 0 : (idx + delta + visible.length) % visible.length;
      setCategory(visible[next]);
    }

    function setQuery(query) {
      const next = String(query || '');
      if (next === currentQuery) return;
      currentQuery = next;
      refreshList();
    }

    listEl.addEventListener('scroll', () => {
      if (renderedCount >= filteredItems.length) return;
      if (listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 120) {
        renderMoreListItems(renderedCount + LIST_BATCH_SIZE);
      }
    });

    // Event bindings
    categoryTabs.addEventListener('click', (event) => {
      const btn = event.target.closest('.cat-pill');
      if (!btn) return;
      btn.blur();
      setCategory(btn.getAttribute('data-category'));
    });

    folderFilterEl.addEventListener('change', () => {
      currentFolderId = folderFilterEl.value;
      syncFolderFilterTitle();
      refreshList({ resetSelection: true });
    });

    listEl.addEventListener('click', (event) => {
      const itemEl = event.target.closest('.list-item');
      if (!itemEl) return;
      selectItem(itemEl.getAttribute('data-item-id'));
    });

    listEl.addEventListener('dblclick', (event) => {
      const itemEl = event.target.closest('.list-item');
      if (!itemEl) return;
      selectItem(itemEl.getAttribute('data-item-id'));
      copyField('primary');
    });

    detailContent.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      const field = btn.getAttribute('data-field');
      if (action === 'copy') copyField(field);
      else if (action === 'type') typeField(field);
      else if (action === 'type-login') typeLoginCredentials();
      else if (action === 'reveal') toggleReveal(field);
      else if (action === 'open-url') openUri(Number(btn.getAttribute('data-uri-index') || 0));
    });

    btnSync.addEventListener('click', () => triggerSync(false));
    btnSettings.addEventListener('click', () => ctx.openSettings());
    btnLock.addEventListener('click', () => ctx.lockNow());

    function togglePrimaryReveal() {
      if (!selectedId || !currentDetail) return;
      if (currentDetail.type === 1 && currentDetail.login && currentDetail.login.hasPassword) {
        toggleReveal('password');
      } else if (currentDetail.type === 3 && currentDetail.card && currentDetail.card.hasNumber) {
        toggleReveal('cardNumber');
      } else if (currentDetail.type === 4 && currentDetail.identity && currentDetail.identity.hasSsn) {
        toggleReveal('idSsn');
      } else if (currentDetail.type === 5 && currentDetail.sshKey && currentDetail.sshKey.hasPrivateKey) {
        toggleReveal('sshPrivateKey');
      } else if (currentDetail.fields) {
        const hiddenIdx = currentDetail.fields.findIndex((f) => f.hidden && f.hasValue);
        if (hiddenIdx >= 0) toggleReveal(`custom:${hiddenIdx}`);
      }
    }

    function clearRevealed() {
      if (!revealedMap.size) return;
      revealedMap.clear();
      if (currentDetail && !vaultView.hidden) {
        renderDetail(currentDetail);
      }
    }

    return {
      show,
      hide,
      setFilters,
      setCategory,
      cycleCategory,
      getQuery: () => currentQuery,
      setQuery,
      refreshList,
      updateHeaderMeta,
      moveSelection,
      copyField,
      typeField,
      typeLoginCredentials,
      openUri,
      triggerSync,
      togglePrimaryReveal,
      clearRevealed,
      getShortcuts: () => currentShortcuts,
      getSelectedDetail: () => {
        if (detailRenderTimer) renderSelectedDetailNow();
        return currentDetail;
      },
      isVisible: () => !vaultView.hidden
    };
  }

  BWE.createVaultUI = createVaultUI;
})(window);
