/* ============================================================
   MD Studio — local Markdown reader / editor
   Rendering: marked  |  Math: MathJax (tex-svg)

   ------------------------------------------------------------------
   Extension point (for future diagram / drawing blocks)
   ------------------------------------------------------------------
   Any fenced block whose language matches a registered renderer is
   passed to it instead of being shown as code:

       MDStudio.registerBlockRenderer('mermaid', function (source, lang) {
         return '<svg>…</svg>';        // any HTML string
       });

   Then ```mermaid … ``` in the document renders as your output.
   The callback receives the raw block body and must return an HTML
   string; returning nothing falls back to a normal code block.
   ============================================================ */
(function () {
  'use strict';

  /* ---------------- helpers ---------------- */
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escAttr = (s) => esc(s).replace(/"/g, '&quot;');
  const unesc = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const debounce = (fn, ms) => { let t; return function () { clearTimeout(t); t = setTimeout(() => fn.apply(this, arguments), ms); }; };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  const STORE = {
    tabs: 'mdstudio.tabs',
    active: 'mdstudio.active',
    seq: 'mdstudio.seq',
    legacyDoc: 'mdstudio.doc',
    legacyName: 'mdstudio.name',
    theme: 'mdstudio.theme',
    sidebar: 'mdstudio.sidebar',
    size: 'mdstudio.size',
    width: 'mdstudio.width',
    readonly: 'mdstudio.readonly',
    mode: 'mdstudio.mode',
    launch: 'mdstudio.launch'
  };
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { } }
  };

  /* ---------------- welcome document ---------------- */
  const DEFAULT_DOC = [
    '# Welcome to MD Studio',
    '',
    'A **local** Markdown reader and editor — no account, no network, no install. The outline on the left follows the current tab, and any paragraph can be edited right where it sits.',
    '',
    '## Three views',
    '',
    '1. **Preview** — click any text and type; it stays rendered while you edit',
    '2. **Source** — the raw Markdown, for when you would rather type code',
    '3. **Split** — source on the left, live preview on the right',
    '',
    'Switch with the control in the title bar, or press `Ctrl+1` / `Ctrl+2` / `Ctrl+3`.',
    '',
    '## Several files at once',
    '',
    'Every file gets its own tab under the title bar, with its own text, outline and unsaved state. **Open** a second file and the first one is still there.',
    '',
    '## Math',
    '',
    'Inline math $E = mc^2$ sits inside a sentence. Display math takes its own paragraph:',
    '',
    '$$',
    '\\int_{-\\infty}^{+\\infty} e^{-x^{2}}\\,\\mathrm{d}x = \\sqrt{\\pi}',
    '$$',
    '',
    '## Code',
    '',
    '```python',
    'def greet(name: str) -> str:',
    '    return f"Hello, {name}!"',
    '```',
    '',
    '## Tables and tasks',
    '',
    '| Action | Shortcut |',
    '| --- | --- |',
    '| Save | Ctrl + S |',
    '| Open | Ctrl + O |',
    '| This guide | F1 |',
    '',
    '- [x] Outline navigation',
    '- [x] Live LaTeX rendering',
    '- [ ] Your next idea',
    '',
    '---',
    '',
    'Press **F1** for the user guide, **F2** for Markdown syntax, **F3** for LaTeX.'
  ].join('\n');

  /* ---------------- state ---------------- */
  const state = {
    source: '',
    blocks: [],
    mode: 'preview',
    name: 'Untitled.md',
    handle: null,
    dirty: false,
    editing: -1,     // index of the block open in a source textarea
    inline: -1,      // index of the block being edited in place
    inlineEnter: false,
    inlineHtml: '',
    readonly: false
  };

  let docs = [];     // [{ id, name, source, blocks, handle, dirty, scroll }]
  let activeId = null;
  let seq = 0;

  const els = {};

  /* ============================================================
     Custom block renderers (extension point)
     ============================================================ */
  const blockRenderers = Object.create(null);

  window.MDStudio = {
    version: '1.4.0',
    registerBlockRenderer(lang, fn) {
      if (typeof lang === 'string' && typeof fn === 'function') blockRenderers[lang.toLowerCase()] = fn;
    },
    unregisterBlockRenderer(lang) { delete blockRenderers[String(lang).toLowerCase()]; },
    render: function () { renderDoc({ keepScroll: true }); },
    getSource: function () { return state.source; }
  };

  function applyBlockRenderers(html) {
    if (!Object.keys(blockRenderers).length) return html;
    return html.replace(/<pre><code class="language-([\w+#.-]+)">([\s\S]*?)<\/code><\/pre>/g, (all, lang, body) => {
      const fn = blockRenderers[lang.toLowerCase()];
      if (!fn) return all;
      try {
        const out = fn(unesc(body), lang.toLowerCase());
        return typeof out === 'string' && out
          ? '<div class="mdx-custom mdx-' + escAttr(lang.toLowerCase()) + '">' + out + '</div>'
          : all;
      } catch (e) {
        return all;
      }
    });
  }

  /* ============================================================
     Markdown → HTML
     ============================================================ */
  const RE_FENCE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
  const RE_CODE = /`[^`\n]+`/g;
  const RE_MATH_BLOCK = /\$\$[\s\S]+?\$\$/g;
  const RE_MATH_BRACKET = /\\\[[\s\S]+?\\\]/g;
  const RE_MATH_PAREN = /\\\([\s\S]+?\\\)/g;
  const RE_MATH_INLINE = /(?<![\\$])\$(?!\s)(?:[^$\n\\]|\\.)+?(?<!\s)\$(?!\d)/g;

  function toHtml(src) {
    const codeStore = [];
    const mathStore = [];
    let s = src;

    s = s.replace(RE_FENCE, (m) => '\u0001' + (codeStore.push(m) - 1) + '\u0001');
    s = s.replace(RE_CODE, (m) => '\u0001' + (codeStore.push(m) - 1) + '\u0001');

    s = s.replace(RE_MATH_BLOCK, (m) => '@@M' + (mathStore.push(m) - 1) + '@@');
    s = s.replace(RE_MATH_BRACKET, (m) => '@@M' + (mathStore.push(m) - 1) + '@@');
    s = s.replace(RE_MATH_PAREN, (m) => '@@M' + (mathStore.push(m) - 1) + '@@');
    s = s.replace(RE_MATH_INLINE, (m) => '@@M' + (mathStore.push(m) - 1) + '@@');

    s = s.replace(/\u0001(\d+)\u0001/g, (_, i) => codeStore[+i]);

    let html;
    try {
      html = marked.parse(s);
    } catch (e) {
      html = '<p>' + esc(src) + '</p>';
    }

    html = html.replace(/@@M(\d+)@@/g, (_, i) => {
      const raw = mathStore[+i];
      /* data-tex keeps the original TeX so in-place editing can put it back */
      return '<span class="mdx-math" data-tex="' + escAttr(raw) + '">' + esc(raw) + '</span>';
    });
    return applyBlockRenderers(html);
  }

  /* ============================================================
     Split the document into independently editable blocks
     ============================================================ */
  function splitBlocks(md) {
    const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let buf = [];
    let inFence = false, fenceChar = '', inMath = false;

    const flush = () => {
      const t = buf.join('\n').replace(/\s+$/, '');
      if (t.trim() !== '') out.push(t);
      buf = [];
    };

    for (const line of lines) {
      const fm = line.match(/^\s{0,3}(`{3,}|~{3,})/);

      if (inFence) {
        buf.push(line);
        if (fm && fm[1][0] === fenceChar) { inFence = false; flush(); }
        continue;
      }
      if (fm) { inFence = true; fenceChar = fm[1][0]; buf.push(line); continue; }

      const t = line.trim();
      if (inMath) {
        buf.push(line);
        if (t.endsWith('$$') && t.length > 2) { inMath = false; flush(); }
        else if (t === '$$') { inMath = false; flush(); }
        continue;
      }
      if (t.startsWith('$$') && t.indexOf('$$', 2) === -1) {
        inMath = true; buf.push(line); continue;
      }
      if (t === '') { flush(); continue; }

      buf.push(line);
    }
    flush();
    return out;
  }

  const getSource = () => state.source.replace(/\s+$/, '');

  /* ============================================================
     Render
     ============================================================ */
  let mjQueue = Promise.resolve();

  function typeset(scope) {
    const MJ = window.MathJax;
    if (!MJ || !MJ.startup || !MJ.startup.promise) return;
    const targets = scope ? (Array.isArray(scope) ? scope : [scope]) : [els.doc];
    mjQueue = mjQueue
      .then(() => MJ.startup.promise)
      .then(() => MJ.typesetPromise(targets))
      .then(() => { refreshHeadPos(); })
      .catch(() => { });
  }

  function renumberHeadings() {
    let n = 0;
    $$('h1,h2,h3,h4,h5,h6', els.doc).forEach((h) => { h.id = 'sec' + (n++); });
    $$('a[href]', els.doc).forEach((a) => {
      const href = a.getAttribute('href') || '';
      if (/^https?:/i.test(href)) {
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      }
    });
  }

  function renderDoc(opts) {
    opts = opts || {};
    if (state.editing >= 0 || state.inline >= 0) return;

    const scroll = els.scroller.scrollTop;

    if (!state.blocks.length) {
      els.doc.innerHTML = '<div class="blk"><p class="doc-empty">Empty document — click here to start writing</p></div>';
    } else {
      els.doc.innerHTML = state.blocks.map((src, i) =>
        '<div class="blk" data-i="' + i + '">' + toHtml(src) + '</div>'
      ).join('');
    }

    renumberHeadings();

    if (!state.readonly) {
      const tail = document.createElement('div');
      tail.className = 'doc-tail';
      tail.textContent = '+ Keep writing at the end';
      els.doc.appendChild(tail);
    }

    buildToc();
    typeset();
    updateStatus();
    if (opts.keepScroll) els.scroller.scrollTop = scroll;
  }

  function syncSourcePane() {
    if (state.mode === 'preview') return;
    if (document.activeElement === els.source) return;
    els.source.value = state.source;
    updateSrcPos();
    if (srcHL) srcHL.refresh();
  }

  /** blocks → source string → repaint */
  function applyBlocks(opts) {
    state.source = state.blocks.join('\n\n');
    syncSourcePane();
    renderDoc(opts);
  }

  /* ============================================================
     Outline
     ============================================================ */
  let heads = [];
  let headPos = [];
  let tocSig = '';

  function renderTocItems(items) {
    els.tocCount.textContent = items.length || '';

    if (!items.length) {
      tocSig = '';
      els.toc.innerHTML = '<div class="toc-empty">No headings yet. Start a line with <code>#</code> and it will appear here.</div>';
      return;
    }

    const sig = items.map((it) => it.lv + '\u0002' + it.text).join('\u0001');
    if (sig === tocSig && els.toc.querySelector('.toc-item')) return;
    tocSig = sig;

    els.toc.innerHTML = items.map((it, i) =>
      '<button class="toc-item" data-target="' + i + '" data-level="' + it.lv + '" title="' + escAttr(it.text) + '">' + esc(it.text) + '</button>'
    ).join('');
  }

  function buildToc() {
    heads = $$('h1,h2,h3,h4,h5,h6', els.doc);
    refreshHeadPos();
    renderTocItems(heads.map((h) => ({ lv: +h.tagName[1], text: h.textContent.trim() || '(untitled)' })));
    syncToc();
  }

  /** cache heading offsets so scrolling never has to measure the DOM again */
  function refreshHeadPos() {
    if (!heads.length || !els.scroller) { headPos = []; return; }
    const base = els.scroller.getBoundingClientRect().top;
    const sc = els.scroller.scrollTop;
    headPos = heads.map((h) => h.getBoundingClientRect().top - base + sc);
  }

  function plainHeading(t) {
    return String(t)
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/<[^>]+>/g, '')
      .trim();
  }

  /** outline built from the Markdown itself, used while typing in Source view */
  function buildTocFromSource() {
    const lines = String(state.source).split('\n');
    const items = [];
    let fence = false, fc = '';

    for (const l of lines) {
      const m = l.match(/^\s{0,3}(`{3,}|~{3,})/);
      if (fence) { if (m && m[1][0] === fc) fence = false; continue; }
      if (m) { fence = true; fc = m[1][0]; continue; }
      const hm = l.match(/^\s{0,3}(#{1,6})\s+(.+)$/);
      if (hm) items.push({ lv: hm[1].length, text: plainHeading(hm[2]) || '(untitled)' });
    }

    heads = [];
    headPos = [];
    renderTocItems(items);
  }

  let rafToc = 0;
  function syncToc() {
    if (rafToc) return;
    rafToc = requestAnimationFrame(() => {
      rafToc = 0;
      if (!heads.length || !headPos.length) return;

      const y = els.scroller.scrollTop + 92;
      let lo = 0, hi = headPos.length - 1, cur = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (headPos[mid] <= y) { cur = mid; lo = mid + 1; } else { hi = mid - 1; }
      }

      const items = $$('.toc-item', els.toc);
      items.forEach((it, i) => it.classList.toggle('active', i === cur));
      const act = items[cur];
      if (act) {
        const box = els.toc.getBoundingClientRect();
        const r = act.getBoundingClientRect();
        if (r.top < box.top + 4 || r.bottom > box.bottom - 4) {
          els.toc.scrollTop += r.top - box.top - box.height / 2 + r.height / 2;
        }
      }
    });
  }

  /* ============================================================
     In-place editing — two flavours
       • inline:  text is edited as rendered (paragraphs, headings, simple lists)
       • source:  the block's Markdown shows up in a compact textarea
     ============================================================ */
  function autosize(ta) {
    ta.style.height = 'auto';
    ta.style.height = Math.max(ta.scrollHeight + 2, 26) + 'px';
  }

  /**
   * Work out which nodes of a rendered block should become editable.
   * Headings, paragraphs, nested lists, task lists, quotes, code blocks and
   * tables can all be edited as they look. Returns null only for content we
   * cannot turn back into Markdown.
   */
  function editTargets(blk) {
    const kids = Array.from(blk.children);
    if (!kids.length) return null;

    const nodes = [];
    let allowEnter = false;

    for (const el of kids) {
      const tag = el.tagName;
      if (/^H[1-6]$/.test(tag) || tag === 'P') { nodes.push(el); continue; }
      if (tag === 'UL' || tag === 'OL') { nodes.push(el); continue; }
      if (tag === 'TABLE') { Array.from(el.querySelectorAll('th,td')).forEach((c) => nodes.push(c)); continue; }
      if (tag === 'PRE') {
        nodes.push(el.querySelector('code') || el);
        allowEnter = true;
        continue;
      }
      if (tag === 'BLOCKQUOTE') {
        Array.from(el.children).forEach((c) => {
          if (/^H[1-6]$/.test(c.tagName) || c.tagName === 'P' || c.tagName === 'UL' || c.tagName === 'OL') nodes.push(c);
        });
        continue;
      }
      if (tag === 'HR') continue;
      return null;
    }

    return { nodes: nodes, allowEnter: allowEnter };
  }

  function enterInline(blk, i, x, y) {
    const plan = editTargets(blk);
    if (!plan || !plan.nodes.length) return false;

    state.inline = i;
    state.inlineEnter = !!plan.allowEnter;
    state.inlineHtml = blk.innerHTML;   /* snapshot for a lossless Esc */
    blk.classList.add('inline-edit');
    if (plan.allowEnter) blk.classList.add('inline-code');
    updateStatus();

    plan.nodes.forEach((t) => {
      t.setAttribute('contenteditable', 'true');
      t.setAttribute('spellcheck', 'false');
    });

    /* formulas stay rendered and behave as atoms */
    $$('.mdx-math', blk).forEach((s) => s.setAttribute('contenteditable', 'false'));

    let range = null;
    if (typeof x === 'number' && document.caretRangeFromPoint) {
      try { range = document.caretRangeFromPoint(x, y); } catch (e) { range = null; }
    }

    let usable = false;
    if (range && blk.contains(range.startContainer)) {
      const node = range.startContainer;
      const host = node.nodeType === 1 ? node : node.parentElement;
      if (!host || !host.closest || !host.closest('.mdx-math,mjx-container')) usable = true;
    }

    const sel = window.getSelection();
    if (usable) {
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      const r2 = document.createRange();
      r2.selectNodeContents(plan.nodes[0]);
      r2.collapse(false);
      sel.removeAllRanges();
      sel.addRange(r2);
    }
    if (plan.nodes[0].focus) plan.nodes[0].focus();
    return true;
  }

  function serInline(node) {
    let out = '';
    node.childNodes.forEach((n) => {
      if (n.nodeType === 3) { out += n.nodeValue.replace(/\u00a0/g, ' '); return; }
      if (n.nodeType !== 1) return;

      const tag = n.tagName.toLowerCase();

      if (n.classList && n.classList.contains('mdx-math') && n.dataset && n.dataset.tex) {
        out += n.dataset.tex;
        return;
      }
      if (tag === 'mjx-container') return;
      if (tag === 'br') { out += '  \n'; return; }
      if (tag === 'strong' || tag === 'b') { out += '**' + serInline(n) + '**'; return; }
      if (tag === 'em' || tag === 'i') { out += '*' + serInline(n) + '*'; return; }
      if (tag === 'del' || tag === 's' || tag === 'strike') { out += '~~' + serInline(n) + '~~'; return; }
      if (tag === 'code') { out += '`' + n.textContent + '`'; return; }
      if (tag === 'a') {
        const title = n.getAttribute('title');
        out += '[' + serInline(n) + '](' + (n.getAttribute('href') || '') + (title ? ' "' + title + '"' : '') + ')';
        return;
      }
      if (tag === 'img') {
        const title = n.getAttribute('title');
        out += '![' + (n.getAttribute('alt') || '') + '](' + (n.getAttribute('src') || '') + (title ? ' "' + title + '"' : '') + ')';
        return;
      }
      if (tag === 'div' || tag === 'p') { out += '  \n' + serInline(n); return; }
      out += serInline(n);
    });
    return out;
  }

  function serList(el, ordered, depth) {
    const out = [];
    const items = Array.from(el.children).filter((c) => c.tagName === 'LI');

    items.forEach((li, k) => {
      const box = li.querySelector('input[type="checkbox"]');
      let own = '';

      Array.from(li.childNodes).forEach((n) => {
        if (n.nodeType === 1 && (n.tagName === 'UL' || n.tagName === 'OL' || n.tagName === 'INPUT')) return;
        if (n.nodeType === 3) { own += n.nodeValue; return; }
        if (n.nodeType === 1) own += serInline(n);
      });

      own = own.replace(/\s+/g, ' ').trim();
      const marker = ordered ? (k + 1) + '. ' : '- ';
      const check = box ? (box.checked ? '[x] ' : '[ ] ') : '';
      out.push('  '.repeat(depth) + marker + check + own);

      Array.from(li.children).forEach((c) => {
        if (c.tagName === 'UL' || c.tagName === 'OL') out.push(serList(c, c.tagName === 'OL', depth + 1));
      });
    });

    return out.join('\n');
  }

  function serCode(codeEl) {
    let out = '';
    codeEl.childNodes.forEach((n) => {
      if (n.nodeType === 3) { out += n.nodeValue; return; }
      if (n.nodeType !== 1) return;
      if (n.tagName === 'BR') { out += '\n'; return; }
      if (n.tagName === 'DIV' || n.tagName === 'P') {
        if (out && out.slice(-1) !== '\n') out += '\n';
        out += n.textContent;
        return;
      }
      out += n.textContent;
    });
    return out.replace(/\s+$/, '');
  }

  function splitRow(sep) {
    return sep.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
  }

  function serTable(tbl, orig) {
    const rows = Array.from(tbl.querySelectorAll('tr'));
    if (!rows.length) return null;

    const cells = rows.map((tr) => Array.from(tr.children).map((c) => serInline(c).trim().replace(/\|/g, '\\|')));
    const cols = Math.max.apply(null, cells.map((r) => r.length));

    /* keep the original alignment row when the column count still matches */
    let sep = null;
    if (orig) {
      const cand = orig.split('\n').find((l) => /\|/.test(l) && /^[\s|:-]*-[\s|:-]*$/.test(l));
      if (cand) {
        const parts = splitRow(cand).map((s) => s.trim() || '---');
        if (parts.length === cols) sep = parts;
      }
    }
    if (!sep) {
      sep = [];
      for (let c = 0; c < cols; c++) {
        const th = rows[0] && rows[0].children[c];
        const align = th ? (th.getAttribute('align') || (th.style && th.style.textAlign) || '') : '';
        sep.push(align === 'center' ? ':---:' : align === 'right' ? '---:' : '---');
      }
    }

    const line = (arr) => {
      const padded = arr.slice();
      while (padded.length < cols) padded.push('');
      return '| ' + padded.join(' | ') + ' |';
    };

    return [line(cells[0] || [])]
      .concat(['| ' + sep.join(' | ') + ' |'])
      .concat(cells.slice(1).map(line))
      .join('\n');
  }

  function serBlockEl(el, orig) {
    const tag = el.tagName;
    if (/^H[1-6]$/.test(tag)) return '#'.repeat(+tag[1]) + ' ' + serInline(el).trim();
    if (tag === 'P') return serInline(el).trim();
    if (tag === 'UL' || tag === 'OL') return serList(el, tag === 'OL', 0);
    if (tag === 'TABLE') return serTable(el, orig);
    if (tag === 'HR') return '---';
    if (tag === 'PRE') {
      const code = el.querySelector('code');
      const m = (code && code.className || '').match(/language-([\w+#.-]+)/);
      return '```' + (m ? m[1] : '') + '\n' + serCode(code || el) + '\n```';
    }
    if (tag === 'BLOCKQUOTE') {
      const inner = Array.from(el.children)
        .map((c) => serBlockEl(c, orig))
        .filter((s) => s !== null && s !== '')
        .join('\n\n');
      return inner.split('\n').map((l) => (l ? '> ' + l : '>')).join('\n');
    }
    return serInline(el).trim();
  }

  function serializeBlockEl(blk, orig) {
    const parts = [];
    Array.from(blk.children).forEach((el) => {
      const s = serBlockEl(el, orig);
      if (s !== null && s !== '') parts.push(s);
    });
    return parts.join('\n\n');
  }

  /** repaint a single block in place and keep everything else untouched */
  function replaceBlockHtml(i, src) {
    const blk = els.doc.querySelector('.blk[data-i="' + i + '"]');
    if (!blk) return false;
    blk.classList.remove('inline-edit', 'inline-code', 'editing');
    $$('[contenteditable]', blk).forEach((n) => n.removeAttribute('contenteditable'));
    blk.innerHTML = toHtml(src);
    renumberHeadings();
    buildToc();
    typeset(blk);
    state.source = state.blocks.join('\n\n');
    syncSourcePane();
    return true;
  }

  function commitInline() {
    const i = state.inline;
    if (i < 0) return;
    state.inline = -1;
    state.inlineEnter = false;

    const blk = els.doc.querySelector('.blk.inline-edit');
    if (!blk) { renderDoc({ keepScroll: true }); return; }

    const md = serializeBlockEl(blk, state.blocks[i]);
    const clean = (md === null ? '' : md).replace(/\s+$/, '');

    blk.classList.remove('inline-edit', 'inline-code');
    $$('[contenteditable]', blk).forEach((n) => n.removeAttribute('contenteditable'));

    if (md === null) { renderDoc({ keepScroll: true }); return; }

    /* nothing actually changed: the DOM is already right, so don't repaint */
    if (clean === state.blocks[i]) {
      state.inlineHtml = '';
      updateStatus();
      els.statusHint.textContent = 'Click any text to edit it in place';
      return;
    }

    state.inlineHtml = '';
    const parts = splitBlocks(clean);

    /* usual case: still one block → repaint just that block */
    if (parts.length === 1) {
      state.blocks[i] = parts[0];
      if (replaceBlockHtml(i, parts[0])) {
        markDirty();
        els.statusHint.textContent = 'Click any text to edit it in place';
        return;
      }
    }

    if (parts.length === 0) state.blocks.splice(i, 1);
    else state.blocks.splice(i, 1, ...parts);

    applyBlocks({ keepScroll: true });
    markDirty();
    els.statusHint.textContent = 'Click any text to edit it in place';
  }

  function cancelInline() {
    if (state.inline < 0) return;
    state.inline = -1;
    state.inlineEnter = false;

    const blk = els.doc.querySelector('.blk.inline-edit');
    if (blk) {
      if (state.inlineHtml) blk.innerHTML = state.inlineHtml;   /* instant, lossless restore */
      blk.classList.remove('inline-edit', 'inline-code');
      $$('[contenteditable]', blk).forEach((n) => n.removeAttribute('contenteditable'));
    }
    state.inlineHtml = '';
    updateStatus();
    els.statusHint.textContent = 'Click any text to edit it in place';
  }

  /* --- source flavour --- */
  function enterEdit(i) {
    if (state.readonly) return;
    if (state.editing === i) return;
    if (state.editing >= 0) commitEdit();
    if (i < 0 || i >= state.blocks.length) return;

    const blk = els.doc.querySelector('.blk[data-i="' + i + '"]');
    if (!blk) return;

    state.editing = i;
    blk.classList.add('editing');
    blk.innerHTML = '';

    const ta = document.createElement('textarea');
    ta.className = 'blk-input';
    ta.value = state.blocks[i];
    ta.spellcheck = false;
    ta.setAttribute('autocomplete', 'off');

    const hint = document.createElement('div');
    hint.className = 'blk-hint';
    hint.textContent = 'Markdown source of this block · Ctrl + Enter to apply · Esc to cancel';

    blk.appendChild(ta);
    blk.appendChild(hint);

    autosize(ta);
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);

    const r = blk.getBoundingClientRect();
    const v = els.scroller.getBoundingClientRect();
    if (r.top < v.top + 20 || r.bottom > v.bottom - 40) {
      blk.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }

    ta.addEventListener('input', () => autosize(ta));
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const s = ta.selectionStart, en = ta.selectionEnd;
        ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(en);
        ta.setSelectionRange(s + 2, s + 2);
        autosize(ta);
        return;
      }
      if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commitEdit(); }
    });
    ta.addEventListener('blur', () => { if (state.editing === i) commitEdit(); });
  }

  function commitEdit() {
    const i = state.editing;
    if (i < 0) return;
    const ta = els.doc.querySelector('.blk.editing .blk-input');
    const val = ta ? ta.value : state.blocks[i];
    state.editing = -1;

    const parts = splitBlocks(val);

    if (parts.length === 1) {
      const blk = els.doc.querySelector('.blk[data-i="' + i + '"]');
      if (blk) {
        const changed = parts[0] !== state.blocks[i];
        state.blocks[i] = parts[0];
        blk.classList.remove('editing');
        blk.innerHTML = toHtml(parts[0]);
        renumberHeadings();
        buildToc();
        typeset(blk);
        if (changed) {
          state.source = state.blocks.join('\n\n');
          syncSourcePane();
          markDirty();
        } else {
          updateStatus();
        }
        return;
      }
    }

    state.blocks.splice(i, 1, ...parts);
    applyBlocks({ keepScroll: true });
    markDirty();
  }

  function cancelEdit() {
    if (state.editing < 0) return;
    state.editing = -1;
    renderDoc({ keepScroll: true });
  }

  function commitActive() {
    if (state.inline >= 0) commitInline();
    else if (state.editing >= 0) commitEdit();
  }

  /** character offset of a block inside the joined source */
  function blockOffset(i) {
    let n = 0;
    for (let k = 0; k < i && k < state.blocks.length; k++) n += state.blocks[k].length + 2;
    return n;
  }

  /** structural block: hand it to the Source view instead of showing code here */
  function editInSource(i) {
    const off = blockOffset(i);
    const len = (state.blocks[i] || '').length;
    setMode('source');
    els.source.focus();
    els.source.setSelectionRange(off, off + len);
    const ln = state.source.slice(0, off).split('\n').length;
    const lh = parseFloat(getComputedStyle(els.source).lineHeight) || 22;
    els.source.scrollTop = Math.max(0, (ln - 4) * lh);
    updateSrcPos();
    els.statusHint.textContent = 'Opened this block in Source view';
    toast('This block is structural — opened it in Source view');
  }

  /** click-to-edit entry: rendered editing whenever possible */
  function requestEdit(i, ev) {
    const blk = els.doc.querySelector('.blk[data-i="' + i + '"]');
    if (!blk) return;

    if (state.mode !== 'source') {
      const x = ev && typeof ev.clientX === 'number' ? ev.clientX : null;
      const y = ev && typeof ev.clientY === 'number' ? ev.clientY : null;
      if (enterInline(blk, i, x, y)) return;
      const plan = editTargets(blk);
      if (plan && !plan.nodes.length) return;   /* a divider: nothing to type */
    }
    editInSource(i);
  }

  function appendBlock() {
    if (state.readonly) return;
    commitActive();
    state.blocks.push('');
    renderDoc({ keepScroll: true });
    enterEdit(state.blocks.length - 1);
    els.scroller.scrollTop = els.scroller.scrollHeight;
  }

  /* ============================================================
     Source editor
     ============================================================ */
  let srcHL = null;          /* set in bindEvents once the DOM exists */

  function updateSrcPos() {
    if (!els.source) return;
    const pos = els.source.selectionStart || 0;
    const before = els.source.value.slice(0, pos);
    let lines = 1;
    for (let k = 0; k < before.length; k++) if (before.charCodeAt(k) === 10) lines++;
    const col = pos - before.lastIndexOf('\n');
    els.srcPos.textContent = 'Ln ' + lines + ', Col ' + col;
  }

  function insertAtCaret(text) {
    const ta = els.source;
    const s = ta.selectionStart, e = ta.selectionEnd;
    ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
    ta.setSelectionRange(s + text.length, s + text.length);
    onSourceInput();
  }

  /* The span of whole lines the selection touches. */
  function selectedLines() {
    const ta = els.source;
    const v = ta.value;
    const s = ta.selectionStart, e = ta.selectionEnd;
    const from = v.lastIndexOf('\n', s - 1) + 1;
    let to = v.indexOf('\n', e);
    if (to === -1) to = v.length;
    /* a selection that stops exactly at a line start should not drag
       that next line into the indent */
    if (e > s && v.charAt(e - 1) === '\n') to = e - 1;
    return { from, to, s, e };
  }

  function shiftLines(add) {
    const ta = els.source;
    const v = ta.value;
    const { from, to, s, e } = selectedLines();
    const block = v.slice(from, to);
    const lines = block.split('\n');

    let firstDelta = 0, changed = false;
    const out = lines.map((ln, i) => {
      if (add) {
        if (i === 0) firstDelta = 2;
        changed = true;
        return '  ' + ln;
      }
      const m = ln.match(/^(\t| {1,2})/);
      if (!m) return ln;
      if (i === 0) firstDelta = -m[1].length;
      changed = true;
      return ln.slice(m[1].length);
    });
    if (!changed) return;

    const next = out.join('\n');
    ta.value = v.slice(0, from) + next + v.slice(to);
    if (s === e) ta.setSelectionRange(s + firstDelta, s + firstDelta);
    else ta.setSelectionRange(from, from + next.length);
    onSourceInput();
  }

  function indentSource() { shiftLines(true); }
  function outdentSource() {
    const ta = els.source;
    if (ta.selectionStart === ta.selectionEnd) {
      /* no selection: pull the caret line back one level */
      const v = ta.value;
      const from = v.lastIndexOf('\n', ta.selectionStart - 1) + 1;
      const m = v.slice(from).match(/^(\t| {1,2})/);
      if (!m) return;
      const pos = ta.selectionStart;
      ta.value = v.slice(0, from) + v.slice(from + m[1].length);
      const at = Math.max(from, pos - m[1].length);
      ta.setSelectionRange(at, at);
      onSourceInput();
      return;
    }
    shiftLines(false);
  }

  /* Enter inside a list continues it; Enter on an empty item ends it.
     Returns true when the key was handled. */
  function continueList() {
    const ta = els.source;
    if (ta.selectionStart !== ta.selectionEnd) return false;

    const v = ta.value;
    const pos = ta.selectionStart;
    const from = v.lastIndexOf('\n', pos - 1) + 1;
    const before = v.slice(from, pos);

    /* empty item: drop the marker instead of adding another one */
    if (/^[ \t]{0,6}([-*+]|\d{1,9}[.)])[ \t]+(\[[ xX]\][ \t]+)?$/.test(before)) {
      ta.value = v.slice(0, from) + v.slice(pos);
      ta.setSelectionRange(from, from);
      onSourceInput();
      return true;
    }

    const m = before.match(/^([ \t]{0,6})([-*+]|\d{1,9}[.)])([ \t]+)(\[[ xX]\][ \t]+)?/);
    if (!m) return false;

    let mark = m[2];
    if (/^\d/.test(mark)) mark = String(parseInt(mark, 10) + 1) + mark.slice(-1);
    const next = '\n' + m[1] + mark + ' ' + (m[4] ? '[ ] ' : '');

    ta.value = v.slice(0, pos) + next + v.slice(pos);
    const at = pos + next.length;
    ta.setSelectionRange(at, at);
    onSourceInput();
    return true;
  }

  const renderSoon = debounce(() => {
    if (state.editing >= 0 || state.inline >= 0) return;
    renderDoc({ keepScroll: true });
  }, 280);

  /* typing in Source view does not repaint the hidden preview — only the outline */
  const tocSoon = debounce(() => {
    if (state.mode === 'source') buildTocFromSource();
  }, 200);

  function onSourceInput() {
    state.source = els.source.value;
    updateSrcPos();
    markDirty();
    if (srcHL) srcHL.schedule();

    if (state.mode === 'split') {
      state.blocks = splitBlocks(state.source);
      renderSoon();
    } else {
      tocSoon();
    }
  }

  function headingLines(src) {
    const lines = String(src).split('\n');
    const out = [];
    let fence = false, fc = '';
    lines.forEach((l, i) => {
      const m = l.match(/^\s{0,3}(`{3,}|~{3,})/);
      if (fence) { if (m && m[1][0] === fc) fence = false; return; }
      if (m) { fence = true; fc = m[1][0]; return; }
      if (/^\s{0,3}#{1,6}\s+\S/.test(l)) out.push(i);
    });
    return out;
  }

  function revealHeadingInSource(idx) {
    const ln = headingLines(els.source.value)[idx];
    if (ln === undefined) return;
    const before = els.source.value.split('\n').slice(0, ln).join('\n');
    const pos = before.length + (ln > 0 ? 1 : 0);
    els.source.focus();
    els.source.setSelectionRange(pos, pos);
    const lh = parseFloat(getComputedStyle(els.source).lineHeight) || 23;
    els.source.scrollTop = Math.max(0, (ln - 3) * lh);
    updateSrcPos();
  }

  /* ============================================================
     Views
     ============================================================ */
  const MODE_LABEL = { preview: 'Preview', source: 'Source', split: 'Split' };

  function setMode(m) {
    if (!MODE_LABEL[m] || state.mode === m) return;
    commitActive();

    /* leaving Source: re-split so the preview matches exactly what was typed */
    if (state.mode === 'source') state.blocks = splitBlocks(state.source);

    state.mode = m;
    els.stage.className = 'stage ' + m;
    $$('#modeswitch button').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
    store.set(STORE.mode, m);

    if (m !== 'preview') {
      els.source.value = state.source;
      updateSrcPos();
      if (srcHL) srcHL.refresh();
      if (m === 'source') els.source.focus();
    }
    if (m !== 'source') renderDoc({ keepScroll: true });
    updateStatus();
  }

  /* ============================================================
     Documents (tabs)
     ============================================================ */
  function makeDoc(text, name) {
    return {
      id: ++seq,
      name: name || 'Untitled.md',
      source: String(text || '').replace(/\r\n?/g, '\n'),
      blocks: null,
      handle: null,
      handleLoaded: false,
      dirty: false,
      scroll: 0
    };
  }

  function activeDoc() {
    return docs.find((d) => d.id === activeId) || null;
  }

  function snapshot() {
    const d = activeDoc();
    if (!d) return;
    d.source = state.source;
    d.blocks = state.blocks;
    d.name = state.name;
    d.handle = state.handle;
    d.dirty = state.dirty;
    d.scroll = els.scroller.scrollTop;
  }

  function activate(doc) {
    if (!doc || doc.id === activeId) return;
    if (state.editing >= 0 || state.inline >= 0) commitActive();
    if (activeId) snapshot();

    activeId = doc.id;
    state.editing = -1;
    state.inline = -1;
    state.source = doc.source;
    state.blocks = doc.blocks || splitBlocks(doc.source);
    doc.blocks = state.blocks;
    state.name = doc.name;
    state.handle = doc.handle || null;
    state.dirty = !!doc.dirty;

    els.doc.classList.toggle('readonly', state.readonly);
    syncSourcePane();
    renderDoc();
    els.scroller.scrollTop = doc.scroll || 0;
    els.statusHint.textContent = 'Click any text to edit it in place';

    renderTabs();
    updateStatus();
    persistSoon();
  }

  function renderTabs() {
    els.tabs.innerHTML = docs.map((d) =>
      '<div class="tab' + (d.id === activeId ? ' on' : '') + '" data-id="' + d.id + '" title="' + escAttr(d.name) + '">' +
      '<span class="tab-dot' + (d.dirty ? ' dirty' : '') + '"></span>' +
      '<span class="tab-name">' + esc(d.name) + '</span>' +
      '<button class="tab-x" data-close="' + d.id + '" title="Close tab">✕</button>' +
      '</div>').join('');

    const t = els.tabs.querySelector('.tab.on');
    if (t) {
      const box = els.tabs.parentElement.getBoundingClientRect();
      const r = t.getBoundingClientRect();
      if (r.left < box.left || r.right > box.right) t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function updateTabState() {
    $$('.tab', els.tabs).forEach((el) => {
      const d = docs.find((x) => x.id === +el.dataset.id);
      if (!d) return;
      el.classList.toggle('on', d.id === activeId);
      const dot = el.querySelector('.tab-dot');
      if (dot) dot.classList.toggle('dirty', !!d.dirty);
    });
  }

  const persistSoon = debounce(persist, 700);

  function persist() {
    snapshot();
    try {
      store.set(STORE.tabs, JSON.stringify(docs.map((d) => ({
        id: d.id, name: d.name, source: d.source, scroll: d.scroll
      }))));
      store.set(STORE.active, String(activeId));
      store.set(STORE.seq, String(seq));
    } catch (e) { /* quota — ignore, the file on disk is the real copy */ }
  }

  function uniqueName(name) {
    if (!docs.some((d) => d.name === name)) return name;
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let k = 2;
    while (docs.some((d) => d.name === base + ' ' + k + ext)) k++;
    return base + ' ' + k + ext;
  }

  function addDocument(text, name, handle) {
    const d = makeDoc(text, name);
    d.blocks = splitBlocks(d.source);
    d.handle = handle || null;
    d.handleLoaded = true;
    docs.push(d);
    if (handle) idb.set('h' + d.id, handle);
    activate(d);
    return d;
  }

  function closeTab(id) {
    const d = docs.find((x) => x.id === id);
    if (!d) return;
    if (id === activeId && (state.editing >= 0 || state.inline >= 0)) commitActive();
    if (id === activeId) snapshot();
    if (d.dirty && !window.confirm('“' + d.name + '” has unsaved changes. Close it anyway?')) return;

    const i = docs.indexOf(d);
    docs.splice(i, 1);
    idb.set('h' + d.id, null);

    if (!docs.length) {
      activeId = null;
      const fresh = makeDoc('', 'Untitled.md');
      fresh.blocks = [];
      docs.push(fresh);
      activate(fresh);
      renderDoc();
    } else if (id === activeId) {
      activeId = null;
      activate(docs[Math.min(i, docs.length - 1)]);
    } else {
      renderTabs();
      updateStatus();
      persistSoon();
    }
  }

  /* ============================================================
     Status bar / autosave
     ============================================================ */
  function countWords(t) {
    const cjk = (t.match(/[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff]/g) || []).length;
    const latin = (t.replace(/[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff]/g, ' ')
      .match(/[A-Za-z0-9][A-Za-z0-9'-]*/g) || []).length;
    return cjk + latin;
  }

  function cjkHeavy(t) {
    const cjk = (t.match(/[\u3400-\u4dbf\u4e00-\u9fff]/g) || []).length;
    return cjk > t.length * 0.15;
  }

  const refreshCounts = debounce(() => {
    const src = getSource();
    const words = countWords(src);
    const lines = src ? src.split('\n').length : 0;
    els.statWords.textContent = words.toLocaleString('en-US') + (cjkHeavy(src) ? ' 字' : ' words');
    els.statLines.textContent = lines + (lines === 1 ? ' line' : ' lines');
    els.sidebarFoot.textContent = words.toLocaleString('en-US') + ' words · ' + lines + ' lines · ' + MODE_LABEL[state.mode];
  }, 160);

  /** the status hint follows the editing state, so it can never go stale */
  function hintText() {
    if (state.readonly) return 'Reading mode — editing is locked';
    if (state.inline >= 0) {
      return state.inlineEnter
        ? 'Editing code in place — Esc or Ctrl + Enter to apply'
        : 'Editing in place — Enter to apply, Esc to cancel';
    }
    if (state.editing >= 0) return 'Editing this block as Markdown — Ctrl + Enter to apply';
    return null;
  }

  function updateStatus() {
    els.fileName.textContent = state.name;
    els.dirtyDot.classList.toggle('dirty', state.dirty);
    els.statMode.textContent = state.readonly ? 'Read only' : 'Editable';
    const h = hintText();
    if (h) els.statusHint.textContent = h;
    updateTabState();
    refreshCounts();
  }

  const autosave = debounce(() => {
    const d = activeDoc();
    if (d) { d.dirty = state.dirty; d.name = state.name; }
    persistSoon();
  }, 600);

  function markDirty() {
    state.dirty = true;
    const d = activeDoc();
    if (d) d.dirty = true;
    updateStatus();
    autosave();
  }

  function markSaved() {
    state.dirty = false;
    const d = activeDoc();
    if (d) { d.dirty = false; d.name = state.name; }
    updateStatus();
    persistSoon();
  }

  /* ============================================================
     Toast
     ============================================================ */
  function toast(msg, kind) {
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = msg;
    els.toasts.appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 220);
    }, 2000);
  }

  /* ============================================================
     Help dialog
     ============================================================ */
  let activeTab = '';

  function openHelp(tab) {
    els.modal.hidden = false;
    setHelpTab(tab || 'guide');
  }

  function closeModal() {
    els.modal.hidden = true;
  }

  function mathSample(code) {
    if (/^\s*(\$\$|\\\[)/.test(code)) return code;
    if (/^\s*(\$|\\\()/.test(code)) return code;
    if (code.indexOf('\\begin{') >= 0 || code.indexOf('\n') >= 0) return '$$' + code + '$$';
    return '$' + code + '$';
  }

  function helpItem(it, kind, sectionTitle) {
    const code = it.c || '';
    let rend = '';
    if (it.r !== false) {
      rend = kind === 'math'
        ? '<span class="mdx-math">' + esc(mathSample(code)) + '</span>'
        : toHtml(code);
    }
    const k = (sectionTitle + ' ' + code + ' ' + (it.d || '')).toLowerCase();
    return '<div class="hitem' + (it.r === false ? ' norender' : '') + '" data-k="' + escAttr(k) + '">' +
      '<div class="hcol-code">' +
      '<code class="hcode-sample" data-copy="' + escAttr(code) + '">' + esc(code) + '</code>' +
      (it.d ? '<div class="hdesc">' + it.d + '</div>' : '') +
      '</div>' +
      '<div class="hcol-rend"><div class="hrend md-preview">' + rend + '</div></div>' +
      '</div>';
  }

  function helpBody(tab) {
    const H = window.MD_HELP || {};

    if (tab === 'guide') return H.guide || '<p>No guide loaded.</p>';
    if (tab === 'about') {
      /* the version lives in one place - help.js - and is stamped in here
         so the About tab can never drift out of date */
      return (H.about || '').replace('{{version}}', esc(H.version || '?'));
    }
    if (tab === 'keys') {
      return '<div>' + (H.shortcuts || []).map((row) =>
        '<div class="kbd-row"><span>' + esc(row[0]) + '</span><span>' + esc(row[1]) + '</span></div>'
      ).join('') + '</div><p style="margin-top:16px">Tip: drop a <code>.md</code> file onto the window to open it in a new tab.</p>';
    }

    const secs = H[tab] || [];
    const kind = tab === 'math' ? 'math' : 'md';
    const ph = tab === 'math' ? 'Filter LaTeX…' : 'Filter syntax…';

    const nav = secs.map((s, i) =>
      '<button type="button" data-sec="' + i + '">' + esc(s.t) + '<span class="nav-count">' + s.items.length + '</span></button>'
    ).join('');

    const main = secs.map((s, i) =>
      '<section class="hsec" data-sec="' + i + '"><h3>' + esc(s.t) + '</h3>' +
      s.items.map((it) => helpItem(it, kind, s.t)).join('') +
      '</section>'
    ).join('');

    const note = tab === 'math'
      ? '<p class="hnote">Each row shows the source on the left and the real rendered output on the right. Click the source to copy it. ' +
      'Delimiters must be tight — <code>$x$</code> renders, <code>$ x $</code> with spaces inside does not.</p>'
      : '<p class="hnote">Each row shows the source on the left and the real rendered output on the right. Click the source to copy it.</p>';

    return '<div class="help-layout">' +
      '<div class="help-side">' +
      '<input class="help-filter" id="helpFilter" type="search" placeholder="' + escAttr(ph) + '">' +
      '<div class="help-nav" id="helpNav">' + nav + '</div>' +
      '</div>' +
      '<div class="help-main" id="helpMain">' + main + note + '</div>' +
      '</div>';
  }

  function setHelpTab(tab) {
    if (!tab) return;
    activeTab = tab;
    $$('#modalTabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    els.modalBody.innerHTML = helpBody(tab);
    els.modalBody.classList.toggle('has-layout', tab === 'markdown' || tab === 'math');
    els.modalBody.scrollTop = 0;
    bindHelpControls(tab);
    if (tab === 'math') typesetModal();
  }

  function typesetModal() {
    const MJ = window.MathJax;
    if (!MJ || !MJ.startup || !MJ.startup.promise) return;
    /* share the queue with the document so the two passes never interleave */
    mjQueue = mjQueue
      .then(() => MJ.startup.promise)
      .then(() => MJ.typesetPromise([els.modalBody]))
      .catch(() => { });
  }

  function bindHelpControls(tab) {
    const main = $('#helpMain', els.modalBody);
    const side = $('#helpNav', els.modalBody);
    if (!main || !side) return;

    const filter = $('#helpFilter', els.modalBody);
    if (filter) {
      filter.addEventListener('input', () => {
        const q = filter.value.trim().toLowerCase();
        $$('.hsec', main).forEach((sec) => {
          let shown = 0;
          $$('.hitem', sec).forEach((it) => {
            const hit = !q || it.dataset.k.indexOf(q) >= 0;
            it.style.display = hit ? '' : 'none';
            if (hit) shown++;
          });
          sec.style.display = shown ? '' : 'none';
          const btn = side.querySelector('button[data-sec="' + sec.dataset.sec + '"]');
          if (btn) btn.style.display = shown ? '' : 'none';
        });
      });
    }

    side.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-sec]');
      if (!b) return;
      const sec = main.querySelector('.hsec[data-sec="' + b.dataset.sec + '"]');
      if (!sec) return;
      const top = sec.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop - 6;
      main.scrollTo({ top: top, behavior: 'smooth' });
    });

    main.addEventListener('scroll', () => updateHelpNav(), { passive: true });
    updateHelpNav();
  }

  let rafHelp = 0;
  function updateHelpNav() {
    if (rafHelp) return;
    rafHelp = requestAnimationFrame(() => {
      rafHelp = 0;
      const main = $('#helpMain', els.modalBody);
      const side = $('#helpNav', els.modalBody);
      if (!main || !side) return;
      const line = main.getBoundingClientRect().top + 34;
      let cur = '0';
      $$('.hsec', main).forEach((sec) => {
        if (sec.getBoundingClientRect().top <= line) cur = sec.dataset.sec;
      });
      $$('button', side).forEach((b) => b.classList.toggle('on', b.dataset.sec === cur));
    });
  }

  function copyText(text) {
    const done = () => toast('Copied to clipboard', 'ok');
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text));
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast('Copied to clipboard', 'ok'); }
    catch (e) { toast('Copy failed — select it manually', 'err'); }
    ta.remove();
  }

  /* ============================================================
     Files
     ============================================================ */
  const MD_TYPES = [{
    description: 'Markdown file',
    accept: { 'text/markdown': ['.md', '.markdown', '.mdown'], 'text/plain': ['.txt'] }
  }];

  const idb = {
    db: null,
    async open() {
      if (this.db) return this.db;
      this.db = await new Promise((res, rej) => {
        const r = indexedDB.open('mdstudio', 1);
        r.onupgradeneeded = () => { try { r.result.createObjectStore('kv'); } catch (e) { } };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      return this.db;
    },
    async get(k) {
      try {
        const db = await this.open();
        return await new Promise((res) => {
          const q = db.transaction('kv', 'readonly').objectStore('kv').get(k);
          q.onsuccess = () => res(q.result || null);
          q.onerror = () => res(null);
        });
      } catch (e) { return null; }
    },
    async set(k, v) {
      try {
        const db = await this.open();
        await new Promise((res) => {
          const tx = db.transaction('kv', 'readwrite');
          tx.objectStore('kv').put(v, k);
          tx.oncomplete = res; tx.onerror = res; tx.onabort = res;
        });
      } catch (e) { /* ignore */ }
    }
  };

  async function ensureWritePermission(h) {
    if (!h || !h.queryPermission) return true;
    let p = await h.queryPermission({ mode: 'readwrite' });
    if (p === 'granted') return true;
    if (p === 'prompt' && h.requestPermission) p = await h.requestPermission({ mode: 'readwrite' });
    return p === 'granted';
  }

  async function openFile() {
    if (window.showOpenFilePicker) {
      try {
        const [h] = await window.showOpenFilePicker({ types: MD_TYPES, multiple: false });
        const f = await h.getFile();
        const text = await f.text();
        loadDocument(text, f.name, h);
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        /* fall through to <input type=file> */
      }
    }
    els.fileInput.value = '';
    els.fileInput.click();
  }

  async function onFileInput(e) {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    try {
      const text = await f.text();
      loadDocument(text, f.name, null);
    } catch (err) {
      toast('Could not read the file: ' + err.message, 'err');
    }
  }

  /** open text as a tab, or switch to the tab that already holds it */
  function loadDocument(text, name, handle) {
    const norm = String(text).replace(/\r\n?/g, '\n');
    const same = docs.find((d) => d.name === name);
    if (same && same.source === norm) {
      activate(same);
      els.statusHint.textContent = 'Switched to ' + same.name;
      toast('Already open — switched to ' + same.name);
      return;
    }
    const finalName = uniqueName(name || 'Untitled.md');
    const d = addDocument(norm, finalName, handle);
    els.scroller.scrollTop = 0;
    els.statusHint.textContent = 'Opened ' + d.name + ' · click any text to edit';
    toast('Opened ' + d.name, 'ok');
    persistSoon();
  }

  function newDocument() {
    const d = addDocument('', uniqueName('Untitled.md'), null);
    persistSoon();
    els.statusHint.textContent = 'New tab — click the line below to start writing';
    return d;
  }

  function download(text, filename, mime) {
    const blob = new Blob([text], { type: (mime || 'text/markdown') + ';charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  async function saveFile(forcePicker) {
    commitActive();
    const body = getSource();
    const text = body + (body ? '\n' : '');

    if (state.handle && !forcePicker) {
      try {
        if (!(await ensureWritePermission(state.handle))) throw new Error('permission denied');
        const w = await state.handle.createWritable();
        await w.write(text);
        await w.close();
        markSaved();
        els.statusHint.textContent = 'Saved to ' + state.name;
        toast('Saved ' + state.name, 'ok');
        return;
      } catch (err) {
        toast('Could not write to the original file — use Save As', 'err');
        state.handle = null;
        const d = activeDoc();
        if (d) d.handle = null;
      }
    }

    if (window.showSaveFilePicker) {
      try {
        const h = await window.showSaveFilePicker({
          suggestedName: state.name || 'Untitled.md',
          types: MD_TYPES
        });
        const w = await h.createWritable();
        await w.write(text);
        await w.close();
        state.handle = h;
        state.name = (await h.getFile()).name || state.name;
        const d = activeDoc();
        if (d) { d.handle = h; d.handleLoaded = true; idb.set('h' + d.id, h); }
        markSaved();
        renderTabs();
        els.statusHint.textContent = 'Saved to ' + state.name;
        toast('Saved ' + state.name, 'ok');
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        /* fall through */
      }
    }

    download(text, state.name || 'Untitled.md', 'text/markdown');
    markSaved();
    els.statusHint.textContent = 'Downloaded a copy to your Downloads folder';
    toast('Downloaded a copy (browser fallback)', 'ok');
  }

  const EXPORT_CSS = [
    'body{margin:0;padding:48px 24px;background:#fff;color:#1f2328;',
    'font:16px/1.76 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;',
    '-webkit-font-smoothing:antialiased;word-wrap:break-word}',
    '.wrap{max-width:900px;margin:0 auto}',
    'h1,h2,h3,h4,h5,h6{margin:1.6em 0 .65em;line-height:1.32;font-weight:650}',
    'h1{font-size:1.85em}h2{font-size:1.4em;padding-bottom:.3em;border-bottom:1px solid #e2e5ea}',
    'h3{font-size:1.17em}h4{font-size:1.03em}',
    'p{margin:0 0 1em}a{color:#2568c4;text-decoration:none}',
    'ul,ol{margin:0 0 1em;padding-left:1.55em}li{margin:.26em 0}',
    'blockquote{margin:0 0 1em;padding:.7em 1.1em;background:#f7f8fa;',
    'border-left:3px solid #5b9dff;color:#4a525c}',
    'code{font-family:Consolas,Menlo,monospace;font-size:.875em;background:#f1f3f6;',
    'padding:.16em .42em;border-radius:4px}',
    'pre{margin:0 0 1em;padding:15px 17px;background:#f6f7f9;border:1px solid #e2e5ea;',
    'border-radius:9px;overflow-x:auto;line-height:1.62}',
    'pre code{background:none;padding:0;font-size:13.2px}',
    'table{border-collapse:collapse;margin:0 0 1em;font-size:.93em}',
    'th,td{border:1px solid #e2e5ea;padding:7px 13px;text-align:left}',
    'thead th{background:#f6f7f9;font-weight:620}',
    'hr{border:0;height:1px;background:#e2e5ea;margin:1.9em 0}',
    'img{max-width:100%;border-radius:9px}',
    '.blk{margin:0;padding:0}',
    'mjx-container{color:#1f2328}'
  ].join('');

  function exportHtml() {
    commitActive();
    if (state.mode === 'source') {
      state.blocks = splitBlocks(state.source);
      renderDoc({ keepScroll: true });
    }
    if (!state.blocks.length) { toast('Nothing to export — the document is empty', 'err'); return; }
    const clone = els.doc.cloneNode(true);
    $$('.doc-tail,.blk-hint', clone).forEach((n) => n.remove());
    $$('.blk', clone).forEach((b) => { b.className = 'blk'; });
    const title = ($$('h1', clone)[0] || {}).textContent || state.name.replace(/\.md$/i, '');
    const html = '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>' + esc(title) + '</title><style>' + EXPORT_CSS + '</style></head>' +
      '<body><div class="wrap">' + clone.innerHTML + '</div></body></html>';
    const base = state.name.replace(/\.[^.]+$/, '');

    if (window.showSaveFilePicker) {
      window.showSaveFilePicker({
        suggestedName: base + '.html',
        types: [{ description: 'HTML file', accept: { 'text/html': ['.html'] } }]
      }).then(async (h) => {
        const w = await h.createWritable();
        await w.write(html);
        await w.close();
        toast('Exported HTML', 'ok');
      }).catch((e) => {
        if (e && e.name !== 'AbortError') download(html, base + '.html', 'text/html');
      });
    } else {
      download(html, base + '.html', 'text/html');
      toast('Exported HTML', 'ok');
    }
  }

  /* ============================================================
     Appearance
     ============================================================ */
  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    store.set(STORE.theme, t);
  }

  function toggleTheme() {
    applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
  }

  function applyFontSize(px) {
    px = clamp(px, 13, 22);
    document.documentElement.style.setProperty('--doc-size', px + 'px');
    store.set(STORE.size, px);
    return px;
  }

  function applyReadonly(on) {
    state.readonly = !!on;
    store.set(STORE.readonly, state.readonly ? '1' : '0');
    if (state.readonly) { state.editing = -1; state.inline = -1; }
    els.doc.classList.toggle('readonly', state.readonly);
    renderDoc({ keepScroll: true });
    els.statusHint.textContent = state.readonly ? 'Reading mode — editing is locked' : 'Click any text to edit it in place';
  }

  function toggleSidebar(force) {
    const on = typeof force === 'boolean' ? force : els.app.classList.contains('no-sidebar');
    els.app.classList.toggle('no-sidebar', !on);
    store.set(STORE.sidebar, on ? '1' : '0');
  }

  /* ============================================================
     Actions
     ============================================================ */
  function doAction(act) {
    switch (act) {
      case 'new': newDocument(); break;
      case 'open': openFile(); break;
      case 'save': saveFile(false); break;
      case 'saveAs': saveFile(true); break;
      case 'closeTab': closeTab(activeId); break;
      case 'export': exportHtml(); break;
      case 'print': window.print(); break;

      case 'mode-preview': setMode('preview'); break;
      case 'mode-source': setMode('source'); break;
      case 'mode-split': setMode('split'); break;

      case 'toggleSidebar': toggleSidebar(); break;
      case 'focus':
        els.app.classList.toggle('focus');
        if (els.app.classList.contains('focus')) toast('Focus mode — press F9 to exit');
        break;
      case 'readonly':
        applyReadonly(!state.readonly);
        toast(state.readonly ? 'Reading mode on' : 'Editing enabled');
        break;
      case 'theme': toggleTheme(); break;
      case 'fontUp': applyFontSize(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--doc-size')) + 1); break;
      case 'fontDown': applyFontSize(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--doc-size')) - 1); break;
      case 'fontReset': applyFontSize(16); break;

      case 'help-guide': openHelp('guide'); break;
      case 'help-markdown': openHelp('markdown'); break;
      case 'help-math': openHelp('math'); break;
      case 'help-keys': openHelp('keys'); break;
      case 'help-about': openHelp('about'); break;
    }
  }

  /* ============================================================
     Events
     ============================================================ */
  function closeMenus() {
    $$('.menu.open').forEach((m) => m.classList.remove('open'));
  }

  function bindEvents() {
    /* menus */
    $$('.menu').forEach((menu) => {
      const btn = $('.menu-btn', menu);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = menu.classList.contains('open');
        closeMenus();
        if (!open) menu.classList.add('open');
      });
      menu.addEventListener('mouseenter', () => {
        if ($('.menu.open')) { closeMenus(); menu.classList.add('open'); }
      });
    });
    document.addEventListener('click', (e) => {
      const mi = e.target.closest('.mi');
      if (mi) doAction(mi.dataset.act);
      closeMenus();
    });

    /* toolbar */
    els.btnOpen.addEventListener('click', openFile);
    els.btnSave.addEventListener('click', () => saveFile(false));
    els.btnTheme.addEventListener('click', toggleTheme);
    els.btnNewTab.addEventListener('click', newDocument);

    /* tabs */
    els.tabs.addEventListener('click', (e) => {
      const x = e.target.closest('.tab-x');
      if (x) { e.stopPropagation(); closeTab(+x.dataset.close); return; }
      const tab = e.target.closest('.tab');
      if (tab) {
        const d = docs.find((doc) => doc.id === +tab.dataset.id);
        if (d) activate(d);
      }
    });
    els.tabs.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      const tab = e.target.closest('.tab');
      if (tab) { e.preventDefault(); closeTab(+tab.dataset.id); }
    });

    /* view switch */
    els.modeswitch.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-mode]');
      if (b) setMode(b.dataset.mode);
    });

    /* file input / modal */
    els.fileInput.addEventListener('change', onFileInput);
    els.modalClose.addEventListener('click', closeModal);
    els.modal.addEventListener('click', (e) => { if (e.target === els.modal) closeModal(); });
    els.modalTabs.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tab]');
      if (b) setHelpTab(b.dataset.tab);
    });
    els.modalBody.addEventListener('click', (e) => {
      const s = e.target.closest('.hcode-sample');
      if (s) copyText(s.dataset.copy || s.textContent);
    });

    /* preview: click to edit */
    els.doc.addEventListener('click', (e) => {
      if (state.readonly) return;
      if (e.target.closest('.doc-empty') || e.target.closest('.doc-tail')) { appendBlock(); return; }
      if (state.editing >= 0 || state.inline >= 0) return;
      const blk = e.target.closest('.blk');
      if (!blk) return;
      if (e.target.closest('a') || e.target.closest('input[type="checkbox"]')) return;
      requestEdit(+blk.dataset.i, e);
    });

    /* clicking away while editing: commit, then open the target block */
    document.addEventListener('mousedown', (e) => {
      if (state.editing < 0 && state.inline < 0) return;
      const cur = els.doc.querySelector('.blk.editing, .blk.inline-edit');
      if (cur && cur.contains(e.target)) return;

      const blk = e.target.closest ? e.target.closest('.blk') : null;
      const idx = blk ? +blk.dataset.i : -1;
      commitActive();
      if (idx >= 0 && !state.readonly) {
        e.preventDefault();
        requestEdit(idx, e);
      }
    }, true);

    /* inline editing keys / paste / focus */
    els.doc.addEventListener('keydown', (e) => {
      if (state.inline < 0) return;
      if (e.key === 'Escape') { e.preventDefault(); cancelInline(); return; }
      if (e.key === 'Enter') {
        if (e.ctrlKey || e.metaKey) { e.preventDefault(); commitInline(); return; }
        /* inside a code block Enter must insert a line, not finish the edit */
        if (!state.inlineEnter) { e.preventDefault(); commitInline(); }
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        document.execCommand('insertText', false, '  ');
      }
    });
    els.doc.addEventListener('paste', (e) => {
      if (state.inline < 0) return;
      e.preventDefault();
      const text = (e.clipboardData || window.clipboardData).getData('text');
      document.execCommand('insertText', false, text);
    });
    els.doc.addEventListener('focusout', (e) => {
      if (state.inline < 0) return;
      const blk = els.doc.querySelector('.blk.inline-edit');
      if (!blk) return;
      const to = e.relatedTarget;
      if (to && blk.contains(to)) return;
      setTimeout(() => {
        if (state.inline >= 0 && !blk.contains(document.activeElement)) commitInline();
      }, 0);
    });

    /* outline */
    els.toc.addEventListener('click', (e) => {
      const item = e.target.closest('.toc-item');
      if (!item) return;
      commitActive();

      const idx = +item.dataset.target;
      if (state.mode === 'source') { revealHeadingInSource(idx); return; }

      const list = $$('h1,h2,h3,h4,h5,h6', els.doc);
      const h = list[idx];
      if (!h) return;
      const top = els.scroller.scrollTop + (h.getBoundingClientRect().top - els.scroller.getBoundingClientRect().top) - 22;
      els.scroller.scrollTo({ top: Math.max(top, 0), behavior: 'smooth' });
    });

    els.scroller.addEventListener('scroll', syncToc, { passive: true });
    window.addEventListener('resize', () => { refreshHeadPos(); syncToc(); });

    /* text size popover */
    (function initTextSize() {
      const read = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--doc-size')) || 16;
      const sync = (px) => {
        els.sizeRange.value = px;
        els.sizeVal.textContent = px + ' px';
      };
      sync(read());

      els.btnText.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = els.textPop.hidden;
        closeMenus();
        els.textPop.hidden = !open;
        if (open) sync(read());
      });
      els.textPop.addEventListener('click', (e) => {
        e.stopPropagation();
        const b = e.target.closest('[data-size]');
        if (b) { sync(applyFontSize(read() + Number(b.dataset.size))); refreshHeadPos(); }
      });
      els.sizeRange.addEventListener('input', () => {
        sync(applyFontSize(Number(els.sizeRange.value)));
        refreshHeadPos();
      });
      els.sizeReset.addEventListener('click', () => { sync(applyFontSize(16)); refreshHeadPos(); });
      document.addEventListener('click', () => { els.textPop.hidden = true; });
    })();

    /* source editor */
    els.source.addEventListener('input', onSourceInput);
    ['keyup', 'click', 'select', 'focus'].forEach((ev) => els.source.addEventListener(ev, updateSrcPos));

    /* coloured twin of the textarea (see highlight.js) */
    if (window.MDSourceHL) {
      srcHL = window.MDSourceHL.mount(els.source, els.srcHl);
    }

    els.source.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        if (e.shiftKey) outdentSource();
        else if (els.source.selectionStart !== els.source.selectionEnd) indentSource();
        else insertAtCaret('  ');
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (continueList()) return;
      }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        renderDoc({ keepScroll: true });
        toast('Rendered', 'ok');
      }
    });

    /* sidebar splitter */
    (function initSplitter() {
      let dragging = false;
      els.splitter.addEventListener('pointerdown', (e) => {
        dragging = true;
        els.splitter.classList.add('dragging');
        els.splitter.setPointerCapture(e.pointerId);
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
      });
      els.splitter.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const w = clamp(e.clientX - els.app.getBoundingClientRect().left, 180, 520);
        document.documentElement.style.setProperty('--sidebar-w', w + 'px');
        store.set(STORE.width, w);
      });
      const stop = () => {
        if (!dragging) return;
        dragging = false;
        els.splitter.classList.remove('dragging');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      };
      els.splitter.addEventListener('pointerup', stop);
      els.splitter.addEventListener('pointercancel', stop);
      els.splitter.addEventListener('dblclick', () => {
        document.documentElement.style.setProperty('--sidebar-w', '264px');
        store.set(STORE.width, 264);
      });
    })();

    /* drag & drop */
    ['dragenter', 'dragover'].forEach((ev) => {
      window.addEventListener(ev, (e) => {
        if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
        e.preventDefault();
        document.body.classList.add('dropping');
      });
    });
    window.addEventListener('dragleave', (e) => {
      if (e.relatedTarget === null) document.body.classList.remove('dropping');
    });
    window.addEventListener('drop', async (e) => {
      document.body.classList.remove('dropping');
      if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
      e.preventDefault();
      const f = e.dataTransfer.files[0];
      if (!/\.(md|markdown|mdown|txt)$/i.test(f.name)) { toast('Only .md / .markdown / .txt files can be opened', 'err'); return; }
      try {
        const text = await f.text();
        loadDocument(text, f.name, null);
      } catch (err) { toast('Could not read the file: ' + err.message, 'err'); }
    });

    /* keyboard */
    window.addEventListener('keydown', (e) => {
      const ctrl = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();

      if (k === 'escape') {
        if (!els.modal.hidden) { closeModal(); return; }
        closeMenus();
        return;
      }
      if (ctrl && !e.shiftKey && k === 's') { e.preventDefault(); saveFile(false); return; }
      if (ctrl && e.shiftKey && k === 's') { e.preventDefault(); saveFile(true); return; }
      if (ctrl && k === 'o') { e.preventDefault(); openFile(); return; }
      if (ctrl && k === 'n') { e.preventDefault(); newDocument(); return; }
      if (ctrl && k === 'p') { e.preventDefault(); window.print(); return; }
      if (ctrl && e.shiftKey && k === 'e') { e.preventDefault(); exportHtml(); return; }
      if (ctrl && k === 'b') { e.preventDefault(); toggleSidebar(); return; }
      if (ctrl && k === 'e' && !e.shiftKey) { e.preventDefault(); doAction('readonly'); return; }
      if (ctrl && e.shiftKey && k === 'l') { e.preventDefault(); toggleTheme(); return; }
      if (ctrl && !e.shiftKey && (k === '1' || k === '2' || k === '3')) {
        e.preventDefault();
        setMode(k === '1' ? 'preview' : k === '2' ? 'source' : 'split');
        return;
      }
      if (ctrl && (k === '=' || k === '+')) { e.preventDefault(); doAction('fontUp'); return; }
      if (ctrl && k === '-') { e.preventDefault(); doAction('fontDown'); return; }
      if (ctrl && k === '0') { e.preventDefault(); doAction('fontReset'); return; }
      if (k === 'f1') { e.preventDefault(); openHelp('guide'); return; }
      if (k === 'f2') { e.preventDefault(); openHelp('markdown'); return; }
      if (k === 'f3') { e.preventDefault(); openHelp('math'); return; }
      if (k === 'f9') { e.preventDefault(); doAction('focus'); return; }
    });

    window.addEventListener('beforeunload', (e) => {
      if (state.editing >= 0 || state.inline >= 0) commitActive();
      snapshot();
      if (docs.some((d) => d.dirty)) { e.preventDefault(); e.returnValue = ''; }
    });

    /* drop hint */
    const st = document.createElement('style');
    st.textContent = 'body.dropping::after{content:"Drop to open";position:fixed;inset:0;display:grid;place-items:center;' +
      'background:rgba(0,0,0,.55);color:#fff;font:15px/1 -apple-system,"Microsoft YaHei";z-index:400;' +
      'border:3px dashed var(--accent);backdrop-filter:blur(2px)}';
    document.head.appendChild(st);
  }

  /* ============================================================
     Opened from Explorer (file association)
     A file:// page may not read arbitrary local paths, so MDStudio.exe
     writes the file content into pending.js and we pick it up here.
     ============================================================ */
  function decodeLaunch(info) {
    const bin = atob(info.b64);
    const bytes = new Uint8Array(bin.length);
    for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);

    const bad = (s) => (s.match(/\uFFFD/g) || []).length;
    let text = new TextDecoder('utf-8').decode(bytes);
    if (bad(text) > 0) {
      try {
        const alt = new TextDecoder('gbk').decode(bytes);
        if (bad(alt) < bad(text)) text = alt;
      } catch (e) { /* keep utf-8 */ }
    }
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return text;
  }

  function replaceActiveDoc(text, name) {
    const d = activeDoc();
    if (!d) { loadDocument(text, name, null); return; }
    d.name = name;
    d.source = text;
    d.blocks = splitBlocks(text);
    d.scroll = 0;
    d.dirty = false;
    d.handle = null;

    state.name = name;
    state.source = text;
    state.blocks = d.blocks;
    state.handle = null;
    state.dirty = false;
    state.editing = -1;
    state.inline = -1;

    syncSourcePane();
    renderDoc();
    els.scroller.scrollTop = 0;
    renderTabs();
    updateStatus();
    persistSoon();
  }

  function consumeLaunchFile() {
    const info = window.__MD_OPEN__;
    if (!info) return;
    if (!info.b64) {           /* launcher written without a payload */
      window.__MD_OPEN__ = null;
      return;
    }

    const token = String(info.t || '');
    if (token && store.get(STORE.launch, '') === token) return;   /* F5 / same hand-over */
    if (token) store.set(STORE.launch, token);
    window.__MD_OPEN__ = null;      /* consumed: later polls see the same token */

    let text;
    try {
      text = decodeLaunch(info);
    } catch (e) {
      toast('Could not read the file handed over by the launcher', 'err');
      return;
    }

    const name = info.name || 'Untitled.md';
    const first = docs[0];
    const onlyPlaceholder = docs.length === 1 && first && !first.dirty &&
      (!first.source.trim() || first.source === DEFAULT_DOC);

    if (onlyPlaceholder) replaceActiveDoc(text, name);
    else loadDocument(text, name, null);

    els.statusHint.textContent = (info.path || name) + ' · first save asks where to write';
    toast('Opened ' + name, 'ok');
  }

  /* ============================================================
     Boot
     ============================================================ */
  function restoreDocuments() {
    let parsed = null;
    try { parsed = JSON.parse(store.get(STORE.tabs, 'null')); } catch (e) { parsed = null; }

    if (Array.isArray(parsed) && parsed.length) {
      docs = parsed.map((d) => ({
        id: d.id || ++seq,
        name: d.name || 'Untitled.md',
        source: String(d.source || ''),
        blocks: splitBlocks(String(d.source || '')),
        handle: null,
        handleLoaded: false,
        dirty: false,
        scroll: d.scroll || 0
      }));
      seq = Math.max(seq, Number(store.get(STORE.seq, '0')) || 0, ...docs.map((d) => d.id));
    } else {
      const legacy = store.get(STORE.legacyDoc, null);
      const legacyName = store.get(STORE.legacyName, 'Untitled.md');
      const text = legacy && legacy.trim() ? legacy : DEFAULT_DOC;
      const name = legacy && legacy.trim() ? (legacyName || 'Untitled.md') : 'Untitled.md';
      const d = makeDoc(text, name);
      d.blocks = splitBlocks(text);
      docs = [d];
      seq = d.id;
    }

    const wanted = Number(store.get(STORE.active, '0'));
    const first = docs.find((d) => d.id === wanted) || docs[0];
    activeId = null;
    activate(first);
    if (!first) return;

    /* lazily re-attach the file handles */
    docs.forEach((d) => {
      if (d.handleLoaded) return;
      d.handleLoaded = true;
      idb.get('h' + d.id).then((h) => {
        if (!h) return;
        d.handle = h;
        if (d.id === activeId) {
          state.handle = h;
          els.statusHint.textContent = 'Linked to ' + d.name + ' · Ctrl+S writes back';
        }
      }).catch(() => { });
    });
  }

  function init() {
    els.app = $('#app');
    els.doc = $('#doc');
    els.scroller = $('#scroller');
    els.stage = $('#stage');
    els.source = $('#source');
    els.srcPos = $('#srcPos');
    els.srcHl = $('#srcHl');
    els.tabs = $('#tabs');
    els.btnNewTab = $('#btnNewTab');
    els.toc = $('#toc');
    els.tocCount = $('#tocCount');
    els.sidebarFoot = $('#sidebarFoot');
    els.fileName = $('#fileName');
    els.dirtyDot = $('#dirtyDot');
    els.statusHint = $('#statusHint');
    els.statWords = $('#statWords');
    els.statLines = $('#statLines');
    els.statMode = $('#statMode');
    els.splitter = $('#splitter');
    els.modal = $('#modal');
    els.modalTabs = $('#modalTabs');
    els.modalTitle = $('#modalTitle');
    els.modalBody = $('#modalBody');
    els.modalClose = $('#modalClose');
    els.fileInput = $('#fileInput');
    els.toasts = $('#toasts');
    els.btnOpen = $('#btnOpen');
    els.btnSave = $('#btnSave');
    els.btnTheme = $('#btnTheme');
    els.btnText = $('#btnText');
    els.textPop = $('#textPop');
    els.sizeRange = $('#sizeRange');
    els.sizeVal = $('#sizeVal');
    els.sizeReset = $('#sizeReset');
    els.modeswitch = $('#modeswitch');
    els.sidebar = $('#sidebar');

    applyTheme(store.get(STORE.theme, window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
    applyFontSize(parseFloat(store.get(STORE.size, '16')));
    document.documentElement.style.setProperty('--sidebar-w', clamp(parseFloat(store.get(STORE.width, '264')), 180, 520) + 'px');
    if (store.get(STORE.sidebar, '1') === '0') els.app.classList.add('no-sidebar');
    if (store.get(STORE.readonly, '0') === '1') {
      state.readonly = true;
      els.doc.classList.add('readonly');
    }

    const savedMode = store.get(STORE.mode, 'preview');
    state.mode = MODE_LABEL[savedMode] ? savedMode : 'preview';
    els.stage.className = 'stage ' + state.mode;
    $$('#modeswitch button').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));

    bindEvents();
    updateSrcPos();
    restoreDocuments();
    consumeLaunchFile();
    watchHandOver();
    const MJ = window.MathJax;
    if (MJ && MJ.startup && MJ.startup.promise) {
      MJ.startup.promise.then(() => typeset()).catch(() => { });
    }
  }

  /* A second double-click on a .md file does not open another window:
     the launcher hands the content over and rewrites pending.js with a
     fresh token. This re-reads that file and only acts on a new token. */
  function watchHandOver() {
    let busy = false;
    /* pending.js is gitignored, so a fresh clone simply has no such file.
       One failed load is enough to know that: stop polling instead of
       asking the disk for a missing file every 2.5 seconds. A page that
       was started by the launcher always has the file - the launcher
       blanks it rather than deleting it. */
    let gone = false;
    const check = () => {
      /* No document.hidden test here on purpose: a minimised window is
         exactly when a hand-over is most likely, and reading one small
         local file costs nothing. */
      if (busy || gone) return;
      busy = true;
      const tag = document.createElement('script');
      tag.src = 'pending.js?_=' + Date.now();
      tag.onload = () => {
        tag.remove();
        busy = false;
        try { consumeLaunchFile(); } catch (e) { }
      };
      tag.onerror = () => { tag.remove(); busy = false; gone = true; };
      document.head.appendChild(tag);
    };
    setInterval(check, 2500);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
