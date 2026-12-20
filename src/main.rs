#![windows_subsystem = "windows"]

use std::borrow::Cow;
use std::cell::{Cell, RefCell};
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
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

const INDEX_HTML: &str = include_str!("../ui/index.html");
const STYLE_CSS: &str = include_str!("../ui/style.css");
const MARKDOWN_JS: &str = include_str!("../ui/markdown.js");
const I18N_JS: &str = include_str!("../ui/i18n.js");
const HIGHLIGHT_JS: &str = include_str!("../ui/highlight.js");
const APP_JS: &str = include_str!("../ui/app.js");

fn build_html(store_json: &str) -> String {
    // Escape '<' so the injected JSON can never terminate the inline <script>.
    let safe_store = store_json.replace('<', "\\u003c");
    INDEX_HTML
        .replace("/*__STYLE__*/", STYLE_CSS)
        .replace("/*__MARKDOWN_JS__*/", MARKDOWN_JS)
        .replace("/*__I18N__*/", I18N_JS)
        .replace("/*__HIGHLIGHT_JS__*/", HIGHLIGHT_JS)
        .replace("/*__STORE__*/", &safe_store)
        .replace("/*__VERSION__*/", &format!("\"{}\"", env!("CARGO_PKG_VERSION")))
        .replace("/*__APP_JS__*/", APP_JS)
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

/// Applies one change to the store and keeps the in-memory copy in sync. Another window
/// may have written keys since this one started, so the file on disk is re-read first
/// instead of persisting the (possibly stale) in-memory map.
fn store_update<F: FnOnce(&mut serde_json::Map<String, Value>)>(
    mem: &Rc<RefCell<serde_json::Map<String, Value>>>,
    change: F,
) {
    let _lock = StoreLock::acquire();
    let mut map = mem.borrow_mut();
    let mut fresh = load_store();
    change(&mut fresh);
    persist_store(&fresh);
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

    let text = text.trim_start_matches('\u{feff}').to_string();
    let crlf = text.matches("\r\n").count();
    let total_cr = text.matches('\r').count();
    let total_lf = text.matches('\n').count();
    let cr = total_cr.saturating_sub(crlf);
    let lf = total_lf.saturating_sub(crlf);
    let eol = if crlf == 0 && cr == 0 && lf == 0 {
        "crlf"
    } else if crlf >= cr && crlf >= lf {
        "crlf"
    } else if cr > lf {
        "cr"
    } else {
        "lf"
    };
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    (normalized, enc_label, eol.to_string())
}

/// Bytes inspected for NUL when deciding whether a file is binary (git's heuristic).
const BINARY_SNIFF_BYTES: usize = 8192;
/// Binary files up to this size get their whole hex dump as inline text in the editor
/// (16 KiB lines stay snappy in the textarea). Bigger binaries use the paged hex
/// viewer (`readHex`), which reads 16-byte lines on demand so the entire file is
/// browsable no matter how large it is — like Sublime Text's built-in binary view.
const BINARY_INLINE_MAX_BYTES: usize = 256 * 1024;
/// Bytes per hex line (must match the JS paged hex viewer).
const HEX_LINE_BYTES: usize = 16;
/// Upper bound for one `readHex` page request.
const HEX_CHUNK_MAX_LINES: usize = 1024;
/// Upper bound for one `findHex` result set.
const HEX_FIND_MAX_MATCHES: usize = 50000;

/// True when the file should be shown as a binary (hex) view instead of being decoded
/// as text — a NUL byte inside the first 8 KiB, unless a text BOM says otherwise
/// (UTF-16 text is full of NUL bytes). Same idea as Sublime Text's "Binary" mode.
fn is_binary_bytes(bytes: &[u8]) -> bool {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) || bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]) {
        return false;
    }
    let n = bytes.len().min(BINARY_SNIFF_BYTES);
    bytes[..n].contains(&0)
}

/// Sublime-style hex dump: 16 bytes per line as 8 groups of 4 lowercase hex digits
/// (`0001 0203 …`). Returns the text and how many bytes it covers.
fn hex_dump(bytes: &[u8], limit: usize) -> (String, usize) {
    const H: &[u8; 16] = b"0123456789abcdef";
    let shown = bytes.len().min(limit);
    let mut out: Vec<u8> = Vec::with_capacity(shown / 16 * 40 + 40);
    for (li, line) in bytes[..shown].chunks(16).enumerate() {
        if li > 0 {
            out.push(b'\n');
        }
        for (gi, pair) in line.chunks(2).enumerate() {
            if gi > 0 {
                out.push(b' ');
            }
            out.push(H[(pair[0] >> 4) as usize]);
            out.push(H[(pair[0] & 15) as usize]);
            if pair.len() == 2 {
                out.push(H[(pair[1] >> 4) as usize]);
                out.push(H[(pair[1] & 15) as usize]);
            }
        }
    }
    // Every byte pushed above is ASCII, so the buffer is valid UTF-8.
    let s = String::from_utf8(out).unwrap_or_default();
    (s, shown)
}

/// Sniffs a file without loading it: reads at most the first 8 KiB and returns
/// `Some(size)` when it looks binary, `None` when it should be decoded as text.
fn sniff_binary_file(path: &Path) -> std::io::Result<Option<u64>> {
    let mut f = fs::File::open(path)?;
    let mut head = vec![0u8; BINARY_SNIFF_BYTES];
    let mut got = 0usize;
    while got < head.len() {
        let n = f.read(&mut head[got..])?;
        if n == 0 {
            break;
        }
        got += n;
    }
    head.truncate(got);
    if !is_binary_bytes(&head) {
        return Ok(None);
    }
    Ok(Some(f.metadata()?.len()))
}

/// Reads `count` hex lines (16 bytes each) starting at `start_line` straight from disk.
/// Used by the paged hex viewer for binaries too large for inline text.
fn read_hex_lines(path: &Path, start_line: usize, count: usize) -> std::io::Result<Vec<String>> {
    let count = count.min(HEX_CHUNK_MAX_LINES);
    let offset = (start_line as u64).saturating_mul(HEX_LINE_BYTES as u64);
    let mut f = fs::File::open(path)?;
    f.seek(SeekFrom::Start(offset))?;
    let mut buf = vec![0u8; count * HEX_LINE_BYTES];
    let mut got = 0usize;
    while got < buf.len() {
        let n = f.read(&mut buf[got..])?;
        if n == 0 {
            break;
        }
        got += n;
    }
    buf.truncate(got);
    let (hex, _) = hex_dump(&buf, usize::MAX);
    if hex.is_empty() {
        return Ok(Vec::new());
    }
    Ok(hex.split('\n').map(|s| s.to_string()).collect())
}

/// Searches the displayed hex text of a binary file for a literal query, line by line
/// (matches never span lines). Returns `(line, col, len)` triples, capped at
/// `HEX_FIND_MAX_MATCHES`.
///
/// The hex dump is always lowercase, so only the needle needs lowercasing for a
/// case-insensitive search. Lines are a fixed 40-byte stride (39 hex characters plus
/// '\n') except the very last one, and a needle can never contain '\n', so matches are
/// located in one pass over the chunk and mapped back with div/mod — no per-line
/// allocation or splitting.
fn find_hex_lines(
    path: &Path,
    query: &str,
    match_case: bool,
    whole_word: bool,
) -> std::io::Result<Vec<(usize, usize, usize)>> {
    const LINE_STRIDE: usize = 40;
    let mut out: Vec<(usize, usize, usize)> = Vec::new();
    if query.is_empty() {
        return Ok(out);
    }
    let needle = if match_case {
        query.to_string()
    } else {
        query.to_ascii_lowercase()
    };
    let nb = needle.as_bytes();
    // The hex text only holds [0-9a-f ] and newlines; anything else can never match.
    if nb.len() > LINE_STRIDE - 1 || nb.iter().any(|&b| !(b.is_ascii_hexdigit() || b == b' ')) {
        return Ok(out);
    }
    let word_byte = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    let mut f = fs::File::open(path)?;
    let chunk_bytes = 64 * 1024;
    let mut buf = vec![0u8; chunk_bytes];
    let mut line_base = 0usize;
    loop {
        let mut got = 0usize;
        while got < buf.len() {
            let n = f.read(&mut buf[got..])?;
            if n == 0 {
                break;
            }
            got += n;
        }
        if got == 0 {
            break;
        }
        let (hex, shown) = hex_dump(&buf[..got], usize::MAX);
        let hay = hex.as_bytes();
        let mut from = 0usize;
        while from + nb.len() <= hay.len() {
            let Some(rel) = hex[from..].find(&needle) else {
                break;
            };
            let pos = from + rel;
            let ok = !whole_word
                || ((pos == 0 || !word_byte(hay[pos - 1]))
                    && (pos + nb.len() >= hay.len() || !word_byte(hay[pos + nb.len()])));
            if ok {
                out.push((line_base + pos / LINE_STRIDE, pos % LINE_STRIDE, nb.len()));
                if out.len() >= HEX_FIND_MAX_MATCHES {
                    return Ok(out);
                }
                from = pos + nb.len();
            } else {
                from = pos + 1;
            }
        }
        line_base += shown.div_ceil(HEX_LINE_BYTES);
        if got < buf.len() {
            break;
        }
    }
    Ok(out)
}

// ================= paged text viewer (big text files) =================
/// Text files bigger than this are opened in the paged text viewer (read-only): the file
/// is indexed once into visual rows (byte offsets) and only the rows in view are decoded
/// on demand, so a 200 MB single-line file opens instantly and never touches the DOM as
/// one huge string.
const TEXT_BIG_MAX_BYTES: u64 = 16 * 1024 * 1024;
/// Characters per visual row; longer lines wrap at this width.
const TEXT_ROW_CHARS: usize = 200;
/// Upper bound for one `readTextRows` page request.
const TEXT_CHUNK_MAX_ROWS: usize = 1024;
/// Upper bound for one `findText` result set.
const TEXT_FIND_MAX_MATCHES: usize = 50000;
/// Upper bound for a single local HTML-preview asset loaded into memory.
const PREVIEW_FILE_MAX_BYTES: u64 = 128 * 1024 * 1024;
/// Upper bound for a local image embedded as a base64 data URL in Markdown preview.
const IMAGE_MAX_BYTES: u64 = 32 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum TextEncKind {
    Utf16Le,
    Utf16Be,
    Utf8,
    SingleByte,
    Dbcs,
}

fn text_enc_kind(label: &str) -> TextEncKind {
    match label.to_ascii_lowercase().as_str() {
        "utf-16le" => TextEncKind::Utf16Le,
        "utf-16be" => TextEncKind::Utf16Be,
        "utf-8" | "utf-8-bom" => TextEncKind::Utf8,
        "gbk" | "gb18030" | "big5" | "shift_jis" | "euc-jp" | "euc-kr" => TextEncKind::Dbcs,
        _ => TextEncKind::SingleByte,
    }
}

/// Byte length of the BOM that is skipped for the given resolved encoding label.
fn bom_len_for(path: &Path, label: &str) -> usize {
    let mut b = [0u8; 3];
    let n = fs::File::open(path).and_then(|mut f| f.read(&mut b)).unwrap_or(0);
    match label {
        "utf-16le" => {
            if n >= 2 && b[0] == 0xFF && b[1] == 0xFE { 2 } else { 0 }
        }
        "utf-16be" => {
            if n >= 2 && b[0] == 0xFE && b[1] == 0xFF { 2 } else { 0 }
        }
        "utf-8" | "utf-8-bom" => {
            if n >= 3 && b == [0xEF, 0xBB, 0xBF] { 3 } else { 0 }
        }
        _ => 0,
    }
}

/// Resolves the encoding of a big text file without decoding it: BOM sniff, a UTF-8
/// validity check of the first 64 KiB, then chardetng — mirroring `decode_bytes`.
fn resolve_text_encoding(path: &Path, requested: &str) -> std::io::Result<(String, usize)> {
    if requested.is_empty() || requested == "auto" {
        let mut f = fs::File::open(path)?;
        let mut head = vec![0u8; 65536];
        let mut got = 0usize;
        while got < head.len() {
            let n = f.read(&mut head[got..])?;
            if n == 0 {
                break;
            }
            got += n;
        }
        head.truncate(got);
        if head.starts_with(&[0xEF, 0xBB, 0xBF]) {
            return Ok(("utf-8-bom".to_string(), 3));
        }
        if head.starts_with(&[0xFF, 0xFE]) {
            return Ok(("utf-16le".to_string(), 2));
        }
        if head.starts_with(&[0xFE, 0xFF]) {
            return Ok(("utf-16be".to_string(), 2));
        }
        match std::str::from_utf8(&head) {
            Ok(_) => return Ok(("utf-8".to_string(), 0)),
            // An incomplete sequence at the very end of the sample is still valid UTF-8.
            Err(e) if e.error_len().is_none() => return Ok(("utf-8".to_string(), 0)),
            Err(_) => {}
        }
        // HTML/XML/CSS declare their own encoding; honoring that is more reliable than
        // statistical guessing for short files (e.g. a tiny GBK HTML page).
        let ext = path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).unwrap_or_default();
        if matches!(ext.as_str(), "html" | "htm" | "xml" | "css") {
            if let Some(enc) = preview_sniff_charset(&head) {
                if enc != encoding_rs::UTF_8 {
                    return Ok((label_for(enc), 0));
                }
            }
        }
        let mut detector = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Allow);
        detector.feed(&head, true);
        let enc = detector.guess(None, chardetng::Utf8Detection::Allow);
        return Ok((label_for(enc), 0));
    }
    let label = match requested {
        "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be" => requested.to_string(),
        other => {
            let enc = encoding_rs::Encoding::for_label(other.as_bytes()).unwrap_or(encoding_rs::UTF_8);
            label_for(enc)
        }
    };
    let bom = bom_len_for(path, &label);
    Ok((label, bom))
}

/// Line-ending label of a big text file from the first 64 KiB (status bar display only).
fn detect_eol_sample(path: &Path, label: &str, bom: usize) -> String {
    let mut f = match fs::File::open(path) {
        Ok(f) => f,
        Err(_) => return "lf".to_string(),
    };
    if bom > 0 && f.seek(SeekFrom::Start(bom as u64)).is_err() {
        return "lf".to_string();
    }
    let mut buf = vec![0u8; 65536];
    let mut got = 0usize;
    while got < buf.len() {
        match f.read(&mut buf[got..]) {
            Ok(0) => break,
            Ok(n) => got += n,
            Err(_) => break,
        }
    }
    buf.truncate(got);
    let text = match text_enc_kind(label) {
        TextEncKind::Utf16Le => decode_utf16(&buf, true),
        TextEncKind::Utf16Be => decode_utf16(&buf, false),
        TextEncKind::Utf8 => String::from_utf8_lossy(&buf).into_owned(),
        _ => {
            let enc = encoding_rs::Encoding::for_label(label.as_bytes()).unwrap_or(encoding_rs::UTF_8);
            let (cow, _, _) = enc.decode(&buf);
            cow.into_owned()
        }
    };
    let crlf = text.matches("\r\n").count();
    let total_cr = text.matches('\r').count();
    let total_lf = text.matches('\n').count();
    let cr = total_cr.saturating_sub(crlf);
    let lf = total_lf.saturating_sub(crlf);
    if crlf == 0 && cr == 0 && lf == 0 {
        "crlf".to_string()
    } else if crlf >= cr && crlf >= lf {
        "crlf".to_string()
    } else if cr > lf {
        "cr".to_string()
    } else {
        "lf".to_string()
    }
}

struct RowIndexBuilder {
    starts: Vec<u64>,
    lines: Vec<u32>,
    cols: Vec<u32>,
    line: u32,
    col: u32,
    row_start_col: u32,
    row_chars: u32,
}

impl RowIndexBuilder {
    fn new(bom: usize) -> Self {
        RowIndexBuilder {
            starts: vec![bom as u64],
            lines: vec![1],
            cols: vec![1],
            line: 1,
            col: 1,
            row_start_col: 1,
            row_chars: TEXT_ROW_CHARS as u32,
        }
    }
    #[inline]
    fn char_at(&mut self, pos: u64) {
        if self.col - self.row_start_col >= self.row_chars {
            self.starts.push(pos);
            self.lines.push(self.line);
            self.cols.push(self.col);
            self.row_start_col = self.col;
        }
        self.col += 1;
    }
    #[inline]
    fn break_line(&mut self, pos: u64) {
        self.line += 1;
        self.col = 1;
        self.row_start_col = 1;
        self.starts.push(pos);
        self.lines.push(self.line);
        self.cols.push(1);
    }
}

fn read_full(f: &mut fs::File, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut got = 0usize;
    while got < buf.len() {
        let n = f.read(&mut buf[got..])?;
        if n == 0 {
            break;
        }
        got += n;
    }
    Ok(got)
}

