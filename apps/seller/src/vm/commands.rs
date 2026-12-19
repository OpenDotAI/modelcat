use super::{
    check_root, driver::Driver, lock_workspace, management_token, prepare_root, profile_root,
    remember_workspace_root, runtime, saved_resources, vm_default_directory, workspace_host_port,
    workspace_root, RuntimeHealth, VmResources, VmState, Workspace, KEEP_WORKSPACE_RUNNING,
    PLATFORM_GATEWAY, PLATFORM_VERIFIED, RESOURCE_FILE, TOOL, WORKSPACE_MARKER,
};
use anyhow::{ensure, Context, Result};
use std::{
    path::{Path, PathBuf},
    process::Command,
    sync::{atomic::Ordering, Arc},
};
use tauri::{Emitter, Manager};

#[tauri::command]
pub async fn vm_resources(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<VmState>>,
    limits: Option<VmResources>,
) -> std::result::Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("请在工具管理中设置工作区资源".into());
    }
    let operation = state.lifecycle.clone().lock_owned().await;
    tauri::async_runtime::spawn_blocking(move || -> Result<serde_json::Value> {
        let _operation = operation;
        resource_limits(workspace_root(None)?, limits)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"))
}

fn resource_limits(root: PathBuf, limits: Option<VmResources>) -> Result<serde_json::Value> {
    let current = if root.join("lima/modelcat/lima.yaml").is_file() {
        let driver = Driver {
            root: root.clone(),
            runtime: runtime()?,
        };
        let output = driver.call(&["list", "--json", "modelcat"])?;
        #[derive(serde::Deserialize)]
        struct Instance {
            cpus: u32,
            memory: u64,
            disk: u64,
        }
        let instance: Instance = serde_json::from_slice(&output.stdout)?;
        VmResources {
            cpus: instance.cpus,
            memory_gib: instance.memory.div_ceil(1 << 30) as u32,
            disk_gib: instance.disk.div_ceil(1 << 30) as u32,
        }
    } else {
        VmResources {
            cpus: 2,
            memory_gib: 2,
            disk_gib: 8,
        }
    };
    let file = root.join("lima/modelcat/disk");
    let min_disk = if file.exists() {
        std::fs::metadata(file)?.len().div_ceil(1 << 30).max(1)
    } else {
        8
    };
    let max_cpu = std::thread::available_parallelism()?.get() as u32;
    let mem = Command::new("/usr/sbin/sysctl")
        .args(["-n", "hw.memsize"])
        .output()?;
    let max_memory = std::str::from_utf8(&mem.stdout)?.trim().parse::<u64>()? >> 30;
    let configured = if let Some(value) = limits {
        ensure!((1..=max_cpu).contains(&value.cpus), "CPU 超出本机范围");
        ensure!(
            (1..=max_memory).contains(&u64::from(value.memory_gib)),
            "内存超出本机范围"
        );
        ensure!(
            u64::from(value.disk_gib) >= min_disk,
            "虚拟磁盘不能小于现有容量（{min_disk} GiB）"
        );
        prepare_root(&root)?;
        let pending = root.join(format!(".resources-{}", uuid::Uuid::new_v4()));
        std::fs::write(&pending, serde_json::to_vec(&value)?)?;
        std::fs::rename(pending, root.join(RESOURCE_FILE))?;
        value
    } else {
        saved_resources(&root)?.unwrap_or(current)
    };
    Ok(serde_json::json!({
        "limits": configured,
        "current": current,
        "min_disk": min_disk,
        "max_cpu": max_cpu,
        "max_memory": max_memory,
    }))
}

#[tauri::command]
pub async fn vm_usage(
    window: tauri::WebviewWindow,
    seconds: u32,
) -> std::result::Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("请在工具管理中查看用量".into());
    }
    usage(None, seconds).await.map_err(|e| format!("{e:#}"))
}

async fn usage(directory: Option<&Path>, seconds: u32) -> Result<serde_json::Value> {
    let root = workspace_root(directory)?;
    let driver = Driver {
        root,
        runtime: runtime()?,
    };
    ensure!([0, 300, 3600, 86400].contains(&seconds), "无效的监控时段");
    let mut cmd = tokio::process::Command::from(driver.command());
    cmd.args([
        "shell",
        "modelcat",
        "--",
        "python3",
        "-c",
        include_str!("../../vm-monitor.py"),
        &seconds.to_string(),
    ])
    .kill_on_drop(true);
    let output =
        tokio::time::timeout(std::time::Duration::from_secs(5), cmd.output()).await??;
    ensure!(output.status.success(), "工作区采样失败");
    Ok(serde_json::from_slice(&output.stdout)?)
}

