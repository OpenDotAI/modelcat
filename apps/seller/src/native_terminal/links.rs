//! Clickable link & local file path detection (OSC 8 hyperlinks, HTTP/HTTPS URLs,
//! and macOS/Unix file paths including spaces like `/Volumes/Lexar SSD/...`).

use alacritty_terminal::grid::Dimensions;
use alacritty_terminal::index::{Column, Line, Point};
use alacritty_terminal::term::cell::Flags;
use alacritty_terminal::term::{viewport_to_point, Term};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkTarget {
    Url(String),
    File(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetectedLink {
    pub target: LinkTarget,
    pub start: Point,
    pub end: Point,
}

impl DetectedLink {
    #[inline]
    pub fn contains(&self, point: Point) -> bool {
        point >= self.start && point <= self.end
    }
}

/// Detect an OSC 8 hyperlink, URL, or file path at the given 0-based viewport `(col, row)`.
pub fn detect_link_at_viewport<T>(
    term: &Term<T>,
    viewport_col: usize,
    viewport_row: usize,
) -> Option<DetectedLink> {
    if viewport_col >= term.columns() || viewport_row >= term.screen_lines() {
        return None;
    }
    let display_offset = term.grid().display_offset();
    let mut point = viewport_to_point(display_offset, Point::new(viewport_row, Column(viewport_col)));

    // Snap wide-char spacer back to leading wide cell.
    if term.grid()[point].flags.contains(Flags::WIDE_CHAR_SPACER) && point.column.0 > 0 {
        point.column -= 1;
    }

    // 1. OSC 8 explicit hyperlink takes highest priority.
    if let Some(osc8) = detect_osc8_hyperlink(term, point) {
        return Some(osc8);
    }

    // 2. Reconstruct logical wrapped line containing `point`.
    let (line_text, char_points, target_byte_offset) = extract_logical_line(term, point)?;
    let target_byte_offset = target_byte_offset?;

    // 3. Scan for URLs and file paths on this logical line.
    if let Some((start_byte, end_byte, url)) = find_url_at_offset(&line_text, target_byte_offset) {
        return span_bytes_to_detected(&line_text, &char_points, start_byte, end_byte, LinkTarget::Url(url));
    }

    if let Some((start_byte, end_byte, file_path)) =
        find_file_path_at_offset(&line_text, target_byte_offset)
    {
        return span_bytes_to_detected(
            &line_text,
            &char_points,
            start_byte,
            end_byte,
            LinkTarget::File(file_path),
        );
    }

    None
}

fn detect_osc8_hyperlink<T>(term: &Term<T>, point: Point) -> Option<DetectedLink> {
    let grid = term.grid();
    let link = grid[point].hyperlink()?;
    let uri = link.uri().trim();
    if uri.is_empty() {
        return None;
    }
    let id = link.id().to_string();
    let uri_owned = uri.to_string();

    let cols = term.columns();
    let top = term.topmost_line().0;
    let bottom = term.bottommost_line().0;

    // Expand left while same hyperlink id+uri.
    let mut start = point;
    loop {
        let prev = if start.column.0 > 0 {
            Point::new(start.line, Column(start.column.0 - 1))
        } else if start.line.0 > top {
            let prev_line = Line(start.line.0 - 1);
            if cols > 0 && grid[prev_line][Column(cols - 1)].flags.contains(Flags::WRAPLINE) {
                Point::new(prev_line, Column(cols - 1))
            } else {
                break;
            }
        } else {
            break;
        };
        if grid[prev]
            .hyperlink()
            .is_some_and(|h| h.id() == id && h.uri() == uri_owned)
        {
            start = prev;
        } else {
            break;
        }
    }

    // Expand right while same hyperlink id+uri.
    let mut end = point;
    loop {
        let next = if end.column.0 + 1 < cols {
            Point::new(end.line, Column(end.column.0 + 1))
        } else if end.line.0 < bottom
            && cols > 0
            && grid[end.line][Column(cols - 1)].flags.contains(Flags::WRAPLINE)
        {
            Point::new(Line(end.line.0 + 1), Column(0))
        } else {
            break;
        };
        if grid[next]
            .hyperlink()
            .is_some_and(|h| h.id() == id && h.uri() == uri_owned)
        {
            end = next;
        } else {
            break;
        }
    }

    let target = classify_osc8_uri(&uri_owned)?;
    Some(DetectedLink { target, start, end })
}

pub fn classify_osc8_uri(uri: &str) -> Option<LinkTarget> {
    let trimmed = uri.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b == 0 || b == b'\r' || b == b'\n') {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return Some(LinkTarget::Url(trimmed.to_string()));
    }
    if lower.starts_with("file://") {
        let rest = &trimmed["file://".len()..];
        // Strip `#fragment` and `?query` BEFORE percent-decoding the path.
        let without_frag = match rest.find('#') {
            Some(idx) => &rest[..idx],
            None => rest,
        };
        let without_query = match without_frag.find('?') {
            Some(idx) => &without_frag[..idx],
            None => without_frag,
        };
        // Accept `file:///path` or `file://localhost/path` (case-insensitive localhost).
        let raw_path = if without_query.starts_with('/') {
            without_query.to_string()
        } else if without_query
            .as_bytes()
            .get(.."localhost/".len())
            .is_some_and(|b| b.eq_ignore_ascii_case(b"localhost/"))
        {
            format!("/{}", &without_query["localhost/".len()..])
        } else {
            return None;
        };
        let decoded = percent_decode_path(&raw_path);
        if decoded.is_empty()
            || !decoded.starts_with('/')
            || decoded.bytes().any(|b| b == 0 || b == b'\r' || b == b'\n')
        {
            return None;
        }
        let stripped = strip_colon_line_col_suffix(&decoded);
        let normalized = normalize_posix_path(stripped);
        if normalized.is_empty() || normalized == "/" {
            return None;
        }
        return Some(LinkTarget::File(normalized));
    }
    None
}

pub fn normalize_posix_path(raw: &str) -> String {
    let is_abs = raw.starts_with('/');
    let is_home = raw.starts_with("~/");
    let body = if is_home { &raw[2..] } else { raw };
    let mut stack: Vec<&str> = Vec::new();
    for part in body.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            if let Some(&last) = stack.last() {
                if last != ".." {
                    stack.pop();
                    continue;
                }
            }
            if !is_abs && !is_home {
                stack.push("..");
            }
        } else {
            stack.push(part);
        }
    }
    if is_abs {
        format!("/{}", stack.join("/"))
    } else if is_home {
        if stack.is_empty() {
            "~/".to_string()
        } else {
            format!("~/{}", stack.join("/"))
        }
    } else {
        stack.join("/")
    }
}

