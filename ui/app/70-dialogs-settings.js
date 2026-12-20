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
