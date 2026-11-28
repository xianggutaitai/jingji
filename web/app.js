/* ══════════════ 静记 3.0 · 万级笔记虚拟分页与双模主控 (app.js) ══════════════ */
'use strict';

window.JingJiApp = (() => {
  const PREF_LS_KEY = 'jingji.device.prefs.v2';
  const LEGACY_PREF_KEY = 'jingji.device.prefs.v1';
  const DAY_THEME_LS_KEY = 'jingji.device.dayTheme.v1';
  const QUICK_DRAFT_KEY = 'jingji.quick.draft.v1';
  const STREAM_PAGE_SIZE = 45;  // 分页按需渲染，7,000+ 条速记零卡顿秒开

  const THEME_COLORS = {
    paper: '#f7f4ee', warm: '#f4e8d0', green: '#d3e5d3',
    white: '#f8f9fb', night: '#16191e', black: '#000000',
  };

  const FONT_STACKS = {
    sans: '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
    serif: '"Source Han Serif SC", "Noto Serif SC", "Songti SC", "SimSun", Georgia, serif',
    kai: '"LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", serif',
    hei: '"Microsoft YaHei UI", "PingFang SC", "Heiti SC", sans-serif',
  };

  const state = {
    isLocal: false,
    canSyncJingdu: false,
    isStandalonePwa: false,
    exportDir: '',
    folders: [],
    notes: [],
    cloud: {},
    nav: 'memos',          // 'memos' | 'docs' | 'all' | 'pinned' | 'review' | 'trash' | 'folder:<id>'
    filterTag: '',
    tagSearchQuery: '',
    tagSecCollapsed: false,
    showAllRootTags: false,
    expandedTagRoots: new Set(),
    expandedAllSubs: new Set(),
    searchQuery: '',
    docSearchQuery: '',
    docSort: 'mt',
    activeDocId: '',
    activeDocBacklinks: [],
    editingMemoId: '',
    expandedMemos: new Set(),
    reviewSeedIds: [],
    zenMode: false,
    sbCollapsed: false,
    streamFilteredCache: [],
    streamRenderedCount: 0,
    prefs: {
      theme: 'paper',
      fs: window.innerWidth <= 860 ? 18 : 19,
      uiFs: window.innerWidth <= 860 ? 15.5 : 16,
      fw: 400,
      lh: 1.85,
      font: 'sans',
      pcAlign: 'left',
      paperW: '740px',
    },
  };

  let quickEditor = null;
  let docEditor = null;
  let inlineMemoEditor = null;
  let docSaveTimer = null;
  let searchDebounceTimer = null;
  let dirtyDocPayload = null;
  let lastKnownSyncAt = 0;
  let sentinelObserver = null;
  let lightboxState = { images: [], index: 0, actualSize: false };

  const $ = id => document.getElementById(id);
  const esc = s => window.JingJiMarkdown.escHtml(s);

  function fmtRelTime(ms) {
    const t = Number(ms || 0);
    if (!t) return '';
    const d = new Date(t);
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
    const yest = new Date(now);
    yest.setDate(now.getDate() - 1);
    if (d.toDateString() === yest.toDateString()) return `昨天 ${hm}`;
    if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}-${pad(d.getDate())} ${hm}`;
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
  }

  function dateKey(ms) {
    const d = new Date(Number(ms || Date.now()));
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  async function api(path, options = {}) {
    try {
      const resp = await fetch(path, options);
      $('offlineBanner').hidden = true;
      const data = await resp.json();
      if (!resp.ok || data.ok === false) throw new Error(data.error || ('请求错误 HTTP ' + resp.status));
      return data;
    } catch (e) {
      if (!window.JingJiCloud?.isStandalone && (e instanceof TypeError || /Failed to fetch|NetworkError/i.test(String(e)))) {
        $('offlineBanner').hidden = false;
      }
      throw e;
    }
  }

  async function uploadImageFile(file) {
    const resp = await fetch('./api/media', {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'image/png',
        'X-Filename': encodeURIComponent(file.name || 'image.png'),
      },
      body: file,
    });
    const d = await resp.json();
    if (!resp.ok || !d.ok) throw new Error(d.error || '上传图片失败');
    setTimeout(() => window.JingJiCloud?.hydrateVisibleImages?.(), 80);
    return d;
  }

  async function ocrImageAsset(assetName) {
    const d = await api('./api/ocr', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ asset: assetName }),
    });
    return d.text || '';
  }

  function getEditorSuggestions() {
    const tagCounts = new Map();
    const rootCounts = new Map();
    const noteTitles = [];
    for (const n of state.notes) {
      if (n.trashed) continue;
      for (const raw of (n.tags || [])) {
        const t = String(raw || '').trim();
        if (!t) continue;
        tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
        const slashIdx = t.indexOf('/');
        if (slashIdx > 0) {
          const root = t.slice(0, slashIdx);
          rootCounts.set(root, (rootCounts.get(root) || 0) + 1);
        }
      }
      if (n.kind === 'doc' && n.title) noteTitles.push(n.title);
    }
    for (const [root, rcnt] of rootCounts.entries()) {
      if (rcnt > (tagCounts.get(root) || 0)) tagCounts.set(root, rcnt);
    }
    const sortedTags = [...tagCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
      .map(([name, count]) => ({ name, count }));
    return { tags: sortedTags, notes: noteTitles };
  }

  /* ══════════════════════ 字体字号、外观与专注模式 ══════════════════════ */
  function loadLocalPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(PREF_LS_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        state.prefs = { ...state.prefs, ...saved };
      } else {
        const legacy = JSON.parse(localStorage.getItem(LEGACY_PREF_KEY) || 'null');
        if (legacy && typeof legacy === 'object') {
          if (legacy.theme) state.prefs.theme = legacy.theme;
          if (legacy.font) state.prefs.font = legacy.font;
          if (legacy.paperW) state.prefs.paperW = legacy.paperW;
        }
      }
    } catch { }
    applyPrefs();
  }

  function applyPrefs() {
    const p = state.prefs;
    const fs = Math.min(30, Math.max(14, Number(p.fs) || 19));
    const uiFs = Math.min(22, Math.max(13, Number(p.uiFs) || 16));
    const fw = Number(p.fw) === 500 ? 500 : 400;
    const lh = Number(p.lh) || 1.85;
    const isDark = p.theme === 'night' || p.theme === 'black';

    document.documentElement.setAttribute('data-theme', p.theme || 'paper');
    document.documentElement.style.setProperty('--fs', fs + 'px');
    document.documentElement.style.setProperty('--ui-fs', uiFs + 'px');
    document.documentElement.style.setProperty('--fw', String(fw));
    document.documentElement.style.setProperty('--lh', String(lh));
    document.documentElement.style.setProperty('--font-body', FONT_STACKS[p.font] || FONT_STACKS.sans);
    const pcAlign = p.pcAlign || 'left';
    const offsetMap = { tight: '8px', left: '28px', midleft: '96px', center: '0px' };
    document.documentElement.setAttribute('data-pc-align', pcAlign);
    document.documentElement.style.setProperty('--pc-col-offset', offsetMap[pcAlign] || '28px');
    document.documentElement.style.setProperty('--paper-w', p.paperW || '740px');
    const metaTheme = $('metaThemeColor');
    if (metaTheme) metaTheme.content = THEME_COLORS[p.theme] || '#f7f4ee';

    const icon = isDark ? '☀️' : '🌙';
    if ($('btnToggleNight')) $('btnToggleNight').textContent = icon;
    if ($('btnMobileNightTop')) $('btnMobileNightTop').textContent = icon;

    if ($('lblTopFs')) $('lblTopFs').textContent = `Aa ${fs}px`;
    if ($('lblFsVal')) $('lblFsVal').textContent = fs + 'px';
    if ($('rngFontSize')) $('rngFontSize').value = fs;
    if ($('lblUiFsVal')) $('lblUiFsVal').textContent = uiFs + 'px';
    if ($('rngUiFontSize')) $('rngUiFontSize').value = uiFs;
    if ($('lblLhVal')) $('lblLhVal').textContent = lh;
    if ($('rngLineHeight')) $('rngLineHeight').value = lh;
    if ($('selFontFamily')) $('selFontFamily').value = p.font || 'sans';
    if ($('selFontWeight')) $('selFontWeight').value = String(fw);
    if ($('selPcAlign')) $('selPcAlign').value = pcAlign;
    if ($('selPaperWidth')) $('selPaperWidth').value = (p.paperW === '760px' ? '740px' : (p.paperW || '740px'));

    document.querySelectorAll('#themeSwatches .swatch').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.t === p.theme);
    });
    document.querySelectorAll('#fsPresetGrid .fs-preset-btn').forEach(btn => {
      btn.classList.toggle('is-active', Number(btn.dataset.fs) === fs);
    });
    requestAnimationFrame(() => syncAllVisibleCardCollapse());
  }

  function stepFontSize(delta) {
    const curFs = Number(state.prefs.fs) || 19;
    const curUi = Number(state.prefs.uiFs) || 16;
    const nextFs = Math.min(30, Math.max(14, curFs + delta));
    if (nextFs === curFs) return;
    // 联动微调界面字号（正文每增减 2px，侧栏与按钮联动增减 1px）
    const nextUi = Math.min(22, Math.max(13, Math.round((curUi + delta * 0.5) * 2) / 2));
    savePrefs({ fs: nextFs, uiFs: nextUi });
    window.JingJiToast?.show?.(`字号已调至 ${nextFs}px`, 1100);
  }

  function savePrefs(patch) {
    if (patch.theme && patch.theme !== 'night' && patch.theme !== 'black') {
      try { localStorage.setItem(DAY_THEME_LS_KEY, patch.theme); } catch { }
    }
    state.prefs = { ...state.prefs, ...patch };
    try { localStorage.setItem(PREF_LS_KEY, JSON.stringify(state.prefs)); } catch { }
    applyPrefs();
  }

  function toggleDayNight() {
    const isDark = state.prefs.theme === 'night' || state.prefs.theme === 'black';
    if (isDark) savePrefs({ theme: localStorage.getItem(DAY_THEME_LS_KEY) || 'paper' });
    else {
      try { localStorage.setItem(DAY_THEME_LS_KEY, state.prefs.theme || 'paper'); } catch { }
      savePrefs({ theme: 'night' });
    }
  }

  function toggleZenMode() {
    state.zenMode = !state.zenMode;
    document.documentElement.setAttribute('data-zen', state.zenMode ? '1' : '0');
    $('btnToggleZen').textContent = state.zenMode ? '退出专注' : '⛶ 专注';
  }

  function toggleSidebarCollapse() {
    state.sbCollapsed = !state.sbCollapsed;
    document.documentElement.setAttribute('data-sb-collapsed', state.sbCollapsed ? '1' : '0');
    if ($('btnToggleSidebar')) $('btnToggleSidebar').textContent = state.sbCollapsed ? '»' : '«';
    requestAnimationFrame(() => syncAllVisibleCardCollapse());
  }

  /* ══════════════════════ 数据加载与静默同步 ══════════════════════ */
  async function bootstrap() {
    const d = await api('./api/bootstrap');
    state.isLocal = !!d.isLocal;
    state.canSyncJingdu = !!d.canSyncJingdu;
    state.isStandalonePwa = !!d.isStandalonePwa;
    state.exportDir = d.exportDir || '';
    state.folders = d.folders || [];
    state.notes = d.notes || [];
    state.cloud = d.cloud || {};
    lastKnownSyncAt = Number(state.cloud.lastSyncAt || 0);

    $('btnOpenExportDir').hidden = !state.isLocal;
    $('btnSyncJingduNotes').hidden = !state.canSyncJingdu;
    if (state.isStandalonePwa) $('btnExportZip').hidden = true;

    updateCloudBadge(state.cloud);
    renderAll();

    if (location.hash === '#quick') {
      switchNav('memos');
      setTimeout(() => quickEditor?.focus(), 100);
    }
  }

  async function reloadDataSilently() {
    if (dirtyDocPayload) await flushActiveDocSave();
    try {
      const d = await api('./api/bootstrap');
      state.folders = d.folders || [];
      state.notes = d.notes || [];
      state.cloud = d.cloud || {};
      lastKnownSyncAt = Number(state.cloud.lastSyncAt || 0);
      updateCloudBadge(state.cloud);
      renderSidebar();
      if (isStreamMode()) {
        if (!state.editingMemoId) renderStreamList({ resetScroll: false });
      } else {
        renderDocList();
        if (state.activeDocId) {
          const fresh = state.notes.find(x => x.id === state.activeDocId);
          if (fresh && docEditor && document.activeElement !== docEditor.richEl && document.activeElement !== docEditor.srcEl && document.activeElement !== $('docTitleInput')) {
            openDocInEditor(fresh.id, { preserveMobilePane: true });
          }
        }
      }
      setTimeout(() => window.JingJiCloud?.hydrateVisibleImages?.(), 80);
    } catch { }
  }

  function updateCloudBadge(st) {
    state.cloud = st || {};
    const dot = $('cloudStatusDot');
    const txt = $('cloudStatusText');
    dot.className = 'cloud-dot';
    if (st?.syncing) { dot.classList.add('is-sync'); txt.textContent = '同步中…'; }
    else if (st?.lastError) { dot.classList.add('is-err'); txt.textContent = '同步异常'; }
    else if (st?.connected) { dot.classList.add('is-ok'); txt.textContent = '已同步'; }
    else { txt.textContent = '云同步'; }

    const pairGuide = $('mobilePairGuide');
    if (pairGuide) pairGuide.hidden = !(state.isStandalonePwa && !st?.connected);
  }

  /* ══════════════════════ 侧边栏统计、热力图、文件夹与高频标签树 ══════════════════════ */
  function renderSidebar() {
    let memoCnt = 0, docCnt = 0, pinCnt = 0, trashCnt = 0;
    const activeNotes = [];
    for (const n of state.notes) {
      if (n.trashed) { trashCnt++; continue; }
      activeNotes.push(n);
      if (n.kind === 'doc') docCnt++; else memoCnt++;
      if (n.pinned) pinCnt++;
    }

    $('cntMemos').textContent = memoCnt;
    $('cntDocs').textContent = docCnt;
    $('cntAll').textContent = activeNotes.length;
    $('cntPinned').textContent = pinCnt;
    $('cntTrash').textContent = trashCnt;

    document.querySelectorAll('#primaryNav .sb-item').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.nav === state.nav && !state.filterTag);
    });

    renderFolders(activeNotes);
    renderTagTree(activeNotes);
  }

  function renderFolders(activeNotes) {
    const listEl = $('folderList');
    listEl.innerHTML = '';
    const docCounts = new Map();
    for (const n of activeNotes) {
      if (n.kind === 'doc') {
        const fid = n.folder || 'inbox';
        docCounts.set(fid, (docCounts.get(fid) || 0) + 1);
      }
    }

    for (const f of state.folders) {
      const row = document.createElement('div');
      const navKey = 'folder:' + f.id;
      row.className = 'sb-folder-row' + (state.nav === navKey ? ' is-active' : '');
      row.innerHTML = `
        <button type="button" class="sb-folder-btn">
          <span>${esc(f.icon || '📁')}</span>
          <span class="sb-folder-name">${esc(f.name)}</span>
          <span class="sb-cnt">${docCounts.get(f.id) || 0}</span>
        </button>
        <div class="sb-folder-ops">
          <button type="button" class="sb-mini-op" data-fop="rename" title="重命名">✎</button>
          ${f.id !== 'inbox' ? `<button type="button" class="sb-mini-op" data-fop="delete" title="删除">✕</button>` : ''}
        </div>
      `;
      row.querySelector('.sb-folder-btn').onclick = () => {
        state.filterTag = '';
        switchNav(navKey);
        closeMobileBrowseIfOpen();
      };
      row.querySelector('[data-fop="rename"]').onclick = async e => {
        e.stopPropagation();
        const nextName = prompt('重命名文件夹：', f.name);
        if (!nextName || !nextName.trim()) return;
        const d = await api('./api/folders', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'rename', id: f.id, name: nextName.trim() }),
        });
        state.folders = d.folders;
        renderAll();
      };
      const delBtn = row.querySelector('[data-fop="delete"]');
      if (delBtn) {
        delBtn.onclick = async e => {
          e.stopPropagation();
          if (!confirm(`确定删除文件夹「${f.name}」吗？（其中文稿将自动移回「收件箱」）`)) return;
          const d = await api('./api/folders', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'delete', id: f.id }),
          });
          state.folders = d.folders;
          if (state.nav === navKey) state.nav = 'docs';
          await reloadDataSilently();
        };
      }
      listEl.appendChild(row);
    }

    const sel = $('docFolderSelect');
    if (sel) {
      const curVal = sel.value;
      sel.innerHTML = state.folders.map(f => `<option value="${esc(f.id)}">${esc(f.icon || '📁')} ${esc(f.name)}</option>`).join('');
      if (curVal) sel.value = curVal;
    }
  }

  function renderTagTree(activeNotes) {
    const DEFAULT_ROOT_LIMIT = 10;
    const DEFAULT_SUB_LIMIT = 12;
    const rootCounts = new Map();
    const subMap = new Map(); // root -> Map(fullTag -> count)

    for (const n of activeNotes) {
      for (const raw of (n.tags || [])) {
        const parts = String(raw).split('/').filter(Boolean);
        if (!parts.length) continue;
        const root = parts[0];
        rootCounts.set(root, (rootCounts.get(root) || 0) + 1);
        if (parts.length > 1) {
          const full = parts.join('/');
          if (!subMap.has(root)) subMap.set(root, new Map());
          const sm = subMap.get(root);
          sm.set(full, (sm.get(full) || 0) + 1);
        }
      }
    }

    const totalTagCount = rootCounts.size + [...subMap.values()].reduce((s, m) => s + m.size, 0);
    $('cntTagsTotal').textContent = totalTagCount ? `${totalTagCount}` : '';
    $('icoTagSecArrow').textContent = state.tagSecCollapsed ? '▸' : '▾';
    $('tagSecBody').hidden = !!state.tagSecCollapsed;

    const topBtn = $('btnExpandAllTags');
    if (state.tagSecCollapsed || rootCounts.size <= DEFAULT_ROOT_LIMIT || state.tagSearchQuery.trim()) {
      topBtn.hidden = true;
    } else {
      topBtn.hidden = false;
      topBtn.textContent = state.showAllRootTags ? '收起' : '展开全部';
    }

    if (state.tagSecCollapsed) return;

    $('tagFilterWrap').hidden = totalTagCount < 15;
    const treeEl = $('tagTree');
    treeEl.innerHTML = '';

    if (!totalTagCount) {
      treeEl.innerHTML = '<div class="muted" style="padding:.3em .6em;font-size:.85em">在正文输入 #标签 自动归类</div>';
      return;
    }

    const q = state.tagSearchQuery.trim().toLowerCase();
    const sortedRoots = [...rootCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));
    const filteredRoots = [];

    for (const [root, cnt] of sortedRoots) {
      const subs = subMap.get(root) ? [...subMap.get(root).entries()].sort((a, b) => b[1] - a[1]) : [];
      const matchingSubs = q ? subs.filter(([full]) => full.toLowerCase().includes(q)) : subs;
      const rootMatches = !q || root.toLowerCase().includes(q) || matchingSubs.length > 0;
      if (rootMatches) filteredRoots.push({ root, cnt, subs, matchingSubs });
    }

    const needFoldRoots = !q && !state.showAllRootTags && filteredRoots.length > DEFAULT_ROOT_LIMIT;
    let visibleRoots = needFoldRoots ? filteredRoots.slice(0, DEFAULT_ROOT_LIMIT) : filteredRoots;

    // 若当前选中的标签排在 Top 10 之外，折叠状态下也始终保留展示当前激活项
    if (needFoldRoots && state.filterTag) {
      const activeRootName = state.filterTag.split('/')[0];
      if (!visibleRoots.some(x => x.root === activeRootName)) {
        const foundActive = filteredRoots.find(x => x.root === activeRootName);
        if (foundActive) visibleRoots = [...visibleRoots, foundActive];
      }
    }

    const frag = document.createDocumentFragment();

    for (const { root, cnt, matchingSubs } of visibleRoots) {
      const hasSubs = matchingSubs.length > 0;
      const isRootExpanded = !!q || state.expandedTagRoots.has(root) || state.filterTag.startsWith(root + '/');

      const row = document.createElement('div');
      row.className = 'sb-tag-row' + (state.filterTag === root ? ' is-active' : '');

      const arrowBtn = document.createElement('button');
      arrowBtn.type = 'button';
      arrowBtn.className = 'sb-tag-arrow' + (hasSubs ? '' : ' is-placeholder');
      arrowBtn.textContent = hasSubs ? (isRootExpanded ? '▾' : '▸') : '▸';
      arrowBtn.title = isRootExpanded ? '收起子标签' : '展开子标签';
      if (hasSubs) {
        arrowBtn.onclick = e => {
          e.stopPropagation();
          if (isRootExpanded) {
            state.expandedTagRoots.delete(root);
            if (state.filterTag.startsWith(root + '/')) state.filterTag = root;
          } else {
            state.expandedTagRoots.add(root);
          }
          renderTagTree(activeNotes);
        };
      }

      const rootBtn = document.createElement('button');
      rootBtn.type = 'button';
      rootBtn.className = 'sb-tag-item';
      rootBtn.innerHTML = `<span>#${esc(root)}</span><span class="sb-cnt">${cnt}</span>`;
      rootBtn.onclick = () => {
        if (state.filterTag === root) {
          state.filterTag = '';
        } else {
          state.filterTag = root;
          if (hasSubs) state.expandedTagRoots.add(root);
          if (!isStreamMode()) state.nav = 'all';
        }
        closeMobileBrowseIfOpen();
        renderAll();
      };

      row.append(arrowBtn, rootBtn);
      frag.appendChild(row);

      if (hasSubs && isRootExpanded) {
        const showAllSubs = !!q || state.expandedAllSubs.has(root) || matchingSubs.length <= DEFAULT_SUB_LIMIT;
        const visibleSubs = showAllSubs ? matchingSubs : matchingSubs.slice(0, DEFAULT_SUB_LIMIT);

        for (const [full, scnt] of visibleSubs) {
          const subBtn = document.createElement('button');
          subBtn.type = 'button';
          subBtn.className = 'sb-tag-sub-item' + (state.filterTag === full ? ' is-active' : '');
          const subLabel = full.split('/').slice(1).join('/');
          subBtn.innerHTML = `<span>└ ${esc(subLabel)}</span><span class="sb-cnt">${scnt}</span>`;
          subBtn.onclick = () => {
            state.filterTag = state.filterTag === full ? '' : full;
            if (state.filterTag && !isStreamMode()) state.nav = 'all';
            closeMobileBrowseIfOpen();
            renderAll();
          };
          frag.appendChild(subBtn);
        }

        if (!q && matchingSubs.length > DEFAULT_SUB_LIMIT) {
          const subMoreBtn = document.createElement('button');
          subMoreBtn.type = 'button';
          subMoreBtn.className = 'sb-tag-more-btn is-sub';
          subMoreBtn.textContent = showAllSubs
            ? '收起部分子标签 ▴'
            : `展开其余 ${matchingSubs.length - DEFAULT_SUB_LIMIT} 个子标签 ▾`;
          subMoreBtn.onclick = () => {
            if (showAllSubs) state.expandedAllSubs.delete(root);
            else state.expandedAllSubs.add(root);
            renderTagTree(activeNotes);
          };
          frag.appendChild(subMoreBtn);
        }
      }
    }

    if (!q && filteredRoots.length > DEFAULT_ROOT_LIMIT) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'sb-tag-more-btn';
      moreBtn.textContent = state.showAllRootTags
        ? '收起部分标签 ▴'
        : `展开其余 ${filteredRoots.length - visibleRoots.length} 个标签 ▾`;
      moreBtn.onclick = () => {
        state.showAllRootTags = !state.showAllRootTags;
        renderTagTree(activeNotes);
      };
      frag.appendChild(moreBtn);
    }

    treeEl.appendChild(frag);
  }

  /* ══════════════════════ 视图路由与万级笔记分页渲染 ══════════════════════ */
  function isStreamMode() {
    if (state.filterTag) return true;
    return ['memos', 'all', 'pinned', 'review', 'trash'].includes(state.nav);
  }

  async function switchNav(navKey) {
    if (dirtyDocPayload) await flushActiveDocSave();
    if (state.zenMode && !navKey.startsWith('folder:') && navKey !== 'docs') toggleZenMode();
    state.nav = navKey;
    if (navKey === 'review') shuffleReviewNotes();
    document.documentElement.removeAttribute('data-mobile-doc');
    renderAll();
  }

  function closeMobileBrowseIfOpen() {
    if (document.documentElement.getAttribute('data-mobile-tab') === 'browse') {
      document.documentElement.setAttribute('data-mobile-tab', isStreamMode() ? 'memos' : 'docs');
      syncMobileTabHighlight();
    }
  }

  function syncMobileTabHighlight() {
    const cur = document.documentElement.getAttribute('data-mobile-tab') || 'memos';
    document.querySelectorAll('#mobileTabbar .mtab[data-mtab]').forEach(b => {
      b.classList.toggle('is-active', b.dataset.mtab === cur);
    });
  }

  function matchesNoteFilter(n, qLower) {
    if (state.filterTag) {
      if (!(n.tags || []).some(t => t === state.filterTag || t.startsWith(state.filterTag + '/'))) return false;
    }
    if (qLower) {
      const hay = `${n.title || ''}\n${n.content || ''}\n${(n.tags || []).join(' ')}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  }

  function renderAll() {
    renderSidebar();
    const streamMode = isStreamMode();
    $('streamWorkspace').hidden = !streamMode;
    $('streamTopbar').hidden = !streamMode;
    $('docWorkspace').hidden = streamMode;

    if (streamMode) {
      renderStreamHeader();
      renderStreamList({ resetScroll: true });
    } else {
      renderDocList();
      if (!state.activeDocId || !state.notes.some(x => x.id === state.activeDocId && !x.trashed)) {
        const candidates = getFilteredDocs();
        if (candidates.length) openDocInEditor(candidates[0].id, { preserveMobilePane: true, mobileKeepList: true });
        else {
          state.activeDocId = '';
          $('docEmptyState').hidden = false;
          $('docActiveWrap').hidden = true;
        }
      }
    }
  }

  function renderStreamHeader() {
    const titles = {
      memos: '⚡ 速记流',
      all: '🌐 全部笔记',
      pinned: '📌 已置顶',
      review: '🎲 随机漫步',
      trash: '🗑 回收站（保留30天）',
    };
    $('currentViewTitle').textContent = titles[state.nav] || '⚡ 速记流';

    const chip = $('activeFilterChip');
    chip.hidden = !state.filterTag;
    if (state.filterTag) $('activeFilterText').textContent = '#' + state.filterTag;

    $('quickComposerCard').hidden = (state.nav === 'trash' || state.nav === 'review');
    $('reviewBar').hidden = state.nav !== 'review';
  }

  function shuffleReviewNotes() {
    const pool = state.notes.filter(n => !n.trashed);
    const picked = [];
    const used = new Set();
    const count = Math.min(8, pool.length);
    while (picked.length < count) {
      const idx = Math.floor(Math.random() * pool.length);
      if (!used.has(idx)) {
        used.add(idx);
        picked.push(pool[idx].id);
      }
    }
    state.reviewSeedIds = picked;
  }

  function buildSingleStreamCard(n, q, folderMap) {
    const card = document.createElement('article');
    card.className = 'memo-card';
    card.dataset.id = n.id;

    const isDoc = n.kind === 'doc';
    const folderObj = isDoc ? folderMap.get(n.folder || 'inbox') : null;

    if (state.editingMemoId === n.id) {
      card.innerHTML = `
        <div class="memo-head"><span>✏️ 正在编辑速记</span></div>
        <div class="inline-edit-mount"></div>
        <div style="display:flex;justify-content:flex-end;gap:.5em;margin-top:.65em">
          <button type="button" class="btn ghost tiny" data-act="cancel-edit">取消</button>
          <button type="button" class="btn tiny" data-act="save-edit">保存 (Ctrl+Enter)</button>
        </div>
      `;
      setTimeout(() => {
        inlineMemoEditor = new window.JingJiEditor({
          mount: card.querySelector('.inline-edit-mount'),
          compact: true,
          initialMarkdown: n.content || '',
          onUploadImage: uploadImageFile,
          onOcrImage: ocrImageAsset,
          getSuggestions: getEditorSuggestions,
          onSubmit: async md => saveMemoInlineEdit(n.id, md),
        });
        inlineMemoEditor.focus();
      }, 0);
      card.querySelector('[data-act="cancel-edit"]').onclick = () => {
        state.editingMemoId = ''; inlineMemoEditor = null; renderStreamList({ resetScroll: false });
      };
      card.querySelector('[data-act="save-edit"]').onclick = async () => {
        if (inlineMemoEditor) await saveMemoInlineEdit(n.id, inlineMemoEditor.getMarkdown());
      };
      return card;
    }

    const opsHtml = n.trashed
      ? `<button type="button" class="memo-op-btn" data-act="restore">↩ 恢复</button>
         <button type="button" class="memo-op-btn danger-hover" data-act="purge">✕ 彻底删除</button>`
      : `<button type="button" class="memo-op-btn" data-act="pin">${n.pinned ? '📌 已置顶' : '置顶'}</button>
         ${isDoc
           ? `<button type="button" class="memo-op-btn" data-act="open-doc">打开编辑 ↗</button>`
           : `<button type="button" class="memo-op-btn" data-act="edit">编辑</button>
              <button type="button" class="memo-op-btn" data-act="to-doc">转长文</button>`}
         <button type="button" class="memo-op-btn" data-act="share-card">卡片</button>
         <button type="button" class="memo-op-btn" data-act="copy">复制</button>
         <button type="button" class="memo-op-btn danger-hover" data-act="trash">删除</button>`;

    const contentStr = n.content || '';
    const parsed = window.JingJiMarkdown.splitMediaAndRenderCard(contentStr, q);
    const heuristicLong = parsed.plainLen > 190 || parsed.lineCount >= 8;
    const isExpanded = state.expandedMemos.has(n.id);
    const isCollapsed = heuristicLong && !q && !isExpanded;

    let imgGridHtml = '';
    if (parsed.images.length) {
      const canOcr = state.isLocal;
      const cells = parsed.images.map((im, idx) => {
        const dataAsset = im.asset ? ` data-asset="${esc(im.asset)}"` : '';
        const ocrBtn = (canOcr && im.asset)
          ? `<button type="button" class="jj-fig-ocr" data-asset="${esc(im.asset)}" title="离线提取图中文字">🔍 识字</button>`
          : '';
        return (
          `<div class="memo-img-cell" data-img-idx="${idx}" title="点击查看完整原图">` +
          `<img src="${esc(im.src)}" alt="${esc(im.alt)}" loading="lazy"${dataAsset}/>` +
          ocrBtn +
          `</div>`
        );
      }).join('');
      imgGridHtml = `<div class="memo-img-grid" data-count="${parsed.images.length}">${cells}</div>`;
    }

    // 对于未写在正文行内的显式标签（如同步自静读的 #静读/书名 或含空格标签），在卡片底部优雅渲染标签胶囊
    const extraTags = (n.tags || []).filter(t => {
      if (!t) return false;
      if (/\s/.test(t)) return true;
      return !contentStr.includes('#' + t);
    });
    const extraTagsHtml = extraTags.length
      ? `<div class="memo-tags-foot">${extraTags.map(t => `<span class="jj-tag-chip" data-tag="${esc(t)}">#${esc(t)}</span>`).join('')}</div>`
      : '';

    card.innerHTML = `
      <div class="memo-head">
        <div class="memo-meta-left">
          <span>${esc(fmtRelTime(n.ct || n.mt))}</span>
          ${n.pinned ? '<span class="memo-kind-pill">📌 置顶</span>' : ''}
          ${isDoc ? `<span class="memo-kind-pill">${esc((folderObj?.icon || '📄') + ' ' + (folderObj?.name || '文稿'))}</span>` : ''}
        </div>
        <div class="memo-ops">${opsHtml}</div>
      </div>
      ${isDoc && n.title ? `<h3 class="memo-doc-title" data-act="open-doc">${esc(n.title)}</h3>` : ''}
      ${parsed.bodyHtml ? `
        <div class="memo-body-wrap">
          <div class="jj-prose memo-body${isCollapsed ? ' is-collapsed' : ''}">${parsed.bodyHtml}</div>
          <div class="memo-collapse-mask" ${isCollapsed ? '' : 'hidden'}>
            <button type="button" class="memo-fold-pill" data-act="toggle-fold">展开 ⌄</button>
          </div>
          <div class="memo-sticky-collapse" ${(heuristicLong && !q && isExpanded) ? '' : 'hidden'}>
            <button type="button" class="memo-fold-pill" data-act="toggle-fold">收起 ⌃</button>
          </div>
        </div>
      ` : ''}
      ${imgGridHtml}
      ${extraTagsHtml}
    `;

    if (!isDoc && !n.trashed) {
      card.querySelector('.memo-body')?.addEventListener('dblclick', () => {
        state.editingMemoId = n.id;
        renderStreamList({ resetScroll: false });
      });
    }
    return card;
  }

  // 根据真实 DOM 高度精准校准折叠状态（字号放大/缩小时同样准确无误）
  function syncCardCollapseDOM(card) {
    if (state.searchQuery.trim()) return;
    const bodyEl = card.querySelector('.memo-body');
    const maskEl = card.querySelector('.memo-collapse-mask');
    const stickyEl = card.querySelector('.memo-sticky-collapse');
    if (!bodyEl || !maskEl || !stickyEl) return;

    const nid = card.dataset.id;
    const isExpanded = state.expandedMemos.has(nid);
    if (isExpanded) {
      bodyEl.classList.remove('is-collapsed');
      maskEl.hidden = true;
      const cs = getComputedStyle(bodyEl);
      const maxFoldPx = (parseFloat(cs.lineHeight) || 32) * 7.2;
      stickyEl.hidden = bodyEl.scrollHeight <= maxFoldPx + 24;
      return;
    }

    // 临时测量自然高度 vs 7.2 行阈值
    bodyEl.classList.add('is-collapsed');
    const overflows = bodyEl.scrollHeight > bodyEl.clientHeight + 20;
    if (overflows) {
      maskEl.hidden = false;
      stickyEl.hidden = true;
    } else {
      bodyEl.classList.remove('is-collapsed');
      maskEl.hidden = true;
      stickyEl.hidden = true;
    }
  }

  function syncAllVisibleCardCollapse() {
    document.querySelectorAll('#memoStreamList .memo-card').forEach(syncCardCollapseDOM);
  }

  function renderStreamList({ resetScroll = false } = {}) {
    const listEl = $('memoStreamList');
    const sentinel = $('streamLoadSentinel');
    const q = state.searchQuery.trim();
    const qLower = q.toLowerCase();

    let items = [];
    if (state.nav === 'trash' && !state.filterTag) {
      items = state.notes.filter(n => n.trashed && matchesNoteFilter(n, qLower));
    } else if (state.nav === 'review' && !state.filterTag && !qLower) {
      if (!state.reviewSeedIds.length) shuffleReviewNotes();
      const map = new Map(state.notes.filter(n => !n.trashed).map(n => [n.id, n]));
      items = state.reviewSeedIds.map(id => map.get(id)).filter(Boolean);
    } else {
      items = state.notes.filter(n => {
        if (n.trashed) return false;
        if (!state.filterTag) {
          if (state.nav === 'memos' && n.kind === 'doc') return false;
          if (state.nav === 'pinned' && !n.pinned) return false;
        }
        return matchesNoteFilter(n, qLower);
      });
    }

    state.streamFilteredCache = items;
    const targetCount = resetScroll ? STREAM_PAGE_SIZE : Math.max(STREAM_PAGE_SIZE, state.streamRenderedCount);
    state.streamRenderedCount = 0;
    listEl.innerHTML = '';

    if (resetScroll) $('streamWorkspace').scrollTop = 0;

    if (!items.length) {
      sentinel.hidden = true;
      listEl.innerHTML = `<div class="muted" style="text-align:center;padding:3em 1em">暂无匹配的记录</div>`;
      return;
    }

    appendNextStreamPage(targetCount);
  }

  function appendNextStreamPage(batchSize = STREAM_PAGE_SIZE) {
    const items = state.streamFilteredCache;
    const start = state.streamRenderedCount;
    if (start >= items.length) {
      $('streamLoadSentinel').hidden = true;
      return;
    }
    const end = Math.min(items.length, start + batchSize);
    const folderMap = new Map(state.folders.map(f => [f.id, f]));
    const q = state.searchQuery.trim();
    const frag = document.createDocumentFragment();

    const newCards = [];
    for (let i = start; i < end; i++) {
      const c = buildSingleStreamCard(items[i], q, folderMap);
      newCards.push(c);
      frag.appendChild(c);
    }
    $('memoStreamList').appendChild(frag);
    newCards.forEach(syncCardCollapseDOM);
    state.streamRenderedCount = end;

    const sentinel = $('streamLoadSentinel');
    if (end < items.length) {
      sentinel.hidden = false;
      sentinel.textContent = `已加载 ${end} / ${items.length} 条 · 下滑继续加载…`;
    } else {
      sentinel.hidden = true;
    }
    setTimeout(() => window.JingJiCloud?.hydrateVisibleImages?.(), 40);
  }

  // 事件委托处理整个卡片流的点击交互（极大降低 7,000+ 卡片的内存开销）
  function bindStreamDelegation() {
    $('memoStreamList').addEventListener('click', async e => {
      const card = e.target.closest('.memo-card');
      if (!card) return;
      const nid = card.dataset.id;
      const n = state.notes.find(x => x.id === nid);
      if (!n) return;

      const copyCodeBtn = e.target.closest('button.jj-copy-code');
      if (copyCodeBtn) {
        const codeTxt = copyCodeBtn.closest('.jj-code-wrap')?.querySelector('code')?.textContent || '';
        await navigator.clipboard.writeText(codeTxt);
        copyCodeBtn.textContent = '✓ 已复制';
        setTimeout(() => { copyCodeBtn.textContent = '复制代码'; }, 1200);
        return;
      }

      const ocrBtn = e.target.closest('button.jj-fig-ocr');
      if (ocrBtn) {
        e.stopPropagation();
        ocrBtn.disabled = true;
        ocrBtn.textContent = '识别中…';
        try {
          const txt = await ocrImageAsset(ocrBtn.dataset.asset);
          if (txt) {
            await navigator.clipboard.writeText(txt);
            window.JingJiToast?.show?.('✓ 已提取图中文字并复制到剪贴板！');
            ocrBtn.textContent = '✓ 已复制文字';
          } else {
            ocrBtn.textContent = '无文字';
          }
        } catch (err) {
          alert('OCR 失败：' + (err.message || err));
        } finally {
          setTimeout(() => { ocrBtn.disabled = false; ocrBtn.textContent = '🔍 识字'; }, 1800);
        }
        return;
      }

      const tagChip = e.target.closest('.jj-tag-chip');
      if (tagChip) {
        const tg = tagChip.dataset.tag;
        state.filterTag = state.filterTag === tg ? '' : tg;
        renderAll();
        return;
      }

      const wiki = e.target.closest('.jj-wikilink');
      if (wiki) { openByTitle(wiki.dataset.wikilink); return; }

      const imgCell = e.target.closest('.memo-img-cell');
      if (imgCell) {
        const allImgs = [...card.querySelectorAll('.memo-img-cell img')].map(im => im.getAttribute('src') || im.src);
        const idx = Number(imgCell.dataset.imgIdx) || 0;
        openLightbox(allImgs, idx);
        return;
      }

      const zoomImg = e.target.closest('img.jj-zoomable, img.jj-inline-img');
      if (zoomImg) { openLightbox([zoomImg.getAttribute('src') || zoomImg.src], 0); return; }

      const actEl = e.target.closest('[data-act]');
      if (!actEl) return;
      const act = actEl.dataset.act;

      if (act === 'toggle-fold') {
        const wasExpanded = state.expandedMemos.has(n.id);
        const ws = $('streamWorkspace');
        const prevTop = card.getBoundingClientRect().top;
        const wsTop = ws.getBoundingClientRect().top;

        if (wasExpanded) state.expandedMemos.delete(n.id);
        else state.expandedMemos.add(n.id);

        syncCardCollapseDOM(card);
        if (wasExpanded && prevTop < wsTop) {
          ws.scrollTop += (card.getBoundingClientRect().top - wsTop - 16);
        }
      } else if (act === 'share-card') {
        window.JingJiShareCard?.open(n);
      } else if (act === 'pin') {
        const d = await api('./api/note', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: n.id, pinned: !n.pinned }),
        });
        replaceNoteInState(d.note);
        sortNotesInMemory();
        renderAll();
      } else if (act === 'edit') {
        state.editingMemoId = n.id;
        renderStreamList({ resetScroll: false });
      } else if (act === 'open-doc') {
        state.filterTag = ''; state.filterDate = ''; state.nav = 'docs';
        renderAll();
        await openDocInEditor(n.id);
      } else if (act === 'to-doc') {
        const firstLine = (n.content || '').trim().split('\n')[0]?.replace(/^[#\-*>\s]+/, '').slice(0, 36) || '速记整理';
        const d = await api('./api/note', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: n.id, kind: 'doc', title: firstLine, folder: 'inbox' }),
        });
        replaceNoteInState(d.note);
        state.nav = 'docs';
        renderAll();
        await openDocInEditor(n.id);
      } else if (act === 'copy') {
        await navigator.clipboard.writeText((n.title ? `# ${n.title}\n\n` : '') + (n.content || ''));
        actEl.textContent = '已复制';
        setTimeout(() => { actEl.textContent = '复制'; }, 1000);
      } else if (act === 'trash') {
        const d = await api(`./api/note/${encodeURIComponent(n.id)}/trash`, { method: 'POST', body: '{}' });
        replaceNoteInState(d.note);
        card.remove();
        renderSidebar();
      } else if (act === 'restore') {
        const d = await api(`./api/note/${encodeURIComponent(n.id)}/restore`, { method: 'POST', body: '{}' });
        replaceNoteInState(d.note);
        card.remove();
        renderSidebar();
      } else if (act === 'purge') {
        if (!confirm('彻底删除后将同步在云端抹除此条记录且无法恢复，确定删除吗？')) return;
        await api(`./api/note/${encodeURIComponent(n.id)}/purge`, { method: 'POST', body: '{}' });
        state.notes = state.notes.filter(x => x.id !== n.id);
        card.remove();
        renderSidebar();
      }
    });

    sentinelObserver = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) {
        appendNextStreamPage(STREAM_PAGE_SIZE);
      }
    }, { root: $('streamWorkspace'), rootMargin: '320px 0px' });
    sentinelObserver.observe($('streamLoadSentinel'));
  }

  function sortNotesInMemory() {
    state.notes.sort((a, b) => (Number(!!b.pinned) - Number(!!a.pinned)) || ((b.ct || b.mt) - (a.ct || a.mt)));
  }

  async function saveMemoInlineEdit(nid, md) {
    const d = await api('./api/note', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: nid, content: md }),
    });
    replaceNoteInState(d.note);
    state.editingMemoId = ''; inlineMemoEditor = null;
    renderSidebar();
    renderStreamList({ resetScroll: false });
  }

  async function submitNewMemo() {
    const md = quickEditor.getMarkdown().trim();
    if (!md) return;
    $('btnSubmitMemo').disabled = true;
    try {
      const d = await api('./api/note', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'memo', content: md }),
      });
      state.notes.unshift(d.note);
      sortNotesInMemory();
      quickEditor.clear();
      try { localStorage.removeItem(QUICK_DRAFT_KEY); } catch { }
      renderAll();
    } finally {
      $('btnSubmitMemo').disabled = false;
    }
  }

  /* ══════════════════════ 文稿库与长文工作台 ══════════════════════ */
  function getFilteredDocs() {
    const folderFilter = state.nav.startsWith('folder:') ? state.nav.slice(7) : '';
    const q = state.docSearchQuery.trim().toLowerCase();
    const list = state.notes.filter(n => {
      if (n.trashed || n.kind !== 'doc') return false;
      if (folderFilter && (n.folder || 'inbox') !== folderFilter) return false;
      if (q) {
        const hay = `${n.title || ''}\n${n.content || ''}\n${(n.tags || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (!!b.pinned !== !!a.pinned) return Number(!!b.pinned) - Number(!!a.pinned);
      if (state.docSort === 'ct') return (b.ct || 0) - (a.ct || 0);
      if (state.docSort === 'title') return (a.title || '').localeCompare(b.title || '', 'zh-CN');
      return (b.mt || 0) - (a.mt || 0);
    });
    return list;
  }

  function renderDocList() {
    const folderId = state.nav.startsWith('folder:') ? state.nav.slice(7) : '';
    const fObj = folderId ? state.folders.find(x => x.id === folderId) : null;
    $('docListHeading').textContent = fObj ? `${fObj.icon || '📁'} ${fObj.name}` : '📄 全部文稿';

    const docs = getFilteredDocs();
    const container = $('docCardsList');
    container.innerHTML = '';

    if (!docs.length) {
      container.innerHTML = `<div class="muted" style="text-align:center;padding:2.4em 1em;font-size:.9em">该目录下暂无文稿</div>`;
      return;
    }

    const frag = document.createDocumentFragment();
    for (const d of docs.slice(0, 300)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'doc-item-card' + (d.id === state.activeDocId ? ' is-active' : '');
      const tagStr = (d.tags || []).slice(0, 3).map(t => `#${t}`).join(' ');
      btn.innerHTML = `
        <div class="dic-title">${d.pinned ? '📌 ' : ''}${esc(d.title || '无标题文稿')}</div>
        <div class="dic-excerpt">${esc(d.excerpt || '空白文稿…')}</div>
        <div class="dic-meta">
          <span>${esc(fmtRelTime(d.mt))}</span>
          <span>· ${d.charCount || (d.content || '').length} 字</span>
          ${tagStr ? `<span style="color:var(--accent)">${esc(tagStr)}</span>` : ''}
        </div>
      `;
      btn.onclick = () => openDocInEditor(d.id);
      frag.appendChild(btn);
    }
    container.appendChild(frag);
  }

  async function openDocInEditor(nid, opts = {}) {
    if (dirtyDocPayload && dirtyDocPayload.id !== nid) await flushActiveDocSave();
    const d = await api(`./api/note/${encodeURIComponent(nid)}`);
    const note = d.note;
    replaceNoteInState(note);
    state.activeDocId = note.id;
    state.activeDocBacklinks = d.backlinks || [];

    $('docEmptyState').hidden = true;
    $('docActiveWrap').hidden = false;
    $('docTitleInput').value = note.title || '';
    $('docFolderSelect').value = note.folder || 'inbox';
    $('btnToggleDocPin').textContent = note.pinned ? '📌 已置顶' : '📌 置顶';
    $('docSaveIndicator').textContent = '已保存';

    docEditor.setMarkdown(note.content || '', { silent: true });
    renderActiveDocTags(note);
    renderActiveDocOutline(note.content || '');
    renderActiveDocFooter(note, state.activeDocBacklinks);
    renderDocList();

    if (!opts.mobileKeepList) document.documentElement.setAttribute('data-mobile-doc', 'open');
    setTimeout(() => window.JingJiCloud?.hydrateVisibleImages?.(), 60);
  }

  function renderActiveDocTags(note) {
    const wrap = $('docTagPills');
    wrap.innerHTML = '';
    for (const t of (note.tags || [])) {
      const span = document.createElement('span');
      span.className = 'doc-tag-pill';
      span.innerHTML = `#${esc(t)} <button type="button" title="移除标签">✕</button>`;
      span.querySelector('button').onclick = async () => {
        const cur = state.notes.find(x => x.id === state.activeDocId);
        if (!cur) return;
        const res = await api('./api/note', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: cur.id, tags: (cur.tags || []).filter(x => x !== t) }),
        });
        replaceNoteInState(res.note);
        renderActiveDocTags(res.note);
        renderSidebar();
        renderDocList();
      };
      wrap.appendChild(span);
    }
  }

  function renderActiveDocOutline(md) {
    const box = $('docOutlineBox');
    const heads = window.JingJiMarkdown.extractHeadings(md);
    if (!heads.length) {
      box.innerHTML = '<div class="muted">正文中输入 # / ## 标题后将在此生成章节目录</div>';
      return;
    }
    box.innerHTML = heads.map(h =>
      `<button type="button" class="outline-item" style="padding-left:${(h.level - 1) * 1.1}em">${esc(h.text)}</button>`
    ).join('');
    box.querySelectorAll('.outline-item').forEach((btn, idx) => {
      btn.onclick = () => {
        docEditor.richEl.querySelectorAll('h1, h2, h3')[idx]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
    });
  }

  function renderActiveDocFooter(note, backlinks) {
    const chars = (note.content || '').replace(/\s+/g, '').length;
    const readMin = Math.max(1, Math.round(chars / 420));
    $('docMetaStats').textContent = `全文 ${chars} 字（约 ${readMin} 分钟阅读） · 创建于 ${fmtRelTime(note.ct)} · 修改于 ${fmtRelTime(note.mt)}`;

    const blBox = $('docBacklinksBox');
    const blList = $('docBacklinksList');
    if (!backlinks || !backlinks.length) { blBox.hidden = true; return; }
    blBox.hidden = false;
    blList.innerHTML = '';
    for (const b of backlinks) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bl-item';
      btn.innerHTML = `<div><b>${b.kind === 'doc' ? '📄 ' : '⚡ '}${esc(b.title)}</b></div><div class="muted" style="font-size:.86em;margin-top:2px">${esc(b.excerpt)}</div>`;
      btn.onclick = () => {
        if (b.kind === 'doc') openDocInEditor(b.id);
        else {
          state.nav = 'memos';
          state.searchQuery = b.excerpt.slice(0, 14);
          $('globalSearchInput').value = state.searchQuery;
          renderAll();
        }
      };
      blList.appendChild(btn);
    }
  }

  function scheduleActiveDocSave() {
    if (!state.activeDocId) return;
    const title = $('docTitleInput').value;
    const content = docEditor.getMarkdown();
    const folder = $('docFolderSelect').value || 'inbox';
    dirtyDocPayload = { id: state.activeDocId, title, content, folder, kind: 'doc' };
    $('docSaveIndicator').textContent = '正在保存…';
    renderActiveDocOutline(content);
    clearTimeout(docSaveTimer);
    docSaveTimer = setTimeout(() => flushActiveDocSave(), 650);
  }

  async function flushActiveDocSave() {
    clearTimeout(docSaveTimer);
    if (!dirtyDocPayload) return;
    const payload = dirtyDocPayload;
    dirtyDocPayload = null;
    try {
      const res = await api('./api/note', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      replaceNoteInState(res.note);
      if (state.activeDocId === res.note.id) {
        $('docSaveIndicator').textContent = state.isLocal ? '已保存 · 本地 .md 已同步' : '已保存';
        renderActiveDocTags(res.note);
        renderActiveDocFooter(res.note, res.backlinks || []);
      }
      renderSidebar();
      renderDocList();
    } catch {
      $('docSaveIndicator').textContent = '⚠ 待重连保存';
      dirtyDocPayload = payload;
    }
  }

  async function createNewDoc(initialContent = '', initialTitle = '') {
    if (dirtyDocPayload) await flushActiveDocSave();
    const folder = state.nav.startsWith('folder:') ? state.nav.slice(7) : 'inbox';
    const d = await api('./api/note', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'doc', title: initialTitle, content: initialContent, folder }),
    });
    state.notes.unshift(d.note);
    state.filterTag = ''; state.filterDate = '';
    if (isStreamMode()) state.nav = 'docs';
    document.documentElement.setAttribute('data-mobile-tab', 'docs');
    syncMobileTabHighlight();
    renderAll();
    await openDocInEditor(d.note.id);
    setTimeout(() => $('docTitleInput').focus(), 60);
  }

  function replaceNoteInState(note) {
    const idx = state.notes.findIndex(x => x.id === note.id);
    if (idx >= 0) state.notes[idx] = note;
    else state.notes.unshift(note);
  }

  async function openByTitle(title) {
    const t = String(title || '').trim();
    if (!t) return;
    const found = state.notes.find(n => !n.trashed && n.kind === 'doc' && (n.title || '').trim() === t);
    if (found) {
      state.filterTag = ''; state.filterDate = ''; state.nav = 'docs';
      renderAll();
      await openDocInEditor(found.id);
    } else if (confirm(`尚未找到标题为「${t}」的文稿，是否立即新建该篇文稿？`)) {
      await createNewDoc('', t);
    }
  }

  async function openHistoryModal() {
    if (!state.activeDocId) return;
    const modal = $('historyModal');
    const body = $('historyModalBody');
    modal.hidden = false;
    body.innerHTML = '<div class="muted">正在读取历史快照…</div>';
    const d = await api(`./api/note/${encodeURIComponent(state.activeDocId)}/history`);
    const items = d.items || [];
    if (!items.length) {
      body.innerHTML = '<div class="muted" style="padding:1.2em 0">当前文稿暂无历史修改快照（每次较大幅度修改将自动留档）</div>';
      return;
    }
    body.innerHTML = items.map(it => `
      <div class="cloud-card" style="margin-bottom:.7em">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:.6em">
          <b>${esc(fmtRelTime(it.mt))} · ${it.charCount || 0} 字</b>
          <button type="button" class="btn tiny" data-vid="${esc(it.versionId)}">恢复此版本</button>
        </div>
        <pre style="white-space:pre-wrap;font-size:.86em;max-height:140px;overflow-y:auto;margin:.6em 0 0;color:var(--muted)">${esc(it.content || '')}</pre>
      </div>
    `).join('');
    body.querySelectorAll('[data-vid]').forEach(btn => {
      btn.onclick = async () => {
        if (!confirm('确定恢复到该历史版本吗？（当前正文也会自动留存一份快照）')) return;
        const res = await api(`./api/note/${encodeURIComponent(state.activeDocId)}/restore-version`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ versionId: btn.dataset.vid }),
        });
        replaceNoteInState(res.note);
        modal.hidden = true;
        await openDocInEditor(res.note.id, { preserveMobilePane: true });
      };
    });
  }

  function renderLightboxView() {
    const lb = $('imgLightbox');
    const imgEl = $('imgLightboxTarget');
    const list = lightboxState.images;
    if (!list.length) { lb.hidden = true; return; }
    const idx = ((lightboxState.index % list.length) + list.length) % list.length;
    lightboxState.index = idx;

    imgEl.onload = () => {
      // 超长截图（高宽比 > 2.2）自动开启原尺寸纵向阅读模式，避免缩成一条看不清
      if (imgEl.naturalHeight > imgEl.naturalWidth * 2.2 && !lightboxState._manualZoom) {
        lightboxState.actualSize = true;
        syncLightboxZoomUI();
      }
    };
    imgEl.src = list[idx];
    $('lightboxCounter').textContent = list.length > 1 ? `${idx + 1} / ${list.length}` : '原图查看';
    $('btnLightboxPrev').hidden = list.length <= 1;
    $('btnLightboxNext').hidden = list.length <= 1;
    syncLightboxZoomUI();
    $('lightboxStage').scrollTop = 0;
  }

  function syncLightboxZoomUI() {
    $('imgLightbox').classList.toggle('is-actual', !!lightboxState.actualSize);
    $('btnLightboxZoom').textContent = lightboxState.actualSize ? '🗗 适应窗口' : '🔍 1:1 原尺寸';
  }

  function openLightbox(imagesOrSrc, startIdx = 0) {
    const arr = Array.isArray(imagesOrSrc) ? imagesOrSrc.filter(Boolean) : [imagesOrSrc].filter(Boolean);
    if (!arr.length) return;
    lightboxState = { images: arr, index: startIdx, actualSize: false, _manualZoom: false };
    $('imgLightbox').hidden = false;
    renderLightboxView();
  }

  /* ══════════════════════ UI 事件绑定 ══════════════════════ */
  function initUIEvents() {
    let initialDraft = '';
    try { initialDraft = localStorage.getItem(QUICK_DRAFT_KEY) || ''; } catch { }
    quickEditor = new window.JingJiEditor({
      mount: $('quickEditorMount'),
      compact: true,
      initialMarkdown: initialDraft,
      placeholder: '此刻在想什么？输入 / 呼出指令菜单，支持 #多级/标签、Ctrl+V 直接粘贴截图…',
      onUploadImage: uploadImageFile,
      onOcrImage: ocrImageAsset,
      getSuggestions: getEditorSuggestions,
      onChange: md => { try { localStorage.setItem(QUICK_DRAFT_KEY, md); } catch { } },
      onSubmit: () => submitNewMemo(),
    });

    docEditor = new window.JingJiEditor({
      mount: $('docEditorMount'),
      compact: false,
      placeholder: '开始写作… 行首输入 / 呼出菜单，# 变标题，⊞ 插入表格，Ctrl+V 贴图识字，Ctrl+/ 切源码',
      onUploadImage: uploadImageFile,
      onOcrImage: ocrImageAsset,
      getSuggestions: getEditorSuggestions,
      onChange: () => scheduleActiveDocSave(),
    });

    bindStreamDelegation();

    $('btnSubmitMemo').onclick = () => submitNewMemo();
    $('btnPromoteDraftToDoc').onclick = async () => {
      const md = quickEditor.getMarkdown().trim();
      quickEditor.clear();
      try { localStorage.removeItem(QUICK_DRAFT_KEY); } catch { }
      await createNewDoc(md, '');
    };

    document.querySelectorAll('#primaryNav .sb-item').forEach(btn => {
      btn.onclick = () => {
        state.filterTag = ''; state.filterDate = '';
        switchNav(btn.dataset.nav);
        closeMobileBrowseIfOpen();
      };
    });

    $('btnNewDoc').onclick = () => createNewDoc();
    $('btnCreateDocInPane').onclick = () => createNewDoc();
    $('btnJumpQuick').onclick = () => {
      state.filterTag = ''; state.filterDate = '';
      switchNav('memos');
      setTimeout(() => quickEditor.focus(), 50);
    };

    $('btnToggleNight').onclick = () => toggleDayNight();
    $('btnMobileNightTop').onclick = () => toggleDayNight();
    $('btnToggleZen').onclick = () => toggleZenMode();
    if ($('btnToggleSidebar')) $('btnToggleSidebar').onclick = () => toggleSidebarCollapse();

    $('btnAddFolder').onclick = async () => {
      const name = prompt('新建文稿文件夹名称：');
      if (!name || !name.trim()) return;
      const d = await api('./api/folders', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create', name: name.trim(), icon: '📁' }),
      });
      state.folders = d.folders;
      renderAll();
    };

    $('btnClearFilter').onclick = () => { state.filterTag = ''; renderAll(); };
    $('btnShuffleReview').onclick = () => { shuffleReviewNotes(); renderStreamList({ resetScroll: true }); };

    $('btnToggleTagSec').onclick = () => {
      state.tagSecCollapsed = !state.tagSecCollapsed;
      renderTagTree(state.notes.filter(n => !n.trashed));
    };
    $('btnExpandAllTags').onclick = () => {
      state.showAllRootTags = !state.showAllRootTags;
      renderTagTree(state.notes.filter(n => !n.trashed));
    };

    $('tagFilterInput').addEventListener('input', e => {
      state.tagSearchQuery = e.target.value;
      renderTagTree(state.notes.filter(n => !n.trashed));
    });

    $('globalSearchInput').addEventListener('input', e => {
      state.searchQuery = e.target.value;
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => renderStreamList({ resetScroll: true }), 120);
    });
    $('docSearchInput').addEventListener('input', e => {
      state.docSearchQuery = e.target.value;
      renderDocList();
    });
    $('docSortSelect').addEventListener('change', e => {
      state.docSort = e.target.value;
      renderDocList();
    });

    $('docTitleInput').addEventListener('input', () => scheduleActiveDocSave());
    $('docTitleInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); docEditor.focus(); }
    });
    $('docFolderSelect').addEventListener('change', () => {
      scheduleActiveDocSave();
      flushActiveDocSave();
    });

    $('docAddTagInput').addEventListener('keydown', async e => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        const val = e.target.value.trim().replace(/^#+/, '').replace(/^\/+|\/+$/g, '');
        if (!val || !state.activeDocId) return;
        e.target.value = '';
        const cur = state.notes.find(x => x.id === state.activeDocId);
        const res = await api('./api/note', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: state.activeDocId, tags: [...new Set([...(cur?.tags || []), val])] }),
        });
        replaceNoteInState(res.note);
        renderActiveDocTags(res.note);
        renderSidebar();
        renderDocList();
      }
    });

    $('btnToggleDocPin').onclick = async () => {
      const cur = state.notes.find(x => x.id === state.activeDocId);
      if (!cur) return;
      const res = await api('./api/note', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: cur.id, pinned: !cur.pinned }),
      });
      replaceNoteInState(res.note);
      $('btnToggleDocPin').textContent = res.note.pinned ? '📌 已置顶' : '📌 置顶';
      renderSidebar();
      renderDocList();
    };

    $('btnDocShareCard').onclick = async () => {
      await flushActiveDocSave();
      const cur = state.notes.find(x => x.id === state.activeDocId);
      if (!cur) return;
      const selected = window.getSelection()?.toString().trim();
      window.JingJiShareCard?.open({ ...cur, text: selected || cur.content || '' });
    };

    $('btnToggleOutline').onclick = () => { $('docOutlineBox').hidden = !$('docOutlineBox').hidden; };
    $('btnOpenHistory').onclick = () => openHistoryModal();

    $('btnDownloadSingleMd').onclick = async () => {
      await flushActiveDocSave();
      const cur = state.notes.find(x => x.id === state.activeDocId);
      if (!cur) return;
      const text = (cur.title ? `# ${cur.title}\n\n` : '') + (cur.content || '');
      const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${(cur.title || '未命名文稿').replace(/[\\/:*?"<>|]/g, '_')}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    };

    $('btnDocToMemo').onclick = async () => {
      await flushActiveDocSave();
      const cur = state.notes.find(x => x.id === state.activeDocId);
      if (!cur) return;
      const mergedBody = (cur.title ? `**${cur.title}**\n\n` : '') + (cur.content || '');
      const res = await api('./api/note', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: cur.id, kind: 'memo', title: '', content: mergedBody }),
      });
      replaceNoteInState(res.note);
      state.activeDocId = '';
      switchNav('memos');
    };

    $('btnTrashDoc').onclick = async () => {
      if (!state.activeDocId) return;
      const res = await api(`./api/note/${encodeURIComponent(state.activeDocId)}/trash`, { method: 'POST', body: '{}' });
      replaceNoteInState(res.note);
      state.activeDocId = '';
      document.documentElement.removeAttribute('data-mobile-doc');
      renderAll();
    };

    $('btnMobileBackToList').onclick = async () => {
      await flushActiveDocSave();
      document.documentElement.removeAttribute('data-mobile-doc');
    };

    $('btnSyncJingduNotes').onclick = async () => {
      const btn = $('btnSyncJingduNotes');
      btn.disabled = true;
      const orig = btn.textContent;
      btn.textContent = '同步中…';
      try {
        const res = await api('./api/sync-jingdu-notes', { method: 'POST', body: '{}' });
        await reloadDataSilently();
        state.nav = 'memos';
        state.filterTag = '静读';
        state.expandedTagRoots.add('静读');
        renderAll();
        const extra = res.addedCount ? `（新增 ${res.addedCount} 条）` : '（已是最新）';
        window.JingJiToast?.show?.(`✓ 已同步 ${res.syncedBooks} 本书 · 共 ${res.totalHighlights} 条静读笔记${extra}`, 3200);
      } catch (e) {
        alert('同步静读笔记失败：' + (e.message || e));
      } finally {
        btn.disabled = false;
        btn.textContent = orig;
      }
    };

    $('btnImportFiles').onclick = () => $('importFileInput').click();
    $('importFileInput').onchange = async e => {
      const files = [...(e.target.files || [])];
      e.target.value = '';
      if (!files.length) return;
      let totalImp = 0;
      const textPayload = [];
      for (const f of files) {
        if (f.name.toLowerCase().endsWith('.zip')) {
          window.JingJiToast?.show?.('正在解析并导入 flomo 压缩包，请稍候…', 6000);
          const resp = await fetch('./api/import-zip', {
            method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: f,
          });
          const zd = await resp.json();
          if (!zd.ok) { alert('ZIP 导入失败：' + (zd.error || '')); continue; }
          totalImp += zd.importedMemos || 0;
        } else {
          textPayload.push({ name: f.name, content: await f.text() });
        }
      }
      if (textPayload.length) {
        const d = await api('./api/import', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ files: textPayload }),
        });
        totalImp += d.imported || 0;
      }
      window.JingJiToast?.show?.(`✓ 导入完成，新增 ${totalImp} 条笔记！`, 3000);
      await reloadDataSilently();
    };

    $('btnOpenExportDir').onclick = () => api('./api/open-export-dir', { method: 'POST', body: '{}' });
    $('btnOpenCloud').onclick = () => window.JingJiCloud.openModal();
    $('btnMobileSyncTop').onclick = () => window.JingJiCloud.openModal();
    $('btnBannerPair').onclick = () => window.JingJiCloud.openModal();
    $('btnOpenTheme').onclick = () => { $('themeModal').hidden = false; };
    $('btnMobileThemeTop').onclick = () => { $('themeModal').hidden = false; };
    if ($('btnTopFontPanel')) $('btnTopFontPanel').onclick = () => { $('themeModal').hidden = false; };
    if ($('btnDocFontPanel')) $('btnDocFontPanel').onclick = () => { $('themeModal').hidden = false; };
    if ($('btnDocMobileFont')) $('btnDocMobileFont').onclick = () => { $('themeModal').hidden = false; };
    document.querySelectorAll('[data-fs-delta]').forEach(btn => {
      btn.onclick = () => stepFontSize(Number(btn.dataset.fsDelta));
    });
    document.querySelectorAll('#fsPresetGrid .fs-preset-btn').forEach(btn => {
      btn.onclick = () => savePrefs({ fs: Number(btn.dataset.fs), uiFs: Number(btn.dataset.uifs) });
    });
    $('btnRetryConn').onclick = () => reloadDataSilently();

    document.querySelectorAll('#mobileTabbar .mtab[data-mtab]').forEach(btn => {
      btn.onclick = () => {
        const tab = btn.dataset.mtab;
        if (tab === 'cloud') { window.JingJiCloud.openModal(); return; }
        document.documentElement.setAttribute('data-mobile-tab', tab);
        document.documentElement.removeAttribute('data-mobile-doc');
        state.filterTag = '';
        if (tab === 'memos') switchNav('memos');
        else if (tab === 'docs') switchNav('docs');
        syncMobileTabHighlight();
      };
    });
    $('btnMobileQuickNew').onclick = () => createNewDoc();

    document.querySelectorAll('#themeSwatches .swatch').forEach(sw => {
      sw.onclick = () => savePrefs({ theme: sw.dataset.t });
    });
    $('rngFontSize').oninput = e => savePrefs({ fs: Number(e.target.value) });
    $('rngUiFontSize').oninput = e => savePrefs({ uiFs: Number(e.target.value) });
    $('rngLineHeight').oninput = e => savePrefs({ lh: Number(e.target.value) });
    $('selFontFamily').onchange = e => savePrefs({ font: e.target.value });
    $('selFontWeight').onchange = e => savePrefs({ fw: Number(e.target.value) });
    if ($('selPcAlign')) $('selPcAlign').onchange = e => savePrefs({ pcAlign: e.target.value });
    $('selPaperWidth').onchange = e => savePrefs({ paperW: e.target.value });

    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.onclick = () => { $(btn.dataset.close).hidden = true; };
    });
    document.querySelectorAll('.modal-backdrop').forEach(bd => {
      bd.addEventListener('click', e => { if (e.target === bd) bd.hidden = true; });
    });
    $('btnCloseLightbox').onclick = () => { $('imgLightbox').hidden = true; };
    $('btnLightboxPrev').onclick = e => {
      e.stopPropagation();
      lightboxState.index--;
      lightboxState._manualZoom = false;
      lightboxState.actualSize = false;
      renderLightboxView();
    };
    $('btnLightboxNext').onclick = e => {
      e.stopPropagation();
      lightboxState.index++;
      lightboxState._manualZoom = false;
      lightboxState.actualSize = false;
      renderLightboxView();
    };
    $('btnLightboxZoom').onclick = e => {
      e.stopPropagation();
      lightboxState._manualZoom = true;
      lightboxState.actualSize = !lightboxState.actualSize;
      syncLightboxZoomUI();
    };
    $('imgLightboxTarget').onclick = e => {
      e.stopPropagation();
      lightboxState._manualZoom = true;
      lightboxState.actualSize = !lightboxState.actualSize;
      syncLightboxZoomUI();
    };
    $('lightboxStage').addEventListener('click', e => {
      if (e.target === $('lightboxStage')) $('imgLightbox').hidden = true;
    });

    window.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (isStreamMode()) $('globalSearchInput').focus();
        else $('docSearchInput').focus();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        createNewDoc();
      } else if (e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        switchNav('memos');
        setTimeout(() => quickEditor.focus(), 40);
      } else if (e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        toggleSidebarCollapse();
      } else if (e.altKey && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        stepFontSize(1);
      } else if (e.altKey && e.key === '-') {
        e.preventDefault();
        stepFontSize(-1);
      } else if (e.altKey && e.key === '0') {
        e.preventDefault();
        savePrefs({ fs: window.innerWidth <= 860 ? 18 : 19, uiFs: window.innerWidth <= 860 ? 15.5 : 16 });
      } else if (e.key === 'F11' && !isStreamMode()) {
        e.preventDefault();
        toggleZenMode();
      } else if (!$('imgLightbox').hidden && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        if (lightboxState.images.length > 1) {
          lightboxState.index += (e.key === 'ArrowRight' ? 1 : -1);
          lightboxState._manualZoom = false;
          lightboxState.actualSize = false;
          renderLightboxView();
        }
      } else if (e.key === 'Escape') {
        $('imgLightbox').hidden = true;
        $('cloudModal').hidden = true;
        $('themeModal').hidden = true;
        $('historyModal').hidden = true;
        $('shareCardModal').hidden = true;
        if (state.zenMode) toggleZenMode();
      }
    });

    window.addEventListener('beforeunload', () => {
      if (dirtyDocPayload) flushActiveDocSave();
    });

    document.addEventListener('visibilitychange', async () => {
      if (document.visibilityState === 'visible' && !state.isStandalonePwa) {
        try {
          const st = await api('./api/cloud/status');
          updateCloudBadge(st);
          if (Number(st.lastSyncAt || 0) > lastKnownSyncAt + 0.1) await reloadDataSilently();
        } catch { }
      }
    });

    if (!state.isStandalonePwa) {
      setInterval(async () => {
        if (document.visibilityState !== 'visible') return;
        try {
          const st = await api('./api/cloud/status');
          updateCloudBadge(st);
          if (Number(st.lastSyncAt || 0) > lastKnownSyncAt + 0.1) await reloadDataSilently();
        } catch { }
      }, 15000);
    }
  }

  loadLocalPrefs();
  initUIEvents();
  bootstrap();

  return {
    reloadDataSilently,
    onCloudStateChanged: updateCloudBadge,
    openByTitle,
    openLightbox,
    canOcr: () => state.isLocal,
  };
})();
