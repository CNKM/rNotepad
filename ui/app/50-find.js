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
