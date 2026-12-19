//! Embeds the application icon into the executable without requiring rc.exe:
//! the ICO is converted into a COFF .res file and handed to the linker.

use std::env;
use std::fs;
use std::path::PathBuf;

fn pad4(data: &mut Vec<u8>) {
    while data.len() % 4 != 0 {
        data.push(0);
    }
}

fn push_res(data: &mut Vec<u8>, type_id: u32, name_id: u32, lang: u16, payload: &[u8]) {
    let mut header = Vec::with_capacity(32);
    header.extend_from_slice(&(payload.len() as u32).to_le_bytes()); // DataSize
    header.extend_from_slice(&32u32.to_le_bytes()); // HeaderSize (numeric type/name, no strings)
    // Numeric IDs in .res headers are encoded as 0xFFFF followed by the 16-bit ID
    // (a plain value would be read as an offset to a string name).
    header.extend_from_slice(&(((type_id & 0xFFFF) << 16) | 0xFFFF).to_le_bytes());
    header.extend_from_slice(&(((name_id & 0xFFFF) << 16) | 0xFFFF).to_le_bytes());
    header.extend_from_slice(&0u32.to_le_bytes()); // DataVersion
    header.extend_from_slice(&0x0030u16.to_le_bytes()); // MemoryFlags (moveable | preload)
    header.extend_from_slice(&lang.to_le_bytes());
    header.extend_from_slice(&0u32.to_le_bytes()); // Version
    header.extend_from_slice(&0u32.to_le_bytes()); // Characteristics
    data.extend_from_slice(&header);
    data.extend_from_slice(payload);
    pad4(data);
}

fn utf16z(s: &str) -> Vec<u8> {
    let mut v: Vec<u8> = s.encode_utf16().flat_map(|c| c.to_le_bytes()).collect();
    v.extend_from_slice(&[0, 0]);
    v
}

/// One VS_VERSIONINFO node: 6-byte header + UTF-16 key + value + children,
/// every section DWORD-aligned and the total length stored in the header.
fn ver_node(key: &str, value: &[u8], value_len: u16, wtype: u16, children: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&[0, 0]); // wLength placeholder
    out.extend_from_slice(&value_len.to_le_bytes());
    out.extend_from_slice(&wtype.to_le_bytes());
    out.extend_from_slice(&utf16z(key));
    while out.len() % 4 != 0 {
        out.push(0);
    }
    out.extend_from_slice(value);
    if !value.is_empty() {
        while out.len() % 4 != 0 {
            out.push(0);
        }
    }
    out.extend_from_slice(children);
    while out.len() % 4 != 0 {
        out.push(0);
    }
    let len = out.len() as u16;
    out[0..2].copy_from_slice(&len.to_le_bytes());
    out
}

fn version_info(ver: &str) -> Vec<u8> {
    let parts: Vec<u16> = ver.split('.').filter_map(|s| s.parse::<u16>().ok()).collect();
    let major = parts.first().copied().unwrap_or(0) as u32;
    let minor = parts.get(1).copied().unwrap_or(0) as u32;
    let patch = parts.get(2).copied().unwrap_or(0) as u32;
    let ms = (major << 16) | minor;
    let ls = patch << 16;
    let mut fixed = Vec::with_capacity(52);
    fixed.extend_from_slice(&0xFEEF04BDu32.to_le_bytes()); // signature
    fixed.extend_from_slice(&0x00010000u32.to_le_bytes()); // struct version
    fixed.extend_from_slice(&ms.to_le_bytes()); // file version MS
    fixed.extend_from_slice(&ls.to_le_bytes()); // file version LS
    fixed.extend_from_slice(&ms.to_le_bytes()); // product version MS
    fixed.extend_from_slice(&ls.to_le_bytes()); // product version LS
    fixed.extend_from_slice(&0x3Fu32.to_le_bytes()); // flags mask
    fixed.extend_from_slice(&0u32.to_le_bytes()); // flags
    fixed.extend_from_slice(&0x40004u32.to_le_bytes()); // VOS_NT_WINDOWS32
    fixed.extend_from_slice(&1u32.to_le_bytes()); // VFT_APP
    fixed.extend_from_slice(&0u32.to_le_bytes()); // subtype
    fixed.extend_from_slice(&0u32.to_le_bytes()); // date MS
    fixed.extend_from_slice(&0u32.to_le_bytes()); // date LS

    let strings = [
        ("FileDescription", "rNotepad"),
        ("ProductName", "rNotepad"),
        ("FileVersion", ver),
        ("ProductVersion", ver),
        ("InternalName", "rNotepad"),
        ("OriginalFilename", "rNotepad.exe"),
        ("LegalCopyright", "Copyright (c) 2026 PeerLessSoul"),
    ];
    let mut table_children = Vec::new();
    for (k, v) in strings {
        let val = utf16z(v);
        let vlen = (v.encode_utf16().count() + 1) as u16;
        table_children.extend_from_slice(&ver_node(k, &val, vlen, 1, &[]));
    }
    let table = ver_node("040904b0", &[], 0, 1, &table_children);
    let sfi = ver_node("StringFileInfo", &[], 0, 1, &table);
    let translation = ver_node("Translation", &[0x09, 0x04, 0xB0, 0x04], 4, 0, &[]);
    let vfi = ver_node("VarFileInfo", &[], 0, 1, &translation);
    let mut children = Vec::new();
    children.extend_from_slice(&sfi);
    children.extend_from_slice(&vfi);
    ver_node("VS_VERSION_INFO", &fixed, 52, 0, &children)
}

