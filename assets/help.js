/* ============================================================
   MD Studio — in-app help content (data only)
   Loaded before app.js; app.js renders it into the Help dialog.

   Syntax sections: { t: title, k: 'md' | 'math', items: [...] }
   item = { c: source, d: description, r: false to skip the render }
   Every item is shown on its own row: source on the left, real
   rendered output on the right.
   ============================================================ */
(function () {
  'use strict';

  const r = String.raw;          // keeps TeX backslashes readable
  const M = (c, d) => ({ c: c, d: d });
  const N = (c, d) => ({ c: c, d: d, r: false });

  /* one row per command, generated to keep the file short */
  const greekLower = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta',
    'theta', 'vartheta', 'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'pi', 'varpi',
    'rho', 'varrho', 'sigma', 'varsigma', 'tau', 'upsilon', 'phi', 'varphi', 'chi', 'psi', 'omega'];
  const greekUpper = ['Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Upsilon', 'Phi', 'Psi', 'Omega'];

  const greekItems = []
    .concat(greekLower.map((n) => M('\\' + n, 'lowercase ' + n)))
    .concat(greekUpper.map((n) => M('\\' + n, 'uppercase ' + n)));

  window.MD_HELP = {
    version: '1.6.0',

    /* ---------------- User guide ---------------- */
    guide: [
      '<h3>What this is</h3>',
      '<p><b>MD Studio</b> is a local Markdown reader and editor. Everything runs from a plain folder on your machine — no install, no server, no network, no upload. Text stays in your browser storage and in the files you choose.</p>',

      '<h3>Opening it</h3>',
      '<p>Double-click <code>MDStudio.exe</code>. It launches Chrome or Edge with <code>--app=</code>, which opens the page in a chromeless window — no tabs, no address bar — so it feels like a desktop app. If neither browser exists it falls back to your default browser, and opening <code>index.html</code> directly does the same.</p>',
      '<ul>',
      '<li><b>The .exe is only a launcher</b> (a few hundred KB, built from <code>launcher/</code> with <code>launcher\\build.bat</code>). It starts the window, passes the file content through <code>pending.js</code>, and exits within milliseconds — it does not stay resident and does not consume memory while you work.</li>',
      '<li><b>It does need a browser.</b> There is no bundled engine: the window is Chrome/Edge rendering a local HTML file.</li>',
      '<li><b>Cost:</b> if Chrome is already running, <code>--app</code> only adds a window (one renderer, roughly 50–80&nbsp;MB). If it is not, a full browser starts (roughly 150–250&nbsp;MB). An idle page uses essentially no CPU, and closing the window releases the memory.</li>',
      '<li>For comparison, packing this into Electron or Tauri would ship a second Chromium and usually cost more than the browser you already have open.</li>',
      '<li><b>Double-click a .md file (optional):</b> no script ships for this — point Windows at it yourself. Right-click a <code>.md</code> → <i>Open with</i> → <i>Choose another app</i> → <i>Look for another app on this PC</i> → pick <code>MDStudio.exe</code> and tick <i>Always use this app</i>. Or run <code>MDStudio.exe --install</code> once from a command prompt, which writes the association for your user account only (<code>--remove</code> undoes it). The file then opens as a tab; if a window is already open, the file is added as a new tab there instead of opening a second window. Its first save asks where to write (the browser will not grant silent write access to a path it was not given through a picker); after that it saves straight back.</li>',
      '</ul>',

      '<h3>Several documents at once</h3>',
      '<p>Each file opens in its own tab under the title bar, and every tab keeps its own text, outline, scroll position and unsaved state. Click a tab to switch, <code>+</code> or <code>Ctrl+N</code> for a new one, the <code>✕</code> on a tab (or <code>Ctrl+W</code>) to close it. Opening a file that is already open just switches to that tab instead of discarding what you had.</p>',

      '<h3>Three views</h3>',
      '<ul>',
      '<li><b>Preview</b> — the rendered document. Click any text and type: the text is edited <i>as it looks</i>, with bold, links and formulas still rendered around the caret.</li>',
      '<li><b>Source</b> — a plain Markdown code editor for the whole file.</li>',
      '<li><b>Split</b> — source on the left, live preview on the right.</li>',
      '</ul>',
      '<p>Switch with the segmented control in the title bar or <code>Ctrl+1</code> / <code>Ctrl+2</code> / <code>Ctrl+3</code>. All views share one document.</p>',

      '<h3>Editing in place</h3>',
      '<ul>',
      '<li>Hover a paragraph and a thin accent bar appears in the left margin; click it and the rendered text becomes editable right there.</li>',
      '<li><code>Enter</code> or <code>Ctrl+Enter</code> applies, <code>Esc</code> reverts, clicking elsewhere applies automatically.</li>',
      '<li>Lists (nested and task lists included), quotes, code blocks and tables are editable in place as well — click a bullet, a cell or the code and type. Inside a code block <code>Enter</code> inserts a line; finish with <code>Esc</code> or <code>Ctrl+Enter</code>.</li>',
      '<li>Formulas stay rendered while you edit around them — they are atomic, so the caret cannot get inside one.</li>',
      '<li>Nothing in Preview ever shows you raw Markdown. If a block is too exotic to convert back safely, it opens in the Source view instead of turning into a code box.</li>',
      '<li>The “+ Keep writing at the end” strip at the bottom appends a new paragraph.</li>',
      '</ul>',

      '<h3>Writing source</h3>',
      '<ul>',
      '<li>Source and Split views give you a full monospaced editor with the caret position in the header.</li>',
      '<li><b>Syntax colouring.</b> Headings, bold, italics, inline code, fenced blocks, links, images, math, list markers, task boxes, quotes, table pipes and rules are tinted as you type. It is an overlay drawn underneath a transparent textarea, so the browser still owns the caret, the selection, undo and every input-method detail. Your text is never parsed for meaning, only coloured.</li>',
      '<li><b>Big files do less.</b> Under 60&nbsp;KB everything is coloured; 60–150&nbsp;KB keeps block structure but drops inline runs; 150–400&nbsp;KB colours headings only and greys the body; past 400&nbsp;KB there is no colouring. Repainting is skipped entirely while you type and happens once you pause, which is what keeps typing smooth in a long document.</li>',
      '<li><b>Tab indents.</b> With text selected, Tab shifts every line in the selection right by two spaces and Shift+Tab shifts it back. With no selection Tab inserts two spaces at the caret, and Shift+Tab pulls the caret line back one level.</li>',
      '<li><b>Lists continue themselves.</b> Enter after a bullet, a task box or a numbered item starts the next one, with numbers counting up. Pressing Enter on an item that is still empty removes the marker and ends the list.</li>',
      '<li>Typing re-renders after a short pause, so the outline always matches.</li>',
      '<li>Clicking an outline entry jumps to that heading’s line.</li>',
      '</ul>',

      '<h3>Files</h3>',
      '<ul>',
      '<li><code>Ctrl+O</code> opens a <code>.md</code> / <code>.markdown</code> / <code>.txt</code> file, or just drag one onto the window.</li>',
      '<li><b>Where the text comes from decides how saving works.</b> A file opened with <code>Ctrl+O</code> carries a file handle, so <code>Ctrl+S</code> overwrites it in place — no dialog, no new file. A file opened by double-clicking it in Explorer carries no handle (the launcher can only hand over the text), so the first <code>Ctrl+S</code> asks where to write; pick the original file to overwrite it, or any other place to keep a copy. That choice is remembered for the rest of the session, not beyond it.</li>',
      '<li>Nothing is duplicated unless the browser refuses write access — then, and only then, <code>Ctrl+S</code> falls back to downloading a copy.</li>',
      '<li><code>Ctrl+Shift+S</code> saves as a new file, <code>Ctrl+Shift+E</code> exports a standalone HTML file, <code>Ctrl+P</code> prints or saves as PDF.</li>',
      '<li>Autosave keeps every open tab in browser storage so a crash costs you nothing. Closing a tab drops its copy; nothing is written next to your documents.</li>',
      '</ul>',

      '<h3>Outline</h3>',
      '<p>The left sidebar lists every heading of the current tab. It follows your scrolling, highlights the current section, and jumps on click. Drag its right edge to resize, double-click the edge to reset, <code>Ctrl+B</code> hides it.</p>',

      '<h3>Reading and appearance</h3>',
      '<ul>',
      '<li><b>Reading mode</b> (<code>Ctrl+E</code>) locks editing so you cannot change anything by accident.</li>',
      '<li><b>Focus mode</b> (<code>F9</code>) hides the sidebar and status bar.</li>',
      '<li><b>Theme</b> (<code>Ctrl+Shift+L</code>), <b>text size</b> — the <b>Aa</b> button in the title bar, or <code>Ctrl+=</code> / <code>Ctrl+-</code> / <code>Ctrl+0</code>. The setting only scales document text and is remembered.</li>',
      '</ul>',

      '<h3>Autosave</h3>',
      '<p>Every change is also written to browser storage a moment later, so reopening the app brings back all tabs, unsaved files included. It is a safety net, not a backup — clearing browser data removes it, so <code>Ctrl+S</code> anything you care about.</p>',

      '<h3>Known limits</h3>',
      '<ul>',
      '<li>Images need a full local path (<code>![](D:/pics/a.png)</code>) or an <code>http(s)</code> URL; relative paths resolve against <code>index.html</code> and usually miss.</li>',
      '<li>Markdown is GitHub-flavoured: tables, task lists, strikethrough. Footnotes and other extensions are not supported.</li>',
      '<li>Math is TeX via MathJax, rendered to SVG, so formulas stay sharp at any zoom.</li>',
      '</ul>',

      '<h3>Extending</h3>',
      '<p>Custom fenced blocks can be handed to your own renderer — the hook a future diagram or drawing feature would use:</p>',
      '<p><code>MDStudio.registerBlockRenderer("mermaid", fn)</code> — see the comment at the top of <code>assets/app.js</code>.</p>'
    ].join(''),

    /* ---------------- Markdown ---------------- */
    markdown: [
      {
        t: 'Headings', k: 'md', items: [
          M('# Heading 1', 'Level 1, the largest. The outline is built from these.'),
          M('## Heading 2', 'Level 2.'),
          M('### Heading 3', 'Level 3.'),
          M('#### Heading 4', 'Level 4.'),
          M('##### Heading 5', 'Level 5.'),
          M('###### Heading 6', 'Level 6, the smallest.'),
          M('Title\n=======', 'Level 1 written with an underline.'),
          M('Title\n-------', 'Level 2 written with an underline.')
        ]
      },
      {
        t: 'Text and emphasis', k: 'md', items: [
          M('**bold**', 'Bold.'),
          M('*italic*', 'Italic.'),
          M('_italic_', 'Underscores work the same way.'),
          M('***bold italic***', 'Both at once.'),
          M('~~strikethrough~~', 'Struck out.'),
          M('`inline code`', 'Monospace; nothing inside is parsed.'),
          M('\\*escaped\\*', 'A backslash escapes a Markdown character.'),
          M('<kbd>Ctrl</kbd>', 'Raw HTML passes through inline.')
        ]
      },
      {
        t: 'Paragraphs and breaks', k: 'md', items: [
          M('first paragraph\n\nsecond paragraph', 'A blank line starts a new paragraph.'),
          M('line one  \nline two', 'Two trailing spaces force a line break.'),
          M('line one\\\nline two', 'A trailing backslash does the same.'),
          M('<br>', 'Explicit break, written as raw HTML.')
        ]
      },
      {
        t: 'Lists', k: 'md', items: [
          M('- item', 'Unordered list.'),
          M('* item', 'Asterisk bullet, same thing.'),
          M('+ item', 'Plus bullet, same thing.'),
          M('1. first', 'Ordered list; numbers renumber themselves.'),
          M('- item\n  - nested', 'Two spaces of indentation nest a level.'),
          M('- [ ] to do', 'Unchecked task.'),
          M('- [x] done', 'Checked task.')
        ]
      },
      {
        t: 'Quotes', k: 'md', items: [
          M('> quoted text', 'Blockquote.'),
          M('> outer\n>> inner', 'Nested quote.'),
          M('> ## Heading\n> - a list', 'Any block content can live inside a quote.')
        ]
      },
      {
        t: 'Code', k: 'md', items: [
          M('```python\nprint("hi")\n```', 'Fenced block; the word after the fence sets the language.'),
          M('```\nplain text\n```', 'Fence without a language.'),
          M('~~~\nplain text\n~~~', 'Tilde fences are equivalent.'),
          M('    indented code', 'Four leading spaces also make a code block.')
        ]
      },
      {
        t: 'Tables', k: 'md', items: [
          M('| Name | Qty |\n| --- | --- |\n| Apple | 12 |\n| Pear | 7 |', 'Header row, separator row, then data.'),
          M('| L | C | R |\n| :-- | :-: | --: |\n| a | b | c |', 'Colons in the separator row set the alignment.'),
          M('| `code` | **bold** |\n| --- | --- |', 'Inline formatting works inside cells.'),
          N('\\|', 'Escape a pipe that belongs to the text.')
        ]
      },
      {
        t: 'Links and images', k: 'md', items: [
          M('[text](https://example.com)', 'Link — opens in a new window.'),
          M('[text](https://example.com "Title")', 'Link with a tooltip.'),
          M('<https://example.com>', 'Bare autolink.'),
          M('[text][id]\n\n[id]: https://example.com', 'Reference-style link, definition collected at the bottom.'),
          N('![alt](D:/pics/a.png)', 'Image — use a full path or an http(s) URL.'),
          N('[![alt](D:/pics/a.png)](https://example.com)', 'Image that links somewhere.'),
          M('[Jump](#sec2)', 'Anchor link; headings get ids sec0, sec1, …')
        ]
      },
      {
        t: 'Miscellaneous', k: 'md', items: [
          M('---', 'Horizontal rule.'),
          N('<!-- note -->', 'HTML comment — not rendered.'),
          N('#hashtag', 'Just text; hashtags are not tags here.')
        ]
      }
    ],

    /* ---------------- LaTeX ---------------- */
    math: [
      {
        t: 'Delimiters', k: 'math', items: [
          M('$E = mc^2$', 'Inline math, flows with the sentence.'),
          M('$$\n\\int_0^1 f(x)\\,\\mathrm{d}x\n$$', 'Display math: own paragraph, centred, larger.'),
          M('\\(x^2 + y^2\\)', 'Alternative inline delimiter.'),
          M('\\[x^2 + y^2\\]', 'Alternative display delimiter.'),
          M('\\text{energy } E', 'Normal text inside math.')
        ]
      },
      {
        t: 'Powers, indices, roots', k: 'math', items: [
          M('x^2', 'Superscript.'),
          M('x^{n+1}', 'Braces group a multi-character exponent.'),
          M('a_i', 'Subscript.'),
          M('a_{i,j}', 'Braces group a multi-character subscript.'),
          M('x_n^2', 'Both at once.'),
          M("x''", 'Prime.'),
          M('\\sqrt{x}', 'Square root.'),
          M('\\sqrt[3]{x}', 'n-th root.')
        ]
      },
      {
        t: 'Fractions and binomials', k: 'math', items: [
          M('\\frac{a+b}{c}', 'Fraction.'),
          M('\\dfrac{1}{2}', 'Display-size fraction, taller inline.'),
          M('\\tfrac{1}{2}', 'Text-size fraction.'),
          M('\\binom{n}{k}', 'Binomial coefficient.'),
          M('a \\over b', 'TeX primitive form of a fraction.')
        ]
      },
      {
        t: 'Sums, products, integrals, limits', k: 'math', items: [
          M('\\sum_{i=1}^{n} i', 'Sum.'),
          M('\\prod_{k=1}^{n} k', 'Product.'),
          M('\\int_0^1 f(x)\\,dx', 'Definite integral.'),
          M('\\iint', 'Double integral.'),
          M('\\oint', 'Contour integral.'),
          M('\\lim_{x \\to 0} \\frac{\\sin x}{x}', 'Limit.'),
          M('\\max_{x} f(x)', 'Maximum with a subscript.')
        ]
      },
      { t: 'Greek letters', k: 'math', items: greekItems },
      {
        t: 'Relations', k: 'math', items: [
          M('a = b', 'Equality.'),
          M('a \\neq b', 'Not equal.'),
          M('a < b', 'Less than.'),
          M('a \\leq b', 'Less or equal.'),
          M('a \\geq b', 'Greater or equal.'),
          M('a \\approx b', 'Approximately.'),
          M('a \\equiv b', 'Identical / defined as.'),
          M('a \\sim b', 'Similar.'),
          M('a \\propto b', 'Proportional to.'),
          M('a \\ll b', 'Much less than.'),
          M('a \\gg b', 'Much greater than.'),
          M('a \\perp b', 'Perpendicular.'),
          M('a \\parallel b', 'Parallel.'),
          M('a \\in A', 'Element of.'),
          M('a \\notin A', 'Not an element of.'),
          M('A \\subset B', 'Strict subset.'),
          M('A \\subseteq B', 'Subset or equal.'),
          M('A \\cup B', 'Union.'),
          M('A \\cap B', 'Intersection.')
        ]
      },
      {
        t: 'Operators and symbols', k: 'math', items: [
          M('a \\times b', 'Multiplication cross.'),
          M('a \\cdot b', 'Dot product / multiplication.'),
          M('a \\div b', 'Division.'),
          M('\\pm', 'Plus-minus.'),
          M('\\mp', 'Minus-plus.'),
          M('\\ast', 'Asterisk; use this instead of * near emphasis.'),
          M('\\star', 'Star.'),
          M('\\circ', 'Composition / degree.'),
          M('\\oplus', 'Direct sum.'),
          M('\\otimes', 'Tensor product.'),
          M('\\infty', 'Infinity.'),
          M('\\partial', 'Partial derivative.'),
          M('\\nabla', 'Nabla / gradient.'),
          M('\\forall', 'For all.'),
          M('\\exists', 'There exists.'),
          M('\\neg', 'Not.'),
          M('\\land', 'And.'),
          M('\\lor', 'Or.'),
          M('\\therefore', 'Therefore.'),
          M('\\because', 'Because.'),
          M('\\emptyset', 'Empty set.'),
          M('\\hbar', 'Reduced Planck constant.'),
          M('n!', 'Factorial.'),
          M('\\lfloor x \\rfloor', 'Floor.'),
          M('\\lceil x \\rceil', 'Ceiling.')
        ]
      },
      {
        t: 'Arrows', k: 'math', items: [
          M('\\to', 'Right arrow, short form.'),
          M('\\rightarrow', 'Right arrow.'),
          M('\\leftarrow', 'Left arrow.'),
          M('\\leftrightarrow', 'Both ways.'),
          M('\\Rightarrow', 'Implies.'),
          M('\\Leftarrow', 'Implied by.'),
          M('\\Leftrightarrow', 'If and only if.'),
          M('\\mapsto', 'Maps to.'),
          M('\\longrightarrow', 'Long right arrow.'),
          M('\\uparrow', 'Up.'),
          M('\\downarrow', 'Down.'),
          M('\\xrightarrow{n \\to \\infty}', 'Arrow with a label above.')
        ]
      },
      {
        t: 'Delimiters and sizing', k: 'math', items: [
          M('\\left( \\frac{a}{b} \\right)', 'Parentheses that grow with their content.'),
          M('\\left[ x \\right]', 'Square brackets.'),
          M('\\left\\{ x \\right\\}', 'Braces.'),
          M('\\langle u, v \\rangle', 'Angle brackets, inner product.'),
          M('\\lvert x \\rvert', 'Absolute value.'),
          M('\\lVert v \\rVert', 'Norm.'),
          M('\\big( \\Big( \\bigg(', 'Manually sized delimiters.'),
          M('\\left. \\frac{dy}{dx} \\right|_{x=0}', 'Invisible delimiter with an evaluation bar.')
        ]
      },
      {
        t: 'Matrices', k: 'math', items: [
          M('\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}', 'Parenthesised matrix.'),
          M('\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}', 'Bracketed matrix.'),
          M('\\begin{vmatrix} a & b \\\\ c & d \\end{vmatrix}', 'Determinant.'),
          M('\\begin{matrix} a & b \\\\ c & d \\end{matrix}', 'Plain matrix.'),
          M('\\begin{array}{c|c} a & b \\\\ \\hline c & d \\end{array}', 'Array with a rule between columns.'),
          M('\\cdots \\quad \\vdots \\quad \\ddots', 'Ellipses used inside matrices.')
        ]
      },
      {
        t: 'Cases and multi-line', k: 'math', items: [
          M('\\begin{cases} 1 & x > 0 \\\\ 0 & x \\leq 0 \\end{cases}', 'Piecewise definition.'),
          M('\\begin{aligned} a &= b + c \\\\ &= d \\end{aligned}', 'Aligned rows; & marks the alignment point.'),
          M('\\begin{gather} a = b \\\\ c = d \\end{gather}', 'Centred rows without alignment.')
        ]
      },
      {
        t: 'Fonts and text', k: 'math', items: [
          M('\\text{if } x > 0', 'Upright text inside math.'),
          M('\\mathrm{d}x', 'Upright roman, used for differentials.'),
          M('\\mathbf{v}', 'Bold.'),
          M('\\mathbb{R}', 'Number set.'),
          M('\\mathcal{L}', 'Calligraphic.'),
          M('\\mathfrak{g}', 'Fraktur.')
        ]
      },
      {
        t: 'Accents and decorations', k: 'math', items: [
          M('\\vec{v}', 'Vector arrow.'),
          M('\\hat{x}', 'Hat.'),
          M('\\bar{x}', 'Bar.'),
          M('\\tilde{x}', 'Tilde.'),
          M('\\dot{x}', 'First derivative in time.'),
          M('\\ddot{x}', 'Second derivative in time.'),
          M('\\overline{AB}', 'Overline.'),
          M('\\underline{x}', 'Underline.'),
          M('\\overbrace{a+b}^{n}', 'Brace above with a label.'),
          M('\\underbrace{a+b}_{n}', 'Brace below with a label.')
        ]
      },
      {
        t: 'Spacing', k: 'math', items: [
          M('a\\,b', 'Thin space.'),
          M('a\\;b', 'Thicker space.'),
          M('a\\quad b', 'Wide space.'),
          M('\\hspace{1cm}x', 'Explicit space.'),
          M('\\displaystyle \\sum_{i=1}^{n}', 'Force display style inside a line.'),
          M('a \\atop b', 'Stack two expressions without a bar.')
        ]
      },
      {
        t: 'Common mistakes', k: 'math', items: [
          N('$ x $', 'Spaces just inside the dollars stop it from rendering.'),
          N('\\', 'A row break is two backslashes, not one.'),
          N('&', 'Column separator in matrices, alignment point in aligned.'),
          N('\\%', 'Percent, hash and ampersand need a backslash in TeX.'),
          N('{ }', 'Braces group things and never need escaping.')
        ]
      }
    ],

    /* ---------------- Shortcuts ---------------- */
    shortcuts: [
      ['New document', 'Ctrl + N'],
      ['Open file', 'Ctrl + O'],
      ['Save', 'Ctrl + S'],
      ['Save as…', 'Ctrl + Shift + S'],
      ['Close the current tab', 'menu File › Close Tab'],
      ['Export HTML', 'Ctrl + Shift + E'],
      ['Print / save as PDF', 'Ctrl + P'],
      ['Preview view', 'Ctrl + 1'],
      ['Source view', 'Ctrl + 2'],
      ['Split view', 'Ctrl + 3'],
      ['Show / hide outline', 'Ctrl + B'],
      ['Focus mode', 'F9'],
      ['Reading mode (editing locked)', 'Ctrl + E'],
      ['Dark / light theme', 'Ctrl + Shift + L'],
      ['Larger / smaller text', 'Ctrl + = / Ctrl + -'],
      ['Reset text size', 'Ctrl + 0'],
      ['Apply the text being edited', 'Enter or Ctrl + Enter'],
      ['Cancel editing', 'Esc'],
      ['Indent / outdent selected lines', 'Tab / Shift + Tab'],
      ['Continue a list item', 'Enter at the end of an item'],
      ['User guide', 'F1'],
      ['Markdown syntax', 'F2'],
      ['LaTeX syntax', 'F3']
    ],

    /* ---------------- About ---------------- */
    about: [
      '<p><b>MD Studio</b> {{version}} — a local Markdown reader and editor.</p>',
      '<h3>Built with</h3>',
      '<ul>',
      '<li>Markdown parsing: marked 12</li>',
      '<li>Math rendering: MathJax 3 (tex-svg) — vector output, no web font downloads</li>',
      '<li>Source colouring — hand-written, about 200 lines, no highlighter library</li>',
      '<li>File access: File System Access API with a download fallback; each tab keeps its own file handle in IndexedDB</li>',
      '<li>No framework, no build step — plain HTML, CSS and a handful of scripts</li>',
      '</ul>',
      '<h3>Privacy</h3>',
      '<p>Nothing leaves this machine. No analytics, no network requests at runtime; the libraries in <code>vendor/</code> are bundled copies.</p>',
      '<h3>Extending</h3>',
      '<p>Custom fenced blocks can be rendered by a plugin: <code>MDStudio.registerBlockRenderer(lang, fn)</code>. This is the hook a future diagram, chart or drawing feature would use.</p>'
    ].join('')
  };
})();
