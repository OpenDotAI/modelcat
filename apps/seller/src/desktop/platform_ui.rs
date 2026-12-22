use super::canvas_color;
use anyhow::Result;
use std::path::PathBuf;
use tauri::{Manager, Theme};

#[cfg(target_os = "macos")]
fn choose_macos_project_directory(initial: Option<&str>) -> Result<Option<String>> {
    use anyhow::Context;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSModalResponseCancel, NSModalResponseOK, NSOpenPanel};
    use objc2_foundation::{NSString, NSURL};
    use std::path::Path;

    let main_thread = MainThreadMarker::new().context("无法在主线程打开目录选择器")?;
    let panel = NSOpenPanel::openPanel(main_thread);
    panel.setCanChooseFiles(false);
    panel.setCanChooseDirectories(true);
    panel.setAllowsMultipleSelection(false);
    panel.setPrompt(Some(&NSString::from_str("选择项目目录")));
    panel.setMessage(Some(&NSString::from_str(
        "选择要通过 ModelCat 启动的本地代码项目目录。",
    )));

    let initial_dir = initial
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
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
    anyhow::ensure!(response == NSModalResponseOK, "无法打开项目目录选择器");
    let selected = panel
        .URL()
        .and_then(|url| url.path())
        .context("无法读取所选项目目录")?
        .to_string();
    anyhow::ensure!(
        !selected.chars().any(|c| c.is_control()),
        "项目目录路径包含非法控制字符"
    );
    let path = PathBuf::from(&selected);
    anyhow::ensure!(path.is_dir(), "所选路径不是有效目录");
    Ok(Some(selected))
}

#[tauri::command]
pub(super) async fn choose_project_directory(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    initial: Option<String>,
) -> std::result::Result<Option<String>, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口选择项目目录".into());
    }
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let _ = tx.send(choose_macos_project_directory(initial.as_deref()));
        })
        .map_err(|error| error.to_string())?;
        rx.await
            .map_err(|error| error.to_string())?
            .map_err(|error| format!("{error:#}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, initial);
        Err("此平台暂不支持图形目录选择器".into())
    }
}

#[derive(Clone, Copy, Default, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Appearance {
    #[default]
    System,
    Light,
    Dark,
}

impl Appearance {
    pub(super) fn theme(self) -> Option<Theme> {
        match self {
            Self::System => None,
            Self::Light => Some(Theme::Light),
            Self::Dark => Some(Theme::Dark),
        }
    }
}

pub(super) fn saved_appearance(app: &tauri::AppHandle) -> Result<Appearance> {
    let file = app.path().app_config_dir()?.join("appearance.json");
    match std::fs::read(file) {
        Ok(data) => Ok(serde_json::from_slice(&data)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Appearance::System),
        Err(error) => Err(error.into()),
    }
}

