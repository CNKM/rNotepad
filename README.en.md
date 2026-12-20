# rNotepad

[简体中文](README.md) | English | [日本語](README.ja.md)

A lightweight Windows desktop text / Markdown / HTML editor built with Rust + WebView2, shipped as a single `rNotepad.exe` — no installation required.

![rNotepad main window: Markdown reading view with outline](docs/screenshots/en/main.png)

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
- Binary files (`.exe` / `.dll` / `.png` / `.lnk` …): opened in an editable hex view like Sublime Text (16 bytes per line in 2-byte groups, with line numbers; the status bar shows "Binary"). Files up to 256 KB are edited directly as hex text (insert/delete bytes, find & replace) and validated when saving; larger files load on demand in pages and scroll to the end — click either nibble of a byte to place the caret and type hex digits to overwrite, drag with the mouse to select bytes (Shift+click / Shift+arrow keys to extend, double-click for one byte, Ctrl+A to select all, Ctrl+C to copy the selection up to 4 MB), undo/redo, paste hex, Ctrl+H same-length replace (one / replace all, replacement digits must match the search length, batched undo), find, go to line, zoom and Save As; "Reopen and decode as" in the status-bar encoding menu forces a text view
- Very large text files (> 16 MB): on-demand paged read-only preview (wrapped every 200 characters, with line numbers), so even a single-line 200 MB+ file opens immediately; supports find (F3 / Shift+F3 cycling, up to 50,000 matches), go to line (by displayed row), copy current line / selected text, zoom, context menu, reopen with another encoding and session restore; read-only, never modifies the file

![Split edit: source on the left + live preview on the right](docs/screenshots/en/split.png)

### Syntax highlighting
- Language detected by file extension: JS / TS, Python, Rust, C / H / C++, Java, SQL, PowerShell, BAT / CMD, HTML / XML, CSS, JSON, YAML, TOML, INI / CFG / CONF, CSV, LOG
- Markdown / HTML source in split view and the HTML source editor are highlighted too
- Separate palettes for dark and light themes; toggle in Settings → Editor → Syntax highlighting (on by default)
- Large files are highlighted in a visible-area window only, so multi-megabyte files (100k+ lines) stay smooth to highlight and edit

![Syntax highlighting: JavaScript code](docs/screenshots/en/highlight.png)

### HTML preview
- `.html` / `.htm` files open in preview view by default
- `F2` source edit, `F3` split (source + live preview), `Esc` to exit
- Relative CSS / JS / images / fonts load normally (built-in read-only local resource protocol, restricted to the directory of the current HTML file)
- Outline: headings h1–h6 extracted from the page
- Settings → Files → HTML preview → "Run scripts": when off, the preview runs sandboxed without page scripts (on by default)

![HTML preview](docs/screenshots/en/html.png)

### Window & appearance
- Frameless window with custom title bar; all four edges can be dragged to resize
- Acrylic (background blur) translucent window, opacity slider 30%–100%; 100% restores full opacity
- Themes: dark / light / follow system; custom accent color
- UI font and font size (10–24)
- Interface language: 简体中文 / English / 日本語 (Settings → General → Language, applied instantly)
- Remember window position and size (default) / center on screen; "Always on top"; full screen (`F11`)

| Settings | Acrylic transparency (light theme) |
| --- | --- |
| ![Settings](docs/screenshots/en/settings.png) | ![Acrylic transparency](docs/screenshots/en/acrylic.png) |

### File associations & file-type icons
- 28 extensions, each with its own ProgID (`rNotepad.<extension>`) and its own icon
- 25 file-type icons (purple document outline + blue type text), embedded in the exe and written to `%APPDATA%\rNotepad\icons` when associations are applied
- Paired extensions share one icon: `.md` / `.markdown` (MD), `.yaml` / `.yml` (YAML), `.html` / `.htm` (HTML)
- Settings → File association: tick extensions and click "Apply association" — current-user associations are written immediately and system-wide associations are requested with administrator rights; Windows default-app entries (UserChoice) and the "new app seen" records are written too, so double-clicking a file opens it in rNotepad directly
- Settings and window state are stored in `%APPDATA%\rNotepad\store.json`

![rNotepad file-type icons](docs/icons.png)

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
ui/highlight.js  Syntax highlighter (self-contained tokenizer, no dependencies)
ui/i18n.js       UI translation dictionary (English / Japanese)
ui/app/*.js      Front-end modules (base, tabs, hex, big text, highlighting, Markdown, find, menus, settings, update/session, events; concatenated at build time)
assets/          Icon resources (main icon rnotepad.ico, 25 file-type icons ext_*.ico, 48×48 RGBA window icons)
dist/            Release output directory (not tracked)
CHANGELOG.md     Change log
```

## Implementation notes

- Front-end assets are embedded into the executable with `include_str!`; the page talks to Rust over IPC (`window.ipc.postMessage`), and Rust persists settings and window state to `store.json`.
- HTML preview uses the wry custom protocol `rnp://` (mapped to `http://rnp.localhost/p/<path>` in the page). Requested paths are canonicalized and must stay inside the registered directory of the HTML file, otherwise 403 is returned.
- Acrylic: transparent window + `SetWindowCompositionAttribute` (`ACCENT_ENABLE_BLURBEHIND`) + CSS translucent surface variables; at 100% opacity the accent is disabled and opaque colors are restored.
- File associations: current-user associations (`HKCU\Software\Classes` and the `UserChoice` default-app key) are written first, then system-wide associations are written to `HKLM\Software\Classes` through the elevated `--assoc-apply` mode.
- File-type icons: 25 `ext_*.ico` files (10 sizes, 16–256) are embedded with `include_bytes!`, written to `%APPDATA%\rNotepad\icons` on startup or when associations are applied, and each extension's ProgID `DefaultIcon` points to its icon.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## Credits

- [Notepads](https://github.com/0x7c13/Notepads): base features and interaction reference
- mdview: Markdown reading / editing interaction reference
- [Lucide](https://lucide.dev/): UI icons
- [Tabler Icons](https://tabler.io/icons): file-type icon template (file-type-txt)
- [Fredoka](https://fonts.google.com/specimen/Fredoka): type text font for the file-type icons (SIL Open Font License)
