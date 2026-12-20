use std::collections::HashSet;

use alacritty_terminal::grid::Dimensions;
use alacritty_terminal::index::{Column, Line};
use alacritty_terminal::term::cell::{Cell, Flags};
use alacritty_terminal::term::{Term, TermMode};
use serde::Serialize;

use crate::native_terminal::links::{
    classify_osc8_uri, extract_file_paths_in_line, file_extension_lower,
    is_known_extensionless_filename, is_known_file_extension, normalize_posix_path, LinkTarget,
};

/// Default number of logical lines (bottom-up, joining `WRAPLINE` soft wraps) scanned
/// when extracting session artifacts from the live server-side VT grid.
pub const DEFAULT_ARTIFACT_SCAN_LOGICAL_LINES: usize = 1500;

/// Default maximum number of deduplicated session artifacts returned (most-recent-first).
pub const DEFAULT_ARTIFACT_MAX_ITEMS: usize = 120;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SessionArtifactRecord {
    pub path: String,
    pub name: String,
    pub source: &'static str,
    pub kind: &'static str,
}

fn row_content_len(row: &alacritty_terminal::grid::Row<Cell>, cols: usize) -> usize {
    let mut end = cols;
    while end > 0 {
        let cell = &row[Column(end - 1)];
        let is_blank = (cell.c == ' ' || cell.c.is_control())
            && !cell
                .flags
                .intersects(Flags::WIDE_CHAR | Flags::WIDE_CHAR_SPACER)
            && cell.zerowidth().is_none_or(|zw| zw.is_empty())
            && cell.hyperlink().is_none();
        if is_blank {
            end -= 1;
        } else {
            break;
        }
    }
    end
}

fn basename_of(path: &str) -> String {
    let clean = path.trim_end_matches('/');
    if clean.is_empty() {
        return "/".to_owned();
    }
    clean
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or(clean)
        .to_owned()
}

pub(crate) fn classify_artifact_kind(path: &str) -> &'static str {
    if let Some(ext) = file_extension_lower(path) {
        return match ext.as_str() {
            "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg" | "bmp" | "ico" | "avif" | "heic"
            | "tif" | "tiff" => "image",
            "md" | "mdx" => "markdown",
            "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "zip" | "tar" | "gz"
            | "tgz" | "dmg" => "binary",
            other if is_known_file_extension(other) => "text",
            _ => "binary",
        };
    }
    let name = basename_of(path);
    if is_known_extensionless_filename(&name) {
        "text"
    } else {
        "binary"
    }
}

fn has_recognized_plain_text_artifact_type(path: &str) -> bool {
    if let Some(ext) = file_extension_lower(path) {
        return is_known_file_extension(&ext);
    }
    path.contains('/') && is_known_extensionless_filename(&basename_of(path))
}

fn is_noisy_output_artifact_path(path: &str) -> bool {
    if path.is_empty() || path == "/" {
        return true;
    }
    let lower = path.to_ascii_lowercase();
    for noisy_dir in [
        "/.git/",
        "/node_modules/",
        "/target/debug/",
        "/target/release/",
    ] {
        if lower.contains(noisy_dir) || lower.starts_with(&noisy_dir[1..]) {
            return true;
        }
    }
    // Reject version-like basenames such as `1.2.3.go` or `0.3.1.json`.
    let base = basename_of(path);
    if let Some((stem, _ext)) = base.rsplit_once('.') {
        if stem.contains('.')
            && stem
                .split('.')
                .all(|seg| !seg.is_empty() && seg.bytes().all(|b| b.is_ascii_digit()))
        {
            return true;
        }
    }
    false
}

fn canonicalize_artifact_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    normalize_posix_path(trimmed)
}

fn try_push_artifact(
    results: &mut Vec<SessionArtifactRecord>,
    seen: &mut HashSet<String>,
    max_items: usize,
    raw_path: String,
    is_osc8: bool,
) -> bool {
    let normalized = canonicalize_artifact_path(&raw_path);
    if normalized.is_empty()
        || normalized == "/"
        || normalized.bytes().any(|b| b == 0 || b < 0x20)
    {
        return false;
    }
    if !is_osc8 {
        if is_noisy_output_artifact_path(&normalized)
            || !has_recognized_plain_text_artifact_type(&normalized)
        {
            return false;
        }
    }
    if !seen.insert(normalized.clone()) {
        return false;
    }
    let name = basename_of(&normalized);
    let kind = classify_artifact_kind(&normalized);
    results.push(SessionArtifactRecord {
        path: normalized,
        name,
        source: "output",
        kind,
    });
    results.len() >= max_items
}

