/* ══════════════ 静记 · 所见即所得 + Markdown 双模编辑器 (editor.js) ══════════════
 * 特性：
 * 1. 默认「所见即所得」富排版编辑，兼容中文输入法（compositionstart/end 保护绝不吞拼音）。
 * 2. 实时 Markdown 快捷规则：行首 `# ` / `## ` / `### ` 变标题，`- ` 变无序列表，
 *    `1. ` 变有序列表，`- [ ] ` 或 `[] ` 变可点击待办框，`> ` 变引用，`---` 变分割线，```` ``` ```` 变代码块。
 * 3. 支持 Ctrl+V 直接粘贴截图/剪贴板图片、拖拽传图、手机拍照选图压缩上传。
 * 4. 一键零损切换「所见即所得」与「纯 Markdown 源码」（Ctrl+/）。
 * 5. 同时提供静态渲染器 `JingJiMarkdown.renderCardHtml(md)` 供速记流卡片高性能渲染与直接勾选待办。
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
    // 先保护行内代码 `code` 与图片 ![alt](url) 与链接 [txt](url)
    const tokens = [];
    const stash = html => {
      const idx = tokens.length;
      tokens.push(html);
      return `\x01T${idx}\x02`;
    };

    let s = String(raw);

    // 行内代码
    s = s.replace(/`([^`\n]+)`/g, (_, code) => stash(`<code>${escHtml(code)}</code>`));

    // 行内图片 ![alt](src)
    s = s.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (_, alt, url) => {
      const norm = normalizeMediaSrc(url);
      const assetMatch = norm.match(/\/api\/media\/([^/?#]+)$/);
      const dataAsset = assetMatch ? ` data-asset="${escHtml(assetMatch[1])}"` : '';
      return stash(`<img class="jj-inline-img" src="${escHtml(norm)}" alt="${escHtml(alt)}" loading="lazy"${dataAsset}/>`);
    });

    // 普通链接 [label](url)
    s = s.replace(/\[([^\]]+)\]\(([^)\n]+)\)/g, (_, label, url) => {
      const safeUrl = escHtml(url.trim());
      return stash(`<a href="${safeUrl}" target="_blank" rel="noopener">${escHtml(label)}</a>`);
    });

    // 双链 [[标题]]
    s = s.replace(/\[\[([^\[\]\n]{1,80})\]\]/g, (_, target) => {
      const clean = target.split('|')[0].trim();
      const label = (target.split('|')[1] || clean).trim();
      return stash(`<span class="jj-wikilink" data-wikilink="${escHtml(clean)}" contenteditable="false">📄 ${escHtml(label)}</span>`);
    });

    // 转义剩余普通文本
    s = escHtml(s);

    // 粗体、斜体、删除线、高亮
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/==([^=]+)==/g, '<mark>$1</mark>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

    // #多级标签 高亮（仅在卡片展示模式转为可点击胶囊，或在编辑器保留可读性）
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

    // 自动识别裸 URL
    if (opts.autoLinkUrls) {
      s = s.replace(/(^|[\s(])((https?:\/\/)[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
    }

    // 还原占位 token
    s = s.replace(/\x01T(\d+)\x02/g, (_, idx) => tokens[Number(idx)] || '');
    return s;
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
        out.push(`<pre class="jj-codeblock"${langAttr}><code>${escHtml(codeLines.join('\n')) || (opts.forEditor ? '\n' : '')}</code></pre>`);
        continue;
      }

      // 空行
      if (!line.trim()) {
        i++;
        continue;
      }

      // 水平分割线
      if (/^(?:---|\*\*\*|___)\s*$/.test(line.trim())) {
        out.push('<hr/>');
        i++;
        continue;
      }

      // 标题 # ~ ####
      const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        const lv = hMatch[1].length;
        const slug = 'h-' + i;
        out.push(`<h${lv} data-heading-line="${i}" id="${slug}">${renderInline(hMatch[2], opts)}</h${lv}>`);
        i++;
        continue;
      }

      // 独立图片行 ![alt](url)
      const soloImg = line.trim().match(/^!\[([^\]]*)\]\(([^)\n]+)\)\s*$/);
      if (soloImg) {
        const alt = soloImg[1];
        const norm = normalizeMediaSrc(soloImg[2]);
        const assetMatch = norm.match(/\/api\/media\/([^/?#]+)$/);
        const dataAsset = assetMatch ? ` data-asset="${escHtml(assetMatch[1])}"` : '';
        const capHtml = alt ? `<figcaption>${escHtml(alt)}</figcaption>` : '';
        if (opts.forEditor) {
          out.push(
            `<figure class="jj-figure" contenteditable="false" data-src="${escHtml(norm)}" data-alt="${escHtml(alt)}">` +
            `<img src="${escHtml(norm)}" alt="${escHtml(alt)}" loading="lazy"${dataAsset}/>` +
            `<button type="button" class="jj-fig-del" title="移除图片">✕</button>` +
            capHtml +
            `</figure>`
          );
        } else {
          out.push(
            `<figure class="jj-figure">` +
            `<img class="jj-zoomable" src="${escHtml(norm)}" alt="${escHtml(alt)}" loading="lazy"${dataAsset}/>` +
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
        const inner = qLines.map(ql => renderInline(ql, opts)).join('<br/>');
        out.push(`<blockquote>${inner || '<br/>'}</blockquote>`);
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

      // 有序列表 1.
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

      // 普通段落（连续非空非特殊行以软换行合并）
      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(?:```|#{1,4}\s+|>\s?|(?:\s*[-*+]\s+)|(?:\s*\d+\.\s+)|(?:---|\*\*\*|___)\s*$)/.test(lines[i]) &&
        !/^!\[[^\]]*\]\([^)\n]+\)\s*$/.test(lines[i].trim())
      ) {
        pLines.push(renderInline(lines[i], opts));
        i++;
      }
      out.push(`<p>${pLines.join('<br/>')}</p>`);
    }

    if (opts.forEditor) {
      // 确保末尾图片/代码块后总有一个可落光标的空段落
      const last = out[out.length - 1] || '';
      if (last.startsWith('<figure') || last.startsWith('<pre') || last.startsWith('<hr')) {
        out.push('<p><br></p>');
      }
    }
    return out.join('\n');
  }

  function serializeInlineNode(node) {
    if (!node) return '';
    if (node.nodeType === Node.TEXT_NODE) {
      return node.nodeValue.replace(/\u00a0/g, ' ');
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const tag = node.tagName.toLowerCase();
    if (tag === 'br') return '\n';
    if (tag === 'input' && node.type === 'checkbox') return '';
    if (tag === 'button') return '';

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
    if (tag === 'mark') return `==${inner}==`;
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

      if (/^h[1-4]$/.test(tag)) {
        const lv = Number(tag[1]);
        const txt = serializeChildrenInline(node).replace(/\n+/g, ' ').trim();
        if (txt) blocks.push('#'.repeat(lv) + ' ' + txt);
        return;
      }

      if (tag === 'hr') {
        blocks.push('---');
        return;
      }

      if (tag === 'pre') {
        const lang = node.getAttribute('data-lang') || '';
        const codeEl = node.querySelector('code') || node;
        const rawCode = codeEl.textContent.replace(/\n$/, '');
        blocks.push('```' + lang + '\n' + rawCode + '\n```');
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
        const qLines = raw.split('\n').map(l => '> ' + l.trimEnd());
        blocks.push(qLines.join('\n'));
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
          if (isTask) {
            listLines.push(`- [${checked ? 'x' : ' '}] ${itemTxt}`);
          } else if (tag === 'ol') {
            listLines.push(`${idx++}. ${itemTxt}`);
          } else {
            listLines.push(`- ${itemTxt}`);
          }
        }
        if (listLines.length) blocks.push(listLines.join('\n'));
        return;
      }

      if (tag === 'p' || tag === 'div') {
        // 如果内部嵌套了块级子元素则递归拆解
        const hasBlockChild = [...node.children].some(ch =>
          /^(p|div|h[1-4]|ul|ol|blockquote|pre|figure|hr)$/i.test(ch.tagName)
        );
        if (hasBlockChild) {
          for (const ch of node.childNodes) walkBlock(ch);
          return;
        }
        const onlyImg = node.children.length === 1 && node.children[0].tagName === 'IMG' && !node.textContent.trim();
        if (onlyImg) {
          const img = node.children[0];
          const src = normalizeMediaSrc(img.getAttribute('src') || '');
          const alt = img.getAttribute('alt') || '';
          if (src) blocks.push(`![${alt}](${src})`);
          return;
        }
        const txt = serializeChildrenInline(node);
        if (txt.trim()) {
          blocks.push(txt);
        }
        return;
      }

      const fallback = serializeChildrenInline(node);
      if (fallback.trim()) blocks.push(fallback);
    }

    for (const child of rootEl.childNodes) {
      walkBlock(child);
    }

    return blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function renderCardHtml(md) {
    return mdToHtml(md, { forEditor: false, interactiveTags: true, autoLinkUrls: true });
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

  function extractHeadings(md) {
    const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let inCode = false;
    lines.forEach((ln, idx) => {
      if (/^```/.test(ln)) { inCode = !inCode; return; }
      if (inCode) return;
      const m = ln.match(/^(#{1,3})\s+(.+)$/);
      if (m) {
        out.push({ level: m[1].length, text: m[2].replace(/[*`~=\[\]]/g, '').trim(), line: idx, id: 'h-' + idx });
      }
    });
    return out;
  }

  return { mdToHtml, htmlToMd, renderCardHtml, toggleTaskAtLine, extractHeadings, escHtml };
})();


/* ══════════════════════ JingJiEditor 实例类 ══════════════════════ */
window.JingJiEditor = class JingJiEditor {
  constructor(options) {
    this.mountEl = options.mount;
    this.compact = !!options.compact;
    this.placeholder = options.placeholder || '开始输入…';
    this.onChange = options.onChange || (() => {});
    this.onSubmit = options.onSubmit || null;
    this.onUploadImage = options.onUploadImage || null;
    this.getSuggestions = options.getSuggestions || (() => ({ tags: [], notes: [] }));

    this.mode = 'wysiwyg'; // 'wysiwyg' | 'source'
    this.isComposing = false;
    this._suppressChange = false;
    this._markdownCache = '';

    this._buildDOM();
    this._bindEvents();
    this.setMarkdown(options.initialMarkdown || '', { silent: true });
  }

  _buildDOM() {
    this.mountEl.innerHTML = '';
    this.wrap = document.createElement('div');
    this.wrap.className = 'jje-wrap' + (this.compact ? ' is-compact' : '');

    // 工具栏
    this.toolbar = document.createElement('div');
    this.toolbar.className = 'jje-toolbar';
    const tools = this.compact
      ? [
          { cmd: 'tag', label: '# 标签', title: '插入 #标签' },
          { cmd: 'task', label: '☑ 待办', title: '插入待办复选框' },
          { cmd: 'bold', label: 'B', title: '加粗 (Ctrl+B)', cls: 'is-bold' },
          { cmd: 'highlight', label: '高亮', title: '重点标记' },
          { cmd: 'image', label: '🖼 图片', title: '上传或粘贴截图 (Ctrl+V)' },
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
          { cmd: 'quote', label: '❝ 引用', title: '引用块' },
          { cmd: 'hr', label: '―', title: '分割线' },
          { sep: true },
          { cmd: 'tag', label: '#标签', title: '插入标签' },
          { cmd: 'wikilink', label: '[[双链]]', title: '引用其他笔记' },
          { cmd: 'image', label: '🖼 插图', title: '插入或粘贴图片 (Ctrl+V)' },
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

    // 隐藏文件选择器（兼容手机拍照与相册多选）
    this.fileInput = document.createElement('input');
    this.fileInput.type = 'file';
    this.fileInput.accept = 'image/*';
    this.fileInput.multiple = true;
    this.fileInput.hidden = true;

    // 所见即所得编辑层
    this.richEl = document.createElement('div');
    this.richEl.className = 'jje-rich';
    this.richEl.contentEditable = 'true';
    this.richEl.spellcheck = false;
    this.richEl.setAttribute('data-placeholder', this.placeholder);

    // 纯 Markdown 源码层
    this.srcEl = document.createElement('textarea');
    this.srcEl.className = 'jje-source';
    this.srcEl.placeholder = this.placeholder;
    this.srcEl.hidden = true;

    // 智能补全浮层（#标签 与 [[双链]]）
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
      if (!btn) return;
      this.execCommand(btn.dataset.cmd);
    });

    this.fileInput.addEventListener('change', async () => {
      const files = [...(this.fileInput.files || [])];
      this.fileInput.value = '';
      for (const f of files) {
        await this._handleImageFile(f);
      }
    });

    // 中文拼音输入法保护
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

    // 复选框勾选、图片移除与双链跳转
    this.richEl.addEventListener('click', e => {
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

    // Ctrl+V 粘贴图片与纯文本清洗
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
          // 若粘贴多行含 Markdown 语法的文本，智能转为富排版节点插入
          if (/\n|^(?:#{1,4}\s|[-*+]\s|\d+\.\s|>\s|```)/m.test(text)) {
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

    // 拖拽图片进编辑器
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

    if (!this.suggestEl.hidden) {
      if (e.key === 'Escape') {
        this.suggestEl.hidden = true;
        e.preventDefault();
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        const active = this.suggestEl.querySelector('.jje-sug-item.is-active') || this.suggestEl.querySelector('.jje-sug-item');
        if (active) {
          e.preventDefault();
          active.click();
          return;
        }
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

    // 在待办项里按 Enter 自动续建下一条空待办；若当前待办为空再按 Enter 则退出待办列表
    if (e.key === 'Enter' && !e.shiftKey) {
      const sel = window.getSelection();
      const anchor = sel?.anchorNode;
      const taskLi = anchor ? (anchor.nodeType === 1 ? anchor : anchor.parentElement)?.closest('li.jj-task-item') : null;
      if (taskLi) {
        e.preventDefault();
        const bodySpan = taskLi.querySelector('.jj-task-body');
        const txt = (bodySpan?.textContent || '').trim();
        if (!txt) {
          // 空待办回车 → 退回普通段落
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

      // ``` 代码围栏回车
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

      // --- 分割线回车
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

      // 行首 Markdown 块级自动转换：# / ## / ### / > / - / 1. / - [ ] / []
      const hm = raw.match(/^(#{1,4}) $/);
      if (hm) {
        const h = document.createElement('h' + hm[1].length);
        h.innerHTML = '<br>';
        block.replaceWith(h);
        this._placeCaretStart(h);
        return;
      }
      if (raw === '> ') {
        const bq = document.createElement('blockquote');
        bq.innerHTML = '<br>';
        block.replaceWith(bq);
        this._placeCaretStart(bq);
        return;
      }
      if (/^(?:[-*+] \[[ xX]?\]|\[\]) $/.test(raw)) {
        const checked = /\[[xX]\]/.test(raw);
        const ul = document.createElement('ul');
        ul.className = 'jj-task-list';
        ul.innerHTML = `<li class="jj-task-item${checked ? ' is-done' : ''}" data-task="${checked ? '1' : '0'}"><input type="checkbox" class="jj-task-chk" ${checked ? 'checked' : ''} contenteditable="false"/><span class="jj-task-body"><br></span></li>`;
        block.replaceWith(ul);
        this._placeCaretStart(ul.querySelector('.jj-task-body'));
        return;
      }
      if (/^[-*+] $/.test(raw)) {
        const ul = document.createElement('ul');
        ul.innerHTML = '<li><br></li>';
        block.replaceWith(ul);
        this._placeCaretStart(ul.firstElementChild);
        return;
      }
      if (/^1\. $/.test(raw)) {
        const ol = document.createElement('ol');
        ol.innerHTML = '<li><br></li>';
        block.replaceWith(ol);
        this._placeCaretStart(ol.firstElementChild);
        return;
      }
    }

    // 检查光标前是否正在输入 #标签 或 [[双链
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

  _showSuggestions(kind, query, textNode, replaceStart, replaceEnd) {
    const { tags = [], notes = [] } = this.getSuggestions() || {};
    const q = query.toLowerCase();
    let list = [];
    if (kind === 'tag') {
      list = tags.filter(t => t.toLowerCase().includes(q)).slice(0, 8).map(t => ({ label: '#' + t, value: '#' + t + ' ' }));
    } else {
      list = notes.filter(n => n.toLowerCase().includes(q)).slice(0, 8).map(n => ({ label: '📄 ' + n, value: `[[${n}]] ` }));
    }
    if (!list.length) {
      this.suggestEl.hidden = true;
      return;
    }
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
    // 截图/常规图片（<= 3.5MB 或 PNG 透明小图）保持无损；手机 1200 万像素巨幅原图智能缩至 2048px WebP/JPEG 提速同步
    if (!file.type.startsWith('image/') || file.type === 'image/gif' || file.type === 'image/svg+xml') {
      return file;
    }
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
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bmp, 0, 0, width, height);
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
    if (!res || !res.url) return;
    this.insertImage(res.url, '');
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
    const fig = document.createElement('figure');
    fig.className = 'jj-figure';
    fig.contentEditable = 'false';
    fig.dataset.src = url;
    fig.dataset.alt = alt;
    const img = document.createElement('img');
    img.src = url;
    img.alt = alt;
    if (assetMatch) img.dataset.asset = assetMatch[1];
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'jj-fig-del';
    del.title = '移除图片';
    del.textContent = '✕';
    fig.append(img, del);

    const afterP = document.createElement('p');
    afterP.innerHTML = '<br>';
    const curBlock = this._currentBlock();
    if (curBlock) {
      curBlock.after(fig);
      fig.after(afterP);
    } else {
      this.richEl.append(fig, afterP);
    }
    this._placeCaretStart(afterP);
    this._emitChange();
  }

  execCommand(cmd) {
    if (cmd === 'source') {
      this.toggleSourceMode();
      return;
    }
    if (cmd === 'image') {
      this.fileInput.click();
      return;
    }

    if (this.mode === 'source') {
      this._execSourceWrap(cmd);
      return;
    }

    this.richEl.focus();
    if (cmd === 'bold') document.execCommand('bold');
    else if (cmd === 'italic') document.execCommand('italic');
    else if (cmd === 'strike') document.execCommand('strikeThrough');
    else if (cmd === 'highlight') {
      const sel = window.getSelection();
      const txt = sel?.toString() || '重点内容';
      document.execCommand('insertHTML', false, `<mark>${window.JingJiMarkdown.escHtml(txt)}</mark>&nbsp;`);
    } else if (cmd === 'code') {
      const sel = window.getSelection();
      const txt = sel?.toString() || 'code';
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
      bold: [`**${sel || '粗体'}**`],
      italic: [`*${sel || '斜体'}*`],
      strike: [`~~${sel || '删除'}~~`],
      highlight: [`==${sel || '高亮'}==`],
      code: [`\`${sel || 'code'}\``],
      h1: [`# ${sel}`],
      h2: [`## ${sel}`],
      h3: [`### ${sel}`],
      quote: [`> ${sel}`],
      ul: [`- ${sel}`],
      ol: [`1. ${sel}`],
      task: [`- [ ] ${sel}`],
      hr: [`\n---\n`],
      tag: [`#${sel}`],
      wikilink: [`[[${sel}]]`],
    };
    const rep = (map[cmd] || [''])[0];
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
      ? (!(this.richEl.textContent || '').trim() && !this.richEl.querySelector('img,hr,ul,ol,pre'))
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
