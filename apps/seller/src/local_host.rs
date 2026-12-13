use anyhow::{anyhow, bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, RwLock,
    },
    time::Duration,
};
use tokio::sync::Mutex;

pub const DEFAULT_LOCAL_BIND: &str = "127.0.0.1:19701";
pub const TARGET_MODE_FILE: &str = "target-mode.json";
pub const REMOTE_VPS_TOKEN_KEY: &str = "desktop.remote_vps_token";

fn default_bind() -> String {
    DEFAULT_LOCAL_BIND.to_owned()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum TargetMode {
    /// Default V0.1 mode: runs `control::router(app)` directly on host `127.0.0.1:<port>`.
    /// Zero Lima VM, zero Docker, zero platform login gate.
    LocalHost {
        #[serde(default = "default_bind")]
        bind: String,
    },
    /// Connect Desktop UI to a remote ModelCat VPS instance.
    RemoteVps {
        base_url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
    },
    /// Legacy opt-in Lima VM workspace (preserved, not default).
    LegacyVm,
}

impl Default for TargetMode {
    fn default() -> Self {
        Self::LocalHost {
            bind: default_bind(),
        }
    }
}

impl TargetMode {
    pub fn mode_name(&self) -> &'static str {
        match self {
            Self::LocalHost { .. } => "local_host",
            Self::RemoteVps { .. } => "remote_vps",
            Self::LegacyVm => "legacy_vm",
        }
    }

    pub fn normalized(&self) -> Result<Self> {
        validate_target_mode(self)?;
        Ok(match self {
            Self::LocalHost { bind } => {
                let addr: SocketAddr = bind.trim().parse()?;
                Self::LocalHost {
                    bind: addr.to_string(),
                }
            }
            Self::RemoteVps { base_url, label } => {
                let normalized_url = normalize_remote_url(base_url)?;
                let normalized_label = label
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned);
                Self::RemoteVps {
                    base_url: normalized_url,
                    label: normalized_label,
                }
            }
            Self::LegacyVm => Self::LegacyVm,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TargetModeView {
    pub mode: String,
    pub active_url: Option<String>,
    pub token: Option<String>,
    pub healthy: bool,
    pub has_remote_token: bool,
    pub bind: String,
    pub remote_url: Option<String>,
    pub remote_label: Option<String>,
    pub legacy_vm_available: bool,
}

fn has_limactl_in_runtime(runtime_dir: &Path) -> bool {
    runtime_dir.join("lima/bin/limactl").is_file()
}

pub fn legacy_vm_available_in(resource_dir: Option<&Path>) -> bool {
    if std::env::var_os("MODELCAT_VM_DEV_DATA").is_some_and(|v| !v.is_empty()) {
        return true;
    }
    if let Some(runtime_dir) = std::env::var_os("MODELCAT_VM_RUNTIME") {
        if has_limactl_in_runtime(Path::new(&runtime_dir)) {
            return true;
        }
    }
    if let Some(res_dir) = resource_dir {
        if has_limactl_in_runtime(&res_dir.join("vm-runtime")) {
            return true;
        }
    }
    std::env::current_exe()
        .ok()
        .and_then(|exe| {
            exe.parent()?
                .parent()
                .map(|contents| contents.join("Resources/vm-runtime"))
        })
        .is_some_and(|runtime_dir| has_limactl_in_runtime(&runtime_dir))
}

fn is_loopback_host(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost")
        || host
            .trim_matches(['[', ']'])
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

fn normalize_remote_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    ensure!(!trimmed.is_empty(), "远程 VPS 地址不能为空");
    ensure!(
        !trimmed.chars().any(|c| c.is_control()),
        "远程 VPS 地址包含非法控制字符"
    );
    let url = reqwest::Url::parse(trimmed).context("远程 VPS 地址格式无效")?;
    ensure!(
        url.username().is_empty() && url.password().is_none(),
        "远程 VPS 地址不能包含用户名或密码"
    );
    ensure!(
        url.query().is_none() && url.fragment().is_none(),
        "远程 VPS 地址不能包含查询参数或锚点"
    );
    let host = url.host_str().context("远程 VPS 地址缺少主机名")?;
    match url.scheme() {
        "https" => {}
        "http" => ensure!(
            is_loopback_host(host),
            "远程 VPS 地址必须使用 https://（仅本机回环地址允许 http://）"
        ),
        other => bail!("不支持的远程地址协议：{other}（仅支持 https://）"),
    }
    let normalized = url.as_str().trim_end_matches('/').to_owned();
    Ok(normalized)
}

pub fn validate_target_mode(mode: &TargetMode) -> Result<()> {
    match mode {
        TargetMode::LocalHost { bind } => {
            let trimmed = bind.trim();
            ensure!(!trimmed.is_empty(), "本地监听地址不能为空");
            let addr: SocketAddr = trimmed
                .parse()
                .with_context(|| format!("本地监听地址格式无效：{trimmed}（例如 127.0.0.1:19701）"))?;
            ensure!(
                addr.ip().is_loopback(),
                "本地轻量模式仅允许绑定回环地址（127.0.0.1 或 [::1]）"
            );
            Ok(())
        }
        TargetMode::RemoteVps { base_url, label } => {
            normalize_remote_url(base_url)?;
            if let Some(label) = label {
                ensure!(
                    !label.chars().any(|c| c.is_control()),
                    "节点备注不能包含控制字符"
                );
                ensure!(label.chars().count() <= 128, "节点备注长度不能超过 128 个字符");
            }
            Ok(())
        }
        TargetMode::LegacyVm => Ok(()),
    }
}

pub fn load_target_mode(path: &Path) -> TargetMode {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return TargetMode::default(),
        Err(error) => {
            tracing::warn!("failed to read {}: {error}", path.display());
            return TargetMode::default();
        }
    };
    let parsed: TargetMode = match serde_json::from_slice(&bytes) {
        Ok(mode) => mode,
        Err(error) => {
            tracing::warn!("invalid target mode JSON in {}: {error}", path.display());
            return TargetMode::default();
        }
    };
    match parsed.normalized() {
        Ok(mode) => mode,
        Err(error) => {
            tracing::warn!("invalid target mode config in {}: {error}", path.display());
            TargetMode::default()
        }
    }
}

pub fn save_target_mode(path: &Path, mode: &TargetMode) -> Result<()> {
    let normalized = mode.normalized()?;
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(parent)
        .with_context(|| format!("无法创建配置目录 {}", parent.display()))?;
    let payload = serde_json::to_vec_pretty(&normalized)?;
    let tmp = parent.join(format!(".target-mode-{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&tmp, payload)
        .with_context(|| format!("无法写入临时配置文件 {}", tmp.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    if let Err(error) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(error).with_context(|| format!("无法保存目标配置到 {}", path.display()));
    }
    Ok(())
}

pub fn get_remote_vps_token() -> Result<Option<String>> {
    Ok(crate::keychain::get(REMOTE_VPS_TOKEN_KEY)?
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty()))
}

pub fn set_remote_vps_token(token: &str) -> Result<()> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        crate::keychain::delete(REMOTE_VPS_TOKEN_KEY)
    } else {
        crate::keychain::set(REMOTE_VPS_TOKEN_KEY, trimmed)
    }
}

pub fn clear_remote_vps_token() -> Result<()> {
    crate::keychain::delete(REMOTE_VPS_TOKEN_KEY)
}

fn has_remote_token() -> bool {
    get_remote_vps_token().ok().flatten().is_some()
}

fn read_local_control_token() -> Option<String> {
    let path = PathBuf::from(crate::state::data_dir()).join("control.token");
    std::fs::read_to_string(path)
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
}

fn origin_for_mode(mode: &TargetMode) -> Option<String> {
    match mode {
        TargetMode::LocalHost { bind } => bind
            .trim()
            .parse::<SocketAddr>()
            .ok()
            .filter(|addr| addr.ip().is_loopback() && addr.port() != 0)
            .map(|addr| format!("http://{addr}")),
        TargetMode::RemoteVps { base_url, .. } => reqwest::Url::parse(base_url)
            .ok()
            .map(|u| u.origin().ascii_serialization()),
        TargetMode::LegacyVm => None,
    }
}

fn loopback_http_client(timeout: Duration) -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()?)
}

