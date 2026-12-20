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