/// Single linear scan over the file that records the byte offset, line number and
/// starting column of every visual row. Handles line breaks (\r\n, \r, \n), row wrapping
/// at `TEXT_ROW_CHARS`, and chunk boundaries (carried bytes).
fn scan_text_rows(f: &mut fs::File, kind: TextEncKind, sjis: bool, mut rb: RowIndexBuilder) -> std::io::Result<RowIndexBuilder> {
    let mut buf = vec![0u8; 1 << 18];
    let mut base: u64 = rb.starts[0];
    let mut pending_cr = false;
    match kind {
        TextEncKind::Utf16Le | TextEncKind::Utf16Be => {
            let le = kind == TextEncKind::Utf16Le;
            let mut carry: Option<u8> = None;
            loop {
                let n = read_full(f, &mut buf)?;
                if n == 0 {
                    break;
                }
                let mut i = 0usize;
                if let Some(c) = carry.take() {
                    let u = if le { u16::from_le_bytes([c, buf[0]]) } else { u16::from_be_bytes([c, buf[0]]) };
                    let off = base - 1;
                    let mut handled = false;
                    if pending_cr {
                        pending_cr = false;
                        if u == 0x0A {
                            rb.break_line(off + 2);
                            handled = true;
                        } else {
                            rb.break_line(off);
                        }
                    }
                    if !handled {
                        if u == 0x0D {
                            pending_cr = true;
                        } else if u == 0x0A {
                            rb.break_line(off + 2);
                        } else {
                            rb.char_at(off);
                        }
                    }
                    i = 1;
                }
                while i + 1 < n {
                    let u = if le { u16::from_le_bytes([buf[i], buf[i + 1]]) } else { u16::from_be_bytes([buf[i], buf[i + 1]]) };
                    let off = base + i as u64;
                    if pending_cr {
                        pending_cr = false;
                        if u == 0x0A {
                            rb.break_line(off + 2);
                            i += 2;
                            continue;
                        }
                        rb.break_line(off);
                    }
                    if u == 0x0D {
                        pending_cr = true;
                    } else if u == 0x0A {
                        rb.break_line(off + 2);
                    } else {
                        rb.char_at(off);
                    }
                    i += 2;
                }
                if i < n {
                    carry = Some(buf[i]);
                }
                base += n as u64;
            }
        }
        TextEncKind::Utf8 => {
            let mut cont = 0usize;
            loop {
                let n = read_full(f, &mut buf)?;
                if n == 0 {
                    break;
                }
                let mut i = 0usize;
                while i < n {
                    if cont > 0 {
                        let take = cont.min(n - i);
                        cont -= take;
                        i += take;
                        continue;
                    }
                    let c = buf[i];
                    if pending_cr {
                        pending_cr = false;
                        if c == b'\n' {
                            rb.break_line(base + i as u64 + 1);
                            i += 1;
                            continue;
                        }
                        rb.break_line(base + i as u64);
                    }
                    if c == b'\r' {
                        pending_cr = true;
                        i += 1;
                        continue;
                    }
                    if c == b'\n' {
                        rb.break_line(base + i as u64 + 1);
                        i += 1;
                        continue;
                    }
                    rb.char_at(base + i as u64);
                    let need = if c < 0x80 {
                        1
                    } else if c >= 0xF0 {
                        4
                    } else if c >= 0xE0 {
                        3
                    } else if c >= 0xC0 {
                        2
                    } else {
                        1
                    };
                    let avail = n - i;
                    if need > avail {
                        cont = need - avail;
                        i = n;
                    } else {
                        i += need;
                    }
                }
                base += n as u64;
            }
        }
        TextEncKind::SingleByte => loop {
            let n = read_full(f, &mut buf)?;
            if n == 0 {
                break;
            }
            for i in 0..n {
                let c = buf[i];
                if pending_cr {
                    pending_cr = false;
                    if c == b'\n' {
                        rb.break_line(base + i as u64 + 1);
                        continue;
                    }
                    rb.break_line(base + i as u64);
                }
                if c == b'\r' {
                    pending_cr = true;
                    continue;
                }
                if c == b'\n' {
                    rb.break_line(base + i as u64 + 1);
                    continue;
                }
                rb.char_at(base + i as u64);
            }
            base += n as u64;
        },
        TextEncKind::Dbcs => {
            let mut lead = false;
            loop {
                let n = read_full(f, &mut buf)?;
                if n == 0 {
                    break;
                }
                let mut i = 0usize;
                while i < n {
                    let c = buf[i];
                    if lead {
                        lead = false;
                        i += 1;
                        continue;
                    }
                    if pending_cr {
                        pending_cr = false;
                        if c == b'\n' {
                            rb.break_line(base + i as u64 + 1);
                            i += 1;
                            continue;
                        }
                        rb.break_line(base + i as u64);
                    }
                    if c == b'\r' {
                        pending_cr = true;
                        i += 1;
                        continue;
                    }
                    if c == b'\n' {
                        rb.break_line(base + i as u64 + 1);
                        i += 1;
                        continue;
                    }
                    let double = c >= 0x80 && !(sjis && (0xA1..=0xDF).contains(&c));
                    rb.char_at(base + i as u64);
                    if double {
                        if i + 1 < n {
                            i += 2;
                        } else {
                            lead = true;
                            i += 1;
                        }
                    } else {
                        i += 1;
                    }
                }
                base += n as u64;
            }
        }
    }
    if pending_cr {
        rb.break_line(base);
    }
    Ok(rb)
}

struct TextIndex {
    path: String,
    enc: String,
    mtime: u64,
    size: u64,
    kind: TextEncKind,
    row_starts: Vec<u64>,
    row_lines: Vec<u32>,
    row_cols: Vec<u32>,
    lines: u32,
}

fn build_text_index(path: &Path, path_str: &str, label: &str) -> std::io::Result<TextIndex> {
    let meta = fs::metadata(path)?;
    let size = meta.len();
    let mtime = mtime_ms(path).unwrap_or(0);
    let kind = text_enc_kind(label);
    let sjis = label.eq_ignore_ascii_case("shift_jis");
    let bom = bom_len_for(path, label);
    let mut f = fs::File::open(path)?;
    if bom > 0 {
        f.seek(SeekFrom::Start(bom as u64))?;
    }
    let rb = scan_text_rows(&mut f, kind, sjis, RowIndexBuilder::new(bom))?;
    let lines = rb.line;
    Ok(TextIndex {
        path: path_str.to_string(),
        enc: label.to_string(),
        mtime,
        size,
        kind,
        row_starts: rb.starts,
        row_lines: rb.lines,
        row_cols: rb.cols,
        lines,
    })
}

static TEXT_INDEX_CACHE: Mutex<Vec<Arc<TextIndex>>> = Mutex::new(Vec::new());

fn get_text_index(path: &Path, path_str: &str, label: &str) -> std::io::Result<Arc<TextIndex>> {
    let meta = fs::metadata(path)?;
    let size = meta.len();
    let mtime = mtime_ms(path).unwrap_or(0);
    if let Ok(mut cache) = TEXT_INDEX_CACHE.lock() {
        if let Some(pos) = cache.iter().position(|e| e.path == path_str && e.enc == label && e.size == size && e.mtime == mtime) {
            let hit = cache.remove(pos);
            cache.insert(0, hit.clone());
            return Ok(hit);
        }
    }
    let idx = Arc::new(build_text_index(path, path_str, label)?);
    if let Ok(mut cache) = TEXT_INDEX_CACHE.lock() {
        cache.retain(|e| !(e.path == path_str && e.enc == label));
        cache.insert(0, idx.clone());
        cache.truncate(4);
    }
    Ok(idx)
}

fn decode_row_slice(slice: &[u8], idx: &TextIndex) -> String {
    match idx.kind {
        TextEncKind::Utf16Le => decode_utf16(slice, true),
        TextEncKind::Utf16Be => decode_utf16(slice, false),
        TextEncKind::Utf8 => String::from_utf8_lossy(slice).into_owned(),
        _ => {
            let enc = encoding_rs::Encoding::for_label(idx.enc.as_bytes()).unwrap_or(encoding_rs::UTF_8);
            let (cow, _, _) = enc.decode(slice);
            cow.into_owned()
        }
    }
}

/// Decodes `count` visual rows starting at `start_row` (at most `TEXT_CHUNK_MAX_ROWS`).
/// Returns `(text, line number, starting column)` per row.
fn read_text_rows(path: &Path, idx: &TextIndex, start_row: usize, count: usize) -> std::io::Result<Vec<(String, u32, u32)>> {
    let total = idx.row_starts.len();
    if start_row >= total {
        return Ok(Vec::new());
    }
    let count = count.max(1).min(TEXT_CHUNK_MAX_ROWS).min(total - start_row);
    let end_row = start_row + count;
    let byte_start = idx.row_starts[start_row];
    let byte_end = if end_row < total { idx.row_starts[end_row] } else { idx.size };
    let mut bytes = vec![0u8; (byte_end - byte_start) as usize];
    let mut f = fs::File::open(path)?;
    f.seek(SeekFrom::Start(byte_start))?;
    f.read_exact(&mut bytes)?;
    let mut out = Vec::with_capacity(count);
    for r in start_row..end_row {
        let s = (idx.row_starts[r] - byte_start) as usize;
        let e = if r + 1 < total { (idx.row_starts[r + 1] - byte_start) as usize } else { bytes.len() };
        let mut text = decode_row_slice(&bytes[s..e], idx);
        // A row that ends at a line break still contains the \r / \n characters; they are
        // separators, not part of the displayed row.
        while text.ends_with('\n') || text.ends_with('\r') {
            text.pop();
        }
        out.push((text, idx.row_lines[r], idx.row_cols[r]));
    }
    Ok(out)
}

fn is_word_char(c: char) -> bool {
    // Match the JS `\b` semantics used by the normal editor and the paged hex search.
    c.is_ascii_alphanumeric() || c == '_'
}

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

#[inline]
fn fold_ascii_u16(u: u16) -> u16 {
    if (65..=90).contains(&u) { u + 32 } else { u }
}

/// Simple one-codepoint case fold for literal find in the big-text slow path. Characters
/// whose lowercase expands to multiple code points (e.g. 'İ') stay unchanged, matching
/// the JS `i` regex behavior used by the normal editor more closely than `to_lowercase()`.
#[inline]
fn fold_char(c: char) -> char {
    let mut it = c.to_lowercase();
    match (it.next(), it.next()) {
        (Some(first), None) => if first == 'ς' { 'σ' } else { first },
        _ => c,
    }
}

/// Maps an absolute byte offset inside the text body to (row, utf16 column) using the
/// row index. `unit_bytes` is 2 for UTF-16 (column counts code units) and 1 otherwise.
fn row_col_for_byte(idx: &TextIndex, byte_off: u64, unit_bytes: u64) -> (usize, usize) {
    let row = idx.row_starts.partition_point(|&s| s <= byte_off).saturating_sub(1);
    let col = ((byte_off - idx.row_starts[row]) / unit_bytes) as usize;
    (row, col)
}

/// First visual row of a 1-based logical line, or None when out of range.
fn row_for_line(idx: &TextIndex, line: u32) -> Option<usize> {
    if line == 0 || line > idx.lines {
        return None;
    }
    let row = idx.row_lines.partition_point(|&l| l < line);
    if row < idx.row_lines.len() && idx.row_lines[row] == line {
        Some(row)
    } else {
        None
    }
}

/// ASCII query over a UTF-16 file: scans raw 16-bit units, no decoding.
fn find_text_utf16_ascii(path: &Path, idx: &TextIndex, query: &str, match_case: bool, whole_word: bool) -> std::io::Result<Vec<(usize, usize, usize)>> {
    let le = idx.kind == TextEncKind::Utf16Le;
    let needle: Vec<u16> = query.bytes().map(|b| if match_case { b as u16 } else { b.to_ascii_lowercase() as u16 }).collect();
    let nlen = needle.len();
    let mut out: Vec<(usize, usize, usize)> = Vec::new();
    if nlen == 0 {
        return Ok(out);
    }
    let bom = bom_len_for(path, &idx.enc) as u64;
    let mut f = fs::File::open(path)?;
    if bom > 0 {
        f.seek(SeekFrom::Start(bom))?;
    }
    // Keep nlen + 1 units of overlap: one unit before a possible match plus the match
    // itself. A match ending exactly at a non-final chunk edge is deferred until the
    // next chunk supplies the following unit, so whole-word checks see it.
    let carry_units = nlen + 1;
    let chunk_units = 2 * 1024 * 1024; // 4 MiB of units
    let mut buf = vec![0u8; (chunk_units + carry_units) * 2];
    let mut carried = 0usize;
    let mut data_start_unit: u64 = 0; // absolute unit index of the first unit in `buf`
    let mut next_abs: u64 = 0; // absolute start index after the last accepted match
    loop {
        let capacity_bytes = buf.len() - carried * 2;
        let got = read_full(&mut f, &mut buf[carried * 2..])?;
        let at_eof = got < capacity_bytes;
        let units = carried + got / 2;
        if units == 0 {
            break;
        }
        let mut data = Vec::with_capacity(units);
        for i in 0..units {
            let u = if le { u16::from_le_bytes([buf[i * 2], buf[i * 2 + 1]]) } else { u16::from_be_bytes([buf[i * 2], buf[i * 2 + 1]]) };
            data.push(u);
        }
        // Start index 0 on the first chunk; later chunks keep one extra leading unit so
        // starts before index 1 were already checked by the previous chunk. `next_abs`
        // skips starts consumed by a match that crossed the previous chunk edge.
        let scan_from = if data_start_unit == 0 { 0 } else { 1 };
        let local_next = next_abs.saturating_sub(data_start_unit) as usize;
        let mut i = local_next.max(scan_from);
        while i + nlen <= units {
            if i + nlen == units && !at_eof {
                // The next unit is not in this chunk yet; re-check this start next round.
                i += 1;
                continue;
            }
            let first = if match_case { data[i] } else { fold_ascii_u16(data[i]) };
            if first == needle[0] {
                let mut ok = true;
                for k in 1..nlen {
                    let u = if match_case { data[i + k] } else { fold_ascii_u16(data[i + k]) };
                    if u != needle[k] {
                        ok = false;
                        break;
                    }
                }
                if ok {
                    let word_ok = !whole_word || {
                        let before = if i > 0 { Some(data[i - 1]) } else { None };
                        let after = if i + nlen < units { Some(data[i + nlen]) } else { None };
                        let wb = |u: u16| u < 128 && is_word_byte(u as u8);
                        !before.map(wb).unwrap_or(false) && !after.map(wb).unwrap_or(false)
                    };
                    if word_ok {
                        let byte_off = bom + (data_start_unit + i as u64) * 2;
                        let (row, col) = row_col_for_byte(idx, byte_off, 2);
                        out.push((row, col, nlen));
                        if out.len() >= TEXT_FIND_MAX_MATCHES {
                            return Ok(out);
                        }
                        next_abs = data_start_unit + (i + nlen) as u64;
                        i += nlen;
                        continue;
                    }
                }
            }
            i += 1;
        }
        if at_eof {
            break;
        }
        // Keep the last `carry_units` units for matches straddling the chunk boundary.
        let keep = carry_units.min(units);
        let tail_start = units - keep;
        for j in 0..keep {
            buf[j * 2] = buf[(tail_start + j) * 2];
            buf[j * 2 + 1] = buf[(tail_start + j) * 2 + 1];
        }
        carried = keep;
        data_start_unit += (units - keep) as u64;
    }
    Ok(out)
}

/// ASCII query over a UTF-8 / single-byte file: scans raw bytes.
fn find_text_bytes_ascii(path: &Path, idx: &TextIndex, query: &str, match_case: bool, whole_word: bool) -> std::io::Result<Vec<(usize, usize, usize)>> {
    let needle: Vec<u8> = query.bytes().map(|b| if match_case { b } else { b.to_ascii_lowercase() }).collect();
    let nlen = needle.len();
    let mut out: Vec<(usize, usize, usize)> = Vec::new();
    if nlen == 0 {
        return Ok(out);
    }
    let bom = bom_len_for(path, &idx.enc) as u64;
    let mut f = fs::File::open(path)?;
    if bom > 0 {
        f.seek(SeekFrom::Start(bom))?;
    }
    // Keep nlen + 1 bytes of overlap (one byte before the match plus the match) and defer
    // matches ending at a non-final chunk edge until the following byte is available.
    let carry_bytes = nlen + 1;
    let chunk_bytes = 2 * 1024 * 1024;
    let mut buf = vec![0u8; chunk_bytes + carry_bytes];
    let mut carried = 0usize;
    let mut data_start_byte: u64 = 0;
    let mut next_abs: u64 = 0; // absolute start index after the last accepted match
    loop {
        let capacity_bytes = buf.len() - carried;
        let got = read_full(&mut f, &mut buf[carried..])?;
        let at_eof = got < capacity_bytes;
        let len = carried + got;
        if len == 0 {
            break;
        }
        let data = &buf[..len];
        let scan_from = if data_start_byte == 0 { 0 } else { 1 };
        let local_next = next_abs.saturating_sub(data_start_byte) as usize;
        let mut i = local_next.max(scan_from);
        while i + nlen <= len {
            if i + nlen == len && !at_eof {
                // The next byte is not in this chunk yet; re-check this start next round.
                i += 1;
                continue;
            }
            let first = if match_case { data[i] } else { data[i].to_ascii_lowercase() };
            if first == needle[0] {
                let mut ok = true;
                for k in 1..nlen {
                    let b = if match_case { data[i + k] } else { data[i + k].to_ascii_lowercase() };
                    if b != needle[k] {
                        ok = false;
                        break;
                    }
                }
                if ok {
                    let word_ok = !whole_word || {
                        let before = if i > 0 { Some(data[i - 1]) } else { None };
                        let after = if i + nlen < len { Some(data[i + nlen]) } else { None };
                        !before.map(is_word_byte).unwrap_or(false) && !after.map(is_word_byte).unwrap_or(false)
                    };
                    if word_ok {
                        let byte_off = bom + data_start_byte + i as u64;
                        let (row, col) = row_col_for_byte(idx, byte_off, 1);
                        out.push((row, col, nlen));
                        if out.len() >= TEXT_FIND_MAX_MATCHES {
                            return Ok(out);
                        }
                        next_abs = data_start_byte + (i + nlen) as u64;
                        i += nlen;
                        continue;
                    }
                }
            }
            i += 1;
        }
        if at_eof {
            break;
        }
        let keep = carry_bytes.min(len);
        let tail_start = len - keep;
        for j in 0..keep {
            buf[j] = buf[tail_start + j];
        }
        carried = keep;
        data_start_byte += (len - keep) as u64;
    }
    Ok(out)
}

