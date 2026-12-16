use super::rpc::healthy;
#[cfg(not(feature = "desktop"))]
use super::rpc::read_token;
#[cfg(unix)]
use crate::tool_api;
use anyhow::{ensure, Result};
use channel_node::{
    control, gateway,
    state::{self, App},
};
use std::{
    fs,
    io::IsTerminal,
    path::PathBuf,
    process::{Command, Stdio},
    time::Duration,
};

pub(super) async fn start(bind: &str) -> Result<()> {
    let base = format!("http://{bind}");
    ensure!(
        !healthy(&base).await,
        "a service is already listening on {bind}"
    );
    let dir = PathBuf::from(state::data_dir());
    fs::create_dir_all(&dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
    }
    let log = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("node.log"))?;
    let mut command = Command::new(std::env::current_exe()?);
    command
        .args(["--bind", bind, "serve"])
        .env("CHANNEL_NODE_DATA", &dir)
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command.spawn()?;
    for _ in 0..150 {
        if healthy(&base).await {
            println!("Node started on {base}. Use `modelcat open` for WebUI.");
            return Ok(());
        }
        if let Some(status) = child.try_wait()? {
            anyhow::bail!("node exited {status}; inspect modelcat logs");
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    anyhow::bail!("node did not become ready; inspect logs (process may still be starting)")
}

#[cfg(not(feature = "desktop"))]
pub(super) fn open_ui(base: &str) -> Result<()> {
    let token = read_token()?;
    #[cfg(target_os = "macos")]
    let opener = "open";
    #[cfg(target_os = "linux")]
    let opener = "xdg-open";
    ensure!(
        Command::new(opener)
            .arg(format!("{base}/#token={token}"))
            .status()?
            .success(),
        "could not open browser"
    );
    Ok(())
}

pub(super) async fn serve(bind: &str) -> Result<()> {
    let _profile_lock = lock_profile()?;
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "warn,channel_node=info".into()),
        )
        .init();
    let listener = tokio::net::TcpListener::bind(bind).await?;
    let app = App::open().await?;
    if let Ok(local_addr) = listener.local_addr() {
        app.set_local_listen_port(local_addr.port());
    }
    #[cfg(unix)]
    let (stop_tools, tool_shutdown) = tokio::sync::watch::channel(false);
    #[cfg(unix)]
    let tools = std::env::var_os("MODELCAT_TOOL_API_DIR")
        .map(|dir| {
            tool_api::serve(
                &PathBuf::from(dir),
                &app.api_token,
                control::local_router(app.clone()),
                tool_shutdown,
            )
        })
        .transpose()?;
    channel_node::traffic::checkpoint(&app, true).await?;
    let (stop_traffic, traffic_shutdown) = tokio::sync::oneshot::channel();
    let traffic = tokio::spawn(channel_node::traffic::collect(app.clone(), traffic_shutdown));
    let gateway = tokio::spawn(gateway::supervise(app.clone()));
    let warmup = tokio::spawn(channel_node::warmup::supervise(app.clone()));
    let egress_warmup = channel_node::control::spawn_egress_proxy_warmup(app.clone(), "startup");
    let prices = tokio::spawn(channel_node::pricing::maintain(app.clone()));
    let refresh_app = app.clone();
    let refresh = tokio::spawn(async move {
        loop {
            // AB-1: Never touch connections or Antigravity accounts in background loops.
            // Only run legacy subscription refresh if non-VM legacy `accounts` rows exist.
            if !refresh_app.vm_workspace && !refresh_app.accounts.read().await.is_empty() {
                refresh_app.refresh_accounts().await;
            }
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });
    if std::io::stdout().is_terminal() {
        println!("MSP WebUI: http://{bind}/#token={}", app.token);
    }
    fs::write(
        PathBuf::from(state::data_dir()).join("node.pid"),
        std::process::id().to_string(),
    )?;
    let draining = app.clone();
    let result = axum::serve(
        listener,
        control::router(app).into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        #[cfg(unix)]
        {
            let mut term =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                    .expect("SIGTERM handler");
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {},
                _ = term.recv() => {},
                _ = draining.shutdown_requested.notified() => {},
            }
        }
        #[cfg(not(unix))]
        let _ = tokio::signal::ctrl_c().await;
        #[cfg(unix)]
        let _ = stop_tools.send(true);
        draining.drain().await;
    })
    .await;
    prices.abort();
    egress_warmup.abort();
    warmup.abort();
    gateway.abort();
    refresh.abort();
    let _ = gateway.await;
    let _ = stop_traffic.send(());
    #[cfg(unix)]
    if let Some(tools) = tools {
        let _ = tools.await;
    }
    let _ = fs::remove_file(PathBuf::from(state::data_dir()).join("node.pid"));
    traffic.await??;
    result?;
    Ok(())
}

