use super::terminal_api::{require_local_terminal_boundary, MaybeConnectInfo};
use crate::state::App;
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::json;
use std::sync::Arc;

const TERMINAL_CLIPBOARD_IMAGE_MAX_BYTES: usize = 15 * 1024 * 1024;


#[derive(serde::Deserialize)]
struct TerminalClipboardImageInput {
    data_base64: String,
    #[serde(default)]
    #[allow(dead_code)]
    mime: Option<String>,
    #[serde(default)]
    #[allow(dead_code)]
    filename: Option<String>,
}


pub(super) const CLIPBOARD_IMAGE_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(7 * 24 * 3600);
const CLIPBOARD_IMAGE_MAX_FILES: usize = 64;
const CLIPBOARD_IMAGE_MAX_TOTAL_BYTES: u64 = 256 * 1024 * 1024;

fn prune_clipboard_images_dir(dir: &std::path::Path, keep_name: Option<&str>) {
    prune_clipboard_images_dir_with_limits(
        dir,
        keep_name,
        std::time::SystemTime::now(),
        CLIPBOARD_IMAGE_MAX_AGE,
        CLIPBOARD_IMAGE_MAX_FILES,
        CLIPBOARD_IMAGE_MAX_TOTAL_BYTES,
    );
}

pub(super) fn prune_clipboard_images_dir_with_limits(
    dir: &std::path::Path,
    keep_name: Option<&str>,
    now: std::time::SystemTime,
    max_age: std::time::Duration,
    max_files: usize,
    max_total_bytes: u64,
) {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return;
    };
    let mut kept_files: Vec<(std::time::SystemTime, String, std::path::PathBuf, u64)> = Vec::new();
    let mut total_bytes: u64 = 0;

    for entry in read_dir.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let is_paste = name.starts_with("paste-");
        let is_tmp = name.starts_with(".tmp-");
        if !is_paste && !is_tmp {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let modified = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
        let is_keep = keep_name == Some(name.as_str());
        let expired = !is_keep
            && now
                .duration_since(modified)
                .is_ok_and(|age| age > max_age);
        if expired {
            let _ = std::fs::remove_file(&path);
            continue;
        }
        if is_paste {
            let size = meta.len();
            total_bytes = total_bytes.saturating_add(size);
            kept_files.push((modified, name, path, size));
        }
    }

    if kept_files.len() <= max_files && total_bytes <= max_total_bytes {
        return;
    }
    // Sort oldest first; tie-break by filename for deterministic pruning.
    kept_files.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let mut remaining_count = kept_files.len();
    for (_modified, name, path, size) in kept_files {
        if remaining_count <= max_files && total_bytes <= max_total_bytes {
            break;
        }
        if keep_name == Some(name.as_str()) {
            continue;
        }
        if std::fs::remove_file(&path).is_ok() {
            remaining_count = remaining_count.saturating_sub(1);
            total_bytes = total_bytes.saturating_sub(size);
        }
    }
}


fn detect_clipboard_image_magic(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        return Some(("png", "image/png"));
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some(("jpg", "image/jpeg"));
    }
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return Some(("gif", "image/gif"));
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(("webp", "image/webp"));
    }
    None
}