/// Extract deduplicated session file artifacts from a live `alacritty_terminal::Term<T>` grid
/// (normal scrollback + visible rows, or visible rows when in alt-screen), scanning bottom-up
/// (most-recent-first) up to `max_logical_lines` logical lines and `max_items` artifacts.
///
/// Joins `Flags::WRAPLINE` soft-wrapped rows into full logical lines before extracting both:
/// 1. Explicit OSC 8 `file://` hyperlinks attached to cells (always accepted, with `#fragment`,
///    `?query`, and `:line[:col]` stripped via [`classify_osc8_uri`]).
/// 2. Plain-text file paths on the joined logical line via [`extract_file_paths_in_line`],
///    filtered to recognized previewable/code/image/document extensions.
pub fn extract_session_artifacts_from_term<T>(
    term: &Term<T>,
    max_logical_lines: usize,
    max_items: usize,
) -> Vec<SessionArtifactRecord> {
    if max_logical_lines == 0 || max_items == 0 {
        return Vec::new();
    }
    let grid = term.grid();
    let cols = grid.columns();
    let screen_lines = grid.screen_lines();
    if cols == 0 || screen_lines == 0 {
        return Vec::new();
    }

    let alt_screen = term.mode().contains(TermMode::ALT_SCREEN);
    let history_size = if alt_screen { 0 } else { grid.history_size() };
    let first_row = -(history_size as i32);
    let last_row = screen_lines as i32 - 1;

    let mut results: Vec<SessionArtifactRecord> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut scanned_logical_lines = 0usize;

    let mut end_row = last_row;
    while end_row >= first_row && scanned_logical_lines < max_logical_lines && results.len() < max_items {
        // Walk upward to the first physical row of this soft-wrapped logical line.
        let mut start_row = end_row;
        while start_row > first_row {
            let prev = Line(start_row - 1);
            if grid[prev][Column(cols - 1)]
                .flags
                .contains(Flags::WRAPLINE)
            {
                start_row -= 1;
            } else {
                break;
            }
        }

        let mut osc8_file_paths: Vec<String> = Vec::new();
        let mut plain_text = String::new();
        let mut last_osc8_uri: Option<String> = None;
        let mut has_any_content = false;

        for row_idx in start_row..=end_row {
            let row = &grid[Line(row_idx)];
            let wrapped_to_next = row_idx < end_row
                && row[Column(cols - 1)].flags.contains(Flags::WRAPLINE);
            let leading_wide_spacer_at_end = wrapped_to_next
                && row[Column(cols - 1)]
                    .flags
                    .contains(Flags::LEADING_WIDE_CHAR_SPACER);
            let limit = if wrapped_to_next {
                if leading_wide_spacer_at_end {
                    cols - 1
                } else {
                    cols
                }
            } else {
                row_content_len(row, cols)
            };

            for col in 0..limit {
                let cell = &row[Column(col)];
                if cell
                    .flags
                    .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
                {
                    continue;
                }

                if let Some(link) = cell.hyperlink() {
                    let uri = link.uri().trim();
                    if let Some(target) = classify_osc8_uri(uri) {
                        has_any_content = true;
                        let is_new_span = last_osc8_uri.as_deref() != Some(uri);
                        if is_new_span {
                            last_osc8_uri = Some(uri.to_owned());
                            if let LinkTarget::File(file_path) = target {
                                osc8_file_paths.push(file_path);
                            }
                        }
                        // Replace OSC 8 display cells with a delimiter space in `plain_text`
                        // so truncated link labels (or web link labels) never emit duplicates.
                        if !plain_text.ends_with(' ') {
                            plain_text.push(' ');
                        }
                        continue;
                    }
                }

                last_osc8_uri = None;
                let ch = if cell.c.is_control() { ' ' } else { cell.c };
                if ch != ' ' {
                    has_any_content = true;
                }
                plain_text.push(ch);
                if let Some(zw) = cell.zerowidth() {
                    for &z in zw {
                        if !z.is_control() {
                            has_any_content = true;
                            plain_text.push(z);
                        }
                    }
                }
            }
        }

        if has_any_content {
            scanned_logical_lines += 1;

            // 1. Emit OSC 8 `file://` hyperlinks from this logical line first (exact canonical paths).
            for path in osc8_file_paths {
                if try_push_artifact(&mut results, &mut seen, max_items, path, true) {
                    return results;
                }
            }

            // 2. Emit plain-text file paths detected on the joined logical line.
            if !plain_text.trim().is_empty() {
                for path in extract_file_paths_in_line(&plain_text) {
                    if try_push_artifact(&mut results, &mut seen, max_items, path, false) {
                        return results;
                    }
                }
            }
        }

        if start_row == first_row {
            break;
        }
        end_row = start_row - 1;
    }

    results
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::embedded_terminal::vt_screen::VtScreen;

    #[test]
    fn vt_screen_extracts_wrapped_plain_paths_and_osc8_file_links_most_recent_first() {
        // Narrow 80-column screen forces soft-wrapping (`WRAPLINE`) across rows!
        let mut vt = VtScreen::new(80, 12);

        // Older line with a repeated file + OSC 8 link carrying `#L35-L56` and truncated label.
        vt.feed_bytes(
            concat!(
                "Earlier check: ",
                "\x1b]8;;file:///Users/bytedance/proj/classification/dal/internal/modelhttp/limit.go#L35-L56\x1b\\",
                "limit.go:35-56",
                "\x1b]8;;\x1b\\",
                " and also ",
                "\x1b]8;;https://github.com/OpenDotAI/modelcat/blob/main/README.md\x1b\\",
                "README.md",
                "\x1b]8;;\x1b\\",
                "\r\n",
            )
            .as_bytes(),
        );

        // Soft-wrapped line (>80 cols): `classification/dal/model_limiter/window.lua` wraps across 2 rows!
        let wrapped_line = concat!(
            "已有的模型实例配额限流：classification/dal/model_limiter/limiter.go、",
            "classification/dal/model_limiter/window.lua、",
            "classification/dal/tcc/model_rate_limit.go 及调用点 ",
            "classification/dal/internal/modelhttp/limit.go:35-56 — 在发往下游模型 HTTP\r\n"
        );
        vt.feed_bytes(wrapped_line.as_bytes());

        // Most recent line with Chinese parens + design spec + repeated earlier file to test dedup order.
        let newest_line = concat!(
            "trustlayer/internal/domain/tpm/limiter.go 与 trustlayer/internal/domain/tpm/redis_lua.go",
            "（对应设计文档 trustlayer/docs/plans/2026-09-21-moderatev2-tpm-limit/spec.md）\r\n"
        );
        vt.feed_bytes(newest_line.as_bytes());

        let artifacts = vt.extract_artifacts();
        let paths: Vec<&str> = artifacts.iter().map(|a| a.path.as_str()).collect();

        assert_eq!(
            paths,
            vec![
                // Most recent logical line first:
                "trustlayer/internal/domain/tpm/limiter.go",
                "trustlayer/internal/domain/tpm/redis_lua.go",
                "trustlayer/docs/plans/2026-09-21-moderatev2-tpm-limit/spec.md",
                // Middle soft-wrapped logical line next:
                "classification/dal/model_limiter/limiter.go",
                "classification/dal/model_limiter/window.lua",
                "classification/dal/tcc/model_rate_limit.go",
                "classification/dal/internal/modelhttp/limit.go",
                // Oldest logical line OSC 8 file link (with `#L35-L56` stripped, and NO duplicate `limit.go` or `README.md` from https link!):
                "/Users/bytedance/proj/classification/dal/internal/modelhttp/limit.go",
            ],
            "unexpected artifacts extracted: {artifacts:#?}"
        );

        // Verify metadata kinds & source.
        let spec = artifacts
            .iter()
            .find(|a| a.name == "spec.md")
            .expect("spec.md record");
        assert_eq!(spec.kind, "markdown");
        assert_eq!(spec.source, "output");

        let lua = artifacts
            .iter()
            .find(|a| a.name == "window.lua")
            .expect("window.lua record");
        assert_eq!(lua.kind, "text");
        assert_eq!(lua.source, "output");
    }

    #[test]
    fn vt_screen_extract_artifacts_scans_scrollback_deduplicates_and_accepts_osc8_any_ext() {
        let mut vt = VtScreen::new(80, 4);
        // Push earlier lines into scrollback beyond the 4-row viewport.
        vt.feed_bytes(b"first: docs/arch.md and \x1b]8;;file:///tmp/archive.custombin?v=1#L9\x1b\\bundle\x1b]8;;\x1b\\\r\n");
        for i in 0..8 {
            vt.feed_bytes(format!("noise line {i}: v0.3.1 12.3s user@foo.com foo.bar\r\n").as_bytes());
        }
        // Re-mention `docs/arch.md` on the latest line + an image path -> `docs/arch.md` moves to top!
        vt.feed_bytes(b"latest: ./docs/arch.md and /tmp/diagram.png\r\n");

        let artifacts = vt.extract_artifacts();
        let paths: Vec<&str> = artifacts.iter().map(|a| a.path.as_str()).collect();
        assert_eq!(
            paths,
            vec![
                "docs/arch.md",
                "/tmp/diagram.png",
                "/tmp/archive.custombin",
            ]
        );
        assert_eq!(artifacts[0].kind, "markdown");
        assert_eq!(artifacts[1].kind, "image");
        assert_eq!(artifacts[2].kind, "binary");
    }

    #[test]
    fn vt_screen_extract_artifacts_ignores_noisy_build_dirs_and_respects_caps() {
        let mut vt = VtScreen::new(120, 6);
        vt.feed_bytes(
            b"ignore .git/HEAD node_modules/pkg/index.js target/debug/app.rs 1.2.3.go\r\n",
        );
        vt.feed_bytes(b"keep src/a.rs src/b.rs src/c.rs\r\n");

        let capped = extract_session_artifacts_from_term(vt.term(), 10, 2);
        let paths: Vec<&str> = capped.iter().map(|a| a.path.as_str()).collect();
        assert_eq!(paths, vec!["src/a.rs", "src/b.rs"]);
    }
}
