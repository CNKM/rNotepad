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
