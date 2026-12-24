use super::{
    allocate_local_tunnel_port, build_ssh_forward_args_with_timeout, parse_ssh_config_aliases,
    probe::format_ssh_stderr_error, probe_remote_modelcat_with_timeout, ssh_binary,
    validate_optional_connect_timeout, SshConnectResult, SshHostProfile, SshHostSaveInput,
    SshHostSaveResponse, SshHostStore, SshHostView, SshHostsListResponse, SshTunnelStatus,
    DEFAULT_CONNECT_TIMEOUT_SECS, SSH_HOSTS_FILE,
};
use anyhow::{anyhow, bail, Context, Result};
use std::{
    collections::{HashMap, HashSet},
    io::Read,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, OnceLock, RwLock,
    },
    time::{Duration, Instant},
};

const MAX_STDERR_BYTES: usize = 8192;
const TUNNEL_POLL_INTERVAL: Duration = Duration::from_millis(100);
const HEALTHZ_PROBE_TIMEOUT: Duration = Duration::from_millis(1500);
const CANCELLED_ERR_MSG: &str = "已取消连接";

static HEALTHZ_PROBE_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

struct HealthzCheck {
    web_assets_etag: Option<String>,
}

pub(super) struct ChildKillGuard {
    child: Option<Child>,
}

impl ChildKillGuard {
    pub(super) fn new(child: Child) -> Self {
        Self { child: Some(child) }
    }

    fn as_mut(&mut self) -> Option<&mut Child> {
        self.child.as_mut()
    }

    pub(super) fn take(&mut self) -> Option<Child> {
        self.child.take()
    }
}

impl Drop for ChildKillGuard {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

struct ActiveTunnel {
    tunnel_gen: u64,
    host_id: String,
    ssh_target: String,
    local_port: u16,
    remote_port: u16,
    origin: String,
    token: String,
    web_assets_etag: Option<String>,
    child: Option<Child>,
    stderr_buf: Arc<Mutex<String>>,
    disconnected: bool,
    last_error: Option<String>,
}

impl ActiveTunnel {
    fn take_child_for_reap(&mut self) -> Option<Child> {
        self.disconnected = true;
        self.child.take()
    }

    fn kill_and_reap(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        self.disconnected = true;
    }

    fn stderr_snapshot(&self) -> String {
        self.stderr_buf
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    fn poll_liveness(&mut self) -> bool {
        if self.disconnected {
            return false;
        }
        let Some(child) = self.child.as_mut() else {
            self.disconnected = true;
            return false;
        };
        match child.try_wait() {
            Ok(None) => true,
            Ok(Some(status)) => {
                self.child = None;
                self.disconnected = true;
                let stderr = self.stderr_snapshot();
                self.last_error = Some(format_ssh_stderr_error(
                    &self.ssh_target,
                    &stderr,
                    status.code(),
                ));
                false
            }
            Err(error) => {
                self.disconnected = true;
                self.last_error = Some(format!("检测 SSH 隧道状态失败：{error}"));
                false
            }
        }
    }

    fn to_status(&self) -> SshTunnelStatus {
        let alive = !self.disconnected;
        SshTunnelStatus {
            host_id: Some(self.host_id.clone()),
            active_host_id: Some(self.host_id.clone()),
            connected: alive,
            origin: alive.then(|| self.origin.clone()),
            local_port: alive.then_some(self.local_port),
            web_assets_etag: if alive {
                self.web_assets_etag.clone()
            } else {
                None
            },
            error: if alive {
                None
            } else {
                self.last_error.clone()
            },
        }
    }
}

impl Drop for ActiveTunnel {
    fn drop(&mut self) {
        self.kill_and_reap();
    }
}

#[derive(Default)]
struct TunnelState {
    tunnels: HashMap<String, ActiveTunnel>,
    active_host_id: Option<String>,
}

struct InFlightConnectGuard<'a> {
    manager: &'a SshTunnelManager,
    host_id: String,
    attempt_gen: u64,
}

impl Drop for InFlightConnectGuard<'_> {
    fn drop(&mut self) {
        let mut map = self
            .manager
            .in_flight_connects
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if map
            .get(&self.host_id)
            .is_some_and(|(gen, _)| *gen == self.attempt_gen)
        {
            map.remove(&self.host_id);
        }
    }
}

async fn wait_cancelled(rx: &mut tokio::sync::watch::Receiver<bool>) {
    if *rx.borrow() {
        return;
    }
    while rx.changed().await.is_ok() {
        if *rx.borrow() {
            return;
        }
    }
}

pub struct SshTunnelManager {
    config_path: RwLock<PathBuf>,
    allowed_origins: RwLock<HashSet<String>>,
    state: Mutex<TunnelState>,
    next_tunnel_gen: AtomicU64,
    next_connect_gen: AtomicU64,
    in_flight_connects: Mutex<HashMap<String, (u64, tokio::sync::watch::Sender<bool>)>>,
}

impl Default for SshTunnelManager {
    fn default() -> Self {
        let default_path = PathBuf::from(crate::state::data_dir()).join(SSH_HOSTS_FILE);
        Self::new(default_path)
    }
}

impl Drop for SshTunnelManager {
    fn drop(&mut self) {
        self.disconnect_sync();
    }
}

