// Hidden-desktop regression for rNotepad. Run through run_regression.ps1 so the app is
// already running with an isolated APPDATA and the CDP port in RN_CDP_PORT.
const { connect, sleep } = require('./cdp_lib');
const fs = require('fs');
const path = require('path');

const base = process.env.RN_TEST_BASE || path.join(require('os').tmpdir(), 'rnotepad-regression');
const port = process.env.RN_CDP_PORT || '9224';
const T = path.join(base, 'data');
const APPDATA = path.join(base, 'iso', 'appdata', 'rNotepad');
const RESULT = path.join(base, 'regression_result.json');
const out = { steps: [], version: null };

function saveOut() { fs.writeFileSync(RESULT, JSON.stringify(out, null, 2), 'utf8'); }
function assert(cond, msg) { if (!cond) throw new Error('assert failed: ' + msg); }

async function connectWithRetry() {
  let last;
  for (let i = 0; i < 60; i++) {
    try { return await connect(port); } catch (e) { last = e; await sleep(250); }
  }
  throw last || new Error('CDP connect failed');
}
async function ev(c, code) {
  const v = await c.ev(code);
  if (v && v.EXC) throw new Error('page exception: ' + v.EXC);
  return v;
}
async function waitFor(c, condExpr, ms, label) {
  const end = Date.now() + (ms || 8000);
  let lastVal;
  while (Date.now() < end) {
    lastVal = await ev(c, `return !!(${condExpr});`);
    if (lastVal) return true;
    await sleep(120);
  }
  throw new Error('timeout waiting for ' + (label || condExpr));
}
async function openFiles(c, paths) {
  await ev(c, `window.__host({ type: 'files', paths: ${JSON.stringify(paths)} }); return true;`);
  await sleep(250);
}
async function activeName(c) {
  return ev(c, `const a=document.querySelector('.tab.active .tab-name'); return a ? a.textContent : null;`);
}
async function waitActive(c, name, ms) {
  await waitFor(c, `(document.querySelector('.tab.active .tab-name')||{}).textContent === ${JSON.stringify(name)}`, ms || 10000, 'active ' + name);
}
async function setTextarea(c, text) {
  await ev(c, `const ta=document.getElementById('textEditor'); ta.value=${JSON.stringify(text)}; ta.dispatchEvent(new Event('input',{bubbles:true})); return true;`);
}
async function setFind(c, query, opts) {
  const o = opts || {};
  await ev(c, `
    const m=document.getElementById('optMatchCase'), w=document.getElementById('optWholeWord'), r=document.getElementById('optRegex');
    m.checked=${!!o.matchCase}; w.checked=${!!o.wholeWord}; r.checked=${!!o.regex};
    const fi=document.getElementById('findInput'); fi.value=${JSON.stringify(query)};
    fi.focus(); fi.dispatchEvent(new Event('input',{bubbles:true}));
    return true;
  `);
}
async function findCount(c) { return ev(c, `return document.getElementById('findCount').textContent;`); }
async function closeTabByName(c, name) {
  await ev(c, `
    const tabs=[...document.querySelectorAll('.tab')];
    const t=tabs.find(x=>(x.querySelector('.tab-name')||{}).textContent===${JSON.stringify(name)});
    if (t) { const cl=t.querySelector('.tab-close'); if (cl) cl.click(); }
    return !!t;
  `);
  await sleep(200);
  await ev(c, `
    const m=document.getElementById('modalLayer');
    if (m.classList.contains('hidden')) return false;
    const btns=[...m.querySelectorAll('.dialog-actions .btn')];
    const b=btns.find(x=>/不保存|放弃|关闭并放弃|Discard|Don't save/.test(x.textContent));
    if (b) { b.click(); return true; }
    return false;
  `);
  await waitFor(c, `![...document.querySelectorAll('.tab .tab-name')].some(x=>x.textContent===${JSON.stringify(name)})`, 8000, 'closed ' + name);
  await sleep(120);
}
async function closeActive(c) {
  await ev(c, `const cl=document.querySelector('.tab.active .tab-close'); if (cl) cl.click(); return true;`);
  await sleep(200);
  await ev(c, `
    const m=document.getElementById('modalLayer');
    if (m.classList.contains('hidden')) return false;
    const btns=[...m.querySelectorAll('.dialog-actions .btn')];
    const b=btns.find(x=>/不保存|放弃|关闭并放弃|Discard|Don't save/.test(x.textContent));
    if (b) { b.click(); return true; }
    return false;
  `);
  await sleep(250);
}
async function winSnap(c) {
  return ev(c, `
    const b=document.getElementById('winMax');
    const h=document.getElementById('resizeHandles');
    return {
      full: document.body.classList.contains('fullscreen'),
      max: document.body.classList.contains('maximized'),
      title: b ? b.title : null,
      inner: [window.innerWidth, window.innerHeight],
      outer: [window.screenX, window.screenY, window.outerWidth, window.outerHeight],
      screen: [screen.width, screen.height, screen.availWidth, screen.availHeight],
      handles: h ? getComputedStyle(h).display : null
    };
  `);
}
async function pressF11(c) {
  const base = { key: 'F11', code: 'F11', windowsVirtualKeyCode: 122, nativeVirtualKeyCode: 122 };
  await c.send('Input.dispatchKeyEvent', Object.assign({ type: 'rawKeyDown' }, base));
  await c.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base));
  await sleep(120);
}
async function clickWinMax(c) {
  const pt = await ev(c, `const el=document.getElementById('winMax'); const r=el.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2};`);
  await c.click(pt.x, pt.y);
  await sleep(120);
}
function nearBox(a, b, tol) {
  const t = tol === undefined ? 2 : tol;
  for (let i = 0; i < 4; i++) {
    if (Math.abs(a.outer[i] - b.outer[i]) > t) return false;
  }
  for (let i = 0; i < 2; i++) {
    if (Math.abs(a.inner[i] - b.inner[i]) > t) return false;
  }
  return true;
}
function readStore() {
  try { return JSON.parse(fs.readFileSync(path.join(APPDATA, 'store.json'), 'utf8')); } catch (e) { return null; }
}
async function waitStore(fn, ms, label) {
  const end = Date.now() + (ms || 6000);
  while (Date.now() < end) {
    const s = readStore();
    if (s && fn(s)) return s;
    await sleep(150);
  }
  throw new Error('timeout waiting store: ' + label);
}

