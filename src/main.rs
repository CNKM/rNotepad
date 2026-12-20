#![windows_subsystem = "windows"]

use std::borrow::Cow;
use std::cell::{Cell, RefCell};
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use base64::Engine as _;
use serde_json::{json, Value};
use tao::dpi::{LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoop, EventLoopBuilder};
use tao::window::{ResizeDirection, Window, WindowBuilder};
#[cfg(windows)]
use tao::platform::windows::{WindowBuilderExtWindows, WindowExtWindows};
use wry::{DragDropEvent, WebContext, WebView, WebViewBuilder};

mod hex;
mod text;
pub use hex::*;
pub use text::*;

const INDEX_HTML: &str = include_str!("../ui/index.html");
const STYLE_CSS: &str = include_str!("../ui/style.css");
const MARKDOWN_JS: &str = include_str!("../ui/markdown.js");
const I18N_JS: &str = include_str!("../ui/i18n.js");
const HIGHLIGHT_JS: &str = include_str!("../ui/highlight.js");
const APP_JS_PARTS: [&str; 11] = [
    include_str!("../ui/app/00-base.js"),
    include_str!("../ui/app/10-tabs.js"),
    include_str!("../ui/app/20-hex.js"),
    include_str!("../ui/app/30-bigtext.js"),
    include_str!("../ui/app/35-highlight.js"),
    include_str!("../ui/app/40-markdown.js"),
    include_str!("../ui/app/50-find.js"),
    include_str!("../ui/app/60-menus.js"),
    include_str!("../ui/app/70-dialogs-settings.js"),
    include_str!("../ui/app/75-update-session.js"),
    include_str!("../ui/app/80-events.js"),
];

fn build_html(store_json: &str) -> String {
    // Escape '<' so the injected JSON can never terminate the inline <script>.
    let safe_store = store_json.replace('<', "\\u003c");
    let version = format!("\"{}\"", env!("CARGO_PKG_VERSION"));
    let slots: [(&str, &str); 6] = [
        ("/*__STYLE__*/", STYLE_CSS),
        ("/*__MARKDOWN_JS__*/", MARKDOWN_JS),
        ("/*__I18N__*/", I18N_JS),
        ("/*__HIGHLIGHT_JS__*/", HIGHLIGHT_JS),
        ("/*__STORE__*/", &safe_store),
        ("/*__VERSION__*/", &version),
    ];
    // Assemble in one pass so the ~400 KB page is not copied once per placeholder.
    let app_len: usize = APP_JS_PARTS.iter().map(|p| p.len() + 1).sum();
    let extra: usize = slots.iter().map(|(marker, value)| value.len().saturating_sub(marker.len())).sum::<usize>() + app_len + 64;
    let mut out = String::with_capacity(INDEX_HTML.len() + extra);
    let mut rest = INDEX_HTML;
    while let Some(pos) = rest.find("/*__") {
        let tail = &rest[pos..];
        if tail.starts_with("/*__APP_JS__*/") {
            out.push_str(&rest[..pos]);
            out.push_str("/* rNotepad frontend app logic */\n(function () {\n  'use strict';\n\n");
            for part in APP_JS_PARTS {
                out.push_str(part);
                if !part.ends_with('\n') {
                    out.push('\n');
                }
                out.push('\n');
            }
            out.push_str("})();\n");
            rest = &tail["/*__APP_JS__*/".len()..];
            continue;
        }
        let Some((marker, value)) = slots.iter().find(|(marker, _)| tail.starts_with(marker)) else {
            // Not one of our placeholders: keep it literally and continue scanning after it.
            let keep = pos + 4;
            out.push_str(&rest[..keep]);
            rest = &rest[keep..];
            continue;
        };
        out.push_str(&rest[..pos]);
        out.push_str(value);
        rest = &tail[marker.len()..];
    }
    out.push_str(rest);
    out
}

/// UI language sent by the front end ("zh" | "en" | "ja"), used for native dialog labels.
fn lang_of(payload: &serde_json::Value) -> &'static str {
    match payload.get("lang").and_then(|x| x.as_str()).unwrap_or("zh") {
        "en" => "en",
        "ja" => "ja",
        _ => "zh",
    }
}

/// Extensions offered under the "Supported files" filter in the Open dialog.
const SUPPORTED_EXTS: [&str; 30] = [
    "md", "markdown", "mdown", "mkd", "txt", "log", "ini", "cfg", "conf", "json", "xml", "yaml",
    "yml", "toml", "csv", "html", "htm", "css", "js", "ts", "py", "rs", "c", "h", "cpp", "java",
    "sql", "bat", "cmd", "ps1",
];

/// Extensions that get their own filter line in the Save dialog, in display order
/// (same order as the file-association list in the settings page).
const SAVE_EXTS: [&str; 28] = [
    "txt", "md", "markdown", "log", "ini", "cfg", "conf", "json", "xml", "yaml", "yml", "toml",
    "csv", "html", "htm", "css", "js", "ts", "py", "rs", "c", "h", "cpp", "java", "sql", "bat",
    "cmd", "ps1",
];

/// Type label for a single-extension filter in the Save dialog ("txt" uses the
/// localized "Text files" label instead).
fn ext_label(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "md" | "markdown" | "mdown" | "mkd" => "Markdown",
        "log" => "Log",
        "ini" => "INI",
        "cfg" | "conf" => "Config",
        "json" => "JSON",
        "xml" => "XML",
        "yaml" | "yml" => "YAML",
        "toml" => "TOML",
        "csv" => "CSV",
        "html" | "htm" => "HTML",
        "css" => "CSS",
        "js" => "JavaScript",
        "ts" => "TypeScript",
        "py" => "Python",
        "rs" => "Rust",
        "c" => "C",
        "h" => "C Header",
        "cpp" => "C++",
        "java" => "Java",
        "sql" => "SQL",
        "bat" | "cmd" => "Batch",
        "ps1" => "PowerShell",
        _ => return None,
    })
}

/// Filter list for the Save dialog: (filters, selected index (1-based), default extension).
/// One line per file type, then "All files".
///
/// The filter matching the file being saved is selected so "Save As" keeps its own
/// extension (demo.js stays "JavaScript (*.js)" instead of turning into "demo.js.md").
/// An untitled document (no extension in the name) selects "All files" and sets no
/// default extension, so the name is kept exactly as typed (no ".*" / ".txt" suffix).
fn save_filters(default_name: &str, f_text: &str, f_all: &str) -> (Vec<(String, Vec<String>)>, u32, Option<String>) {
    let cur_ext = Path::new(default_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .filter(|e| !e.is_empty());
    let mut types: Vec<(String, Vec<String>)> = SAVE_EXTS
        .iter()
        .map(|ext| {
            let label = if *ext == "txt" {
                f_text.to_string()
            } else {
                ext_label(ext).unwrap_or(ext).to_string()
            };
            (format!("{} (*.{})", label, ext), vec![ext.to_string()])
        })
        .collect();
    let all_entry = (format!("{} (*.*)", f_all), vec!["*".to_string()]);
    let mut out: Vec<(String, Vec<String>)> = Vec::new();
    match cur_ext.as_deref() {
        None => {
            out.extend(types);
            out.push(all_entry);
            let selected = out.len() as u32;
            (out, selected, None)
        }
        Some(ext) => {
            match types.iter().position(|(_, exts)| exts[0] == ext) {
                Some(pos) => out.push(types.remove(pos)),
                None => {
                    let label = ext_label(ext).map(str::to_string).unwrap_or_else(|| ext.to_uppercase());
                    out.push((format!("{} (*.{})", label, ext), vec![ext.to_string()]));
                }
            }
            out.extend(types);
            out.push(all_entry);
            (out, 1, Some(ext.to_string()))
        }
    }
}

/// No default extension is set on the Save dialog, so Windows keeps a name typed without
/// one as-is; append the selected file type's extension instead
/// ("无标题" + 文本文件 (*.txt) -> "无标题.txt"; "所有文件 (*.*)" adds nothing).
fn with_type_extension(path: PathBuf, filters: &[(String, Vec<String>)], type_index: u32) -> PathBuf {
    if path.extension().is_some() {
        return path;
    }
    if let Some(ext) = filters.get(type_index.saturating_sub(1) as usize).and_then(|(_, e)| e.first()) {
        if ext != "*" {
            let mut out = path;
            out.set_extension(ext);
            return out;
        }
    }
    path
}

/// Replace (or add) the extension of the file name shown in the Save dialog, keeping any
/// directory part ("无标题" + txt -> "无标题.txt", "demo.js" + md -> "demo.md").
fn swap_extension(name: &str, ext: &str) -> String {
    let (dir, file) = match name.rfind(|c| c == '\\' || c == '/') {
        Some(i) => (&name[..=i], &name[i + 1..]),
        None => ("", name),
    };
    if file.is_empty() {
        return name.to_string();
    }
    let stem = match file.rfind('.') {
        Some(i) if i > 0 && file[i + 1..].chars().all(|c| c.is_ascii_alphanumeric()) => &file[..i],
        _ => file,
    };
    format!("{dir}{stem}.{ext}")
}

/// Dialog events that keep the file name's extension in sync with the selected file
/// type while the Save dialog is open: picking "Markdown (*.md)" turns 无标题 into
/// 无标题.md (and demo.js into demo.md), "所有文件 (*.*)" adds nothing.
#[cfg(windows)]
mod save_events {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{
        FDE_OVERWRITE_RESPONSE, FDE_SHAREVIOLATION_RESPONSE, IFileDialog, IFileDialogEvents, IFileDialogEvents_Impl, IShellItem,
    };
    use windows::core::{HSTRING, Ref, Result, implement};

    #[implement(IFileDialogEvents)]
    pub struct SaveDialogEvents {
        pub filters: Vec<(String, Vec<String>)>,
    }

    impl IFileDialogEvents_Impl for SaveDialogEvents_Impl {
        fn OnFileOk(&self, _pfd: Ref<'_, IFileDialog>) -> Result<()> {
            Ok(())
        }
        fn OnFolderChanging(&self, _pfd: Ref<'_, IFileDialog>, _psifolder: Ref<'_, IShellItem>) -> Result<()> {
            Ok(())
        }
        fn OnFolderChange(&self, _pfd: Ref<'_, IFileDialog>) -> Result<()> {
            Ok(())
        }
        fn OnSelectionChange(&self, _pfd: Ref<'_, IFileDialog>) -> Result<()> {
            Ok(())
        }
        fn OnShareViolation(&self, _pfd: Ref<'_, IFileDialog>, _psi: Ref<'_, IShellItem>) -> Result<FDE_SHAREVIOLATION_RESPONSE> {
            Ok(FDE_SHAREVIOLATION_RESPONSE(0)) // FDESVR_DEFAULT: standard prompt
        }
        fn OnTypeChange(&self, pfd: Ref<'_, IFileDialog>) -> Result<()> {
            let Ok(dialog) = pfd.ok() else { return Ok(()) };
            unsafe {
                let Ok(index) = dialog.GetFileTypeIndex() else { return Ok(()) };
                let Some(slot) = (index as usize).checked_sub(1) else { return Ok(()) };
                let Some(ext) = self.filters.get(slot).and_then(|(_, e)| e.first()).cloned() else {
                    return Ok(());
                };
                if ext == "*" {
                    let _ = dialog.SetDefaultExtension(&HSTRING::from(""));
                    return Ok(());
                }
                let _ = dialog.SetDefaultExtension(&HSTRING::from(ext.as_str()));
                if let Ok(name) = dialog.GetFileName() {
                    let current = name.to_string().unwrap_or_default();
                    CoTaskMemFree(Some(name.0 as *const core::ffi::c_void));
                    let next = crate::swap_extension(&current, &ext);
                    if next != current {
                        let _ = dialog.SetFileName(&HSTRING::from(next.as_str()));
                    }
                }
            }
            Ok(())
        }
        fn OnOverwrite(&self, _pfd: Ref<'_, IFileDialog>, _psi: Ref<'_, IShellItem>) -> Result<FDE_OVERWRITE_RESPONSE> {
            Ok(FDE_OVERWRITE_RESPONSE(0)) // FDEOR_DEFAULT: standard prompt
        }
    }
}

/// Native Save dialog (IFileSaveDialog) used instead of rfd so the filter list and the
/// default extension can be set independently. rfd always derives the dialog's default
/// extension from the first filter, which turns an untitled document into
/// "无标题.*" when "All files" is the first filter; here no default extension is set
/// unless the file already has one.
#[cfg(windows)]
fn save_file_dialog(filters: &[(String, Vec<String>)], selected: u32, default_name: &str, default_ext: Option<&str>) -> Option<PathBuf> {
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoCreateInstance, CoInitializeEx,
        CoTaskMemFree, CoUninitialize,
    };
    use windows::Win32::UI::Shell::Common::COMDLG_FILTERSPEC;
    use windows::Win32::UI::Shell::{FileSaveDialog, IFileDialogEvents, IFileSaveDialog, SIGDN_FILESYSPATH};
    use windows::core::{HSTRING, PCWSTR, PWSTR};
    unsafe {
        let init = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        let owned = init.is_ok();
        let result = (|| -> windows::core::Result<Option<PathBuf>> {
            let dialog: IFileSaveDialog = CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER)?;
            let labels: Vec<HSTRING> = filters.iter().map(|(l, _)| HSTRING::from(l.as_str())).collect();
            let patterns: Vec<HSTRING> = filters
                .iter()
                .map(|(_, exts)| HSTRING::from(exts.iter().map(|e| format!("*.{e}")).collect::<Vec<_>>().join(";")))
                .collect();
            let specs: Vec<COMDLG_FILTERSPEC> = labels
                .iter()
                .zip(patterns.iter())
                .map(|(l, p)| COMDLG_FILTERSPEC { pszName: PCWSTR(l.as_ptr()), pszSpec: PCWSTR(p.as_ptr()) })
                .collect();
            dialog.SetFileTypes(&specs)?;
            dialog.SetFileTypeIndex(selected.max(1))?;
            dialog.SetFileName(&HSTRING::from(default_name))?;
            if let Some(ext) = default_ext {
                dialog.SetDefaultExtension(&HSTRING::from(ext))?;
            }
            let events: IFileDialogEvents = save_events::SaveDialogEvents { filters: filters.to_vec() }.into();
            let cookie = dialog.Advise(&events).unwrap_or(0);
            let shown = dialog.Show(None);
            if cookie != 0 {
                let _ = dialog.Unadvise(cookie);
            }
            if shown.is_err() {
                return Ok(None); // cancelled
            }
            let item = dialog.GetResult()?;
            let name: PWSTR = item.GetDisplayName(SIGDN_FILESYSPATH)?;
            let path = name.to_string().unwrap_or_default();
            CoTaskMemFree(Some(name.0 as *const core::ffi::c_void));
            if path.is_empty() {
                return Ok(None);
            }
            let path = PathBuf::from(path);
            Ok(Some(match dialog.GetFileTypeIndex() {
                Ok(index) if index >= 1 => with_type_extension(path, filters, index),
                _ => path,
            }))
        })();
        if owned {
            CoUninitialize();
        }
        result.unwrap_or(None)
    }
}

