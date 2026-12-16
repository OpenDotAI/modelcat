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
    if cfg!(debug_assertions)
        && std::env::var_os("MODELCAT_OAUTH_PREVIEW").is_some()
        && url.scheme() == "http"
        && url.host_str() == Some("claude-oauth.fixture.invalid")
        && url.path() == "/authorize"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
    {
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