/// Searches the logical text of a big file for a literal query (case and whole-word
/// options). Matches may straddle a wrapped-row boundary: they are reported as
/// `(row, utf16 column in row, utf16 length)` where `row` is the row holding the first
/// character. Capped at `TEXT_FIND_MAX_MATCHES`.
fn find_text_rows(path: &Path, idx: &TextIndex, query: &str, match_case: bool, whole_word: bool) -> std::io::Result<Vec<(usize, usize, usize)>> {
    let mut out: Vec<(usize, usize, usize)> = Vec::new();
    if query.is_empty() {
        return Ok(out);
    }
    let q_chars = query.chars().count();
    if q_chars > TEXT_ROW_CHARS {
        return Ok(out);
    }
    // Fast paths for ASCII queries: search the raw file bytes instead of decoding every
    // row (a 200 MB file is scanned in a few hundred milliseconds instead of seconds).
    let ascii_query = query.is_ascii() && !query.bytes().any(|b| b == b'\r' || b == b'\n');
    if ascii_query {
        match idx.kind {
            TextEncKind::Utf16Le | TextEncKind::Utf16Be => return find_text_utf16_ascii(path, idx, query, match_case, whole_word),
            TextEncKind::Utf8 | TextEncKind::SingleByte => return find_text_bytes_ascii(path, idx, query, match_case, whole_word),
            TextEncKind::Dbcs => {}
        }
    }
    let q_utf16: usize = query.chars().map(|c| c.len_utf16()).sum();
    let carry_max = q_chars.saturating_sub(1);
    let needle_chars: Vec<char> = if match_case { query.chars().collect() } else { query.chars().map(fold_char).collect() };
    let total = idx.row_starts.len();
    let mut carry = String::new();
    let mut carry_chars = 0usize;
    let mut carry_utf16 = 0usize;
    let mut carry_before: Option<char> = None;
    let mut prev_last: Option<char> = None;
    let mut prev_utf16 = 0usize;
    let mut prev_line: u32 = 0;
    let mut page = 0usize;
    while page < total {
        let rows = read_text_rows(path, idx, page, TEXT_CHUNK_MAX_ROWS)?;
        if rows.is_empty() {
            break;
        }
        for (ri, (text, line, _col)) in rows.iter().enumerate() {
            let row = page + ri;
            if *line != prev_line {
                carry.clear();
                carry_chars = 0;
                carry_utf16 = 0;
                carry_before = None;
            }
            let row_before = if *line == prev_line { prev_last } else { None };
            let text_chars = text.chars().count();
            let text_utf16: usize = text.chars().map(|c| c.len_utf16()).sum();
            // Match character by character on the combined carry + row text. This keeps
            // one-to-one char positions even when a language's lowercase expands to
            // several code points, and skips overlapping matches like the JS regex does.
            let chars: Vec<char> = carry.chars().chain(text.chars()).collect();
            let combined_before = if carry_chars > 0 { carry_before } else { row_before };
            let mut next_scan = 0usize;
            let mut i = 0usize;
            while i + q_chars <= chars.len() {
                let first = if match_case { chars[i] } else { fold_char(chars[i]) };
                let mut ok = first == needle_chars[0];
                if ok {
                    for k in 1..q_chars {
                        let c = if match_case { chars[i + k] } else { fold_char(chars[i + k]) };
                        if c != needle_chars[k] {
                            ok = false;
                            break;
                        }
                    }
                }
                if ok {
                    let after = chars.get(i + q_chars).copied().or_else(|| {
                        if !whole_word { return None; }
                        // A match ending at a wrapped-row boundary continues on the next
                        // row of the same logical line; fetch that first character.
                        if ri + 1 < rows.len() {
                            let (nt, nline, _) = &rows[ri + 1];
                            return if *nline == *line { nt.chars().next() } else { None };
                        }
                        if page + rows.len() < total {
                            if let Ok(nr) = read_text_rows(path, idx, page + rows.len(), 1) {
                                if let Some((nt, nline, _)) = nr.first() {
                                    if *nline == *line { return nt.chars().next(); }
                                }
                            }
                        }
                        None
                    });
                    let before = if i > 0 { chars.get(i - 1).copied() } else { combined_before };
                    let word_ok = !whole_word || {
                        !before.map(is_word_char).unwrap_or(false) && !after.map(is_word_char).unwrap_or(false)
                    };
                    if word_ok {
                        let start_char = i;
                        if start_char < carry_chars {
                            // starts in the previous row (wrapped within the same line)
                            if row > 0 {
                                let col_utf16: usize = carry.chars().take(start_char).map(|c| c.len_utf16()).sum::<usize>() + (prev_utf16 - carry_utf16);
                                out.push((row - 1, col_utf16, q_utf16));
                            }
                        } else {
                            let col_chars = start_char - carry_chars;
                            if col_chars < text_chars {
                                let col_utf16: usize = text.chars().take(col_chars).map(|c| c.len_utf16()).sum();
                                out.push((row, col_utf16, q_utf16));
                            }
                        }
                        if out.len() >= TEXT_FIND_MAX_MATCHES {
                            return Ok(out);
                        }
                        let end_in_row = (i + q_chars).saturating_sub(carry_chars);
                        if end_in_row > next_scan { next_scan = end_in_row; }
                        i += q_chars;
                        continue;
                    }
                }
                i += 1;
            }
            // Carry the unconsumed suffix (up to q_chars - 1 chars) into the next row;
            // characters already consumed by a match that ended near the row edge are
            // excluded so the next row never reports an overlapping match.
            if carry_max > 0 {
                let keep_from = text_chars.saturating_sub(carry_max).max(next_scan);
                if keep_from >= text_chars {
                    carry.clear();
                    carry_chars = 0;
                    carry_utf16 = 0;
                    carry_before = None;
                } else if keep_from == 0 {
                    carry.clear();
                    carry.push_str(text);
                    carry_chars = text_chars;
                    carry_utf16 = text_utf16;
                    carry_before = row_before;
                } else {
                    let byte_at = text.char_indices().nth(keep_from).map(|(b, _)| b).unwrap_or(text.len());
                    carry.clear();
                    carry.push_str(&text[byte_at..]);
                    carry_chars = text_chars - keep_from;
                    carry_utf16 = text[byte_at..].chars().map(|c| c.len_utf16()).sum();
                    carry_before = text.chars().nth(keep_from - 1);
                }
            } else {
                carry.clear();
                carry_chars = 0;
                carry_utf16 = 0;
                carry_before = None;
            }
            prev_last = text.chars().last();
            prev_utf16 = text_utf16;
            prev_line = *line;
        }
        page += rows.len();
    }
    Ok(out)
}

/// Parses hex text (as shown in the inline binary editor) back into bytes. Spaces, tabs
/// and carriage returns are ignored; every line must hold an even number of hex digits.
/// On failure the error is a code (`hex_odd:N` / `hex_badchar:N`, N = 1-based line) that
/// the UI translates.
fn parse_hex_text(text: &str) -> Result<Vec<u8>, String> {
    let mut out: Vec<u8> = Vec::with_capacity(text.len() / 2);
    for (i, line) in text.split('\n').enumerate() {
        let mut hi: Option<u8> = None;
        for ch in line.chars() {
            if ch == ' ' || ch == '\t' || ch == '\r' {
                continue;
            }
            let v = match ch {
                '0'..='9' => (ch as u8) - b'0',
                'a'..='f' => (ch as u8) - b'a' + 10,
                'A'..='F' => (ch as u8) - b'A' + 10,
                _ => return Err(format!("hex_badchar:{}", i + 1)),
            };
            match hi {
                None => hi = Some(v),
                Some(h) => {
                    out.push((h << 4) | v);
                    hi = None;
                }
            }
        }
        if hi.is_some() {
            return Err(format!("hex_odd:{}", i + 1));
        }
    }
    Ok(out)
}

/// Writes the bytes described by hex text to `path` (used by the inline binary editor).
fn write_hex_text(path: &Path, hex_text: &str) -> Result<(), String> {
    let bytes = parse_hex_text(hex_text)?;
    fs::write(path, &bytes).map_err(|e| format!("{}", e))
}