fn percent_decode_path(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Extract the full logical line (joining `Flags::WRAPLINE` neighbors) along with
/// per-character `(byte_start, start_point, end_point)` mapping and the byte offset of `target`.
fn extract_logical_line<T>(
    term: &Term<T>,
    target: Point,
) -> Option<(String, Vec<(usize, Point, Point)>, Option<usize>)> {
    let grid = term.grid();
    let cols = term.columns();
    if cols == 0 {
        return None;
    }
    let top = term.topmost_line().0;
    let bottom = term.bottommost_line().0;

    // Walk backward while previous line has WRAPLINE.
    let mut first_row = target.line.0;
    while first_row > top {
        let prev = Line(first_row - 1);
        if grid[prev][Column(cols - 1)].flags.contains(Flags::WRAPLINE) {
            first_row -= 1;
        } else {
            break;
        }
    }

    // Walk forward while current line has WRAPLINE.
    let mut last_row = target.line.0;
    while last_row < bottom {
        let cur = Line(last_row);
        if grid[cur][Column(cols - 1)].flags.contains(Flags::WRAPLINE) {
            last_row += 1;
        } else {
            break;
        }
    }

    let mut text = String::new();
    let mut map: Vec<(usize, Point, Point)> = Vec::new();
    let mut target_byte = None;

    for row_idx in first_row..=last_row {
        let line = Line(row_idx);
        let row = &grid[line];
        for col in 0..cols {
            let cell = &row[Column(col)];
            if cell
                .flags
                .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
            {
                continue;
            }
            let start_pt = Point::new(line, Column(col));
            let end_col = if cell.flags.contains(Flags::WIDE_CHAR) && col + 1 < cols {
                col + 1
            } else {
                col
            };
            let end_pt = Point::new(line, Column(end_col));
            let byte_offset = text.len();
            if target.line == line && target.column.0 >= col && target.column.0 <= end_col {
                target_byte = Some(byte_offset);
            }
            text.push(cell.c);
            map.push((byte_offset, start_pt, end_pt));
            if let Some(extra) = cell.zerowidth() {
                for &ec in extra {
                    let b = text.len();
                    text.push(ec);
                    map.push((b, start_pt, end_pt));
                }
            }
        }
    }

    Some((text, map, target_byte))
}

fn span_bytes_to_detected(
    _text: &str,
    map: &[(usize, Point, Point)],
    start_byte: usize,
    end_byte: usize,
    target: LinkTarget,
) -> Option<DetectedLink> {
    let first = map.iter().find(|(b, _, _)| *b >= start_byte)?;
    let last = map.iter().rfind(|(b, _, _)| *b < end_byte)?;
    Some(DetectedLink {
        target,
        start: first.1,
        end: last.2,
    })
}

/// Find an `http://` or `https://` URL covering `offset` in `line`.
pub fn find_url_at_offset(line: &str, offset: usize) -> Option<(usize, usize, String)> {
    let mut search_from = 0usize;
    while search_from < line.len() {
        let rest = &line[search_from..];
        let next_http = rest.find("http://");
        let next_https = rest.find("https://");
        let rel = match (next_http, next_https) {
            (Some(a), Some(b)) => a.min(b),
            (Some(a), None) => a,
            (None, Some(b)) => b,
            (None, None) => break,
        };
        let start = search_from + rel;
        let mut end = start;
        for (idx, ch) in line[start..].char_indices() {
            if ch.is_whitespace() || matches!(ch, '<' | '>' | '"' | '\'' | '`') {
                break;
            }
            end = start + idx + ch.len_utf8();
        }
        // Trim trailing punctuation while preserving balanced parentheses/brackets.
        let mut trimmed_end = end;
        while trimmed_end > start {
            let slice = &line[start..trimmed_end];
            let last = slice.chars().next_back().unwrap();
            let should_trim = match last {
                '.' | ',' | ';' | ':' | '!' | '?' => true,
                ')' => slice.matches(')').count() > slice.matches('(').count(),
                ']' => slice.matches(']').count() > slice.matches('[').count(),
                '}' => slice.matches('}').count() > slice.matches('{').count(),
                _ => false,
            };
            if should_trim {
                trimmed_end -= last.len_utf8();
            } else {
                break;
            }
        }
        if offset >= start && offset < trimmed_end && trimmed_end > start + 8 {
            return Some((start, trimmed_end, line[start..trimmed_end].to_string()));
        }
        search_from = end.max(start + 1);
    }
    None
}

/// Find a local file path covering `offset` in `line`, supporting:
/// - Quoted paths containing spaces (`"/Volumes/Lexar SSD/foo/bar.rs:12"`)
/// - Unquoted macOS spaced root paths (`/Volumes/Lexar SSD/Dev/modelcat/repo/README.md:10:2`)
/// - Standard absolute (`/Users/...`), home (`~/...`), and relative (`./...`, `../...`, `src/a.rs:10`) paths
pub fn find_file_path_at_offset(line: &str, offset: usize) -> Option<(usize, usize, String)> {
    // 1. Check quoted path containing `offset`.
    if let Some(found) = find_quoted_path_at_offset(line, offset) {
        return Some(found);
    }

    // 2. Check known macOS/Unix absolute/home roots that may contain spaces (e.g., `/Volumes/Lexar SSD/...`).
    if let Some(found) = find_spaced_absolute_path_at_offset(line, offset) {
        return Some(found);
    }

    // 3. Fallback: whitespace-delimited token containing `offset`.
    let mut start = offset;
    for (idx, ch) in line[..offset].char_indices().rev() {
        if is_token_boundary(ch) {
            break;
        }
        start = idx;
    }
    let mut end = offset;
    for (idx, ch) in line[offset..].char_indices() {
        if is_token_boundary(ch) {
            break;
        }
        end = offset + idx + ch.len_utf8();
    }
    if start >= end {
        return None;
    }
    let (clean_start, clean_end) = trim_path_delimiters(line, start, end);
    if offset < clean_start || offset >= clean_end {
        return None;
    }
    let candidate = &line[clean_start..clean_end];
    if looks_like_file_path(candidate) {
        return Some((clean_start, clean_end, candidate.to_string()));
    }
    None
}

fn is_cjk_or_typographic_punctuation(ch: char) -> bool {
    matches!(
        ch,
        '\u{3001}'..='\u{3002}' // 、 。
        | '\u{3008}'..='\u{3011}' // 〈〉《》「」『』【】
        | '\u{3014}'..='\u{301B}' // 〔〕〖〗〘〙〚〛
        | '\u{FF01}'..='\u{FF0F}' // ！＂＃＄％＆＇（）＊＋，－．／
        | '\u{FF1A}'..='\u{FF20}' // ：；＜＝＞？＠
        | '\u{FF3B}'..='\u{FF40}' // ［＼］＾＿｀
        | '\u{FF5B}'..='\u{FF65}' // ｛｜｝～｟｠｡｢｣､･
        | '\u{2018}'..='\u{2019}' // ‘’
        | '\u{201C}'..='\u{201D}' // “”
        | '\u{2013}'..='\u{2014}' // – —
        | '\u{2026}' // …
        | '\u{00B7}' // ·
    )
}

fn is_token_boundary(ch: char) -> bool {
    ch.is_whitespace()
        || matches!(
            ch,
            '"' | '\'' | '`' | '<' | '>' | '(' | ')' | '[' | ']' | '{' | '}' | ',' | ';' | '|'
        )
        || is_cjk_or_typographic_punctuation(ch)
}

fn trim_path_delimiters(line: &str, mut start: usize, mut end: usize) -> (usize, usize) {
    while start < end {
        let ch = line[start..end].chars().next().unwrap();
        if matches!(ch, '(' | '[' | '{' | '"' | '\'' | '`') || is_cjk_or_typographic_punctuation(ch)
        {
            start += ch.len_utf8();
        } else {
            break;
        }
    }
    while end > start {
        let ch = line[start..end].chars().next_back().unwrap();
        if matches!(ch, '.' | ',' | ';' | '!' | '?' | ')' | ']' | '}' | '"' | '\'' | '`')
            || is_cjk_or_typographic_punctuation(ch)
        {
            end -= ch.len_utf8();
        } else if ch == ':' {
            // Trailing colon (e.g. `src/foo.rs:` without line number)
            end -= 1;
        } else {
            break;
        }
    }
    (start, end)
}

fn find_quoted_path_at_offset(line: &str, offset: usize) -> Option<(usize, usize, String)> {
    for quote in ['"', '\'', '`'] {
        let before = &line[..offset];
        let Some(open_idx) = before.rfind(quote) else {
            continue;
        };
        let inner_start = open_idx + quote.len_utf8();
        let after = &line[offset..];
        let Some(rel_close) = after.find(quote) else {
            continue;
        };
        let inner_end = offset + rel_close;
        if inner_start < inner_end {
            let candidate = line[inner_start..inner_end].trim();
            if looks_like_file_path(candidate) {
                return Some((inner_start, inner_end, candidate.to_string()));
            }
        }
    }
    None
}

const SPACED_ABSOLUTE_ROOTS: &[&str] = &[
    "/Volumes/",
    "/Users/",
    "/Applications/",
    "/Library/",
    "/System/",
    "/private/",
    "/tmp/",
    "/var/",
    "/opt/",
    "/etc/",
    "/home/",
    "/root/",
    "~/",
];

fn find_spaced_absolute_path_at_offset(line: &str, offset: usize) -> Option<(usize, usize, String)> {
    let mut best: Option<(usize, usize, String)> = None;
    for root in SPACED_ABSOLUTE_ROOTS {
        let mut search = 0usize;
        while search <= offset && search < line.len() {
            let Some(rel) = line[search..].find(root) else {
                break;
            };
            let start = search + rel;
            // Must be preceded by start-of-line or boundary char (not middle of URL/word).
            let valid_before = start == 0
                || line[..start]
                    .chars()
                    .next_back()
                    .is_some_and(|c| is_token_boundary(c) || matches!(c, '=' | ':'));
            if valid_before {
                if let Some(end) = scan_spaced_path_end(line, start) {
                    let (_, clean_end) = trim_path_delimiters(line, start, end);
                    if offset >= start && offset < clean_end {
                        let cand = line[start..clean_end].to_string();
                        if looks_like_file_path(&cand) {
                            let is_better = best
                                .as_ref()
                                .is_none_or(|(_, prev_end, _)| clean_end > *prev_end);
                            if is_better {
                                best = Some((start, clean_end, cand));
                            }
                        }
                    }
                }
            }
            search = start + 1;
        }
    }
    best
}

fn scan_spaced_path_end(line: &str, start: usize) -> Option<usize> {
    let bytes = line.as_bytes();
    let mut i = start;
    let mut last_good = start;

    while i < bytes.len() {
        let ch = line[i..].chars().next()?;
        if matches!(ch, '\n' | '\r' | '\t' | '"' | '\'' | '`' | '<' | '>' | '|' | ';' | ',')
            || is_cjk_or_typographic_punctuation(ch)
        {
            break;
        }
        if ch == ' ' {
            // Allow a single space ONLY if we haven't ended with a double-space and
            // there is another `/` or file extension ahead before a hard delimiter (e.g. `/Volumes/Lexar SSD/Dev/...` or `/Users/a/My File.txt`).
            if bytes.get(i + 1) == Some(&b' ') {
                break;
            }
            let so_far = &line[start..i];
            if so_far.ends_with('/') || has_file_extension_or_line_suffix(so_far) {
                break;
            }
            let ahead = &line[i + 1..];
            let mut next_delim = ahead
                .find(|c: char| {
                    matches!(c, '\n' | '\r' | '\t' | '"' | '\'' | '`' | '<' | '>' | '|' | ';' | ',')
                        || is_cjk_or_typographic_punctuation(c)
                })
                .unwrap_or(ahead.len());
            for sep in [" /", " ~/", " ./", " ../", " -"] {
                if let Some(pos) = ahead[..next_delim].find(sep) {
                    next_delim = next_delim.min(pos);
                }
            }
            let next_chunk = &ahead[..next_delim];
            let next_word = next_chunk.split(' ').next().unwrap_or("");
            if next_word.is_empty()
                || next_word.starts_with('-')
                || next_word.starts_with('/')
                || next_word.starts_with("~/")
                || next_word.starts_with("./")
                || next_word.starts_with("../")
            {
                break;
            }
            let continues_path = next_word.contains('/')
                || next_word.contains('.')
                || next_word.starts_with("SSD")
                || next_chunk.contains('/');
            if !continues_path {
                break;
            }
        }
        i += ch.len_utf8();
        if ch != ' ' {
            last_good = i;
        }
    }

    if last_good > start {
        Some(last_good)
    } else {
        None
    }
}

fn has_file_extension_or_line_suffix(s: &str) -> bool {
    let stripped = strip_line_col_suffix(s);
    if stripped.len() != s.len() {
        return true;
    }
    let last_seg = stripped.rsplit('/').next().unwrap_or("");
    has_valid_file_extension(last_seg)
}

fn is_ascii_digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

fn is_line_or_line_col(s: &str) -> bool {
    match s.split_once(':') {
        Some((a, b)) => is_ascii_digits(a) && is_ascii_digits(b),
        None => is_ascii_digits(s),
    }
}

fn is_colon_line_col_spec(s: &str) -> bool {
    match s.split_once('-') {
        Some((a, b)) => is_line_or_line_col(a) && is_line_or_line_col(b),
        None => is_line_or_line_col(s),
    }
}

fn strip_colon_line_col_suffix(raw: &str) -> &str {
    // Collect up to the last 3 colon positions (e.g. `:35:10-56:20` has 3 colons).
    let mut colons = [0usize; 3];
    let mut count = 0usize;
    for (idx, b) in raw.bytes().enumerate().rev() {
        if b == b':' {
            colons[count] = idx;
            count += 1;
            if count == 3 {
                break;
            }
        }
    }
    for &colon_idx in colons[..count].iter().rev() {
        if colon_idx > 0 && is_colon_line_col_spec(&raw[colon_idx + 1..]) {
            return &raw[..colon_idx];
        }
    }
    raw
}

fn is_hash_anchor_endpoint(part: &str) -> bool {
    let rest = part
        .strip_prefix('L')
        .or_else(|| part.strip_prefix('l'))
        .unwrap_or(part);
    if is_ascii_digits(rest) {
        return true;
    }
    if let Some((line, col)) = rest.split_once(['C', 'c', ':']) {
        return is_ascii_digits(line) && is_ascii_digits(col);
    }
    false
}

fn is_hash_line_anchor(tail: &str) -> bool {
    match tail.split_once('-') {
        Some((a, b)) => is_hash_anchor_endpoint(a) && is_hash_anchor_endpoint(b),
        None => is_hash_anchor_endpoint(tail),
    }
}

/// Strip trailing line/column/anchor suffixes such as:
/// - `#L35`, `#L35-L56`, `#L35C1`, `#L35C1-L56C20`, `#35`, `#35-56`
/// - `:35`, `:35:10`, `:35-56`, `:35:10-56:20`
pub fn strip_line_col_suffix(raw: &str) -> &str {
    let mut s = raw;
    if let Some((head, tail)) = s.rsplit_once('#') {
        if !head.is_empty() && is_hash_line_anchor(tail) {
            s = head;
        }
    }
    strip_colon_line_col_suffix(s)
}

fn has_valid_file_extension(filename: &str) -> bool {
    let Some((stem, ext)) = filename.rsplit_once('.') else {
        return false;
    };
    !stem.is_empty()
        && !ext.is_empty()
        && ext.len() <= 12
        && ext.chars().all(|c| c.is_ascii_alphanumeric())
        && ext.chars().any(|c| c.is_ascii_alphabetic())
}

pub fn file_extension_lower(path: &str) -> Option<String> {
    let base = path.trim_end_matches('/').rsplit('/').next()?;
    let (stem, ext) = base.rsplit_once('.')?;
    if stem.is_empty() || ext.is_empty() || ext.len() > 16 {
        return None;
    }
    Some(ext.to_ascii_lowercase())
}

pub fn is_known_file_extension(ext_lower: &str) -> bool {
    matches!(
        ext_lower,
        // Images
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg" | "bmp" | "ico"
        | "avif" | "heic" | "tif" | "tiff"
        // Markdown
        | "md" | "mdx"
        // Text, config, source code
        | "txt" | "log" | "json" | "jsonl" | "yaml" | "yml" | "toml"
        | "rs" | "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs"
        | "go" | "py" | "sh" | "bash" | "zsh" | "fish"
        | "css" | "scss" | "less" | "html" | "htm"
        | "csv" | "tsv" | "diff" | "patch" | "xml" | "sql"
        | "c" | "h" | "cc" | "cpp" | "cxx" | "hpp" | "hh" | "m" | "mm"
        | "java" | "kt" | "kts" | "swift" | "rb" | "php" | "lua"
        | "ini" | "cfg" | "conf" | "env" | "lock" | "proto" | "graphql" | "gql"
        | "vue" | "svelte" | "astro"
        | "gitignore" | "dockerignore" | "editorconfig"
        | "tf" | "tfvars" | "hcl" | "nix" | "zig" | "dart" | "scala"
        | "ex" | "exs" | "erl" | "r" | "pl" | "pm"
        | "cmake" | "mk" | "gradle" | "groovy" | "dockerfile" | "makefile"
        | "mod" | "sum"
        // Documents / archives
        | "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx"
        | "zip" | "tar" | "gz" | "tgz" | "dmg"
    )
}

pub fn is_known_extensionless_filename(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "readme"
            | "license"
            | "changelog"
            | "makefile"
            | "dockerfile"
            | "justfile"
            | "gemfile"
            | "procfile"
            | "brewfile"
            | "rakefile"
            | "vagrantfile"
    )
}

