/* ══════════════ 无念 · 六主题大字艺术分享卡片工坊 (share-card.js) ══════════════
 * 视觉规范：
 * - 默认采用 1080px 宽画布 + 45px 舒朗大字号（每行约 20 个汉字，对齐段永平经典语录卡阅读比例）
 * - 六款主题：
 *   1. 禅心 (zen)      — 宣纸微纹 · 水墨圆相与朱砂闲章
 *   2. 素笺 (paper)    — 暖白棉纸 · 经典双引号书摘
 *   3. 墨黑 (ink)      — 暖炭黑底 · 香槟金双引号与右上日期（经典大字语录风）
 *   4. 反脆弱 (taleb)  — 刻纹双色立方与非线性复利尾迹
 *   5. 巴菲特 (oldmoney)— 伯克希尔致股东信古典双线雕版笺 · 滚雪球复利弧线与勃艮第红印
 *   6. 红黑 (persona)  — 高对比先锋几何斜切海报
 */
'use strict';

window.JingJiShareCard = (() => {
  const PALETTES = {
    zen:      { bg: '#f2efe6', fg: '#2d342e', muted: '#7a8071', accent: '#a64d3c', line: '#d4d3c5' },
    paper:    { bg: '#f5f0e6', fg: '#2b2a25', muted: '#857f70', accent: '#a65834', line: '#d8cfc0' },
    ink:      { bg: '#1d1d1b', fg: '#e6dfc8', muted: '#a39c88', accent: '#d8cca3', line: '#383733' },
    taleb:    { bg: '#f2f0e9', fg: '#262b2b', muted: '#73766e', accent: '#97876b', line: '#d6d3ca' },
    oldmoney: { bg: '#f6f0e4', fg: '#162736', muted: '#766750', accent: '#8c2624', line: '#d4c6ae' },
    persona:  { bg: '#e82332', fg: '#fff9ec', muted: '#e5ddd0', accent: '#ffdd41', line: '#635b53' },
  };

  const SERIF = '"Source Han Serif SC", "Noto Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif';
  const SANS  = '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';

  let curBlob = null;
  let curUrl = null;
  let renderSeq = 0;
  let debounceTimer = null;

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

  function drawQuoteMark(ctx, x, y, color, scale = 1) {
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
    const m1 = 32, m2 = 42, c = 16;
    ctx.save();
    ctx.strokeStyle = outerColor;
    ctx.lineWidth = 2.2;
    ctx.strokeRect(m1, m1, W - m1 * 2, H - m1 * 2);

    ctx.strokeStyle = innerColor;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    // 经典雕版证券内凹圆角框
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

    // 四角细微菱星缀饰
    ctx.fillStyle = innerColor;
    for (const [cx, cy] of [[m2 + 6, m2 + 6], [W - m2 - 6, m2 + 6], [m2 + 6, H - m2 - 6], [W - m2 - 6, H - m2 - 6]]) {
      ctx.beginPath();
      ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function paintBuffettEdition(ctx, W, height, pad, dateShort) {
    // 1. 细腻古典棉纸横纹肌理
    ctx.fillStyle = '#7d694c09';
    for (let y = 46; y < height - 46; y += 7) {
      ctx.fillRect(44, y, W - 88, 1);
    }

    // 2. 伯克希尔雕版双线外框（牛津深蓝 + 古铜金内线）
    drawClassicalFrame(ctx, W, height, '#1d3244', '#b49a6e');

    // 3. 顶部致股东信经典刊头栏 (Masthead)
    const headY = 98;
    ctx.fillStyle = '#1d3244';
    ctx.fillRect(pad, headY - 26, W - pad * 2, 2);
    ctx.fillStyle = '#b49a6e';
    ctx.fillRect(pad, headY - 20, W - pad * 2, 0.9);

    ctx.font = `600 18px Georgia, ${SERIF}`;
    ctx.fillStyle = '#766750';
    ctx.fillText('OMAHA  ·  VALUE & COMPOUNDING', pad, headY + 6);

    if (dateShort) {
      ctx.textAlign = 'right';
      ctx.font = `20px Georgia, ${SERIF}`;
      ctx.fillStyle = '#766750';
      ctx.fillText(dateShort, W - pad, headY + 6);
      ctx.textAlign = 'left';
    }

    ctx.fillStyle = '#cfc1a7';
    ctx.fillRect(pad, headY + 22, W - pad * 2, 1);

    // 4. 左上勃艮第红古典双引号 + 右上「滚雪球复利弧」微章
    drawQuoteMark(ctx, pad, headY + 48, '#8c2624', 0.96);

    // 右上极简几何复利雪球弧（长坡厚雪意象，优雅克制）
    ctx.save();
    ctx.translate(W - pad - 138, headY + 92);
    ctx.strokeStyle = '#b49a6e88';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(136, 0);
    ctx.stroke();

    ctx.strokeStyle = '#8c2624';
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    for (let i = 0; i <= 48; i++) {
      const t = i / 48;
      const x = t * 132;
      const y = -46 * Math.expm1(2.9 * t) / Math.expm1(2.9);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    for (const [tx, r, col] of [[0.22, 2.5, '#b49a6e'], [0.52, 3.6, '#b49a6e'], [0.80, 5.0, '#8c2624'], [1.0, 7.2, '#162736']]) {
      const px = tx * 132;
      const py = -46 * Math.expm1(2.9 * tx) / Math.expm1(2.9);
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
      // 致敬用户上传的经典大字黑金语录卡：左上香槟圆润双引号 + 右上清爽斜杠日期
      drawQuoteMark(ctx, pad, 86, '#d8cca3', 1.08);
      if (dateShort) {
        ctx.textAlign = 'right';
        ctx.font = `29px ${SANS}`;
        ctx.fillStyle = '#c8be9e';
        ctx.fillText(dateShort, W - pad, 128);
        ctx.textAlign = 'left';
      }
      return true;
    }
    if (theme === 'paper') {
      drawQuoteMark(ctx, pad, 86, '#a65834', 1.04);
      if (dateShort) {
        ctx.textAlign = 'right';
        ctx.font = `26px ${SANS}`;
        ctx.fillStyle = '#8d8677';
        ctx.fillText(dateShort, W - pad, 126);
        ctx.textAlign = 'left';
      }
      return true;
    }
    if (theme === 'persona') {
      poly(ctx, [[0,0],[W,0],[W,28],[0,88]], '#161616');
      poly(ctx, [[54,212],[W-48,184],[W-58,height-52],[38,height-26]], '#151515');
      poly(ctx, [[82,74],[268,64],[252,144],[68,160]], '#fff9ec');
      ctx.save(); ctx.translate(106,132); ctx.rotate(-0.04);
      ctx.fillStyle = '#161616'; ctx.font = 'bold 90px Georgia, serif'; ctx.fillText('“', 0, 24); ctx.restore();
      star(ctx, 896, 122, 64, '#fff9ec'); star(ctx, 896, 122, 39, '#151515');
      star(ctx, 972, 190, 21, '#ffdd41');
      poly(ctx, [[14,290],[38,266],[35,420],[10,445]], '#fff9ec');
      ctx.fillStyle = '#ffdd41'; ctx.fillRect(W - 30, height - 198, 9, 102);
      return true;
    }
    if (theme === 'taleb') {
      ctx.save(); ctx.translate(pad + 2, 74);
      ctx.scale(0.86, 0.86);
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
        ctx.font = `25px ${SANS}`;
        ctx.fillStyle = '#7c7e75';
        ctx.fillText(dateShort, W - pad, 128);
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
      // 右上空灵水墨圆相（收敛尺寸与位置，绝不遮挡大字号正文）
      ctx.save(); ctx.translate(W - pad - 54, 128);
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
        ctx.font = `25px ${SANS}`;
        ctx.fillStyle = '#858a7b';
        ctx.fillText(dateShort, pad, 132);
      }
      return true;
    }
    return false;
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
    const pad = opts.theme === 'persona' ? 104 : (opts.theme === 'oldmoney' ? 98 : 92);
    const width = W - pad * 2;
    const baseSz = Number(opts.size || 45);
    const pal = PALETTES[opts.theme] || PALETTES.zen;

    // 墨黑、素笺、红黑采用清朗无衬线黑体（与参考语录图一致）；禅心、巴菲特、反脆弱采用雅致衬线宋刻体
    const useSansBody = ['ink', 'paper', 'persona'].includes(opts.theme);
    const bodyWeight = opts.theme === 'persona' ? '600 ' : '400 ';
    const bodyFamily = useSansBody ? SANS : SERIF;

    ctx.font = `30px ${SANS}`;
    const noteLines = opts.thought ? wrapLines(ctx, opts.thought, width - 34) : [];

    ctx.font = `32px ${SERIF}`;
    const titleLines = opts.title ? wrapLines(ctx, opts.title, width) : [];

    ctx.font = `23px ${SANS}`;
    const metaLines = opts.meta ? wrapLines(ctx, opts.meta, width) : [];

    const sigLines = opts.signature ? wrapLines(ctx, opts.signature, width - 220) : [];

    const noteH = noteLines.length ? noteLines.length * 50 + 66 : 0;
    const hasSource = titleLines.length > 0 || metaLines.length > 0;
    const sourceH = (titleLines.length ? titleLines.length * 50 : 0) + (metaLines.length ? metaLines.length * 36 : 0) + (hasSource ? 48 : 8);
    const bottomH = Math.max(128, sigLines.length * 32 + 88) + (opts.theme === 'taleb' ? 140 : 0) + (opts.theme === 'oldmoney' ? 22 : 0);
    const topSpace = opts.theme === 'oldmoney' ? 286 : (opts.theme === 'persona' ? 276 : 244);
    const minH = opts.format === 'portrait' ? 1440 : opts.format === 'square' ? 1080 : 0;

    let fontSz = baseSz;
    let bodyFont = `${bodyWeight}${fontSz}px ${bodyFamily}`;
    let leading = Math.round(fontSz * 1.72);
    let bodyLines = [];
    let height = 0;

    const candidateSizes = [...new Set([baseSz, 40, 35, 30, 25].filter(s => s <= baseSz))];
    for (const sz of candidateSizes) {
      fontSz = sz;
      bodyFont = `${bodyWeight}${fontSz}px ${bodyFamily}`;
      leading = Math.round(fontSz * 1.72);
      ctx.font = bodyFont;
      bodyLines = wrapLines(ctx, opts.text, width);
      height = Math.ceil(Math.max(minH, topSpace + bodyLines.length * leading + noteH + sourceH + bottomH));
      if (height <= 13800) break;
    }
    if (height > 15500) {
      const maxLines = Math.max(20, Math.floor((14500 - topSpace - noteH - sourceH - bottomH) / leading));
      bodyLines = bodyLines.slice(0, maxLines);
      bodyLines.push('……');
      height = Math.ceil(Math.max(minH, topSpace + bodyLines.length * leading + noteH + sourceH + bottomH));
    }
    const bodyH = bodyLines.length * leading;

    canvas.width = W;
    canvas.height = height;
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, W, height);

    paintEditionBackdrop(ctx, opts.theme, W, height, pad, opts.dateShort || '');

    const extra = Math.max(0, height - (topSpace + bodyH + noteH + sourceH + bottomH));
    let y = topSpace + extra * 0.35;
    ctx.fillStyle = pal.fg;
    ctx.font = bodyFont;
    for (const ln of bodyLines) {
      if (ln) ctx.fillText(ln, pad, y);
      y += leading;
    }

    if (noteLines.length) {
      y += 20;
      ctx.fillStyle = pal.accent;
      ctx.fillRect(pad, y - 26, 3, noteLines.length * 50);
      ctx.font = `30px ${SANS}`;
      ctx.fillStyle = pal.muted;
      for (const ln of noteLines) {
        ctx.fillText(ln, pad + 32, y);
        y += 50;
      }
    }

    y = height - bottomH - sourceH + 34;
    if (hasSource) {
      ctx.fillStyle = pal.accent;
      ctx.fillRect(pad, y - 38, 48, 2.2);
    }
    if (titleLines.length) {
      ctx.font = `32px ${SERIF}`;
      ctx.fillStyle = pal.fg;
      for (const ln of titleLines) {
        ctx.fillText(ln, pad, y);
        y += 50;
      }
    }
    if (metaLines.length) {
      ctx.font = `23px ${SANS}`;
      ctx.fillStyle = pal.muted;
      for (const ln of metaLines) {
        ctx.fillText(ln, pad, y);
        y += 36;
      }
    }

    const ruleY = height - bottomH + 22;
    ctx.fillStyle = pal.line;
    ctx.fillRect(pad, ruleY, width, 1);

    if (opts.theme === 'zen') {
      ctx.strokeStyle = '#929986'; ctx.lineWidth = 1.5; ctx.beginPath();
      ctx.moveTo(W - pad - 15, ruleY - 5); ctx.lineTo(W - pad, ruleY); ctx.lineTo(W - pad - 15, ruleY + 5);
      for (let i = 0; i < 3; i++) { ctx.moveTo(pad + 10 + i * 9, ruleY); ctx.lineTo(pad + i * 9, ruleY - 8); }
      ctx.stroke();
      ctx.strokeStyle = '#a64d3c'; ctx.lineWidth = 1.5; ctx.strokeRect(pad, ruleY + 22, 34, 34);
      ctx.fillStyle = '#a64d3c'; ctx.font = `23px ${SERIF}`; ctx.fillText('无', pad + 5, ruleY + 48);
    } else if (opts.theme === 'oldmoney') {
      ctx.strokeStyle = '#8c2624'; ctx.lineWidth = 1.5; ctx.strokeRect(pad, ruleY + 20, 62, 32);
      ctx.fillStyle = '#8c2624'; ctx.font = `21px ${SERIF}`; ctx.fillText('复利', pad + 9, ruleY + 44);
      ctx.fillStyle = pal.muted; ctx.font = `20px ${SERIF}`; ctx.fillText('长期主义 · 守正出奇', pad + 76, ruleY + 44);
    } else {
      ctx.fillStyle = pal.muted;
      ctx.font = `21px ${SANS}`;
      ctx.fillText('无 念', pad, ruleY + 48);
    }

    ctx.fillStyle = pal.muted;
    ctx.font = `22px ${SANS}`;
    ctx.textAlign = 'right';
    sigLines.forEach((ln, i) => ctx.fillText(ln, W - pad, ruleY + 48 + i * 32));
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

  let currentDateShort = '';

  function open(noteOrData) {
    const modal = document.getElementById('shareCardModal');
    if (!modal) return;
    modal.hidden = false;

    const editBox = document.getElementById('scEditCollapse');
    const toggleBtn = document.getElementById('btnScToggleEdit');
    if (editBox) editBox.hidden = true;
    if (toggleBtn) toggleBtn.textContent = '微调文字与署名 ▾';

    let cleanBody = cleanMdForCard(noteOrData.text || noteOrData.content || '');
    let autoTitle = noteOrData.title || '';
    const bookCiteMatch = cleanBody.match(/\n*——(《[^》\n]+》)\s*$/);
    if (bookCiteMatch) {
      if (!autoTitle) autoTitle = bookCiteMatch[1];
      cleanBody = cleanBody.slice(0, bookCiteMatch.index).trim();
    }
    const textEl = document.getElementById('scTextInp');
    const titleEl = document.getElementById('scTitleInp');
    const thoughtEl = document.getElementById('scThoughtInp');
    const metaEl = document.getElementById('scMetaInp');
    const sigEl = document.getElementById('scSigInp');

    if (textEl) textEl.value = cleanBody;
    if (titleEl) titleEl.value = autoTitle;
    if (thoughtEl) thoughtEl.value = '';
    const dt = new Date(Number(noteOrData.ct || noteOrData.mt || Date.now()));
    currentDateShort = `${dt.getFullYear()}/${String(dt.getMonth() + 1).padStart(2, '0')}/${String(dt.getDate()).padStart(2, '0')}`;
    const tagStr = (noteOrData.tags || []).slice(0, 3).map(t => '#' + t).join('  ');
    if (metaEl) metaEl.value = tagStr;

    const savedSig = localStorage.getItem('jingji.share.sig') || '';
    if (sigEl) sigEl.value = savedSig;

    queueRender();
  }

  function queueRender() {
    clearTimeout(debounceTimer);
    renderSeq++;
    const statusEl = document.getElementById('scStatusMsg');
    if (statusEl) statusEl.textContent = '正在生成…';
    debounceTimer = setTimeout(doRender, 70);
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
      const format = document.getElementById('scFormatSel')?.value || 'auto';
      const size = Number(document.getElementById('scSizeSel')?.value || 45);

      await document.fonts?.ready;
      if (seq !== renderSeq) return;

      const canvas = drawCardCanvas({
        theme, format, size, text,
        dateShort: currentDateShort,
        title: (document.getElementById('scTitleInp')?.value || '').trim(),
        thought: (document.getElementById('scThoughtInp')?.value || '').trim(),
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
        toggleBtn.textContent = editBox.hidden ? '微调文字与署名 ▾' : '收起文字微调 ▴';
      };
    }

    for (const id of ['scTextInp', 'scTitleInp', 'scThoughtInp', 'scMetaInp', 'scSigInp', 'scFormatSel', 'scSizeSel']) {
      document.getElementById(id)?.addEventListener('input', queueRender);
      document.getElementById(id)?.addEventListener('change', queueRender);
    }

    const copyBtn = document.getElementById('btnScCopy');
    if (copyBtn) {
      copyBtn.onclick = async () => {
        if (!curBlob) return;
        try {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': curBlob })]);
          document.getElementById('scStatusMsg').textContent = '✓ 图片已复制到剪贴板，可直接粘贴发送！';
        } catch {
          document.getElementById('scStatusMsg').textContent = '当前浏览器限制剪贴板写图，请点击右侧「保存 PNG」';
        }
      };
    }

    const shareBtn = document.getElementById('btnScSysShare');
    if (shareBtn) {
      try {
        const probeFile = new File([new Uint8Array([1])], 'a.png', { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [probeFile] })) {
          shareBtn.hidden = false;
          shareBtn.onclick = async () => {
            if (!curBlob) return;
            const file = new File([curBlob], '无念分享卡片.png', { type: 'image/png' });
            try { await navigator.share({ files: [file], title: '无念分享卡片' }); } catch { }
          };
        }
      } catch { }
    }
  }

  document.addEventListener('DOMContentLoaded', bindEventsOnce);
  setTimeout(bindEventsOnce, 0);

  return { open, render: queueRender };
})();