fn spawn_stderr_drain(stderr: Option<std::process::ChildStderr>) -> Arc<Mutex<String>> {
    let buf = Arc::new(Mutex::new(String::new()));
    let Some(mut pipe) = stderr else {
        return buf;
    };
    let target = Arc::clone(&buf);
    std::thread::spawn(move || {
        let mut chunk = [0u8; 512];
        loop {
            match pipe.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let mut guard = target.lock().unwrap_or_else(|e| e.into_inner());
                    if guard.len() < MAX_STDERR_BYTES {
                        let text = String::from_utf8_lossy(&chunk[..n]);
                        let remaining = MAX_STDERR_BYTES.saturating_sub(guard.len());
                        if text.len() <= remaining {
                            guard.push_str(&text);
                        } else {
                            let clipped: String = text.chars().take(remaining).collect();
                            guard.push_str(&clipped);
                        }
                    }
                }
            }
        }
    });
    buf
}

fn loopback_http_client(timeout: Duration) -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()?)
}

fn shared_healthz_probe_client() -> Result<reqwest::Client> {
    if let Some(client) = HEALTHZ_PROBE_CLIENT.get() {
        return Ok(client.clone());
    }
    let built = loopback_http_client(HEALTHZ_PROBE_TIMEOUT)?;
    let _ = HEALTHZ_PROBE_CLIENT.set(built.clone());
    Ok(HEALTHZ_PROBE_CLIENT.get().cloned().unwrap_or(built))
}

async fn check_forwarded_healthz(http: &reqwest::Client, origin: &str) -> Option<HealthzCheck> {
    let resp = http.get(format!("{origin}/healthz")).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let val = resp.json::<serde_json::Value>().await.ok()?;
    if val["ok"] == true || val["name"] == "channel-node" {
        let web_assets_etag = val
            .get("web_assets_etag")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        return Some(HealthzCheck { web_assets_etag });
    }
    None
}

async fn verify_forwarded_auth(
    http: &reqwest::Client,
    origin: &str,
    token: &str,
) -> Result<()> {
    let auth_check = http
        .get(format!("{origin}/api/status"))
        .bearer_auth(token)
        .timeout(Duration::from_secs(3))
        .send()
        .await;
    match auth_check {
        Ok(resp)
            if resp.status() == reqwest::StatusCode::UNAUTHORIZED
                || resp.status() == reqwest::StatusCode::FORBIDDEN =>
        {
            bail!("远端管理密钥无效，请检查高级选项中的远端管理密钥或留空自动读取");
        }
        Ok(resp) if !resp.status().is_success() => {
            let status_code = resp.status().as_u16();
            bail!("远端 ModelCat 返回异常状态（HTTP {status_code}）");
        }
        Err(_) => {
            bail!("无法通过 SSH 隧道验证远端 ModelCat 状态，请重试");
        }
        Ok(_) => Ok(()),
    }
}

impl SshTunnelManager {
    pub fn new(config_path: PathBuf) -> Self {
        Self {
            config_path: RwLock::new(config_path),
            allowed_origins: RwLock::new(HashSet::new()),
            state: Mutex::new(TunnelState::default()),
            next_tunnel_gen: AtomicU64::new(1),
            next_connect_gen: AtomicU64::new(1),
            in_flight_connects: Mutex::new(HashMap::new()),
        }
    }

    pub(crate) fn begin_connect_attempt(
        &self,
        host_id: &str,
    ) -> (u64, tokio::sync::watch::Receiver<bool>) {
        let attempt_gen = self.next_connect_gen.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = tokio::sync::watch::channel(false);
        let prev = {
            let mut map = self
                .in_flight_connects
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            map.insert(host_id.to_owned(), (attempt_gen, tx))
        };
        if let Some((_, prev_tx)) = prev {
            let _ = prev_tx.send(true);
        }
        (attempt_gen, rx)
    }

    /// Cancel an in-flight SSH connect attempt for `host_id` (or ALL in-flight connects when `None`).
    /// Never blocks on network I/O or any other host's connect attempt.
    pub fn cancel_connect(&self, host_id: Option<&str>) -> bool {
        let target = host_id.map(str::trim).filter(|s| !s.is_empty());
        let senders: Vec<tokio::sync::watch::Sender<bool>> = {
            let mut map = self
                .in_flight_connects
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            match target {
                Some(id) => map.remove(id).map(|(_, tx)| vec![tx]).unwrap_or_default(),
                None => map.drain().map(|(_, (_, tx))| tx).collect(),
            }
        };
        let cancelled = !senders.is_empty();
        for tx in senders {
            let _ = tx.send(true);
        }
        cancelled
    }

    fn is_connect_attempt_active(
        &self,
        host_id: &str,
        attempt_gen: u64,
        cancel_rx: &tokio::sync::watch::Receiver<bool>,
    ) -> bool {
        if *cancel_rx.borrow() {
            return false;
        }
        let map = self
            .in_flight_connects
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        map.get(host_id)
            .is_some_and(|(gen, _)| *gen == attempt_gen)
    }

    pub fn configure_path(&self, path: PathBuf) {
        *self.config_path.write().unwrap_or_else(|e| e.into_inner()) = path;
    }

    pub fn store(&self) -> SshHostStore {
        let path = self
            .config_path
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        SshHostStore::new(path)
    }

