use super::terminal_api::{require_local_terminal_boundary, MaybeConnectInfo};
use crate::state::App;
use axum::{
    body::Body,
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::sync::Arc;

const TERMINAL_FILES_DEFAULT_LIMIT: usize = 250;
const TERMINAL_FILES_MAX_LIMIT: usize = 500;
const TERMINAL_FILES_STAT_MAX_PATHS: usize = 32;
const TERMINAL_FILES_STAT_MAX_PATH_LEN: usize = 4096;
const TERMINAL_IMAGE_MAX_BYTES: u64 = 20 * 1024 * 1024;
pub(super) const TERMINAL_DOWNLOAD_MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const TERMINAL_DOWNLOAD_CHUNK_BYTES: usize = 64 * 1024;
pub(super) const TERMINAL_TEXT_MAX_BYTES: usize = 512 * 1024;
const TERMINAL_TEXT_SNIFF_BYTES: usize = 8 * 1024;

#[derive(serde::Deserialize, Default)]
pub(super) struct TerminalFilesQuery {
    #[serde(default)]
    dir: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
    #[serde(default)]
    show_hidden: Option<bool>,
}

#[derive(serde::Deserialize)]
pub(super) struct TerminalFilesStatInput {
    #[serde(default)]
    paths: Vec<String>,
    #[serde(default)]
    cwd: Option<String>,
}

#[derive(serde::Serialize)]
struct TerminalFileStatItem {
    input: String,
    path: String,
    name: String,
    size: u64,
    is_image: bool,
}

#[derive(serde::Deserialize)]
pub(super) struct TerminalFileContentQuery {
    path: String,
    #[serde(default)]
    cwd: Option<String>,
}


#[derive(serde::Serialize)]
struct TerminalFileEntry {
    name: String,
    path: String,
    kind: &'static str,
    ext: String,
    size: u64,
    modified_ms: u64,
}

pub(super) fn preview_home_dir() -> Option<std::path::PathBuf> {
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .map(std::path::PathBuf::from)
}

pub(super) fn expand_tilde_path(raw: &str, home: Option<&std::path::Path>) -> std::path::PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        if let Some(h) = home {
            return h.to_path_buf();
        }
    } else if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Some(h) = home {
            return h.join(rest);
        }
    }
    std::path::PathBuf::from(trimmed)
}

pub(super) fn canonicalize_or_parent_join(path: &std::path::Path) -> std::path::PathBuf {
    if let Ok(canon) = std::fs::canonicalize(path) {
        return canon;
    }
    let mut missing_tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = path.to_path_buf();
    while let Some(name) = cur.file_name() {
        missing_tail.push(name.to_os_string());
        if !cur.pop() {
            break;
        }
        if let Ok(mut base) = std::fs::canonicalize(&cur) {
            for part in missing_tail.iter().rev() {
                base.push(part);
            }
            return base;
        }
    }
    path.to_path_buf()
}

pub fn is_forbidden_preview_path(canonical: &std::path::Path, data_dir: &std::path::Path) -> bool {
    is_forbidden_preview_path_with_home(canonical, data_dir, preview_home_dir().as_deref())
}