fn remote_http_client(base_url: &str, timeout: Duration) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout);
    if reqwest::Url::parse(base_url)
        .ok()
        .and_then(|u| u.host_str().map(is_loopback_host))
        .unwrap_or(false)
    {
        builder = builder.no_proxy();
    }
    Ok(builder.build()?)
}

async fn verify_remote_target(base_url: &str, token: Option<&str>) -> Result<()> {
    let token = token
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("请输入远程节点的管理令牌（control.token）"))?;
    let http = remote_http_client(base_url, Duration::from_secs(5))?;
    let url = format!("{}/api/status", base_url.trim_end_matches('/'));
    let resp = http.get(url).bearer_auth(token).send().await.map_err(|e| {
        if e.is_timeout() {
            anyhow!("连接远程节点超时，请检查地址、端口或防火墙设置")
        } else {
            anyhow!("无法连接到远程节点，请检查地址、HTTPS 证书或服务状态")
        }
    })?;
    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        bail!("远程节点认证失败，请检查管理令牌");
    }
    if !status.is_success() {
        bail!(
            "远程节点返回异常状态（HTTP {}），请确认该地址为有效的 ModelCat 节点",
            status.as_u16()
        );
    }
    let payload = resp
        .json::<serde_json::Value>()
        .await
        .map_err(|_| anyhow!("远程节点响应格式异常，请确认该地址为 ModelCat 节点"))?;
    ensure!(
        payload.is_object()
            && (payload.get("version").is_some() || payload.get("runtime").is_some()),
        "远程节点响应格式异常，请确认该地址为 ModelCat 节点"
    );
    Ok(())
}

