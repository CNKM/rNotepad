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

// Keep in sync with ASSOC_EXTS in ui/app/70-dialogs-settings.js.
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

#[test]
fn build_html_fills_every_template_slot_once() {
    let page = super::build_html("{\"k\":\"<tag>\"}");
    for marker in [
        "/*__STYLE__*/",
        "/*__MARKDOWN_JS__*/",
        "/*__I18N__*/",
        "/*__HIGHLIGHT_JS__*/",
        "/*__STORE__*/",
        "/*__VERSION__*/",
        "/*__APP_JS__*/",
    ] {
        assert!(!page.contains(marker), "placeholder left unreplaced: {marker}");
    }
    assert!(page.contains("{\"k\":\"\\u003c"));
    assert!(page.contains(&format!("\"{}\"", env!("CARGO_PKG_VERSION"))));
    assert!(page.contains("rNotepad frontend app logic"));
    assert!(page.contains("function updateStatusBar()"));
    assert!(page.contains("\n})();\n"));
}

#[test]
fn text_decode_and_encode_normalize_line_endings() {
    let raw = [0xEF, 0xBB, 0xBF, b'a', b'\r', b'\n', b'b', b'\r', b'c', b'\n'];
    let (text, enc, eol) = super::decode_bytes(&raw, "auto");
    assert_eq!((text.as_str(), enc.as_str(), eol.as_str()), ("a\nb\nc\n", "utf-8-bom", "crlf"));

    let mut u16le = vec![0xFF, 0xFE];
    for u in "\u{feff}x\r\ny".encode_utf16() {
        u16le.extend_from_slice(&u.to_le_bytes());
    }
    let (text, enc, eol) = super::decode_bytes(&u16le, "auto");
    assert_eq!((text.as_str(), enc.as_str(), eol.as_str()), ("x\ny", "utf-16le", "crlf"));

    let (text, enc, eol) = super::decode_bytes(b"one\ntwo\n", "auto");
    assert_eq!((text.as_str(), enc.as_str(), eol.as_str()), ("one\ntwo\n", "utf-8", "lf"));

    assert_eq!(super::encode_text("a\r\nb\rc\n", "utf-8", "crlf"), b"a\r\nb\r\nc\r\n");
    assert_eq!(super::encode_text("a\r\nb\rc\n", "utf-8", "lf"), b"a\nb\nc\n");
    assert_eq!(super::encode_text("a\nb", "utf-8", "cr"), b"a\rb");
    let mut bom = vec![0xEF, 0xBB, 0xBF];
    bom.extend_from_slice(b"x\r\ny");
    assert_eq!(super::encode_text("x\ny", "utf-8-bom", "crlf"), bom);
    let mut le = vec![0xFF, 0xFE];
    for u in "x\ny".encode_utf16() {
        le.extend_from_slice(&u.to_le_bytes());
    }
    assert_eq!(super::encode_text("x\r\ny", "utf-16le", "lf"), le);
}
