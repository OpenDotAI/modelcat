//! Open Terminal Preview files in a configurable external editor (local files via
//! macOS LaunchServices `/usr/bin/open`, SSH remote files via Remote-SSH URI schemes
//! or bounded local temporary copy fallback), persisted in `editor-settings.json`.

use super::downloads::sanitize_download_file_name;
use super::host_commands::resolve_local_workspace_endpoint;
use crate::vm;
use anyhow::{Context, Result};
use channel_node::local_host::{LocalHostState, TargetMode};
use channel_node::native_terminal::validate_loopback_control_url;
use channel_node::ssh_tunnel::{SshHostProfile, SshTunnelManager};
use serde::{Deserialize, Serialize};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, OnceLock};
use tauri::Manager;
use tokio::io::AsyncWriteExt;

pub(super) const EDITOR_SETTINGS_FILE: &str = "editor-settings.json";
const DEFAULT_EDITOR_ID: &str = "system";
const MAX_CUSTOM_APP_LEN: usize = 256;
const MAX_EXTERNAL_PATH_LEN: usize = 4096;
const MAX_REMOTE_COPY_BYTES: u64 = 64 * 1024 * 1024; // 64 MiB
const MAX_ERROR_BODY_BYTES: usize = 8 * 1024;

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExternalEditorSettings {
    #[serde(default)]
    pub editor_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_app: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalEditorOption {
    pub id: String,
    pub label: String,
    pub installed: bool,
    pub supports_remote_ssh: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalEditorInfo {
    pub editor_id: String,
    pub editor_label: String,
    pub custom_app: Option<String>,
    pub available_editors: Vec<ExternalEditorOption>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenExternalFileResult {
    pub mode: String,
    pub editor_label: String,
    pub target_display: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RemoteUriKind {
    VscodeFamily(&'static str),
    Zed,
}

#[derive(Debug, Clone, Copy)]
struct EditorPreset {
    id: &'static str,
    label: &'static str,
    bundle_name: Option<&'static str>,
    open_app_name: Option<&'static str>,
    remote_uri: Option<RemoteUriKind>,
}

const EDITOR_PRESETS: &[EditorPreset] = &[
    EditorPreset {
        id: "system",
        label: "系统默认应用",
        bundle_name: None,
        open_app_name: None,
        remote_uri: None,
    },
    EditorPreset {
        id: "cursor",
        label: "Cursor",
        bundle_name: Some("Cursor.app"),
        open_app_name: Some("Cursor"),
        remote_uri: Some(RemoteUriKind::VscodeFamily("cursor")),
    },
    EditorPreset {
        id: "vscode",
        label: "VS Code",
        bundle_name: Some("Visual Studio Code.app"),
        open_app_name: Some("Visual Studio Code"),
        remote_uri: Some(RemoteUriKind::VscodeFamily("vscode")),
    },
    EditorPreset {
        id: "antigravity",
        label: "Antigravity",
        bundle_name: Some("Antigravity.app"),
        open_app_name: Some("Antigravity"),
        remote_uri: Some(RemoteUriKind::VscodeFamily("antigravity")),
    },
    EditorPreset {
        id: "zed",
        label: "Zed",
        bundle_name: Some("Zed.app"),
        open_app_name: Some("Zed"),
        remote_uri: Some(RemoteUriKind::Zed),
    },
    EditorPreset {
        id: "sublime",
        label: "Sublime Text",
        bundle_name: Some("Sublime Text.app"),
        open_app_name: Some("Sublime Text"),
        remote_uri: None,
    },
    EditorPreset {
        id: "xcode",
        label: "Xcode",
        bundle_name: Some("Xcode.app"),
        open_app_name: Some("Xcode"),
        remote_uri: None,
    },
    EditorPreset {
        id: "custom",
        label: "自定义应用",
        bundle_name: None,
        open_app_name: None,
        remote_uri: None,
    },
];

fn find_preset(id: &str) -> Option<&'static EditorPreset> {
    EDITOR_PRESETS.iter().find(|p| p.id == id)
}

fn is_macos_bundle_installed(bundle_name: &str) -> bool {
    #[cfg(target_os = "macos")]
    {
        if Path::new("/Applications").join(bundle_name).exists() {
            return true;
        }
        if let Some(home) = std::env::var_os("HOME").filter(|v| !v.is_empty()) {
            if PathBuf::from(home)
                .join("Applications")
                .join(bundle_name)
                .exists()
            {
                return true;
            }
        }
        false
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = bundle_name;
        false
    }
}

fn available_editor_options() -> Vec<ExternalEditorOption> {
    EDITOR_PRESETS
        .iter()
        .map(|preset| {
            let installed = match preset.bundle_name {
                Some(bundle) => is_macos_bundle_installed(bundle),
                None => true,
            };
            ExternalEditorOption {
                id: preset.id.to_owned(),
                label: preset.label.to_owned(),
                installed,
                supports_remote_ssh: preset.remote_uri.is_some(),
            }
        })
        .collect()
}

fn editor_settings_path(app: &tauri::AppHandle) -> Result<PathBuf> {
    if let Ok(dir) = app.path().app_data_dir() {
        return Ok(dir.join(EDITOR_SETTINGS_FILE));
    }
    Ok(app.path().app_config_dir()?.join(EDITOR_SETTINGS_FILE))
}

pub(super) fn validate_custom_app_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("自定义应用名称不能为空".into());
    }
    if trimmed.len() > MAX_CUSTOM_APP_LEN {
        return Err(format!(
            "自定义应用名称过长（最多 {} 字节）",
            MAX_CUSTOM_APP_LEN
        ));
    }
    if trimmed.chars().any(|c| c.is_control() || c == '\0') {
        return Err("自定义应用名称包含非法控制字符".into());
    }
    if trimmed.starts_with('-') {
        return Err("自定义应用名称不能以短横线开头".into());
    }
    Ok(trimmed.to_owned())
}

pub(super) fn validate_editor_settings(
    editor_id: &str,
    custom_app: Option<&str>,
) -> Result<ExternalEditorSettings, String> {
    let normalized_id = editor_id.trim().to_ascii_lowercase();
    let effective_id = if normalized_id.is_empty() {
        DEFAULT_EDITOR_ID.to_owned()
    } else {
        normalized_id
    };

    if find_preset(&effective_id).is_none() {
        return Err(format!("不支持的外部编辑器类型：{effective_id}"));
    }

    if effective_id == "custom" {
        let raw_custom = custom_app.unwrap_or("");
        let valid_app = validate_custom_app_name(raw_custom)?;
        Ok(ExternalEditorSettings {
            editor_id: effective_id,
            custom_app: Some(valid_app),
        })
    } else {
        let preserved_custom = match custom_app.map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => Some(validate_custom_app_name(raw)?),
            None => None,
        };
        Ok(ExternalEditorSettings {
            editor_id: effective_id,
            custom_app: preserved_custom,
        })
    }
}

pub(super) fn load_editor_settings(path: &Path) -> ExternalEditorSettings {
    let raw = match std::fs::read(path) {
        Ok(data) => serde_json::from_slice::<ExternalEditorSettings>(&data).unwrap_or_default(),
        Err(_) => ExternalEditorSettings::default(),
    };
    validate_editor_settings(&raw.editor_id, raw.custom_app.as_deref()).unwrap_or_else(|_| {
        ExternalEditorSettings {
            editor_id: DEFAULT_EDITOR_ID.to_owned(),
            custom_app: None,
        }
    })
}

pub(super) fn save_editor_settings(path: &Path, settings: &ExternalEditorSettings) -> Result<()> {
    let dir = path.parent().context("无法解析编辑器设置目录")?;
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(format!("editor-settings-{}.tmp", uuid::Uuid::new_v4()));
    let bytes = serde_json::to_vec_pretty(settings)?;
    std::fs::write(&tmp, bytes)?;
    if let Err(err) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err.into());
    }
    Ok(())
}