fn main() {
    println!("cargo:rerun-if-changed=assets/rnotepad.ico");
    let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap());
    let ico_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("assets").join("rnotepad.ico");
    let ico = match fs::read(&ico_path) {
        Ok(b) => b,
        Err(_) => return,
    };
    if ico.len() < 6 {
        return;
    }
    let count = u16::from_le_bytes([ico[4], ico[5]]) as usize;
    let mut images: Vec<(u8, u8, u16, u16, Vec<u8>)> = Vec::new();
    for i in 0..count {
        let off = 6 + i * 16;
        if off + 16 > ico.len() {
            break;
        }
        let w = ico[off];
        let h = ico[off + 1];
        let bpp = u16::from_le_bytes([ico[off + 6], ico[off + 7]]);
        let size = u32::from_le_bytes([ico[off + 8], ico[off + 9], ico[off + 10], ico[off + 11]]) as usize;
        let doff = u32::from_le_bytes([ico[off + 12], ico[off + 13], ico[off + 14], ico[off + 15]]) as usize;
        if doff + size > ico.len() {
            continue;
        }
        images.push((w, h, bpp, 1, ico[doff..doff + size].to_vec()));
    }
    if images.is_empty() {
        return;
    }
    // RT_ICON = 3, RT_GROUP_ICON = 14, language en-US
    let mut res = vec![0u8; 32]; // empty top-level RESOURCEHEADER
    res[4..8].copy_from_slice(&32u32.to_le_bytes()); // HeaderSize of the empty header
    let mut group = Vec::new();
    group.extend_from_slice(&0u16.to_le_bytes()); // reserved
    group.extend_from_slice(&1u16.to_le_bytes()); // type = icon
    group.extend_from_slice(&(images.len() as u16).to_le_bytes());
    for (idx, (w, h, bpp, planes, data)) in images.iter().enumerate() {
        let id = (idx + 1) as u32;
        push_res(&mut res, 3, id, 0x0409, data);
        group.push(*w);
        group.push(*h);
        group.push(0); // color count
        group.push(0); // reserved
        group.extend_from_slice(&planes.to_le_bytes());
        group.extend_from_slice(&bpp.to_le_bytes());
        group.extend_from_slice(&(data.len() as u32).to_le_bytes());
        group.extend_from_slice(&(id as u16).to_le_bytes());
    }
    push_res(&mut res, 14, 1, 0x0409, &group);
    // RT_VERSION = 16: lets Explorer show FileVersion / ProductVersion.
    let version = env::var("CARGO_PKG_VERSION").unwrap_or_else(|_| "0.0.0".into());
    push_res(&mut res, 16, 1, 0x0409, &version_info(&version));
    let res_path = out_dir.join("rnotepad_icon.res");
    fs::write(&res_path, &res).expect("write res");
    println!("cargo:rustc-link-arg={}", res_path.display());
}
