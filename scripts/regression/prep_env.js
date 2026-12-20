// Creates an isolated APPDATA store and fixtures for the hidden-desktop regression.
// Usage: node prep_env.js [baseDir]
const fs = require('fs');
const path = require('path');
const os = require('os');

const base = process.argv[2] || process.env.RN_TEST_BASE || path.join(os.tmpdir(), 'rnotepad-regression');
const iso = path.join(base, 'iso');
const appdata = path.join(iso, 'appdata', 'rNotepad');
fs.mkdirSync(appdata, { recursive: true });
fs.mkdirSync(path.join(iso, 'localappdata'), { recursive: true });

const big = Buffer.alloc(300003);
const pat = Buffer.concat([Buffer.from('MZ'), Buffer.from(Array.from({ length: 256 }, (_, i) => i))]);
for (let i = 0; i < 300000; i++) big[i] = pat[i % pat.length];
Buffer.from('1906f9635d67624b5d6797305d679730', 'hex').copy(big, 0);
fs.writeFileSync(path.join(base, 'big_copy.bin'), big);

const settings = {
  theme: 'dark', accent: '#4d70ff', wordWrap: true, spellCheck: true,
  mdAutoContinueLists: true, mdToolbar: true, lineHighlighter: true, lineNumbers: true,
  syntaxHighlight: true, fontFamily: 'Consolas', fontSize: 14, fontStyle: 'normal',
  fontWeight: 'normal', lineEnding: 'crlf', encoding: 'utf-8', decoding: 'auto',
  tabBehavior: '2', searchEngine: 'bing', customSearchUrl: '', showStatusBar: true,
  smartCopy: false, rememberFiles: true, exitWhenLastTabClosed: false, opacity: 0.64,
  recent: [], uiFontFamily: 'Segoe UI', uiFontSize: 16, windowStart: 'remember',
  alwaysOnTop: false, htmlPreviewScripts: true, lang: 'zh'
};
const store = {
  'rnotepad.settings.v1': JSON.stringify(settings),
  'rnotepad.session.v1': JSON.stringify({ active: -1, tabs: [] }),
  'rnotepad.window.v1': JSON.stringify({ x: 100, y: 100, w: 1200, h: 800, max: false })
};
fs.writeFileSync(path.join(appdata, 'store.json'), JSON.stringify(store), { encoding: 'utf8' });
console.log('prepared', base);