fn looks_like_file_path(candidate: &str) -> bool {
    let core = strip_line_col_suffix(candidate);
    if core.len() < 2 || core.contains("://") {
        return false;
    }
    if core.starts_with('/') || core.starts_with("~/") || core.starts_with("./") || core.starts_with("../") {
        return core.len() >= 3 && !core.ends_with("://");
    }
    // Relative path with at least one slash and a plausible file name or extension (e.g. `src/main.rs:42`).
    if let Some((dir, file)) = core.rsplit_once('/') {
        if dir.is_empty() || file.is_empty() {
            return false;
        }
        if !dir
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | '-' | '@'))
        {
            return false;
        }
        return has_valid_file_extension(file)
            || is_known_extensionless_filename(file)
            || candidate.len() > core.len();
    }
    false
}

fn looks_like_version_or_numeric_stem(stem: &str) -> bool {
    let s = stem.strip_prefix('v').or_else(|| stem.strip_prefix('V')).unwrap_or(stem);
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit() || b == b'.')
}

fn is_numeric_date_or_ratio_prefix(path: &str) -> bool {
    let mut parts = path.split('/');
    let Some(first) = parts.next() else {
        return false;
    };
    let Some(second) = parts.next() else {
        return false;
    };
    is_ascii_digits(first) && is_ascii_digits(second)
}