enum LocalNodeProbe {
    NotFound,
    Ready { origin: String, token: String },
    NotPaused { addr: SocketAddr },
}

async fn probe_local_channel_node(addr: SocketAddr) -> LocalNodeProbe {
    if addr.port() == 0 {
        return LocalNodeProbe::NotFound;
    }
    let origin = format!("http://{addr}");
    let Ok(http) = loopback_http_client(Duration::from_secs(1)) else {
        return LocalNodeProbe::NotFound;
    };
    let Ok(health) = http.get(format!("{origin}/healthz")).send().await else {
        return LocalNodeProbe::NotFound;
    };
    if !health.status().is_success() {
        return LocalNodeProbe::NotFound;
    }
    let Ok(health_json) = health.json::<serde_json::Value>().await else {
        return LocalNodeProbe::NotFound;
    };
    if health_json["ok"] != true || health_json["name"] != "channel-node" {
        return LocalNodeProbe::NotFound;
    }
    let Some(token) = read_local_control_token() else {
        return LocalNodeProbe::NotFound;
    };
    let Ok(status) = http
        .get(format!("{origin}/api/status"))
        .bearer_auth(&token)
        .send()
        .await
    else {
        return LocalNodeProbe::NotFound;
    };
    if !status.status().is_success() {
        return LocalNodeProbe::NotFound;
    }
    let Ok(status_json) = status.json::<serde_json::Value>().await else {
        return LocalNodeProbe::NotFound;
    };
    if status_json["config"]["paused"].as_bool() != Some(true) {
        return LocalNodeProbe::NotPaused { addr };
    }
    LocalNodeProbe::Ready { origin, token }
}

struct RunningLocalHost {
    app: Arc<crate::state::App>,
    configured_bind: String,
    actual_bind: String,
    origin: String,
    token: String,
    handle: tokio::task::JoinHandle<()>,
    gateway_handle: tokio::task::JoinHandle<()>,
    pricing_handle: tokio::task::JoinHandle<()>,
    warmup_handle: tokio::task::JoinHandle<()>,
    egress_warmup_handle: tokio::task::JoinHandle<()>,
    stop_traffic: Option<tokio::sync::oneshot::Sender<()>>,
    traffic_handle: tokio::task::JoinHandle<Result<()>>,
}

