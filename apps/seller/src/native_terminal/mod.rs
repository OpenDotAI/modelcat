//! Native macOS Metal GPU terminal engine & client VT state.

pub mod ffi;
pub mod grid;
pub mod input;
pub mod links;
pub mod palette;
pub mod search;
pub mod selection;
pub mod ws_client;

#[cfg(test)]
mod tests;

use chrono::Local;
use rand::Rng;
use std::path::PathBuf;

pub const MAX_CLIPBOARD_IMAGE_BYTES: usize = 15 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum SmartPasteAction {
    None = 0,
    ImageFile = 1,
    ImageData = 2,
    Text = 3,
}

const NATIVE_IMAGE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif",
];

/// Returns true if `raw` ends with a supported macOS bitmap image file extension.
/// Only strips `?query`/`#fragment` for URL strings (`http://`, `https://`, `file://`),
/// preserving literal `#` and `?` characters in local POSIX paths like `/Users/me/issue#42/shot.png`.
pub fn is_image_file_path(raw: &str) -> bool {
    let trimmed = raw.trim().trim_matches(|c| c == '"' || c == '\'');
    if trimmed.is_empty() || trimmed.contains('\n') || trimmed.contains('\r') {
        return false;
    }
    let lower_prefix = trimmed.to_ascii_lowercase();
    let is_url = lower_prefix.starts_with("http://")
        || lower_prefix.starts_with("https://")
        || lower_prefix.starts_with("file://");
    let candidate = if is_url {
        trimmed.split(['?', '#']).next().unwrap_or("")
    } else {
        trimmed
    };
    let base = candidate.rsplit('/').next().unwrap_or(candidate);
    let Some((_, ext)) = base.rsplit_once('.') else {
        return false;
    };
    if ext.is_empty() {
        return false;
    }
    let lower = ext.to_ascii_lowercase();
    NATIVE_IMAGE_EXTENSIONS.contains(&lower.as_str())
}

/// Returns true if `raw` is a single `http://` or `https://` URL with no whitespace.
pub fn is_single_http_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    (lower.starts_with("http://") && trimmed.len() > "http://".len())
        || (lower.starts_with("https://") && trimmed.len() > "https://".len())
}

/// Classify a macOS `NSPasteboard` smart-paste operation so Finder image copies,
/// screenshots, and browser/chat mixed-pasteboard images upload cleanly while
/// Finder non-image files (`.pdf`, `.zip`, `.md`) and copied multi-word rich text
/// never upload synthesized icons or bitmap renditions.
pub fn classify_smart_paste(
    file_urls: &[&str],
    has_image_data: bool,
    plain_text: Option<&str>,
) -> SmartPasteAction {
    let text = plain_text.unwrap_or("");
    let trimmed = text.trim();

    // 1. File URLs on pasteboard take precedence so Finder copies of image files
    //    load the full-res file, and Finder copies of non-image files (or multi-file
    //    selections) NEVER upload Finder's synthesized file-icon TIFF/PNG.
    if !file_urls.is_empty() {
        if file_urls.len() == 1 && is_image_file_path(file_urls[0]) {
            return SmartPasteAction::ImageFile;
        }
        return if !text.is_empty() {
            SmartPasteAction::Text
        } else {
            SmartPasteAction::None
        };
    }

    // 2. Direct PNG/TIFF image data (screenshots, Preview, Chrome/Feishu/WeChat Copy Image).
    if has_image_data {
        let text_is_just_image_ref = trimmed.is_empty()
            || (!trimmed.chars().any(char::is_whitespace)
                && (is_single_http_url(trimmed) || is_image_file_path(trimmed)));
        if text_is_just_image_ref {
            return SmartPasteAction::ImageData;
        }
    }

    // 3. Fallback to plain text paste.
    if !text.is_empty() {
        SmartPasteAction::Text
    } else {
        SmartPasteAction::None
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AppKitRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Convert a CSS viewport rectangle (origin at top-left, Y growing downward) into
/// macOS AppKit `NSView` frame coordinates inside a standard non-flipped `NSWindow.contentView`
/// (origin at bottom-left, Y growing upward).
pub fn css_rect_to_appkit_frame(
    content_height: f64,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> AppKitRect {
    let safe_h = if content_height.is_finite() && content_height > 0.0 {
        content_height
    } else {
        0.0
    };
    let w = if width.is_finite() && width > 0.0 {
        width
    } else {
        0.0
    };
    let h = if height.is_finite() && height > 0.0 {
        height
    } else {
        0.0
    };
    let safe_x = if x.is_finite() { x } else { 0.0 };
    let safe_y = if y.is_finite() { y } else { 0.0 };
    let flipped_y = (safe_h - safe_y - h).max(0.0);
    AppKitRect {
        x: safe_x,
        y: flipped_y,
        width: w,
        height: h,
    }
}

/// Strictly validate that a control base URL points exclusively to a local loopback address
/// (`127.0.0.1`, `localhost`, or `[::1]`) using `http`, `https`, `ws`, or `wss` with no embedded credentials.
pub fn validate_loopback_control_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("控制服务地址不能为空".into());
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| format!("无效的控制服务地址：{e}"))?;
    match parsed.scheme() {
        "http" | "https" | "ws" | "wss" => {}
        other => {
            return Err(format!("不支持的控制服务协议：{other}"));
        }
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("控制服务地址不允许包含凭据".into());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "控制服务地址缺少主机名".to_string())?;
    let is_loopback = host.eq_ignore_ascii_case("localhost")
        || host == "127.0.0.1"
        || host == "::1"
        || host == "[::1]";
    if !is_loopback {
        return Err(format!("原生终端仅允许连接本机回环地址，已拒绝：{host}"));
    }
    let port_part = parsed
        .port()
        .map(|p| format!(":{p}"))
        .unwrap_or_default();
    let host_formatted = if host == "::1" { "[::1]" } else { host };
    let path = parsed.path().trim_end_matches('/');
    Ok(format!("{}://{}{}{}", parsed.scheme(), host_formatted, port_part, path))
}

/// Save PNG clipboard bytes into `~/.modelcat/clipboard-images/paste-YYYYMMDD-HHMMSS-<rand>.png`
/// and return the created file path.
pub fn save_clipboard_png(png_bytes: &[u8]) -> Result<PathBuf, String> {
    if png_bytes.is_empty() {
        return Err("剪贴板图片为空".into());
    }
    if png_bytes.len() > MAX_CLIPBOARD_IMAGE_BYTES {
        return Err(format!(
            "剪贴板图片超出大小限制（最大 {} 字节）",
            MAX_CLIPBOARD_IMAGE_BYTES
        ));
    }
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| "无法解析用户 HOME 目录".to_string())?;
    let dir = home.join(".modelcat").join("clipboard-images");
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("无法创建剪贴板图片目录：{e}"))?;

    let stamp = Local::now().format("%Y%m%d-%H%M%S");
    let rand_suffix: u32 = rand::thread_rng().gen();
    let filename = format!("paste-{stamp}-{rand_suffix:08x}.png");
    let path = dir.join(filename);
    std::fs::write(&path, png_bytes)
        .map_err(|e| format!("写入剪贴板图片失败：{e}"))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(path)
}