fn effective_editor_label(settings: &ExternalEditorSettings) -> String {
    if settings.editor_id == "custom" {
        if let Some(app) = settings
            .custom_app
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return app.to_owned();
        }
    }
    find_preset(&settings.editor_id)
        .map(|p| p.label.to_owned())
        .unwrap_or_else(|| "系统默认应用".to_owned())
}

fn effective_open_app_name(settings: &ExternalEditorSettings) -> Option<String> {
    if settings.editor_id == "custom" {
        return settings
            .custom_app
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
    }
    find_preset(&settings.editor_id)
        .and_then(|p| p.open_app_name)
        .map(ToOwned::to_owned)
}

pub(super) fn build_editor_info(settings: &ExternalEditorSettings) -> ExternalEditorInfo {
    let editor_id = if find_preset(&settings.editor_id).is_some() {
        settings.editor_id.clone()
    } else {
        DEFAULT_EDITOR_ID.to_owned()
    };
    ExternalEditorInfo {
        editor_id,
        editor_label: effective_editor_label(settings),
        custom_app: settings.custom_app.clone(),
        available_editors: available_editor_options(),
    }
}

fn expand_tilde_path(raw: &str, home: Option<&Path>) -> Result<PathBuf, String> {
    if raw == "~" {
        return home
            .map(Path::to_path_buf)
            .ok_or_else(|| "无法解析用户主目录".to_owned());
    }
    if let Some(rest) = raw.strip_prefix("~/") {
        let home_dir = home.ok_or_else(|| "无法解析用户主目录".to_owned())?;
        return Ok(home_dir.join(rest));
    }
    Ok(PathBuf::from(raw))
}