pub async fn monitor_workspace(
    app: tauri::AppHandle,
    mut visible_rx: tokio::sync::watch::Receiver<bool>,
) {
    let state = app.state::<Arc<VmState>>().inner().clone();
    while let Some(window) = app.get_webview_window("main") {
        if !*visible_rx.borrow() {
            if visible_rx.changed().await.is_err() {
                break;
            }
            continue;
        }
        let driver = state.workspace.try_lock().ok().and_then(|workspace| {
            workspace.as_ref().map(|workspace| workspace.driver.clone())
        });
        if let Some(driver) = driver {
            let health = driver.inspect_health().await;
            if let Ok(payload) = serde_json::to_string(&health) {
                // Publish only status data to the desktop shell or a standalone node page.
                let _ = window.eval(format!(
                    "if (location.protocol === 'tauri:' || location.origin === 'http://127.0.0.1:{}') {{
                        window.dispatchEvent(new CustomEvent('modelcat-runtime', {{detail: {payload}}}));
                    }}",
                    workspace_host_port()
                ));
            }
        }
        tokio::select! {
            _ = tokio::time::sleep(std::time::Duration::from_secs(5)) => {}
            changed = visible_rx.changed() => {
                if changed.is_err() {
                    break;
                }
            }
        }
    }
}

pub(super) async fn stop_saved_workspace(root: PathBuf) -> Result<()> {
    let _lock = lock_workspace(&root)
        .context("close the ModelCat window, or choose Stop Workspace from its menu")?;
    Driver {
        root,
        runtime: runtime()?,
    }
    .shutdown()
    .await
}

pub async fn stop_workspace_command(directory: Option<&Path>) -> Result<()> {
    let root = workspace_root(directory)?;
    ensure!(
        root.join(WORKSPACE_MARKER).is_file(),
        "open the ModelCat workspace first"
    );
    stop_saved_workspace(root).await?;
    println!("ModelCat workspace stopped");
    Ok(())
}

pub fn run_tool_command(directory: Option<&Path>, action: &crate::ToolAction) -> Result<()> {
    use crate::ToolAction;
    let root = workspace_root(directory)?;
    ensure!(
        root.join(WORKSPACE_MARKER).is_file(),
        "open the ModelCat workspace first"
    );
    let driver = Driver {
        root,
        runtime: runtime()?,
    };
    ensure!(driver.is_running()?, "工作区已停止");
    let (command, tool, extra): (&str, &str, &[&str]) = match action {
        ToolAction::Start { tool } => return driver.launch_tool(tool, "start"),
        ToolAction::Restart { tool } => return driver.launch_tool(tool, "restart"),
        ToolAction::Authorize { tool } => ("authorize", tool, &[]),
        ToolAction::Status { tool } => ("status", tool, &[]),
        ToolAction::Network { tool, mode } => (mode.as_str(), tool, &[]),
        ToolAction::Stop { tool } => ("stop", tool, &[]),
        ToolAction::Logs { tool } => ("logs", tool, &[]),
        ToolAction::Autostart { tool, state } => ("autostart", tool, &[state]),
        ToolAction::Run { tool, args } => {
            use std::io::IsTerminal;
            let mut command = driver.command();
            command.args([
                "shell",
                "modelcat",
                "--",
                "sh",
                "-c",
                TOOL,
                "modelcat-tool",
                "run",
                tool,
            ]);
            command.arg(if std::io::stdin().is_terminal() {
                "tty"
            } else {
                "stdin"
            });
            let result = command.args(args).status()?;
            ensure!(result.success(), "{tool} exited with {result}");
            return Ok(());
        }
    };
    print!("{}", driver.tool(command, tool, extra)?);
    Ok(())
}

#[tauri::command]
pub fn vm_platform_gateway() -> &'static str {
    PLATFORM_GATEWAY
}

#[tauri::command]
pub fn vm_platform_verified() -> bool {
    check_root(Path::new(&vm_default_directory()))
        .is_ok_and(|root| root.join(PLATFORM_VERIFIED).is_file())
}

