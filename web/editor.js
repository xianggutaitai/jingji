/* ══════════════ 静记 · 所见即所得 + Markdown 双模编辑器 2.0 (editor.js) ══════════════
 * 特性：
 * 1. 默认「所见即所得」富排版编辑，完美兼容中文拼音输入法（compositionstart/end 保护）。
 * 2. 实时 Markdown 快捷规则：`# / ## / ### ` 标题、`- / 1. ` 列表、`- [ ] / [] ` 待办、
 *    `> ` 引用、`---` 分割线、```` ``` ```` 代码块（支持 Tab 缩进与一键复制代码）。
 * 3. 原生支持 GFM 表格渲染与可视化增删行列（Tab 跳格，无损还原 Markdown 表格）。
 * 4. 行首输入 `/` 唤起斜杠命令面板（方向键选择、回车即插）。
 * 5. 图片支持 Ctrl+V 粘贴、手机拍照压缩上传，电脑端自带「🔍 识字 (OCR)」提取图中文字。
 */
'use strict';

window.JingJiMarkdown = (() => {
  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function normalizeMediaSrc(src) {
    const s = String(src || '').trim();
    const m = s.match(/(?:\.\/|\/)?api\/media\/([a-f0-9]{16,64}\.[a-z0-9]{2,5})/i);
    if (m) return `./api/media/${m[1].toLowerCase()}`;
    return s;
  }

  function renderInline(raw, opts = {}) {
    if (!raw) return '';
    const tokens = [];
    const stash = html => {
      const idx = tokens.length;
      tokens.push(html);
      return `\x01T${idx}\x02`;
    };

    let s = String(raw);
    s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${escHtml(code)}</code>`));

    s = s.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (_, alt, url) => {
      const norm = normalizeMediaSrc(url);
      const assetMatch = norm.match(/\/api\/media\/([^/?#]+)$/);
      const dataAsset = assetMatch ? ` data-asset="${escHtml(assetMatch[1])}"` : '';
      return stash(`<img class="jj-inline-img" src="${escHtml(norm)}" alt="${escHtml(alt)}" loading="lazy"${dataAsset}/>`);
    });

    s = s.replace(/\[([^\]]+)\]\(([^)\n]+)\)/g, (_, label, url) => {
      return stash(`<a href="${escHtml(url.trim())}" target="_blank" rel="noopener">${escHtml(label)}</a>`);
    });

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

    if (opts.interactiveTags) {
      s = s.replace(
        /(^|[\s，。；：！？、（）()\[\]])#([^\s#，。；：！？、（）()\[\]&<>`"'.,;!?]{1,40})/g,
        (full, pre, tag) => {
          if (/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(tag) && !/^\d+$/.test(tag)) return full;
          const cleanTag = tag.replace(/^\/+|\/+$/g, '');
          if (!cleanTag) return full;
          return `${pre}<span class="jj-tag-chip" data-tag="${cleanTag}">#${cleanTag}</span>`;
        }
      );
    }

    if (opts.autoLinkUrls) {
      s = s.replace(/(^|[\s(])((https?:\/\/)[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
    }

    if (opts.highlightQuery) {
      const q = String(opts.highlightQuery).trim();
      if (q) {
        const escapedQ = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(${escapedQ})`, 'gi');
        s = s.split(/(<[^>]+>)/g).map(part => part.startsWith('<') ? part : part.replace(re, '<mark class="jj-search-hit">$1</mark>')).join('');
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
    if (!text.trim()) {
      return opts.forEditor ? '<p><br></p>' : '';
    }
    const lines = text.split('\n');
    const out = [];
    let i = 0;
    let taskIndex = 0;

    while (i < lines.length) {
      const line = lines[i];

      // HTML 注释（如静读划线同步区标记）在展示时隐藏，在编辑器中保留隐藏占位以防丢失
      if (/^<!--[\s\S]*?-->$/.test(line.trim())) {
        if (opts.forEditor) {
          out.push(`<div class="jj-SyncMarker" contenteditable="false" data-comment="${escHtml(line.trim())}" hidden></div>`);
        }
        i++;
        continue;
      }

      // 代码围栏 ```lang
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

      // GFM 表格识别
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

      // 独立图片行 ![alt](url)
      const soloImg = line.trim().match(/^!\[([^\]]*)\]\(([^)\n]+)\)\s*$/);
      if (soloImg) {
        const alt = soloImg[1];
        const norm = normalizeMediaSrc(soloImg[2]);
        const assetMatch = norm.match(/\/api\/media\/([^/?#]+)$/);
        const assetName = assetMatch ? assetMatch[1] : '';
        const dataAsset = assetName ? ` data-asset="${escHtml(assetName)}"` : '';
        const capHtml = alt ? `<figcaption>${escHtml(alt)}</figcaption>` : '';
        const canOcr = assetName && window.JingJiApp?.canOcr?.();
        if (opts.forEditor) {
          out.push(
            `<figure class="jj-figure" contenteditable="false" data-src="${escHtml(norm)}" data-alt="${escHtml(alt)}">` +
            `<img src="${escHtml(norm)}" alt="${escHtml(alt)}" loading="lazy"${dataAsset}/>` +
            `<div class="jj-fig-bar">` +
            (canOcr ? `<button type="button" class="jj-fig-ocr" data-asset="${escHtml(assetName)}" title="调用 Windows 离线 OCR 提取图中文字">🔍 识字</button>` : '') +
            `<button type="button" class="jj-fig-del" title="移除图片">✕</button>` +
            `</div>` +
            capHtml +
            `</figure>`
          );
        } else {
          out.push(
            `<figure class="jj-figure">` +
            `<img class="jj-zoomable" src="${escHtml(norm)}" alt="${escHtml(alt)}" loading="lazy"${dataAsset}/>` +
            (canOcr ? `<div class="jj-fig-bar"><button type="button" class="jj-fig-ocr" data-asset="${escHtml(assetName)}" title="提取并复制图中文字">🔍 识字</button></div>` : '') +
            capHtml +
            `</figure>`
          );
        }
        i++;
        continue;
      }

      // 引用块 >
      if (/^>\s?/.test(line)) {
        const qLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          qLines.push(lines[i].replace(/^>\s?/, ''));
          i++;
        }
        out.push(`<blockquote>${qLines.map(ql => renderInline(ql, opts)).join('<br/>') || '<br/>'}</blockquote>`);
        continue;
      }

      // 任务列表与无序列表
      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        let allTasks = true;
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          const rawItem = lines[i].replace(/^\s*[-*+]\s+/, '');
          const tm = rawItem.match(/^\[([ xX])\]\s*(.*)$/);
          if (tm) {
            const checked = tm[1].toLowerCase() === 'x';
            const tIdx = taskIndex++;
            items.push(
              `<li class="jj-task-item${checked ? ' is-done' : ''}" data-task="${checked ? '1' : '0'}" data-line="${i}" data-task-idx="${tIdx}">` +
              `<input type="checkbox" class="jj-task-chk" ${checked ? 'checked' : ''} data-line="${i}" contenteditable="false"/>` +
              `<span class="jj-task-body">${renderInline(tm[2], opts) || (opts.forEditor ? '<br>' : '')}</span>` +
              `</li>`
            );
          } else {
            allTasks = false;
            items.push(`<li>${renderInline(rawItem, opts) || (opts.forEditor ? '<br>' : '')}</li>`);
          }
          i++;
        }
        out.push(`<ul class="${allTasks ? 'jj-task-list' : ''}">${items.join('')}</ul>`);
        continue;
      }

      // 有序列表
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          const rawItem = lines[i].replace(/^\s*\d+\.\s+/, '');
          items.push(`<li>${renderInline(rawItem, opts) || (opts.forEditor ? '<br>' : '')}</li>`);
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
      out.push(`<p>${pLines.join('<br/>')}</p>`);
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
    if (tag === 'input' && node.type === 'checkbox') return '';
    if (tag === 'button' || node.classList.contains('jj-fig-bar') || node.classList.contains('jj-tbl-tools')) return '';

    if (node.classList.contains('jj-wikilink')) {
      const t = node.getAttribute('data-wikilink') || node.textContent.replace(/^📄\s*/, '').trim();
      return `[[${t}]]`;
    }
    if (node.classList.contains('jj-tag-chip')) {
      const t = node.getAttribute('data-tag') || node.textContent.replace(/^#/, '').trim();
      return `#${t}`;
    }
    if (tag === 'img') {
      const src = normalizeMediaSrc(node.getAttribute('src') || '');
      const alt = node.getAttribute('alt') || '';
      return src ? `![${alt}](${src})` : '';
    }

    const inner = [...node.childNodes].map(serializeInlineNode).join('');
    if (!inner && tag !== 'code') return '';
    if (tag === 'strong' || tag === 'b') return `**${inner}**`;
    if (tag === 'em' || tag === 'i') return `*${inner}*`;
    if (tag === 'del' || tag === 's' || tag === 'strike') return `~~${inner}~~`;
    if (tag === 'mark') return node.classList.contains('jj-search-hit') ? inner : `==${inner}==`;
    if (tag === 'code') return `\`${node.textContent}\``;
    if (tag === 'a') {
      const href = node.getAttribute('href') || '';
      return href ? `[${inner}](${href})` : inner;
    }
    return inner;
  }

  function serializeChildrenInline(el) {
    return [...el.childNodes].map(serializeInlineNode).join('').replace(/\n+$/g, '');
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
        const src = normalizeMediaSrc(node.getAttribute('data-src') || img?.getAttribute('src') || '');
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
          const chk = li.querySelector('input[type="checkbox"]');
          const isTask = chk !== null || li.hasAttribute('data-task');
          const checked = chk ? chk.checked : li.getAttribute('data-task') === '1';
          const bodyHolder = li.querySelector('.jj-task-body') || li;
          const itemTxt = serializeChildrenInline(bodyHolder).replace(/\n+/g, ' ').trim();
          if (isTask) listLines.push(`- [${checked ? 'x' : ' '}] ${itemTxt}`);
          else if (tag === 'ol') listLines.push(`${idx++}. ${itemTxt}`);
          else listLines.push(`- ${itemTxt}`);
        }
        if (listLines.length) blocks.push(listLines.join('\n'));
        return;
      }

      if (tag === 'p' || tag === 'div') {
        const hasBlockChild = [...node.children].some(ch =>
          /^(p|div|h[1-4]|ul|ol|blockquote|pre|figure|hr|table)$/i.test(ch.tagName)
        );
        if (hasBlockChild) {
          for (const ch of node.childNodes) walkBlock(ch);
          return;
        }
        const onlyImg = node.children.length === 1 && node.children[0].tagName === 'IMG' && !node.textContent.trim();
        if (onlyImg) {
          const img = node.children[0];
          const src = normalizeMediaSrc(img.getAttribute('src') || '');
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

  function toggleTaskAtLine(md, lineIndex, checked) {
    const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
    if (lineIndex >= 0 && lineIndex < lines.length) {
      lines[lineIndex] = lines[lineIndex].replace(
        /^(\s*[-*+]\s+\[)[ xX](\])/,
        `$1${checked ? 'x' : ' '}$2`
      );
    }
    return lines.join('\n');
  }

  function extractAllTasks(notes) {
    const tasks = [];
    for (const n of (notes || [])) {
      if (n.trashed) continue;
      const lines = String(n.content || '').replace(/\r\n/g, '\n').split('\n');
      let inCode = false;
      lines.forEach((ln, idx) => {
        if (/^```/.test(ln)) { inCode = !inCode; return; }
        if (inCode) return;
        const m = ln.match(/^\s*[-*+]\s+\[([ xX])\]\s*(.+)$/);
        if (m) {
          tasks.push({
            noteId: n.id,
            noteKind: n.kind || 'memo',
            noteTitle: n.title || (n.excerpt || '').slice(0, 28) || '速记',
            lineIndex: idx,
            checked: m[1].toLowerCase() === 'x',
            text: m[2].trim(),
            mt: n.mt || 0,
          });
        }
      });
    }
    return tasks;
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

  return { mdToHtml, htmlToMd, renderCardHtml, toggleTaskAtLine, extractAllTasks, extractHeadings, escHtml };
})();


/* ══════════════════════ JingJiEditor 实例类 2.0 ══════════════════════ */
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

    this.mode = 'wysiwyg';
    this.isComposing = false;
    this._suppressChange = false;
    this._markdownCache = '';
    this._activeSugIdx = 0;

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
    const tools = this.compact
      ? [
          { cmd: 'tag', label: '# 标签', title: '插入 #标签' },
          { cmd: 'task', label: '☑ 待办', title: '插入待办复选框' },
          { cmd: 'bold', label: 'B', title: '加粗 (Ctrl+B)', cls: 'is-bold' },
          { cmd: 'highlight', label: '高亮', title: '重点标记' },
          { cmd: 'image', label: '＋图片', title: '上传或粘贴截图 (Ctrl+V)' },
          { cmd: 'source', label: '源码', title: '切换 Markdown 源码 (Ctrl+/)', right: true },
        ]
      : [
          { cmd: 'h1', label: 'H1', title: '一级标题' },
          { cmd: 'h2', label: 'H2', title: '二级标题' },
          { cmd: 'h3', label: 'H3', title: '三级标题' },
          { sep: true },
          { cmd: 'bold', label: 'B', title: '加粗 (Ctrl+B)', cls: 'is-bold' },
          { cmd: 'italic', label: 'I', title: '斜体 (Ctrl+I)', cls: 'is-italic' },
          { cmd: 'highlight', label: '高亮', title: '荧光笔高亮' },
          { cmd: 'strike', label: 'S', title: '删除线', cls: 'is-strike' },
          { cmd: 'code', label: '<>', title: '行内代码' },
          { sep: true },
          { cmd: 'ul', label: '• 列表', title: '无序列表' },
          { cmd: 'ol', label: '1. 列表', title: '有序列表' },
          { cmd: 'task', label: '☑ 待办', title: '待办清单' },
          { cmd: 'table', label: '⊞ 表格', title: '插入三列表格' },
          { cmd: 'quote', label: '❝ 引用', title: '引用块' },
          { cmd: 'hr', label: '―', title: '分割线' },
          { sep: true },
          { cmd: 'tag', label: '#标签', title: '插入标签' },
          { cmd: 'wikilink', label: '[[双链]]', title: '引用其他笔记' },
          { cmd: 'image', label: '＋插图', title: '插入或粘贴图片 (Ctrl+V)' },
          { cmd: 'source', label: '源码', title: '切换纯 Markdown 源码视图 (Ctrl+/)', right: true },
        ];

    for (const t of tools) {
      if (t.sep) {
        const sp = document.createElement('span');
        sp.className = 'jje-sep';
        this.toolbar.appendChild(sp);
        continue;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'jje-tbtn' + (t.cls ? ' ' + t.cls : '') + (t.right ? ' is-right' : '');
      btn.dataset.cmd = t.cmd;
      btn.title = t.title || t.label;
      btn.textContent = t.label;
      this.toolbar.appendChild(btn);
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
    this.srcEl.placeholder = this.placeholder;
    this.srcEl.hidden = true;

    this.suggestEl = document.createElement('div');
    this.suggestEl.className = 'jje-suggest';
    this.suggestEl.hidden = true;

    this.wrap.append(this.toolbar, this.richEl, this.srcEl, this.suggestEl, this.fileInput);
    this.mountEl.appendChild(this.wrap);
  }

  _bindEvents() {
    this.toolbar.addEventListener('mousedown', e => {
      if (e.target.closest('button')) e.preventDefault();
    });
    this.toolbar.addEventListener('click', e => {
      const btn = e.target.closest('button[data-cmd]');
      if (btn) this.execCommand(btn.dataset.cmd);
    });

    this.fileInput.addEventListener('change', async () => {
      const files = [...(this.fileInput.files || [])];
      this.fileInput.value = '';
      for (const f of files) await this._handleImageFile(f);
    });

    this.richEl.addEventListener('compositionstart', () => { this.isComposing = true; });
    this.richEl.addEventListener('compositionend', () => {
      this.isComposing = false;
      this._handleLiveInput();
      this._emitChange();
    });

    this.richEl.addEventListener('input', () => {
      if (this.isComposing) return;
      this._handleLiveInput();
      this._emitChange();
    });

    this.richEl.addEventListener('click', async e => {
      const chk = e.target.closest('input.jj-task-chk');
      if (chk) {
        const li = chk.closest('li.jj-task-item');
        if (li) {
          li.dataset.task = chk.checked ? '1' : '0';
          li.classList.toggle('is-done', chk.checked);
          this._emitChange();
        }
        return;
      }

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

      const ocrBtn = e.target.closest('button.jj-fig-ocr');
      if (ocrBtn && this.onOcrImage) {
        const asset = ocrBtn.dataset.asset;
        const fig = ocrBtn.closest('figure.jj-figure');
        ocrBtn.disabled = true;
        const origTxt = ocrBtn.textContent;
        ocrBtn.textContent = '识别中…';
        try {
          const recognized = await this.onOcrImage(asset);
          if (recognized && fig) {
            const bq = document.createElement('blockquote');
            bq.innerHTML = recognized.split('\n').map(l => window.JingJiMarkdown.escHtml(l)).join('<br/>');
            fig.after(bq);
            this._emitChange();
            ocrBtn.textContent = '✓ 已提取';
          } else {
            ocrBtn.textContent = '未识别到文字';
          }
        } catch (err) {
          alert('OCR 提取失败：' + (err.message || err));
          ocrBtn.textContent = origTxt;
        } finally {
          setTimeout(() => { ocrBtn.disabled = false; ocrBtn.textContent = origTxt; }, 1800);
        }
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

      const wlink = e.target.closest('.jj-wikilink');
      if (wlink && window.JingJiApp?.openByTitle) {
        window.JingJiApp.openByTitle(wlink.getAttribute('data-wikilink'));
      }
    });

    this.richEl.addEventListener('keydown', e => this._onRichKeyDown(e));
    this.srcEl.addEventListener('keydown', e => this._onSourceKeyDown(e));
    this.srcEl.addEventListener('input', () => {
      this._markdownCache = this.srcEl.value;
      this._refreshEmptyState();
      if (!this._suppressChange) this.onChange(this._markdownCache);
    });

    const onPaste = async e => {
      const items = [...(e.clipboardData?.items || [])];
      const imgItems = items.filter(it => it.type && it.type.startsWith('image/'));
      if (imgItems.length) {
        e.preventDefault();
        for (const it of imgItems) {
          const blob = it.getAsFile();
          if (blob) await this._handleImageFile(blob);
        }
        return;
      }
      if (this.mode === 'wysiwyg') {
        const text = e.clipboardData?.getData('text/plain') || '';
        if (text) {
          e.preventDefault();
          if (/\n|^(?:#{1,4}\s|[-*+]\s|\d+\.\s|>\s|```|\|)/m.test(text)) {
            const htmlFrag = window.JingJiMarkdown.mdToHtml(text, { forEditor: true });
            document.execCommand('insertHTML', false, htmlFrag);
          } else {
            document.execCommand('insertText', false, text);
          }
          this._emitChange();
        }
      }
    };
    this.richEl.addEventListener('paste', onPaste);
    this.srcEl.addEventListener('paste', async e => {
      const items = [...(e.clipboardData?.items || [])];
      const imgItems = items.filter(it => it.type && it.type.startsWith('image/'));
      if (imgItems.length) {
        e.preventDefault();
        for (const it of imgItems) {
          const blob = it.getAsFile();
          if (blob) await this._handleImageFile(blob);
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
      const files = [...(e.dataTransfer?.files || [])].filter(f => f.type.startsWith('image/'));
      if (files.length) {
        e.preventDefault();
        for (const f of files) await this._handleImageFile(f);
      }
    });
  }

  _onRichKeyDown(e) {
    if (this.isComposing) return;

    // 浮层补全菜单方向键导航
    if (!this.suggestEl.hidden) {
      const items = [...this.suggestEl.querySelectorAll('.jje-sug-item')];
      if (e.key === 'Escape') {
        this.suggestEl.hidden = true;
        e.preventDefault();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        e.preventDefault();
        this._activeSugIdx = (this._activeSugIdx + 1) % items.length;
        items.forEach((el, idx) => el.classList.toggle('is-active', idx === this._activeSugIdx));
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        e.preventDefault();
        this._activeSugIdx = (this._activeSugIdx - 1 + items.length) % items.length;
        items.forEach((el, idx) => el.classList.toggle('is-active', idx === this._activeSugIdx));
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        const active = items[this._activeSugIdx] || items[0];
        if (active) {
          e.preventDefault();
          active.click();
          return;
        }
      }
    }

    // Tab 在表格单元格跳格 / 代码块内缩进
    if (e.key === 'Tab') {
      const sel = window.getSelection();
      const anchorEl = sel?.anchorNode ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement) : null;
      const cell = anchorEl?.closest('td, th');
      if (cell) {
        e.preventDefault();
        const allCells = [...cell.closest('table').querySelectorAll('th, td')];
        const idx = allCells.indexOf(cell);
        const nextIdx = e.shiftKey ? idx - 1 : idx + 1;
        if (nextIdx >= 0 && nextIdx < allCells.length) {
          this._placeCaretStart(allCells[nextIdx]);
        } else if (!e.shiftKey) {
          cell.closest('.jj-table-wrap')?.querySelector('[data-tbl="add-row"]')?.click();
        }
        return;
      }
      if (anchorEl?.closest('pre')) {
        e.preventDefault();
        document.execCommand('insertText', false, '  ');
        this._emitChange();
        return;
      }
    }

    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && this.onSubmit) {
      e.preventDefault();
      this.onSubmit(this.getMarkdown());
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === '/') {
      e.preventDefault();
      this.toggleSourceMode();
      return;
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

    if (e.key === 'Enter' && !e.shiftKey) {
      const sel = window.getSelection();
      const anchor = sel?.anchorNode;
      const taskLi = anchor ? (anchor.nodeType === 1 ? anchor : anchor.parentElement)?.closest('li.jj-task-item') : null;
      if (taskLi) {
        e.preventDefault();
        const bodySpan = taskLi.querySelector('.jj-task-body');
        const txt = (bodySpan?.textContent || '').trim();
        if (!txt) {
          const p = document.createElement('p');
          p.innerHTML = '<br>';
          const ul = taskLi.parentElement;
          ul.after(p);
          taskLi.remove();
          if (!ul.children.length) ul.remove();
          this._placeCaretStart(p);
        } else {
          const nextLi = document.createElement('li');
          nextLi.className = 'jj-task-item';
          nextLi.dataset.task = '0';
          nextLi.innerHTML = '<input type="checkbox" class="jj-task-chk" contenteditable="false"/><span class="jj-task-body"><br></span>';
          taskLi.after(nextLi);
          this._placeCaretStart(nextLi.querySelector('.jj-task-body'));
        }
        this._emitChange();
        return;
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
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && this.onSubmit) {
      e.preventDefault();
      this.onSubmit(this.getMarkdown());
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === '/') {
      e.preventDefault();
      this.toggleSourceMode();
    }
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
      if (/^(?:[-*+] \[[ xX]?\]|\[\]) $/.test(raw)) {
        const checked = /\[[xX]\]/.test(raw);
        const ul = document.createElement('ul');
        ul.className = 'jj-task-list';
        ul.innerHTML = `<li class="jj-task-item${checked ? ' is-done' : ''}" data-task="${checked ? '1' : '0'}"><input type="checkbox" class="jj-task-chk" ${checked ? 'checked' : ''} contenteditable="false"/><span class="jj-task-body"><br></span></li>`;
        block.replaceWith(ul);
        this._placeCaretStart(ul.querySelector('.jj-task-body'));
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

      // 斜杠命令菜单：行首输入 `/` 或 `/关键词`
      const slashMatch = raw.match(/^\/([^\s/]{0,16})$/);
      if (slashMatch) {
        this._showSlashMenu(slashMatch[1], block);
        return;
      }
    }

    if (sel.anchorNode.nodeType === Node.TEXT_NODE) {
      const before = sel.anchorNode.nodeValue.slice(0, sel.anchorOffset);
      const tagMatch = before.match(/(?:^|[\s，。；：！？、（）()])#([^\s#\[\]]{0,24})$/);
      if (tagMatch) {
        this._showSuggestions('tag', tagMatch[1], sel.anchorNode, sel.anchorOffset - tagMatch[1].length - 1, sel.anchorOffset);
        return;
      }
      const wikiMatch = before.match(/\[\[([^\[\]]{0,30})$/);
      if (wikiMatch) {
        this._showSuggestions('wiki', wikiMatch[1], sel.anchorNode, sel.anchorOffset - wikiMatch[1].length - 2, sel.anchorOffset);
        return;
      }
    }
    this.suggestEl.hidden = true;
  }

  _showSlashMenu(query, blockEl) {
    const q = query.toLowerCase();
    const commands = [
      { k: 'task todo daiban 待办', label: '☑ 待办清单', run: () => this._replaceBlockWithCmd(blockEl, 'task') },
      { k: 'h1 标题1', label: 'H1 一级标题', run: () => this._replaceBlockWithCmd(blockEl, 'h1') },
      { k: 'h2 标题2', label: 'H2 二级标题', run: () => this._replaceBlockWithCmd(blockEl, 'h2') },
      { k: 'h3 标题3', label: 'H3 三级标题', run: () => this._replaceBlockWithCmd(blockEl, 'h3') },
      { k: 'table biaoge 表格', label: '⊞ 三列表格', run: () => this._replaceBlockWithCmd(blockEl, 'table') },
      { k: 'quote yinyong 引用', label: '❝ 引用块', run: () => this._replaceBlockWithCmd(blockEl, 'quote') },
      { k: 'code daima 代码', label: '<> 代码块', run: () => this._replaceBlockWithCmd(blockEl, 'codeblock') },
      { k: 'ul list 列表', label: '• 无序列表', run: () => this._replaceBlockWithCmd(blockEl, 'ul') },
      { k: 'date today 日期 时间', label: '📅 今日日期', run: () => {
        const d = new Date();
        const s = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} `;
        blockEl.textContent = s;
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

    if (!commands.length) {
      this.suggestEl.hidden = true;
      return;
    }
    this._activeSugIdx = 0;
    this.suggestEl.innerHTML = '';
    commands.forEach((cmd, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'jje-sug-item' + (idx === 0 ? ' is-active' : '');
      btn.textContent = cmd.label;
      btn.addEventListener('mousedown', e => e.preventDefault());
      btn.addEventListener('click', () => {
        this.suggestEl.hidden = true;
        cmd.run();
      });
      this.suggestEl.appendChild(btn);
    });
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
    } else if (cmd === 'task') {
      const ul = document.createElement('ul');
      ul.className = 'jj-task-list';
      ul.innerHTML = '<li class="jj-task-item" data-task="0"><input type="checkbox" class="jj-task-chk" contenteditable="false"/><span class="jj-task-body"><br></span></li>';
      blockEl.replaceWith(ul);
      this._placeCaretStart(ul.querySelector('.jj-task-body'));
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
    if (anchorBlock && !(anchorBlock.textContent || '').replace(/^\//, '').trim()) {
      anchorBlock.replaceWith(wrap);
    } else if (anchorBlock) {
      anchorBlock.after(wrap);
    } else {
      this.richEl.appendChild(wrap);
    }
    wrap.after(afterP);
    this._placeCaretStart(wrap.querySelector('tbody td'));
  }

  _showSuggestions(kind, query, textNode, replaceStart, replaceEnd) {
    const { tags = [], notes = [] } = this.getSuggestions() || {};
    const q = query.toLowerCase();
    const list = kind === 'tag'
      ? tags.filter(t => t.toLowerCase().includes(q)).slice(0, 8).map(t => ({ label: '#' + t, value: '#' + t + ' ' }))
      : notes.filter(n => n.toLowerCase().includes(q)).slice(0, 8).map(n => ({ label: '📄 ' + n, value: `[[${n}]] ` }));
    if (!list.length) {
      this.suggestEl.hidden = true;
      return;
    }
    this._activeSugIdx = 0;
    this.suggestEl.innerHTML = '';
    list.forEach((it, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'jje-sug-item' + (idx === 0 ? ' is-active' : '');
      btn.textContent = it.label;
      btn.addEventListener('mousedown', e => e.preventDefault());
      btn.addEventListener('click', () => {
        const val = textNode.nodeValue || '';
        textNode.nodeValue = val.slice(0, replaceStart) + it.value + val.slice(replaceEnd);
        const pos = replaceStart + it.value.length;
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
    this.suggestEl.hidden = false;
  }

  async _compressIfHugePhoto(file) {
    if (!file.type.startsWith('image/') || file.type === 'image/gif' || file.type === 'image/svg+xml') return file;
    if (file.size <= 3.5 * 1024 * 1024) return file;
    try {
      const bmp = await createImageBitmap(file);
      const maxDim = 2048;
      let { width, height } = bmp;
      if (width <= maxDim && height <= maxDim && file.size <= 5 * 1024 * 1024) {
        bmp.close?.();
        return file;
      }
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

  async _handleImageFile(rawFile) {
    if (!this.onUploadImage) return;
    const file = await this._compressIfHugePhoto(rawFile);
    const res = await this.onUploadImage(file);
    if (res && res.url) this.insertImage(res.url, '');
  }

  insertImage(url, alt = '') {
    if (this.mode === 'source') {
      const ta = this.srcEl;
      const pos = ta.selectionStart ?? ta.value.length;
      const ins = `\n![${alt}](${url})\n`;
      ta.value = ta.value.slice(0, pos) + ins + ta.value.slice(ta.selectionEnd ?? pos);
      this._markdownCache = ta.value;
      this.onChange(this._markdownCache);
      return;
    }
    this.richEl.focus();
    const assetMatch = url.match(/\/api\/media\/([^/?#]+)$/);
    const assetName = assetMatch ? assetMatch[1] : '';
    const canOcr = assetName && window.JingJiApp?.canOcr?.();

    const fig = document.createElement('figure');
    fig.className = 'jj-figure';
    fig.contentEditable = 'false';
    fig.dataset.src = url;
    fig.dataset.alt = alt;
    fig.innerHTML =
      `<img src="${window.JingJiMarkdown.escHtml(url)}" alt="${window.JingJiMarkdown.escHtml(alt)}"${assetName ? ` data-asset="${window.JingJiMarkdown.escHtml(assetName)}"` : ''}/>` +
      `<div class="jj-fig-bar">` +
      (canOcr ? `<button type="button" class="jj-fig-ocr" data-asset="${window.JingJiMarkdown.escHtml(assetName)}" title="调用 Windows 离线 OCR 提取图中文字">🔍 识字</button>` : '') +
      `<button type="button" class="jj-fig-del" title="移除图片">✕</button>` +
      `</div>`;

    const afterP = document.createElement('p');
    afterP.innerHTML = '<br>';
    const curBlock = this._currentBlock();
    if (curBlock) { curBlock.after(fig); fig.after(afterP); }
    else { this.richEl.append(fig, afterP); }
    this._placeCaretStart(afterP);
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
    } else if (cmd === 'task') {
      const block = this._currentBlock();
      const ul = document.createElement('ul');
      ul.className = 'jj-task-list';
      ul.innerHTML = '<li class="jj-task-item" data-task="0"><input type="checkbox" class="jj-task-chk" contenteditable="false"/><span class="jj-task-body"><br></span></li>';
      if (block && !(block.textContent || '').trim()) block.replaceWith(ul);
      else if (block) block.after(ul);
      else this.richEl.appendChild(ul);
      this._placeCaretStart(ul.querySelector('.jj-task-body'));
    } else if (cmd === 'tag') {
      document.execCommand('insertText', false, '#');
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
      task: `- [ ] ${sel}`,
      table: `\n| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |\n`,
      hr: `\n---\n`,
      tag: `#${sel}`,
      wikilink: `[[${sel}]]`,
    };
    const rep = map[cmd] || '';
    if (!rep) return;
    ta.setRangeText(rep, s, e, 'end');
    this._markdownCache = ta.value;
    this.onChange(this._markdownCache);
  }

  toggleSourceMode() {
    const btn = this.toolbar.querySelector('[data-cmd="source"]');
    if (this.mode === 'wysiwyg') {
      const md = this.getMarkdown();
      this.mode = 'source';
      this.srcEl.value = md;
      this.richEl.hidden = true;
      this.srcEl.hidden = false;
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
      ? (!(this.richEl.textContent || '').trim() && !this.richEl.querySelector('img,hr,ul,ol,pre,table'))
      : !this.srcEl.value.trim();
    this.richEl.classList.toggle('is-empty', empty);
  }

  _emitChange() {
    this._refreshEmptyState();
    if (this._suppressChange) return;
    this._markdownCache = window.JingJiMarkdown.htmlToMd(this.richEl);
    this.onChange(this._markdownCache);
  }

  getMarkdown() {
    if (this.mode === 'source') return this.srcEl.value.trim();
    return window.JingJiMarkdown.htmlToMd(this.richEl);
  }

  setMarkdown(md, { silent = false } = {}) {
    this._suppressChange = true;
    this._markdownCache = String(md || '');
    this.srcEl.value = this._markdownCache;
    this.richEl.innerHTML = window.JingJiMarkdown.mdToHtml(this._markdownCache, { forEditor: true });
    this._refreshEmptyState();
    this._suppressChange = false;
    if (!silent) this.onChange(this._markdownCache);
  }

  clear() {
    this.setMarkdown('', { silent: true });
  }

  focus() {
    if (this.mode === 'source') this.srcEl.focus();
    else this.richEl.focus();
  }
};
