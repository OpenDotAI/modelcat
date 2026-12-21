//! One-click streaming file downloads from the Terminal Preview Drawer and
//! configurable desktop download directory (`download-settings.json`).

use super::host_commands::{resolve_local_workspace_endpoint, resolve_workspace_endpoint};
use crate::vm;
use anyhow::{Context, Result};
use channel_node::local_host::LocalHostState;
use channel_node::native_terminal::validate_loopback_control_url;
use channel_node::ssh_tunnel::SshTunnelManager;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
#[cfg(target_os = "macos")]
use tauri::Emitter;
use tauri::Manager;
use tokio::io::AsyncWriteExt;

pub(super) const DOWNLOAD_SETTINGS_FILE: &str = "download-settings.json";
pub(super) const MAX_TERMINAL_DOWNLOAD_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB
const MAX_DOWNLOAD_PATH_LEN: usize = 4096;
const MAX_DOWNLOAD_FILENAME_BYTES: usize = 220;
const MAX_ERROR_BODY_BYTES: usize = 8 * 1024;
const MAX_REVEAL_ALLOWLIST_ENTRIES: usize = 256;

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct DownloadSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) download_dir: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DownloadDirInfo {
    pub(super) path: String,
    pub(super) display_path: String,
    pub(super) is_default: bool,
    pub(super) default_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DownloadFileResult {
    pub(super) saved_path: String,
    pub(super) file_name: String,
    pub(super) bytes_written: u64,
}

/// Bounded session allowlist of canonical local paths written by `host_download_terminal_file`.
/// Prevents untrusted remote SSH guests from probing or opening arbitrary local files in Finder.
#[derive(Default)]
pub(super) struct RevealAllowlist {
    entries: Mutex<VecDeque<PathBuf>>,
}

impl RevealAllowlist {
    pub(super) fn record(&self, path: &Path) {
        let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(pos) = guard.iter().position(|p| p == &canonical) {
            guard.remove(pos);
        }
        guard.push_back(canonical);
        while guard.len() > MAX_REVEAL_ALLOWLIST_ENTRIES {
            guard.pop_front();
        }
    }

    pub(super) fn contains(&self, path: &Path) -> bool {
        let Ok(canonical) = std::fs::canonicalize(path) else {
            return false;
        };
        let guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        guard.iter().any(|p| p == &canonical)
    }
}

static SESSION_REVEAL_ALLOWLIST: OnceLock<RevealAllowlist> = OnceLock::new();

fn session_reveal_allowlist() -> &'static RevealAllowlist {
    SESSION_REVEAL_ALLOWLIST.get_or_init(RevealAllowlist::default)
}

/// RAII cleanup guard ensuring temporary `.part` files are removed even on async task drop/cancel.
struct PartFileGuard(Option<PathBuf>);

impl PartFileGuard {
    fn new(path: PathBuf) -> Self {
        Self(Some(path))
    }

    fn disarm(&mut self) {
        self.0 = None;
    }
}

impl Drop for PartFileGuard {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[cfg(target_os = "macos")]
struct ModalCloseEmitGuard {
    window: tauri::WebviewWindow,
}

#[cfg(target_os = "macos")]
impl Drop for ModalCloseEmitGuard {
    fn drop(&mut self) {
        let _ = self.window.emit("desktop-native-modal-closed", ());
    }
}

pub(super) fn format_display_path_with_home(path: &Path, home: Option<&Path>) -> String {
    if let Some(home_dir) = home {
        if path == home_dir {
            return "~".to_owned();
        }
        if let Ok(rel) = path.strip_prefix(home_dir) {
            let rel_str = rel.to_string_lossy();
            if !rel_str.is_empty() {
                return format!("~/{rel_str}");
            }
        }
    }
    path.to_string_lossy().into_owned()
}

fn format_display_path(path: &Path) -> String {
    let home = std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);
    format_display_path_with_home(path, home.as_deref())
}