async function step(name, fn) {
  try {
    const detail = await fn();
    out.steps.push({ name, ok: true, detail: detail === undefined ? null : detail });
    saveOut();
    return detail;
  } catch (e) {
    out.steps.push({ name, ok: false, error: String((e && e.stack) || e) });
    saveOut();
    throw e;
  }
}

(async () => {
  fs.rmSync(T, { recursive: true, force: true });
  fs.mkdirSync(T, { recursive: true });

  // Fixtures
  const queueTxt = path.join(T, 'queue.txt'); fs.writeFileSync(queueTxt, 'base\n');
  const findTxt = path.join(T, 'find.txt'); fs.writeFileSync(findTxt, 'aaaa foo foo\n');
  const viewMd = path.join(T, 'view.md'); fs.writeFileSync(viewMd, '# Title\n\nalpha beta alpha\n\n## Second\nalpha again\n');
  const confirmTxt = path.join(T, 'confirm.txt'); fs.writeFileSync(confirmTxt, 'orig line\n');
  const bigText = path.join(T, 'bigtext.txt');
  {
    const pad = 'p'.repeat(199) + '\n';
    fs.writeFileSync(bigText, 'aaaa\n' + pad.repeat(84000));
  }
  const capBin = path.join(T, 'cap.bin');
  {
    const buf = Buffer.alloc(300000);
    for (let off = 0; off + 16 <= buf.length; off += 16) {
      for (let i = 0; i < 8; i++) buf[off + i] = 0xAA;
    }
    fs.writeFileSync(capBin, buf);
  }
  const pic1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  fs.writeFileSync(path.join(T, 'pic one.png'), pic1);
  fs.writeFileSync(path.join(T, 'huge.png'), Buffer.alloc(33 * 1024 * 1024));
  const tableMd = path.join(T, 'table.md');
  fs.writeFileSync(tableMd, '# Tables\n\n| Head |\n| --- |\n| Cell |\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n![x](<pic one.png>)\n\n![h](huge.png)\n');
  const gbkHtml = path.join(T, 'gbk.html');
  {
    const pre = Buffer.from('<!doctype html><html><head><meta charset="gbk"><title>t</title></head><body><p>');
    const zh = Buffer.from('d6d0cec4b2e2cad4', 'hex'); // 中文测试
    const mid = Buffer.from('</p><iframe src="sub.html"></iframe></body></html>');
    fs.writeFileSync(gbkHtml, Buffer.concat([pre, zh, mid]));
    const sub = Buffer.concat([
      Buffer.from('<html><head><meta charset="gbk"></head><body><p>'),
      Buffer.from('d7d3d2b3c3e6', 'hex'), // 子页面
      Buffer.from('</p></body></html>')
    ]);
    fs.writeFileSync(path.join(T, 'sub.html'), sub);
  }

  const c = await connectWithRetry();
  out.version = await ev(c, `return window.__version || null;`);
  saveOut();

  await step('save_queue_close', async () => {
    await openFiles(c, [queueTxt]);
    await waitActive(c, 'queue.txt');
    await setTextarea(c, 'base edited\n');
    await sleep(100);
    await ev(c, `
      const t=document.querySelector('.tab.active');
      const cl=t && t.querySelector('.tab-close');
      if (cl) { cl.click(); cl.click(); }
      return !!cl;
    `);
    await waitFor(c, `![...document.querySelectorAll('.tab .tab-name')].some(x=>x.textContent==='queue.txt')`, 8000, 'queue tab closed after save');
    const disk = fs.readFileSync(queueTxt, 'utf8').replace(/\r\n/g, '\n');
    assert(disk.includes('base edited'), 'saved content: ' + JSON.stringify(disk));
    assert(await ev(c, `return document.getElementById('modalLayer').classList.contains('hidden');`), 'no dialog left');
    return { disk };
  });

  await step('find_editor_and_cap', async () => {
    await openFiles(c, [findTxt]);
    await waitActive(c, 'find.txt');
    await c.ctrl('f'); await sleep(200);
    await setFind(c, 'aa', { matchCase: true });
    await waitFor(c, `document.getElementById('findCount').textContent === '1/2'`, 4000, 'find aa 1/2');
    const aa = await findCount(c);
    await setFind(c, 'foo', { matchCase: true, wholeWord: true });
    await waitFor(c, `document.getElementById('findCount').textContent === '1/2'`, 4000, 'find foo 1/2');
    const foo = await findCount(c);
    await c.key('Escape');
    await ev(c, `document.getElementById('btnNewTab').click(); return true;`);
    await sleep(150);
    await setTextarea(c, 'a'.repeat(50005));
    await sleep(200);
    await c.ctrl('h'); await sleep(200);
    await setFind(c, 'a', {});
    await ev(c, `const r=document.getElementById('replaceInput'); r.value='b'; r.dispatchEvent(new Event('input',{bubbles:true})); return true;`);
    await waitFor(c, `document.getElementById('findCount').textContent.includes('50000+')`, 5000, 'cap count 50000+');
    const capCount = await findCount(c);
    await ev(c, `document.getElementById('replaceAll').click(); return true;`);
    await sleep(350);
    const after = await ev(c, `const ta=document.getElementById('textEditor'); return { allA: /^a+$/.test(ta.value), len: ta.value.length, toast: document.getElementById('toast').textContent, count: document.getElementById('findCount').textContent };`);
    assert(after.allA && after.len === 50005, 'replace all must abort on capped matches');
    await c.key('Escape');
    await closeActive(c);
    await closeTabByName(c, 'find.txt');
    return { aa, foo, capCount, after };
  });

  await step('find_viewer_selection_cycle', async () => {
    await openFiles(c, [viewMd]);
    await waitActive(c, 'view.md');
    await waitFor(c, `!!document.querySelector('#content h1')`, 6000, 'md rendered');
    await c.ctrl('f'); await sleep(200);
    await setFind(c, 'alpha', {});
    await waitFor(c, `document.getElementById('findCount').textContent === '1/3'`, 4000, 'viewer 1/3');
    const counts = [await findCount(c)];
    await c.key('Enter'); await sleep(150); counts.push(await findCount(c));
    await c.key('Enter'); await sleep(150); counts.push(await findCount(c));
    await c.key('Enter', 8); await sleep(150); counts.push(await findCount(c));
    const sel = await ev(c, `return String(window.getSelection() || '');`);
    assert(counts.join(',') === '1/3,2/3,3/3,2/3', 'viewer cycle: ' + counts.join(','));
    assert(sel === 'alpha', 'viewer selection: ' + sel);
    await c.key('Escape');
    await closeTabByName(c, 'view.md');
    return { counts, sel };
  });

  await step('find_bigtext_non_overlap', async () => {
    await openFiles(c, [bigText]);
    await waitActive(c, 'bigtext.txt', 15000);
    await waitFor(c, `document.querySelectorAll('#bigTextRows .bt-row').length > 0`, 15000, 'bigtext rows');
    await sleep(500);
    await c.ctrl('f'); await sleep(200);
    await setFind(c, 'aa', { matchCase: true });
    await waitFor(c, `document.getElementById('findCount').textContent === '1/2'`, 12000, 'bigtext aa 1/2');
    const count = await findCount(c);
    await c.key('Escape');
    await closeTabByName(c, 'bigtext.txt');
    return { count };
  });

  await step('find_bighex_capped', async () => {
    await openFiles(c, [capBin]);
    await waitActive(c, 'cap.bin', 12000);
    await waitFor(c, `document.querySelectorAll('#hexRows .hex-row').length > 3`, 12000, 'hex rows');
    await c.ctrl('f'); await sleep(200);
    await setFind(c, 'aa', {});
    await waitFor(c, `document.getElementById('findCount').textContent.includes('50000+')`, 15000, 'hex cap 50000+');
    const count = await findCount(c);
    await c.key('Escape');
    await closeTabByName(c, 'cap.bin');
    return { count };
  });

  await step('dialog_keyboard_close_many', async () => {
    // Two untitled tabs, the second dirty; "close others" asks for confirmation.
    await ev(c, `document.getElementById('btnNewTab').click(); return true;`);
    await sleep(150);
    await setTextarea(c, 'unsaved-other');
    await sleep(100);
    await ev(c, `const ts=[...document.querySelectorAll('.tab')]; if (ts[0]) ts[0].click(); return ts.length;`);
    await sleep(200);
    const openCloseOthers = async () => {
      await ev(c, `
        const t=document.querySelectorAll('.tab')[0]; const r=t.getBoundingClientRect();
        t.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:r.left+20,clientY:r.top+10,button:2}));
        return true;
      `);
      await sleep(120);
      await ev(c, `const it=[...document.querySelectorAll('#ctxMenu .ctx-item')].find(x=>/^关闭其他$/.test(x.textContent.trim())); if (it) it.click(); return !!it;`);
      await sleep(180);
    };
    await openCloseOthers();
    assert(await ev(c, `return !document.getElementById('modalLayer').classList.contains('hidden');`), 'close-many dialog shown');
    await c.key('Escape'); await sleep(200);
    let st = await ev(c, `return { hidden: document.getElementById('modalLayer').classList.contains('hidden'), count: document.querySelectorAll('.tab').length };`);
    assert(st.hidden && st.count === 2, 'Escape cancels close-many: ' + JSON.stringify(st));
    await openCloseOthers();
    assert(await ev(c, `return !document.getElementById('modalLayer').classList.contains('hidden');`), 'close-many dialog shown again');
    await c.key('Enter'); await sleep(350);
    st = await ev(c, `return { hidden: document.getElementById('modalLayer').classList.contains('hidden'), count: document.querySelectorAll('.tab').length, text: document.getElementById('textEditor').value };`);
    assert(st.hidden && st.count === 1 && st.text !== 'unsaved-other', 'Enter runs primary close-many: ' + JSON.stringify(st));
    return st;
  });

  await step('untitled_close_dialog_escape', async () => {
    await ev(c, `document.getElementById('btnNewTab').click(); return true;`);
    await sleep(200);
    await setTextarea(c, 'unsaved');
    await sleep(150);
    const before = await ev(c, `return document.querySelectorAll('.tab').length;`);
    await ev(c, `document.querySelector('.tab.active .tab-close').click(); return true;`);
    await sleep(200);
    assert(await ev(c, `return !document.getElementById('modalLayer').classList.contains('hidden');`), 'close dialog shown');
    await c.key('Escape'); await sleep(200);
    const kept = await ev(c, `return { count: document.querySelectorAll('.tab').length, text: document.getElementById('textEditor').value, modal: !document.getElementById('modalLayer').classList.contains('hidden') };`);
    assert(!kept.modal && kept.count === before && kept.text === 'unsaved', 'close canceled: ' + JSON.stringify(kept));
    await ev(c, `document.querySelector('.tab.active .tab-close').click(); return true;`);
    await sleep(200);
    await ev(c, `const btns=[...document.querySelectorAll('#modalLayer .dialog-actions .btn')]; const b=btns.find(x=>/不保存/.test(x.textContent)); if (b) b.click(); return !!b;`);
    await sleep(300);
    const after = await ev(c, `return { count: document.querySelectorAll('.tab').length, modal: !document.getElementById('modalLayer').classList.contains('hidden') };`);
    assert(!after.modal && after.count === before - 1, 'discard closes tab: ' + JSON.stringify(after));
    return { before, kept, after };
  });

  await step('markdown_single_table_and_image_limits', async () => {
    await openFiles(c, [tableMd]);
    await waitActive(c, 'table.md');
    await waitFor(c, `document.querySelectorAll('#content table').length === 2`, 6000, 'two markdown tables');
    await waitFor(c, `document.querySelectorAll('#content img').length >= 2`, 4000, 'two images');
    const table = await ev(c, `
      const ts=[...document.querySelectorAll('#content table')];
      return { count: ts.length, th: ts[0].querySelector('th').textContent, td: ts[0].querySelector('td').textContent,
               headers2: [...ts[1].querySelectorAll('th')].map(x=>x.textContent) };
    `);
    assert(table.th === 'Head' && table.td === 'Cell' && table.headers2.join(',') === 'A,B', 'table parse: ' + JSON.stringify(table));
    await waitFor(c, `(()=>{ const im=[...document.querySelectorAll('#content img')]; return im.length>=2 && im[0].src.startsWith('data:image/png;base64') && !im[0].classList.contains('img-broken'); })()`, 6000, 'local image loaded');
    await waitFor(c, `(()=>{ const im=[...document.querySelectorAll('#content img')]; return im.length>=2 && im[1].classList.contains('img-broken') && /32 MB/.test(im[1].title); })()`, 6000, 'huge image rejected');
    const img = await ev(c, `const im=[...document.querySelectorAll('#content img')]; return { src: im[0].src.slice(0,30), broken0: im[0].classList.contains('img-broken'), broken1: im[1].classList.contains('img-broken'), title1: im[1].title };`);
    await closeTabByName(c, 'table.md');
    return { table, img };
  });

  await step('html_preview_charset_and_protocol', async () => {
    await openFiles(c, [gbkHtml]);
    await waitActive(c, 'gbk.html');
    await waitFor(c, `!!document.querySelector('#content iframe')`, 8000, 'html iframe');
    await sleep(400);
    const frame = await ev(c, `const f=document.querySelector('#content iframe'); const s=f.getAttribute('srcdoc')||''; return { hasUtf8: /charset="utf-8"/i.test(s), hasGbk: /charset\\s*=\\s*["']?gbk/i.test(s), hasChinese: s.includes('中文测试'), hasBase: /<base href="http:\\/\\/rnp\\.localhost\\/p\\//i.test(s) };`);
    assert(frame.hasUtf8 && !frame.hasGbk && frame.hasChinese, 'srcdoc charset: ' + JSON.stringify(frame));
    const fetched = await ev(c, `
      const p=${JSON.stringify(path.join(T, 'sub.html'))};
      const enc=p.replace(/\\\\/g,'/').split('/').map((seg,i)=>(i===0 && /^[A-Za-z]:$/.test(seg))?seg:encodeURIComponent(seg)).join('/');
      try {
        const r=await fetch('http://rnp.localhost/p/'+enc);
        const t=await r.text();
        return { status:r.status, ok:t.includes('子页面'), len:t.length };
      } catch(e) { return { error:String(e) }; }
    `);
    assert(fetched && fetched.status === 200 && fetched.ok, 'protocol GBK transcode: ' + JSON.stringify(fetched));
    await closeTabByName(c, 'gbk.html');
    return { frame, fetched };
  });

  await step('opacity_throttle', async () => {
    await ev(c, `document.getElementById('btnMenu').click(); return true;`);
    await sleep(150);
    await ev(c, `const it=[...document.querySelectorAll('#mainMenu .ctx-item')].find(x=>/设置/.test(x.textContent)); if (it) it.click(); return !!it;`);
    await sleep(300);
    await ev(c, `const it=[...document.querySelectorAll('.settings-nav-item')].find(x=>x.getAttribute('data-tab')==='appearance'); if (it) it.click(); return !!it;`);
    await sleep(200);
    const calls = await ev(c, `
      const rows=[...document.querySelectorAll('.settings-body .set-row')];
      const row=rows.find(r=>/窗口透明度/.test(r.textContent));
      const rng=row && row.querySelector('input[type=range]');
      if (!rng) return { found:false };
      const css=()=>getComputedStyle(document.documentElement).getPropertyValue('--win-alpha').trim();
      const before=css();
      for (const v of [90,80,70,60,55]) { rng.value=String(v); rng.dispatchEvent(new Event('input',{bubbles:true})); }
      const immediate=css();
      return { found:true, before, immediate };
    `);
    assert(calls && calls.found, 'opacity range found');
    // Five synchronous input events must not apply five times: CSS waits for the next frame.
    assert(calls.immediate === calls.before, 'opacity applied only once per frame: ' + JSON.stringify(calls));
    await sleep(150);
    const applied = await ev(c, `return getComputedStyle(document.documentElement).getPropertyValue('--win-alpha').trim();`);
    assert(Math.abs(parseFloat(applied) - 0.55 * 0.4) < 0.002, 'opacity applied after frame: ' + applied);
    await ev(c, `const rows=[...document.querySelectorAll('.settings-body .set-row')]; const row=rows.find(r=>/窗口透明度/.test(r.textContent)); const rng=row.querySelector('input[type=range]'); rng.dispatchEvent(new Event('change',{bubbles:true})); return true;`);
    const s = await waitStore(st => {
      const raw = st['rnotepad.settings.v1'];
      if (!raw) return false;
      try { return Math.abs(JSON.parse(raw).opacity - 0.55) < 0.001; } catch (e) { return false; }
    }, 4000, 'opacity saved');
    await c.key('Escape'); await sleep(200);
    assert(await ev(c, `return document.getElementById('modalLayer').classList.contains('hidden');`), 'settings closed by Escape');
    return { before: calls.before, immediate: calls.immediate, applied, savedOpacity: JSON.parse(s['rnotepad.settings.v1']).opacity };
  });

  await step('session_draft_persist_and_restore', async () => {
    await ev(c, `document.getElementById('btnNewTab').click(); return true;`);
    await sleep(200);
    const large = 'X'.repeat(250000) + '\nMARKER_DRAFT\n';
    await setTextarea(c, large);
    const st = await waitStore(s => {
      const raw = s['rnotepad.session.v1'];
      if (!raw) return false;
      try {
        const d = JSON.parse(raw);
        return d.tabs && d.tabs.some(t => t.draftId);
      } catch (e) { return false; }
    }, 6000, 'session draftId');
    const session = JSON.parse(st['rnotepad.session.v1']);
    const draftTab = session.tabs.find(t => t.draftId);
    assert(draftTab && draftTab.text == null, 'draft tab omits inline text');
    const draftPath = path.join(APPDATA, 'session_drafts', draftTab.draftId + '.txt');
    assert(fs.existsSync(draftPath), 'draft file exists: ' + draftPath);
    const draftText = fs.readFileSync(draftPath, 'utf8');
    assert(draftText.includes('MARKER_DRAFT') && draftText.length === large.length, 'draft content matches');
    const beforeCount = await ev(c, `return document.querySelectorAll('.tab').length;`);
    await ev(c, `window.__host({ type: 'init', paths: [] }); return true;`);
    await waitFor(c, `document.querySelectorAll('.tab').length > ${beforeCount}`, 5000, 'restored tabs appended');
    // restoreSession appends restored tabs; click the last appended tab (the restored draft).
    await ev(c, `const ts=[...document.querySelectorAll('.tab')]; const last=ts[ts.length-1]; if (last) last.click(); return !!last;`);
    await waitFor(c, `(()=>{ const ts=[...document.querySelectorAll('.tab')]; const ta=document.getElementById('textEditor'); return ts.length>${beforeCount} && document.querySelector('.tab.active')===ts[ts.length-1] && ta && ta.value.includes('MARKER_DRAFT'); })()`, 8000, 'restored draft in appended tab');
    const after = await ev(c, `return { count: document.querySelectorAll('.tab').length, len: document.getElementById('textEditor').value.length, active: (document.querySelector('.tab.active .tab-name')||{}).textContent };`);
    assert(after.count > beforeCount && after.len === large.length, 'draft restored into appended tab: ' + JSON.stringify(after));
    return { draftId: draftTab.draftId, beforeCount, after };
  });

  await step('window_true_fullscreen_maximize_restore', async () => {
    const initial = await winSnap(c);
    assert(!initial.full && !initial.max && initial.title === '最大化' && initial.handles !== 'none', 'initial window state: ' + JSON.stringify(initial));
    const clickFullscreenMenu = async () => {
      await ev(c, `document.getElementById('btnMenu').click(); return true;`);
      await waitFor(c, `!document.getElementById('mainMenu').classList.contains('hidden')`, 2000, 'main menu open');
      const text = await ev(c, `const it=[...document.querySelectorAll('#mainMenu .ctx-item')].find(x=>/全屏/.test(x.textContent)); if(!it) return null; const text=it.textContent; it.click(); return text;`);
      assert(text, 'fullscreen menu item present');
      await sleep(150);
      return text;
    };
    const isTrueFullscreen = (s) => s.full && !s.max && Math.abs(s.inner[0] - s.screen[0]) <= 2 && Math.abs(s.inner[1] - s.screen[1]) <= 2 && s.handles === 'none';
    // 全屏 menu entry enters true borderless fullscreen covering the taskbar area.
    const menuEnterText = await clickFullscreenMenu();
    assert(/全屏/.test(menuEnterText) && !/退出全屏/.test(menuEnterText), 'normal menu shows enter label: ' + menuEnterText);
    await waitFor(c, `document.body.classList.contains('fullscreen') && !document.body.classList.contains('maximized') && Math.abs(window.innerWidth - screen.width) <= 2 && Math.abs(window.innerHeight - screen.height) <= 2 && getComputedStyle(document.getElementById('resizeHandles')).display === 'none'`, 5000, 'fullscreen menu enters true fullscreen');
    const menuFull = await winSnap(c);
    assert(isTrueFullscreen(menuFull), 'menu fullscreen state: ' + JSON.stringify(menuFull));
    assert(menuFull.inner[1] > menuFull.screen[3] + 10, 'fullscreen covers taskbar height: ' + JSON.stringify(menuFull));
    const menuExitText = await clickFullscreenMenu();
    assert(/退出全屏/.test(menuExitText), 'fullscreen menu shows exit label: ' + menuExitText);
    await waitFor(c, `!document.body.classList.contains('maximized') && !document.body.classList.contains('fullscreen') && getComputedStyle(document.getElementById('resizeHandles')).display !== 'none'`, 5000, 'fullscreen menu restores');
    const restored1 = await winSnap(c);
    assert(restored1.title === '最大化' && nearBox(restored1, initial), 'menu restore rect: ' + JSON.stringify(restored1) + ' initial ' + JSON.stringify(initial));
    // F11 from normal enters true fullscreen; F11 again restores the exact normal rect.
    await pressF11(c);
    await waitFor(c, `document.body.classList.contains('fullscreen') && !document.body.classList.contains('maximized') && Math.abs(window.innerWidth - screen.width) <= 2 && Math.abs(window.innerHeight - screen.height) <= 2`, 5000, 'F11 enters true fullscreen');
    const f11Full = await winSnap(c);
    assert(isTrueFullscreen(f11Full), 'F11 fullscreen state: ' + JSON.stringify(f11Full));
    await pressF11(c);
    await waitFor(c, `!document.body.classList.contains('maximized') && !document.body.classList.contains('fullscreen') && getComputedStyle(document.getElementById('resizeHandles')).display !== 'none'`, 5000, 'F11 leaves fullscreen');
    const restored2 = await winSnap(c);
    assert(nearBox(restored2, initial), 'F11 fullscreen restore rect: ' + JSON.stringify(restored2));
    // Fullscreen from normal -> maximize button: leave fullscreen and maximize.
    await pressF11(c);
    await waitFor(c, `document.body.classList.contains('fullscreen')`, 4000, 'fullscreen before max button');
    await clickWinMax(c);
    await waitFor(c, `!document.body.classList.contains('fullscreen') && document.body.classList.contains('maximized') && Math.abs(window.innerWidth - screen.availWidth) <= 2 && Math.abs(window.innerHeight - screen.availHeight) <= 2`, 5000, 'fullscreen -> maximized');
    const fullToMax = await winSnap(c);
    assert(fullToMax.handles === 'none' && fullToMax.title === '向下还原', 'fullscreen -> max state: ' + JSON.stringify(fullToMax));
    await clickWinMax(c);
    await waitFor(c, `!document.body.classList.contains('maximized') && !document.body.classList.contains('fullscreen') && getComputedStyle(document.getElementById('resizeHandles')).display !== 'none'`, 5000, 'restore after fullscreen -> max');
    const restored3 = await winSnap(c);
    assert(nearBox(restored3, initial), 'restore after fullscreen+max: ' + JSON.stringify(restored3));
    // Maximized -> F11 fullscreen (reports maximized for button semantics) -> F11 back to maximized -> restore normal.
    await clickWinMax(c);
    await waitFor(c, `document.body.classList.contains('maximized') && !document.body.classList.contains('fullscreen')`, 4000, 'maximized baseline');
    await pressF11(c);
    await waitFor(c, `document.body.classList.contains('fullscreen') && document.body.classList.contains('maximized') && Math.abs(window.innerWidth - screen.width) <= 2 && Math.abs(window.innerHeight - screen.height) <= 2`, 4000, 'fullscreen over maximized');
    const maxFull = await winSnap(c);
    assert(maxFull.full && maxFull.max && maxFull.handles === 'none' && maxFull.title === '向下还原', 'fullscreen over max state: ' + JSON.stringify(maxFull));
    await pressF11(c);
    await waitFor(c, `!document.body.classList.contains('fullscreen') && document.body.classList.contains('maximized') && Math.abs(window.innerWidth - screen.availWidth) <= 2 && Math.abs(window.innerHeight - screen.availHeight) <= 2`, 5000, 'F11 back to maximized');
    // Maximized -> fullscreen -> restore button leaves fullscreen to normal.
    await pressF11(c);
    await waitFor(c, `document.body.classList.contains('fullscreen') && document.body.classList.contains('maximized')`, 4000, 'fullscreen over max again');
    await clickWinMax(c);
    await waitFor(c, `!document.body.classList.contains('fullscreen') && !document.body.classList.contains('maximized') && getComputedStyle(document.getElementById('resizeHandles')).display !== 'none'`, 5000, 'restore from fullscreen over max');
    const restored4 = await winSnap(c);
    assert(restored4.title === '最大化' && nearBox(restored4, initial), 'restore from fullscreen over max rect: ' + JSON.stringify(restored4));
    return { initial, menuEnterText, menuFull, menuExitText, restored1, f11Full, restored2, fullToMax, restored3, maxFull, restored4 };
  });

  out.ok = true;
  saveOut();
  console.log(JSON.stringify(out));
  c.close();
  process.exit(0);
})().catch(e => {
  out.ok = false;
  out.error = String((e && e.stack) || e);
  saveOut();
  console.error(out.error);
  process.exit(1);
});
