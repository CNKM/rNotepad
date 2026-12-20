use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::{Arc, Mutex};

use super::{decode_utf16, label_for, mtime_ms, preview_sniff_charset};

// ================= paged text viewer (big text files) =================
/// Text files bigger than this are opened in the paged text viewer (read-only): the file
/// is indexed once into visual rows (byte offsets) and only the rows in view are decoded
/// on demand, so a 200 MB single-line file opens instantly and never touches the DOM as
/// one huge string.
pub const TEXT_BIG_MAX_BYTES: u64 = 16 * 1024 * 1024;
/// Characters per visual row; longer lines wrap at this width.
const TEXT_ROW_CHARS: usize = 200;
/// Upper bound for one `readTextRows` page request.
const TEXT_CHUNK_MAX_ROWS: usize = 1024;
/// Upper bound for one `findText` result set.
pub const TEXT_FIND_MAX_MATCHES: usize = 50000;
/// Upper bound for a single local HTML-preview asset loaded into memory.
pub const PREVIEW_FILE_MAX_BYTES: u64 = 128 * 1024 * 1024;
/// Upper bound for a local image embedded as a base64 data URL in Markdown preview.
pub const IMAGE_MAX_BYTES: u64 = 32 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum TextEncKind {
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
pub fn resolve_text_encoding(path: &Path, requested: &str) -> std::io::Result<(String, usize)> {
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
pub fn detect_eol_sample(path: &Path, label: &str, bom: usize) -> String {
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

pub struct TextIndex {
    pub path: String,
    pub enc: String,
    pub mtime: u64,
    pub size: u64,
    pub kind: TextEncKind,
    pub row_starts: Vec<u64>,
    pub row_lines: Vec<u32>,
    pub row_cols: Vec<u32>,
    pub lines: u32,
}

pub fn build_text_index(path: &Path, path_str: &str, label: &str) -> std::io::Result<TextIndex> {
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

pub fn get_text_index(path: &Path, path_str: &str, label: &str) -> std::io::Result<Arc<TextIndex>> {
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
pub fn read_text_rows(path: &Path, idx: &TextIndex, start_row: usize, count: usize) -> std::io::Result<Vec<(String, u32, u32)>> {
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
pub fn row_for_line(idx: &TextIndex, line: u32) -> Option<usize> {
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
pub fn find_text_utf16_ascii(path: &Path, idx: &TextIndex, query: &str, match_case: bool, whole_word: bool) -> std::io::Result<Vec<(usize, usize, usize)>> {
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
    let mut data: Vec<u16> = Vec::with_capacity(chunk_units + carry_units);
    loop {
        let capacity_bytes = buf.len() - carried * 2;
        let got = read_full(&mut f, &mut buf[carried * 2..])?;
        let at_eof = got < capacity_bytes;
        let units = carried + got / 2;
        if units == 0 {
            break;
        }
        data.clear();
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
pub fn find_text_rows(path: &Path, idx: &TextIndex, query: &str, match_case: bool, whole_word: bool) -> std::io::Result<Vec<(usize, usize, usize)>> {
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