fn default_download_dir(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(dir) = app.path().download_dir() {
        if !dir.as_os_str().is_empty() {
            return dir;
        }
    }
    if let Some(home) = std::env::var_os("HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(home).join("Downloads");
    }
    std::env::temp_dir()
}

fn download_settings_path(app: &tauri::AppHandle) -> Result<PathBuf> {
    Ok(app.path().app_config_dir()?.join(DOWNLOAD_SETTINGS_FILE))
}

pub(super) fn load_download_settings(path: &Path) -> DownloadSettings {
    match std::fs::read(path) {
        Ok(data) => serde_json::from_slice(&data).unwrap_or_default(),
        Err(_) => DownloadSettings::default(),
    }
}

pub(super) fn save_download_settings(path: &Path, settings: &DownloadSettings) -> Result<()> {
    let dir = path.parent().context("无法解析下载设置目录")?;
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(format!("download-settings-{}.tmp", uuid::Uuid::new_v4()));
    let bytes = serde_json::to_vec_pretty(settings)?;
    std::fs::write(&tmp, bytes)?;
    if let Err(err) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err.into());
    }
    Ok(())
}

fn paths_refer_to_same_dir(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}

pub(super) fn resolve_download_dir_info(settings_file: &Path, default_dir: &Path) -> DownloadDirInfo {
    let settings = load_download_settings(settings_file);
    let default_path = default_dir.to_string_lossy().into_owned();
    if let Some(raw_custom) = settings.download_dir {
        let trimmed = raw_custom.trim();
        if !trimmed.is_empty() && !trimmed.chars().any(char::is_control) {
            let custom = PathBuf::from(trimmed);
            if custom.is_absolute() && custom.is_dir() {
                let is_default = paths_refer_to_same_dir(&custom, default_dir);
                return DownloadDirInfo {
                    path: custom.to_string_lossy().into_owned(),
                    display_path: format_display_path(&custom),
                    is_default,
                    default_path,
                };
            }
        }
    }
    DownloadDirInfo {
        path: default_path.clone(),
        display_path: format_display_path(default_dir),
        is_default: true,
        default_path,
    }
}

#[cfg(any(target_os = "macos", test))]
pub(super) fn verify_directory_writable(dir: &Path) -> Result<()> {
    anyhow::ensure!(dir.is_dir(), "所选路径不是有效目录");
    let probe = dir.join(format!(".modelcat-write-probe-{}", uuid::Uuid::new_v4()));
    let file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .context("所选目录没有写入权限，请选择其他目录")?;
    drop(file);
    let _ = std::fs::remove_file(&probe);
    Ok(())
}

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

/// Splits a filename into `(stem, ext)` where `ext` includes the leading dot.
/// Preserves common compound archive/source extensions like `.tar.gz`, `.tar.bz2`, `.tar.xz`,
/// `.tar.zst`, `.tar.lz4`, `.d.ts`, and treats leading-dot dotfiles without a second dot as stem-only.
pub(super) fn split_filename_stem_and_ext(file_name: &str) -> (&str, &str) {
    const COMPOUND_EXTS: &[&str] = &[
        ".tar.gz",
        ".tar.bz2",
        ".tar.xz",
        ".tar.zst",
        ".tar.lz4",
        ".d.ts",
        ".user.js",
    ];
    let lower = file_name.to_ascii_lowercase();
    for compound in COMPOUND_EXTS {
        if lower.ends_with(compound) && file_name.len() > compound.len() {
            let split_at = file_name.len() - compound.len();
            let stem = &file_name[..split_at];
            if !stem.is_empty() && stem != "." {
                return (stem, &file_name[split_at..]);
            }
        }
    }
    if let Some(dot) = file_name.rfind('.') {
        // Keep leading dotfiles like `.gitignore` intact as stem-only.
        if dot > 0 && dot + 1 < file_name.len() {
            return (&file_name[..dot], &file_name[dot..]);
        }
    }
    (file_name, "")
}

