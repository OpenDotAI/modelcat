use super::{driver::Driver, VmState, DATA_DIRECTORY, WORKSPACE_DIRECTORY, WORKSPACE_MARKER};
use anyhow::{ensure, Context, Result};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

pub(super) fn lock_workspace(root: &Path) -> Result<std::fs::File> {
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.join("app.lock"))?;
    lock.try_lock()?;
    Ok(lock)
}

pub(crate) fn management_token(url: &tauri::Url) -> Result<&str> {
    url.fragment()
        .and_then(|fragment| fragment.strip_prefix("token="))
        .filter(|token| !token.is_empty())
        .context("缺少管理密钥")
}

pub fn workspace_connection(directory: Option<&Path>) -> Result<Option<(String, String)>> {
    if directory.is_some_and(|path| !path.join(WORKSPACE_MARKER).is_file()) {
        return Ok(None);
    }
    let root = workspace_root(directory)?;
    if !root.join(WORKSPACE_MARKER).is_file() {
        return Ok(None);
    }
    let driver = Driver {
        root,
        runtime: runtime()?,
    };
    ensure!(driver.is_running()?, "工作区已停止");
    let url = driver.management_url()?;
    Ok(Some((
        url.origin().ascii_serialization(),
        management_token(&url)?.to_owned(),
    )))
}

pub(super) fn runtime() -> Result<PathBuf> {
    if let Some(path) = std::env::var_os("MODELCAT_VM_RUNTIME") {
        return Ok(path.into());
    }
    Ok(std::env::current_exe()?
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join("Resources/vm-runtime"))
}

pub(super) fn check_root(root: &Path) -> Result<PathBuf> {
    ensure!(
        !root
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir)),
        "存储路径不能包含上级目录跳转"
    );
    ensure!(root.is_absolute(), "请选择绝对路径");
    // Resolve the nearest existing ancestor before creating anything, including symlink aliases.
    let mut ancestor = root;
    while !ancestor.exists() {
        ancestor = ancestor.parent().context("存储路径无效")?;
    }
    let resolved = ancestor
        .canonicalize()?
        .join(root.strip_prefix(ancestor)?);
    if let Some(home) = std::env::var_os("HOME") {
        ensure!(
            !resolved.starts_with(Path::new(&home).canonicalize()?)
                || resolved
                    .file_name()
                    .is_some_and(|name| name == DATA_DIRECTORY),
            "主目录内请使用独立的 ModelCatVMData 目录"
        );
    }
    ensure!(
        resolved.to_string_lossy().len() < 65,
        "目录路径过长，请选择更靠近磁盘根目录的位置"
    );
    ensure!(
        !resolved
            .components()
            .any(|c| c.as_os_str().to_string_lossy().ends_with(".app")),
        "不能把虚拟磁盘放进 App 包内"
    );
    Ok(resolved)
}

fn dev_data_directory() -> Option<PathBuf> {
    if !cfg!(any(debug_assertions, feature = "desktop-preview")) {
        return None;
    }
    let path = PathBuf::from(std::env::var_os("MODELCAT_VM_DEV_DATA")?);
    if path.file_name()?.to_str()? != DATA_DIRECTORY {
        return None;
    }
    Some(path.parent()?.canonicalize().ok()?.join(path.file_name()?))
}

#[tauri::command]
pub fn vm_default_directory() -> String {
    if let Some(directory) = dev_data_directory() {
        return directory.display().to_string();
    }
    let parent = std::env::current_exe()
        .ok()
        .and_then(|exe| {
            exe.ancestors()
                .find(|p| p.extension().is_some_and(|e| e == "app"))
                .and_then(|p| p.parent())
                .map(Path::to_path_buf)
        })
        .unwrap_or_else(|| PathBuf::from("/Applications"));
    parent.join(DATA_DIRECTORY).display().to_string()
}

pub(super) fn workspace_root(directory: Option<&Path>) -> Result<PathBuf> {
    if let Some(directory) = directory {
        return check_root(directory);
    }
    selected_workspace_root(Path::new(&vm_default_directory()))
}

pub(crate) fn codex_profile(create: bool) -> Result<PathBuf> {
    codex_profile_at(None, create)
}

pub(crate) fn codex_profile_at(directory: Option<&Path>, create: bool) -> Result<PathBuf> {
    let root = workspace_root(directory)?;
    if create {
        prepare_root(&root)?;
    }
    crate::codex_login::profile(&root, create)
}