pub(super) async fn terminal_clipboard_image(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    body: axum::body::Bytes,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }

    let content_type = headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or("").trim().to_ascii_lowercase())
        .unwrap_or_default();
    let is_raw_binary =
        content_type.starts_with("image/") || content_type == "application/octet-stream";

    let dir = app.data_dir_path().join("clipboard-images");
    let save_res = tokio::task::spawn_blocking(
        move || -> Result<(String, String, usize, &'static str), (StatusCode, String)> {
            let image_bytes: axum::body::Bytes = if is_raw_binary {
                if body.is_empty() {
                    return Err((StatusCode::BAD_REQUEST, "剪贴板图片内容为空".to_owned()));
                }
                if body.len() > TERMINAL_CLIPBOARD_IMAGE_MAX_BYTES {
                    return Err((
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "剪贴板图片超过 15 MiB 大小限制".to_owned(),
                    ));
                }
                body
            } else {
                let input: TerminalClipboardImageInput = serde_json::from_slice(&body)
                    .map_err(|_| (StatusCode::BAD_REQUEST, "无效的剪贴板图片请求".to_owned()))?;
                let raw_b64 = input.data_base64.trim();
                let payload_b64 = if let Some((_, rest)) = raw_b64.split_once(";base64,") {
                    rest.trim()
                } else {
                    raw_b64
                };
                if payload_b64.is_empty() {
                    return Err((StatusCode::BAD_REQUEST, "剪贴板图片内容为空".to_owned()));
                }
                // 15 MiB decoded is 20,971,520 base64 chars; allow a little whitespace slack before decode.
                if payload_b64.len() > 22 * 1024 * 1024 {
                    return Err((
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "剪贴板图片超过 15 MiB 大小限制".to_owned(),
                    ));
                }
                let compact: String = payload_b64
                    .chars()
                    .filter(|c| !c.is_ascii_whitespace())
                    .collect();
                let decoded = B64.decode(compact.as_bytes()).map_err(|_| {
                    (StatusCode::BAD_REQUEST, "无效的 Base64 图片数据".to_owned())
                })?;
                if decoded.is_empty() {
                    return Err((StatusCode::BAD_REQUEST, "剪贴板图片内容为空".to_owned()));
                }
                if decoded.len() > TERMINAL_CLIPBOARD_IMAGE_MAX_BYTES {
                    return Err((
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "剪贴板图片超过 15 MiB 大小限制".to_owned(),
                    ));
                }
                axum::body::Bytes::from(decoded)
            };

            let Some((ext, mime)) = detect_clipboard_image_magic(&image_bytes) else {
                return Err((
                    StatusCode::BAD_REQUEST,
                    "仅支持有效的 PNG、JPEG、GIF 或 WEBP 图片".to_owned(),
                ));
            };

            use rand::RngCore;
            use std::io::Write;
            std::fs::create_dir_all(&dir).map_err(|err| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("保存剪贴板图片失败：{err}"),
                )
            })?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
            }
            let ts = chrono::Local::now().format("%Y%m%d-%H%M%S");
            let mut rnd = [0u8; 3];
            rand::rngs::OsRng.fill_bytes(&mut rnd);
            let hex = format!("{:02x}{:02x}{:02x}", rnd[0], rnd[1], rnd[2]);
            let name = format!("paste-{ts}-{hex}.{ext}");
            let tmp_path = dir.join(format!(".tmp-{name}"));
            let final_path = dir.join(&name);

            let write_res = (|| -> Result<(), std::io::Error> {
                let mut file = std::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&tmp_path)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = file.set_permissions(std::fs::Permissions::from_mode(0o600));
                }
                file.write_all(&image_bytes)?;
                file.flush()?;
                drop(file);
                std::fs::rename(&tmp_path, &final_path)?;
                Ok(())
            })();

            if let Err(err) = write_res {
                let _ = std::fs::remove_file(&tmp_path);
                return Err((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("保存剪贴板图片失败：{err}"),
                ));
            }

            prune_clipboard_images_dir(&dir, Some(&name));

            Ok((
                final_path.to_string_lossy().into_owned(),
                name,
                image_bytes.len(),
                mime,
            ))
        },
    )
    .await;

    match save_res {
        Ok(Ok((path, name, size, mime))) => (
            StatusCode::CREATED,
            [("cache-control", "no-store")],
            Json(json!({
                "path": path,
                "name": name,
                "size": size,
                "mime": mime,
            })),
        )
            .into_response(),
        Ok(Err((status, msg))) => (status, Json(json!({ "error": msg }))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("保存剪贴板图片任务失败：{err}") })),
        )
            .into_response(),
    }
}