/// WebView2 keeps its profile (cache, GPU data, ...) here instead of next to
/// the exe, so the program folder stays a single file.
fn webview_data_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let dir = base.join("rNotepad").join("WebView2");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn store_path() -> PathBuf {
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("rNotepad").join("store.json")
}

fn load_store() -> serde_json::Map<String, Value> {
    fs::read_to_string(store_path())
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

/// Cross-process lock for read-modify-write of store.json, so two rNotepad windows
/// changing different keys do not overwrite each other's update.
#[cfg(windows)]
struct StoreLock(windows::Win32::Foundation::HANDLE);
#[cfg(windows)]
impl StoreLock {
    fn acquire() -> Option<Self> {
        use windows::Win32::Foundation::{CloseHandle, WAIT_ABANDONED, WAIT_OBJECT_0};
        use windows::Win32::System::Threading::{CreateMutexW, WaitForSingleObject};
        use windows::core::PCWSTR;
        let name: Vec<u16> = "Local\\rNotepadStoreMutex".encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            let h = CreateMutexW(None, false, PCWSTR(name.as_ptr())).ok()?;
            let r = WaitForSingleObject(h, 5000);
            if r == WAIT_OBJECT_0 || r == WAIT_ABANDONED {
                Some(StoreLock(h))
            } else {
                let _ = CloseHandle(h);
                None
            }
        }
    }
}
#[cfg(windows)]
impl Drop for StoreLock {
    fn drop(&mut self) {
        use windows::Win32::System::Threading::ReleaseMutex;
        unsafe {
            let _ = ReleaseMutex(self.0);
            let _ = windows::Win32::Foundation::CloseHandle(self.0);
        }
    }
}
#[cfg(not(windows))]
struct StoreLock;
#[cfg(not(windows))]
impl StoreLock {
    fn acquire() -> Option<Self> { Some(StoreLock) }
}

fn persist_store(map: &serde_json::Map<String, Value>) {
    let path = store_path();
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    if let Ok(s) = serde_json::to_string(map) {
        // Write a temp file and swap it in, so another window reading the store never
        // sees a half-written file. The temp name is per process: two windows saving at
        // the same time must not overwrite each other's temp file before the rename.
        let tmp = path.with_extension(format!("json.{}.tmp", std::process::id()));
        if fs::write(&tmp, s).is_ok() {
            let _ = fs::rename(&tmp, &path);
        } else {
            let _ = fs::remove_file(&tmp);
        }
    }
}

/// Last (path, mtime, length) this process read from or wrote to store.json. If the file
/// on disk still matches, the in-memory map is already current and can be updated in place
/// instead of re-reading and re-parsing the whole JSON file on every debounced save.
static STORE_SIG: Mutex<Option<(PathBuf, u64, u64)>> = Mutex::new(None);

fn store_file_sig(path: &Path) -> Option<(u64, u64)> {
    let meta = fs::metadata(path).ok()?;
    Some((mtime_ms(path).unwrap_or(0), meta.len()))
}

/// Applies one change to the store and keeps the in-memory copy in sync. Another window
/// may have written keys since this one started; the file is only re-read when its
/// metadata no longer matches what this process last read/wrote.
fn store_update<F: FnOnce(&mut serde_json::Map<String, Value>)>(
    mem: &Rc<RefCell<serde_json::Map<String, Value>>>,
    change: F,
) {
    let _lock = StoreLock::acquire();
    let path = store_path();
    let disk_sig = store_file_sig(&path);
    let unchanged = match (disk_sig, STORE_SIG.lock().ok().and_then(|g| g.clone())) {
        (Some((mtime, len)), Some((last_path, last_mtime, last_len))) => {
            last_path == path && last_mtime == mtime && last_len == len
        }
        _ => false,
    };
    let mut map = mem.borrow_mut();
    let mut fresh = if unchanged { std::mem::take(&mut *map) } else { load_store() };
    change(&mut fresh);
    persist_store(&fresh);
    if let Some((mtime, len)) = store_file_sig(&path) {
        if let Ok(mut g) = STORE_SIG.lock() {
            *g = Some((path, mtime, len));
        }
    }
    *map = fresh;
}

const WIN_STATE_KEY: &str = "rnotepad.window.v1";

/// Large unsaved text tabs are stored as per-tab draft files beside store.json instead
/// of embedding megabytes in the session JSON on every debounce tick.
fn valid_draft_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn session_draft_path(id: &str) -> Option<PathBuf> {
    if !valid_draft_id(id) {
        return None;
    }
    let base = store_path().parent().map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
    Some(base.join("session_drafts").join(format!("{}.txt", id)))
}

fn save_session_draft(id: &str, text: &str) -> bool {
    let Some(path) = session_draft_path(id) else { return false; };
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let tmp = path.with_extension(format!("txt.{}.tmp", std::process::id()));
    if fs::write(&tmp, text.as_bytes()).is_ok() && fs::rename(&tmp, &path).is_ok() {
        true
    } else {
        let _ = fs::remove_file(&tmp);
        false
    }
}

fn load_session_draft(id: &str) -> Option<String> {
    let path = session_draft_path(id)?;
    fs::read_to_string(path).ok()
}

fn delete_session_draft(id: &str) {
    if let Some(path) = session_draft_path(id) {
        let _ = fs::remove_file(path);
    }
}

/// Saved normal (non-maximized) window geometry: (x, y, w, h, maximized).
fn load_window_state(store: &serde_json::Map<String, Value>) -> Option<(i32, i32, u32, u32, bool)> {
    let raw = store.get(WIN_STATE_KEY)?.as_str()?;
    let v: Value = serde_json::from_str(raw).ok()?;
    Some((
        v.get("x")?.as_i64()? as i32,
        v.get("y")?.as_i64()? as i32,
        v.get("w")?.as_u64()? as u32,
        v.get("h")?.as_u64()? as u32,
        v.get("max").and_then(|b| b.as_bool()).unwrap_or(false),
    ))
}

/// Startup window position setting: "remember" (default) or "center".
fn start_position(store: &serde_json::Map<String, Value>) -> String {
    store
        .get("rnotepad.settings.v1")
        .and_then(|v| v.as_str())
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .and_then(|v| v.get("windowStart").and_then(|x| x.as_str()).map(String::from))
        .unwrap_or_else(|| "remember".to_string())
}

#[cfg(windows)]
fn win_is_maximized(window: &Window) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::IsZoomed;
    unsafe { IsZoomed(HWND(window.hwnd() as *mut core::ffi::c_void)).as_bool() }
}

#[cfg(not(windows))]
fn win_is_maximized(window: &Window) -> bool {
    window.is_maximized()
}

/// State saved while the window is in our custom borderless fullscreen.
/// Fullscreen covers the whole monitor as a topmost window (taskbar stays behind)
/// without going through tao's fullscreen style rewrite, which dropped the DWM
/// blur accent on the subsequent maximize transition.
#[derive(Clone, Copy)]
struct FullscreenSaved {
    was_maximized: bool,
    was_on_top: bool,
    normal: (i32, i32, u32, u32),
}

fn current_monitor_rect(window: &Window) -> Option<(i32, i32, u32, u32)> {
    let m = window.current_monitor()?;
    let p: PhysicalPosition<i32> = m.position();
    let s: PhysicalSize<u32> = m.size();
    if s.width < 100 || s.height < 100 {
        return None;
    }
    Some((p.x, p.y, s.width, s.height))
}

#[cfg(windows)]
fn set_window_topmost_rect(
    window: &Window,
    rect: Option<(i32, i32, u32, u32)>,
    topmost: bool,
    activate: bool,
) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
    };
    let hwnd = HWND(window.hwnd() as *mut core::ffi::c_void);
    let after = Some(if topmost { HWND_TOPMOST } else { HWND_NOTOPMOST });
    let (x, y, w, h, mut flags) = match rect {
        Some((x, y, w, h)) => (x, y, w as i32, h as i32, SWP_SHOWWINDOW),
        None => (0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW),
    };
    if !activate {
        flags |= SWP_NOACTIVATE;
    }
    unsafe {
        let _ = SetWindowPos(hwnd, after, x, y, w, h, flags);
    }
}

#[cfg(not(windows))]
fn set_window_topmost_rect(
    window: &Window,
    rect: Option<(i32, i32, u32, u32)>,
    topmost: bool,
    _activate: bool,
) {
    if let Some((x, y, w, h)) = rect {
        window.set_inner_size(PhysicalSize::new(w, h));
        window.set_outer_position(PhysicalPosition::new(x, y));
    }
    window.set_always_on_top(topmost);
}

fn enter_fullscreen(
    window: &Window,
    geom: &Rc<RefCell<(i32, i32, u32, u32)>>,
    saved_slot: &Rc<RefCell<Option<FullscreenSaved>>>,
    was_on_top: bool,
) -> bool {
    if saved_slot.borrow().is_some() {
        return false;
    }
    let Some(rect) = current_monitor_rect(window) else {
        return false;
    };
    let was_maximized = win_is_maximized(window);
    let mut normal = if was_maximized {
        *geom.borrow()
    } else {
        current_normal_geometry(window).unwrap_or(*geom.borrow())
    };
    if was_maximized {
        window.set_maximized(false);
        if let Some(fitted) = restore_normal_geometry(window, normal) {
            normal = fitted;
        } else if let Some(cur) = current_normal_geometry(window) {
            normal = cur;
        }
    }
    *geom.borrow_mut() = normal;
    *saved_slot.borrow_mut() = Some(FullscreenSaved {
        was_maximized,
        was_on_top,
        normal,
    });
    set_window_topmost_rect(window, Some(rect), true, true);
    window.set_focus();
    true
}

fn exit_fullscreen(
    window: &Window,
    geom: &Rc<RefCell<(i32, i32, u32, u32)>>,
    saved_slot: &Rc<RefCell<Option<FullscreenSaved>>>,
    target_maximized: bool,
) -> bool {
    let Some(saved) = saved_slot.borrow_mut().take() else {
        return false;
    };
    if let Some(fitted) = restore_normal_geometry(window, saved.normal) {
        *geom.borrow_mut() = fitted;
    }
    set_window_topmost_rect(window, None, saved.was_on_top, false);
    if target_maximized {
        window.set_maximized(true);
    }
    true
}

