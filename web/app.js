/* ══════════════ 无念 · 纯粹禅意笔记主控 (app.js) ══════════════ */
'use strict';

window.JingJiApp = (() => {
  const PREF_LS_KEY = 'wunian.device.prefs.v3';
  const PREV_PREF_KEY = 'jingji.device.prefs.v2';
  const DAY_THEME_LS_KEY = 'wunian.device.dayTheme.v1';
  const QUICK_DRAFT_KEY = 'jingji.quick.draft.v1';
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
    reviewSeedIds: [],
    sbCollapsed: false,
    streamFilteredCache: [],
    streamRenderedCount: 0,
    prefs: {
      theme: 'mist',
      fs: window.innerWidth <= 860 ? 18 : 19,
      uiFs: window.innerWidth <= 860 ? 15.5 : 16,
      fw: 400,
      lh: 1.88,
      font: 'sans',
      pcShift: -70,
    },
  };

  let quickEditor = null;
  let inlineMemoEditor = null;
  let searchDebounceTimer = null;
  let lastKnownSyncAt = 0;
  let sentinelObserver = null;
  let lightboxState = { images: [], index: 0, actualSize: false, _manualZoom: false };
  let confirmCallback = null;
  let jumpReturnNoteId = '';
  let jumpBackTimer = null;
  let relIndexCache = { count: -1, headId: '', df: new Map(), noteTokens: new Map() };

  const $ = id => document.getElementById(id);
  const esc = s => window.JingJiMarkdown.escHtml(s);

  function askConfirm({ title = '确认删除此条笔记？', desc = '删除后将移入废纸篓（30天内仍可恢复）。', okText = '确认删除' } = {}) {
    return new Promise(resolve => {
      $('confirmTitle').textContent = title;
      $('confirmDesc').textContent = desc;
      $('btnConfirmOk').textContent = okText;
      $('confirmModal').hidden = false;
      confirmCallback = val => {
        $('confirmModal').hidden = true;
        confirmCallback = null;
        resolve(val);
      };
    });
  }

  function closeAllMoreMenus() {
    document.querySelectorAll('#memoStreamList .memo-more-menu:not([hidden])').forEach(m => {
      m.hidden = true;
      m.closest('.memo-card')?.classList.remove('has-open-menu');
      m.parentElement?.querySelector('.memo-more-trigger')?.classList.remove('is-open');
    });
  }

  /* ══════════════════════ 相关笔记（本地 TF-IDF 语义词元 + 标签共鸣引擎） ══════════════════════ */
  const CJK_STOP_CHARS = new Set('的了是在有我和你他她它这那也就都而及与或但把被让给从向到于为以着过得地之其者所乃且则若虽因于对将并更最很太真只还又再才总已曾正去来上下里外中大小多少好坏高低长短新旧');
  const CJK_STOP_WORDS = new Set([
    '因为', '所以', '如果', '可以', '觉得', '自己', '什么', '没有', '一个', '不是', '就是', '我们', '他们',
    '你们', '时候', '问题', '这个', '那个', '这样', '那样', '怎么', '如何', '为什么', '可能', '应该', '需要',
    '非常', '特别', '其实', '而且', '或者', '不过', '但是', '虽然', '然后', '之后', '之前', '已经', '开始',
    '出来', '起来', '下来', '进去', '出来', '来自', '原文', '微信读书', '静读', '电子书', '得到'
  ]);

  function extractSemanticTokens(note) {
    const raw = String(note.content || '')
      .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
      .replace(/\[[^\]]*\]\([^)]+\)/g, ' ')
      .replace(/——《[^》\n]+》/g, ' ')
      .replace(/#[^\s#]+/g, ' ');
    const freq = new Map();
    const bump = (tok, w = 1) => { if (tok) freq.set(tok, (freq.get(tok) || 0) + w); };

    // 1. 英文术语与数字概念
    for (const m of raw.matchAll(/[a-zA-Z][a-zA-Z0-9_-]{2,24}/g)) {
      const w = m[0].toLowerCase();
      if (!['the', 'and', 'for', 'that', 'this', 'with', 'from', 'are', 'was', 'not', 'you', 'but', 'have'].includes(w)) {
        bump(w, 2.2);
      }
    }
    // 2. 书名号与引号内的专有概念加权
    for (const m of raw.matchAll(/[《“「]([^》”」\n]{2,10})[》”」]/g)) {
      const phrase = m[1].trim();
      if (phrase && !CJK_STOP_WORDS.has(phrase)) bump(phrase, 3.0);
    }
    // 3. 中文连续双字词元（过滤虚词边界，保留实义概念对）
    for (const seg of raw.matchAll(/[\u4e00-\u9fff]{2,32}/g)) {
      const s = seg[0];
      for (let i = 0; i < s.length - 1; i++) {
        const c1 = s[i], c2 = s[i + 1];
        if (CJK_STOP_CHARS.has(c1) || CJK_STOP_CHARS.has(c2)) continue;
        const bg = c1 + c2;
        if (CJK_STOP_WORDS.has(bg)) continue;
        bump(bg, 1.0);
      }
    }
    return freq;
  }

  function ensureRelatedIndex() {
    const active = state.notes.filter(n => !n.trashed);
    const headId = active[0]?.id || '';
    if (relIndexCache.count === active.length && relIndexCache.headId === headId) return active;

    const df = new Map();
    const noteTokens = new Map();
    for (const n of active) {
      const tf = extractSemanticTokens(n);
      noteTokens.set(n.id, tf);
      for (const tok of tf.keys()) df.set(tok, (df.get(tok) || 0) + 1);
    }
    relIndexCache = { count: active.length, headId, df, noteTokens };
    return active;
  }

  function findRelatedNotes(targetNote, limit = 10) {
    const active = ensureRelatedIndex();
    const N = Math.max(1, active.length);
    const { df, noteTokens } = relIndexCache;
    const qTf = noteTokens.get(targetNote.id) || extractSemanticTokens(targetNote);
    const qTags = new Set(targetNote.tags || []);
    const qRoots = new Set([...qTags].map(t => t.split('/')[0]));

    // 选出目标笔记最具区分度的前 28 个核心概念词元
    const qWeighted = [];
    for (const [tok, cnt] of qTf.entries()) {
      const docFreq = df.get(tok) || 1;
      if (docFreq > N * 0.18) continue; // 忽略在超过 18% 笔记中都出现的泛词
      const idf = Math.log(1 + N / docFreq);
      qWeighted.push([tok, idf * (1 + Math.log(cnt))]);
    }
    qWeighted.sort((a, b) => b[1] - a[1]);
    const topQueryTerms = qWeighted.slice(0, 28);

    const scored = [];
    const bookCap = new Map();
    const targetRaw = String(targetNote.content || '');

    for (const cand of active) {
      if (cand.id === targetNote.id) continue;
      let score = 0;
      const matchedTerms = [];
      let linkedRef = false;
      const candRaw = String(cand.content || '');
      if (targetRaw.includes(`#note/${cand.id}`) || candRaw.includes(`#note/${targetNote.id}`)) {
        score += 60;
        linkedRef = true;
      }
      const cTf = noteTokens.get(cand.id);

      if (cTf && topQueryTerms.length) {
        let normFactor = Math.sqrt(Math.max(6, cTf.size));
        for (const [tok, qw] of topQueryTerms) {
          const cCnt = cTf.get(tok);
          if (cCnt) {
            const idf = Math.log(1 + N / (df.get(tok) || 1));
            score += (qw * idf * (1 + 0.4 * Math.log(cCnt))) / normFactor;
            if (matchedTerms.length < 3) matchedTerms.push(tok);
          }
        }
      }

      let sharedTag = '';
      for (const tg of (cand.tags || [])) {
        if (qTags.has(tg)) {
          // 同标签加分适度克制，优先让真正内容思想共鸣的跨书笔记浮出水面
          score += tg.includes('/') ? 2.6 : 3.8;
          if (!sharedTag) sharedTag = '#' + tg;
        } else if (qRoots.has(tg.split('/')[0]) && !['得到', '微信读书', '静读', '置顶'].includes(tg.split('/')[0])) {
          score += 1.4;
        }
      }

      if (score >= 2.2) {
        scored.push({ note: cand, score, matchedTerms, sharedTag, linkedRef });
      }
    }

    scored.sort((a, b) => b.score - a.score || (b.note.ct || 0) - (a.note.ct || 0));

    // 多样性保护：同一本书最多取 4 条，避免整屏全是同一本书的相邻段落
    const picked = [];
    for (const item of scored) {
      const bookTag = (item.note.tags || []).find(t => t.includes('/')) || '';
      if (bookTag) {
        const used = bookCap.get(bookTag) || 0;
        if (used >= 4) continue;
        bookCap.set(bookTag, used + 1);
      }
      picked.push(item);
      if (picked.length >= limit) break;
    }
    return picked;
  }

  function openRelatedModal(targetNote) {
    const modal = $('relatedModal');
    const body = $('relatedModalBody');
    modal.hidden = false;

    const results = findRelatedNotes(targetNote, 10);
    const cleanSrc = String(targetNote.content || '')
      .replace(/!\[[^\]]*\]\([^)]+\)/g, '[图片]')
      .replace(/^\s*#{1,4}\s+/gm, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/==([^=]+)==/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    const srcPreview = cleanSrc.slice(0, 110);

    if (!results.length) {
      body.innerHTML = `
        <div class="rel-source-box">${esc(srcPreview)}</div>
        <div class="muted" style="text-align:center;padding:2.2em 1em">暂未寻得明显共鸣的过往笔记</div>
      `;
      return;
    }

    const cardsHtml = results.map(({ note, matchedTerms, sharedTag, linkedRef }) => {
      const reason = linkedRef
        ? '🔗 笔记引用'
        : (matchedTerms.length ? `共鸣：${matchedTerms.slice(0, 2).join(' · ')}` : (sharedTag || '相关主题'));
      const highlightKw = matchedTerms[0] || '';
      const parsed = window.JingJiMarkdown.splitMediaAndRenderCard(note.content || '', highlightKw);
      const isLongRel = parsed.plainLen > 140 || parsed.lineCount >= 6;
      const tagsHtml = (note.tags || []).slice(0, 3).map(t => `<span class="jj-tag-chip" data-rel-tag="${esc(t)}">#${esc(t)}</span>`).join(' ');
      return `
        <div class="rel-card" data-rel-id="${esc(note.id)}">
          <div class="rel-card-head">
            <div style="display:flex;align-items:center;gap:.55em">
              <span>${esc(fmtRelTime(note.ct || note.mt))}</span>
              <span class="rel-reason-pill">${esc(reason)}</span>
            </div>
            <div class="rel-card-ops">
              <button type="button" class="memo-op-btn" data-rel-act="jump">定位</button>
              <button type="button" class="memo-op-btn" data-rel-act="share" title="分享卡片">
                <svg class="zen-ico" viewBox="0 0 24 24"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M16 6l-4-4-4 4M12 2v13"/></svg>
              </button>
              <button type="button" class="memo-op-btn" data-rel-act="copy">复制</button>
            </div>
          </div>
          <div class="jj-prose rel-prose${isLongRel ? ' is-folded' : ''}" style="font-size:.94em">${parsed.bodyHtml}</div>
          ${tagsHtml ? `<div class="memo-tags-foot">${tagsHtml}</div>` : ''}
        </div>
      `;
    }).join('');

    body.innerHTML = `
      <div class="rel-source-box">${esc(srcPreview)}${cleanSrc.length > 110 ? '…' : ''}</div>
      <div class="rel-list">${cardsHtml}</div>
    `;

    body.onclick = async e => {
      const nlink = e.target.closest('a.jj-note-link');
      if (nlink) {
        e.preventDefault();
        modal.hidden = true;
        jumpToNoteInStream(nlink.getAttribute('data-note-id'), { fromNoteId: targetNote.id });
        return;
      }
      const foldedEl = e.target.closest('.rel-prose.is-folded');
      if (foldedEl && !e.target.closest('a, button, [data-rel-tag]')) {
        foldedEl.classList.remove('is-folded');
        return;
      }
      const tagEl = e.target.closest('[data-rel-tag]');
      if (tagEl) {
        modal.hidden = true;
        state.nav = 'all';
        state.filterTag = tagEl.dataset.relTag;
        renderAll();
        return;
      }
      const actBtn = e.target.closest('[data-rel-act]');
      if (!actBtn) return;
      const rCard = actBtn.closest('.rel-card');
      const rNote = state.notes.find(x => x.id === rCard?.dataset.relId);
      if (!rNote) return;
      const act = actBtn.dataset.relAct;
      if (act === 'copy') {
        await navigator.clipboard.writeText(rNote.content || '');
        actBtn.textContent = '已复制';
        setTimeout(() => { actBtn.textContent = '复制'; }, 1000);
      } else if (act === 'share') {
        modal.hidden = true;
        window.JingJiShareCard?.open(rNote);
      } else if (act === 'jump') {
        modal.hidden = true;
        jumpToNoteInStream(rNote.id, { fromNoteId: targetNote.id });
      }
    };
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
    await navigator.clipboard.writeText(mdLink);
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

  function jumpToNoteInStream(nid, opts = {}) {
    if (!nid) return;
    const target = state.notes.find(x => x.id === nid);
    if (!target) {
      window.JingJiToast?.show?.('未找到该链接指向的笔记');
      return;
    }

    state.nav = target.trashed ? 'trash' : 'all';
    state.filterTag = '';
    state.searchQuery = '';
    $('globalSearchInput').value = '';
    renderSidebar();
    renderStreamHeader();

    const pool = state.notes.filter(n => target.trashed ? !!n.trashed : !n.trashed);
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
            <div class="jj-prose rel-prose${isLong ? ' is-folded' : ''}" style="font-size:.94em">${parsed.bodyHtml || '<span class="muted">（空内容）</span>'}</div>
          </div>
        `;
      }).join('');

      body.innerHTML = `${curHeader}<div class="rel-list">${listHtml}</div>`;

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
          await navigator.clipboard.writeText(snap.content || '');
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

  function getEditorSuggestions() {
    const tagCounts = new Map();
    const rootCounts = new Map();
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
    }
    for (const [root, rcnt] of rootCounts.entries()) {
      if (rcnt > (tagCounts.get(root) || 0)) tagCounts.set(root, rcnt);
    }
    const sortedTags = [...tagCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
      .map(([name, count]) => ({ name, count }));
    return { tags: sortedTags, notes: [] };
  }

  /* ══════════════════════ 字号、意境色调与水平微调 ══════════════════════ */
  function loadLocalPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(PREF_LS_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        state.prefs = { ...state.prefs, ...saved };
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
    const uiFs = Math.min(22, Math.max(13, Number(p.uiFs) || 16));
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
    state.notes = d.notes || [];
    state.cloud = d.cloud || {};
    lastKnownSyncAt = Number(state.cloud.lastSyncAt || 0);

    $('btnSyncJingduNotes').hidden = !state.canSyncJingdu;
    if (state.isStandalonePwa) $('btnExportZip').hidden = true;

    updateCloudBadge(state.cloud);
    renderAll();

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
        if (state.filterTag === root) state.filterTag = '';
        else {
          state.filterTag = root;
          if (hasSubs) state.expandedTagRoots.add(root);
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

  /* ══════════════════════ 笔记流渲染与分页 ══════════════════════ */
  function switchNav(navKey) {
    state.nav = navKey;
    if (navKey === 'review') shuffleReviewNotes();
    renderAll();
  }

  function closeMobileBrowseIfOpen() {
    if (document.documentElement.getAttribute('data-mobile-tab') === 'browse') {
      document.documentElement.setAttribute('data-mobile-tab', state.nav === 'review' ? 'review' : 'all');
      syncMobileTabHighlight();
    }
  }

  function syncMobileTabHighlight() {
    const cur = document.documentElement.getAttribute('data-mobile-tab') || 'all';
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
    renderStreamHeader();
    renderStreamList({ resetScroll: true });
  }

  function renderStreamHeader() {
    const chip = $('activeFilterChip');
    if (state.filterTag) {
      chip.hidden = false;
      $('activeFilterText').textContent = '#' + state.filterTag;
    } else if (state.nav !== 'all') {
      const navLabels = { pinned: '置顶', review: '漫步', trash: '废纸篓（保留30天）' };
      chip.hidden = false;
      $('activeFilterText').textContent = navLabels[state.nav] || '';
    } else {
      chip.hidden = true;
    }

    $('quickComposerCard').hidden = (state.nav === 'trash' || state.nav === 'review');
    $('reviewBar').hidden = state.nav !== 'review' || !!state.filterTag;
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

  function buildSingleStreamCard(n, q) {
    const card = document.createElement('article');
    card.className = 'memo-card';
    card.dataset.id = n.id;

    if (state.editingMemoId === n.id) {
      card.innerHTML = `
        <div class="memo-head"><span>修订字句</span></div>
        <div class="inline-edit-mount"></div>
      `;
      const rightActions = document.createElement('div');
      rightActions.style.cssText = 'display:flex;gap:.5em;align-items:center';
      rightActions.innerHTML = `
        <button type="button" class="btn ghost tiny" data-act="cancel-edit">取消</button>
        <button type="button" class="btn tiny" data-act="save-edit">保存</button>
      `;
      setTimeout(() => {
        inlineMemoEditor = new window.JingJiEditor({
          mount: card.querySelector('.inline-edit-mount'),
          compact: true,
          initialMarkdown: n.content || '',
          rightSlotEl: rightActions,
          onUploadImage: uploadImageFile,
          onOcrImage: ocrImageAsset,
          getSuggestions: getEditorSuggestions,
          onSubmit: async md => saveMemoInlineEdit(n.id, md),
        });
        inlineMemoEditor.focus();
      }, 0);
      rightActions.querySelector('[data-act="cancel-edit"]').onclick = () => {
        state.editingMemoId = ''; inlineMemoEditor = null; renderStreamList({ resetScroll: false });
      };
      rightActions.querySelector('[data-act="save-edit"]').onclick = async () => {
        if (inlineMemoEditor) await saveMemoInlineEdit(n.id, inlineMemoEditor.getMarkdown());
      };
      return card;
    }

    const shareSvg = '<svg class="zen-ico" viewBox="0 0 24 24"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M16 6l-4-4-4 4M12 2v13"/></svg>';
    const linkSvg = '<svg class="zen-ico" viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07L10.5 5.4"/><path d="M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 0 0 7.07 7.07L13.5 18.6"/></svg>';
    const relatedSvg = '<svg class="zen-ico" viewBox="0 0 24 24"><circle cx="9.5" cy="12" r="5.5"/><circle cx="14.5" cy="12" r="5.5"/></svg>';
    const historySvg = '<svg class="zen-ico" viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg>';
    const trashSvg = '<svg class="zen-ico" viewBox="0 0 24 24"><path d="M5 7h14M9 7V5h6v2m-7 3v8m4-8v8m4-8v8M7 7l1 13h8l1-13"/></svg>';

    const opsHtml = n.trashed
      ? `<button type="button" class="memo-op-btn" data-act="restore">恢复</button>
         <button type="button" class="memo-op-btn danger-hover" data-act="purge">抹除</button>`
      : `<button type="button" class="memo-op-btn" data-act="pin">${n.pinned ? '取消置顶' : '置顶'}</button>
         <button type="button" class="memo-op-btn" data-act="edit">编辑</button>
         <button type="button" class="memo-op-btn" data-act="copy">复制</button>
         <button type="button" class="memo-op-btn memo-more-trigger" data-act="toggle-more" title="更多操作" aria-label="更多">···</button>
         <div class="memo-more-menu" hidden>
           <button type="button" class="memo-menu-item" data-act="share-card">${shareSvg}<span>分享</span></button>
           <button type="button" class="memo-menu-item" data-act="copy-link">${linkSvg}<span>复制链接</span></button>
           <button type="button" class="memo-menu-item" data-act="related-notes">${relatedSvg}<span>相关笔记</span></button>
           <button type="button" class="memo-menu-item" data-act="history">${historySvg}<span>历史版本</span></button>
           <div class="memo-menu-sep"></div>
           <button type="button" class="memo-menu-item is-danger" data-act="trash">${trashSvg}<span>删除</span></button>
         </div>`;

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
          ? `<button type="button" class="jj-fig-ocr" data-asset="${esc(im.asset)}" title="提取图中文字">识字</button>`
          : '';
        return (
          `<div class="memo-img-cell" data-img-idx="${idx}" title="点击查看原图">` +
          `<img src="${esc(im.src)}" alt="${esc(im.alt)}" loading="lazy"${dataAsset}/>` +
          ocrBtn +
          `</div>`
        );
      }).join('');
      imgGridHtml = `<div class="memo-img-grid" data-count="${parsed.images.length}">${cells}</div>`;
    }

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
          <div class="memo-sticky-collapse" ${(heuristicLong && !q && isExpanded) ? '' : 'hidden'}>
            <button type="button" class="memo-fold-pill" data-act="toggle-fold">收起 ⌃</button>
          </div>
        </div>
      ` : ''}
      ${imgGridHtml}
      ${extraTagsHtml}
    `;

    if (!n.trashed) {
      card.querySelector('.memo-body')?.addEventListener('dblclick', () => {
        state.editingMemoId = n.id;
        renderStreamList({ resetScroll: false });
      });
    }
    return card;
  }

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
        if (!state.filterTag && state.nav === 'pinned' && !n.pinned) return false;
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
    }
    setTimeout(() => window.JingJiCloud?.hydrateVisibleImages?.(), 40);
  }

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
            await navigator.clipboard.writeText(txt);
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
      if (tagChip) {
        const tg = tagChip.dataset.tag;
        state.filterTag = state.filterTag === tg ? '' : tg;
        renderAll();
        return;
      }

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
        openRelatedModal(n);
      } else if (act === 'history') {
        openHistoryModal(n);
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
      } else if (act === 'copy') {
        await navigator.clipboard.writeText((n.title ? `${n.title}\n\n` : '') + (n.content || ''));
        actEl.textContent = '已复制';
        setTimeout(() => { actEl.textContent = '复制'; }, 1000);
      } else if (act === 'trash') {
        const ok = await askConfirm({
          title: '确认删除此条笔记？',
          desc: '删除后将移入废纸篓（30天内仍可随时恢复）。',
          okText: '确认删除',
        });
        if (!ok) return;
        const d = await api(`./api/note/${encodeURIComponent(n.id)}/trash`, { method: 'POST', body: '{}' });
        replaceNoteInState(d.note);
        card.remove();
        renderSidebar();
        renderStreamHeader();
      } else if (act === 'restore') {
        const d = await api(`./api/note/${encodeURIComponent(n.id)}/restore`, { method: 'POST', body: '{}' });
        replaceNoteInState(d.note);
        card.remove();
        renderSidebar();
        renderStreamHeader();
      } else if (act === 'purge') {
        const ok = await askConfirm({
          title: '确认彻底抹除？',
          desc: '彻底抹除后将同步从云端永久移除且无法找回。',
          okText: '彻底抹除',
        });
        if (!ok) return;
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

  function replaceNoteInState(note) {
    const idx = state.notes.findIndex(x => x.id === note.id);
    if (idx >= 0) state.notes[idx] = note;
    else state.notes.unshift(note);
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

  /* ══════════════════════ 原图灯箱画廊 ══════════════════════ */
  function renderLightboxView() {
    const lb = $('imgLightbox');
    const imgEl = $('imgLightboxTarget');
    const list = lightboxState.images;
    if (!list.length) { lb.hidden = true; return; }
    const idx = ((lightboxState.index % list.length) + list.length) % list.length;
    lightboxState.index = idx;

    imgEl.onload = () => {
      if (imgEl.naturalHeight > imgEl.naturalWidth * 2.2 && !lightboxState._manualZoom) {
        lightboxState.actualSize = true;
        syncLightboxZoomUI();
      }
    };
    imgEl.src = list[idx];
    $('lightboxCounter').textContent = list.length > 1 ? `${idx + 1} / ${list.length}` : '原图';
    $('btnLightboxPrev').hidden = list.length <= 1;
    $('btnLightboxNext').hidden = list.length <= 1;
    syncLightboxZoomUI();
    $('lightboxStage').scrollTop = 0;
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
    quickEditor = new window.JingJiEditor({
      mount: $('quickEditorMount'),
      compact: true,
      initialMarkdown: initialDraft,
      placeholder: '心有所感，随起随记…',
      rightSlotEl: submitBtnEl,
      onUploadImage: uploadImageFile,
      onOcrImage: ocrImageAsset,
      getSuggestions: getEditorSuggestions,
      onChange: md => { try { localStorage.setItem(QUICK_DRAFT_KEY, md); } catch { } },
      onSubmit: () => submitNewMemo(),
    });

    bindStreamDelegation();

    document.addEventListener('click', e => {
      if (!e.target.closest('.memo-ops')) closeAllMoreMenus();
    });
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

    submitBtnEl.onclick = () => submitNewMemo();
    $('btnBrandHome').onclick = () => {
      state.filterTag = '';
      switchNav('all');
      closeMobileBrowseIfOpen();
    };

    document.querySelectorAll('#primaryNav .sb-item').forEach(btn => {
      btn.onclick = () => {
        state.filterTag = '';
        switchNav(btn.dataset.nav);
        closeMobileBrowseIfOpen();
      };
    });

    $('btnToggleNight').onclick = () => toggleDayNight();
    $('btnMobileNightTop').onclick = () => toggleDayNight();
    if ($('btnToggleSidebar')) $('btnToggleSidebar').onclick = () => toggleSidebarCollapse();

    $('btnClearFilter').onclick = () => {
      state.filterTag = '';
      if (state.nav !== 'all') state.nav = 'all';
      renderAll();
    };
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

    $('btnOpenCloud').onclick = () => window.JingJiCloud.openModal();
    $('btnBannerPair').onclick = () => window.JingJiCloud.openModal();
    $('btnOpenTheme').onclick = () => { $('themeModal').hidden = false; };
    $('btnMobileThemeTop').onclick = () => { $('themeModal').hidden = false; };
    if ($('btnTopFontPanel')) $('btnTopFontPanel').onclick = () => { $('themeModal').hidden = false; };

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
        if (tab === 'all') { state.filterTag = ''; switchNav('all'); }
        else if (tab === 'review') { state.filterTag = ''; switchNav('review'); }
        syncMobileTabHighlight();
      };
    });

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
        savePrefs({ fs: window.innerWidth <= 860 ? 18 : 19, uiFs: window.innerWidth <= 860 ? 15.5 : 16 });
      } else if (!$('imgLightbox').hidden && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        if (lightboxState.images.length > 1) {
          lightboxState.index += (e.key === 'ArrowRight' ? 1 : -1);
          lightboxState._manualZoom = false;
          lightboxState.actualSize = false;
          renderLightboxView();
        }
      } else if (!$('confirmModal').hidden && e.key === 'Enter') {
        e.preventDefault();
        if (confirmCallback) confirmCallback(true);
      } else if (e.key === 'Escape') {
        if (confirmCallback) { confirmCallback(false); return; }
        closeAllMoreMenus();
        $('imgLightbox').hidden = true;
        $('cloudModal').hidden = true;
        $('themeModal').hidden = true;
        $('shareCardModal').hidden = true;
        $('relatedModal').hidden = true;
        $('historyModal').hidden = true;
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
    canOcr: () => state.isLocal,
  };
})();