pub fn is_forbidden_preview_path_with_home(
    canonical: &std::path::Path,
    data_dir: &std::path::Path,
    home: Option<&std::path::Path>,
) -> bool {
    // Dotfiles matching `.env` or `.env.*` are strictly blocked except explicit template examples.
    if let Some(fname) = canonical.file_name().and_then(|n| n.to_str()) {
        let lower = fname.to_ascii_lowercase();
        if (lower == ".env" || lower.starts_with(".env."))
            && !matches!(
                lower.as_str(),
                ".env.example" | ".env.sample" | ".env.template"
            )
        {
            return true;
        }
    }

    // Explicit carve-out for ModelCat's own `clipboard-images/` directory so pasted screenshots
    // remain previewable while all other ModelCat secret/data files stay strictly blocked.
    let clipboard_raw = data_dir.join("clipboard-images");
    let clipboard_canon = canonicalize_or_parent_join(&clipboard_raw);
    let in_clipboard_images =
        canonical.starts_with(&clipboard_raw) || canonical.starts_with(&clipboard_canon);

    if !in_clipboard_images {
        let mut modelcat_roots: Vec<std::path::PathBuf> = vec![
            data_dir.to_path_buf(),
            canonicalize_or_parent_join(data_dir),
        ];
        if let Some(home) = home {
            for rel in [
                "Library/Application Support/ai.opendot.modelcat.experiment",
                "Library/Application Support/ModelCat",
                "Library/Application Support/com.modelcat.desktop",
                ".config/ai.opendot.modelcat.experiment",
                ".local/share/modelcat",
                ".channel-node",
                ".modelcat",
            ] {
                let raw = home.join(rel);
                let resolved = canonicalize_or_parent_join(&raw);
                modelcat_roots.push(raw);
                modelcat_roots.push(resolved);
            }
        }
        if modelcat_roots.iter().any(|root| canonical.starts_with(root)) {
            return true;
        }
    }

    let mut roots: Vec<std::path::PathBuf> = vec![
        std::path::PathBuf::from("/etc/shadow"),
        std::path::PathBuf::from("/etc/sudoers"),
        std::path::PathBuf::from("/private/etc/shadow"),
        std::path::PathBuf::from("/private/etc/sudoers"),
    ];
    if let Some(home) = home {
        for rel in [
            ".ssh",
            ".gnupg",
            ".aws",
            "Library/Keychains",
            ".netrc",
            ".git-credentials",
            ".kube",
            ".docker/config.json",
            ".config/gh",
            ".config/gcloud",
            ".azure",
            ".npmrc",
            ".pypirc",
            ".cargo/credentials",
            ".cargo/credentials.toml",
            ".codex/auth.json",
            ".claude/.credentials.json",
            ".claude.json",
            "Library/Cookies",
            "Library/Safari",
            "Library/Application Support/Google/Chrome",
        ] {
            let raw = home.join(rel);
            let resolved = canonicalize_or_parent_join(&raw);
            roots.push(raw);
            roots.push(resolved);
        }
    }
    roots.iter().any(|root| canonical.starts_with(root))
}

pub(super) fn open_regular_preview_file_nofollow(
    path: &std::path::Path,
) -> Result<(std::fs::File, std::fs::Metadata), (StatusCode, String)> {
    let mut open_opts = std::fs::OpenOptions::new();
    open_opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open_opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = open_opts.open(path).map_err(|err| {
        #[cfg(unix)]
        if err.raw_os_error() == Some(libc::ELOOP) {
            return (
                StatusCode::FORBIDDEN,
                "安全策略禁止读取符号链接目标".to_owned(),
            );
        }
        match err.kind() {
            std::io::ErrorKind::NotFound => (StatusCode::NOT_FOUND, "文件不存在".to_owned()),
            std::io::ErrorKind::PermissionDenied => {
                (StatusCode::FORBIDDEN, "无权读取该文件".to_owned())
            }
            _ => (StatusCode::BAD_REQUEST, format!("打开文件失败：{err}")),
        }
    })?;
    let meta = file.metadata().map_err(|err| match err.kind() {
        std::io::ErrorKind::NotFound => (StatusCode::NOT_FOUND, "文件不存在".to_owned()),
        std::io::ErrorKind::PermissionDenied => {
            (StatusCode::FORBIDDEN, "无权读取该文件".to_owned())
        }
        _ => (StatusCode::BAD_REQUEST, format!("无法读取文件信息：{err}")),
    })?;
    if !meta.is_file() {
        return Err((StatusCode::BAD_REQUEST, "目标路径不是普通文件".to_owned()));
    }
    Ok((file, meta))
}