pub(super) fn resolve_local_file_path(
    raw_path: &str,
    cwd: Option<&str>,
    home: Option<&Path>,
) -> Result<PathBuf, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_EXTERNAL_PATH_LEN
        || trimmed.chars().any(|c| c.is_control() || c == '\0')
    {
        return Err("无效的文件路径".into());
    }

    let expanded = expand_tilde_path(trimmed, home)?;
    let candidate = if expanded.is_absolute() {
        expanded
    } else {
        let raw_cwd = cwd
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "相对路径缺少工作目录，无法定位本地文件".to_owned())?;
        if raw_cwd.len() > MAX_EXTERNAL_PATH_LEN
            || raw_cwd.chars().any(|c| c.is_control() || c == '\0')
        {
            return Err("无效的工作目录路径".into());
        }
        let expanded_cwd = expand_tilde_path(raw_cwd, home)?;
        if !expanded_cwd.is_absolute() {
            return Err("工作目录必须为绝对路径".into());
        }
        expanded_cwd.join(&expanded)
    };

    // Guard against unnormalized path traversal components escaping unexpected places
    // while still resolving symlinks through canonicalize.
    if candidate
        .components()
        .any(|c| matches!(c, Component::Prefix(_)))
        && cfg!(unix)
    {
        return Err("不支持的文件路径格式".into());
    }

    let canonical =
        std::fs::canonicalize(&candidate).map_err(|_| "文件不存在或无法访问".to_owned())?;
    let meta = std::fs::metadata(&canonical).map_err(|_| "无法读取文件信息".to_owned())?;
    if !meta.is_file() {
        return Err("仅支持在外部编辑器中打开普通文件".into());
    }
    Ok(canonical)
}

fn percent_encode_path_segment(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len());
    for &byte in segment.as_bytes() {
        let is_unreserved = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~');
        if is_unreserved {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn normalize_and_encode_remote_path(raw_path: &str, cwd: Option<&str>) -> Result<(String, String), String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_EXTERNAL_PATH_LEN
        || trimmed.chars().any(|c| c.is_control() || c == '\0')
    {
        return Err("无效的远程文件路径".into());
    }

    let combined = if trimmed.starts_with('/') {
        trimmed.to_owned()
    } else if let Some(raw_cwd) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
        if raw_cwd.len() > MAX_EXTERNAL_PATH_LEN
            || raw_cwd.chars().any(|c| c.is_control() || c == '\0')
        {
            return Err("无效的远程工作目录".into());
        }
        if !raw_cwd.starts_with('/') {
            return Err("远程文件需要绝对路径才能通过 Remote-SSH 打开".into());
        }
        format!("{}/{}", raw_cwd.trim_end_matches('/'), trimmed)
    } else {
        return Err("远程文件需要绝对路径才能通过 Remote-SSH 打开".into());
    };

    let mut clean_segments: Vec<&str> = Vec::new();
    for seg in combined.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return Err("远程文件路径不允许包含上级目录跳转（..）".into());
        }
        clean_segments.push(seg);
    }
    if clean_segments.is_empty() {
        return Err("远程文件路径不能指向根目录".into());
    }

    let normalized = format!("/{}", clean_segments.join("/"));
    let encoded = format!(
        "/{}",
        clean_segments
            .iter()
            .map(|seg| percent_encode_path_segment(seg))
            .collect::<Vec<_>>()
            .join("/")
    );
    Ok((normalized, encoded))
}

fn format_ssh_authority(ssh_target: &str, ssh_port: Option<u16>) -> Result<String, String> {
    let target = ssh_target.trim();
    if target.is_empty()
        || target.chars().any(|c| c.is_control() || c.is_whitespace())
        || target.contains('/')
        || target.contains('\\')
    {
        return Err("无效的 SSH 主机目标".into());
    }
    if let Some(port) = ssh_port {
        if port == 0 {
            return Err("无效的 SSH 端口号".into());
        }
        Ok(format!("{target}:{port}"))
    } else {
        Ok(target.to_owned())
    }
}

pub(super) fn build_remote_ssh_uri(
    editor_id: &str,
    ssh_target: &str,
    ssh_port: Option<u16>,
    raw_path: &str,
    cwd: Option<&str>,
) -> Result<(String, String), String> {
    let preset = find_preset(editor_id).ok_or_else(|| format!("不支持的编辑器：{editor_id}"))?;
    let uri_kind = preset
        .remote_uri
        .ok_or_else(|| format!("{} 不支持 Remote-SSH 协议直接打开", preset.label))?;
    let authority = format_ssh_authority(ssh_target, ssh_port)?;
    let (normalized_path, encoded_path) = normalize_and_encode_remote_path(raw_path, cwd)?;

    let uri = match uri_kind {
        RemoteUriKind::VscodeFamily(scheme) => {
            format!("{scheme}://vscode-remote/ssh-remote+{authority}{encoded_path}")
        }
        RemoteUriKind::Zed => format!("zed://ssh/{authority}{encoded_path}"),
    };
    let display = format!("{authority}:{normalized_path}");
    Ok((uri, display))
}

