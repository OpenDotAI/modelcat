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

fn classify_osc8_uri(uri: &str) -> Option<LinkTarget> {
    let lower = uri.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        Some(LinkTarget::Url(uri.to_string()))
    } else if let Some(rest) = uri.strip_prefix("file://") {
        // file:///path or file://localhost/path
        let path = if let Some(stripped) = rest.strip_prefix("localhost/") {
            format!("/{stripped}")
        } else if rest.starts_with('/') {
            rest.to_string()
        } else {
            return None;
        };
        Some(LinkTarget::File(percent_decode_path(&path)))
    } else {
        None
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

fn is_token_boundary(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, '"' | '\'' | '`' | '<' | '>' | '(' | ')' | '[' | ']' | '{' | '}' | ',')
}

fn trim_path_delimiters(line: &str, mut start: usize, mut end: usize) -> (usize, usize) {
    while start < end {
        let ch = line[start..end].chars().next().unwrap();
        if matches!(ch, '(' | '[' | '{' | '"' | '\'' | '`') {
            start += ch.len_utf8();
        } else {
            break;
        }
    }
    while end > start {
        let ch = line[start..end].chars().next_back().unwrap();
        if matches!(ch, '.' | ',' | ';' | ')' | ']' | '}' | '"' | '\'' | '`') {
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

fn find_spaced_absolute_path_at_offset(line: &str, offset: usize) -> Option<(usize, usize, String)> {
    const ROOTS: &[&str] = &[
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
        "~/",
    ];

    let mut best: Option<(usize, usize, String)> = None;
    for root in ROOTS {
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
                    .is_some_and(|c| c.is_whitespace() || matches!(c, '(' | '[' | '{' | '"' | '\'' | '`' | '=' | ':'));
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
        if matches!(ch, '\n' | '\r' | '\t' | '"' | '\'' | '`' | '<' | '>' | '|' | ';' | ',') {
            break;
        }
        if ch == ' ' {
            // Allow a single space ONLY if we haven't ended with a double-space and
            // there is another `/` or file extension ahead before a hard delimiter (e.g. `/Volumes/Lexar SSD/Dev/...` or `/Users/a/My File.txt`).
            if bytes.get(i + 1) == Some(&b' ') {
                break;
            }
            let ahead = &line[i + 1..];
            let next_delim = ahead
                .find(|c: char| matches!(c, '\n' | '\r' | '\t' | '"' | '\'' | '`' | '<' | '>' | '|' | ';'))
                .unwrap_or(ahead.len());
            let next_chunk = &ahead[..next_delim];
            let next_word = next_chunk.split(' ').next().unwrap_or("");
            let continues_path = !next_word.is_empty()
                && (next_word.contains('/')
                    || next_word.contains('.')
                    || next_word.starts_with("SSD")
                    || next_chunk.contains('/'));
            if !continues_path {
                break;
            }
            // Check if the candidate so far + next_word still belongs to a path segment rather than prose.
            // Stop if next_word looks like a CLI flag (`--foo` or `-x`) or prose after a completed file path.
            if next_word.starts_with('-') {
                break;
            }
            let so_far = &line[start..i];
            if has_file_extension_or_line_suffix(so_far) && !next_word.starts_with('/') {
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
    if let Some((_, ext)) = last_seg.rsplit_once('.') {
        !ext.is_empty() && ext.len() <= 8 && ext.chars().all(|c| c.is_ascii_alphanumeric())
    } else {
        false
    }
}

pub fn strip_line_col_suffix(raw: &str) -> &str {
    // Strip `:line:col` or `:line`
    let mut s = raw;
    for _ in 0..2 {
        if let Some((head, tail)) = s.rsplit_once(':') {
            if !tail.is_empty() && tail.chars().all(|c| c.is_ascii_digit()) && !head.is_empty() {
                s = head;
                continue;
            }
        }
        break;
    }
    s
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
        return file.contains('.') || candidate.len() > core.len();
    }
    false
}