pub(super) fn sanitize_download_file_name(suggested: Option<&str>, fallback_path: &str) -> String {
    let candidate = suggested
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_path);
    let base = candidate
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
    // Truncate stem cleanly on UTF-8 byte boundary while preserving extension so
    // the full name (plus collision suffix like ` (9999)`) always stays under 255-byte NAME_MAX.
    let (stem, ext) = split_filename_stem_and_ext(trimmed);
    if !ext.is_empty() && ext.len() <= 32 {
        let budget = MAX_DOWNLOAD_FILENAME_BYTES.saturating_sub(ext.len());
        let clipped_stem = truncate_utf8_to_bytes(stem, budget).trim_end();
        if !clipped_stem.is_empty() && clipped_stem != "." && clipped_stem != ".." {
            return format!("{clipped_stem}{ext}");
        }
    }
    let clipped = truncate_utf8_to_bytes(trimmed, MAX_DOWNLOAD_FILENAME_BYTES).trim();
    if clipped.is_empty() || clipped == "." || clipped == ".." {
        "download".to_owned()
    } else {
        clipped.to_owned()
    }
}

pub(super) fn candidate_filename_for_attempt(base_name: &str, attempt: u32) -> String {
    if attempt == 0 {
        return base_name.to_owned();
    }
    let (stem, ext) = split_filename_stem_and_ext(base_name);
    format!("{stem} ({attempt}){ext}")
}

fn is_atomic_move_unsupported_error(err: &std::io::Error) -> bool {
    if err.kind() == std::io::ErrorKind::Unsupported {
        return true;
    }
    #[cfg(unix)]
    {
        matches!(
            err.raw_os_error(),
            Some(libc::ENOTSUP)
                | Some(libc::EOPNOTSUPP)
                | Some(libc::EXDEV)
                | Some(libc::EPERM)
                | Some(libc::ENOSYS)
                | Some(libc::EINVAL)
        )
    }
    #[cfg(not(unix))]
    {
        false
    }
}

#[cfg(target_os = "macos")]
fn try_macos_rename_excl(src: &Path, dst: &Path) -> std::io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let src_c = CString::new(src.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid source path"))?;
    let dst_c = CString::new(dst.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid destination path"))?;
    let rc = unsafe { libc::renamex_np(src_c.as_ptr(), dst_c.as_ptr(), libc::RENAME_EXCL) };
    if rc == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

static FALLBACK_RENAME_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn try_place_file_without_overwrite(part_path: &Path, dest: &Path) -> std::io::Result<bool> {
    if std::fs::symlink_metadata(dest).is_ok() {
        return Ok(false);
    }

    // On macOS, `renamex_np(..., RENAME_EXCL)` performs a single atomic no-overwrite rename
    // on both APFS/HFS+ AND exFAT volumes, returning EEXIST if `dest` already exists.
    #[cfg(target_os = "macos")]
    {
        match try_macos_rename_excl(part_path, dest) {
            Ok(()) => return Ok(true),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => return Ok(false),
            Err(err) if !is_atomic_move_unsupported_error(&err) => return Err(err),
            Err(_) => {}
        }
    }

    // Cross-platform atomic fallback: `hard_link` fails with EEXIST if `dest` exists.
    match std::fs::hard_link(part_path, dest) {
        Ok(()) => {
            let _ = std::fs::remove_file(part_path);
            Ok(true)
        }
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(err) if is_atomic_move_unsupported_error(&err) => {
            let _lock = FALLBACK_RENAME_LOCK
                .get_or_init(|| Mutex::new(()))
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if std::fs::symlink_metadata(dest).is_ok() {
                return Ok(false);
            }
            std::fs::rename(part_path, dest)?;
            Ok(true)
        }
        Err(err) => Err(err),
    }
}

/// Atomically moves `part_path` into `target_dir` under `base_name` (or `stem (1).ext`,
/// `stem (2).ext`, ...) WITHOUT EVER overwriting an existing file or symlink.
pub(super) fn finalize_download_part_without_overwrite(
    part_path: &Path,
    target_dir: &Path,
    base_name: &str,
) -> Result<(PathBuf, String)> {
    for attempt in 0..=9999u32 {
        let candidate_name = candidate_filename_for_attempt(base_name, attempt);
        let dest = target_dir.join(&candidate_name);
        if try_place_file_without_overwrite(part_path, &dest)
            .with_context(|| format!("保存文件到 {} 失败", dest.display()))?
        {
            return Ok((dest, candidate_name));
        }
    }

    // Extreme fallback if 10,000 numbered collisions already exist: still enforce no-overwrite!
    let (stem, ext) = split_filename_stem_and_ext(base_name);
    for _ in 0..16 {
        let suffix = &uuid::Uuid::new_v4().simple().to_string()[..8];
        let fallback_name = format!("{stem}-{suffix}{ext}");
        let dest = target_dir.join(&fallback_name);
        if try_place_file_without_overwrite(part_path, &dest)
            .with_context(|| format!("保存文件到 {} 失败", dest.display()))?
        {
            return Ok((dest, fallback_name));
        }
    }

    anyhow::bail!("下载目录中同名文件数量过多，无法生成唯一文件名")
}

static DOWNLOAD_LOOPBACK_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn download_loopback_http_client() -> Result<reqwest::Client, String> {
    if let Some(client) = DOWNLOAD_LOOPBACK_CLIENT.get() {
        return Ok(client.clone());
    }
    let built = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(10))
        .read_timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| format!("无法初始化下载客户端：{e}"))?;
    let _ = DOWNLOAD_LOOPBACK_CLIENT.set(built.clone());
    Ok(DOWNLOAD_LOOPBACK_CLIENT.get().cloned().unwrap_or(built))
}