#[cfg(target_os = "macos")]
fn launch_local_path_with_editor(path: &Path, app_name: Option<&str>) -> Result<(), String> {
    let mut cmd = std::process::Command::new("/usr/bin/open");
    if let Some(app) = app_name {
        cmd.arg("-a").arg(app);
    }
    // Canonical paths on macOS always begin with `/`, so they can never be parsed as flags.
    cmd.arg(path)
        .stdin(std::process::Stdio::null());
    let output = cmd
        .output()
        .map_err(|e| format!("无法调用系统打开服务：{e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        if let Some(app) = app_name {
            if stderr.contains("Unable to find application") {
                return Err(format!(
                    "未找到应用「{app}」，请确认已安装或在「设置 → 通用」中更换外部编辑器"
                ));
            }
            if !stderr.is_empty() {
                return Err(format!("无法使用「{app}」打开文件：{stderr}"));
            }
            return Err(format!("无法使用「{app}」打开文件"));
        }
        if !stderr.is_empty() {
            return Err(format!("打开文件失败：{stderr}"));
        }
        return Err("使用系统默认应用打开文件失败".into());
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn launch_local_path_with_editor(path: &Path, _app_name: Option<&str>) -> Result<(), String> {
    std::process::Command::new("xdg-open")
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("无法调用 xdg-open 打开文件：{e}"))?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn launch_local_path_with_editor(path: &Path, _app_name: Option<&str>) -> Result<(), String> {
    std::process::Command::new("cmd")
        .args(["/C", "start", ""])
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("无法打开文件：{e}"))?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn launch_external_uri(uri: &str, editor_label: &str) -> Result<(), String> {
    let output = std::process::Command::new("/usr/bin/open")
        .arg(uri)
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("无法调用系统打开协议链接：{e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        if !stderr.is_empty() {
            return Err(format!("无法通过 {editor_label} 打开远程文件：{stderr}"));
        }
        return Err(format!(
            "无法通过 {editor_label} 打开远程文件，请确认已安装该编辑器"
        ));
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn launch_external_uri(uri: &str, editor_label: &str) -> Result<(), String> {
    std::process::Command::new("xdg-open")
        .arg(uri)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("无法通过 {editor_label} 打开远程文件：{e}"))?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn launch_external_uri(uri: &str, editor_label: &str) -> Result<(), String> {
    std::process::Command::new("cmd")
        .args(["/C", "start", "", uri])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("无法通过 {editor_label} 打开远程文件：{e}"))?;
    Ok(())
}

static EXTERNAL_COPY_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn external_copy_http_client() -> Result<reqwest::Client, String> {
    if let Some(client) = EXTERNAL_COPY_CLIENT.get() {
        return Ok(client.clone());
    }
    let built = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(10))
        .read_timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| format!("无法初始化文件获取客户端：{e}"))?;
    let _ = EXTERNAL_COPY_CLIENT.set(built.clone());
    Ok(EXTERNAL_COPY_CLIENT.get().cloned().unwrap_or(built))
}

fn sanitize_host_dir_segment(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .take(48)
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "remote".to_owned()
    } else {
        cleaned
    }
}

async fn download_remote_temp_copy(
    base_url: &str,
    token: &str,
    host_scope: &str,
    trimmed_path: &str,
    cleaned_cwd: Option<&str>,
) -> Result<PathBuf, String> {
    let validated_origin = validate_loopback_control_url(base_url)?;
    let mut download_url = reqwest::Url::parse(&format!(
        "{}/api/terminal/files/download",
        validated_origin.trim_end_matches('/')
    ))
    .map_err(|e| format!("无法构造远程文件获取地址：{e}"))?;
    {
        let mut pairs = download_url.query_pairs_mut();
        pairs.append_pair("path", trimmed_path);
        if let Some(c) = cleaned_cwd {
            pairs.append_pair("cwd", c);
        }
    }

    let client = external_copy_http_client()?;
    let mut resp = client
        .get(download_url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|err| {
            if err.is_timeout() {
                "获取远程文件超时，请稍后重试".to_owned()
            } else {
                "无法连接工作区服务以获取远程文件".to_owned()
            }
        })?;

    let status = resp.status();
    if !status.is_success() {
        let mut err_buf = Vec::new();
        while let Ok(Some(chunk)) = resp.chunk().await {
            let remaining = MAX_ERROR_BODY_BYTES.saturating_sub(err_buf.len());
            if remaining == 0 {
                break;
            }
            err_buf.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
        }
        if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&err_buf) {
            if let Some(msg) = val
                .get("error")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
            {
                return Err(msg.to_owned());
            }
        }
        return Err(format!("获取远程文件失败（HTTP {}）", status.as_u16()));
    }

    if let Some(len) = resp.content_length() {
        if len > MAX_REMOTE_COPY_BYTES {
            return Err("远程文件超过 64 MiB 临时打开上限，请先下载到本地或使用支持 Remote-SSH 的编辑器".into());
        }
    }

    let clean_name = sanitize_download_file_name(None, trimmed_path);
    let mut hasher = DefaultHasher::new();
    host_scope.hash(&mut hasher);
    trimmed_path.hash(&mut hasher);
    cleaned_cwd.hash(&mut hasher);
    let path_hash = format!("{:016x}", hasher.finish());

    let dest_dir = std::env::temp_dir()
        .join("modelcat-external-open")
        .join(sanitize_host_dir_segment(host_scope))
        .join(&path_hash[..8]);
    tokio::fs::create_dir_all(&dest_dir)
        .await
        .map_err(|e| format!("无法创建临时打开目录：{e}"))?;

    let part_path = dest_dir.join(format!(".tmp-{}", uuid::Uuid::new_v4()));
    let dest_path = dest_dir.join(&clean_name);

    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&part_path)
        .await
        .map_err(|e| format!("无法创建临时文件：{e}"))?;

    let mut total: u64 = 0;
    let write_res: Result<(), String> = async {
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| format!("读取远程文件失败：{e}"))?
        {
            total = total.saturating_add(chunk.len() as u64);
            if total > MAX_REMOTE_COPY_BYTES {
                return Err(
                    "远程文件超过 64 MiB 临时打开上限，请先下载到本地或使用支持 Remote-SSH 的编辑器"
                        .into(),
                );
            }
            file.write_all(&chunk)
                .await
                .map_err(|e| format!("写入临时文件失败：{e}"))?;
        }
        file.flush()
            .await
            .map_err(|e| format!("刷新临时文件失败：{e}"))?;
        Ok(())
    }
    .await;
    drop(file);

    if let Err(err) = write_res {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err(err);
    }

    if let Err(err) = tokio::fs::rename(&part_path, &dest_path).await {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err(format!("保存临时副本失败：{err}"));
    }

    Ok(dest_path)
}

