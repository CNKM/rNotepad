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
