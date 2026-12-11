/* ══════════════ 静记 3.0 · 安全无损双模编辑器 (editor.js) ══════════════
 * 特性：
 * 1. 所见即所得富排版编辑 + 一键零损切换纯 Markdown 源码（Ctrl+/），中文输入法安全保护。
 * 2. 严格的 URL 协议白名单（拦截 javascript:/data:/vbscript:，杜绝 XSS 注入）。
 * 3. 支持 `# / ## / ### ` 标题、`- / 1. ` 列表、`> ` 引用、`---` 分割线、```` ``` ```` 代码块、
 *    GFM 可视化表格、行首 `/` 斜杠菜单、图片离线识字 (OCR) 与 `.m4a/.mp3` 语音播放器渲染。
 */
'use strict';

window.JingJiMarkdown = (() => {
  function escHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(rawUrl) {
    const s = String(rawUrl || '').trim();
    const mNote = s.match(/^(?:https?:\/\/[^#\s]+)?#note\/([A-Za-z0-9_-]{3,80})$/i);
    if (mNote) return `#note/${mNote[1]}`;
    const mMedia = s.match(/^(?:\.\/|\/)?api\/media\/([a-f0-9]{16,64}\.[a-z0-9]{2,5})$/i);
    if (mMedia) return `./api/media/${mMedia[1].toLowerCase()}`;
    if (/^(?:https?:\/\/|mailto:|#)/i.test(s)) return s;
    return '';
  }

  function renderInline(raw, opts = {}) {
    if (!raw) return '';
    const tokens = [];
    const stash = h => {
      const idx = tokens.length;
      tokens.push(h);
      return `\x01T${idx}\x02`;
    };

    let s = String(raw);
    s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${escHtml(code)}</code>`));

    // 行内图片
    s = s.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (_, alt, url) => {
      const clean = safeUrl(url);
      if (!clean) return '';
      const assetMatch = clean.match(/\/api\/media\/([^/?#]+)$/);
      const dataAsset = assetMatch ? ` data-asset="${escHtml(assetMatch[1])}"` : '';
      return stash(`<img class="jj-inline-img" src="${escHtml(clean)}" alt="${escHtml(alt)}" loading="lazy"${dataAsset}/>`);
    });

    // 语音备忘录链接 [🎙 ...](./api/media/xxx.m4a)、笔记内跳超链接 [↗ ...](#note/id) 或普通安全链接
    s = s.replace(/\[([^\]]+)\]\(([^)\n]+)\)/g, (_, label, url) => {
      const clean = safeUrl(url);
      if (!clean) return escHtml(label);
      const noteMatch = clean.match(/^#note\/([A-Za-z0-9_-]{3,80})$/);
      if (noteMatch) {
        const nid = noteMatch[1];
        return stash(`<a class="jj-note-link" href="#note/${escHtml(nid)}" data-note-id="${escHtml(nid)}">${escHtml(label)}</a>`);
      }
      if (/\.(?:m4a|mp3|wav|ogg)$/i.test(clean)) {
        const assetMatch = clean.match(/\/api\/media\/([^/?#]+)$/);
        const dataAsset = assetMatch ? ` data-asset="${escHtml(assetMatch[1])}"` : '';
        return stash(
          `<div class="jj-audio-box" contenteditable="false" data-audio-src="${escHtml(clean)}" data-audio-label="${escHtml(label)}">` +
          `<span class="jj-audio-lbl">${escHtml(label)}</span>` +
          `<audio controls preload="none" src="${escHtml(clean)}"${dataAsset}></audio>` +
          `</div>`
        );
      }
      return stash(`<a href="${escHtml(clean)}" target="_blank" rel="noopener noreferrer">${escHtml(label)}</a>`);
    });

    // 双链 [[标题]]
    s = s.replace(/\[\[([^\[\]\n]{1,80})\]\]/g, (_, target) => {
      const clean = target.split('|')[0].trim();
      const label = (target.split('|')[1] || clean).trim();
      return stash(`<span class="jj-wikilink" data-wikilink="${escHtml(clean)}" contenteditable="false">📄 ${escHtml(label)}</span>`);
    });

    s = escHtml(s);
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/==([^=]+)==/g, '<mark>$1</mark>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

    if (opts.interactiveTags || opts.forEditor) {
      const ceAttr = opts.forEditor ? ' contenteditable="false"' : '';
      s = s.replace(
        /(^|[\s，。；：！？、（）()\[\]])#([^\s\x01\x02#，。；：！？、（）()\[\]&<>`"'.,;!?]{1,48})/g,
        (full, pre, tag) => {
          if (/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(tag) && !/^\d+$/.test(tag)) return full;
          const cleanTag = tag.replace(/^\/+|\/+$/g, '');
          if (!cleanTag) return full;
          return `${pre}<span class="jj-tag-chip"${ceAttr} data-tag="${cleanTag}">#${cleanTag}</span>`;
        }
      );
    }

    if (opts.autoLinkUrls) {
      s = s.replace(/(^|[\s(])((https?:\/\/)[^\s\x01\x02<)>"'，。；：！？、）》」』】]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
    }

    if (opts.highlightQuery) {
      const rawTerms = String(opts.highlightQuery).trim().split(/\s+/).filter(Boolean);
      if (rawTerms.length) {
        const sortedTerms = [...new Set(rawTerms)].sort((a, b) => b.length - a.length);
        const pattern = sortedTerms.map(t => escHtml(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
        if (pattern) {
          const re = new RegExp(`(${pattern})`, 'gi');
          s = s.split(/(<[^>]+>)/g).map(part => part.startsWith('<') ? part : part.replace(re, '<mark class="jj-search-hit">$1</mark>')).join('');
        }
      }
    }

    s = s.replace(/\x01T(\d+)\x02/g, (_, idx) => tokens[Number(idx)] || '');
    return s;
  }

  function splitTableRow(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    return s.split('|').map(c => c.trim());
  }

  function isTableSepLine(line) {
    if (!line || !line.includes('|')) return false;
    const cells = splitTableRow(line);
    return cells.length >= 1 && cells.every(c => /^:?-{2,}:?$/.test(c));
  }

  function mdToHtml(md, opts = {}) {
    const text = String(md || '').replace(/\r\n/g, '\n');
    if (!text.trim()) return opts.forEditor ? '<p><br></p>' : '';
    const lines = text.split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (/^<!--[\s\S]*?-->$/.test(line.trim())) {
        if (opts.forEditor) {
          out.push(`<div class="jj-SyncMarker" contenteditable="false" data-comment="${escHtml(line.trim())}" hidden></div>`);
        }
        i++;
        continue;
      }

      const fenceMatch = line.match(/^```(\S*)\s*$/);
      if (fenceMatch) {
        const lang = fenceMatch[1] || '';
        const codeLines = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        const langAttr = lang ? ` data-lang="${escHtml(lang)}"` : '';
        if (opts.forEditor) {
          out.push(`<pre class="jj-codeblock"${langAttr}><code>${escHtml(codeLines.join('\n')) || '\n'}</code></pre>`);
        } else {
          out.push(
            `<div class="jj-code-wrap">` +
            `<div class="jj-code-bar"><span>${escHtml(lang || 'code')}</span><button type="button" class="jj-copy-code">复制代码</button></div>` +
            `<pre class="jj-codeblock"${langAttr}><code>${escHtml(codeLines.join('\n'))}</code></pre>` +
            `</div>`
          );
        }
        continue;
      }

      if (!line.trim()) { i++; continue; }

      if (/^(?:---|\*\*\*|___)\s*$/.test(line.trim())) {
        out.push('<hr/>');
        i++;
        continue;
      }

      const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        const lv = hMatch[1].length;
        out.push(`<h${lv} data-heading-line="${i}" id="h-${i}">${renderInline(hMatch[2], opts)}</h${lv}>`);
        i++;
        continue;
      }

      // GFM 表格
      if (line.includes('|') && i + 1 < lines.length && isTableSepLine(lines[i + 1])) {
        const headers = splitTableRow(line);
        const aligns = splitTableRow(lines[i + 1]).map(c => {
          if (c.startsWith(':') && c.endsWith(':')) return 'center';
          if (c.endsWith(':')) return 'right';
          return 'left';
        });
        i += 2;
        const bodyRows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          bodyRows.push(splitTableRow(lines[i]));
          i++;
        }
        const thHtml = headers.map((h, ci) =>
          `<th style="text-align:${aligns[ci] || 'left'}">${renderInline(h, opts) || (opts.forEditor ? '<br>' : '')}</th>`
        ).join('');
        const trHtml = bodyRows.map(row =>
          `<tr>${headers.map((_, ci) => `<td style="text-align:${aligns[ci] || 'left'}">${renderInline(row[ci] || '', opts) || (opts.forEditor ? '<br>' : '')}</td>`).join('')}</tr>`
        ).join('');
        const tableTools = opts.forEditor
          ? `<div class="jj-tbl-tools" contenteditable="false"><button type="button" data-tbl="add-row">＋加行</button><button type="button" data-tbl="add-col">＋加列</button><button type="button" data-tbl="del-row">－删末行</button></div>`
          : '';
        out.push(`<div class="jj-table-wrap">${tableTools}<table class="jj-table"><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table></div>`);
        continue;
      }

      // 独立图片行
      const soloImg = line.trim().match(/^!\[([^\]]*)\]\(([^)\n]+)\)\s*$/);
      if (soloImg) {
        const alt = soloImg[1];
        const norm = safeUrl(soloImg[2]);
        if (norm) {
          const assetMatch = norm.match(/\/api\/media\/([^/?#]+)$/);
          const assetName = assetMatch ? assetMatch[1] : '';
          const dataAsset = assetName ? ` data-asset="${escHtml(assetName)}"` : '';
          const capHtml = alt ? `<figcaption>${escHtml(alt)}</figcaption>` : '';
          if (opts.forEditor) {
            out.push(
              `<figure class="jj-figure" contenteditable="false" data-src="${escHtml(norm)}" data-alt="${escHtml(alt)}">` +
              `<img src="${escHtml(norm)}" alt="${escHtml(alt)}" draggable="false" loading="lazy"${dataAsset}/>` +
              `<div class="jj-fig-bar">` +
              `<button type="button" class="jj-fig-del" title="移除图片">✕</button>` +
              `</div>` + capHtml + `</figure>`
            );
          } else {
            out.push(
              `<figure class="jj-figure">` +
              `<img class="jj-zoomable" src="${escHtml(norm)}" alt="${escHtml(alt)}" draggable="false" loading="lazy"${dataAsset}/>` +
              capHtml + `</figure>`
            );
          }
        }
        i++;
        continue;
      }

      const ensureEditorTrail = h => {
        if (!opts.forEditor || !h) return h;
        return h
          .replace(/(contenteditable="false"[^>]*>[^<]*<\/span>)(?=<br\/>|$)/g, '$1&nbsp;');
      };

      // 引用块 >
      if (/^>\s?/.test(line)) {
        const qLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          qLines.push(lines[i].replace(/^>\s?/, ''));
          i++;
        }
        out.push(`<blockquote>${ensureEditorTrail(qLines.map(ql => renderInline(ql, opts)).join('<br/>')) || '<br/>'}</blockquote>`);
        continue;
      }

      // 无序列表
      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          const rawItem = lines[i].replace(/^\s*[-*+]\s+/, '');
          items.push(`<li>${ensureEditorTrail(renderInline(rawItem, opts)) || (opts.forEditor ? '<br>' : '')}</li>`);
          i++;
        }
        out.push(`<ul>${items.join('')}</ul>`);
        continue;
      }

      // 有序列表
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          const rawItem = lines[i].replace(/^\s*\d+\.\s+/, '');
          items.push(`<li>${ensureEditorTrail(renderInline(rawItem, opts)) || (opts.forEditor ? '<br>' : '')}</li>`);
          i++;
        }
        out.push(`<ol>${items.join('')}</ol>`);
        continue;
      }

      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(?:```|<!--|#{1,4}\s+|>\s?|(?:\s*[-*+]\s+)|(?:\s*\d+\.\s+)|(?:---|\*\*\*|___)\s*$)/.test(lines[i]) &&
        !(lines[i].includes('|') && i + 1 < lines.length && isTableSepLine(lines[i + 1])) &&
        !/^!\[[^\]]*\]\([^)\n]+\)\s*$/.test(lines[i].trim())
      ) {
        pLines.push(renderInline(lines[i], opts));
        i++;
      }
      out.push(`<p>${ensureEditorTrail(pLines.join('<br/>'))}</p>`);
    }

    if (opts.forEditor) {
      const last = out[out.length - 1] || '';
      if (last.startsWith('<figure') || last.startsWith('<pre') || last.startsWith('<hr') || last.startsWith('<div class="jj-table-wrap"')) {
        out.push('<p><br></p>');
      }
    }
    return out.join('\n');
  }

  function serializeInlineNode(node) {
    if (!node) return '';
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue.replace(/\u00a0/g, ' ');
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const tag = node.tagName.toLowerCase();
    if (tag === 'br') return '\n';
    if (tag === 'button' || node.classList.contains('jj-fig-bar') || node.classList.contains('jj-tbl-tools')) return '';

    if (node.classList.contains('jj-audio-box')) {
      const src = safeUrl(node.getAttribute('data-audio-src') || node.querySelector('audio')?.getAttribute('src') || '');
      const lbl = node.getAttribute('data-audio-label') || '🎙 语音备忘录';
      return src ? `[${lbl}](${src})` : '';
    }
    if (node.classList.contains('jj-wikilink')) {
      const t = node.getAttribute('data-wikilink') || node.textContent.replace(/^📄\s*/, '').trim();
      return `[[${t}]]`;
    }
    if (node.classList.contains('jj-tag-chip')) {
      const t = node.getAttribute('data-tag') || node.textContent.replace(/^#/, '').trim();
      return `#${t}`;
    }
    if (tag === 'img') {
      const src = safeUrl(node.getAttribute('src') || '');
      const alt = node.getAttribute('alt') || '';
      return src ? `![${alt}](${src})` : '';
    }

    const inner = [...node.childNodes].map(serializeInlineNode).join('');
    if (!inner && tag !== 'code') return '';
    if (tag === 'strong' || tag === 'b') return `**${inner}**`;
    if (tag === 'em' || tag === 'i') return `*${inner}*`;
    if (tag === 'del' || tag === 's' || tag === 'strike') return `~~${inner}~~`;
    if (tag === 'mark') return node.classList.contains('jj-search-hit') ? inner : `==${inner}==`;
    if (tag === 'code') return `\`${node.textContent.replace(/\r?\n+/g, ' ')}\``;
    if (tag === 'a') {
      const href = safeUrl(node.getAttribute('href') || '');
      return href ? `[${inner}](${href})` : inner;
    }
    return inner;
  }

  function serializeChildrenInline(el) {
    const parts = [];
    let prevWasTagChip = false;
    for (const ch of el.childNodes) {
      const piece = serializeInlineNode(ch);
      if (!piece) continue;
      const isTagChip = ch.nodeType === Node.ELEMENT_NODE && ch.classList.contains('jj-tag-chip');
      if (prevWasTagChip && !/^[\s\n，。；：！？、（）()\[\].,;!?]/.test(piece)) {
        parts.push(' ');
      }
      parts.push(piece);
      prevWasTagChip = isTagChip;
    }
    return parts.join('').replace(/[ \u00a0]+(?=\n|$)/g, '').replace(/\n+$/g, '');
  }

  function serializeTable(tableEl) {
    const rows = [...tableEl.querySelectorAll('tr')];
    if (!rows.length) return '';
    const matrix = rows.map(tr =>
      [...tr.children].filter(c => /^(TH|TD)$/i.test(c.tagName)).map(cell =>
        serializeChildrenInline(cell).replace(/\n+/g, ' ').replace(/\|/g, '\\|').trim()
      )
    );
    const colCount = Math.max(1, ...matrix.map(r => r.length));
    const normRow = r => Array.from({ length: colCount }, (_, i) => r[i] || '');
    const head = normRow(matrix[0]);
    const sep = head.map(() => '---');
    const body = matrix.slice(1).map(normRow);
    const fmt = r => '| ' + r.join(' | ') + ' |';
    return [fmt(head), fmt(sep), ...body.map(fmt)].join('\n');
  }

  function htmlToMd(rootEl) {
    const blocks = [];

    function walkBlock(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        const v = node.nodeValue.replace(/\u00a0/g, ' ').trim();
        if (v) blocks.push(v);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const tag = node.tagName.toLowerCase();

      if (node.classList.contains('jj-SyncMarker')) {
        const c = node.getAttribute('data-comment');
        if (c) blocks.push(c);
        return;
      }
      if (node.classList.contains('jj-audio-box')) {
        const mdAudio = serializeInlineNode(node);
        if (mdAudio) blocks.push(mdAudio);
        return;
      }
      if (node.classList.contains('jj-table-wrap') || tag === 'table') {
        const tbl = tag === 'table' ? node : node.querySelector('table');
        if (tbl) {
          const mdTbl = serializeTable(tbl);
          if (mdTbl) blocks.push(mdTbl);
        }
        return;
      }
      if (/^h[1-4]$/.test(tag)) {
        const lv = Number(tag[1]);
        const txt = serializeChildrenInline(node).replace(/\n+/g, ' ').trim();
        if (txt) blocks.push('#'.repeat(lv) + ' ' + txt);
        return;
      }
      if (tag === 'hr') { blocks.push('---'); return; }
      if (tag === 'pre') {
        const lang = node.getAttribute('data-lang') || '';
        const codeEl = node.querySelector('code') || node;
        blocks.push('```' + lang + '\n' + codeEl.textContent.replace(/\n$/, '') + '\n```');
        return;
      }
      if (tag === 'figure') {
        const img = node.querySelector('img');
        const src = safeUrl(node.getAttribute('data-src') || img?.getAttribute('src') || '');
        const alt = node.getAttribute('data-alt') || img?.getAttribute('alt') || '';
        if (src) blocks.push(`![${alt}](${src})`);
        return;
      }
      if (tag === 'blockquote') {
        const raw = serializeChildrenInline(node);
        blocks.push(raw.split('\n').map(l => '> ' + l.trimEnd()).join('\n'));
        return;
      }
      if (tag === 'ul' || tag === 'ol') {
        const listLines = [];
        let idx = 1;
        for (const li of node.children) {
          if (li.tagName?.toLowerCase() !== 'li') continue;
          const itemTxt = serializeChildrenInline(li).replace(/\n+/g, ' ').trim();
          listLines.push(tag === 'ol' ? `${idx++}. ${itemTxt}` : `- ${itemTxt}`);
        }
        if (listLines.length) blocks.push(listLines.join('\n'));
        return;
      }
      if (tag === 'p' || tag === 'div') {
        const hasBlockChild = [...node.children].some(ch =>
          /^(p|div|h[1-4]|ul|ol|blockquote|pre|figure|hr|table)$/i.test(ch.tagName) && !ch.classList.contains('jj-audio-box')
        );
        if (hasBlockChild) {
          for (const ch of node.childNodes) walkBlock(ch);
          return;
        }
        const onlyImg = node.children.length === 1 && node.children[0].tagName === 'IMG' && !node.textContent.trim();
        if (onlyImg) {
          const img = node.children[0];
          const src = safeUrl(img.getAttribute('src') || '');
          if (src) blocks.push(`![${img.getAttribute('alt') || ''}](${src})`);
          return;
        }
        const txt = serializeChildrenInline(node);
        if (txt.trim()) blocks.push(txt);
        return;
      }

      const fallback = serializeChildrenInline(node);
      if (fallback.trim()) blocks.push(fallback);
    }

    for (const child of rootEl.childNodes) walkBlock(child);
    return blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function renderCardHtml(md, highlightQuery = '') {
    return mdToHtml(md, { forEditor: false, interactiveTags: true, autoLinkUrls: true, highlightQuery });
  }

  function splitMediaAndRenderCard(md, highlightQuery = '') {
    const raw = String(md || '').replace(/\r\n/g, '\n');
    const images = [];
    const audios = [];
    const lines = raw.split('\n');
    const keptLines = [];
    let inFence = false;

    for (const ln of lines) {
      if (/^```/.test(ln.trim())) {
        inFence = !inFence;
        keptLines.push(ln);
        continue;
      }
      if (inFence) {
        keptLines.push(ln);
        continue;
      }
      let cleaned = ln.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (full, alt, url) => {
        const clean = safeUrl(url);
        if (!clean) return '';
        const assetMatch = clean.match(/\/api\/media\/([^/?#]+)$/);
        images.push({ src: clean, alt: alt || '', asset: assetMatch ? assetMatch[1] : '' });
        return '';
      });
      cleaned = cleaned.replace(/\[([^\]]+)\]\(([^)\n]+)\)/g, (full, label, url) => {
        const clean = safeUrl(url);
        if (clean && /\.(?:m4a|mp3|wav|ogg)$/i.test(clean)) {
          const assetMatch = clean.match(/\/api\/media\/([^/?#]+)$/);
          audios.push({ src: clean, label: label || '🎙 语音备忘录', asset: assetMatch ? assetMatch[1] : '' });
          return '';
        }
        return full;
      });
      // 如果整行原本只有图片或独立语音条，剔除后避免留下多余空洞行
      if (ln.trim() && !cleaned.trim()) continue;
      keptLines.push(cleaned);
    }

    const bodyMd = keptLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    const bodyHtml = bodyMd
      ? mdToHtml(bodyMd, { forEditor: false, interactiveTags: true, autoLinkUrls: true, highlightQuery })
      : '';
    return {
      bodyMd,
      bodyHtml,
      images,
      audios,
      plainLen: bodyMd.replace(/\s+/g, '').length,
      lineCount: bodyMd ? bodyMd.split('\n').length : 0,
    };
  }

  function splitBodyAndMediaForEditor(md) {
    const raw = String(md || '').replace(/\r\n/g, '\n');
    const mediaItems = [];
    const lines = raw.split('\n');
    const keptLines = [];
    let inFence = false;

    for (const ln of lines) {
      if (/^```/.test(ln.trim())) {
        inFence = !inFence;
        keptLines.push(ln);
        continue;
      }
      if (inFence) {
        keptLines.push(ln);
        continue;
      }
      let cleaned = ln.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (full, alt, url) => {
        const clean = safeUrl(url);
        if (!clean) return '';
        const assetMatch = clean.match(/\/api\/media\/([^/?#]+)$/);
        mediaItems.push({ kind: 'image', src: clean, alt: alt || '', asset: assetMatch ? assetMatch[1] : '' });
        return '';
      });
      cleaned = cleaned.replace(/\[([^\]]+)\]\(([^)\n]+)\)/g, (full, label, url) => {
        const clean = safeUrl(url);
        if (clean && /\.(?:m4a|mp3|wav|ogg)$/i.test(clean)) {
          const assetMatch = clean.match(/\/api\/media\/([^/?#]+)$/);
          mediaItems.push({ kind: 'audio', src: clean, label: label || '🎙 语音备忘录', asset: assetMatch ? assetMatch[1] : '' });
          return '';
        }
        return full;
      });
      if (ln.trim() && !cleaned.trim()) continue;
      keptLines.push(cleaned);
    }

    const bodyMd = keptLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return { bodyMd, mediaItems };
  }

  function extractHeadings(md) {
    const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let inCode = false;
    lines.forEach((ln, idx) => {
      if (/^```/.test(ln)) { inCode = !inCode; return; }
      if (inCode) return;
      const m = ln.match(/^(#{1,3})\s+(.+)$/);
      if (m) out.push({ level: m[1].length, text: m[2].replace(/[*`~=\[\]]/g, '').trim(), line: idx, id: 'h-' + idx });
    });
    return out;
  }

  return { mdToHtml, htmlToMd, renderCardHtml, splitMediaAndRenderCard, splitBodyAndMediaForEditor, safeUrl, extractHeadings, escHtml };
})();


/* ══════════════════════ JingJiEditor 实例类 3.0 ══════════════════════ */
window.JingJiEditor = class JingJiEditor {
  constructor(options) {
    this.mountEl = options.mount;
    this.compact = !!options.compact;
    this.placeholder = options.placeholder || '开始输入…';
    this.onChange = options.onChange || (() => {});
    this.onSubmit = options.onSubmit || null;
    this.onUploadImage = options.onUploadImage || null;
    this.onOcrImage = options.onOcrImage || null;
    this.getSuggestions = options.getSuggestions || (() => ({ tags: [], notes: [] }));
    this.onPickTag = options.onPickTag || null;
    this.rightSlotEl = options.rightSlotEl || null;

    this.mode = 'wysiwyg';
    this.isComposing = false;
    this._suppressChange = false;
    this._markdownCache = '';
    this._activeSugIdx = 0;
    this._justInsertedTagChip = null;
    this._pendingAndroidRemoveChip = null;
    this._mediaItems = [];
    this._uploadingCount = 0;

    this._buildDOM();
    this._bindEvents();
    this.setMarkdown(options.initialMarkdown || '', { silent: true });
  }

  _buildDOM() {
    this.mountEl.innerHTML = '';
    this.wrap = document.createElement('div');
    this.wrap.className = 'jje-wrap' + (this.compact ? ' is-compact' : '');

    this.toolbar = document.createElement('div');
    this.toolbar.className = 'jje-toolbar';
    this.toolsLeft = document.createElement('div');
    this.toolsLeft.className = 'jje-tools-left';

    const tools = [
      {
        cmd: 'tag',
        title: '插入标签 (#)',
        svg: '<svg class="zen-ico" viewBox="0 0 24 24"><path d="M5 9h14M4 15h14M10 4L8 20M16 4l-2 16"/></svg>',
      },
      {
        cmd: 'bold',
        title: '加粗 (Ctrl+B)',
        svg: '<svg class="zen-ico" viewBox="0 0 24 24"><path d="M7 5h6.5a3.5 3.5 0 0 1 0 7H7V5Zm0 7h7.5a3.5 3.5 0 0 1 0 7H7v-7Z"/></svg>',
      },
      {
        cmd: 'image',
        title: '添加图片 (Ctrl+V)',
        svg: '<svg class="zen-ico" viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="8.8" cy="9.5" r="1.4"/><path d="M4 17l4.8-4.5a1.2 1.2 0 0 1 1.7 0L14 16l2.4-2.2a1.2 1.2 0 0 1 1.6 0L20.5 16"/></svg>',
      },
    ];

    for (const t of tools) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'jje-tbtn is-icon';
      btn.dataset.cmd = t.cmd;
      btn.title = t.title;
      btn.setAttribute('aria-label', t.title);
      btn.innerHTML = t.svg;
      this.toolsLeft.appendChild(btn);
    }
    this.toolbar.appendChild(this.toolsLeft);
    if (this.rightSlotEl) {
      const rightWrap = document.createElement('div');
      rightWrap.className = 'jje-tools-right';
      rightWrap.appendChild(this.rightSlotEl);
      this.toolbar.appendChild(rightWrap);
    }

    this.fileInput = document.createElement('input');
    this.fileInput.type = 'file';
    this.fileInput.accept = 'image/*';
    this.fileInput.multiple = true;
    this.fileInput.hidden = true;

    this.richEl = document.createElement('div');
    this.richEl.className = 'jje-rich';
    this.richEl.contentEditable = 'true';
    this.richEl.spellcheck = false;
    this.richEl.setAttribute('data-placeholder', this.placeholder);

    this.srcEl = document.createElement('textarea');
    this.srcEl.className = 'jje-source';
    this.srcEl.hidden = true;

    this.mediaTrayEl = document.createElement('div');
    this.mediaTrayEl.className = 'jje-media-tray';
    this.mediaTrayEl.contentEditable = 'false';
    this.mediaTrayEl.hidden = true;

    this.suggestEl = document.createElement('div');
    this.suggestEl.className = 'jje-suggest';
    this.suggestEl.hidden = true;

    this.wrap.append(this.richEl, this.srcEl, this.mediaTrayEl, this.toolbar, this.suggestEl, this.fileInput);
    this.mountEl.appendChild(this.wrap);
  }

  _bindEvents() {
    this.toolsLeft.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
    this.toolsLeft.addEventListener('click', e => {
      const btn = e.target.closest('button[data-cmd]');
      if (btn) this.execCommand(btn.dataset.cmd);
    });

    this.mediaTrayEl.addEventListener('mousedown', e => {
      if (e.target.closest('button.jje-media-del, .jje-media-cell')) e.preventDefault();
    });
    this.mediaTrayEl.addEventListener('click', e => {
      const delBtn = e.target.closest('button.jje-media-del');
      if (delBtn) {
        e.preventDefault();
        e.stopPropagation();
        const idx = Number(delBtn.dataset.delIdx);
        if (Number.isInteger(idx) && idx >= 0 && idx < this._mediaItems.length) {
          this._mediaItems.splice(idx, 1);
          this._renderMediaTray();
          this._emitChange();
        }
        return;
      }
      const cell = e.target.closest('.jje-media-cell:not(.is-uploading)');
      if (cell && window.JingJiApp?.openLightbox) {
        e.preventDefault();
        e.stopPropagation();
        const imgs = this._mediaItems
          .filter(it => it.kind === 'image')
          .map(it => it.src);
        const imgIdx = Math.max(0, Number(cell.dataset.imgIdx) || 0);
        if (imgs.length) window.JingJiApp.openLightbox(imgs, imgIdx);
      }
    });

    this.fileInput.addEventListener('change', async () => {
      const files = [...(this.fileInput.files || [])];
      this.fileInput.value = '';
      for (const f of files) await this._handleImageFile(f);
    });

    this.richEl.addEventListener('compositionstart', () => { this.isComposing = true; });
    this.richEl.addEventListener('compositionend', () => {
      this.isComposing = false;
      this._rescueStrayInlineImages();
      this._handleLiveInput();
      this._emitChange();
    });

    this.richEl.addEventListener('input', e => {
      if (this._pendingAndroidRemoveChip) {
        const pendingChip = this._pendingAndroidRemoveChip;
        this._pendingAndroidRemoveChip = null;
        if (this.richEl.contains(pendingChip)) {
          this._removeTagChipNode(pendingChip);
        }
        this._ensureTagChipsHaveTrailingSpace();
        this.suggestEl.hidden = true;
        this._emitChange();
        return;
      }
      if (this.isComposing) return;
      this._rescueStrayInlineImages();
      this._ensureTagChipsHaveTrailingSpace();
      this._handleLiveInput();
      this._emitChange();
    });

    this.richEl.addEventListener('click', async e => {
      const tblBtn = e.target.closest('button[data-tbl]');
      if (tblBtn) {
        const wrap = tblBtn.closest('.jj-table-wrap');
        const tbl = wrap?.querySelector('table');
        if (!tbl) return;
        const act = tblBtn.dataset.tbl;
        const colCnt = tbl.querySelector('tr')?.children.length || 3;
        if (act === 'add-row') {
          const tbody = tbl.querySelector('tbody') || tbl.appendChild(document.createElement('tbody'));
          const tr = document.createElement('tr');
          for (let i = 0; i < colCnt; i++) {
            const td = document.createElement('td');
            td.innerHTML = '<br>';
            tr.appendChild(td);
          }
          tbody.appendChild(tr);
          this._placeCaretStart(tr.firstElementChild);
        } else if (act === 'add-col') {
          tbl.querySelectorAll('tr').forEach((tr, ri) => {
            const cell = document.createElement(ri === 0 ? 'th' : 'td');
            cell.innerHTML = ri === 0 ? `列 ${colCnt + 1}` : '<br>';
            tr.appendChild(cell);
          });
        } else if (act === 'del-row') {
          const tbody = tbl.querySelector('tbody');
          if (tbody && tbody.lastElementChild) tbody.lastElementChild.remove();
          else wrap.remove();
        }
        this._emitChange();
        return;
      }

      const delBtn = e.target.closest('button.jj-fig-del');
      if (delBtn) {
        const fig = delBtn.closest('figure.jj-figure');
        if (fig) {
          fig.remove();
          if (!this.richEl.children.length) this.richEl.innerHTML = '<p><br></p>';
          this._emitChange();
        }
        return;
      }

      const figImg = e.target.closest('figure.jj-figure img, img.jj-inline-img');
      if (figImg && window.JingJiApp?.openLightbox) {
        const allImgs = [...this.richEl.querySelectorAll('figure.jj-figure img, img.jj-inline-img')];
        const idx = Math.max(0, allImgs.indexOf(figImg));
        window.JingJiApp.openLightbox(allImgs.map(im => im.getAttribute('src') || im.src), idx);
        return;
      }

      const nlink = e.target.closest('a.jj-note-link');
      if (nlink && (e.ctrlKey || e.metaKey) && window.JingJiApp?.jumpToNote) {
        e.preventDefault();
        window.JingJiApp.jumpToNote(nlink.getAttribute('data-note-id'));
        return;
      }

      const tagChip = e.target.closest('.jj-tag-chip');
      if (tagChip && this.richEl.contains(tagChip)) {
        e.preventDefault();
        e.stopPropagation();
        const tagName = tagChip.dataset.tag || tagChip.textContent.replace(/^#/, '').trim();
        if (!tagName) return;
        this._justInsertedTagChip = null;
        this._clearSelectedTagChips();
        const editText = '#' + tagName;
        const editNode = document.createTextNode(editText);
        tagChip.replaceWith(editNode);
        // 合并紧随其后的文本节点，避免改完再选标签时留下多余双空格
        if (editNode.nextSibling && editNode.nextSibling.nodeType === Node.TEXT_NODE) {
          editNode.nodeValue = editText + (editNode.nextSibling.nodeValue || '');
          editNode.nextSibling.remove();
        }
        this.richEl.focus({ preventScroll: true });
        const r = document.createRange();
        r.setStart(editNode, editText.length);
        r.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        this._handleLiveInput();
        this._emitChange();
        return;
      }

      const wlink = e.target.closest('.jj-wikilink');
      if (wlink && window.JingJiApp?.openByTitle) {
        window.JingJiApp.openByTitle(wlink.getAttribute('data-wikilink'));
        return;
      }

      // 点击在非标签区域时，若光标恰好落在标签胶囊紧邻边缘（offset 0 或元素节点边界），自动校准到紧随空格之后，保证光标可见且退格/打字顺畅
      requestAnimationFrame(() => this._normalizeCaretAfterTagChip());
    });

    this.richEl.addEventListener('touchend', e => {
      if (e.target.closest('.jj-tag-chip, button, a')) return;
      setTimeout(() => this._normalizeCaretAfterTagChip(), 20);
    }, { passive: true });

    // 兼容 Android / iOS 手机软键盘退格（处理 cancelable 与 Android 非 cancelable 两种输入法事件，杜绝漏删与连删两字）
    this.richEl.addEventListener('beforeinput', e => {
      if (this.isComposing) return;
      if (e.inputType !== 'deleteContentBackward' && e.inputType !== 'deleteContentForward') return;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
      const r = sel.getRangeAt(0);
      if (!e.cancelable && e.inputType === 'deleteContentBackward') {
        const candChip = this._peekBackspaceTargetChip(r);
        if (candChip) {
          this._pendingAndroidRemoveChip = candChip;
        }
        return;
      }
      const handled = e.inputType === 'deleteContentBackward'
        ? this._handleTagChipBackspace(r)
        : this._handleTagChipDelete(r);
      if (handled) {
        e.preventDefault();
        this.suggestEl.hidden = true;
        this._emitChange();
      }
    });

    this.wrap.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && this._isEnterKey(e) && this.onSubmit) {
        e.preventDefault();
        e.stopPropagation();
        this.suggestEl.hidden = true;
        this.onSubmit(this.getMarkdown());
      }
    });
    this.richEl.addEventListener('keydown', e => this._onRichKeyDown(e));
    this.richEl.addEventListener('keyup', e => {
      if (e.key === 'ArrowRight' || e.key === 'End') {
        this._normalizeCaretAfterTagChip();
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
        this._handleLiveInput();
      }
    });
    this.srcEl.addEventListener('keydown', e => this._onSourceKeyDown(e));
    this.srcEl.addEventListener('input', () => {
      this._markdownCache = this.srcEl.value;
      this._refreshEmptyState();
      this._handleSourceInput();
      if (!this._suppressChange) this.onChange(this._markdownCache);
    });
    document.addEventListener('mousedown', e => {
      if (!this.suggestEl.hidden && !this.wrap.contains(e.target)) {
        this.suggestEl.hidden = true;
      }
    });

    const extractImgFilesFromDataTransfer = dt => {
      const files = [...(dt?.files || [])].filter(f =>
        f && ((f.type && f.type.startsWith('image/')) || /\.(?:png|jpe?g|webp|gif|bmp|avif|svg)$/i.test(f.name || ''))
      );
      if (files.length) return files;
      const out = [];
      for (const it of [...(dt?.items || [])]) {
        if (it.kind === 'file' && it.type && it.type.startsWith('image/')) {
          const blob = it.getAsFile();
          if (blob) out.push(blob);
        }
      }
      return out;
    };

    const insertCleanPlainText = rawText => {
      if (!rawText) return;
      const { bodyMd, mediaItems } = window.JingJiMarkdown.splitBodyAndMediaForEditor(rawText);
      if (mediaItems.length) {
        this._mediaItems.push(...mediaItems);
        this._renderMediaTray();
      }
      const text = mediaItems.length ? bodyMd : rawText;
      if (!text) {
        if (mediaItems.length) this._emitChange();
        return;
      }
      const trimmed = text.trim();
      const soloNoteUrl = trimmed.match(/^(?:https?:\/\/[^#\s]+)?#note\/([A-Za-z0-9_-]{3,80})$/i);
      if (soloNoteUrl && !text.includes('\n')) {
        const nid = soloNoteUrl[1];
        const label = window.JingJiApp?.getNoteLinkLabel?.(nid) || '↗ 关联笔记';
        const htmlLink = `<a class="jj-note-link" href="#note/${window.JingJiMarkdown.escHtml(nid)}" data-note-id="${window.JingJiMarkdown.escHtml(nid)}">${window.JingJiMarkdown.escHtml(label)}</a>&nbsp;`;
        document.execCommand('insertHTML', false, htmlLink);
      } else if (!text.includes('\n') && /\[[^\]]+\]\((?:https?:\/\/[^)\s]*)?#note\/[A-Za-z0-9_-]{3,80}\)/i.test(text)) {
        const linkRe = /\[([^\]]+)\]\((?:https?:\/\/[^)\s]*)?#note\/([A-Za-z0-9_-]{3,80})\)/gi;
        let safeParts = '';
        let lastIdx = 0;
        let m;
        while ((m = linkRe.exec(text)) !== null) {
          safeParts += window.JingJiMarkdown.escHtml(text.slice(lastIdx, m.index));
          const lbl = window.JingJiMarkdown.escHtml(m[1]);
          const nid = window.JingJiMarkdown.escHtml(m[2]);
          safeParts += `<a class="jj-note-link" href="#note/${nid}" data-note-id="${nid}">${lbl}</a>`;
          lastIdx = m.index + m[0].length;
        }
        safeParts += window.JingJiMarkdown.escHtml(text.slice(lastIdx)) + '&nbsp;';
        document.execCommand('insertHTML', false, safeParts);
      } else if (/\n|^(?:#{1,4}\s|[-*+]\s|\d+\.\s|>\s|```|\|)/m.test(text)) {
        const htmlFrag = window.JingJiMarkdown.mdToHtml(text, { forEditor: true });
        document.execCommand('insertHTML', false, htmlFrag);
      } else {
        document.execCommand('insertText', false, text);
      }
      this._emitChange();
    };

    const onPaste = async e => {
      const cb = e.clipboardData;
      const imgFiles = extractImgFilesFromDataTransfer(cb);
      const plainText = cb?.getData('text/plain') || '';
      const htmlText = cb?.getData('text/html') || '';

      if (imgFiles.length) {
        e.preventDefault();
        // 若剪贴板同时带有真实正文（且并非单个图片文件自身的文件名），文字归文字区、图片归下方图片区
        const trimmedPlain = plainText.trim();
        const isJustFileName = imgFiles.some(f => f.name && trimmedPlain === f.name.trim());
        if (this.mode === 'wysiwyg' && trimmedPlain && !isJustFileName) {
          insertCleanPlainText(plainText);
        }
        for (const blob of imgFiles) {
          await this._handleImageFile(blob);
        }
        return;
      }

      if (this.mode === 'wysiwyg') {
        e.preventDefault();
        let extractedHtmlText = '';
        const htmlImgSrcs = [];
        if (htmlText && /<img\b/i.test(htmlText)) {
          try {
            const doc = new DOMParser().parseFromString(htmlText, 'text/html');
            doc.querySelectorAll('img').forEach(im => {
              const s = (im.getAttribute('src') || '').trim();
              if (s) htmlImgSrcs.push({ src: s, alt: (im.getAttribute('alt') || '').trim() });
              im.remove();
            });
            if (!plainText) {
              extractedHtmlText = (doc.body?.innerText || doc.body?.textContent || '').trim();
            }
          } catch { }
        }

        const effectiveText = plainText || extractedHtmlText;
        if (effectiveText) {
          insertCleanPlainText(effectiveText);
        }

        for (const item of htmlImgSrcs) {
          await this._ingestImageUrlToTray(item.src, item.alt);
        }
      }
    };
    this.richEl.addEventListener('paste', onPaste);
    this.srcEl.addEventListener('paste', async e => {
      const imgFiles = extractImgFilesFromDataTransfer(e.clipboardData);
      if (imgFiles.length) {
        e.preventDefault();
        for (const blob of imgFiles) {
          await this._handleImageFile(blob);
        }
      }
    });

    this.wrap.addEventListener('dragover', e => {
      if ([...(e.dataTransfer?.types || [])].includes('Files')) {
        e.preventDefault();
        this.wrap.classList.add('is-dragover');
      }
    });
    this.wrap.addEventListener('dragleave', () => this.wrap.classList.remove('is-dragover'));
    this.wrap.addEventListener('drop', async e => {
      this.wrap.classList.remove('is-dragover');
      const files = extractImgFilesFromDataTransfer(e.dataTransfer);
      if (files.length) {
        e.preventDefault();
        for (const f of files) await this._handleImageFile(f);
      }
    });
  }

  _moveActiveSug(delta) {
    const items = [...this.suggestEl.querySelectorAll('.jje-sug-item')];
    if (!items.length) return;
    this._activeSugIdx = (this._activeSugIdx + delta + items.length) % items.length;
    items.forEach((el, idx) => el.classList.toggle('is-active', idx === this._activeSugIdx));
    items[this._activeSugIdx]?.scrollIntoView({ block: 'nearest' });
  }

  _positionSuggest(anchorRect) {
    const wrapRect = this.wrap.getBoundingClientRect();
    let top = 34;
    let left = 0;
    if (anchorRect && (anchorRect.width || anchorRect.height || anchorRect.top)) {
      top = Math.max(24, (anchorRect.bottom - wrapRect.top) + 6);
      left = Math.max(0, Math.min(anchorRect.left - wrapRect.left, Math.max(0, wrapRect.width - 245)));
    } else {
      const edEl = this.mode === 'source' ? this.srcEl : this.richEl;
      const edRect = edEl.getBoundingClientRect();
      top = Math.max(24, (edRect.top - wrapRect.top) + 28);
      left = 0;
    }
    this.suggestEl.style.top = `${Math.round(top)}px`;
    this.suggestEl.style.left = `${Math.round(left)}px`;
  }

  _isEnterKey(e) {
    return e.key === 'Enter' || e.key === '\n' || e.code === 'Enter' || e.code === 'NumpadEnter';
  }

  _clearSelectedTagChips() {
    this.richEl?.querySelectorAll('.jj-tag-chip.is-armed-delete').forEach(el => el.classList.remove('is-armed-delete'));
  }

  _ensureTagChipsHaveTrailingSpace() {
    if (!this.richEl) return;
    this.richEl.querySelectorAll('.jj-tag-chip').forEach(chip => {
      let next = chip.nextSibling;
      while (next && next.nodeType === Node.TEXT_NODE && next.nodeValue === '') {
        const empty = next;
        next = next.nextSibling;
        empty.remove();
      }
      if (!next || next.nodeType !== Node.TEXT_NODE) {
        if (next?.nodeType === Node.ELEMENT_NODE && next.tagName === 'BR' && !next.nextSibling) {
          next.replaceWith(document.createTextNode('\u00a0'));
        } else {
          chip.after(document.createTextNode('\u00a0'));
        }
      }
    });
  }

  _normalizeCaretAfterTagChip() {
    if (this.mode !== 'wysiwyg' || this.isComposing) return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
    const r = sel.getRangeAt(0);
    if (!this.richEl.contains(r.startContainer)) return;
    this._ensureTagChipsHaveTrailingSpace();

    const sc = r.startContainer;
    const so = r.startOffset;

    // 若光标落在标签胶囊紧随文本节点的第 0 位（紧贴胶囊右缘、空格之前），自动移到第 1 位（空格之后），确保光标清晰闪烁且软键盘退格可用
    if (sc.nodeType === Node.TEXT_NODE && so === 0 && /^[ \u00a0]/.test(sc.nodeValue || '')) {
      let prev = sc.previousSibling;
      while (prev && prev.nodeType === Node.TEXT_NODE && prev.nodeValue === '') prev = prev.previousSibling;
      if (prev?.nodeType === Node.ELEMENT_NODE && prev.classList.contains('jj-tag-chip')) {
        const nr = document.createRange();
        nr.setStart(sc, 1);
        nr.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nr);
        return;
      }
    }

    // 若光标落在元素节点层级且紧邻在标签胶囊右侧，移入胶囊右侧的空格文本节点内
    if (sc.nodeType === Node.ELEMENT_NODE && so > 0) {
      let idx = so - 1;
      while (idx >= 0) {
        const n = sc.childNodes[idx];
        if (n?.nodeType === Node.TEXT_NODE && n.nodeValue === '') { idx--; continue; }
        if (n?.nodeType === Node.ELEMENT_NODE && n.tagName === 'BR') { idx--; continue; }
        break;
      }
      const cand = idx >= 0 ? sc.childNodes[idx] : null;
      if (cand?.nodeType === Node.ELEMENT_NODE && cand.classList.contains('jj-tag-chip')) {
        const tn = cand.nextSibling;
        if (tn && tn.nodeType === Node.TEXT_NODE && tn.nodeValue.length > 0) {
          const nr = document.createRange();
          nr.setStart(tn, Math.min(1, tn.nodeValue.length));
          nr.collapse(true);
          sel.removeAllRanges();
          sel.addRange(nr);
        }
      }
    }
  }

  _peekBackspaceTargetChip(range) {
    const sc = range.startContainer;
    const so = range.startOffset;
    if (sc.nodeType === Node.TEXT_NODE && so === 1 && /^[ \u00a0]/.test(sc.nodeValue)) {
      let prev = sc.previousSibling;
      while (prev && prev.nodeType === Node.TEXT_NODE && prev.nodeValue === '') prev = prev.previousSibling;
      if (prev?.nodeType === Node.ELEMENT_NODE && prev.classList.contains('jj-tag-chip')) return prev;
    }
    if (sc.nodeType === Node.TEXT_NODE && so === 0) {
      let prev = sc.previousSibling;
      while (prev && prev.nodeType === Node.TEXT_NODE && prev.nodeValue === '') prev = prev.previousSibling;
      if (prev?.nodeType === Node.ELEMENT_NODE && prev.classList.contains('jj-tag-chip')) return prev;
    }
    if (sc.nodeType === Node.ELEMENT_NODE && so > 0) {
      let idx = so - 1;
      while (idx >= 0) {
        const node = sc.childNodes[idx];
        if (node?.nodeType === Node.TEXT_NODE && node.nodeValue === '') { idx--; continue; }
        if (node?.nodeType === Node.ELEMENT_NODE && node.tagName === 'BR') { idx--; continue; }
        break;
      }
      const cand = idx >= 0 ? sc.childNodes[idx] : null;
      if (cand?.nodeType === Node.ELEMENT_NODE && cand.classList.contains('jj-tag-chip')) return cand;
    }
    return null;
  }

  _handleTagChipBackspace(range) {
    const sc = range.startContainer;
    const so = range.startOffset;

    // 1. 光标位于标签胶囊紧随的单个空格之后（`[#投资] |` 或 `[#投资] |后续文字`），按退格直接连同该空格整块删除整个标签胶囊
    if (
      sc.nodeType === Node.TEXT_NODE &&
      so === 1 &&
      /^[ \u00a0]/.test(sc.nodeValue)
    ) {
      let prev = sc.previousSibling;
      while (prev && prev.nodeType === Node.TEXT_NODE && prev.nodeValue === '') {
        prev = prev.previousSibling;
      }
      if (prev?.nodeType === Node.ELEMENT_NODE && prev.classList.contains('jj-tag-chip')) {
        this._justInsertedTagChip = null;
        this._clearSelectedTagChips();
        if (sc.nodeValue.length === 1) sc.remove();
        else sc.nodeValue = sc.nodeValue.slice(1);
        this._removeTagChipNode(prev);
        return true;
      }
    }

    // 2. 光标紧贴在已成型标签胶囊右侧（`[#投资]|`），按一次退格直接整块移除整个标签胶囊
    this._justInsertedTagChip = null;
    this._clearSelectedTagChips();
    let targetChip = null;
    if (sc.nodeType === Node.TEXT_NODE && so === 0) {
      let prev = sc.previousSibling;
      while (prev && prev.nodeType === Node.TEXT_NODE && prev.nodeValue === '') {
        prev = prev.previousSibling;
      }
      if (prev?.nodeType === Node.ELEMENT_NODE && prev.classList.contains('jj-tag-chip')) {
        targetChip = prev;
      }
    } else if (sc.nodeType === Node.ELEMENT_NODE && so > 0) {
      let idx = so - 1;
      while (idx >= 0) {
        const node = sc.childNodes[idx];
        if (node?.nodeType === Node.TEXT_NODE && node.nodeValue === '') { idx--; continue; }
        if (node?.nodeType === Node.ELEMENT_NODE && node.tagName === 'BR') { idx--; continue; }
        break;
      }
      const cand = idx >= 0 ? sc.childNodes[idx] : null;
      if (cand?.nodeType === Node.ELEMENT_NODE && cand.classList.contains('jj-tag-chip')) {
        targetChip = cand;
      }
    } else if (sc.parentElement?.closest?.('.jj-tag-chip')) {
      targetChip = sc.parentElement.closest('.jj-tag-chip');
    }

    if (!targetChip || !this.richEl.contains(targetChip)) return false;
    this._removeTagChipNode(targetChip);
    return true;
  }

  _handleTagChipDelete(range) {
    const sc = range.startContainer;
    const so = range.startOffset;
    let targetChip = null;

    if (sc.nodeType === Node.TEXT_NODE && so === sc.nodeValue.length) {
      let next = sc.nextSibling;
      while (next && next.nodeType === Node.TEXT_NODE && next.nodeValue === '') {
        next = next.nextSibling;
      }
      if (next?.nodeType === Node.ELEMENT_NODE && next.classList.contains('jj-tag-chip')) {
        targetChip = next;
      }
    } else if (sc.nodeType === Node.ELEMENT_NODE) {
      let idx = so;
      while (idx < sc.childNodes.length && sc.childNodes[idx]?.nodeType === Node.TEXT_NODE && sc.childNodes[idx].nodeValue === '') {
        idx++;
      }
      const cand = idx < sc.childNodes.length ? sc.childNodes[idx] : null;
      if (cand?.nodeType === Node.ELEMENT_NODE && cand.classList.contains('jj-tag-chip')) {
        targetChip = cand;
      }
    }

    if (!targetChip || !this.richEl.contains(targetChip)) return false;
    this._removeTagChipNode(targetChip);
    return true;
  }

  _removeTagChipNode(targetChip) {
    const parent = targetChip.parentNode;
    const prevSib = targetChip.previousSibling;
    const nextSib = targetChip.nextSibling;
    targetChip.remove();

    this._ensureTagChipsHaveTrailingSpace();
    const nr = document.createRange();
    if (prevSib && prevSib.nodeType === Node.TEXT_NODE) {
      nr.setStart(prevSib, prevSib.nodeValue.length);
    } else if (prevSib && prevSib.nodeType === Node.ELEMENT_NODE && prevSib.classList?.contains('jj-tag-chip') && prevSib.nextSibling?.nodeType === Node.TEXT_NODE) {
      nr.setStart(prevSib.nextSibling, Math.min(1, prevSib.nextSibling.nodeValue.length));
    } else if (nextSib && nextSib.nodeType === Node.TEXT_NODE && nextSib.parentNode) {
      nr.setStart(nextSib, 0);
    } else if (parent) {
      const hasContent = [...parent.childNodes].some(n =>
        (n.nodeType === Node.TEXT_NODE && n.nodeValue.length > 0) ||
        (n.nodeType === Node.ELEMENT_NODE && n.tagName !== 'BR')
      );
      if (!hasContent) {
        parent.innerHTML = '<br>';
        nr.setStart(parent, 0);
      } else if (prevSib) {
        nr.setStartAfter(prevSib);
      } else {
        nr.setStart(parent, 0);
      }
    }
    nr.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(nr);
  }

  _insertTagPillAtRange(tagName, textNode, replaceStart, replaceEnd) {
    const cleanTag = String(tagName || '').trim().replace(/^#+/, '').replace(/^\/+|\/+$/g, '');
    if (!cleanTag || !textNode || !textNode.parentNode) return;

    const chip = document.createElement('span');
    chip.className = 'jj-tag-chip';
    chip.contentEditable = 'false';
    chip.dataset.tag = cleanTag;
    chip.textContent = '#' + cleanTag;

    const val = textNode.nodeValue || '';
    const beforeStr = val.slice(0, replaceStart);
    const afterStr = val.slice(replaceEnd);

    let afterNode;
    const caretOff = 1;
    if (!afterStr) {
      afterNode = document.createTextNode('\u00a0');
    } else if (/^[ \u00a0]/.test(afterStr)) {
      afterNode = document.createTextNode(afterStr);
    } else {
      afterNode = document.createTextNode(' ' + afterStr);
    }

    if (beforeStr) {
      // 若标签紧接在正文文字之后（如「先输入一段文字#投资」），自动在标签前补一格空格防止粘连
      textNode.nodeValue = /[\s\u00a0]$/.test(beforeStr) ? beforeStr : (beforeStr + ' ');
      textNode.after(chip, afterNode);
    } else {
      textNode.replaceWith(chip, afterNode);
    }

    if (afterNode.nextSibling?.tagName === 'BR' && !afterNode.nextSibling.nextSibling) {
      afterNode.nextSibling.remove();
    }

    this.richEl.focus({ preventScroll: true });
    const r = document.createRange();
    r.setStart(afterNode, Math.min(caretOff, afterNode.nodeValue.length));
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    this._clearSelectedTagChips();
    this._justInsertedTagChip = !afterStr ? chip : null;
    this.suggestEl.hidden = true;
    this._emitChange();
  }

  _onRichKeyDown(e) {
    // Ctrl+Enter / Cmd+Enter 永远最优先触发保存（即使刚编辑完 #标签 且标签下拉菜单仍处于打开状态）
    if ((e.ctrlKey || e.metaKey) && this._isEnterKey(e) && this.onSubmit) {
      e.preventDefault();
      e.stopPropagation();
      this.suggestEl.hidden = true;
      this.onSubmit(this.getMarkdown());
      return;
    }

    if (this.isComposing) return;

    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount && sel.isCollapsed) {
        const r = sel.getRangeAt(0);
        if (e.key === 'Backspace' && this._handleTagChipBackspace(r)) {
          e.preventDefault();
          this.suggestEl.hidden = true;
          this._emitChange();
          return;
        }
        if (e.key === 'Delete' && this._handleTagChipDelete(r)) {
          e.preventDefault();
          this.suggestEl.hidden = true;
          this._emitChange();
          return;
        }
      }
    }

    if (!this.suggestEl.hidden) {
      const items = [...this.suggestEl.querySelectorAll('.jje-sug-item')];
      if (e.key === 'Escape') { this.suggestEl.hidden = true; e.preventDefault(); return; }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        this._moveActiveSug(1);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        this._moveActiveSug(-1);
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'Enter' || e.key === 'Tab')) {
        const active = items[this._activeSugIdx] || items[0];
        if (active) { e.preventDefault(); active.click(); return; }
      }
    }

    if (e.key === 'Tab') {
      const sel = window.getSelection();
      const anchorEl = sel?.anchorNode ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement) : null;
      const cell = anchorEl?.closest('td, th');
      if (cell) {
        e.preventDefault();
        const allCells = [...cell.closest('table').querySelectorAll('th, td')];
        const idx = allCells.indexOf(cell);
        const nextIdx = e.shiftKey ? idx - 1 : idx + 1;
        if (nextIdx >= 0 && nextIdx < allCells.length) this._placeCaretStart(allCells[nextIdx]);
        else if (!e.shiftKey) cell.closest('.jj-table-wrap')?.querySelector('[data-tbl="add-row"]')?.click();
        return;
      }
      if (anchorEl?.closest('pre')) {
        e.preventDefault();
        document.execCommand('insertText', false, '  ');
        this._emitChange();
        return;
      }
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      this.execCommand('bold');
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      this.execCommand('italic');
      return;
    }

    if (e.key !== 'Backspace' && e.key !== 'Delete' && e.key !== 'Shift' && e.key !== 'Control' && e.key !== 'Meta' && e.key !== 'Alt') {
      this._justInsertedTagChip = null;
      this._clearSelectedTagChips();
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      const selE = window.getSelection();
      if (selE && selE.rangeCount && selE.isCollapsed) {
        const re = selE.getRangeAt(0);
        const scE = re.startContainer;
        const soE = re.startOffset;
        const prevChild = (scE.nodeType === Node.ELEMENT_NODE && soE > 0) ? scE.childNodes[soE - 1] : null;
        if (prevChild?.nodeType === Node.ELEMENT_NODE && prevChild.classList.contains('jj-tag-chip')) {
          const blk = this._currentBlock();
          if (blk && /^(P|DIV)$/.test(blk.tagName)) {
            const hasRest = [...blk.childNodes].slice(soE).some(n =>
              (n.nodeType === Node.TEXT_NODE && n.nodeValue.trim().length > 0) ||
              (n.nodeType === Node.ELEMENT_NODE && n.tagName !== 'BR')
            );
            if (!hasRest) {
              e.preventDefault();
              const nextP = document.createElement('p');
              nextP.innerHTML = '<br>';
              blk.after(nextP);
              this._placeCaretStart(nextP);
              this._emitChange();
              return;
            }
          }
        }
      }
      const block = this._currentBlock();
      if (block && /^```(\w*)$/.test((block.textContent || '').trim())) {
        e.preventDefault();
        const lang = (block.textContent || '').trim().slice(3);
        const pre = document.createElement('pre');
        pre.className = 'jj-codeblock';
        if (lang) pre.dataset.lang = lang;
        const code = document.createElement('code');
        code.textContent = '\n';
        pre.appendChild(code);
        const afterP = document.createElement('p');
        afterP.innerHTML = '<br>';
        block.replaceWith(pre);
        pre.after(afterP);
        this._placeCaretStart(code);
        this._emitChange();
        return;
      }
      if (block && /^(?:---|\*\*\*|___)$/.test((block.textContent || '').trim())) {
        e.preventDefault();
        const hr = document.createElement('hr');
        const afterP = document.createElement('p');
        afterP.innerHTML = '<br>';
        block.replaceWith(hr);
        hr.after(afterP);
        this._placeCaretStart(afterP);
        this._emitChange();
        return;
      }
    }
  }

  _onSourceKeyDown(e) {
    if ((e.ctrlKey || e.metaKey) && this._isEnterKey(e) && this.onSubmit) {
      e.preventDefault();
      e.stopPropagation();
      this.suggestEl.hidden = true;
      this.onSubmit(this.getMarkdown());
      return;
    }
    if (!this.suggestEl.hidden) {
      const items = [...this.suggestEl.querySelectorAll('.jje-sug-item')];
      if (e.key === 'Escape') { this.suggestEl.hidden = true; e.preventDefault(); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); this._moveActiveSug(1); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); this._moveActiveSug(-1); return; }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'Enter' || e.key === 'Tab')) {
        const active = items[this._activeSugIdx] || items[0];
        if (active) { e.preventDefault(); active.click(); return; }
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key === '/') {
      e.preventDefault();
      this.toggleSourceMode();
    }
  }

  _handleSourceInput() {
    if (this.mode !== 'source') return;
    const ta = this.srcEl;
    const pos = ta.selectionStart ?? 0;
    if (pos !== (ta.selectionEnd ?? 0)) { this.suggestEl.hidden = true; return; }
    const before = ta.value.slice(0, pos);
    const lineStart = before.lastIndexOf('\n') + 1;
    const lineBefore = before.slice(lineStart);
    const tagMatch = lineBefore.match(/(^|[^A-Za-z0-9_/#])#([^\s#\[\]]{0,32})$/);
    if (tagMatch) {
      const repStart = pos - tagMatch[2].length - 1;
      this._showSuggestions('tag', tagMatch[2], null, repStart, pos, true);
      return;
    }
    const wikiMatch = lineBefore.match(/\[\[([^\[\]]{0,30})$/);
    if (wikiMatch) {
      const repStart = pos - wikiMatch[1].length - 2;
      this._showSuggestions('wiki', wikiMatch[1], null, repStart, pos, true);
      return;
    }
    this.suggestEl.hidden = true;
  }

  _currentBlock() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    let node = sel.anchorNode;
    while (node && node !== this.richEl) {
      if (node.parentNode === this.richEl && node.nodeType === 1) return node;
      node = node.parentNode;
    }
    return null;
  }

  _placeCaretStart(el) {
    if (!el) return;
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  _handleLiveInput() {
    this._refreshEmptyState();
    const sel = window.getSelection();
    if (!sel || !sel.isCollapsed || !sel.anchorNode) {
      this.suggestEl.hidden = true;
      return;
    }
    const block = this._currentBlock();
    if (block && /^(P|DIV)$/.test(block.tagName)) {
      const raw = (block.textContent || '').replace(/\u00a0/g, ' ');

      const hm = raw.match(/^(#{1,4}) $/);
      if (hm) {
        const h = document.createElement('h' + hm[1].length);
        h.innerHTML = '<br>';
        block.replaceWith(h);
        this._placeCaretStart(h);
        this.suggestEl.hidden = true;
        return;
      }
      if (raw === '> ') {
        const bq = document.createElement('blockquote');
        bq.innerHTML = '<br>';
        block.replaceWith(bq);
        this._placeCaretStart(bq);
        this.suggestEl.hidden = true;
        return;
      }
      if (/^[-*+] $/.test(raw)) {
        const ul = document.createElement('ul');
        ul.innerHTML = '<li><br></li>';
        block.replaceWith(ul);
        this._placeCaretStart(ul.firstElementChild);
        this.suggestEl.hidden = true;
        return;
      }
      if (/^1\. $/.test(raw)) {
        const ol = document.createElement('ol');
        ol.innerHTML = '<li><br></li>';
        block.replaceWith(ol);
        this._placeCaretStart(ol.firstElementChild);
        this.suggestEl.hidden = true;
        return;
      }

      const slashMatch = raw.match(/^\/([^\s/]{0,16})$/);
      if (slashMatch) {
        this._showSlashMenu(slashMatch[1], block);
        return;
      }
    }

    let tNode = sel.anchorNode;
    let tOff = sel.anchorOffset;
    if (tNode.nodeType === Node.ELEMENT_NODE && tOff > 0) {
      const prev = tNode.childNodes[tOff - 1];
      if (prev && prev.nodeType === Node.TEXT_NODE) {
        tNode = prev;
        tOff = prev.nodeValue.length;
      }
    }

    if (tNode.nodeType === Node.TEXT_NODE) {
      const before = tNode.nodeValue.slice(0, tOff);
      const tagMatch = before.match(/(^|[^A-Za-z0-9_/#])#([^\s\u00a0#\[\]]{0,32})$/);
      if (tagMatch) {
        this._showSuggestions('tag', tagMatch[2], tNode, tOff - tagMatch[2].length - 1, tOff);
        return;
      }
      const wikiMatch = before.match(/\[\[([^\[\]]{0,30})$/);
      if (wikiMatch) {
        this._showSuggestions('wiki', wikiMatch[1], tNode, tOff - wikiMatch[1].length - 2, tOff);
        return;
      }
    }
    this.suggestEl.hidden = true;
  }

  _showSlashMenu(query, blockEl) {
    const q = query.toLowerCase();
    const commands = [
      { k: 'h1 标题1', label: 'H1 一级标题', run: () => this._replaceBlockWithCmd(blockEl, 'h1') },
      { k: 'h2 标题2', label: 'H2 二级标题', run: () => this._replaceBlockWithCmd(blockEl, 'h2') },
      { k: 'h3 标题3', label: 'H3 三级标题', run: () => this._replaceBlockWithCmd(blockEl, 'h3') },
      { k: 'table biaoge 表格', label: '⊞ 三列表格', run: () => this._replaceBlockWithCmd(blockEl, 'table') },
      { k: 'quote yinyong 引用', label: '❝ 引用块', run: () => this._replaceBlockWithCmd(blockEl, 'quote') },
      { k: 'code daima 代码', label: '<> 代码块', run: () => this._replaceBlockWithCmd(blockEl, 'codeblock') },
      { k: 'ul list 列表', label: '• 无序列表', run: () => this._replaceBlockWithCmd(blockEl, 'ul') },
      { k: 'date today 日期 时间', label: '📅 今日日期', run: () => {
        const d = new Date();
        blockEl.textContent = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} `;
        const r = document.createRange();
        r.selectNodeContents(blockEl);
        r.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        this._emitChange();
      }},
      { k: 'img image tupian 图片', label: '＋ 上传图片', run: () => { blockEl.innerHTML = '<br>'; this.fileInput.click(); } },
      { k: 'hr line 分割线', label: '― 分割线', run: () => this._replaceBlockWithCmd(blockEl, 'hr') },
    ].filter(c => !q || c.k.includes(q) || c.label.toLowerCase().includes(q));

    if (!commands.length) { this.suggestEl.hidden = true; return; }
    this._activeSugIdx = 0;
    this.suggestEl.innerHTML = `<div class="jje-sug-head">快捷指令 · ↑↓ 选择 · Enter 确认</div>`;
    commands.forEach((cmd, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'jje-sug-item' + (idx === 0 ? ' is-active' : '');
      const sp = document.createElement('span');
      sp.className = 'jje-sug-lbl';
      sp.textContent = cmd.label;
      btn.appendChild(sp);
      btn.addEventListener('mousedown', e => e.preventDefault());
      btn.addEventListener('click', () => { this.suggestEl.hidden = true; cmd.run(); });
      this.suggestEl.appendChild(btn);
    });
    this._positionSuggest(blockEl.getBoundingClientRect());
    this.suggestEl.scrollTop = 0;
    this.suggestEl.hidden = false;
  }

  _replaceBlockWithCmd(blockEl, cmd) {
    if (cmd === 'h1' || cmd === 'h2' || cmd === 'h3') {
      const h = document.createElement(cmd);
      h.innerHTML = '<br>';
      blockEl.replaceWith(h);
      this._placeCaretStart(h);
    } else if (cmd === 'quote') {
      const bq = document.createElement('blockquote');
      bq.innerHTML = '<br>';
      blockEl.replaceWith(bq);
      this._placeCaretStart(bq);
    } else if (cmd === 'ul') {
      const ul = document.createElement('ul');
      ul.innerHTML = '<li><br></li>';
      blockEl.replaceWith(ul);
      this._placeCaretStart(ul.firstElementChild);
    } else if (cmd === 'codeblock') {
      const pre = document.createElement('pre');
      pre.className = 'jj-codeblock';
      pre.innerHTML = '<code>\n</code>';
      const afterP = document.createElement('p');
      afterP.innerHTML = '<br>';
      blockEl.replaceWith(pre);
      pre.after(afterP);
      this._placeCaretStart(pre.firstElementChild);
    } else if (cmd === 'hr') {
      const hr = document.createElement('hr');
      const afterP = document.createElement('p');
      afterP.innerHTML = '<br>';
      blockEl.replaceWith(hr);
      hr.after(afterP);
      this._placeCaretStart(afterP);
    } else if (cmd === 'table') {
      this._insertTableNode(blockEl);
    }
    this._emitChange();
  }

  _insertTableNode(anchorBlock) {
    const wrap = document.createElement('div');
    wrap.className = 'jj-table-wrap';
    wrap.innerHTML =
      `<div class="jj-tbl-tools" contenteditable="false"><button type="button" data-tbl="add-row">＋加行</button><button type="button" data-tbl="add-col">＋加列</button><button type="button" data-tbl="del-row">－删末行</button></div>` +
      `<table class="jj-table"><thead><tr><th>列 1</th><th>列 2</th><th>列 3</th></tr></thead>` +
      `<tbody><tr><td><br></td><td><br></td><td><br></td></tr><tr><td><br></td><td><br></td><td><br></td></tr></tbody></table>`;
    const afterP = document.createElement('p');
    afterP.innerHTML = '<br>';
    if (anchorBlock && !(anchorBlock.textContent || '').replace(/^\//, '').trim()) anchorBlock.replaceWith(wrap);
    else if (anchorBlock) anchorBlock.after(wrap);
    else this.richEl.appendChild(wrap);
    wrap.after(afterP);
    this._placeCaretStart(wrap.querySelector('tbody td'));
  }

  _fuzzyMatchScore(queryLow, targetLow) {
    if (!queryLow) return -1;
    if (targetLow === queryLow) return 1000;
    if (targetLow.startsWith(queryLow)) return 800 - targetLow.length;
    if (targetLow.includes('/' + queryLow)) return 700 - targetLow.length;
    const subIdx = targetLow.indexOf(queryLow);
    if (subIdx >= 0) return 550 - subIdx * 4 - targetLow.length;
    // 顺序字符模糊匹配（如输入 #静资 可匹配 #静读/资本之道）
    let qi = 0;
    let firstPos = -1;
    let lastPos = -1;
    for (let ti = 0; ti < targetLow.length && qi < queryLow.length; ti++) {
      if (targetLow[ti] === queryLow[qi]) {
        if (firstPos < 0) firstPos = ti;
        lastPos = ti;
        qi++;
      }
    }
    if (qi === queryLow.length) {
      const span = lastPos - firstPos + 1;
      return Math.max(50, 320 - (span - queryLow.length) * 12 - firstPos * 3);
    }
    return -1;
  }

  _showSuggestions(kind, query, textNode, replaceStart, replaceEnd, isSource = false) {
    const { tags = [], quickPinned = [], quickRecent = [], notes = [] } = this.getSuggestions() || {};
    const q = String(query || '').trim().toLowerCase();
    let list = [];

    if (kind === 'tag') {
      if (!q) {
        // 一输入 # 即展示四大固定核心标签 + 1~2 个最近经常使用的个人标签
        const pinnedItems = quickPinned.map(item => ({
          tagName: item.name,
          label: '#' + item.name,
          count: item.count || 0,
          metaText: item.count > 0 ? String(item.count) : '',
          value: '#' + item.name + ' ',
          dividerBefore: false,
        }));
        const recentItems = quickRecent.map((item, idx) => ({
          tagName: item.name,
          label: '#' + item.name,
          count: item.count || 0,
          metaText: item.count > 0 ? `近期 · ${item.count}` : '近期',
          value: '#' + item.name + ' ',
          dividerBefore: idx === 0 && pinnedItems.length > 0,
        }));
        list = [...pinnedItems, ...recentItems];
      } else {
        const quickBoostSet = new Set([
          ...quickPinned.map(x => x.name),
          ...quickRecent.map(x => x.name),
        ]);
        const normTags = tags.map(t => typeof t === 'string' ? { name: t, count: 0 } : t);
        const seenNames = new Set(normTags.map(t => t.name));
        for (const qp of quickPinned) {
          if (qp?.name && !seenNames.has(qp.name)) {
            seenNames.add(qp.name);
            normTags.push({ name: qp.name, count: qp.count || 0 });
          }
        }
        const scored = [];
        for (const item of normTags) {
          const low = item.name.toLowerCase();
          const fScore = this._fuzzyMatchScore(q, low);
          if (fScore > 0) {
            const boost = quickBoostSet.has(item.name) ? 16 : 0;
            scored.push({ item, score: fScore + Math.min(80, Math.log2(1 + (item.count || 0)) * 8) + boost });
          }
        }
        scored.sort((a, b) => b.score - a.score || (b.item.count || 0) - (a.item.count || 0));
        list = scored.slice(0, 10).map(({ item }) => ({
          tagName: item.name,
          label: '#' + item.name,
          count: item.count || 0,
          metaText: item.count > 0 ? String(item.count) : '',
          value: '#' + item.name + ' ',
        }));
      }
    } else {
      const starts = [];
      const contains = [];
      for (const n of notes) {
        const low = n.toLowerCase();
        if (!q || low.startsWith(q)) starts.push(n);
        else if (low.includes(q)) contains.push(n);
      }
      list = [...starts, ...contains].slice(0, 20).map(n => ({
        label: '📄 ' + n,
        count: 0,
        value: `[[${n}]] `,
      }));
    }

    if (!list.length) { this.suggestEl.hidden = true; return; }
    this._activeSugIdx = 0;
    const headTitle = kind === 'tag'
      ? (!q ? '常用与近期标签 · ↑↓ 切换 · Enter 确认' : '选择标签 · ↑↓ 切换 · Enter 确认')
      : '引用文稿 · ↑↓ 切换 · Enter 确认';
    this.suggestEl.innerHTML = `<div class="jje-sug-head">${headTitle}</div>`;

    list.forEach((it, idx) => {
      if (it.dividerBefore) {
        const sep = document.createElement('div');
        sep.className = 'jje-sug-sep';
        this.suggestEl.appendChild(sep);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'jje-sug-item' + (idx === 0 ? ' is-active' : '');
      const lblSpan = document.createElement('span');
      lblSpan.className = 'jje-sug-lbl';
      lblSpan.textContent = it.label;
      btn.appendChild(lblSpan);
      const rightMeta = it.metaText !== undefined ? it.metaText : (it.count > 0 ? String(it.count) : '');
      if (rightMeta) {
        const cntSpan = document.createElement('span');
        cntSpan.className = 'jje-sug-cnt';
        cntSpan.textContent = rightMeta;
        btn.appendChild(cntSpan);
      }
      btn.addEventListener('mousedown', e => e.preventDefault());
      btn.addEventListener('click', () => {
        if (kind === 'tag' && it.tagName) this.onPickTag?.(it.tagName);
        if (isSource) {
          const ta = this.srcEl;
          ta.focus();
          ta.setRangeText(it.value, replaceStart, replaceEnd, 'end');
          this._markdownCache = ta.value;
          this.suggestEl.hidden = true;
          this.onChange(this._markdownCache);
          return;
        }
        if (kind === 'tag' && it.tagName) {
          this._insertTagPillAtRange(it.tagName, textNode, replaceStart, replaceEnd);
          return;
        }
        const val = textNode.nodeValue || '';
        const tail = val.slice(replaceEnd);
        const inserted = (!tail && it.value.endsWith(' ')) ? (it.value.slice(0, -1) + '\u00a0') : it.value;
        textNode.nodeValue = val.slice(0, replaceStart) + inserted + tail;
        const pos = replaceStart + inserted.length;
        this.richEl.focus({ preventScroll: true });
        const r = document.createRange();
        r.setStart(textNode, Math.min(pos, textNode.nodeValue.length));
        r.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        this.suggestEl.hidden = true;
        this._emitChange();
      });
      this.suggestEl.appendChild(btn);
    });

    let anchorRect = null;
    if (!isSource && textNode) {
      try {
        const r = document.createRange();
        r.setStart(textNode, Math.max(0, Math.min(replaceStart, textNode.nodeValue.length)));
        r.setEnd(textNode, Math.max(0, Math.min(replaceEnd, textNode.nodeValue.length)));
        anchorRect = r.getBoundingClientRect();
      } catch { }
    }
    this._positionSuggest(anchorRect);
    this.suggestEl.scrollTop = 0;
    this.suggestEl.hidden = false;
  }

  async _compressIfHugePhoto(file) {
    if (!file.type.startsWith('image/') || file.type === 'image/gif' || file.type === 'image/svg+xml') return file;
    if (file.size <= 3.5 * 1024 * 1024) return file;
    try {
      const bmp = await createImageBitmap(file);
      const maxDim = 2048;
      let { width, height } = bmp;
      if (width <= maxDim && height <= maxDim && file.size <= 5 * 1024 * 1024) { bmp.close?.(); return file; }
      if (width > maxDim || height > maxDim) {
        const ratio = Math.min(maxDim / width, maxDim / height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(bmp, 0, 0, width, height);
      bmp.close?.();
      const blob = await new Promise(res => canvas.toBlob(res, 'image/webp', 0.86));
      if (blob && blob.size < file.size) {
        return new File([blob], (file.name || 'photo').replace(/\.\w+$/, '') + '.webp', { type: 'image/webp' });
      }
    } catch { }
    return file;
  }

  async _ingestImageUrlToTray(rawSrc, alt = '') {
    const s = String(rawSrc || '').trim();
    if (!s) return;
    const localMedia = s.match(/\/api\/media\/([a-f0-9]{16,64}\.(?:png|jpg|jpeg|webp|gif|svg|avif))(?:\?.*)?$/i);
    if (localMedia) {
      this.insertImage(`./api/media/${localMedia[1].toLowerCase()}`, alt);
      return;
    }
    if (/^data:image\//i.test(s) && this.onUploadImage) {
      const mData = s.match(/^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i);
      if (mData) {
        try {
          const mime = mData[1].toLowerCase();
          const bin = atob(mData[2].replace(/\s+/g, ''));
          const u8 = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
          const ext = (mime.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') || 'png';
          const file = new File([u8], `paste.${ext}`, { type: mime });
          await this._handleImageFile(file);
          return;
        } catch { }
      }
    }
    if (/^(?:blob:|https?:\/\/)/i.test(s) && this.onUploadImage) {
      try {
        const resp = await fetch(s);
        if (resp.ok) {
          const blob = await resp.blob();
          if (blob && (!blob.type || blob.type.startsWith('image/'))) {
            const ext = (blob.type.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '');
            const file = new File([blob], `paste.${ext || 'png'}`, { type: blob.type || 'image/png' });
            await this._handleImageFile(file);
            return;
          }
        }
      } catch { }
    }
    const clean = window.JingJiMarkdown.safeUrl(s);
    if (clean) this.insertImage(clean, alt);
  }

  _rescueStrayInlineImages() {
    if (!this.richEl) return;
    const strayNodes = [...this.richEl.querySelectorAll('figure.jj-figure, img')];
    if (!strayNodes.length) return;
    let movedSync = false;
    for (const node of strayNodes) {
      if (!this.richEl.contains(node)) continue;
      const imgEl = node.tagName === 'IMG' ? node : node.querySelector('img');
      const src = (node.getAttribute?.('data-src') || imgEl?.getAttribute('src') || '').trim();
      const alt = (node.getAttribute?.('data-alt') || imgEl?.getAttribute('alt') || '').trim();
      const parentP = node.parentElement;
      node.remove();
      if (parentP && parentP !== this.richEl && /^(P|DIV)$/i.test(parentP.tagName) && !parentP.textContent.trim() && !parentP.children.length) {
        parentP.remove();
      }
      if (src) {
        const localMedia = src.match(/\/api\/media\/([a-f0-9]{16,64}\.(?:png|jpg|jpeg|webp|gif|svg|avif))(?:\?.*)?$/i);
        if (localMedia) {
          const asset = localMedia[1].toLowerCase();
          this._mediaItems.push({ kind: 'image', src: `./api/media/${asset}`, alt, asset });
          movedSync = true;
        } else {
          this._ingestImageUrlToTray(src, alt);
        }
      }
    }
    if (!this.richEl.children.length && !(this.richEl.textContent || '').trim()) {
      this.richEl.innerHTML = '<p><br></p>';
    }
    if (movedSync) this._renderMediaTray();
  }

  _renderMediaTray() {
    if (!this.mediaTrayEl) return;
    if (this.mode === 'source' || (!this._mediaItems.length && this._uploadingCount <= 0)) {
      this.mediaTrayEl.hidden = true;
      this.mediaTrayEl.innerHTML = '';
      return;
    }
    const esc = window.JingJiMarkdown.escHtml;
    const isCloudStandalone = !!window.JingJiCloud?.isStandalone;
    const imgCells = [];
    const audioBoxes = [];
    let imgIdx = 0;

    this._mediaItems.forEach((it, itemIdx) => {
      const cachedBlob = (isCloudStandalone && it.src) ? (window.JingJiCloud?.peekCachedMediaUrl?.(it.src) || '') : '';
      const finalSrc = cachedBlob || it.src;
      const hydratedAttr = cachedBlob ? ' data-hydrated="1"' : '';
      const dataAsset = it.asset ? ` data-asset="${esc(it.asset)}"` : '';
      if (it.kind === 'audio') {
        audioBoxes.push(
          `<div class="jje-audio-row">` +
          `<div class="jj-audio-box" data-audio-src="${esc(it.src)}" data-audio-label="${esc(it.label || '🎙 语音备忘录')}">` +
          `<span class="jj-audio-lbl">${esc(it.label || '🎙 语音备忘录')}</span>` +
          `<audio controls preload="none" src="${esc(finalSrc)}"${dataAsset}${hydratedAttr}></audio>` +
          `</div>` +
          `<button type="button" class="jje-media-del is-audio-del" data-del-idx="${itemIdx}" title="移除语音" aria-label="移除语音">✕</button>` +
          `</div>`
        );
      } else {
        const curImgIdx = imgIdx++;
        imgCells.push(
          `<div class="jje-media-cell" data-item-idx="${itemIdx}" data-img-idx="${curImgIdx}" title="点击查看大图">` +
          `<img src="${esc(finalSrc)}" alt="${esc(it.alt || '')}" draggable="false" loading="lazy"${dataAsset}${hydratedAttr}/>` +
          `<button type="button" class="jje-media-del" data-del-idx="${itemIdx}" title="移除图片" aria-label="移除图片">✕</button>` +
          `</div>`
        );
      }
    });

    for (let u = 0; u < this._uploadingCount; u++) {
      imgCells.push(`<div class="jje-media-cell is-uploading" aria-busy="true"><span class="jje-media-spin">上传中…</span></div>`);
    }

    const totalImgCells = imgCells.length;
    const gridHtml = totalImgCells
      ? `<div class="jje-media-grid" data-count="${totalImgCells}">${imgCells.join('')}</div>`
      : '';
    const audioHtml = audioBoxes.length
      ? `<div class="jje-audio-list">${audioBoxes.join('')}</div>`
      : '';

    this.mediaTrayEl.innerHTML = gridHtml + audioHtml;
    this.mediaTrayEl.hidden = false;
    if (isCloudStandalone) {
      requestAnimationFrame(() => window.JingJiCloud?.hydrateVisibleImages?.());
    }
  }

  async _handleImageFile(rawFile) {
    if (!this.onUploadImage) return;
    this._uploadingCount++;
    this._renderMediaTray();
    try {
      const file = await this._compressIfHugePhoto(rawFile);
      const res = await this.onUploadImage(file);
      if (res && res.url) this.insertImage(res.url, '');
    } catch (err) {
      window.JingJiToast?.show?.('图片上传失败：' + (err.message || err), 3200);
    } finally {
      this._uploadingCount = Math.max(0, this._uploadingCount - 1);
      this._renderMediaTray();
    }
  }

  insertImage(url, alt = '') {
    const cleanUrl = window.JingJiMarkdown.safeUrl(url);
    if (!cleanUrl) return;
    if (this.mode === 'source') {
      const ta = this.srcEl;
      const base = ta.value.replace(/\s+$/, '');
      ta.value = (base ? base + '\n\n' : '') + `![${alt}](${cleanUrl})`;
      this._markdownCache = ta.value;
      this.onChange(this._markdownCache);
      return;
    }
    const assetMatch = cleanUrl.match(/\/api\/media\/([^/?#]+)$/);
    const assetName = assetMatch ? assetMatch[1] : '';
    this._mediaItems.push({ kind: 'image', src: cleanUrl, alt: alt || '', asset: assetName });
    this._renderMediaTray();
    this._emitChange();
  }

  execCommand(cmd) {
    if (cmd === 'source') { this.toggleSourceMode(); return; }
    if (cmd === 'image') { this.fileInput.click(); return; }
    if (this.mode === 'source') { this._execSourceWrap(cmd); return; }

    this.richEl.focus();
    if (cmd === 'bold') document.execCommand('bold');
    else if (cmd === 'italic') document.execCommand('italic');
    else if (cmd === 'strike') document.execCommand('strikeThrough');
    else if (cmd === 'highlight') {
      const txt = window.getSelection()?.toString() || '重点内容';
      document.execCommand('insertHTML', false, `<mark>${window.JingJiMarkdown.escHtml(txt)}</mark>&nbsp;`);
    } else if (cmd === 'code') {
      const txt = window.getSelection()?.toString() || 'code';
      document.execCommand('insertHTML', false, `<code>${window.JingJiMarkdown.escHtml(txt)}</code>&nbsp;`);
    } else if (cmd === 'h1' || cmd === 'h2' || cmd === 'h3') {
      document.execCommand('formatBlock', false, cmd.toUpperCase());
    } else if (cmd === 'quote') {
      document.execCommand('formatBlock', false, 'BLOCKQUOTE');
    } else if (cmd === 'ul') {
      document.execCommand('insertUnorderedList');
    } else if (cmd === 'ol') {
      document.execCommand('insertOrderedList');
    } else if (cmd === 'hr') {
      document.execCommand('insertHTML', false, '<hr/><p><br></p>');
    } else if (cmd === 'table') {
      this._insertTableNode(this._currentBlock());
    } else if (cmd === 'tag') {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !this.richEl.contains(sel.anchorNode)) {
        const target = this.richEl.lastElementChild || this.richEl;
        const r = document.createRange();
        r.selectNodeContents(target);
        r.collapse(false);
        sel?.removeAllRanges();
        sel?.addRange(r);
      }
      let tNode = sel?.anchorNode;
      let tOff = sel?.anchorOffset ?? 0;
      let afterChip = false;
      if (tNode && tNode.nodeType === Node.ELEMENT_NODE && tOff > 0) {
        const prev = tNode.childNodes[tOff - 1];
        if (prev && prev.nodeType === Node.TEXT_NODE) {
          tNode = prev;
          tOff = prev.nodeValue.length;
        } else if (prev && prev.nodeType === Node.ELEMENT_NODE && prev.classList?.contains('jj-tag-chip')) {
          afterChip = true;
        }
      } else if (tNode && tNode.nodeType === Node.TEXT_NODE && tOff === 0 && tNode.previousSibling?.classList?.contains?.('jj-tag-chip')) {
        afterChip = true;
      }
      let needSpace = afterChip;
      if (!needSpace && sel && sel.isCollapsed && tNode?.nodeType === Node.TEXT_NODE && tOff > 0) {
        const prevCh = tNode.nodeValue[tOff - 1];
        if (prevCh && !/[\s\u00a0，。；：！？、（）()\[\]>*]/.test(prevCh)) needSpace = true;
      }
      const insTxt = needSpace ? ' #' : '#';
      if (afterChip && sel && sel.rangeCount) {
        const r = sel.getRangeAt(0);
        const tn = document.createTextNode(insTxt);
        r.insertNode(tn);
        r.setStart(tn, tn.nodeValue.length);
        r.collapse(true);
        sel.removeAllRanges();
        sel.addRange(r);
      } else {
        document.execCommand('insertText', false, insTxt);
      }
      this._handleLiveInput();
    } else if (cmd === 'wikilink') {
      document.execCommand('insertText', false, '[[');
      this._handleLiveInput();
    }
    this._emitChange();
  }

  _execSourceWrap(cmd) {
    const ta = this.srcEl;
    ta.focus();
    const s = ta.selectionStart ?? 0;
    const e = ta.selectionEnd ?? s;
    const sel = ta.value.slice(s, e);
    const map = {
      bold: `**${sel || '粗体'}**`,
      italic: `*${sel || '斜体'}*`,
      strike: `~~${sel || '删除'}~~`,
      highlight: `==${sel || '高亮'}==`,
      code: `\`${sel || 'code'}\``,
      h1: `# ${sel}`,
      h2: `## ${sel}`,
      h3: `### ${sel}`,
      quote: `> ${sel}`,
      ul: `- ${sel}`,
      ol: `1. ${sel}`,
      table: `\n| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |\n`,
      hr: `\n---\n`,
      tag: `#${sel}`,
      wikilink: `[[${sel}]]`,
    };
    let rep = map[cmd] || '';
    if (!rep) return;
    if (cmd === 'tag' && s === e && s > 0) {
      const prevCh = ta.value[s - 1];
      if (prevCh && !/[\s，。；：！？、（）()\[\]>*\n]/.test(prevCh)) rep = ' ' + rep;
    }
    ta.setRangeText(rep, s, e, 'end');
    this._markdownCache = ta.value;
    this._handleSourceInput();
    this.onChange(this._markdownCache);
  }

  _composeFullMarkdown() {
    const bodyMd = window.JingJiMarkdown.htmlToMd(this.richEl);
    const mediaMd = (this._mediaItems || []).map(it =>
      it.kind === 'audio'
        ? `[${it.label || '🎙 语音备忘录'}](${it.src})`
        : `![${it.alt || ''}](${it.src})`
    ).join('\n\n');
    return [bodyMd, mediaMd].filter(Boolean).join('\n\n').trim();
  }

  toggleSourceMode() {
    const btn = this.toolbar.querySelector('[data-cmd="source"]');
    if (this.mode === 'wysiwyg') {
      const md = this.getMarkdown();
      this.mode = 'source';
      this.srcEl.value = md;
      this.richEl.hidden = true;
      this.srcEl.hidden = false;
      if (this.mediaTrayEl) this.mediaTrayEl.hidden = true;
      this.suggestEl.hidden = true;
      btn?.classList.add('is-active');
      this.srcEl.focus();
    } else {
      const md = this.srcEl.value;
      this.mode = 'wysiwyg';
      this.srcEl.hidden = true;
      this.richEl.hidden = false;
      btn?.classList.remove('is-active');
      this.setMarkdown(md, { silent: true });
      this.richEl.focus();
    }
  }

  _refreshEmptyState() {
    const empty = this.mode === 'wysiwyg'
      ? (!(this.richEl.textContent || '').trim() && !this.richEl.querySelector('img,hr,ul,ol,pre,table,audio'))
      : !this.srcEl.value.trim();
    this.richEl.classList.toggle('is-empty', empty);
  }

  _emitChange() {
    this._refreshEmptyState();
    if (this._suppressChange) return;
    this._markdownCache = this._composeFullMarkdown();
    this.onChange(this._markdownCache);
  }

  getMarkdown() {
    if (this.mode === 'source') return this.srcEl.value.trim();
    return this._composeFullMarkdown();
  }

  setMarkdown(md, { silent = false } = {}) {
    this._suppressChange = true;
    const rawMd = String(md || '');
    const { bodyMd, mediaItems } = window.JingJiMarkdown.splitBodyAndMediaForEditor(rawMd);
    this._mediaItems = mediaItems;
    this._markdownCache = rawMd;
    this.srcEl.value = rawMd;
    this.richEl.innerHTML = bodyMd
      ? window.JingJiMarkdown.mdToHtml(bodyMd, { forEditor: true })
      : '<p><br></p>';
    this._ensureTagChipsHaveTrailingSpace();
    this._renderMediaTray();
    this._refreshEmptyState();
    this._suppressChange = false;
    if (!silent) this.onChange(this.getMarkdown());
  }

  setPlaceholder(text) {
    this.placeholder = String(text || '开始输入…');
    if (this.richEl) this.richEl.setAttribute('data-placeholder', this.placeholder);
  }

  clear() { this.setMarkdown('', { silent: true }); }
  focus() { if (this.mode === 'source') this.srcEl.focus(); else this.richEl.focus(); }
  focusEnd() {
    if (this.mode === 'source') {
      this.srcEl.focus();
      const len = this.srcEl.value.length;
      this.srcEl.setSelectionRange(len, len);
      return;
    }
    this.richEl.focus({ preventScroll: true });
    let last = this.richEl.lastElementChild || this.richEl;
    if (last && /^(FIGURE|PRE|HR|DIV)$/i.test(last.tagName) && !last.isContentEditable) {
      const p = document.createElement('p');
      p.innerHTML = '<br>';
      this.richEl.appendChild(p);
      last = p;
    }
    const r = document.createRange();
    const children = [...last.childNodes];
    let targetNode = null;
    for (let i = children.length - 1; i >= 0; i--) {
      const ch = children[i];
      if (ch.nodeType === Node.ELEMENT_NODE && ch.tagName === 'BR') continue;
      targetNode = ch;
      break;
    }
    if (!targetNode) {
      r.setStart(last, 0);
    } else if (targetNode.nodeType === Node.TEXT_NODE) {
      r.setStart(targetNode, targetNode.nodeValue.length);
    } else if (targetNode.nodeType === Node.ELEMENT_NODE && targetNode.classList?.contains('jj-tag-chip')) {
      if (!targetNode.nextSibling) targetNode.after(document.createElement('br'));
      r.setStartAfter(targetNode);
    } else {
      r.selectNodeContents(targetNode);
      r.collapse(false);
    }
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    this.richEl.scrollTop = this.richEl.scrollHeight;
  }
};