#[tauri::command]
pub(super) fn host_external_editor_get(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> std::result::Result<ExternalEditorInfo, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口读取外部编辑器设置".into());
    }
    let settings_file =
        editor_settings_path(&app).map_err(|e| format!("无法访问外部编辑器配置：{e}"))?;
    let settings = load_editor_settings(&settings_file);
    Ok(build_editor_info(&settings))
}

#[tauri::command]
pub(super) fn host_external_editor_set(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    editor_id: String,
    custom_app: Option<String>,
) -> std::result::Result<ExternalEditorInfo, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口修改外部编辑器设置".into());
    }
    let validated = validate_editor_settings(&editor_id, custom_app.as_deref())?;
    let settings_file =
        editor_settings_path(&app).map_err(|e| format!("无法访问外部编辑器配置：{e}"))?;
    save_editor_settings(&settings_file, &validated)
        .map_err(|e| format!("保存外部编辑器设置失败：{e}"))?;
    Ok(build_editor_info(&validated))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum ExternalOpenTarget {
    Local,
    Ssh {
        host_id: String,
        profile: Option<SshHostProfile>,
    },
    RemoteStreamOnly {
        scope: String,
    },
}

fn validate_external_host_id(raw: &str) -> Result<&str, String> {
    if raw.len() > 128
        || raw.contains('/')
        || raw.contains('\\')
        || raw.contains("..")
        || raw.chars().any(char::is_control)
    {
        return Err("无效的主机标识".into());
    }
    Ok(raw)
}

pub(super) fn resolve_external_open_target_with_lookup<P, A>(
    host_id: Option<&str>,
    is_legacy_vm_or_remote_vps: bool,
    lookup_profile: P,
    active_ssh_host_id: A,
) -> Result<ExternalOpenTarget, String>
where
    P: Fn(&str) -> Option<SshHostProfile>,
    A: Fn() -> Option<String>,
{
    if let Some(raw) = host_id.map(str::trim).filter(|s| !s.is_empty()) {
        let valid = validate_external_host_id(raw)?;
        if valid.eq_ignore_ascii_case("local") {
            if is_legacy_vm_or_remote_vps {
                return Ok(ExternalOpenTarget::RemoteStreamOnly {
                    scope: "remote-workspace".to_owned(),
                });
            }
            return Ok(ExternalOpenTarget::Local);
        }
        return Ok(ExternalOpenTarget::Ssh {
            host_id: valid.to_owned(),
            profile: lookup_profile(valid),
        });
    }

    if let Some(active_id) = active_ssh_host_id() {
        let profile = lookup_profile(&active_id);
        return Ok(ExternalOpenTarget::Ssh {
            host_id: active_id,
            profile,
        });
    }
    if is_legacy_vm_or_remote_vps {
        return Ok(ExternalOpenTarget::RemoteStreamOnly {
            scope: "remote-workspace".to_owned(),
        });
    }
    Ok(ExternalOpenTarget::Local)
}

pub(super) fn resolve_external_open_target(
    host_id: Option<&str>,
    local_host: &LocalHostState,
    ssh_tunnel: &SshTunnelManager,
) -> Result<ExternalOpenTarget, String> {
    let is_legacy_vm_or_remote_vps = local_host.is_legacy_vm()
        || matches!(local_host.current_mode(), TargetMode::RemoteVps { .. });
    resolve_external_open_target_with_lookup(
        host_id,
        is_legacy_vm_or_remote_vps,
        |id| ssh_tunnel.store().get(id),
        || ssh_tunnel.status().active_host_id,
    )
}

