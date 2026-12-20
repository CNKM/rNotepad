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
