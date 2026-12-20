// Minimal CDP driver for trusted mouse/keyboard input against a hidden-desktop rNotepad.
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function connect(port) {
  const list = await (await fetch('http://127.0.0.1:' + port + '/json')).json();
  const target = list.find(t => t.type === 'page' && /rNotepad/.test(t.title)) || list.find(t => t.type === 'page');
  if (!target) throw new Error('no page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let id = 1; const pending = new Map();
  ws.onmessage = (ev) => { const msg = JSON.parse(ev.data); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const send = (method, params) => new Promise(res => { const i = id++; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
    if (r.result && r.result.exceptionDetails) return { EXC: JSON.stringify(r.result.exceptionDetails).slice(0, 600) };
    return r.result && r.result.result ? r.result.result.value : r;
  };
  const move = (x, y) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  const click = async (x, y, button) => {
    const b = button || 'left';
    await move(x, y);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: b, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: b, clickCount: 1 });
  };
  const KEYCODES = { s: 83, z: 90, y: 89, v: 86, c: 67, a: 65, f: 70, g: 71, w: 87, h: 72, n: 78, o: 79 };
  const key = async (k, mods, text) => {
    const m = mods || 0;
    const code = k.length === 1 ? ('Key' + k.toUpperCase()) : k;
    const vk = k.length === 1 ? (KEYCODES[k.toLowerCase()] || k.toUpperCase().charCodeAt(0)) : ({ ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34, Enter: 13, Escape: 27, Backspace: 8, Delete: 46, Tab: 9, ' ': 32 }[k] || 0);
    const base = { key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: m };
    if (text) { await send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown', text, unmodifiedText: text }, base)); }
    else { await send('Input.dispatchKeyEvent', Object.assign({ type: 'rawKeyDown' }, base)); }
    await send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base));
  };
  const ctrl = (k) => key(k, 2);
  const insertText = (text) => send('Input.insertText', { text });
  const shot = async (file) => { const r = await send('Page.captureScreenshot', { format: 'png' }); if (r.result && r.result.data) require('fs').writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
  return { send, ev, click, move, key, ctrl, insertText, shot, close: () => ws.close() };
}
module.exports = { connect, sleep };