pub(super) fn classify_preview_file(path: &std::path::Path, is_dir: bool) -> (&'static str, String) {
    if is_dir {
        return ("dir", String::new());
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let fname = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    if matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg" | "bmp" | "ico"
    ) {
        return ("image", ext);
    }

    if matches!(ext.as_str(), "md" | "mdx" | "markdown") {
        return ("markdown", ext);
    }

    // Known text basenames and prefix patterns (must run before extension match so
    // `.env.example`, `Dockerfile.prod`, `Makefile.local`, etc. are never missed).
    if matches!(
        fname.as_str(),
        "readme"
            | "license"
            | "changelog"
            | "makefile"
            | "gnumakefile"
            | "dockerfile"
            | "justfile"
            | "gemfile"
            | "procfile"
            | ".gitignore"
            | ".dockerignore"
            | ".editorconfig"
            | ".npmrc"
            | ".env"
            | ".env.example"
            | ".env.sample"
            | ".env.template"
            | ".bashrc"
            | ".bash_profile"
            | ".zshrc"
            | ".zprofile"
            | ".zshenv"
            | ".profile"
    ) || fname.starts_with("dockerfile.")
        || fname.starts_with("makefile.")
    {
        return ("text", ext);
    }

    let kind = match ext.as_str() {
        "txt" | "log" | "json" | "jsonc" | "jsonl" | "yaml" | "yml" | "toml" | "rs" | "ts"
        | "tsx" | "mts" | "cts" | "js" | "jsx" | "mjs" | "cjs" | "go" | "py" | "pyi" | "sh"
        | "bash" | "zsh" | "fish" | "css" | "scss" | "less" | "html" | "htm" | "csv" | "tsv"
        | "diff" | "patch" | "xml" | "sql" | "c" | "h" | "hh" | "cc" | "cpp" | "cxx" | "hpp"
        | "m" | "mm" | "cs" | "java" | "kt" | "kts" | "swift" | "rb" | "php" | "lua" | "ini"
        | "cfg" | "conf" | "properties" | "env" | "lock" | "proto" | "graphql" | "gql" | "vue"
        | "svelte" | "astro" | "mk" | "tf" | "hcl" | "gitignore" | "dockerignore"
        | "editorconfig" => "text",
        _ => "binary",
    };
    (kind, ext)
}

fn valid_utf8_prefix_at_boundary(buf: &[u8]) -> Option<&str> {
    match std::str::from_utf8(buf) {
        Ok(s) => Some(s),
        Err(err) if err.error_len().is_none() && err.valid_up_to() > 0 => {
            std::str::from_utf8(&buf[..err.valid_up_to()]).ok()
        }
        Err(_) => None,
    }
}

pub(super) fn is_sniffed_text_bytes(sample: &[u8]) -> bool {
    if sample.is_empty() {
        return true;
    }
    if sample.contains(&0u8) {
        return false;
    }
    if let Some(text) = valid_utf8_prefix_at_boundary(sample) {
        let mut total = 0usize;
        let mut bad_ctrl = 0usize;
        for ch in text.chars() {
            total += 1;
            let code = ch as u32;
            if code < 0x20 && !matches!(ch, '\t' | '\n' | '\r' | '\x0c' | '\x1b') {
                bad_ctrl += 1;
            }
        }
        return total > 0 && (bad_ctrl * 50) <= total;
    }
    let slice = truncate_utf8_boundary(sample);
    // Fallback for mostly printable ASCII/UTF-8 text with occasional non-UTF8 bytes:
    // require >= 95% printable ASCII and zero NULs.
    let mut printable = 0usize;
    for &b in slice {
        if matches!(b, b'\t' | b'\n' | b'\r' | 0x0c | 0x1b | 0x20..=0x7e) {
            printable += 1;
        }
    }
    !slice.is_empty() && (printable * 100) >= (slice.len() * 95)
}

fn image_mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        _ => "application/octet-stream",
    }
}

pub(super) fn percent_encode_header_value(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for &b in input.as_bytes() {
        let safe = b.is_ascii_alphanumeric()
            || matches!(b, b'-' | b'_' | b'.' | b'~' | b'/');
        if safe {
            out.push(b as char);
        } else {
            use std::fmt::Write;
            let _ = write!(out, "%{:02X}", b);
        }
    }
    out
}

const MAX_DOWNLOAD_FILENAME_BYTES: usize = 220;

fn truncate_utf8_to_bytes(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

pub(super) fn sanitize_download_filename(raw: &str) -> String {
    // Strip path separators by taking the last non-empty segment, then remove control chars.
    let base = raw
        .rsplit(|c| c == '/' || c == '\\')
        .find(|seg| !seg.is_empty())
        .unwrap_or("");
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '/' | '\\'))
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return "download".to_owned();
    }
    if trimmed.len() <= MAX_DOWNLOAD_FILENAME_BYTES {
        return trimmed.to_owned();
    }
    // Preserve extension while truncating stem cleanly on UTF-8 byte boundary so NAME_MAX (255) is respected.
    if let Some(dot) = trimmed.rfind('.') {
        if dot > 0 && dot + 1 < trimmed.len() {
            let ext = &trimmed[dot..];
            if ext.len() <= 32 {
                let stem_budget = MAX_DOWNLOAD_FILENAME_BYTES.saturating_sub(ext.len());
                let stem = truncate_utf8_to_bytes(&trimmed[..dot], stem_budget).trim_end();
                if !stem.is_empty() && stem != "." && stem != ".." {
                    return format!("{stem}{ext}");
                }
            }
        }
    }
    let fallback = truncate_utf8_to_bytes(trimmed, MAX_DOWNLOAD_FILENAME_BYTES).trim();
    if fallback.is_empty() || fallback == "." || fallback == ".." {
        "download".to_owned()
    } else {
        fallback.to_owned()
    }
}

