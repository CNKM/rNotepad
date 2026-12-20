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