#[tauri::command]
pub async fn vm_verify_platform(key: String) -> std::result::Result<(), String> {
    let root = profile_root(None).map_err(|e| e.to_string())?;
    login_platform(&key, &root)
        .await
        .map_err(|e| format!("{e:#}"))
}

pub async fn login_platform(key: &str, root: &Path) -> Result<()> {
    channel_node::onboarding::verify_platform(PLATFORM_GATEWAY, key).await?;
    prepare_root(root)?;
    std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(root.join(PLATFORM_VERIFIED))?;
    Ok(())
}

#[tauri::command]
pub async fn vm_logout_platform(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<VmState>>,
) -> std::result::Result<(), String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 主窗口退出登录".into());
    }
    let worker = state.inner().clone();
    let operation = worker.lifecycle.clone().lock_owned().await;
    tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        let _operation = operation;
        let root = check_root(Path::new(&vm_default_directory()))?;
        worker.stop(true)?;
        match std::fs::remove_file(root.join(PLATFORM_VERIFIED)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error).context("无法清除本机平台登录状态"),
        }
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
pub async fn vm_attach_workspace(
    directory: String,
    state: tauri::State<'_, Arc<VmState>>,
) -> std::result::Result<bool, String> {
    let result: Result<bool> = async {
        let root = check_root(Path::new(&directory))?;
        if !root.join(WORKSPACE_MARKER).is_file() || !root.join("lima/modelcat/lima.yaml").is_file()
        {
            return Ok(false);
        }
        let _operation = state.lifecycle.lock().await;
        if state.exit_requested.load(Ordering::SeqCst) {
            return Ok(false);
        }
        if state.workspace.lock().unwrap().is_some() {
            return Ok(true);
        }
        let driver = Driver {
            root,
            runtime: runtime()?,
        };
        let lock =
            lock_workspace(&driver.root).context("此工作区已在另一个 ModelCat 窗口中打开")?;
        if !driver.inspect_running().await? {
            return Ok(false);
        }
        let monitor = driver.clone();
        tauri::async_runtime::spawn_blocking(move || monitor.start_monitor());
        *state.workspace.lock().unwrap() = Some(Workspace {
            driver,
            _lock: lock,
            management_url: None,
        });
        Ok(true)
    }
    .await;
    result.map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub async fn vm_tool(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<VmState>>,
    tool: String,
    action: String,
) -> std::result::Result<String, String> {
    if window.label() != "main" || !channel_node::tool_config::TOOLS.contains(&tool.as_str()) {
        return Err("工具操作无效".into());
    }
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<String> {
        let workspace = state.workspace.lock().unwrap();
        let driver = &workspace.as_ref().context("请先打开工作区")?.driver;
        match action.as_str() {
            "start" | "restart" => driver.launch_tool_progress(&tool, &action, |message| {
                let _ = window.emit(
                    "tool-start-progress",
                    serde_json::json!({"tool": tool, "message": message}),
                );
            })?,
            "status" | "logs" | "authorize" | "stop" | "online" | "offline" => {
                return driver.tool(&action, &tool, &[]);
            }
            "enable" | "disable" => return driver.tool("autostart", &tool, &[&action]),
            _ => anyhow::bail!("工具操作无效"),
        }
        Ok(String::new())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

fn stop_on_exit(root: &Path, enabled: Option<bool>) -> Result<bool> {
    let preference = root.join(KEEP_WORKSPACE_RUNNING);
    match enabled {
        Some(false) => {
            prepare_root(root)?;
            std::fs::OpenOptions::new()
                .create(true)
                .truncate(false)
                .write(true)
                .open(&preference)?;
        }
        Some(true) => match std::fs::remove_file(&preference) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        },
        None => {}
    }
    Ok(!preference.try_exists()?)
}

pub(super) fn read_stop_on_exit() -> Result<bool> {
    stop_on_exit(&check_root(Path::new(&vm_default_directory()))?, None)
}

pub fn stop_workspace_on_system_exit(app: &tauri::AppHandle) {
    // AppKit cannot defer this event. Use a separate thread to avoid nesting Tokio runtimes.
    let state = app.state::<Arc<VmState>>().inner().clone();
    let result = std::thread::spawn(move || state.stop_on_exit(|| {}))
        .join()
        .map_err(|_| anyhow::anyhow!("停止工作区失败"))
        .and_then(|result| result);
    if let Err(error) = result {
        eprintln!("停止工作区失败：{error:#}");
    }
}

#[tauri::command]
pub fn vm_stop_on_exit(
    window: tauri::WebviewWindow,
    enabled: Option<bool>,
) -> std::result::Result<bool, String> {
    if window.label() != "main" {
        return Err("请在 ModelCat 设置中修改此选项".into());
    }
    check_root(Path::new(&vm_default_directory()))
        .and_then(|root| stop_on_exit(&root, enabled))
        .map_err(|error| format!("无法访问关闭偏好。{error:#}"))
}

pub fn stop_workspace(app: &tauri::AppHandle, exit: bool) {
    let state = app.state::<Arc<VmState>>().inner().clone();
    if exit && state.exit_requested.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _operation = state.lifecycle.lock().await;
        if !exit && state.exit_requested.load(Ordering::SeqCst) {
            return;
        }
        let window = app.get_webview_window("main");
        let original_title = window.as_ref().and_then(|window| window.title().ok());
        let progress_window = window.clone();
        let worker = state.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            let show_stopping = || {
                if let Some(window) = progress_window {
                    let _ = window.emit_to("main", "workspace-stopping", ());
                    let _ = window.set_title("ModelCat 正在停止工作区…");
                }
            };
            if exit {
                worker.stop_on_exit(show_stopping)
            } else {
                show_stopping();
                worker.stop(true)
            }
        })
        .await
        .map_err(anyhow::Error::from)
        .and_then(|result| result);
        let message = match result {
            Ok(()) if exit => {
                app.exit(0);
                return;
            }
            Ok(()) => None,
            Err(error) => Some(format!("停止工作区失败：{error:#}")),
        };
        if exit {
            state.exit_requested.store(false, Ordering::SeqCst);
        }
        if let Some(window) = window {
            if let Some(title) = original_title {
                let _ = window.set_title(&title);
            }
            let mut url = tauri::Url::parse("tauri://localhost/vm.html").unwrap();
            if let Some(message) = message {
                url.query_pairs_mut().append_pair("status", &message);
            }
            let _ = window.navigate(url);
            crate::desktop::show_main_window(&app);
        }
    });
}