fn validate_extracted_file_path(cleaned: &str, allow_spaces: bool) -> bool {
    if cleaned.len() < 3 || cleaned.len() > 512 || cleaned.contains("://") {
        return false;
    }
    if cleaned.bytes().any(|b| b == 0 || b < 0x20) {
        return false;
    }
    if !allow_spaces && cleaned.chars().any(char::is_whitespace) {
        return false;
    }
    if cleaned.ends_with('/') {
        return false;
    }

    let is_abs_or_home = cleaned.starts_with('/') || cleaned.starts_with("~/");
    let is_dot_rel = cleaned.starts_with("./") || cleaned.starts_with("../");
    let has_slash = cleaned.contains('/');

    let base = cleaned.rsplit('/').next().unwrap_or("");
    if base.is_empty() || base == "." || base == ".." {
        return false;
    }

    if has_slash {
        if !is_abs_or_home && !is_dot_rel {
            if is_numeric_date_or_ratio_prefix(cleaned) {
                return false;
            }
            if let Some((dir, _)) = cleaned.rsplit_once('/') {
                if dir.is_empty()
                    || !dir.chars().all(|c| {
                        c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | '-' | '@')
                    })
                {
                    return false;
                }
            }
        }
        if let Some(ext) = file_extension_lower(cleaned) {
            return has_valid_file_extension(base)
                && (is_known_file_extension(&ext) || is_abs_or_home || is_dot_rel);
        }
        return is_known_extensionless_filename(base);
    }

    // Bare filename without `/`: must not look like an email (`user@foo.com`),
    // dotted identifier (`foo.bar`), version (`v0.3.1`), or decimal (`12.3s`).
    if cleaned.contains('@') || cleaned.contains(':') || cleaned.starts_with('.') {
        return false;
    }
    if !cleaned
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return false;
    }
    let Some((stem, ext_raw)) = cleaned.rsplit_once('.') else {
        return false;
    };
    if stem.is_empty() || ext_raw.len() < 2 || looks_like_version_or_numeric_stem(stem) {
        return false;
    }
    let lower = cleaned.to_ascii_lowercase();
    if matches!(lower.as_str(), "console.log" | "process.env" | "window.env") {
        return false;
    }
    let ext = ext_raw.to_ascii_lowercase();
    is_known_file_extension(&ext)
}

