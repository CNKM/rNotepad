use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

/// Bytes inspected for NUL when deciding whether a file is binary (git's heuristic).
const BINARY_SNIFF_BYTES: usize = 8192;
/// Binary files up to this size get their whole hex dump as inline text in the editor
/// (16 KiB lines stay snappy in the textarea). Bigger binaries use the paged hex
/// viewer (`readHex`), which reads 16-byte lines on demand so the entire file is
/// browsable no matter how large it is — like Sublime Text's built-in binary view.
pub const BINARY_INLINE_MAX_BYTES: usize = 256 * 1024;
/// Bytes per hex line (must match the JS paged hex viewer).
pub const HEX_LINE_BYTES: usize = 16;
/// Upper bound for one `readHex` page request.
const HEX_CHUNK_MAX_LINES: usize = 1024;
/// Upper bound for one `findHex` result set.
pub const HEX_FIND_MAX_MATCHES: usize = 50000;

/// True when the file should be shown as a binary (hex) view instead of being decoded
/// as text — a NUL byte inside the first 8 KiB, unless a text BOM says otherwise
/// (UTF-16 text is full of NUL bytes). Same idea as Sublime Text's "Binary" mode.
pub fn is_binary_bytes(bytes: &[u8]) -> bool {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) || bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]) {
        return false;
    }
    let n = bytes.len().min(BINARY_SNIFF_BYTES);
    bytes[..n].contains(&0)
}

/// Sublime-style hex dump: 16 bytes per line as 8 groups of 4 lowercase hex digits
/// (`0001 0203 …`). Returns the text and how many bytes it covers.
pub fn hex_dump(bytes: &[u8], limit: usize) -> (String, usize) {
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
pub fn sniff_binary_file(path: &Path) -> std::io::Result<Option<u64>> {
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
pub fn read_hex_lines(path: &Path, start_line: usize, count: usize) -> std::io::Result<Vec<String>> {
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
pub fn find_hex_lines(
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

/// Parses hex text (as shown in the inline binary editor) back into bytes. Spaces, tabs
/// and carriage returns are ignored; every line must hold an even number of hex digits.
/// On failure the error is a code (`hex_odd:N` / `hex_badchar:N`, N = 1-based line) that
/// the UI translates.
pub fn parse_hex_text(text: &str) -> Result<Vec<u8>, String> {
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
pub fn write_hex_text(path: &Path, hex_text: &str) -> Result<(), String> {
    let bytes = parse_hex_text(hex_text)?;
    fs::write(path, &bytes).map_err(|e| format!("{}", e))
}

/// Applies same-size hex-line patches (`line index -> hex text`) to a binary file. Every
/// patch must encode exactly the bytes that line already holds (16, or fewer for the last
/// line), so the file size never changes. When `target` is given the source is copied
/// there first (Save As). All patches are validated before anything is written.
pub fn patch_hex_file(path: &Path, target: Option<&Path>, patches: &[(usize, String)]) -> Result<(), String> {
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
