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
