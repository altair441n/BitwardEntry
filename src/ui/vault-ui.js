(function (global) {
  'use strict';

  const BWE = (global.BWE = global.BWE || {});

  function createVaultUI(ctx) {
    const {
      escapeHtml,
      modKeyLabel,
      formatShortcutLabel,
      showToast,
      formatSyncTime,
      formatTotpCode,
      itemTypeIconSvg,
      itemTypeClass,
      itemTypeName,
      cardBrandMiniHtml,
      cardBrandBannerHtml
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
    let faviconBaseUrl = '';
    let currentShortcuts = { ...(ctx.services.DEFAULT_SHORTCUTS || {}) };
    const failedFaviconHosts = new Set();
    let revealedMap = new Map(); // fieldKey -> plainValue (仅当前条目有效，切换/锁定即清)
    let totpTimer = null;
    let syncing = false;

    function stopTotpTimer() {
      if (totpTimer) {
        clearInterval(totpTimer);
        totpTimer = null;
      }
    }

    function kbdFor(action) {
      return formatShortcutLabel(currentShortcuts[action] || '');
    }

    function renderShortcutBar() {
      const mod = modKeyLabel();
      const syncKbd = kbdFor('sync');
      const lockKbd = kbdFor('lock');
      btnSync.title = syncKbd ? `同步密码库 (${syncKbd})` : '同步密码库';
      btnSettings.title = `设置 (${mod},)`;
      btnLock.title = lockKbd ? `锁定密码库 (${lockKbd})` : '锁定密码库';

      const hints = [
        [`${mod}F`, '搜索'],
        [kbdFor('typePrimary'), '直接输入'],
        [`${mod}1-9`, '自定义字段'],
        [syncKbd, '同步'],
        [lockKbd, '锁定']
      ];
      shortcutBar.innerHTML = hints
        .map(([k, label]) => `<span class="shortcut-item"><span class="shortcut-key">${escapeHtml(k)}</span><span>${escapeHtml(label)}</span></span>`)
        .join('');
    }

    function updateHeaderMeta(summary) {
      faviconBaseUrl = summary?.faviconBaseUrl || '';
      currentShortcuts = {
        ...(ctx.services.DEFAULT_SHORTCUTS || {}),
        ...(summary?.prefs?.shortcuts || {})
      };
      renderShortcutBar();
      const stats = summary?.stats || { total: 0, login: 0, card: 0, note: 0, identity: 0, favorite: 0 };
      categoryTabs.querySelectorAll('[data-count]').forEach((el) => {
        const key = el.getAttribute('data-count');
        el.textContent = String(stats[key] ?? 0);
      });

      const folders = summary?.folders || [];
      const prev = folderFilterEl.value;
      folderFilterEl.innerHTML = '<option value="">全部文件夹</option>' +
        folders.map((f) => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.name)}</option>`).join('');
      if (folders.some((f) => f.id === prev)) {
        folderFilterEl.value = prev;
      } else {
        folderFilterEl.value = '';
        currentFolderId = '';
      }

      syncStatusPill.textContent = syncing
        ? '同步中...'
        : formatSyncTime(summary?.lastSyncAt, summary?.fromCache);
    }

    function renderListIconHtml(it) {
      if (it.type === 3 && it.cardBrandKey && it.cardBrandKey !== 'other') {
        return `<div class="item-type-icon type-card has-card-brand">${cardBrandMiniHtml(it.cardBrandKey)}</div>`;
      }
      if (it.type === 1 && faviconBaseUrl && it.faviconHost && !failedFaviconHosts.has(it.faviconHost)) {
        const iconUrl = `${faviconBaseUrl}/${encodeURIComponent(it.faviconHost)}/icon.png`;
        return `<div class="item-type-icon type-login has-favicon" data-fallback-type="1"><img class="item-favicon" src="${escapeHtml(iconUrl)}" data-favicon-host="${escapeHtml(it.faviconHost)}" loading="lazy" referrerpolicy="no-referrer" alt=""></div>`;
      }
      return `<div class="item-type-icon ${itemTypeClass(it.type)}">${itemTypeIconSvg(it.type)}</div>`;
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

    function bindFaviconFallbacks(container) {
      container.querySelectorAll('img.item-favicon').forEach((img) => {
        if (img.dataset.bound) return;
        img.dataset.bound = '1';
        img.addEventListener('error', () => {
          const host = img.getAttribute('data-favicon-host');
          if (host) failedFaviconHosts.add(host);
          const box = img.parentElement;
          if (box) {
            box.classList.remove('has-favicon');
            box.innerHTML = itemTypeIconSvg(Number(box.getAttribute('data-fallback-type') || 1));
          }
        }, { once: true });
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
        frag.appendChild(wrapper.firstElementChild);
      }
      listEl.appendChild(frag);
      renderedCount = nextEnd;
      bindFaviconFallbacks(listEl);
    }

    function refreshList() {
      filteredItems = ctx.services.queryItems({
        query: currentQuery,
        category: currentCategory,
        folderId: currentFolderId
      });

      listEl.innerHTML = '';
      renderedCount = 0;

      if (!filteredItems.length) {
        emptyEl.hidden = false;
        selectItem('');
        return;
      }

      emptyEl.hidden = true;
      const selIdx = filteredItems.findIndex((it) => it.id === selectedId);
      if (selIdx === -1) {
        selectedId = filteredItems[0].id;
      }
      const initialCount = Math.max(LIST_BATCH_SIZE, (selIdx >= 0 ? selIdx + 10 : LIST_BATCH_SIZE));
      renderMoreListItems(initialCount);
      selectItem(selectedId);
    }

    function updateListHighlight() {
      listEl.querySelectorAll('.list-item').forEach((el) => {
        const isSel = el.getAttribute('data-item-id') === selectedId;
        el.classList.toggle('selected', isSel);
        el.setAttribute('aria-selected', String(isSel));
        if (isSel) {
          el.scrollIntoView({ block: 'nearest' });
        }
      });
    }

    function selectItem(itemId) {
      stopTotpTimer();
      revealedMap.clear();
      selectedId = itemId || '';
      updateListHighlight();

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

    function renderFieldRow({ label, kbd, value, fieldKey, sensitive, isMasked, canType, extraButtons = '' }) {
      const revealedVal = revealedMap.get(fieldKey);
      const showingPlain = !isMasked || revealedVal !== undefined;
      const displayText = showingPlain ? (revealedVal !== undefined ? revealedVal : value) : '••••••••••••';
      const valClass = `field-value${sensitive || isMasked ? ' mono' : ''}${showingPlain ? '' : ' masked'}`;
      const revealBtn = isMasked
        ? `<button type="button" class="action-chip" data-action="reveal" data-field="${escapeHtml(fieldKey)}">${showingPlain ? '隐藏' : '显示'}</button>`
        : '';
      const typeBtn = canType
        ? `<button type="button" class="action-chip" data-action="type" data-field="${escapeHtml(fieldKey)}" title="直接输入到当前窗口（不经剪贴板）">直接输入</button>`
        : '';
      const kbdHtml = kbd ? `<span class="field-kbd">${escapeHtml(kbd)}</span>` : '';

      return `
        <div class="field-row">
          <div class="field-info">
            <div class="field-label"><span>${escapeHtml(label)}</span>${kbdHtml}</div>
            <div class="${valClass}" data-field-value="${escapeHtml(fieldKey)}">${escapeHtml(displayText)}</div>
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
      const metaChips = [`<span class="meta-chip">${escapeHtml(itemTypeName(item.type))}</span>`];
      if (item.folderName) metaChips.push(`<span class="meta-chip">📁 ${escapeHtml(item.folderName)}</span>`);
      if (item.organizationName) metaChips.push(`<span class="meta-chip">🏢 ${escapeHtml(item.organizationName)}</span>`);
      if (item.reprompt) metaChips.push('<span class="meta-chip">高敏保护</span>');

      const primaryBtnText =
        item.type === 1 ? '复制密码' :
        item.type === 3 ? '复制卡号' :
        item.type === 2 ? '复制笔记' : '复制主信息';
      const hasOpenableUrl = Boolean(
        item.type === 1 &&
        item.login &&
        item.login.uris &&
        item.login.uris[0] &&
        item.login.uris[0].openable
      );
      const openUrlBtnHtml = hasOpenableUrl
        ? '<button type="button" class="btn btn-secondary btn-sm" data-action="open-url" data-uri-index="0">打开网址</button>'
        : '';

      let html = `
        <div class="detail-header">
          <div class="detail-title-wrap">
            <div class="detail-title">
              <span>${escapeHtml(item.name)}</span>
              ${item.favorite ? '<span class="star-mark" title="已收藏">★</span>' : ''}
            </div>
            <div class="detail-meta">${metaChips.join('')}</div>
          </div>
          <div class="detail-primary-actions">
            ${openUrlBtnHtml}
            <button type="button" class="btn btn-primary btn-sm" data-action="copy" data-field="primary">${primaryBtnText}</button>
          </div>
        </div>
      `;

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
            canType: true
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
                <button type="button" class="action-chip" data-action="type" data-field="totp" title="直接输入到当前窗口（不经剪贴板）">直接输入</button>
                <button type="button" class="action-chip" data-action="copy" data-field="totp">复制</button>
              </div>
            </div>
          `);
        }

        if (rows.length) {
          html += `
            <div class="detail-section">
              <div class="detail-section-title">账号凭据</div>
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
        html += `
          <div class="payment-card-banner brand-${escapeHtml(brandKey)}">
            <div class="payment-card-top">
              ${cardBrandBannerHtml(brandKey, item.card.brand)}
              <span>只读预览</span>
            </div>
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
            isMasked: true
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
            isMasked: true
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

      // 自定义字段
      if (item.fields && item.fields.length) {
        const customRows = item.fields
          .map((f, idx) => {
            const kbd = idx < 9 ? `${mod}${idx + 1}` : '';
            const typeLabel = f.hidden ? `${f.name}（隐藏）` : f.name;
            return renderFieldRow({
              label: typeLabel,
              kbd,
              value: f.hidden ? '' : (f.value || '（空）'),
              fieldKey: `custom:${idx}`,
              sensitive: f.hidden,
              isMasked: f.hidden && f.hasValue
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

      if (item.type === 1 && item.login && item.login.hasTotp) {
        refreshLiveTotp();
        totpTimer = setInterval(refreshLiveTotp, 1000);
      }
    }

    function copyField(fieldKey, options = {}) {
      if (!selectedId) return;
      try {
        const res = ctx.services.copyItemField(selectedId, fieldKey, options);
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
        showToast(`已直接输入${res.label}`);
      } catch (err) {
        showToast(err.message || '直接输入失败', { isError: true });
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

    function moveSelection(delta) {
      if (!filteredItems.length) return;
      const idx = filteredItems.findIndex((it) => it.id === selectedId);
      const next = idx === -1 ? 0 : Math.max(0, Math.min(filteredItems.length - 1, idx + delta));
      if (next >= renderedCount) {
        renderMoreListItems(next + LIST_BATCH_SIZE);
      }
      if (filteredItems[next].id !== selectedId) {
        selectItem(filteredItems[next].id);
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
      stopTotpTimer();
      revealedMap.clear();
      currentDetail = null;
      selectedId = '';
      filteredItems = [];
      listEl.innerHTML = '';
      detailContent.innerHTML = '';
      vaultView.hidden = true;
    }

    const CATEGORY_ORDER = ['all', 'login', 'card', 'note', 'identity', 'favorite'];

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
        }
      }
      if (query !== undefined) {
        currentQuery = String(query || '');
      }
      refreshList();
    }

    function setCategory(category) {
      setFilters({ category });
    }

    function cycleCategory(delta) {
      const idx = CATEGORY_ORDER.indexOf(currentCategory);
      const next = (idx + delta + CATEGORY_ORDER.length) % CATEGORY_ORDER.length;
      setCategory(CATEGORY_ORDER[next]);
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
      refreshList();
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
      setQuery,
      refreshList,
      updateHeaderMeta,
      moveSelection,
      copyField,
      typeField,
      openUri,
      triggerSync,
      togglePrimaryReveal,
      clearRevealed,
      getShortcuts: () => currentShortcuts,
      getSelectedDetail: () => currentDetail,
      isVisible: () => !vaultView.hidden
    };
  }

  BWE.createVaultUI = createVaultUI;
})(window);