fn validate_loopback_http_origin(raw: &str) -> Result<String, String> {
    let validated = validate_loopback_control_url(raw)?;
    let parsed = reqwest::Url::parse(&validated).map_err(|e| format!("无效的控制服务地址：{e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!("不支持的下载服务协议：{}", parsed.scheme()));
    }
    Ok(validated)
}

#[cfg(target_os = "macos")]
fn choose_macos_download_directory(initial: Option<&Path>) -> Result<Option<PathBuf>> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSModalResponseCancel, NSModalResponseOK, NSOpenPanel};
    use objc2_foundation::{NSString, NSURL};

    let main_thread = MainThreadMarker::new().context("无法在主线程打开目录选择器")?;
    let panel = NSOpenPanel::openPanel(main_thread);
    panel.setCanChooseFiles(false);
    panel.setCanChooseDirectories(true);
    panel.setCanCreateDirectories(true);
    panel.setAllowsMultipleSelection(false);
    panel.setPrompt(Some(&NSString::from_str("选择下载目录")));
    panel.setMessage(Some(&NSString::from_str(
        "选择 ModelCat 终端预览文件的默认下载保存目录。",
    )));

    let initial_dir = initial
        .filter(|p| p.is_dir())
        .map(Path::to_path_buf)
        .or_else(|| {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .map(|h| h.join("Downloads"))
                .filter(|p| p.is_dir())
        })
        .or_else(|| {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .filter(|p| p.is_dir())
        });
    if let Some(dir) = initial_dir.as_deref().and_then(Path::to_str) {
        panel.setDirectoryURL(Some(&NSURL::fileURLWithPath_isDirectory(
            &NSString::from_str(dir),
            true,
        )));
    }

    let response = panel.runModal();
    if response == NSModalResponseCancel {
        return Ok(None);
    }
    anyhow::ensure!(response == NSModalResponseOK, "无法打开下载目录选择器");
    let selected = panel
        .URL()
        .and_then(|url| url.path())
        .context("无法读取所选下载目录")?
        .to_string();
    anyhow::ensure!(
        !selected.chars().any(char::is_control),
        "下载目录路径包含非法控制字符"
    );
    let path = PathBuf::from(&selected);
    anyhow::ensure!(path.is_dir(), "所选路径不是有效目录");
    Ok(Some(path))
}

