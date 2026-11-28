/* ══════════════ 无念 · 六主题大字疏朗艺术分享卡片工坊 (share-card.js) ══════════════
 * 视觉规范：
 * - 1080px 宽画布 + 默认 56px 大字号 + 3.2px 横向字距 + 1.98 倍舒展行距（每行约 15 个汉字，疏朗大气）
 * - 六款主题：禅心 / 素笺 / 墨黑 / 反脆弱 / 巴菲特（伯克希尔雕版复利笺）/ 红黑
 */
'use strict';

window.JingJiShareCard = (() => {
  const PALETTES = {
    zen:      { bg: '#f2efe6', fg: '#2b322c', muted: '#7a8071', accent: '#a64d3c', line: '#d4d3c5' },
    paper:    { bg: '#f5f0e6', fg: '#282722', muted: '#857f70', accent: '#a65834', line: '#d8cfc0' },
    ink:      { bg: '#1c1c1a', fg: '#ebe4ce', muted: '#a69f8b', accent: '#d9cda4', line: '#383733' },
    taleb:    { bg: '#f2f0e9', fg: '#242929', muted: '#73766e', accent: '#97876b', line: '#d6d3ca' },
    oldmoney: { bg: '#f6f0e4', fg: '#152635', muted: '#766750', accent: '#8c2624', line: '#d4c6ae' },
    persona:  { bg: '#e82332', fg: '#fff9ec', muted: '#e5ddd0', accent: '#ffdd41', line: '#635b53' },
  };

  const SERIF = '"Source Han Serif SC", "Noto Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif';
  const SANS  = '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';

  let curBlob = null;
  let curUrl = null;
  let renderSeq = 0;
  let debounceTimer = null;
  let currentDateShort = '';

  function poly(ctx, pts, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fill();
  }

  function star(ctx, x, y, r, color) {
    poly(ctx, Array.from({ length: 10 }, (_, i) => {
      const a = -Math.PI / 2 + i * Math.PI / 5;
      const sz = i % 2 ? r * 0.43 : r;
      return [x + Math.cos(a) * sz, y + Math.sin(a) * sz];
    }), color);
  }

  function drawQuoteMark(ctx, x, y, color, scale = 1.12) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    ctx.fillStyle = color;
    for (const dx of [0, 38]) {
      ctx.beginPath();
      ctx.arc(dx + 14, 38, 13.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(dx + 3, 35);
      ctx.quadraticCurveTo(dx + 4, 10, dx + 24, 0);
      ctx.lineTo(dx + 28, 7);
      ctx.quadraticCurveTo(dx + 15, 16, dx + 16, 32);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  function drawClassicalFrame(ctx, W, H, outerColor, innerColor) {
    const m1 = 30, m2 = 40, c = 16;
    ctx.save();
    ctx.strokeStyle = outerColor;
    ctx.lineWidth = 2.2;
    ctx.strokeRect(m1, m1, W - m1 * 2, H - m1 * 2);

    ctx.strokeStyle = innerColor;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(m2 + c, m2);
    ctx.lineTo(W - m2 - c, m2);
    ctx.arc(W - m2, m2, c, Math.PI, Math.PI * 0.5, true);
    ctx.lineTo(W - m2, H - m2 - c);
    ctx.arc(W - m2, H - m2, c, Math.PI * 1.5, Math.PI, true);
    ctx.lineTo(m2 + c, H - m2);
    ctx.arc(m2, H - m2, c, 0, Math.PI * 1.5, true);
    ctx.lineTo(m2, m2 + c);
    ctx.arc(m2, m2, c, Math.PI * 0.5, 0, true);
    ctx.closePath();
    ctx.stroke();

    ctx.fillStyle = innerColor;
    for (const [cx, cy] of [[m2 + 6, m2 + 6], [W - m2 - 6, m2 + 6], [m2 + 6, H - m2 - 6], [W - m2 - 6, H - m2 - 6]]) {
      ctx.beginPath();
      ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function paintBuffettEdition(ctx, W, height, pad, dateShort) {
    ctx.fillStyle = '#7d694c09';
    for (let y = 44; y < height - 44; y += 7) {
      ctx.fillRect(42, y, W - 84, 1);
    }

    drawClassicalFrame(ctx, W, height, '#1d3244', '#b49a6e');

    const headY = 98;
    ctx.fillStyle = '#1d3244';
    ctx.fillRect(pad, headY - 26, W - pad * 2, 2);
    ctx.fillStyle = '#b49a6e';
    ctx.fillRect(pad, headY - 20, W - pad * 2, 0.9);

    ctx.font = `600 19px Georgia, ${SERIF}`;
    ctx.fillStyle = '#766750';
    ctx.fillText('OMAHA  ·  VALUE & COMPOUNDING', pad, headY + 6);

    if (dateShort) {
      ctx.textAlign = 'right';
      ctx.font = `22px Georgia, ${SERIF}`;
      ctx.fillStyle = '#766750';
      ctx.fillText(dateShort, W - pad, headY + 6);
      ctx.textAlign = 'left';
    }

    ctx.fillStyle = '#cfc1a7';
    ctx.fillRect(pad, headY + 22, W - pad * 2, 1);

    drawQuoteMark(ctx, pad, headY + 48, '#8c2624', 1.02);

    ctx.save();
    ctx.translate(W - pad - 142, headY + 94);
    ctx.strokeStyle = '#b49a6e88';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(140, 0);
    ctx.stroke();

    ctx.strokeStyle = '#8c2624';
    ctx.lineWidth = 2.1;
    ctx.beginPath();
    for (let i = 0; i <= 48; i++) {
      const t = i / 48;
      const x = t * 136;
      const y = -48 * Math.expm1(2.9 * t) / Math.expm1(2.9);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    for (const [tx, r, col] of [[0.22, 2.6, '#b49a6e'], [0.52, 3.8, '#b49a6e'], [0.80, 5.2, '#8c2624'], [1.0, 7.5, '#162736']]) {
      const px = tx * 136;
      const py = -48 * Math.expm1(2.9 * tx) / Math.expm1(2.9);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function paintEditionBackdrop(ctx, theme, W, height, pad, dateShort) {
    if (theme === 'oldmoney') {
      paintBuffettEdition(ctx, W, height, pad, dateShort);
      return true;
    }
    if (theme === 'ink') {
      drawQuoteMark(ctx, pad, 88, '#d9cda4', 1.18);
      if (dateShort) {
        ctx.textAlign = 'right';
        ctx.font = `32px ${SANS}`;
        ctx.fillStyle = '#c9bf9f';
        ctx.fillText(dateShort, W - pad, 134);
        ctx.textAlign = 'left';
      }
      return true;
    }
    if (theme === 'paper') {
      drawQuoteMark(ctx, pad, 88, '#a65834', 1.14);
      if (dateShort) {
        ctx.textAlign = 'right';
        ctx.font = `29px ${SANS}`;
        ctx.fillStyle = '#8d8677';
        ctx.fillText(dateShort, W - pad, 132);
        ctx.textAlign = 'left';
      }
      return true;
    }
    if (theme === 'persona') {
      poly(ctx, [[0,0],[W,0],[W,28],[0,88]], '#161616');
      poly(ctx, [[50,214],[W-46,186],[W-54,height-52],[36,height-26]], '#151515');
      poly(ctx, [[80,74],[268,64],[252,144],[66,160]], '#fff9ec');
      ctx.save(); ctx.translate(106,132); ctx.rotate(-0.04);
      ctx.fillStyle = '#161616'; ctx.font = 'bold 92px Georgia, serif'; ctx.fillText('“', 0, 24); ctx.restore();
      star(ctx, 896, 122, 64, '#fff9ec'); star(ctx, 896, 122, 39, '#151515');
      star(ctx, 972, 190, 21, '#ffdd41');
      poly(ctx, [[14,290],[38,266],[35,420],[10,445]], '#fff9ec');
      ctx.fillStyle = '#ffdd41'; ctx.fillRect(W - 30, height - 198, 9, 102);
      return true;
    }
    if (theme === 'taleb') {
      ctx.save(); ctx.translate(pad + 2, 74);
      ctx.scale(0.88, 0.88);
      poly(ctx, [[0,31],[54,0],[108,31],[54,62]], '#faf9f5');
      poly(ctx, [[0,31],[54,62],[54,126],[0,95]], '#e5e3db');
      poly(ctx, [[54,62],[108,31],[108,95],[54,126]], '#202627');
      ctx.fillStyle = '#777970';
      for (const [x, y] of [[39,23],[69,40]]) {
        ctx.beginPath(); ctx.ellipse(x, y, 3.1, 1.8, 0, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = '#646962';
      for (const [x, y] of [[13,48],[41,64],[27,79],[13,94],[41,110]]) {
        ctx.beginPath(); ctx.ellipse(x, y, 2.7, 3.3, -0.35, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
      if (dateShort) {
        ctx.textAlign = 'right';
        ctx.font = `28px ${SANS}`;
        ctx.fillStyle = '#7c7e75';
        ctx.fillText(dateShort, W - pad, 132);
        ctx.textAlign = 'left';
      }
      return true;
    }
    if (theme === 'zen') {
      ctx.fillStyle = '#55583a08';
      for (let i = 0; i < Math.ceil(height * 1.2); i++) {
        const x = (i * 137.508) % W, y = (i * 73.137) % height;
        ctx.fillRect(x, y, 1 + (i % 4), 0.65);
      }
      ctx.save(); ctx.translate(W - pad - 54, 130);
      for (let ring = 0; ring < 6; ring++) {
        ctx.beginPath();
        for (let j = 0; j <= 95; j++) {
          const angle = 0.30 + (j / 95) * Math.PI * 1.78;
          const r = 46 + Math.sin(angle * 3) * 2.1 + Math.cos(angle * 7) * 1.2 + ring * 0.85;
          const x = Math.cos(angle) * r, y = Math.sin(angle) * r * 0.95;
          if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = ring % 2 ? '#3841363c' : '#38413666';
        ctx.lineWidth = 2.2; ctx.stroke();
      }
      ctx.restore();
      if (dateShort) {
        ctx.font = `28px ${SANS}`;
        ctx.fillStyle = '#858a7b';
        ctx.fillText(dateShort, pad, 136);
      }
      return true;
    }
    return false;
  }

  function setCanvasTracking(ctx, px) {
    try {
      ctx.letterSpacing = `${px}px`;
    } catch { }
  }

  function wrapLines(ctx, text, maxWidth) {
    const seg = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
    const out = [];
    for (const para of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
      if (!para.trim()) { out.push(''); continue; }
      const chars = seg ? [...seg.segment(para)].map(x => x.segment) : Array.from(para);
      while (chars.length) {
        let end = 0, line = '';
        while (end < chars.length && ctx.measureText(line + chars[end]).width <= maxWidth) line += chars[end++];
        end = Math.max(1, end);
        if (end < chars.length) {
          if (/[a-zA-Z0-9]/.test(chars[end]) && /[a-zA-Z0-9]/.test(chars[end - 1])) {
            let w = end;
            while (w > 0 && /[a-zA-Z0-9''\-]/.test(chars[w - 1])) w--;
            if (w > end * 0.55) end = w;
          }
          while (end > 1 && /[（《「『【“‘(\[]/.test(chars[end - 1])) end--;
          if (/^[，。！？；：、）》」』】”’!?;:,.\)\]]$/.test(chars[end]) && end > 1) end--;
        }
        out.push(chars.splice(0, end).join('').trimEnd());
        while (chars[0] === ' ') chars.shift();
      }
    }
    return out;
  }

  function cleanMdForCard(raw) {
    return String(raw || '')
      .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
      .replace(/\[([^\]]+)\]\([^)\n]+\)/g, (_, lbl) => lbl.replace(/^↗\s*/, ''))
      .replace(/^(?:\s*#[^\s#，。；：！？、“"']+\s*)+/g, '')
      .replace(/(?:\s+#[^\s#，。；：！？、“"']+)+\s*$/g, '')
      .replace(/^\s*#{1,4}\s+/gm, '')
      .replace(/^\s*[-*+]\s+\[([ xX])\]\s+/gm, (_, c) => (c.toLowerCase() === 'x' ? '☑ ' : '☐ '))
      .replace(/^\s*[-*+]\s+/gm, '• ')
      .replace(/^\s*>\s?/gm, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/==([^=]+)==/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b || a)
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function drawCardCanvas(opts) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const W = 1080;
    const pad = opts.theme === 'persona' ? 98 : (opts.theme === 'oldmoney' ? 94 : 86);
    const width = W - pad * 2;
    const baseSz = Number(opts.size || 56);
    const pal = PALETTES[opts.theme] || PALETTES.zen;

    const useSansBody = ['ink', 'paper', 'persona'].includes(opts.theme);
    const bodyWeight = opts.theme === 'persona' ? '600 ' : '400 ';
    const bodyFamily = useSansBody ? SANS : SERIF;

    setCanvasTracking(ctx, 1);
    ctx.font = `32px ${SANS}`;
    const noteLines = opts.thought ? wrapLines(ctx, opts.thought, width - 34) : [];

    ctx.font = `36px ${SERIF}`;
    const titleLines = opts.title ? wrapLines(ctx, opts.title, width) : [];

    ctx.font = `25px ${SANS}`;
    const metaLines = opts.meta ? wrapLines(ctx, opts.meta, width) : [];

    const sigLines = opts.signature ? wrapLines(ctx, opts.signature, width - 220) : [];

    const noteH = noteLines.length ? noteLines.length * 56 + 68 : 0;
    const hasSource = titleLines.length > 0 || metaLines.length > 0;
    const sourceH = (titleLines.length ? titleLines.length * 56 : 0) + (metaLines.length ? metaLines.length * 40 : 0) + (hasSource ? 58 : 12);
    const bottomH = Math.max(134, sigLines.length * 34 + 92) + (opts.theme === 'taleb' ? 140 : 0) + (opts.theme === 'oldmoney' ? 24 : 0);
    const topSpace = opts.theme === 'oldmoney' ? 302 : (opts.theme === 'persona' ? 290 : 262);
    const minH = opts.format === 'portrait' ? 1440 : opts.format === 'square' ? 1080 : 0;

    let fontSz = baseSz;
    let trackingPx = 3.2;
    let bodyFont = `${bodyWeight}${fontSz}px ${bodyFamily}`;
    let leading = Math.round(fontSz * 1.98);
    let bodyLines = [];
    let height = 0;

    const candidateSizes = [...new Set([baseSz, 50, 44, 38, 32, 26].filter(s => s <= baseSz))];
    for (const sz of candidateSizes) {
      fontSz = sz;
      trackingPx = Number((sz * 0.058).toFixed(1)); // ~3.2px @ 56px：字与字横向疏朗透气
      bodyFont = `${bodyWeight}${fontSz}px ${bodyFamily}`;
      leading = Math.round(fontSz * 1.98);          // 1.98 倍大行距：行与行呼吸感充沛
      ctx.font = bodyFont;
      setCanvasTracking(ctx, trackingPx);
      bodyLines = wrapLines(ctx, opts.text, width);
      height = Math.ceil(Math.max(minH, topSpace + bodyLines.length * leading + noteH + sourceH + bottomH));
      if (height <= 14200) break;
    }
    if (height > 15600) {
      const maxLines = Math.max(18, Math.floor((14600 - topSpace - noteH - sourceH - bottomH) / leading));
      bodyLines = bodyLines.slice(0, maxLines);
      bodyLines.push('……');
      height = Math.ceil(Math.max(minH, topSpace + bodyLines.length * leading + noteH + sourceH + bottomH));
    }
    const bodyH = bodyLines.length * leading;

    canvas.width = W;
    canvas.height = height;
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, W, height);

    setCanvasTracking(ctx, 0.5);
    paintEditionBackdrop(ctx, opts.theme, W, height, pad, opts.dateShort || '');

    const extra = Math.max(0, height - (topSpace + bodyH + noteH + sourceH + bottomH));
    let y = topSpace + extra * 0.35;
    ctx.fillStyle = pal.fg;
    ctx.font = bodyFont;
    setCanvasTracking(ctx, trackingPx);
    for (const ln of bodyLines) {
      if (ln) {
        ctx.fillText(ln, pad, y);
        y += leading;
      } else {
        y += Math.round(leading * 0.58);
      }
    }

    setCanvasTracking(ctx, 1);
    if (noteLines.length) {
      y += 20;
      ctx.fillStyle = pal.accent;
      ctx.fillRect(pad, y - 28, 3, noteLines.length * 56);
      ctx.font = `32px ${SANS}`;
      ctx.fillStyle = pal.muted;
      for (const ln of noteLines) {
        ctx.fillText(ln, pad + 32, y);
        y += 56;
      }
    }

    y = height - bottomH - sourceH + 40;
    if (hasSource) {
      ctx.fillStyle = pal.accent;
      ctx.fillRect(pad, y - 42, 52, 2.4);
    }
    if (titleLines.length) {
      ctx.font = `36px ${SERIF}`;
      ctx.fillStyle = pal.fg;
      for (const ln of titleLines) {
        ctx.fillText(ln, pad, y);
        y += 56;
      }
    }
    if (metaLines.length) {
      ctx.font = `25px ${SANS}`;
      ctx.fillStyle = pal.muted;
      for (const ln of metaLines) {
        ctx.fillText(ln, pad, y);
        y += 40;
      }
    }

    setCanvasTracking(ctx, 0);
    const ruleY = height - bottomH + 22;
    ctx.fillStyle = pal.line;
    ctx.fillRect(pad, ruleY, width, 1);

    if (opts.theme === 'zen') {
      ctx.strokeStyle = '#929986'; ctx.lineWidth = 1.5; ctx.beginPath();
      ctx.moveTo(W - pad - 15, ruleY - 5); ctx.lineTo(W - pad, ruleY); ctx.lineTo(W - pad - 15, ruleY + 5);
      for (let i = 0; i < 3; i++) { ctx.moveTo(pad + 10 + i * 9, ruleY); ctx.lineTo(pad + i * 9, ruleY - 8); }
      ctx.stroke();
      ctx.strokeStyle = '#a64d3c'; ctx.lineWidth = 1.5; ctx.strokeRect(pad, ruleY + 22, 36, 36);
      ctx.fillStyle = '#a64d3c'; ctx.font = `24px ${SERIF}`; ctx.fillText('无', pad + 6, ruleY + 49);
    } else if (opts.theme === 'oldmoney') {
      ctx.strokeStyle = '#8c2624'; ctx.lineWidth = 1.5; ctx.strokeRect(pad, ruleY + 20, 66, 34);
      ctx.fillStyle = '#8c2624'; ctx.font = `22px ${SERIF}`; ctx.fillText('复利', pad + 10, ruleY + 45);
      ctx.fillStyle = pal.muted; ctx.font = `21px ${SERIF}`; ctx.fillText('长期主义 · 守正出奇', pad + 82, ruleY + 45);
    } else {
      ctx.fillStyle = pal.muted;
      ctx.font = `23px ${SANS}`;
      ctx.fillText('无 念', pad, ruleY + 50);
    }

    ctx.fillStyle = pal.muted;
    ctx.font = `24px ${SANS}`;
    ctx.textAlign = 'right';
    sigLines.forEach((ln, i) => ctx.fillText(ln, W - pad, ruleY + 50 + i * 34));
    ctx.textAlign = 'left';

    if (opts.theme === 'taleb') {
      ctx.save(); ctx.translate(W - pad - 238, height - 62);
      let seed = 731;
      const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed + 0.5) / 4294967296; };
      const paths = []; let extent = 1;
      for (let p = 0; p < 8; p++) {
        let v = 0; const pts = [0];
        for (let step = 1; step <= 48; step++) {
          v += Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random()) + 0.06;
          pts.push(v); extent = Math.max(extent, Math.abs(v));
        }
        paths.push(pts);
      }
      ctx.strokeStyle = '#858b8038'; ctx.lineWidth = 0.9;
      for (const [p, pts] of paths.entries()) {
        ctx.beginPath();
        pts.forEach((v, i) => {
          const t = i / 48, x = t * 238, y = -(p < 4 ? 1 : -1) * ((Math.abs(v) / extent) * 26 + 18 * t);
          if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        });
        ctx.stroke();
      }
      const winH = Math.max(...paths.slice(0, 4).map(pts => (Math.abs(pts[48]) / extent) * 26 + 18)) + 5;
      ctx.strokeStyle = '#97876b'; ctx.lineWidth = 1.5; ctx.beginPath();
      for (let i = 0; i <= 96; i++) {
        const t = i / 96, x = t * 238, y = -winH * Math.expm1(6 * t) / Math.expm1(6);
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.stroke();
      ctx.fillStyle = '#97876b'; ctx.beginPath(); ctx.arc(238, -winH, 2.4, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    return canvas;
  }

  function open(noteOrData) {
    const modal = document.getElementById('shareCardModal');
    if (!modal) return;
    modal.hidden = false;

    const editBox = document.getElementById('scEditCollapse');
    const toggleBtn = document.getElementById('btnScToggleEdit');
    if (editBox) editBox.hidden = true;
    if (toggleBtn) toggleBtn.textContent = '微调文字 ▴';

    let cleanBody = cleanMdForCard(noteOrData.text || noteOrData.content || '');
    let autoTitle = noteOrData.title || '';
    const bookCiteMatch = cleanBody.match(/\n*——(《[^》\n]+》)\s*$/);
    if (bookCiteMatch) {
      if (!autoTitle) autoTitle = bookCiteMatch[1];
      cleanBody = cleanBody.slice(0, bookCiteMatch.index).trim();
    }
    const textEl = document.getElementById('scTextInp');
    const titleEl = document.getElementById('scTitleInp');
    const metaEl = document.getElementById('scMetaInp');
    const sigEl = document.getElementById('scSigInp');

    if (textEl) textEl.value = cleanBody;
    if (titleEl) titleEl.value = autoTitle;
    const dt = new Date(Number(noteOrData.ct || noteOrData.mt || Date.now()));
    currentDateShort = `${dt.getFullYear()}/${String(dt.getMonth() + 1).padStart(2, '0')}/${String(dt.getDate()).padStart(2, '0')}`;
    const tagStr = (noteOrData.tags || []).slice(0, 3).map(t => '#' + t).join('  ');
    if (metaEl) metaEl.value = tagStr;

    const savedSig = localStorage.getItem('jingji.share.sig') || '';
    if (sigEl) sigEl.value = savedSig;

    const stage = document.getElementById('scStudioStage');
    if (stage) stage.scrollTop = 0;

    queueRender();
  }

  function queueRender() {
    clearTimeout(debounceTimer);
    renderSeq++;
    const statusEl = document.getElementById('scStatusMsg');
    if (statusEl) statusEl.textContent = '正在渲染…';
    debounceTimer = setTimeout(doRender, 60);
  }

  async function doRender() {
    const seq = renderSeq;
    const statusEl = document.getElementById('scStatusMsg');
    const prevImg = document.getElementById('scPreviewImg');
    try {
      const text = (document.getElementById('scTextInp')?.value || '').trim();
      if (!text) throw new Error('请输入卡片正文内容');
      const sig = (document.getElementById('scSigInp')?.value || '').trim();
      try { localStorage.setItem('jingji.share.sig', sig); } catch { }

      const activeThemeBtn = document.querySelector('#scThemeList .sc-theme-btn.is-active');
      const theme = activeThemeBtn ? activeThemeBtn.dataset.theme : 'zen';
      const size = Number(document.getElementById('scSizeSel')?.value || 56);

      await document.fonts?.ready;
      if (seq !== renderSeq) return;

      const canvas = drawCardCanvas({
        theme, format: 'auto', size, text,
        dateShort: currentDateShort,
        title: (document.getElementById('scTitleInp')?.value || '').trim(),
        thought: '',
        meta: (document.getElementById('scMetaInp')?.value || '').trim(),
        signature: sig,
      });

      const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
      if (seq !== renderSeq || !blob) return;
      if (curUrl) URL.revokeObjectURL(curUrl);
      curBlob = blob;
      curUrl = URL.createObjectURL(blob);

      prevImg.src = curUrl;
      prevImg.hidden = false;
      const dl = document.getElementById('btnScDownload');
      if (dl) {
        dl.href = curUrl;
        dl.download = `无念卡片-${Date.now().toString().slice(-6)}.png`;
      }
      if (statusEl) statusEl.textContent = '';
    } catch (e) {
      prevImg.hidden = true;
      if (statusEl) statusEl.textContent = e.message || '生成失败';
    }
  }

  function bindEventsOnce() {
    const modal = document.getElementById('shareCardModal');
    if (!modal || modal.dataset.bound === '1') return;
    modal.dataset.bound = '1';

    document.querySelectorAll('#scThemeList .sc-theme-btn').forEach(btn => {
      btn.onclick = () => {
        document.querySelectorAll('#scThemeList .sc-theme-btn').forEach(b => b.classList.toggle('is-active', b === btn));
        queueRender();
      };
    });

    const toggleBtn = document.getElementById('btnScToggleEdit');
    const editBox = document.getElementById('scEditCollapse');
    if (toggleBtn && editBox) {
      toggleBtn.onclick = () => {
        editBox.hidden = !editBox.hidden;
        toggleBtn.textContent = editBox.hidden ? '微调文字 ▴' : '收起微调 ▾';
      };
    }

    for (const id of ['scTextInp', 'scTitleInp', 'scMetaInp', 'scSigInp', 'scSizeSel']) {
      document.getElementById(id)?.addEventListener('input', queueRender);
      document.getElementById(id)?.addEventListener('change', queueRender);
    }

    const copyBtn = document.getElementById('btnScCopy');
    if (copyBtn) {
      copyBtn.onclick = async () => {
        if (!curBlob) return;
        try {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': curBlob })]);
          document.getElementById('scStatusMsg').textContent = '✓ 高清卡片已复制，可直接粘贴发送！';
        } catch {
          document.getElementById('scStatusMsg').textContent = '手机端可直接长按上方卡片图片保存，或点击右侧保存';
        }
      };
    }

    const shareBtn = document.getElementById('btnScSysShare');
    if (shareBtn) {
      try {
        const probeFile = new File([new Uint8Array([1])], 'a.png', { type: 'image/png' });
        const isMobileViewport = window.matchMedia?.('(max-width: 860px)').matches;
        if (navigator.canShare && navigator.canShare({ files: [probeFile] }) && isMobileViewport) {
          shareBtn.hidden = false;
          if (copyBtn) copyBtn.hidden = true;
          shareBtn.onclick = async () => {
            if (!curBlob) return;
            const file = new File([curBlob], '无念分享卡片.png', { type: 'image/png' });
            try { await navigator.share({ files: [file], title: '无念分享卡片' }); } catch { }
          };
        }
      } catch { }
    }

    // 点击暗色舞台空白处亦可快速关闭预览
    const stage = document.getElementById('scStudioStage');
    if (stage) {
      stage.addEventListener('click', e => {
        if (e.target === stage) modal.hidden = true;
      });
    }
  }

  document.addEventListener('DOMContentLoaded', bindEventsOnce);
  setTimeout(bindEventsOnce, 0);

  return { open, render: queueRender };
})();