fn reported_maximized(window: &Window, saved_slot: &Rc<RefCell<Option<FullscreenSaved>>>) -> bool {
    if let Some(saved) = *saved_slot.borrow() {
        saved.was_maximized
    } else {
        win_is_maximized(window)
    }
}

fn send_win_state(
    slot: &Rc<RefCell<Option<WebView>>>,
    window: &Window,
    saved_slot: &Rc<RefCell<Option<FullscreenSaved>>>,
    req_id: Option<&Value>,
) {
    let mut msg = json!({
        "type": "winState",
        "maximized": reported_maximized(window, saved_slot),
        "fullscreen": saved_slot.borrow().is_some()
    });
    if let Some(id) = req_id {
        msg["reqId"] = id.clone();
    }
    send_to_js(slot, &msg);
}

fn resize_direction_for(key: &str) -> Option<ResizeDirection> {
    match key {
        "n" => Some(ResizeDirection::North),
        "s" => Some(ResizeDirection::South),
        "e" => Some(ResizeDirection::East),
        "w" => Some(ResizeDirection::West),
        "ne" => Some(ResizeDirection::NorthEast),
        "nw" => Some(ResizeDirection::NorthWest),
        "se" => Some(ResizeDirection::SouthEast),
        "sw" => Some(ResizeDirection::SouthWest),
        _ => None,
    }
}

/// "Always on top" flag saved with the other settings.
fn always_on_top_setting(store: &serde_json::Map<String, Value>) -> bool {
    store
        .get("rnotepad.settings.v1")
        .and_then(|v| v.as_str())
        .and_then(|s| serde_json::from_str::<Value>(s).ok())
        .and_then(|v| v.get("alwaysOnTop").and_then(|x| x.as_bool()))
        .unwrap_or(false)
}

// ================= HTML preview protocol =================
// The preview iframe is served through a read-only `rnp://` protocol (mapped by
// wry to http://rnp.localhost/...). Only directories registered by the page
// (the folder of an opened .html file) may be read.

type PreviewRoots = Arc<Mutex<Vec<PathBuf>>>;

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn preview_mime_for(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "txt" => "text/plain; charset=utf-8",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

/// Finds an HTML/Text/CSS charset declaration in the first 4 KB and maps it to encoding_rs.
fn preview_sniff_charset(bytes: &[u8]) -> Option<&'static encoding_rs::Encoding> {
    let n = bytes.len().min(4096);
    let head = String::from_utf8_lossy(&bytes[..n]).to_ascii_lowercase();
    let mut rest = head.as_str();
    while let Some(pos) = rest.find("charset") {
        let after = &rest[pos + 7..];
        let after = after.trim_start();
        let after = after.strip_prefix('=').unwrap_or(after).trim_start();
        let after = after.strip_prefix('"').or_else(|| after.strip_prefix('\'')).unwrap_or(after);
        let label: String = after
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        if !label.is_empty() {
            if let Some(enc) = encoding_rs::Encoding::for_label(label.as_bytes()) {
                return Some(enc);
            }
        }
        rest = &rest[pos + 7..];
    }
    None
}

/// Local preview assets are served as UTF-8. Transcode legacy-encoded text files (BOM,
/// declared charset, or invalid UTF-8 fallback) so iframes/CSS/JS do not render garbled.
fn preview_transcode(bytes: Vec<u8>, ext: &str) -> Vec<u8> {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return bytes[3..].to_vec();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (s, _, _) = encoding_rs::UTF_16LE.decode(&bytes[2..]);
        return s.into_owned().into_bytes();
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (s, _, _) = encoding_rs::UTF_16BE.decode(&bytes[2..]);
        return s.into_owned().into_bytes();
    }
    let sniffable = matches!(ext, "html" | "htm" | "css" | "txt");
    let text_like = sniffable || matches!(ext, "js" | "mjs" | "json");
    if !text_like {
        return bytes;
    }
    if sniffable {
        if let Some(enc) = preview_sniff_charset(&bytes) {
            if enc != encoding_rs::UTF_8 {
                let (s, _, _) = enc.decode(&bytes);
                return s.into_owned().into_bytes();
            }
        }
    }
    if std::str::from_utf8(&bytes).is_err() {
        let enc = encoding_rs::Encoding::for_label(b"gb18030").unwrap_or(encoding_rs::UTF_8);
        let (s, _, _) = enc.decode(&bytes);
        return s.into_owned().into_bytes();
    }
    bytes
}

fn preview_deny(code: u16, msg: &'static str) -> wry::http::Response<Cow<'static, [u8]>> {
    wry::http::Response::builder()
        .status(code)
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("Access-Control-Allow-Origin", "*")
        .body(Cow::Borrowed(msg.as_bytes()))
        .unwrap()
}

/// Serves `/p/<windows path>` from disk when it lies inside a registered root.
fn preview_protocol_response(roots: &PreviewRoots, uri_path: &str) -> wry::http::Response<Cow<'static, [u8]>> {
    let decoded = percent_decode(uri_path);
    let rel = decoded.strip_prefix("/p/").unwrap_or("");
    if rel.is_empty() {
        return preview_deny(400, "bad path");
    }
    let win_path = rel.replace('/', "\\");
    let canon = match fs::canonicalize(PathBuf::from(&win_path)) {
        Ok(p) => p,
        Err(_) => return preview_deny(404, "not found"),
    };
    let allowed = roots
        .lock()
        .map(|r| r.iter().any(|root| canon.starts_with(root)))
        .unwrap_or(false);
    if !allowed {
        return preview_deny(403, "forbidden");
    }
    let meta = match fs::metadata(&canon) {
        Ok(m) => m,
        Err(_) => return preview_deny(404, "not found"),
    };
    if !meta.is_file() {
        return preview_deny(404, "not found");
    }
    if meta.len() > PREVIEW_FILE_MAX_BYTES {
        return preview_deny(413, "file too large");
    }
    match fs::read(&canon) {
        Ok(bytes) => {
            let ext = canon
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();
            let body = preview_transcode(bytes, &ext);
            wry::http::Response::builder()
                .status(200)
                .header("Content-Type", preview_mime_for(&canon))
                .header("Access-Control-Allow-Origin", "*")
                .header("Cache-Control", "no-store")
                .body(Cow::Owned(body))
                .unwrap()
        }
        Err(_) => preview_deny(404, "not found"),
    }
}

/// Work area and monitor rect (physical px) of the monitor nearest to the given rect.
/// Returns (monitor_l, monitor_t, monitor_r, monitor_b, work_l, work_t, work_r, work_b).
#[cfg(windows)]
fn monitor_work_area(x: i32, y: i32, w: u32, h: u32) -> Option<(i32, i32, i32, i32, i32, i32, i32, i32)> {
    #[repr(C)]
    struct Rect { left: i32, top: i32, right: i32, bottom: i32 }
    #[repr(C)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: Rect,
        rc_work: Rect,
        dw_flags: u32,
    }
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MonitorFromRect(lprc: *const Rect, flags: u32) -> *mut core::ffi::c_void;
        fn GetMonitorInfoW(hmonitor: *mut core::ffi::c_void, lpmi: *mut MonitorInfo) -> i32;
    }
    let rc = Rect {
        left: x,
        top: y,
        right: x.saturating_add(w as i32),
        bottom: y.saturating_add(h as i32),
    };
    unsafe {
        // MONITOR_DEFAULTTONEAREST = 2
        let hm = MonitorFromRect(&rc, 2);
        if hm.is_null() {
            return None;
        }
        let mut mi = MonitorInfo {
            cb_size: std::mem::size_of::<MonitorInfo>() as u32,
            rc_monitor: Rect { left: 0, top: 0, right: 0, bottom: 0 },
            rc_work: Rect { left: 0, top: 0, right: 0, bottom: 0 },
            dw_flags: 0,
        };
        if GetMonitorInfoW(hm, &mut mi) == 0 {
            return None;
        }
        Some((
            mi.rc_monitor.left, mi.rc_monitor.top, mi.rc_monitor.right, mi.rc_monitor.bottom,
            mi.rc_work.left, mi.rc_work.top, mi.rc_work.right, mi.rc_work.bottom,
        ))
    }
}
#[cfg(not(windows))]
fn monitor_work_area(_x: i32, _y: i32, _w: u32, _h: u32) -> Option<(i32, i32, i32, i32, i32, i32, i32, i32)> {
    None
}

/// True when the rect is visibly on a monitor and its size fits that monitor's work area.
/// Used to reject transient maximized bounds and geometry saved on a larger display.
fn valid_normal_geometry(x: i32, y: i32, w: u32, h: u32) -> bool {
    if w < 200 || h < 150 {
        return false;
    }
    let Some((ml, mt, mr, mb, wl, wt, wr, wb)) = monitor_work_area(x, y, w, h) else {
        return false;
    };
    let ix = (x + w as i32).min(mr) - x.max(ml);
    let iy = (y + h as i32).min(mb) - y.max(mt);
    if ix < 120 || iy < 80 {
        return false;
    }
    let ww = (wr - wl).max(0) as u32;
    let wh = (wb - wt).max(0) as u32;
    w <= ww && h <= wh
}

/// Fits a saved normal window rect onto its current monitor's work area.
/// Returns None when the saved size is larger than the current screen (for example
/// after switching from a 4K monitor to a smaller one), so startup falls back to the
/// default centered size instead of restoring an oversized, un-resizable window.
fn fit_rect_to_work_area(
    x: i32, y: i32, w: u32, h: u32,
    wl: i32, wt: i32, wr: i32, wb: i32,
) -> Option<(i32, i32, u32, u32)> {
    let ww = (wr - wl).max(0) as u32;
    let wh = (wb - wt).max(0) as u32;
    if w > ww || h > wh {
        return None;
    }
    let nx = x.clamp(wl, (wr - w as i32).max(wl));
    let ny = y.clamp(wt, (wb - h as i32).max(wt));
    Some((nx, ny, w, h))
}

fn fit_saved_geometry(x: i32, y: i32, w: u32, h: u32) -> Option<(i32, i32, u32, u32)> {
    if w < 200 || h < 150 {
        return None;
    }
    let (ml, mt, mr, mb, wl, wt, wr, wb) = monitor_work_area(x, y, w, h)?;
    let ix = (x + w as i32).min(mr) - x.max(ml);
    let iy = (y + h as i32).min(mb) - y.max(mt);
    if ix < 120 || iy < 80 {
        return None;
    }
    fit_rect_to_work_area(x, y, w, h, wl, wt, wr, wb)
}

/// True when the window is in its normal state and its bounds should update the
/// remembered normal geometry. Fullscreen uses the whole monitor, so it must never
/// overwrite the pre-fullscreen rect; the first normal frame after leaving maximized
/// is skipped because Windows may still report the maximized bounds there.
fn should_track_normal_geometry(
    maximized: bool,
    fullscreen: bool,
    minimized: bool,
    was_maximized: bool,
) -> bool {
    !maximized && !fullscreen && !minimized && !was_maximized
}

fn current_normal_geometry(window: &Window) -> Option<(i32, i32, u32, u32)> {
    let p = window.outer_position().ok()?;
    let s = window.inner_size();
    if valid_normal_geometry(p.x, p.y, s.width, s.height) {
        Some((p.x, p.y, s.width, s.height))
    } else {
        None
    }
}

/// Applies the explicitly recorded pre-maximize normal geometry, then makes sure the
/// result fits the current monitor's work area (DPI/min-size clamping is reflected in
/// the returned tuple).
fn restore_normal_geometry(window: &Window, g: (i32, i32, u32, u32)) -> Option<(i32, i32, u32, u32)> {
    let (x, y, w, h) = g;
    if w >= 200 && h >= 150 && valid_normal_geometry(x, y, w, h) {
        window.set_inner_size(PhysicalSize::new(w, h));
        window.set_outer_position(PhysicalPosition::new(x, y));
    }
    ensure_normal_window_fits(window)
}