#[tauri::command]
pub(super) fn host_download_dir_get(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> std::result::Result<DownloadDirInfo, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口读取下载目录设置".into());
    }
    let settings_file =
        download_settings_path(&app).map_err(|e| format!("无法读取下载目录：{e}"))?;
    let default_dir = default_download_dir(&app);
    Ok(resolve_download_dir_info(&settings_file, &default_dir))
}

#[tauri::command]
pub(super) async fn host_download_dir_choose(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> std::result::Result<Option<DownloadDirInfo>, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口选择下载目录".into());
    }
    #[cfg(target_os = "macos")]
    {
        let settings_file =
            download_settings_path(&app).map_err(|e| format!("无法访问下载目录配置：{e}"))?;
        let default_dir = default_download_dir(&app);
        let current = resolve_download_dir_info(&settings_file, &default_dir);
        let initial = PathBuf::from(&current.path);

        // Hide native Metal terminal NSViews before showing the modal NSOpenPanel so no
        // native subview can render on top of or capture input from the directory picker.
        app.state::<Arc<super::native_terminal::NativeTerminalManager>>()
            .hide_all(&app);
        let modal_guard = ModalCloseEmitGuard {
            window: window.clone(),
        };

        let (tx, rx) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let _ = tx.send(choose_macos_download_directory(Some(&initial)));
        })
        .map_err(|e| format!("无法打开下载目录选择器：{e}"))?;

        let chosen = rx
            .await
            .map_err(|e| format!("目录选择器任务中断：{e}"))?
            .map_err(|e| format!("{e:#}"));
        drop(modal_guard);

        let Some(chosen_dir) = chosen? else {
            return Ok(None);
        };
        verify_directory_writable(&chosen_dir).map_err(|e| format!("{e:#}"))?;

        let next_settings = if paths_refer_to_same_dir(&chosen_dir, &default_dir) {
            DownloadSettings { download_dir: None }
        } else {
            DownloadSettings {
                download_dir: Some(chosen_dir.to_string_lossy().into_owned()),
            }
        };
        save_download_settings(&settings_file, &next_settings)
            .map_err(|e| format!("保存下载目录失败：{e}"))?;
        Ok(Some(resolve_download_dir_info(&settings_file, &default_dir)))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err("当前平台暂不支持图形目录选择器".into())
    }
}

#[tauri::command]
pub(super) fn host_download_dir_reset(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> std::result::Result<DownloadDirInfo, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口重置下载目录".into());
    }
    let settings_file =
        download_settings_path(&app).map_err(|e| format!("无法访问下载目录配置：{e}"))?;
    let default_dir = default_download_dir(&app);
    save_download_settings(&settings_file, &DownloadSettings { download_dir: None })
        .map_err(|e| format!("恢复默认下载目录失败：{e}"))?;
    Ok(resolve_download_dir_info(&settings_file, &default_dir))
}

