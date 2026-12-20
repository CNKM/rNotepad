/* rNotepad frontend app logic */
(function () {
  'use strict';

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
    storeData[key] = String(value);
    host({ cmd: 'storeSet', key: key, value: String(value) });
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

  // ================= tabs =================
  function activeTab() {
    for (var i = 0; i < state.tabs.length; i++) if (state.tabs[i].id === state.activeId) return state.tabs[i];
    return null;
  }

  function createTabObject(opts) {
    opts = opts || {};
    var path = opts.path || null;
    var s = state.settings;
    return {
      id: 't' + (++state.tabSeq),
      path: path,
      name: opts.name || (path ? basename(path) : tr('无标题')),
      kind: opts.kind || (path && isMdPath(path) ? 'md' : (path && isHtmlPath(path) ? 'html' : 'text')),
      text: opts.text != null ? opts.text : '',
      savedText: opts.text != null ? opts.text : '',
      encoding: opts.encoding || s.encoding || 'utf-8',
      savedEncoding: opts.encoding || s.encoding || 'utf-8',
      lineEnding: opts.lineEnding || s.lineEnding || 'crlf',
      savedLineEnding: opts.lineEnding || s.lineEnding || 'crlf',
      dirty: false, mtime: opts.mtime || 0, mode: 'viewer', zoom: opts.zoom || 1,
      scrollTop: 0, caret: 0, loaded: opts.loaded != null ? opts.loaded : !path,
      external: null, rtl: false, big: false, hex: null
    };
  }

  function recomputeDirty(tab) {
    if (tab.bigText) { tab.dirty = false; return; }
    if (tab.big && tab.hex) { tab.dirty = Object.keys(tab.hex.edits).length > 0; return; }
    tab.dirty = tab.text !== tab.savedText || tab.encoding !== tab.savedEncoding || tab.lineEnding !== tab.savedLineEnding;
  }

  function renderTabs() {
    tabsEl.innerHTML = '';
    state.tabs.forEach(function (tab) {
      var el = document.createElement('div');
      el.className = 'tab' + (tab.id === state.activeId ? ' active' : '');
      el.title = tab.path || tab.name;
      var d = document.createElement('span');
      d.className = 'tab-dirty' + (tab.dirty ? '' : ' off');
      el.appendChild(d);
      var nm = document.createElement('span');
      nm.className = 'tab-name';
      nm.textContent = tab.name;
      el.appendChild(nm);
      var cl = document.createElement('span');
      cl.className = 'tab-close';
      cl.textContent = '×';
      cl.addEventListener('click', function (e) { e.stopPropagation(); closeTab(tab.id); });
      el.appendChild(cl);
      el.addEventListener('click', function () { activateTab(tab.id); });
      el.addEventListener('auxclick', function (e) { if (e.button === 1) { e.preventDefault(); closeTab(tab.id); } });
      el.addEventListener('contextmenu', function (e) { e.preventDefault(); e.stopPropagation(); showTabContextMenu(tab, e.clientX, e.clientY); });
      tabsEl.appendChild(el);
    });
    updateTabOverflow();
  }

  // The tab list dropdown only appears when the tabs no longer fit in the tab strip.
  function updateTabOverflow() {
    if (!btnTabList) return;
    btnTabList.classList.toggle('hidden', tabsEl.scrollWidth <= tabsEl.clientWidth + 1);
  }

  // Per-keystroke path: only flip the dirty dot of the active tab instead of rebuilding
  // the whole tab strip (renderTabs forces a layout through updateTabOverflow).
  function updateActiveTabDirty() {
    var idx = -1;
    for (var i = 0; i < state.tabs.length; i++) if (state.tabs[i].id === state.activeId) { idx = i; break; }
    var el = idx >= 0 ? tabsEl.children[idx] : null;
    if (!el) return;
    var d = el.querySelector('.tab-dirty');
    if (d) d.classList.toggle('off', !state.tabs[idx].dirty);
  }

  // Keep the active tab visible when the strip is scrolled.
  function scrollActiveTabIntoView() {
    var idx = -1;
    for (var i = 0; i < state.tabs.length; i++) if (state.tabs[i].id === state.activeId) { idx = i; break; }
    var el = tabsEl.children[idx];
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function storeActiveUiState() {
    var tab = activeTab();
    if (!tab) return;
    if (isTextLike(tab.kind)) {
      if (tab.bigText) {
        tab.caret = 0;
        tab.scrollTop = bigTextScroll.scrollTop;
      } else if (tab.big) {
        tab.caret = 0;
        tab.scrollTop = hexScroll.scrollTop;
      } else {
        tab.caret = textEditor.selectionStart;
        tab.scrollTop = textEditor.scrollTop;
      }
    } else {
      tab.scrollTop = viewerEl.scrollTop;
    }
  }

  function activateTab(id) {
    if (state.activeId === id) { renderTabs(); return; }
    storeActiveUiState();
    state.activeId = id;
    renderTabs();
    applyTabToUi();
    scrollActiveTabIntoView();
    scheduleSessionSave();
  }

  function newUntitledTab(activate) {
    var tab = createTabObject({ name: tr('无标题'), kind: 'text', text: '' });
    state.tabs.push(tab);
    if (activate !== false) {
      storeActiveUiState();
      state.activeId = tab.id;
      renderTabs();
      applyTabToUi();
      scrollActiveTabIntoView();
      textEditor.focus();
    } else renderTabs();
    scheduleSessionSave();
    return tab;
  }

  function openPaths(paths) {
    var firstNew = null;
    paths.forEach(function (p) {
      var existing = null;
      for (var i = 0; i < state.tabs.length; i++) {
        if (state.tabs[i].path && state.tabs[i].path.toLowerCase() === String(p).toLowerCase()) { existing = state.tabs[i]; break; }
      }
      if (existing) { showToast(tr('文件已经打开！')); if (!firstNew) firstNew = existing; return; }
      var tab = createTabObject({ path: p });
      state.tabs.push(tab);
      if (!firstNew) firstNew = tab;
      readFileForTab(tab);
      addRecent(p);
    });
    if (firstNew) activateTab(firstNew.id);
    else renderTabs();
  }

  function readFileForTab(tab, encOverride, done) {
    tab.loading = true;
    var enc = encOverride || state.settings.decoding || 'auto';
    // Reopening with an explicit encoding forces a text decode (escape hatch for binaries);
    // "auto" keeps the binary check, so it brings a binary tab back to the hex view.
    var explicitEnc = !!(encOverride && encOverride !== 'auto');
    request('readFile', { path: tab.path, encoding: enc, binaryCheck: !explicitEnc }, function (res) {
      tab.loading = false;
      if (res.type === 'fileData') {
        if (!!res.big !== !!tab.big) tab.scrollTop = 0;
        if (!!res.bigText !== !!tab.bigText) tab.scrollTop = 0;
        tab.text = res.content;
        tab.savedText = res.content;
        tab.encoding = res.encoding; tab.savedEncoding = res.encoding;
        tab.lineEnding = res.lineEnding; tab.savedLineEnding = res.lineEnding;
        tab.mtime = res.mtime; tab.dirty = false; tab.external = null; tab.loaded = true;
        tab.ignoreMtime = 0; tab.ignoreMissing = false;
        if (tab.id === state.activeId) updateActiveTabDirty();
        tab.big = false; tab.hex = null;
        tab.bigText = false; tab.tx = null;
        if (res.bigText) {
          // Huge text file: the paged read-only viewer indexes and decodes rows on demand.
          tab.kind = 'text';
          tab.mode = 'viewer';
          tab.bigText = true;
          tab.tx = bigTextNewState(res);
          tab.binarySize = 0; tab.binaryShown = 0;
        } else if (res.binary) {
          tab.kind = 'binary';
          tab.mode = 'viewer';
          tab.binarySize = res.size || 0;
          tab.binaryShown = res.shown || 0;
          if (res.big) {
            // Big binary: only a descriptor is sent; lines are fetched on demand.
            tab.big = true;
            tab.hex = hexNewState(res);
          } else if (tab.binarySize > tab.binaryShown) {
            tab.text += '\n' + trf('… 仅显示前 {0}，文件共 {1}', fmtBytes(tab.binaryShown), fmtBytes(tab.binarySize));
            tab.savedText = tab.text;
          }
        } else if (isMdPath(tab.path)) tab.kind = 'md';
        else if (isHtmlPath(tab.path)) tab.kind = 'html';
        else tab.kind = 'text';
        if (tab.id === state.activeId) applyTabToUi(); else renderTabs();
        scheduleSessionSave();
        if (done) done(true);
      } else if (res.type === 'fileError') {
        // A tab restored from the last session whose file is gone is dropped quietly.
        if (!tab.restored) showErrorDialog(tr('文件打开错误'), trf('抱歉，文件 "{0}" 无法打开：{1}', tab.path, res.error));
        state.tabs = state.tabs.filter(function (t) { return t.id !== tab.id; });
        if (state.activeId === tab.id) {
          state.activeId = null;
          var next = state.tabs[0];
          if (next) { state.activeId = next.id; renderTabs(); applyTabToUi(); }
          else { renderTabs(); applyTabToUi(); }
        } else renderTabs();
        if (!state.tabs.length && tab.restored) newUntitledTab(true);
        scheduleSessionSave();
        if (done) done(false);
      }
    });
  }

  // Maps the error codes returned by Rust's hex parser to localized messages.
  function hexSaveErrorText(err) {
    var m = /^hex_(odd|badchar|len|range):(\d+)$/.exec(String(err || ''));
    if (!m) return err;
    var line = m[2];
    if (m[1] === 'odd') return trf('第 {0} 行十六进制位数为奇数', line);
    if (m[1] === 'badchar') return trf('第 {0} 行包含非十六进制字符', line);
    if (m[1] === 'len') return trf('第 {0} 行字节数不匹配', line);
    return trf('第 {0} 行超出文件范围', line);
  }

  // ---- per-tab save queue ----
  // Every save (auto-save, Ctrl+S, close, exit, update) goes through one per-tab queue.
  // Requests arriving while a save is in flight are coalesced: after the in-flight save
  // completes, the queue saves again only if the tab is still dirty (or Save As was asked).
  function finishSaveRequest(tab, req, result) {
    tab._saving = false;
    if (req.done) req.done(result);
    var q = tab._saveQueue || [];
    if (result !== 'saved') {
      tab._saveQueue = [];
      q.forEach(function (w) { if (w.done) w.done(result); });
      return;
    }
    pumpSaveQueue(tab);
  }

  function pumpSaveQueue(tab) {
    if (tab._saving) return;
    var q = tab._saveQueue || [];
    if (state.tabs.indexOf(tab) < 0) {
      tab._saveQueue = [];
      q.forEach(function (w) { if (w.done) w.done('saved'); });
      return;
    }
    while (q.length) {
      var req = q[0];
      if (req.coalesce && !req.opts.saveAs && !tab.dirty) {
        q.shift();
        if (req.done) req.done('saved');
        continue;
      }
      q.shift();
      tab._saving = true;
      startSave(tab, req.opts, function (result) { finishSaveRequest(tab, req, result); });
      return;
    }
    tab._saveQueue = [];
  }

  function saveTab(tab, opts, done) {
    if (!tab) { if (done) done('error'); return; }
    opts = opts || {};
    if (tab.bigText) {
      showToast(tr('大文本预览为只读，无法保存'), 'err');
      if (done) done('error');
      return;
    }
    if (!tab._saveQueue) tab._saveQueue = [];
    tab._saveQueue.push({ opts: opts, done: done || null, coalesce: !!tab._saving || tab._saveQueue.length > 0 });
    pumpSaveQueue(tab);
  }

  // Inline binary (≤ 256 KB): the whole hex text is parsed back to bytes by Rust; the tab
  // is then re-read so the dump is re-flowed at 16 bytes per line.
  function saveInlineHexTab(tab, opts, done) {
    var content = tab.text;
    request('saveHex', {
      path: opts.saveAs ? null : (tab.path || null),
      hexText: content,
      defaultName: tab.name || 'untitled.bin',
      lang: state.settings.lang
    }, function (res) {
      if (res.type === 'saved') {
        tab.path = res.path;
        tab.name = basename(res.path);
        tab.mtime = res.mtime;
        tab.external = null;
        tab.ignoreMtime = 0; tab.ignoreMissing = false;
        addRecent(res.path);
        if (tab.text === content) readFileForTab(tab);
        else {
          // Edited again while the save was in flight: keep the newer edits and mark
          // them dirty instead of overwriting them with the re-read dump.
          tab.savedText = content;
          recomputeDirty(tab);
          if (tab.id === state.activeId) updateActiveTabDirty();
        }
        showToast(tr('已保存'));
        done('saved');
      } else if (res.type === 'saveCanceled') {
        done('canceled');
      } else if (res.type === 'saveError') {
        showErrorDialog(tr('文件保存错误'), trf('抱歉，文件 "{0}" 无法保存：{1}', res.path || tab.name, hexSaveErrorText(res.error)));
        done('error');
      }
    });
  }

  // Paged binary (> 256 KB): edited lines are written back as same-size byte patches.
  function saveBigHexTab(tab, opts, done) {
    var h = tab.hex;
    var sent = Object.create(null);
    var patches = [];
    for (var k in h.edits) {
      sent[k] = h.edits[k];
      patches.push([parseInt(k, 10), h.edits[k]]);
    }
    request('saveHexEdits', {
      path: tab.path,
      saveAs: !!opts.saveAs,
      patches: patches,
      defaultName: tab.name || 'untitled.bin',
      lang: state.settings.lang
    }, function (res) {
      if (res.type === 'saved') {
        if (res.path !== tab.path) { tab.path = res.path; tab.name = basename(res.path); addRecent(res.path); }
        tab.mtime = res.mtime;
        tab.external = null;
        tab.ignoreMtime = 0; tab.ignoreMissing = false;
        if (h.bufLines) {
          for (var k2 in sent) {
            var ln = parseInt(k2, 10);
            if (ln >= h.bufStart && ln < h.bufStart + h.bufLines.length) h.bufLines[ln - h.bufStart] = sent[k2];
          }
        }
        // Drop only the edits that were actually written; edits made while the save was
        // in flight stay pending (and keep the tab dirty).
        for (var k3 in h.edits) {
          if (sent[k3] === h.edits[k3]) delete h.edits[k3];
        }
        if (!Object.keys(h.edits).length) { h.undo = []; h.redo = []; }
        h.sel = null; h.findAfter = null;
        recomputeDirty(tab);
        h.first = -1; h.last = -1; h.topPx = null;
        if (tab.id === state.activeId) {
          renderHexWindow(tab, true);
          updateCurrentLine();
          updateStatusBar();
          updateTitle();
        }
        renderTabs();
        showToast(tr('已保存'));
        done('saved');
      } else if (res.type === 'saveCanceled') {
        done('canceled');
      } else if (res.type === 'saveError') {
        showErrorDialog(tr('文件保存错误'), trf('抱歉，文件 "{0}" 无法保存：{1}', res.path || tab.name, hexSaveErrorText(res.error)));
        done('error');
      }
    });
  }

  function startSave(tab, opts, done) {
    if (tab.kind === 'binary') {
      if (tab.big && tab.hex) saveBigHexTab(tab, opts, done);
      else saveInlineHexTab(tab, opts, done);
      return;
    }
    var content = tab.text;
    var encoding = tab.encoding;
    var lineEnding = tab.lineEnding;
    request(opts.saveAs ? 'saveAs' : 'save', {
      path: opts.saveAs ? null : (tab.path || null),
      content: content,
      encoding: encoding,
      lineEnding: lineEnding,
      defaultName: tab.name || 'untitled.txt',
      lang: state.settings.lang
    }, function (res) {
      if (res.type === 'saved') {
        tab.path = res.path;
        tab.name = basename(res.path);
        tab.savedText = content;
        tab.savedEncoding = encoding;
        tab.savedLineEnding = lineEnding;
        tab.mtime = res.mtime;
        tab.external = null;
        tab.ignoreMtime = 0; tab.ignoreMissing = false;
        recomputeDirty(tab);
        if (!tab.dirty) releaseTabDraft(tab);
        addRecent(res.path);
        if (tab.dirty && state.tabs.indexOf(tab) >= 0) scheduleAutoSave(tab);
        var newKind = isMdPath(res.path) ? 'md' : (isHtmlPath(res.path) ? 'html' : 'text');
        if (newKind !== tab.kind) {
          tab.kind = newKind;
          tab.mode = 'viewer';
          if (tab.id === state.activeId) applyTabToUi();
        } else if (tab.id === state.activeId) {
          refreshActiveChrome();
        }
        renderTabs();
        showToast(tr('已保存'));
        done('saved');
      } else if (res.type === 'saveCanceled') {
        done('canceled');
      } else if (res.type === 'saveError') {
        showErrorDialog(tr('文件保存错误'), trf('抱歉，文件 "{0}" 无法保存：{1}', res.path, res.error));
        done('error');
      }
    });
  }

  function scheduleAutoSave(tab) {
    if (tab.kind === 'binary' || tab.bigText) return; // binary edits are saved explicitly (Ctrl+S); big text is read-only
    if (tab._saveTimer) clearTimeout(tab._saveTimer);
    tab._saveTimer = setTimeout(function () {
      tab._saveTimer = null;
      if (tab.path && tab.dirty) saveTab(tab);
    }, 800);
  }

  function saveAll() {
    state.tabs.forEach(function (t) { if (t.dirty) saveTab(t); });
  }

  // Save the given dirty tabs one after another, then run onDone. A canceled Save As dialog
  // or a save error stops the sequence and calls onAbort (if provided).
  function saveAllThen(tabs, onDone, onAbort) {
    var list = tabs.slice();
    var i = 0;
    function next() {
      while (i < list.length) {
        var tab = list[i++];
        if (state.tabs.indexOf(tab) < 0 || !tab.dirty) continue;
        saveTab(tab, {}, function (result) {
          if (result === 'saved') next();
          else if (onAbort) onAbort(result);
        });
        return;
      }
      onDone();
    }
    next();
  }

  function closeTab(id) {
    var tab = null;
    for (var i = 0; i < state.tabs.length; i++) if (state.tabs[i].id === id) { tab = state.tabs[i]; break; }
    if (!tab) return;
    if (tab.dirty && !tab.path) {
      showDialog({
        title: tr('是否保存更改？'), body: trf('是否保存对 “{0}” 的更改？', tab.name),
        buttons: [
          { label: tr('保存'), primary: true, onClick: function () {
              saveTab(tab, {}, function (res) { if (res === 'saved') reallyCloseTab(id); });
            } },
          { label: tr('不保存'), onClick: function () { reallyCloseTab(id); } },
          { label: tr('取消'), onClick: function () {} }
        ]
      });
      return;
    }
    if (tab.dirty && tab.path) {
      // Close only after the save succeeds; on failure the tab stays open and the error dialog shows.
      saveTab(tab, {}, function (res) { if (res === 'saved') reallyCloseTab(id); });
      return;
    }
    reallyCloseTab(id);
  }

  function reallyCloseTab(id) {
    var idx = -1;
    for (var i = 0; i < state.tabs.length; i++) if (state.tabs[i].id === id) { idx = i; break; }
    if (idx < 0) return;
    var wasActive = state.activeId === id;
    releaseTabDraft(state.tabs[idx]);
    state.tabs.splice(idx, 1);
    if (wasActive) {
      state.activeId = null;
      var next = state.tabs[Math.min(idx, state.tabs.length - 1)];
      if (next) { state.activeId = next.id; renderTabs(); applyTabToUi(); scrollActiveTabIntoView(); }
      else {
        renderTabs();
        applyTabToUi();
        if (state.settings.exitWhenLastTabClosed) closeWindowNow();
        else newUntitledTab(true); // keep one blank tab as described by the setting
      }
    } else renderTabs();
    scheduleSessionSave();
  }

  function closeMany(pred) {
    var targets = state.tabs.filter(pred);
    if (!targets.length) return;
    var hasUnsavedUntitled = targets.some(function (t) { return t.dirty && !t.path; });
    function doClose() {
      var pending = targets.slice();
      function step() {
        while (pending.length) {
          var t = pending[0];
          if (state.tabs.indexOf(t) < 0) { pending.shift(); continue; }
          if (t.dirty && t.path) {
            saveTab(t, {}, function (res) {
              if (res !== 'saved') return; // canceled or error: leave this and remaining tabs open
              reallyCloseTab(t.id);
              pending.shift();
              step();
            });
            return;
          }
          pending.shift();
          reallyCloseTab(t.id);
        }
      }
      step();
    }
    if (hasUnsavedUntitled) {
      showDialog({
        title: tr('关闭未保存的标签'), body: tr('有未保存的新建标签，确定要关闭吗？'),
        buttons: [
          { label: tr('关闭并放弃'), primary: true, onClick: doClose },
          { label: tr('取消'), onClick: function () {} }
        ]
      });
    } else doClose();
  }

  function cycleTab(dir) {
    if (state.tabs.length < 2) return;
    var idx = -1;
    for (var i = 0; i < state.tabs.length; i++) if (state.tabs[i].id === state.activeId) { idx = i; break; }
    var next = (idx + dir + state.tabs.length) % state.tabs.length;
    activateTab(state.tabs[next].id);
  }

  // ================= recent =================
  function addRecent(p) {
    if (!p) return;
    var rec = state.settings.recent || [];
    rec = rec.filter(function (x) { return String(x).toLowerCase() !== String(p).toLowerCase(); });
    rec.unshift(p);
    state.settings.recent = rec.slice(0, 15);
    saveSettings();
  }

  // ================= chrome / status bar =================
  function updateTitle() {
    var tab = activeTab();
    host({ cmd: 'title', text: (tab && tab.dirty ? '● ' : '') + (tab ? tab.name : 'rNotepad') + ' - rNotepad' });
  }
  var updateTitleSoon = debounce(updateTitle, 180);

  function refreshActiveChrome() {
    updateStatusBar();
    renderTabs();
    updateTitle();
  }

  function updateStatusBar() {
    var tab = activeTab();
    statusbarEl.classList.toggle('hidden', !state.settings.showStatusBar);
    if (!tab) {
      stLnCol.textContent = '';
      stModified.classList.add('hidden');
      stExternal.classList.add('hidden');
      stPath.textContent = '';
      stEncoding.textContent = '';
      stEncoding.title = '';
      stEol.textContent = '';
      stEol.classList.remove('hidden');
      stZoom.textContent = '';
      return;
    }
    var isBin = tab.kind === 'binary';
    stPath.textContent = tab.path || tr('未保存');
    stEncoding.textContent = isBin ? tr('二进制') : encLabel(tab.encoding);
    stEncoding.title = isBin ? tr('二进制文件（十六进制视图）') : (tab.bigText ? tr('大文本预览（只读）') : '');
    stEol.textContent = isBin ? '' : eolLabel(tab.lineEnding);
    stEol.classList.toggle('hidden', isBin);
    stZoom.textContent = Math.round(tab.zoom * 100) + '%';
    if (tab.bigText) {
      var sm = tab.tx && tab.tx.selMeta;
      stLnCol.textContent = sm ? ('Ln ' + sm.ln + ', Col ' + sm.col) : 'Ln 1, Col 1';
    } else if (tab.big) {
      var hx = tab.hex;
      stLnCol.textContent = 'Ln ' + (((hx && hx.selLine) || 0) + 1) + ', Col ' + ((hx && hx.caret ? hx.caret.byte + 1 : 1));
    } else if (isTextLike(tab.kind)) {
      var lc = lineColAt(tab.text, textEditor.selectionStart);
      var sel = textEditor.selectionEnd - textEditor.selectionStart;
      stLnCol.textContent = 'Ln ' + lc.line + ', Col ' + lc.col + (sel > 0 ? trf(' ({0} 已选)', sel) : '');
    } else if (tab.mode === 'split') {
      var lc2 = lineColAt(tab.text, sourceEditorEl.selectionStart);
      stLnCol.textContent = 'Ln ' + lc2.line + ', Col ' + lc2.col;
    } else {
      stLnCol.textContent = '';
    }
    stModified.classList.toggle('hidden', !tab.dirty);
    stModified.textContent = tr('已修改');
    stExternal.classList.toggle('hidden', !tab.external);
    stExternal.textContent = tab.external === 'missing' ? tr('文件已移动、重命名或删除') : tr('文件已被外部修改');
  }

  // Line-start offsets cache (rebuilt lazily when the text changes) — keeps line/column
  // lookups O(log n) instead of slicing the whole text on every keystroke.
  var lineStartsCache = { text: null, starts: null };
  function getLineStarts(text) {
    if (lineStartsCache.text === text && lineStartsCache.starts) return lineStartsCache.starts;
    var starts = [0], idx = -1;
    while ((idx = text.indexOf('\n', idx + 1)) !== -1) starts.push(idx + 1);
    lineStartsCache = { text: text, starts: starts };
    return starts;
  }
  function lineColAt(text, pos) {
    var starts = getLineStarts(text);
    if (pos > text.length) pos = text.length;
    if (pos < 0) pos = 0;
    var lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid; else hi = mid - 1;
    }
    return { line: lo + 1, col: pos - starts[lo] + 1 };
  }

  // ================= apply tab to UI =================
  function applyTabToUi() {
    var tab = activeTab();
    hideMenus();
    closeFindBar(true);
    gotoBarEl.classList.add('hidden');
    state.editingBlock = null;
    if (!tab) {
      welcomeEl.classList.remove('hidden');
      sidebarEl.classList.add('hidden');
      viewerEl.classList.add('hidden');
      textEditorPane.classList.add('hidden');
      hexWrap.classList.add('hidden');
      bigTextWrap.classList.add('hidden');
      editorWrap.classList.remove('hidden');
      mdSourcePane.classList.add('hidden');
      splitterEl.classList.add('hidden');
      modeBadgeEl.classList.add('hidden');
      updateStatusBar();
      updateTitle();
      return;
    }
    welcomeEl.classList.add('hidden');
    if (isRichKind(tab.kind)) {
      textEditorPane.classList.add('hidden');
      viewerEl.classList.remove('hidden');
      applyMdTabUi(tab);
    } else {
      viewerEl.classList.add('hidden');
      sidebarEl.classList.add('hidden');
      mdSourcePane.classList.add('hidden');
      splitterEl.classList.add('hidden');
      textEditorPane.classList.remove('hidden');
      modeBadgeEl.classList.add('hidden');
      var bigHex = isHexTab(tab);
      var bigTx = isBigTextTab(tab);
      editorWrap.classList.toggle('hidden', bigHex || bigTx);
      hexWrap.classList.toggle('hidden', !bigHex);
      bigTextWrap.classList.toggle('hidden', !bigTx);
      loadEditorForTab(tab);
    }
    updateStatusBar();
    updateTitle();
  }

  function applyMdTabUi(tab) {
    var split = tab.mode === 'split';
    mdSourcePane.classList.toggle('hidden', !split);
    splitterEl.classList.toggle('hidden', !split);
    sidebarEl.classList.toggle('hidden', split || !state.outlineVisible);
    viewerEl.classList.remove('hidden');
    contentEl.style.fontSize = (15 * tab.zoom) + 'px';
    if (split) {
      if (sourceEditorEl.value !== tab.text) { sourceEditorEl.value = tab.text; if (HL) HL.resetCache(); }
      sourceEditorEl.style.fontFamily = fontStack(state.settings.fontFamily);
      sourceEditorEl.style.fontSize = Math.max(8, state.settings.fontSize * tab.zoom) + 'px';
      scheduleSourceHl();
    }
    renderMdContent(tab);
    updateMdToolbarVisibility();
    var labels = tab.kind === 'html'
      ? { viewer: tr('预览'), inplace: tr('源码编辑'), split: tr('分屏编辑') }
      : { viewer: tr('阅读'), inplace: tr('就地编辑'), split: tr('分屏编辑') };
    modeBadgeEl.textContent = labels[tab.mode] || tr('阅读');
    modeBadgeEl.classList.toggle('hidden', tab.mode === 'viewer');
    modeBadgeEl.classList.toggle('editing', tab.mode !== 'viewer');
    if (tab.mode !== 'split') {
      viewerEl.scrollTop = tab.scrollTop || 0;
      updateActiveHeading();
    }
  }

  function updateMdToolbarVisibility() {
    var tab = activeTab();
    var show = !!(tab && tab.kind === 'md' && tab.mode === 'split' && state.settings.mdToolbar);
    mdToolbarEl.classList.toggle('hidden', !show);
  }

  // ================= plain text editor =================
  function applyEditorStyle(tab) {
    if (!tab) return;
    var s = state.settings;
    var size = Math.max(8, Math.round(s.fontSize * tab.zoom * 10) / 10);
    var lh = Math.round(size * 1.6);
    var fam = fontStack(s.fontFamily);
    textEditor.style.fontFamily = fam;
    textEditor.style.fontSize = size + 'px';
    textEditor.style.lineHeight = lh + 'px';
    textEditor.style.fontWeight = s.fontWeight;
    textEditor.style.fontStyle = s.fontStyle;
    textEditor.classList.toggle('wrap', !!s.wordWrap && tab.kind !== 'binary');
    // Binary files are editable too: inline ones as hex text (validated on save), big ones
    // through the paged viewer's byte caret (the textarea stays hidden for those).
    textEditor.readOnly = false;
    textEditor.spellcheck = !!s.spellCheck && tab.kind !== 'binary';
    textEditor.setAttribute('dir', tab.rtl ? 'rtl' : 'ltr');
    lineGutter.style.display = s.lineNumbers ? '' : 'none';
    if (gutterSep) gutterSep.style.display = s.lineNumbers ? '' : 'none';
    lineGutter.style.fontFamily = fam;
    lineGutter.style.fontSize = size + 'px';
    editorMetrics.lineHeight = lh;
    measureMirror.style.fontFamily = fam;
    measureMirror.style.fontSize = size + 'px';
    measureMirror.style.fontWeight = s.fontWeight;
    measureMirror.style.fontStyle = s.fontStyle;
    measureMirror.style.lineHeight = lh + 'px';
    if (!s.lineHighlighter) currentLineEl.classList.add('hidden');
    if (tab.big) applyHexStyle(tab);
    else if (tab.bigText) applyBigTextStyle(tab);
    scheduleTextHl();
  }

  function loadEditorForTab(tab) {
    if (tab.bigText) { loadBigTextForTab(tab); return; }
    if (tab.big) { loadHexForTab(tab); return; }
    if (textEditor.value !== tab.text) { textEditor.value = tab.text; if (HL) HL.resetCache(); }
    applyEditorStyle(tab);
    editorMetrics.heights = null;
    editorMetrics.prefix = null;
    updateGutter();
    try { textEditor.setSelectionRange(tab.caret || 0, tab.caret || 0); } catch (e) {}
    textEditor.scrollTop = tab.scrollTop || 0;
    syncGutterScroll();
    updateCurrentLine();
    renderTextHl();
    updateStatusBar();
    updateTitle();
    if (tab.kind === 'binary' && !hexInlineHintShown) { hexInlineHintShown = true; showToast(tr('十六进制文本可直接编辑，Ctrl+S 校验并保存')); }
  }

  // ================= paged hex viewer (big binaries) =================
  // The whole file is browsable and editable in place: rows are rendered for the visible
  // window only and hex lines are fetched from Rust in small pages (readHex), so even huge
  // binaries open instantly and scroll smoothly — the same approach as Sublime Text's
  // binary view. Edits are same-size byte overwrites kept per line (h.edits) and written
  // back by Rust (saveHexEdits) on save; insertion/deletion is not possible here.
  var HEX_PAD_TOP = 10, HEX_PAD_BOTTOM = 60;
  var HEX_OVERSCAN = 24;        // lines rendered above and below the viewport
  var HEX_BUF_BEFORE = 48;      // lines fetched above the visible window
  var HEX_BUF_AFTER = 96;       // lines fetched below the visible window
  var HEX_CHUNK_MAX = 1024;     // must match HEX_CHUNK_MAX_LINES in Rust
  var HEX_ROW_PAD_L = 10;       // must match .hex-row padding-left in style.css
  var hexBigHintShown = false, hexInlineHintShown = false;

  // Blink clamps element heights to 33,554,432 device pixels; keep the sizer safely
  // below that for the current devicePixelRatio so it is never silently truncated.
  function hexMaxScrollPx() {
    var dpr = window.devicePixelRatio || 1;
    var cap = Math.floor(33554432 / dpr * 0.8);
    return Math.max(1000000, Math.min(24000000, cap));
  }

  function hexNewState(res) {
    return {
      size: res.size || 0, lines: res.lines || Math.ceil((res.size || 0) / 16),
      lh: 0, scale: 1, charW: 0,
      bufStart: -1, bufLines: null, pending: null, wantFirst: 0, wantLast: 0,
      first: -1, last: -1, topPx: null,
      selLine: 0, caret: null, sel: null, findAfter: null,
      edits: Object.create(null), undo: [], redo: [],
      matches: null, matchMap: null, matchIdx: -1, findKey: ''
    };
  }

  function hexMeasureCharW(h, size) {
    var c = hexMeasureCharW._c || (hexMeasureCharW._c = document.createElement('canvas'));
    var ctx = c.getContext('2d');
    ctx.font = size + 'px ' + fontStack(state.settings.fontFamily);
    var w = ctx.measureText('0').width;
    h.charW = w > 0 ? w : size * 0.6;
  }

  function loadHexForTab(tab) {
    var h = tab.hex;
    if (!h) return;
    hexRows.innerHTML = '';
    hexScroll.scrollTop = 0;
    h.pending = null;
    h.first = -1; h.last = -1; h.topPx = null;
    h.lh = 0; // fresh metrics: applyHexStyle must not try to keep an old scroll position
    applyEditorStyle(tab);
    hexScroll.scrollTop = tab.scrollTop || 0;
    renderHexWindow(tab, true);
    updateGutter();
    updateCurrentLine();
    updateStatusBar();
    updateTitle();
    try { hexScroll.focus({ preventScroll: true }); } catch (e) { try { hexScroll.focus(); } catch (e2) {} }
    if (!hexBigHintShown) { hexBigHintShown = true; showToast(tr('点击字节后输入十六进制数字即可修改，Ctrl+S 保存')); }
  }

  function applyHexStyle(tab) {
    var h = tab.hex;
    if (!h) return;
    var s = state.settings;
    var size = Math.max(8, Math.round(s.fontSize * tab.zoom * 10) / 10);
    var lh = Math.round(size * 1.6);
    var oldLh = h.lh || 0;
    var oldScale = h.scale || 1;
    var keepLine = oldLh > 0 ? Math.max(0, (hexScroll.scrollTop * oldScale - HEX_PAD_TOP) / oldLh) : 0;
    hexScroll.style.fontFamily = fontStack(s.fontFamily);
    hexScroll.style.fontSize = size + 'px';
    hexScroll.style.lineHeight = lh + 'px';
    h.lh = lh;
    hexMeasureCharW(h, size);
    hexRelayout(tab);
    if (oldLh > 0) {
      var maxTop = Math.max(0, hexScroll.scrollHeight - hexScroll.clientHeight);
      var want = keepLine <= 0 ? 0 : (HEX_PAD_TOP + keepLine * lh) / (h.scale || 1);
      hexScroll.scrollTop = Math.min(maxTop, Math.max(0, want));
    }
    h.first = -1; h.last = -1; h.topPx = null;
    if (oldLh > 0 && tab.id === state.activeId && !hexWrap.classList.contains('hidden')) renderHexWindow(tab, true);
  }

  // Sizes the scroll sizer. Files whose full line height exceeds the browser's maximum
  // element height get a proportionally compressed scrollbar (like Sublime's), while the
  // visible window always covers a full viewport of real lines.
  function hexRelayout(tab) {
    var h = tab.hex;
    if (!h || !h.lh) return;
    var viewH = Math.max(1, hexScroll.clientHeight);
    var contentH = HEX_PAD_TOP + h.lines * h.lh + HEX_PAD_BOTTOM;
    var maxPx = hexMaxScrollPx();
    var scale = 1, sizerH = contentH;
    if (contentH > maxPx) {
      var maxV = Math.max(1, contentH - viewH);
      var maxS = Math.max(1, maxPx - viewH);
      scale = maxV / maxS;
      sizerH = maxPx;
    }
    h.scale = scale;
    hexSizer.style.height = sizerH + 'px';
  }

  function hexBufferCovers(h, first, last) {
    return !!(h.bufLines && first >= h.bufStart && last < h.bufStart + h.bufLines.length);
  }

  // One page request at a time: a fast scroll only updates wantFirst/wantLast, and the
  // in-flight response triggers a single follow-up fetch for the latest viewport. Stale
  // responses (superseded state, other tab) are dropped.
  function hexEnsure(tab, first, last) {
    var h = tab.hex;
    h.wantFirst = first; h.wantLast = last;
    if (hexBufferCovers(h, first, last)) return true;
    if (!h.pending) hexRequest(tab, first, last);
    return false;
  }

  function hexRequest(tab, first, last) {
    var h = tab.hex;
    if (!h || h.pending) return;
    var reqStart = Math.max(0, first - HEX_BUF_BEFORE);
    var count = Math.min(h.lines - reqStart, (last - first + 1) + HEX_BUF_BEFORE + HEX_BUF_AFTER, HEX_CHUNK_MAX);
    if (count < 1) return;
    var rid = request('readHex', { path: tab.path, startLine: reqStart, count: count }, function (res) {
      if (tab.hex !== h || !h.pending || h.pending.id !== rid) return;
      h.pending = null;
      if (res.type === 'hexData' && res.path === tab.path) {
        h.bufStart = res.startLine;
        h.bufLines = res.lines || [];
        h.first = -1; h.last = -1; h.topPx = null;
        if (tab.id === state.activeId) renderHexWindow(tab, true);
        // The viewport may have moved on while the page was in flight.
        if (tab.hex === h && !hexBufferCovers(h, h.wantFirst, h.wantLast)) {
          var nextStart = Math.max(0, h.wantFirst - HEX_BUF_BEFORE);
          var nextCount = Math.min(h.lines - nextStart, (h.wantLast - h.wantFirst + 1) + HEX_BUF_BEFORE + HEX_BUF_AFTER, HEX_CHUNK_MAX);
          // Only retry when that would actually be a different page (guards a short file).
          if (nextStart !== reqStart || nextCount !== count) hexRequest(tab, h.wantFirst, h.wantLast);
        }
      } else if (res.type === 'hexError') {
        showToast(res.error || tr('文件打开错误'), 'err');
      }
    });
    h.pending = { id: rid, start: reqStart, count: count };
  }

  function hexBaseLineText(h, ln) {
    if (h.bufLines && ln >= h.bufStart && ln < h.bufStart + h.bufLines.length) return h.bufLines[ln - h.bufStart];
    return null;
  }

  function hexLineText(h, ln) {
    var e = h.edits[ln];
    if (e != null) return e;
    return hexBaseLineText(h, ln);
  }

  function hexLineBytes(h, ln) {
    return Math.max(0, Math.min(16, h.size - ln * 16));
  }

  // Character column of a nibble inside the 39-character line ("xxxx xxxx …").
  function hexByteCol(byte, nibble) {
    return (byte >> 1) * 5 + (byte & 1) * 2 + nibble;
  }

  // ---- byte selection ----
  function hexByteOffset(line, byte) { return line * 16 + byte; }

  function hexSelOffsets(h) {
    if (!h.sel) return null;
    var a = hexByteOffset(h.sel.a.line, h.sel.a.byte);
    var f = hexByteOffset(h.sel.f.line, h.sel.f.byte);
    if (a > f) { var t = a; a = f; f = t; }
    var maxOff = Math.max(0, h.size - 1);
    return { start: Math.max(0, Math.min(maxOff, a)), end: Math.max(0, Math.min(maxOff, f)) };
  }

  // Builds a row's HTML with the selection highlight and the nibble caret (the caret is
  // drawn on top of the selection when both cover the same character).
  function hexRowHtml(h, lineIdx, text) {
    var sel = hexSelOffsets(h);
    var lineStart = lineIdx * 16;
    var bytes = hexLineBytes(h, lineIdx);
    var c0 = -1, c1 = -1;
    if (sel && bytes > 0 && sel.start <= lineStart + bytes - 1 && sel.end >= lineStart) {
      var sByte = Math.max(0, sel.start - lineStart);
      var eByte = Math.min(bytes - 1, sel.end - lineStart);
      if (sByte <= eByte) {
        c0 = hexByteCol(sByte, 0);
        c1 = hexByteCol(eByte, 1);
        if (c1 >= text.length) c1 = text.length - 1;
      }
    }
    var cc = -1;
    var c = h.caret;
    if (c && c.line === lineIdx) {
      var col = hexByteCol(c.byte, c.nibble);
      if (col >= 0 && col < text.length) cc = col;
    }
    if (c0 < 0 && cc < 0) return '<div class="hex-row" data-line="' + lineIdx + '">' + text + '</div>';
    var out = [];
    function plain(a, b) { if (b > a) out.push(text.slice(a, b)); }
    function caretAt(p) { out.push('<span class="hex-caret">' + text.charAt(p) + '</span>'); }
    if (c0 < 0) {
      plain(0, cc); caretAt(cc); plain(cc + 1, text.length);
    } else if (cc < c0 || cc > c1) {
      plain(0, c0);
      out.push('<span class="hex-sel">' + text.slice(c0, c1 + 1) + '</span>');
      plain(c1 + 1, text.length);
    } else {
      plain(0, c0);
      if (cc > c0) out.push('<span class="hex-sel">' + text.slice(c0, cc) + '</span>');
      caretAt(cc);
      if (c1 > cc) out.push('<span class="hex-sel">' + text.slice(cc + 1, c1 + 1) + '</span>');
      plain(c1 + 1, text.length);
    }
    return '<div class="hex-row" data-line="' + lineIdx + '">' + out.join('') + '</div>';
  }

  function updateHexRowStates(tab) {
    var h = tab && tab.hex;
    if (!h) return;
    var s = state.settings;
    var curLine = (h.matches && h.matchIdx >= 0 && h.matches[h.matchIdx]) ? h.matches[h.matchIdx][0] : -1;
    var rows = hexRows.children;
    for (var i = 0; i < rows.length; i++) {
      var ln = parseInt(rows[i].getAttribute('data-line'), 10);
      rows[i].classList.toggle('current', !!s.lineHighlighter && ln === h.selLine);
      rows[i].classList.toggle('edited', h.edits[ln] != null);
      rows[i].classList.toggle('hit', !!(h.matchMap && h.matchMap[ln]));
      rows[i].classList.toggle('hit-cur', ln === curLine);
    }
  }

  function renderHexWindow(tab, force) {
    tab = tab || activeTab();
    if (!tab || !tab.big || tab.id !== state.activeId) return;
    var h = tab.hex;
    if (!h || !h.lh) return;
    var lh = h.lh, sc = hexScroll;
    var viewH = Math.max(1, sc.clientHeight);
    var virtualTop = sc.scrollTop * (h.scale || 1);
    var vFirst = Math.max(0, Math.floor((virtualTop - HEX_PAD_TOP) / lh));
    var vLast = Math.min(h.lines - 1, Math.floor((virtualTop - HEX_PAD_TOP + viewH) / lh));
    if (vLast < vFirst) vLast = vFirst;
    hexEnsure(tab, vFirst, vLast);
    if (force || h.first < 0 || vFirst < h.first || vLast > h.last) {
      var first = Math.max(0, vFirst - HEX_OVERSCAN);
      var last = Math.min(h.lines - 1, vLast + HEX_OVERSCAN);
      var html = [];
      var rFirst = vFirst, rLast = vFirst - 1;
      if (h.bufLines) {
        var bs = h.bufStart, be = bs + h.bufLines.length - 1;
        var s0 = Math.max(first, bs), s1 = Math.min(last, be);
        if (s0 <= s1) {
          for (var i = s0; i <= s1; i++) html.push(hexRowHtml(h, i, hexLineText(h, i)));
          rFirst = s0; rLast = s1;
        }
      }
      hexRows.innerHTML = html.join('');
      h.first = rFirst; h.last = rLast;
      updateHexRowStates(tab);
    }
    var topPx = Math.round(sc.scrollTop + HEX_PAD_TOP + h.first * lh - virtualTop);
    if (h.topPx !== topPx) { h.topPx = topPx; hexRows.style.top = topPx + 'px'; }
  }

  // Scrolls the paged hex view so `line` sits about a third from the top and puts the
  // byte caret at its first byte.
  function hexScrollToLine(tab, line, select) {
    var h = tab && tab.hex;
    if (!h) return;
    line = Math.max(0, Math.min(h.lines - 1, line | 0));
    if (select) { h.selLine = line; h.caret = { line: line, byte: 0, nibble: 0 }; h.sel = null; }
    var lh = h.lh || editorMetrics.lineHeight;
    var viewH = Math.max(1, hexScroll.clientHeight);
    var want = Math.max(0, HEX_PAD_TOP + line * lh - Math.floor(viewH / 3));
    hexScroll.scrollTop = want / (h.scale || 1);
    h.first = -1; h.last = -1; h.topPx = null;
    renderHexWindow(tab, true);
    updateGutter();
    updateCurrentLine();
    updateStatusBar();
  }

  // ---- paged hex editing (same-size byte overwrite) ----
  function hexClearMatches(h) {
    if (h.matches || h.matchMap) {
      h.matches = null; h.matchMap = null; h.matchIdx = -1; h.findKey = ''; h.findCapped = false;
      try { findCountEl.textContent = ''; } catch (e) {}
    }
  }

  function hexMarkEdited(tab) {
    recomputeDirty(tab);
    updateActiveTabDirty();
    updateTitleSoon();
    if (tab.id === state.activeId) updateStatusBar();
  }

  // Stores (or clears) the edit of one line; when the new text equals the on-disk line
  // the edit entry is removed so the dirty flag stays accurate.
  function hexSetEdit(h, line, text) {
    var base = hexBaseLineText(h, line);
    if (base != null && text === base) delete h.edits[line];
    else h.edits[line] = text;
  }

  function hexPushEdit(tab, line, before, after) {
    var h = tab.hex;
    var top = h.undo.length ? h.undo[h.undo.length - 1] : null;
    if (top && top.line === line && top.after === before) top.after = after;
    else h.undo.push({ line: line, before: before, after: after, baseBefore: h.edits[line] == null });
    if (h.undo.length > 500) h.undo.shift();
    h.redo.length = 0;
  }

  // One undo entry covering many lines (used by Replace All).
  function hexPushBatch(tab, items) {
    var h = tab.hex;
    if (!items.length) return;
    h.undo.push({ batch: items });
    if (h.undo.length > 500) h.undo.shift();
    h.redo.length = 0;
  }

  function hexCaretIntoView(h) {
    if (!h.caret) return;
    var lh = h.lh || editorMetrics.lineHeight;
    var viewH = Math.max(1, hexScroll.clientHeight);
    var scale = h.scale || 1;
    var top = hexScroll.scrollTop * scale;
    var lineTop = HEX_PAD_TOP + h.caret.line * lh;
    if (lineTop - 2 * lh < top) hexScroll.scrollTop = Math.max(0, (lineTop - 2 * lh) / scale);
    else if (lineTop + 3 * lh > top + viewH) hexScroll.scrollTop = (lineTop + 3 * lh - viewH) / scale;
  }

  function hexCaretRepaint(tab) {
    var h = tab.hex;
    h.first = -1; h.last = -1; h.topPx = null;
    renderHexWindow(tab, true);
    updateCurrentLine();
    updateStatusBar();
  }

  function hexCaretMove(tab, key, page) {
    var h = tab.hex;
    var c = h.caret;
    if (!c) return false;
    var line = c.line, byte = c.byte, nibble = c.nibble;
    var lastByte = function (ln) { return Math.max(0, hexLineBytes(h, ln) - 1); };
    if (key === 'ArrowLeft') {
      if (nibble > 0) nibble = 0;
      else if (byte > 0) { byte--; nibble = 1; }
      else if (line > 0) { line--; byte = lastByte(line); nibble = 1; }
      else return false;
    } else if (key === 'ArrowRight') {
      if (nibble < 1) nibble = 1;
      else if (byte < lastByte(line)) { byte++; nibble = 0; }
      else if (line < h.lines - 1) { line++; byte = 0; nibble = 0; }
      else return false;
    } else if (key === 'ArrowUp') {
      if (line === 0) return false;
      line--; byte = Math.min(byte, lastByte(line));
    } else if (key === 'ArrowDown') {
      if (line >= h.lines - 1) return false;
      line++; byte = Math.min(byte, lastByte(line));
    } else if (key === 'PageUp') {
      var up = Math.max(1, Math.floor(page / (h.lh || 20)));
      line = Math.max(0, line - up); byte = Math.min(byte, lastByte(line));
    } else if (key === 'PageDown') {
      var dn = Math.max(1, Math.floor(page / (h.lh || 20)));
      line = Math.min(h.lines - 1, line + dn); byte = Math.min(byte, lastByte(line));
    } else if (key === 'Home') {
      byte = 0; nibble = 0;
    } else if (key === 'End') {
      byte = lastByte(line); nibble = 1;
    } else return false;
    h.caret = { line: line, byte: byte, nibble: nibble };
    h.selLine = line;
    hexCaretIntoView(h);
    return true;
  }

  function hexTypeNibble(tab, digit) {
    var h = tab.hex;
    if (!h.caret) h.caret = { line: h.selLine || 0, byte: 0, nibble: 0 };
    if (h.sel) h.sel = null;
    var c = h.caret;
    var text = hexLineText(h, c.line);
    if (text == null) return;
    var col = hexByteCol(c.byte, c.nibble);
    if (col < text.length) {
      var before = text;
      var after = text.slice(0, col) + digit + text.slice(col + 1);
      if (after !== before) {
        hexPushEdit(tab, c.line, before, after);
        hexSetEdit(h, c.line, after);
        hexClearMatches(h);
        hexMarkEdited(tab);
      }
    }
    var line = c.line, byte = c.byte, nibble = c.nibble;
    if (nibble === 0) nibble = 1;
    else {
      nibble = 0;
      if (byte < hexLineBytes(h, line) - 1) byte++;
      else if (line < h.lines - 1) { line++; byte = 0; }
    }
    h.caret = { line: line, byte: byte, nibble: nibble };
    h.selLine = line;
    hexCaretIntoView(h);
    hexCaretRepaint(tab);
  }

  function hexUndo(tab, redo) {
    var h = tab.hex;
    var stack = redo ? h.redo : h.undo;
    var other = redo ? h.undo : h.redo;
    if (!stack.length) return;
    var e = stack.pop();
    var focusLine;
    if (e.batch) {
      for (var i = 0; i < e.batch.length; i++) {
        var it = e.batch[i];
        if (redo) hexSetEdit(h, it.line, it.after);
        else if (it.baseBefore) delete h.edits[it.line];
        else h.edits[it.line] = it.before;
      }
      focusLine = e.batch[0].line;
    } else {
      if (redo) hexSetEdit(h, e.line, e.after);
      else if (e.baseBefore) delete h.edits[e.line];
      else h.edits[e.line] = e.before;
      focusLine = e.line;
    }
    other.push(e);
    hexClearMatches(h);
    h.sel = null;
    h.caret = { line: focusLine, byte: 0, nibble: 0 };
    h.selLine = focusLine;
    hexMarkEdited(tab);
    hexCaretIntoView(h);
    hexCaretRepaint(tab);
  }

  function hexPaste(tab) {
    var h = tab.hex;
    request('clipboardGet', {}, function (res) {
      if (tab.hex !== h) return;
      var cleaned = String(res.text || '').replace(/\s+/g, '');
      if (!cleaned) return;
      if (!/^[0-9a-fA-F]+$/.test(cleaned)) { showToast(tr('剪贴板内容不是有效的十六进制数据'), 'err'); return; }
      if (cleaned.length % 2 !== 0) { showToast(tr('剪贴板十六进制位数为奇数'), 'err'); return; }
      h.sel = null;
      if (!h.caret) h.caret = { line: h.selLine || 0, byte: 0, nibble: 0 };
      var cur = { line: h.caret.line, byte: h.caret.byte };
      var changed = false;
      for (var i = 0; i < cleaned.length; i += 2) {
        var bytesOnLine = hexLineBytes(h, cur.line);
        if (cur.byte >= bytesOnLine) { cur.line++; cur.byte = 0; }
        if (cur.line >= h.lines) break;
        bytesOnLine = hexLineBytes(h, cur.line);
        if (bytesOnLine < 1) break;
        var text = hexLineText(h, cur.line);
        if (text == null) break;
        var col = hexByteCol(cur.byte, 0);
        if (col + 2 > text.length) break;
        var before = text;
        var after = text.slice(0, col) + cleaned.slice(i, i + 2).toLowerCase() + text.slice(col + 2);
        if (after !== before) {
          hexPushEdit(tab, cur.line, before, after);
          hexSetEdit(h, cur.line, after);
          changed = true;
        }
        cur.byte++;
        if (cur.byte >= bytesOnLine) { cur.byte = 0; cur.line++; }
      }
      if (changed) { hexClearMatches(h); hexMarkEdited(tab); }
      h.caret = { line: Math.min(cur.line, h.lines - 1), byte: cur.line >= h.lines ? 0 : cur.byte, nibble: 0 };
      h.selLine = h.caret.line;
      hexCaretIntoView(h);
      hexCaretRepaint(tab);
    });
  }

  // Finds every occurrence of `query` inside one line of hex text.
  function hexLineFindAll(text, query, matchCase, wholeWord) {
    var out = [];
    if (!query) return out;
    var hay = matchCase ? text : text.toLowerCase();
    var needle = matchCase ? query : query.toLowerCase();
    var from = 0;
    while (from <= hay.length - needle.length) {
      var p = hay.indexOf(needle, from);
      if (p < 0) break;
      var ok = true;
      if (wholeWord) {
        var before = p > 0 ? hay.charAt(p - 1) : '';
        var after = p + needle.length < hay.length ? hay.charAt(p + needle.length) : '';
        if ((before && /[0-9a-z_]/i.test(before)) || (after && /[0-9a-z_]/i.test(after))) ok = false;
      }
      if (ok) out.push([p, needle.length]);
      from = p + 1;
    }
    return out;
  }

  // Hex search runs in Rust against the file on disk; unsaved edits live in h.edits.
  // Re-check the matches on edited lines and add the matches the edits introduced, so
  // counts and highlights stay correct after Replace.
  function hexAdjustMatches(h, matches, query, matchCase, wholeWord) {
    var capped = !!matches.capped;
    var hasEdits = false;
    for (var k in h.edits) { hasEdits = true; break; }
    if (!hasEdits) return matches;
    var byLine = Object.create(null);
    var i, m;
    for (i = 0; i < matches.length; i++) {
      m = matches[i];
      if (h.edits[m[0]] == null) (byLine[m[0]] = byLine[m[0]] || []).push([m[1], m[2]]);
    }
    for (var ln in h.edits) {
      var L = parseInt(ln, 10);
      var found = hexLineFindAll(h.edits[ln], query, matchCase, wholeWord);
      if (found.length) byLine[L] = found; else delete byLine[L];
    }
    var out = [];
    var keys = Object.keys(byLine).map(Number).sort(function (a, b) { return a - b; });
    for (i = 0; i < keys.length; i++) {
      var arr = byLine[keys[i]];
      arr.sort(function (a, b) { return a[0] - b[0]; });
      for (var j = 0; j < arr.length; j++) out.push([keys[i], arr[j][0], arr[j][1]]);
      if (out.length >= FIND_MAX_MATCHES) { capped = true; break; }
    }
    out.capped = capped;
    return out;
  }

  // ---- selection copy ----
  var HEX_COPY_MAX_BYTES = 4 * 1024 * 1024;

  // Maps a character column in a hex row to the byte and nibble under it. In each
  // 5-character group ("xxxx ") columns 0/1 are the two nibbles of the first byte, 2/3
  // are the two nibbles of the second byte and 4 is the gap after it.
  function hexColHit(col, bytes) {
    if (col < 0) return { byte: 0, nibble: 0 };
    var rem = col % 5;
    var b = Math.floor(col / 5) * 2 + (rem >= 2 ? 1 : 0);
    if (b > bytes - 1) return { byte: Math.max(0, bytes - 1), nibble: 1 };
    return { byte: b, nibble: (rem === 1 || rem === 3 || rem === 4) ? 1 : 0 };
  }

  function hexByteFromCol(col, bytes) {
    return hexColHit(col, bytes).byte;
  }

  // Formats the selected byte range as hex text: each source line's selected characters
  // (byte groups separated by spaces), lines joined with newlines.
  function hexFormatSelectionLines(h, firstLine, lastLine, lineTexts, sel) {
    var parts = [];
    for (var i = 0; i < lineTexts.length; i++) {
      var ln = firstLine + i;
      var text = lineTexts[i];
      if (text == null) continue;
      var lineStart = ln * 16;
      var bytes = hexLineBytes(h, ln);
      var sByte = Math.max(0, sel.start - lineStart);
      var eByte = Math.min(bytes - 1, sel.end - lineStart);
      if (sByte > eByte) continue;
      var c0 = hexByteCol(sByte, 0), c1 = hexByteCol(eByte, 1);
      if (c1 >= text.length) c1 = text.length - 1;
      parts.push(text.slice(c0, c1 + 1));
    }
    return parts.join('\n');
  }

  // Copies the selected bytes (fetching the lines from Rust when they are not buffered).
  function hexCopySelection(tab) {
    var h = tab.hex;
    var sel = hexSelOffsets(h);
    if (!sel) return false;
    var count = sel.end - sel.start + 1;
    if (count > HEX_COPY_MAX_BYTES) { showToast(trf('选区过大（{0}），无法复制', fmtBytes(count)), 'err'); return true; }
    var firstLine = Math.floor(sel.start / 16), lastLine = Math.floor(sel.end / 16);
    if (hexBufferCovers(h, firstLine, lastLine)) {
      var texts = [];
      for (var ln = firstLine; ln <= lastLine; ln++) texts.push(hexLineText(h, ln));
      host({ cmd: 'clipboardSet', text: hexFormatSelectionLines(h, firstLine, lastLine, texts, sel) });
      showToast(trf('已复制 {0} 个字节', count));
      return true;
    }
    var total = lastLine - firstLine + 1;
    var collected = new Array(total);
    var next = firstLine;
    function fetchPage() {
      if (tab.hex !== h) return;
      if (next > lastLine) {
        host({ cmd: 'clipboardSet', text: hexFormatSelectionLines(h, firstLine, lastLine, collected, sel) });
        showToast(trf('已复制 {0} 个字节', count));
        return;
      }
      var start = next;
      var cnt = Math.min(lastLine - next + 1, 1024);
      request('readHex', { path: tab.path, startLine: start, count: cnt }, function (res) {
        if (tab.hex !== h) return;
        if (res.type !== 'hexData' || !res.lines || !res.lines.length) {
          showToast(res.error || tr('文件打开错误'), 'err');
          return;
        }
        for (var k = 0; k < res.lines.length; k++) {
          var ln2 = start + k;
          var e2 = h.edits[ln2];
          collected[ln2 - firstLine] = e2 != null ? e2 : res.lines[k];
        }
        next = start + res.lines.length;
        fetchPage();
      });
    }
    fetchPage();
    return true;
  }

  // ---- paged hex replace: same-length nibble substitution ----
  // Every replacement keeps the character count of the matched text, so the fixed
  // 16-byte line layout (and the file size) never changes. Longer / shorter replacements
  // are rejected with a message; use the inline view (≤ 256 KB) to insert or delete bytes.
  function hexParseReplacement(str) {
    var cleaned = String(str || '').replace(/\s+/g, '');
    if (!cleaned) return { error: tr('请输入替换内容') };
    if (!/^[0-9a-fA-F]+$/.test(cleaned)) return { error: tr('替换内容只能包含十六进制数字和空格') };
    return { digits: cleaned.toLowerCase() };
  }

  function hexMatchDigitCount(lineText, col, len) {
    var n = 0;
    for (var i = col; i < col + len && i < lineText.length; i++) if (lineText.charAt(i) !== ' ') n++;
    return n;
  }

  // Replaces the hex digits at [col, col+len) with `digits`, leaving the spaces that
  // separate the 2-byte groups untouched.
  function hexApplyDigits(lineText, col, len, digits) {
    var out = '', k = 0;
    for (var i = 0; i < lineText.length; i++) {
      if (i >= col && i < col + len && lineText.charAt(i) !== ' ') {
        out += k < digits.length ? digits.charAt(k++) : lineText.charAt(i);
      } else out += lineText.charAt(i);
    }
    return out;
  }

  // Ensures h.matches is up to date for the current query; cb(matches) is called with the
  // matches array (null when the query is empty / the request failed).
  function hexWithMatches(tab, cb) {
    var h = tab.hex;
    var q = findInput.value;
    if (!q) { cb(null); return; }
    var fkey = q + '\u0000' + (optMatchCase.checked ? '1' : '0') + (optWholeWord.checked ? '1' : '0');
    if (h.matches && h.findKey === fkey) { cb(h.matches); return; }
    var seq = ++hexFindSeq;
    request('findHex', { path: tab.path, query: q, matchCase: optMatchCase.checked, wholeWord: optWholeWord.checked }, function (res) {
      if (seq !== hexFindSeq || tab.hex !== h || tab.id !== state.activeId) { cb(null); return; }
      if (res.type !== 'hexMatches') { cb(null); return; }
      h.findKey = fkey;
      h.matches = hexAdjustMatches(h, res.matches || [], q, optMatchCase.checked, optWholeWord.checked);
      h.findCapped = !!res.capped || !!h.matches.capped;
      h.matchMap = Object.create(null);
      for (var i = 0; i < h.matches.length; i++) {
        var ln = h.matches[i][0];
        h.matchMap[ln] = (h.matchMap[ln] || 0) + 1;
      }
      if (!h.matches.length) {
        h.matchIdx = -1;
        findCountEl.textContent = tr('未找到');
      } else {
        var pick = h.matchIdx >= 0 && h.matchIdx < h.matches.length ? h.matchIdx : 0;
        h.matchIdx = pick;
        findCountEl.textContent = formatFindCount(pick, h.matches.length, h.findCapped);
      }
      cb(h.matches);
    });
  }

  // Calls cb(lineText) with the current text of a line, fetching it from disk when the
  // line is not in the render buffer yet.
  function hexWithLineText(tab, line, cb) {
    var h = tab.hex;
    var t = hexLineText(h, line);
    if (t != null) { cb(t); return; }
    request('readHex', { path: tab.path, startLine: line, count: 1 }, function (res) {
      if (tab.hex !== h || res.type !== 'hexData' || !res.lines || !res.lines.length) { cb(null); return; }
      cb(h.edits[line] != null ? h.edits[line] : res.lines[0]);
    });
  }

  function hexReplaceOne() {
    var tab = activeTab();
    var h = tab && tab.hex;
    if (!h) return;
    if (optRegex.checked) { showToast(tr('二进制视图不支持正则查找'), 'err'); return; }
    var parsed = hexParseReplacement(replaceInput.value);
    if (parsed.error) { showToast(parsed.error, 'err'); return; }
    hexWithMatches(tab, function (matches) {
      if (!matches || !matches.length) return;
      var idx = h.matchIdx >= 0 && h.matchIdx < matches.length ? h.matchIdx : 0;
      var m = matches[idx];
      hexWithLineText(tab, m[0], function (lineText) {
        if (lineText == null || tab.hex !== h) return;
        var need = hexMatchDigitCount(lineText, m[1], m[2]);
        if (need !== parsed.digits.length) {
          showToast(trf('替换内容的十六进制位数（{0}）与匹配项（{1}）不一致，大文件仅支持等长替换', parsed.digits.length, need), 'err');
          return;
        }
        var after = hexApplyDigits(lineText, m[1], m[2], parsed.digits);
        if (after !== lineText) {
          hexPushEdit(tab, m[0], lineText, after);
          hexSetEdit(h, m[0], after);
        }
        hexClearMatches(h);
        hexMarkEdited(tab);
        h.sel = null;
        h.caret = { line: m[0], byte: hexByteFromCol(m[1], Math.max(1, hexLineBytes(h, m[0]))), nibble: 0 };
        h.selLine = m[0];
        h.findAfter = { line: m[0], col: m[1] };
        hexCaretIntoView(h);
        hexCaretRepaint(tab);
        hexFind(1);
      });
    });
  }

  // Replace All: same-length substitution for every match, applied as one undo batch.
  // All checks happen before anything is changed (all-or-nothing). Lines are fetched
  // from disk in 1024-line pages so matches far outside the viewport work too.
  function hexReplaceAll() {
    var tab = activeTab();
    var h = tab && tab.hex;
    if (!h) return;
    if (optRegex.checked) { showToast(tr('二进制视图不支持正则查找'), 'err'); return; }
    var parsed = hexParseReplacement(replaceInput.value);
    if (parsed.error) { showToast(parsed.error, 'err'); return; }
    var q = findInput.value;
    if (!q) return;
    var qDigits = hexMatchDigitCount(q, 0, q.length);
    if (qDigits !== parsed.digits.length) {
      showToast(trf('替换内容的十六进制位数（{0}）与匹配项（{1}）不一致，大文件仅支持等长替换', parsed.digits.length, qDigits), 'err');
      return;
    }
    hexWithMatches(tab, function (matches) {
      if (!matches || !matches.length) return;
      if (h.findCapped || matches.capped) {
        showToast(tr('匹配项超过 50000 个，请缩小查找范围后再全部替换'), 'err');
        return;
      }
      // Group the matches per line, skipping ones that overlap an earlier match.
      var plan = [];
      var lastLine = -1, lastEnd = -1;
      for (var i = 0; i < matches.length; i++) {
        var m = matches[i];
        if (m[0] === lastLine && m[1] < lastEnd) continue;
        if (plan.length && plan[plan.length - 1].line === m[0]) plan[plan.length - 1].list.push([m[1], m[2]]);
        else plan.push({ line: m[0], list: [[m[1], m[2]]] });
        lastLine = m[0]; lastEnd = m[1] + m[2];
      }
      var items = [];
      var applied = 0;
      var pi = 0;
      function applyPlan(p, baseText) {
        var ln = p.line;
        var before = h.edits[ln] != null ? h.edits[ln] : baseText;
        if (before == null) { pi++; return; }
        var text = before;
        for (var k = 0; k < p.list.length; k++) {
          var mm = p.list[k];
          // Columns stay valid: every replacement keeps the same character length.
          text = hexApplyDigits(text, mm[0], mm[1], parsed.digits);
          applied++;
        }
        if (text !== before) items.push({ line: ln, before: before, after: text, baseBefore: h.edits[ln] == null });
        pi++;
      }
      function finish() {
        if (tab.hex !== h) return;
        if (!items.length) { showToast(tr('没有可替换的内容')); return; }
        for (var j = 0; j < items.length; j++) hexSetEdit(h, items[j].line, items[j].after);
        hexPushBatch(tab, items);
        hexClearMatches(h);
        hexMarkEdited(tab);
        h.sel = null;
        h.caret = { line: items[0].line, byte: 0, nibble: 0 };
        h.selLine = items[0].line;
        hexCaretIntoView(h);
        hexCaretRepaint(tab);
        showToast(trf('已替换 {0} 处', applied));
      }
      function step() {
        while (true) {
          if (tab.hex !== h) return;
          if (pi >= plan.length) { finish(); return; }
          var p = plan[pi];
          if (h.edits[p.line] != null) { applyPlan(p, null); continue; }
          var start = p.line;
          var count = Math.min(h.lines - start, 1024);
          request('readHex', { path: tab.path, startLine: start, count: count }, function (res) {
            if (tab.hex !== h) return;
            if (res.type !== 'hexData' || !res.lines || !res.lines.length) {
              showToast(res.error || tr('文件打开错误'), 'err');
              return;
            }
            var end = start + res.lines.length - 1;
            while (pi < plan.length && plan[pi].line <= end) {
              var l2 = plan[pi].line;
              applyPlan(plan[pi], res.lines[l2 - start]);
            }
            step();
          });
          return;
        }
      }
      step();
    });
  }

  hexScroll.addEventListener('scroll', function () {
    var tab = activeTab();
    if (!tab || !tab.big) return;
    syncGutterScroll();
    if (gutterVirtual) renderGutterWindow();
    renderHexWindow();
    tab.scrollTop = hexScroll.scrollTop;
  });

  // When the scrollbar is compressed (huge files), keep wheel steps in real pixels.
  hexScroll.addEventListener('wheel', function (ev) {
    var tab = activeTab();
    if (!tab || !tab.big || !tab.hex || (tab.hex.scale || 1) <= 1) return;
    ev.preventDefault();
    var h = tab.hex;
    var d = ev.deltaY;
    if (ev.deltaMode === 1) d *= h.lh; else if (ev.deltaMode === 2) d *= hexScroll.clientHeight;
    hexScroll.scrollTop += d / h.scale;
  }, { passive: false });

  function handleHexScrollKey(ev) {
    var tab = activeTab();
    if (!tab || !tab.big || !tab.hex) return;
    var h = tab.hex;
    if (ev.ctrlKey || ev.metaKey) {
      var k = ev.key.toLowerCase();
      if (k === 'a' && !ev.altKey) {
        ev.preventDefault();
        var lastLnA = h.lines - 1;
        h.sel = { a: { line: 0, byte: 0 }, f: { line: lastLnA, byte: Math.max(0, hexLineBytes(h, lastLnA) - 1) } };
        h.caret = { line: 0, byte: 0, nibble: 0 };
        h.selLine = 0;
        hexScroll.scrollTop = 0;
        h.first = -1; h.last = -1; h.topPx = null;
        renderHexWindow(tab, true);
        updateCurrentLine();
        updateStatusBar();
        return;
      }
      if (k === 'c' && !ev.altKey) {
        if (h.sel) { ev.preventDefault(); hexCopySelection(tab); return; }
        var selected = '';
        try { selected = String(window.getSelection() || ''); } catch (e) {}
        if (!selected) {
          ev.preventDefault();
          copyHexLine(tab, (h.caret ? h.caret.line : h.selLine) || 0);
        }
        return;
      }
      if (k === 'v' && !ev.altKey) { ev.preventDefault(); hexPaste(tab); return; }
      if (k === 'z' && !ev.shiftKey && !ev.altKey) { ev.preventDefault(); hexUndo(tab, false); return; }
      if ((k === 'y' && !ev.altKey) || (k === 'z' && ev.shiftKey)) { ev.preventDefault(); hexUndo(tab, true); return; }
      if (k === 'home' || k === 'end') {
        ev.preventDefault();
        if (!h.caret) { hexScroll.scrollTop = k === 'home' ? 0 : hexScroll.scrollHeight; return; }
        var hl = k === 'home' ? 0 : h.lines - 1;
        h.caret = { line: hl, byte: k === 'home' ? 0 : Math.max(0, hexLineBytes(h, hl) - 1), nibble: k === 'home' ? 0 : 1 };
        h.selLine = hl;
        hexCaretIntoView(h);
        hexCaretRepaint(tab);
        return;
      }
      return;
    }
    if (ev.altKey) return;
    // A hex digit overwrites the nibble under the caret (creating one at the selected
    // line when there is none yet) and advances.
    if (ev.key.length === 1 && /^[0-9a-fA-F]$/.test(ev.key)) {
      ev.preventDefault();
      hexTypeNibble(tab, ev.key.toLowerCase());
      return;
    }
    var page = Math.max(h.lh, hexScroll.clientHeight - h.lh);
    if (h.caret) {
      if (ev.shiftKey && /^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|PageUp|PageDown|Home|End)$/.test(ev.key)) {
        var anchor = h.sel ? h.sel.a : { line: h.caret.line, byte: h.caret.byte };
        if (hexCaretMove(tab, ev.key, page)) {
          ev.preventDefault();
          h.sel = { a: { line: anchor.line, byte: anchor.byte }, f: { line: h.caret.line, byte: h.caret.byte } };
          hexCaretRepaint(tab);
        }
        return;
      }
      if (hexCaretMove(tab, ev.key, page)) {
        ev.preventDefault();
        h.sel = null;
        hexCaretRepaint(tab);
      }
      return;
    }
    // No caret yet: scrolling keys just move the viewport.
    var d = 0;
    if (ev.key === 'ArrowDown') d = h.lh;
    else if (ev.key === 'ArrowUp') d = -h.lh;
    else if (ev.key === 'PageDown') d = page;
    else if (ev.key === 'PageUp') d = -page;
    else if (ev.key === ' ' && !ev.shiftKey) d = page;
    else if (ev.key === ' ' && ev.shiftKey) d = -page;
    else if (ev.key === 'Home') { ev.preventDefault(); hexScroll.scrollTop = 0; return; }
    else if (ev.key === 'End') { ev.preventDefault(); hexScroll.scrollTop = hexScroll.scrollHeight; return; }
    else return;
    ev.preventDefault();
    hexScroll.scrollTop += d / (h.scale || 1);
  }
  hexScroll.addEventListener('keydown', handleHexScrollKey);

  // Maps a viewport point to the byte under it. With `allowScroll` (dragging) the view
  // scrolls by one line when the pointer is near / beyond the top or bottom edge.
  function hexPosFromPoint(h, clientX, clientY, allowScroll) {
    var rect = hexScroll.getBoundingClientRect();
    var scale = h.scale || 1;
    var lh = h.lh || 22;
    if (allowScroll) {
      if (clientY < rect.top + 4) hexScroll.scrollTop = Math.max(0, hexScroll.scrollTop - lh / scale);
      else if (clientY > rect.bottom - 4) hexScroll.scrollTop = hexScroll.scrollTop + lh / scale;
    }
    var virtualTop = hexScroll.scrollTop * scale;
    var contentY = (clientY - rect.top) + virtualTop;
    var line = Math.floor((contentY - HEX_PAD_TOP) / lh);
    line = Math.max(0, Math.min(h.lines - 1, line));
    var bytes = Math.max(1, hexLineBytes(h, line));
    var col = Math.floor((clientX - rect.left + hexScroll.scrollLeft - HEX_ROW_PAD_L) / (h.charW || 8));
    var hit = hexColHit(col, bytes);
    return { line: line, byte: hit.byte, nibble: hit.nibble };
  }

  // Active drag-selection (mouse button held): { tab, h, anchor, moved, timer, lastX, lastY }.
  var hexDrag = null;
  // Last plain click on a byte, used to recognize a double-click manually (each mousedown
  // re-renders the row and detaches the clicked node, so the browser's own dblclick event
  // never fires here).
  var hexLastClick = null;

  function hexDragMoveTo(clientX, clientY) {
    var d = hexDrag;
    if (!d || d.tab.hex !== d.h) return;
    var h = d.h;
    var pos = hexPosFromPoint(h, clientX, clientY, true);
    var cur = h.sel ? h.sel.f : d.anchor;
    if (cur.line === pos.line && cur.byte === pos.byte) {
      // The selection is byte-granular, but the caret still follows the nibble under
      // the pointer (so dragging onto the trailing nibble of a byte visibly lands there).
      if (h.caret && h.caret.line === pos.line && h.caret.byte === pos.byte && h.caret.nibble === pos.nibble) return;
      d.moved = true;
      hexLastClick = null;
      h.caret = { line: pos.line, byte: pos.byte, nibble: pos.nibble };
      h.selLine = pos.line;
      h.first = -1; h.last = -1; h.topPx = null;
      renderHexWindow(d.tab, true);
      updateCurrentLine();
      updateStatusBar();
      return;
    }
    h.sel = { a: { line: d.anchor.line, byte: d.anchor.byte }, f: { line: pos.line, byte: pos.byte } };
    d.moved = true;
    hexLastClick = null;
    h.caret = { line: pos.line, byte: pos.byte, nibble: pos.nibble };
    h.selLine = pos.line;
    h.first = -1; h.last = -1; h.topPx = null;
    renderHexWindow(d.tab, true);
    updateCurrentLine();
    updateStatusBar();
  }

  document.addEventListener('mousemove', function (ev) {
    if (!hexDrag) return;
    hexDrag.lastX = ev.clientX; hexDrag.lastY = ev.clientY;
    hexDragMoveTo(ev.clientX, ev.clientY);
  });
  document.addEventListener('mouseup', function () {
    if (!hexDrag) return;
    if (hexDrag.timer) clearInterval(hexDrag.timer);
    hexDrag = null;
  });

  // Clicking a row places the byte caret at the byte nearest the pointer; dragging (or
  // Shift+click) selects a range of whole bytes.
  hexRows.addEventListener('mousedown', function (ev) {
    var tab = activeTab();
    if (!tab || !tab.big || !tab.hex) return;
    if (ev.button !== 0) return;
    var row = ev.target && ev.target.closest ? ev.target.closest('.hex-row') : null;
    if (!row) return;
    var h = tab.hex;
    var ln = parseInt(row.getAttribute('data-line'), 10);
    if (isNaN(ln)) return;
    if (hexLineText(h, ln) == null) return;
    // The rows are re-rendered below, which detaches the clicked node; without
    // preventDefault the browser would then move focus to <body> and typed hex digits
    // would never reach the viewer. Focus #hexScroll explicitly instead.
    ev.preventDefault();
    var bytes = Math.max(1, hexLineBytes(h, ln));
    var rect = row.getBoundingClientRect();
    var col = Math.floor((ev.clientX - rect.left - HEX_ROW_PAD_L) / (h.charW || 8));
    var hit = hexColHit(col, bytes);
    var byte = hit.byte, nibble = hit.nibble;
    // Double-click selects the single byte under the pointer (handled here because the
    // re-render below prevents the browser from delivering click / dblclick events).
    var now = Date.now();
    var dbl = ev.detail >= 2 || (hexLastClick && now - hexLastClick.t < 450 && hexLastClick.tabId === tab.id && hexLastClick.line === ln && hexLastClick.byte === byte);
    if (dbl) {
      hexLastClick = null;
      if (hexDrag && hexDrag.timer) clearInterval(hexDrag.timer);
      hexDrag = null;
      h.sel = { a: { line: ln, byte: byte }, f: { line: ln, byte: byte } };
      h.caret = { line: ln, byte: byte, nibble: nibble };
      h.selLine = ln;
      h.first = -1; h.last = -1; h.topPx = null;
      renderHexWindow(tab, true);
      updateCurrentLine();
      updateStatusBar();
      try { hexScroll.focus({ preventScroll: true }); } catch (e) { try { hexScroll.focus(); } catch (e2) {} }
      return;
    }
    hexLastClick = { t: now, tabId: tab.id, line: ln, byte: byte };
    if (ev.shiftKey && (h.sel || h.caret)) {
      var a = h.sel ? h.sel.a : { line: h.caret.line, byte: h.caret.byte };
      h.sel = { a: { line: a.line, byte: a.byte }, f: { line: ln, byte: byte } };
      h.caret = { line: ln, byte: byte, nibble: nibble };
      h.selLine = ln;
      h.first = -1; h.last = -1; h.topPx = null;
      renderHexWindow(tab, true);
      updateCurrentLine();
      updateStatusBar();
      try { hexScroll.focus({ preventScroll: true }); } catch (e) { try { hexScroll.focus(); } catch (e2) {} }
      return;
    }
    h.sel = null;
    h.selLine = ln;
    h.caret = { line: ln, byte: byte, nibble: nibble };
    h.first = -1; h.last = -1; h.topPx = null;
    renderHexWindow(tab, true);
    updateCurrentLine();
    updateStatusBar();
    try { hexScroll.focus({ preventScroll: true }); } catch (e) { try { hexScroll.focus(); } catch (e2) {} }
    if (hexDrag && hexDrag.timer) clearInterval(hexDrag.timer);
    hexDrag = { tab: tab, h: h, anchor: { line: ln, byte: byte }, moved: false, lastX: ev.clientX, lastY: ev.clientY, timer: null };
    hexDrag.timer = setInterval(function () {
      if (!hexDrag) return;
      var r = hexScroll.getBoundingClientRect();
      var y = hexDrag.lastY;
      if (y < r.top + 4 || y > r.bottom - 4) hexDragMoveTo(hexDrag.lastX, y);
    }, 60);
  });

  // Double-click selects the byte under the pointer.
  hexRows.addEventListener('dblclick', function (ev) {
    var tab = activeTab();
    if (!tab || !tab.big || !tab.hex) return;
    var row = ev.target && ev.target.closest ? ev.target.closest('.hex-row') : null;
    if (!row) return;
    var h = tab.hex;
    var ln = parseInt(row.getAttribute('data-line'), 10);
    if (isNaN(ln) || hexLineText(h, ln) == null) return;
    var pos = hexPosFromPoint(h, ev.clientX, ev.clientY, false);
    h.sel = { a: { line: pos.line, byte: pos.byte }, f: { line: pos.line, byte: pos.byte } };
    h.caret = { line: pos.line, byte: pos.byte, nibble: pos.nibble };
    h.selLine = pos.line;
    h.first = -1; h.last = -1; h.topPx = null;
    renderHexWindow(tab, true);
    updateCurrentLine();
    updateStatusBar();
  });

  // ================= paged text viewer (big text files, read-only) =================
  // Text files over 16 MB are indexed by Rust into visual rows (wrapped at 200 chars) and
  // only the rows in view are decoded on demand, so a 200 MB single-line file opens
  // instantly instead of loading a giant string into the textarea.
  var BT_PAD_TOP = 10, BT_PAD_BOTTOM = 60;
  var BT_OVERSCAN = 24, BT_BUF_BEFORE = 48, BT_BUF_AFTER = 96, BT_CHUNK_MAX = 1024;
  var BT_ROW_CHARS = 200; // must match TEXT_ROW_CHARS in Rust

  function bigTextNewState(res) {
    return {
      size: res.size || 0, rows: res.rows || 0, lines: res.lines || 1, enc: res.encoding || 'utf-8',
      lh: 0, scale: 1, bufStart: -1, bufLines: null, pending: null, wantFirst: 0, wantLast: 0,
      first: -1, last: -1, topPx: null, selRow: 0, selMeta: null, jumpTop: null,
      matches: null, matchMap: null, matchIdx: -1, findKey: '', findPendingKey: '', findSeq: 0, findCapped: false
    };
  }

  function bigTextRelayout(tab) {
    var tx = tab.tx;
    if (!tx || !tx.lh) return;
    var viewH = Math.max(1, bigTextScroll.clientHeight);
    var contentH = BT_PAD_TOP + tx.rows * tx.lh + BT_PAD_BOTTOM;
    var maxPx = hexMaxScrollPx();
    var scale = 1, sizerH = contentH;
    if (contentH > maxPx) {
      var maxV = Math.max(1, contentH - viewH);
      var maxS = Math.max(1, maxPx - viewH);
      scale = maxV / maxS;
      sizerH = maxPx;
    }
    tx.scale = scale;
    bigTextSizer.style.height = sizerH + 'px';
  }

  function applyBigTextStyle(tab) {
    var tx = tab.tx;
    if (!tx) return;
    var s = state.settings;
    var size = Math.max(8, Math.round(s.fontSize * tab.zoom * 10) / 10);
    var lh = Math.round(size * 1.6);
    var oldLh = tx.lh || 0;
    var oldScale = tx.scale || 1;
    var keepRow = oldLh > 0 ? Math.max(0, (bigTextScroll.scrollTop * oldScale - BT_PAD_TOP) / oldLh) : 0;
    bigTextScroll.style.fontFamily = fontStack(s.fontFamily);
    bigTextScroll.style.fontSize = size + 'px';
    bigTextScroll.style.lineHeight = lh + 'px';
    bigTextScroll.style.fontWeight = s.fontWeight;
    bigTextScroll.style.fontStyle = s.fontStyle;
    tx.lh = lh;
    bigTextRelayout(tab);
    if (oldLh > 0) {
      var maxTop = Math.max(0, bigTextScroll.scrollHeight - bigTextScroll.clientHeight);
      var want = keepRow <= 0 ? 0 : (BT_PAD_TOP + keepRow * lh) / (tx.scale || 1);
      bigTextScroll.scrollTop = Math.min(maxTop, Math.max(0, want));
    }
    tx.first = -1; tx.last = -1; tx.topPx = null;
    if (oldLh > 0 && tab.id === state.activeId && !bigTextWrap.classList.contains('hidden')) renderBigTextWindow(tab, true);
  }

  function bigTextRowObj(tx, row) {
    if (tx.bufLines && row >= tx.bufStart && row < tx.bufStart + tx.bufLines.length) return tx.bufLines[row - tx.bufStart];
    return null;
  }

  function bigTextRowText(tx, row) {
    var o = bigTextRowObj(tx, row);
    return o ? o.t : null;
  }

  function updateBigTextSelMeta(tab) {
    var tx = tab.tx;
    if (!tx) return;
    var o = bigTextRowObj(tx, tx.selRow);
    if (o) tx.selMeta = { ln: o.ln, col: o.col };
  }

  function loadBigTextForTab(tab) {
    var tx = tab.tx;
    if (!tx) return;
    bigTextRows.innerHTML = '';
    bigTextScroll.scrollTop = 0;
    tx.pending = null;
    tx.first = -1; tx.last = -1; tx.topPx = null;
    tx.lh = 0;
    applyEditorStyle(tab);
    bigTextScroll.scrollTop = tab.scrollTop || 0;
    tx.selRow = Math.max(0, Math.min(Math.max(0, tx.rows - 1), Math.floor(Math.max(0, bigTextScroll.scrollTop * (tx.scale || 1) - BT_PAD_TOP) / (tx.lh || 22))));
    tx.selMeta = null;
    updateBigTextSelMeta(tab);
    renderBigTextWindow(tab, true);
    updateGutter();
    updateCurrentLine();
    updateStatusBar();
    updateTitle();
    try { bigTextScroll.focus({ preventScroll: true }); } catch (e) { try { bigTextScroll.focus(); } catch (e2) {} }
  }

  function bigTextBufferCovers(tx, first, last) {
    return !!(tx.bufLines && first >= tx.bufStart && last < tx.bufStart + tx.bufLines.length);
  }

  function bigTextEnsure(tab, first, last) {
    var tx = tab.tx;
    tx.wantFirst = first; tx.wantLast = last;
    if (bigTextBufferCovers(tx, first, last)) return true;
    if (!tx.pending) bigTextRequest(tab, first, last);
    return false;
  }

  function bigTextRequest(tab, first, last) {
    var tx = tab.tx;
    if (!tx || tx.pending) return;
    var reqStart = Math.max(0, first - BT_BUF_BEFORE);
    var count = Math.min(tx.rows - reqStart, (last - first + 1) + BT_BUF_BEFORE + BT_BUF_AFTER, BT_CHUNK_MAX);
    if (count < 1) return;
    var rid = request('readTextRows', { path: tab.path, encoding: tx.enc, startRow: reqStart, count: count }, function (res) {
      if (tab.tx !== tx || !tx.pending || tx.pending.id !== rid) return;
      tx.pending = null;
      if (res.type === 'textRows' && res.path === tab.path) {
        tx.bufStart = res.startRow;
        tx.bufLines = (res.rows || []).map(function (r) { return { t: r[0], ln: r[1], col: r[2] }; });
        tx.first = -1; tx.last = -1; tx.topPx = null;
        if (tab.id === state.activeId) {
          renderBigTextWindow(tab, true);
          updateBigTextSelMeta(tab);
          updateStatusBar();
        }
        if (tab.tx === tx && !bigTextBufferCovers(tx, tx.wantFirst, tx.wantLast)) {
          var nextStart = Math.max(0, tx.wantFirst - BT_BUF_BEFORE);
          var nextCount = Math.min(tx.rows - nextStart, (tx.wantLast - tx.wantFirst + 1) + BT_BUF_BEFORE + BT_BUF_AFTER, BT_CHUNK_MAX);
          if (nextStart !== reqStart || nextCount !== count) bigTextRequest(tab, tx.wantFirst, tx.wantLast);
        }
      } else if (res.type === 'textError') {
        showToast(res.error || tr('文件打开错误'), 'err');
      }
    });
    tx.pending = { id: rid, start: reqStart, count: count };
  }

  // One row's HTML: escaped text with find matches wrapped in highlight spans. A match
  // can continue into the following row when it straddles a wrap boundary; those
  // continuation ranges were added to the next row's matchMap entry.
  function bigTextRowHtml(tx, row, text) {
    var hits = tx.matchMap ? tx.matchMap[row] : null;
    if (!hits || !hits.length) return escapeHtml(text);
    var curRow = (tx.matches && tx.matchIdx >= 0 && tx.matches[tx.matchIdx]) ? tx.matches[tx.matchIdx][0] : -1;
    var curCol = curRow === row ? tx.matches[tx.matchIdx][1] : -1;
    var parts = [], pos = 0, len = text.length;
    for (var i = 0; i < hits.length; i++) {
      var c0 = Math.max(0, hits[i][0]), c1 = Math.min(len, hits[i][0] + hits[i][1]);
      if (c1 <= pos) continue;
      if (c0 < pos) c0 = pos;
      if (c0 > pos) parts.push(escapeHtml(text.slice(pos, c0)));
      var isCur = hits[i][0] === curCol && hits[i][2] !== 2; // continuation parts are never "current"
      parts.push('<span class="bt-hit' + (isCur ? ' bt-hit-cur' : '') + '">' + escapeHtml(text.slice(c0, c1)) + '</span>');
      pos = c1;
    }
    if (pos < len) parts.push(escapeHtml(text.slice(pos)));
    return parts.join('');
  }

  function updateBigTextRowStates(tab) {
    var tx = tab && tab.tx;
    if (!tx) return;
    var rows = bigTextRows.children;
    for (var i = 0; i < rows.length; i++) {
      var rn = parseInt(rows[i].getAttribute('data-row'), 10);
      rows[i].classList.toggle('current', rn === tx.selRow);
    }
  }

  function renderBigTextWindow(tab, force) {
    tab = tab || activeTab();
    if (!tab || !tab.bigText || tab.id !== state.activeId) return;
    var tx = tab.tx;
    if (!tx || !tx.lh) return;
    if (tx.rows < 1) { bigTextRows.innerHTML = ''; tx.first = 0; tx.last = -1; return; }
    var lh = tx.lh, sc = bigTextScroll;
    var viewH = Math.max(1, sc.clientHeight);
    var virtualTop = sc.scrollTop * (tx.scale || 1);
    var vFirst = Math.max(0, Math.floor((virtualTop - BT_PAD_TOP) / lh));
    var vLast = Math.min(tx.rows - 1, Math.floor((virtualTop - BT_PAD_TOP + viewH) / lh));
    if (vLast < vFirst) vLast = vFirst;
    bigTextEnsure(tab, vFirst, vLast);
    if (force || tx.first < 0 || vFirst < tx.first || vLast > tx.last) {
      var first = Math.max(0, vFirst - BT_OVERSCAN);
      var last = Math.min(tx.rows - 1, vLast + BT_OVERSCAN);
      var html = [];
      var rFirst = vFirst, rLast = vFirst - 1;
      if (tx.bufLines) {
        var bs = tx.bufStart, be = bs + tx.bufLines.length - 1;
        var s0 = Math.max(first, bs), s1 = Math.min(last, be);
        if (s0 <= s1) {
          for (var i = s0; i <= s1; i++) html.push('<div class="bt-row" data-row="' + i + '">' + bigTextRowHtml(tx, i, tx.bufLines[i - bs].t) + '</div>');
          rFirst = s0; rLast = s1;
        }
      }
      bigTextRows.innerHTML = html.join('');
      tx.first = rFirst; tx.last = rLast;
      updateBigTextRowStates(tab);
    }
    var topPx = Math.round(sc.scrollTop + BT_PAD_TOP + tx.first * lh - virtualTop);
    if (tx.topPx !== topPx) { tx.topPx = topPx; bigTextRows.style.top = topPx + 'px'; }
  }

  function bigTextScrollToRow(tab, row, select) {
    var tx = tab && tab.tx;
    if (!tx) return;
    row = Math.max(0, Math.min(tx.rows - 1, row | 0));
    if (select) tx.selRow = row;
    var lh = tx.lh || editorMetrics.lineHeight;
    var viewH = Math.max(1, bigTextScroll.clientHeight);
    var want = Math.max(0, BT_PAD_TOP + row * lh - Math.floor(viewH / 3));
    bigTextScroll.scrollTop = want / (tx.scale || 1);
    // The async scroll event fired by this assignment must not move selRow to the top
    // visible row; it keeps the jumped-to row selected.
    tx.jumpTop = bigTextScroll.scrollTop;
    tx.first = -1; tx.last = -1; tx.topPx = null;
    renderBigTextWindow(tab, true);
    updateBigTextSelMeta(tab);
    updateGutter();
    updateCurrentLine();
    updateStatusBar();
  }

  function bigTextFindActive() {
    var tab = activeTab();
    return !!(tab && tab.bigText && tab.tx);
  }

  function bigTextFind(dir) {
    var tab = activeTab();
    var tx = tab && tab.tx;
    if (!tx) return;
    if (optRegex.checked) { showToast(tr('大文本预览不支持正则查找'), 'err'); return; }
    var q = findInput.value;
    if (!q) {
      findCountEl.textContent = '';
      tx.findSeq++;
      tx.matches = null; tx.matchMap = null; tx.matchIdx = -1; tx.findKey = ''; tx.findPendingKey = ''; tx.findCapped = false;
      renderBigTextWindow(tab, true);
      return;
    }
    var fkey = q + '\u0000' + (optMatchCase.checked ? '1' : '0') + (optWholeWord.checked ? '1' : '0');
    // Cached matches for the same query: cycle locally, no new scan.
    if (tx.matches && tx.findKey === fkey) {
      if (!tx.matches.length) { tx.matchIdx = -1; findCountEl.textContent = tr('未找到'); renderBigTextWindow(tab, true); return; }
      bigTextCycle(tab, tx, dir);
      return;
    }
    if (tx.findKey !== fkey) tx.matchIdx = -1;
    if (tx.findPendingKey === fkey) return; // a scan for this query is already running
    tx.findPendingKey = fkey;
    var seq = ++tx.findSeq;
    request('findText', { path: tab.path, encoding: tx.enc, query: q, matchCase: optMatchCase.checked, wholeWord: optWholeWord.checked }, function (res) {
      if (seq !== tx.findSeq || tab.tx !== tx) return;
      if (tx.findPendingKey === fkey) tx.findPendingKey = '';
      if (res.type !== 'textMatches') {
        if (res.type === 'textError' && tab.id === state.activeId) showToast(res.error || tr('未找到'), 'err');
        return;
      }
      tx.findKey = fkey;
      tx.matches = res.matches || [];
      tx.findCapped = !!res.capped;
      tx.matchMap = Object.create(null);
      var i;
      for (i = 0; i < tx.matches.length; i++) {
        var m = tx.matches[i];
        (tx.matchMap[m[0]] = tx.matchMap[m[0]] || []).push([m[1], m[2], 0]);
        // A match straddling a wrap boundary continues at the start of the next row.
        var rest = m[1] + m[2];
        if (rest > BT_ROW_CHARS) {
          var over = rest - BT_ROW_CHARS;
          (tx.matchMap[m[0] + 1] = tx.matchMap[m[0] + 1] || []).push([0, over, 2]);
        }
      }
      if (!tx.matches.length) {
        tx.matchIdx = -1;
        if (tab.id === state.activeId) { findCountEl.textContent = tr('未找到'); renderBigTextWindow(tab, true); }
        return;
      }
      if (tab.id !== state.activeId) { tx.matchIdx = -1; return; }
      bigTextCycle(tab, tx, dir);
    });
  }

  // Moves the current match of the cached result set forward / backward (wrapping).
  function bigTextCycle(tab, tx, dir) {
    var cur = tx.matchIdx;
    var curM = cur >= 0 && tx.matches[cur] ? tx.matches[cur] : null;
    var idx = -1, a, b;
    if (dir >= 0) {
      for (a = 0; a < tx.matches.length; a++) {
        var ma = tx.matches[a];
        if (!curM || ma[0] > curM[0] || (ma[0] === curM[0] && ma[1] > curM[1])) { idx = a; break; }
      }
      if (idx < 0) idx = 0;
    } else {
      for (b = tx.matches.length - 1; b >= 0; b--) {
        var mb = tx.matches[b];
        if (!curM || mb[0] < curM[0] || (mb[0] === curM[0] && mb[1] < curM[1])) { idx = b; break; }
      }
      if (idx < 0) idx = tx.matches.length - 1;
    }
    tx.matchIdx = idx;
    findCountEl.textContent = formatFindCount(idx, tx.matches.length, tx.findCapped);
    bigTextScrollToRow(tab, tx.matches[idx][0], true);
  }

  function copyBigTextRow(tab) {
    var tx = tab && tab.tx;
    if (!tx) return;
    var row = tx.selRow || 0;
    var text = bigTextRowText(tx, row);
    if (text != null) { host({ cmd: 'clipboardSet', text: text + '\n' }); showToast(tr('已复制当前行')); return; }
    request('readTextRows', { path: tab.path, encoding: tx.enc, startRow: row, count: 1 }, function (res) {
      if (res.type === 'textRows' && res.rows && res.rows[0]) { host({ cmd: 'clipboardSet', text: res.rows[0][0] + '\n' }); showToast(tr('已复制当前行')); }
    });
  }

  function showBigTextContextMenu(x, y) {
    var tab = activeTab();
    var sel = '';
    try { sel = String(window.getSelection() || ''); } catch (e) {}
    var items = [
      { icon: ICON('copy'), label: tr('复制'), kbd: 'Ctrl+C', disabled: !sel, action: function () { try { document.execCommand('copy'); } catch (e) {} } },
      { icon: ICON('copy'), label: tr('复制当前行'), action: function () { copyBigTextRow(tab); } },
      { sep: true },
      { icon: ICON('arrow-right-to-line'), label: tr('转到行…'), kbd: 'Ctrl+G', action: function () { openGotoBar(); } },
      { sep: true },
      { icon: ICON('globe'), label: tr('在 Web 中搜索'), disabled: !sel.trim(), action: function () { searchInWeb(sel.trim()); } }
    ];
    showMenu(ctxMenuEl, items, x, y);
  }

  function handleBigTextKey(ev) {
    var tab = activeTab();
    if (!tab || !tab.bigText || !tab.tx) return;
    var tx = tab.tx;
    if (ev.ctrlKey || ev.metaKey) {
      var k = ev.key.toLowerCase();
      if (k === 'a' && !ev.altKey) {
        ev.preventDefault();
        try {
          var r = document.createRange();
          r.selectNodeContents(bigTextRows);
          var sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(r);
        } catch (e) {}
        return;
      }
      if (k === 'c' && !ev.altKey) {
        var selected = '';
        try { selected = String(window.getSelection() || ''); } catch (e) {}
        if (!selected) { ev.preventDefault(); copyBigTextRow(tab); }
        return;
      }
      if (k === 'home' || k === 'end') { ev.preventDefault(); bigTextScroll.scrollTop = k === 'home' ? 0 : bigTextScroll.scrollHeight; return; }
      return;
    }
    if (ev.altKey) return;
    var page = Math.max(tx.lh, bigTextScroll.clientHeight - tx.lh);
    var d = 0;
    if (ev.key === 'ArrowDown') d = tx.lh;
    else if (ev.key === 'ArrowUp') d = -tx.lh;
    else if (ev.key === 'PageDown') d = page;
    else if (ev.key === 'PageUp') d = -page;
    else if (ev.key === ' ' && !ev.shiftKey) d = page;
    else if (ev.key === ' ' && ev.shiftKey) d = -page;
    else if (ev.key === 'Home') { ev.preventDefault(); bigTextScroll.scrollTop = 0; return; }
    else if (ev.key === 'End') { ev.preventDefault(); bigTextScroll.scrollTop = bigTextScroll.scrollHeight; return; }
    else return;
    ev.preventDefault();
    bigTextScroll.scrollTop += d / (tx.scale || 1);
  }
  bigTextScroll.addEventListener('keydown', handleBigTextKey);
  bigTextScroll.addEventListener('scroll', function () {
    var tab = activeTab();
    if (!tab || !tab.bigText || !tab.tx) return;
    var tx = tab.tx;
    syncGutterScroll();
    if (gutterVirtual) renderGutterWindow();
    renderBigTextWindow();
    tab.scrollTop = bigTextScroll.scrollTop;
    if (tx.jumpTop != null) {
      var sameTop = Math.abs(bigTextScroll.scrollTop - tx.jumpTop) < 0.5;
      tx.jumpTop = null;
      if (sameTop) {
        updateBigTextSelMeta(tab);
        updateCurrentLine();
        updateStatusBar();
        return;
      }
    }
    var top = Math.max(0, Math.floor((bigTextScroll.scrollTop * (tx.scale || 1) - BT_PAD_TOP) / (tx.lh || 22)));
    if (top < tx.rows && top !== tx.selRow) {
      tx.selRow = top;
      updateBigTextSelMeta(tab);
      updateCurrentLine();
      updateStatusBar();
    }
  });
  // When the scrollbar is compressed (huge files), keep wheel steps in real pixels.
  bigTextScroll.addEventListener('wheel', function (ev) {
    var tab = activeTab();
    if (!tab || !tab.bigText || !tab.tx || (tab.tx.scale || 1) <= 1) return;
    ev.preventDefault();
    var tx = tab.tx;
    var d = ev.deltaY;
    if (ev.deltaMode === 1) d *= tx.lh; else if (ev.deltaMode === 2) d *= bigTextScroll.clientHeight;
    bigTextScroll.scrollTop += d / tx.scale;
  }, { passive: false });
  bigTextRows.addEventListener('mousedown', function (ev) {
    var tab = activeTab();
    if (!tab || !tab.bigText || !tab.tx) return;
    if (ev.button !== 0) return;
    var row = ev.target && ev.target.closest ? ev.target.closest('.bt-row') : null;
    if (!row) return;
    var rn = parseInt(row.getAttribute('data-row'), 10);
    if (isNaN(rn)) return;
    tab.tx.selRow = rn;
    updateBigTextSelMeta(tab);
    updateCurrentLine();
    updateStatusBar();
    // Keep keyboard scrolling working after the click (the row is not focusable).
    setTimeout(function () {
      if (tab.id === state.activeId && document.activeElement === document.body) {
        try { bigTextScroll.focus({ preventScroll: true }); } catch (e) {}
      }
    }, 0);
  });

  function scheduleGutterUpdate() {
    clearTimeout(gutterTimer);
    gutterTimer = setTimeout(function () { updateGutter(); }, 90);
  }

  function editorContentWidth() {
    var cs = getComputedStyle(textEditor);
    var w = textEditor.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
    return Math.max(20, w);
  }

  function measureWrappedLines(lines) {
    var width = editorContentWidth();
    if (width <= 0) return null;
    measureMirror.style.width = width + 'px';
    var html = '';
    for (var i = 0; i < lines.length; i++) html += '<div>' + (escapeHtml(lines[i]) || '&nbsp;') + '</div>';
    measureMirror.innerHTML = html;
    var children = measureMirror.children;
    var heights = new Array(children.length);
    for (var j = 0; j < children.length; j++) heights[j] = Math.max(editorMetrics.lineHeight, children[j].offsetHeight);
    measureMirror.innerHTML = '';
    return heights;
  }

  var gutterVirtual = false;
  var gutterWinFirst = -1, gutterWinLast = -1;
  var gutterWidthKey = '', gutterWidthPx = 54;
  var GUTTER_OVERSCAN = 40; // extra line numbers rendered above and below the viewport

  function gutterLineCount(tab) {
    if (tab.bigText && tab.tx) return tab.tx.rows;
    return tab.big && tab.hex ? tab.hex.lines : getLineStarts(tab.text).length;
  }
  function gutterScroller() {
    var tab = activeTab();
    if (tab && tab.bigText) return bigTextScroll;
    return tab && tab.big ? hexScroll : textEditor;
  }
  // Scroll offset in line space: the paged views may compress their scrollbar.
  function gutterVirtualTop() {
    var tab = activeTab();
    if (tab && tab.bigText && tab.tx) return bigTextScroll.scrollTop * (tab.tx.scale || 1);
    if (tab && tab.big && tab.hex) return hexScroll.scrollTop * (tab.hex.scale || 1);
    return textEditor.scrollTop;
  }

  // The line-number column widens with the number of digits (6-7 digit line numbers in
  // big files / the paged hex view would otherwise be clipped by the default 54 px).
  function applyGutterWidth(n, tab) {
    var s = state.settings;
    var size = Math.max(8, Math.round(s.fontSize * ((tab && tab.zoom) || 1) * 10) / 10);
    var digits = String(Math.max(1, n)).length;
    var key = digits + '|' + size + '|' + s.fontFamily;
    if (gutterWidthKey !== key) {
      gutterWidthKey = key;
      var c = applyGutterWidth._c || (applyGutterWidth._c = document.createElement('canvas'));
      var ctx = c.getContext('2d');
      ctx.font = size + 'px ' + fontStack(s.fontFamily);
      var w = Math.ceil(ctx.measureText(new Array(digits + 1).join('0')).width) + 20;
      gutterWidthPx = Math.max(54, Math.min(200, w));
    }
    lineGutter.style.flexBasis = gutterWidthPx + 'px';
    lineGutter.style.width = gutterWidthPx + 'px';
  }

  function updateGutter() {
    var tab = activeTab();
    if (!tab || !isTextLike(tab.kind)) return;
    var s = state.settings;
    if (!s.lineNumbers) return;
    var text = tab.text;
    var n = gutterLineCount(tab);
    var lh = editorMetrics.lineHeight;
    if (n > 3000) {
      // Large file: only a window of line numbers is rendered around the viewport (keeps
      // typing and scrolling fast even for 100k+ line files).
      editorMetrics.heights = null;
      editorMetrics.prefix = null;
      gutterVirtual = true;
      gutterWinFirst = -1; gutterWinLast = -1;
      applyGutterWidth(n, tab);
      renderGutterWindow(true);
      syncGutterScroll();
      updateCurrentLine();
      return;
    }
    gutterVirtual = false;
    gutterWinFirst = -1; gutterWinLast = -1;
    applyGutterWidth(n, tab);
    var lines = text.split('\n');
    var heights = null;
    if (s.wordWrap && tab.kind !== 'binary' && lines.length <= 3000) heights = measureWrappedLines(lines);
    editorMetrics.heights = heights;
    if (heights) {
      var prefix = new Array(lines.length + 1);
      prefix[0] = 0;
      for (var i = 0; i < heights.length; i++) prefix[i + 1] = prefix[i] + heights[i];
      editorMetrics.prefix = prefix;
    } else editorMetrics.prefix = null;
    var parts = [];
    if (heights) {
      for (var a = 0; a < lines.length; a++) parts.push('<div class="ln" data-line="' + a + '" style="height:' + heights[a] + 'px;line-height:' + lh + 'px">' + (a + 1) + '</div>');
    } else {
      for (var b = 0; b < lines.length; b++) parts.push('<div class="ln" data-line="' + b + '" style="height:' + lh + 'px;line-height:' + lh + 'px">' + (b + 1) + '</div>');
    }
    lineGutterInner.innerHTML = parts.join('');
    syncGutterScroll();
    updateCurrentLine();
  }

  // Windowed gutter for large files: renders a window of line numbers around the
  // viewport and keeps it until scrolling leaves that window (hysteresis). Rows are
  // positioned purely through the #lineGutterInner transform — no spacer elements, which
  // would hit Blink's maximum element height on huge files.
  function renderGutterWindow(force) {
    var tab = activeTab();
    if (!tab || !isTextLike(tab.kind) || !gutterVirtual) return;
    var sc = gutterScroller();
    var n = gutterLineCount(tab);
    var lh = editorMetrics.lineHeight;
    var topLine = Math.max(0, Math.floor((gutterVirtualTop() - editorMetrics.padTop) / lh));
    var visLines = Math.ceil(sc.clientHeight / lh) + 2;
    var needFirst = Math.max(0, topLine - 2);
    var needLast = Math.min(n - 1, topLine + visLines + 2);
    if (!force && gutterWinFirst >= 0 && lineGutterInner.children.length && needFirst >= gutterWinFirst && needLast <= gutterWinLast) return;
    var first = Math.max(0, needFirst - GUTTER_OVERSCAN);
    var last = Math.min(n - 1, needLast + GUTTER_OVERSCAN);
    var parts = [];
    for (var a = first; a <= last; a++) parts.push('<div class="ln" data-line="' + a + '" style="height:' + lh + 'px;line-height:' + lh + 'px">' + (a + 1) + '</div>');
    lineGutterInner.innerHTML = parts.join('');
    gutterWinFirst = first; gutterWinLast = last;
    syncGutterScroll();
    updateCurrentLine();
  }

  function syncGutterScroll() {
    var off = gutterVirtual && gutterWinFirst >= 0 ? gutterWinFirst * editorMetrics.lineHeight : 0;
    lineGutterInner.style.transform = 'translateY(' + (editorMetrics.padTop - gutterVirtualTop() + off) + 'px)';
  }

  // ================= syntax highlighting overlay =================
  var HL = window.__hl || null;
  var hlRaf = 0;
  var hlSourceRaf = 0;
  var HL_FULL_MAX = 60000; // full-document render below this size; above it only the visible window is rendered
  var hlEditStart = 0;

  function hlActive() { return !!(HL && state.settings.syntaxHighlight); }

  // Mirror the textarea's text metrics onto the backdrop layer so both wrap identically.
  function copyHlStyle(ta, layer) {
    var cs = getComputedStyle(ta);
    layer.style.fontFamily = cs.fontFamily;
    layer.style.fontSize = cs.fontSize;
    layer.style.fontWeight = cs.fontWeight;
    layer.style.fontStyle = cs.fontStyle;
    layer.style.lineHeight = cs.lineHeight;
    layer.style.padding = cs.padding;
    layer.style.border = cs.borderTopWidth + ' solid transparent';
    layer.style.tabSize = cs.tabSize;
    layer.style.letterSpacing = cs.letterSpacing;
    layer.style.whiteSpace = cs.whiteSpace;
    layer.style.overflowWrap = cs.overflowWrap;
    layer.style.wordBreak = cs.wordBreak;
    layer.style.direction = cs.direction;
    layer.style.width = Math.max(0, ta.clientWidth) + 'px';
  }

  function syncHlScroll(ta, layer) {
    layer.style.transform = 'translate(' + (-ta.scrollLeft) + 'px,' + (-ta.scrollTop) + 'px)';
  }

  // opts (text editor only): { lh, padTop, heights, prefix } from the gutter metrics.
  // Small files are highlighted as a whole; large files render just the visible line
  // window (see HL.window) so typing and scrolling stay responsive.
  function paintHl(ta, layer, lang, opts) {
    if (!layer) return false;
    var on = hlActive() && !!lang && !ta.classList.contains('composing');
    if (!on) {
      layer.innerHTML = '';
      layer.style.visibility = 'hidden';
      ta.classList.remove('hl-on');
      return false;
    }
    copyHlStyle(ta, layer);
    var text = ta.value;
    if (text.length <= HL_FULL_MAX) {
      layer.innerHTML = HL.highlight(text, lang) + '\n';
    } else {
      var starts = getLineStarts(text);
      var n = starts.length;
      opts = opts || {};
      var lh = opts.lh || parseFloat(getComputedStyle(ta).lineHeight) || 20;
      var padTop = opts.padTop == null ? (parseFloat(getComputedStyle(ta).paddingTop) || 0) : opts.padTop;
      var usePrefix = !!(opts.heights && opts.prefix && opts.prefix.length > n);
      if (opts.lh !== undefined && state.settings.wordWrap && !usePrefix) {
        // Wrapped lines above the window would shift the overlay; window rendering is
        // only safe when nothing wraps (checked cheaply from the textarea scroll height).
        var padBottom = parseFloat(getComputedStyle(ta).paddingBottom) || 0;
        if (ta.scrollHeight > n * lh + padTop + padBottom + 4) {
          layer.innerHTML = '';
          layer.style.visibility = 'hidden';
          ta.classList.remove('hl-on');
          return false;
        }
      }
      var top = ta.scrollTop, bottom = top + ta.clientHeight;
      var first, last;
      if (usePrefix) {
        var pre = opts.prefix;
        var lo = 0, hi = n - 1;
        while (lo < hi) { var mid = (lo + hi) >> 1; if (pre[mid + 1] <= top - padTop) lo = mid + 1; else hi = mid; }
        first = Math.max(0, lo - 20);
        var lo2 = 0, hi2 = n - 1;
        while (lo2 < hi2) { var mid2 = (lo2 + hi2 + 1) >> 1; if (pre[mid2] <= bottom - padTop) lo2 = mid2; else hi2 = mid2 - 1; }
        last = Math.min(n - 1, lo2 + 20);
      } else {
        first = Math.max(0, Math.floor((top - padTop) / lh) - 20);
        last = Math.min(n - 1, Math.ceil((bottom - padTop) / lh) + 20);
      }
      if (last < first) last = first;
      var w = HL.window(text, lang, starts, first, last);
      var spacer = usePrefix ? opts.prefix[w.startLine] : (w.startLine * lh);
      layer.innerHTML = (spacer > 0 ? '<div style="height:' + spacer + 'px"></div>' : '') + w.html + '\n';
    }
    layer.style.visibility = 'visible';
    ta.classList.add('hl-on');
    syncHlScroll(ta, layer);
    return true;
  }

  function textHlLang() {
    var tab = activeTab();
    if (!tab || tab.kind !== 'text' || !tab.path || !HL) return null;
    return HL.langForPath(tab.path);
  }

  function renderTextHl() {
    var tab = activeTab();
    if (!tab || !isTextLike(tab.kind)) return;
    paintHl(textEditor, hlLayer, textHlLang(), {
      lh: editorMetrics.lineHeight, padTop: editorMetrics.padTop,
      heights: editorMetrics.heights, prefix: editorMetrics.prefix
    });
  }

  function scheduleTextHl() {
    if (hlRaf) return;
    hlRaf = requestAnimationFrame(function () { hlRaf = 0; renderTextHl(); });
  }

  function sourceHlLang() {
    var tab = activeTab();
    if (!tab || !isRichKind(tab.kind) || tab.mode !== 'split') return null;
    return tab.kind === 'html' ? 'html' : 'md';
  }

  function renderSourceHl() {
    paintHl(sourceEditorEl, hlSourceLayer, sourceHlLang());
  }

  function scheduleSourceHl() {
    if (hlSourceRaf) return;
    hlSourceRaf = requestAnimationFrame(function () { hlSourceRaf = 0; renderSourceHl(); });
  }

  textEditor.addEventListener('beforeinput', function (ev) {
    hlEditStart = textEditor.selectionStart;
    if (HL && ev && ev.inputType === 'historyUndo') HL.resetCache();
  });
  sourceEditorEl.addEventListener('beforeinput', function (ev) {
    hlEditStart = sourceEditorEl.selectionStart;
    if (HL && ev && ev.inputType === 'historyUndo') HL.resetCache();
  });

  textEditor.addEventListener('compositionstart', function () {
    textEditor.classList.add('composing');
    if (hlLayer) hlLayer.style.visibility = 'hidden';
  });
  textEditor.addEventListener('compositionend', function () {
    textEditor.classList.remove('composing');
    if (HL) HL.invalidateFrom(Math.min(hlEditStart, textEditor.selectionStart));
    scheduleTextHl();
  });
  sourceEditorEl.addEventListener('compositionstart', function () {
    sourceEditorEl.classList.add('composing');
    if (hlSourceLayer) hlSourceLayer.style.visibility = 'hidden';
  });
  sourceEditorEl.addEventListener('compositionend', function () {
    sourceEditorEl.classList.remove('composing');
    if (HL) HL.invalidateFrom(Math.min(hlEditStart, sourceEditorEl.selectionStart));
    scheduleSourceHl();
  });
  window.addEventListener('resize', function () {
    scheduleTextHl();
    scheduleSourceHl();
  });

  function lineIndexAt(text, pos) {
    var starts = getLineStarts(text);
    if (pos > text.length) pos = text.length;
    if (pos < 0) pos = 0;
    var lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  function updateCurrentLine() {
    var s = state.settings, tab = activeTab();
    if (tab && tab.bigText) {
      currentLineEl.classList.add('hidden');
      var prevBt = lineGutterInner.querySelector('.ln.current');
      if (prevBt) prevBt.classList.remove('current');
      if (s.lineHighlighter) {
        var selBt = (tab.tx && tab.tx.selRow) || 0;
        var curBt = lineGutterInner.querySelector('.ln[data-line="' + selBt + '"]');
        if (curBt) curBt.classList.add('current');
      }
      updateBigTextRowStates(tab);
      return;
    }
    if (tab && tab.big) {
      currentLineEl.classList.add('hidden');
      var prevCur0 = lineGutterInner.querySelector('.ln.current');
      if (prevCur0) prevCur0.classList.remove('current');
      if (s.lineHighlighter) {
        var sel0 = (tab.hex && tab.hex.selLine) || 0;
        var cur0 = lineGutterInner.querySelector('.ln[data-line="' + sel0 + '"]');
        if (cur0) cur0.classList.add('current');
      }
      updateHexRowStates(tab);
      return;
    }
    if (!tab || !isTextLike(tab.kind) || !s.lineHighlighter) {
      currentLineEl.classList.add('hidden');
      var prevCur = lineGutterInner.querySelector('.ln.current');
      if (prevCur) prevCur.classList.remove('current');
      return;
    }
    var pos = textEditor.selectionStart;
    var lineIdx = lineIndexAt(tab.text, pos);
    var lh = editorMetrics.lineHeight;
    var y, h;
    if (editorMetrics.heights && editorMetrics.heights.length > lineIdx) {
      y = editorMetrics.prefix ? editorMetrics.prefix[lineIdx] : lineIdx * lh;
      h = editorMetrics.heights[lineIdx];
    } else { y = lineIdx * lh; h = lh; }
    currentLineEl.style.top = (editorMetrics.padTop + y - textEditor.scrollTop) + 'px';
    currentLineEl.style.height = h + 'px';
    currentLineEl.classList.remove('hidden');
    var prev = lineGutterInner.querySelector('.ln.current');
    if (prev) prev.classList.remove('current');
    var cur = lineGutterInner.querySelector('.ln[data-line="' + lineIdx + '"]');
    if (cur) cur.classList.add('current');
  }

  function syncTextFromEditor() {
    var tab = activeTab();
    if (!tab || tab.kind !== 'text') return;
    tab.text = textEditor.value;
    if (HL) HL.invalidateFrom(Math.min(hlEditStart, textEditor.selectionStart));
    recomputeDirty(tab);
    updateActiveTabDirty();
    updateStatusBar();
    updateTitleSoon();
    scheduleGutterUpdate();
    updateCurrentLine();
    scheduleTextHl();
    scheduleAutoSave(tab);
    scheduleSessionSave();
  }

  // Inline binary editor: only hex digits, spaces, tabs and newlines may enter the text.
  // Invalid characters (typed or pasted) are stripped and the caret stays where it was.
  function sanitizeHexEditorValue(text, selStart, selEnd) {
    var out = '', removedStart = 0, removedEnd = 0, changed = false;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      var ok = (c >= 48 && c <= 57) || (c >= 97 && c <= 102) || (c >= 65 && c <= 70) || c === 32 || c === 10 || c === 9;
      if (ok) out += text.charAt(i);
      else { changed = true; if (i < selStart) removedStart++; if (i < selEnd) removedEnd++; }
    }
    return changed ? { text: out, start: Math.max(0, selStart - removedStart), end: Math.max(0, selEnd - removedEnd) } : null;
  }

  function syncBinaryEditorFromTextarea(tab) {
    var fixed = sanitizeHexEditorValue(textEditor.value, textEditor.selectionStart, textEditor.selectionEnd);
    if (fixed) {
      textEditor.value = fixed.text;
      try { textEditor.setSelectionRange(fixed.start, fixed.end); } catch (e) {}
      showToast(tr('仅可输入十六进制数字（0-9、a-f）和空格'), 'err');
    }
    tab.text = textEditor.value;
    tab.caret = textEditor.selectionStart; // restored after the save-time re-read reflows the dump
    recomputeDirty(tab);
    updateActiveTabDirty();
    updateStatusBar();
    updateTitleSoon();
    scheduleGutterUpdate();
    updateCurrentLine();
    scheduleSessionSave();
  }

  textEditor.addEventListener('input', function () {
    var tab = activeTab();
    if (!tab) return;
    if (tab.kind === 'binary') { if (!tab.big) syncBinaryEditorFromTextarea(tab); return; }
    if (tab.kind !== 'text') return;
    syncTextFromEditor();
  });

  textEditor.addEventListener('scroll', function () {
    var tab = activeTab();
    if (!tab || !isTextLike(tab.kind)) return;
    syncGutterScroll();
    if (hlLayer) syncHlScroll(textEditor, hlLayer);
    if (gutterVirtual) renderGutterWindow();
    if (hlLayer && textEditor.classList.contains('hl-on') && textEditor.value.length > HL_FULL_MAX) scheduleTextHl();
    updateCurrentLine();
    tab.scrollTop = textEditor.scrollTop;
  });

  textEditor.addEventListener('keydown', function (ev) {
    if (textEditor.readOnly) return;
    if (ev.key === 'Tab' && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
      ev.preventDefault();
      insertIntoTextarea(textEditor, tabInsertString());
    }
  });

  textEditor.addEventListener('copy', function (ev) {
    if (!state.settings.smartCopy) return;
    if (textEditor.selectionStart !== textEditor.selectionEnd) return;
    var tab = activeTab();
    if (!tab || !isTextLike(tab.kind)) return;
    ev.preventDefault();
    var pos = textEditor.selectionStart, text = tab.text;
    var start = text.lastIndexOf('\n', pos - 1) + 1;
    var end = text.indexOf('\n', pos);
    if (end < 0) end = text.length;
    var lineText = text.slice(start, end) + (end < text.length ? '\n' : '');
    host({ cmd: 'clipboardSet', text: lineText });
    showToast(tr('已复制当前行'));
  });

  document.addEventListener('selectionchange', function () {
    var tab = activeTab();
    if (!tab) return;
    if (isTextLike(tab.kind) && document.activeElement === textEditor) {
      updateCurrentLine();
      updateStatusBar();
    } else if (isRichKind(tab.kind) && tab.mode === 'split' && document.activeElement === sourceEditorEl) {
      updateStatusBar();
    }
  });

  function tabInsertString() {
    var tb = state.settings.tabBehavior;
    if (tb === '2') return '  ';
    if (tb === '4') return '    ';
    if (tb === '8') return '        ';
    return '\t';
  }

  function insertIntoTextarea(ta, text) {
    ta.focus();
    var ok = false;
    try { ok = document.execCommand('insertText', false, text); } catch (e) { ok = false; }
    if (!ok) {
      var s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
      ta.value = v.slice(0, s) + text + v.slice(e);
      ta.selectionStart = ta.selectionEnd = s + text.length;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function replaceRange(ta, start, end, text, selS, selE) {
    ta.focus();
    ta.setSelectionRange(start, end);
    var ok = false;
    try { ok = document.execCommand('insertText', false, text); } catch (e) { ok = false; }
    if (!ok) {
      var v = ta.value;
      ta.value = v.slice(0, start) + text + v.slice(end);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (selS != null) {
      try { ta.setSelectionRange(selS, selE == null ? selS : selE); } catch (e) {}
    }
  }

  function scrollTextareaToPos(ta, pos) {
    if (ta === textEditor) {
      var tab = activeTab();
      if (!tab) return;
      var lineIdx = lineIndexAt(tab.text, pos);
      var lh = editorMetrics.lineHeight;
      var y = (editorMetrics.prefix && editorMetrics.prefix.length > lineIdx) ? editorMetrics.prefix[lineIdx] : lineIdx * lh;
      var top = editorMetrics.padTop + y;
      if (top < ta.scrollTop + 30 || top > ta.scrollTop + ta.clientHeight - 60) ta.scrollTop = Math.max(0, top - ta.clientHeight / 2);
    } else {
      var line = ta.value.slice(0, pos).split('\n').length - 1;
      var lh2 = parseFloat(getComputedStyle(ta).lineHeight) || 22;
      var top2 = line * lh2;
      if (top2 < ta.scrollTop + 30 || top2 > ta.scrollTop + ta.clientHeight - 60) ta.scrollTop = Math.max(0, top2 - ta.clientHeight / 2);
    }
  }

  // ================= markdown tab =================
  function renderMdContent(tab) {
    if (tab.kind === 'html') { renderHtmlPreview(tab); return; }
    viewerEl.classList.remove('html-mode');
    // HTML preview puts #content in flex layout; clear it when back to Markdown
    contentEl.classList.remove('html-mode');
    if (!tab.text.trim()) {
      state.headings = [];
      contentEl.innerHTML = '<div class="empty-hint">' + escapeHtml(tr('空 Markdown 文档 · 右键进入编辑（F2 就地编辑 / F3 分屏编辑）')) + '</div>';
      contentEl.classList.toggle('editing', tab.mode === 'inplace');
      buildOutline();
      updateStatusBar();
      return;
    }
    var res = MD.render(tab.text);
    state.headings = res.headings;
    contentEl.innerHTML = res.html;
    contentEl.classList.toggle('editing', tab.mode === 'inplace');
    buildOutline();
    resolveLocalImages(contentEl, tab);
    updateStatusBar();
  }

  function resolveLocalImages(root, tab) {
    var imgs = root.querySelectorAll('img[data-local-src]');
    for (var i = 0; i < imgs.length; i++) {
      (function (img) {
        var src = img.getAttribute('data-local-src');
        img.removeAttribute('data-local-src');
        if (!src) return;
        var srcPath = src;
        try { srcPath = decodeURIComponent(src); } catch (e) {}
        var key = (tab.path || '') + '|' + srcPath;
        if (state.imageCache[key]) { img.src = state.imageCache[key]; return; }
        request('readImage', { path: srcPath, basePath: tab.path || '' }, function (res) {
          if (res.dataUrl) {
            state.imageCache[key] = res.dataUrl;
            var keys = Object.keys(state.imageCache);
            if (keys.length > 32) delete state.imageCache[keys[0]];
            img.src = res.dataUrl;
          } else {
            img.classList.add('img-broken');
            if (res.error === 'too_large') img.title = tr('图片超过 32 MB，未加载');
          }
        });
      })(imgs[i]);
    }
  }

  // ================= html preview tab =================
  var HTML_PREVIEW_ORIGIN = 'http://rnp.localhost';

  function htmlDirOf(path) {
    var d = String(path || '').replace(/[\\/][^\\/]*$/, '');
    // A file at a drive root (D:\page.html) yields "D:" which is drive-relative; make it absolute.
    if (/^[A-Za-z]:$/.test(d)) d += '\\';
    return d;
  }

  function htmlBaseUrl(path) {
    // Encode each path segment so '#', '?', '%' etc. in file/folder names stay part of
    // the path instead of turning into a URL fragment/query or a stray escape.
    var encoded = String(path || '').replace(/\\/g, '/').split('/').map(function (seg, i) {
      if (i === 0 && /^[A-Za-z]:$/.test(seg)) return seg;
      return encodeURIComponent(seg);
    }).join('/');
    return HTML_PREVIEW_ORIGIN + '/p/' + encoded;
  }

  // tab.text is already decoded to a JS string; the preview iframe receives it as UTF-8
  // via srcdoc, so a legacy <meta charset="gbk"> left in the source would mis-decode it.
  function normalizeHtmlPreviewCharset(html) {
    return String(html == null ? '' : html).replace(/<meta\b[^>]*>/gi, function (tag) {
      if (/\bcharset\s*=/i.test(tag)) return '<meta charset="utf-8">';
      if (/\bhttp-equiv\s*=\s*["']?content-type/i.test(tag)) {
        return '<meta http-equiv="Content-Type" content="text/html; charset=utf-8">';
      }
      return tag;
    });
  }

  function injectBaseTag(html, baseUrl) {
    var clean = normalizeHtmlPreviewCharset(html);
    var tag = '<meta charset="utf-8"><base href="' + escapeHtml(baseUrl) + '">';
    var m = /<head\b[^>]*>/i.exec(clean);
    if (m) return clean.slice(0, m.index + m[0].length) + tag + clean.slice(m.index + m[0].length);
    var m2 = /<html\b[^>]*>/i.exec(clean);
    if (m2) return clean.slice(0, m2.index + m2[0].length) + tag + clean.slice(m2.index + m2[0].length);
    return tag + clean;
  }

  function extractHtmlHeadings(text) {
    var out = [], re = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, m, n = 0;
    while ((m = re.exec(text)) && out.length < 300) {
      var txt = m[2].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
      if (txt) out.push({ level: parseInt(m[1], 10), text: txt, id: 'html-h-' + (n++) });
    }
    return out;
  }

  function renderHtmlPreview(tab) {
    var dir = htmlDirOf(tab.path);
    if (dir) host({ cmd: 'htmlRoot', dir: dir });
    state.headings = extractHtmlHeadings(tab.text);
    if (!tab.text.trim()) {
      viewerEl.classList.remove('html-mode');
      contentEl.classList.remove('html-mode', 'editing');
      contentEl.innerHTML = '<div class="empty-hint">' + escapeHtml(tr('HTML 文档为空')) + '</div>';
      buildOutline();
      updateStatusBar();
      return;
    }
    if (tab.mode === 'inplace') {
      viewerEl.classList.remove('html-mode');
      contentEl.classList.remove('html-mode');
      contentEl.classList.add('editing');
      contentEl.innerHTML = '';
      var srcWrap = document.createElement('div');
      srcWrap.className = 'html-source-wrap';
      var srcLayer = document.createElement('pre');
      srcLayer.className = 'hl-layer';
      srcLayer.setAttribute('aria-hidden', 'true');
      var ta = document.createElement('textarea');
      ta.className = 'html-source-editor';
      ta.spellcheck = false;
      ta.value = tab.text;
      ta.style.fontFamily = fontStack(state.settings.fontFamily);
      ta.style.fontSize = Math.max(8, state.settings.fontSize * (tab.zoom || 1)) + 'px';
      var srcRaf = 0;
      var paintSrc = function () { paintHl(ta, srcLayer, 'html'); };
      var scheduleSrc = function () {
        if (srcRaf) return;
        srcRaf = requestAnimationFrame(function () { srcRaf = 0; paintSrc(); });
      };
      ta.addEventListener('beforeinput', function () { hlEditStart = ta.selectionStart; });
      ta.addEventListener('input', function () {
        tab.text = ta.value;
        if (HL) HL.invalidateFrom(Math.min(hlEditStart, ta.selectionStart));
        recomputeDirty(tab);
        updateActiveTabDirty();
        updateStatusBar();
        updateTitleSoon();
        scheduleSrc();
        scheduleAutoSave(tab);
        scheduleSessionSave();
        clearTimeout(previewTimer);
        previewTimer = setTimeout(function () {
          var t = activeTab();
          if (t && t.kind === 'html') { state.headings = extractHtmlHeadings(t.text); buildOutline(); }
        }, 150);
      });
      ta.addEventListener('scroll', function () {
        syncHlScroll(ta, srcLayer);
        if (ta.value.length > HL_FULL_MAX) scheduleSrc();
      });
      ta.addEventListener('compositionstart', function () { ta.classList.add('composing'); srcLayer.style.visibility = 'hidden'; });
      ta.addEventListener('compositionend', function () { ta.classList.remove('composing'); scheduleSrc(); });
      srcWrap.appendChild(srcLayer);
      srcWrap.appendChild(ta);
      contentEl.appendChild(srcWrap);
      if (HL) HL.resetCache();
      paintSrc();
      buildOutline();
      updateStatusBar();
      return;
    }
    viewerEl.classList.add('html-mode');
    contentEl.classList.add('html-mode');
    contentEl.classList.remove('editing');
    contentEl.innerHTML = '';
    var frame = document.createElement('iframe');
    frame.className = 'html-preview-frame';
    frame.setAttribute('sandbox', state.settings.htmlPreviewScripts ? 'allow-scripts' : '');
    frame.setAttribute('title', tab.name || 'html preview');
    frame.setAttribute('srcdoc', tab.path ? injectBaseTag(tab.text, htmlBaseUrl(tab.path)) : normalizeHtmlPreviewCharset(tab.text));
    contentEl.appendChild(frame);
    buildOutline();
    updateStatusBar();
  }

  function buildOutline() {
    outlineEl.innerHTML = '';
    if (!state.headings.length) {
      var empty = document.createElement('div');
      empty.className = 'toc-empty';
      empty.textContent = activeTab() && activeTab().text.trim() ? tr('本文档没有大纲') : tr('暂无内容');
      outlineEl.appendChild(empty);
      return;
    }
    state.headings.forEach(function (h) {
      var item = document.createElement('div');
      item.className = 'toc-item';
      item.dataset.id = h.id;
      item.style.paddingLeft = (12 + (h.level - 1) * 14) + 'px';
      item.textContent = h.text;
      item.title = h.text;
      item.addEventListener('click', function () { scrollToHeading(h.id); });
      outlineEl.appendChild(item);
    });
  }

  function setActiveOutline(id) {
    var items = outlineEl.querySelectorAll('.toc-item');
    for (var i = 0; i < items.length; i++) items[i].classList.toggle('active', items[i].dataset.id === id);
  }

  function scrollToHeading(id) {
    var el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setActiveOutline(id);
  }

  function updateActiveHeading() {
    if (!state.headings.length) return;
    var top = viewerEl.scrollTop + 70;
    var activeId = state.headings[0].id;
    for (var i = 0; i < state.headings.length; i++) {
      var el = document.getElementById(state.headings[i].id);
      if (el && el.offsetTop <= top) activeId = state.headings[i].id;
    }
    setActiveOutline(activeId);
  }

  viewerEl.addEventListener('scroll', function () {
    var tab = activeTab();
    if (tab && tab.kind === 'md' && tab.mode === 'split') {
      if (scrollSyncLock === 'editor') return;
      scrollSyncLock = 'preview';
      var vmax = viewerEl.scrollHeight - viewerEl.clientHeight;
      var ratio = vmax > 0 ? viewerEl.scrollTop / vmax : 0;
      var emax = sourceEditorEl.scrollHeight - sourceEditorEl.clientHeight;
      sourceEditorEl.scrollTop = ratio * Math.max(0, emax);
      setTimeout(function () { if (scrollSyncLock === 'preview') scrollSyncLock = null; }, 90);
      return;
    }
    if (!activeHeadingRaf) {
      activeHeadingRaf = requestAnimationFrame(function () {
        activeHeadingRaf = 0;
        updateActiveHeading();
      });
    }
  });

  sourceEditorEl.addEventListener('scroll', function () {
    var tab = activeTab();
    if (!tab || tab.kind !== 'md' || tab.mode !== 'split' || scrollSyncLock === 'preview') return;
    scrollSyncLock = 'editor';
    var emax = sourceEditorEl.scrollHeight - sourceEditorEl.clientHeight;
    var ratio = emax > 0 ? sourceEditorEl.scrollTop / emax : 0;
    var vmax = viewerEl.scrollHeight - viewerEl.clientHeight;
    viewerEl.scrollTop = ratio * Math.max(0, vmax);
    setTimeout(function () { if (scrollSyncLock === 'editor') scrollSyncLock = null; }, 90);
  });
  sourceEditorEl.addEventListener('scroll', function () {
    if (hlSourceLayer) syncHlScroll(sourceEditorEl, hlSourceLayer);
    if (sourceEditorEl.classList.contains('hl-on') && sourceEditorEl.value.length > HL_FULL_MAX) scheduleSourceHl();
  });

  function setMdMode(mode) {
    var tab = activeTab();
    if (!tab || !isRichKind(tab.kind)) return;
    if (state.editingBlock) {
      if (mode === 'viewer') { state.editingBlock = null; }
      else { commitBlockEdit(); tab = activeTab(); }
    }
    if (state.editingBlock) state.editingBlock = null;
    tab.mode = mode;
    applyTabToUi();
    if (mode === 'inplace') showToast(tab.kind === 'html' ? tr('已进入源码编辑模式：直接修改 HTML 源码，Esc / F2 退出') : tr('已进入就地编辑模式：点击内容块编辑，Esc / F2 退出'));
    else if (mode === 'split') { sourceEditorEl.focus(); showToast(tr('已进入分屏编辑模式：左侧源码、右侧实时预览，Esc / F3 退出')); }
    scheduleSessionSave();
  }

  function toggleMdSplit() {
    var tab = activeTab();
    if (!tab || !isRichKind(tab.kind)) return;
    setMdMode(tab.mode === 'split' ? 'viewer' : 'split');
  }

  // --- F2 in-place block editing ---
  function autoSizeTextarea(ta) {
    ta.style.height = 'auto';
    ta.style.height = Math.max(44, ta.scrollHeight + 2) + 'px';
  }

  function openBlockEditor(blockEl) {
    var tab = activeTab();
    if (!tab || tab.kind !== 'md') return;
    var s = parseInt(blockEl.getAttribute('data-s'), 10);
    var e = parseInt(blockEl.getAttribute('data-e'), 10);
    if (isNaN(s) || isNaN(e)) return;
    var lines = tab.text.split('\n');
    var blockSource = lines.slice(s, e).join('\n');
    var ta = document.createElement('textarea');
    ta.className = 'block-editor';
    ta.spellcheck = false;
    ta.value = blockSource;
    blockEl.style.display = 'none';
    blockEl.parentNode.insertBefore(ta, blockEl);
    state.editingBlock = { s: s, e: e, textarea: ta, blockEl: blockEl, tabId: tab.id };
    autoSizeTextarea(ta);
    ta.addEventListener('input', function () { autoSizeTextarea(ta); });
    ta.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelBlockEdit(); }
      else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); ev.stopPropagation(); commitBlockEdit(); }
    });
    ta.addEventListener('blur', function () {
      if (state.editingBlock && state.editingBlock.textarea === ta) commitBlockEdit();
    });
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  function cancelBlockEdit() {
    if (!state.editingBlock) return;
    state.editingBlock = null;
    var tab = activeTab();
    if (tab && tab.kind === 'md') renderMdContent(tab);
  }

  function commitBlockEdit() {
    var eb = state.editingBlock;
    if (!eb) return null;
    state.editingBlock = null;
    var tab = activeTab();
    if (!tab || tab.kind !== 'md' || tab.id !== eb.tabId) return null;
    var newSrc = eb.textarea.value.replace(/\r\n?/g, '\n');
    var lines = tab.text.split('\n');
    var oldCount = eb.e - eb.s;
    var newLines = newSrc.split('\n');
    var delta = newLines.length - oldCount;
    var args = [eb.s, oldCount].concat(newLines);
    lines.splice.apply(lines, args);
    var updated = lines.join('\n');
    var changed = updated !== tab.text;
    tab.text = updated;
    if (changed) {
      recomputeDirty(tab);
      scheduleAutoSave(tab);
      scheduleSessionSave();
    }
    renderMdContent(tab);
    renderTabs();
    updateStatusBar();
    updateTitleSoon();
    return { s: eb.s, e: eb.e, delta: delta };
  }

  contentEl.addEventListener('mousedown', function (ev) {
    var tab = activeTab();
    if (!tab || tab.kind !== 'md' || tab.mode !== 'inplace' || ev.button !== 0) return;
    var target = ev.target;
    var eb = state.editingBlock;
    if (eb) {
      if (eb.textarea === target || eb.textarea.contains(target)) return;
      var clicked = target.closest ? target.closest('.md-block') : null;
      var clickedS = clicked ? parseInt(clicked.getAttribute('data-s'), 10) : NaN;
      ev.preventDefault();
      var info = commitBlockEdit();
      if (clicked && info && !isNaN(clickedS)) {
        var newS = clickedS;
        if (clickedS >= info.e) newS = clickedS + info.delta;
        var next = contentEl.querySelector('.md-block[data-s="' + newS + '"]');
        if (next) openBlockEditor(next);
      }
      return;
    }
    var blk = target.closest ? target.closest('.md-block') : null;
    if (blk) { ev.preventDefault(); openBlockEditor(blk); }
  });

  contentEl.addEventListener('click', function (ev) {
    var tab = activeTab();
    if (!tab || tab.kind !== 'md' || tab.mode === 'inplace') return;
    var a = ev.target.closest ? ev.target.closest('a[data-href]') : null;
    if (!a) return;
    ev.preventDefault();
    var href = a.getAttribute('data-href');
    if (!href) return;
    if (href.charAt(0) === '#') { scrollToHeading(MD.slugify(decodeURIComponent(href.slice(1)))); return; }
    if (/^(https?:|mailto:)/i.test(href)) { host({ cmd: 'openExternal', url: href }); return; }
    var clean = href.split('#')[0];
    if (/\.(md|markdown|mdown|mkd|mdwn)$/i.test(clean)) { openRelative(clean); }
    else {
      try { clean = decodeURIComponent(clean); } catch (e) {}
      host({ cmd: 'openLocalPath', path: clean, basePath: tab.path || '' });
    }
  });

  function openRelative(rel) {
    var tab = activeTab();
    if (!tab || !tab.path) { showToast(tr('无法解析相对链接')); return; }
    var cleanRel = rel;
    try { cleanRel = decodeURIComponent(rel); } catch (e) {}
    var base = tab.path.replace(/[\\/][^\\/]*$/, '');
    var unc = /^\\\\/.test(base);
    var rootDepth = unc ? 2 : 1; // keep "server\share" for UNC and "C:" for drive paths
    var rest = unc ? base.replace(/^\\\\/, '') : base;
    var parts = (rest + '\\' + cleanRel.replace(/\//g, '\\')).split('\\');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p === '.' || p === '') continue;
      if (p === '..') { if (out.length > rootDepth) out.pop(); continue; }
      out.push(p);
    }
    if (!out.length) return;
    openPaths([(unc ? '\\\\' : '') + out.join('\\')]);
  }

  // --- source editor (F3 split) ---
  sourceEditorEl.addEventListener('input', function () {
    var tab = activeTab();
    if (!tab || !isRichKind(tab.kind) || tab.mode !== 'split') return;
    tab.text = sourceEditorEl.value;
    if (HL) HL.invalidateFrom(Math.min(hlEditStart, sourceEditorEl.selectionStart));
    scheduleSourceHl();
    recomputeDirty(tab);
    updateActiveTabDirty();
    updateStatusBar();
    updateTitleSoon();
    clearTimeout(previewTimer);
    previewTimer = setTimeout(function () {
      var t = activeTab();
      if (t && isRichKind(t.kind) && t.mode === 'split') {
        var vmax = viewerEl.scrollHeight - viewerEl.clientHeight;
        var ratio = vmax > 0 ? viewerEl.scrollTop / vmax : 0;
        renderMdContent(t);
        var newMax = viewerEl.scrollHeight - viewerEl.clientHeight;
        viewerEl.scrollTop = ratio * Math.max(0, newMax);
      }
    }, 120);
    scheduleAutoSave(tab);
    scheduleSessionSave();
  });

  sourceEditorEl.addEventListener('keydown', function (ev) {
    if (ev.key === 'Tab' && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
      ev.preventDefault();
      insertIntoTextarea(sourceEditorEl, tabInsertString());
      return;
    }
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.ctrlKey && !ev.altKey && state.settings.mdAutoContinueLists) {
      var v = sourceEditorEl.value, pos = sourceEditorEl.selectionStart;
      if (pos !== sourceEditorEl.selectionEnd) return;
      var lineStart = v.lastIndexOf('\n', pos - 1) + 1;
      var line = v.slice(lineStart, pos);
      var m = /^(\s*)([-*+]|\d{1,9}[.)])\s+(\[[ xX]\]\s+)?(.*)$/.exec(line);
      if (!m) return;
      if (!m[4].trim()) {
        ev.preventDefault();
        replaceRange(sourceEditorEl, lineStart, pos, '');
        return;
      }
      ev.preventDefault();
      var indent = m[1], marker = m[2], task = m[3] || '';
      var nextMarker = /\d/.test(marker) ? (parseInt(marker, 10) + 1) + marker.slice(-1) : marker;
      var ins = '\n' + indent + nextMarker + ' ' + (task ? '[ ] ' : '');
      replaceRange(sourceEditorEl, pos, pos, ins);
    }
  });

  // --- markdown toolbar ---
  var MD_TOOLBAR_DEFS = [
    { label: 'B', title: '粗体', fn: function () { mdWrap('**', '**', tr('粗体文本')); } },
    { label: 'I', title: '斜体', fn: function () { mdWrap('*', '*', tr('斜体文本')); } },
    { label: 'S', title: '删除线', fn: function () { mdWrap('~~', '~~', tr('删除线文本')); } },
    { label: 'H1', title: '一级标题', fn: function () { mdLinePrefix('# '); } },
    { label: 'H2', title: '二级标题', fn: function () { mdLinePrefix('## '); } },
    { label: 'H3', title: '三级标题', fn: function () { mdLinePrefix('### '); } },
    { label: '❝', title: '引用', fn: function () { mdLinePrefix('> '); } },
    { label: '</>', title: '行内代码', fn: function () { mdWrap('`', '`', tr('代码')); } },
    { label: '▤', title: '代码块', fn: function () { mdInsertBlock('```\n', '\n```', tr('代码')); } },
    { label: '•', title: '无序列表', fn: function () { mdLinePrefix('- '); } },
    { label: '☑', title: '任务列表', fn: function () { mdLinePrefix('- [ ] '); } },
    { label: '🔗', title: '链接', fn: function () { mdWrap('[', '](url)', tr('链接文本')); } },
    { label: '🖼', title: '图片', fn: function () { mdWrap('![', '](path)', tr('图片描述')); } },
    { label: '▦', title: '表格', fn: function () { mdInsertBlock('', '', tr('表格模板')); } }
  ];

  function buildMdToolbar() {
    mdToolbarEl.innerHTML = '';
    MD_TOOLBAR_DEFS.forEach(function (def) {
      var b = document.createElement('button');
      b.className = 'md-tb-btn';
      b.title = tr(def.title);
      b.textContent = def.label;
      b.addEventListener('mousedown', function (e) { e.preventDefault(); });
      b.addEventListener('click', function () { def.fn(); });
      mdToolbarEl.appendChild(b);
    });
  }

  function mdWrap(before, after, placeholder) {
    var ta = sourceEditorEl;
    var s = ta.selectionStart, e = ta.selectionEnd, sel = ta.value.slice(s, e);
    var inner = sel || placeholder;
    replaceRange(ta, s, e, before + inner + after, s + before.length, s + before.length + inner.length);
  }

  function mdInsertBlock(before, after, placeholder) {
    var ta = sourceEditorEl;
    var s = ta.selectionStart, e = ta.selectionEnd, sel = ta.value.slice(s, e);
    var inner = sel || placeholder;
    replaceRange(ta, s, e, before + inner + after, s + before.length, s + before.length + inner.length);
  }

  function mdLinePrefix(prefix) {
    var ta = sourceEditorEl;
    var v = ta.value, s = ta.selectionStart;
    var lineStart = v.lastIndexOf('\n', s - 1) + 1;
    replaceRange(ta, lineStart, lineStart, prefix, s + prefix.length, s + prefix.length);
  }

  // ================= find / replace =================
  function getFindTextarea() {
    var tab = activeTab();
    if (!tab) return null;
    if (isTextLike(tab.kind) && !tab.big && !tab.bigText) return textEditor;
    if (isRichKind(tab.kind) && tab.mode === 'split') return sourceEditorEl;
    return null;
  }

  function viewerFindActive() {
    var tab = activeTab();
    return !!(tab && tab.kind === 'md' && tab.mode === 'viewer');
  }

  function hexFindActive() {
    var tab = activeTab();
    return !!(tab && tab.big && tab.hex);
  }

  function openFindBar(replace) {
    var ta = getFindTextarea();
    var hexMode = !ta && hexFindActive();
    var bigTextMode = !ta && !hexMode && bigTextFindActive();
    var viewerMode = !ta && !hexMode && !bigTextMode && viewerFindActive();
    if (!ta && !viewerMode && !hexMode && !bigTextMode) { showToast(tr('当前视图不支持查找')); return; }
    if (bigTextMode && replace) { showToast(tr('大文本预览为只读，不支持替换'), 'err'); return; }
    if (viewerMode && replace) { showToast(tr('阅读视图不支持替换（按 F2 就地编辑或 F3 分屏）')); return; }
    findState.open = true;
    findState.replace = !!replace && (!!ta || hexMode);
    findBarEl.classList.remove('hidden');
    replaceRowEl.classList.toggle('hidden', !findState.replace);
    var toggle = $('findToggleReplace');
    if (toggle) toggle.classList.toggle('hidden', !ta && !hexMode);
    optRegex.disabled = !ta;
    if (!ta) optRegex.checked = false;
    if (ta) {
      var sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
      if (sel && sel.indexOf('\n') < 0) findInput.value = sel;
    }
    findInput.focus();
    findInput.select();
    if (findInput.value) findNext(1);
  }

  // Text-node map for the rendered Markdown viewer, so find can search and select only
  // inside #viewer (never the toolbar or find bar) with the same regex rules as the editor.
  function viewerTextMap(viewer) {
    var nodes = [];
    var walker = document.createTreeWalker(viewer, NodeFilter.SHOW_TEXT);
    var n, total = 0;
    while ((n = walker.nextNode())) {
      var v = n.nodeValue || '';
      if (!v) continue;
      nodes.push({ node: n, start: total, end: total + v.length });
      total += v.length;
    }
    return { nodes: nodes, text: nodes.map(function (x) { return x.node.nodeValue; }).join('') };
  }

  function viewerPointOffset(viewer, map, container, offset) {
    if (container.nodeType === 3) {
      for (var i = 0; i < map.nodes.length; i++) {
        if (map.nodes[i].node === container) return map.nodes[i].start + offset;
      }
      return -1;
    }
    try {
      var pre = document.createRange();
      pre.selectNodeContents(viewer);
      pre.setEnd(container, offset);
      return pre.toString().length;
    } catch (e) { return -1; }
  }

  function viewerSelectionOffsets(viewer, map) {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    var r = sel.getRangeAt(0);
    if (!viewer.contains(r.startContainer) || !viewer.contains(r.endContainer)) return null;
    var start = viewerPointOffset(viewer, map, r.startContainer, r.startOffset);
    var end = viewerPointOffset(viewer, map, r.endContainer, r.endOffset);
    if (start < 0 || end < 0) return null;
    return { start: start, end: end };
  }

  function viewerSelectRange(viewer, map, start, end) {
    var nodes = map.nodes;
    if (!nodes.length) return;
    function point(off, forEnd) {
      var i, e;
      if (forEnd) {
        for (i = 0; i < nodes.length; i++) {
          e = nodes[i];
          if (off <= e.end) return { node: e.node, offset: Math.max(0, Math.min(e.node.nodeValue.length, off - e.start)) };
        }
        e = nodes[nodes.length - 1];
        return { node: e.node, offset: e.node.nodeValue.length };
      }
      for (i = 0; i < nodes.length; i++) {
        e = nodes[i];
        if (off < e.end) return { node: e.node, offset: Math.max(0, Math.min(e.node.nodeValue.length, off - e.start)) };
      }
      e = nodes[nodes.length - 1];
      return { node: e.node, offset: e.node.nodeValue.length };
    }
    var a = point(start, false), b = point(end, true);
    if (!a || !b) return;
    try {
      var r = document.createRange();
      r.setStart(a.node, a.offset);
      r.setEnd(b.node, b.offset);
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      var rect = r.getBoundingClientRect();
      var vr = viewer.getBoundingClientRect();
      if (rect.height > 0 || rect.top !== 0 || rect.bottom !== 0) {
        if (rect.top < vr.top + 8) viewer.scrollTop -= (vr.top + 8 - rect.top);
        else if (rect.bottom > vr.bottom - 8) viewer.scrollTop += (rect.bottom - vr.bottom + 8);
      }
    } catch (e) {}
  }

  function viewerFind(dir) {
    var q = findInput.value;
    if (!q) { findCountEl.textContent = ''; return; }
    if (optRegex.checked) { showToast(tr('阅读视图不支持正则查找，请按 F2/F3 进入编辑'), 'err'); return; }
    var viewer = $('viewer');
    if (!viewer) return;
    var map = viewerTextMap(viewer);
    var matches = collectMatchesInText(map.text, q, { matchCase: optMatchCase.checked, wholeWord: optWholeWord.checked, regex: false });
    if (matches.error) { findCountEl.textContent = matches.error; showToast(matches.error, 'err'); return; }
    if (!matches.length) { findCountEl.textContent = tr('未找到'); return; }
    var cur = viewerSelectionOffsets(viewer, map);
    var idx = -1, i;
    if (dir >= 0) {
      if (cur && cur.end >= 0) {
        for (i = 0; i < matches.length; i++) if (matches[i].start >= cur.end) { idx = i; break; }
      }
      if (idx < 0) idx = 0;
    } else {
      if (cur && cur.start >= 0) {
        for (i = matches.length - 1; i >= 0; i--) if (matches[i].end <= cur.start) { idx = i; break; }
      }
      if (idx < 0) idx = matches.length - 1;
    }
    viewerSelectRange(viewer, map, matches[idx].start, matches[idx].end);
    findCountEl.textContent = formatFindCount(idx, matches.length, matches.truncated);
  }

  // Search in the paged hex viewer: Rust scans the file's hex text and returns matches as
  // [line, col, len]; F3 / Shift+F3 cycle through them and scroll the line into view.
  var hexFindSeq = 0;
  function hexFind(dir) {
    var tab = activeTab();
    var h = tab && tab.hex;
    if (!h) return;
    if (optRegex.checked) { showToast(tr('二进制视图不支持正则查找'), 'err'); return; }
    var q = findInput.value;
    if (!q) {
      findCountEl.textContent = '';
      h.matches = null; h.matchMap = null; h.matchIdx = -1; h.findKey = ''; h.findAfter = null; h.findCapped = false;
      updateHexRowStates(tab);
      return;
    }
    // A new query starts from the first match; F3/Enter on the same query keeps cycling
    // through the cached matches without re-scanning the file.
    var fkey = q + '\u0000' + (optMatchCase.checked ? '1' : '0') + (optWholeWord.checked ? '1' : '0');
    if (h.matches && h.findKey === fkey && !h.findAfter) {
      if (!h.matches.length) { h.matchIdx = -1; findCountEl.textContent = tr('未找到'); updateHexRowStates(tab); return; }
      var cur0 = h.matchIdx;
      var curM0 = cur0 >= 0 && h.matches[cur0] ? h.matches[cur0] : null;
      var idx0 = -1, a0, b0;
      if (dir >= 0) {
        for (a0 = 0; a0 < h.matches.length; a0++) {
          var ma0 = h.matches[a0];
          if (!curM0 || ma0[0] > curM0[0] || (ma0[0] === curM0[0] && ma0[1] > curM0[1])) { idx0 = a0; break; }
        }
        if (idx0 < 0) idx0 = 0;
      } else {
        for (b0 = h.matches.length - 1; b0 >= 0; b0--) {
          var mb0 = h.matches[b0];
          if (!curM0 || mb0[0] < curM0[0] || (mb0[0] === curM0[0] && mb0[1] < curM0[1])) { idx0 = b0; break; }
        }
        if (idx0 < 0) idx0 = h.matches.length - 1;
      }
      h.matchIdx = idx0;
      findCountEl.textContent = formatFindCount(idx0, h.matches.length, h.findCapped);
      hexScrollToLine(tab, h.matches[idx0][0], true);
      return;
    }
    if (h.findKey !== fkey) { h.matchIdx = -1; }
    var seq = ++hexFindSeq;
    request('findHex', {
      path: tab.path, query: q,
      matchCase: optMatchCase.checked, wholeWord: optWholeWord.checked
    }, function (res) {
      if (seq !== hexFindSeq || tab.id !== state.activeId) return;
      if (res.type !== 'hexMatches') {
        if (res.type === 'hexError') showToast(res.error || tr('未找到'), 'err');
        return;
      }
      h.findKey = fkey;
      h.matches = hexAdjustMatches(h, res.matches || [], q, optMatchCase.checked, optWholeWord.checked);
      h.findCapped = !!res.capped || !!h.matches.capped;
      h.matchMap = Object.create(null);
      for (var i = 0; i < h.matches.length; i++) {
        var ln = h.matches[i][0];
        h.matchMap[ln] = (h.matchMap[ln] || 0) + 1;
      }
      if (!h.matches.length) {
        h.matchIdx = -1;
        h.findAfter = null;
        findCountEl.textContent = tr('未找到');
        updateHexRowStates(tab);
        return;
      }
      var cur = h.matchIdx;
      var curM = cur >= 0 && h.matches[cur] ? h.matches[cur] : null;
      var idx = -1;
      if (h.findAfter) {
        // After a replacement: continue with the first match past the replaced position.
        var fa = h.findAfter;
        h.findAfter = null;
        for (var q2 = 0; q2 < h.matches.length; q2++) {
          var mq = h.matches[q2];
          if (mq[0] > fa.line || (mq[0] === fa.line && mq[1] > fa.col)) { idx = q2; break; }
        }
        if (idx < 0) idx = 0;
      } else if (dir >= 0) {
        for (var a = 0; a < h.matches.length; a++) {
          var m = h.matches[a];
          if (!curM || m[0] > curM[0] || (m[0] === curM[0] && m[1] > curM[1])) { idx = a; break; }
        }
        if (idx < 0) idx = 0;
      } else {
        for (var b = h.matches.length - 1; b >= 0; b--) {
          var m2 = h.matches[b];
          if (!curM || m2[0] < curM[0] || (m2[0] === curM[0] && m2[1] < curM[1])) { idx = b; break; }
        }
        if (idx < 0) idx = h.matches.length - 1;
      }
      h.matchIdx = idx;
      findCountEl.textContent = formatFindCount(idx, h.matches.length, h.findCapped);
      hexScrollToLine(tab, h.matches[idx][0], true);
    });
  }

  function closeFindBar(silent) {
    findState.open = false;
    findBarEl.classList.add('hidden');
    findCountEl.textContent = '';
    if (!silent) {
      var ta = getFindTextarea();
      if (ta) ta.focus();
      else if (hexFindActive()) hexScroll.focus();
      else if (bigTextFindActive()) bigTextScroll.focus();
    }
  }

  function buildFindRegex(query, opts) {
    var flags = 'g' + (opts.matchCase ? '' : 'i');
    var pattern = opts.regex ? query : escapeRegExp(query);
    if (opts.wholeWord) pattern = '\\b(?:' + pattern + ')\\b';
    return new RegExp(pattern, flags);
  }

  function formatFindCount(idx, total, capped) {
    return (idx + 1) + '/' + total + (capped ? '+' : '');
  }

  // Shared literal/regex matcher used by the editor and the rendered Markdown viewer.
  function collectMatchesInText(text, query, opts) {
    if (!query) return [];
    var re;
    try { re = buildFindRegex(query, opts); } catch (e) { return { error: tr('无效的正则表达式！') }; }
    var out = [];
    var truncated = false;
    var m;
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) { re.lastIndex++; continue; }
      out.push({ start: m.index, end: m.index + m[0].length, text: m[0] });
      if (out.length >= FIND_MAX_MATCHES) { truncated = true; break; }
    }
    out.truncated = truncated;
    return out;
  }

  function collectMatches(ta) {
    var query = findInput.value;
    if (!query) return [];
    var opts = { matchCase: optMatchCase.checked, wholeWord: optWholeWord.checked, regex: optRegex.checked };
    return collectMatchesInText(ta.value, query, opts);
  }

  function selectMatch(ta, m) {
    ta.focus();
    ta.setSelectionRange(m.start, m.end);
    scrollTextareaToPos(ta, m.start);
    if (ta === textEditor) { updateCurrentLine(); updateStatusBar(); }
  }

  function findNext(dir) {
    var ta = getFindTextarea();
    if (!ta) { if (viewerFindActive()) viewerFind(dir); else if (hexFindActive()) hexFind(dir); else if (bigTextFindActive()) bigTextFind(dir); return; }
    if (!findInput.value) { findCountEl.textContent = ''; return; }
    var matches = collectMatches(ta);
    if (matches.error) { findCountEl.textContent = matches.error; showToast(matches.error, 'err'); return; }
    if (!matches.length) { findCountEl.textContent = tr('未找到'); return; }
    var start = ta.selectionStart, end = ta.selectionEnd;
    var idx = -1;
    if (dir >= 0) {
      for (var i = 0; i < matches.length; i++) { if (matches[i].start >= end) { idx = i; break; } }
      if (idx < 0) idx = 0;
    } else {
      for (var j = matches.length - 1; j >= 0; j--) { if (matches[j].end <= start) { idx = j; break; } }
      if (idx < 0) idx = matches.length - 1;
    }
    selectMatch(ta, matches[idx]);
    findCountEl.textContent = formatFindCount(idx, matches.length, matches.truncated);
  }

  function computeReplacement(matchedText) {
    var repl = replaceInput.value;
    if (!optRegex.checked) return repl;
    try {
      var re = new RegExp('^(?:' + findInput.value + ')$', optMatchCase.checked ? '' : 'i');
      return matchedText.replace(re, repl);
    } catch (e) { return repl; }
  }

  function replaceOne() {
    var ta = getFindTextarea();
    if (!ta) {
      if (hexFindActive()) hexReplaceOne();
      else if (bigTextFindActive()) showToast(tr('大文本预览为只读，不支持替换'), 'err');
      return;
    }
    var matches = collectMatches(ta);
    if (matches.error) { findCountEl.textContent = matches.error; showToast(matches.error, 'err'); return; }
    if (!matches.length) { findCountEl.textContent = tr('未找到'); return; }
    var start = ta.selectionStart, end = ta.selectionEnd;
    var cur = null;
    for (var i = 0; i < matches.length; i++) {
      if (matches[i].start === start && matches[i].end === end) { cur = matches[i]; break; }
    }
    if (!cur) { findNext(1); return; }
    var replacement = computeReplacement(cur.text);
    ta.focus();
    ta.setSelectionRange(cur.start, cur.end);
    insertIntoTextarea(ta, replacement);
    findNext(1);
  }

  function replaceAll() {
    var ta = getFindTextarea();
    if (!ta) {
      if (hexFindActive()) hexReplaceAll();
      else if (bigTextFindActive()) showToast(tr('大文本预览为只读，不支持替换'), 'err');
      return;
    }
    var matches = collectMatches(ta);
    if (matches.error) { findCountEl.textContent = matches.error; showToast(matches.error, 'err'); return; }
    if (!matches.length) { findCountEl.textContent = tr('未找到'); return; }
    if (matches.truncated) {
      var msg = tr('匹配项超过 50000 个，请缩小查找范围后再全部替换');
      findCountEl.textContent = msg;
      showToast(msg, 'err');
      return;
    }
    var text = ta.value, out = '', last = 0;
    for (var i = 0; i < matches.length; i++) {
      var m = matches[i];
      out += text.slice(last, m.start) + computeReplacement(m.text);
      last = m.end;
    }
    out += text.slice(last);
    ta.value = out;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    findCountEl.textContent = trf('已替换 {0} 处', matches.length);
  }

  findInput.addEventListener('input', function () { if (findInput.value) findNext(1); else findCountEl.textContent = ''; });
  findInput.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); findNext(ev.shiftKey ? -1 : 1); }
    else if (ev.key === 'Tab' && !ev.shiftKey && !replaceRowEl.classList.contains('hidden')) { ev.preventDefault(); replaceInput.focus(); replaceInput.select(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); closeFindBar(); }
  });
  replaceInput.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); if (ev.ctrlKey || ev.altKey) replaceAll(); else replaceOne(); }
    else if (ev.key === 'Tab' && ev.shiftKey) { ev.preventDefault(); findInput.focus(); findInput.select(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); closeFindBar(); }
  });
  $('findNext').addEventListener('click', function () { findNext(1); });
  $('findPrev').addEventListener('click', function () { findNext(-1); });
  $('findClose').addEventListener('click', function () { closeFindBar(); });
  $('findToggleReplace').addEventListener('click', function () {
    findState.replace = !findState.replace;
    replaceRowEl.classList.toggle('hidden', !findState.replace);
    if (findState.replace) replaceInput.focus();
  });
  $('findOptionsBtn').addEventListener('click', function () { findOptionsEl.classList.toggle('hidden'); });
  $('replaceOne').addEventListener('click', replaceOne);
  $('replaceAll').addEventListener('click', replaceAll);
  optMatchCase.addEventListener('change', function () { if (findInput.value) findNext(1); });
  optWholeWord.addEventListener('change', function () { if (findInput.value) findNext(1); });
  optRegex.addEventListener('change', function () { if (findInput.value) findNext(1); });

  // ================= go to line =================
  function openGotoBar() {
    var ta = getFindTextarea();
    if (!ta && !hexFindActive() && !bigTextFindActive()) { showToast(viewerFindActive() ? tr('阅读视图不支持转到行（按 F2/F3 进入编辑）') : tr('当前视图不支持转到行')); return; }
    gotoBarEl.classList.remove('hidden');
    gotoInput.value = '';
    gotoInput.focus();
  }
  function gotoLine() {
    var gtab = activeTab();
    if (gtab && gtab.bigText && gtab.tx) {
      var traw = gotoInput.value.trim();
      if (!/^\d+$/.test(traw)) { showToast(tr('只能输入数字！'), 'err'); return; }
      var tno = parseInt(traw, 10);
      if (tno < 1) { showToast(tr('只能输入数字！'), 'err'); return; }
      if (tno > gtab.tx.lines) { showToast(tr('行号超出了总行数！'), 'err'); return; }
      var txg = gtab.tx, tabg = gtab.id;
      gotoBarEl.classList.add('hidden');
      request('textLineRow', { path: gtab.path, encoding: txg.enc, line: tno }, function (res) {
        var cur = activeTab();
        if (!cur || cur.id !== tabg || cur.tx !== txg) return;
        if (res.type === 'textLineRow' && typeof res.row === 'number') {
          bigTextScrollToRow(cur, res.row, true);
          try { bigTextScroll.focus({ preventScroll: true }); } catch (e) {}
        } else if (res.type === 'textError') showToast(res.error || tr('文件打开错误'), 'err');
      });
      return;
    }
    if (gtab && gtab.big && gtab.hex) {
      var graw = gotoInput.value.trim();
      if (!/^\d+$/.test(graw)) { showToast(tr('只能输入数字！'), 'err'); return; }
      var gno = parseInt(graw, 10);
      if (gno < 1) { showToast(tr('只能输入数字！'), 'err'); return; }
      if (gno > gtab.hex.lines) { showToast(tr('行号超出了总行数！'), 'err'); return; }
      hexScrollToLine(gtab, gno - 1, true);
      gotoBarEl.classList.add('hidden');
      try { hexScroll.focus(); } catch (e) {}
      return;
    }
    var ta = getFindTextarea();
    if (!ta) return;
    var raw = gotoInput.value.trim();
    if (!/^\d+$/.test(raw)) { showToast(tr('只能输入数字！'), 'err'); return; }
    var lineNo = parseInt(raw, 10);
    if (lineNo < 1) { showToast(tr('只能输入数字！'), 'err'); return; }
    var lines = ta.value.split('\n');
    if (lineNo > lines.length) { showToast(tr('行号超出了总行数！'), 'err'); return; }
    var off = 0;
    for (var i = 0; i < lineNo - 1; i++) off += lines[i].length + 1;
    ta.focus();
    ta.setSelectionRange(off, off);
    scrollTextareaToPos(ta, off);
    gotoBarEl.classList.add('hidden');
    if (ta === textEditor) { updateCurrentLine(); updateStatusBar(); }
  }
  $('gotoGo').addEventListener('click', gotoLine);
  $('gotoClose').addEventListener('click', function () { gotoBarEl.classList.add('hidden'); });
  gotoInput.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') { ev.preventDefault(); gotoLine(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); gotoBarEl.classList.add('hidden'); }
  });

  // ================= menu helpers =================
  var ICON_PATHS = {
    "plus": "<path fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\" d=\"M5 12h14m-7-7v14\"/>",
    "app-window": "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><rect width=\"20\" height=\"16\" x=\"2\" y=\"4\" rx=\"2\"/><path d=\"M14 4v4m4-4v4M2 8h20\"/></g>",
    "folder-open": "<path fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\" d=\"m6 14l1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2\"/>",
    "history": "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><path d=\"M3 12a9 9 0 1 0 9-9a9.75 9.75 0 0 0-6.74 2.74L3 8\"/><path d=\"M3 3v5h5m4-1v5l4 2\"/></g>",
    "save": "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><path d=\"M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z\"/><path d=\"M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7M7 3v4a1 1 0 0 0 1 1h7\"/></g>",
    "save-all": "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><path d=\"M10 2v3a1 1 0 0 0 1 1h5m2 12v-6a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6\"/><path d=\"M18 22H4a2 2 0 0 1-2-2V6\"/><path d=\"M8 18a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9.172a2 2 0 0 1 1.414.586l2.828 2.828A2 2 0 0 1 22 6.828V16a2 2 0 0 1-2.01 2z\"/></g>",
    "search": "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><path d=\"m21 21l-4.34-4.34\"/><circle cx=\"11\" cy=\"11\" r=\"8\"/></g>",
    "replace": "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><path d=\"M14 4a1 1 0 0 1 1-1m0 7a1 1 0 0 1-1-1m7-5a1 1 0 0 0-1-1m1 6a1 1 0 0 1-1 1M3 7l3 3l3-3\"/><path d=\"M6 10V5a2 2 0 0 1 2-2h2\"/><rect width=\"7\" height=\"7\" x=\"3\" y=\"14\" rx=\"1\"/></g>",
    "arrow-right-to-line": "<path fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\" d=\"M17 12H3m8 6l6-6l-6-6m10-1v14\"/>",
    "maximize": "<path fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\" d=\"M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3\"/>",
    "minimize": "<path fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\" d=\"M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3m8 0v-3a2 2 0 0 1 2-2h3\"/>",
    "settings": "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><path d=\"M9.671 4.136a2.34 2.34 0 0 1 4.659 0a2.34 2.34 0 0 0 3.319 1.915a2.34 2.34 0 0 1 2.33 4.033a2.34 2.34 0 0 0 0 3.831a2.34 2.34 0 0 1-2.33 4.033a2.34 2.34 0 0 0-3.319 1.915a2.34 2.34 0 0 1-4.659 0a2.34 2.34 0 0 0-3.32-1.915a2.34 2.34 0 0 1-2.33-4.033a2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915\"/><circle cx=\"12\" cy=\"12\" r=\"3\"/></g>",
    "x": "<path fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\" d=\"M18 6L6 18M6 6l12 12\"/>",
    "square-pen": "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><path d=\"M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7\"/><path d=\"M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z\"/></g>",
    "columns-2": "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><rect width=\"18\" height=\"18\" x=\"3\" y=\"3\" rx=\"2\"/><path d=\"M12 3v18\"/></g>",
    "check": "<path fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\" d=\"M20 6L9 17l-5-5\"/>",
    "undo-2": "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><path d=\"M9 14L4 9l5-5\"/><path d=\"M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11\"/></g>",
    "redo-2": "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><path d=\"m15 14l5-5l-5-5\"/><path d=\"M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13\"/></g>",
    "scissors": "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><circle cx=\"6\" cy=\"6\" r=\"3\"/><path d=\"M8.12 8.12L12 12m8-8L8.12 15.88\"/><circle cx=\"6\" cy=\"18\" r=\"3\"/><path d=\"M14.8 14.8L20 20\"/></g>",
    "copy": "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><rect width=\"14\" height=\"14\" x=\"8\" y=\"8\" rx=\"2\" ry=\"2\"/><path d=\"M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2\"/></g>",
    "clipboard": "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><rect width=\"8\" height=\"4\" x=\"8\" y=\"2\" rx=\"1\" ry=\"1\"/><path d=\"M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2\"/></g>",
    "box-select": "<path fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\" d=\"M5 3a2 2 0 0 0-2 2m16-2a2 2 0 0 1 2 2m0 14a2 2 0 0 1-2 2M5 21a2 2 0 0 1-2-2M9 3h1M9 21h1m4-18h1m-1 18h1M3 9v1m18-1v1M3 14v1m18-1v1\"/>",
    "eye": "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><path d=\"M2.062 12.348a1 1 0 0 1 0-.696a10.75 10.75 0 0 1 19.876 0a1 1 0 0 1 0 .696a10.75 10.75 0 0 1-19.876 0\"/><circle cx=\"12\" cy=\"12\" r=\"3\"/></g>",
    "globe": "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><circle cx=\"12\" cy=\"12\" r=\"10\"/><path d=\"M12 2a14.5 14.5 0 0 0 0 20a14.5 14.5 0 0 0 0-20M2 12h20\"/></g>",
    "arrow-left-right": "<path fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\" d=\"M8 3L4 7l4 4M4 7h16m-4 14l4-4l-4-4m4 4H4\"/>",
    "file-diff": "<path fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\" d=\"M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2zm3-12h6m-3 3V7M9 17h6\"/>",
    "arrow-down-to-line": "<path fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\" d=\"M12 17V3m-6 8l6 6l6-6m1 10H5\"/>",
  };
  function ICON(name) {
    var p = ICON_PATHS[name];
    if (!p) return '';
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + p + '</svg>';
  }
  var subMenuEl = null;
  var subMenuOwner = null;
  function ensureSubMenu() {
    if (!subMenuEl) {
      subMenuEl = document.createElement('div');
      subMenuEl.id = 'subMenu';
      subMenuEl.className = 'ctx-menu hidden';
      document.body.appendChild(subMenuEl);
    }
    return subMenuEl;
  }
  function hideSubMenu() {
    subMenuOwner = null;
    if (subMenuEl) { subMenuEl.classList.add('hidden'); subMenuEl.innerHTML = ''; }
  }
  function hideMenus() {
    ctxMenuEl.classList.add('hidden'); ctxMenuEl.innerHTML = '';
    mainMenuEl.classList.add('hidden'); mainMenuEl.innerHTML = '';
    hideSubMenu();
  }
  // Submenus open on click and stay open until an item is chosen, the same row is
  // clicked again, or the user clicks outside / presses Escape.

  function showSubMenu(row, items) {
    subMenuOwner = row;
    var el = ensureSubMenu();
    showMenu(el, items, 0, 0);
    var rr = row.getBoundingClientRect();
    var mr = el.getBoundingClientRect();
    var left = rr.right - 2;
    if (left + mr.width > window.innerWidth - 4) left = Math.max(4, rr.left - mr.width + 2);
    var top = rr.top - 6;
    if (top + mr.height > window.innerHeight - 4) top = Math.max(4, window.innerHeight - mr.height - 4);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }

  function showMenu(menuEl, items, x, y) {
    if (menuEl !== subMenuEl) hideSubMenu();
    menuEl.innerHTML = '';
    items.forEach(function (it) {
      if (it.head) { var h = document.createElement('div'); h.className = 'ctx-head'; h.textContent = it.head; menuEl.appendChild(h); return; }
      if (it.sep) { var sp = document.createElement('div'); sp.className = 'ctx-sep'; menuEl.appendChild(sp); return; }
      var row = document.createElement('div');
      row.className = 'ctx-item' + (it.disabled ? ' disabled' : '');
      var ico = document.createElement('span'); ico.className = 'ico'; ico.innerHTML = it.icon || ''; row.appendChild(ico);
      var lb = document.createElement('span'); lb.textContent = it.label; row.appendChild(lb);
      if (it.kbd) { var kb = document.createElement('span'); kb.className = 'kbd'; kb.textContent = it.kbd; row.appendChild(kb); }
      if (it.submenu) { var ar = document.createElement('span'); ar.className = 'arrow'; ar.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>'; row.appendChild(ar); }
      if (it.submenu) {
        row.addEventListener('click', function (e) {
          e.stopPropagation();
          if (it.disabled) return;
          if (subMenuOwner === row && subMenuEl && !subMenuEl.classList.contains('hidden')) { hideSubMenu(); return; }
          var sub = typeof it.submenu === 'function' ? it.submenu() : it.submenu;
          showSubMenu(row, sub);
        });
      } else {
        row.addEventListener('click', function (e) {
          e.stopPropagation();
          if (it.disabled) return;
          hideMenus();
          if (it.action) it.action();
        });
      }
      menuEl.appendChild(row);
    });
    menuEl.classList.remove('hidden');
    if (menuEl === subMenuEl) return;
    var rect = menuEl.getBoundingClientRect();
    var left = Math.max(4, Math.min(x, window.innerWidth - rect.width - 6));
    var top = Math.max(4, Math.min(y, window.innerHeight - rect.height - 6));
    menuEl.style.left = left + 'px';
    menuEl.style.top = top + 'px';
  }

  document.addEventListener('mousedown', function (ev) {
    if (ctxMenuEl.classList.contains('hidden') && mainMenuEl.classList.contains('hidden') && (!subMenuEl || subMenuEl.classList.contains('hidden'))) return;
    var t = ev.target;
    if (t && t.closest && (t.closest('#ctxMenu') || t.closest('#mainMenu') || t.closest('#subMenu'))) return;
    // The menu buttons toggle their own menu in the click handler.
    if (t && t.closest && (t.closest('#btnMenu') || t.closest('#btnTabList'))) return;
    hideMenus();
  });

  function showMainMenu(x, y) {
    var tab = activeTab();
    var items = [
      { icon: ICON('plus'), label: tr('新建'), kbd: 'Ctrl+N', action: function () { newUntitledTab(true); } },
      { icon: ICON('app-window'), label: tr('新建窗口'), action: function () { host({ cmd: 'newWindow' }); } },
      { icon: ICON('folder-open'), label: tr('打开…'), kbd: 'Ctrl+O', action: function () { host({ cmd: 'open', lang: state.settings.lang }); } },
      { icon: ICON('history'), label: tr('最近打开'), submenu: function () {
          var r = state.settings.recent || [];
          if (!r.length) return [{ label: tr('（空）'), disabled: true }];
          var sub = r.map(function (p) { return { label: basename(p) + '  —  ' + p, action: function () { openPaths([p]); } }; });
          sub.push({ sep: true });
          sub.push({ label: tr('清除最近打开'), action: function () { state.settings.recent = []; saveSettings(); showToast(tr('已清除最近打开')); } });
          return sub;
        } },
      { sep: true },
      { icon: ICON('save'), label: tr('保存'), kbd: 'Ctrl+S', disabled: !tab, action: function () { if (tab) saveTab(tab); } },
      { icon: ICON('save-all'), label: tr('全部保存'), action: saveAll },
      { icon: ICON('save'), label: tr('另存为…'), kbd: 'Ctrl+Shift+S', disabled: !tab, action: function () { if (tab) saveTab(tab, { saveAs: true }); } },
      { sep: true },
      { icon: ICON('search'), label: tr('查找…'), kbd: 'Ctrl+F', disabled: !getFindTextarea() && !viewerFindActive() && !hexFindActive() && !bigTextFindActive(), action: function () { openFindBar(false); } },
      { icon: ICON('replace'), label: tr('替换…'), kbd: 'Ctrl+H', disabled: !getFindTextarea() && !hexFindActive(), action: function () { openFindBar(true); } },
      { icon: ICON('arrow-right-to-line'), label: tr('转到行…'), kbd: 'Ctrl+G', disabled: !getFindTextarea() && !hexFindActive() && !bigTextFindActive(), action: openGotoBar },
      { sep: true },
      { icon: ICON(state.fullscreen ? 'minimize' : 'maximize'), label: state.fullscreen ? tr('退出全屏') : tr('全屏'), kbd: 'F11', action: toggleFullscreen },
      { icon: ICON('settings'), label: tr('设置'), action: function () { openSettings(); } },
      { sep: true },
      { icon: ICON('x'), label: tr('退出'), action: function () { window.__confirmClose(); } }
    ];
    showMenu(mainMenuEl, items, x, y);
  }

  function revealTab(id) {
    activateTab(id);
    scrollActiveTabIntoView();
  }

  // Dropdown of all open tabs (shown when the tab strip overflows, next to the + button).
  function showTabListMenu(x, y) {
    var items = state.tabs.map(function (tab) {
      return {
        icon: tab.id === state.activeId ? ICON('check') : '',
        label: tab.name + (tab.dirty ? ' •' : ''),
        action: function () { revealTab(tab.id); }
      };
    });
    if (!items.length) items = [{ label: tr('（空）'), disabled: true }];
    showMenu(ctxMenuEl, items, x, y);
  }

  function showTabContextMenu(tab, x, y) {
    var idx = state.tabs.indexOf(tab);
    var items = [
      { label: tr('关闭'), kbd: 'Ctrl+W', action: function () { closeTab(tab.id); } },
      { label: tr('关闭其他'), action: function () { closeMany(function (t) { return t.id !== tab.id; }); } },
      { label: tr('关闭右侧'), disabled: idx >= state.tabs.length - 1, action: function () { closeMany(function (t) { return state.tabs.indexOf(t) > idx; }); } },
      { label: tr('关闭已保存'), action: function () { closeMany(function (t) { return !t.dirty; }); } },
      { sep: true },
      { label: tr('复制完整路径'), disabled: !tab.path, action: function () { if (!tab.path) return; host({ cmd: 'clipboardSet', text: tab.path }); showToast(tr('已复制')); } },
      { label: tr('打开所在文件夹'), disabled: !tab.path, action: function () { host({ cmd: 'revealPath', path: tab.path }); } },
      { label: tr('重命名'), disabled: !tab.path, action: function () { showRenameDialog(tab); } }
    ];
    showMenu(ctxMenuEl, items, x, y);
  }

  function showMdContextMenu(x, y) {
    var tab = activeTab();
    if (!tab || !isRichKind(tab.kind)) return;
    var items = [];
    if (tab.mode === 'viewer') {
      items.push({ icon: ICON('square-pen'), label: tr('就地编辑'), kbd: 'F2', action: function () { setMdMode('inplace'); } });
      items.push({ icon: ICON('columns-2'), label: tr('分屏编辑'), kbd: 'F3', action: function () { setMdMode('split'); } });
    } else if (tab.mode === 'inplace') {
      items.push({ icon: ICON('x'), label: tr('退出编辑'), kbd: 'Esc / F2', action: function () { setMdMode('viewer'); } });
      items.push({ icon: ICON('columns-2'), label: tr('分屏编辑'), kbd: 'F3', action: function () { setMdMode('split'); } });
    } else {
      items.push({ icon: ICON('x'), label: tr('退出编辑'), kbd: 'Esc / F3', action: function () { setMdMode('viewer'); } });
      items.push({ icon: ICON('square-pen'), label: tr('就地编辑'), kbd: 'F2', action: function () { setMdMode('inplace'); } });
    }
    items.push({ sep: true });
    items.push({ icon: ICON('folder-open'), label: tr('打开文件'), kbd: 'Ctrl+O', action: function () { host({ cmd: 'open', lang: state.settings.lang }); } });
    items.push({ icon: ICON('save'), label: tr('保存'), kbd: 'Ctrl+S', action: function () { saveTab(tab); } });
    items.push({ icon: ICON('file-diff'), label: tr('预览文本更改'), kbd: 'Alt+D', action: function () { openDiffViewer(tab); } });
    showMenu(ctxMenuEl, items, x, y);
  }

  function showEditorContextMenu(x, y, ta) {
    var tab = activeTab();
    var sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    var items = [
      { icon: ICON('undo-2'), label: tr('撤销'), kbd: 'Ctrl+Z', disabled: ta.readOnly, action: function () { ta.focus(); document.execCommand('undo'); } },
      { icon: ICON('redo-2'), label: tr('重做'), kbd: 'Ctrl+Y', disabled: ta.readOnly, action: function () { ta.focus(); document.execCommand('redo'); } },
      { sep: true },
      { icon: ICON('scissors'), label: tr('剪切'), kbd: 'Ctrl+X', disabled: ta.readOnly, action: function () { doCut(ta); } },
      { icon: ICON('copy'), label: tr('复制'), kbd: 'Ctrl+C', action: function () { doCopy(ta); } },
      { icon: ICON('clipboard'), label: tr('粘贴'), kbd: 'Ctrl+V', disabled: ta.readOnly, action: function () { doPaste(ta); } },
      { sep: true },
      { icon: ICON('box-select'), label: tr('全选'), kbd: 'Ctrl+A', action: function () { ta.focus(); ta.select(); } },
      { sep: true },
      { icon: state.settings.wordWrap ? ICON('check') : '', label: tr('自动换行'), action: function () { setSetting('wordWrap', !state.settings.wordWrap); } },
      { icon: ICON('eye'), label: tr('切换预览'), kbd: 'Alt+P', disabled: !(tab && isRichKind(tab.kind)), action: function () { toggleMdSplit(); } },
      { icon: ICON('globe'), label: tr('在 Web 中搜索'), disabled: !sel.trim(), action: function () { searchInWeb(sel.trim()); } },
      { icon: (tab && tab.rtl) ? ICON('check') : '', label: tr('从右到左阅读顺序'), action: function () { if (tab) { tab.rtl = !tab.rtl; applyEditorStyle(tab); } } }
    ];
    showMenu(ctxMenuEl, items, x, y);
  }

  function showHexContextMenu(x, y) {
    var tab = activeTab();
    var sel = '';
    try { sel = String(window.getSelection() || ''); } catch (e) {}
    var hx = tab && tab.hex;
    var items = [
      { icon: ICON('copy'), label: tr('复制'), kbd: 'Ctrl+C', disabled: !sel && !hx, action: function () { copyHexSelectionOrLine(); } },
      { icon: ICON('copy'), label: tr('复制当前行'), action: function () { if (hx) copyHexLine(tab, hx.selLine || 0); } },
      { sep: true },
      { icon: ICON('undo-2'), label: tr('撤销'), kbd: 'Ctrl+Z', disabled: !(hx && hx.undo.length), action: function () { if (hx) hexUndo(tab, false); } },
      { icon: ICON('redo-2'), label: tr('重做'), kbd: 'Ctrl+Y', disabled: !(hx && hx.redo.length), action: function () { if (hx) hexUndo(tab, true); } },
      { icon: ICON('clipboard'), label: tr('粘贴'), kbd: 'Ctrl+V', action: function () { if (hx) hexPaste(tab); } },
      { sep: true },
      { icon: ICON('arrow-right-to-line'), label: tr('转到行…'), kbd: 'Ctrl+G', action: function () { openGotoBar(); } },
      { sep: true },
      { icon: ICON('globe'), label: tr('在 Web 中搜索'), disabled: !sel.trim(), action: function () { searchInWeb(sel.trim()); } }
    ];
    showMenu(ctxMenuEl, items, x, y);
  }

  function copyHexSelectionOrLine() {
    var tab = activeTab();
    if (tab && tab.hex && tab.hex.sel) { hexCopySelection(tab); return; }
    var sel = '';
    try { sel = String(window.getSelection() || ''); } catch (e) {}
    if (sel) { host({ cmd: 'clipboardSet', text: sel }); showToast(tr('已复制')); return; }
    if (tab && tab.hex) copyHexLine(tab, tab.hex.selLine || 0);
  }

  function copyHexLine(tab, ln) {
    var h = tab && tab.hex;
    if (!h) return;
    if (hexBufferCovers(h, ln, ln)) {
      var text = hexLineText(h, ln);
      if (text != null) {
        host({ cmd: 'clipboardSet', text: text });
        showToast(tr('已复制'));
        return;
      }
    }
    request('readHex', { path: tab.path, startLine: ln, count: 1 }, function (res) {
      if (res.type === 'hexData' && res.lines && res.lines.length) {
        var text2 = h.edits[ln] != null ? h.edits[ln] : res.lines[0];
        host({ cmd: 'clipboardSet', text: text2 });
        showToast(tr('已复制'));
      }
    });
  }

  function doCopy(ta) {
    var sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    if (!sel) return;
    host({ cmd: 'clipboardSet', text: sel });
    showToast(tr('已复制'));
  }
  function doCut(ta) {
    var sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    if (!sel) return;
    host({ cmd: 'clipboardSet', text: sel });
    ta.focus();
    document.execCommand('delete');
  }
  function doPaste(ta) {
    request('clipboardGet', {}, function (res) {
      if (res.text) insertIntoTextarea(ta, res.text);
    });
  }

  function searchInWeb(query) {
    if (!query) return;
    var eng = state.settings.searchEngine;
    var url;
    if (eng === 'google') url = 'https://www.google.com/search?q=' + encodeURIComponent(query);
    else if (eng === 'duckduckgo') url = 'https://duckduckgo.com/?q=' + encodeURIComponent(query);
    else if (eng === 'custom' && state.settings.customSearchUrl) url = state.settings.customSearchUrl.replace('{0}', encodeURIComponent(query));
    else url = 'https://www.bing.com/search?q=' + encodeURIComponent(query);
    host({ cmd: 'openExternal', url: url });
  }

  // context menu dispatcher
  document.addEventListener('contextmenu', function (ev) {
    var t = ev.target;
    if (!t || !t.closest) return;
    if (t.closest('.tab')) return;
    if (t.closest('#findBar') || t.closest('#gotoBar') || t.closest('.modal')) return;
    if (t.closest('#textEditor')) { ev.preventDefault(); showEditorContextMenu(ev.clientX, ev.clientY, textEditor); return; }
    if (t.closest('#hexScroll')) { ev.preventDefault(); showHexContextMenu(ev.clientX, ev.clientY); return; }
    if (t.closest('#bigTextScroll')) { ev.preventDefault(); showBigTextContextMenu(ev.clientX, ev.clientY); return; }
    if (t.closest('#sourceEditor')) { ev.preventDefault(); showEditorContextMenu(ev.clientX, ev.clientY, sourceEditorEl); return; }
    if (t.closest('#viewer')) { ev.preventDefault(); showMdContextMenu(ev.clientX, ev.clientY); return; }
    if (t.closest('#topbar')) { ev.preventDefault(); showMainMenu(ev.clientX, ev.clientY); return; }
  });

  // ================= status bar popups =================
  function confirmDiscardChanges(tab, action) {
    if (!tab || !tab.dirty) { action(); return; }
    showDialog({
      title: tr('放弃未保存的更改？'),
      body: trf('“{0}”有未保存的更改，继续将丢失这些更改。', tab.name),
      buttons: [
        { label: tr('放弃更改并继续'), primary: true, onClick: action },
        { label: tr('取消'), onClick: function () {} }
      ]
    });
  }
  function showEncodingMenu(x, y) {
    var tab = activeTab();
    if (!tab) return;
    var items = [{ head: tr('重新打开并解码为') }, { label: tr('自动猜测编码'), action: function () { reopenWithEncoding(tab, 'auto'); } }];
    ENCODINGS.forEach(function (e) { items.push({ label: e.label, action: function () { reopenWithEncoding(tab, e.id); } }); });
    if (tab.kind !== 'binary' && !tab.bigText) {
      items.push({ sep: true }, { head: tr('以此编码保存') });
      ENCODINGS.forEach(function (e) {
        items.push({ label: e.label, action: function () { tab.encoding = e.id; recomputeDirty(tab); saveTab(tab); refreshActiveChrome(); } });
      });
    }
    showMenu(ctxMenuEl, items, x, y);
  }
  function reopenWithEncoding(tab, encId) {
    if (!tab.path) { showToast(tr('未保存的标签无法重新解码')); return; }
    confirmDiscardChanges(tab, function () {
      releaseTabDraft(tab);
      readFileForTab(tab, encId);
      showToast(tr('已用新编码重新打开'));
    });
  }
  function showEolMenu(x, y) {
    var tab = activeTab();
    if (!tab || tab.kind === 'binary') return;
    var opts = [['crlf', 'Windows (CRLF)'], ['cr', 'Macintosh (CR)'], ['lf', 'Unix (LF)']];
    showMenu(ctxMenuEl, opts.map(function (o) {
      return {
        icon: tab.lineEnding === o[0] ? ICON('check') : '', label: o[1],
        action: function () { tab.lineEnding = o[0]; recomputeDirty(tab); refreshActiveChrome(); scheduleAutoSave(tab); }
      };
    }), x, y);
  }
  function showZoomMenu(x, y) {
    var tab = activeTab();
    if (!tab) return;
    showMenu(ctxMenuEl, [
      { label: tr('放大'), kbd: 'Ctrl++', action: function () { zoomTab(tab, 0.1); } },
      { label: tr('缩小'), kbd: 'Ctrl+-', action: function () { zoomTab(tab, -0.1); } },
      { label: tr('恢复默认缩放'), kbd: 'Ctrl+0', action: function () { setZoom(tab, 1); } }
    ], x, y);
  }
  function zoomTab(tab, delta) { setZoom(tab, Math.round((tab.zoom + delta) * 10) / 10); }
  function setZoom(tab, z) {
    tab.zoom = clamp(Math.round(z * 10) / 10, 0.5, 3);
    if (tab.id === state.activeId) {
      if (isTextLike(tab.kind)) { applyEditorStyle(tab); scheduleGutterUpdate(); updateCurrentLine(); }
      else applyMdTabUi(tab);
    }
    updateStatusBar();
  }
  function showModifiedMenu(x, y) {
    var tab = activeTab();
    if (!tab) return;
    showMenu(ctxMenuEl, [
      { label: tr('撤销所有更改'), action: function () { revertTab(tab); } },
      { label: tr('预览文本更改'), kbd: 'Alt+D', action: function () { openDiffViewer(tab); } }
    ], x, y);
  }
  function revertTab(tab) {
    showDialog({
      title: tr('确定要撤销所有更改吗？'),
      body: trf('对 "{0}" 所做的所有更改（包括文本、行尾和编码）都将被还原！', tab.name),
      buttons: [
        { label: tr('是'), primary: true, onClick: function () {
            if (tab.big && tab.hex) {
              var hx = tab.hex;
              hx.edits = Object.create(null);
              hx.undo = []; hx.redo = [];
              hx.sel = null; hx.caret = null; hx.selLine = 0; hx.findAfter = null;
              hx.pending = null; hx.bufStart = -1; hx.bufLines = null;
              hx.first = -1; hx.last = -1; hx.topPx = null;
              hexClearMatches(hx);
            }
            tab.text = tab.savedText;
            tab.encoding = tab.savedEncoding;
            tab.lineEnding = tab.savedLineEnding;
            tab.dirty = false;
            releaseTabDraft(tab);
            if (tab.id === state.activeId) applyTabToUi();
            renderTabs();
            showToast(tr('已还原所有更改'));
            scheduleSessionSave();
          } },
        { label: tr('取消'), onClick: function () {} }
      ]
    });
  }
  function showExternalMenu(x, y) {
    var tab = activeTab();
    if (!tab) return;
    showMenu(ctxMenuEl, [
      { label: tr('从磁盘重新加载'), action: function () { confirmDiscardChanges(tab, function () { releaseTabDraft(tab); readFileForTab(tab); }); } },
      { label: tr('忽略'), action: function () {
          if (tab.external === 'changed') tab.ignoreMtime = tab._diskMtime || 0;
          else if (tab.external === 'missing') tab.ignoreMissing = true;
          tab.external = null;
          updateStatusBar();
        } }
    ], x, y);
  }
  stEncoding.addEventListener('click', function (ev) { showEncodingMenu(ev.clientX, ev.clientY); });
  stEol.addEventListener('click', function (ev) { showEolMenu(ev.clientX, ev.clientY); });
  stZoom.addEventListener('click', function (ev) { showZoomMenu(ev.clientX, ev.clientY); });
  stModified.addEventListener('click', function (ev) { showModifiedMenu(ev.clientX, ev.clientY); });
  stExternal.addEventListener('click', function (ev) { showExternalMenu(ev.clientX, ev.clientY); });

  // ================= diff viewer =================
  function diffLines(a, b) {
    var n = a.length, m = b.length;
    var w = m + 1;
    var dp = new Uint16Array((n + 1) * w);
    for (var i = n - 1; i >= 0; i--) {
      for (var j = m - 1; j >= 0; j--) {
        dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
      }
    }
    var ops = [];
    var x = 0, y = 0;
    while (x < n && y < m) {
      if (a[x] === b[y]) { ops.push({ type: 'same', a: x, b: y, text: a[x] }); x++; y++; }
      else if (dp[(x + 1) * w + y] >= dp[x * w + y + 1]) { ops.push({ type: 'del', a: x, text: a[x] }); x++; }
      else { ops.push({ type: 'add', b: y, text: b[y] }); y++; }
    }
    while (x < n) { ops.push({ type: 'del', a: x, text: a[x] }); x++; }
    while (y < m) { ops.push({ type: 'add', b: y, text: b[y] }); y++; }
    return ops;
  }

  function diffRowHtml(kind, an, atext, bn, btext) {
    var leftCls = kind === 'del' ? 'diff-side del' : (kind === 'add' ? 'diff-side empty' : 'diff-side');
    var rightCls = kind === 'add' ? 'diff-side add' : (kind === 'del' ? 'diff-side empty' : 'diff-side');
    return '<div class="diff-row">' +
      '<div class="' + leftCls + '"><span class="diff-num">' + an + '</span><span class="diff-text">' + escapeHtml(atext) + '</span></div>' +
      '<div class="' + rightCls + '"><span class="diff-num">' + bn + '</span><span class="diff-text">' + escapeHtml(btext) + '</span></div>' +
      '</div>';
  }

  function openDiffViewer(tab) {
    if (!tab) return;
    var a = tab.savedText.split('\n');
    var b = tab.text.split('\n');
    if (a.length > 2500 || b.length > 2500) { showToast(tr('文件过大，暂不支持差异预览')); return; }
    var ops = diffLines(a, b);
    var modal = document.createElement('div');
    modal.className = 'modal diff-modal';
    var title = document.createElement('div');
    title.className = 'diff-title';
    var tspan = document.createElement('span');
    tspan.textContent = trf('预览文本更改：{0}', tab.name);
    title.appendChild(tspan);
    var sp = document.createElement('span'); sp.className = 'spacer'; title.appendChild(sp);
    var closeBtn = document.createElement('button'); closeBtn.className = 'btn'; closeBtn.textContent = tr('关闭 (Esc)');
    closeBtn.addEventListener('click', closeModal);
    title.appendChild(closeBtn);
    modal.appendChild(title);
    var cols = document.createElement('div');
    cols.className = 'diff-cols';
    cols.innerHTML = '<div class="diff-head">' + escapeHtml(tr('更改前')) + '</div><div class="diff-head">' + escapeHtml(tr('更改后')) + '</div>';
    modal.appendChild(cols);
    var body = document.createElement('div');
    body.className = 'diff-body';
    var parts = [];
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i];
      if (op.type === 'same') parts.push(diffRowHtml('same', op.a + 1, op.text, op.b + 1, op.text));
      else if (op.type === 'del') parts.push(diffRowHtml('del', op.a + 1, op.text, '', ''));
      else parts.push(diffRowHtml('add', '', '', op.b + 1, op.text));
    }
    body.innerHTML = parts.join('');
    modal.appendChild(body);
    openModal(modal, true);
  }

  // ================= modals & dialogs =================
  var modalDismissible = false;
  var modalPrevFocus = null;
  var modalPrimaryAction = null;
  var modalCancelAction = null;
  function openModal(el, dismissible) {
    if (modalLayer.classList.contains('hidden')) modalPrevFocus = document.activeElement;
    modalLayer.innerHTML = '';
    modalLayer.appendChild(el);
    modalLayer.classList.remove('hidden');
    modalDismissible = !!dismissible;
    modalPrimaryAction = null;
    modalCancelAction = null;
  }
  function closeModal() {
    modalLayer.classList.add('hidden');
    modalLayer.innerHTML = '';
    modalDismissible = false;
    modalPrimaryAction = null;
    modalCancelAction = null;
    var prev = modalPrevFocus;
    modalPrevFocus = null;
    if (prev && prev !== document.body && prev !== document.documentElement && document.contains(prev) && prev.focus) {
      try { prev.focus({ preventScroll: true }); } catch (e) { try { prev.focus(); } catch (e2) {} }
    }
    // If focus could not be restored (the opener is gone or hidden), return it to the
    // editor of the active tab so typing continues to work after the dialog closes.
    if (!document.activeElement || document.activeElement === document.body) {
      var ft = activeTab();
      if (ft && isTextLike(ft.kind)) {
        try { if (ft.big) hexScroll.focus({ preventScroll: true }); else textEditor.focus({ preventScroll: true }); } catch (e3) {}
      }
    }
  }
  modalLayer.addEventListener('mousedown', function (ev) {
    if (ev.target === modalLayer && modalDismissible) closeModal();
  });

  function showDialog(opts) {
    var modal = document.createElement('div');
    modal.className = 'modal dialog';
    var t = document.createElement('div'); t.className = 'dialog-title'; t.textContent = opts.title || ''; modal.appendChild(t);
    var b = document.createElement('div'); b.className = 'dialog-body'; b.textContent = opts.body || ''; modal.appendChild(b);
    var actions = document.createElement('div'); actions.className = 'dialog-actions';
    var defs = opts.buttons || [{ label: tr('确定'), primary: true }];
    var primaryDef = null, cancelDef = null;
    defs.forEach(function (btn) {
      if (btn.primary && !primaryDef) primaryDef = btn;
      if (btn.cancel && !cancelDef) cancelDef = btn;
    });
    if (!primaryDef) primaryDef = defs[0] || null;
    if (!cancelDef) {
      for (var ci = 0; ci < defs.length; ci++) {
        if (/^(取消|Cancel|キャンセル)$/i.test(String(defs[ci].label || '').trim())) { cancelDef = defs[ci]; break; }
      }
    }
    if (!cancelDef && defs.length === 1) cancelDef = defs[0];
    function run(def) {
      if (!def) { closeModal(); return; }
      closeModal();
      if (def.onClick) def.onClick();
    }
    defs.forEach(function (btn) {
      var el = document.createElement('button');
      el.className = 'btn' + (btn.primary ? ' primary' : '');
      el.textContent = btn.label;
      el.addEventListener('click', function () { run(btn); });
      actions.appendChild(el);
    });
    modal.appendChild(actions);
    openModal(modal, false);
    if (primaryDef) modalPrimaryAction = function () { run(primaryDef); };
    if (cancelDef) modalCancelAction = function () { run(cancelDef); };
  }
  function showErrorDialog(title, body) { showDialog({ title: title, body: body, buttons: [{ label: tr('确定'), primary: true }] }); }

  function showRenameDialog(tab) {
    var modal = document.createElement('div');
    modal.className = 'modal dialog';
    var t = document.createElement('div'); t.className = 'dialog-title'; t.textContent = tr('重命名'); modal.appendChild(t);
    var b = document.createElement('div'); b.className = 'dialog-body';
    var input = document.createElement('input');
    input.className = 'fb-input'; input.style.width = '100%'; input.value = tab.name;
    b.appendChild(input); modal.appendChild(b);
    var actions = document.createElement('div'); actions.className = 'dialog-actions';
    var cancel = document.createElement('button'); cancel.className = 'btn'; cancel.textContent = tr('取消');
    cancel.addEventListener('click', closeModal);
    var ok = document.createElement('button'); ok.className = 'btn primary'; ok.textContent = tr('保存');
    ok.addEventListener('click', function () {
      var newName = input.value.trim();
      if (!newName || newName === tab.name) { closeModal(); return; }
      if (/[<>:"/\\|?*]/.test(newName) || newName === '.' || newName === '..' || /[. ]$/.test(newName)) { showToast(tr('文件名不能包含无效字符'), 'err'); return; }
      closeModal();
      request('rename', { path: tab.path, newName: newName }, function (res) {
        if (res.type === 'renamed') {
          tab.path = res.path; tab.name = basename(res.path); tab.mtime = res.mtime;
          refreshActiveChrome();
          showToast(tr('已重命名'));
          scheduleSessionSave();
        } else showErrorDialog(tr('重命名错误'), trf('无法重命名文件：{0}', res.error === 'invalid_name' ? tr('无效的文件名') : (res.error || '')));
      });
    });
    actions.appendChild(cancel); actions.appendChild(ok); modal.appendChild(actions);
    openModal(modal, false);
    input.focus(); input.select();
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); ok.click(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeModal(); }
    });
  }

  // ================= settings panel =================
  function settingsDefs(section) {
    if (section === 'appearance') {
      var uiFontOpts = UI_FONTS.map(function (f) { return [f, f]; });
      return [
        { group: tr('主题') },
        { key: 'theme', label: tr('主题模式'), type: 'radio', options: [['dark', tr('深色')], ['light', tr('浅色')], ['system', tr('跟随系统')]] },
        { group: tr('颜色') },
        { key: 'accent', label: tr('强调色'), type: 'color' },
        { group: tr('界面字体') },
        { key: 'uiFontFamily', label: tr('界面字体'), type: 'select', options: uiFontOpts, desc: tr('菜单、标签、查找栏、状态栏等界面文字') },
        { key: 'uiFontSize', label: tr('界面字号'), type: 'number', min: 10, max: 24, desc: tr('默认 14') },
        { group: tr('窗口') },
        { key: 'windowStart', label: tr('启动位置'), type: 'radio', options: [['remember', tr('记忆关闭位置')], ['center', tr('桌面居中')]], desc: tr('下次启动时窗口的位置') },
        { key: 'alwaysOnTop', label: tr('总在顶层'), type: 'switch', desc: tr('始终显示在其他窗口之上') },
        { key: 'opacity', label: tr('窗口透明度'), type: 'range', min: 30, max: 100, step: 1, unit: '%', desc: tr('拖动即时生效') },
        { key: 'showStatusBar', label: tr('显示状态栏'), type: 'switch', desc: tr('底部显示行列号、编码、行尾等') }
      ];
    }
    if (section === 'editor') {
      var fontOpts = FONTS.map(function (f) { return [f, f]; });
      return [
        { group: tr('显示') },
        { key: 'wordWrap', label: tr('自动换行'), type: 'switch', desc: tr('长行自动换行') },
        { key: 'spellCheck', label: tr('拼写检查'), type: 'switch', desc: tr('高亮拼写错误') },
        { key: 'lineHighlighter', label: tr('行高亮'), type: 'switch', desc: tr('高亮当前行') },
        { key: 'lineNumbers', label: tr('显示行号'), type: 'switch', desc: tr('左侧显示行号') },
        { key: 'syntaxHighlight', label: tr('语法高亮'), type: 'switch', desc: tr('按文件类型着色显示代码') },
        { key: 'mdAutoContinueLists', label: tr('Markdown 列表自动续行'), type: 'switch', desc: tr('回车自动延续列表标记') },
        { key: 'mdToolbar', label: tr('显示 Markdown 工具栏'), type: 'switch', desc: tr('分屏编辑时显示格式工具栏') },
        { group: tr('字体') },
        { key: 'fontFamily', label: tr('字体'), type: 'select', options: fontOpts },
        { key: 'fontSize', label: tr('字号'), type: 'number', min: 8, max: 48 },
        { key: 'fontStyle', label: tr('字形'), type: 'select', options: [['normal', tr('正常')], ['italic', tr('斜体')], ['oblique', tr('倾斜')]] },
        { key: 'fontWeight', label: tr('字重'), type: 'select', options: [['normal', tr('正常')], ['300', tr('细')], ['500', tr('中')], ['600', tr('半粗')], ['bold', tr('粗体')], ['900', tr('黑体')]] },
        { group: tr('缩进与编辑') },
        { key: 'tabBehavior', label: tr('Tab 键行为'), type: 'radio', options: [['default', tr('默认（制表符）')], ['2', tr('2 空格')], ['4', tr('4 空格')], ['8', tr('8 空格')]] },
        { key: 'smartCopy', label: tr('智能复制'), type: 'switch', desc: tr('未选中时 Ctrl+C 复制当前行') }
      ];
    }
    if (section === 'files') {
      return [
        { group: tr('行尾') },
        { key: 'lineEnding', label: tr('默认行尾'), type: 'radio', options: [['crlf', 'Windows (CRLF)'], ['cr', 'Macintosh (CR)'], ['lf', 'Unix (LF)']], desc: tr('新建文件的默认行尾') },
        { group: tr('编码') },
        { key: 'encoding', label: tr('默认保存编码'), type: 'radio', options: [['utf-8', 'UTF-8'], ['utf-8-bom', 'UTF-8 BOM'], ['utf-16le', 'UTF-16 LE BOM'], ['utf-16be', 'UTF-16 BE BOM']], desc: tr('保存时写入的编码') },
        { key: 'decoding', label: tr('默认解码方式'), type: 'radio', options: [['auto', tr('自动猜测')], ['utf-8', 'UTF-8'], ['gbk', 'ANSI (GBK)']], desc: tr('打开时识别编码的方式') },
        { group: tr('HTML 预览') },
        { key: 'htmlPreviewScripts', label: tr('执行脚本'), type: 'switch', desc: tr('预览时运行页面内的脚本') }
      ];
    }
    if (section === 'general') {
      return [
        { group: tr('界面语言') },
        { key: 'lang', label: tr('语言'), type: 'radio', options: [['zh', '简体中文'], ['en', 'English'], ['ja', '日本語']], desc: tr('界面显示语言') },
        { group: tr('启动与会话') },
        { key: 'rememberFiles', label: tr('记忆打开的文件'), type: 'switch', desc: tr('启动时恢复上次的文件标签') },
        { key: 'exitWhenLastTabClosed', label: tr('关闭最后一个标签时退出'), type: 'switch', desc: tr('不勾选则保留一个空白标签') },
        { group: tr('网页搜索') },
        { key: 'searchEngine', label: tr('搜索引擎'), type: 'radio', options: [['bing', 'Bing'], ['google', 'Google'], ['duckduckgo', 'DuckDuckGo'], ['custom', tr('自定义')]], desc: tr('右键「在 Web 中搜索」使用的网站') },
        { key: 'customSearchUrl', label: tr('自定义搜索 URL'), type: 'text', placeholder: 'https://www.example.com/search?q={0}', desc: tr('用 {0} 代表搜索词') }
      ];
    }
    return [];
  }

  function setSetting(key, value) {
    state.settings[key] = value;
    if (key === 'opacity') {
      if (!opacityRaf) {
        opacityRaf = requestAnimationFrame(function () {
          opacityRaf = 0;
          applyOpacity(state.settings.opacity);
        });
      }
      if (opacitySaveTimer) clearTimeout(opacitySaveTimer);
      opacitySaveTimer = setTimeout(function () { opacitySaveTimer = 0; saveSettings(); }, 200);
      return;
    }
    saveSettings();
    if (key === 'rememberFiles' && !value) {
      try { delete storeData['rnotepad.session.v1']; } catch (e) {}
      host({ cmd: 'storeRemove', key: 'rnotepad.session.v1' });
    }
    if (key === 'lang') { applyLanguage(); return; }
    applySettings();
  }

  function flushOpacitySave() {
    if (opacityRaf) {
      cancelAnimationFrame(opacityRaf);
      opacityRaf = 0;
      applyOpacity(state.settings.opacity);
    }
    if (opacitySaveTimer) {
      clearTimeout(opacitySaveTimer);
      opacitySaveTimer = 0;
      saveSettings();
    }
  }

  function applyUiFont() {
    var s = state.settings;
    var fam = s.uiFontFamily || 'Segoe UI';
    var size = Number(s.uiFontSize) || 14;
    var root = document.documentElement;
    root.style.setProperty('--ui-font', '"' + fam + '", "Microsoft YaHei UI", "PingFang SC", sans-serif');
    root.style.setProperty('--ui-scale', String(size / 14));
  }

  function applySettings() {
    applyUiFont();
    applyTheme();
    var aot = !!state.settings.alwaysOnTop;
    if (aot !== lastAlwaysOnTop) {
      lastAlwaysOnTop = aot;
      host({ cmd: 'alwaysOnTop', value: aot });
    }
    var op = clamp(parseFloat(state.settings.opacity) || 1, 0.3, 1);
    if (op !== lastOpacity) applyOpacity(op);
    var tab = activeTab();
    if (tab) {
      if (isTextLike(tab.kind)) {
        applyEditorStyle(tab);
        updateGutter();
        updateCurrentLine();
      } else {
        applyMdTabUi(tab);
      }
    }
    updateMdToolbarVisibility();
    updateStatusBar();
  }

  function buildSettingRow(def) {
    var row = document.createElement('div');
    row.className = 'set-row';
    var lab = document.createElement('div'); lab.className = 'set-label';
    var name = document.createElement('span'); name.textContent = def.label; lab.appendChild(name);
    if (def.desc) { var ds = document.createElement('span'); ds.className = 'set-desc'; ds.textContent = def.desc; lab.appendChild(ds); }
    row.appendChild(lab);
    var ctrl = document.createElement('div'); ctrl.className = 'set-control';
    var val = state.settings[def.key];
    if (def.type === 'switch') {
      var cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!val;
      cb.addEventListener('change', function () { setSetting(def.key, cb.checked); });
      ctrl.appendChild(cb);
    } else if (def.type === 'select') {
      var sel = document.createElement('select');
      def.options.forEach(function (o) {
        var opt = document.createElement('option'); opt.value = o[0]; opt.textContent = o[1];
        if (o[0] === val) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.addEventListener('change', function () { setSetting(def.key, sel.value); });
      ctrl.appendChild(sel);
    } else if (def.type === 'color') {
      var col = document.createElement('input'); col.type = 'color'; col.value = val;
      col.addEventListener('input', function () { setSetting(def.key, col.value); });
      ctrl.appendChild(col);
    } else if (def.type === 'number') {
      var num = document.createElement('input'); num.type = 'number'; num.min = def.min; num.max = def.max; num.value = val;
      num.addEventListener('change', function () {
        var n = parseFloat(num.value);
        if (!isNaN(n)) setSetting(def.key, clamp(n, def.min, def.max));
      });
      ctrl.appendChild(num);
    } else if (def.type === 'range') {
      var rwrap = document.createElement('div'); rwrap.className = 'set-range';
      var rng = document.createElement('input'); rng.type = 'range'; rng.min = def.min; rng.max = def.max; rng.step = def.step || 1;
      rng.value = Math.round((val != null ? val : 1) * 100);
      var rout = document.createElement('span'); rout.className = 'set-range-val'; rout.textContent = rng.value + (def.unit || '');
      rng.addEventListener('input', function () {
        var n = parseInt(rng.value, 10);
        rout.textContent = n + (def.unit || '');
        setSetting(def.key, n / 100);
      });
      rng.addEventListener('change', function () { if (def.key === 'opacity') flushOpacitySave(); });
      rwrap.appendChild(rng); rwrap.appendChild(rout); ctrl.appendChild(rwrap);
    } else if (def.type === 'text') {
      var txt = document.createElement('input'); txt.type = 'text'; txt.value = val || ''; txt.placeholder = def.placeholder || '';
      txt.style.width = '240px';
      txt.addEventListener('change', function () { setSetting(def.key, txt.value.trim()); });
      ctrl.appendChild(txt);
    } else if (def.type === 'radio') {
      ctrl.className = 'set-radio-group';
      def.options.forEach(function (o) {
        var l = document.createElement('label'); l.className = 'set-radio';
        var r = document.createElement('input'); r.type = 'radio'; r.name = 'set_' + def.key; r.value = o[0]; r.checked = (val === o[0]);
        r.addEventListener('change', function () { if (r.checked) setSetting(def.key, o[0]); });
        l.appendChild(r);
        var sp = document.createElement('span'); sp.textContent = o[1]; l.appendChild(sp);
        ctrl.appendChild(l);
      });
    }
    row.appendChild(ctrl);
    return row;
  }

  var SETTINGS_TABS = [
    { id: 'appearance', label: tr('外观') },
    { id: 'editor', label: tr('编辑器') },
    { id: 'files', label: tr('文件') },
    { id: 'general', label: tr('常规') },
    { id: 'assoc', label: tr('文件关联') },
    { id: 'about', label: tr('关于') }
  ];

  var ASSOC_EXTS = ['.txt', '.md', '.markdown', '.log', '.ini', '.cfg', '.conf', '.json', '.xml', '.yaml', '.yml', '.toml', '.csv', '.html', '.htm', '.css', '.js', '.ts', '.py', '.rs', '.c', '.h', '.cpp', '.java', '.sql', '.bat', '.cmd', '.ps1'];

  function renderAssocBody(body) {
    // Right-click menu entry: per-user registry verb, applied as soon as it is toggled.
    var ctxWrap = document.createElement('label');
    ctxWrap.className = 'assoc-ctx';
    var ctxCb = document.createElement('input'); ctxCb.type = 'checkbox'; ctxCb.id = 'assocCtxToggle';
    var ctxTxt = document.createElement('span');
    ctxTxt.textContent = tr('在文件右键菜单中显示「用 rNotepad 打开」');
    ctxWrap.appendChild(ctxCb); ctxWrap.appendChild(ctxTxt);
    body.appendChild(ctxWrap);
    var ctxHint = document.createElement('p');
    ctxHint.className = 'assoc-note assoc-ctx-hint hidden';
    var ctxStatus = document.createElement('span'); ctxStatus.className = 'assoc-ctx-status';
    ctxHint.appendChild(ctxStatus);
    body.appendChild(ctxHint);
    var ctxTimer = null;
    function showCtxStatus(msg, clearMs) {
      ctxStatus.textContent = msg || '';
      ctxHint.classList.toggle('hidden', !msg);
      if (ctxTimer) { clearTimeout(ctxTimer); ctxTimer = null; }
      if (msg && clearMs) {
        ctxTimer = setTimeout(function () {
          ctxTimer = null;
          ctxStatus.textContent = '';
          ctxHint.classList.add('hidden');
        }, clearMs);
      }
    }
    var sep = document.createElement('div'); sep.className = 'assoc-sep';
    body.appendChild(sep);
    ctxCb.addEventListener('change', function () {
      var want = ctxCb.checked;
      showCtxStatus('');
      request('assocCtx', { on: want, lang: state.settings.lang, exts: ASSOC_EXTS }, function (res) {
        if (res && res.ok) {
          showCtxStatus(want ? tr('已添加右键菜单项') : tr('已移除右键菜单项'), 3200);
        } else {
          ctxCb.checked = !want;
          showCtxStatus(tr('右键菜单设置失败'));
        }
      });
    });

    var note = document.createElement('p');
    note.className = 'assoc-note';
    note.textContent = tr('勾选扩展名后点击「应用关联」，所选类型将直接用 rNotepad 打开。');
    body.appendChild(note);
    var actions = document.createElement('div'); actions.className = 'assoc-actions';
    var btnAll = document.createElement('button'); btnAll.className = 'btn'; btnAll.textContent = tr('全选');
    var btnNone = document.createElement('button'); btnNone.className = 'btn'; btnNone.textContent = tr('全不选');
    var btnApply = document.createElement('button'); btnApply.className = 'btn primary'; btnApply.textContent = tr('应用关联');
    var status = document.createElement('span'); status.className = 'assoc-note'; status.style.margin = '0 0 0 6px';
    actions.appendChild(btnAll); actions.appendChild(btnNone); actions.appendChild(btnApply); actions.appendChild(status);
    body.appendChild(actions);
    var grid = document.createElement('div'); grid.className = 'assoc-grid';
    body.appendChild(grid);
    var boxes = {};
    ASSOC_EXTS.forEach(function (ext) {
      var lab = document.createElement('label'); lab.className = 'assoc-item';
      var cb = document.createElement('input'); cb.type = 'checkbox';
      var sp = document.createElement('span'); sp.textContent = ext;
      lab.appendChild(cb); lab.appendChild(sp);
      grid.appendChild(lab);
      boxes[ext] = cb;
    });
    function refresh() {
      request('assocList', { exts: ASSOC_EXTS }, function (res) {
        var list = (res && res.list) || {};
        ASSOC_EXTS.forEach(function (ext) { if (boxes[ext]) boxes[ext].checked = !!list[ext]; });
        ctxCb.checked = !!(res && res.ctx);
      });
    }
    btnAll.addEventListener('click', function () { ASSOC_EXTS.forEach(function (e) { boxes[e].checked = true; }); });
    btnNone.addEventListener('click', function () { ASSOC_EXTS.forEach(function (e) { boxes[e].checked = false; }); });
    btnApply.addEventListener('click', function () {
      var on = ASSOC_EXTS.filter(function (e) { return boxes[e].checked; });
      status.textContent = tr('正在写入关联…');
      request('assocApply', { all: ASSOC_EXTS, on: on, lang: state.settings.lang }, function (res) {
        if (res && res.ok) {
          status.textContent = tr('已设为默认打开方式；请在 UAC 提示中确认以写入系统级关联…');
          setTimeout(function () { status.textContent = ''; refresh(); }, 3500);
        } else if (res && res.user) {
          status.textContent = tr('已设为当前用户的默认打开方式（未获得管理员权限，未写入系统级关联）');
          setTimeout(function () { status.textContent = ''; refresh(); }, 4000);
        } else {
          status.textContent = tr('关联写入失败');
        }
      });
    });
    refresh();
  }

  // ================= software update =================
  function updateErrorMessage(msg) {
    var code = msg && msg.code;
    var text;
    if (code === 'busy') text = tr('正在处理另一个更新任务');
    else if (code === 'network') text = tr('无法连接更新服务器');
    else if (code === 'http') text = tr('更新服务器返回错误');
    else if (code === 'parse') text = tr('无法解析更新信息');
    else if (code === 'no_asset') text = tr('未找到适用于当前系统的安装包');
    else if (code === 'download') text = tr('下载更新失败');
    else if (code === 'size') text = tr('下载文件大小不匹配');
    else if (code === 'extract') text = tr('解压更新包失败');
    else if (code === 'invalid_exe') text = tr('更新包中的程序无效');
    else if (code === 'apply') text = tr('无法替换当前程序文件');
    else if (code === 'no_update') text = tr('没有可安装的更新');
    else text = tr('更新失败');
    if (msg && msg.detail) text += ' (' + msg.detail + ')';
    return text;
  }

  function isAboutUpdateVisible() {
    return !!(aboutUpdateEls && aboutUpdateEls.btn && document.body.contains(aboutUpdateEls.btn));
  }

  function refreshAboutUpdate() {
    if (!aboutUpdateEls) return;
    var s = updateState;
    var text = tr('已是最新版本');
    var disabled = false;
    var hint = tr('点击检查更新');
    var cls = '';
    if (s.phase === 'checking') {
      text = tr('正在检查新版本…'); disabled = true; hint = ''; cls = 'busy';
    } else if (s.phase === 'downloading') {
      text = trf('正在下载更新… {0}%', Math.round(s.percent || 0)); disabled = true; hint = ''; cls = 'busy';
    } else if (s.phase === 'extracting') {
      text = tr('正在解压更新…'); disabled = true; hint = ''; cls = 'busy';
    } else if (s.phase === 'ready') {
      text = trf('新版本 {0} 已就绪，点击更新', 'v' + s.version); cls = 'ready';
    } else if (s.phase === 'applying') {
      text = tr('正在更新…'); disabled = true; hint = ''; cls = 'busy';
    } else if (s.phase === 'error') {
      text = tr('更新失败，点击重试'); cls = 'error'; hint = updateErrorMessage(s);
    }
    aboutUpdateEls.btn.textContent = text;
    aboutUpdateEls.btn.disabled = disabled;
    aboutUpdateEls.btn.className = 'about-update-pill' + (cls ? ' ' + cls : '');
    aboutUpdateEls.btn.title = hint || '';
  }

  function onUpdateEvent(msg) {
    var st = msg && msg.state;
    if (st === 'latest') {
      updateState = { phase: 'latest', version: msg.version || window.__version || '', tag: '', url: '', size: 0, percent: 0, code: '', detail: '' };
    } else if (st === 'available') {
      // A newer release is available: start downloading right away (no extra button).
      updateState = { phase: 'downloading', version: msg.version || '', tag: msg.tag || '', url: msg.url || '', size: msg.size || 0, percent: 0, code: '', detail: '' };
      refreshAboutUpdate();
      host({ cmd: 'updateDownload', url: msg.url || '', version: msg.version || '', tag: msg.tag || '', size: msg.size || 0 });
      return;
    } else if (st === 'downloading') {
      if (updateState.phase !== 'downloading') {
        updateState = { phase: 'downloading', version: updateState.version || '', tag: updateState.tag || '', url: updateState.url || '', size: updateState.size || 0, percent: 0, code: '', detail: '' };
      }
      updateState.percent = typeof msg.percent === 'number' ? msg.percent : 0;
    } else if (st === 'extracting') {
      updateState.phase = 'extracting';
    } else if (st === 'ready') {
      updateState = { phase: 'ready', version: msg.version || updateState.version || '', tag: msg.tag || updateState.tag || '', url: '', size: 0, percent: 100, code: '', detail: '' };
      refreshAboutUpdate();
      // Download finished: start updating immediately. Unsaved tabs still get a save prompt.
      beginUpdateInstall();
      return;
    } else if (st === 'error') {
      var wasApplying = updateState.phase === 'applying';
      var prevVersion = updateState.version || '';
      var prevTag = updateState.tag || '';
      if (wasApplying) {
        updateState = { phase: 'ready', version: prevVersion, tag: prevTag, url: '', size: 0, percent: 100, code: '', detail: '' };
        showErrorDialog(tr('更新失败'), updateErrorMessage(msg));
      } else {
        updateState = {
          phase: 'error', code: msg.code || '', detail: msg.detail || '',
          version: prevVersion, tag: prevTag, url: updateState.url || '', size: updateState.size || 0, percent: 0
        };
        if (!isAboutUpdateVisible()) showToast(updateErrorMessage(msg), 'err');
      }
    }
    refreshAboutUpdate();
  }

  function startUpdateCheck() {
    updateState = { phase: 'checking', version: '', tag: '', url: '', size: 0, percent: 0, code: '', detail: '' };
    refreshAboutUpdate();
    host({ cmd: 'updateCheck' });
  }

  function startUpdateDownload(s) {
    updateState = { phase: 'downloading', version: s.version, tag: s.tag, url: s.url, size: s.size, percent: 0, code: '', detail: '' };
    refreshAboutUpdate();
    host({ cmd: 'updateDownload', url: s.url, version: s.version, tag: s.tag, size: s.size });
  }

  function applyUpdateNow() {
    updateState = { phase: 'applying', version: updateState.version || '', tag: updateState.tag || '', url: '', size: 0, percent: 100, code: '', detail: '' };
    refreshAboutUpdate();
    flushDrafts(function () { host({ cmd: 'updateApply', session: sessionSnapshot() }); });
  }

  function saveAllAndUpdate(tabs) {
    saveAllThen(tabs, applyUpdateNow, function () {
      showToast(tr('已取消更新'));
      updateState = { phase: 'ready', version: updateState.version || '', tag: updateState.tag || '', url: '', size: 0, percent: 100, code: '', detail: '' };
      refreshAboutUpdate();
    });
  }

  function beginUpdateInstall() {
    var dirtyTabs = state.tabs.filter(function (t) { return t.dirty; });
    if (!dirtyTabs.length) { applyUpdateNow(); return; }
    showDialog({
      title: tr('是否保存更改并更新？'), body: tr('有未保存的更改，更新前需要先保存。'),
      buttons: [
        { label: tr('全部保存并更新'), primary: true, onClick: function () { saveAllAndUpdate(dirtyTabs); } },
        { label: tr('放弃并更新'), onClick: function () { applyUpdateNow(); } },
        { label: tr('取消'), onClick: function () { showToast(tr('已取消更新')); } }
      ]
    });
  }

  function onAboutUpdateClick() {
    var s = updateState;
    if (s.phase === 'checking' || s.phase === 'downloading' || s.phase === 'extracting' || s.phase === 'applying') return;
    if (s.phase === 'ready') { beginUpdateInstall(); return; }
    if (s.phase === 'error' && s.url) { startUpdateDownload(s); return; }
    startUpdateCheck();
  }

  function openSettings(startTab) {
    var modal = document.createElement('div');
    modal.className = 'modal settings';
    var nav = document.createElement('div'); nav.className = 'settings-nav';
    nav.innerHTML = '<div class="settings-nav-title">' + escapeHtml(tr('设置')) + '</div>';
    var body = document.createElement('div'); body.className = 'settings-body';
    var current = startTab || 'appearance';
    var navItems = {};

    function renderBody() {
      body.innerHTML = '';
      aboutUpdateEls = null;
      if (current === 'assoc') { renderAssocBody(body); return; }
      if (current === 'about') {
        var h = document.createElement('h2'); h.textContent = tr('关于 rNotepad'); body.appendChild(h);
        var about = document.createElement('div'); about.className = 'about';
        var GLYPH = '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
          '<path d="M8 2v4m4-4v4m4-4v4"/><rect width="16" height="18" x="4" y="4" rx="2"/><path d="M8 10h6m-6 4h8m-8 4h5"/></svg>';
        var REPO = 'https://github.com/0x7c13/Notepads';
        var PROJECT_URL = 'https://github.com/CNKM/rNotepad';
        about.innerHTML =
          '<div class="about-head">' +
            '<div class="about-logo">' + GLYPH + '</div>' +
            '<div class="about-head-text">' +
              '<div class="about-title">rNotepad <span class="about-ver">v' + escapeHtml(window.__version || '0.0.0') + '</span><button class="about-update-pill" id="aboutUpdateBtn" type="button"></button></div>' +
              '<div class="about-sub">' + escapeHtml(tr('轻量文本与 Markdown 编辑器 · Rust + WebView2')) + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="about-grid">' +
            '<div class="about-card">' +
              '<div class="about-card-title">' + escapeHtml(tr('作者')) + '</div>' +
              '<div class="about-card-body">PeerLessSoul</div>' +
            '</div>' +
            '<div class="about-card">' +
              '<div class="about-card-title">' + escapeHtml(tr('项目主页')) + '</div>' +
              '<div class="about-card-body"><a class="about-link" href="' + PROJECT_URL + '">' + escapeHtml(PROJECT_URL) + '</a></div>' +
            '</div>' +
          '</div>' +
          '<div class="about-section-title">' + escapeHtml(tr('说明')) + '</div>' +
          '<ul class="about-list">' +
            '<li>' + escapeHtml(tr('Markdown 阅读、就地编辑、分屏编辑的交互参考 mdview')) + '</li>' +
            '<li>' + trf('多标签、查找替换、编码与行尾、会话恢复等基础功能参考 {0}', '<a class="about-link" href="' + REPO + '">Notepads</a>') + '</li>' +
            '<li>' + escapeHtml(tr('界面与文件图标来自 Lucide 图标库')) + '</li>' +
          '</ul>';
        Array.prototype.forEach.call(about.querySelectorAll('.about-link'), function (a) {
          a.addEventListener('click', function (e) {
            e.preventDefault();
            host({ cmd: 'openExternal', url: a.getAttribute('href') });
          });
        });
        aboutUpdateEls = { btn: about.querySelector('#aboutUpdateBtn') };
        aboutUpdateEls.btn.addEventListener('click', onAboutUpdateClick);
        body.appendChild(about);
        refreshAboutUpdate();
        return;
      }
      var defs = settingsDefs(current);
      defs.forEach(function (d) {
        if (d.group) {
          var g = document.createElement('div'); g.className = 'set-group-title'; g.textContent = d.group; body.appendChild(g);
          return;
        }
        body.appendChild(buildSettingRow(d));
      });
    }

    SETTINGS_TABS.forEach(function (t) {
      var it = document.createElement('div');
      it.className = 'settings-nav-item' + (t.id === current ? ' active' : '');
      it.setAttribute('data-tab', t.id);
      it.textContent = tr(t.label);
      it.addEventListener('click', function () {
        current = t.id;
        for (var k in navItems) navItems[k].classList.remove('active');
        it.classList.add('active');
        renderBody();
      });
      navItems[t.id] = it;
      nav.appendChild(it);
    });
    modal.appendChild(nav);
    modal.appendChild(body);
    renderBody();
    openModal(modal, true);
  }

  // ================= fullscreen =================
  // True borderless fullscreen covering the taskbar; Rust uses a topmost monitor-sized
  // window instead of tao's fullscreen style rewrite so the DWM blur survives later
  // maximize/restore transitions.
  function toggleFullscreen() {
    state.fullscreen = !state.fullscreen;
    document.body.classList.toggle('fullscreen', state.fullscreen);
    host({ cmd: 'toggleFullscreen', on: state.fullscreen });
    if (state.fullscreen) showToast(tr('按 F11 退出全屏'));
  }

  // ================= session snapshot =================
  var SESSION_EMBED_MAX = 200000;

  function tabNeedsDraft(t) {
    if (t._draftLoading) return true;
    if (t.kind === 'binary' || t.bigText) return false;
    if (t.path && !t.dirty) return false;
    return t.text.length > SESSION_EMBED_MAX;
  }

  function ensureDraftId(t) {
    if (!t._draftId) t._draftId = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    return t._draftId;
  }

  function releaseTabDraft(tab) {
    if (!tab || !tab._draftId) return;
    var id = tab._draftId;
    tab._draftId = null;
    tab._draftSavedText = null;
    tab._draftLoading = false;
    host({ cmd: 'sessionDraftDelete', id: id });
  }

  function flushDrafts(cb) {
    var pending = [];
    state.tabs.forEach(function (t) {
      if (!t._draftId || t._draftLoading) return;
      if (!tabNeedsDraft(t)) return;
      if (t._draftSavedText === t.text) return;
      pending.push(t);
    });
    if (!pending.length) { cb(); return; }
    var left = pending.length;
    pending.forEach(function (t) {
      var id = t._draftId;
      var text = t.text;
      request('sessionDraftSave', { id: id, text: text }, function (res) {
        if (res && res.type === 'sessionDraft' && res.ok) {
          if (t._draftId === id) t._draftSavedText = text;
          else host({ cmd: 'sessionDraftDelete', id: id });
        }
        if (--left === 0) cb();
      });
    });
  }

  function sessionSnapshot() {
    if (!state.settings.rememberFiles) return null;
    try {
      var data = {
        active: state.tabs.findIndex(function (t) { return t.id === state.activeId; }),
        tabs: state.tabs.map(function (t) {
          var o = { path: t.path, name: t.name, kind: t.kind, encoding: t.encoding, lineEnding: t.lineEnding, zoom: t.zoom };
          // Large dirty text is kept in a per-tab draft file instead of bloating the
          // session JSON on every debounce tick. Binary tabs are never restored from a
          // session (unsaved hex edits stay out of session snapshots).
          if (tabNeedsDraft(t)) {
            o.draftId = ensureDraftId(t);
          } else {
            if (t._draftId) releaseTabDraft(t);
            if (!t.path || (t.dirty && t.kind !== 'binary' && t.text.length <= SESSION_EMBED_MAX)) o.text = t.text;
          }
          return o;
        })
      };
      return JSON.stringify(data);
    } catch (e) { return null; }
  }
  var saveSession = function () {
    var s = sessionSnapshot();
    if (s == null) return;
    flushDrafts(function () { storeSet('rnotepad.session.v1', s); });
  };
  var scheduleSessionSave = debounce(function () { saveSession(); }, 500);

  function loadDraftIntoTab(tab, draftId) {
    if (!tab || tab._draftId !== draftId) return;
    tab._draftLoading = true;
    request('sessionDraftLoad', { id: draftId }, function (res) {
      if (state.tabs.indexOf(tab) < 0) return;
      if (tab._draftId !== draftId) return;
      tab._draftLoading = false;
      if (res && res.type === 'sessionDraftData' && typeof res.text === 'string') {
        if (tab.bigText || tab.kind === 'binary') { releaseTabDraft(tab); return; }
        tab.text = res.text;
        tab.loaded = true;
        tab._draftSavedText = res.text;
        recomputeDirty(tab);
        if (!tab.dirty) releaseTabDraft(tab);
        if (tab.id === state.activeId) applyTabToUi(); else renderTabs();
        scheduleSessionSave();
      } else {
        tab._draftId = null;
        tab._draftSavedText = null;
        if (!tab.loaded && !tab.path) {
          tab.loaded = true;
          if (tab.id === state.activeId) applyTabToUi();
        }
      }
    });
  }

  function restoreDraftAsUntitled(o, draftId) {
    var t2 = createTabObject({
      path: null, name: o.name || 'untitled.txt', kind: o.kind || 'text', text: '',
      encoding: o.encoding, lineEnding: o.lineEnding, zoom: o.zoom || 1, loaded: true
    });
    t2.restored = true;
    t2._draftId = draftId;
    t2._draftLoading = true;
    state.tabs.push(t2);
    if (!state.activeId) state.activeId = t2.id;
    if (t2.id === state.activeId) { renderTabs(); applyTabToUi(); } else renderTabs();
    loadDraftIntoTab(t2, draftId);
  }

  function restoreSession(raw) {
    if (!raw) return false;
    var data;
    try { data = JSON.parse(raw); } catch (e) { return false; }
    if (!data || !data.tabs || !data.tabs.length) return false;
    data.tabs.forEach(function (o) {
      var hasDraft = !!o.draftId;
      var tab = createTabObject({
        path: o.path, name: o.name, kind: o.kind, text: o.text, encoding: o.encoding, lineEnding: o.lineEnding,
        zoom: o.zoom || 1, loaded: o.text != null || (!o.path && !hasDraft)
      });
      tab.restored = true;
      state.tabs.push(tab);
      if (hasDraft) {
        tab._draftId = o.draftId;
        tab._draftLoading = true;
        if (o.path) {
          readFileForTab(tab, null, function (ok) {
            if (!ok) {
              if (state.tabs.indexOf(tab) < 0) restoreDraftAsUntitled(o, o.draftId);
              return;
            }
            loadDraftIntoTab(tab, o.draftId);
          });
        } else {
          loadDraftIntoTab(tab, o.draftId);
        }
      } else if (o.path && o.text == null) readFileForTab(tab);
    });
    var idx = data.active >= 0 && data.active < state.tabs.length ? data.active : 0;
    state.activeId = state.tabs[idx].id;
    renderTabs();
    applyTabToUi();
    scrollActiveTabIntoView();
    return true;
  }

  function onInit(paths) {
    // "记忆打开的文件" applies to every window: when a file is clicked in Explorer (or
    // passed on the command line) the tabs left open last time are restored first and
    // the clicked file is added as the active tab next to them.
    var finish = function(raw) {
      var restored = state.settings.rememberFiles && restoreSession(raw);
      if (paths && paths.length) { openPaths(paths); return; }
      if (!restored) newUntitledTab(true);
    };
    if (state.settings.rememberFiles) {
      request('loadSession', {}, function (res) {
        finish(res && res.type === 'sessionData' && typeof res.session === 'string' ? res.session : null);
      });
    } else {
      finish(null);
    }
  }

  // ================= app close =================
  // Hand the latest session snapshot to Rust with the close command so exiting needs only
  // one IPC round trip and one store write (the debounced save may still be pending).
  function closeWindowNow() {
    if (state._closing) return;
    state._closing = true;
    flushDrafts(function () {
      var s = sessionSnapshot();
      host({ cmd: 'closeWindow', session: s });
    });
  }
  window.__confirmClose = function () {
    var dirtyTabs = state.tabs.filter(function (t) { return t.dirty; });
    if (!dirtyTabs.length) { closeWindowNow(); return; }
    showDialog({
      title: tr('是否保存更改？'), body: tr('有未保存的更改。'),
      buttons: [
        { label: tr('全部保存并退出'), primary: true, onClick: function () { saveAllAndExit(dirtyTabs); } },
        { label: tr('放弃并退出'), onClick: function () { closeWindowNow(); } },
        { label: tr('取消'), onClick: function () {} }
      ]
    });
  };
  function saveAllAndExit(tabs) {
    saveAllThen(tabs, closeWindowNow, function () { showToast(tr('已取消退出')); });
  }

  // ================= external modification polling =================
  setInterval(function () {
    state.tabs.forEach(function (tab) {
      if (!tab.path || tab._saving || tab._statBusy) return;
      tab._statBusy = true;
      request('stat', { path: tab.path }, function (res) {
        tab._statBusy = false;
        if (res.type !== 'stat') return;
        tab._diskMtime = res.mtime || 0;
        if (!res.exists) {
          if (!tab.ignoreMissing && tab.external !== 'missing') { tab.external = 'missing'; if (tab.id === state.activeId) updateStatusBar(); }
          return;
        }
        tab.ignoreMissing = false;
        if (tab.mtime && res.mtime && res.mtime !== tab.mtime && res.mtime !== tab.ignoreMtime) {
          if (tab.external !== 'changed') { tab.external = 'changed'; if (tab.id === state.activeId) updateStatusBar(); }
        } else if (tab.external) {
          tab.external = null;
          if (tab.id === state.activeId) updateStatusBar();
        }
      });
    });
  }, 2000);

  // ================= keyboard =================
  document.addEventListener('keydown', function (ev) {
    var ctrl = ev.ctrlKey || ev.metaKey;
    var key = ev.key;

    if (!modalLayer.classList.contains('hidden')) {
      if (key === 'Escape') {
        ev.preventDefault();
        if (modalCancelAction) { var cancelAct = modalCancelAction; cancelAct(); }
        else if (modalDismissible) closeModal();
        return;
      }
      if (key === 'Enter' && modalPrimaryAction) {
        var ae = document.activeElement;
        if (ae && ae.tagName === 'BUTTON' && modalLayer.contains(ae)) return;
        ev.preventDefault();
        var primaryAct = modalPrimaryAction;
        primaryAct();
        return;
      }
      return;
    }
    // Paged hex editing keys typed while nothing is focused (e.g. right after opening the
    // file, before any click) still reach the viewer.
    if (ev.target === document.body || ev.target === document.documentElement) {
      var thk = activeTab();
      if (thk && thk.big && thk.hex) {
        var hk = ev.key;
        var hexPlain = !ev.ctrlKey && !ev.metaKey && !ev.altKey && ((hk.length === 1 && /^[0-9a-fA-F]$/.test(hk)) || hk === 'ArrowUp' || hk === 'ArrowDown' || hk === 'ArrowLeft' || hk === 'ArrowRight' || hk === 'PageUp' || hk === 'PageDown' || hk === 'Home' || hk === 'End' || hk === ' ');
        var hexCtrl = ev.ctrlKey && !ev.altKey && (/^[vVzZyYac]$/.test(hk) || hk === 'Home' || hk === 'End');
        if (hexPlain || hexCtrl) { handleHexScrollKey(ev); return; }
      }
      if (thk && thk.bigText && thk.tx) {
        var bk = ev.key;
        var btPlain = !ev.ctrlKey && !ev.metaKey && !ev.altKey && (bk === 'ArrowUp' || bk === 'ArrowDown' || bk === 'PageUp' || bk === 'PageDown' || bk === 'Home' || bk === 'End' || bk === ' ');
        var btCtrl = ev.ctrlKey && !ev.altKey && (/^[acAC]$/.test(bk) || bk === 'Home' || bk === 'End');
        if (btPlain || btCtrl) { handleBigTextKey(ev); return; }
      }
    }
    if (key === 'F11') { ev.preventDefault(); toggleFullscreen(); return; }
    if (ctrl && (key === 'n' || key === 'N' || key === 't' || key === 'T')) { ev.preventDefault(); newUntitledTab(true); return; }
    if (ctrl && (key === 'w' || key === 'W')) { ev.preventDefault(); var tw = activeTab(); if (tw) closeTab(tw.id); return; }
    if (ctrl && key === 'Tab') { ev.preventDefault(); cycleTab(ev.shiftKey ? -1 : 1); return; }
    if (ctrl && !ev.shiftKey && !ev.altKey && key >= '1' && key <= '9') {
      ev.preventDefault();
      var idx = parseInt(key, 10) - 1;
      if (state.tabs[idx]) activateTab(state.tabs[idx].id);
      return;
    }
    if (ctrl && (key === 'o' || key === 'O')) { ev.preventDefault(); host({ cmd: 'open', lang: state.settings.lang }); return; }
    if (ctrl && ev.shiftKey && (key === 's' || key === 'S')) { ev.preventDefault(); var ts = activeTab(); if (ts) saveTab(ts, { saveAs: true }); return; }
    if (ctrl && (key === 's' || key === 'S')) { ev.preventDefault(); var t2 = activeTab(); if (t2) saveTab(t2); return; }
    if (ctrl && (key === 'f' || key === 'F')) { ev.preventDefault(); openFindBar(false); return; }
    if (ctrl && (key === 'h' || key === 'H')) { ev.preventDefault(); openFindBar(true); return; }
    if (ctrl && (key === 'g' || key === 'G')) { ev.preventDefault(); openGotoBar(); return; }
    if (ctrl && (key === '+' || key === '=')) { ev.preventDefault(); var t3 = activeTab(); if (t3) zoomTab(t3, 0.1); return; }
    if (ctrl && (key === '-' || key === '_')) { ev.preventDefault(); var t4 = activeTab(); if (t4) zoomTab(t4, -0.1); return; }
    if (ctrl && key === '0') { ev.preventDefault(); var t5 = activeTab(); if (t5) setZoom(t5, 1); return; }
    if (ctrl && (key === 'l' || key === 'L')) { ev.preventDefault(); var t6 = activeTab(); if (t6 && t6.kind === 'text') { t6.rtl = false; applyEditorStyle(t6); } return; }
    if (ctrl && (key === 'r' || key === 'R')) { ev.preventDefault(); var t7 = activeTab(); if (t7 && t7.kind === 'text') { t7.rtl = true; applyEditorStyle(t7); } return; }
    if (ev.altKey && (key === 'p' || key === 'P')) { ev.preventDefault(); toggleMdSplit(); return; }
    if (ev.altKey && (key === 'd' || key === 'D')) { ev.preventDefault(); var t8 = activeTab(); if (t8) openDiffViewer(t8); return; }
    if (ev.altKey && (key === 'r' || key === 'R')) { if (findState.open && findState.replace) { ev.preventDefault(); replaceOne(); } return; }
    if (ctrl && ev.altKey && key === 'Enter') { if (findState.open && findState.replace) { ev.preventDefault(); replaceAll(); } return; }
    if (key === 'F3') {
      var tab9 = activeTab();
      if (tab9 && isRichKind(tab9.kind)) { ev.preventDefault(); setMdMode(tab9.mode === 'split' ? 'viewer' : 'split'); return; }
      if (tab9 && isTextLike(tab9.kind)) {
        ev.preventDefault();
        if (findBarEl.classList.contains('hidden')) openFindBar(false);
        else findNext(ev.shiftKey ? -1 : 1);
        return;
      }
      return;
    }
    if (key === 'F2') {
      var tab10 = activeTab();
      if (tab10 && isRichKind(tab10.kind)) { ev.preventDefault(); setMdMode(tab10.mode === 'inplace' ? 'viewer' : 'inplace'); }
      return;
    }
    if (key === 'Escape') {
      if (!ctxMenuEl.classList.contains('hidden') || !mainMenuEl.classList.contains('hidden')) { hideMenus(); return; }
      if (!findBarEl.classList.contains('hidden')) { ev.preventDefault(); closeFindBar(); return; }
      if (!gotoBarEl.classList.contains('hidden')) { ev.preventDefault(); gotoBarEl.classList.add('hidden'); return; }
      if (state.editingBlock) { ev.preventDefault(); cancelBlockEdit(); return; }
      var tab11 = activeTab();
      if (tab11 && isRichKind(tab11.kind) && tab11.mode !== 'viewer') { ev.preventDefault(); setMdMode('viewer'); return; }
      return;
    }
  }, true);

  // ================= toolbar / misc buttons =================
  btnNewTab.addEventListener('click', function () { newUntitledTab(true); });
  btnTabList.addEventListener('click', function (ev) {
    ev.stopPropagation();
    var wasOpen = !ctxMenuEl.classList.contains('hidden');
    hideMenus();
    if (wasOpen) return; // second click on the ▼ button closes the list again
    var r = btnTabList.getBoundingClientRect();
    showTabListMenu(r.left, r.bottom + 4);
  });
  btnMenu.addEventListener('click', function (ev) {
    ev.stopPropagation();
    var wasOpen = !mainMenuEl.classList.contains('hidden');
    hideMenus();
    if (wasOpen) return; // second click on the menu button closes the menu again
    var r = btnMenu.getBoundingClientRect();
    showMainMenu(r.left, r.bottom + 4);
  });
  // frameless window edge resize handles (WebView2 child covers the native border)
  var resizeHandlesEl = $('resizeHandles');
  if (resizeHandlesEl) {
    resizeHandlesEl.addEventListener('mousedown', function (ev) {
      if (ev.button !== 0 || state.maximized || state.fullscreen) return;
      var handle = ev.target && ev.target.closest ? ev.target.closest('.rz') : null;
      if (!handle) return;
      ev.preventDefault();
      ev.stopPropagation();
      host({ cmd: 'windowStartResize', dir: handle.getAttribute('data-dir') });
    });
  }
  // frameless window controls & titlebar drag
  $('winMin').addEventListener('click', function () { host({ cmd: 'windowMinimize' }); });
  $('winMax').addEventListener('click', function () { host({ cmd: 'windowToggleMaximize' }); });
  $('winClose').addEventListener('click', function () { window.__confirmClose(); });
  var topbarEl = $('topbar');
  function isTopbarControl(t) {
    return !!(t && t.closest && t.closest('button, .tab, input, select, textarea, a, #winControls'));
  }
  topbarEl.addEventListener('mousedown', function (ev) {
    if (ev.button !== 0 || ev.detail > 1 || state.fullscreen) return;
    if (isTopbarControl(ev.target)) return;
    host({ cmd: 'windowDrag' });
  });
  topbarEl.addEventListener('dblclick', function (ev) {
    if (isTopbarControl(ev.target)) return;
    host({ cmd: 'windowToggleMaximize' });
  });

  // splitter drag
  splitterEl.addEventListener('mousedown', function (ev) {
    ev.preventDefault();
    var startX = ev.clientX;
    var startW = mdSourcePane.getBoundingClientRect().width;
    var mainW = mainEl.getBoundingClientRect().width;
    function onMove(e2) {
      var w = startW + (e2.clientX - startX);
      w = Math.max(160, Math.min(mainW - 220, w));
      mdSourcePane.style.flex = '0 0 ' + w + 'px';
      scheduleSourceHl();
    }
    function onUp() {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });

  window.addEventListener('resize', debounce(function () {
    var tab = activeTab();
    if (tab && isTextLike(tab.kind)) {
      if (tab.big) applyHexStyle(tab);
      else if (tab.bigText) applyBigTextStyle(tab);
      scheduleGutterUpdate();
      updateCurrentLine();
    }
    updateTabOverflow();
  }, 150));

  // ================= init =================
  function init() {
    loadSettings();
    applyI18n();
    applyUiFont();
    applyTheme();
    applyOpacity(state.settings.opacity);
    buildMdToolbar();
    renderTabs();
    applyTabToUi();
    updateStatusBar();
    host({ cmd: 'ready' });
  }

  init();
})();
