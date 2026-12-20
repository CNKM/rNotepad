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