    pub fn is_origin_allowed(&self, origin: &str) -> bool {
        self.allowed_origins
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(origin))
    }

    fn rebuild_allowed_origins(&self, st: &TunnelState) {
        let next: HashSet<String> = st
            .tunnels
            .values()
            .filter(|t| !t.disconnected)
            .map(|t| t.origin.clone())
            .collect();
        *self
            .allowed_origins
            .write()
            .unwrap_or_else(|e| e.into_inner()) = next;
    }

    /// Return `(origin, token, is_loopback)` for a specific SSH host when its tunnel is alive.
    pub fn endpoint_for_host(&self, host_id: &str) -> Option<(String, String, bool)> {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let (alive, endpoint) = match st.tunnels.get_mut(host_id) {
            Some(tunnel) => {
                if tunnel.poll_liveness() {
                    (true, Some((tunnel.origin.clone(), tunnel.token.clone(), true)))
                } else {
                    (false, None)
                }
            }
            None => return None,
        };
        if !alive {
            self.rebuild_allowed_origins(&st);
        }
        endpoint
    }

    /// Return `(origin, token, is_loopback)` when the currently selected sidebar SSH host's
    /// tunnel is actively alive.
    pub fn active_endpoint(&self) -> Option<(String, String, bool)> {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let active_id = st.active_host_id.clone()?;
        let (alive, endpoint) = match st.tunnels.get_mut(&active_id) {
            Some(tunnel) => {
                if tunnel.poll_liveness() {
                    (true, Some((tunnel.origin.clone(), tunnel.token.clone(), true)))
                } else {
                    (false, None)
                }
            }
            None => return None,
        };
        if !alive {
            self.rebuild_allowed_origins(&st);
        }
        endpoint
    }

    pub fn status(&self) -> SshTunnelStatus {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let Some(active_id) = st.active_host_id.clone() else {
            return SshTunnelStatus {
                host_id: None,
                active_host_id: None,
                connected: false,
                origin: None,
                local_port: None,
                web_assets_etag: None,
                error: None,
            };
        };
        let (alive, status) = match st.tunnels.get_mut(&active_id) {
            Some(tunnel) => {
                let alive = tunnel.poll_liveness();
                (alive, tunnel.to_status())
            }
            None => (
                false,
                SshTunnelStatus {
                    host_id: Some(active_id.clone()),
                    active_host_id: Some(active_id),
                    connected: false,
                    origin: None,
                    local_port: None,
                    web_assets_etag: None,
                    error: None,
                },
            ),
        };
        if !alive {
            self.rebuild_allowed_origins(&st);
        }
        status
    }

    pub fn status_all(&self) -> Vec<SshTunnelStatus> {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let mut any_died = false;
        for tunnel in st.tunnels.values_mut() {
            let was_live = !tunnel.disconnected;
            if !tunnel.poll_liveness() && was_live {
                any_died = true;
            }
        }
        if any_died {
            self.rebuild_allowed_origins(&st);
        }
        let mut list: Vec<SshTunnelStatus> = st.tunnels.values().map(ActiveTunnel::to_status).collect();
        list.sort_by(|a, b| a.host_id.cmp(&b.host_id));
        list
    }

    pub async fn probe_active_web_assets_etag(&self) -> Option<String> {
        let target = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let active_id = st.active_host_id.clone()?;
            let (alive, target) = match st.tunnels.get_mut(&active_id) {
                Some(tunnel) => {
                    if tunnel.poll_liveness() {
                        (
                            true,
                            Some((
                                tunnel.tunnel_gen,
                                tunnel.host_id.clone(),
                                tunnel.origin.clone(),
                            )),
                        )
                    } else {
                        (false, None)
                    }
                }
                None => return None,
            };
            if !alive {
                self.rebuild_allowed_origins(&st);
            }
            target?
        };
        let http = shared_healthz_probe_client().ok()?;
        let check = check_forwarded_healthz(&http, &target.2).await?;
        let etag = check.web_assets_etag?;
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(tunnel) = st.tunnels.get_mut(&target.1) {
            if tunnel.tunnel_gen == target.0
                && tunnel.origin == target.2
                && !tunnel.disconnected
            {
                tunnel.web_assets_etag = Some(etag.clone());
                return Some(etag);
            }
        }
        None
    }

    /// Run a fast parallel `/healthz` probe against ALL currently live tunnels (active AND background)
    /// so dead/half-open tunnels (e.g. after macOS sleep/wake) are detected and marked disconnected
    /// immediately instead of waiting for SSH `ServerAliveInterval` timeout.
    pub async fn probe_all_tunnels(&self) -> SshHostsListResponse {
        let targets: Vec<(u64, String, String)> = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let mut any_died = false;
            let mut live = Vec::new();
            for tunnel in st.tunnels.values_mut() {
                let was_live = !tunnel.disconnected;
                if tunnel.poll_liveness() {
                    live.push((
                        tunnel.tunnel_gen,
                        tunnel.host_id.clone(),
                        tunnel.origin.clone(),
                    ));
                } else if was_live {
                    any_died = true;
                }
            }
            if any_died {
                self.rebuild_allowed_origins(&st);
            }
            live
        };

        if targets.is_empty() {
            return self.list_response();
        }

        let Ok(http) = shared_healthz_probe_client() else {
            return self.list_response();
        };

        let mut join_set = tokio::task::JoinSet::new();
        for (tunnel_gen, host_id, origin) in targets {
            let client = http.clone();
            join_set.spawn(async move {
                let check = check_forwarded_healthz(&client, &origin).await;
                (tunnel_gen, host_id, origin, check)
            });
        }

        let mut probe_results = Vec::new();
        while let Some(joined) = join_set.join_next().await {
            if let Ok(item) = joined {
                probe_results.push(item);
            }
        }

        let children_to_reap: Vec<Child> = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let mut any_died = false;
            let mut to_reap = Vec::new();
            for (tunnel_gen, host_id, origin, check) in probe_results {
                let Some(tunnel) = st.tunnels.get_mut(&host_id) else {
                    continue;
                };
                if tunnel.tunnel_gen != tunnel_gen
                    || tunnel.origin != origin
                    || tunnel.disconnected
                {
                    continue;
                }
                match check {
                    Some(ok) => {
                        if let Some(etag) = ok.web_assets_etag {
                            tunnel.web_assets_etag = Some(etag);
                        }
                    }
                    None => {
                        if let Some(child) = tunnel.take_child_for_reap() {
                            to_reap.push(child);
                        }
                        tunnel.last_error = Some("SSH 隧道健康检查超时或已断开".to_string());
                        any_died = true;
                    }
                }
            }
            if any_died {
                self.rebuild_allowed_origins(&st);
            }
            to_reap
        };

        if !children_to_reap.is_empty() {
            let _ = tokio::task::spawn_blocking(move || {
                for mut child in children_to_reap {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            })
            .await;
        }

        self.list_response()
    }

    pub fn list_response(&self) -> SshHostsListResponse {
        let (active_status, tunnel_map, all_tunnels, connected_host_ids) = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let mut any_died = false;
            for tunnel in st.tunnels.values_mut() {
                let was_live = !tunnel.disconnected;
                if !tunnel.poll_liveness() && was_live {
                    any_died = true;
                }
            }
            if any_died {
                self.rebuild_allowed_origins(&st);
            }

            let mut by_id: HashMap<String, SshTunnelStatus> =
                HashMap::with_capacity(st.tunnels.len());
            let mut connected_ids: Vec<String> = Vec::new();
            for (id, tunnel) in &st.tunnels {
                let ts = tunnel.to_status();
                if ts.connected {
                    connected_ids.push(id.clone());
                }
                by_id.insert(id.clone(), ts);
            }
            connected_ids.sort();

            let active_st = match st.active_host_id.as_ref() {
                Some(active_id) => by_id.get(active_id).cloned().unwrap_or(SshTunnelStatus {
                    host_id: Some(active_id.clone()),
                    active_host_id: Some(active_id.clone()),
                    connected: false,
                    origin: None,
                    local_port: None,
                    web_assets_etag: None,
                    error: None,
                }),
                None => SshTunnelStatus {
                    host_id: None,
                    active_host_id: None,
                    connected: false,
                    origin: None,
                    local_port: None,
                    web_assets_etag: None,
                    error: None,
                },
            };

            let mut sorted_tunnels: Vec<SshTunnelStatus> = by_id.values().cloned().collect();
            sorted_tunnels.sort_by(|a, b| a.host_id.cmp(&b.host_id));
            (active_st, by_id, sorted_tunnels, connected_ids)
        };

        let profiles = self.store().load();
        let hosts = profiles
            .into_iter()
            .map(|p| {
                let ts = tunnel_map.get(&p.id);
                let connected = ts.is_some_and(|t| t.connected);
                SshHostView {
                    id: p.id,
                    name: p.name,
                    ssh_target: p.ssh_target,
                    ssh_port: p.ssh_port,
                    remote_port: p.remote_port,
                    connect_timeout_secs: p.connect_timeout_secs,
                    has_saved_token: p
                        .remote_token
                        .as_deref()
                        .is_some_and(|t| !t.trim().is_empty()),
                    last_connected_at: p.last_connected_at,
                    connected,
                    local_port: ts.and_then(|t| if t.connected { t.local_port } else { None }),
                    active_origin: ts.and_then(|t| if t.connected { t.origin.clone() } else { None }),
                    error: ts.and_then(|t| if t.connected { None } else { t.error.clone() }),
                }
            })
            .collect();
        SshHostsListResponse {
            hosts,
            active_host_id: active_status.active_host_id,
            active_origin: active_status.origin,
            connected: active_status.connected,
            web_assets_etag: active_status.web_assets_etag,
            error: active_status.error,
            connected_host_ids,
            tunnels: all_tunnels,
            ssh_aliases: parse_ssh_config_aliases(),
        }
    }

    pub fn save_host(&self, input: SshHostSaveInput) -> Result<SshHostSaveResponse> {
        let (id, _) = self.store().upsert(input)?;
        let list = self.list_response();
        Ok(SshHostSaveResponse {
            id,
            hosts: list.hosts,
            active_host_id: list.active_host_id,
            active_origin: list.active_origin,
            connected: list.connected,
            web_assets_etag: list.web_assets_etag,
            error: list.error,
            connected_host_ids: list.connected_host_ids,
            tunnels: list.tunnels,
            ssh_aliases: list.ssh_aliases,
        })
    }

    /// Switch the active sidebar host back to Local (`None`) WITHOUT tearing down
    /// live background SSH tunnels so mixed Local + SSH terminal tabs remain alive.
    pub fn select_local(&self) -> SshHostsListResponse {
        let dead_tunnels: Vec<ActiveTunnel> = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            st.active_host_id = None;
            let dead_ids: Vec<String> = st
                .tunnels
                .iter_mut()
                .filter_map(|(id, t)| (!t.poll_liveness()).then(|| id.clone()))
                .collect();
            let removed: Vec<ActiveTunnel> = dead_ids
                .into_iter()
                .filter_map(|id| st.tunnels.remove(&id))
                .collect();
            self.rebuild_allowed_origins(&st);
            removed
        };
        for mut dead in dead_tunnels {
            dead.kill_and_reap();
        }
        self.list_response()
    }

    /// Kill & reap ONLY `host_id`'s tunnel (and cancel any in-flight connect for `host_id`)
    /// without touching or blocking on other hosts' live tunnels.
    /// Strict lock order: `in_flight_connects` -> `state`.
    pub fn disconnect_host_sync(&self, host_id: &str) {
        let (cancel_tx, removed) = {
            let mut inflight = self
                .in_flight_connects
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let tx = inflight.remove(host_id).map(|(_, tx)| tx);
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if st.active_host_id.as_deref() == Some(host_id) {
                st.active_host_id = None;
            }
            let taken = st.tunnels.remove(host_id);
            self.rebuild_allowed_origins(&st);
            (tx, taken)
        };
        if let Some(tx) = cancel_tx {
            let _ = tx.send(true);
        }
        if let Some(mut tunnel) = removed {
            tunnel.kill_and_reap();
        }
    }

    pub async fn disconnect_host(&self, host_id: &str) -> SshHostsListResponse {
        self.disconnect_host_sync(host_id);
        self.list_response()
    }

    pub async fn delete_host(&self, id: &str) -> Result<SshHostsListResponse> {
        self.disconnect_host_sync(id);
        self.store().delete(id)?;
        Ok(self.list_response())
    }

    /// Kill & reap ALL live tunnels and cancel ALL in-flight connects (used on app exit / Drop / explicit disconnect-all).
    /// Strict lock order: `in_flight_connects` -> `state`.
    pub fn disconnect_sync(&self) {
        let (senders, drained): (Vec<tokio::sync::watch::Sender<bool>>, Vec<ActiveTunnel>) = {
            let mut inflight = self
                .in_flight_connects
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let senders = inflight.drain().map(|(_, (_, tx))| tx).collect();
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            st.active_host_id = None;
            let all = st.tunnels.drain().map(|(_, v)| v).collect();
            self.rebuild_allowed_origins(&st);
            (senders, all)
        };
        for tx in senders {
            let _ = tx.send(true);
        }
        for mut tunnel in drained {
            tunnel.kill_and_reap();
        }
    }

    pub async fn disconnect(&self) -> SshHostsListResponse {
        self.disconnect_all().await
    }

    pub async fn disconnect_all(&self) -> SshHostsListResponse {
        self.disconnect_sync();
        self.list_response()
    }

    #[cfg(test)]
    fn commit_tunnel(&self, new_tunnel: ActiveTunnel, activate_sidebar: bool) {
        let host_id = new_tunnel.host_id.clone();
        let old_same_host = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let previous = st.tunnels.insert(host_id.clone(), new_tunnel);
            if activate_sidebar {
                st.active_host_id = Some(host_id);
            }
            // Update allowed_origins while holding `self.state` so concurrent `status()`,
            // `endpoint_for_host()`, or `is_origin_allowed()` calls never observe a stale set.
            self.rebuild_allowed_origins(&st);
            previous
        };
        if let Some(mut previous) = old_same_host {
            previous.kill_and_reap();
        }
    }

    /// Atomically verifies `attempt_gen` is still current and not cancelled while holding
    /// `in_flight_connects` -> `state` (eliminating the cancel/disconnect vs commit TOCTOU race).
    /// On failure, returns `(tunnel, err)` so the caller immediately kills & reaps the child.
    fn commit_tunnel_if_attempt_active(
        &self,
        host_id: &str,
        attempt_gen: u64,
        cancel_rx: &tokio::sync::watch::Receiver<bool>,
        new_tunnel: ActiveTunnel,
        activate_sidebar: bool,
    ) -> std::result::Result<(), (ActiveTunnel, anyhow::Error)> {
        let old_same_host = {
            let inflight = self
                .in_flight_connects
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let active = !*cancel_rx.borrow()
                && inflight
                    .get(host_id)
                    .is_some_and(|(gen, _)| *gen == attempt_gen);
            if !active {
                return Err((new_tunnel, anyhow!("{CANCELLED_ERR_MSG}")));
            }
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let previous = st.tunnels.insert(host_id.to_owned(), new_tunnel);
            if activate_sidebar {
                st.active_host_id = Some(host_id.to_owned());
            }
            self.rebuild_allowed_origins(&st);
            previous
        };
        if let Some(mut previous) = old_same_host {
            previous.kill_and_reap();
        }
        Ok(())
    }

    /// Reconcile an existing live tunnel for the same host before allocating a fresh local port:
    /// - If the existing tunnel still forwards to `remote_port` and passes `/healthz` + `/api/status`
    ///   with `token`, reuse it in place (refreshing the token and re-asserting `allowed_origins`
    ///   atomically under `self.state`) so the deterministic local port never drifts.
    /// - If the existing same-host tunnel is stale (remote port changed or health/auth fails after
    ///   a remote ModelCat restart), tear it down cleanly so `allocate_local_tunnel_port` can
    ///   reclaim the deterministic local port instead of falling back to an ephemeral port.
    #[cfg(test)]
    pub(super) async fn try_reuse_or_reap_same_host_tunnel(
        &self,
        profile: &SshHostProfile,
        remote_port: u16,
        token: &str,
        http: &reqwest::Client,
    ) -> Option<SshConnectResult> {
        self.try_reuse_or_reap_same_host_tunnel_with_mode(
            profile,
            remote_port,
            token,
            http,
            true,
            None,
        )
        .await
        .ok()
        .flatten()
    }

    async fn try_reuse_or_reap_same_host_tunnel_with_mode(
        &self,
        profile: &SshHostProfile,
        remote_port: u16,
        token: &str,
        http: &reqwest::Client,
        activate_sidebar: bool,
        attempt: Option<(u64, &tokio::sync::watch::Receiver<bool>)>,
    ) -> Result<Option<SshConnectResult>> {
        let existing_live = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let is_live = st
                .tunnels
                .get_mut(&profile.id)
                .map(|existing| {
                    if existing.poll_liveness() {
                        Ok((
                            existing.origin.clone(),
                            existing.local_port,
                            existing.remote_port,
                            existing.ssh_target.clone(),
                        ))
                    } else {
                        Err(())
                    }
                });
            match is_live {
                Some(Ok(info)) => Some(info),
                Some(Err(())) => {
                    let dead = st.tunnels.remove(&profile.id);
                    self.rebuild_allowed_origins(&st);
                    drop(st);
                    if let Some(mut dead) = dead {
                        dead.kill_and_reap();
                    }
                    None
                }
                None => None,
            }
        };

        let Some((existing_origin, existing_local_port, existing_remote_port, existing_ssh_target)) =
            existing_live
        else {
            return Ok(None);
        };

        let healthz = if existing_remote_port == remote_port
            && existing_ssh_target == profile.ssh_target
        {
            check_forwarded_healthz(http, &existing_origin).await
        } else {
            None
        };
        if let Some(healthz) = healthz {
            if verify_forwarded_auth(http, &existing_origin, token)
                .await
                .is_ok()
            {
                // Strict lock order: `in_flight_connects` -> `state` before mutating active_host_id or token.
                let inflight_guard = self
                    .in_flight_connects
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if let Some((attempt_gen, cancel_rx)) = attempt {
                    let active = !*cancel_rx.borrow()
                        && inflight_guard
                            .get(&profile.id)
                            .is_some_and(|(gen, _)| *gen == attempt_gen);
                    if !active {
                        bail!("{CANCELLED_ERR_MSG}");
                    }
                }
                let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
                let reused_origin = if let Some(existing) = st.tunnels.get_mut(&profile.id) {
                    if existing.local_port == existing_local_port
                        && existing.remote_port == existing_remote_port
                        && existing.poll_liveness()
                    {
                        existing.tunnel_gen = self.next_tunnel_gen.fetch_add(1, Ordering::SeqCst);
                        existing.token = token.to_owned();
                        existing.web_assets_etag = healthz.web_assets_etag.clone();
                        existing.disconnected = false;
                        existing.last_error = None;
                        Some(existing.origin.clone())
                    } else {
                        None
                    }
                } else {
                    None
                };
                if let Some(origin) = reused_origin {
                    if activate_sidebar {
                        st.active_host_id = Some(profile.id.clone());
                    }
                    self.rebuild_allowed_origins(&st);
                    drop(st);
                    drop(inflight_guard);
                    return Ok(Some(SshConnectResult {
                        host_id: profile.id.clone(),
                        name: profile.name.clone(),
                        ssh_target: profile.ssh_target.clone(),
                        origin,
                        token: token.to_owned(),
                        remote_port,
                        local_port: existing_local_port,
                        web_assets_etag: healthz.web_assets_etag,
                    }));
                }
                drop(st);
                drop(inflight_guard);
            }
        }

        // Same-host tunnel is stale/unhealthy or targets an old remote port; reap it now
        // (only if this attempt is still active) so the fresh tunnel reclaims the deterministic port cleanly.
        let stale = {
            let inflight_guard = self
                .in_flight_connects
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some((attempt_gen, cancel_rx)) = attempt {
                let active = !*cancel_rx.borrow()
                    && inflight_guard
                        .get(&profile.id)
                        .is_some_and(|(gen, _)| *gen == attempt_gen);
                if !active {
                    bail!("{CANCELLED_ERR_MSG}");
                }
            }
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if st
                .tunnels
                .get(&profile.id)
                .is_some_and(|t| t.local_port == existing_local_port)
            {
                let removed = st.tunnels.remove(&profile.id);
                self.rebuild_allowed_origins(&st);
                removed
            } else {
                None
            }
        };
        if let Some(mut stale) = stale {
            stale.kill_and_reap();
        }
        Ok(None)
    }

    #[cfg(test)]
    pub(crate) fn commit_test_tunnel_if_attempt_active(
        &self,
        host_id: &str,
        attempt_gen: u64,
        cancel_rx: &tokio::sync::watch::Receiver<bool>,
        ssh_target: &str,
        local_port: u16,
        remote_port: u16,
        token: &str,
        child: Child,
        activate_sidebar: bool,
    ) -> Result<()> {
        let origin = format!("http://127.0.0.1:{local_port}");
        let tunnel_gen = self.next_tunnel_gen.fetch_add(1, Ordering::SeqCst);
        let tunnel = ActiveTunnel {
            tunnel_gen,
            host_id: host_id.to_owned(),
            ssh_target: ssh_target.to_owned(),
            local_port,
            remote_port,
            origin,
            token: token.to_owned(),
            web_assets_etag: None,
            child: Some(child),
            stderr_buf: Arc::new(Mutex::new(String::new())),
            disconnected: false,
            last_error: None,
        };
        match self.commit_tunnel_if_attempt_active(
            host_id,
            attempt_gen,
            cancel_rx,
            tunnel,
            activate_sidebar,
        ) {
            Ok(()) => Ok(()),
            Err((mut rejected, err)) => {
                rejected.kill_and_reap();
                Err(err)
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn install_test_tunnel(
        &self,
        host_id: &str,
        ssh_target: &str,
        local_port: u16,
        remote_port: u16,
        token: &str,
        child: Child,
    ) {
        self.install_test_tunnel_with_mode(
            host_id,
            ssh_target,
            local_port,
            remote_port,
            token,
            child,
            true,
        );
    }

    #[cfg(test)]
    pub(crate) fn install_test_tunnel_with_mode(
        &self,
        host_id: &str,
        ssh_target: &str,
        local_port: u16,
        remote_port: u16,
        token: &str,
        child: Child,
        activate_sidebar: bool,
    ) {
        let origin = format!("http://127.0.0.1:{local_port}");
        let tunnel_gen = self.next_tunnel_gen.fetch_add(1, Ordering::SeqCst);
        self.commit_tunnel(
            ActiveTunnel {
                tunnel_gen,
                host_id: host_id.to_owned(),
                ssh_target: ssh_target.to_owned(),
                local_port,
                remote_port,
                origin,
                token: token.to_owned(),
                web_assets_etag: None,
                child: Some(child),
                stderr_buf: Arc::new(Mutex::new(String::new())),
                disconnected: false,
                last_error: None,
            },
            activate_sidebar,
        );
    }

    pub async fn connect(&self, profile_id: &str) -> Result<SshConnectResult> {
        self.connect_with_mode(profile_id, true).await
    }

    pub async fn connect_with_mode(
        &self,
        profile_id: &str,
        activate_sidebar: bool,
    ) -> Result<SshConnectResult> {
        let profile = self
            .store()
            .get(profile_id)
            .ok_or_else(|| anyhow!("未找到对应的 SSH 主机配置"))?;
        let (attempt_gen, cancel_rx) = self.begin_connect_attempt(&profile.id);
        let _in_flight_guard = InFlightConnectGuard {
            manager: self,
            host_id: profile.id.clone(),
            attempt_gen,
        };
        let res = self
            .connect_profile_cancellable(&profile, activate_sidebar, attempt_gen, cancel_rx)
            .await?;
        if let Err(error) = self.store().touch_last_connected(&profile.id) {
            tracing::warn!("failed to update SSH host last_connected_at: {error}");
        }
        Ok(res)
    }

    async fn connect_profile_cancellable(
        &self,
        profile: &SshHostProfile,
        activate_sidebar: bool,
        attempt_gen: u64,
        mut cancel_rx: tokio::sync::watch::Receiver<bool>,
    ) -> Result<SshConnectResult> {
        if !self.is_connect_attempt_active(&profile.id, attempt_gen, &cancel_rx) {
            bail!("{CANCELLED_ERR_MSG}");
        }

        let effective_timeout = validate_optional_connect_timeout(profile.connect_timeout_secs)?
            .unwrap_or(DEFAULT_CONNECT_TIMEOUT_SECS);

        // Only clear an already-dead tunnel for the same host before probing so its deterministic
        // local port can be reclaimed; never disconnect any other host's live tunnel.
        let dead_same_host = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let is_dead = st
                .tunnels
                .get_mut(&profile.id)
                .is_some_and(|existing| !existing.poll_liveness());
            if is_dead {
                let removed = st.tunnels.remove(&profile.id);
                self.rebuild_allowed_origins(&st);
                removed
            } else {
                None
            }
        };
        if let Some(mut dead) = dead_same_host {
            dead.kill_and_reap();
        }

        let probe = tokio::select! {
            biased;
            _ = wait_cancelled(&mut cancel_rx) => bail!("{CANCELLED_ERR_MSG}"),
            res = probe_remote_modelcat_with_timeout(
                &profile.ssh_target,
                profile.ssh_port,
                profile.remote_port,
                profile.remote_token.as_deref(),
                Some(effective_timeout),
            ) => res?,
        };

        if !self.is_connect_attempt_active(&profile.id, attempt_gen, &cancel_rx) {
            bail!("{CANCELLED_ERR_MSG}");
        }

        let http = loopback_http_client(Duration::from_secs(1))?;

        // If reconnecting to the same host while its SSH child is still alive (e.g. background
        // tunnel already up or remote ModelCat restarted without dropping sshd), reuse the live
        // tunnel when healthy or reap it if stale so we reclaim the deterministic local port cleanly.
        let mut cancel_rx_reuse = cancel_rx.clone();
        let reused = tokio::select! {
            biased;
            _ = wait_cancelled(&mut cancel_rx_reuse) => bail!("{CANCELLED_ERR_MSG}"),
            res = self.try_reuse_or_reap_same_host_tunnel_with_mode(
                profile,
                probe.port,
                &probe.token,
                &http,
                activate_sidebar,
                Some((attempt_gen, &cancel_rx)),
            ) => res?,
        };
        if let Some(reused) = reused {
            return Ok(reused);
        }

        let local_port = allocate_local_tunnel_port(&profile.id)?;

        let args = build_ssh_forward_args_with_timeout(
            &profile.ssh_target,
            profile.ssh_port,
            local_port,
            probe.port,
            effective_timeout,
        )?;
        let child = Command::new(ssh_binary())
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .with_context(|| format!("无法启动 SSH 隧道进程（{}）", ssh_binary()))?;

        // RAII guard ensures early `?` returns, auth failures, or cancelled futures can never
        // leak an orphan `ssh -N -T -L` child process.
        let mut child_guard = ChildKillGuard::new(child);
        let stderr_buf = spawn_stderr_drain(child_guard.as_mut().and_then(|c| c.stderr.take()));
        let origin = format!("http://127.0.0.1:{local_port}");
        let deadline = Instant::now() + Duration::from_secs(u64::from(effective_timeout));
        let mut healthz: Option<HealthzCheck> = None;

        while Instant::now() < deadline {
            if !self.is_connect_attempt_active(&profile.id, attempt_gen, &cancel_rx) {
                bail!("{CANCELLED_ERR_MSG}");
            }
            if let Some(Ok(Some(exit_status))) = child_guard.as_mut().map(Child::try_wait) {
                // Give stderr reader a brief moment to finish draining the closed pipe.
                tokio::time::sleep(Duration::from_millis(30)).await;
                let stderr_text = stderr_buf
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone();
                bail!(
                    "{}",
                    format_ssh_stderr_error(&profile.ssh_target, &stderr_text, exit_status.code())
                );
            }
            let check = tokio::select! {
                biased;
                _ = wait_cancelled(&mut cancel_rx) => bail!("{CANCELLED_ERR_MSG}"),
                res = check_forwarded_healthz(&http, &origin) => res,
            };
            if let Some(check) = check {
                healthz = Some(check);
                break;
            }
            tokio::select! {
                biased;
                _ = wait_cancelled(&mut cancel_rx) => bail!("{CANCELLED_ERR_MSG}"),
                _ = tokio::time::sleep(TUNNEL_POLL_INTERVAL) => {}
            }
        }

        let Some(healthz) = healthz else {
            let stderr_text = stderr_buf
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            if !stderr_text.trim().is_empty() {
                bail!(
                    "{}",
                    format_ssh_stderr_error(&profile.ssh_target, &stderr_text, None)
                );
            }
            bail!(
                "SSH 隧道已建立，但未能在 {} 秒内连通远端 ModelCat（127.0.0.1:{}）",
                effective_timeout,
                probe.port
            );
        };

        // Verify the control token against the forwarded endpoint before committing.
        tokio::select! {
            biased;
            _ = wait_cancelled(&mut cancel_rx) => bail!("{CANCELLED_ERR_MSG}"),
            res = verify_forwarded_auth(&http, &origin, &probe.token) => res?,
        }

        // Atomically verify attempt generation + commit under `in_flight_connects` -> `state`
        // so a concurrent cancel/disconnect can never race with publishing a tunnel.
        let child = child_guard
            .take()
            .ok_or_else(|| anyhow!("SSH 隧道进程状态异常"))?;
        let web_assets_etag = healthz.web_assets_etag;
        let tunnel_gen = self.next_tunnel_gen.fetch_add(1, Ordering::SeqCst);
        let new_tunnel = ActiveTunnel {
            tunnel_gen,
            host_id: profile.id.clone(),
            ssh_target: profile.ssh_target.clone(),
            local_port,
            remote_port: probe.port,
            origin: origin.clone(),
            token: probe.token.clone(),
            web_assets_etag: web_assets_etag.clone(),
            child: Some(child),
            stderr_buf,
            disconnected: false,
            last_error: None,
        };
        if let Err((mut rejected, err)) = self.commit_tunnel_if_attempt_active(
            &profile.id,
            attempt_gen,
            &cancel_rx,
            new_tunnel,
            activate_sidebar,
        ) {
            rejected.kill_and_reap();
            return Err(err);
        }

        Ok(SshConnectResult {
            host_id: profile.id.clone(),
            name: profile.name.clone(),
            ssh_target: profile.ssh_target.clone(),
            origin,
            token: probe.token,
            remote_port: probe.port,
            local_port,
            web_assets_etag,
        })
    }
}