#[tauri::command]
pub(super) fn desktop_appearance(
    window: tauri::WebviewWindow,
    mode: Option<Appearance>,
) -> Result<Appearance, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 设置中更改外观".into());
    }
    let app = window.app_handle();
    let result = (|| -> Result<Appearance> {
        let Some(mode) = mode else {
            return saved_appearance(app);
        };
        let dir = app.path().app_config_dir()?;
        std::fs::create_dir_all(&dir)?;
        let tmp = dir.join(format!("appearance-{}.tmp", uuid::Uuid::new_v4()));
        std::fs::write(&tmp, serde_json::to_vec(&mode)?)?;
        if let Err(error) = std::fs::rename(&tmp, dir.join("appearance.json")) {
            let _ = std::fs::remove_file(tmp);
            return Err(error.into());
        }
        window.set_theme(mode.theme())?;
        window.set_background_color(Some(canvas_color(window.theme()?)))?;
        Ok(mode)
    })();
    result.map_err(|error| format!("无法访问主题偏好：{error}"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum WebviewNavigationDecision {
    Allow,
    OpenExternal,
    DenySilently,
}

pub(super) fn is_loopback_or_local_host(url: &tauri::Url) -> bool {
    let Some(host) = url.host_str() else {
        return true;
    };
    let trimmed = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = trimmed.parse::<std::net::IpAddr>() {
        return match ip {
            std::net::IpAddr::V4(v4) => v4.is_loopback() || v4.is_unspecified(),
            std::net::IpAddr::V6(v6) => {
                v6.is_loopback()
                    || v6.is_unspecified()
                    || v6
                        .to_ipv4_mapped()
                        .is_some_and(|v4| v4.is_loopback() || v4.is_unspecified())
            }
        };
    }
    let domain = trimmed.trim_end_matches('.');
    domain.eq_ignore_ascii_case("localhost")
        || domain.to_ascii_lowercase().ends_with(".localhost")
}

pub(super) fn has_embedded_or_desktop_param(url: &tauri::Url) -> bool {
    url.query_pairs().any(|(key, value)| {
        (key.eq_ignore_ascii_case("embedded") || key.eq_ignore_ascii_case("desktop"))
            && value == "1"
    })
}

pub(super) fn has_token_param_or_fragment(url: &tauri::Url) -> bool {
    if url
        .query_pairs()
        .any(|(key, _)| key.eq_ignore_ascii_case("token"))
    {
        return true;
    }
    if let Some(fragment) = url.fragment() {
        for part in fragment.split('&') {
            if part.is_empty() {
                continue;
            }
            let key = part.split_once('=').map(|(k, _)| k).unwrap_or(part);
            if key.eq_ignore_ascii_case("token") {
                return true;
            }
        }
    }
    false
}

pub(super) fn is_internal_workspace_url(url: &tauri::Url) -> bool {
    has_embedded_or_desktop_param(url)
        || (is_loopback_or_local_host(url) && has_token_param_or_fragment(url))
}

pub(super) fn is_oauth_preview_fixture_url(
    url: &tauri::Url,
    debug_assertions: bool,
    oauth_preview_env: bool,
) -> bool {
    debug_assertions
        && oauth_preview_env
        && url.scheme() == "http"
        && url.host_str() == Some("claude-oauth.fixture.invalid")
        && url.path() == "/authorize"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
}

pub(super) fn should_open_url_externally_with_flags(
    url: &tauri::Url,
    debug_assertions: bool,
    oauth_preview_env: bool,
) -> bool {
    if is_loopback_or_local_host(url) {
        return false;
    }
    if has_embedded_or_desktop_param(url) || has_token_param_or_fragment(url) {
        return false;
    }
    if url.scheme() == "https" {
        return true;
    }
    is_oauth_preview_fixture_url(url, debug_assertions, oauth_preview_env)
}

pub(super) fn should_open_url_externally(url: &tauri::Url) -> bool {
    should_open_url_externally_with_flags(
        url,
        cfg!(debug_assertions),
        std::env::var_os("MODELCAT_OAUTH_PREVIEW").is_some(),
    )
}

pub(super) fn classify_webview_navigation(
    target: &tauri::Url,
    is_allowed_origin: impl FnOnce(&str) -> bool,
    legacy_vm_port: Option<u16>,
) -> WebviewNavigationDecision {
    if target.as_str() == "about:blank" {
        return WebviewNavigationDecision::Allow;
    }
    // Sandboxed HTML previews render inside `<iframe sandbox="allow-scripts" srcdoc="...">`,
    // which WKWebView navigates as `about:srcdoc` (and `about:srcdoc#anchor` for intra-doc links).
    if target.scheme() == "about"
        && target.host_str().is_none()
        && target.path() == "srcdoc"
        && target.query().is_none()
    {
        return WebviewNavigationDecision::Allow;
    }
    if target.scheme() == "tauri" && target.host_str() == Some("localhost") {
        return WebviewNavigationDecision::Allow;
    }
    let origin = target.origin().ascii_serialization();
    if is_allowed_origin(&origin) {
        return WebviewNavigationDecision::Allow;
    }
    let allowed_legacy_vm = legacy_vm_port.is_some_and(|port| {
        target.scheme() == "http"
            && target.host_str() == Some("127.0.0.1")
            && target.port() == Some(port)
    });
    if allowed_legacy_vm {
        return WebviewNavigationDecision::Allow;
    }
    if should_open_url_externally(target) {
        WebviewNavigationDecision::OpenExternal
    } else {
        WebviewNavigationDecision::DenySilently
    }
}

pub(super) fn validate_external_http_url(raw: &str) -> std::result::Result<tauri::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("链接地址不能为空".into());
    }
    let parsed = tauri::Url::parse(trimmed).map_err(|_| "无效的链接地址".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!(
            "安全策略仅允许打开 http/https 链接（已拒绝 {}）",
            parsed.scheme()
        ));
    }
    if parsed.host_str().is_none() {
        return Err("链接缺少有效主机名".into());
    }
    if is_internal_workspace_url(&parsed) {
        return Err("安全策略禁止在外部浏览器打开内部工作区或含管理令牌的链接".into());
    }
    Ok(parsed)
}

#[tauri::command]
pub(super) fn host_open_external_url(
    window: tauri::WebviewWindow,
    url: String,
) -> std::result::Result<(), String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口打开外部链接".into());
    }
    let parsed = validate_external_http_url(&url)?;
    open_login(&parsed);
    Ok(())
}

pub(super) fn open_login(url: &tauri::Url) {
    // Defense-in-depth: never hand embedded/desktop workspace URLs or loopback
    // tokenized URLs to the system browser, and never log raw tokens/fragments.
    if is_internal_workspace_url(url) {
        return;
    }
    if is_oauth_preview_fixture_url(
        url,
        cfg!(debug_assertions),
        std::env::var_os("MODELCAT_OAUTH_PREVIEW").is_some(),
    ) {
        let Some(root) = std::env::var_os("MODELCAT_VM_DEV_DATA") else {
            return;
        };
        let profile = std::path::PathBuf::from(root).join("oauth-preview-chrome");
        let mut profile_arg = std::ffi::OsString::from("--user-data-dir=");
        profile_arg.push(profile);
        let result = std::process::Command::new(
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        )
        .arg(profile_arg)
        .args([
            "--proxy-server=http://127.0.0.1:18779",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--disable-quic",
            url.as_str(),
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
        if let Err(error) = result {
            eprintln!("Could not open the Chrome preview: {error}");
        }
    } else if matches!(url.scheme(), "http" | "https") {
        #[cfg(target_os = "macos")]
        let _ = std::process::Command::new("/usr/bin/open")
            .arg(url.as_str())
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
        #[cfg(not(target_os = "macos"))]
        let _ = std::process::Command::new("open")
            .arg(url.as_str())
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn();
    }
}
