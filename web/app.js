/* ══════════════ 无念 · 纯粹禅意笔记主控 (app.js) ══════════════ */
'use strict';

window.JingJiApp = (() => {
  const PREF_LS_KEY = 'wunian.device.prefs.v3';
  const PREV_PREF_KEY = 'jingji.device.prefs.v2';
  const DAY_THEME_LS_KEY = 'wunian.device.dayTheme.v1';
  const QUICK_DRAFT_KEY = 'jingji.quick.draft.v1';
  const RECENT_TAG_LS_KEY = 'wunian.recent.tags.v1';
  const PINNED_QUICK_TAGS = ['置顶', '投资', '最近待看', '持续践行'];
  const AUTO_IMPORT_TAG_ROOTS = new Set(['静读', '微信读书', '得到', '使用指南', '冲突副本']);
  const STREAM_PAGE_SIZE = 45;

  const THEME_COLORS = {
    mist: '#f4f7f7', snow: '#f9fafa', celadon: '#e8f0f0',
    bamboo: '#ecf1eb', night: '#13171a', black: '#080a0c',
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
    notes: [],
    cloud: {},
    nav: 'all',           // 'all' | 'pinned' | 'review' | 'trash'
    filterTag: '',
    tagSearchQuery: '',
    tagSecCollapsed: false,
    showAllRootTags: false,
    expandedTagRoots: new Set(),
    expandedAllSubs: new Set(),
    searchQuery: '',
    editingMemoId: '',
    expandedMemos: new Set(),
    expandedRelatedIds: new Set(),
    expandedRelFullSet: new Set(),
    expandedRelMoreIds: new Set(),
    reviewSeedIds: [],
    prevReviewSeedIds: [],
    sbCollapsed: false,
    streamFilteredCache: [],
    streamRenderedCount: 0,
    prefs: {
      theme: 'mist',
      fs: window.innerWidth <= 860 ? 18 : 19,
      uiFs: window.innerWidth <= 860 ? 17.5 : 17,
      fw: 400,
      lh: 1.88,
      font: 'sans',
      pcShift: -70,
      sortMode: 'ct_desc',
    },
  };

  const SORT_LABELS = {
    ct_desc: '创建 · 新→旧',
    ct_asc:  '创建 · 旧→新',
    mt_desc: '编辑 · 新→旧',
    mt_asc:  '编辑 · 旧→新',
  };

  let quickEditor = null;
  let inlineMemoEditor = null;
  const inlineEditDrafts = new Map();
  let renamingOldTag = '';
  let searchDebounceTimer = null;
  let lastKnownSyncAt = 0;
  let sentinelObserver = null;
  let lightboxState = { images: [], index: 0, actualSize: false, _manualZoom: false };
  let confirmCallback = null;
  let jumpReturnNoteId = '';
  let jumpBackTimer = null;
  const relIndexCache = { df: new Map(), entries: new Map() };
  let relWarmHandle = 0;
  let relWarmUsingIdle = false;

  const $ = id => document.getElementById(id);
  const esc = s => window.JingJiMarkdown.escHtml(s);

  async function copyTextSafe(text) {
    const str = String(text ?? '');
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(str);
        return true;
      } catch { }
    }
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    try {
      return document.execCommand('copy');
    } finally {
      ta.remove();
    }
  }

  function askConfirm({
    title = '确认删除此条笔记？',
    desc = '删除后将移入废纸篓（30天内仍可恢复）。',
    okText = '确认删除',
    cancelText = '取消',
    danger = true,
  } = {}) {
    if (confirmCallback) confirmCallback(false);
    return new Promise(resolve => {
      $('confirmTitle').textContent = title;
      $('confirmDesc').textContent = desc;
      $('btnConfirmOk').textContent = okText;
      $('btnConfirmOk').classList.toggle('is-danger-solid', !!danger);
      $('btnConfirmCancel').textContent = cancelText;
      $('confirmModal').hidden = false;
      confirmCallback = val => {
        $('confirmModal').hidden = true;
        confirmCallback = null;
        resolve(val);
      };
    });
  }

  async function guardUnsavedInlineEdit() {
    const eid = state.editingMemoId;
    if (!eid) return true;
    const curMd = inlineMemoEditor
      ? inlineMemoEditor.getMarkdown()
      : (inlineEditDrafts.has(eid) ? inlineEditDrafts.get(eid) : '');
    const orig = state.notes.find(x => x.id === eid)?.content || '';
    if (String(curMd || '').trim() === String(orig || '').trim()) {
      inlineEditDrafts.delete(eid);
      state.editingMemoId = '';
      inlineMemoEditor = null;
      return true;
    }
    const wantSave = await askConfirm({
      title: '正在修订的笔记尚未保存',
      desc: '是否先保存刚才修改的字句后再继续？',
      okText: '保存修改',
      cancelText: '放弃修改',
      danger: false,
    });
    if (wantSave) {
      await saveMemoInlineEdit(eid, curMd, { skipRender: true });
    } else {
      inlineEditDrafts.delete(eid);
      state.editingMemoId = '';
      inlineMemoEditor = null;
    }
    return true;
  }

  function openTagRenameModal(tagName) {
    const clean = String(tagName || '').trim().replace(/^#+/, '');
    if (!clean) return;
    renamingOldTag = clean;
    if ($('lblRenameOldTag')) $('lblRenameOldTag').textContent = '#' + clean;
    const inp = $('inpRenameNewTag');
    if (inp) inp.value = clean;
    if ($('tagRenameModal')) $('tagRenameModal').hidden = false;
    setTimeout(() => { inp?.focus(); inp?.select(); }, 40);
  }

  async function submitTagRename() {
    const oldTag = renamingOldTag;
    const inp = $('inpRenameNewTag');
    const newTag = String(inp?.value || '').trim().replace(/^#+/, '').replace(/^\/+|\/+$/g, '').replace(/\s+/g, ' ');
    if (!oldTag || !newTag) return;
    if (oldTag === newTag) {
      $('tagRenameModal').hidden = true;
      return;
    }
    const btn = $('btnConfirmTagRename');
    if (btn) btn.disabled = true;
    try {
      const res = await api('./api/tags/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ oldTag, newTag }),
      });
      for (const updated of (res.updatedNotes || [])) {
        replaceNoteInState(updated);
      }
      if (state.filterTag === res.oldTag) {
        state.filterTag = res.newTag;
      } else if (state.filterTag.startsWith(res.oldTag + '/')) {
        state.filterTag = res.newTag + '/' + state.filterTag.slice(res.oldTag.length + 1);
      }
      const newRoot = res.newTag.split('/')[0];
      if (res.newTag.includes('/')) state.expandedTagRoots.add(newRoot);
      $('tagRenameModal').hidden = true;
      renderAll();
      window.JingJiToast?.show?.(`✓ 已将 #${res.oldTag} 更新为 #${res.newTag}（更新 ${res.updatedCount || 0} 则笔记）`, 2800);
    } catch (err) {
      alert('重命名标签失败：' + (err.message || err));
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function submitTagRemove() {
    const targetTag = renamingOldTag;
    if (!targetTag) return;
    $('tagRenameModal').hidden = true;
    const ok = await askConfirm({
      title: `确认移除标签 #${targetTag}？`,
      desc: '将从关联笔记中剥离此标签（含下属子标签），所有笔记正文与图片均完整保留、绝不删除。',
      okText: '仅移除标签',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await api('./api/tags/remove', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag: targetTag }),
      });
      for (const updated of (res.updatedNotes || [])) {
        replaceNoteInState(updated);
      }
      if (state.filterTag === targetTag || state.filterTag.startsWith(targetTag + '/')) {
        state.filterTag = '';
      }
      state.expandedTagRoots.delete(targetTag);
      renderAll();
      window.JingJiToast?.show?.(`✓ 已从 ${res.updatedCount || 0} 则笔记中移除 #${res.removedTag}（笔记完整保留）`, 2800);
    } catch (err) {
      alert('移除标签失败：' + (err.message || err));
    }
  }

  function closeAllMoreMenus() {
    document.querySelectorAll('#memoStreamList .memo-more-menu:not([hidden])').forEach(m => {
      m.hidden = true;
      m.closest('.memo-card')?.classList.remove('has-open-menu');
      m.parentElement?.querySelector('.memo-more-trigger')?.classList.remove('is-open');
    });
  }

  function closeSortDropdown() {
    const menu = $('sortDropdownMenu');
    if (menu) menu.hidden = true;
    $('btnSortTrigger')?.classList.remove('is-open');
  }

  /* ══════════════════════ 相关笔记（Intl.Segmenter 真实分词 + 跨期共鸣摘录引擎） ══════════════════════ */
  const zhSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
    : null;

  const CJK_STOP_CHARS = new Set('的了是在有我和你他她它这那也就都而及与或但把被让给从向到于为以着过得地之其者所乃且则若虽因于对将并更最很太真只还又再才总已曾正去来上下里外中大小多少好坏高低长短新旧');
  const CJK_STOP_WORDS = new Set([
    '因为', '所以', '如果', '可以', '觉得', '自己', '什么', '没有', '一个', '不是', '就是', '我们', '他们',
    '你们', '时候', '问题', '这个', '那个', '这样', '那样', '怎么', '如何', '为什么', '可能', '应该', '需要',
    '非常', '特别', '其实', '而且', '或者', '不过', '但是', '虽然', '然后', '之后', '之前', '已经', '开始',
    '出来', '起来', '下来', '进去', '来自', '原文', '微信读书', '静读', '电子书', '得到', '今天', '现在',
    '还是', '只是', '一定', '一直', '一些', '一点', '一样', '一般', '不能', '不会', '不要', '知道', '看到',
    '发现', '成为', '通过', '对于', '关于', '以及', '比如', '例如', '因此', '于是', '甚至', '尤其', '几乎',
    '所有', '任何', '很多', '许多', '这种', '那种', '事情', '东西', '地方', '方面', '部分', '过程', '结果',
    '借此', '进而', '可谓', '蕴含', '由此', '固然', '或许', '本身', '要求', '高度', '极力', '致力于', '主张'
  ]);
  const EN_STOP_WORDS = new Set([
    'the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'were', 'not', 'you', 'but', 'have',
    'has', 'had', 'will', 'can', 'all', 'one', 'out', 'who', 'what', 'when', 'where', 'how', 'why', 'into',
    'more', 'some', 'than', 'then', 'them', 'they', 'their', 'there', 'about', 'just', 'like', 'only', 'also'
  ]);
  const CONTAINER_TAGS = new Set(['得到', '微信读书', '静读', '置顶', 'flomo置顶外脑解放', '最近待看', '使用指南']);

  function extractSemanticTokens(note) {
    const raw = String(note.content || '')
      .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]+\)/g, ' $1 ')
      .replace(/——《[^》\n]+》/g, ' ')
      .replace(/(?:^|\s)#[^\s#]+/g, ' ');
    const freq = new Map();
    const bump = (tok, w = 1) => { if (tok) freq.set(tok, (freq.get(tok) || 0) + w); };

    // 1. 英文术语概念（>=3字母）
    for (const m of raw.matchAll(/[a-zA-Z][a-zA-Z0-9_-]{2,24}/g)) {
      const w = m[0].toLowerCase();
      if (!EN_STOP_WORDS.has(w) && !/^\d+$/.test(w)) bump(w, 2.2);
    }
    // 2. 书名号与引号内的核心专有概念（高权重）
    for (const m of raw.matchAll(/[《“「]([^》”」\n]{2,10})[》”」]/g)) {
      const phrase = m[1].trim();
      if (phrase && /^[\u4e00-\u9fffA-Za-z0-9]+$/.test(phrase) && !CJK_STOP_WORDS.has(phrase)) {
        bump(phrase, 3.0);
      }
    }
    // 3. 原生词典级中文分词（杜绝“量训/散摊”这类跨词残片）
    if (zhSegmenter) {
      for (const seg of zhSegmenter.segment(raw)) {
        if (!seg.isWordLike) continue;
        const w = seg.segment.trim();
        if (!/^[\u4e00-\u9fff]{2,8}$/.test(w)) continue;
        if (CJK_STOP_WORDS.has(w)) continue;
        if (w.length === 2 && (CJK_STOP_CHARS.has(w[0]) || CJK_STOP_CHARS.has(w[1]))) continue;
        bump(w, w.length >= 3 ? 1.8 : 1.15);
      }
    } else {
      for (const seg of raw.matchAll(/[\u4e00-\u9fff]{2,32}/g)) {
        const s = seg[0];
        for (let i = 0; i < s.length - 1; i++) {
          const c1 = s[i], c2 = s[i + 1];
          if (CJK_STOP_CHARS.has(c1) || CJK_STOP_CHARS.has(c2)) continue;
          const bg = c1 + c2;
          if (!CJK_STOP_WORDS.has(bg)) bump(bg, 1.0);
        }
      }
    }
    return freq;
  }

  function getNoteRelSig(n) {
    return `${Number(n.mt || n.ct || 0)}|${(n.content || '').length}|${n.hash || ''}`;
  }

  function removeNoteFromRelIndex(nid) {
    const prev = relIndexCache.entries.get(nid);
    if (!prev) return false;
    for (const tok of prev.tf.keys()) {
      const nextCnt = (relIndexCache.df.get(tok) || 1) - 1;
      if (nextCnt <= 0) relIndexCache.df.delete(tok);
      else relIndexCache.df.set(tok, nextCnt);
    }
    relIndexCache.entries.delete(nid);
    return true;
  }

  function upsertNoteInRelIndex(n) {
    if (!n || !n.id) return false;
    if (n.trashed) return removeNoteFromRelIndex(n.id);
    const sig = getNoteRelSig(n);
    const prev = relIndexCache.entries.get(n.id);
    if (prev && prev.sig === sig) return false;
    if (prev) {
      for (const tok of prev.tf.keys()) {
        const nextCnt = (relIndexCache.df.get(tok) || 1) - 1;
        if (nextCnt <= 0) relIndexCache.df.delete(tok);
        else relIndexCache.df.set(tok, nextCnt);
      }
    }
    const tf = extractSemanticTokens(n);
    for (const tok of tf.keys()) {
      relIndexCache.df.set(tok, (relIndexCache.df.get(tok) || 0) + 1);
    }
    relIndexCache.entries.set(n.id, { sig, tf });
    return true;
  }

  function cancelRelatedWarmup() {
    if (!relWarmHandle) return;
    if (relWarmUsingIdle && typeof window.cancelIdleCallback === 'function') {
      window.cancelIdleCallback(relWarmHandle);
    } else {
      clearTimeout(relWarmHandle);
    }
    relWarmHandle = 0;
  }

  function scheduleRelatedIndexWarmup() {
    cancelRelatedWarmup();
    const snapshot = state.notes.slice();
    if (!snapshot.length) return;
    let cursor = 0;
    const seenActive = new Set();

    const scheduleNext = fn => {
      if (typeof window.requestIdleCallback === 'function') {
        relWarmUsingIdle = true;
        relWarmHandle = window.requestIdleCallback(fn, { timeout: 1200 });
      } else {
        relWarmUsingIdle = false;
        relWarmHandle = setTimeout(() => fn({ timeRemaining: () => 8 }), 36);
      }
    };

    const runSlice = deadline => {
      relWarmHandle = 0;
      const startTs = performance.now();
      while (cursor < snapshot.length) {
        const n = snapshot[cursor++];
        if (n && n.id) {
          if (!n.trashed) seenActive.add(n.id);
          upsertNoteInRelIndex(n);
        }
        const elapsed = performance.now() - startTs;
        const idleLeft = typeof deadline?.timeRemaining === 'function' ? deadline.timeRemaining() : 8;
        if (elapsed >= 8 || (idleLeft > 0 && idleLeft < 2 && elapsed >= 3)) break;
      }
      if (cursor < snapshot.length) {
        scheduleNext(runSlice);
      } else {
        for (const cachedId of [...relIndexCache.entries.keys()]) {
          if (!seenActive.has(cachedId)) removeNoteFromRelIndex(cachedId);
        }
      }
    };

    scheduleNext(runSlice);
  }

  function ensureRelatedIndex() {
    cancelRelatedWarmup();
    const active = [];
    const activeIds = new Set();
    for (const n of state.notes) {
      if (!n || !n.id) continue;
      if (n.trashed) {
        removeNoteFromRelIndex(n.id);
        continue;
      }
      active.push(n);
      activeIds.add(n.id);
      upsertNoteInRelIndex(n);
    }
    if (relIndexCache.entries.size !== activeIds.size) {
      for (const cachedId of [...relIndexCache.entries.keys()]) {
        if (!activeIds.has(cachedId)) removeNoteFromRelIndex(cachedId);
      }
    }
    return active;
  }

  function getNoteBookName(note) {
    const m = String(note.content || '').match(/——(《[^》\n]+》)\s*$/);
    if (m) return m[1];
    const bTag = (note.tags || []).find(t => /^(?:静读|微信读书|得到)\/(.+)/.test(t));
    if (bTag) return `《${bTag.split('/').slice(1).join('/')}》`;
    return '';
  }

  function findRelatedNotes(targetNote, limit = 10) {
    const active = ensureRelatedIndex();
    const N = Math.max(1, active.length);
    const { df, entries } = relIndexCache;
    const qTf = entries.get(targetNote.id)?.tf || extractSemanticTokens(targetNote);
    const qTags = new Set((targetNote.tags || []).filter(t => !CONTAINER_TAGS.has(t)));
    const qBook = getNoteBookName(targetNote);

    const qWeighted = [];
    for (const [tok, cnt] of qTf.entries()) {
      const docFreq = df.get(tok) || 1;
      if (docFreq > N * 0.14) continue;
      const idf = Math.log(1 + N / docFreq);
      qWeighted.push([tok, idf * (1 + 0.65 * Math.log(cnt))]);
    }
    qWeighted.sort((a, b) => b[1] - a[1]);
    const topQueryTerms = qWeighted.slice(0, 24);

    const scored = [];
    const bookCap = new Map();
    const targetRaw = String(targetNote.content || '');

    for (const cand of active) {
      if (cand.id === targetNote.id) continue;
      let score = 0;
      const hitPairs = [];
      let linkedRef = false;
      const candRaw = String(cand.content || '');
      if (targetRaw.includes(`#note/${cand.id}`) || candRaw.includes(`#note/${targetNote.id}`)) {
        score += 80;
        linkedRef = true;
      }
      const cTf = entries.get(cand.id)?.tf;

      if (cTf && topQueryTerms.length) {
        // 对超长杂烩笔记施加更强长度惩罚，优先命中聚焦度高的精华思考
        const normFactor = Math.pow(Math.max(5, cTf.size), 0.62);
        for (const [tok, qw] of topQueryTerms) {
          const cCnt = cTf.get(tok);
          if (cCnt) {
            const idf = Math.log(1 + N / (df.get(tok) || 1));
            const contrib = (qw * idf * (1 + 0.35 * Math.log(cCnt))) / normFactor;
            score += contrib;
            hitPairs.push([tok, contrib]);
          }
        }
      }

      hitPairs.sort((a, b) => b[1] - a[1]);
      const matchedTerms = hitPairs.slice(0, 3).map(x => x[0]);

      let sharedTag = '';
      for (const tg of (cand.tags || [])) {
        if (CONTAINER_TAGS.has(tg)) continue;
        if (qTags.has(tg)) {
          score += tg.includes('/') ? 2.2 : 3.4;
          if (!sharedTag) sharedTag = '#' + tg.split('/').pop();
        }
      }

      // 若来自不同书或个人随记且存在真实思想词共鸣，给予跨源启发加成
      const cBook = getNoteBookName(cand);
      if (matchedTerms.length >= 2 && (!qBook || cBook !== qBook)) {
        score *= 1.18;
      }

      if (linkedRef || (matchedTerms.length >= 1 && score >= 3.2) || (sharedTag && score >= 4.2)) {
        scored.push({ note: cand, score, matchedTerms, sharedTag, linkedRef, bookName: cBook });
      }
    }

    scored.sort((a, b) => b.score - a.score || (b.note.ct || 0) - (a.note.ct || 0));

    // 多样性控制：同一本书最多取 2 条，让跨书与个人随记充分浮现
    const picked = [];
    for (const item of scored) {
      if (item.bookName && !item.linkedRef) {
        const used = bookCap.get(item.bookName) || 0;
        if (used >= 2) continue;
        bookCap.set(item.bookName, used + 1);
      }
      picked.push(item);
      if (picked.length >= limit) break;
    }
    return picked;
  }

  function fmtEchoDate(ms) {
    const t = Number(ms || 0);
    if (!t) return '';
    const d = new Date(t);
    const now = new Date();
    const p = v => String(v).padStart(2, '0');
    if (d.getFullYear() === now.getFullYear()) return `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function highlightTermsHtml(plainStr, terms) {
    let html = esc(plainStr);
    const valid = (terms || []).filter(t => t && t.length >= 2).sort((a, b) => b.length - a.length);
    if (!valid.length) return html;
    const pattern = valid.map(t => esc(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    if (!pattern) return html;
    const re = new RegExp(`(${pattern})`, 'gi');
    return html.replace(re, '<mark class="rel-kw-hit">$1</mark>');
  }

  function buildParsedMediaHtml(parsed, { allowOcr = false } = {}) {
    if (!parsed) return '';
    const isCloudStandalone = !!window.JingJiCloud?.isStandalone;
    let imgGridHtml = '';
    if (parsed.images && parsed.images.length) {
      const canOcr = allowOcr && state.isLocal;
      const cells = parsed.images.map((im, idx) => {
        const cachedBlob = (isCloudStandalone && im.src) ? (window.JingJiCloud?.peekCachedMediaUrl?.(im.src) || '') : '';
        const finalSrc = cachedBlob || im.src;
        const hydratedAttr = cachedBlob ? ' data-hydrated="1"' : '';
        const dataAsset = im.asset ? ` data-asset="${esc(im.asset)}"` : '';
        const ocrBtn = (canOcr && im.asset)
          ? `<button type="button" class="jj-fig-ocr" data-asset="${esc(im.asset)}" title="提取图中文字">识字</button>`
          : '';
        return (
          `<div class="memo-img-cell" data-img-idx="${idx}" title="点击查看原图">` +
          `<img src="${esc(finalSrc)}" alt="${esc(im.alt || '')}" loading="lazy"${dataAsset}${hydratedAttr}/>` +
          ocrBtn +
          `</div>`
        );
      }).join('');
      imgGridHtml = `<div class="memo-img-grid" data-count="${parsed.images.length}">${cells}</div>`;
    }

    let audioFootHtml = '';
    if (parsed.audios && parsed.audios.length) {
      const boxes = parsed.audios.map(au => {
        const cachedBlob = (isCloudStandalone && au.src) ? (window.JingJiCloud?.peekCachedMediaUrl?.(au.src) || '') : '';
        const finalSrc = cachedBlob || au.src;
        const hydratedAttr = cachedBlob ? ' data-hydrated="1"' : '';
        const dataAsset = au.asset ? ` data-asset="${esc(au.asset)}"` : '';
        return (
          `<div class="jj-audio-box" data-audio-src="${esc(au.src)}" data-audio-label="${esc(au.label || '🎙 语音备忘录')}">` +
          `<span class="jj-audio-lbl">${esc(au.label || '🎙 语音备忘录')}</span>` +
          `<audio controls preload="none" src="${esc(finalSrc)}"${dataAsset}${hydratedAttr}></audio>` +
          `</div>`
        );
      }).join('');
      audioFootHtml = `<div class="memo-audio-foot">${boxes}</div>`;
    }

    return imgGridHtml + audioFootHtml;
  }

  function buildResonantSnippet(note, matchedTerms, isFullExpanded) {
    const rawContent = String(note.content || '')
      .replace(/\n*——《[^》\n]+》\s*$/, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .trim();

    if (isFullExpanded) {
      const parsed = window.JingJiMarkdown.splitMediaAndRenderCard(rawContent, matchedTerms[0] || '');
      const mediaHtml = buildParsedMediaHtml(parsed, { allowOcr: false });
      return { html: (parsed.bodyHtml || '') + mediaHtml, isExcerpted: false, canCollapse: rawContent.length > 165 || (parsed.images?.length > 0) };
    }

    let body = rawContent
      .replace(/!\[[^\]]*\]\([^)]+\)/g, '[配图] ')
      .trim();

    // 清理行首孤立标签与引用符号，让正文摘录干净纯粹
    const paras = body
      .split(/\n+/)
      .map(ln => ln.replace(/^\s*>\s*/g, '').replace(/(?:^|\s)#[^\s#，。；：！？、]+/g, ' ').replace(/^\s*#{1,4}\s+/, '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/==([^=]+)==/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    const joined = paras.join('  ');
    if (joined.length <= 155 && paras.length <= 3) {
      const pHtml = paras.map(p => `<p>${highlightTermsHtml(p, matchedTerms)}</p>`).join('');
      return { html: pHtml || `<span class="muted">（图片笔记）</span>`, isExcerpted: false, canCollapse: false };
    }

    // 定位包含最多共鸣词的段落，围绕核心语境截取而非盲目截取开头
    let bestIdx = 0;
    let bestHits = -1;
    paras.forEach((p, idx) => {
      const pLow = p.toLowerCase();
      let hits = 0;
      for (const kw of matchedTerms) {
        if (kw && pLow.includes(kw.toLowerCase())) hits += 2;
      }
      if (hits > bestHits) { bestHits = hits; bestIdx = idx; }
    });

    let windowTxt = paras[bestIdx] || joined;
    if (windowTxt.length < 75 && paras[bestIdx + 1]) windowTxt += '  ' + paras[bestIdx + 1];
    else if (windowTxt.length < 75 && bestIdx > 0) windowTxt = paras[bestIdx - 1] + '  ' + windowTxt;

    let prefixEllip = bestIdx > 0;
    let suffixEllip = bestIdx < paras.length - 1;

    if (windowTxt.length > 160) {
      let cutStart = 0;
      const firstKw = matchedTerms.find(k => windowTxt.toLowerCase().includes(k.toLowerCase()));
      if (firstKw) {
        const pos = windowTxt.toLowerCase().indexOf(firstKw.toLowerCase());
        if (pos > 65) {
          cutStart = Math.max(0, pos - 42);
          prefixEllip = true;
        }
      }
      if (cutStart + 150 < windowTxt.length) suffixEllip = true;
      windowTxt = windowTxt.slice(cutStart, cutStart + 150).trim();
    }

    const finalTxt = `${prefixEllip ? '…' : ''}${windowTxt}${suffixEllip ? '…' : ''}`;
    return {
      html: `<p>${highlightTermsHtml(finalTxt, matchedTerms)}<span class="rel-expand-hint">展开</span></p>`,
      isExcerpted: true,
      canCollapse: false,
    };
  }

  function buildRelatedDrawerHtml(targetNote) {
    const allResults = findRelatedNotes(targetNote, 12);
    const showAll = state.expandedRelMoreIds.has(targetNote.id);
    const visible = showAll ? allResults : allResults.slice(0, 5);
    const dualCircleSvg = '<svg class="zen-ico" viewBox="0 0 24 24"><circle cx="9.5" cy="12" r="5.5"/><circle cx="14.5" cy="12" r="5.5"/></svg>';

    if (!allResults.length) {
      return `
        <div class="memo-related-drawer" data-rel-owner="${esc(targetNote.id)}">
          <div class="rel-drawer-head">
            <span class="rel-drawer-title">${dualCircleSvg}<span>相关笔记</span></span>
            <button type="button" class="rel-drawer-close" data-act="close-related">收起 ▴</button>
          </div>
          <div class="muted" style="font-size:.86em;padding:.5em .2em .2em">暂未在过往笔记中寻得明显思想共鸣</div>
        </div>
      `;
    }

    const itemsHtml = visible.map(({ note, matchedTerms, sharedTag, linkedRef, bookName }) => {
      const fullKey = `${targetNote.id}:${note.id}`;
      const isFull = state.expandedRelFullSet.has(fullKey);
      const snip = buildResonantSnippet(note, matchedTerms, isFull);

      let badgeHtml = '';
      if (linkedRef) {
        badgeHtml = `<span class="rel-kw-pill">🔗 引用关联</span>`;
      } else if (matchedTerms.length) {
        badgeHtml = `<span class="rel-kw-pill">${esc(matchedTerms.slice(0, 2).join(' · '))}</span>`;
      } else if (sharedTag) {
        badgeHtml = `<span class="rel-kw-pill">${esc(sharedTag)}</span>`;
      }

      const sourceLabel = bookName || ((note.tags || []).find(t => !CONTAINER_TAGS.has(t)) ? '#' + (note.tags || []).find(t => !CONTAINER_TAGS.has(t)) : '');
      const sourceHtml = sourceLabel ? `<span class="rel-book-pill">${esc(sourceLabel)}</span>` : '';

      return `
        <div class="rel-echo-item" data-rel-id="${esc(note.id)}">
          <div class="rel-echo-meta">
            <div class="rel-echo-meta-left">
              <span class="rel-echo-date">${esc(fmtEchoDate(note.ct || note.mt))}</span>
              ${badgeHtml}
              ${sourceHtml}
            </div>
            <div class="rel-echo-ops">
              <button type="button" class="memo-op-btn" data-rel-act="cite" title="复制此笔记的超链接">引用</button>
              <button type="button" class="memo-op-btn" data-rel-act="jump" title="跳转定位至该笔记">定位 ↗</button>
            </div>
          </div>
          <div class="jj-prose rel-echo-snippet" data-rel-act="toggle-snip" title="${snip.isExcerpted ? '点击展开完整内容' : (snip.canCollapse ? '点击收起摘录' : '')}">${snip.html}</div>
        </div>
      `;
    }).join('');

    const moreBtnHtml = (!showAll && allResults.length > 5)
      ? `<div class="rel-more-btn-wrap"><button type="button" class="sb-link-btn" data-act="more-related">展开其余 ${allResults.length - 5} 则相关笔记 ▾</button></div>`
      : '';

    return `
      <div class="memo-related-drawer" data-rel-owner="${esc(targetNote.id)}">
        <div class="rel-drawer-head">
          <span class="rel-drawer-title">${dualCircleSvg}<span>相关笔记</span><span class="rel-drawer-cnt">· ${allResults.length} 则</span></span>
          <button type="button" class="rel-drawer-close" data-act="close-related">收起 ▴</button>
        </div>
        <div class="rel-echo-list">${itemsHtml}</div>
        ${moreBtnHtml}
      </div>
    `;
  }

  function refreshCardRelatedDrawer(card, note) {
    if (!card || !note) return;
    card.querySelector('.memo-related-drawer')?.remove();
    if (state.expandedRelatedIds.has(note.id)) {
      card.insertAdjacentHTML('beforeend', buildRelatedDrawerHtml(note));
      setTimeout(() => window.JingJiCloud?.hydrateVisibleImages?.(), 40);
    }
  }

  function getNoteLinkLabel(nid) {
    const target = state.notes.find(x => x.id === nid);
    if (!target) return '↗ 关联笔记';
    const raw = String(target.title || target.content || '')
      .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/(?:^|\s)#[^\s#]+/g, ' ')
      .replace(/——(《[^》\n]+》)/g, ' $1')
      .replace(/[#*>`~=_\[\]]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const short = raw.slice(0, 18) || '笔记摘录';
    return `↗ ${short}${raw.length > 18 ? '…' : ''}`;
  }

  async function copyNoteLink(n) {
    const label = getNoteLinkLabel(n.id);
    const mdLink = `[${label}](#note/${n.id})`;
    await copyTextSafe(mdLink);
    window.JingJiToast?.show?.('✓ 已复制笔记链接，粘贴至任意笔记即可单击跳回', 2600);
  }

  function showJumpBackBar(fromId) {
    const bar = $('jumpBackBar');
    if (!bar || !fromId) return;
    jumpReturnNoteId = fromId;
    const fromLabel = getNoteLinkLabel(fromId).replace(/^↗\s*/, '');
    $('btnJumpBack').textContent = `↩ 返回刚才的笔记（${fromLabel}）`;
    bar.hidden = false;
    clearTimeout(jumpBackTimer);
    jumpBackTimer = setTimeout(() => { bar.hidden = true; }, 16000);
  }

  async function jumpToNoteInStream(nid, opts = {}) {
    if (!nid) return;
    await guardUnsavedInlineEdit();
    const target = state.notes.find(x => x.id === nid);
    if (!target) {
      window.JingJiToast?.show?.('未找到该链接指向的笔记');
      return;
    }

    state.nav = target.trashed ? 'trash' : 'all';
    state.filterTag = '';
    state.searchQuery = '';
    $('globalSearchInput').value = '';
    if ($('btnClearGlobalSearch')) $('btnClearGlobalSearch').hidden = true;
    renderSidebar();
    renderStreamHeader();

    const pool = sortNotesList(state.notes.filter(n => target.trashed ? !!n.trashed : !n.trashed), {
      respectPinned: !target.trashed && state.prefs.sortMode === 'ct_desc'
    });
    state.streamFilteredCache = pool;
    const idx = pool.findIndex(x => x.id === nid);
    const needed = idx >= 0 ? Math.min(pool.length, Math.max(STREAM_PAGE_SIZE, idx + 8)) : STREAM_PAGE_SIZE;
    state.streamRenderedCount = 0;
    $('memoStreamList').innerHTML = '';
    appendNextStreamPage(needed);

    if (opts.fromNoteId && opts.fromNoteId !== nid) {
      showJumpBackBar(opts.fromNoteId);
    }

    requestAnimationFrame(() => {
      const targetEl = document.querySelector(`#memoStreamList .memo-card[data-id="${CSS.escape(nid)}"]`);
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        targetEl.classList.add('is-flash-target');
        setTimeout(() => targetEl.classList.remove('is-flash-target'), 2200);
      }
    });
  }

  async function openHistoryModal(targetNote) {
    const modal = $('historyModal');
    const body = $('historyModalBody');
    if (!modal || !body) return;
    modal.hidden = false;
    body.innerHTML = `<div class="muted" style="text-align:center;padding:2em 1em">正在读取历史版本…</div>`;

    try {
      const res = await api(`./api/note/${encodeURIComponent(targetNote.id)}/history`);
      const items = res.items || [];
      const curPreview = String(targetNote.content || '')
        .replace(/!\[[^\]]*\]\([^)]+\)/g, '[图片]')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/[#*>`~=_]+/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 100);

      const curHeader = `
        <div class="rel-source-box">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:.3em">
            <span class="hist-cur-badge">当前版本</span>
            <span class="hist-meta-txt">${esc(fmtRelTime(targetNote.mt || targetNote.ct))} · ${(targetNote.content || '').length} 字</span>
          </div>
          <div>${esc(curPreview)}${(targetNote.content || '').length > 100 ? '…' : ''}</div>
        </div>
      `;

      if (!items.length) {
        body.innerHTML = `
          ${curHeader}
          <div class="muted" style="text-align:center;padding:2.2em 1em;line-height:1.7">
            此条笔记暂无历史修改记录<br/>
            <span style="font-size:.88em">今后每次编辑保存，系统均会自动留存旧版快照供随时恢复</span>
          </div>
        `;
        return;
      }

      const listHtml = items.map((it, idx) => {
        const parsed = window.JingJiMarkdown.splitMediaAndRenderCard(it.content || '');
        const mediaHtml = buildParsedMediaHtml(parsed, { allowOcr: false });
        const isLong = parsed.plainLen > 140 || parsed.lineCount >= 6;
        return `
          <div class="rel-card" data-vid="${esc(String(it.versionId))}" data-hidx="${idx}">
            <div class="rel-card-head">
              <div style="display:flex;align-items:center;gap:.55em">
                <span>${esc(fmtRelTime(it.mt))}</span>
                <span class="hist-meta-txt">${Number(it.charCount || (it.content || '').length)} 字</span>
              </div>
              <div class="rel-card-ops">
                <button type="button" class="memo-op-btn" data-hist-act="copy">复制</button>
                <button type="button" class="btn tiny" data-hist-act="restore" style="padding:.22em .78em;font-size:.92em">恢复此版本</button>
              </div>
            </div>
            <div class="jj-prose rel-prose${isLong ? ' is-folded' : ''}" style="font-size:.94em">${parsed.bodyHtml || (mediaHtml ? '' : '<span class="muted">（空内容）</span>')}</div>
            ${mediaHtml}
          </div>
        `;
      }).join('');

      body.innerHTML = `${curHeader}<div class="rel-list">${listHtml}</div>`;
      setTimeout(() => window.JingJiCloud?.hydrateVisibleImages?.(), 40);

      body.onclick = async e => {
        const foldedEl = e.target.closest('.rel-prose.is-folded');
        if (foldedEl && !e.target.closest('a, button')) {
          foldedEl.classList.remove('is-folded');
          return;
        }
        const btn = e.target.closest('[data-hist-act]');
        if (!btn) return;
        const cardEl = btn.closest('.rel-card');
        const hidx = Number(cardEl?.dataset.hidx);
        const snap = items[hidx];
        if (!snap) return;

        if (btn.dataset.histAct === 'copy') {
          await copyTextSafe(snap.content || '');
          btn.textContent = '已复制';
          setTimeout(() => { btn.textContent = '复制'; }, 1000);
        } else if (btn.dataset.histAct === 'restore') {
          btn.disabled = true;
          btn.textContent = '恢复中…';
          try {
            const d = await api(`./api/note/${encodeURIComponent(targetNote.id)}/restore-version`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ versionId: snap.versionId }),
            });
            replaceNoteInState(d.note);
            modal.hidden = true;
            renderSidebar();
            renderStreamList({ resetScroll: false });
            requestAnimationFrame(() => {
              const domCard = document.querySelector(`#memoStreamList .memo-card[data-id="${CSS.escape(targetNote.id)}"]`);
              if (domCard) {
                domCard.classList.add('is-flash-target');
                setTimeout(() => domCard.classList.remove('is-flash-target'), 2000);
              }
            });
            window.JingJiToast?.show?.('✓ 已恢复至所选历史版本（恢复前内容亦已留存）', 2800);
          } catch (err) {
            alert('恢复版本失败：' + (err.message || err));
            btn.disabled = false;
            btn.textContent = '恢复此版本';
          }
        }
      };
    } catch (err) {
      body.innerHTML = `<div class="cloud-err" style="text-align:center;padding:1.8em">${esc(err.message || '读取失败')}</div>`;
    }
  }

  function fmtRelTime(ms) {
    const t = Number(ms || 0);
    if (!t) return '';
    const d = new Date(t);
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (d.toDateString() === now.toDateString()) return `今日 ${hm}`;
    const yest = new Date(now);
    yest.setDate(now.getDate() - 1);
    if (d.toDateString() === yest.toDateString()) return `昨日 ${hm}`;
    if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}-${pad(d.getDate())} ${hm}`;
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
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

  let recentPickedRev = 0;
  let editorSugCache = { sig: '', value: null };

  function loadRecentPickedTags() {
    try {
      const arr = JSON.parse(localStorage.getItem(RECENT_TAG_LS_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  function recordRecentUsedTags(tagList) {
    if (!Array.isArray(tagList) || !tagList.length) return;
    const now = Date.now();
    const cleaned = tagList
      .map(t => String(t || '').trim().replace(/^#+/, '').replace(/^\/+|\/+$/g, ''))
      .filter(t => t && !/\s/.test(t) && !AUTO_IMPORT_TAG_ROOTS.has(t.split('/')[0]));
    if (!cleaned.length) return;
    const prev = loadRecentPickedTags();
    const next = [
      ...cleaned.map(tag => ({ tag, ts: now })),
      ...prev,
    ].slice(0, 48);
    try { localStorage.setItem(RECENT_TAG_LS_KEY, JSON.stringify(next)); } catch { }
    recentPickedRev++;
  }

  function getEditorSuggestions() {
    let maxMt = 0;
    let activeLen = 0;
    let headId = '';
    for (const n of state.notes) {
      if (n.trashed) continue;
      if (!headId) headId = n.id || '';
      activeLen++;
      const m = Number(n.mt || n.ct || 0);
      if (m > maxMt) maxMt = m;
    }
    const cacheSig = `${activeLen}|${headId}|${maxMt}|${recentPickedRev}`;
    if (editorSugCache.sig === cacheSig && editorSugCache.value) {
      return editorSugCache.value;
    }

    const tagCounts = new Map();
    const rootCounts = new Map();
    const personalNotes = [];
    for (const n of state.notes) {
      if (n.trashed) continue;
      if (!String(n.id || '').startsWith('n_jdh_')) personalNotes.push(n);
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
    }
    for (const [root, rcnt] of rootCounts.entries()) {
      if (rcnt > (tagCounts.get(root) || 0)) tagCounts.set(root, rcnt);
    }

    const sortedTags = [...tagCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
      .map(([name, count]) => ({ name, count }));

    // 1. 固定四大置顶快捷标签（一输入 # 即按固定顺序置于顶部）
    const pinnedSet = new Set(PINNED_QUICK_TAGS);
    const quickPinned = PINNED_QUICK_TAGS.map(name => ({
      name,
      count: tagCounts.get(name) || 0,
    }));

    // 2. 自动计算最近经常使用的 1~2 个个人标签（排除四大固定标签与自动导入书摘容器标签）
    const isEligibleDynamic = t => (
      !!t &&
      !/\s/.test(t) &&
      !pinnedSet.has(t) &&
      !AUTO_IMPORT_TAG_ROOTS.has(t.split('/')[0]) &&
      (tagCounts.get(t) || 0) > 0
    );

    personalNotes.sort((a, b) => Math.max(Number(b.mt || 0), Number(b.ct || 0)) - Math.max(Number(a.mt || 0), Number(a.ct || 0)));
    const nowMs = Date.now();
    const recentHits = new Map();
    const recentScores = new Map();

    const scanLimit = Math.min(80, personalNotes.length);
    for (let idx = 0; idx < scanLimit; idx++) {
      const n = personalNotes[idx];
      const ts = Math.max(Number(n.mt || 0), Number(n.ct || 0)) || nowMs;
      const ageDays = Math.max(0, (nowMs - ts) / 86400000);
      const w = (1 / (1 + ageDays / 14)) * 0.7 + (1 / (1 + idx * 0.08)) * 0.3;
      for (const raw of (n.tags || [])) {
        const t = String(raw || '').trim();
        if (!isEligibleDynamic(t)) continue;
        recentHits.set(t, (recentHits.get(t) || 0) + 1);
        recentScores.set(t, (recentScores.get(t) || 0) + w);
      }
    }

    for (const item of loadRecentPickedTags()) {
      const t = String(item?.tag || '').trim();
      if (!isEligibleDynamic(t)) continue;
      const ageDays = Math.max(0, (nowMs - Number(item?.ts || 0)) / 86400000);
      if (ageDays > 30) continue;
      recentHits.set(t, (recentHits.get(t) || 0) + 0.65);
      recentScores.set(t, (recentScores.get(t) || 0) + (0.5 / (1 + ageDays / 7)));
    }

    let dynCandidates = [...recentScores.keys()].filter(t =>
      (recentHits.get(t) || 0) >= 2 || ((recentHits.get(t) || 0) >= 1 && (tagCounts.get(t) || 0) >= 3)
    );
    if (!dynCandidates.length) {
      dynCandidates = [...recentScores.keys()];
    }
    dynCandidates.sort((a, b) => {
      const sa = (recentScores.get(a) || 0) + Math.log2(1 + (tagCounts.get(a) || 0)) * 0.08;
      const sb = (recentScores.get(b) || 0) + Math.log2(1 + (tagCounts.get(b) || 0)) * 0.08;
      return sb - sa;
    });

    const quickRecent = dynCandidates.slice(0, 2).map(name => ({
      name,
      count: tagCounts.get(name) || 0,
    }));

    const result = { tags: sortedTags, quickPinned, quickRecent, notes: [] };
    editorSugCache = { sig: cacheSig, value: result };
    return result;
  }

  /* ══════════════════════ 字号、意境色调与水平微调 ══════════════════════ */
  function loadLocalPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(PREF_LS_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        state.prefs = { ...state.prefs, ...saved };
        if (!saved._sbFsBoostedV26) {
          const curUi = Number(state.prefs.uiFs) || 16;
          if (curUi <= 16.5) {
            state.prefs.uiFs = window.innerWidth <= 860 ? Math.max(17.5, curUi + 1.5) : Math.max(17, curUi + 1);
          }
          state.prefs._sbFsBoostedV26 = true;
          try { localStorage.setItem(PREF_LS_KEY, JSON.stringify(state.prefs)); } catch { }
        }
      } else {
        const prev = JSON.parse(localStorage.getItem(PREV_PREF_KEY) || 'null');
        if (prev && typeof prev === 'object') {
          if (prev.fs) state.prefs.fs = prev.fs;
          if (prev.uiFs) state.prefs.uiFs = prev.uiFs;
          if (prev.fw) state.prefs.fw = prev.fw;
          if (prev.lh) state.prefs.lh = prev.lh;
          if (prev.font) state.prefs.font = prev.font;
          if (Number.isFinite(Number(prev.pcShift))) state.prefs.pcShift = Number(prev.pcShift);
          if (prev.theme === 'night' || prev.theme === 'black') state.prefs.theme = prev.theme;
          else state.prefs.theme = 'mist';
        }
      }
    } catch { }
    if (state.prefs.theme === 'paper' || state.prefs.theme === 'warm') state.prefs.theme = 'mist';
    if (state.prefs.theme === 'white') state.prefs.theme = 'snow';
    if (state.prefs.theme === 'green') state.prefs.theme = 'bamboo';
    applyPrefs();
  }

  function applyPrefs() {
    const p = state.prefs;
    const theme = THEME_COLORS[p.theme] ? p.theme : 'mist';
    const fs = Math.min(30, Math.max(14, Number(p.fs) || 19));
    const uiFs = Math.min(24, Math.max(14, Number(p.uiFs) || 17));
    const fw = Number(p.fw) === 500 ? 500 : 400;
    const lh = Number(p.lh) || 1.88;
    const pcShift = Number.isFinite(Number(p.pcShift)) ? Math.min(140, Math.max(-280, Number(p.pcShift))) : -70;

    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.style.setProperty('--fs', fs + 'px');
    document.documentElement.style.setProperty('--ui-fs', uiFs + 'px');
    document.documentElement.style.setProperty('--fw', String(fw));
    document.documentElement.style.setProperty('--lh', String(lh));
    document.documentElement.style.setProperty('--font-body', FONT_STACKS[p.font] || FONT_STACKS.sans);
    document.documentElement.style.setProperty('--pc-shift', pcShift + 'px');

    const metaTheme = $('metaThemeColor');
    if (metaTheme) metaTheme.content = THEME_COLORS[theme] || '#f4f7f7';

    if ($('lblTopFs')) $('lblTopFs').textContent = String(fs);
    if ($('lblFsVal')) $('lblFsVal').textContent = fs + 'px';
    if ($('rngFontSize')) $('rngFontSize').value = fs;
    if ($('lblUiFsVal')) $('lblUiFsVal').textContent = uiFs + 'px';
    if ($('rngUiFontSize')) $('rngUiFontSize').value = uiFs;
    if ($('lblLhVal')) $('lblLhVal').textContent = lh;
    if ($('rngLineHeight')) $('rngLineHeight').value = lh;
    if ($('selFontFamily')) $('selFontFamily').value = p.font || 'sans';
    if ($('selFontWeight')) $('selFontWeight').value = String(fw);
    if ($('rngPcShift')) $('rngPcShift').value = pcShift;
    if ($('lblPcShiftVal')) {
      $('lblPcShiftVal').textContent = pcShift === 0
        ? '屏幕正中 (0px)'
        : (pcShift < 0 ? `比正中偏左 (${pcShift}px)` : `比正中偏右 (+${pcShift}px)`);
    }

    document.querySelectorAll('#themeSwatches .swatch').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.t === theme);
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
    const nextUi = Math.min(22, Math.max(13, Math.round((curUi + delta * 0.5) * 2) / 2));
    savePrefs({ fs: nextFs, uiFs: nextUi });
    window.JingJiToast?.show?.(`字号 ${nextFs}`, 900);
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
    if (isDark) savePrefs({ theme: localStorage.getItem(DAY_THEME_LS_KEY) || 'mist' });
    else {
      try { localStorage.setItem(DAY_THEME_LS_KEY, state.prefs.theme || 'mist'); } catch { }
      savePrefs({ theme: 'night' });
    }
  }

  function setMobileDrawer(open) {
    document.documentElement.setAttribute('data-mobile-drawer', open ? '1' : '0');
    const bd = $('sidebarBackdrop');
    if (bd) bd.hidden = !open;
  }

  function toggleSidebarCollapse() {
    if (window.innerWidth <= 860) {
      const isOpen = document.documentElement.getAttribute('data-mobile-drawer') === '1';
      setMobileDrawer(!isOpen);
      return;
    }
    state.sbCollapsed = !state.sbCollapsed;
    document.documentElement.setAttribute('data-sb-collapsed', state.sbCollapsed ? '1' : '0');
    requestAnimationFrame(() => syncAllVisibleCardCollapse());
  }

  /* ══════════════════════ 数据加载与静默同步 ══════════════════════ */
  async function bootstrap() {
    const d = await api('./api/bootstrap');
    state.isLocal = !!d.isLocal;
    state.canSyncJingdu = !!d.canSyncJingdu;
    state.isStandalonePwa = !!d.isStandalonePwa;
    state.notes = d.notes || [];
    state.cloud = d.cloud || {};
    lastKnownSyncAt = Number(state.cloud.lastSyncAt || 0);

    $('btnSyncJingduNotes').hidden = !state.canSyncJingdu;
    $('btnExportZip').hidden = false;

    updateCloudBadge(state.cloud);
    renderAll();
    scheduleRelatedIndexWarmup();

    if (location.hash === '#quick') {
      setTimeout(() => quickEditor?.focus(), 100);
    } else if (/^#note\/([A-Za-z0-9_-]{3,80})$/.test(location.hash)) {
      const targetId = location.hash.slice('#note/'.length);
      setTimeout(() => jumpToNoteInStream(targetId), 60);
    }
  }

  async function reloadDataSilently() {
    try {
      const d = await api('./api/bootstrap');
      state.notes = d.notes || [];
      state.cloud = d.cloud || {};
      lastKnownSyncAt = Number(state.cloud.lastSyncAt || 0);
      updateCloudBadge(state.cloud);
      renderSidebar();
      renderStreamHeader();
      if (!state.editingMemoId) renderStreamList({ resetScroll: false });
      scheduleRelatedIndexWarmup();
      setTimeout(() => window.JingJiCloud?.hydrateVisibleImages?.(), 80);
    } catch { }
  }

  function updateCloudBadge(st) {
    state.cloud = st || {};
    const dot = $('cloudStatusDot');
    const txt = $('cloudStatusText');
    dot.className = 'cloud-dot';
    if (st?.syncing) { dot.classList.add('is-sync'); txt.textContent = '同步中'; }
    else if (st?.lastError) { dot.classList.add('is-err'); txt.textContent = '待重试'; }
    else if (st?.connected) { dot.classList.add('is-ok'); txt.textContent = '已同'; }
    else { txt.textContent = '云端'; }

    const pairGuide = $('mobilePairGuide');
    if (pairGuide) pairGuide.hidden = !(state.isStandalonePwa && !st?.connected);
  }

  /* ══════════════════════ 侧栏统计与三层可折叠标签树 ══════════════════════ */
  function renderSidebar() {
    let pinCnt = 0, trashCnt = 0;
    const activeNotes = [];
    for (const n of state.notes) {
      if (n.trashed) { trashCnt++; continue; }
      activeNotes.push(n);
      if (n.pinned) pinCnt++;
    }

    $('cntAll').textContent = activeNotes.length;
    $('cntPinned').textContent = pinCnt;
    $('cntTrash').textContent = trashCnt;

    document.querySelectorAll('#primaryNav .sb-item').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.nav === state.nav && !state.filterTag);
    });

    renderTagTree(activeNotes);
  }

  function renderTagTree(activeNotes) {
    const DEFAULT_ROOT_LIMIT = 10;
    const DEFAULT_SUB_LIMIT = 12;
    const rootCounts = new Map();
    const subMap = new Map();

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
      treeEl.innerHTML = '<div class="muted" style="padding:.3em .6em;font-size:.85em">正文输入 #标签 自动归集</div>';
      return;
    }

    const q = state.tagSearchQuery.trim().toLowerCase();
    const SINK_BOTTOM_ORDER = ['得到', '微信读书', '静读'];
    const sinkSet = new Set(SINK_BOTTOM_ORDER);

    const sortedRoots = [...rootCounts.entries()].sort((a, b) => {
      const sa = sinkSet.has(a[0]) ? 1 : 0;
      const sb = sinkSet.has(b[0]) ? 1 : 0;
      if (sa !== sb) return sa - sb;
      if (sa === 1) return SINK_BOTTOM_ORDER.indexOf(a[0]) - SINK_BOTTOM_ORDER.indexOf(b[0]);
      return b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN');
    });
    const normalFiltered = [];
    const bottomFiltered = [];

    for (const [root, cnt] of sortedRoots) {
      const subs = subMap.get(root) ? [...subMap.get(root).entries()].sort((a, b) => b[1] - a[1]) : [];
      const matchingSubs = q ? subs.filter(([full]) => full.toLowerCase().includes(q)) : subs;
      const rootMatches = !q || root.toLowerCase().includes(q) || matchingSubs.length > 0;
      if (rootMatches) {
        if (sinkSet.has(root)) bottomFiltered.push({ root, cnt, subs, matchingSubs });
        else normalFiltered.push({ root, cnt, subs, matchingSubs });
      }
    }

    const needFoldRoots = !q && !state.showAllRootTags && normalFiltered.length > DEFAULT_ROOT_LIMIT;
    let visibleNormal = needFoldRoots ? normalFiltered.slice(0, DEFAULT_ROOT_LIMIT) : normalFiltered;

    if (needFoldRoots && state.filterTag) {
      const activeRootName = state.filterTag.split('/')[0];
      if (!sinkSet.has(activeRootName) && !visibleNormal.some(x => x.root === activeRootName)) {
        const foundActive = normalFiltered.find(x => x.root === activeRootName);
        if (foundActive) visibleNormal = [...visibleNormal, foundActive];
      }
    }

    const frag = document.createDocumentFragment();

    const pencilSvg = '<svg class="zen-ico" viewBox="0 0 24 24"><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z"/></svg>';
    const bindTagRenameGesture = (el, tagFull) => {
      el.oncontextmenu = e => {
        e.preventDefault();
        e.stopPropagation();
        openTagRenameModal(tagFull);
      };
      let lpTimer = null;
      let startX = 0, startY = 0;
      el.addEventListener('touchstart', e => {
        if (e.touches.length !== 1) return;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        clearTimeout(lpTimer);
        lpTimer = setTimeout(() => {
          lpTimer = null;
          openTagRenameModal(tagFull);
        }, 520);
      }, { passive: true });
      el.addEventListener('touchmove', e => {
        if (!lpTimer || !e.touches[0]) return;
        if (Math.abs(e.touches[0].clientX - startX) > 10 || Math.abs(e.touches[0].clientY - startY) > 10) {
          clearTimeout(lpTimer);
          lpTimer = null;
        }
      }, { passive: true });
      el.addEventListener('touchend', () => { clearTimeout(lpTimer); lpTimer = null; }, { passive: true });
      el.addEventListener('touchcancel', () => { clearTimeout(lpTimer); lpTimer = null; }, { passive: true });
    };

    const appendRootEntry = ({ root, cnt, matchingSubs }) => {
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
      rootBtn.innerHTML = `<span>#${esc(root)}</span><span class="sb-tag-right"><span class="sb-tag-edit-ico" data-rename-tag="${esc(root)}" title="重命名或合并标签">${pencilSvg}</span><span class="sb-cnt">${cnt}</span></span>`;
      rootBtn.onclick = async e => {
        if (e.target.closest('[data-rename-tag]')) {
          e.stopPropagation();
          openTagRenameModal(root);
          return;
        }
        await guardUnsavedInlineEdit();
        if (state.filterTag === root) state.filterTag = '';
        else {
          state.filterTag = root;
          if (hasSubs) state.expandedTagRoots.add(root);
        }
        closeMobileBrowseIfOpen();
        renderAll();
      };
      bindTagRenameGesture(rootBtn, root);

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
          subBtn.innerHTML = `<span>└ ${esc(subLabel)}</span><span class="sb-tag-right"><span class="sb-tag-edit-ico" data-rename-tag="${esc(full)}" title="重命名或合并子标签">${pencilSvg}</span><span class="sb-cnt">${scnt}</span></span>`;
          subBtn.onclick = async e => {
            if (e.target.closest('[data-rename-tag]')) {
              e.stopPropagation();
              openTagRenameModal(full);
              return;
            }
            await guardUnsavedInlineEdit();
            state.filterTag = state.filterTag === full ? '' : full;
            closeMobileBrowseIfOpen();
            renderAll();
          };
          bindTagRenameGesture(subBtn, full);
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
    };

    for (const entry of visibleNormal) appendRootEntry(entry);

    if (!q && normalFiltered.length > DEFAULT_ROOT_LIMIT) {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'sb-tag-more-btn';
      moreBtn.textContent = state.showAllRootTags
        ? '收起部分标签 ▴'
        : `展开其余 ${normalFiltered.length - visibleNormal.length} 个标签 ▾`;
      moreBtn.onclick = () => {
        state.showAllRootTags = !state.showAllRootTags;
        renderTagTree(activeNotes);
      };
      frag.appendChild(moreBtn);
    }

    // 得到、微信读书、静读固定沉底在标签列表最下方
    if (bottomFiltered.length) {
      const sep = document.createElement('div');
      sep.style.cssText = 'height:1px;background:color-mix(in srgb, var(--line) 65%, transparent);margin:.42em .45em .35em';
      frag.appendChild(sep);
      for (const entry of bottomFiltered) appendRootEntry(entry);
    }

    treeEl.appendChild(frag);
  }

  /* ══════════════════════ 笔记流渲染与分页 ══════════════════════ */
  function switchNav(navKey) {
    state.nav = navKey;
    if (navKey === 'review') shuffleReviewNotes();
    renderAll();
  }

  function closeMobileBrowseIfOpen() {
    if (document.documentElement.getAttribute('data-mobile-drawer') === '1') {
      setMobileDrawer(false);
    }
  }

  function matchesNoteFilter(n, qLower) {
    if (state.filterTag) {
      if (!(n.tags || []).some(t => t === state.filterTag || t.startsWith(state.filterTag + '/'))) return false;
    }
    if (qLower) {
      const mtKey = n.mt || n.ct || 0;
      if (n._hayMt !== mtKey || typeof n._hay !== 'string') {
        n._hay = `${n.title || ''}\n${n.content || ''}\n${(n.tags || []).join(' ')}`.toLowerCase();
        n._hayMt = mtKey;
      }
      if (qLower.includes(' ')) {
        for (const term of qLower.split(/\s+/)) {
          if (term && !n._hay.includes(term)) return false;
        }
      } else if (!n._hay.includes(qLower)) {
        return false;
      }
    }
    return true;
  }

  function renderAll() {
    renderSidebar();
    renderStreamHeader();
    renderStreamList({ resetScroll: true });
  }

  function renderStreamHeader() {
    const isTagPage = !!state.filterTag;
    const isReview = state.nav === 'review' && !isTagPage;
    const isTrash = state.nav === 'trash' && !isTagPage;

    $('quickComposerCard').hidden = (isTrash || isReview);
    quickEditor?.setPlaceholder(isTagPage ? `在 #${state.filterTag} 下随起随记…` : '心有所感，随起随记…');

    // 0. 标签页静谧方位文字（纯文字无胶囊、无叉号；轻点可重命名该标签）
    const quietTagEl = $('currentTagQuietLabel');
    if (quietTagEl) {
      quietTagEl.hidden = !isTagPage;
      quietTagEl.textContent = isTagPage ? `#${state.filterTag}` : '';
    }

    // 1. 标签页左上角 4 种排序选择器（严格仅在 #标签 页展示，保持主速记流纯粹留白；也可按需切换）
    const sortWrap = $('sortMenuWrap');
    if (sortWrap) {
      sortWrap.hidden = !isTagPage;
      const curSort = SORT_LABELS[state.prefs.sortMode] ? state.prefs.sortMode : 'ct_desc';
      if ($('lblSortCurrent')) $('lblSortCurrent').textContent = SORT_LABELS[curSort];
      document.querySelectorAll('#sortDropdownMenu .zen-sort-opt').forEach(btn => {
        btn.classList.toggle('is-active', btn.dataset.sort === curSort);
      });
    }

    // 2. 漫步模式低调按钮组（重新漫步 + 上一批回退防丢）
    const revTools = $('reviewTopTools');
    if (revTools) {
      revTools.hidden = !isReview;
      const prevBtn = $('btnPrevReviewTop');
      if (prevBtn) prevBtn.hidden = !state.prevReviewSeedIds.length;
    }

    // 3. 废纸篓一键清空按钮
    const emptyBtn = $('btnEmptyTrashTop');
    if (emptyBtn) {
      const trashCnt = state.notes.reduce((acc, n) => acc + (n.trashed ? 1 : 0), 0);
      emptyBtn.hidden = !isTrash || trashCnt === 0;
      if ($('lblEmptyTrashTop')) {
        $('lblEmptyTrashTop').textContent = trashCnt > 0 ? `一键清空 (${trashCnt})` : '一键清空';
      }
    }
  }

  function isExcludedFromReview(n) {
    return (n.tags || []).some(t =>
      t === '得到/电子书' || t.startsWith('得到/电子书/') ||
      t === '得到电子书' || t.startsWith('得到电子书/')
    );
  }

  function reshuffleReview() {
    if (state.reviewSeedIds.length) {
      state.prevReviewSeedIds = [...state.reviewSeedIds];
    }
    shuffleReviewNotes();
    renderStreamHeader();
    renderStreamList({ resetScroll: true });
  }

  function restorePrevReview() {
    if (!state.prevReviewSeedIds.length) return;
    state.reviewSeedIds = [...state.prevReviewSeedIds];
    state.prevReviewSeedIds = [];
    renderStreamHeader();
    renderStreamList({ resetScroll: true });
  }

  function shuffleReviewNotes() {
    const pool = state.notes.filter(n => !n.trashed && !isExcludedFromReview(n));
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

  function sortNotesList(list, { respectPinned = false } = {}) {
    const mode = SORT_LABELS[state.prefs.sortMode] ? state.prefs.sortMode : 'ct_desc';
    const copy = [...list];
    copy.sort((a, b) => {
      if (respectPinned) {
        const pd = Number(!!b.pinned) - Number(!!a.pinned);
        if (pd !== 0) return pd;
      }
      const cta = Number(a.ct || a.mt || 0), ctb = Number(b.ct || b.mt || 0);
      const mta = Number(a.mt || a.ct || 0), mtb = Number(b.mt || b.ct || 0);
      let diff = 0;
      if (mode === 'ct_asc') diff = cta - ctb;
      else if (mode === 'mt_desc') diff = mtb - mta;
      else if (mode === 'mt_asc') diff = mta - mtb;
      else diff = ctb - cta;
      if (diff !== 0) return diff;
      return String(b.id || '').localeCompare(String(a.id || ''));
    });
    return copy;
  }

  async function emptyTrashWithConfirm() {
    const trashCnt = state.notes.reduce((acc, n) => acc + (n.trashed ? 1 : 0), 0);
    if (!trashCnt) return;
    const ok = await askConfirm({
      title: '确认清空废纸篓？',
      desc: `废纸篓内的 ${trashCnt} 条笔记将被彻底抹除，并同步从云端永久移除，无法恢复。`,
      okText: '确认清空',
    });
    if (!ok) return;
    const btn = $('btnEmptyTrashTop');
    if (btn) btn.disabled = true;
    try {
      const res = await api('./api/trash/empty', { method: 'POST', body: '{}' });
      state.notes = state.notes.filter(n => !n.trashed);
      renderAll();
      window.JingJiToast?.show?.(`✓ 已清空废纸篓（共抹除 ${res.purgedCount ?? trashCnt} 条笔记）`, 2400);
    } catch (err) {
      alert('清空废纸篓失败：' + (err.message || err));
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function replaceSingleStreamCardInPlace(nid) {
    const oldCard = document.querySelector(`#memoStreamList .memo-card[data-id="${CSS.escape(nid)}"]`);
    const n = state.notes.find(x => x.id === nid);
    if (!oldCard || !n) {
      renderStreamList({ resetScroll: false });
      return;
    }
    const newCard = buildSingleStreamCard(n, state.searchQuery.trim());
    oldCard.replaceWith(newCard);
    if (state.editingMemoId !== nid) {
      syncCardCollapseDOM(newCard);
    }
    setTimeout(() => window.JingJiCloud?.hydrateVisibleImages?.(), 40);
  }

  async function enterInlineEdit(nid) {
    const prevId = state.editingMemoId;
    if (prevId && prevId !== nid) {
      await guardUnsavedInlineEdit();
      replaceSingleStreamCardInPlace(prevId);
    }
    state.editingMemoId = nid;
    replaceSingleStreamCardInPlace(nid);
  }

  function buildSingleStreamCard(n, q) {
    const card = document.createElement('article');
    card.className = 'memo-card';
    card.dataset.id = n.id;

    if (state.editingMemoId === n.id) {
      card.classList.add('is-editing');
      card.innerHTML = `
        <div class="memo-head"><span>修订字句</span><span class="muted" style="font-size:.82em">Ctrl+Enter 保存 · Esc 退出</span></div>
        <div class="inline-edit-mount"></div>
      `;
      const rightActions = document.createElement('div');
      rightActions.style.cssText = 'display:flex;gap:.5em;align-items:center';
      rightActions.innerHTML = `
        <button type="button" class="btn ghost tiny" data-act="cancel-edit">取消</button>
        <button type="button" class="btn zen-submit-btn is-icon-submit" data-act="save-edit" title="保存修改 (Ctrl + Enter)" aria-label="保存修改">
          <svg class="zen-ico is-check-ico" viewBox="0 0 24 24"><path d="M20 6.5L9.5 17l-5-5"/></svg>
        </button>
      `;
      const draftMd = inlineEditDrafts.has(n.id) ? inlineEditDrafts.get(n.id) : (n.content || '');
      inlineMemoEditor = new window.JingJiEditor({
        mount: card.querySelector('.inline-edit-mount'),
        compact: true,
        initialMarkdown: draftMd,
        rightSlotEl: rightActions,
        onUploadImage: uploadImageFile,
        onOcrImage: ocrImageAsset,
        getSuggestions: getEditorSuggestions,
        onPickTag: tagName => recordRecentUsedTags([tagName]),
        onChange: md => inlineEditDrafts.set(n.id, md),
        onSubmit: async md => saveMemoInlineEdit(n.id, md),
      });
      requestAnimationFrame(() => inlineMemoEditor?.focusEnd?.());
      rightActions.querySelector('[data-act="cancel-edit"]').onclick = () => {
        inlineEditDrafts.delete(n.id);
        state.editingMemoId = ''; inlineMemoEditor = null; replaceSingleStreamCardInPlace(n.id);
      };
      rightActions.querySelector('[data-act="save-edit"]').onclick = async () => {
        if (inlineMemoEditor) await saveMemoInlineEdit(n.id, inlineMemoEditor.getMarkdown());
      };
      return card;
    }

    const dotsSvg = '<svg class="zen-dots-ico" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.22" fill="currentColor"/><circle cx="8" cy="8" r="1.22" fill="currentColor"/><circle cx="12.5" cy="8" r="1.22" fill="currentColor"/></svg>';
    const shareSvg = '<svg class="zen-ico" viewBox="0 0 24 24"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M16 6l-4-4-4 4M12 2v13"/></svg>';
    const linkSvg = '<svg class="zen-ico" viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07L10.5 5.4"/><path d="M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 0 0 7.07 7.07L13.5 18.6"/></svg>';
    const relatedSvg = '<svg class="zen-ico" viewBox="0 0 24 24"><circle cx="9.5" cy="12" r="5.5"/><circle cx="14.5" cy="12" r="5.5"/></svg>';
    const historySvg = '<svg class="zen-ico" viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg>';

    const opsHtml = n.trashed
      ? `<button type="button" class="memo-op-btn" data-act="restore">恢复</button>
         <button type="button" class="memo-op-btn danger-hover" data-act="purge">抹除</button>`
      : `<button type="button" class="memo-op-btn" data-act="edit">编辑</button>
         <button type="button" class="memo-op-btn" data-act="pin">${n.pinned ? '取消置顶' : '置顶'}</button>
         <button type="button" class="memo-op-btn" data-act="copy">复制</button>
         <button type="button" class="memo-op-btn danger-hover" data-act="trash">删除</button>
         <button type="button" class="memo-op-btn memo-more-trigger" data-act="toggle-more" title="更多操作" aria-label="更多">${dotsSvg}</button>
         <div class="memo-more-menu" hidden>
           <button type="button" class="memo-menu-item" data-act="share-card">${shareSvg}<span>分享</span></button>
           <button type="button" class="memo-menu-item" data-act="copy-link">${linkSvg}<span>复制链接</span></button>
           <button type="button" class="memo-menu-item" data-act="related-notes">${relatedSvg}<span>相关笔记</span></button>
           <button type="button" class="memo-menu-item" data-act="history">${historySvg}<span>历史版本</span></button>
         </div>`;

    const contentStr = n.content || '';
    const parsed = window.JingJiMarkdown.splitMediaAndRenderCard(contentStr, q);
    const heuristicLong = parsed.plainLen > 190 || parsed.lineCount >= 8;
    const isExpanded = state.expandedMemos.has(n.id);
    const isCollapsed = heuristicLong && !isExpanded;

    const mediaFootHtml = buildParsedMediaHtml(parsed, { allowOcr: true });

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
          ${n.pinned ? '<span class="memo-pin-mark"><span class="memo-pin-dot"></span>置顶</span>' : ''}
        </div>
        <div class="memo-ops">${opsHtml}</div>
      </div>
      ${n.title ? `<h3 class="memo-doc-title">${esc(n.title)}</h3>` : ''}
      ${parsed.bodyHtml ? `
        <div class="memo-body-wrap">
          <div class="jj-prose memo-body${isCollapsed ? ' is-collapsed' : ''}">${parsed.bodyHtml}</div>
          <div class="memo-collapse-mask" ${isCollapsed ? '' : 'hidden'}>
            <button type="button" class="memo-fold-pill" data-act="toggle-fold">展开 ⌄</button>
          </div>
          <div class="memo-sticky-collapse" ${(heuristicLong && isExpanded) ? '' : 'hidden'}>
            <button type="button" class="memo-fold-pill" data-act="toggle-fold">收起 ⌃</button>
          </div>
        </div>
      ` : ''}
      ${mediaFootHtml}
      ${extraTagsHtml}
      ${state.expandedRelatedIds.has(n.id) ? buildRelatedDrawerHtml(n) : ''}
    `;

    if (!n.trashed) {
      card.querySelector('.memo-body')?.addEventListener('dblclick', async () => {
        await enterInlineEdit(n.id);
      });
    }
    return card;
  }

  function syncCardCollapseDOM(card) {
    const bodyEl = card.querySelector('.memo-body');
    const maskEl = card.querySelector('.memo-collapse-mask');
    const stickyEl = card.querySelector('.memo-sticky-collapse');
    if (!bodyEl || !maskEl || !stickyEl) return;

    const nid = card.dataset.id;
    const isExpanded = state.expandedMemos.has(nid);
    if (isExpanded) {
      bodyEl.classList.remove('is-collapsed');
      bodyEl.scrollTop = 0;
      maskEl.hidden = true;
      const cs = getComputedStyle(bodyEl);
      const maxFoldPx = (parseFloat(cs.lineHeight) || 32) * 7.2;
      stickyEl.hidden = bodyEl.scrollHeight <= maxFoldPx + 24;
      return;
    }

    bodyEl.classList.add('is-collapsed');
    bodyEl.scrollTop = 0;
    const overflows = bodyEl.scrollHeight > bodyEl.clientHeight + 20;
    if (overflows) {
      maskEl.hidden = false;
      stickyEl.hidden = true;
      if (state.searchQuery.trim()) {
        const hitEl = bodyEl.querySelector('mark.jj-search-hit');
        if (hitEl && hitEl.offsetTop > bodyEl.clientHeight - 36) {
          bodyEl.scrollTop = Math.max(0, hitEl.offsetTop - 42);
        }
      }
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
      items = state.notes
        .filter(n => n.trashed && matchesNoteFilter(n, qLower))
        .sort((a, b) => Number(b.trashedAt || b.mt || 0) - Number(a.trashedAt || a.mt || 0));
    } else if (state.nav === 'review' && !state.filterTag && !qLower) {
      const validPool = state.notes.filter(n => !n.trashed && !isExcludedFromReview(n));
      const map = new Map(validPool.map(n => [n.id, n]));
      items = state.reviewSeedIds.map(id => map.get(id)).filter(Boolean);
      if (!items.length && validPool.length) {
        shuffleReviewNotes();
        items = state.reviewSeedIds.map(id => map.get(id)).filter(Boolean);
      }
    } else {
      const filtered = state.notes.filter(n => {
        if (n.trashed) return false;
        if (!state.filterTag && state.nav === 'pinned' && !n.pinned) return false;
        return matchesNoteFilter(n, qLower);
      });
      if (state.filterTag) {
        items = sortNotesList(filtered, { respectPinned: false });
      } else {
        items = filtered.sort((a, b) => (Number(!!b.pinned) - Number(!!a.pinned)) || (Number(b.ct || b.mt || 0) - Number(a.ct || a.mt || 0)));
      }
    }

    state.streamFilteredCache = items;
    const targetCount = resetScroll ? STREAM_PAGE_SIZE : Math.max(STREAM_PAGE_SIZE, state.streamRenderedCount);
    state.streamRenderedCount = 0;
    listEl.innerHTML = '';

    if (resetScroll) $('streamWorkspace').scrollTop = 0;

    if (!items.length) {
      sentinel.hidden = true;
      listEl.innerHTML = `<div class="muted" style="text-align:center;padding:3.5em 1em;letter-spacing:.06em">空山无迹，未见相合字句</div>`;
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
    const q = state.searchQuery.trim();
    const frag = document.createDocumentFragment();

    const newCards = [];
    for (let i = start; i < end; i++) {
      const c = buildSingleStreamCard(items[i], q);
      newCards.push(c);
      frag.appendChild(c);
    }
    $('memoStreamList').appendChild(frag);
    newCards.forEach(syncCardCollapseDOM);
    state.streamRenderedCount = end;

    const sentinel = $('streamLoadSentinel');
    if (end < items.length) {
      sentinel.hidden = false;
      sentinel.textContent = `已展 ${end} / ${items.length} 则`;
    } else {
      sentinel.hidden = true;
      // 漫步模式读到底部时，提供一处低调的「重新漫步」入口，无需再滚回顶部
      if (state.nav === 'review' && !state.filterTag && !state.searchQuery.trim() && items.length > 0) {
        const foot = document.createElement('div');
        foot.className = 'review-foot-bar';
        foot.innerHTML = `
          <button type="button" class="zen-subtle-action" data-review-foot="reshuffle">
            <svg class="zen-ico" viewBox="0 0 24 24"><path d="M20 11a8.1 8.1 0 0 0-15.5-2m-.5-4v4h4"/><path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4"/></svg>
            <span>重新漫步</span>
          </button>
          ${state.prevReviewSeedIds.length ? '<button type="button" class="zen-subtle-action is-faint" data-review-foot="prev">↩ 上一批</button>' : ''}
        `;
        foot.querySelector('[data-review-foot="reshuffle"]').onclick = () => reshuffleReview();
        const pf = foot.querySelector('[data-review-foot="prev"]');
        if (pf) pf.onclick = () => restorePrevReview();
        $('memoStreamList').appendChild(foot);
      }
    }
    setTimeout(() => window.JingJiCloud?.hydrateVisibleImages?.(), 40);
  }

  function bindStreamDelegation() {
    document.addEventListener('load', e => {
      const t = e.target;
      if (t && t.tagName === 'IMG' && t.classList?.contains('is-loading-asset')) {
        t.classList.remove('is-loading-asset');
      }
    }, true);

    document.addEventListener('error', e => {
      const t = e.target;
      if (!t || t.tagName !== 'IMG' || !t.dataset?.asset) return;
      if (window.JingJiCloud?.isStandalone) {
        t.classList.add('is-loading-asset');
        setTimeout(() => window.JingJiCloud?.hydrateVisibleImages?.({ retryFailedVisible: true }), 80);
      } else if (!t.dataset.retriedLocal) {
        t.dataset.retriedLocal = '1';
        setTimeout(() => {
          t.src = `./api/media/${t.dataset.asset}?r=1`;
        }, 350);
      }
    }, true);

    $('memoStreamList').addEventListener('click', async e => {
      const card = e.target.closest('.memo-card');
      if (!card) return;
      const nid = card.dataset.id;
      const n = state.notes.find(x => x.id === nid);
      if (!n) return;

      const copyCodeBtn = e.target.closest('button.jj-copy-code');
      if (copyCodeBtn) {
        const codeTxt = copyCodeBtn.closest('.jj-code-wrap')?.querySelector('code')?.textContent || '';
        await copyTextSafe(codeTxt);
        copyCodeBtn.textContent = '已复制';
        setTimeout(() => { copyCodeBtn.textContent = '复制代码'; }, 1200);
        return;
      }

      const ocrBtn = e.target.closest('button.jj-fig-ocr');
      if (ocrBtn) {
        e.stopPropagation();
        ocrBtn.disabled = true;
        ocrBtn.textContent = '识别中';
        try {
          const txt = await ocrImageAsset(ocrBtn.dataset.asset);
          if (txt) {
            await copyTextSafe(txt);
            window.JingJiToast?.show?.('已提取图中文字并复制');
            ocrBtn.textContent = '已复制';
          } else {
            ocrBtn.textContent = '无文字';
          }
        } catch (err) {
          alert('OCR 失败：' + (err.message || err));
        } finally {
          setTimeout(() => { ocrBtn.disabled = false; ocrBtn.textContent = '识字'; }, 1600);
        }
        return;
      }

      const noteLinkEl = e.target.closest('a.jj-note-link');
      if (noteLinkEl && state.editingMemoId !== nid) {
        e.preventDefault();
        e.stopPropagation();
        const targetId = noteLinkEl.getAttribute('data-note-id') || (noteLinkEl.getAttribute('href') || '').replace(/^.*#note\//, '');
        if (targetId) jumpToNoteInStream(targetId, { fromNoteId: nid });
        return;
      }

      const tagChip = e.target.closest('.jj-tag-chip');
      if (tagChip && !tagChip.closest('.jje-rich') && state.editingMemoId !== nid) {
        await guardUnsavedInlineEdit();
        const tg = tagChip.dataset.tag;
        state.filterTag = state.filterTag === tg ? '' : tg;
        renderAll();
        return;
      }

      const imgCell = e.target.closest('.memo-img-cell');
      if (imgCell) {
        const scopeEl = imgCell.closest('.rel-echo-item') || card;
        const allImgs = [...scopeEl.querySelectorAll('.memo-img-cell img')].map(im =>
          (im.dataset.asset && im.dataset.hydrated !== '1')
            ? `./api/media/${im.dataset.asset}`
            : (im.getAttribute('src') || im.src)
        );
        const idx = Number(imgCell.dataset.imgIdx) || 0;
        openLightbox(allImgs, idx);
        return;
      }

      const zoomImg = e.target.closest('img.jj-zoomable, img.jj-inline-img');
      if (zoomImg) {
        const zSrc = (zoomImg.dataset.asset && zoomImg.dataset.hydrated !== '1')
          ? `./api/media/${zoomImg.dataset.asset}`
          : (zoomImg.getAttribute('src') || zoomImg.src);
        openLightbox([zSrc], 0);
        return;
      }

      const relActEl = e.target.closest('[data-rel-act]');
      if (relActEl) {
        const echoItem = relActEl.closest('.rel-echo-item');
        const rNote = state.notes.find(x => x.id === echoItem?.dataset.relId);
        if (!rNote) return;
        const rAct = relActEl.dataset.relAct;
        if (rAct === 'jump') {
          jumpToNoteInStream(rNote.id, { fromNoteId: n.id });
        } else if (rAct === 'cite') {
          await copyNoteLink(rNote);
          relActEl.textContent = '已复制';
          setTimeout(() => { relActEl.textContent = '引用'; }, 1100);
        } else if (rAct === 'toggle-snip' && !e.target.closest('a, button')) {
          const fullKey = `${n.id}:${rNote.id}`;
          if (state.expandedRelFullSet.has(fullKey)) state.expandedRelFullSet.delete(fullKey);
          else state.expandedRelFullSet.add(fullKey);
          refreshCardRelatedDrawer(card, n);
        }
        return;
      }

      const actEl = e.target.closest('[data-act]');
      if (!actEl) return;
      const act = actEl.dataset.act;

      if (act === 'toggle-more') {
        e.stopPropagation();
        const menu = card.querySelector('.memo-more-menu');
        if (!menu) return;
        const willOpen = menu.hidden;
        closeAllMoreMenus();
        if (willOpen) {
          menu.hidden = false;
          card.classList.add('has-open-menu');
          actEl.classList.add('is-open');
        }
        return;
      }

      closeAllMoreMenus();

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
      } else if (act === 'copy-link') {
        await copyNoteLink(n);
      } else if (act === 'related-notes') {
        if (state.expandedRelatedIds.has(n.id)) state.expandedRelatedIds.delete(n.id);
        else state.expandedRelatedIds.add(n.id);
        refreshCardRelatedDrawer(card, n);
      } else if (act === 'close-related') {
        state.expandedRelatedIds.delete(n.id);
        state.expandedRelMoreIds.delete(n.id);
        refreshCardRelatedDrawer(card, n);
      } else if (act === 'more-related') {
        state.expandedRelMoreIds.add(n.id);
        refreshCardRelatedDrawer(card, n);
      } else if (act === 'history') {
        openHistoryModal(n);
      } else if (act === 'pin') {
        const d = await api('./api/note', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: n.id, pinned: !n.pinned }),
        });
        replaceNoteInState(d.note);
        sortNotesInMemory();
        renderSidebar();
        renderStreamHeader();
        renderStreamList({ resetScroll: false });
      } else if (act === 'edit') {
        await enterInlineEdit(n.id);
      } else if (act === 'copy') {
        await copyTextSafe((n.title ? `${n.title}\n\n` : '') + (n.content || ''));
        actEl.textContent = '已复制';
        setTimeout(() => { actEl.textContent = '复制'; }, 1000);
      } else if (act === 'trash') {
        const ok = await askConfirm({
          title: '确认删除此条笔记？',
          desc: '删除后将移入废纸篓（30天内仍可随时恢复）。',
          okText: '确认删除',
        });
        if (!ok) return;
        const deletedId = n.id;
        const parentList = card.parentElement;
        const nextSibling = card.nextElementSibling;
        const d = await api(`./api/note/${encodeURIComponent(deletedId)}/trash`, { method: 'POST', body: '{}' });
        replaceNoteInState(d.note);
        card.remove();
        renderSidebar();
        renderStreamHeader();
        if (!$('memoStreamList').querySelector('.memo-card')) renderStreamList({ resetScroll: false });

        window.JingJiToast?.show?.('已移入废纸篓', 4500, {
          actionText: '撤销',
          onAction: async () => {
            try {
              const r = await api(`./api/note/${encodeURIComponent(deletedId)}/restore`, { method: 'POST', body: '{}' });
              replaceNoteInState(r.note);
              sortNotesInMemory();
              renderSidebar();
              renderStreamHeader();
              if (state.nav === 'trash' && !state.filterTag) {
                renderStreamList({ resetScroll: false });
              } else if (parentList && parentList.id === 'memoStreamList' && parentList.querySelector('.memo-card')) {
                const restoredCard = buildSingleStreamCard(r.note, state.searchQuery.trim());
                if (nextSibling && nextSibling.parentElement === parentList) {
                  parentList.insertBefore(restoredCard, nextSibling);
                } else {
                  parentList.prepend(restoredCard);
                }
                syncCardCollapseDOM(restoredCard);
                restoredCard.classList.add('is-flash-target');
                setTimeout(() => restoredCard.classList.remove('is-flash-target'), 2000);
                setTimeout(() => window.JingJiCloud?.hydrateVisibleImages?.(), 40);
              } else {
                renderStreamList({ resetScroll: false });
              }
              window.JingJiToast?.show?.('✓ 已原地恢复笔记', 1800);
            } catch (err) {
              alert('撤销删除失败：' + (err.message || err));
            }
          },
        });
      } else if (act === 'restore') {
        const d = await api(`./api/note/${encodeURIComponent(n.id)}/restore`, { method: 'POST', body: '{}' });
        replaceNoteInState(d.note);
        card.remove();
        renderSidebar();
        renderStreamHeader();
        if (!$('memoStreamList').querySelector('.memo-card')) renderStreamList({ resetScroll: false });
      } else if (act === 'purge') {
        const ok = await askConfirm({
          title: '确认彻底抹除？',
          desc: '彻底抹除后将同步从云端永久移除且无法找回。',
          okText: '彻底抹除',
        });
        if (!ok) return;
        await api(`./api/note/${encodeURIComponent(n.id)}/purge`, { method: 'POST', body: '{}' });
        removeNoteFromRelIndex(n.id);
        state.notes = state.notes.filter(x => x.id !== n.id);
        card.remove();
        renderSidebar();
        renderStreamHeader();
        if (!$('memoStreamList').querySelector('.memo-card')) renderStreamList({ resetScroll: false });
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

  function replaceNoteInState(note) {
    const idx = state.notes.findIndex(x => x.id === note.id);
    if (idx >= 0) state.notes[idx] = note;
    else state.notes.unshift(note);
    upsertNoteInRelIndex(note);
  }

  let isSubmittingMemo = false;
  let isSavingInline = false;

  window.addEventListener('beforeunload', e => {
    if (state.editingMemoId && inlineMemoEditor) {
      const orig = state.notes.find(x => x.id === state.editingMemoId)?.content || '';
      if (inlineMemoEditor.getMarkdown().trim() !== orig.trim()) {
        e.preventDefault();
        e.returnValue = '';
      }
    }
  });

  async function saveMemoInlineEdit(nid, md, { skipRender = false } = {}) {
    if (isSavingInline) return;
    isSavingInline = true;
    try {
      const d = await api('./api/note', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: nid, content: md }),
      });
      replaceNoteInState(d.note);
      recordRecentUsedTags(d.note.tags || []);
      inlineEditDrafts.delete(nid);
      state.editingMemoId = ''; inlineMemoEditor = null;
      if (!skipRender) {
        renderSidebar();
        const curSort = state.prefs.sortMode || 'ct_desc';
        const needResort = state.filterTag && (curSort === 'mt_desc' || curSort === 'mt_asc');
        if (needResort || !matchesNoteFilter(d.note, state.searchQuery.trim().toLowerCase())) {
          renderStreamList({ resetScroll: false });
        } else {
          replaceSingleStreamCardInPlace(nid);
        }
      }
    } finally {
      isSavingInline = false;
    }
  }

  async function submitNewMemo() {
    if (isSubmittingMemo) return;
    const rawMd = quickEditor.getMarkdown().trim();
    if (!rawMd) return;

    let finalMd = rawMd;
    const extraTags = [];
    const activeTag = state.filterTag ? state.filterTag.trim() : '';
    if (activeTag) {
      extraTags.push(activeTag);
      if (!/\s/.test(activeTag)) {
        const escTag = activeTag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const hasTagRe = new RegExp(`(?:^|[\\s，。；：！？、（）()\\[\\]>*])#${escTag}(?=/|[\\s#，。；：！？、（）()\\[\\]<>\\\`"'.,;!?]|$)`);
        if (!hasTagRe.test(finalMd)) {
          finalMd = `#${activeTag} ${finalMd}`;
        }
      }
    }

    isSubmittingMemo = true;
    $('btnSubmitMemo').disabled = true;
    try {
      const payload = { kind: 'memo', content: finalMd };
      if (extraTags.length) payload.tags = extraTags;
      const d = await api('./api/note', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      state.notes.unshift(d.note);
      upsertNoteInRelIndex(d.note);
      recordRecentUsedTags(d.note.tags || []);
      sortNotesInMemory();
      quickEditor.clear();
      $('btnSubmitMemo').classList.add('is-empty');
      try { localStorage.removeItem(QUICK_DRAFT_KEY); } catch { }
      renderAll();
    } finally {
      isSubmittingMemo = false;
      $('btnSubmitMemo').disabled = false;
    }
  }

  /* ══════════════════════ 原图灯箱画廊 ══════════════════════ */
  function resetLightboxDragVisuals() {
    const lb = $('imgLightbox');
    const imgEl = $('imgLightboxTarget');
    if (lb) lb.style.backgroundColor = '';
    if (imgEl) {
      imgEl.style.transition = '';
      imgEl.style.transform = '';
      imgEl.style.opacity = '';
    }
  }

  let lightboxLoadSeq = 0;

  function renderLightboxView() {
    const lb = $('imgLightbox');
    const imgEl = $('imgLightboxTarget');
    const list = lightboxState.images;
    resetLightboxDragVisuals();
    if (!list.length) { lb.hidden = true; return; }
    const idx = ((lightboxState.index % list.length) + list.length) % list.length;
    lightboxState.index = idx;
    const reqSeq = ++lightboxLoadSeq;

    imgEl.onload = () => {
      if (imgEl.naturalHeight > imgEl.naturalWidth * 2.2 && !lightboxState._manualZoom) {
        lightboxState.actualSize = true;
        syncLightboxZoomUI();
      }
    };
    const origSrc = String(list[idx] || '');
    const mName = origSrc.match(/\/api\/media\/([^/?#]+)$/);
    const cachedBlobUrl = window.JingJiCloud?.peekCachedMediaUrl?.(origSrc) || '';
    const effectiveSrc = cachedBlobUrl || origSrc;
    if (cachedBlobUrl) list[idx] = cachedBlobUrl;

    const dlBtn = $('btnLightboxDownload');
    if (dlBtn) {
      dlBtn.href = effectiveSrc;
      dlBtn.download = mName ? `无念-${mName[1]}` : `无念原图-${Date.now().toString().slice(-6)}.png`;
    }
    const cpBtn = $('btnLightboxCopy');
    if (cpBtn) cpBtn.textContent = '复制图片';
    const counterText = list.length > 1 ? `${idx + 1} / ${list.length}` : '原图';
    $('btnLightboxPrev').hidden = list.length <= 1;
    $('btnLightboxNext').hidden = list.length <= 1;
    syncLightboxZoomUI();
    $('lightboxStage').scrollTop = 0;

    if (window.JingJiCloud?.isStandalone && !cachedBlobUrl && /\/api\/media\//i.test(origSrc) && window.JingJiCloud.resolveMediaUrl) {
      imgEl.removeAttribute('src');
      $('lightboxCounter').textContent = `${counterText} · 加载原图中…`;
      window.JingJiCloud.resolveMediaUrl(origSrc).then(resolved => {
        if (reqSeq !== lightboxLoadSeq || lb.hidden) return;
        list[idx] = resolved;
        imgEl.src = resolved;
        if (dlBtn) dlBtn.href = resolved;
        $('lightboxCounter').textContent = counterText;
      });
    } else {
      imgEl.src = effectiveSrc;
      $('lightboxCounter').textContent = counterText;
    }

    if (window.JingJiCloud?.isStandalone && list.length > 1 && window.JingJiCloud.resolveMediaUrl) {
      const nextRaw = list[(idx + 1) % list.length];
      if (/\/api\/media\//i.test(String(nextRaw || ''))) {
        window.JingJiCloud.resolveMediaUrl(nextRaw).catch(() => {});
      }
    }
  }

  function syncLightboxZoomUI() {
    $('imgLightbox').classList.toggle('is-actual', !!lightboxState.actualSize);
    $('btnLightboxZoom').textContent = lightboxState.actualSize ? '适应窗口' : '1:1 原尺寸';
  }

  function openLightbox(imagesOrSrc, startIdx = 0) {
    const arr = Array.isArray(imagesOrSrc) ? imagesOrSrc.filter(Boolean) : [imagesOrSrc].filter(Boolean);
    if (!arr.length) return;
    lightboxState = { images: arr, index: startIdx, actualSize: false, _manualZoom: false };
    $('imgLightbox').hidden = false;
    renderLightboxView();
  }

  /* ══════════════════════ 事件初始化 ══════════════════════ */
  function initUIEvents() {
    let initialDraft = '';
    try { initialDraft = localStorage.getItem(QUICK_DRAFT_KEY) || ''; } catch { }
    const submitBtnEl = $('btnSubmitMemo');
    submitBtnEl.classList.toggle('is-empty', !initialDraft.trim());
    quickEditor = new window.JingJiEditor({
      mount: $('quickEditorMount'),
      compact: true,
      initialMarkdown: initialDraft,
      placeholder: '心有所感，随起随记…',
      rightSlotEl: submitBtnEl,
      onUploadImage: uploadImageFile,
      onOcrImage: ocrImageAsset,
      getSuggestions: getEditorSuggestions,
      onPickTag: tagName => recordRecentUsedTags([tagName]),
      onChange: md => {
        submitBtnEl.classList.toggle('is-empty', !String(md || '').trim());
        try { localStorage.setItem(QUICK_DRAFT_KEY, md); } catch { }
      },
      onSubmit: () => submitNewMemo(),
    });

    bindStreamDelegation();

    document.addEventListener('click', e => {
      if (!e.target.closest('.memo-ops')) closeAllMoreMenus();
      if (!e.target.closest('#sortMenuWrap')) closeSortDropdown();
    });
    if ($('btnSortTrigger')) {
      $('btnSortTrigger').onclick = e => {
        e.stopPropagation();
        const menu = $('sortDropdownMenu');
        if (!menu) return;
        const willOpen = menu.hidden;
        closeSortDropdown();
        if (willOpen) {
          menu.hidden = false;
          $('btnSortTrigger').classList.add('is-open');
        }
      };
    }
    document.querySelectorAll('#sortDropdownMenu .zen-sort-opt').forEach(opt => {
      opt.onclick = () => {
        const nextMode = opt.dataset.sort;
        closeSortDropdown();
        if (SORT_LABELS[nextMode]) {
          savePrefs({ sortMode: nextMode });
          renderStreamHeader();
          renderStreamList({ resetScroll: true });
        }
      };
    });
    if ($('btnReshuffleReviewTop')) $('btnReshuffleReviewTop').onclick = () => reshuffleReview();
    if ($('btnPrevReviewTop')) $('btnPrevReviewTop').onclick = () => restorePrevReview();
    if ($('btnEmptyTrashTop')) $('btnEmptyTrashTop').onclick = () => emptyTrashWithConfirm();
    $('btnConfirmCancel').onclick = () => { if (confirmCallback) confirmCallback(false); };
    $('btnConfirmOk').onclick = () => { if (confirmCallback) confirmCallback(true); };
    if ($('btnJumpBack')) {
      $('btnJumpBack').onclick = () => {
        const ret = jumpReturnNoteId;
        jumpReturnNoteId = '';
        $('jumpBackBar').hidden = true;
        if (ret) jumpToNoteInStream(ret);
      };
    }
    if ($('btnJumpBackClose')) {
      $('btnJumpBackClose').onclick = () => {
        jumpReturnNoteId = '';
        $('jumpBackBar').hidden = true;
      };
    }
    window.addEventListener('hashchange', () => {
      const m = location.hash.match(/^#note\/([A-Za-z0-9_-]{3,80})$/);
      if (m) jumpToNoteInStream(m[1]);
    });

    if ($('currentTagQuietLabel')) {
      $('currentTagQuietLabel').onclick = () => {
        if (state.filterTag) openTagRenameModal(state.filterTag);
      };
    }
    if ($('btnConfirmTagRename')) $('btnConfirmTagRename').onclick = () => submitTagRename();
    if ($('btnRemoveTagOnly')) $('btnRemoveTagOnly').onclick = () => submitTagRemove();
    if ($('inpRenameNewTag')) {
      $('inpRenameNewTag').addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === '\n' || e.code === 'Enter' || e.code === 'NumpadEnter') {
          e.preventDefault();
          e.stopPropagation();
          submitTagRename();
        }
      });
    }

    const wsEl = $('streamWorkspace');
    const backTopBtn = $('btnBackToTop');
    if (wsEl && backTopBtn) {
      wsEl.addEventListener('scroll', () => {
        backTopBtn.hidden = wsEl.scrollTop < 1100;
      }, { passive: true });
      backTopBtn.onclick = () => {
        wsEl.scrollTo({ top: 0, behavior: 'smooth' });
      };
    }

    submitBtnEl.onclick = () => submitNewMemo();
    $('btnBrandHome').onclick = async () => {
      await guardUnsavedInlineEdit();
      state.filterTag = '';
      switchNav('all');
      closeMobileBrowseIfOpen();
    };

    document.querySelectorAll('#primaryNav .sb-item').forEach(btn => {
      btn.onclick = async () => {
        await guardUnsavedInlineEdit();
        state.filterTag = '';
        switchNav(btn.dataset.nav);
        closeMobileBrowseIfOpen();
      };
    });

    $('btnToggleNight').onclick = () => toggleDayNight();
    if ($('btnToggleSidebar')) $('btnToggleSidebar').onclick = () => toggleSidebarCollapse();
    if ($('btnCollapseSidebarIn')) $('btnCollapseSidebarIn').onclick = () => toggleSidebarCollapse();
    if ($('sidebarBackdrop')) $('sidebarBackdrop').onclick = () => setMobileDrawer(false);

    $('btnToggleTagSec').onclick = () => {
      state.tagSecCollapsed = !state.tagSecCollapsed;
      renderTagTree(state.notes.filter(n => !n.trashed));
    };
    $('btnExpandAllTags').onclick = () => {
      state.showAllRootTags = !state.showAllRootTags;
      renderTagTree(state.notes.filter(n => !n.trashed));
    };

    const clearTagBtn = $('btnClearTagSearch');
    $('tagFilterInput').addEventListener('input', e => {
      state.tagSearchQuery = e.target.value;
      if (clearTagBtn) clearTagBtn.hidden = !state.tagSearchQuery.length;
      renderTagTree(state.notes.filter(n => !n.trashed));
    });
    $('tagFilterInput').addEventListener('keydown', e => {
      if (e.key === 'Escape' && $('tagFilterInput').value) {
        e.stopPropagation();
        $('tagFilterInput').value = '';
        state.tagSearchQuery = '';
        if (clearTagBtn) clearTagBtn.hidden = true;
        renderTagTree(state.notes.filter(n => !n.trashed));
      }
    });
    if (clearTagBtn) {
      clearTagBtn.onclick = () => {
        $('tagFilterInput').value = '';
        state.tagSearchQuery = '';
        clearTagBtn.hidden = true;
        renderTagTree(state.notes.filter(n => !n.trashed));
        $('tagFilterInput').focus();
      };
    }

    const clearSearchBtn = $('btnClearGlobalSearch');
    $('globalSearchInput').addEventListener('input', e => {
      state.searchQuery = e.target.value;
      if (clearSearchBtn) clearSearchBtn.hidden = !state.searchQuery.length;
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(() => renderStreamList({ resetScroll: true }), 120);
    });
    $('globalSearchInput').addEventListener('keydown', e => {
      if (e.key === 'Escape' && $('globalSearchInput').value) {
        e.stopPropagation();
        $('globalSearchInput').value = '';
        state.searchQuery = '';
        if (clearSearchBtn) clearSearchBtn.hidden = true;
        renderStreamList({ resetScroll: true });
      }
    });
    if (clearSearchBtn) {
      clearSearchBtn.onclick = () => {
        $('globalSearchInput').value = '';
        state.searchQuery = '';
        clearSearchBtn.hidden = true;
        renderStreamList({ resetScroll: true });
        $('globalSearchInput').focus();
      };
    }

    $('btnSyncJingduNotes').onclick = async () => {
      const btn = $('btnSyncJingduNotes');
      btn.disabled = true;
      const orig = btn.textContent;
      btn.textContent = '同步中…';
      try {
        const res = await api('./api/sync-jingdu-notes', { method: 'POST', body: '{}' });
        await reloadDataSilently();
        state.nav = 'all';
        state.filterTag = '静读';
        state.expandedTagRoots.add('静读');
        renderAll();
        const extra = res.addedCount ? `（新增 ${res.addedCount} 则）` : '（已是最新）';
        window.JingJiToast?.show?.(`已同步 ${res.syncedBooks} 本书 · ${res.totalHighlights} 则笔记${extra}`, 3000);
      } catch (e) {
        alert('同步静读笔记失败：' + (e.message || e));
      } finally {
        btn.disabled = false;
        btn.textContent = orig;
      }
    };

    $('btnOpenCloud').onclick = () => { closeMobileBrowseIfOpen(); window.JingJiCloud.openModal(); };
    $('btnBannerPair').onclick = () => window.JingJiCloud.openModal();
    $('btnOpenTheme').onclick = () => { closeMobileBrowseIfOpen(); $('themeModal').hidden = false; };
    if ($('btnExportZip')) {
      $('btnExportZip').addEventListener('click', async e => {
        if (!state.isStandalonePwa && !window.JingJiCloud?.isStandalone) return;
        e.preventDefault();
        closeMobileBrowseIfOpen();
        const btn = $('btnExportZip');
        const origTxt = btn.textContent;
        btn.style.pointerEvents = 'none';
        btn.textContent = '打包中…';
        try {
          const res = await window.JingJiCloud.exportLocalBackup();
          window.JingJiToast?.show?.(`✓ 已导出本机备份（含 ${res.activeCount} 则笔记）`, 2800);
        } catch (err) {
          alert('导出本机备份失败：' + (err.message || err));
        } finally {
          btn.style.pointerEvents = '';
          btn.textContent = origTxt;
        }
      });
    }
    if ($('btnMobileThemeTop')) $('btnMobileThemeTop').onclick = () => { $('themeModal').hidden = false; };
    if ($('btnTopFontPanel')) $('btnTopFontPanel').onclick = () => { $('themeModal').hidden = false; };

    document.querySelectorAll('[data-fs-delta]').forEach(btn => {
      btn.onclick = () => stepFontSize(Number(btn.dataset.fsDelta));
    });
    document.querySelectorAll('#fsPresetGrid .fs-preset-btn').forEach(btn => {
      btn.onclick = () => savePrefs({ fs: Number(btn.dataset.fs), uiFs: Number(btn.dataset.uifs) });
    });
    $('btnRetryConn').onclick = () => reloadDataSilently();

    document.querySelectorAll('#themeSwatches .swatch').forEach(sw => {
      sw.onclick = () => savePrefs({ theme: sw.dataset.t });
    });
    $('rngFontSize').oninput = e => savePrefs({ fs: Number(e.target.value) });
    $('rngUiFontSize').oninput = e => savePrefs({ uiFs: Number(e.target.value) });
    $('rngLineHeight').oninput = e => savePrefs({ lh: Number(e.target.value) });
    $('selFontFamily').onchange = e => savePrefs({ font: e.target.value });
    $('selFontWeight').onchange = e => savePrefs({ fw: Number(e.target.value) });
    if ($('rngPcShift')) $('rngPcShift').oninput = e => savePrefs({ pcShift: Number(e.target.value) });
    if ($('btnResetPcShift')) $('btnResetPcShift').onclick = () => savePrefs({ pcShift: -70 });

    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.onclick = () => { $(btn.dataset.close).hidden = true; };
    });
    document.querySelectorAll('.modal-backdrop').forEach(bd => {
      bd.addEventListener('click', e => { if (e.target === bd) bd.hidden = true; });
    });

    $('btnCloseLightbox').onclick = () => { resetLightboxDragVisuals(); $('imgLightbox').hidden = true; };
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
    if ($('btnLightboxCopy')) {
      $('btnLightboxCopy').onclick = async e => {
        e.stopPropagation();
        const imgEl = $('imgLightboxTarget');
        const btn = $('btnLightboxCopy');
        if (!imgEl || !imgEl.complete || !imgEl.naturalWidth) return;
        try {
          const cv = document.createElement('canvas');
          cv.width = imgEl.naturalWidth;
          cv.height = imgEl.naturalHeight;
          cv.getContext('2d').drawImage(imgEl, 0, 0);
          const pngBlob = await new Promise(res => cv.toBlob(res, 'image/png'));
          if (!pngBlob || !navigator.clipboard?.write) throw new Error('clipboard unsupported');
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
          btn.textContent = '✓ 已复制';
          window.JingJiToast?.show?.('✓ 原图已复制，可直接粘贴到微信或文档', 2200);
          setTimeout(() => { btn.textContent = '复制图片'; }, 1500);
        } catch {
          window.JingJiToast?.show?.('当前浏览器暂不支持直接写图片剪贴板，可点击右侧「下载」或长按图片保存', 2800);
        }
      };
    }
    $('btnLightboxZoom').onclick = e => {
      e.stopPropagation();
      lightboxState._manualZoom = true;
      lightboxState.actualSize = !lightboxState.actualSize;
      syncLightboxZoomUI();
    };
    let suppressLightboxImgClick = false;
    $('imgLightboxTarget').onclick = e => {
      e.stopPropagation();
      if (suppressLightboxImgClick) { suppressLightboxImgClick = false; return; }
      lightboxState._manualZoom = true;
      lightboxState.actualSize = !lightboxState.actualSize;
      syncLightboxZoomUI();
    };
    $('lightboxStage').addEventListener('click', e => {
      if (e.target === $('lightboxStage')) {
        resetLightboxDragVisuals();
        $('imgLightbox').hidden = true;
      }
    });

    // 手机端原图灯箱原生手势：左右滑动切换多图，未放大时向下拖拽即可关闭
    let lbTouch = { active: false, sx: 0, sy: 0, dx: 0, dy: 0, t0: 0, axis: '' };
    const lbStageEl = $('lightboxStage');
    lbStageEl.addEventListener('touchstart', e => {
      if ($('imgLightbox').hidden || e.touches.length !== 1 || lightboxState.actualSize) {
        lbTouch.active = false;
        return;
      }
      if ((window.visualViewport?.scale || 1) > 1.05) { lbTouch.active = false; return; }
      if (e.target.closest('button, a, .lightbox-topbar')) { lbTouch.active = false; return; }
      const t = e.touches[0];
      lbTouch = { active: true, sx: t.clientX, sy: t.clientY, dx: 0, dy: 0, t0: Date.now(), axis: '' };
    }, { passive: true });

    lbStageEl.addEventListener('touchmove', e => {
      if (!lbTouch.active) return;
      if (e.touches.length !== 1 || lightboxState.actualSize || (window.visualViewport?.scale || 1) > 1.05) {
        lbTouch.active = false;
        resetLightboxDragVisuals();
        return;
      }
      const t = e.touches[0];
      lbTouch.dx = t.clientX - lbTouch.sx;
      lbTouch.dy = t.clientY - lbTouch.sy;
      const adx = Math.abs(lbTouch.dx);
      const ady = Math.abs(lbTouch.dy);

      if (!lbTouch.axis) {
        if (adx < 10 && ady < 10) return;
        if (adx > ady * 1.12) lbTouch.axis = 'x';
        else if (lbTouch.dy > 10 && ady > adx * 1.12) lbTouch.axis = 'y';
        else { lbTouch.active = false; resetLightboxDragVisuals(); return; }
      }

      if (e.cancelable) e.preventDefault();
      const imgEl = $('imgLightboxTarget');
      const lb = $('imgLightbox');
      if (imgEl) imgEl.style.transition = 'none';

      if (lbTouch.axis === 'x') {
        const damp = lightboxState.images.length > 1 ? 0.58 : 0.16;
        if (imgEl) imgEl.style.transform = `translate3d(${Math.round(lbTouch.dx * damp)}px, 0, 0)`;
      } else if (lbTouch.axis === 'y') {
        const pullY = Math.max(0, lbTouch.dy);
        const prog = Math.min(1, pullY / 260);
        const sc = (1 - prog * 0.15).toFixed(3);
        if (imgEl) {
          imgEl.style.transform = `translate3d(0, ${Math.round(pullY * 0.8)}px, 0) scale(${sc})`;
          imgEl.style.opacity = String((1 - prog * 0.18).toFixed(2));
        }
        if (lb) lb.style.backgroundColor = `rgba(10, 14, 16, ${(0.92 - prog * 0.45).toFixed(2)})`;
      }
    }, { passive: false });

    const finishLightboxTouch = () => {
      if (!lbTouch.active) return;
      const { axis, dx, dy, t0 } = lbTouch;
      lbTouch.active = false;
      if (axis) {
        suppressLightboxImgClick = true;
        setTimeout(() => { suppressLightboxImgClick = false; }, 320);
      }
      const elapsed = Math.max(1, Date.now() - t0);
      resetLightboxDragVisuals();

      if (axis === 'x' && lightboxState.images.length > 1) {
        const vx = Math.abs(dx) / elapsed;
        if (dx <= -50 || (dx < -26 && vx > 0.42)) {
          lightboxState.index++;
          lightboxState._manualZoom = false;
          lightboxState.actualSize = false;
          renderLightboxView();
        } else if (dx >= 50 || (dx > 26 && vx > 0.42)) {
          lightboxState.index--;
          lightboxState._manualZoom = false;
          lightboxState.actualSize = false;
          renderLightboxView();
        }
      } else if (axis === 'y') {
        const vy = dy / elapsed;
        if (dy >= 76 || (dy > 40 && vy > 0.48)) {
          $('imgLightbox').hidden = true;
        }
      }
    };
    lbStageEl.addEventListener('touchend', finishLightboxTouch, { passive: true });
    lbStageEl.addEventListener('touchcancel', finishLightboxTouch, { passive: true });

    window.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        $('globalSearchInput').focus();
      } else if (e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        state.filterTag = '';
        switchNav('all');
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
        savePrefs({ fs: window.innerWidth <= 860 ? 18 : 19, uiFs: window.innerWidth <= 860 ? 17.5 : 17 });
      } else if (!$('imgLightbox').hidden && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        if (lightboxState.images.length > 1) {
          lightboxState.index += (e.key === 'ArrowRight' ? 1 : -1);
          lightboxState._manualZoom = false;
          lightboxState.actualSize = false;
          renderLightboxView();
        }
      } else if (!$('tagRenameModal')?.hidden && (e.key === 'Enter' || e.key === '\n' || e.code === 'Enter' || e.code === 'NumpadEnter')) {
        e.preventDefault();
        submitTagRename();
      } else if ((e.ctrlKey || e.metaKey) && (e.key === 'Enter' || e.key === '\n' || e.code === 'Enter' || e.code === 'NumpadEnter') && state.editingMemoId && inlineMemoEditor && $('confirmModal').hidden && !document.activeElement?.closest?.('#quickEditorMount')) {
        e.preventDefault();
        saveMemoInlineEdit(state.editingMemoId, inlineMemoEditor.getMarkdown());
      } else if (!$('confirmModal').hidden && e.key === 'Enter') {
        e.preventDefault();
        if (confirmCallback) confirmCallback(true);
      } else if (e.key === 'Escape') {
        if (confirmCallback) { confirmCallback(false); return; }
        const anyModalOpen = !$('imgLightbox').hidden || !$('cloudModal').hidden || !$('themeModal').hidden ||
          !$('shareCardModal').hidden || !$('relatedModal').hidden || !$('historyModal').hidden ||
          ($('tagRenameModal') && !$('tagRenameModal').hidden);
        closeAllMoreMenus();
        closeSortDropdown();
        setMobileDrawer(false);
        $('imgLightbox').hidden = true;
        $('cloudModal').hidden = true;
        $('themeModal').hidden = true;
        $('shareCardModal').hidden = true;
        $('relatedModal').hidden = true;
        $('historyModal').hidden = true;
        if ($('tagRenameModal')) $('tagRenameModal').hidden = true;
        if (!anyModalOpen && state.editingMemoId && inlineMemoEditor && (!inlineMemoEditor.suggestEl || inlineMemoEditor.suggestEl.hidden)) {
          const eid = state.editingMemoId;
          guardUnsavedInlineEdit().then(() => {
            if (state.editingMemoId === eid) {
              inlineEditDrafts.delete(eid);
              state.editingMemoId = '';
              inlineMemoEditor = null;
            }
            replaceSingleStreamCardInPlace(eid);
          });
        }
      }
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
    openLightbox,
    jumpToNote: jumpToNoteInStream,
    getNoteLinkLabel,
    setMobileDrawer,
    isReviewMode: () => state.nav === 'review' && !state.filterTag,
    reshuffleReview,
    getRelIndexStats: () => ({ indexedCount: relIndexCache.entries.size, vocabSize: relIndexCache.df.size }),
    canOcr: () => state.isLocal,
  };
})();