pub struct LocalHostState {
    config_path: RwLock<PathBuf>,
    resource_dir: RwLock<Option<PathBuf>>,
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

async fn stop_running_server(mut srv: RunningLocalHost) {
    srv.pricing_handle.abort();
    srv.egress_warmup_handle.abort();
    srv.warmup_handle.abort();
    srv.gateway_handle.abort();
    let _ = srv.gateway_handle.await;
    // gateway_handle was aborted above, so mark the gateway connection drained before
    // triggering App::drain(); otherwise drain() spins until timeout waiting for gateway.
    srv.app.runtime.write().await.connection = "drained".into();
    srv.app.shutdown_requested.notify_one();
    let mut handle = srv.handle;
    if tokio::time::timeout(Duration::from_secs(1), &mut handle)
        .await
        .is_err()
    {
        handle.abort();
        let _ = handle.await;
    }
    srv.app.embedded_terminals.shutdown_all();
    srv.app.shutdown_cat_relays();
    if let Some(stop_tx) = srv.stop_traffic.take() {
        let _ = stop_tx.send(());
    }
    let _ = tokio::time::timeout(Duration::from_secs(1), srv.traffic_handle).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_mode_is_local_host_19701() {
        let mode = TargetMode::default();
        assert_eq!(
            mode,
            TargetMode::LocalHost {
                bind: "127.0.0.1:19701".into()
            }
        );
        assert!(validate_target_mode(&mode).is_ok());

        let json = serde_json::to_value(&mode).unwrap();
        assert_eq!(json["mode"], "local_host");
        assert_eq!(json["bind"], "127.0.0.1:19701");
    }

    #[test]
    fn validation_rejects_non_loopback_local_bind_and_unsafe_remote_urls() {
        // Non-loopback LocalHost bind must be rejected.
        assert!(validate_target_mode(&TargetMode::LocalHost {
            bind: "0.0.0.0:19701".into(),
        })
        .is_err());
        assert!(validate_target_mode(&TargetMode::LocalHost {
            bind: "192.168.1.10:19701".into(),
        })
        .is_err());
        assert!(validate_target_mode(&TargetMode::LocalHost {
            bind: "not-an-addr".into(),
        })
        .is_err());

        // Loopback LocalHost binds succeed (IPv4 and IPv6, including ephemeral port 0).
        assert!(validate_target_mode(&TargetMode::LocalHost {
            bind: "127.0.0.1:0".into(),
        })
        .is_ok());
        assert!(validate_target_mode(&TargetMode::LocalHost {
            bind: "[::1]:19701".into(),
        })
        .is_ok());

        // RemoteVps: non-HTTPS remote URL must be rejected.
        assert!(validate_target_mode(&TargetMode::RemoteVps {
            base_url: "http://vps.example.com:19700".into(),
            label: None,
        })
        .is_err());
        // RemoteVps: credentials / query / fragment must be rejected.
        assert!(validate_target_mode(&TargetMode::RemoteVps {
            base_url: "https://user:pass@vps.example.com".into(),
            label: None,
        })
        .is_err());
        assert!(validate_target_mode(&TargetMode::RemoteVps {
            base_url: "https://vps.example.com?token=abc".into(),
            label: None,
        })
        .is_err());
        assert!(validate_target_mode(&TargetMode::RemoteVps {
            base_url: "https://vps.example.com#frag".into(),
            label: None,
        })
        .is_err());
        assert!(validate_target_mode(&TargetMode::RemoteVps {
            base_url: "ftp://vps.example.com".into(),
            label: None,
        })
        .is_err());

        // RemoteVps: https:// and loopback http:// are allowed.
        assert!(validate_target_mode(&TargetMode::RemoteVps {
            base_url: "https://vps.example.com/".into(),
            label: Some("Tokyo".into()),
        })
        .is_ok());
        assert!(validate_target_mode(&TargetMode::RemoteVps {
            base_url: "http://127.0.0.1:19700".into(),
            label: Some("SSH Tunnel".into()),
        })
        .is_ok());
        assert!(validate_target_mode(&TargetMode::RemoteVps {
            base_url: "http://localhost:19700".into(),
            label: None,
        })
        .is_ok());
    }

    #[test]
    fn target_mode_atomic_persistence_round_trip() {
        let dir = std::env::temp_dir().join(format!("local-host-persist-{}", uuid::Uuid::new_v4()));
        let path = dir.join(TARGET_MODE_FILE);

        // Missing file defaults to LocalHost.
        assert_eq!(load_target_mode(&path), TargetMode::default());

        let remote = TargetMode::RemoteVps {
            base_url: "https://node.example.com/".into(),
            label: Some("  SG VPS  ".into()),
        };
        save_target_mode(&path, &remote).unwrap();
        let loaded = load_target_mode(&path);
        assert_eq!(
            loaded,
            TargetMode::RemoteVps {
                base_url: "https://node.example.com".into(),
                label: Some("SG VPS".into()),
            }
        );

        // Ensure remote token is never written into target-mode.json.
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("token"));

        // Corrupt JSON safely falls back to LocalHost default.
        std::fs::write(&path, b"{not json").unwrap();
        assert_eq!(load_target_mode(&path), TargetMode::default());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn in_process_local_host_serves_healthz_and_status_without_vm_or_platform() {
        crate::testenv::with_temp_data_dir("local-host-serve", || {
            let rt = tokio::runtime::Runtime::new().unwrap();
            rt.block_on(async {
                let cfg_path = PathBuf::from(crate::state::data_dir()).join(TARGET_MODE_FILE);
                save_target_mode(
                    &cfg_path,
                    &TargetMode::LocalHost {
                        bind: "127.0.0.1:0".into(),
                    },
                )
                .unwrap();

                let state = LocalHostState::from_config_path(cfg_path.clone());
                let view = state.start_local_host().await.unwrap();
                assert_eq!(view.mode, "local_host");
                assert!(view.healthy);
                let active_url = view.active_url.clone().expect("active_url");
                let token = view.token.clone().expect("control token");
                assert!(active_url.starts_with("http://127.0.0.1:"));
                assert!(state.is_origin_allowed(&active_url));

                let http = loopback_http_client(Duration::from_secs(3)).unwrap();
                let health = http
                    .get(format!("{active_url}/healthz"))
                    .send()
                    .await
                    .unwrap();
                assert_eq!(health.status(), reqwest::StatusCode::OK);
                let health_json: serde_json::Value = health.json().await.unwrap();
                assert_eq!(health_json["ok"], true);
                assert_eq!(health_json["name"], "channel-node");

                let status = http
                    .get(format!("{active_url}/api/status"))
                    .bearer_auth(&token)
                    .send()
                    .await
                    .unwrap();
                assert_eq!(status.status(), reqwest::StatusCode::OK);
                let status_json: serde_json::Value = status.json().await.unwrap();
                assert_eq!(status_json["vm_workspace"], false);
                assert_eq!(status_json["runtime"]["connection"], "unbound");

                // 1. Unreachable RemoteVps must fail BEFORE committing and preserve running LocalHost.
                let unreachable = state
                    .set_target_mode(
                        TargetMode::RemoteVps {
                            base_url: "http://127.0.0.1:1".into(),
                            label: Some("Offline Test".into()),
                        },
                        Some("secret-vps-token-xyz".into()),
                    )
                    .await;
                assert!(unreachable.is_err());
                assert!(matches!(state.current_mode(), TargetMode::LocalHost { .. }));
                assert!(state.running_app().await.is_some());

                // 2. Reachable RemoteVps with wrong control.token must return auth error and keep LocalHost intact.
                let mock_remote_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let mock_remote_url = format!("http://{}", mock_remote_listener.local_addr().unwrap());
                let mock_remote = tokio::spawn(async move {
                    use axum::{
                        http::{HeaderMap, StatusCode},
                        routing::get,
                        Json, Router,
                    };
                    let router = Router::new().route(
                        "/api/status",
                        get(|headers: HeaderMap| async move {
                            match headers.get("authorization").and_then(|v| v.to_str().ok()) {
                                Some("Bearer secret-vps-token-xyz") => (
                                    StatusCode::OK,
                                    Json(serde_json::json!({
                                        "version": "0.1.0",
                                        "runtime": {"connection": "unbound"}
                                    })),
                                ),
                                _ => (
                                    StatusCode::UNAUTHORIZED,
                                    Json(serde_json::json!({"error": "unauthorized"})),
                                ),
                            }
                        }),
                    );
                    axum::serve(mock_remote_listener, router).await.unwrap();
                });

                let bad_auth = state
                    .set_target_mode(
                        TargetMode::RemoteVps {
                            base_url: mock_remote_url.clone(),
                            label: Some("Wrong Token".into()),
                        },
                        Some("wrong-token".into()),
                    )
                    .await
                    .unwrap_err();
                assert!(
                    bad_auth.to_string().contains("远程节点认证失败"),
                    "unexpected error: {bad_auth}"
                );
                assert!(matches!(state.current_mode(), TargetMode::LocalHost { .. }));
                assert!(state.running_app().await.is_some());
                assert_eq!(get_remote_vps_token().ok().flatten(), None);

                // 3. Valid RemoteVps token succeeds, stores token in keychain only (never in target-mode.json),
                //    and cleanly shuts down the in-process LocalHost server.
                let switched = state
                    .set_target_mode(
                        TargetMode::RemoteVps {
                            base_url: mock_remote_url.clone(),
                            label: Some("Live Remote".into()),
                        },
                        Some("secret-vps-token-xyz".into()),
                    )
                    .await
                    .unwrap();
                assert_eq!(switched.mode, "remote_vps");
                assert!(switched.healthy);
                assert!(switched.has_remote_token);
                assert_eq!(switched.token.as_deref(), Some("secret-vps-token-xyz"));
                assert!(state.is_origin_allowed(&mock_remote_url));
                let persisted = std::fs::read_to_string(&cfg_path).unwrap();
                assert!(!persisted.contains("secret-vps-token-xyz"));

                // Old in-process server must now be shut down cleanly.
                assert!(state.running_app().await.is_none());
                assert!(
                    http.get(format!("{active_url}/healthz"))
                        .send()
                        .await
                        .is_err(),
                    "in-process local host should have shut down"
                );
                mock_remote.abort();
            });
        });
    }

    #[test]
    fn legacy_vm_availability_detects_bundled_limactl_in_resources() {
        let dir = std::env::temp_dir().join(format!("legacy-vm-res-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let state = LocalHostState::from_config_path(dir.join(TARGET_MODE_FILE));
        state.set_resource_dir(Some(dir.clone()));

        let env_configured = std::env::var_os("MODELCAT_VM_DEV_DATA")
            .is_some_and(|v| !v.is_empty())
            || std::env::var_os("MODELCAT_VM_RUNTIME")
                .is_some_and(|v| has_limactl_in_runtime(Path::new(&v)));
        if !env_configured {
            assert!(!state.is_legacy_vm_available());
        }

        let limactl = dir.join("vm-runtime/lima/bin/limactl");
        std::fs::create_dir_all(limactl.parent().unwrap()).unwrap();
        std::fs::write(&limactl, b"#!/bin/sh\n").unwrap();
        assert!(state.is_legacy_vm_available());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stale_legacy_vm_target_mode_falls_back_to_local_host_when_unavailable() {
        let env_configured = std::env::var_os("MODELCAT_VM_DEV_DATA")
            .is_some_and(|v| !v.is_empty())
            || std::env::var_os("MODELCAT_VM_RUNTIME")
                .is_some_and(|v| has_limactl_in_runtime(Path::new(&v)));
        let dir = std::env::temp_dir().join(format!("legacy-vm-fallback-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let cfg_path = dir.join(TARGET_MODE_FILE);
        save_target_mode(&cfg_path, &TargetMode::LegacyVm).unwrap();

        let state = LocalHostState::new();
        state.set_resource_dir(Some(dir.clone()));
        let loaded = state.configure_path(cfg_path.clone());
        if !env_configured {
            assert_eq!(loaded, TargetMode::default());
            assert_eq!(state.current_mode(), TargetMode::default());
            assert!(!state.is_legacy_vm());
        }

        // Once the legacy VM runtime binary is present, persisted legacy_vm is respected.
        let limactl = dir.join("vm-runtime/lima/bin/limactl");
        std::fs::create_dir_all(limactl.parent().unwrap()).unwrap();
        std::fs::write(&limactl, b"#!/bin/sh\n").unwrap();
        let reloaded = state.configure_path(cfg_path);
        assert_eq!(reloaded, TargetMode::LegacyVm);
        assert!(state.is_legacy_vm());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn remote_vps_preserves_subpath_while_authorizing_origin() {
        let mode = TargetMode::RemoteVps {
            base_url: "https://token.opendot.pro/node-kr/".into(),
            label: Some("Seoul".into()),
        }
        .normalized()
        .unwrap();
        assert_eq!(
            mode,
            TargetMode::RemoteVps {
                base_url: "https://token.opendot.pro/node-kr".into(),
                label: Some("Seoul".into()),
            }
        );
        assert_eq!(
            origin_for_mode(&mode).as_deref(),
            Some("https://token.opendot.pro")
        );

        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let router = axum::Router::new().route(
                "/node-kr/api/status",
                axum::routing::get(|headers: axum::http::HeaderMap| async move {
                    if headers
                        .get(axum::http::header::AUTHORIZATION)
                        .and_then(|v| v.to_str().ok())
                        == Some("Bearer tok-subpath")
                    {
                        (
                            axum::http::StatusCode::OK,
                            axum::Json(serde_json::json!({"version": "0.1.0", "runtime": {}})),
                        )
                    } else {
                        (
                            axum::http::StatusCode::UNAUTHORIZED,
                            axum::Json(serde_json::json!({"error": "unauthorized"})),
                        )
                    }
                }),
            );
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let srv = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

            let base = format!("http://{addr}/node-kr");
            verify_remote_target(&base, Some("tok-subpath"))
                .await
                .expect("subpath remote verify should succeed");
            assert!(verify_remote_target(&base, Some("wrong")).await.is_err());

            srv.abort();
        });
    }

    #[test]
    fn local_host_enforces_personal_market_pause_and_keeps_private_bridge_enabled() {
        crate::testenv::with_temp_data_dir("local-host-personal-guard", || {
            let rt = tokio::runtime::Runtime::new().unwrap();
            rt.block_on(async {
                // Seed persisted config with legacy paused=false (market selling active)
                // and private_bridge_paused=false.
                let seeded = crate::state::App::open_for_mode(false).await.unwrap();
                let mut cfg = seeded.config.read().await.clone();
                assert!(cfg.paused, "Config::default() must default paused=true");
                assert!(
                    !cfg.private_bridge_paused,
                    "Config::default() must default private_bridge_paused=false"
                );
                cfg.paused = false;
                cfg.private_bridge_paused = false;
                seeded.save_config(cfg).await.unwrap();
                drop(seeded);

                // Starting desktop LocalHostState must force paused=true while keeping
                // private_bridge_paused=false intact for personal self-use.
                let cfg_path = PathBuf::from(crate::state::data_dir()).join(TARGET_MODE_FILE);
                save_target_mode(
                    &cfg_path,
                    &TargetMode::LocalHost {
                        bind: "127.0.0.1:0".into(),
                    },
                )
                .unwrap();
                let state = LocalHostState::from_config_path(cfg_path);
                let view = state.start_local_host().await.unwrap();
                assert!(view.healthy);

                let running_app = state.running_app().await.expect("running app");
                assert!(
                    running_app.personal_only,
                    "Desktop LocalHost App must run with personal_only=true"
                );
                let guard_cfg = running_app.config.read().await.clone();
                assert!(
                    guard_cfg.paused,
                    "Desktop LocalHost must enforce paused=true (no public market selling)"
                );
                assert!(
                    !guard_cfg.private_bridge_paused,
                    "Desktop LocalHost must keep private_bridge_paused=false for personal cross-device self-use"
                );
                state.shutdown_local_host().await;
            });
        });
    }

    #[test]
    fn local_host_preserves_private_bridge_paused_true_and_refuses_attaching_unpaused_external_node() {
        crate::testenv::with_temp_data_dir("local-host-personal-preserve", || {
            let rt = tokio::runtime::Runtime::new().unwrap();
            rt.block_on(async {
                // 1. Seed persisted config with paused=false and private_bridge_paused=true.
                let seeded = crate::state::App::open_for_mode(false).await.unwrap();
                let mut cfg = seeded.config.read().await.clone();
                cfg.paused = false;
                cfg.private_bridge_paused = true;
                seeded.save_config(cfg).await.unwrap();
                let control_token = seeded.token.clone();
                drop(seeded);

                // Starting LocalHost must force paused=true AND preserve private_bridge_paused=true!
                let cfg_path = PathBuf::from(crate::state::data_dir()).join(TARGET_MODE_FILE);
                save_target_mode(
                    &cfg_path,
                    &TargetMode::LocalHost {
                        bind: "127.0.0.1:0".into(),
                    },
                )
                .unwrap();
                let state = LocalHostState::from_config_path(cfg_path.clone());
                let view = state.start_local_host().await.unwrap();
                assert!(view.healthy);
                let running_app = state.running_app().await.expect("running app");
                assert!(running_app.personal_only);
                {
                    let c = running_app.config.read().await;
                    assert!(c.paused);
                    assert!(
                        c.private_bridge_paused,
                        "personal_only startup must preserve user's private_bridge_paused=true"
                    );
                }
                // Simulate an active gateway connection state: shutdown_local_host() must not
                // spin for 5s in App::drain() after aborting gateway_handle.
                running_app.runtime.write().await.connection = "connected".into();
                let t0 = std::time::Instant::now();
                state.shutdown_local_host().await;
                assert!(
                    t0.elapsed() < Duration::from_secs(2),
                    "shutdown_local_host stalled for {:?}",
                    t0.elapsed()
                );
                assert!(!state.is_exiting());
                assert!(state.begin_exit());
                assert!(state.is_exiting());
                assert!(!state.begin_exit());

                // 2. Mock an external unpaused channel-node on loopback with matching control.token.
                //    LocalHostState must refuse to adopt it in BOTH start_local_host and active_workspace_api!
                let ext_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let ext_addr = ext_listener.local_addr().unwrap();
                let ext_token = control_token.clone();
                let ext_paused = Arc::new(AtomicBool::new(false));
                let ext_paused_srv = Arc::clone(&ext_paused);
                let ext_srv = tokio::spawn(async move {
                    use axum::{
                        http::{HeaderMap, StatusCode},
                        routing::get,
                        Json, Router,
                    };
                    let router = Router::new()
                        .route(
                            "/healthz",
                            get(|| async {
                                Json(serde_json::json!({"ok": true, "name": "channel-node"}))
                            }),
                        )
                        .route(
                            "/api/status",
                            get(move |headers: HeaderMap| {
                                let ext_token = ext_token.clone();
                                let ext_paused_srv = Arc::clone(&ext_paused_srv);
                                async move {
                                    let expected = format!("Bearer {ext_token}");
                                    if headers.get("authorization").and_then(|v| v.to_str().ok())
                                        == Some(expected.as_str())
                                    {
                                        (
                                            StatusCode::OK,
                                            Json(serde_json::json!({
                                                "version": "0.1.0",
                                                "config": { "paused": ext_paused_srv.load(Ordering::SeqCst) },
                                                "runtime": { "connection": "online" }
                                            })),
                                        )
                                    } else {
                                        (
                                            StatusCode::UNAUTHORIZED,
                                            Json(serde_json::json!({"error": "unauthorized"})),
                                        )
                                    }
                                }
                            }),
                        );
                    axum::serve(ext_listener, router).await.unwrap();
                });

                save_target_mode(
                    &cfg_path,
                    &TargetMode::LocalHost {
                        bind: ext_addr.to_string(),
                    },
                )
                .unwrap();
                let attach_state = LocalHostState::from_config_path(cfg_path);
                let err_start = attach_state.start_local_host().await.unwrap_err();
                assert!(
                    err_start.to_string().contains("拒绝接管"),
                    "must refuse unpaused external node on start: {err_start}"
                );
                let err_api = attach_state.active_workspace_api().await.unwrap_err();
                assert!(
                    err_api.to_string().contains("拒绝接管"),
                    "must refuse unpaused external node in active_workspace_api: {err_api}"
                );
                assert!(
                    !attach_state.current_view().await.healthy,
                    "current_view must not report unpaused external node as healthy"
                );

                // Once the external node reports config.paused=true, attaching succeeds cleanly.
                ext_paused.store(true, Ordering::SeqCst);
                let ok_view = attach_state.start_local_host().await.unwrap();
                assert!(ok_view.healthy);
                assert!(attach_state.active_workspace_api().await.is_ok());

                ext_srv.abort();
            });
        });
    }
}