/// Keeps a restored normal window on-screen and within the current monitor's work
/// area. If it is larger than the work area, resets it to a comfortable centered size.
fn ensure_normal_window_fits(window: &Window) -> Option<(i32, i32, u32, u32)> {
    let p = window.outer_position().ok()?;
    let s = window.inner_size();
    if s.width < 200 || s.height < 150 {
        return None;
    }
    let (_ml, _mt, _mr, _mb, wl, wt, wr, wb) = monitor_work_area(p.x, p.y, s.width, s.height)?;
    let ww = (wr - wl).max(1) as u32;
    let wh = (wb - wt).max(1) as u32;
    if s.width <= ww && s.height <= wh {
        let nx = p.x.clamp(wl, (wr - s.width as i32).max(wl));
        let ny = p.y.clamp(wt, (wb - s.height as i32).max(wt));
        if nx != p.x || ny != p.y {
            window.set_outer_position(PhysicalPosition::new(nx, ny));
        }
        return Some((nx, ny, s.width, s.height));
    }
    let sf = window.scale_factor();
    let max_w = (ww as i32 - 80).max(320);
    let max_h = (wh as i32 - 80).max(240);
    let tw = (((1280.0 * sf).round() as i32).min(max_w).max(720.min(ww as i32))).min(ww as i32) as u32;
    let th = (((820.0 * sf).round() as i32).min(max_h).max(480.min(wh as i32))).min(wh as i32) as u32;
    let nx = wl + (ww as i32 - tw as i32) / 2;
    let ny = wt + (wh as i32 - th as i32) / 2;
    window.set_inner_size(PhysicalSize::new(tw, th));
    window.set_outer_position(PhysicalPosition::new(nx, ny));
    Some((nx, ny, tw, th))
}

fn window_state_json(
    geom: &Rc<RefCell<(i32, i32, u32, u32)>>,
    window: &Window,
    fullscreen: &Rc<RefCell<Option<FullscreenSaved>>>,
) -> Option<String> {
    let (g, max) = if let Some(saved) = *fullscreen.borrow() {
        (saved.normal, saved.was_maximized)
    } else {
        (*geom.borrow(), win_is_maximized(window))
    };
    if g.2 < 100 || g.3 < 100 {
        return None;
    }
    Some(json!({"x": g.0, "y": g.1, "w": g.2, "h": g.3, "max": max}).to_string())
}

const SESSION_KEY: &str = "rnotepad.session.v1";

/// Writes the window geometry and session snapshot in one store update (one disk write).
fn save_close_state(
    store: &Rc<RefCell<serde_json::Map<String, Value>>>,
    win_state: Option<String>,
    session: Option<String>,
) {
    if win_state.is_none() && session.is_none() {
        return;
    }
    store_update(store, |map| {
        if let Some(v) = win_state {
            map.insert(WIN_STATE_KEY.to_string(), Value::String(v));
        }
        if let Some(s) = session {
            map.insert(SESSION_KEY.to_string(), Value::String(s));
        }
    });
}

/// Hides the window first so closing feels immediate even if the store write is slow,
/// then persists geometry + session in one write and exits without waiting for WebView2
/// teardown.
fn finish_close(
    store: &Rc<RefCell<serde_json::Map<String, Value>>>,
    geom: &Rc<RefCell<(i32, i32, u32, u32)>>,
    window: &Window,
    fullscreen: &Rc<RefCell<Option<FullscreenSaved>>>,
    session: Option<String>,
) -> ! {
    let win_state = window_state_json(geom, window, fullscreen);
    window.set_visible(false);
    save_close_state(store, win_state, session);
    std::process::exit(0);
}

fn mime_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("bmp") => "image/bmp",
        Some("svg") => "image/svg+xml",
        Some("ico") => "image/x-icon",
        _ => "application/octet-stream",
    }
}

fn resolve_relative(base_file: &str, target: &str) -> Option<PathBuf> {
    let t = target.trim();
    if t.is_empty() {
        return None;
    }
    let p = PathBuf::from(t);
    if p.is_absolute() {
        return Some(p);
    }
    let base = PathBuf::from(base_file);
    let dir = base.parent()?;
    Some(dir.join(p))
}

fn send_to_js(slot: &Rc<RefCell<Option<WebView>>>, payload: &Value) {
    if let Some(webview) = slot.borrow().as_ref() {
        if let Ok(serialized) = serde_json::to_string(payload) {
            let _ = webview.evaluate_script(&format!("window.__host && window.__host({});", serialized));
        }
    }
}

const SESSION_CHUNK_BYTES: usize = 150_000;

/// Sends the remembered session to the page. Small sessions go in one message;
/// large ones are split into char-boundary-safe chunks so a single script
/// evaluation never has to carry megabytes of JSON.
fn send_session_to_js(slot: &Rc<RefCell<Option<WebView>>>, req_id: &Value, session: Option<String>) {
    let Some(session) = session else {
        send_to_js(slot, &json!({"type": "sessionData", "reqId": req_id, "session": Value::Null}));
        return;
    };
    if session.len() <= SESSION_CHUNK_BYTES {
        send_to_js(slot, &json!({"type": "sessionData", "reqId": req_id, "session": session}));
        return;
    }
    let mut chunks: Vec<&str> = Vec::new();
    let mut start = 0usize;
    while start < session.len() {
        let mut end = (start + SESSION_CHUNK_BYTES).min(session.len());
        while end > start && !session.is_char_boundary(end) {
            end -= 1;
        }
        if end == start {
            break;
        }
        chunks.push(&session[start..end]);
        start = end;
    }
    let total = chunks.len();
    for (index, chunk) in chunks.iter().enumerate() {
        send_to_js(
            slot,
            &json!({
                "type": "sessionChunk",
                "chunkId": req_id,
                "index": index,
                "total": total,
                "data": chunk
            }),
        );
    }
    send_to_js(slot, &json!({"type": "sessionData", "reqId": req_id, "chunked": true}));
}

fn mtime_ms(path: &Path) -> Option<u64> {
    let md = fs::metadata(path).ok()?;
    let modified = md.modified().ok()?;
    let d = modified.duration_since(UNIX_EPOCH).ok()?;
    Some(d.as_millis() as u64)
}

fn decode_utf16(bytes: &[u8], little_endian: bool) -> String {
    let mut units = Vec::with_capacity(bytes.len() / 2);
    let mut i = 0;
    while i + 1 < bytes.len() {
        let u = if little_endian {
            u16::from_le_bytes([bytes[i], bytes[i + 1]])
        } else {
            u16::from_be_bytes([bytes[i], bytes[i + 1]])
        };
        units.push(u);
        i += 2;
    }
    String::from_utf16_lossy(&units)
}

fn label_for(enc: &'static encoding_rs::Encoding) -> String {
    enc.name().to_ascii_lowercase()
}

/// Decode raw bytes into (normalized text with \n, encoding label, line ending label).
fn decode_bytes(bytes: &[u8], requested: &str) -> (String, String, String) {
    let enc_label: String;
    let text: String;

    if requested.is_empty() || requested == "auto" {
        if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
            enc_label = "utf-8-bom".to_string();
            text = String::from_utf8_lossy(&bytes[3..]).into_owned();
        } else if bytes.starts_with(&[0xFF, 0xFE]) {
            enc_label = "utf-16le".to_string();
            text = decode_utf16(&bytes[2..], true);
        } else if bytes.starts_with(&[0xFE, 0xFF]) {
            enc_label = "utf-16be".to_string();
            text = decode_utf16(&bytes[2..], false);
        } else {
            match std::str::from_utf8(bytes) {
                Ok(s) => {
                    enc_label = "utf-8".to_string();
                    text = s.to_string();
                }
                Err(_) => {
                    let mut detector =
                        chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Allow);
                    detector.feed(bytes, true);
                    let enc = detector.guess(None, chardetng::Utf8Detection::Allow);
                    let (cow, _, _) = enc.decode(bytes);
                    enc_label = label_for(enc);
                    text = cow.into_owned();
                }
            }
        }
    } else {
        match requested {
            "utf-8" => {
                enc_label = "utf-8".to_string();
                let b = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF][..]).unwrap_or(bytes);
                text = String::from_utf8_lossy(b).into_owned();
            }
            "utf-8-bom" => {
                enc_label = "utf-8-bom".to_string();
                let b = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF][..]).unwrap_or(bytes);
                text = String::from_utf8_lossy(b).into_owned();
            }
            "utf-16le" => {
                enc_label = "utf-16le".to_string();
                let b = bytes.strip_prefix(&[0xFF, 0xFE][..]).unwrap_or(bytes);
                text = decode_utf16(b, true);
            }
            "utf-16be" => {
                enc_label = "utf-16be".to_string();
                let b = bytes.strip_prefix(&[0xFE, 0xFF][..]).unwrap_or(bytes);
                text = decode_utf16(b, false);
            }
            other => {
                let enc = encoding_rs::Encoding::for_label(other.as_bytes()).unwrap_or(encoding_rs::UTF_8);
                let (cow, _, _) = enc.decode(bytes);
                enc_label = label_for(enc);
                text = cow.into_owned();
            }
        }
    }

    let mut text = text;
    let bom_bytes: usize = text.chars().take_while(|&c| c == '\u{feff}').map(char::len_utf8).sum();
    if bom_bytes > 0 {
        text.drain(..bom_bytes);
    }
    // Count line endings and normalize in as few passes as possible: LF-only files
    // (the common case) are returned without any extra copy.
    let raw = text.as_bytes();
    let (mut crlf, mut cr, mut lf) = (0usize, 0usize, 0usize);
    let mut i = 0usize;
    while i < raw.len() {
        match raw[i] {
            b'\r' => {
                if i + 1 < raw.len() && raw[i + 1] == b'\n' {
                    crlf += 1;
                    i += 2;
                } else {
                    cr += 1;
                    i += 1;
                }
            }
            b'\n' => {
                lf += 1;
                i += 1;
            }
            _ => i += 1,
        }
    }
    let eol = if crlf == 0 && cr == 0 && lf == 0 {
        "crlf"
    } else if crlf >= cr && crlf >= lf {
        "crlf"
    } else if cr > lf {
        "cr"
    } else {
        "lf"
    };
    let has_cr = text.as_bytes().contains(&b'\r');
    let normalized = if has_cr {
        let mut out = String::with_capacity(text.len());
        let mut chars = text.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '\r' {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                out.push('\n');
            } else {
                out.push(c);
            }
        }
        out
    } else {
        text
    };
    (normalized, enc_label, eol.to_string())
}




/// For HTML/XML/CSS bytes that are not valid UTF-8, use the charset declared inside the
/// document instead of statistical guessing. Returns an encoding label for decode_bytes.
fn sniff_declared_text_encoding(path: &Path, bytes: &[u8]) -> Option<String> {
    let ext = path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).unwrap_or_default();
    if !matches!(ext.as_str(), "html" | "htm" | "xml" | "css") {
        return None;
    }
    if std::str::from_utf8(bytes).is_ok() {
        return None;
    }
    let enc = preview_sniff_charset(bytes)?;
    if enc == encoding_rs::UTF_8 {
        None
    } else {
        Some(label_for(enc))
    }
}

/// Builds the `readFile` reply: decoded text, inline hex for small binaries, or a
/// descriptor for the paged hex viewer when the binary is bigger than the inline limit.
fn read_file_response(path: &Path, path_str: &str, enc: &str, sniff: bool, req_id: &Value) -> Value {
    if sniff {
        match sniff_binary_file(path) {
            Ok(Some(size)) => {
                let mtime = mtime_ms(path).unwrap_or(0);
                if size <= BINARY_INLINE_MAX_BYTES as u64 {
                    return match fs::read(path) {
                        Ok(bytes) => {
                            let (hex, shown) = hex_dump(&bytes, usize::MAX);
                            json!({
                                "type": "fileData",
                                "reqId": req_id,
                                "path": path_str,
                                "content": hex,
                                "encoding": "binary",
                                "lineEnding": "lf",
                                "mtime": mtime,
                                "binary": true,
                                "size": bytes.len(),
                                "shown": shown
                            })
                        }
                        Err(e) => json!({
                            "type": "fileError",
                            "reqId": req_id,
                            "path": path_str,
                            "error": format!("{}", e)
                        }),
                    };
                }
                return json!({
                    "type": "fileData",
                    "reqId": req_id,
                    "path": path_str,
                    "content": "",
                    "encoding": "binary",
                    "lineEnding": "lf",
                    "mtime": mtime,
                    "binary": true,
                    "big": true,
                    "size": size,
                    "lines": (size as usize).div_ceil(HEX_LINE_BYTES)
                });
            }
            Ok(None) => {}
            Err(e) => {
                return json!({
                    "type": "fileError",
                    "reqId": req_id,
                    "path": path_str,
                    "error": format!("{}", e)
                });
            }
        }
    }
    // Big text files are never read into one string: the paged text viewer gets a
    // descriptor and indexes / decodes visual rows on demand.
    if let Ok(meta) = fs::metadata(path) {
        if meta.len() > TEXT_BIG_MAX_BYTES {
            let (label, bom) = match resolve_text_encoding(path, enc) {
                Ok(v) => v,
                Err(e) => {
                    return json!({
                        "type": "fileError",
                        "reqId": req_id,
                        "path": path_str,
                        "error": format!("{}", e)
                    });
                }
            };
            let eol = detect_eol_sample(path, &label, bom);
            return match get_text_index(path, path_str, &label) {
                Ok(idx) => json!({
                    "type": "fileData",
                    "reqId": req_id,
                    "path": path_str,
                    "content": "",
                    "encoding": label,
                    "lineEnding": eol,
                    "mtime": idx.mtime,
                    "bigText": true,
                    "size": idx.size,
                    "rows": idx.row_starts.len(),
                    "lines": idx.lines
                }),
                Err(e) => json!({
                    "type": "fileError",
                    "reqId": req_id,
                    "path": path_str,
                    "error": format!("{}", e)
                }),
            };
        }
    }
    match fs::read(path) {
        Ok(bytes) => {
            let sniffed = if enc.is_empty() || enc == "auto" { sniff_declared_text_encoding(path, &bytes) } else { None };
            let (content, encoding, line_ending) = decode_bytes(&bytes, sniffed.as_deref().unwrap_or(enc));
            json!({
                "type": "fileData",
                "reqId": req_id,
                "path": path_str,
                "content": content,
                "encoding": encoding,
                "lineEnding": line_ending,
                "mtime": mtime_ms(path).unwrap_or(0)
            })
        }
        Err(e) => json!({
            "type": "fileError",
            "reqId": req_id,
            "path": path_str,
            "error": format!("{}", e)
        }),
    }
}