/// Streams a `reqwest::Response` directly into a temporary `.part` file inside `target_dir`
/// and atomically finalizes it with conflict-free naming (cleaning up `.part` on any error or drop).
pub(super) async fn stream_response_to_download_dir(
    mut resp: reqwest::Response,
    target_dir: &Path,
    clean_name: &str,
    max_bytes: u64,
) -> Result<DownloadFileResult, String> {
    let expected_len = resp.content_length();
    if let Some(len) = expected_len {
        if len > max_bytes {
            return Err("文件大小超过 2 GiB 下载限制".into());
        }
    }

    tokio::fs::create_dir_all(target_dir)
        .await
        .map_err(|e| format!("无法创建下载目录：{e}"))?;

    let part_path = target_dir.join(format!(".modelcat-dl-{}.part", uuid::Uuid::new_v4()));
    let mut part_guard = PartFileGuard::new(part_path.clone());

    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&part_path)
        .await
        .map_err(|e| format!("无法创建本地下载文件：{e}"))?;

    let mut bytes_written: u64 = 0;
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("下载传输中断：{e}"))?
    {
        bytes_written = bytes_written.saturating_add(chunk.len() as u64);
        if bytes_written > max_bytes {
            return Err("文件大小超过 2 GiB 下载限制".into());
        }
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("写入本地文件失败：{e}"))?;
    }
    file.flush()
        .await
        .map_err(|e| format!("刷新本地文件缓存失败：{e}"))?;
    drop(file);

    if let Some(expected) = expected_len {
        if bytes_written != expected {
            return Err("下载中断：接收数据不完整，请重试".into());
        }
    }

    let part_for_finalize = part_path.clone();
    let dir_for_finalize = target_dir.to_path_buf();
    let name_for_finalize = clean_name.to_owned();
    let (saved_path, file_name) = tokio::task::spawn_blocking(move || {
        finalize_download_part_without_overwrite(
            &part_for_finalize,
            &dir_for_finalize,
            &name_for_finalize,
        )
    })
    .await
    .map_err(|e| format!("完成文件保存任务失败：{e}"))?
    .map_err(|e| format!("{e:#}"))?;

    part_guard.disarm();
    Ok(DownloadFileResult {
        saved_path: saved_path.to_string_lossy().into_owned(),
        file_name,
        bytes_written,
    })
}

pub(super) async fn resolve_download_endpoint_with_lookup<F, A>(
    local_host: &LocalHostState,
    vm_state: &vm::VmState,
    host_id: Option<&str>,
    lookup_ssh_host: F,
    active_ssh: A,
) -> std::result::Result<(String, String, bool), String>
where
    F: Fn(&str) -> Option<(String, String, bool)>,
    A: Fn() -> (Option<(String, String, bool)>, bool),
{
    if let Some(raw) = host_id.map(str::trim).filter(|s| !s.is_empty()) {
        if raw.len() > 128
            || raw.contains('/')
            || raw.contains('\\')
            || raw.contains("..")
            || raw.chars().any(char::is_control)
        {
            return Err("无效的主机标识".into());
        }
        if raw.eq_ignore_ascii_case("local") {
            return resolve_local_workspace_endpoint(local_host, vm_state).await;
        }
        return lookup_ssh_host(raw)
            .ok_or_else(|| "SSH 主机未连接或隧道已断开".to_string());
    }
    let (active_ep, has_active_host) = active_ssh();
    if let Some(ep) = active_ep {
        return Ok(ep);
    }
    if has_active_host {
        return Err("SSH 隧道已断开，请重新连接或切回本机".to_string());
    }
    resolve_local_workspace_endpoint(local_host, vm_state).await
}

pub(super) async fn resolve_download_endpoint_for_host(
    local_host: &LocalHostState,
    vm_state: &vm::VmState,
    ssh_tunnel: &SshTunnelManager,
    host_id: Option<&str>,
) -> std::result::Result<(String, String, bool), String> {
    if host_id.map(str::trim).filter(|s| !s.is_empty()).is_none() {
        return resolve_workspace_endpoint(local_host, vm_state, ssh_tunnel).await;
    }
    resolve_download_endpoint_with_lookup(
        local_host,
        vm_state,
        host_id,
        |id| ssh_tunnel.endpoint_for_host(id),
        || (ssh_tunnel.active_endpoint(), ssh_tunnel.status().active_host_id.is_some()),
    )
    .await
}

