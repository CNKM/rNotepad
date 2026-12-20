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

  var editorScrollRaf = 0;
  textEditor.addEventListener('scroll', function () {
    var tab = activeTab();
    if (!tab || !isTextLike(tab.kind)) return;
    tab.scrollTop = textEditor.scrollTop;
    if (editorScrollRaf) return;
    editorScrollRaf = requestAnimationFrame(function () {
      editorScrollRaf = 0;
      var t = activeTab();
      if (!t || !isTextLike(t.kind)) return;
      syncGutterScroll();
      if (hlLayer) syncHlScroll(textEditor, hlLayer);
      if (gutterVirtual) renderGutterWindow();
      if (hlLayer && textEditor.classList.contains('hl-on') && textEditor.value.length > HL_FULL_MAX) scheduleTextHl();
      updateCurrentLine();
    });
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