pub(super) fn build_download_content_disposition(raw_filename: &str) -> String {
    let clean = sanitize_download_filename(raw_filename);

    let (stem, ext) = match clean.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && !e.is_empty() => (s, Some(e)),
        _ => (clean.as_str(), None),
    };
    let stem_has_ascii_alnum = stem.chars().any(|c| c.is_ascii_alphanumeric());
    let ascii_fallback = if stem_has_ascii_alnum {
        let mapped: String = clean
            .chars()
            .map(|c| {
                if c.is_ascii()
                    && !c.is_ascii_control()
                    && !matches!(c, '"' | '\\' | '/' | ';' | '%')
                {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let trimmed = mapped.trim().trim_matches('.');
        if trimmed.is_empty() {
            "download".to_owned()
        } else {
            trimmed.to_owned()
        }
    } else if let Some(ext_raw) = ext {
        let safe_ext: String = ext_raw
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .take(16)
            .collect();
        if safe_ext.is_empty() {
            "download".to_owned()
        } else {
            format!("download.{safe_ext}")
        }
    } else {
        "download".to_owned()
    };

    let mut encoded = String::with_capacity(clean.len());
    for &b in clean.as_bytes() {
        let safe = b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~');
        if safe {
            encoded.push(b as char);
        } else {
            use std::fmt::Write;
            let _ = write!(encoded, "%{:02X}", b);
        }
    }

    format!("attachment; filename=\"{ascii_fallback}\"; filename*=UTF-8''{encoded}")
}

fn truncate_utf8_boundary(buf: &[u8]) -> &[u8] {
    if buf.is_empty() {
        return buf;
    }
    match std::str::from_utf8(buf) {
        Ok(_) => buf,
        Err(err) => {
            if err.error_len().is_none() && err.valid_up_to() > 0 {
                return &buf[..err.valid_up_to()];
            }
            // Fallback: if invalid bytes exist earlier in the file, still trim a genuine
            // incomplete trailing multi-byte sequence while never shrinking to empty.
            let mut end = buf.len();
            let mut back = 0usize;
            while end > 0 && back < 4 && (buf[end - 1] & 0b1100_0000) == 0b1000_0000 {
                end -= 1;
                back += 1;
            }
            if end > 0 {
                let lead = buf[end - 1];
                let expected_len = if (lead & 0b1110_0000) == 0b1100_0000 {
                    2
                } else if (lead & 0b1111_0000) == 0b1110_0000 {
                    3
                } else if (lead & 0b1111_1000) == 0b1111_0000 {
                    4
                } else {
                    1
                };
                if expected_len > 1 && 1 + back < expected_len && end - 1 > 0 {
                    return &buf[..end - 1];
                }
            }
            buf
        }
    }
}

pub(super) async fn terminal_files_list(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Query(query): Query<TerminalFilesQuery>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let limit = query
        .limit
        .unwrap_or(TERMINAL_FILES_DEFAULT_LIMIT)
        .clamp(1, TERMINAL_FILES_MAX_LIMIT);
    let show_hidden = query.show_hidden.unwrap_or(false);
    let raw_dir = query.dir.unwrap_or_default();
    let data_dir = app.data_dir_path();

    let res = tokio::task::spawn_blocking(move || -> Result<Value, (StatusCode, String)> {
        let home = preview_home_dir();
        let target = if raw_dir.trim().is_empty() {
            home.clone()
                .or_else(|| std::env::current_dir().ok())
                .ok_or_else(|| (StatusCode::BAD_REQUEST, "无法解析默认主目录".to_owned()))?
        } else {
            expand_tilde_path(&raw_dir, home.as_deref())
        };
        let canonical = std::fs::canonicalize(&target).map_err(|err| match err.kind() {
            std::io::ErrorKind::NotFound => (StatusCode::NOT_FOUND, "目录不存在".to_owned()),
            std::io::ErrorKind::PermissionDenied => {
                (StatusCode::FORBIDDEN, "无权访问该目录".to_owned())
            }
            _ => (StatusCode::BAD_REQUEST, format!("无法打开目录：{err}")),
        })?;
        if is_forbidden_preview_path(&canonical, &data_dir) {
            return Err((
                StatusCode::FORBIDDEN,
                "安全策略禁止浏览此敏感目录".to_owned(),
            ));
        }
        let meta = std::fs::metadata(&canonical).map_err(|err| match err.kind() {
            std::io::ErrorKind::NotFound => (StatusCode::NOT_FOUND, "目录不存在".to_owned()),
            std::io::ErrorKind::PermissionDenied => {
                (StatusCode::FORBIDDEN, "无权访问该目录".to_owned())
            }
            _ => (StatusCode::BAD_REQUEST, format!("无法读取目录信息：{err}")),
        })?;
        if !meta.is_dir() {
            return Err((StatusCode::BAD_REQUEST, "目标路径不是目录".to_owned()));
        }

        let read_dir = std::fs::read_dir(&canonical).map_err(|err| match err.kind() {
            std::io::ErrorKind::PermissionDenied => {
                (StatusCode::FORBIDDEN, "无权读取该目录内容".to_owned())
            }
            _ => (StatusCode::BAD_REQUEST, format!("无法读取目录内容：{err}")),
        })?;

        let mut entries: Vec<TerminalFileEntry> = Vec::new();
        for item in read_dir {
            let Ok(entry) = item else { continue };
            let name = entry.file_name().to_string_lossy().into_owned();
            if !show_hidden && name.starts_with('.') {
                continue;
            }
            let entry_path = entry.path();
            if is_forbidden_preview_path(&entry_path, &data_dir) {
                continue;
            }
            let Ok(entry_meta) = std::fs::metadata(&entry_path) else {
                continue;
            };
            let Ok(entry_canon) = std::fs::canonicalize(&entry_path) else {
                continue;
            };
            if is_forbidden_preview_path(&entry_canon, &data_dir) {
                continue;
            }
            let is_dir = entry_meta.is_dir();
            let (kind, ext) = classify_preview_file(&entry_path, is_dir);
            let size = if is_dir { 0 } else { entry_meta.len() };
            let modified_ms = entry_meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
                .unwrap_or(0);
            entries.push(TerminalFileEntry {
                name,
                path: entry_path.to_string_lossy().into_owned(),
                kind,
                ext,
                size,
                modified_ms,
            });
        }

        entries.sort_by(|a, b| {
            let a_dir = a.kind == "dir";
            let b_dir = b.kind == "dir";
            b_dir
                .cmp(&a_dir)
                .then_with(|| b.modified_ms.cmp(&a.modified_ms))
                .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
        });
        entries.truncate(limit);

        let parent = canonical
            .parent()
            .filter(|p| !is_forbidden_preview_path(p, &data_dir))
            .map(|p| p.to_string_lossy().into_owned());

        Ok(json!({
            "dir": canonical.to_string_lossy().into_owned(),
            "parent": parent,
            "entries": entries,
        }))
    })
    .await;

    match res {
        Ok(Ok(payload)) => ([("cache-control", "no-store")], Json(payload)).into_response(),
        Ok(Err((status, msg))) => (status, Json(json!({ "error": msg }))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("读取目录任务失败：{err}") })),
        )
            .into_response(),
    }
}

