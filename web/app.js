/* ══════════════ 静记 2.0 · 双模主应用控制器 (app.js) ══════════════ */
'use strict';

window.JingJiApp = (() => {
  const PREF_LS_KEY = 'jingji.device.prefs.v1';
  const DAY_THEME_LS_KEY = 'jingji.device.dayTheme.v1';
  const QUICK_DRAFT_KEY = 'jingji.quick.draft.v1';

  const THEME_COLORS = {
    paper: '#f7f4ee', warm: '#f4e8d0', green: '#d3e5d3',
    white: '#f8f9fb', night: '#16191e', black: '#000000',
  };

  const FONT_STACKS = {
    sans: '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
    serif: '"Source Han Serif SC", "Noto Serif SC", "Songti SC", "SimSun", Georgia, serif',
    kai: '"LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", serif',
  };

  const state = {
    isLocal: false,
    canSyncJingdu: false,
    isStandalonePwa: false,
    exportDir: '',
    folders: [],
    notes: [],
    cloud: {},
    nav: 'memos',          // 'memos' | 'docs' | 'todos' | 'all' | 'pinned' | 'review' | 'trash' | 'folder:<id>'
    filterTag: '',
    filterDate: '',
    searchQuery: '',
    docSearchQuery: '',
    docSort: 'mt',
    activeDocId: '',
    activeDocBacklinks: [],
    editingMemoId: '',
    expandedMemos: new Set(),
    reviewSeedIds: [],
    zenMode: false,
    prefs: {
      theme: 'paper',
      fs: window.innerWidth <= 860 ? 16 : 17,
      lh: 1.8,
      font: 'sans',
      paperW: '760px',
    },
  };

  let quickEditor = null;
  let docEditor = null;
  let inlineMemoEditor = null;
  let docSaveTimer = null;
  let dirtyDocPayload = null;
  let lastKnownSyncAt = 0;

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
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ asset: assetName }),
    });
    return d.text || '';
  }

  function getEditorSuggestions() {
    const tagSet = new Set();
    const noteTitles = [];
    for (const n of state.notes) {
      if (n.trashed) continue;
      for (const t of (n.tags || [])) tagSet.add(t);
      if (n.kind === 'doc' && n.title) noteTitles.push(n.title);
    }
    return { tags: [...tagSet].sort(), notes: noteTitles };
  }

  /* ══════════════════════ 外观、日夜一键切换与专注模式 ══════════════════════ */
  function loadLocalPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(PREF_LS_KEY) || 'null');
      if (saved && typeof saved === 'object') state.prefs = { ...state.prefs, ...saved };
    } catch { }
    applyPrefs();
  }

  function applyPrefs() {
    const p = state.prefs;
    const isDark = p.theme === 'night' || p.theme === 'black';
    document.documentElement.setAttribute('data-theme', p.theme || 'paper');
    document.documentElement.style.setProperty('--fs', (p.fs || 17) + 'px');
    document.documentElement.style.setProperty('--lh', String(p.lh || 1.8));
    document.documentElement.style.setProperty('--font-body', FONT_STACKS[p.font] || FONT_STACKS.sans);
    document.documentElement.style.setProperty('--paper-w', p.paperW || '760px');
    const metaTheme = $('metaThemeColor');
    if (metaTheme) metaTheme.content = THEME_COLORS[p.theme] || '#f7f4ee';

    const icon = isDark ? '☀️' : '🌙';
    if ($('btnToggleNight')) $('btnToggleNight').textContent = icon;
    if ($('btnMobileNightTop')) $('btnMobileNightTop').textContent = icon;

    $('lblFsVal').textContent = (p.fs || 17) + 'px';
    $('rngFontSize').value = p.fs || 17;
    $('lblLhVal').textContent = p.lh || 1.8;
    $('rngLineHeight').value = p.lh || 1.8;
    $('selFontFamily').value = p.font || 'sans';
    $('selPaperWidth').value = p.paperW || '760px';
    document.querySelectorAll('#themeSwatches .swatch').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.t === p.theme);
    });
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
    if (isDark) {
      const dayTheme = localStorage.getItem(DAY_THEME_LS_KEY) || 'paper';
      savePrefs({ theme: dayTheme });
    } else {
      try { localStorage.setItem(DAY_THEME_LS_KEY, state.prefs.theme || 'paper'); } catch { }
      savePrefs({ theme: 'night' });
    }
  }

  function toggleZenMode() {
    state.zenMode = !state.zenMode;
    document.documentElement.setAttribute('data-zen', state.zenMode ? '1' : '0');
    $('btnToggleZen').textContent = state.zenMode ? '退出专注' : '⛶ 专注';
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
        if (!state.editingMemoId) renderStreamOrTodo();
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

  /* ══════════════════════ 侧边栏统计、热力图、文件夹与多级标签树 ══════════════════════ */
  function renderSidebar() {
    const activeNotes = state.notes.filter(n => !n.trashed);
    const trashedNotes = state.notes.filter(n => n.trashed);
    const allTasks = window.JingJiMarkdown.extractAllTasks(activeNotes);
    const openTodos = allTasks.filter(t => !t.checked).length;

    $('cntMemos').textContent = activeNotes.filter(n => n.kind !== 'doc').length;
    $('cntDocs').textContent = activeNotes.filter(n => n.kind === 'doc').length;
    $('cntTodos').textContent = openTodos;
    $('cntAll').textContent = activeNotes.length;
    $('cntPinned').textContent = activeNotes.filter(n => n.pinned).length;
    $('cntTrash').textContent = trashedNotes.length;

    document.querySelectorAll('#primaryNav .sb-item').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.nav === state.nav && !state.filterTag);
    });

    renderHeatmap(activeNotes);
    renderFolders(activeNotes);
    renderTagTree(activeNotes);
  }

  function renderHeatmap(activeNotes) {
    const counts = new Map();
    for (const n of activeNotes) {
      const k = dateKey(n.ct || n.mt);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    const grid = $('heatmapGrid');
    grid.innerHTML = '';
    const days = 84;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    let activeDays = 0;

    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const k = dateKey(d.getTime());
      const c = counts.get(k) || 0;
      if (c > 0) activeDays++;
      const cell = document.createElement('div');
      cell.className = 'hm-cell' + (state.filterDate === k ? ' is-selected' : '');
      cell.dataset.lv = c === 0 ? '0' : (c === 1 ? '1' : (c <= 3 ? '2' : '3'));
      cell.title = `${k}：${c} 条记录`;
      cell.onclick = () => {
        state.filterDate = state.filterDate === k ? '' : k;
        if (state.filterDate && !isStreamMode()) state.nav = 'all';
        closeMobileBrowseIfOpen();
        renderAll();
      };
      grid.appendChild(cell);
    }
    $('heatmapStat').textContent = `近12周活跃 ${activeDays} 天`;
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
        state.filterTag = ''; state.filterDate = '';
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
    const tagCounts = new Map();
    for (const n of activeNotes) {
      for (const raw of (n.tags || [])) {
        const parts = String(raw).split('/').filter(Boolean);
        if (!parts.length) continue;
        tagCounts.set(parts[0], (tagCounts.get(parts[0]) || 0) + 1);
        if (parts.length > 1) {
          const full = parts.join('/');
          tagCounts.set(full, (tagCounts.get(full) || 0) + 1);
        }
      }
    }
    const allTags = [...tagCounts.keys()].sort((a, b) => a.localeCompare(b, 'zh-CN'));
    $('cntTagsTotal').textContent = allTags.length ? `${allTags.length}` : '';
    const treeEl = $('tagTree');
    treeEl.innerHTML = '';

    if (!allTags.length) {
      treeEl.innerHTML = '<div class="muted" style="padding:.3em .6em;font-size:.85em">在正文输入 #标签 自动归类</div>';
      return;
    }
    for (const t of allTags) {
      const isSub = t.includes('/');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sb-tag-item' + (isSub ? ' sb-tag-sub' : '') + (state.filterTag === t ? ' is-active' : '');
      const displayLabel = isSub ? '└ #' + t.split('/').slice(1).join('/') : '#' + t;
      btn.innerHTML = `<span>${esc(displayLabel)}</span><span class="sb-cnt">${tagCounts.get(t)}</span>`;
      btn.onclick = () => {
        state.filterTag = state.filterTag === t ? '' : t;
        if (state.filterTag && !isStreamMode()) state.nav = 'all';
        closeMobileBrowseIfOpen();
        renderAll();
      };
      treeEl.appendChild(btn);
    }
  }

  /* ══════════════════════ 视图切换与路由 ══════════════════════ */
  function isStreamMode() {
    if (state.filterTag || state.filterDate) return true;
    return ['memos', 'todos', 'all', 'pinned', 'review', 'trash'].includes(state.nav);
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
      const targetTab = state.nav === 'todos' ? 'todos' : (isStreamMode() ? 'memos' : 'docs');
      document.documentElement.setAttribute('data-mobile-tab', targetTab);
      syncMobileTabHighlight();
    }
  }

  function syncMobileTabHighlight() {
    const cur = document.documentElement.getAttribute('data-mobile-tab') || 'memos';
    document.querySelectorAll('#mobileTabbar .mtab[data-mtab]').forEach(b => {
      b.classList.toggle('is-active', b.dataset.mtab === cur);
    });
  }

  function matchesNoteFilter(n, query) {
    if (state.filterTag) {
      if (!(n.tags || []).some(t => t === state.filterTag || t.startsWith(state.filterTag + '/'))) return false;
    }
    if (state.filterDate && dateKey(n.ct || n.mt) !== state.filterDate) return false;
    if (query) {
      const q = query.toLowerCase();
      const hay = `${n.title || ''}\n${n.content || ''}\n${(n.tags || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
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
      renderStreamOrTodo();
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
    setTimeout(() => window.JingJiCloud?.hydrateVisibleImages?.(), 60);
  }

  function renderStreamHeader() {
    const titles = {
      memos: '⚡ 速记流',
      todos: '☑ 待办清单中心',
      all: '🌐 全部笔记',
      pinned: '📌 已置顶',
      review: '🎲 随机漫步',
      trash: '🗑 回收站（保留30天）',
    };
    $('currentViewTitle').textContent = titles[state.nav] || '⚡ 速记流';

    const chip = $('activeFilterChip');
    const parts = [];
    if (state.filterTag) parts.push('#' + state.filterTag);
    if (state.filterDate) parts.push('📅 ' + state.filterDate);
    chip.hidden = !parts.length;
    if (parts.length) $('activeFilterText').textContent = parts.join(' · ');

    const isTodoView = state.nav === 'todos' && !state.filterTag && !state.filterDate;
    $('quickComposerCard').hidden = (state.nav === 'trash' || state.nav === 'review' || isTodoView);
    $('reviewBar').hidden = state.nav !== 'review';
    $('todoCenterList').hidden = !isTodoView;
    $('memoStreamList').hidden = isTodoView;
  }

  function renderStreamOrTodo() {
    const isTodoView = state.nav === 'todos' && !state.filterTag && !state.filterDate;
    if (isTodoView) renderTodoCenter();
    else renderStreamList();
  }

  /* ══════════════════════ 待办汇总中心 ══════════════════════ */
  function renderTodoCenter() {
    const wrap = $('todoCenterList');
    wrap.innerHTML = '';
    const q = state.searchQuery.trim().toLowerCase();
    const activeNotes = state.notes.filter(n => !n.trashed);
    const allTasks = window.JingJiMarkdown.extractAllTasks(activeNotes)
      .filter(t => !q || t.text.toLowerCase().includes(q) || t.noteTitle.toLowerCase().includes(q));

    if (!allTasks.length) {
      wrap.innerHTML = `<div class="muted" style="text-align:center;padding:3em 1em">暂无待办事项（在任意速记或文稿中输入 <code>- [ ] </code> 即可自动汇总于此）</div>`;
      return;
    }

    const openList = allTasks.filter(t => !t.checked);
    const doneList = allTasks.filter(t => t.checked);

    const buildGroup = (title, items) => {
      if (!items.length) return;
      const box = document.createElement('div');
      box.className = 'todo-group-card';
      box.innerHTML = `<div class="todo-group-head"><span>${esc(title)}</span><span class="muted" style="font-size:.86em">${items.length} 项</span></div>`;
      for (const it of items) {
        const row = document.createElement('div');
        row.className = 'todo-row' + (it.checked ? ' is-done' : '');
        row.innerHTML = `
          <input type="checkbox" class="jj-task-chk" ${it.checked ? 'checked' : ''}/>
          <span class="todo-txt" style="flex:1;line-height:1.6">${esc(it.text)}</span>
          <button type="button" class="todo-src-btn">${it.noteKind === 'doc' ? '📄 ' : '⚡ '}${esc(it.noteTitle)}</button>
        `;
        row.querySelector('input').onchange = async e => {
          const srcNote = state.notes.find(x => x.id === it.noteId);
          if (!srcNote) return;
          const nextMd = window.JingJiMarkdown.toggleTaskAtLine(srcNote.content || '', it.lineIndex, e.target.checked);
          const d = await api('./api/note', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: srcNote.id, content: nextMd }),
          });
          replaceNoteInState(d.note);
          renderSidebar();
          renderTodoCenter();
        };
        row.querySelector('.todo-src-btn').onclick = async () => {
          if (it.noteKind === 'doc') {
            state.nav = 'docs';
            renderAll();
            await openDocInEditor(it.noteId);
          } else {
            state.nav = 'memos';
            renderAll();
            setTimeout(() => {
              document.querySelector(`.memo-card[data-id="${CSS.escape(it.noteId)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }, 60);
          }
        };
        box.appendChild(row);
      }
      wrap.appendChild(box);
    };

    buildGroup('🔥 待完成事项', openList);
    buildGroup('✓ 已完成归档', doneList);
  }

  /* ══════════════════════ 速记流与卡片交互 ══════════════════════ */
  function shuffleReviewNotes() {
    const copy = [...state.notes.filter(n => !n.trashed)];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    state.reviewSeedIds = copy.slice(0, 8).map(x => x.id);
  }

  function renderStreamList() {
    const listEl = $('memoStreamList');
    listEl.innerHTML = '';
    const q = state.searchQuery.trim();

    let items = [];
    if (state.nav === 'trash' && !state.filterTag && !state.filterDate) {
      items = state.notes.filter(n => n.trashed && matchesNoteFilter(n, q));
    } else if (state.nav === 'review' && !state.filterTag && !state.filterDate && !q) {
      if (!state.reviewSeedIds.length) shuffleReviewNotes();
      const map = new Map(state.notes.filter(n => !n.trashed).map(n => [n.id, n]));
      items = state.reviewSeedIds.map(id => map.get(id)).filter(Boolean);
    } else {
      items = state.notes.filter(n => {
        if (n.trashed) return false;
        if (!state.filterTag && !state.filterDate) {
          if (state.nav === 'memos' && n.kind === 'doc') return false;
          if (state.nav === 'pinned' && !n.pinned) return false;
        }
        return matchesNoteFilter(n, q);
      });
      items.sort((a, b) => (Number(!!b.pinned) - Number(!!a.pinned)) || ((b.ct || b.mt) - (a.ct || a.mt)));
    }

    if (!items.length) {
      listEl.innerHTML = `<div class="muted" style="text-align:center;padding:3em 1em">暂无匹配的记录</div>`;
      return;
    }

    const folderMap = new Map(state.folders.map(f => [f.id, f]));

    for (const n of items) {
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
        listEl.appendChild(card);
        inlineMemoEditor = new window.JingJiEditor({
          mount: card.querySelector('.inline-edit-mount'),
          compact: true,
          initialMarkdown: n.content || '',
          onUploadImage: uploadImageFile,
          onOcrImage: ocrImageAsset,
          getSuggestions: getEditorSuggestions,
          onSubmit: async md => saveMemoInlineEdit(n.id, md),
        });
        card.querySelector('[data-act="cancel-edit"]').onclick = () => {
          state.editingMemoId = ''; inlineMemoEditor = null; renderStreamList();
        };
        card.querySelector('[data-act="save-edit"]').onclick = async () => {
          await saveMemoInlineEdit(n.id, inlineMemoEditor.getMarkdown());
        };
        setTimeout(() => inlineMemoEditor?.focus(), 40);
        continue;
      }

      const opsHtml = n.trashed
        ? `
          <button type="button" class="memo-op-btn" data-act="restore">↩ 恢复</button>
          <button type="button" class="memo-op-btn danger-hover" data-act="purge">✕ 彻底删除</button>
        `
        : `
          <button type="button" class="memo-op-btn" data-act="pin">${n.pinned ? '📌 已置顶' : '置顶'}</button>
          ${isDoc
            ? `<button type="button" class="memo-op-btn" data-act="open-doc">打开编辑 ↗</button>`
            : `<button type="button" class="memo-op-btn" data-act="edit">编辑</button>
               <button type="button" class="memo-op-btn" data-act="to-doc">转长文</button>`
          }
          <button type="button" class="memo-op-btn" data-act="share-card">卡片</button>
          <button type="button" class="memo-op-btn" data-act="copy">复制</button>
          <button type="button" class="memo-op-btn danger-hover" data-act="trash">删除</button>
        `;

      const longContent = (n.content || '').length > 360 || (n.content || '').split('\n').length > 10;
      const isCollapsed = longContent && !q && !state.expandedMemos.has(n.id);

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
        <div class="jj-prose memo-body${isCollapsed ? ' is-collapsed' : ''}">${window.JingJiMarkdown.renderCardHtml(n.content || '', q)}</div>
        ${longContent && !q ? `<button type="button" class="memo-fold-btn" data-act="toggle-fold">${isCollapsed ? '展开全文 ▾' : '收起正文 ▴'}</button>` : ''}
      `;

      card.addEventListener('click', async e => {
        const chk = e.target.closest('input.jj-task-chk');
        if (chk && !n.trashed) {
          const lineIdx = Number(chk.dataset.line);
          const nextMd = window.JingJiMarkdown.toggleTaskAtLine(n.content || '', lineIdx, chk.checked);
          const d = await api('./api/note', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: n.id, content: nextMd }),
          });
          replaceNoteInState(d.note);
          renderSidebar();
          renderStreamList();
          return;
        }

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
          const asset = ocrBtn.dataset.asset;
          ocrBtn.disabled = true;
          ocrBtn.textContent = '识别中…';
          try {
            const txt = await ocrImageAsset(asset);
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

        const zoomImg = e.target.closest('img.jj-zoomable, img.jj-inline-img');
        if (zoomImg) { openLightbox(zoomImg.src); return; }

        const actEl = e.target.closest('[data-act]');
        if (!actEl) return;
        const act = actEl.dataset.act;

        if (act === 'toggle-fold') {
          if (state.expandedMemos.has(n.id)) state.expandedMemos.delete(n.id);
          else state.expandedMemos.add(n.id);
          renderStreamList();
        } else if (act === 'share-card') {
          window.JingJiShareCard?.open(n);
        } else if (act === 'pin') {
          const d = await api('./api/note', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: n.id, pinned: !n.pinned }),
          });
          replaceNoteInState(d.note);
          renderAll();
        } else if (act === 'edit') {
          state.editingMemoId = n.id;
          renderStreamList();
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
          renderAll();
        } else if (act === 'restore') {
          const d = await api(`./api/note/${encodeURIComponent(n.id)}/restore`, { method: 'POST', body: '{}' });
          replaceNoteInState(d.note);
          renderAll();
        } else if (act === 'purge') {
          if (!confirm('彻底删除后将同步在云端抹除此条记录且无法恢复，确定删除吗？')) return;
          await api(`./api/note/${encodeURIComponent(n.id)}/purge`, { method: 'POST', body: '{}' });
          state.notes = state.notes.filter(x => x.id !== n.id);
          renderAll();
        }
      });

      if (!isDoc && !n.trashed) {
        card.querySelector('.memo-body')?.addEventListener('dblclick', () => {
          state.editingMemoId = n.id;
          renderStreamList();
        });
      }

      listEl.appendChild(card);
    }
  }

  async function saveMemoInlineEdit(nid, md) {
    const d = await api('./api/note', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: nid, content: md }),
    });
    replaceNoteInState(d.note);
    state.editingMemoId = ''; inlineMemoEditor = null;
    renderAll();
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

    for (const d of docs) {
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
      container.appendChild(btn);
    }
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

  function openLightbox(src) {
    $('imgLightboxTarget').src = src;
    $('imgLightbox').hidden = false;
  }

  /* ══════════════════════ UI 事件绑定 ══════════════════════ */
  function initUIEvents() {
    let initialDraft = '';
    try { initialDraft = localStorage.getItem(QUICK_DRAFT_KEY) || ''; } catch { }
    quickEditor = new window.JingJiEditor({
      mount: $('quickEditorMount'),
      compact: true,
      initialMarkdown: initialDraft,
      placeholder: '此刻在想什么？输入 / 呼出指令菜单，支持 #多级/标签、- [ ] 待办、Ctrl+V 贴图…',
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

    $('btnClearFilter').onclick = () => { state.filterTag = ''; state.filterDate = ''; renderAll(); };
    $('btnShuffleReview').onclick = () => { shuffleReviewNotes(); renderStreamList(); };

    $('globalSearchInput').addEventListener('input', e => {
      state.searchQuery = e.target.value;
      renderStreamOrTodo();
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
      window.JingJiShareCard?.open({
        ...cur,
        text: selected || cur.content || '',
      });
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

    // 一键增量同步本机「静读」划线批注
    $('btnSyncJingduNotes').onclick = async () => {
      const btn = $('btnSyncJingduNotes');
      btn.disabled = true;
      const orig = btn.textContent;
      btn.textContent = '同步中…';
      try {
        const res = await api('./api/sync-jingdu-notes', { method: 'POST', body: '{}' });
        await reloadDataSilently();
        state.nav = 'folder:reading';
        renderAll();
        window.JingJiToast?.show?.(`✓ 已从静读同步 ${res.syncedBooks} 本书、共 ${res.totalHighlights} 条划线批注！`, 3200);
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
      const payloadFiles = [];
      for (const f of files) payloadFiles.push({ name: f.name, content: await f.text() });
      const d = await api('./api/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: payloadFiles }),
      });
      window.JingJiToast?.show?.(`✓ 成功导入 ${d.imported} 条笔记`);
      await reloadDataSilently();
    };

    $('btnOpenExportDir').onclick = () => api('./api/open-export-dir', { method: 'POST', body: '{}' });
    $('btnOpenCloud').onclick = () => window.JingJiCloud.openModal();
    $('btnMobileSyncTop').onclick = () => window.JingJiCloud.openModal();
    $('btnBannerPair').onclick = () => window.JingJiCloud.openModal();
    $('btnOpenTheme').onclick = () => { $('themeModal').hidden = false; };
    $('btnMobileThemeTop').onclick = () => { $('themeModal').hidden = false; };
    $('btnRetryConn').onclick = () => reloadDataSilently();

    // 手机底部导航栏
    document.querySelectorAll('#mobileTabbar .mtab[data-mtab]').forEach(btn => {
      btn.onclick = () => {
        const tab = btn.dataset.mtab;
        document.documentElement.setAttribute('data-mobile-tab', tab);
        document.documentElement.removeAttribute('data-mobile-doc');
        state.filterTag = ''; state.filterDate = '';
        if (tab === 'memos') switchNav('memos');
        else if (tab === 'docs') switchNav('docs');
        else if (tab === 'todos') switchNav('todos');
        syncMobileTabHighlight();
      };
    });
    $('btnMobileQuickNew').onclick = () => createNewDoc();

    document.querySelectorAll('#themeSwatches .swatch').forEach(sw => {
      sw.onclick = () => savePrefs({ theme: sw.dataset.t });
    });
    $('rngFontSize').oninput = e => savePrefs({ fs: Number(e.target.value) });
    $('rngLineHeight').oninput = e => savePrefs({ lh: Number(e.target.value) });
    $('selFontFamily').onchange = e => savePrefs({ font: e.target.value });
    $('selPaperWidth').onchange = e => savePrefs({ paperW: e.target.value });

    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.onclick = () => { $(btn.dataset.close).hidden = true; };
    });
    document.querySelectorAll('.modal-backdrop').forEach(bd => {
      bd.addEventListener('click', e => { if (e.target === bd) bd.hidden = true; });
    });
    $('imgLightbox').onclick = () => { $('imgLightbox').hidden = true; };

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
      } else if (e.key === 'F11' && !isStreamMode()) {
        e.preventDefault();
        toggleZenMode();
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
    canOcr: () => state.isLocal,
  };
})();