pub(super) fn lock_profile() -> Result<fs::File> {
    let dir = PathBuf::from(state::data_dir());
    fs::create_dir_all(&dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
    }
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("node.lock"))?;
    file.try_lock()
        .map_err(|_| anyhow::anyhow!("another node process is using this data directory"))?;
    Ok(file)
}

#[cfg(target_os = "macos")]
fn xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub(super) fn autostart(bind: &str, enable: bool) -> Result<()> {
    let executable = std::env::current_exe()?;
    let data = PathBuf::from(state::data_dir());
    let home = state::home_dir().ok_or_else(|| anyhow::anyhow!("home unavailable"))?;
    #[cfg(target_os = "macos")]
    {
        let path = home.join("Library/LaunchAgents/ai.channel-node.plist");
        if !enable {
            let _ = Command::new("launchctl").arg("unload").arg(&path).status();
            if path.exists() {
                fs::remove_file(path)?;
            }
            return Ok(());
        }
        fs::create_dir_all(path.parent().unwrap())?;
        fs::write(&path, format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?><!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\"><plist version=\"1.0\"><dict><key>Label</key><string>ai.channel-node</string><key>ProgramArguments</key><array><string>{}</string><string>--bind</string><string>{}</string><string>--data-dir</string><string>{}</string><string>serve</string></array><key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict><key>StandardOutPath</key><string>{}</string><key>StandardErrorPath</key><string>{}</string></dict></plist>", xml(&executable.display().to_string()), xml(bind), xml(&data.display().to_string()), xml(&data.join("node.log").display().to_string()), xml(&data.join("node.log").display().to_string())))?;
        ensure!(
            Command::new("launchctl")
                .arg("load")
                .arg(path)
                .status()?
                .success(),
            "launchctl failed"
        );
    }
    #[cfg(target_os = "linux")]
    {
        let path = home.join(".config/systemd/user/channel-node.service");
        if enable {
            fs::create_dir_all(path.parent().unwrap())?;
            let escape = |s: &str| {
                s.replace('\\', "\\\\")
                    .replace('"', "\\\"")
                    .replace('%', "%%")
            };
            fs::write(&path, format!("[Unit]\nDescription=Model service provider node\nAfter=network-online.target\n[Service]\nExecStart=\"{}\" --bind \"{}\" --data-dir \"{}\" serve\nRestart=on-failure\n[Install]\nWantedBy=default.target\n", escape(&executable.display().to_string()), escape(bind), escape(&data.display().to_string())))?;
            ensure!(
                Command::new("systemctl")
                    .args(["--user", "daemon-reload"])
                    .status()?
                    .success(),
                "systemd user session unavailable"
            );
            ensure!(
                Command::new("systemctl")
                    .args(["--user", "enable", "--now", "channel-node"])
                    .status()?
                    .success(),
                "could not enable service"
            );
        } else {
            let _ = Command::new("systemctl")
                .args(["--user", "disable", "--now", "channel-node"])
                .status();
            if path.exists() {
                fs::remove_file(path)?;
            }
        }
    }
    println!("Autostart {}.", if enable { "enabled" } else { "disabled" });
    Ok(())
}