pub(super) async fn terminal_files_stat(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Json(input): Json<TerminalFilesStatInput>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }

    let raw_paths = input.paths;
    let raw_cwd = input.cwd.unwrap_or_default();
    let data_dir = app.data_dir_path();

    let res = tokio::task::spawn_blocking(move || -> Vec<TerminalFileStatItem> {
        let home = preview_home_dir();
        let cwd_base = if !raw_cwd.trim().is_empty() {
            Some(expand_tilde_path(&raw_cwd, home.as_deref()))
        } else {
            None
        };
        let mut seen_inputs = std::collections::HashSet::new();
        let mut existing = Vec::new();

        for raw in raw_paths.into_iter().take(TERMINAL_FILES_STAT_MAX_PATHS) {
            let trimmed = raw.trim();
            if trimmed.is_empty()
                || trimmed.len() > TERMINAL_FILES_STAT_MAX_PATH_LEN
                || trimmed.chars().any(char::is_control)
            {
                continue;
            }
            if !seen_inputs.insert(trimmed.to_owned()) {
                continue;
            }
            let expanded = expand_tilde_path(trimmed, home.as_deref());
            let candidate = if expanded.is_relative() {
                let Some(base) = cwd_base.as_ref() else {
                    continue;
                };
                base.join(expanded)
            } else {
                expanded
            };
            let Ok(canonical) = std::fs::canonicalize(&candidate) else {
                continue;
            };
            if is_forbidden_preview_path(&canonical, &data_dir) {
                continue;
            }
            let Ok(meta) = std::fs::symlink_metadata(&canonical) else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let canonical_str = canonical.to_string_lossy().into_owned();
            let name = canonical
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| canonical_str.clone());
            let (kind, _ext) = classify_preview_file(&canonical, false);
            existing.push(TerminalFileStatItem {
                input: raw,
                path: canonical_str,
                name,
                size: meta.len(),
                is_image: kind == "image",
            });
        }
        existing
    })
    .await;

    match res {
        Ok(existing) => (
            [("cache-control", "no-store")],
            Json(json!({ "existing": existing })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("检查文件状态任务失败：{err}") })),
        )
            .into_response(),
    }
}