/// Applies same-size hex-line patches (`line index -> hex text`) to a binary file. Every
/// patch must encode exactly the bytes that line already holds (16, or fewer for the last
/// line), so the file size never changes. When `target` is given the source is copied
/// there first (Save As). All patches are validated before anything is written.
fn patch_hex_file(path: &Path, target: Option<&Path>, patches: &[(usize, String)]) -> Result<(), String> {
    let size = fs::metadata(path).map_err(|e| format!("{}", e))?.len();
    let mut writes: Vec<(u64, Vec<u8>)> = Vec::with_capacity(patches.len());
    for (line, text) in patches {
        let offset = (*line as u64).saturating_mul(HEX_LINE_BYTES as u64);
        if offset >= size {
            return Err(format!("hex_range:{}", line + 1));
        }
        let bytes = parse_hex_text(text)?;
        let expect = (size - offset).min(HEX_LINE_BYTES as u64) as usize;
        if bytes.len() != expect {
            return Err(format!("hex_len:{}", line + 1));
        }
        writes.push((offset, bytes));
    }
    let dest: PathBuf = match target {
        Some(t) => {
            fs::copy(path, t).map_err(|e| format!("{}", e))?;
            t.to_path_buf()
        }
        None => path.to_path_buf(),
    };
    if writes.is_empty() {
        return Ok(());
    }
    let mut f = fs::OpenOptions::new()
        .write(true)
        .open(&dest)
        .map_err(|e| format!("{}", e))?;
    for (offset, bytes) in writes {
        f.seek(SeekFrom::Start(offset)).map_err(|e| format!("{}", e))?;
        f.write_all(&bytes).map_err(|e| format!("{}", e))?;
    }
    f.flush().map_err(|e| format!("{}", e))?;
    Ok(())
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
    let lf = text.replace("\r\n", "\n").replace('\r', "\n");
    let with_eol: String = match eol {
        "crlf" => lf.replace('\n', "\r\n"),
        "cr" => lf.replace('\n', "\r"),
        _ => lf,
    };
    match encoding {
        "utf-8-bom" => {
            let mut out = Vec::with_capacity(with_eol.len() + 3);
            out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            out.extend_from_slice(with_eol.as_bytes());
            out
        }
        "utf-16le" => {
            let mut out = vec![0xFF, 0xFE];
            for u in with_eol.encode_utf16() {
                out.extend_from_slice(&u.to_le_bytes());
            }
            out
        }
        "utf-16be" => {
            let mut out = vec![0xFE, 0xFF];
            for u in with_eol.encode_utf16() {
                out.extend_from_slice(&u.to_be_bytes());
            }
            out
        }
        "utf-8" | "" => with_eol.into_bytes(),
        other => {
            let enc = encoding_rs::Encoding::for_label(other.as_bytes()).unwrap_or(encoding_rs::UTF_8);
            let (cow, _, _) = enc.encode(&with_eol);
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
mod assoc {
    use windows::Win32::Foundation::{ERROR_SUCCESS, FILETIME};
    use windows::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WRITE, REG_DWORD, REG_OPTION_NON_VOLATILE,
        REG_SZ, REG_VALUE_TYPE, RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegDeleteValueW,
        RegEnumValueW, RegOpenKeyExW, RegQueryInfoKeyW, RegQueryValueExW, RegSetValueExW,
    };
    use base64::Engine as _;
    use windows::Win32::UI::Shell::{SHCNE_ASSOCCHANGED, SHCNF_IDLIST, SHChangeNotify, ShellExecuteW};
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    use windows::core::PCWSTR;

    pub const PROGIDS: [(&str, &str, &str); 4] = [
        ("doc", "rNotepad.txt", "rNotepad 文本文档"),
        ("md", "rNotepad.md", "rNotepad Markdown 文档"),
        ("code", "rNotepad.code", "rNotepad 代码文件"),
        ("data", "rNotepad.data", "rNotepad 数据文件"),
    ];

    /// Localized ProgID description shown in Windows "Open with" lists.
    pub fn desc_for(cat: &str, lang: &str) -> &'static str {
        match (lang, cat) {
            ("en", "doc") => "rNotepad Text Document",
            ("en", "md") => "rNotepad Markdown Document",
            ("en", "code") => "rNotepad Code File",
            ("en", "data") => "rNotepad Data File",
            ("ja", "doc") => "rNotepad テキスト ドキュメント",
            ("ja", "md") => "rNotepad Markdown ドキュメント",
            ("ja", "code") => "rNotepad コード ファイル",
            ("ja", "data") => "rNotepad データ ファイル",
            _ => match cat {
                "doc" => "rNotepad 文本文档",
                "md" => "rNotepad Markdown 文档",
                "code" => "rNotepad 代码文件",
                _ => "rNotepad 数据文件",
            },
        }
    }
    /// Per-type icon assets (written as ext_<key>.ico); extensions that share a
    /// type (e.g. .md / .markdown) share one key.
    pub const EXT_ICON_BYTES: [(&str, &[u8]); 25] = [
        ("txt", include_bytes!("../assets/ext_txt.ico")),
        ("md", include_bytes!("../assets/ext_md.ico")),
        ("log", include_bytes!("../assets/ext_log.ico")),
        ("csv", include_bytes!("../assets/ext_csv.ico")),
        ("json", include_bytes!("../assets/ext_json.ico")),
        ("xml", include_bytes!("../assets/ext_xml.ico")),
        ("yaml", include_bytes!("../assets/ext_yaml.ico")),
        ("toml", include_bytes!("../assets/ext_toml.ico")),
        ("ini", include_bytes!("../assets/ext_ini.ico")),
        ("cfg", include_bytes!("../assets/ext_cfg.ico")),
        ("conf", include_bytes!("../assets/ext_conf.ico")),
        ("html", include_bytes!("../assets/ext_html.ico")),
        ("css", include_bytes!("../assets/ext_css.ico")),
        ("js", include_bytes!("../assets/ext_js.ico")),
        ("ts", include_bytes!("../assets/ext_ts.ico")),
        ("py", include_bytes!("../assets/ext_py.ico")),
        ("rs", include_bytes!("../assets/ext_rs.ico")),
        ("c", include_bytes!("../assets/ext_c.ico")),
        ("h", include_bytes!("../assets/ext_h.ico")),
        ("cpp", include_bytes!("../assets/ext_cpp.ico")),
        ("java", include_bytes!("../assets/ext_java.ico")),
        ("sql", include_bytes!("../assets/ext_sql.ico")),
        ("bat", include_bytes!("../assets/ext_bat.ico")),
        ("cmd", include_bytes!("../assets/ext_cmd.ico")),
        ("ps1", include_bytes!("../assets/ext_ps1.ico")),
    ];
    /// Extension -> icon key (the text printed on the icon).
    pub const EXT_ICONS: [(&str, &str); 28] = [
        (".txt", "txt"), (".md", "md"), (".markdown", "md"), (".log", "log"), (".csv", "csv"),
        (".json", "json"), (".xml", "xml"), (".yaml", "yaml"), (".yml", "yaml"), (".toml", "toml"),
        (".ini", "ini"), (".cfg", "cfg"), (".conf", "conf"), (".html", "html"), (".htm", "html"),
        (".css", "css"), (".js", "js"), (".ts", "ts"), (".py", "py"), (".rs", "rs"),
        (".c", "c"), (".h", "h"), (".cpp", "cpp"), (".java", "java"), (".sql", "sql"),
        (".bat", "bat"), (".cmd", "cmd"), (".ps1", "ps1"),
    ];
    const CLASSES: &str = "Software\\Classes\\";

    pub fn category(ext: &str) -> &'static str {
        match ext {
            ".md" | ".markdown" => "md",
            ".js" | ".ts" | ".css" | ".html" | ".htm" | ".py" | ".rs" | ".c" | ".h" | ".cpp"
            | ".java" | ".sql" | ".ps1" | ".bat" | ".cmd" => "code",
            ".json" | ".xml" | ".ini" | ".cfg" | ".conf" | ".yml" | ".yaml" | ".toml" => "data",
            _ => "doc",
        }
    }

    /// Per-extension ProgID (`rNotepad.<ext>`): every associated extension gets its
    /// own ProgID so each file type can carry its own DefaultIcon.
    pub fn progid_for(ext: &str) -> String {
        format!("rNotepad.{}", ext.trim_start_matches('.').to_ascii_lowercase())
    }

    fn icon_file_for(ext: &str) -> Option<String> {
        EXT_ICONS.iter().find(|(e, _)| *e == ext).map(|(_, k)| format!("ext_{k}.ico"))
    }

    fn icons_dir() -> Option<std::path::PathBuf> {
        std::env::var("APPDATA").ok().map(|a| std::path::PathBuf::from(a).join("rNotepad").join("icons"))
    }

    /// Writes the file-type icons next to the user's app data so the registry
    /// DefaultIcon entries can point at them.
    pub fn ensure_icons() -> Option<std::path::PathBuf> {
        let dir = icons_dir()?;
        let _ = std::fs::create_dir_all(&dir);
        for (key, bytes) in EXT_ICON_BYTES {
            let path = dir.join(format!("ext_{key}.ico"));
            // Skip the write when the file on disk already has the same bytes (startup I/O).
            let same = std::fs::read(&path).map(|cur| cur == bytes).unwrap_or(false);
            if !same {
                let _ = std::fs::write(&path, bytes);
            }
        }
        // Remove icons written by older builds (category icons + the first .txt draft).
        for legacy in ["file_doc.ico", "file_md.ico", "file_code.ico", "file_data.ico", "file_txt.ico"] {
            let _ = std::fs::remove_file(dir.join(legacy));
        }
        Some(dir)
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe fn create_key_in(root: HKEY, sub: &str) -> Option<HKEY> {
        let w = wide(sub);
        let mut h = HKEY::default();
        let r = unsafe {
            RegCreateKeyExW(
                root,
                PCWSTR(w.as_ptr()),
                None,
                PCWSTR::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_READ | KEY_WRITE,
                None,
                &mut h,
                None,
            )
        };
        if r == ERROR_SUCCESS { Some(h) } else { None }
    }

    unsafe fn open_key_in(root: HKEY, sub: &str, write: bool) -> Option<HKEY> {
        let w = wide(sub);
        let mut h = HKEY::default();
        let access = if write { KEY_READ | KEY_WRITE } else { KEY_READ };
        let r = unsafe { RegOpenKeyExW(root, PCWSTR(w.as_ptr()), None, access, &mut h) };
        if r == ERROR_SUCCESS { Some(h) } else { None }
    }

    unsafe fn set_sz(h: HKEY, name: Option<&str>, value: &str) {
        let nw = name.map(wide);
        let vw = wide(value);
        let bytes = unsafe { std::slice::from_raw_parts(vw.as_ptr() as *const u8, vw.len() * 2) };
        let name_ptr = match &nw {
            Some(v) => PCWSTR(v.as_ptr()),
            None => PCWSTR::null(),
        };
        unsafe {
            let _ = RegSetValueExW(h, name_ptr, None, REG_SZ, Some(bytes));
        }
    }

    unsafe fn get_sz(h: HKEY, name: Option<&str>) -> Option<String> {
        let nw = name.map(wide);
        let name_ptr = match &nw {
            Some(v) => PCWSTR(v.as_ptr()),
            None => PCWSTR::null(),
        };
        let mut ty = REG_VALUE_TYPE::default();
        let mut len: u32 = 0;
        let r = unsafe { RegQueryValueExW(h, name_ptr, None, Some(&mut ty), None, Some(&mut len)) };
        if r != ERROR_SUCCESS || len == 0 {
            return None;
        }
        let mut buf = vec![0u8; len as usize];
        let r = unsafe {
            RegQueryValueExW(h, name_ptr, None, Some(&mut ty), Some(buf.as_mut_ptr()), Some(&mut len))
        };
        if r != ERROR_SUCCESS {
            return None;
        }
        let units: Vec<u16> = buf.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        Some(String::from_utf16_lossy(&units).trim_end_matches('\0').to_string())
    }

    fn exe_path() -> String {
        std::env::current_exe()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default()
    }

    // ---------- UserChoice (the Windows 10 "default app" key) ----------
    // Windows stores the user's chosen default app in
    // HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\<ext>\UserChoice
    // and guards it with a hash derived from ext, the user's SID, the ProgID and the
    // key's last-write time. The algorithm below follows Mozilla's WindowsUserChoice.cpp
    // (MPL-2.0) and was verified against hashes Windows itself wrote on this machine.
    fn md5(data: &[u8]) -> [u8; 16] {
        const S: [u32; 64] = [
            7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
            5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
            4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
            6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
        ];
        const K: [u32; 64] = [
            0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
            0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
            0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
            0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
            0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
            0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
            0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
            0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
        ];
        let (mut a0, mut b0, mut c0, mut d0) = (0x67452301u32, 0xefcdab89u32, 0x98badcfeu32, 0x10325476u32);
        let mut msg = data.to_vec();
        let bit_len = (data.len() as u64).wrapping_mul(8);
        msg.push(0x80);
        while msg.len() % 64 != 56 {
            msg.push(0);
        }
        msg.extend_from_slice(&bit_len.to_le_bytes());
        for chunk in msg.chunks_exact(64) {
            let mut m = [0u32; 16];
            for (i, w) in m.iter_mut().enumerate() {
                *w = u32::from_le_bytes([chunk[i * 4], chunk[i * 4 + 1], chunk[i * 4 + 2], chunk[i * 4 + 3]]);
            }
            let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
            for i in 0..64 {
                let (f, g) = match i {
                    0..=15 => ((b & c) | (!b & d), i),
                    16..=31 => ((d & b) | (!d & c), (5 * i + 1) % 16),
                    32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                    _ => (c ^ (b | !d), (7 * i) % 16),
                };
                let f2 = f.wrapping_add(a).wrapping_add(K[i]).wrapping_add(m[g]);
                a = d;
                d = c;
                c = b;
                b = b.wrapping_add(f2.rotate_left(S[i]));
            }
            a0 = a0.wrapping_add(a);
            b0 = b0.wrapping_add(b);
            c0 = c0.wrapping_add(c);
            d0 = d0.wrapping_add(d);
        }
        let mut out = [0u8; 16];
        out[0..4].copy_from_slice(&a0.to_le_bytes());
        out[4..8].copy_from_slice(&b0.to_le_bytes());
        out[8..12].copy_from_slice(&c0.to_le_bytes());
        out[12..16].copy_from_slice(&d0.to_le_bytes());
        out
    }

    fn word_swap(v: u32) -> u32 {
        (v >> 16) | (v << 16)
    }

    fn user_choice_hash(ext: &str, sid: &str, progid: &str, ft_hi: u32, ft_lo: u32) -> String {
        let s = format!(
            "{}{}{}{:08x}{:08x}User Choice set via Windows User Experience {{D18B6DD5-6124-4341-9318-804003BAFA0B}}",
            ext, sid, progid, ft_hi, ft_lo
        )
        .to_lowercase();
        let mut bytes = Vec::with_capacity((s.len() + 1) * 2);
        for u in s.encode_utf16().chain(std::iter::once(0)) {
            bytes.extend_from_slice(&u.to_le_bytes());
        }
        let blocks = bytes.len() / 8;
        let d = md5(&bytes);
        let m0 = u32::from_le_bytes([d[0], d[1], d[2], d[3]]);
        let m1 = u32::from_le_bytes([d[4], d[5], d[6], d[7]]);
        let c0s: [[u32; 5]; 2] = [
            [m0 | 1, 0xCF98B111, 0x87085B9F, 0x12CEB96D, 0x257E1D83],
            [m1 | 1, 0xA27416F5, 0xD38396FF, 0x7C932B89, 0xBFA49F69],
        ];
        let c1s: [[u32; 5]; 2] = [
            [m0 | 1, 0xEF0569FB, 0x689B6B9F, 0x79F8A395, 0xC3EFEA97],
            [m1 | 1, 0xC31713DB, 0xDDCD1F0F, 0x59C3AF2D, 0x35BD1EC9],
        ];
        let (mut h0, mut h1, mut h0a, mut h1a) = (0u32, 0u32, 0u32, 0u32);
        for i in 0..blocks {
            for j in 0..2usize {
                let off = (i * 2 + j) * 4;
                let input = u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]]);
                let c0 = &c0s[j];
                let c1 = &c1s[j];
                h0 = h0.wrapping_add(input);
                h0 = h0.wrapping_mul(c0[0]);
                h0 = word_swap(h0).wrapping_mul(c0[1]);
                h0 = word_swap(h0).wrapping_mul(c0[2]);
                h0 = word_swap(h0).wrapping_mul(c0[3]);
                h0 = word_swap(h0).wrapping_mul(c0[4]);
                h0a = h0a.wrapping_add(h0);
                h1 = h1.wrapping_add(input);
                h1 = word_swap(h1).wrapping_mul(c1[1]).wrapping_add(h1.wrapping_mul(c1[0]));
                h1 = (h1 >> 16).wrapping_mul(c1[2]).wrapping_add(h1.wrapping_mul(c1[3]));
                h1 = word_swap(h1).wrapping_mul(c1[4]).wrapping_add(h1);
                h1a = h1a.wrapping_add(h1);
            }
        }
        let mut out = [0u8; 8];
        out[0..4].copy_from_slice(&(h0 ^ h1).to_le_bytes());
        out[4..8].copy_from_slice(&(h0a ^ h1a).to_le_bytes());
        base64::engine::general_purpose::STANDARD.encode(out)
    }

    fn current_user_sid() -> Option<String> {
        use windows::Win32::Foundation::{CloseHandle, HANDLE, HLOCAL, LocalFree};
        use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
        use windows::Win32::Security::{GetTokenInformation, TOKEN_QUERY, TOKEN_USER, TokenUser};
        use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
        unsafe {
            let mut token = HANDLE::default();
            OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).ok()?;
            let mut len = 0u32;
            let _ = GetTokenInformation(token, TokenUser, None, 0, &mut len);
            if len == 0 {
                let _ = CloseHandle(token);
                return None;
            }
            let mut buf = vec![0u8; len as usize];
            let ok = GetTokenInformation(token, TokenUser, Some(buf.as_mut_ptr() as *mut _), len, &mut len).is_ok();
            let _ = CloseHandle(token);
            if !ok {
                return None;
            }
            let tu = &*(buf.as_ptr() as *const TOKEN_USER);
            let mut p = windows::core::PWSTR::null();
            ConvertSidToStringSidW(tu.User.Sid, &mut p).ok()?;
            let s = p.to_string().ok();
            let _ = LocalFree(Some(HLOCAL(p.0 as *mut _)));
            s
        }
    }

    fn user_choice_path(ext: &str) -> String {
        format!(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\{}\\UserChoice",
            ext
        )
    }

    /// Makes `progid` the user's default handler for `ext` by rewriting the UserChoice key
    /// with a freshly computed hash (the old key denies SetValue, so it is recreated).
    pub fn set_user_choice(ext: &str, progid: &str) -> bool {
        let Some(sid) = current_user_sid() else { return false };
        let Some(ext) = normalize_ext(ext) else { return false };
        let sub = user_choice_path(&ext);
        unsafe {
            let w = wide(&sub);
            let _ = RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(w.as_ptr()));
            let Some(h) = create_key_in(HKEY_CURRENT_USER, &sub) else { return false };
            set_sz(h, Some("ProgId"), progid);
            let mut ok = false;
            for _ in 0..8 {
                let mut ft = FILETIME::default();
                if RegQueryInfoKeyW(h, None, None, None, None, None, None, None, None, None, None, Some(&mut ft)) != ERROR_SUCCESS {
                    break;
                }
                // The hash uses the key's last-write time with seconds and milliseconds zeroed.
                let total = ((ft.dwHighDateTime as u64) << 32) | ft.dwLowDateTime as u64;
                let trunc = total / 600_000_000 * 600_000_000;
                let hash = user_choice_hash(&ext, &sid, progid, (trunc >> 32) as u32, (trunc & 0xFFFF_FFFF) as u32);
                set_sz(h, Some("Hash"), &hash);
                let mut ft2 = FILETIME::default();
                if RegQueryInfoKeyW(h, None, None, None, None, None, None, None, None, None, None, Some(&mut ft2)) != ERROR_SUCCESS {
                    break;
                }
                let t2 = ((ft2.dwHighDateTime as u64) << 32) | ft2.dwLowDateTime as u64;
                if t2 / 600_000_000 == trunc / 600_000_000 {
                    ok = true;
                    break;
                }
            }
            let _ = RegCloseKey(h);
            ok
        }
    }

    fn enum_value_names(h: HKEY) -> Vec<String> {
        let mut out = Vec::new();
        let mut idx = 0u32;
        loop {
            let mut buf = vec![0u16; 512];
            let mut len = buf.len() as u32;
            let r = unsafe {
                RegEnumValueW(
                    h,
                    idx,
                    Some(windows::core::PWSTR(buf.as_mut_ptr())),
                    &mut len,
                    None,
                    None,
                    None,
                    None,
                )
            };
            if r != ERROR_SUCCESS {
                break;
            }
            buf.truncate(len as usize);
            out.push(String::from_utf16_lossy(&buf));
            idx += 1;
        }
        out
    }

    unsafe fn set_dword(h: HKEY, name: &str, value: u32) {
        let nw = wide(name);
        let bytes = value.to_le_bytes();
        unsafe {
            let _ = RegSetValueExW(h, PCWSTR(nw.as_ptr()), None, REG_DWORD, Some(&bytes));
        }
    }

    /// Marks every known handler for `ext` as "already seen" in the per-user
    /// ApplicationAssociationToasts list. Without this, Windows pops the "How do you
    /// want to open this file?" picker the first time a file is opened after a new app
    /// (VS Code, Notepads, ...) has registered itself for that extension, even though
    /// rNotepad is already the default.
    fn add_assoc_toasts(ext: &str, progid: &str) {
        let toast_key = "Software\\Microsoft\\Windows\\CurrentVersion\\ApplicationAssociationToasts";
        unsafe {
            let Some(h) = create_key_in(HKEY_CURRENT_USER, toast_key) else { return };
            let mut names: Vec<String> = vec![progid.to_string()];
            let sources: [(HKEY, String); 3] = [
                (HKEY_CURRENT_USER, format!("Software\\Classes\\{}\\OpenWithProgids", ext)),
                (HKEY_LOCAL_MACHINE, format!("Software\\Classes\\{}\\OpenWithProgids", ext)),
                (
                    HKEY_CURRENT_USER,
                    format!(
                        "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\{}\\OpenWithProgids",
                        ext
                    ),
                ),
            ];
            for (root, sub) in sources {
                if let Some(k) = open_key_in(root, &sub, false) {
                    for n in enum_value_names(k) {
                        if !n.is_empty() {
                            names.push(n);
                        }
                    }
                    let _ = RegCloseKey(k);
                }
            }
            let owlist = format!(
                "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\{}\\OpenWithList",
                ext
            );
            if let Some(k) = open_key_in(HKEY_CURRENT_USER, &owlist, false) {
                for n in enum_value_names(k) {
                    if n == "MRUList" {
                        continue;
                    }
                    if let Some(exe) = get_sz(k, Some(&n)) {
                        if !exe.is_empty() {
                            names.push(format!("Applications\\{}", exe));
                        }
                    }
                }
                let _ = RegCloseKey(k);
            }
            names.sort();
            names.dedup();
            for n in names {
                let v = format!("{}_{}", n, ext);
                set_dword(h, &v, 0);
            }
            let _ = RegCloseKey(h);
        }
    }

    /// Drops our UserChoice entry when an extension is unchecked.
    pub fn clear_user_choice(ext: &str) {
        let Some(ext) = normalize_ext(ext) else { return };
        let sub = user_choice_path(&ext);
        unsafe {
            if let Some(h) = open_key_in(HKEY_CURRENT_USER, &sub, false) {
                let cur = get_sz(h, Some("ProgId"));
                let _ = RegCloseKey(h);
                if let Some(p) = cur {
                    if p.starts_with("rNotepad.") {
                        let w = wide(&sub);
                        let _ = RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(w.as_ptr()));
                    }
                }
            }
        }
    }

    fn register_progid(root: HKEY, lang: &str, exts: &[String]) {
        let exe = exe_path();
        let dir = ensure_icons();
        unsafe {
            for ext in exts {
                let cat = category(ext);
                let progid = progid_for(ext);
                let base = format!("{}{}", CLASSES, progid);
                if let Some(h) = create_key_in(root, &base) {
                    set_sz(h, None, desc_for(cat, lang));
                    let _ = RegCloseKey(h);
                }
                let icon = match (&dir, icon_file_for(ext)) {
                    (Some(d), Some(f)) => format!("\"{}\",0", d.join(f).display()),
                    _ => format!("\"{}\",0", exe),
                };
                if let Some(h) = create_key_in(root, &format!("{}\\DefaultIcon", base)) {
                    set_sz(h, None, &icon);
                    let _ = RegCloseKey(h);
                }
                if let Some(h) = create_key_in(root, &format!("{}\\shell\\open\\command", base)) {
                    set_sz(h, None, &format!("\"{}\" \"%1\"", exe));
                    let _ = RegCloseKey(h);
                }
            }
            let app = format!("{}Applications\\rNotepad.exe", CLASSES);
            if let Some(h) = create_key_in(root, &app) {
                set_sz(h, Some("FriendlyAppName"), "rNotepad");
                let _ = RegCloseKey(h);
            }
            if let Some(h) = create_key_in(root, &format!("{}\\shell\\open\\command", app)) {
                set_sz(h, None, &format!("\"{}\" \"%1\"", exe));
                let _ = RegCloseKey(h);
            }
        }
    }

    pub fn normalize_ext(ext: &str) -> Option<String> {
        let e = ext.trim().to_ascii_lowercase();
        if e.len() < 2 || !e.starts_with('.') {
            return None;
        }
        if !e[1..].chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return None;
        }
        Some(e)
    }

    /// Effective mapping: HKCU\Software\Classes wins over HKLM\Software\Classes.
    pub fn is_associated(ext: &str) -> bool {
        let Some(ext) = normalize_ext(ext) else { return false };
        for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            unsafe {
                let Some(h) = open_key_in(root, &format!("{}{}", CLASSES, ext), false) else {
                    continue;
                };
                let val = get_sz(h, None);
                let _ = RegCloseKey(h);
                if let Some(v) = val {
                    if !v.is_empty() {
                        // Legacy category ProgIDs (rNotepad.txt/.md/.code/.data) still count
                        // as ours until the next "apply" rewrites them per extension.
                        return v == progid_for(&ext) || PROGIDS.iter().any(|(_, p, _)| *p == v);
                    }
                }
            }
        }
        false
    }

    /// Associates every extension in `on`, and removes our ProgID from the remaining
    /// extensions in `all`, under the given registry root.
    fn apply_in(root: HKEY, all: &[String], on: &[String], lang: &str) -> bool {
        let on_set: Vec<String> = on.iter().filter_map(|e| normalize_ext(e)).collect();
        let all_set: Vec<String> = all.iter().filter_map(|e| normalize_ext(e)).collect();
        register_progid(root, lang, &all_set);
        let mut ok = true;
        unsafe {
            for ext in &all_set {
                let sub = format!("{}{}", CLASSES, ext);
                let pid = progid_for(ext);
                if on_set.contains(ext) {
                    if let Some(h) = create_key_in(root, &sub) {
                        set_sz(h, None, &pid);
                        let _ = RegCloseKey(h);
                        if let Some(ow) = create_key_in(root, &format!("{}\\OpenWithProgids", sub)) {
                            set_sz(ow, Some(&pid), "");
                            let _ = RegCloseKey(ow);
                        }
                    } else {
                        ok = false;
                    }
                } else {
                    if let Some(h) = open_key_in(root, &sub, true) {
                        if let Some(cur) = get_sz(h, None) {
                            if cur.starts_with("rNotepad.") {
                                let _ = RegDeleteValueW(h, PCWSTR::null());
                            }
                        }
                        let _ = RegCloseKey(h);
                    }
                    if let Some(ow) = open_key_in(root, &format!("{}\\OpenWithProgids", sub), true) {
                        let mut names: Vec<String> = PROGIDS.iter().map(|(_, p, _)| p.to_string()).collect();
                        names.push(pid.clone());
                        for progid in names {
                            let pw = wide(&progid);
                            let _ = RegDeleteValueW(ow, PCWSTR(pw.as_ptr()));
                        }
                        let _ = RegCloseKey(ow);
                    }
                }
            }
            // Drop legacy category ProgIDs (rNotepad.code / rNotepad.data) that no
            // extension maps to any more; rNotepad.txt / rNotepad.md stay as real
            // per-extension ProgIDs.
            for (_, legacy, _) in PROGIDS {
                if !all_set.iter().any(|e| progid_for(e) == legacy) {
                    let sub = format!("{}{}", CLASSES, legacy);
                    let w = wide(&sub);
                    let _ = RegDeleteTreeW(root, PCWSTR(w.as_ptr()));
                }
            }
            let _ = SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
        }
        ok
    }

    /// Per-user associations (HKCU\Software\Classes + UserChoice): no elevation, takes
    /// effect at once and overrides machine-wide or legacy per-user mappings.
    pub fn apply_user(all: &[String], on: &[String], lang: &str) -> bool {
        let ok = apply_in(HKEY_CURRENT_USER, all, on, lang);
        let on_set: Vec<String> = on.iter().filter_map(|e| normalize_ext(e)).collect();
        let all_set: Vec<String> = all.iter().filter_map(|e| normalize_ext(e)).collect();
        for ext in &all_set {
            if on_set.contains(ext) {
                let pid = progid_for(ext);
                set_user_choice(ext, &pid);
                add_assoc_toasts(ext, &pid);
            } else {
                clear_user_choice(ext);
            }
        }
        unsafe {
            let _ = SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
        }
        ok
    }

    /// Must run elevated: system-wide associations (HKLM\Software\Classes). Also removes
    /// the stray keys older builds wrote directly under HKLM.
    pub fn apply(all: &[String], on: &[String], lang: &str) -> bool {
        let ok = apply_in(HKEY_LOCAL_MACHINE, all, on, lang);
        unsafe {
            for (_, progid, _) in PROGIDS {
                let w = wide(progid);
                let _ = RegDeleteTreeW(HKEY_LOCAL_MACHINE, PCWSTR(w.as_ptr()));
            }
            let w = wide("Applications\\rNotepad.exe");
            let _ = RegDeleteTreeW(HKEY_LOCAL_MACHINE, PCWSTR(w.as_ptr()));
        }
        ok
    }

    /// Label of the Explorer context-menu verb, in the app's UI language.
    pub fn ctx_verb_label(lang: &str) -> &'static str {
        match lang {
            "en" => "Open with rNotepad",
            "ja" => "rNotepad で開く",
            _ => "用 rNotepad 打开",
        }
    }

    /// True when the per-user "Open with rNotepad" context-menu verb is registered.
    pub fn context_menu_enabled() -> bool {
        unsafe {
            let sub = format!("{}*\\shell\\rNotepad\\command", CLASSES);
            let Some(h) = open_key_in(HKEY_CURRENT_USER, &sub, false) else { return false };
            let v = get_sz(h, None);
            let _ = RegCloseKey(h);
            v.map(|s| !s.is_empty()).unwrap_or(false)
        }
    }

    /// The two verb keys. `*` shows the entry for every file; `lnkfile` carries the same
    /// key name so that it replaces the `*` verb on shortcuts (.lnk): Explorer hands `*`
    /// verbs the shortcut's target, while a verb under the shortcut's own class receives
    /// the .lnk file itself.
    fn ctx_verb_keys() -> [String; 2] {
        [
            format!("{}*\\shell\\rNotepad", CLASSES),
            format!("{}lnkfile\\shell\\rNotepad", CLASSES),
        ]
    }

    /// Writes one verb key (MUIVerb / Icon / MultiSelectModel + command).
    fn write_ctx_verb(key: &str, verb: &str, icon: &str, cmd: &str) -> bool {
        unsafe {
            let Some(h) = create_key_in(HKEY_CURRENT_USER, key) else { return false };
            set_sz(h, Some("MUIVerb"), verb);
            set_sz(h, Some("Icon"), icon);
            set_sz(h, Some("MultiSelectModel"), "Document");
            let _ = RegCloseKey(h);
            let Some(hc) = create_key_in(HKEY_CURRENT_USER, &format!("{}\\command", key)) else { return false };
            set_sz(hc, None, cmd);
            let _ = RegCloseKey(hc);
            true
        }
    }

    /// Adds (or removes) "Open with rNotepad" in the file right-click menu. Writes only
    /// under HKCU\Software\Classes, so no elevation is needed:
    /// - `*\shell\rNotepad` — the verb shown for every file (MUIVerb / Icon / command),
    ///   invoked once per selected file (MultiSelectModel = Document);
    /// - `lnkfile\shell\rNotepad` — same verb for shortcuts, so a .lnk opens itself;
    /// - `Applications\rNotepad.exe\SupportedTypes` — lets rNotepad show up in the
    ///   "Open with" lists / "Choose another app" picker for the supported extensions.
    pub fn apply_context_menu(on: bool, lang: &str, exts: &[String]) -> bool {
        let exe = exe_path();
        let verb = ctx_verb_label(lang);
        let icon = format!("\"{}\",0", exe);
        let cmd = format!("\"{}\" \"%1\"", exe);
        let app = format!("{}Applications\\rNotepad.exe", CLASSES);
        let stypes = format!("{}\\SupportedTypes", app);
        let mut ok = true;
        unsafe {
            if on {
                for key in ctx_verb_keys() {
                    if !write_ctx_verb(&key, verb, &icon, &cmd) {
                        ok = false;
                    }
                }
                if let Some(h) = create_key_in(HKEY_CURRENT_USER, &app) {
                    set_sz(h, Some("FriendlyAppName"), "rNotepad");
                    let _ = RegCloseKey(h);
                }
                if let Some(h) = create_key_in(HKEY_CURRENT_USER, &format!("{}\\DefaultIcon", app)) {
                    set_sz(h, None, &format!("\"{}\",0", exe));
                    let _ = RegCloseKey(h);
                }
                if let Some(h) = create_key_in(HKEY_CURRENT_USER, &stypes) {
                    for ext in exts {
                        if let Some(e) = normalize_ext(ext) {
                            set_sz(h, Some(&e), "");
                        }
                    }
                    let _ = RegCloseKey(h);
                } else {
                    ok = false;
                }
            } else {
                for key in ctx_verb_keys() {
                    let w = wide(&key);
                    let _ = RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(w.as_ptr()));
                }
                let w2 = wide(&stypes);
                let _ = RegDeleteTreeW(HKEY_CURRENT_USER, PCWSTR(w2.as_ptr()));
            }
            let _ = SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
        }
        ok
    }

    /// Upgrades an existing `*` verb (written by builds that only knew `*\shell`) by
    /// copying it onto the `lnkfile` verb. Returns true when the registry was changed.
    pub fn sync_lnk_verb() -> bool {
        unsafe {
            let keys = ctx_verb_keys();
            let Some(h) = open_key_in(HKEY_CURRENT_USER, &format!("{}\\command", keys[0]), false) else { return false };
            let cmd = get_sz(h, None).unwrap_or_default();
            let _ = RegCloseKey(h);
            if cmd.is_empty() {
                return false;
            }
            let Some(hs) = open_key_in(HKEY_CURRENT_USER, &keys[0], false) else { return false };
            let verb = get_sz(hs, Some("MUIVerb")).unwrap_or_default();
            let icon = get_sz(hs, Some("Icon")).unwrap_or_default();
            let _ = RegCloseKey(hs);
            if verb.is_empty() {
                return false;
            }
            let mut same = false;
            if let Some(hl) = open_key_in(HKEY_CURRENT_USER, &keys[1], false) {
                let lv = get_sz(hl, Some("MUIVerb")).unwrap_or_default();
                let li = get_sz(hl, Some("Icon")).unwrap_or_default();
                let _ = RegCloseKey(hl);
                if lv == verb && li == icon {
                    if let Some(hc) = open_key_in(HKEY_CURRENT_USER, &format!("{}\\command", keys[1]), false) {
                        let lc = get_sz(hc, None).unwrap_or_default();
                        let _ = RegCloseKey(hc);
                        same = lc == cmd;
                    }
                }
            }
            if same {
                return false;
            }
            let ok = write_ctx_verb(&keys[1], &verb, &icon, &cmd);
            let _ = SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None);
            ok
        }
    }

    /// Re-launch this exe elevated (`runas`) to write the HKLM associations.
    pub fn launch_elevated(all: &[String], on: &[String], lang: &str) -> bool {
        let exe = exe_path();
        let params = format!("--assoc-apply \"{}\" \"{}\" \"{}\"", all.join(","), on.join(","), lang);
        let wexe = wide(&exe);
        let wparams = wide(&params);
        let wrunas = wide("runas");
        let r = unsafe {
            ShellExecuteW(
                None,
                PCWSTR(wrunas.as_ptr()),
                PCWSTR(wexe.as_ptr()),
                PCWSTR(wparams.as_ptr()),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        r.0 as isize > 32
    }
}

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
mod single_instance {
    use super::UserEvent;
    use tao::event_loop::EventLoopProxy;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_PIPE_CONNECTED, GENERIC_WRITE, INVALID_HANDLE_VALUE,
    };
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, ReadFile, WriteFile, FILE_ATTRIBUTE_NORMAL, FILE_FLAG_FIRST_PIPE_INSTANCE,
        FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, PIPE_ACCESS_INBOUND,
    };
    use windows::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, WaitNamedPipeW, PIPE_READMODE_BYTE,
        PIPE_TYPE_BYTE, PIPE_WAIT,
    };

    /// `\\.\pipe\rNotepad-<user>`: one pipe per logged-in user.
    fn pipe_name() -> Vec<u16> {
        let user = std::env::var("USERNAME").unwrap_or_else(|_| "user".to_string());
        format!("\\\\.\\pipe\\rNotepad-{}", user)
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect()
    }

    /// Hands `paths` to the instance that is already running.
    /// Returns true when another instance took them (the caller should exit).
    pub fn try_hand_off(paths: &[String]) -> bool {
        let name = pipe_name();
        for attempt in 0..15 {
            let res = unsafe {
                CreateFileW(
                    PCWSTR(name.as_ptr()),
                    GENERIC_WRITE.0,
                    FILE_SHARE_READ | FILE_SHARE_WRITE,
                    None,
                    OPEN_EXISTING,
                    FILE_ATTRIBUTE_NORMAL,
                    None,
                )
            };
            match res {
                Ok(h) => {
                    let mut buf =
                        serde_json::to_vec(&serde_json::json!({ "paths": paths })).unwrap_or_default();
                    buf.push(b'\n');
                    let mut written = 0u32;
                    unsafe {
                        let _ = WriteFile(h, Some(&buf), Some(&mut written), None);
                        let _ = CloseHandle(h);
                    }
                    return true;
                }
                Err(e) => {
                    // 0x80070002 = ERROR_FILE_NOT_FOUND: no other instance is listening.
                    if attempt == 0 && e.code().0 as u32 == 0x8007_0002 {
                        return false;
                    }
                    // Busy (another client is being served) or still starting up: wait a bit.
                    unsafe {
                        let _ = WaitNamedPipeW(PCWSTR(name.as_ptr()), 300);
                    }
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
            }
        }
        false
    }

    /// Creates the pipe and starts the thread that forwards incoming file lists to the UI.
    /// Returns false when another instance already owns the pipe.
    pub fn start_server(proxy: EventLoopProxy<UserEvent>) -> bool {
        let name = pipe_name();
        let h = unsafe {
            CreateNamedPipeW(
                PCWSTR(name.as_ptr()),
                PIPE_ACCESS_INBOUND | FILE_FLAG_FIRST_PIPE_INSTANCE,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
                1,
                0,
                4096,
                0,
                None,
            )
        };
        if h == INVALID_HANDLE_VALUE {
            return false;
        }
        // HANDLE is not Send; pass the raw value and rebuild it inside the thread.
        let raw_handle = h.0 as usize;
        std::thread::spawn(move || {
            let h = windows::Win32::Foundation::HANDLE(raw_handle as *mut core::ffi::c_void);
            loop {
            let connected = unsafe { ConnectNamedPipe(h, None).is_ok() }
                || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
            if !connected {
                break;
            }
            let mut data: Vec<u8> = Vec::new();
            let mut buf = [0u8; 1024];
            loop {
                let mut n = 0u32;
                match unsafe { ReadFile(h, Some(&mut buf), Some(&mut n), None) } {
                    Ok(_) if n > 0 => {
                        data.extend_from_slice(&buf[..n as usize]);
                        if data.len() > (1 << 20) {
                            break;
                        }
                    }
                    _ => break,
                }
            }
            unsafe {
                let _ = DisconnectNamedPipe(h);
            }
            if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&data) {
                if let Some(arr) = v.get("paths").and_then(|p| p.as_array()) {
                    let paths: Vec<String> =
                        arr.iter().filter_map(|x| x.as_str().map(String::from)).collect();
                    let _ = proxy.send_event(UserEvent::OpenPaths(paths));
                }
            }
            }
        });
        true
    }
}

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
mod updater {
    use super::{load_store, persist_store, StoreLock, UserEvent, SESSION_KEY, WIN_STATE_KEY};
    use serde_json::{json, Value};
    use std::ffi::c_void;
    use std::fs;
    use std::io::{BufWriter, Read, Write};
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::ptr;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    use tao::event_loop::EventLoopProxy;
    use windows::Win32::Foundation::GetLastError;