#[tauri::command]
pub(super) async fn host_open_terminal_file_external(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    vm_state: tauri::State<'_, Arc<vm::VmState>>,
    path: String,
    cwd: Option<String>,
    host_id: Option<String>,
) -> std::result::Result<OpenExternalFileResult, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口打开文件".into());
    }

    let trimmed_path = path.trim();
    if trimmed_path.is_empty()
        || trimmed_path.len() > MAX_EXTERNAL_PATH_LEN
        || trimmed_path.chars().any(|c| c.is_control() || c == '\0')
    {
        return Err("无效的文件路径".into());
    }
    let cleaned_cwd = match cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(c) => {
            if c.len() > MAX_EXTERNAL_PATH_LEN || c.chars().any(|c| c.is_control() || c == '\0') {
                return Err("无效的工作目录路径".into());
            }
            Some(c.to_owned())
        }
        None => None,
    };

    let settings_file =
        editor_settings_path(&app).map_err(|e| format!("无法访问外部编辑器配置：{e}"))?;
    let settings = load_editor_settings(&settings_file);
    let editor_label = effective_editor_label(&settings);
    let open_app_name = effective_open_app_name(&settings);
    let preset = find_preset(&settings.editor_id);

    let ssh_tunnel = app.state::<Arc<SshTunnelManager>>();
    let target = resolve_external_open_target(
        host_id.as_deref(),
        local_host.inner(),
        ssh_tunnel.inner(),
    )?;

    match target {
        ExternalOpenTarget::Local => {
            let home = std::env::var_os("HOME")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from);
            let canonical =
                resolve_local_file_path(trimmed_path, cleaned_cwd.as_deref(), home.as_deref())?;
            let path_for_launch = canonical.clone();
            let app_for_launch = open_app_name.clone();
            tokio::task::spawn_blocking(move || {
                launch_local_path_with_editor(&path_for_launch, app_for_launch.as_deref())
            })
            .await
            .map_err(|e| format!("打开外部编辑器任务中断：{e}"))??;

            Ok(OpenExternalFileResult {
                mode: "local".to_owned(),
                editor_label,
                target_display: canonical.to_string_lossy().into_owned(),
            })
        }
        ExternalOpenTarget::Ssh { host_id, profile } => {
            if preset.and_then(|p| p.remote_uri).is_some() {
                let profile = profile.ok_or_else(|| {
                    "未找到对应的 SSH 主机配置，请重新连接后重试".to_owned()
                })?;
                let (uri, display) = build_remote_ssh_uri(
                    &settings.editor_id,
                    &profile.ssh_target,
                    profile.ssh_port,
                    trimmed_path,
                    cleaned_cwd.as_deref(),
                )?;
                let uri_for_launch = uri.clone();
                let label_for_launch = editor_label.clone();
                tokio::task::spawn_blocking(move || {
                    launch_external_uri(&uri_for_launch, &label_for_launch)
                })
                .await
                .map_err(|e| format!("打开外部编辑器任务中断：{e}"))??;

                return Ok(OpenExternalFileResult {
                    mode: "remote_ssh".to_owned(),
                    editor_label,
                    target_display: display,
                });
            }

            // Fallback for editors without Remote-SSH support: fetch bounded local temp copy
            // directly from the target SSH host's tunnel (works for active and background tunnels).
            let (base_url, token, _is_loopback) = ssh_tunnel
                .endpoint_for_host(&host_id)
                .ok_or_else(|| "SSH 主机未连接或隧道已断开，请重新连接后重试".to_owned())?;

            let local_copy = download_remote_temp_copy(
                &base_url,
                &token,
                &host_id,
                trimmed_path,
                cleaned_cwd.as_deref(),
            )
            .await?;
            let path_for_launch = local_copy.clone();
            let app_for_launch = open_app_name.clone();
            tokio::task::spawn_blocking(move || {
                launch_local_path_with_editor(&path_for_launch, app_for_launch.as_deref())
            })
            .await
            .map_err(|e| format!("打开外部编辑器任务中断：{e}"))??;

            Ok(OpenExternalFileResult {
                mode: "local_copy".to_owned(),
                editor_label,
                target_display: local_copy.to_string_lossy().into_owned(),
            })
        }
        ExternalOpenTarget::RemoteStreamOnly { scope } => {
            let (base_url, token, _is_loopback) =
                resolve_local_workspace_endpoint(local_host.inner(), vm_state.inner()).await?;
            let local_copy = download_remote_temp_copy(
                &base_url,
                &token,
                &scope,
                trimmed_path,
                cleaned_cwd.as_deref(),
            )
            .await?;
            let path_for_launch = local_copy.clone();
            let app_for_launch = open_app_name.clone();
            tokio::task::spawn_blocking(move || {
                launch_local_path_with_editor(&path_for_launch, app_for_launch.as_deref())
            })
            .await
            .map_err(|e| format!("打开外部编辑器任务中断：{e}"))??;

            Ok(OpenExternalFileResult {
                mode: "local_copy".to_owned(),
                editor_label,
                target_display: local_copy.to_string_lossy().into_owned(),
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unique_temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "modelcat-ext-editor-{tag}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn settings_load_save_default_roundtrip() {
        let dir = unique_temp_dir("roundtrip");
        let file = dir.join(EDITOR_SETTINGS_FILE);

        // Missing file falls back cleanly to system default.
        let initial = load_editor_settings(&file);
        assert_eq!(initial.editor_id, "system");
        assert_eq!(initial.custom_app, None);

        // Save cursor preset and reload.
        let saved = validate_editor_settings("cursor", None).unwrap();
        save_editor_settings(&file, &saved).unwrap();
        let reloaded = load_editor_settings(&file);
        assert_eq!(reloaded, saved);

        // Save custom app and reload.
        let custom = validate_editor_settings("custom", Some("  Windsurf  ")).unwrap();
        assert_eq!(custom.editor_id, "custom");
        assert_eq!(custom.custom_app.as_deref(), Some("Windsurf"));
        save_editor_settings(&file, &custom).unwrap();
        let reloaded_custom = load_editor_settings(&file);
        assert_eq!(reloaded_custom, custom);

        let info = build_editor_info(&reloaded_custom);
        assert_eq!(info.editor_id, "custom");
        assert_eq!(info.editor_label, "Windsurf");
        assert_eq!(info.custom_app.as_deref(), Some("Windsurf"));
        assert!(info.available_editors.iter().any(|e| e.id == "system" && e.installed));
        assert!(info.available_editors.iter().any(|e| e.id == "cursor" && e.supports_remote_ssh));
        assert!(info.available_editors.iter().any(|e| e.id == "zed" && e.supports_remote_ssh));
        assert!(info.available_editors.iter().any(|e| e.id == "sublime" && !e.supports_remote_ssh));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn validation_rejects_invalid_custom_apps_and_unknown_ids() {
        assert!(validate_editor_settings("custom", None).is_err());
        assert!(validate_editor_settings("custom", Some("   ")).is_err());
        assert!(validate_editor_settings("custom", Some("-a")).is_err());
        assert!(validate_editor_settings("custom", Some("--help")).is_err());
        assert!(validate_editor_settings("custom", Some("Bad\nApp")).is_err());
        assert!(validate_editor_settings("custom", Some("Null\0Byte")).is_err());
        assert!(validate_editor_settings("custom", Some(&"a".repeat(257))).is_err());
        assert!(validate_editor_settings("unknown_ide", None).is_err());

        // Empty editor_id normalizes to system.
        let fallback = validate_editor_settings("", None).unwrap();
        assert_eq!(fallback.editor_id, "system");
    }

    #[test]
    fn remote_ssh_uri_construction_handles_editors_ports_spaces_and_unicode() {
        let (uri, display) = build_remote_ssh_uri(
            "cursor",
            "dev@10.0.0.5",
            None,
            "/home/dev/my project/说明.md",
            None,
        )
        .unwrap();
        assert_eq!(
            uri,
            "cursor://vscode-remote/ssh-remote+dev@10.0.0.5/home/dev/my%20project/%E8%AF%B4%E6%98%8E.md"
        );
        assert_eq!(display, "dev@10.0.0.5:/home/dev/my project/说明.md");

        let (vs_uri, _) = build_remote_ssh_uri(
            "vscode",
            "ubuntu@prod-box",
            Some(2222),
            "src/main.rs",
            Some("/srv/app/"),
        )
        .unwrap();
        assert_eq!(
            vs_uri,
            "vscode://vscode-remote/ssh-remote+ubuntu@prod-box:2222/srv/app/src/main.rs"
        );

        let (agy_uri, _) = build_remote_ssh_uri(
            "antigravity",
            "my-alias",
            None,
            "/opt/code/a#1+b.ts",
            None,
        )
        .unwrap();
        assert_eq!(
            agy_uri,
            "antigravity://vscode-remote/ssh-remote+my-alias/opt/code/a%231%2Bb.ts"
        );

        let (zed_uri, _) = build_remote_ssh_uri(
            "zed",
            "root@gpu-node",
            Some(2200),
            "/workspace/train model.py",
            None,
        )
        .unwrap();
        assert_eq!(
            zed_uri,
            "zed://ssh/root@gpu-node:2200/workspace/train%20model.py"
        );

        // Non-remote-SSH editors must be rejected by URI builder.
        assert!(build_remote_ssh_uri("sublime", "dev@host", None, "/tmp/a.rs", None).is_err());
        assert!(build_remote_ssh_uri("system", "dev@host", None, "/tmp/a.rs", None).is_err());

        // Relative path without absolute cwd rejected.
        assert!(build_remote_ssh_uri("cursor", "dev@host", None, "src/lib.rs", None).is_err());
        assert!(
            build_remote_ssh_uri("cursor", "dev@host", None, "src/lib.rs", Some("rel/dir"))
                .is_err()
        );

        // Path traversal & control chars rejected.
        assert!(
            build_remote_ssh_uri("cursor", "dev@host", None, "/etc/../passwd", None).is_err()
        );
        assert!(
            build_remote_ssh_uri("cursor", "dev@host", None, "/tmp/bad\nfile", None).is_err()
        );
        assert!(
            build_remote_ssh_uri("cursor", "dev@host bad", None, "/tmp/a.rs", None).is_err()
        );
    }

    #[test]
    fn local_path_resolution_and_validation() {
        let dir = unique_temp_dir("local-resolve");
        let sub = dir.join("nested");
        std::fs::create_dir_all(&sub).unwrap();
        let file = sub.join("hello.rs");
        std::fs::write(&file, "fn main() {}\n").unwrap();

        let expected = std::fs::canonicalize(&file).unwrap();

        // Absolute path
        let abs = resolve_local_file_path(file.to_str().unwrap(), None, Some(&dir)).unwrap();
        assert_eq!(abs, expected);

        // Relative path joined with cwd
        let rel =
            resolve_local_file_path("nested/hello.rs", Some(dir.to_str().unwrap()), None).unwrap();
        assert_eq!(rel, expected);

        // Leading ~/ expansion
        let tilde = resolve_local_file_path("~/nested/hello.rs", None, Some(&dir)).unwrap();
        assert_eq!(tilde, expected);

        // Directory rejected
        assert!(resolve_local_file_path(sub.to_str().unwrap(), None, None).is_err());

        // Missing file rejected
        assert!(resolve_local_file_path("does-not-exist.rs", Some(dir.to_str().unwrap()), None).is_err());

        // Relative without cwd rejected
        assert!(resolve_local_file_path("nested/hello.rs", None, None).is_err());

        // Control chars / NUL rejected
        assert!(resolve_local_file_path("/tmp/foo\0bar", None, None).is_err());
        assert!(resolve_local_file_path("/tmp/foo\nbar", None, None).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn multi_host_external_open_routes_local_and_background_ssh_hosts() {
        use channel_node::ssh_tunnel::SshHostSaveInput;

        let dir = unique_temp_dir("multi-host-routing");
        let ssh_tunnel = SshTunnelManager::new(dir.join("ssh-hosts.json"));
        let local_host = LocalHostState::from_config_path(dir.join("target-mode.json"));

        let mini = ssh_tunnel
            .save_host(SshHostSaveInput {
                id: None,
                name: "Mac mini".into(),
                ssh_target: "dev@macmini.local".into(),
                ssh_port: Some(2222),
                remote_port: Some(19701),
                connect_timeout_secs: None,
                remote_token: None,
                clear_token: false,
            })
            .expect("save mini host");
        let gpu = ssh_tunnel
            .save_host(SshHostSaveInput {
                id: None,
                name: "GPU Box".into(),
                ssh_target: "ubuntu@gpu-box".into(),
                ssh_port: None,
                remote_port: None,
                connect_timeout_secs: None,
                remote_token: None,
                clear_token: false,
            })
            .expect("save gpu host");

        // 1) Explicit host_id = Some("local") MUST open locally even when a background/active SSH tunnel is connected.
        let local_while_ssh_active = resolve_external_open_target_with_lookup(
            Some("local"),
            false,
            |id| ssh_tunnel.store().get(id),
            || Some(mini.id.clone()),
        )
        .expect("explicit local must resolve");
        assert_eq!(local_while_ssh_active, ExternalOpenTarget::Local);

        // 2) Explicit host_id = Some(ssh_id) resolves that specific SSH host profile even while
        //    the sidebar is on Local (active_ssh_host_id = None) or another SSH host is active!
        let bg_ssh_target =
            resolve_external_open_target(Some(&mini.id), &local_host, &ssh_tunnel)
                .expect("background ssh host must resolve");
        match bg_ssh_target {
            ExternalOpenTarget::Ssh { host_id, profile } => {
                assert_eq!(host_id, mini.id);
                let prof = profile.expect("saved SSH profile must be found");
                assert_eq!(prof.ssh_target, "dev@macmini.local");
                assert_eq!(prof.ssh_port, Some(2222));
                let (uri, _) = build_remote_ssh_uri(
                    "cursor",
                    &prof.ssh_target,
                    prof.ssh_port,
                    "/srv/app/main.rs",
                    None,
                )
                .unwrap();
                assert_eq!(
                    uri,
                    "cursor://vscode-remote/ssh-remote+dev@macmini.local:2222/srv/app/main.rs"
                );
            }
            other => panic!("expected Ssh target for background host, got {other:?}"),
        }

        // Switching to a second SSH host while another SSH host is active resolves the requested host, not active.
        let second_ssh_target = resolve_external_open_target_with_lookup(
            Some(&gpu.id),
            false,
            |id| ssh_tunnel.store().get(id),
            || Some(mini.id.clone()),
        )
        .expect("explicit second ssh host must resolve");
        match second_ssh_target {
            ExternalOpenTarget::Ssh { host_id, profile } => {
                assert_eq!(host_id, gpu.id);
                let prof = profile.expect("gpu profile must be found");
                assert_eq!(prof.ssh_target, "ubuntu@gpu-box");
                assert_eq!(prof.ssh_port, None);
            }
            other => panic!("expected Ssh target for gpu host, got {other:?}"),
        }

        // 3) Legacy None falls back to active sidebar SSH host when active, else Local.
        let legacy_ssh = resolve_external_open_target_with_lookup(
            None,
            false,
            |id| ssh_tunnel.store().get(id),
            || Some(mini.id.clone()),
        )
        .expect("legacy None with active SSH must resolve to active SSH");
        assert!(matches!(
            legacy_ssh,
            ExternalOpenTarget::Ssh { ref host_id, profile: Some(_) } if host_id == &mini.id
        ));

        let legacy_local = resolve_external_open_target(None, &local_host, &ssh_tunnel)
            .expect("legacy None on local must resolve to Local");
        assert_eq!(legacy_local, ExternalOpenTarget::Local);

        // 4) Invalid host IDs are rejected cleanly.
        assert!(resolve_external_open_target(Some("../etc"), &local_host, &ssh_tunnel).is_err());
        assert!(resolve_external_open_target(Some("host/sub"), &local_host, &ssh_tunnel).is_err());
        assert!(resolve_external_open_target(Some("bad\nid"), &local_host, &ssh_tunnel).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