fn encode_text(text: &str, encoding: &str, eol: &str) -> Vec<u8> {
    let wants_crlf = eol == "crlf";
    let wants_cr = eol == "cr";
    let has_cr = text.as_bytes().contains(&b'\r');
    let has_lf = text.as_bytes().contains(&b'\n');
    // Normalize CRLF/CR and apply the requested EOL in one pass; LF files saved as LF
    // stay borrowed with no intermediate String allocation.
    let with_eol: Cow<'_, str> = if !has_cr && (!has_lf || (!wants_crlf && !wants_cr)) {
        Cow::Borrowed(text)
    } else {
        let extra = if wants_crlf { text.bytes().filter(|&b| b == b'\n').count() } else { 0 };
        let mut out = String::with_capacity(text.len() + extra);
        let mut chars = text.chars().peekable();
        while let Some(c) = chars.next() {
            let is_break = if c == '\r' {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                true
            } else {
                c == '\n'
            };
            if is_break {
                if wants_crlf {
                    out.push_str("\r\n");
                } else if wants_cr {
                    out.push('\r');
                } else {
                    out.push('\n');
                }
            } else {
                out.push(c);
            }
        }
        Cow::Owned(out)
    };
    match encoding {
        "utf-8-bom" => {
            let mut out = Vec::with_capacity(with_eol.len() + 3);
            out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            out.extend_from_slice(with_eol.as_bytes());
            out
        }
        "utf-16le" => {
            let mut out = Vec::with_capacity(2 + with_eol.len() * 2);
            out.extend_from_slice(&[0xFF, 0xFE]);
            for u in with_eol.encode_utf16() {
                out.extend_from_slice(&u.to_le_bytes());
            }
            out
        }
        "utf-16be" => {
            let mut out = Vec::with_capacity(2 + with_eol.len() * 2);
            out.extend_from_slice(&[0xFE, 0xFF]);
            for u in with_eol.encode_utf16() {
                out.extend_from_slice(&u.to_be_bytes());
            }
            out
        }
        "utf-8" | "" => with_eol.into_owned().into_bytes(),
        other => {
            let enc = encoding_rs::Encoding::for_label(other.as_bytes()).unwrap_or(encoding_rs::UTF_8);
            let (cow, _, _) = enc.encode(with_eol.as_ref());
            cow.into_owned()
        }
    }
}

/// A single Windows file name (no directory components, no forbidden characters).
fn valid_rename_name(name: &str) -> bool {
    if name.trim().is_empty() || name == "." || name == ".." || name.starts_with(' ') || name.ends_with(' ') || name.ends_with('.') {
        return false;
    }
    !name.chars().any(|c| c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'))
}

/// Parse "#rrggbb" into RGB bytes.
fn parse_hex_rgb(s: &str) -> Option<[u8; 3]> {
    let h = s.trim().trim_start_matches('#');
    if h.len() != 6 || !h.is_ascii() {
        return None;
    }
    let r = u8::from_str_radix(&h[0..2], 16).ok()?;
    let g = u8::from_str_radix(&h[2..4], 16).ok()?;
    let b = u8::from_str_radix(&h[4..6], 16).ok()?;
    Some([r, g, b])
}

/// Apply window translucency: frosted glass (plain blur-behind) behind the window.
/// `value` is the tint opacity (1.0 = fully opaque, accent disabled); `tint` is the RGB tint.
/// Plain blur-behind is used on purpose: Windows 10's acrylic blur (state 4) is much heavier
/// to composite and made dragging the window visibly sluggish.
#[cfg(windows)]
fn apply_opacity(window: &Window, value: f64, tint: [u8; 3]) {
    use windows::Win32::Foundation::HWND;
    #[repr(C)]
    struct AccentPolicy {
        accent_state: i32,
        accent_flags: i32,
        gradient_color: u32,
        animation_id: i32,
    }
    #[repr(C)]
    struct WinCompAttrData {
        attrib: i32,
        data: *mut core::ffi::c_void,
        size: usize,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetModuleHandleW(name: *const u16) -> *mut core::ffi::c_void;
        fn GetProcAddress(module: *mut core::ffi::c_void, name: *const u8) -> *mut core::ffi::c_void;
    }
    const ACCENT_DISABLED: i32 = 0;
    const ACCENT_ENABLE_BLURBEHIND: i32 = 3;
    const WCA_ACCENT_POLICY: i32 = 19;
    let v = value.clamp(0.2, 1.0);
    let hwnd = HWND(window.hwnd() as *mut core::ffi::c_void);
    let mut policy = if v >= 0.999 {
        AccentPolicy {
            accent_state: ACCENT_DISABLED,
            accent_flags: 0,
            gradient_color: 0,
            animation_id: 0,
        }
    } else {
        let a = (v * 255.0).round() as u32;
        let color = (a << 24)
            | ((tint[2] as u32) << 16)
            | ((tint[1] as u32) << 8)
            | (tint[0] as u32);
        AccentPolicy {
            accent_state: ACCENT_ENABLE_BLURBEHIND,
            accent_flags: 2,
            gradient_color: color,
            animation_id: 0,
        }
    };
    let mut data = WinCompAttrData {
        attrib: WCA_ACCENT_POLICY,
        data: &mut policy as *mut AccentPolicy as *mut core::ffi::c_void,
        size: std::mem::size_of::<AccentPolicy>(),
    };
    unsafe {
        // SetWindowCompositionAttribute is undocumented and missing from user32.lib.
        let wide: Vec<u16> = "user32.dll\0".encode_utf16().collect();
        let module = GetModuleHandleW(wide.as_ptr());
        if module.is_null() {
            return;
        }
        let proc = GetProcAddress(module, b"SetWindowCompositionAttribute\0".as_ptr());
        if proc.is_null() {
            return;
        }
        let f: unsafe extern "system" fn(HWND, *mut WinCompAttrData) -> i32 =
            std::mem::transmute(proc);
        f(hwnd, &mut data);
    }
}

#[cfg(not(windows))]
fn apply_opacity(_window: &Window, _value: f64, _tint: [u8; 3]) {}

/// Minimize the window (tao's set_minimized is a no-op for undecorated windows here).
#[cfg(windows)]
fn minimize_window(window: &Window) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{SW_MINIMIZE, ShowWindow};
    let hwnd = HWND(window.hwnd() as *mut core::ffi::c_void);
    unsafe {
        let _ = ShowWindow(hwnd, SW_MINIMIZE);
    }
}

#[cfg(not(windows))]
fn minimize_window(_window: &Window) {}

/// Opens a URL or a local path with the system default handler. Uses ShellExecuteW
/// directly instead of `cmd /C start`, so characters like `&` or `|` in the target
/// can never be interpreted as shell syntax.
#[cfg(windows)]
fn shell_open(target: &str) -> bool {
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    use windows::core::PCWSTR;
    let verb: Vec<u16> = "open\0".encode_utf16().collect();
    let file: Vec<u16> = target.encode_utf16().chain(std::iter::once(0)).collect();
    let r = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(verb.as_ptr()),
            PCWSTR(file.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    r.0 as isize > 32
}

#[cfg(not(windows))]
fn shell_open(_target: &str) -> bool {
    false
}

/// Window / taskbar icon (48x48 RGBA generated alongside the .ico).
fn set_app_icon(window: &Window) {
    const ICON_RGBA: &[u8] = include_bytes!("../assets/icon48.rgba");
    if let Ok(icon) = tao::window::Icon::from_rgba(ICON_RGBA.to_vec(), 48, 48) {
        window.set_window_icon(Some(icon.clone()));
        window.set_taskbar_icon(Some(icon));
    }
}

/// File associations: HKCU\Software\Classes (per-user, no elevation, wins over HKLM) and
/// HKLM\Software\Classes (system-wide, written by re-launching this exe with `--assoc-apply`
/// under a UAC prompt).
#[cfg(windows)]
#[cfg(windows)]
mod assoc;

#[cfg(windows)]
fn assoc_is_associated(ext: &str) -> bool {
    assoc::is_associated(ext)
}

#[cfg(windows)]
fn assoc_apply(all: &[String], on: &[String], lang: &str) -> bool {
    assoc::apply(all, on, lang)
}

#[cfg(windows)]
fn assoc_apply_user(all: &[String], on: &[String], lang: &str) -> bool {
    assoc::apply_user(all, on, lang)
}

#[cfg(windows)]
fn assoc_launch_elevated(all: &[String], on: &[String], lang: &str) -> bool {
    assoc::launch_elevated(all, on, lang)
}

#[cfg(windows)]
fn assoc_ensure_icons() {
    assoc::ensure_icons();
}

#[cfg(windows)]
fn assoc_ctx_enabled() -> bool {
    assoc::context_menu_enabled()
}

#[cfg(windows)]
fn assoc_ctx_apply(on: bool, lang: &str, exts: &[String]) -> bool {
    assoc::apply_context_menu(on, lang, exts)
}

#[cfg(windows)]
fn assoc_sync_lnk_verb() -> bool {
    assoc::sync_lnk_verb()
}

#[cfg(not(windows))]
fn assoc_ctx_enabled() -> bool {
    false
}

#[cfg(not(windows))]
fn assoc_ctx_apply(_on: bool, _lang: &str, _exts: &[String]) -> bool {
    false
}

#[cfg(not(windows))]
fn assoc_sync_lnk_verb() -> bool {
    false
}

#[cfg(not(windows))]
fn assoc_ensure_icons() {}

#[cfg(not(windows))]
fn assoc_is_associated(_ext: &str) -> bool {
    false
}

#[cfg(not(windows))]
fn assoc_apply(_all: &[String], _on: &[String], _lang: &str) -> bool {
    false
}

#[cfg(not(windows))]
fn assoc_apply_user(_all: &[String], _on: &[String], _lang: &str) -> bool {
    false
}

#[cfg(not(windows))]
fn assoc_launch_elevated(_all: &[String], _on: &[String], _lang: &str) -> bool {
    false
}

/// Event sent from a background thread (single-instance pipe or updater) to the UI thread.
#[derive(Debug)]
enum UserEvent {
    OpenPaths(Vec<String>),
    Update(Value),
}

#[cfg(windows)]
#[cfg(windows)]
mod single_instance;

#[cfg(not(windows))]
mod single_instance {
    use super::UserEvent;
    use tao::event_loop::EventLoopProxy;

    pub fn try_hand_off(_paths: &[String]) -> bool {
        false
    }
    pub fn start_server(_proxy: EventLoopProxy<UserEvent>) -> bool {
        true
    }
}

/// Waits for the previous rNotepad process to exit before a freshly swapped executable
/// starts its own single-instance pipe and WebView. Used by the self-updater.
#[cfg(windows)]
fn wait_for_pid_exit(pid: u32) {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
    unsafe {
        if let Ok(h) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            let _ = WaitForSingleObject(h, 15000);
            let _ = CloseHandle(h);
        }
    }
}
#[cfg(not(windows))]
fn wait_for_pid_exit(_pid: u32) {}

/// Deletes the `.old` executable left behind by the self-updater.
fn cleanup_old_exe() {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(name) = exe.file_name().and_then(|s| s.to_str()) {
            let _ = fs::remove_file(exe.with_file_name(format!("{}.old", name)));
        }
    }
}

/// Background version check, download and self-update. Network I/O and file extraction
/// run on worker threads; results come back to the UI thread as `UserEvent::Update`.
#[cfg(windows)]
#[cfg(windows)]
mod updater;