enum PreviewFilePayload {
    Image {
        bytes: Vec<u8>,
        mime: &'static str,
        is_svg: bool,
        canonical_path: String,
        size: u64,
    },
    Json(Value),
}

pub(super) async fn terminal_file_content(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Query(query): Query<TerminalFileContentQuery>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let raw_path = query.path.trim().to_owned();
    if raw_path.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "缺少文件路径参数" })),
        )
            .into_response();
    }
    let raw_cwd = query.cwd.unwrap_or_default();
    let data_dir = app.data_dir_path();

    let res =
        tokio::task::spawn_blocking(move || -> Result<PreviewFilePayload, (StatusCode, String)> {
            let home = preview_home_dir();
            let expanded = expand_tilde_path(&raw_path, home.as_deref());
            let candidate = if expanded.is_relative() && !raw_cwd.trim().is_empty() {
                expand_tilde_path(&raw_cwd, home.as_deref()).join(expanded)
            } else {
                expanded
            };
            let canonical = std::fs::canonicalize(&candidate).map_err(|err| match err.kind() {
                std::io::ErrorKind::NotFound => (StatusCode::NOT_FOUND, "文件不存在".to_owned()),
                std::io::ErrorKind::PermissionDenied => {
                    (StatusCode::FORBIDDEN, "无权访问该文件".to_owned())
                }
                _ => (StatusCode::BAD_REQUEST, format!("无法解析文件路径：{err}")),
            })?;
            if is_forbidden_preview_path(&canonical, &data_dir) {
                return Err((
                    StatusCode::FORBIDDEN,
                    "安全策略禁止预览此敏感文件".to_owned(),
                ));
            }
            let (file, meta) = open_regular_preview_file_nofollow(&canonical)?;
            let size = meta.len();
            let canonical_path = canonical.to_string_lossy().into_owned();
            let name = canonical
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| canonical_path.clone());
            let (kind, ext) = classify_preview_file(&canonical, false);

            if kind == "image" {
                use std::io::Read;
                if size > TERMINAL_IMAGE_MAX_BYTES {
                    return Err((
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "图片大小超过 20 MiB 预览限制".to_owned(),
                    ));
                }
                let mut bytes = Vec::with_capacity(size.min(TERMINAL_IMAGE_MAX_BYTES) as usize);
                file.take(TERMINAL_IMAGE_MAX_BYTES + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|err| match err.kind() {
                        std::io::ErrorKind::PermissionDenied => {
                            (StatusCode::FORBIDDEN, "无权读取图片文件".to_owned())
                        }
                        _ => (StatusCode::BAD_REQUEST, format!("读取图片失败：{err}")),
                    })?;
                if bytes.len() as u64 > TERMINAL_IMAGE_MAX_BYTES {
                    return Err((
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "图片大小超过 20 MiB 预览限制".to_owned(),
                    ));
                }
                let actual_size = bytes.len() as u64;
                return Ok(PreviewFilePayload::Image {
                    bytes,
                    mime: image_mime_for_ext(&ext),
                    is_svg: ext == "svg",
                    canonical_path,
                    size: actual_size,
                });
            }

            if kind == "markdown" || kind == "text" {
                use std::io::Read;
                let mut buf = Vec::with_capacity(size.min(TERMINAL_TEXT_MAX_BYTES as u64) as usize);
                file.take((TERMINAL_TEXT_MAX_BYTES as u64) + 1)
                    .read_to_end(&mut buf)
                    .map_err(|err| (StatusCode::BAD_REQUEST, format!("读取文件失败：{err}")))?;
                let truncated =
                    buf.len() > TERMINAL_TEXT_MAX_BYTES || size > TERMINAL_TEXT_MAX_BYTES as u64;
                if buf.len() > TERMINAL_TEXT_MAX_BYTES {
                    buf.truncate(TERMINAL_TEXT_MAX_BYTES);
                }
                let valid_slice = if truncated {
                    truncate_utf8_boundary(&buf)
                } else {
                    &buf[..]
                };
                let content = String::from_utf8_lossy(valid_slice).into_owned();
                return Ok(PreviewFilePayload::Json(json!({
                    "path": canonical_path,
                    "name": name,
                    "kind": kind,
                    "size": size,
                    "truncated": truncated,
                    "content": content,
                })));
            }

            // Unknown extension fallback: for small non-image files (<= 512 KiB), sniff up to
            // the first 8 KiB for NUL bytes / UTF-8 text instead of prematurely rejecting as binary.
            if size <= TERMINAL_TEXT_MAX_BYTES as u64 {
                use std::io::Read;
                let mut probe = Vec::with_capacity(size.min(TERMINAL_TEXT_SNIFF_BYTES as u64) as usize);
                let mut reader = file;
                reader
                    .by_ref()
                    .take(TERMINAL_TEXT_SNIFF_BYTES as u64)
                    .read_to_end(&mut probe)
                    .map_err(|err| (StatusCode::BAD_REQUEST, format!("读取文件失败：{err}")))?;
                if is_sniffed_text_bytes(&probe) {
                    let remaining_cap = (TERMINAL_TEXT_MAX_BYTES + 1).saturating_sub(probe.len());
                    if remaining_cap > 0 {
                        reader
                            .take(remaining_cap as u64)
                            .read_to_end(&mut probe)
                            .map_err(|err| (StatusCode::BAD_REQUEST, format!("读取文件失败：{err}")))?;
                    }
                    let truncated = probe.len() > TERMINAL_TEXT_MAX_BYTES
                        || size > TERMINAL_TEXT_MAX_BYTES as u64;
                    if probe.len() > TERMINAL_TEXT_MAX_BYTES {
                        probe.truncate(TERMINAL_TEXT_MAX_BYTES);
                    }
                    let valid_slice = if truncated {
                        truncate_utf8_boundary(&probe)
                    } else {
                        &probe[..]
                    };
                    let content = String::from_utf8_lossy(valid_slice).into_owned();
                    return Ok(PreviewFilePayload::Json(json!({
                        "path": canonical_path,
                        "name": name,
                        "kind": "text",
                        "lang": "text",
                        "size": size,
                        "truncated": truncated,
                        "content": content,
                    })));
                }
            }

            Ok(PreviewFilePayload::Json(json!({
                "path": canonical_path,
                "name": name,
                "kind": "binary",
                "size": size,
                "truncated": false,
                "content": Value::Null,
            })))
        })
        .await;

    match res {
        Ok(Ok(PreviewFilePayload::Image {
            bytes,
            mime,
            is_svg,
            canonical_path,
            size,
        })) => {
            let mut builder = Response::builder()
                .status(StatusCode::OK)
                .header(axum::http::header::CONTENT_TYPE, mime)
                .header(axum::http::header::CACHE_CONTROL, "no-store")
                .header("x-content-type-options", "nosniff")
                .header(
                    "x-modelcat-file-path",
                    percent_encode_header_value(&canonical_path),
                )
                .header("x-modelcat-file-size", size.to_string());
            if is_svg {
                builder = builder.header(
                    "content-security-policy",
                    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
                );
            }
            builder
                .body(Body::from(bytes))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }
        Ok(Ok(PreviewFilePayload::Json(payload))) => {
            ([("cache-control", "no-store")], Json(payload)).into_response()
        }
        Ok(Err((status, msg))) => (status, Json(json!({ "error": msg }))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("读取文件任务失败：{err}") })),
        )
            .into_response(),
    }
}