    const RELEASE_LATEST_URL: &str = "https://github.com/CNKM/rNotepad/releases/latest";
    const RELEASE_TAG_PREFIX: &str = "https://github.com/CNKM/rNotepad/releases/tag/";
    const DOWNLOAD_PREFIX: &str = "https://github.com/CNKM/rNotepad/releases/download/";
    const TEST_API_ENV: &str = "RNOTEPAD_UPDATE_API_URL";
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    // Use Windows' own network configuration (system proxy / PAC / direct), matching
    // how the rest of the system accesses the network.
    const INTERNET_OPEN_TYPE_PRECONFIG: u32 = 0;

    // One updater operation at a time (check, download or apply). A single slot avoids
    // leaving one of several per-operation flags stuck when a concurrent request is
    // rejected as busy.
    static BUSY: AtomicBool = AtomicBool::new(false);
    static READY: Mutex<Option<ReadyUpdate>> = Mutex::new(None);

    #[derive(Clone)]
    struct ReadyUpdate {
        version: String,
        tag: String,
        exe: PathBuf,
    }

    struct UpdateError {
        code: &'static str,
        detail: String,
    }
    impl UpdateError {
        fn new(code: &'static str, detail: impl Into<String>) -> Self {
            Self { code, detail: detail.into() }
        }
    }

    struct UpdateInfo {
        version: String,
        tag: String,
        url: String,
        size: u64,
    }

