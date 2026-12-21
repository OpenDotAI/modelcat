mod mode;
mod probe;

#[cfg(test)]
mod tests;

pub use mode::{
    clear_remote_vps_token, get_remote_vps_token, legacy_vm_available_in, load_target_mode,
    save_target_mode, set_remote_vps_token, validate_target_mode, TargetMode, TargetModeView,
    DEFAULT_LOCAL_BIND, REMOTE_VPS_TOKEN_KEY, TARGET_MODE_FILE,
};

use anyhow::{bail, ensure, Context, Result};
use mode::{has_remote_token, is_loopback_host, origin_for_mode, read_local_control_token};
use probe::{
    probe_local_channel_node, stop_running_server, verify_remote_target, LocalNodeProbe,
    RunningLocalHost,
};
use std::{
    net::SocketAddr,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, RwLock,
    },
    time::Duration,
};
use tokio::sync::Mutex;

pub struct LocalHostState {
    config_path: RwLock<PathBuf>,
    resource_dir: RwLock<Option<PathBuf>>,
    ssh_tunnel: RwLock<Option<Arc<crate::ssh_tunnel::SshTunnelManager>>>,
    mode: RwLock<TargetMode>,
    allowed_origin: RwLock<Option<String>>,
    exit_requested: AtomicBool,
    lifecycle: Mutex<()>,
    running: Mutex<Option<RunningLocalHost>>,
}

impl Default for LocalHostState {
    fn default() -> Self {
        let default_path = PathBuf::from(crate::state::data_dir()).join(TARGET_MODE_FILE);
        Self::with_config_path_unloaded(default_path)
    }
}

impl LocalHostState {
    pub fn new() -> Self {
        Self::default()
    }

    fn with_config_path_unloaded(path: PathBuf) -> Self {
        let mode = TargetMode::default();
        let origin = origin_for_mode(&mode);
        Self {
            config_path: RwLock::new(path),
            resource_dir: RwLock::new(None),
            ssh_tunnel: RwLock::new(None),
            mode: RwLock::new(mode),
            allowed_origin: RwLock::new(origin),
            exit_requested: AtomicBool::new(false),
            lifecycle: Mutex::new(()),
            running: Mutex::new(None),
        }
    }

    pub fn from_config_path(path: PathBuf) -> Self {
        let state = Self::with_config_path_unloaded(path.clone());
        state.configure_path(path);
        state
    }

    /// Set the persistence path for `target-mode.json`, load any saved config,
    /// update the allowed WebView origin, and return the active `TargetMode`.
    /// If persisted mode is `LegacyVm` on a build without the bundled legacy VM
    /// runtime, fall back cleanly to `LocalHost`.
    pub fn configure_path(&self, path: PathBuf) -> TargetMode {
        let mut loaded = load_target_mode(&path);
        if matches!(loaded, TargetMode::LegacyVm) && !self.is_legacy_vm_available() {
            tracing::warn!(
                "persisted target mode is legacy_vm in {}, but legacy VM runtime is unavailable; falling back to local_host",
                path.display()
            );
            loaded = TargetMode::default();
        }
        *self.config_path.write().unwrap_or_else(|e| e.into_inner()) = path;
        *self.mode.write().unwrap_or_else(|e| e.into_inner()) = loaded.clone();
        self.set_allowed_origin(origin_for_mode(&loaded));
        loaded
    }

    pub fn set_resource_dir(&self, path: Option<PathBuf>) {
        *self
            .resource_dir
            .write()
            .unwrap_or_else(|e| e.into_inner()) = path;
    }

    pub fn set_ssh_tunnel(&self, manager: Option<Arc<crate::ssh_tunnel::SshTunnelManager>>) {
        *self
            .ssh_tunnel
            .write()
            .unwrap_or_else(|e| e.into_inner()) = manager;
    }