#[tauri::command]
pub fn vm_stop(app: tauri::AppHandle) {
    stop_workspace(&app, false);
}

#[tauri::command]
pub async fn vm_open(
    state: tauri::State<'_, Arc<VmState>>,
) -> std::result::Result<Option<String>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<String>> {
        let mut workspace = state.workspace.lock().unwrap();
        let Some(workspace) = workspace.as_mut() else {
            return Ok(None);
        };
        if workspace.management_url.is_none() {
            let url = workspace.driver.management_url()?;
            management_token(&url)?;
            workspace.management_url = Some(url);
        }
        Ok(workspace
            .management_url
            .as_ref()
            .map(|url| url.as_str().to_owned()))
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
pub async fn vm_start(
    directory: String,
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<VmState>>,
) -> std::result::Result<String, String> {
    if !vm_platform_verified() {
        return Err("请先验证 CAT API Key".into());
    }
    let state = state.inner().clone();
    let operation = state
        .lifecycle
        .clone()
        .try_lock_owned()
        .map_err(|_| "请等待当前工作区操作完成")?;
    if state.exit_requested.load(Ordering::SeqCst) {
        return Err("ModelCat 正在退出".into());
    }
    let worker = state.clone();
    let progress = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<String> {
        let _operation = operation;
        let root = check_root(Path::new(&directory))?;
        start_managed(&worker, root, &profile_root(None)?, |message| {
            let _ = progress.emit_to("main", "workspace-start-progress", message);
        })
        .map(Into::into)
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r.map_err(|e| format!("{e:#}")))
}

fn start_managed(
    state: &VmState,
    root: PathBuf,
    default: &Path,
    report: impl Fn(&str),
) -> Result<tauri::Url> {
    let driver = Driver {
        root,
        runtime: runtime()?,
    };
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    if driver.root.join(WORKSPACE_MARKER).is_file() {
        report("正在检查工作区…");
        runtime.block_on(driver.inspect_running())?;
    }
    prepare_root(&driver.root)?;
    let lock =
        lock_workspace(&driver.root).context("无法锁定工作区，请检查是否已在其他窗口打开")?;
    for sub in ["host-home", "cache", "tmp"] {
        std::fs::create_dir_all(driver.root.join(sub))?;
    }
    let was_running = runtime.block_on(driver.inspect_running())?;

    let result = driver.open_workspace(default, was_running, report);
    if result.is_ok()
        || (!was_running && runtime.block_on(driver.stop_if_running()).is_err())
    {
        *state.workspace.lock().unwrap() = Some(Workspace {
            driver,
            _lock: lock,
            management_url: result.as_ref().ok().cloned(),
        });
    }
    result
}

#[derive(clap::Subcommand)]
pub enum WorkspaceAction {
    Start,
    Stop,
    Status,
    /// Show limits, or set all three together. Changes apply on the next start.
    Resources {
        #[arg(long, requires_all = ["memory_gib", "disk_gib"])]
        cpus: Option<u32>,
        #[arg(long, requires = "cpus")]
        memory_gib: Option<u32>,
        #[arg(long, requires = "cpus")]
        disk_gib: Option<u32>,
    },
    /// Read the latest sample or 300, 3600, or 86400 seconds of history.
    Monitor {
        #[arg(long, default_value_t = 0)]
        seconds: u32,
    },
    /// Get or change the desktop stop-on-exit preference.
    StopOnExit { enabled: Option<bool> },
    /// Show the current workspace path.
    Directory { path: Option<PathBuf> },
    /// Sign out of the platform after stopping the workspace.
    Logout,
}

pub async fn workspace_cli(directory: Option<&Path>, action: &WorkspaceAction) -> Result<()> {
    let default = profile_root(directory)?;
    let root = workspace_root(directory)?;
    match action {
        WorkspaceAction::Start => {
            ensure!(
                default.join(PLATFORM_VERIFIED).is_file(),
                "run modelcat login first"
            );
            tokio::task::spawn_blocking(move || {
                start_managed(&VmState::default(), root, &default, |stage| {
                    eprintln!("{stage}")
                })
                .map(|_| ())
            })
            .await??;
            println!("Workspace started");
        }
        WorkspaceAction::Stop => return stop_workspace_command(directory).await,
        WorkspaceAction::Logout => {
            if root.join("lima/modelcat/lima.yaml").is_file() {
                stop_saved_workspace(root).await?;
            }
            match std::fs::remove_file(default.join(PLATFORM_VERIFIED)) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                _ => {}
            }
        }
        WorkspaceAction::Status => {
            let running = root.join("lima/modelcat/lima.yaml").is_file();
            let health = if running {
                Driver {
                    root,
                    runtime: runtime()?,
                }
                .inspect_health()
                .await
            } else {
                RuntimeHealth {
                    vm_running: Some(false),
                    ..Default::default()
                }
            };
            println!(
                "{}",
                serde_json::json!({
                    "verified": default.join(PLATFORM_VERIFIED).is_file(),
                    "runtime": health,
                })
            );
        }
        WorkspaceAction::Resources {
            cpus,
            memory_gib,
            disk_gib,
        } => {
            let limits = cpus
                .zip(*memory_gib)
                .zip(*disk_gib)
                .map(|((cpus, memory_gib), disk_gib)| VmResources {
                    cpus,
                    memory_gib,
                    disk_gib,
                });
            println!("{}", resource_limits(root, limits)?);
        }
        WorkspaceAction::Monitor { seconds } => println!("{}", usage(directory, *seconds).await?),
        WorkspaceAction::StopOnExit { enabled } => {
            println!("{}", stop_on_exit(&default, *enabled)?)
        }
        WorkspaceAction::Directory { path } => {
            if let Some(path) = path {
                ensure!(
                    directory.is_none(),
                    "use directory PATH without --data-dir to change the saved location"
                );
                let target = check_root(path)?;
                prepare_root(&default)?;
                let _lock = lock_workspace(&root)?;
                if root.join("lima/modelcat/lima.yaml").is_file() {
                    let driver = Driver {
                        root: root.clone(),
                        runtime: runtime()?,
                    };
                    ensure!(
                        !driver.inspect_running().await?,
                        "stop the current workspace first"
                    );
                }
                prepare_root(&target)?;
                remember_workspace_root(&default, &target)?;
                println!("{}", target.display());
            } else {
                println!("{}", root.display());
            }
        }
    }
    Ok(())
}
