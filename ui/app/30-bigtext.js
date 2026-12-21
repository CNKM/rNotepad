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

  // Upper bound of a single glyph's advance width for the editor font, used to skip lines
  // that cannot wrap without touching the DOM. `wide` covers CJK / emoji glyphs.
  var charWidthCache = { key: '', ascii: 8, wide: 16 };
  function editorCharWidths() {
    var cs = getComputedStyle(textEditor);
    var key = [cs.fontFamily, cs.fontSize, cs.fontWeight, cs.fontStyle, cs.letterSpacing].join('|');
    if (charWidthCache.key === key) return charWidthCache;
    var cv = editorCharWidths._c || (editorCharWidths._c = document.createElement('canvas'));
    var ctx = cv.getContext('2d');
    ctx.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    var sample = 'WM@#%&08mgiw', ascii = 0;
    for (var i = 0; i < sample.length; i++) ascii = Math.max(ascii, ctx.measureText(sample.charAt(i)).width);
    var ls = (cs.letterSpacing && cs.letterSpacing !== 'normal') ? (parseFloat(cs.letterSpacing) || 0) : 0;
    var fs = parseFloat(cs.fontSize) || 14;
    charWidthCache = { key: key, ascii: Math.max(1, ascii + ls), wide: Math.max(ascii + ls, fs * 1.5 + ls) };
    return charWidthCache;
  }

  // Wrapped heights (px) for every line in `lines`. Lines whose upper-bound width fits the
  // editor stay at one line height; only candidate lines are laid out in the hidden mirror,
  // so huge files with short lines cost almost nothing.
  function measureLineHeights(lines) {
    var n = lines.length, lh = editorMetrics.lineHeight, out = new Array(n), i;
    var width = editorContentWidth();
    if (width <= 0) { for (i = 0; i < n; i++) out[i] = lh; return out; }
    var cw = editorCharWidths();
    var limit = width - 2;
    var idx = [];
    for (i = 0; i < n; i++) {
      var line = lines[i];
      out[i] = lh;
      if (!line) continue;
      if (line.length * cw.ascii < limit) {
        if (!/[^\t\x20-\x7e]/.test(line)) continue; // narrow ASCII only: cannot wrap
        var est = 0;
        for (var k = 0; k < line.length && est < limit; k++) {
          var c = line.charCodeAt(k);
          est += c === 9 ? cw.ascii * 4 : (c >= 0x20 && c < 0x7f ? cw.ascii : cw.wide);
        }
        if (est < limit) continue;
      }
      idx.push(i);
    }
    if (idx.length) {
      measureMirror.style.width = width + 'px';
      var html = '';
      for (i = 0; i < idx.length; i++) html += '<div>' + escapeHtml(lines[idx[i]]) + '</div>';
      measureMirror.innerHTML = html;
      var children = measureMirror.children;
      for (i = 0; i < idx.length; i++) out[idx[i]] = Math.max(lh, children[i].offsetHeight);
      measureMirror.innerHTML = '';
    }
    return out;
  }

  function gutterMetricsKey(tab, wrap, width) {
    var s = state.settings;
    return [wrap ? 1 : 0, width, editorMetrics.lineHeight, s.fontSize, tab.zoom || 1,
            s.fontFamily || '', s.fontWeight || '', s.fontStyle || ''].join('|');
  }

  var gutterVirtual = false;
  var gutterWinFirst = -1, gutterWinLast = -1;
  var gutterDomTabId = null, gutterDomKey = '';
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
    var n = gutterLineCount(tab);
    var lh = editorMetrics.lineHeight;
    if (tab.bigText || tab.big) {
      // Paged views have fixed-height rows of their own; no wrapped-line metrics needed.
      editorMetrics.heights = null;
      editorMetrics.prefix = null;
      gutterVirtual = true;
      gutterWinFirst = -1; gutterWinLast = -1;
      tab._gutter = null;
      gutterDomTabId = null;
      gutterDomKey = '';
      applyGutterWidth(n, tab);
      if (s.lineNumbers) {
        renderGutterWindow(true);
        syncGutterScroll();
      }
      updateCurrentLine();
      return;
    }
    var lines = tab.text.split('\n');
    var wrap = !!(s.wordWrap && tab.kind !== 'binary');
    var width = wrap ? editorContentWidth() : 0;
    var key = gutterMetricsKey(tab, wrap, width);
    // Large files keep a windowed gutter DOM, but wrapped-line metrics are tracked for
    // every size so highlighting, the current-line bar and scroll-to-line stay aligned
    // when long lines wrap.
    gutterVirtual = n > 3000;
    applyGutterWidth(n, tab);
    var cache = tab._gutter;
    var domOk = !!(cache && cache.key === key && cache.lines.length === lines.length
      && gutterDomTabId === tab.id && gutterDomKey === key
      && (gutterVirtual ? lineGutterInner.children.length > 0 : lineGutterInner.children.length === lines.length)
      && (!wrap || (cache.heights && cache.prefix)));
    if (domOk) {
      if (!wrap) {
        // Gutter rows have fixed height, so content edits that keep the line count do
        // not require rebuilding or re-measuring anything.
        cache.lines = lines;
        editorMetrics.heights = null;
        editorMetrics.prefix = null;
        scheduleTextHl();
        if (!s.lineNumbers) { gutterDomTabId = null; gutterDomKey = ''; gutterWinFirst = -1; gutterWinLast = -1; updateCurrentLine(); return; }
        if (gutterVirtual) renderGutterWindow(false);
        syncGutterScroll();
        updateCurrentLine();
        return;
      }
      var first = 0;
      while (first < lines.length && cache.lines[first] === lines[first]) first++;
      if (first === lines.length) {
        editorMetrics.heights = cache.heights;
        editorMetrics.prefix = cache.prefix;
        scheduleTextHl();
        if (!s.lineNumbers) { gutterDomTabId = null; gutterDomKey = ''; gutterWinFirst = -1; gutterWinLast = -1; updateCurrentLine(); return; }
        if (gutterVirtual) renderGutterWindow(false);
        syncGutterScroll();
        updateCurrentLine();
        return;
      }
      var last = lines.length - 1;
      while (last > first && cache.lines[last] === lines[last]) last--;
      // Only the edited lines can change wrapped height; re-measure that slice and patch
      // their gutter rows instead of rebuilding thousands of DOM nodes on every keystroke.
      var changedHeights = measureLineHeights(lines.slice(first, last + 1));
      var heights = cache.heights;
      var prefix = cache.prefix;
      var children = lineGutterInner.children;
      for (var c = 0; c < changedHeights.length; c++) {
        var hi = first + c;
        heights[hi] = changedHeights[c];
        if (!gutterVirtual && children[hi]) {
          children[hi].style.height = heights[hi] + 'px';
          children[hi].style.lineHeight = lh + 'px';
        }
      }
      for (var p = first; p < lines.length; p++) prefix[p + 1] = prefix[p] + heights[p];
      cache.lines = lines;
      editorMetrics.heights = heights;
      editorMetrics.prefix = prefix;
      scheduleTextHl();
      if (!s.lineNumbers) { gutterDomTabId = null; gutterDomKey = ''; gutterWinFirst = -1; gutterWinLast = -1; updateCurrentLine(); return; }
      if (gutterVirtual) renderGutterWindow(true);
      syncGutterScroll();
      updateCurrentLine();
      return;
    }
    var heights2 = wrap ? measureLineHeights(lines) : null;
    editorMetrics.heights = heights2;
    var prefix2 = null;
    if (heights2) {
      prefix2 = new Array(lines.length + 1);
      prefix2[0] = 0;
      for (var i = 0; i < heights2.length; i++) prefix2[i + 1] = prefix2[i] + heights2[i];
    }
    editorMetrics.prefix = prefix2;
    tab._gutter = { key: key, lines: lines, heights: heights2, prefix: prefix2 };
    scheduleTextHl();
    if (!s.lineNumbers) {
      gutterDomTabId = null; gutterDomKey = ''; gutterWinFirst = -1; gutterWinLast = -1;
      updateCurrentLine();
      return;
    }
    gutterDomTabId = tab.id;
    gutterDomKey = key;
    if (gutterVirtual) {
      gutterWinFirst = -1; gutterWinLast = -1;
      renderGutterWindow(true);
    } else {
      var parts = [];
      if (heights2) {
        for (var a = 0; a < lines.length; a++) parts.push('<div class="ln" data-line="' + a + '" style="height:' + heights2[a] + 'px;line-height:' + lh + 'px">' + (a + 1) + '</div>');
      } else {
        for (var b = 0; b < lines.length; b++) parts.push('<div class="ln" data-line="' + b + '" style="height:' + lh + 'px;line-height:' + lh + 'px">' + (b + 1) + '</div>');
      }
      lineGutterInner.innerHTML = parts.join('');
      gutterWinFirst = -1; gutterWinLast = -1;
    }
    syncGutterScroll();
    updateCurrentLine();
  }

  // Windowed gutter for large files: renders a window of line numbers around the
  // viewport and keeps it until scrolling leaves that window (hysteresis). Rows are
  // positioned purely through the #lineGutterInner transform — no spacer elements, which
  // would hit Blink's maximum element height on huge files. With word wrap on, rows carry
  // their wrapped height and the window is located through the prefix-sum table.
  function renderGutterWindow(force) {
    var tab = activeTab();
    if (!tab || !isTextLike(tab.kind) || !gutterVirtual) return;
    var sc = gutterScroller();
    var n = gutterLineCount(tab);
    var lh = editorMetrics.lineHeight;
    var heights = editorMetrics.heights, prefix = editorMetrics.prefix;
    var usePrefix = !!(heights && prefix && prefix.length > n);
    var vTop = gutterVirtualTop() - editorMetrics.padTop;
    var needFirst, needLast;
    if (usePrefix) {
      var lo = 0, hi = n - 1;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (prefix[mid + 1] > vTop) hi = mid; else lo = mid + 1; }
      var lo2 = 0, hi2 = n - 1, vBot = vTop + sc.clientHeight;
      while (lo2 < hi2) { var mid2 = (lo2 + hi2 + 1) >> 1; if (prefix[mid2] < vBot) lo2 = mid2; else hi2 = mid2 - 1; }
      needFirst = Math.max(0, lo - 2);
      needLast = Math.min(n - 1, lo2 + 2);
    } else {
      var topLine = Math.max(0, Math.floor(vTop / lh));
      var visLines = Math.ceil(sc.clientHeight / lh) + 2;
      needFirst = Math.max(0, topLine - 2);
      needLast = Math.min(n - 1, topLine + visLines + 2);
    }
    if (!force && gutterWinFirst >= 0 && lineGutterInner.children.length && needFirst >= gutterWinFirst && needLast <= gutterWinLast) return;
    var first = Math.max(0, needFirst - GUTTER_OVERSCAN);
    var last = Math.min(n - 1, needLast + GUTTER_OVERSCAN);
    var parts = [];
    for (var a = first; a <= last; a++) {
      var h = usePrefix ? heights[a] : lh;
      parts.push('<div class="ln" data-line="' + a + '" style="height:' + h + 'px;line-height:' + lh + 'px">' + (a + 1) + '</div>');
    }
    lineGutterInner.innerHTML = parts.join('');
    gutterWinFirst = first; gutterWinLast = last;
    syncGutterScroll();
    updateCurrentLine();
  }

  function syncGutterScroll() {
    var off = 0;
    if (gutterVirtual && gutterWinFirst >= 0) {
      var pre = editorMetrics.prefix;
      off = (pre && editorMetrics.heights && pre.length > gutterWinFirst)
        ? pre[gutterWinFirst] : gutterWinFirst * editorMetrics.lineHeight;
    }
    lineGutterInner.style.transform = 'translateY(' + (editorMetrics.padTop - gutterVirtualTop() + off) + 'px)';
  }