pub(super) async fn terminal_file_download(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Query(query): Query<TerminalFileContentQuery>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let raw_path = query.path.trim().to_owned();
    if raw_path.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "缺少文件路径参数" })),
        )
            .into_response();
    }
    if raw_path.len() > TERMINAL_FILES_STAT_MAX_PATH_LEN || raw_path.chars().any(char::is_control) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "文件路径包含非法字符或超出长度限制" })),
        )
            .into_response();
    }
    let raw_cwd = query.cwd.unwrap_or_default();
    if raw_cwd.len() > TERMINAL_FILES_STAT_MAX_PATH_LEN || raw_cwd.chars().any(char::is_control) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "工作目录参数包含非法字符或超出长度限制" })),
        )
            .into_response();
    }
    let data_dir = app.data_dir_path();

    let open_res = tokio::task::spawn_blocking(
        move || -> Result<(std::fs::File, u64, String), (StatusCode, String)> {
            let home = preview_home_dir();
            let expanded = expand_tilde_path(&raw_path, home.as_deref());
            let candidate = if expanded.is_relative() && !raw_cwd.trim().is_empty() {
                expand_tilde_path(&raw_cwd, home.as_deref()).join(expanded)
            } else {
                expanded
            };
            let canonical = std::fs::canonicalize(&candidate).map_err(|err| match err.kind() {
                std::io::ErrorKind::NotFound => (StatusCode::NOT_FOUND, "文件不存在".to_owned()),
                std::io::ErrorKind::PermissionDenied => {
                    (StatusCode::FORBIDDEN, "无权访问该文件".to_owned())
                }
                _ => (StatusCode::BAD_REQUEST, format!("无法解析文件路径：{err}")),
            })?;
            if is_forbidden_preview_path(&canonical, &data_dir) {
                return Err((
                    StatusCode::FORBIDDEN,
                    "安全策略禁止下载此敏感文件".to_owned(),
                ));
            }
            let (file, meta) = open_regular_preview_file_nofollow(&canonical)?;
            let size = meta.len();
            if size > TERMINAL_DOWNLOAD_MAX_BYTES {
                return Err((
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "文件大小超过 2 GiB 下载限制".to_owned(),
                ));
            }
            let name = canonical
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "download".to_owned());
            Ok((file, size, name))
        },
    )
    .await;

    let (std_file, size, name) = match open_res {
        Ok(Ok(ok)) => ok,
        Ok(Err((status, msg))) => return (status, Json(json!({ "error": msg }))).into_response(),
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("准备下载文件任务失败：{err}") })),
            )
                .into_response();
        }
    };

    let async_file = tokio::fs::File::from_std(std_file);
    let stream = futures_util::stream::try_unfold(
        (async_file, size),
        |(mut file, remaining)| async move {
            use tokio::io::AsyncReadExt;
            if remaining == 0 {
                return Ok::<_, std::io::Error>(None);
            }
            let chunk_cap = remaining.min(TERMINAL_DOWNLOAD_CHUNK_BYTES as u64) as usize;
            let mut buf = vec![0u8; chunk_cap];
            let n = file.read(&mut buf).await?;
            if n == 0 {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "source file truncated during download stream",
                ));
            }
            buf.truncate(n);
            let next_remaining = remaining.saturating_sub(n as u64);
            Ok(Some((axum::body::Bytes::from(buf), (file, next_remaining))))
        },
    );

    let disposition = build_download_content_disposition(&name);
    Response::builder()
        .status(StatusCode::OK)
        .header(
            axum::http::header::CONTENT_TYPE,
            "application/octet-stream",
        )
        .header(axum::http::header::CONTENT_LENGTH, size.to_string())
        .header(axum::http::header::CONTENT_DISPOSITION, disposition)
        .header(axum::http::header::CACHE_CONTROL, "no-store")
        .header("x-content-type-options", "nosniff")
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}