#[tauri::command]
pub(super) async fn host_download_terminal_file(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    local_host: tauri::State<'_, Arc<LocalHostState>>,
    vm_state: tauri::State<'_, Arc<vm::VmState>>,
    path: String,
    cwd: Option<String>,
    suggested_name: Option<String>,
    host_id: Option<String>,
) -> std::result::Result<DownloadFileResult, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口下载文件".into());
    }
    let trimmed_path = path.trim();
    if trimmed_path.is_empty()
        || trimmed_path.len() > MAX_DOWNLOAD_PATH_LEN
        || trimmed_path.chars().any(char::is_control)
    {
        return Err("无效的文件路径".into());
    }
    let cleaned_cwd = match cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(c) => {
            if c.len() > MAX_DOWNLOAD_PATH_LEN || c.chars().any(char::is_control) {
                return Err("无效的工作目录路径".into());
            }
            Some(c.to_owned())
        }
        None => None,
    };

    let ssh_tunnel = app.state::<Arc<SshTunnelManager>>();
    let (base_url, token, _is_loopback) = resolve_download_endpoint_for_host(
        local_host.inner(),
        vm_state.inner(),
        ssh_tunnel.inner(),
        host_id.as_deref(),
    )
    .await?;
    let validated_origin = validate_loopback_http_origin(&base_url)?;

    let settings_file =
        download_settings_path(&app).map_err(|e| format!("无法读取下载目录设置：{e}"))?;
    let default_dir = default_download_dir(&app);
    let download_dir_info = resolve_download_dir_info(&settings_file, &default_dir);
    let target_dir = PathBuf::from(&download_dir_info.path);

    let mut download_url = reqwest::Url::parse(&format!(
        "{}/api/terminal/files/download",
        validated_origin.trim_end_matches('/')
    ))
    .map_err(|e| format!("无法构造下载地址：{e}"))?;
    {
        let mut pairs = download_url.query_pairs_mut();
        pairs.append_pair("path", trimmed_path);
        if let Some(c) = cleaned_cwd.as_deref() {
            pairs.append_pair("cwd", c);
        }
    }

    let client = download_loopback_http_client()?;
    let mut resp = client
        .get(download_url)
        .bearer_auth(&token)
        .send()
        .await
        .map_err(|err| {
            if err.is_timeout() {
                "下载连接超时，请稍后重试".to_owned()
            } else {
                "无法连接工作区服务，请确认工作区已启动".to_owned()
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
            let take = chunk.len().min(remaining);
            err_buf.extend_from_slice(&chunk[..take]);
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
        if status == reqwest::StatusCode::UNAUTHORIZED {
            return Err("工作区管理令牌无效（HTTP 401）".into());
        }
        return Err(format!("下载失败（HTTP {}）", status.as_u16()));
    }

    let clean_name = sanitize_download_file_name(suggested_name.as_deref(), trimmed_path);
    let result = stream_response_to_download_dir(
        resp,
        &target_dir,
        &clean_name,
        MAX_TERMINAL_DOWNLOAD_BYTES,
    )
    .await?;
    session_reveal_allowlist().record(Path::new(&result.saved_path));
    Ok(result)
}

pub(super) fn validate_revealable_path(raw: &str, allowlist: &RevealAllowlist) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_DOWNLOAD_PATH_LEN
        || trimmed.chars().any(char::is_control)
    {
        return Err("无效的文件路径".into());
    }
    let target = PathBuf::from(trimmed);
    if !target.is_absolute() {
        return Err("文件路径必须为绝对路径".into());
    }
    std::fs::symlink_metadata(&target).map_err(|_| "文件不存在或已被移动".to_string())?;
    if !allowlist.contains(&target) {
        return Err("安全策略仅允许在访达中显示本次下载的文件".into());
    }
    Ok(target)
}

#[tauri::command]
pub(super) fn host_reveal_in_finder(
    window: tauri::WebviewWindow,
    path: String,
) -> std::result::Result<(), String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口中操作".into());
    }
    let target = validate_revealable_path(&path, session_reveal_allowlist())?;

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/open")
            .arg("-R")
            .arg(&target)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| format!("无法在访达中显示文件：{e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = target;
        Err("当前平台暂不支持在访达中显示".into())
    }
}