    fn current_ssh_tunnel(&self) -> Option<Arc<crate::ssh_tunnel::SshTunnelManager>> {
        self.ssh_tunnel
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn is_legacy_vm_available(&self) -> bool {
        let res_dir = self
            .resource_dir
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        legacy_vm_available_in(res_dir.as_deref())
    }

    pub fn config_path(&self) -> PathBuf {
        self.config_path
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn current_mode(&self) -> TargetMode {
        self.mode.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn is_legacy_vm(&self) -> bool {
        matches!(self.current_mode(), TargetMode::LegacyVm)
    }

    pub fn allowed_origin(&self) -> Option<String> {
        self.allowed_origin
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn set_allowed_origin(&self, origin: Option<String>) {
        *self
            .allowed_origin
            .write()
            .unwrap_or_else(|e| e.into_inner()) = origin;
    }

    pub fn is_origin_allowed(&self, origin: &str) -> bool {
        self.allowed_origin
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .as_deref()
            .is_some_and(|allowed| allowed.eq_ignore_ascii_case(origin))
    }

    /// Marks exit as requested; returns `true` only for the first caller.
    pub fn begin_exit(&self) -> bool {
        !self.exit_requested.swap(true, Ordering::SeqCst)
    }

    pub fn is_exiting(&self) -> bool {
        self.exit_requested.load(Ordering::SeqCst)
    }

    pub async fn running_app(&self) -> Option<Arc<crate::state::App>> {
        self.running
            .lock()
            .await
            .as_ref()
            .filter(|srv| !srv.handle.is_finished())
            .map(|srv| srv.app.clone())
    }

    /// Resolve `(base_url, bearer_token, is_loopback)` for the active workspace
    /// (`LocalHost` or `RemoteVps`) so the desktop shell can call workspace APIs
    /// directly without browser cross-origin restrictions.
    pub async fn active_workspace_api(&self) -> Result<(String, String, bool)> {
        match self.current_mode() {
            TargetMode::LocalHost { bind } => {
                {
                    let running = self.running.lock().await;
                    if let Some(srv) = running.as_ref().filter(|s| !s.handle.is_finished()) {
                        return Ok((srv.origin.clone(), srv.token.clone(), true));
                    }
                }
                if let Ok(addr) = bind.trim().parse::<SocketAddr>() {
                    match probe_local_channel_node(addr).await {
                        LocalNodeProbe::Ready { origin, token } => {
                            return Ok((origin, token, true));
                        }
                        LocalNodeProbe::NotPaused { addr } => {
                            bail!(
                                "检测到本机 {addr} 正在运行未暂停的对外接单节点，桌面个人版已拒绝接管；请先停止该进程或更改监听端口"
                            );
                        }
                        LocalNodeProbe::NotFound => {}
                    }
                }
                bail!("工作区未启动，启动后可配置固定出口")
            }
            TargetMode::RemoteVps { base_url, .. } => {
                let token = get_remote_vps_token()?
                    .context("尚未配置远程 VPS 管理令牌（control.token）")?;
                let loopback = reqwest::Url::parse(&base_url)
                    .ok()
                    .and_then(|u| u.host_str().map(is_loopback_host))
                    .unwrap_or(false);
                Ok((base_url, token, loopback))
            }
            TargetMode::LegacyVm => bail!("旧版工作区模式请使用工作区管理接口"),
        }
    }

    pub async fn start_local_host(&self) -> Result<TargetModeView> {
        let _guard = self.lifecycle.lock().await;
        self.start_local_host_locked().await
    }

    async fn start_local_host_locked(&self) -> Result<TargetModeView> {
        let bind = match self.current_mode() {
            TargetMode::LocalHost { bind } => bind,
            other => bail!("当前目标模式为 {}，无法启动本机工作区", other.mode_name()),
        };
        let addr: SocketAddr = bind
            .trim()
            .parse()
            .with_context(|| format!("无效的本地监听地址：{bind}"))?;
        ensure!(
            addr.ip().is_loopback(),
            "本地轻量模式仅允许绑定回环地址（127.0.0.1 或 [::1]）"
        );

        // Reuse an already running in-process server if it matches the configured bind.
        let legacy_vm_available = self.is_legacy_vm_available();
        {
            let running = self.running.lock().await;
            if let Some(srv) = running.as_ref() {
                if !srv.handle.is_finished()
                    && (srv.configured_bind == bind || srv.actual_bind == bind)
                {
                    if let Some(ssh_mgr) = self.current_ssh_tunnel() {
                        srv.app.set_ssh_tunnel(Some(ssh_mgr));
                    }
                    self.set_allowed_origin(Some(srv.origin.clone()));
                    return Ok(TargetModeView {
                        mode: "local_host".into(),
                        active_url: Some(srv.origin.clone()),
                        token: Some(srv.token.clone()),
                        healthy: true,
                        has_remote_token: has_remote_token(),
                        bind: srv.actual_bind.clone(),
                        remote_url: None,
                        remote_label: None,
                        legacy_vm_available,
                    });
                }
            }
        }

        // Attach ONLY if a local channel-node instance is already healthy with matching local token
        // AND is confirmed to be paused (personal mode); refuse adopting an unpaused selling node.
        match probe_local_channel_node(addr).await {
            LocalNodeProbe::Ready { origin, token } => {
                if let Some(old) = self.running.lock().await.take() {
                    stop_running_server(old).await;
                }
                self.set_allowed_origin(Some(origin.clone()));
                return Ok(TargetModeView {
                    mode: "local_host".into(),
                    active_url: Some(origin),
                    token: Some(token),
                    healthy: true,
                    has_remote_token: has_remote_token(),
                    bind: addr.to_string(),
                    remote_url: None,
                    remote_label: None,
                    legacy_vm_available,
                });
            }
            LocalNodeProbe::NotPaused { addr } => {
                bail!(
                    "检测到本机 {addr} 正在运行未暂停的对外接单节点，桌面个人版拒绝接管；请先停止该进程或更改监听端口"
                );
            }
            LocalNodeProbe::NotFound => {}
        }

        // Start in-process Axum server with vm_workspace == false, personal_only == true.
        // Bind the new listener BEFORE stopping any existing server so bind failures
        // preserve the previous working instance.
        let listener = tokio::net::TcpListener::bind(addr)
            .await
            .with_context(|| format!("无法监听本地端口 {addr}，请检查端口是否被其他程序占用"))?;
        let actual_addr = listener.local_addr()?;
        let actual_bind = actual_addr.to_string();
        let origin = format!("http://{actual_addr}");

        let app = crate::state::App::open_with_options(false, true).await?;
        if let Some(ssh_mgr) = self.current_ssh_tunnel() {
            app.set_ssh_tunnel(Some(ssh_mgr));
        }
        // Personal Desktop Client Constitution: always keep public market selling paused on
        // local desktop startup while leaving personal private_bridge_paused untouched (default false).
        // Fail closed (do not spawn gateway::supervise) if persisting paused=true fails.
        if !app.config.read().await.paused {
            app.set_paused(true)
                .await
                .context("无法将本地桌面节点设为个人模式，已中止启动")?;
        }
        app.set_local_listen_port(actual_addr.port());
        app.runtime.write().await.connection = "unbound".into();
        let token = app.token.clone();

        if let Some(old) = self.running.lock().await.take() {
            stop_running_server(old).await;
        }

        if let Err(err) = crate::traffic::checkpoint(&app, true).await {
            tracing::warn!("local host initial traffic checkpoint failed: {err}");
        }
        let (stop_traffic, traffic_shutdown) = tokio::sync::oneshot::channel();
        let traffic_handle = tokio::spawn(crate::traffic::collect(app.clone(), traffic_shutdown));
        let gateway_handle = tokio::spawn(crate::gateway::supervise(app.clone()));
        let pricing_handle = tokio::spawn(crate::pricing::maintain(app.clone()));
        let draining = app.clone();
        let warmup_handle = tokio::spawn(crate::warmup::supervise(app.clone()));
        let egress_warmup_handle =
            crate::control::spawn_egress_proxy_warmup(app.clone(), "desktop_startup");
        let router = crate::control::router(app.clone());
        let handle = tokio::spawn(async move {
            let result = axum::serve(
                listener,
                router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                draining.shutdown_requested.notified().await;
                let _ = tokio::time::timeout(Duration::from_millis(1500), draining.drain()).await;
            })
            .await;
            if let Err(error) = result {
                tracing::error!("in-process local host server stopped with error: {error}");
            }
        });

        *self.running.lock().await = Some(RunningLocalHost {
            app,
            configured_bind: bind,
            actual_bind: actual_bind.clone(),
            origin: origin.clone(),
            token: token.clone(),
            handle,
            gateway_handle,
            pricing_handle,
            warmup_handle,
            egress_warmup_handle,
            stop_traffic: Some(stop_traffic),
            traffic_handle,
        });
        self.set_allowed_origin(Some(origin.clone()));

        Ok(TargetModeView {
            mode: "local_host".into(),
            active_url: Some(origin),
            token: Some(token),
            healthy: true,
            has_remote_token: has_remote_token(),
            bind: actual_bind,
            remote_url: None,
            remote_label: None,
            legacy_vm_available,
        })
    }

    pub async fn current_view(&self) -> TargetModeView {
        let mode = self.current_mode();
        let remote_token_present = has_remote_token();
        let legacy_vm_available = self.is_legacy_vm_available();
        match mode {
            TargetMode::LocalHost { bind } => {
                {
                    let running = self.running.lock().await;
                    if let Some(srv) = running.as_ref().filter(|s| !s.handle.is_finished()) {
                        self.set_allowed_origin(Some(srv.origin.clone()));
                        return TargetModeView {
                            mode: "local_host".into(),
                            active_url: Some(srv.origin.clone()),
                            token: Some(srv.token.clone()),
                            healthy: true,
                            has_remote_token: remote_token_present,
                            bind: srv.actual_bind.clone(),
                            remote_url: None,
                            remote_label: None,
                            legacy_vm_available,
                        };
                    }
                }
                if let Ok(addr) = bind.trim().parse::<SocketAddr>() {
                    if let LocalNodeProbe::Ready { origin, token } =
                        probe_local_channel_node(addr).await
                    {
                        self.set_allowed_origin(Some(origin.clone()));
                        return TargetModeView {
                            mode: "local_host".into(),
                            active_url: Some(origin),
                            token: Some(token),
                            healthy: true,
                            has_remote_token: remote_token_present,
                            bind: addr.to_string(),
                            remote_url: None,
                            remote_label: None,
                            legacy_vm_available,
                        };
                    }
                    let origin = format!("http://{addr}");
                    if addr.port() != 0 {
                        self.set_allowed_origin(Some(origin.clone()));
                    }
                    return TargetModeView {
                        mode: "local_host".into(),
                        active_url: (addr.port() != 0).then_some(origin),
                        token: read_local_control_token(),
                        healthy: false,
                        has_remote_token: remote_token_present,
                        bind: addr.to_string(),
                        remote_url: None,
                        remote_label: None,
                        legacy_vm_available,
                    };
                }
                TargetModeView {
                    mode: "local_host".into(),
                    active_url: None,
                    token: read_local_control_token(),
                    healthy: false,
                    has_remote_token: remote_token_present,
                    bind,
                    remote_url: None,
                    remote_label: None,
                    legacy_vm_available,
                }
            }
            TargetMode::RemoteVps { base_url, label } => {
                self.set_allowed_origin(
                    reqwest::Url::parse(&base_url)
                        .ok()
                        .map(|u| u.origin().ascii_serialization()),
                );
                let token = get_remote_vps_token().ok().flatten();
                let healthy = verify_remote_target(&base_url, token.as_deref())
                    .await
                    .is_ok();
                TargetModeView {
                    mode: "remote_vps".into(),
                    active_url: Some(base_url.clone()),
                    token,
                    healthy,
                    has_remote_token: remote_token_present,
                    bind: DEFAULT_LOCAL_BIND.to_owned(),
                    remote_url: Some(base_url),
                    remote_label: label,
                    legacy_vm_available,
                }
            }
            TargetMode::LegacyVm if !legacy_vm_available => {
                let fallback = TargetMode::default();
                let bind = match &fallback {
                    TargetMode::LocalHost { bind } => bind.clone(),
                    _ => DEFAULT_LOCAL_BIND.to_owned(),
                };
                *self.mode.write().unwrap_or_else(|e| e.into_inner()) = fallback.clone();
                self.set_allowed_origin(origin_for_mode(&fallback));
                TargetModeView {
                    mode: "local_host".into(),
                    active_url: None,
                    token: read_local_control_token(),
                    healthy: false,
                    has_remote_token: remote_token_present,
                    bind,
                    remote_url: None,
                    remote_label: None,
                    legacy_vm_available,
                }
            }
            TargetMode::LegacyVm => {
                self.set_allowed_origin(None);
                TargetModeView {
                    mode: "legacy_vm".into(),
                    active_url: None,
                    token: None,
                    healthy: false,
                    has_remote_token: remote_token_present,
                    bind: DEFAULT_LOCAL_BIND.to_owned(),
                    remote_url: None,
                    remote_label: None,
                    legacy_vm_available,
                }
            }
        }
    }

    pub async fn set_target_mode(
        &self,
        mode: TargetMode,
        remote_token: Option<String>,
    ) -> Result<TargetModeView> {
        let normalized = mode.normalized()?;
        let _guard = self.lifecycle.lock().await;
        let path = self.config_path();
        let legacy_vm_available = self.is_legacy_vm_available();

        match &normalized {
            TargetMode::LocalHost { .. } => {
                let prev_mode = self.current_mode();
                *self.mode.write().unwrap_or_else(|e| e.into_inner()) = normalized.clone();
                match self.start_local_host_locked().await {
                    Ok(view) => {
                        if let Err(err) = save_target_mode(&path, &normalized) {
                            *self.mode.write().unwrap_or_else(|e| e.into_inner()) = prev_mode;
                            return Err(err);
                        }
                        Ok(view)
                    }
                    Err(err) => {
                        *self.mode.write().unwrap_or_else(|e| e.into_inner()) = prev_mode;
                        Err(err)
                    }
                }
            }
            TargetMode::RemoteVps { base_url, label } => {
                let supplied_token = remote_token
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
                let candidate_token = supplied_token
                    .clone()
                    .or_else(|| get_remote_vps_token().ok().flatten());

                // Verify BOTH reachability and control.token authentication BEFORE committing.
                verify_remote_target(base_url, candidate_token.as_deref()).await?;

                if let Some(ref raw_token) = supplied_token {
                    set_remote_vps_token(raw_token)?;
                }
                save_target_mode(&path, &normalized)?;
                *self.mode.write().unwrap_or_else(|e| e.into_inner()) = normalized.clone();

                self.shutdown_local_host().await;
                self.set_allowed_origin(
                    reqwest::Url::parse(base_url)
                        .ok()
                        .map(|u| u.origin().ascii_serialization()),
                );
                Ok(TargetModeView {
                    mode: "remote_vps".into(),
                    active_url: Some(base_url.clone()),
                    token: candidate_token,
                    healthy: true,
                    has_remote_token: has_remote_token(),
                    bind: DEFAULT_LOCAL_BIND.to_owned(),
                    remote_url: Some(base_url.clone()),
                    remote_label: label.clone(),
                    legacy_vm_available,
                })
            }
            TargetMode::LegacyVm => {
                save_target_mode(&path, &normalized)?;
                *self.mode.write().unwrap_or_else(|e| e.into_inner()) = normalized.clone();
                self.shutdown_local_host().await;
                self.set_allowed_origin(None);
                Ok(TargetModeView {
                    mode: "legacy_vm".into(),
                    active_url: None,
                    token: None,
                    healthy: false,
                    has_remote_token: has_remote_token(),
                    bind: DEFAULT_LOCAL_BIND.to_owned(),
                    remote_url: None,
                    remote_label: None,
                    legacy_vm_available,
                })
            }
        }
    }

    pub async fn shutdown_local_host(&self) {
        let running = self.running.lock().await.take();
        if let Some(srv) = running {
            stop_running_server(srv).await;
        }
    }

    pub fn shutdown_local_host_blocking(self: &Arc<Self>) {
        const BLOCKING_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(3);
        let state = Arc::clone(self);
        let (done_tx, done_rx) = std::sync::mpsc::sync_channel(1);
        std::thread::spawn(move || {
            if let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            {
                if rt
                    .block_on(tokio::time::timeout(
                        BLOCKING_SHUTDOWN_TIMEOUT,
                        state.shutdown_local_host(),
                    ))
                    .is_err()
                {
                    tracing::warn!(
                        "blocking local host shutdown timed out after {:?}",
                        BLOCKING_SHUTDOWN_TIMEOUT
                    );
                }
            }
            let _ = done_tx.send(());
        });
        if done_rx.recv_timeout(BLOCKING_SHUTDOWN_TIMEOUT).is_err() {
            tracing::warn!(
                "blocking local host shutdown waiter timed out after {:?}",
                BLOCKING_SHUTDOWN_TIMEOUT
            );
        }
    }
}
