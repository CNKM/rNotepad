  // ================= helpers =================
  function $(id) { return document.getElementById(id); }
  function basename(p) { if (!p) return ''; var parts = String(p).split(/[\\/]/); return parts[parts.length - 1] || p; }
  function isMdPath(p) { return /\.(md|markdown|mdown|mkd|mdwn)$/i.test(p || ''); }
  function isHtmlPath(p) { return /\.(html?|xhtml)$/i.test(p || ''); }
  function isRichKind(k) { return k === 'md' || k === 'html'; }
  // Kinds edited/displayed in the plain textarea (binary = read-only hex view).
  function isTextLike(k) { return k === 'text' || k === 'binary'; }
  // Big binaries (over the inline limit) use the paged hex viewer instead of the textarea,
  // so the whole file is browsable without loading a giant hex string into the DOM.
  function isHexTab(tab) { return !!(tab && tab.kind === 'binary' && tab.big); }
  // Very large text files (over the Rust-side inline limit) use the read-only paged text
  // viewer instead of loading the whole file into the textarea.
  function isBigTextTab(tab) { return !!(tab && tab.bigText); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function debounce(fn, ms) { var t; return function () { var args = arguments, self = this; clearTimeout(t); t = setTimeout(function () { fn.apply(self, args); }, ms); }; }
  function escapeHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function escapeRegExp(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function fontStack(f) { return '"' + f + '", Consolas, "Cascadia Mono", "Courier New", monospace'; }

  // ================= DOM refs =================
  var contentEl = $('content');
  var viewerEl = $('viewer');
  var mainEl = $('main');
  var sidebarEl = $('sidebar');
  var outlineEl = $('outline');
  var textEditorPane = $('textEditorPane');
  var lineGutter = $('lineGutter');
  var gutterSep = $('gutterSep');
  var lineGutterInner = $('lineGutterInner');
  var editorWrap = $('editorWrap');
  var currentLineEl = $('currentLine');
  var textEditor = $('textEditor');
  var hexWrap = $('hexWrap');
  var hexScroll = $('hexScroll');
  var hexSizer = $('hexSizer');
  var hexRows = $('hexRows');
  var bigTextWrap = $('bigTextWrap');
  var bigTextScroll = $('bigTextScroll');
  var bigTextSizer = $('bigTextSizer');
  var bigTextRows = $('bigTextRows');
  var hlLayer = $('hlLayer');
  var hlSourceLayer = $('hlSourceLayer');
  var mdSourcePane = $('mdSourcePane');
  var mdToolbarEl = $('mdToolbar');
  var sourceEditorEl = $('sourceEditor');
  var splitterEl = $('splitter');
  var welcomeEl = $('welcome');
  var tabsEl = $('tabs');
  var btnNewTab = $('btnNewTab');
  var btnTabList = $('btnTabList');
  var btnMenu = $('btnMenu');
  var modeBadgeEl = $('modeBadge');
  var statusbarEl = $('statusbar');
  var stLnCol = $('stLnCol');
  var stModified = $('stModified');
  var stExternal = $('stExternal');
  var stPath = $('stPath');
  var stEncoding = $('stEncoding');
  var stEol = $('stEol');
  var stZoom = $('stZoom');
  var findBarEl = $('findBar');
  var findInput = $('findInput');
  var findCountEl = $('findCount');
  var findOptionsEl = $('findOptions');
  var replaceRowEl = $('replaceRow');
  var replaceInput = $('replaceInput');
  var optMatchCase = $('optMatchCase');
  var optWholeWord = $('optWholeWord');
  var optRegex = $('optRegex');
  var gotoBarEl = $('gotoBar');
  var gotoInput = $('gotoInput');
  var ctxMenuEl = $('ctxMenu');
  var mainMenuEl = $('mainMenu');
  var modalLayer = $('modalLayer');
  var toastEl = $('toast');

  var measureMirror = document.createElement('div');
  measureMirror.id = 'measureMirror';
  document.body.appendChild(measureMirror);

  // ================= settings =================
  var DEFAULT_SETTINGS = {
    theme: 'dark', accent: '#4da3ff',
    wordWrap: true, spellCheck: false, mdAutoContinueLists: true, mdToolbar: true,
    lineHighlighter: true, lineNumbers: true, syntaxHighlight: true,
    fontFamily: 'Consolas', fontSize: 14, fontStyle: 'normal', fontWeight: 'normal',
    lineEnding: 'crlf', encoding: 'utf-8', decoding: 'auto', tabBehavior: 'default',
    searchEngine: 'bing', customSearchUrl: '',
    showStatusBar: true, smartCopy: false, rememberFiles: false, exitWhenLastTabClosed: true,
    opacity: 1, recent: [],
    uiFontFamily: 'Segoe UI', uiFontSize: 14, windowStart: 'remember', alwaysOnTop: false,
    htmlPreviewScripts: true, lang: 'zh'
  };
  var FONTS = ['Consolas', 'Cascadia Mono', 'Courier New', 'Lucida Console', 'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', 'SimSun', 'KaiTi'];
  var UI_FONTS = ['Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', 'SimSun', 'KaiTi', 'Consolas', 'Cascadia Mono'];
  var ENCODINGS = [
    { id: 'utf-8', label: 'UTF-8' },
    { id: 'utf-8-bom', label: 'UTF-8 BOM' },
    { id: 'utf-16le', label: 'UTF-16 LE' },
    { id: 'utf-16be', label: 'UTF-16 BE' },
    { id: 'gbk', label: 'GBK (ANSI)' },
    { id: 'gb18030', label: 'GB18030' },
    { id: 'big5', label: 'Big5' },
    { id: 'shift_jis', label: 'Shift JIS' },
    { id: 'euc-kr', label: 'EUC-KR' },
    { id: 'windows-1252', label: 'Windows-1252' }
  ];
  function encLabel(id) {
    for (var i = 0; i < ENCODINGS.length; i++) if (ENCODINGS[i].id === id) return ENCODINGS[i].label;
    return String(id || '').toUpperCase();
  }
  function eolLabel(id) { return id === 'crlf' ? 'CRLF' : (id === 'cr' ? 'CR' : 'LF'); }
  function fmtBytes(n) {
    if (n >= 1048576) return (Math.round(n / 1048576 * 100) / 100) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }

  var state = {
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    tabs: [], activeId: null, tabSeq: 0, reqSeq: 0,
    outlineVisible: true, headings: [], editingBlock: null,
    imageCache: Object.create(null), fullscreen: false
  };
  var findState = { open: false, replace: false };
  var editorMetrics = { lineHeight: 22, padTop: 10, heights: null, prefix: null };
  var gutterTimer = null;
  var previewTimer = null;
  var toastTimer = null;
  var scrollSyncLock = null;
  var activeHeadingRaf = 0;
  var pendingReqs = Object.create(null);
  var sessionChunks = Object.create(null);
// Shared result cap for every view's literal/regex find (Rust uses the same 50000).
var FIND_MAX_MATCHES = 50000;
  var updateState = { phase: 'idle', version: '', tag: '', url: '', size: 0, percent: 0, code: '', detail: '' };
  var aboutUpdateEls = null;

  function loadSettings() {
    try {
      var raw = storeGet('rnotepad.settings.v1');
      if (raw) {
        var obj = JSON.parse(raw);
        for (var k in DEFAULT_SETTINGS) if (k in obj) state.settings[k] = obj[k];
      }
    } catch (e) {}
  }
  function saveSettings() { try { storeSet('rnotepad.settings.v1', JSON.stringify(state.settings)); } catch (e) {} }
  var lastOpacity = null;
  var lastAlwaysOnTop = null;
  var opacityRaf = 0;
  var opacitySaveTimer = 0;

  // ================= i18n (zh / en / ja) =================
  var I18N = window.__i18n || {};
  function tr(s) {
    var lang = (state.settings && state.settings.lang) || 'zh';
    if (lang === 'zh') return s;
    var m = I18N[lang];
    return (m && Object.prototype.hasOwnProperty.call(m, s) && m[s]) || s;
  }
  function trf(s) {
    var out = tr(s);
    for (var i = 1; i < arguments.length; i++) out = out.split('{' + (i - 1) + '}').join(String(arguments[i]));
    return out;
  }
  function applyI18n() {
    var els = document.querySelectorAll('[data-i18n]');
    for (var i = 0; i < els.length; i++) els[i].textContent = tr(els[i].getAttribute('data-i18n'));
    var ts = document.querySelectorAll('[data-i18n-title]');
    for (var j = 0; j < ts.length; j++) ts[j].title = tr(ts[j].getAttribute('data-i18n-title'));
    var ps = document.querySelectorAll('[data-i18n-placeholder]');
    for (var k = 0; k < ps.length; k++) ps[k].placeholder = tr(ps[k].getAttribute('data-i18n-placeholder'));
  }
  function applyLanguage() {
    applyI18n();
    buildMdToolbar();
    state.tabs.forEach(function (tb) {
      if (!tb.path && (tb.name === '无标题' || tb.name === 'Untitled' || tb.name === '無題')) tb.name = tr('无标题');
    });
    renderTabs();
    applyTabToUi();
    updateStatusBar();
    updateTitle();
    if (typeof state.maximized === 'boolean') updateWinState(state.maximized);
    var sm = modalLayer.querySelector('.modal.settings');
    if (sm) {
      var active = sm.querySelector('.settings-nav-item.active');
      var tabId = active ? active.getAttribute('data-tab') : 'general';
      closeModal();
      openSettings(tabId);
    }
  }

  // ================= host bridge =================
  function host(msg) { try { window.ipc.postMessage(JSON.stringify(msg)); } catch (e) { console.error(e); } }
  // Persistent store: the page is loaded from an about:blank-like document where
  // window.localStorage is denied, so settings/session live in Rust (store.json).
  var storeData = (window.__store && typeof window.__store === 'object') ? window.__store : {};
  function storeGet(key) { return Object.prototype.hasOwnProperty.call(storeData, key) ? storeData[key] : null; }
  function storeSet(key, value) {
    var v = String(value);
    if (storeData[key] === v) return;
    storeData[key] = v;
    host({ cmd: 'storeSet', key: key, value: v });
  }
  function request(cmd, payload, cb) {
    var id = 'r' + (++state.reqSeq);
    pendingReqs[id] = cb || function () {};
    var msg = payload || {};
    msg.cmd = cmd; msg.reqId = id;
    host(msg);
    return id;
  }

  window.__host = function (msg) {
    if (typeof msg === 'string') { try { msg = JSON.parse(msg); } catch (e) { return; } }
    if (!msg || !msg.type) return;
    if (msg.type === 'sessionChunk') {
      var sc = sessionChunks[msg.chunkId];
      if (!sc) { sc = sessionChunks[msg.chunkId] = { parts: new Array(msg.total || 0), got: 0 }; }
      if (typeof msg.index === 'number' && msg.index >= 0 && msg.index < sc.parts.length && sc.parts[msg.index] === undefined) {
        sc.parts[msg.index] = msg.data; sc.got++;
      }
      return;
    }
    if (msg.reqId && pendingReqs[msg.reqId]) {
      var cb = pendingReqs[msg.reqId];
      delete pendingReqs[msg.reqId];
      if (msg.type === 'sessionData' && msg.chunked) {
        var sc = sessionChunks[msg.reqId];
        delete sessionChunks[msg.reqId];
        msg.session = (sc && sc.got === sc.parts.length) ? sc.parts.join('') : null;
      }
      cb(msg);
      return;
    }
    if (msg.type === 'init') onInit(msg.paths || []);
    else if (msg.type === 'files') openPaths(msg.paths || []);
    else if (msg.type === 'winState') updateWinState(msg.maximized, msg.fullscreen);
    else if (msg.type === 'update') onUpdateEvent(msg);
  };

  function showToast(text, level) {
    if (!text) return;
    toastEl.textContent = text;
    toastEl.className = 'toast' + (level === 'err' ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.add('hidden'); }, 2600);
  }

  // ================= theme =================
  var systemLightQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  // Solid, high-contrast colours for the hex caret block. The editor background is
  // translucent when window opacity is on, so using it as the caret text colour made
  // the glyph melt into the accent block. Deepen the block slightly and pick white or
  // near-black ink by relative luminance (equal contrast at L ≈ 0.19).
  function accentCaretColors(accent) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(accent || ''));
    var n = m ? parseInt(m[1], 16) : 0x4da3ff;
    var rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    var bg = rgb.map(function (v) { return Math.round(v * 0.8); });
    function lin(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    var lum = 0.2126 * lin(bg[0]) + 0.7152 * lin(bg[1]) + 0.0722 * lin(bg[2]);
    var hex = '#' + bg.map(function (v) { return ('0' + v.toString(16)).slice(-2); }).join('');
    return { bg: hex, ink: lum > 0.19 ? '#0f1216' : '#ffffff' };
  }
  function applyTheme() {
    var t = state.settings.theme;
    var resolved = t === 'system' ? (systemLightQuery && systemLightQuery.matches ? 'light' : 'dark') : t;
    document.body.setAttribute('data-theme', resolved);
    var accent = state.settings.accent || '#4da3ff';
    document.documentElement.style.setProperty('--accent', accent);
    document.documentElement.style.setProperty('--accent-soft', 'color-mix(in srgb, ' + accent + ' 18%, transparent)');
    document.documentElement.style.setProperty('--sel', 'color-mix(in srgb, ' + accent + ' 28%, transparent)');
    var caret = accentCaretColors(accent);
    document.documentElement.style.setProperty('--hex-caret-bg', caret.bg);
    document.documentElement.style.setProperty('--hex-caret-ink', caret.ink);
  }
  if (systemLightQuery && systemLightQuery.addEventListener) {
    systemLightQuery.addEventListener('change', function () { if (state.settings.theme === 'system') { applyTheme(); applyOpacity(state.settings.opacity); } });
  }

  // ================= frameless window =================
  var ICON_MAX = '<svg width="10" height="10" viewBox="0 0 10 10"><rect x="0.5" y="0.5" width="9" height="9" fill="none" stroke="currentColor"/></svg>';
  var ICON_RESTORE = '<svg width="10" height="10" viewBox="0 0 10 10"><rect x="0.5" y="2.5" width="7" height="7" fill="none" stroke="currentColor"/><path d="M2.5 2.5V0.5h7v7h-2" fill="none" stroke="currentColor"/></svg>';
  function updateWinState(maximized, fullscreen) {
    state.maximized = !!maximized;
    document.body.classList.toggle('maximized', !!maximized);
    if (typeof fullscreen === 'boolean') {
      state.fullscreen = fullscreen;
      document.body.classList.toggle('fullscreen', fullscreen);
      if (!fullscreen && toastEl && !toastEl.classList.contains('hidden') && toastEl.textContent === tr('按 F11 退出全屏')) {
        clearTimeout(toastTimer);
        toastEl.classList.add('hidden');
      }
    }
    var btn = $('winMax');
    if (btn) { btn.title = maximized ? tr('向下还原') : tr('最大化'); btn.innerHTML = maximized ? ICON_RESTORE : ICON_MAX; }
  }
  function applyOpacity(value) {
    var v = clamp(parseFloat(value) || 1, 0.3, 1);
    lastOpacity = v;
    var light = document.body.getAttribute('data-theme') === 'light';
    host({ cmd: 'setOpacity', value: v, tint: light ? '#ffffff' : '#0d0f12' });
    var root = document.documentElement;
    // DWM tint already carries the window opacity (value); keep CSS surface alpha low so the
    // frosted blur stays visible instead of stacking into an almost opaque dark layer.
    var surf = v * 0.4;
    root.style.setProperty('--win-alpha', String(surf));
    root.style.setProperty('--win-alpha-strong', String(Math.min(1, surf + 0.35)));
    root.classList.toggle('acrylic', v < 0.999);
    document.body.classList.toggle('acrylic', v < 0.999);
  }