fn selected_workspace_root(default: &Path) -> Result<PathBuf> {
    let default = check_root(default)?;
    match std::fs::read(default.join(WORKSPACE_DIRECTORY)) {
        Ok(data) => check_root(&serde_json::from_slice::<PathBuf>(&data)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(default),
        Err(error) => Err(error.into()),
    }
}

pub(super) fn remember_workspace_root(default: &Path, root: &Path) -> Result<()> {
    if selected_workspace_root(default)
        .as_deref()
        .is_ok_and(|saved| saved == root)
    {
        return Ok(());
    }
    let pending = default.join(format!(".workspace-{}.json", uuid::Uuid::new_v4()));
    let result = (|| -> Result<()> {
        std::fs::write(&pending, serde_json::to_vec(root)?)?;
        std::fs::rename(&pending, default.join(WORKSPACE_DIRECTORY))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(pending);
    }
    result.context("无法保存工作区位置")
}

#[tauri::command]
pub fn vm_workspace_directory() -> std::result::Result<String, String> {
    workspace_root(None)
        .map(|root| root.display().to_string())
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
pub async fn vm_choose_directory(
    directory: String,
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<VmState>>,
) -> std::result::Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let (selected, result) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let _ = selected.send(choose_macos_directory(&directory));
        })
        .map_err(|e| e.to_string())?;
        let selected = result
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| format!("{e:#}"))?;
        if let Some(path) = selected.as_deref() {
            let _operation = state
                .lifecycle
                .try_lock()
                .map_err(|_| "请等待当前工作区操作完成")?;
            if state.workspace.lock().unwrap().is_some() {
                return Err("请先停止工作区，再更改存储位置".into());
            }
            let root = Path::new(path);
            let default =
                check_root(Path::new(&vm_default_directory())).map_err(|e| format!("{e:#}"))?;
            prepare_root(root)
                .and_then(|_| remember_workspace_root(&default, root))
                .map_err(|e| format!("{e:#}"))?;
        }
        Ok(selected)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (directory, app, state);
        Err("此平台不支持选择工作区目录".into())
    }
}

#[cfg(target_os = "macos")]
fn choose_macos_directory(current: &str) -> Result<Option<String>> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSModalResponseCancel, NSModalResponseOK, NSOpenPanel};
    use objc2_foundation::{NSString, NSURL};

    let main_thread = MainThreadMarker::new().context("无法在主线程打开目录选择器")?;
    let panel = NSOpenPanel::openPanel(main_thread);
    panel.setCanChooseFiles(false);
    panel.setCanChooseDirectories(true);
    panel.setAllowsMultipleSelection(false);
    panel.setPrompt(Some(&NSString::from_str("选择")));
    panel.setMessage(Some(&NSString::from_str(
        "选择现有的 ModelCatVMData，或选择要创建工作区的上一级目录。",
    )));
    if let Some(parent) = Path::new(current).parent().and_then(Path::to_str) {
        panel.setDirectoryURL(Some(&NSURL::fileURLWithPath_isDirectory(
            &NSString::from_str(parent),
            true,
        )));
    }
    let response = panel.runModal();
    if response == NSModalResponseCancel {
        return Ok(None);
    }
    ensure!(response == NSModalResponseOK, "无法打开目录选择器");
    let path = panel
        .URL()
        .and_then(|url| url.path())
        .context("无法读取所选目录")?
        .to_string();
    let path = PathBuf::from(path);
    let root = if path.file_name().is_some_and(|name| name == DATA_DIRECTORY) {
        path
    } else {
        path.join(DATA_DIRECTORY)
    };
    Ok(Some(check_root(&root)?.display().to_string()))
}

pub(super) fn prepare_root(root: &Path) -> Result<()> {
    if root.exists() && !root.join(WORKSPACE_MARKER).is_file() {
        // Earlier previews created the account profile before initializing the workspace.
        for entry in root.read_dir()? {
            let entry = entry?;
            ensure!(
                entry.file_name() == crate::codex_login::PROFILE_DIRECTORY
                    && entry.file_type()?.is_dir(),
                "目录包含其他文件，请选择新的存放位置"
            );
        }
    }
    std::fs::create_dir_all(root).context("无法创建工作区目录")?;
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o700))?;
    std::fs::write(root.join(WORKSPACE_MARKER), "ModelCat VM experiment 2\n")?;
    Ok(())
}

pub fn profile_root(directory: Option<&Path>) -> Result<PathBuf> {
    match directory {
        Some(path) => check_root(path),
        None => check_root(Path::new(&vm_default_directory())),
    }
}

pub(crate) fn workspace_host_port() -> u16 {
    if cfg!(any(debug_assertions, feature = "desktop-preview")) {
        return std::env::var("MODELCAT_VM_PORT")
            .or_else(|_| std::env::var("MODELCAT_VM_TEST_PORT"))
            .ok()
            .and_then(|port| port.parse().ok())
            .filter(|port| *port >= 1024)
            .unwrap_or(19701);
    }
    19701
}