#[cfg(not(windows))]
mod updater {
    use super::UserEvent;
    use serde_json::json;
    use tao::event_loop::EventLoopProxy;
    fn err(proxy: &EventLoopProxy<UserEvent>) {
        let _ = proxy.send_event(UserEvent::Update(json!({
            "type": "update", "state": "error", "code": "network", "detail": "unsupported platform"
        })));
    }
    pub fn check_async(proxy: EventLoopProxy<UserEvent>) { err(&proxy); }
    pub fn download_async(proxy: EventLoopProxy<UserEvent>, _url: String, _version: String, _tag: String, _size: u64) { err(&proxy); }
    pub fn apply_async(proxy: EventLoopProxy<UserEvent>, _win_state: Option<String>, _session: Option<String>) { err(&proxy); }
}

fn main() -> wry::Result<()> {
    // args_os: a file name with an unpaired surrogate must not panic the process.
    let raw_args: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let first = raw_args.first().map(|s| s.as_str());
    if first == Some("--assoc-apply") || first == Some("--assoc-user") {
        // Helper modes: write HKLM (elevated) or HKCU associations and exit without a window.
        let split = |s: Option<&String>| -> Vec<String> {
            s.map(|v| v.split(',').filter(|x| !x.is_empty()).map(String::from).collect())
                .unwrap_or_default()
        };
        let all = split(raw_args.get(1));
        let on = split(raw_args.get(2));
        let lang = raw_args.get(3).map(|s| s.as_str()).unwrap_or("zh");
        if first == Some("--assoc-apply") {
            assoc_apply(&all, &on, lang);
        } else {
            assoc_apply_user(&all, &on, lang);
        }
        return Ok(());
    }
    let force_new_window = raw_args.iter().any(|a| a == "--new-window");
    let mut wait_for_pid: Option<u32> = None;
    let mut initial_paths: Vec<String> = Vec::new();
    let mut arg_i = 0;
    while arg_i < raw_args.len() {
        let a = &raw_args[arg_i];
        if a == "--wait-for-pid" {
            if let Some(v) = raw_args.get(arg_i + 1) {
                wait_for_pid = v.parse::<u32>().ok();
                arg_i += 1;
            }
        } else if !a.starts_with('-') {
            initial_paths.push(a.clone());
        }
        arg_i += 1;
    }
    if let Some(pid) = wait_for_pid {
        wait_for_pid_exit(pid);
        cleanup_old_exe();
    }

    // Single instance: when rNotepad is already running, this process hands its files over
    // to that window and exits (so the taskbar always shows one rNotepad window).
    if !force_new_window && single_instance::try_hand_off(&initial_paths) {
        return Ok(());
    }
    // File-type icons and the shortcut verb are maintenance work; do them off the
    // startup critical path so the window and WebView2 can appear immediately.
    std::thread::spawn(|| {
        assoc_ensure_icons();
        // Bring the lnkfile verb in line with the `*` verb (shortcut fix for older installs).
        assoc_sync_lnk_verb();
    });

    let event_loop: EventLoop<UserEvent> = EventLoopBuilder::with_user_event().build();
    if !force_new_window && !single_instance::start_server(event_loop.create_proxy()) {
        // Another instance created the pipe first: hand the files over and exit.
        if single_instance::try_hand_off(&initial_paths) {
            return Ok(());
        }
    }
    let store: Rc<RefCell<serde_json::Map<String, Value>>> = Rc::new(RefCell::new(load_store()));
    let saved_win = load_window_state(&store.borrow());
    let start_mode = start_position(&store.borrow());
    let mut wb = WindowBuilder::new()
        .with_title("rNotepad")
        .with_min_inner_size(LogicalSize::new(720.0, 480.0))
        .with_decorations(false)
        .with_undecorated_shadow(false)
        .with_transparent(true);
    let mut restored_normal: Option<(i32, i32, u32, u32)> = None;
    let (dw, dh) = (1280.0f64, 820.0f64);
    let centered = |el: &EventLoop<UserEvent>| -> Option<LogicalPosition<f64>> {
        let m = el.primary_monitor()?;
        let ms = m.size();
        let sf = m.scale_factor();
        let mw = ms.width as f64 / sf;
        let mh = ms.height as f64 / sf;
        Some(LogicalPosition::new(
            ((mw - dw) / 2.0).max(0.0),
            ((mh - dh) / 2.0).max(0.0),
        ))
    };
    match start_mode.as_str() {
        "center" => {
            wb = wb.with_inner_size(LogicalSize::new(dw, dh));
            if let Some(p) = centered(&event_loop) {
                wb = wb.with_position(p);
            }
        }
        _ => match saved_win.and_then(|(x, y, w, h, max)| {
            if w < 720 || h < 480 {
                return None;
            }
            fit_saved_geometry(x, y, w, h).map(|(fx, fy, fw, fh)| (fx, fy, fw, fh, max))
        }) {
            Some((x, y, w, h, max)) => {
                wb = wb
                    .with_inner_size(PhysicalSize::new(w, h))
                    .with_position(PhysicalPosition::new(x, y))
                    .with_maximized(max);
                restored_normal = Some((x, y, w, h));
            }
            _ => {
                // First launch, or the saved size/position no longer fits this screen:
                // default size, centered on the primary screen.
                wb = wb.with_inner_size(LogicalSize::new(dw, dh));
                if let Some(p) = centered(&event_loop) {
                    wb = wb.with_position(p);
                }
            }
        },
    }
    let window = Rc::new(wb.build(&event_loop).expect("failed to create window"));

    // Last known normal geometry (physical px), kept up to date while the window is
    // neither maximized nor minimized; saved to the store when the app exits.
    let geom: Rc<RefCell<(i32, i32, u32, u32)>> = Rc::new(RefCell::new((0, 0, 0, 0)));
    if win_is_maximized(&window) {
        if let Some(g) = restored_normal {
            *geom.borrow_mut() = g;
        }
    }
    if geom.borrow().2 == 0 {
        if let Ok(p) = window.outer_position() {
            let s = window.inner_size();
            *geom.borrow_mut() = (p.x, p.y, s.width, s.height);
        }
    }
    let fullscreen_saved: Rc<RefCell<Option<FullscreenSaved>>> = Rc::new(RefCell::new(None));

    set_app_icon(&window);
    if always_on_top_setting(&store.borrow()) {
        window.set_always_on_top(true);
    }

    let webview_slot: Rc<RefCell<Option<WebView>>> = Rc::new(RefCell::new(None));
    let js_ready = Rc::new(Cell::new(false));
    // Only the (small) settings map belongs in the initial HTML. The session can
    // contain hundreds of KB of tab text; embedding it made WebView2's
    // NavigateToString slow and, past its 2 MB limit, fail at startup. The frontend
    // fetches the session through IPC once the page is alive.
    let mut initial_store = serde_json::Map::new();
    if let Some(settings) = store.borrow().get("rnotepad.settings.v1") {
        initial_store.insert("rnotepad.settings.v1".to_string(), settings.clone());
    }
    let store_json = serde_json::to_string(&initial_store).unwrap_or_else(|_| "{}".to_string());
    let opacity_state: Rc<Cell<(f64, [u8; 3])>> = Rc::new(Cell::new((1.0f64, [13, 15, 18])));

    // --- IPC: JS -> Rust ---
    let ipc_slot = webview_slot.clone();
    let ipc_window: Rc<Window> = window.clone();
    let ipc_ready = js_ready.clone();
    let ipc_initial = initial_paths.clone();
    let ipc_store = store.clone();
    let ipc_opacity = opacity_state.clone();
    let ipc_geom = geom.clone();
    let ipc_fullscreen = fullscreen_saved.clone();
    let ipc_preview_roots: PreviewRoots = Arc::new(Mutex::new(Vec::new()));
    let proto_preview_roots = ipc_preview_roots.clone();
    // Files handed over by later launches before the page was ready to receive them.
    let pending_open: Rc<RefCell<Vec<String>>> = Rc::new(RefCell::new(Vec::new()));
    let ipc_pending = pending_open.clone();
    let ipc_update_proxy = event_loop.create_proxy();

    let mut web_context = WebContext::new(Some(webview_data_dir()));
    let builder = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_html(build_html(&store_json))
        .with_transparent(true)
        .with_custom_protocol("rnp".to_string(), move |_id, req: wry::http::Request<Vec<u8>>| {
            preview_protocol_response(&proto_preview_roots, req.uri().path())
        })
        .with_ipc_handler(move |req: wry::http::Request<String>| {
            let payload: Value = match serde_json::from_str(req.body()) {
                Ok(v) => v,
                Err(_) => return,
            };
            let cmd = payload.get("cmd").and_then(|c| c.as_str()).unwrap_or("");
            let req_id = payload.get("reqId").cloned().unwrap_or(Value::Null);

            match cmd {
                "ready" => {
                    ipc_ready.set(true);
                    send_to_js(
                        &ipc_slot,
                        &json!({"type": "init", "paths": ipc_initial}),
                    );
                    send_win_state(&ipc_slot, &ipc_window, &ipc_fullscreen, None);
                    let pending: Vec<String> = ipc_pending.borrow_mut().drain(..).collect();
                    if !pending.is_empty() {
                        send_to_js(&ipc_slot, &json!({"type": "files", "paths": pending}));
                    }
                }
                "open" => {
                    let (f_supported, f_all) = match lang_of(&payload) {
                        "en" => ("Supported files", "All files"),
                        "ja" => ("対応ファイル", "すべてのファイル"),
                        _ => ("支持的文件", "所有文件"),
                    };
                    let files = rfd::FileDialog::new()
                        .add_filter(f_supported, &SUPPORTED_EXTS)
                        .add_filter("Markdown", &["md", "markdown", "mdown", "mkd"])
                        .add_filter(f_all, &["*"])
                        .pick_files();
                    if let Some(paths) = files {
                        let list: Vec<String> = paths.iter().map(|p| p.to_string_lossy().to_string()).collect();
                        send_to_js(&ipc_slot, &json!({"type": "files", "paths": list}));
                    }
                }
                "readFile" => {
                    let path_str = payload.get("path").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let enc = payload.get("encoding").and_then(|x| x.as_str()).unwrap_or("auto").to_string();
                    // An explicit encoding pick ("reopen with encoding") always decodes as text.
                    let sniff = payload.get("binaryCheck").and_then(|x| x.as_bool()).unwrap_or(true);
                    let path = PathBuf::from(&path_str);
                    let msg = read_file_response(&path, &path_str, &enc, sniff, &req_id);
                    send_to_js(&ipc_slot, &msg);
                }
                "readHex" => {
                    let path_str = payload.get("path").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let start_line = payload.get("startLine").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
                    let count = payload.get("count").and_then(|x| x.as_u64()).unwrap_or(128) as usize;
                    let msg = match read_hex_lines(Path::new(&path_str), start_line, count) {
                        Ok(lines) => json!({
                            "type": "hexData",
                            "reqId": req_id,
                            "path": path_str,
                            "startLine": start_line,
                            "lines": lines
                        }),
                        Err(e) => json!({
                            "type": "hexError",
                            "reqId": req_id,
                            "path": path_str,
                            "error": format!("{}", e)
                        }),
                    };
                    send_to_js(&ipc_slot, &msg);
                }
                "findHex" => {
                    let path_str = payload.get("path").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let query = payload.get("query").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let match_case = payload.get("matchCase").and_then(|x| x.as_bool()).unwrap_or(false);
                    let whole_word = payload.get("wholeWord").and_then(|x| x.as_bool()).unwrap_or(false);
                    let msg = match find_hex_lines(Path::new(&path_str), &query, match_case, whole_word) {
                        Ok(matches) => {
                            let capped = matches.len() >= HEX_FIND_MAX_MATCHES;
                            let arr: Vec<Value> = matches
                                .iter()
                                .map(|(line, col, len)| json!([line, col, len]))
                                .collect();
                            json!({
                                "type": "hexMatches",
                                "reqId": req_id,
                                "path": path_str,
                                "matches": arr,
                                "capped": capped
                            })
                        }
                        Err(e) => json!({
                            "type": "hexError",
                            "reqId": req_id,
                            "path": path_str,
                            "error": format!("{}", e)
                        }),
                    };
                    send_to_js(&ipc_slot, &msg);
                }
                "readTextRows" => {
                    let path_str = payload.get("path").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let enc = payload.get("encoding").and_then(|x| x.as_str()).unwrap_or("utf-8").to_string();
                    let start_row = payload.get("startRow").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
                    let count = payload.get("count").and_then(|x| x.as_u64()).unwrap_or(128) as usize;
                    let path = PathBuf::from(&path_str);
                    let msg = match get_text_index(&path, &path_str, &enc).and_then(|idx| read_text_rows(&path, &idx, start_row, count)) {
                        Ok(rows) => {
                            let arr: Vec<Value> = rows.iter().map(|(t, ln, col)| json!([t, ln, col])).collect();
                            json!({
                                "type": "textRows",
                                "reqId": req_id,
                                "path": path_str,
                                "startRow": start_row,
                                "rows": arr
                            })
                        }
                        Err(e) => json!({
                            "type": "textError",
                            "reqId": req_id,
                            "path": path_str,
                            "error": format!("{}", e)
                        }),
                    };
                    send_to_js(&ipc_slot, &msg);
                }
                "textLineRow" => {
                    let path_str = payload.get("path").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let enc = payload.get("encoding").and_then(|x| x.as_str()).unwrap_or("utf-8").to_string();
                    let line = payload.get("line").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
                    let path = PathBuf::from(&path_str);
                    let msg = match get_text_index(&path, &path_str, &enc) {
                        Ok(idx) => json!({
                            "type": "textLineRow",
                            "reqId": req_id,
                            "path": path_str,
                            "line": line,
                            "row": row_for_line(&idx, line)
                        }),
                        Err(e) => json!({
                            "type": "textError",
                            "reqId": req_id,
                            "path": path_str,
                            "error": format!("{}", e)
                        }),
                    };
                    send_to_js(&ipc_slot, &msg);
                }
                "findText" => {
                    let path_str = payload.get("path").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let enc = payload.get("encoding").and_then(|x| x.as_str()).unwrap_or("utf-8").to_string();
                    let query = payload.get("query").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let match_case = payload.get("matchCase").and_then(|x| x.as_bool()).unwrap_or(false);
                    let whole_word = payload.get("wholeWord").and_then(|x| x.as_bool()).unwrap_or(false);
                    let path = PathBuf::from(&path_str);
                    let msg = match get_text_index(&path, &path_str, &enc).and_then(|idx| find_text_rows(&path, &idx, &query, match_case, whole_word)) {
                        Ok(matches) => {
                            let capped = matches.len() >= TEXT_FIND_MAX_MATCHES;
                            let arr: Vec<Value> = matches.iter().map(|(row, col, len)| json!([row, col, len])).collect();
                            json!({
                                "type": "textMatches",
                                "reqId": req_id,
                                "path": path_str,
                                "matches": arr,
                                "capped": capped
                            })
                        }
                        Err(e) => json!({
                            "type": "textError",
                            "reqId": req_id,
                            "path": path_str,
                            "error": format!("{}", e)
                        }),
                    };
                    send_to_js(&ipc_slot, &msg);
                }
                "saveHex" => {
                    // Inline binary editor: the whole hex text is converted back to bytes.
                    let hex_text = payload.get("hexText").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let default_name = payload.get("defaultName").and_then(|x| x.as_str()).unwrap_or("untitled.bin").to_string();
                    let mut path: Option<PathBuf> = payload
                        .get("path")
                        .and_then(|x| x.as_str())
                        .filter(|s| !s.is_empty())
                        .map(PathBuf::from);
                    if path.is_none() {
                        let (f_text, f_all) = match lang_of(&payload) {
                            "en" => ("Text files", "All files"),
                            "ja" => ("テキストファイル", "すべてのファイル"),
                            _ => ("文本文件", "所有文件"),
                        };
                        let (filters, selected, default_ext) = save_filters(&default_name, f_text, f_all);
                        path = save_file_dialog(&filters, selected, &default_name, default_ext.as_deref());
                    }
                    if let Some(p) = path {
                        match write_hex_text(&p, &hex_text) {
                            Ok(_) => send_to_js(
                                &ipc_slot,
                                &json!({
                                    "type": "saved",
                                    "reqId": req_id,
                                    "path": p.to_string_lossy(),
                                    "mtime": mtime_ms(&p).unwrap_or(0)
                                }),
                            ),
                            Err(e) => send_to_js(
                                &ipc_slot,
                                &json!({"type": "saveError", "reqId": req_id, "path": p.to_string_lossy(), "error": e}),
                            ),
                        }
                    } else {
                        send_to_js(&ipc_slot, &json!({"type": "saveCanceled", "reqId": req_id}));
                    }
                }
                "saveHexEdits" => {
                    // Paged hex viewer: same-size byte patches for edited lines.
                    let src = payload.get("path").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let save_as = payload.get("saveAs").and_then(|x| x.as_bool()).unwrap_or(false);
                    let default_name = payload.get("defaultName").and_then(|x| x.as_str()).unwrap_or("untitled.bin").to_string();
                    let patches: Vec<(usize, String)> = payload
                        .get("patches")
                        .and_then(|x| x.as_array())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|p| {
                                    let a = p.as_array()?;
                                    let line = a.first()?.as_u64()? as usize;
                                    let text = a.get(1)?.as_str()?.to_string();
                                    Some((line, text))
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    let src_path = PathBuf::from(&src);
                    let target: Option<PathBuf> = if save_as {
                        let (f_text, f_all) = match lang_of(&payload) {
                            "en" => ("Text files", "All files"),
                            "ja" => ("テキストファイル", "すべてのファイル"),
                            _ => ("文本文件", "所有文件"),
                        };
                        let (filters, selected, default_ext) = save_filters(&default_name, f_text, f_all);
                        save_file_dialog(&filters, selected, &default_name, default_ext.as_deref())
                    } else {
                        None
                    };
                    if save_as && target.is_none() {
                        send_to_js(&ipc_slot, &json!({"type": "saveCanceled", "reqId": req_id}));
                    } else {
                        let dest = target.clone().unwrap_or_else(|| src_path.clone());
                        match patch_hex_file(&src_path, target.as_deref(), &patches) {
                            Ok(_) => send_to_js(
                                &ipc_slot,
                                &json!({
                                    "type": "saved",
                                    "reqId": req_id,
                                    "path": dest.to_string_lossy(),
                                    "mtime": mtime_ms(&dest).unwrap_or(0)
                                }),
                            ),
                            Err(e) => send_to_js(
                                &ipc_slot,
                                &json!({"type": "saveError", "reqId": req_id, "path": dest.to_string_lossy(), "error": e}),
                            ),
                        }
                    }
                }
                "save" | "saveAs" => {
                    let content = payload.get("content").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let encoding = payload.get("encoding").and_then(|x| x.as_str()).unwrap_or("utf-8").to_string();
                    let line_ending = payload.get("lineEnding").and_then(|x| x.as_str()).unwrap_or("crlf").to_string();
                    let default_name = payload.get("defaultName").and_then(|x| x.as_str()).unwrap_or("untitled.txt").to_string();
                    let force_dialog = cmd == "saveAs";
                    let mut path: Option<PathBuf> = if force_dialog {
                        None
                    } else {
                        payload.get("path").and_then(|x| x.as_str()).map(PathBuf::from)
                    };
                    if path.is_none() {
                        let (f_text, f_all) = match lang_of(&payload) {
                            "en" => ("Text files", "All files"),
                            "ja" => ("テキストファイル", "すべてのファイル"),
                            _ => ("文本文件", "所有文件"),
                        };
                        let (filters, selected, default_ext) = save_filters(&default_name, f_text, f_all);
                        path = save_file_dialog(&filters, selected, &default_name, default_ext.as_deref());
                    }
                    if let Some(p) = path {
                        let bytes = encode_text(&content, &encoding, &line_ending);
                        match fs::write(&p, &bytes) {
                            Ok(_) => send_to_js(
                                &ipc_slot,
                                &json!({
                                    "type": "saved",
                                    "reqId": req_id,
                                    "path": p.to_string_lossy(),
                                    "mtime": mtime_ms(&p).unwrap_or(0)
                                }),
                            ),
                            Err(e) => send_to_js(
                                &ipc_slot,
                                &json!({"type": "saveError", "reqId": req_id, "path": p.to_string_lossy(), "error": format!("{}", e)}),
                            ),
                        }
                    } else {
                        send_to_js(&ipc_slot, &json!({"type": "saveCanceled", "reqId": req_id}));
                    }
                }
                "rename" => {
                    let old = payload.get("path").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let new_name = payload.get("newName").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let old_path = PathBuf::from(&old);
                    let trimmed = new_name.trim();
                    let result = match old_path.parent() {
                        Some(dir) if valid_rename_name(trimmed) => {
                            let new_path = dir.join(trimmed);
                            if new_path == old_path {
                                Ok(new_path)
                            } else {
                                match fs::rename(&old_path, &new_path) {
                                    Ok(_) => Ok(new_path),
                                    Err(e) => Err(format!("{}", e)),
                                }
                            }
                        }
                        _ => Err("invalid_name".to_string()),
                    };
                    match result {
                        Ok(p) => send_to_js(
                            &ipc_slot,
                            &json!({"type": "renamed", "reqId": req_id, "oldPath": old, "path": p.to_string_lossy(), "mtime": mtime_ms(&p).unwrap_or(0)}),
                        ),
                        Err(e) => send_to_js(
                            &ipc_slot,
                            &json!({"type": "renameError", "reqId": req_id, "oldPath": old, "error": e}),
                        ),
                    }
                }
                "stat" => {
                    let path_str = payload.get("path").and_then(|x| x.as_str()).unwrap_or("");
                    let path = Path::new(path_str);
                    let exists = path.exists();
                    send_to_js(
                        &ipc_slot,
                        &json!({"type": "stat", "reqId": req_id, "path": path_str, "exists": exists, "mtime": if exists { mtime_ms(path).unwrap_or(0) } else { 0 }}),
                    );
                }
                "revealPath" => {
                    let path_str = payload.get("path").and_then(|x| x.as_str()).unwrap_or("");
                    if !path_str.is_empty() {
                        // explorer parses its own command line: the path must be quoted by us.
                        use std::os::windows::process::CommandExt as _;
                        let _ = std::process::Command::new("explorer.exe")
                            .raw_arg(format!("/select,\"{}\"", path_str))
                            .spawn();
                    }
                }
                "clipboardGet" => {
                    let text = arboard::Clipboard::new()
                        .and_then(|mut c| c.get_text())
                        .unwrap_or_default();
                    send_to_js(&ipc_slot, &json!({"type": "clipboard", "reqId": req_id, "text": text}));
                }
                "clipboardSet" => {
                    let text = payload.get("text").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    if let Ok(mut c) = arboard::Clipboard::new() {
                        let _ = c.set_text(text);
                    }
                }
                "readImage" => {
                    let base = payload.get("basePath").and_then(|x| x.as_str()).unwrap_or("");
                    let target = payload.get("path").and_then(|x| x.as_str()).unwrap_or("");
                    let resolved = resolve_relative(base, target);
                    let mut err: &str = "read_failed";
                    if let Some(p) = resolved {
                        if let Ok(meta) = fs::metadata(&p) {
                            if !meta.is_file() {
                                err = "read_failed";
                            } else if meta.len() > IMAGE_MAX_BYTES {
                                err = "too_large";
                            } else if let Ok(bytes) = fs::read(&p) {
                                let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
                                let data_url = format!("data:{};base64,{}", mime_for(&p), encoded);
                                send_to_js(
                                    &ipc_slot,
                                    &json!({"type": "image", "reqId": req_id, "dataUrl": data_url}),
                                );
                                return;
                            }
                        }
                    }
                    send_to_js(
                        &ipc_slot,
                        &json!({"type": "image", "reqId": req_id, "dataUrl": Value::Null, "error": err}),
                    );
                }
                "sessionDraftSave" => {
                    let id = payload.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let text = payload.get("text").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let ok = save_session_draft(&id, &text);
                    send_to_js(&ipc_slot, &json!({"type": "sessionDraft", "reqId": req_id, "id": id, "ok": ok}));
                }
                "sessionDraftLoad" => {
                    let id = payload.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let text = load_session_draft(&id);
                    send_to_js(&ipc_slot, &json!({"type": "sessionDraftData", "reqId": req_id, "id": id, "text": text}));
                }
                "sessionDraftDelete" => {
                    let id = payload.get("id").and_then(|x| x.as_str()).unwrap_or("");
                    delete_session_draft(id);
                }
                "openExternal" => {
                    let url = payload.get("url").and_then(|x| x.as_str()).unwrap_or("");
                    if url.starts_with("http://") || url.starts_with("https://") || url.starts_with("mailto:") {
                        shell_open(url);
                    }
                }
                "openLocalPath" => {
                    let base = payload.get("basePath").and_then(|x| x.as_str()).unwrap_or("");
                    let target = payload.get("path").and_then(|x| x.as_str()).unwrap_or("");
                    if let Some(p) = resolve_relative(base, target) {
                        if p.exists() {
                            shell_open(&p.to_string_lossy());
                        }
                    }
                }
                "newWindow" => {
                    if let Ok(exe) = std::env::current_exe() {
                        // --new-window skips the single-instance hand-off on purpose.
                        let _ = std::process::Command::new(exe).arg("--new-window").spawn();
                    }
                }
                "toggleFullscreen" => {
                    let on = payload.get("on").and_then(|x| x.as_bool()).unwrap_or(false);
                    let currently = ipc_fullscreen.borrow().is_some();
                    if on && !currently {
                        let was_on_top = always_on_top_setting(&ipc_store.borrow());
                        enter_fullscreen(&ipc_window, &ipc_geom, &ipc_fullscreen, was_on_top);
                    } else if !on && currently {
                        let target_max = ipc_fullscreen
                            .borrow()
                            .map(|s| s.was_maximized)
                            .unwrap_or(false);
                        exit_fullscreen(&ipc_window, &ipc_geom, &ipc_fullscreen, target_max);
                    }
                    let (ov, ot) = ipc_opacity.get();
                    apply_opacity(&ipc_window, ov, ot);
                    send_win_state(&ipc_slot, &ipc_window, &ipc_fullscreen, None);
                }
                "windowToggleMaximize" => {
                    let saved_full = *ipc_fullscreen.borrow();
                    if let Some(saved) = saved_full {
                        // The window button mirrors the pre-fullscreen maximize state:
                        // restore -> leave fullscreen to normal; maximize -> leave fullscreen
                        // to maximized.
                        let target_max = !saved.was_maximized;
                        exit_fullscreen(&ipc_window, &ipc_geom, &ipc_fullscreen, target_max);
                    } else {
                        // Win32 IsZoomed is reliable here; tao's is_maximized can lag behind transitions.
                        let max = !win_is_maximized(&ipc_window);
                        if max {
                            // Explicitly remember the normal geometry right before maximizing;
                            // restoring uses this exact rect instead of relying on tao/Windows.
                            if let Some(g) = current_normal_geometry(&ipc_window) {
                                *ipc_geom.borrow_mut() = g;
                            }
                        }
                        ipc_window.set_maximized(max);
                        if !max {
                            // Restore to the recorded pre-maximize rect, then clamp/fit it in
                            // case the display or DPI changed since it was recorded. This also
                            // prevents an oversized restored window from pushing its resize
                            // borders off-screen.
                            let g = *ipc_geom.borrow();
                            if let Some(fitted) = restore_normal_geometry(&ipc_window, g) {
                                *ipc_geom.borrow_mut() = fitted;
                            }
                        }
                    }
                    // tao's style rewrite re-adds the frame style; re-apply the blur accent.
                    let (ov2, ot2) = ipc_opacity.get();
                    apply_opacity(&ipc_window, ov2, ot2);
                    send_win_state(&ipc_slot, &ipc_window, &ipc_fullscreen, None);
                }
                "windowDrag" => {
                    if ipc_fullscreen.borrow().is_none() {
                        let _ = ipc_window.drag_window();
                    }
                }
                "windowStartResize" => {
                    // The WebView2 child covers the whole frameless window, so native
                    // WM_NCHITTEST at the top-level border never sees the mouse. The page
                    // overlays thin edge handles and starts the OS resize loop from here.
                    let dir = payload.get("dir").and_then(|x| x.as_str()).unwrap_or("");
                    if let Some(d) = resize_direction_for(dir) {
                        if !win_is_maximized(&ipc_window) && ipc_fullscreen.borrow().is_none() {
                            let _ = ipc_window.drag_resize_window(d);
                        }
                    }
                }
                "windowMinimize" => {
                    minimize_window(&ipc_window);
                }
                "winState" => {
                    send_win_state(&ipc_slot, &ipc_window, &ipc_fullscreen, Some(&req_id));
                }
                "setOpacity" => {
                    let value = payload.get("value").and_then(|x| x.as_f64()).unwrap_or(1.0);
                    let tint = payload
                        .get("tint")
                        .and_then(|x| x.as_str())
                        .and_then(parse_hex_rgb)
                        .unwrap_or([13, 15, 18]);
                    ipc_opacity.set((value, tint));
                    apply_opacity(&ipc_window, value, tint);
                }
                "loadSession" => {
                    let session = ipc_store
                        .borrow()
                        .get(SESSION_KEY)
                        .and_then(|v| v.as_str())
                        .map(String::from);
                    send_session_to_js(&ipc_slot, &req_id, session);
                }
                "storeSet" => {
                    let key = payload.get("key").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let value = payload.get("value").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    if !key.is_empty() {
                        store_update(&ipc_store, |map| {
                            map.insert(key, Value::String(value));
                        });
                    }
                }
                "storeRemove" => {
                    let key = payload.get("key").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    if !key.is_empty() {
                        store_update(&ipc_store, |map| {
                            map.remove(&key);
                        });
                    }
                }
                "assocList" => {
                    let exts: Vec<String> = payload
                        .get("exts")
                        .and_then(|x| x.as_array())
                        .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                        .unwrap_or_default();
                    let mut map = serde_json::Map::new();
                    for e in exts {
                        let on = assoc_is_associated(&e);
                        map.insert(e, Value::Bool(on));
                    }
                    send_to_js(
                        &ipc_slot,
                        &json!({"type": "assocList", "reqId": req_id, "list": Value::Object(map), "ctx": assoc_ctx_enabled()}),
                    );
                }
                "assocCtx" => {
                    let on = payload.get("on").and_then(|v| v.as_bool()).unwrap_or(false);
                    let lang = lang_of(&payload);
                    let exts: Vec<String> = payload
                        .get("exts")
                        .and_then(|x| x.as_array())
                        .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                        .unwrap_or_default();
                    let ok = assoc_ctx_apply(on, lang, &exts);
                    send_to_js(
                        &ipc_slot,
                        &json!({"type": "assocCtx", "reqId": req_id, "ok": ok, "on": on}),
                    );
                }
                "assocApply" => {
                    let list = |key: &str| -> Vec<String> {
                        payload
                            .get(key)
                            .and_then(|x| x.as_array())
                            .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                            .unwrap_or_default()
                    };
                    let all = list("all");
                    let on = list("on");
                    let lang = lang_of(&payload);
                    let user_ok = assoc_apply_user(&all, &on, lang);
                    // Keep the context-menu verb label / SupportedTypes in sync with the
                    // current language and extension list.
                    if assoc_ctx_enabled() {
                        assoc_ctx_apply(true, lang, &all);
                    }
                    let ok = assoc_launch_elevated(&all, &on, lang);
                    send_to_js(
                        &ipc_slot,
                        &json!({"type": "assocApply", "reqId": req_id, "ok": ok, "user": user_ok}),
                    );
                }
                "alwaysOnTop" => {
                    let on = payload.get("value").and_then(|v| v.as_bool()).unwrap_or(false);
                    if let Some(saved) = ipc_fullscreen.borrow_mut().as_mut() {
                        saved.was_on_top = on;
                    } else {
                        ipc_window.set_always_on_top(on);
                    }
                }
                "htmlRoot" => {
                    let dir = payload.get("dir").and_then(|x| x.as_str()).unwrap_or("");
                    if !dir.is_empty() {
                        if let Ok(c) = fs::canonicalize(dir) {
                            if let Ok(mut roots) = ipc_preview_roots.lock() {
                                if !roots.iter().any(|r| r == &c) {
                                    roots.push(c);
                                }
                            }
                        }
                    }
                }
                "closeWindow" => {
                    let session = payload.get("session").and_then(|x| x.as_str()).map(String::from);
                    finish_close(&ipc_store, &ipc_geom, &ipc_window, &ipc_fullscreen, session);
                }
                "updateCheck" => {
                    updater::check_async(ipc_update_proxy.clone());
                }
                "updateDownload" => {
                    let url = payload.get("url").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let version = payload.get("version").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let tag = payload.get("tag").and_then(|x| x.as_str()).unwrap_or("").to_string();
                    let size = payload.get("size").and_then(|x| x.as_u64()).unwrap_or(0);
                    updater::download_async(ipc_update_proxy.clone(), url, version, tag, size);
                }
                "updateApply" => {
                    let session = payload.get("session").and_then(|x| x.as_str()).map(String::from);
                    let win_state = window_state_json(&ipc_geom, &ipc_window, &ipc_fullscreen);
                    updater::apply_async(ipc_update_proxy.clone(), win_state, session);
                }
                "title" => {
                    let title = payload.get("text").and_then(|x| x.as_str()).unwrap_or("rNotepad");
                    ipc_window.set_title(title);
                }
                _ => {}
            }
        });

    // --- Drag & drop files onto window ---
    let dd_slot = webview_slot.clone();
    let builder = builder.with_drag_drop_handler(move |event| {
        if let DragDropEvent::Drop { paths, .. } = event {
            let list: Vec<String> = paths
                .into_iter()
                .filter(|p| p.is_file())
                .map(|p| p.to_string_lossy().to_string())
                .collect();
            if !list.is_empty() {
                send_to_js(&dd_slot, &json!({"type": "files", "paths": list}));
            }
        }
        true
    });

    let webview = builder.build(&*window)?;
    *webview_slot.borrow_mut() = Some(webview);

    let close_ready = js_ready.clone();
    let resize_slot = webview_slot.clone();
    let resize_window = window.clone();
    let resize_opacity = opacity_state.clone();
    let resize_geom = geom.clone();
    let resize_fullscreen = fullscreen_saved.clone();
    let geom_store = store.clone();
    let ev_ready = js_ready.clone();
    let ev_pending = pending_open.clone();
    // (maximized, fullscreen) as last reported to the page. Only a state change needs the
    // accent re-applied and a winState message, not every step while dragging an edge.
    let resize_state = Cell::new((
        reported_maximized(&window, &fullscreen_saved),
        fullscreen_saved.borrow().is_some(),
    ));
    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(UserEvent::OpenPaths(paths)) => {
                // Files handed over by a later launch: bring this window to the front and
                // open them as tabs here instead of starting a second window.
                if resize_window.is_minimized() {
                    resize_window.set_minimized(false);
                }
                resize_window.set_focus();
                if ev_ready.get() {
                    send_to_js(&resize_slot, &json!({"type": "files", "paths": paths}));
                } else {
                    ev_pending.borrow_mut().extend(paths);
                }
            }
            Event::UserEvent(UserEvent::Update(msg)) => {
                if ev_ready.get() {
                    send_to_js(&resize_slot, &msg);
                }
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if close_ready.get() {
                    // Ask the frontend to confirm (unsaved changes dialog); it will call closeWindow.
                    if let Some(webview) = webview_slot.borrow().as_ref() {
                        let _ = webview.evaluate_script("window.__confirmClose && window.__confirmClose();");
                    }
                } else {
                    finish_close(&geom_store, &resize_geom, &resize_window, &resize_fullscreen, None);
                }
            }
            Event::WindowEvent {
                event: WindowEvent::Resized(_),
                ..
            } => {
                // tao rewrites the window style on maximize/restore changes, which
                // re-adds frame bits — re-apply the accent as well.
                let full = resize_fullscreen.borrow().is_some();
                let maxed = reported_maximized(&resize_window, &resize_fullscreen);
                let was_maxed = resize_state.get().0;
                if resize_state.get() != (maxed, full) {
                    resize_state.set((maxed, full));
                    let (rv, rt) = resize_opacity.get();
                    apply_opacity(&resize_window, rv, rt);
                    send_to_js(
                        &resize_slot,
                        &json!({"type": "winState", "maximized": maxed, "fullscreen": full}),
                    );
                }
                // Skip the first normal frame after leaving maximized: Windows may still
                // report the maximized bounds there, which must not overwrite the recorded
                // pre-maximize geometry. Fullscreen bounds are never normal geometry.
                if should_track_normal_geometry(maxed, full, resize_window.is_minimized(), was_maxed) {
                    if let Some(g) = current_normal_geometry(&resize_window) {
                        *resize_geom.borrow_mut() = g;
                    }
                }
            }
            Event::WindowEvent {
                event: WindowEvent::Moved(_),
                ..
            } => {
                let full = resize_fullscreen.borrow().is_some();
                let maxed = reported_maximized(&resize_window, &resize_fullscreen);
                if should_track_normal_geometry(
                    maxed,
                    full,
                    resize_window.is_minimized(),
                    resize_state.get().0,
                ) {
                    if let Some(g) = current_normal_geometry(&resize_window) {
                        *resize_geom.borrow_mut() = g;
                    }
                }
            }
            _ => {}
        }
    });
}

#[cfg(all(test, windows))]
#[cfg(all(test, windows))]
mod tests;
