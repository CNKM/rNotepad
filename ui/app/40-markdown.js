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