fn overlaps_occupied(occupied: &[(usize, usize)], start: usize, end: usize) -> bool {
    occupied.iter().any(|&(s, e)| start < e && s < end)
}

/// Extract all canonical local file path candidates from a single logical line.
///
/// Handles CJK & ASCII punctuation delimiters (`、` `（` `）` `；` `：` `，` `。`, etc.),
/// quoted paths with spaces, unquoted macOS `/Volumes/<Name>/...` paths, `file://` URIs,
/// absolute/home/relative paths, and multi-segment repo paths, stripping trailing line/column
/// anchors (`:35-56`, `#L35-L56`, etc.) while filtering out URLs, versions, decimals, emails,
/// and non-file dotted identifiers.
pub fn extract_file_paths_in_line(line: &str) -> Vec<String> {
    if line.is_empty() {
        return Vec::new();
    }

    let mut matches: Vec<(usize, String)> = Vec::new();
    let mut occupied: Vec<(usize, usize)> = Vec::new();

    // 1. Quoted spans (`"..."`, `'...'`, `` `...` ``) supporting paths with spaces.
    for quote in ['"', '\'', '`'] {
        let mut cursor = 0usize;
        while cursor < line.len() {
            let Some(rel_open) = line[cursor..].find(quote) else {
                break;
            };
            let open_idx = cursor + rel_open;
            let inner_start = open_idx + quote.len_utf8();
            let Some(rel_close) = line[inner_start..].find(quote) else {
                break;
            };
            let close_idx = inner_start + rel_close;
            let span_end = close_idx + quote.len_utf8();
            if inner_start < close_idx && !overlaps_occupied(&occupied, open_idx, span_end) {
                let raw_inner = line[inner_start..close_idx].trim();
                if !raw_inner.is_empty() && !raw_inner.contains('\n') && !raw_inner.contains('\r') {
                    if raw_inner
                        .as_bytes()
                        .get(..7)
                        .is_some_and(|b| b.eq_ignore_ascii_case(b"file://"))
                    {
                        if let Some(LinkTarget::File(path)) = classify_osc8_uri(raw_inner) {
                            occupied.push((open_idx, span_end));
                            matches.push((inner_start, path));
                            cursor = span_end;
                            continue;
                        }
                    }
                    let (t_start, t_end) = trim_path_delimiters(raw_inner, 0, raw_inner.len());
                    if t_start < t_end {
                        let stripped = strip_line_col_suffix(&raw_inner[t_start..t_end]);
                        let allow_spaces = stripped.starts_with('/')
                            || stripped.starts_with("~/")
                            || stripped.starts_with("./")
                            || stripped.starts_with("../");
                        if validate_extracted_file_path(stripped, allow_spaces) {
                            occupied.push((open_idx, span_end));
                            matches.push((inner_start, stripped.to_string()));
                            cursor = span_end;
                            continue;
                        }
                    }
                }
            }
            // Do not skip past `close_idx` when the quote pair was not a file path
            // (e.g. apostrophe in prose `don't touch src/a.rs and can't touch src/b.rs`).
            cursor = inner_start;
        }
    }

    // 2. Unquoted spaced macOS / Unix absolute & home paths (`/Volumes/Lexar SSD/...`, `/Users/...`, `~/...`).
    for root in SPACED_ABSOLUTE_ROOTS {
        let mut search = 0usize;
        while search < line.len() {
            let Some(rel) = line[search..].find(root) else {
                break;
            };
            let start = search + rel;
            let valid_before = start == 0
                || line[..start]
                    .chars()
                    .next_back()
                    .is_some_and(|c| is_token_boundary(c) || matches!(c, '=' | ':'));
            if valid_before && !overlaps_occupied(&occupied, start, start + root.len()) {
                if let Some(end) = scan_spaced_path_end(line, start) {
                    let (_, clean_end) = trim_path_delimiters(line, start, end);
                    if clean_end > start && !overlaps_occupied(&occupied, start, clean_end) {
                        let stripped = strip_line_col_suffix(&line[start..clean_end]);
                        if validate_extracted_file_path(stripped, true) {
                            occupied.push((start, clean_end));
                            matches.push((start, stripped.to_string()));
                            search = clean_end;
                            continue;
                        }
                    }
                }
            }
            search = start + 1;
        }
    }

    // 3. Linear token scan across remaining text (splitting on ASCII & CJK delimiters).
    let mut tok_start: Option<usize> = None;
    let mut process_token = |start: usize, end: usize| {
        if start >= end || overlaps_occupied(&occupied, start, end) {
            return;
        }
        let raw_token = &line[start..end];
        if raw_token
            .as_bytes()
            .get(..7)
            .is_some_and(|b| b.eq_ignore_ascii_case(b"file://"))
        {
            let trimmed_uri = raw_token.trim_end_matches(|c: char| {
                matches!(c, '.' | ',' | ';' | ':' | '!' | '?' | ')' | ']' | '}' | '"' | '\'' | '`' | '>')
                    || is_cjk_or_typographic_punctuation(c)
            });
            if let Some(LinkTarget::File(path)) = classify_osc8_uri(trimmed_uri) {
                occupied.push((start, end));
                matches.push((start, path));
            }
            return;
        }
        if raw_token.contains("://") {
            return;
        }

        let mut cand_offset = 0usize;
        if let Some(eq_idx) = raw_token.rfind('=') {
            if eq_idx + 1 < raw_token.len() {
                cand_offset = eq_idx + 1;
            }
        }
        let after_eq = &raw_token[cand_offset..];
        if let Some(slash_idx) = after_eq.find('/') {
            if let Some(colon_idx) = after_eq[..slash_idx].rfind(':') {
                if colon_idx + 1 < after_eq.len() {
                    cand_offset += colon_idx + 1;
                }
            }
        }
        while cand_offset < raw_token.len()
            && matches!(raw_token.as_bytes()[cand_offset], b':' | b'=')
        {
            cand_offset += 1;
        }
        let cand_abs_start = start + cand_offset;
        if cand_abs_start >= end || overlaps_occupied(&occupied, cand_abs_start, end) {
            return;
        }
        let (clean_start, clean_end) = trim_path_delimiters(line, cand_abs_start, end);
        if clean_start >= clean_end || overlaps_occupied(&occupied, clean_start, clean_end) {
            return;
        }
        let stripped = strip_line_col_suffix(&line[clean_start..clean_end]);
        if validate_extracted_file_path(stripped, false) {
            occupied.push((clean_start, clean_end));
            matches.push((clean_start, stripped.to_string()));
        }
    };

    for (idx, ch) in line.char_indices() {
        if is_token_boundary(ch) {
            if let Some(s) = tok_start.take() {
                process_token(s, idx);
            }
        } else if tok_start.is_none() {
            tok_start = Some(idx);
        }
    }
    if let Some(s) = tok_start {
        process_token(s, line.len());
    }

    matches.sort_by_key(|(start, _)| *start);
    matches.into_iter().map(|(_, path)| path).collect()
}