    fn emit(proxy: &EventLoopProxy<UserEvent>, msg: Value) {
        let _ = proxy.send_event(UserEvent::Update(msg));
    }
    fn emit_error(proxy: &EventLoopProxy<UserEvent>, code: &'static str, detail: impl Into<String>) {
        emit(proxy, json!({"type": "update", "state": "error", "code": code, "detail": detail.into()}));
    }
    // ---- minimal WinINet client (system TLS + system proxy, no extra crates) ----
    type HInternet = *mut c_void;
    struct Handle(HInternet);
    impl Drop for Handle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { InternetCloseHandle(self.0); }
            }
        }
    }
    #[link(name = "wininet")]
    unsafe extern "system" {
        fn InternetOpenW(agent: *const u16, access: u32, proxy: *const u16, bypass: *const u16, flags: u32) -> HInternet;
        fn InternetOpenUrlW(h: HInternet, url: *const u16, headers: *const u16, headers_len: u32, flags: u32, ctx: usize) -> HInternet;
        fn InternetSetOptionW(h: HInternet, option: u32, buf: *const c_void, len: u32) -> i32;
        fn InternetQueryOptionW(h: HInternet, option: u32, buf: *mut c_void, len: *mut u32) -> i32;
        fn InternetReadFile(h: HInternet, buf: *mut c_void, len: u32, read: *mut u32) -> i32;
        fn HttpQueryInfoW(h: HInternet, info: u32, buf: *mut c_void, len: *mut u32, index: *mut u32) -> i32;
        fn InternetCloseHandle(h: HInternet) -> i32;
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }
    fn last_err() -> u32 {
        unsafe { GetLastError().0 }
    }

    struct HttpStream {
        _session: Handle,
        handle: Handle,
        content_length: Option<u64>,
    }

    fn open_http(url: &str, headers: &str) -> Result<HttpStream, UpdateError> {
        let agent = wide(&format!("rNotepad/{}", env!("CARGO_PKG_VERSION")));
        let h_session = unsafe { InternetOpenW(agent.as_ptr(), INTERNET_OPEN_TYPE_PRECONFIG, ptr::null(), ptr::null(), 0) };
        if h_session.is_null() {
            return Err(UpdateError::new("network", format!("WinINet {}", last_err())));
        }
        let session = Handle(h_session);
        let timeout: u32 = 15000;
        let recv_timeout: u32 = 30000;
        unsafe {
            InternetSetOptionW(session.0, 2, &timeout as *const u32 as *const c_void, 4); // connect
            InternetSetOptionW(session.0, 5, &timeout as *const u32 as *const c_void, 4); // send
            InternetSetOptionW(session.0, 6, &recv_timeout as *const u32 as *const c_void, 4); // receive
            InternetSetOptionW(session.0, 7, &recv_timeout as *const u32 as *const c_void, 4); // data receive
        }
        let wurl = wide(url);
        let whdr = wide(headers);
        let flags = 0x8000_0000u32 | 0x0400_0000u32 | 0x0000_0200u32 | 0x0000_0100u32; // reload, no cache, no UI, no pragma cache
        let h_url = unsafe {
            InternetOpenUrlW(
                session.0,
                wurl.as_ptr(),
                if headers.is_empty() { ptr::null() } else { whdr.as_ptr() },
                if headers.is_empty() { 0 } else { (whdr.len() - 1) as u32 },
                flags,
                0,
            )
        };
        if h_url.is_null() {
            return Err(UpdateError::new("network", format!("WinINet {}", last_err())));
        }
        let handle = Handle(h_url);
        let mut status: u32 = 0;
        let mut slen: u32 = 4;
        let ok = unsafe {
            HttpQueryInfoW(handle.0, 19 | 0x2000_0000, &mut status as *mut u32 as *mut c_void, &mut slen, ptr::null_mut())
        };
        if ok == 0 {
            return Err(UpdateError::new("network", format!("HTTP info {}", last_err())));
        }
        if !(200..300).contains(&status) {
            return Err(UpdateError::new("http", format!("HTTP {}", status)));
        }
        let mut total: u32 = 0;
        let mut tlen: u32 = 4;
        let has_len = unsafe {
            HttpQueryInfoW(handle.0, 5 | 0x2000_0000, &mut total as *mut u32 as *mut c_void, &mut tlen, ptr::null_mut())
        } != 0;
        Ok(HttpStream {
            _session: session,
            handle,
            content_length: if has_len { Some(total as u64) } else { None },
        })
    }

    impl HttpStream {
        fn read_chunk(&mut self, buf: &mut [u8]) -> Result<usize, UpdateError> {
            let mut n: u32 = 0;
            let ok = unsafe {
                InternetReadFile(self.handle.0, buf.as_mut_ptr() as *mut c_void, buf.len() as u32, &mut n)
            };
            if ok == 0 {
                return Err(UpdateError::new("network", format!("WinINet {}", last_err())));
            }
            Ok(n as usize)
        }
    }

    // ---- version comparison / URL policy ----
    fn parse_version(s: &str) -> Option<Vec<u64>> {
        let core = s.trim().trim_start_matches(['v', 'V']);
        let core = core.split(['-', '+']).next().unwrap_or(core);
        let mut out = Vec::new();
        for part in core.split('.') {
            if part.is_empty() {
                return None;
            }
            out.push(part.parse::<u64>().ok()?);
        }
        if out.is_empty() { None } else { Some(out) }
    }
    fn version_newer(latest: &str, current: &str) -> bool {
        let (Some(a), Some(b)) = (parse_version(latest), parse_version(current)) else {
            return false;
        };
        let n = a.len().max(b.len());
        for i in 0..n {
            let x = a.get(i).copied().unwrap_or(0);
            let y = b.get(i).copied().unwrap_or(0);
            if x != y {
                return x > y;
            }
        }
        false
    }
    fn valid_download_url(url: &str) -> bool {
        if url.starts_with(DOWNLOAD_PREFIX) {
            return true;
        }
        if let Ok(test) = std::env::var(TEST_API_ENV) {
            if let Some(pos) = test.find("/repos/") {
                let origin = &test[..pos];
                if (origin.starts_with("http://127.0.0.1:") || origin.starts_with("http://localhost:"))
                    && url.starts_with(&format!("{}/", origin))
                {
                    return true;
                }
            }
        }
        false
    }

    fn update_root() -> PathBuf {
        let base = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        base.join("rNotepad").join("update")
    }

    fn tag_from_release_location(location: &str) -> Option<String> {
        let loc = location.trim();
        let loc = loc.split(['?', '#']).next().unwrap_or(loc).trim_end_matches('/');
        let tag = loc.strip_prefix(RELEASE_TAG_PREFIX)?;
        if tag.is_empty() || tag.contains('/') || parse_version(tag).is_none() {
            return None;
        }
        Some(tag.to_string())
    }

    // GitHub's release page redirects /releases/latest to /releases/tag/vX.Y.Z.
    // This avoids the unauthenticated API's 60/hour rate limit while still using the
    // Windows system network configuration.
    fn fetch_latest_tag() -> Result<String, UpdateError> {
        let agent = wide(&format!("rNotepad/{}", env!("CARGO_PKG_VERSION")));
        let h_session = unsafe { InternetOpenW(agent.as_ptr(), INTERNET_OPEN_TYPE_PRECONFIG, ptr::null(), ptr::null(), 0) };
        if h_session.is_null() {
            return Err(UpdateError::new("network", format!("WinINet {}", last_err())));
        }
        let session = Handle(h_session);
        let timeout: u32 = 15000;
        let recv_timeout: u32 = 30000;
        unsafe {
            InternetSetOptionW(session.0, 2, &timeout as *const u32 as *const c_void, 4);
            InternetSetOptionW(session.0, 5, &timeout as *const u32 as *const c_void, 4);
            InternetSetOptionW(session.0, 6, &recv_timeout as *const u32 as *const c_void, 4);
            InternetSetOptionW(session.0, 7, &recv_timeout as *const u32 as *const c_void, 4);
        }
        let wurl = wide(RELEASE_LATEST_URL);
        let whdr = wide("User-Agent: rNotepad\r\nAccept: text/html\r\n");
        let flags = 0x8000_0000u32 | 0x0400_0000u32 | 0x0000_0200u32; // reload, no cache, no UI
        let h_url = unsafe {
            InternetOpenUrlW(session.0, wurl.as_ptr(), whdr.as_ptr(), (whdr.len() - 1) as u32, flags, 0)
        };
        if h_url.is_null() {
            return Err(UpdateError::new("network", format!("WinINet {}", last_err())));
        }
        let handle = Handle(h_url);
        let mut status: u32 = 0;
        let mut slen: u32 = 4;
        let ok = unsafe {
            HttpQueryInfoW(handle.0, 19 | 0x2000_0000, &mut status as *mut u32 as *mut c_void, &mut slen, ptr::null_mut())
        };
        if ok == 0 {
            return Err(UpdateError::new("network", format!("HTTP info {}", last_err())));
        }
        if status == 404 {
            return Err(UpdateError::new("no_asset", "no release found"));
        }
        if !(200..400).contains(&status) {
            return Err(UpdateError::new("http", format!("HTTP {}", status)));
        }
        let mut buf = vec![0u16; 2048];
        let mut blen = (buf.len() * 2) as u32;
        // WinINet follows the 302 automatically for GET; InternetQueryOption(URL) then
        // gives the final /releases/tag/vX.Y.Z address. If redirects were not followed,
        // read the Location header instead.
        let ok = if status >= 300 {
            unsafe { HttpQueryInfoW(handle.0, 33, buf.as_mut_ptr() as *mut c_void, &mut blen, ptr::null_mut()) }
        } else {
            unsafe { InternetQueryOptionW(handle.0, 34, buf.as_mut_ptr() as *mut c_void, &mut blen) }
        };
        if ok == 0 {
            return Err(UpdateError::new("parse", format!("final URL {}", last_err())));
        }
        let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let location = String::from_utf16_lossy(&buf[..n]);
        tag_from_release_location(&location).ok_or_else(|| UpdateError::new("parse", "invalid release redirect"))
    }

    fn check_latest() -> Result<Option<UpdateInfo>, UpdateError> {
        if let Ok(test_url) = std::env::var(TEST_API_ENV) {
            if !test_url.trim().is_empty() {
                return check_latest_json(&test_url);
            }
        }
        let tag = fetch_latest_tag()?;
        let latest = tag.trim_start_matches(['v', 'V']).to_string();
        if !version_newer(&latest, env!("CARGO_PKG_VERSION")) {
            return Ok(None);
        }
        let url = format!("{}{}/rNotepad-{}-win-x64.zip", DOWNLOAD_PREFIX, tag, tag);
        if !valid_download_url(&url) {
            return Err(UpdateError::new("no_asset", "unexpected release URL"));
        }
        Ok(Some(UpdateInfo { version: latest, tag, url, size: 0 }))
    }

    fn check_latest_json(url: &str) -> Result<Option<UpdateInfo>, UpdateError> {
        let mut resp = open_http(
            url,
            "User-Agent: rNotepad\r\nAccept: application/vnd.github+json\r\nX-GitHub-Api-Version: 2022-11-28\r\n",
        )?;
        let mut body = Vec::new();
        let mut buf = [0u8; 8192];
        loop {
            let n = resp.read_chunk(&mut buf)?;
            if n == 0 {
                break;
            }
            body.extend_from_slice(&buf[..n]);
            if body.len() > 4 * 1024 * 1024 {
                return Err(UpdateError::new("parse", "response too large"));
            }
        }
        let v: Value = serde_json::from_slice(&body).map_err(|e| UpdateError::new("parse", e.to_string()))?;
        let tag = v.get("tag_name").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
        if tag.is_empty() {
            return Err(UpdateError::new("parse", "missing tag_name"));
        }
        let latest = tag.trim_start_matches(['v', 'V']).to_string();
        if parse_version(&latest).is_none() {
            return Err(UpdateError::new("parse", "invalid tag_name"));
        }
        if !version_newer(&latest, env!("CARGO_PKG_VERSION")) {
            return Ok(None);
        }
        let assets = v
            .get("assets")
            .and_then(|a| a.as_array())
            .ok_or_else(|| UpdateError::new("no_asset", "no assets"))?;
        let expected = format!("rNotepad-{}-win-x64.zip", tag);
        let asset = assets
            .iter()
            .find(|a| a.get("name").and_then(|n| n.as_str()) == Some(expected.as_str()))
            .or_else(|| {
                assets.iter().find(|a| {
                    let n = a.get("name").and_then(|n| n.as_str()).unwrap_or("");
                    n.starts_with("rNotepad-") && n.ends_with("-win-x64.zip")
                })
            })
            .ok_or_else(|| UpdateError::new("no_asset", "matching zip asset not found"))?;
        let url = asset.get("browser_download_url").and_then(|x| x.as_str()).unwrap_or("").to_string();
        if !valid_download_url(&url) {
            return Err(UpdateError::new("no_asset", "asset URL is not a rNotepad release URL"));
        }
        let size = asset.get("size").and_then(|x| x.as_u64()).unwrap_or(0);
        Ok(Some(UpdateInfo { version: latest, tag, url, size }))
    }

    pub fn check_async(proxy: EventLoopProxy<UserEvent>) {
        if BUSY.swap(true, Ordering::SeqCst) {
            emit_error(&proxy, "busy", "");
            return;
        }
        std::thread::spawn(move || {
            let res = check_latest();
            BUSY.store(false, Ordering::SeqCst);
            match res {
                Ok(Some(info)) => emit(&proxy, json!({
                    "type": "update", "state": "available",
                    "version": info.version, "tag": info.tag, "url": info.url, "size": info.size
                })),
                Ok(None) => emit(&proxy, json!({
                    "type": "update", "state": "latest", "version": env!("CARGO_PKG_VERSION")
                })),
                Err(e) => emit_error(&proxy, e.code, e.detail),
            }
        });
    }

    fn extract_zip(zip: &Path, dest: &Path) -> Result<(), UpdateError> {
        if dest.exists() {
            let _ = fs::remove_dir_all(dest);
        }
        fs::create_dir_all(dest).map_err(|e| UpdateError::new("extract", e.to_string()))?;
        let mut cmd = std::process::Command::new("powershell.exe");
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            "$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath $env:RNP_UPDATE_ZIP -DestinationPath $env:RNP_UPDATE_DIR -Force",
        ])
        .env("RNP_UPDATE_ZIP", zip)
        .env("RNP_UPDATE_DIR", dest)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .creation_flags(CREATE_NO_WINDOW);
        let status = cmd.status().map_err(|e| UpdateError::new("extract", e.to_string()))?;
        if !status.success() {
            return Err(UpdateError::new("extract", format!("Expand-Archive exit {}", status.code().unwrap_or(-1))));
        }
        Ok(())
    }

    fn download_and_stage(
        proxy: &EventLoopProxy<UserEvent>,
        url: &str,
        version: &str,
        tag: &str,
        expected_size: u64,
    ) -> Result<ReadyUpdate, UpdateError> {
        let root = update_root();
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).map_err(|e| UpdateError::new("download", e.to_string()))?;
        let zip_path = root.join("update.zip");
        let mut resp = open_http(url, "User-Agent: rNotepad\r\nAccept: */*\r\n")?;
        let total = if expected_size > 0 { expected_size } else { resp.content_length.unwrap_or(0) };
        let file = fs::File::create(&zip_path).map_err(|e| UpdateError::new("download", e.to_string()))?;
        let mut writer = BufWriter::new(file);
        let mut buf = [0u8; 65536];
        let mut received: u64 = 0;
        let mut last = Instant::now() - Duration::from_secs(1);
        emit(proxy, json!({"type": "update", "state": "downloading", "percent": 0, "received": 0, "total": total}));
        loop {
            let n = resp.read_chunk(&mut buf)?;
            if n == 0 {
                break;
            }
            writer.write_all(&buf[..n]).map_err(|e| UpdateError::new("download", e.to_string()))?;
            received += n as u64;
            if last.elapsed() >= Duration::from_millis(120) {
                last = Instant::now();
                let pct = if total > 0 { (received * 100 / total).min(99) } else { 0 };
                emit(proxy, json!({
                    "type": "update", "state": "downloading",
                    "percent": pct, "received": received, "total": total
                }));
            }
        }
        writer.flush().map_err(|e| UpdateError::new("download", e.to_string()))?;
        drop(writer);
        if expected_size > 0 && received != expected_size {
            let _ = fs::remove_file(&zip_path);
            return Err(UpdateError::new("size", format!("expected {} bytes, got {}", expected_size, received)));
        }
        emit(proxy, json!({
            "type": "update", "state": "downloading",
            "percent": 100, "received": received, "total": total
        }));
        emit(proxy, json!({"type": "update", "state": "extracting"}));
        let extract_dir = root.join("extracted");
        extract_zip(&zip_path, &extract_dir)?;
        let exe = extract_dir.join("rNotepad.exe");
        let meta = fs::metadata(&exe).map_err(|_| UpdateError::new("invalid_exe", "missing rNotepad.exe"))?;
        if meta.len() < 100_000 {
            return Err(UpdateError::new("invalid_exe", "file too small"));
        }
        let mut f = fs::File::open(&exe).map_err(|_| UpdateError::new("invalid_exe", "unreadable"))?;
        let mut hdr = [0u8; 2];
        f.read_exact(&mut hdr).map_err(|_| UpdateError::new("invalid_exe", "unreadable"))?;
        if &hdr != b"MZ" {
            return Err(UpdateError::new("invalid_exe", "not a Windows executable"));
        }
        Ok(ReadyUpdate { version: version.to_string(), tag: tag.to_string(), exe })
    }

    pub fn download_async(
        proxy: EventLoopProxy<UserEvent>,
        url: String,
        version: String,
        tag: String,
        expected_size: u64,
    ) {
        if !valid_download_url(&url) {
            emit_error(&proxy, "download", "invalid download URL");
            return;
        }
        if BUSY.swap(true, Ordering::SeqCst) {
            emit_error(&proxy, "busy", "");
            return;
        }
        std::thread::spawn(move || {
            let res = download_and_stage(&proxy, &url, &version, &tag, expected_size);
            BUSY.store(false, Ordering::SeqCst);
            match res {
                Ok(ready) => {
                    *READY.lock().unwrap() = Some(ready.clone());
                    emit(&proxy, json!({
                        "type": "update", "state": "ready",
                        "version": ready.version, "tag": ready.tag
                    }));
                }
                Err(e) => emit_error(&proxy, e.code, e.detail),
            }
        });
    }

    fn save_state_for_update(win_state: Option<String>, session: Option<String>) {
        if win_state.is_none() && session.is_none() {
            return;
        }
        let _lock = StoreLock::acquire();
        let mut map = load_store();
        if let Some(v) = win_state {
            map.insert(WIN_STATE_KEY.to_string(), Value::String(v));
        }
        if let Some(s) = session {
            map.insert(SESSION_KEY.to_string(), Value::String(s));
        }
        persist_store(&map);
    }

    fn apply_and_restart(
        ready: &ReadyUpdate,
        win_state: Option<String>,
        session: Option<String>,
    ) -> Result<(), UpdateError> {
        let current = std::env::current_exe().map_err(|e| UpdateError::new("apply", e.to_string()))?;
        let new_exe = &ready.exe;
        {
            let mut f = fs::File::open(new_exe).map_err(|e| UpdateError::new("invalid_exe", e.to_string()))?;
            let mut hdr = [0u8; 2];
            f.read_exact(&mut hdr).map_err(|e| UpdateError::new("invalid_exe", e.to_string()))?;
            if &hdr != b"MZ" {
                return Err(UpdateError::new("invalid_exe", "not a Windows executable"));
            }
        }
        let name = current
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "rNotepad.exe".to_string());
        let backup = current.with_file_name(format!("{}.old", name));
        let _ = fs::remove_file(&backup);
        fs::rename(&current, &backup).map_err(|e| UpdateError::new("apply", e.to_string()))?;
        let restore = || {
            let _ = fs::remove_file(&current);
            let _ = fs::rename(&backup, &current);
        };
        if let Err(e) = fs::copy(new_exe, &current) {
            restore();
            return Err(UpdateError::new("apply", e.to_string()));
        }
        let src_len = fs::metadata(new_exe).map(|m| m.len()).unwrap_or(0);
        let dst_len = fs::metadata(&current).map(|m| m.len()).unwrap_or(0);
        if src_len == 0 || dst_len != src_len {
            restore();
            return Err(UpdateError::new("apply", "copy verification failed"));
        }
        // The new process waits for this PID to exit, then starts its own single-instance
        // pipe and restores the saved session. Spawning it before exiting avoids a race.
        let spawned = std::process::Command::new(&current)
            .arg("--wait-for-pid")
            .arg(std::process::id().to_string())
            .spawn();
        if let Err(e) = spawned {
            restore();
            return Err(UpdateError::new("apply", e.to_string()));
        }
        save_state_for_update(win_state, session);
        *READY.lock().unwrap() = None;
        Ok(())
    }

    pub fn apply_async(
        proxy: EventLoopProxy<UserEvent>,
        win_state: Option<String>,
        session: Option<String>,
    ) {
        let ready = match READY.lock().unwrap().clone() {
            Some(r) => r,
            None => {
                emit_error(&proxy, "no_update", "");
                return;
            }
        };
        if BUSY.swap(true, Ordering::SeqCst) {
            emit_error(&proxy, "busy", "");
            return;
        }
        std::thread::spawn(move || match apply_and_restart(&ready, win_state, session) {
            Ok(()) => std::process::exit(0),
            Err(e) => {
                BUSY.store(false, Ordering::SeqCst);
                emit_error(&proxy, e.code, e.detail);
            }
        });
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn update_version_compare_works() {
            assert!(version_newer("0.2.27", "0.2.26"));
            assert!(version_newer("0.3", "0.2.99"));
            assert!(!version_newer("0.2.26", "0.2.26"));
            assert!(!version_newer("0.2.25", "0.2.26"));
            assert!(parse_version("v1.2.3-beta").is_some());
            assert!(parse_version("abc").is_none());
        }
        #[test]
        fn update_release_redirect_parses_tag() {
            assert_eq!(
                tag_from_release_location("https://github.com/CNKM/rNotepad/releases/tag/v0.2.30").as_deref(),
                Some("v0.2.30")
            );
            assert_eq!(tag_from_release_location("https://example.com/CNKM/rNotepad/releases/tag/v0.2.30"), None);
            assert_eq!(tag_from_release_location("https://github.com/CNKM/rNotepad/releases/tag/not-a-version"), None);
            assert_eq!(
                tag_from_release_location("https://github.com/CNKM/rNotepad/releases/tag/v0.2.30?foo=1").as_deref(),
                Some("v0.2.30")
            );
        }
        #[test]
        fn update_download_url_accepts_release_assets_only() {
            assert!(valid_download_url("https://github.com/CNKM/rNotepad/releases/download/v0.2.27/rNotepad-v0.2.27-win-x64.zip"));
            assert!(!valid_download_url("https://example.com/rNotepad.exe"));
            assert!(!valid_download_url("http://github.com/CNKM/rNotepad/releases/download/v0.2.27/x.zip"));
        }
    }
}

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
mod tests {
    use super::assoc;
    use super::fit_rect_to_work_area;
    use super::resize_direction_for;
    use super::should_track_normal_geometry;
    use serde_json::json;

