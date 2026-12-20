# rNotepad

[简体中文](README.md) | English | [日本語](README.ja.md)

A lightweight Windows desktop text / Markdown / HTML editor built with Rust + WebView2, shipped as a single `rNotepad.exe` — no installation required.

## Screenshots

![rNotepad main window: Markdown reading view with outline](docs/screenshots/en/main.png)

| Split edit (source + live preview) | HTML preview |
| --- | --- |
| ![Split edit](docs/screenshots/en/split.png) | ![HTML preview](docs/screenshots/en/html.png) |

| Settings | Acrylic transparency (light theme) |
| --- | --- |
| ![Settings](docs/screenshots/en/settings.png) | ![Acrylic transparency](docs/screenshots/en/acrylic.png) |

## Features

### Text & Markdown
- Tabs: new, close, middle-click close, tab context menu, `Ctrl+Tab` switching
- Three Markdown modes:
  - Reading view (default, GFM rendering: headings, lists, task lists, tables, quotes, code blocks, links, images)
  - In-place edit (`F2`): click a block to edit it directly
  - Split edit (`F3`): source on the left + live preview on the right, draggable splitter
- Outline sidebar generated from headings, click to jump
- Plain-text editing: line numbers, current line highlight, word wrap, Tab behavior (tab character / 2·4·8 spaces), smart copy, zoom (50%–300%), right-to-left reading order
- Find / replace: match case, whole word, regular expressions; find also works in reading view
- Go to line (`Ctrl+G`)
- Diff preview (`Alt+D`): compare current content with the last saved version
- Encodings and line endings: UTF-8 / UTF-8 BOM / UTF-16 LE / UTF-16 BE / GBK / GB18030 / Big5 / Shift JIS / EUC-KR / Windows-1252; CRLF / LF / CR; encoding auto-detection on open
- Recent files, optional "Remember open files" session restore
- Drop files onto the window to open; pass file paths on the command line

### HTML preview
- `.html` / `.htm` files open in preview view by default
- `F2` source edit, `F3` split (source + live preview), `Esc` to exit
- Relative CSS / JS / images / fonts load normally (built-in read-only local resource protocol, restricted to the directory of the current HTML file)
- Outline: headings h1–h6 extracted from the page
- Settings → Files → HTML preview → "Run scripts": when off, the preview runs sandboxed without page scripts (on by default)

### Window & appearance
- Frameless window with custom title bar; 1px accent border on all four sides
- Acrylic (background blur) translucent window, opacity slider 30%–100%; 100% restores full opacity
- Themes: dark / light / follow system; custom accent color
- UI font and font size (10–24)
- Interface language: 简体中文 / English / 日本語 (Settings → General → Language, applied instantly)
- Remember window position and size (default) / center on screen; "Always on top"; full screen (`F11`)

### System integration
- File associations (Settings → File association): select extensions and write system associations as administrator (UAC prompt); 4 ProgIDs + 28 extensions, select all / none
- Settings and window state are stored in `%APPDATA%\rNotepad\store.json`

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+N` / `Ctrl+T` | New tab |
| `Ctrl+O` | Open file |
| `Ctrl+S` / `Ctrl+Shift+S` | Save / Save as |
| `Ctrl+W` | Close tab |
| `Ctrl+Tab` | Next tab (`Shift` for previous) |
| `Ctrl+1…9` | Switch to tab N |
| `Ctrl+F` / `Ctrl+H` | Find / Replace |
| `F3` / `Shift+F3` | Next / previous match (Markdown/HTML tabs: toggle split) |
| `Ctrl+G` | Go to line |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | Zoom in / out / reset |
| `Ctrl+L` / `Ctrl+R` | Left-to-right / right-to-left reading order (plain text) |
| `F2` | Markdown in-place edit / HTML source edit |
| `F3` | Markdown / HTML split edit |
| `Esc` | Leave edit mode / close find bar / close menu |
| `Alt+P` | Toggle preview (Markdown / HTML) |
| `Alt+D` | Diff preview |
| `Alt+R` | Replace (with find bar open) |
| `Ctrl+Alt+Enter` | Replace all |
| `F11` | Full screen |

## Download & build

Requirements: Windows 10 (1809+) / Windows 11 x64 with WebView2 Runtime; Rust toolchain (edition 2024, Rust 1.85+).

```powershell
# Debug build
cargo build

# Release build (output: target\release\rNotepad.exe)
cargo build --release

# Unit tests
cargo test --bin rNotepad
```

For a release, copy `target\release\rNotepad.exe` to `dist\rNotepad.exe` (single file, no version in the file name).

## Data locations

| Content | Location |
| --- | --- |
| Settings / window state / session | `%APPDATA%\rNotepad\store.json` |
| WebView2 user data | `%LOCALAPPDATA%\rNotepad\WebView2` |
| File association icons | `%APPDATA%\rNotepad\icons` |

No extra files are created next to the executable.

## Project structure

```
src/main.rs      Main program: window, WebView2, IPC, file I/O, encodings, HTML preview protocol, file associations
build.rs         Converts assets/rnotepad.ico into a .res and injects icon + version resources (no rc.exe needed)
ui/index.html    Page skeleton (CSS / JS / settings snapshot / version are inlined at build time)
ui/style.css     Styles (theme variables, acrylic, layout)
ui/markdown.js   Self-contained GFM Markdown renderer
ui/i18n.js       UI translation dictionary (English / Japanese)
ui/app.js        Front-end logic: tabs, editor, preview, find & replace, settings, menus, shortcuts
assets/          Icon resources (rnotepad.ico, file type icons, 48×48 RGBA window icons)
dist/            Release output directory (not tracked)
CHANGELOG.md     Change log
```

## Implementation notes

- Front-end assets are embedded into the executable with `include_str!`; the page talks to Rust over IPC (`window.ipc.postMessage`), and Rust persists settings and window state to `store.json`.
- HTML preview uses the wry custom protocol `rnp://` (mapped to `http://rnp.localhost/p/<path>` in the page). Requested paths are canonicalized and must stay inside the registered directory of the HTML file, otherwise 403 is returned.
- Acrylic: transparent window + `SetWindowCompositionAttribute` (`ACCENT_ENABLE_BLURBEHIND`) + CSS translucent surface variables; at 100% opacity the accent is disabled and opaque colors are restored.
- File associations are written to `HKLM\Software\Classes` through the elevated `--assoc-apply` mode.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## Credits

- [Notepads](https://github.com/0x7c13/Notepads): base features and interaction reference
- mdview: Markdown reading / editing interaction reference
- [Lucide](https://lucide.dev/): UI and file icons
