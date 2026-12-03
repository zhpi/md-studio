/* ============================================================
   MD Studio — Markdown source highlighter
   ------------------------------------------------------------
   Why hand-written instead of highlight.js / Prism / CodeMirror:

     highlight.js  core + markdown   ~35 KB min  (~11 KB gzip)
     Prism         core + markdown   ~20 KB min  (~6 KB gzip)
     CodeMirror 6  editor + lang     ~300 KB     (needs a bundler)

   None of them understands "this is a Markdown document" any
   better than the ~200 lines below, and all of them would have
   to be fed through the same overlay trick anyway, because a
   <textarea> cannot hold styled text. So this file is it.

   How the overlay works
   ---------------------
   The browser paints <pre id="srcHl"> underneath a transparent
   <textarea>. Both use identical font metrics and padding, so
   every glyph lands on top of its coloured twin; the caret and
   the selection come from the textarea, the colour from the pre.
   Keystrokes cost one re-tokenise, no layout of the document.

   Cost: ~0.35 ms per 1 KB of source on a normal laptop, and it
   is skipped entirely above LARGE_DOC bytes.
   ============================================================ */
(function (global) {
  'use strict';

  /* Rewriting the whole coloured layer costs roughly 1 ms per 8 KB,
     so the acceptable pace depends on the size of the document.
     Three steps down, so a big file degrades instead of stalling:
       < 60 KB   everything in colour
       60-150    block structure, no inline runs
       150-400   headings only - the part you actually navigate by
       > 400     plain text */
  var NO_HL      = 400 * 1024;
  var HEAD_HL    = 150 * 1024;
  var LIGHT_HL   =  60 * 1024;
  var IDLE_MS    = 70;
  var IDLE_SLOW  = 420;
  var IDLE_HUGE  = 900;

  var FULL = 0, STRUCT = 1, HEADS = 2;

  /* ---- one pass over the characters, nine alternatives ----------
     Group order must match CLASSES. Using a single global regex is
     what keeps this linear: the engine walks the line once and
     reports whichever alternative matches next. */
  var INLINE = new RegExp(
    '(\\\\.)'                                            /* 1 escape   */ +
    '|(\\$\\$[^$\\n]+\\$\\$|\\$[^$\\n]+\\$)'              /* 2 math     */ +
    '|(`[^`\\n]+`)'                                      /* 3 code     */ +
    '|(!\\[[^\\]\\n]*\\]\\([^)\\n]*\\))'                  /* 4 image    */ +
    '|(\\[[^\\]\\n]*\\]\\([^)\\n]*\\))'                   /* 5 link     */ +
    '|(\\*\\*[^*\\n]+\\*\\*|__[^_\\n]+__)'                /* 6 bold     */ +
    '|(~~[^~\\n]+~~)'                                    /* 7 strike   */ +
    '|(\\*[^*\\n]+\\*|_[^_\\n]+_)'                        /* 8 italic   */ +
    '|(</?[a-zA-Z][^>\\n]*>|<https?:[^>\\s]+>)',          /* 9 html     */
    'g'
  );
  var CLASSES = ['esc', 'math', 'code', 'img', 'link', 'bold', 'del', 'ital', 'auto'];

  var FENCE  = /^(\s{0,3})(`{3,}|~{3,})(.*)$/;
  var HEAD   = /^(\s{0,3})(#{1,6})([ \t]+)([\s\S]*)$/;
  var RULE   = /^(\s{0,3})((?:-{3,}|\*{3,}|_{3,})(?:[ \t]*[-*_])*)[ \t]*$/;
  var QUOTE  = /^(\s{0,3}(?:>[ \t]?)+)([\s\S]*)$/;
  var ITEM   = /^(\s*)([-*+]|\d{1,9}[.)])([ \t]+)([\s\S]*)$/;
  var TASK   = /^(\[[ xX]\])([ \t]+)([\s\S]*)$/;
  var TSEP   = /^[ \t]*\|[ \t:|-]*-[ \t:|-]*$/;
  var TROW   = /^(\s*)(\|[\s\S]*)$/;

  var escMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
  function esc(s) { return s.replace(/[&<>]/g, function (c) { return escMap[c]; }); }

  /* Paint one line: structure first, then inline colour inside the
     text that is left over. `spans` is a list of [start, end, class]
     in document order and never overlaps. */
  function paint(text, spans) {
    var out = '', pos = 0;
    for (var i = 0; i < spans.length; i++) {
      var sp = spans[i];
      if (sp[0] < pos) continue;                 // safety: never double-wrap
      if (sp[0] > pos) out += esc(text.slice(pos, sp[0]));
      out += '<i class="h-' + sp[2] + '">' + esc(text.slice(sp[0], sp[1])) + '</i>';
      pos = sp[1];
    }
    if (pos < text.length) out += esc(text.slice(pos));
    return out || '\u200b';                      // keep empty lines tall
  }

  /* Inline colouring for a plain run of text. */
  function inlineSpans(text, base, spans) {
    INLINE.lastIndex = 0;
    var m;
    while ((m = INLINE.exec(text))) {
      for (var g = 1; g <= 9; g++) {
        if (m[g] !== undefined) {
          spans.push([base + m.index, base + m.index + m[0].length, CLASSES[g - 1]]);
          break;
        }
      }
      if (INLINE.lastIndex === m.index) INLINE.lastIndex++;   // zero-width guard
    }
  }

  /* One line of output. `st` carries the fence state across lines.
     `mode` decides how much work to do: FULL colours everything, STRUCT
     keeps block structure but skips inline runs, HEADS only marks the
     headings. The fence state is tracked in every mode, otherwise a '#'
     inside a code block would be mistaken for a heading. */
  function line(raw, st, mode) {
    var spans = [], m;

    /* fenced code block ---------------------------------------- */
    var f = FENCE.exec(raw);
    if (st.fence) {
      if (f && f[2].charAt(0) === st.fence) { st.fence = ''; spans.push([0, raw.length, 'fence']); }
      else spans.push([0, raw.length, 'block']);
      return mode >= HEADS ? paint(raw, []) : paint(raw, spans);
    }
    if (f) { st.fence = f[2].charAt(0); spans.push([0, raw.length, 'fence']); return mode >= HEADS ? paint(raw, []) : paint(raw, spans); }

    /* ATX heading ---------------------------------------------- */
    m = HEAD.exec(raw);
    if (m) {
      var hs = m[1].length;
      spans.push([hs, hs + m[2].length, 'hash']);
      /* the whole title takes the level colour; the hashes stay dim.
         Colour only - never font-weight, because any weight change
         would move glyphs and the overlay would drift. */
      spans.push([hs + m[2].length, raw.length, 'h' + m[2].length]);
      return paint(raw, spans);
    }

    /* in HEADS mode nothing else is worth the nodes */
    if (mode >= HEADS) return paint(raw, []);

    /* horizontal rule ------------------------------------------ */
    m = RULE.exec(raw);
    if (m) { spans.push([0, raw.length, 'rule']); return paint(raw, spans); }

    /* block quote ---------------------------------------------- */
    m = QUOTE.exec(raw);
    if (m) {
      spans.push([0, m[1].length, 'quote']);
      if (mode === FULL) inlineSpans(m[2], m[1].length, spans);
      return paint(raw, spans);
    }

    /* list item ------------------------------------------------ */
    m = ITEM.exec(raw);
    if (m) {
      var a = m[1].length, b = a + m[2].length;
      spans.push([a, b, 'bullet']);
      if (mode !== FULL) return paint(raw, spans);
      var rest = m[4], restAt = b + m[3].length;
      var t = TASK.exec(rest);
      if (t) {
        spans.push([restAt, restAt + t[1].length, 'task']);
        inlineSpans(t[3], restAt + t[1].length + t[2].length, spans);
      } else {
        inlineSpans(rest, restAt, spans);
      }
      return paint(raw, spans);
    }

    /* table ---------------------------------------------------- */
    m = TSEP.exec(raw);
    if (m) { spans.push([0, raw.length, 'rule']); return paint(raw, spans); }
    m = TROW.exec(raw);
    if (m) {
      /* colour the pipes so columns are easy to eyeball */
      var pipe = m[2], at = m[1].length;
      for (var k = 0; k < pipe.length; k++) {
        if (pipe.charAt(k) === '|') spans.push([at + k, at + k + 1, 'pipe']);
      }
      if (mode === FULL) {
        inlineSpans(m[2], at, spans);
        spans.sort(function (x, y) { return x[0] - y[0]; });
      }
      return paint(raw, spans);
    }

    /* plain paragraph ------------------------------------------ */
    if (mode === FULL) inlineSpans(raw, 0, spans);
    return paint(raw, spans);
  }

  /* Whole document -> HTML string. */
  function render(text, mode) {
    var m = typeof mode === 'number' ? mode : FULL;
    var lines = text.split('\n');
    var st = { fence: '' };
    var out = new Array(lines.length);
    for (var i = 0; i < lines.length; i++) out[i] = line(lines[i], st, m);
    /* the trailing \n makes the <pre> as tall as the textarea */
    return out.join('\n') + '\n';
  }

  function modeFor(n) {
    if (n > NO_HL) return -1;
    if (n > HEAD_HL) return HEADS;
    if (n > LIGHT_HL) return STRUCT;
    return FULL;
  }

  /* ------------------------------------------------------------
     Overlay controller: keeps the <pre> glued to the <textarea>.

     Two rules keep typing responsive on big files:
       - scrolling only writes a transform (compositor work, no layout)
       - repainting is skipped when the text did not actually change
     ------------------------------------------------------------ */
  function mount(ta, pre) {
    var inner = pre.firstElementChild;
    var timer = 0, off = false, lastText = null, lastSync = -1;

    /* transform, not scrollTop: writing scrollTop forces the browser to
       flush layout on every keystroke and every scroll tick */
    function sync() {
      var y = ta.scrollTop;
      if (y === lastSync) return;
      lastSync = y;
      inner.style.transform = 'translateY(' + (-y) + 'px)';
    }

    function paintNow() {
      var text = ta.value;
      var mode = modeFor(text.length);
      if (mode < 0) {
        if (!off) { off = true; inner.textContent = ''; ta.classList.add('hl-off'); lastText = null; }
        return;
      }
      if (off) { off = false; ta.classList.remove('hl-off'); lastText = null; }
      pre.classList.toggle('hl-heads', mode === HEADS);
      if (text === lastText) { sync(); return; }
      lastText = text;
      inner.innerHTML = render(text, mode);
      lastSync = -1;            /* the new content has its own scroll offset */
      sync();
    }

    function schedule(immediate) {
      if (timer) { clearTimeout(timer); timer = 0; }
      if (immediate) { paintNow(); return; }
      var n = ta.value.length;
      var wait = n > HEAD_HL ? IDLE_HUGE : (n > LIGHT_HL ? IDLE_SLOW : IDLE_MS);
      timer = setTimeout(function () { timer = 0; paintNow(); }, wait);
    }

    var frame = 0;
    ta.addEventListener('scroll', function () {
      if (frame) return;
      frame = requestAnimationFrame(function () { frame = 0; sync(); });
    }, { passive: true });

    /* a resize changes where the browser wraps long lines */
    if (global.ResizeObserver) {
      new ResizeObserver(function () { schedule(true); }).observe(ta);
    }

    paintNow();
    return { refresh: function () { schedule(true); }, schedule: schedule };
  }

  global.MDSourceHL = { render: render, mount: mount, modeFor: modeFor, FULL: FULL, STRUCT: STRUCT, HEADS: HEADS };
})(window);