    #[test]
    fn window_resize_directions_map_all_edges() {
        for k in ["n", "s", "e", "w", "ne", "nw", "se", "sw"] {
            assert!(resize_direction_for(k).is_some(), "missing direction {k}");
        }
        assert!(resize_direction_for("").is_none());
        assert!(resize_direction_for("center").is_none());
    }

    #[test]
    fn normal_geometry_tracking_skips_fullscreen_and_maximized() {
        assert!(should_track_normal_geometry(false, false, false, false));
        assert!(!should_track_normal_geometry(false, true, false, false));
        assert!(!should_track_normal_geometry(true, false, false, false));
        assert!(!should_track_normal_geometry(false, false, true, false));
        assert!(!should_track_normal_geometry(false, false, false, true));
    }

    #[test]
    fn rename_names_and_hex_colors_are_validated() {
        assert!(super::valid_rename_name("notes.md"));
        assert!(super::valid_rename_name("我的 笔记.txt"));
        assert!(!super::valid_rename_name(""));
        assert!(!super::valid_rename_name("."));
        assert!(!super::valid_rename_name(".."));
        assert!(!super::valid_rename_name("a/b.txt"));
        assert!(!super::valid_rename_name("a\\b.txt"));
        assert!(!super::valid_rename_name("bad:name"));
        assert!(!super::valid_rename_name("trailing."));
        assert!(!super::valid_rename_name("trailing "));
        assert_eq!(super::parse_hex_rgb("#0d0f12"), Some([13, 15, 18]));
        assert_eq!(super::parse_hex_rgb("zzzzzz"), None);
        assert_eq!(super::parse_hex_rgb("ééé"), None); // must not panic on UTF-8 slicing
    }

    #[test]
    fn saved_geometry_fits_current_work_area() {
        // 3840x2160 saved on a 4K screen no longer fits a 3840x2090 work area (taskbar).
        assert_eq!(fit_rect_to_work_area(-289, 74, 3840, 2160, 0, 0, 3840, 2090), None);
        assert_eq!(fit_rect_to_work_area(100, 100, 1750, 1225, 0, 0, 3840, 2090), Some((100, 100, 1750, 1225)));
        // Off-screen positions are pulled fully inside the work area.
        assert_eq!(fit_rect_to_work_area(-500, -300, 1750, 1225, 0, 0, 3840, 2090), Some((0, 0, 1750, 1225)));
        assert_eq!(fit_rect_to_work_area(3000, 1800, 1750, 1225, 0, 0, 3840, 2090), Some((2090, 865, 1750, 1225)));
    }

    // Keep in sync with ASSOC_EXTS in ui/app.js.
    const UI_EXTS: [&str; 28] = [
        ".txt", ".md", ".markdown", ".log", ".ini", ".cfg", ".conf", ".json", ".xml", ".yaml",
        ".yml", ".toml", ".csv", ".html", ".htm", ".css", ".js", ".ts", ".py", ".rs", ".c", ".h",
        ".cpp", ".java", ".sql", ".bat", ".cmd", ".ps1",
    ];

    #[test]
    fn every_ui_extension_maps_to_a_registered_progid() {
        let mut seen: Vec<String> = Vec::new();
        for ext in UI_EXTS {
            let cat = assoc::category(ext);
            assert!(
                assoc::PROGIDS.iter().any(|(c, _, _)| *c == cat),
                "no category for {ext} ({cat})"
            );
            let pid = assoc::progid_for(ext);
            assert_eq!(pid, format!("rNotepad.{}", &ext[1..]), "{ext}");
            assert!(!seen.contains(&pid), "duplicate progid {pid}");
            seen.push(pid);
            let key = assoc::EXT_ICONS.iter().find(|(e, _)| *e == ext).map(|(_, k)| *k);
            assert!(key.is_some(), "no icon mapping for {ext}");
            assert!(
                assoc::EXT_ICON_BYTES.iter().any(|(k, _)| Some(*k) == key),
                "no icon asset for {ext}"
            );
        }
        assert_eq!(assoc::EXT_ICONS.len(), UI_EXTS.len());
        assert_eq!(assoc::category(".md"), "md");
        assert_eq!(assoc::category(".markdown"), "md");
        for ext in [".js", ".ts", ".css", ".html", ".py", ".rs", ".cpp", ".ps1", ".bat", ".cmd"] {
            assert_eq!(assoc::category(ext), "code", "{ext}");
        }
        for ext in [".json", ".xml", ".ini", ".cfg", ".conf", ".yaml", ".yml", ".toml"] {
            assert_eq!(assoc::category(ext), "data", "{ext}");
        }
        for ext in [".txt", ".log", ".csv"] {
            assert_eq!(assoc::category(ext), "doc", "{ext}");
        }
    }

    #[test]
    fn progids_are_distinct_and_use_the_expected_prefix() {
        let mut seen = Vec::new();
        for (_, progid, desc) in assoc::PROGIDS {
            assert!(progid.starts_with("rNotepad."), "{progid}");
            assert!(!desc.is_empty());
            assert!(!seen.contains(&progid), "duplicate {progid}");
            seen.push(progid);
        }
        assert_eq!(seen.len(), 4);
    }

    #[test]
    fn context_menu_verb_labels_are_localized() {
        assert_eq!(assoc::ctx_verb_label("zh"), "用 rNotepad 打开");
        assert_eq!(assoc::ctx_verb_label("en"), "Open with rNotepad");
        assert_eq!(assoc::ctx_verb_label("ja"), "rNotepad で開く");
        // Unknown language falls back to Chinese.
        assert_eq!(assoc::ctx_verb_label("fr"), "用 rNotepad 打开");
    }

