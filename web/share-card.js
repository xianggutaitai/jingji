/* ══════════════ 静记 · 六主题艺术分享卡片工坊 (share-card.js) ══════════════
 * 承袭「静读」经典六款画布视觉基因：
 * 1. 暖白书笺 (paper)    2. 深夜墨黑 (ink)      3. 女神异闻录 (persona)
 * 4. 成为巴菲特 (oldmoney) 5. 箭术与禅心 (zen)    6. 黑天鹅·反脆弱 (taleb · 刻纹骰子与复利路径)
 * 支持 1080px 高清 PNG 本机实时渲染、一键复制图片到剪贴板、下载保存及手机原生系统分享。
 */
'use strict';

window.JingJiShareCard = (() => {
  const PALETTES = {
    paper:    { bg: '#f4efe5', fg: '#302f29', muted: '#898475', accent: '#a85a34', line: '#d4cbb9' },
    ink:      { bg: '#202428', fg: '#eee8da', muted: '#9ea29a', accent: '#c8a97e', line: '#454a4d' },
    persona:  { bg: '#e82332', fg: '#fff9ec', muted: '#e5ddd0', accent: '#ffdd41', line: '#635b53' },
    oldmoney: { bg: '#e79312', fg: '#191919', muted: '#513c20', accent: '#bc3020', line: '#a36e22' },
    zen:      { bg: '#f0eee4', fg: '#333a34', muted: '#7b8070', accent: '#a64d3c', line: '#cecec0' },
    taleb:    { bg: '#f2f0e9', fg: '#292e2e', muted: '#74766e', accent: '#97876b', line: '#d6d3ca' },
  };

  const SERIF = '"Songti SC", "STSong", "SimSun", "Source Han Serif SC", Georgia, serif';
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

  function paintBuffettProfile(ctx, x, y) {
    ctx.save();
    ctx.translate(x, y);
    poly(ctx, [
      [94,29],[145,7],[201,8],[247,31],[274,71],[281,116],[270,160],
      [250,193],[254,218],[309,270],[103,270],[133,221],[119,209],[89,207],
      [76,195],[79,179],[64,174],[65,156],[48,148],[70,120],[73,90],[91,62]
    ], '#18191b');
    ctx.strokeStyle = '#bd801c';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(78,116); ctx.lineTo(157,105); ctx.lineTo(195,104);
    ctx.moveTo(79,117); ctx.lineTo(79,137); ctx.lineTo(107,137); ctx.lineTo(113,113);
    ctx.moveTo(157,106); ctx.lineTo(153,129); ctx.lineTo(122,132); ctx.lineTo(120,113);
    ctx.moveTo(186,112); ctx.lineTo(200,108); ctx.lineTo(210,119); ctx.lineTo(207,142); ctx.lineTo(194,153); ctx.lineTo(184,147);
    ctx.moveTo(132,219); ctx.lineTo(170,239); ctx.lineTo(252,215);
    ctx.moveTo(170,239); ctx.lineTo(158,270); ctx.moveTo(173,246); ctx.lineTo(230,270);
    ctx.stroke();
    const nodes = [[114,43,5],[157,24,4],[197,41,8],[237,68,5],[134,82,8],[174,66,4],[215,104,5],[253,120,8],[229,158,5],[174,176,7]];
    ctx.strokeStyle = '#f8eedb80';
    ctx.lineWidth = 0.8;
    for (const [a, b] of [[0,1],[0,4],[1,2],[2,3],[2,5],[3,6],[4,5],[5,6],[6,7],[7,8],[8,9],[5,9],[2,7]]) {
      ctx.beginPath(); ctx.moveTo(nodes[a][0], nodes[a][1]); ctx.lineTo(nodes[b][0], nodes[b][1]); ctx.stroke();
    }
    for (const [nx, ny, r] of nodes) {
      ctx.fillStyle = '#f8f0df';
      ctx.beginPath(); ctx.arc(nx, ny, r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  function paintEditionBackdrop(ctx, theme, W, height, pad) {
    if (theme === 'persona') {
      poly(ctx, [[0,0],[W,0],[W,30],[0,96]], '#161616');
      poly(ctx, [[68,253],[W-60,218],[W-72,height-55],[47,height-26]], '#151515');
      poly(ctx, [[92,84],[295,73],[276,158],[76,177]], '#fff9ec');
      ctx.save(); ctx.translate(118,147); ctx.rotate(-0.04);
      ctx.fillStyle = '#161616'; ctx.font = 'bold 96px Georgia, serif'; ctx.fillText('“', 0, 26); ctx.restore();
      star(ctx, 886, 134, 72, '#fff9ec'); star(ctx, 886, 134, 44, '#151515');
      star(ctx, 970, 211, 23, '#ffdd41');
      poly(ctx, [[16,322],[43,294],[40,458],[10,485]], '#fff9ec');
      ctx.fillStyle = '#ffdd41'; ctx.fillRect(W - 34, height - 208, 10, 110);
      return true;
    }
    if (theme === 'oldmoney') {
      ctx.strokeStyle = '#ffe4a72b'; ctx.lineWidth = 0.7;
      for (let i = 0; i < 12; i++) {
        ctx.beginPath(); ctx.moveTo(W - 400 + i * 34, 0); ctx.lineTo(W - 400 + i * 34, 290); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(W - 405, i * 26); ctx.lineTo(W, i * 26); ctx.stroke();
      }
      paintBuffettProfile(ctx, W - 394, 20);
      ctx.fillStyle = '#bc3020'; ctx.font = 'bold 178px Georgia, serif'; ctx.fillText('“', pad - 9, 251);
      ctx.fillStyle = '#fff1d4'; ctx.fillRect(pad, 77, 62, 6);
      ctx.fillStyle = '#191919'; ctx.fillRect(0, height - 18, W, 18);
      return true;
    }
    if (theme === 'taleb') {
      ctx.save(); ctx.translate(pad + 4, 102);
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
      ctx.strokeStyle = '#b3a58a'; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(66,98);
      ctx.bezierCurveTo(76,101,93,89,96,80);
      ctx.bezierCurveTo(99,71,88,67,89,60);
      ctx.bezierCurveTo(90,53,96,52,98,56);
      ctx.moveTo(98,56); ctx.lineTo(102,56);
      ctx.moveTo(66,98); ctx.bezierCurveTo(73,93,75,86,80,84);
      ctx.bezierCurveTo(79,91,86,89,89,86); ctx.stroke();
      ctx.restore();
      return true;
    }
    if (theme === 'zen') {
      ctx.fillStyle = '#55583a08';
      for (let i = 0; i < Math.ceil(height * 1.4); i++) {
        const x = (i * 137.508) % W, y = (i * 73.137) % height;
        ctx.fillRect(x, y, 1 + (i % 4), 0.65);
      }
      ctx.save(); ctx.translate(W - 221, 163);
      for (let ring = 0; ring < 7; ring++) {
        ctx.beginPath();
        for (let j = 0; j <= 95; j++) {
          const angle = 0.28 + (j / 95) * Math.PI * 1.79;
          const r = 75 + Math.sin(angle * 3) * 3 + Math.cos(angle * 7) * 1.8 + ring * 1.1;
          const x = Math.cos(angle) * r, y = Math.sin(angle) * r * 0.94;
          if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = ring % 2 ? '#38413645' : '#38413670';
        ctx.lineWidth = 2.8; ctx.stroke();
      }
      ctx.restore();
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
    const isSpecial = ['persona', 'oldmoney', 'zen', 'taleb'].includes(opts.theme);
    const pad = isSpecial ? 132 : 106;
    const width = W - pad * 2;
    const baseSz = Number(opts.size || 36);
    const pal = PALETTES[opts.theme] || PALETTES.paper;
    const isBoldSans = ['persona', 'oldmoney'].includes(opts.theme);

    ctx.font = `28px ${SANS}`;
    const noteLines = opts.thought ? wrapLines(ctx, opts.thought, width - 34) : [];

    ctx.font = `31px ${SERIF}`;
    const titleLines = opts.title ? wrapLines(ctx, opts.title, width) : [];

    ctx.font = `22px ${SANS}`;
    const metaLines = opts.meta ? wrapLines(ctx, opts.meta, width) : [];

    const sigLines = opts.signature ? wrapLines(ctx, opts.signature, width - 200) : [];

    const noteH = noteLines.length ? noteLines.length * 48 + 70 : 0;
    const sourceH = (titleLines.length ? titleLines.length * 48 : 0) + (metaLines.length ? metaLines.length * 36 : 0) + (titleLines.length || metaLines.length ? 46 : 16);
    const bottomH = Math.max(136, sigLines.length * 32 + 92) + (opts.theme === 'taleb' ? 170 : 0);
    const topSpace = isSpecial ? 368 : 296;
    const minH = opts.format === 'portrait' ? 1440 : opts.format === 'square' ? 1080 : 0;

    let fontSz = baseSz;
    let bodyFont = isBoldSans ? `bold ${fontSz}px ${SANS}` : `${fontSz}px ${SERIF}`;
    let leading = fontSz * 1.86;
    let bodyLines = [];
    let height = 0;

    const candidateSizes = [...new Set([baseSz, 32, 28, 24].filter(s => s <= baseSz))];
    for (const sz of candidateSizes) {
      fontSz = sz;
      bodyFont = isBoldSans ? `bold ${fontSz}px ${SANS}` : `${fontSz}px ${SERIF}`;
      leading = fontSz * 1.84;
      ctx.font = bodyFont;
      bodyLines = wrapLines(ctx, opts.text, width);
      height = Math.ceil(Math.max(minH, topSpace + bodyLines.length * leading + noteH + sourceH + bottomH));
      if (height <= 13500) break;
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

    const special = paintEditionBackdrop(ctx, opts.theme, W, height, pad);
    if (!special) {
      ctx.fillStyle = pal.accent;
      ctx.fillRect(pad, 70, 36, 3);
      ctx.font = `19px ${SANS}`;
      ctx.fillStyle = pal.muted;
      ctx.fillText('无 念   /   随 起 随 记', pad + 54, 80);
      ctx.textAlign = 'right';
      ctx.fillText('WU NIAN', W - pad, 80);
      ctx.textAlign = 'left';
      ctx.font = '144px Georgia, serif';
      ctx.fillStyle = pal.accent;
      ctx.fillText('“', pad - 8, 236);
    }

    const extra = Math.max(0, height - (topSpace + bodyH + noteH + sourceH + bottomH));
    let y = topSpace - 20 + extra * 0.35;
    ctx.fillStyle = pal.fg;
    ctx.font = bodyFont;
    for (const ln of bodyLines) {
      if (ln) ctx.fillText(ln, pad, y);
      y += leading;
    }

    if (noteLines.length) {
      y += 22;
      ctx.fillStyle = pal.accent;
      ctx.fillRect(pad, y - 24, 3, noteLines.length * 48);
      ctx.font = `28px ${SANS}`;
      ctx.fillStyle = pal.muted;
      for (const ln of noteLines) {
        ctx.fillText(ln, pad + 32, y);
        y += 48;
      }
    }

    y = height - bottomH - sourceH + 34;
    if (titleLines.length || metaLines.length) {
      ctx.fillStyle = pal.accent;
      ctx.fillRect(pad, y - 38, 52, 2);
    }
    if (titleLines.length) {
      ctx.font = `31px ${SERIF}`;
      ctx.fillStyle = pal.fg;
      for (const ln of titleLines) {
        ctx.fillText(ln, pad, y);
        y += 48;
      }
    }
    if (metaLines.length) {
      ctx.font = `22px ${SANS}`;
      ctx.fillStyle = pal.muted;
      for (const ln of metaLines) {
        ctx.fillText(ln, pad, y);
        y += 36;
      }
    }

    const ruleY = height - bottomH + 24;
    ctx.fillStyle = pal.line;
    ctx.fillRect(pad, ruleY, width, 1);

    if (opts.theme === 'zen') {
      ctx.strokeStyle = '#929986'; ctx.lineWidth = 1.5; ctx.beginPath();
      ctx.moveTo(W - pad - 15, ruleY - 5); ctx.lineTo(W - pad, ruleY); ctx.lineTo(W - pad - 15, ruleY + 5);
      for (let i = 0; i < 3; i++) { ctx.moveTo(pad + 10 + i * 9, ruleY); ctx.lineTo(pad + i * 9, ruleY - 8); }
      ctx.stroke();
      ctx.strokeStyle = '#a64d3c'; ctx.lineWidth = 1.5; ctx.strokeRect(pad, ruleY + 25, 34, 34);
      ctx.fillStyle = '#a64d3c'; ctx.font = `23px ${SERIF}`; ctx.fillText('无', pad + 5, ruleY + 51);
    } else {
      ctx.fillStyle = pal.muted;
      ctx.font = `20px ${SANS}`;
      ctx.fillText(special ? '无 念' : '心 无 挂 碍', pad, ruleY + 48);
    }

    ctx.fillStyle = pal.muted;
    ctx.font = `20px ${SANS}`;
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
    const dateStr = `${dt.getFullYear()}.${String(dt.getMonth() + 1).padStart(2, '0')}.${String(dt.getDate()).padStart(2, '0')}`;
    const tagStr = (noteOrData.tags || []).slice(0, 3).map(t => '#' + t).join('  ');
    if (metaEl) metaEl.value = [dateStr, tagStr].filter(Boolean).join('  ·  ');

    const savedSig = localStorage.getItem('jingji.share.sig') || '';
    if (sigEl) sigEl.value = savedSig;

    queueRender();
  }

  function queueRender() {
    clearTimeout(debounceTimer);
    renderSeq++;
    const statusEl = document.getElementById('scStatusMsg');
    if (statusEl) statusEl.textContent = '正在生成…';
    debounceTimer = setTimeout(doRender, 80);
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
      const size = Number(document.getElementById('scSizeSel')?.value || 36);

      await document.fonts?.ready;
      if (seq !== renderSeq) return;

      const canvas = drawCardCanvas({
        theme, format, size, text,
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
          document.getElementById('scStatusMsg').textContent = '✓ 图片已复制到剪贴板，可直接 Ctrl+V 发送到微信/飞书！';
        } catch {
          document.getElementById('scStatusMsg').textContent = '当前浏览器限制剪贴板写图，请点击右侧「保存 PNG」';
        }
      };
    }

    const shareBtn = document.getElementById('btnScSysShare');
    if (shareBtn) {
      try {
        shareBtn.hidden = !(navigator.canShare?.({ files: [new File([''], 'card.png', { type: 'image/png' })] }));
      } catch { shareBtn.hidden = true; }
      shareBtn.onclick = async () => {
        if (!curBlob) return;
        try {
          await navigator.share({ files: [new File([curBlob], '无念卡片.png', { type: 'image/png' })] });
        } catch { }
      };
    }
  }

  document.addEventListener('DOMContentLoaded', bindEventsOnce);
  setTimeout(bindEventsOnce, 0);

  return { open };
})();