    #[test]
    fn binary_detection_and_hex_dump_follow_sublime_style() {
        assert!(super::is_binary_bytes(&[0x4d, 0x5a, 0x00, 0x01]));
        assert!(!super::is_binary_bytes(b"plain text\n"));
        assert!(!super::is_binary_bytes(&[0xFF, 0xFE, b'a', 0x00]));
        assert!(!super::is_binary_bytes(&[]));
        let bytes: Vec<u8> = (0u8..=0x24).collect();
        let (hex, shown) = super::hex_dump(&bytes, 64 * 1024);
        assert_eq!(shown, bytes.len());
        let lines: Vec<&str> = hex.split('\n').collect();
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0], "0001 0203 0405 0607 0809 0a0b 0c0d 0e0f");
        assert_eq!(lines[1], "1011 1213 1415 1617 1819 1a1b 1c1d 1e1f");
        assert_eq!(lines[2], "2021 2223 24");
        let (small, shown2) = super::hex_dump(&bytes, 8);
        assert_eq!(shown2, 8);
        assert_eq!(small, "0001 0203 0405 0607");
    }

    #[test]
    fn paged_hex_viewer_reads_and_searches_the_whole_file() {
        let bytes: Vec<u8> = (0u8..=255).collect();
        let p = std::env::temp_dir().join(format!("rnotepad_hex_test_{}.bin", std::process::id()));
        std::fs::write(&p, &bytes).unwrap();
        // 256 bytes = 16 hex lines; pages agree with the inline dump line by line.
        let first4 = super::read_hex_lines(&p, 0, 4).unwrap();
        assert_eq!(first4.len(), 4);
        assert_eq!(first4[0], "0001 0203 0405 0607 0809 0a0b 0c0d 0e0f");
        assert_eq!(first4[3], "3031 3233 3435 3637 3839 3a3b 3c3d 3e3f");
        let tail = super::read_hex_lines(&p, 14, 10).unwrap();
        assert_eq!(tail.len(), 2);
        assert_eq!(tail[1], "f0f1 f2f3 f4f5 f6f7 f8f9 fafb fcfd feff");
        assert!(super::read_hex_lines(&p, 100, 4).unwrap().is_empty());
        let (full, _) = super::hex_dump(&bytes, usize::MAX);
        let joined = (0..16)
            .flat_map(|s| super::read_hex_lines(&p, s, 1).unwrap())
            .collect::<Vec<_>>()
            .join("\n");
        assert_eq!(joined, full);
        // Literal search over the hex text, with case and whole-word handling.
        assert_eq!(super::find_hex_lines(&p, "feff", false, false).unwrap(), vec![(15, 35, 4)]);
        assert!(super::find_hex_lines(&p, "FEFF", true, false).unwrap().is_empty());
        assert_eq!(super::find_hex_lines(&p, "0001", false, true).unwrap(), vec![(0, 0, 4)]);
        assert!(super::find_hex_lines(&p, "000", false, true).unwrap().is_empty());
        // Sniffing + response: small binaries stay inline and show the full dump.
        assert_eq!(super::sniff_binary_file(&p).unwrap(), Some(256));
        let rid = json!("r1");
        let v = super::read_file_response(&p, &p.to_string_lossy(), "auto", true, &rid);
        assert_eq!(v["binary"], true);
        assert!(v.get("big").is_none());
        assert_eq!(v["content"].as_str().unwrap(), full);
        // Big binaries switch to the paged viewer and never ship their bytes inline.
        let mut big = vec![0u8; super::BINARY_INLINE_MAX_BYTES + 1];
        big[0] = 0x4d;
        let bp = std::env::temp_dir().join(format!("rnotepad_hex_big_{}.bin", std::process::id()));
        std::fs::write(&bp, &big).unwrap();
        let v2 = super::read_file_response(&bp, &bp.to_string_lossy(), "auto", true, &rid);
        assert_eq!(v2["big"], true);
        assert_eq!(v2["content"], "");
        assert_eq!(v2["size"].as_u64(), Some(big.len() as u64));
        assert_eq!(
            v2["lines"].as_u64(),
            Some((big.len() as u64).div_ceil(super::HEX_LINE_BYTES as u64))
        );
        let last = super::read_hex_lines(&bp, (v2["lines"].as_u64().unwrap() - 1) as usize, 4).unwrap();
        assert_eq!(last.len(), 1);
        // An explicit encoding pick skips the binary sniff entirely.
        let v3 = super::read_file_response(&bp, &bp.to_string_lossy(), "auto", false, &rid);
        assert!(v3.get("binary").is_none());
        let _ = std::fs::remove_file(&p);
        let _ = std::fs::remove_file(&bp);
    }

    #[test]
    fn hex_text_parses_and_patches_binary_files() {
        // Whitespace is ignored, upper and lower case digits are accepted.
        assert_eq!(
            super::parse_hex_text("4d5a 9000\n0102\t03\r\n\n  FE ").unwrap(),
            vec![0x4d, 0x5a, 0x90, 0x00, 0x01, 0x02, 0x03, 0xfe]
        );
        assert_eq!(super::parse_hex_text("").unwrap(), Vec::<u8>::new());
        assert_eq!(super::parse_hex_text("4d5").unwrap_err(), "hex_odd:1");
        assert_eq!(super::parse_hex_text("4d5a\nzz").unwrap_err(), "hex_badchar:2");

        let p = std::env::temp_dir().join(format!("rnotepad_hex_edit_{}.bin", std::process::id()));
        let orig: Vec<u8> = (0u8..=39).collect();
        std::fs::write(&p, &orig).unwrap();
        // Inline save: full hex text round-trips to the same bytes, edits change them.
        let (hex, _) = super::hex_dump(&orig, usize::MAX);
        assert_eq!(super::parse_hex_text(&hex).unwrap(), orig);
        super::write_hex_text(&p, "4d5a 0001 0203 0405 0607 0809 0a0b 0c0d\n0e").unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), vec![0x4d, 0x5a, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e]);
        // Paged patches: 40 bytes = 2 full lines + a 8-byte tail line.
        std::fs::write(&p, &orig).unwrap();
        let patches = vec![
            (0usize, "ffff ffff ffff ffff ffff ffff ffff ffff".to_string()),
            (2usize, "0102 0304 0506 0708".to_string()),
        ];
        super::patch_hex_file(&p, None, &patches).unwrap();
        let after = std::fs::read(&p).unwrap();
        assert_eq!(after.len(), orig.len());
        assert_eq!(&after[0..16], &[0xffu8; 16]);
        assert_eq!(&after[16..32], &orig[16..32]);
        assert_eq!(&after[32..40], &[1u8, 2, 3, 4, 5, 6, 7, 8]);
        // Save As copies the source and applies patches to the copy only.
        let p2 = std::env::temp_dir().join(format!("rnotepad_hex_edit2_{}.bin", std::process::id()));
        let _ = std::fs::remove_file(&p2);
        super::patch_hex_file(&p, Some(&p2), &[(1usize, "00".repeat(16))]).unwrap();
        assert_eq!(std::fs::read(&p2).unwrap()[16..32], [0u8; 16]);
        assert_eq!(std::fs::read(&p).unwrap()[16..32], orig[16..32]);
        // Bad patches are rejected before anything is written.
        assert!(super::patch_hex_file(&p, None, &[(2usize, "0102".to_string())]).is_err());
        assert!(super::patch_hex_file(&p, None, &[(3usize, "00".to_string())]).is_err());
        assert!(super::patch_hex_file(&p, None, &[(0usize, "00".to_string())]).is_err());
        assert_eq!(std::fs::read(&p).unwrap(), after);
        let _ = std::fs::remove_file(&p);
        let _ = std::fs::remove_file(&p2);
    }

    #[test]
    fn paged_text_viewer_indexes_wraps_and_searches() {
        // UTF-16LE with BOM: one 1800-char line (unique 4-digit tokens, wraps at
        // TEXT_ROW_CHARS into 9 full rows) plus two short lines and a trailing CRLF.
        let mut bytes: Vec<u8> = vec![0xFF, 0xFE];
        let mut long = String::new();
        for i in 0..450 {
            long.push_str(&format!("{:04}", i));
        }
        assert_eq!(long.len(), 1800);
        let content = format!("{long}\r\nhello world\r\nsecond line\r\n");
        for u in content.encode_utf16() {
            bytes.extend_from_slice(&u.to_le_bytes());
        }
        let p = std::env::temp_dir().join(format!("rnotepad_bigtext_{}.txt", std::process::id()));
        std::fs::write(&p, &bytes).unwrap();
        let (label, bom) = super::resolve_text_encoding(&p, "auto").unwrap();
        assert_eq!(label, "utf-16le");
        assert_eq!(bom, 2);
        let idx = super::build_text_index(&p, &p.to_string_lossy(), &label).unwrap();
        assert_eq!(idx.row_starts.len(), 12);
        assert_eq!(idx.lines, 4);
        assert_eq!(&idx.row_lines[..], &[1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 3, 4]);
        assert_eq!(&idx.row_cols[..], &[1, 201, 401, 601, 801, 1001, 1201, 1401, 1601, 1, 1, 1]);
        assert_eq!(super::row_for_line(&idx, 1), Some(0));
        assert_eq!(super::row_for_line(&idx, 2), Some(9));
        assert_eq!(super::row_for_line(&idx, 4), Some(11));
        assert_eq!(super::row_for_line(&idx, 0), None);
        assert_eq!(super::row_for_line(&idx, 5), None);
        let rows = super::read_text_rows(&p, &idx, 0, 20).unwrap();
        assert_eq!(rows.len(), 12);
        assert_eq!(rows[0].0.chars().count(), 200);
        assert_eq!(rows[0].0, long[0..200]);
        assert_eq!(rows[8].0, long[1600..1800]);
        assert_eq!(rows[9].0, "hello world");
        assert_eq!(rows[10].0, "second line");
        assert_eq!(rows[11].0, "");
        // A query starting near the end of a wrapped row is found at its real column.
        let tail = &rows[0].0[195..200];
        assert_eq!(super::find_text_rows(&p, &idx, tail, true, false).unwrap(), vec![(0, 195, 5)]);
        let matches2 = super::find_text_rows(&p, &idx, "HELLO", false, false).unwrap();
        assert_eq!(matches2, vec![(9, 0, 5)]);
        assert!(super::find_text_rows(&p, &idx, "HELLO", true, false).unwrap().is_empty());
        assert_eq!(super::find_text_rows(&p, &idx, "world", false, true).unwrap(), vec![(9, 6, 5)]);
        assert!(super::find_text_rows(&p, &idx, "ello", false, true).unwrap().is_empty());
        // Match spanning the wrap boundary between row 1 and row 2.
        let span = format!("{}{}", &rows[1].0[198..200], &rows[2].0[0..3]);
        let m3 = super::find_text_rows(&p, &idx, &span, true, false).unwrap();
        assert_eq!(m3, vec![(1, 198, 5)]);
        let _ = std::fs::remove_file(&p);

        // UTF-8 multi-line file: rows follow lines, CRLF counts once.
        let q = std::env::temp_dir().join(format!("rnotepad_bigtext8_{}.txt", std::process::id()));
        let text8 = "alpha\r\nbeta\r\ngamma\r\n";
        std::fs::write(&q, text8).unwrap();
        let (label8, bom8) = super::resolve_text_encoding(&q, "auto").unwrap();
        assert_eq!((label8.as_str(), bom8), ("utf-8", 0));
        let idx8 = super::build_text_index(&q, &q.to_string_lossy(), &label8).unwrap();
        let rows8 = super::read_text_rows(&q, &idx8, 0, 10).unwrap();
        let texts8: Vec<&str> = rows8.iter().map(|(t, _, _)| t.as_str()).collect();
        assert_eq!(texts8, vec!["alpha", "beta", "gamma", ""]);
        assert_eq!(super::find_text_rows(&q, &idx8, "beta", true, false).unwrap(), vec![(1, 0, 4)]);
        let _ = std::fs::remove_file(&q);
    }

    #[test]
    fn paged_text_find_handles_cjk_and_chunk_boundaries() {
        // UTF-8 CJK: 70 repeats of "中文字符" (280 chars, wraps into rows of 200 + 80)
        // followed by a mixed line and a trailing newline.
        let q = std::env::temp_dir().join(format!("rnotepad_bigtext_cjk_{}.txt", std::process::id()));
        let mut first = String::new();
        for _ in 0..70 {
            first.push_str("中文字符");
        }
        let content = format!("{first}\n第二行 abc 中文混合\n");
        std::fs::write(&q, content.as_bytes()).unwrap();
        let (label, _) = super::resolve_text_encoding(&q, "auto").unwrap();
        assert_eq!(label, "utf-8");
        let idx = super::build_text_index(&q, &q.to_string_lossy(), &label).unwrap();
        assert_eq!(idx.row_starts.len(), 4);
        assert_eq!(&idx.row_lines[..], &[1, 1, 2, 3]);
        assert_eq!(&idx.row_cols[..], &[1, 201, 1, 1]);
        let rows = super::read_text_rows(&q, &idx, 0, 10).unwrap();
        assert_eq!(rows[0].0.chars().count(), 200);
        assert_eq!(rows[1].0.chars().count(), 80);
        assert_eq!(rows[2].0, "第二行 abc 中文混合");
        assert_eq!(rows[3].0, "");
        let m = super::find_text_rows(&q, &idx, "中文字符", true, false).unwrap();
        assert_eq!(m.len(), 70);
        assert_eq!(m[0], (0, 0, 4));
        assert_eq!(m[49], (0, 196, 4));
        assert_eq!(m[50], (1, 0, 4));
        assert_eq!(m[69], (1, 76, 4));
        // A multi-byte query that occurs nowhere must return cleanly (the scan advances
        // by whole characters; advancing by one byte used to panic on a char boundary).
        assert!(super::find_text_rows(&q, &idx, "不存在", false, false).unwrap().is_empty());
        assert!(super::find_text_rows(&q, &idx, "中文字符X", false, false).unwrap().is_empty());
        assert_eq!(super::find_text_rows(&q, &idx, "中文混合", true, false).unwrap(), vec![(2, 8, 4)]);
        let m2 = super::find_text_rows(&q, &idx, "中文", true, false).unwrap();
        assert_eq!(m2.len(), 71);
        assert_eq!(m2[70], (2, 8, 2));
        // Multi-byte query spanning the wrap boundary (row 0 ends with 符, row 1 starts 中):
        // "符中" occurs between repeats at chars 3 + 4k, including char 199 = end of row 0.
        let m3 = super::find_text_rows(&q, &idx, "符中", true, false).unwrap();
        assert_eq!(m3.len(), 69);
        assert_eq!(m3[0], (0, 3, 2));
        assert_eq!(m3[49], (0, 199, 2));
        assert_eq!(m3[68], (1, 75, 2));
        let _ = std::fs::remove_file(&q);

        // ASCII fast path across the 2 MiB read-chunk boundary: a 5 MiB single line with
        // unique markers at the start and straddling the chunk edge.
        let r = std::env::temp_dir().join(format!("rnotepad_bigtext_chunk_{}.txt", std::process::id()));
        let mut big = vec![b'a'; 5 * 1024 * 1024];
        big[0..4].copy_from_slice(b"HEAD");
        let edge = 2 * 1024 * 1024 - 3;
        big[edge..edge + 8].copy_from_slice(b"BOUNDARY");
        std::fs::write(&r, &big).unwrap();
        let (labelb, _) = super::resolve_text_encoding(&r, "auto").unwrap();
        let idxb = super::build_text_index(&r, &r.to_string_lossy(), &labelb).unwrap();
        assert_eq!(idxb.row_starts.len(), (5 * 1024 * 1024 + 199) / 200);
        assert_eq!(super::find_text_rows(&r, &idxb, "HEAD", true, false).unwrap(), vec![(0, 0, 4)]);
        let mb = super::find_text_rows(&r, &idxb, "boundary", false, false).unwrap();
        assert_eq!(mb, vec![(edge / 200, edge % 200, 8)]);
        assert!(super::find_text_rows(&r, &idxb, "NOWHERE", false, false).unwrap().is_empty());
        let _ = std::fs::remove_file(&r);

        // Whole-word search must see the character after a match even when the match ends
        // exactly at a read-chunk boundary or at the end of a wrapped row.
        let w = std::env::temp_dir().join(format!("rnotepad_bigtext_whole_{}.txt", std::process::id()));
        let chunk = 2 * 1024 * 1024 + 6; // first read buffer size for a 5-byte query
        let mut bigw = vec![b' '; 5 * 1024 * 1024];
        bigw[100..105].copy_from_slice(b"TOKEN");
        bigw[chunk - 5..chunk].copy_from_slice(b"TOKEN");
        bigw[chunk] = b'x';
        std::fs::write(&w, &bigw).unwrap();
        let (lw, _) = super::resolve_text_encoding(&w, "auto").unwrap();
        let idxw = super::build_text_index(&w, &w.to_string_lossy(), &lw).unwrap();
        assert_eq!(super::find_text_rows(&w, &idxw, "TOKEN", true, true).unwrap(), vec![(0, 100, 5)]);
        assert_eq!(super::find_text_rows(&w, &idxw, "TOKEN", true, false).unwrap().len(), 2);
        let _ = std::fs::remove_file(&w);

        let u = std::env::temp_dir().join(format!("rnotepad_bigtext_whole16_{}.txt", std::process::id()));
        let cap_units = 2 * 1024 * 1024 + 6;
        let mut units = vec![b' ' as u16; 3 * 1024 * 1024];
        for k in 0..5 { units[100 + k] = b"TOKEN"[k] as u16; }
        for k in 0..5 { units[cap_units - 5 + k] = b"TOKEN"[k] as u16; }
        units[cap_units] = b'x' as u16;
        let mut bytes16 = vec![0xFF, 0xFE];
        for v in &units { bytes16.extend_from_slice(&v.to_le_bytes()); }
        std::fs::write(&u, &bytes16).unwrap();
        let idxu = super::build_text_index(&u, &u.to_string_lossy(), "utf-16le").unwrap();
        assert_eq!(super::find_text_utf16_ascii(&u, &idxu, "TOKEN", true, true).unwrap(), vec![(0, 100, 5)]);
        let _ = std::fs::remove_file(&u);

        let ww = std::env::temp_dir().join(format!("rnotepad_bigtext_wrapword_{}.txt", std::process::id()));
        let mut line = vec![b' '; 300];
        line[50..56].copy_from_slice(b"needle");
        line[194..200].copy_from_slice(b"needle");
        line[200] = b'x';
        std::fs::write(&ww, &line).unwrap();
        let (lww, _) = super::resolve_text_encoding(&ww, "auto").unwrap();
        let idxww = super::build_text_index(&ww, &ww.to_string_lossy(), &lww).unwrap();
        assert_eq!(super::find_text_rows(&ww, &idxww, "needle", true, true).unwrap(), vec![(0, 50, 6)]);
        let _ = std::fs::remove_file(&ww);
    }

    #[test]
    fn save_dialog_filters_follow_the_file_extension() {
        // Untitled document: one line per file type, "All files" selected, no default
        // extension (so the name stays "无标题" without any suffix).
        let (f, selected, ext) = super::save_filters("无标题", "文本文件", "所有文件");
        assert_eq!(f.len(), super::SAVE_EXTS.len() + 1);
        assert_eq!(f[0].0, "文本文件 (*.txt)");
        assert_eq!(f[1].0, "Markdown (*.md)");
        assert_eq!(f.last().unwrap().0, "所有文件 (*.*)");
        assert_eq!(f.last().unwrap().1, vec!["*".to_string()]);
        assert_eq!(selected as usize, f.len());
        assert!(ext.is_none());
        assert!(f.iter().all(|(_, exts)| exts.len() == 1), "one extension per line");
        // Save As on an existing file selects its own type and keeps its extension.
        let (f, selected, ext) = super::save_filters("demo.js", "Text files", "All files");
        assert_eq!(f[0].0, "JavaScript (*.js)");
        assert_eq!(f[0].1, vec!["js".to_string()]);
        assert_eq!(selected, 1);
        assert_eq!(ext.as_deref(), Some("js"));
        assert_eq!(f.iter().filter(|(_, e)| e[0] == "js").count(), 1);
        // Unknown extension keeps itself instead of being turned into .md/.txt.
        let (f, selected, ext) = super::save_filters("data.xyz", "文本文件", "所有文件");
        assert_eq!(f[0].0, "XYZ (*.xyz)");
        assert_eq!(f[0].1, vec!["xyz".to_string()]);
        assert_eq!(selected, 1);
        assert_eq!(ext.as_deref(), Some("xyz"));
        // Name without extension behaves like an untitled document.
        let (f, selected, ext) = super::save_filters("Makefile", "文本文件", "所有文件");
        assert_eq!(selected as usize, super::SAVE_EXTS.len() + 1);
        assert!(ext.is_none());
        // Saving "无标题" appends the selected type's extension, except for "All files".
        let p = std::path::PathBuf::from;
        assert_eq!(super::with_type_extension(p("无标题"), &f, selected), p("无标题"));
        assert_eq!(super::with_type_extension(p("无标题"), &f, 1), p("无标题.txt"));
        assert_eq!(super::with_type_extension(p("无标题.txt"), &f, 1), p("无标题.txt"));
        let (f, selected, _) = super::save_filters("demo.js", "文本文件", "所有文件");
        assert_eq!(super::with_type_extension(p("demo.js"), &f, selected), p("demo.js"));
        // Changing the file type in the dialog swaps the extension in the name box.
        assert_eq!(super::swap_extension("无标题", "md"), "无标题.md");
        assert_eq!(super::swap_extension("无标题.txt", "md"), "无标题.md");
        assert_eq!(super::swap_extension("demo.js", "txt"), "demo.txt");
        assert_eq!(super::swap_extension("v1.2 notes", "txt"), "v1.2 notes.txt");
        assert_eq!(super::swap_extension("", "txt"), "");
    }

    #[test]
    fn find_semantics_non_overlap_case_fold_and_wrap_boundaries() {
        let tag = std::process::id();
        // ASCII fast path: "aa" in "aaaa" is two non-overlapping matches, not three.
        let f1 = std::env::temp_dir().join(format!("rnotepad_find_overlap_{}.txt", tag));
        std::fs::write(&f1, b"aaaa").unwrap();
        let idx1 = super::build_text_index(&f1, &f1.to_string_lossy(), "utf-8").unwrap();
        assert_eq!(
            super::find_text_rows(&f1, &idx1, "aa", true, false).unwrap(),
            vec![(0, 0, 2), (0, 2, 2)]
        );
        assert!(super::find_text_rows(&f1, &idx1, "aa", true, true).unwrap().is_empty());
        let _ = std::fs::remove_file(&f1);

        // UTF-16LE fast path has the same non-overlap rule.
        let f2 = std::env::temp_dir().join(format!("rnotepad_find_overlap16_{}.txt", tag));
        let mut u16bytes = vec![0xFF, 0xFE];
        for ch in "aaaa".encode_utf16() {
            u16bytes.extend_from_slice(&ch.to_le_bytes());
        }
        std::fs::write(&f2, &u16bytes).unwrap();
        let idx2 = super::build_text_index(&f2, &f2.to_string_lossy(), "utf-16le").unwrap();
        assert_eq!(
            super::find_text_rows(&f2, &idx2, "aa", true, false).unwrap(),
            vec![(0, 0, 2), (0, 2, 2)]
        );
        let _ = std::fs::remove_file(&f2);

        // Hex dump find is non-overlapping too.
        let f3 = std::env::temp_dir().join(format!("rnotepad_find_hex_{}.bin", tag));
        std::fs::write(&f3, [0xAAu8, 0xAA, 0xBB]).unwrap();
        assert_eq!(
            super::find_hex_lines(&f3, "aa", false, false).unwrap(),
            vec![(0, 0, 2), (0, 2, 2)]
        );
        let _ = std::fs::remove_file(&f3);

        // Slow path: one-codepoint case fold matches Σ/σ/ς but not overlapping matches.
        let f4 = std::env::temp_dir().join(format!("rnotepad_find_greek_{}.txt", tag));
        std::fs::write(&f4, "Σίσυφος".as_bytes()).unwrap();
        let idx4 = super::build_text_index(&f4, &f4.to_string_lossy(), "utf-8").unwrap();
        assert_eq!(
            super::find_text_rows(&f4, &idx4, "σ", false, false).unwrap(),
            vec![(0, 0, 1), (0, 2, 1), (0, 6, 1)]
        );
        assert_eq!(super::find_text_rows(&f4, &idx4, "σ", true, false).unwrap(), vec![(0, 2, 1)]);
        let _ = std::fs::remove_file(&f4);

        // Slow path across wrapped rows: 400 identical chars make 200 non-overlapping
        // "中中" matches, with none starting on the last char of row 0.
        let f5 = std::env::temp_dir().join(format!("rnotepad_find_wrap_{}.txt", tag));
        std::fs::write(&f5, "中".repeat(400).as_bytes()).unwrap();
        let idx5 = super::build_text_index(&f5, &f5.to_string_lossy(), "utf-8").unwrap();
        let m5 = super::find_text_rows(&f5, &idx5, "中中", true, false).unwrap();
        assert_eq!(m5.len(), 200);
        assert_eq!(m5[0], (0, 0, 2));
        assert_eq!(m5[99], (0, 198, 2));
        assert_eq!(m5[100], (1, 0, 2));
        assert_eq!(m5[199], (1, 198, 2));
        let _ = std::fs::remove_file(&f5);

        // Whole-word check for a match starting at the last char of a wrapped row must
        // see the character before the carry in the previous row.
        let f6 = std::env::temp_dir().join(format!("rnotepad_find_wrapword_{}.txt", tag));
        let mut line = "a".repeat(199);
        line.push_str("中文");
        line.push_str(&" ".repeat(300));
        std::fs::write(&f6, line.as_bytes()).unwrap();
        let idx6 = super::build_text_index(&f6, &f6.to_string_lossy(), "utf-8").unwrap();
        assert!(super::find_text_rows(&f6, &idx6, "中文", true, true).unwrap().is_empty());
        assert_eq!(super::find_text_rows(&f6, &idx6, "中文", true, false).unwrap(), vec![(0, 199, 2)]);
        let _ = std::fs::remove_file(&f6);
    }

    #[test]
    fn preview_transcode_handles_legacy_charsets_and_draft_ids() {
        let (gbk, _, _) = encoding_rs::GBK.encode("<meta charset=\"gbk\"><p>中文</p>");
        let out = super::preview_transcode(gbk.into_owned(), "html");
        let text = String::from_utf8(out).unwrap();
        assert!(text.contains("中文"));
        assert!(text.contains("charset=\"gbk\""));
        let (gbk_css, _, _) = encoding_rs::GBK.encode("@charset \"gbk\"; body { content: \"中文\"; }");
        let out_css = super::preview_transcode(gbk_css.into_owned(), "css");
        assert!(String::from_utf8(out_css).unwrap().contains("中文"));
        let mut u16 = vec![0xFF, 0xFE];
        for ch in "中文".encode_utf16() {
            u16.extend_from_slice(&ch.to_le_bytes());
        }
        assert_eq!(super::preview_transcode(u16, "html"), "中文".as_bytes());
        let mut bom = vec![0xEF, 0xBB, 0xBF];
        bom.extend_from_slice("ok".as_bytes());
        assert_eq!(super::preview_transcode(bom, "txt"), b"ok".to_vec());
        assert!(super::valid_draft_id("dabc123"));
        assert!(super::valid_draft_id("d-1_2"));
        assert!(!super::valid_draft_id(""));
        assert!(!super::valid_draft_id("../evil"));
        assert!(!super::valid_draft_id("a/b"));
        assert!(!super::valid_draft_id("a\\b"));
        assert!(!super::valid_draft_id(&"x".repeat(81)));
    }
}