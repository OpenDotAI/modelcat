use super::{
    allocate_local_tunnel_port, build_ssh_forward_args, parse_ssh_config_aliases,
    probe::format_ssh_stderr_error, probe_remote_modelcat, ssh_binary, SshConnectResult,
    SshHostProfile, SshHostSaveInput, SshHostSaveResponse, SshHostStore, SshHostView,
    SshHostsListResponse, SshTunnelStatus, SSH_HOSTS_FILE,
};
use anyhow::{anyhow, bail, Context, Result};
use std::{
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
const TUNNEL_READY_TIMEOUT: Duration = Duration::from_secs(6);
const TUNNEL_POLL_INTERVAL: Duration = Duration::from_millis(100);
const HEALTHZ_PROBE_TIMEOUT: Duration = Duration::from_millis(1500);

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
    child: Child,
    stderr_buf: Arc<Mutex<String>>,
    disconnected: bool,
    last_error: Option<String>,
}

impl ActiveTunnel {
    fn kill_and_reap(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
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
        match self.child.try_wait() {
            Ok(None) => true,
            Ok(Some(status)) => {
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
}

impl Drop for ActiveTunnel {
    fn drop(&mut self) {
        self.kill_and_reap();
    }
}

pub struct SshTunnelManager {
    config_path: RwLock<PathBuf>,
    allowed_origin: RwLock<Option<String>>,
    active: Mutex<Option<ActiveTunnel>>,
    next_tunnel_gen: AtomicU64,
    connect_lock: tokio::sync::Mutex<()>,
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
            allowed_origin: RwLock::new(None),
            active: Mutex::new(None),
            next_tunnel_gen: AtomicU64::new(1),
            connect_lock: tokio::sync::Mutex::new(()),
        }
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
        self.allowed_origin
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .as_deref()
            .is_some_and(|allowed| allowed.eq_ignore_ascii_case(origin))
    }

    fn set_allowed_origin(&self, origin: Option<String>) {
        *self
            .allowed_origin
            .write()
            .unwrap_or_else(|e| e.into_inner()) = origin;
    }

    /// Return `(origin, token, is_loopback)` when an SSH tunnel is actively alive.
    pub fn active_endpoint(&self) -> Option<(String, String, bool)> {
        let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
        let tunnel = guard.as_mut()?;
        if !tunnel.poll_liveness() {
            self.set_allowed_origin(None);
            return None;
        }
        Some((tunnel.origin.clone(), tunnel.token.clone(), true))
    }

    pub fn status(&self) -> SshTunnelStatus {
        let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
        let Some(tunnel) = guard.as_mut() else {
            return SshTunnelStatus {
                active_host_id: None,
                connected: false,
                origin: None,
                local_port: None,
                web_assets_etag: None,
                error: None,
            };
        };
        let alive = tunnel.poll_liveness();
        if !alive {
            self.set_allowed_origin(None);
        }
        SshTunnelStatus {
            active_host_id: Some(tunnel.host_id.clone()),
            connected: alive,
            origin: alive.then(|| tunnel.origin.clone()),
            local_port: alive.then_some(tunnel.local_port),
            web_assets_etag: if alive {
                tunnel.web_assets_etag.clone()
            } else {
                None
            },
            error: if alive {
                None
            } else {
                tunnel.last_error.clone()
            },
        }
    }

    pub async fn probe_active_web_assets_etag(&self) -> Option<String> {
        let target = {
            let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
            let tunnel = guard.as_mut()?;
            if !tunnel.poll_liveness() {
                self.set_allowed_origin(None);
                return None;
            }
            (tunnel.tunnel_gen, tunnel.host_id.clone(), tunnel.origin.clone())
        };
        let http = shared_healthz_probe_client().ok()?;
        let check = check_forwarded_healthz(&http, &target.2).await?;
        let etag = check.web_assets_etag?;
        let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(tunnel) = guard.as_mut() {
            if tunnel.tunnel_gen == target.0
                && tunnel.host_id == target.1
                && tunnel.origin == target.2
                && !tunnel.disconnected
            {
                tunnel.web_assets_etag = Some(etag.clone());
                return Some(etag);
            }
        }
        None
    }

    pub fn list_response(&self) -> SshHostsListResponse {
        let st = self.status();
        let profiles = self.store().load();
        let hosts = profiles
            .into_iter()
            .map(|p| {
                let is_active = st.active_host_id.as_deref() == Some(p.id.as_str());
                let connected = is_active && st.connected;
                SshHostView {
                    id: p.id,
                    name: p.name,
                    ssh_target: p.ssh_target,
                    ssh_port: p.ssh_port,
                    remote_port: p.remote_port,
                    has_saved_token: p
                        .remote_token
                        .as_deref()
                        .is_some_and(|t| !t.trim().is_empty()),
                    last_connected_at: p.last_connected_at,
                    connected,
                    local_port: connected.then_some(st.local_port).flatten(),
                    active_origin: if connected { st.origin.clone() } else { None },
                }
            })
            .collect();
        SshHostsListResponse {
            hosts,
            active_host_id: st.active_host_id,
            active_origin: st.origin,
            connected: st.connected,
            web_assets_etag: st.web_assets_etag,
            error: st.error,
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
            ssh_aliases: list.ssh_aliases,
        })
    }

    pub async fn delete_host(&self, id: &str) -> Result<SshHostsListResponse> {
        let _guard = self.connect_lock.lock().await;
        let should_disconnect = self
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .is_some_and(|t| t.host_id == id);
        if should_disconnect {
            self.disconnect_sync();
        }
        self.store().delete(id)?;
        Ok(self.list_response())
    }

    pub fn disconnect_sync(&self) {
        let taken = {
            let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
            self.set_allowed_origin(None);
            guard.take()
        };
        if let Some(mut tunnel) = taken {
            tunnel.kill_and_reap();
        }
    }

    fn commit_active_tunnel(&self, new_tunnel: ActiveTunnel) {
        let origin = new_tunnel.origin.clone();
        let old_tunnel = {
            let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
            let previous = guard.replace(new_tunnel);
            // Update allowed_origin while holding `self.active` so concurrent `status()`
            // or `active_endpoint()` calls can never observe a stale/cleared origin.
            self.set_allowed_origin(Some(origin));
            previous
        };
        if let Some(mut previous) = old_tunnel {
            previous.kill_and_reap();
        }
    }

    /// Reconcile an existing live tunnel for the same host before allocating a fresh local port:
    /// - If the existing tunnel still forwards to `remote_port` and passes `/healthz` + `/api/status`
    ///   with `token`, reuse it in place (refreshing the token and re-asserting `allowed_origin`
    ///   atomically under `self.active`) so the deterministic local port never drifts.
    /// - If the existing same-host tunnel is stale (remote port changed or health/auth fails after
    ///   a remote ModelCat restart), tear it down cleanly so `allocate_local_tunnel_port` can
    ///   reclaim the deterministic local port instead of falling back to an ephemeral port.
    pub(super) async fn try_reuse_or_reap_same_host_tunnel(
        &self,
        profile: &SshHostProfile,
        remote_port: u16,
        token: &str,
        http: &reqwest::Client,
    ) -> Option<SshConnectResult> {
        let existing_live = {
            let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
            match guard.as_mut() {
                Some(existing) if existing.host_id == profile.id => {
                    if existing.poll_liveness() {
                        Some((
                            existing.origin.clone(),
                            existing.local_port,
                            existing.remote_port,
                        ))
                    } else {
                        let dead = guard.take();
                        self.set_allowed_origin(None);
                        drop(guard);
                        if let Some(mut dead) = dead {
                            dead.kill_and_reap();
                        }
                        None
                    }
                }
                _ => None,
            }
        };

        let (existing_origin, existing_local_port, existing_remote_port) = existing_live?;

        let healthz = if existing_remote_port == remote_port {
            check_forwarded_healthz(http, &existing_origin).await
        } else {
            None
        };
        if let Some(healthz) = healthz {
            if verify_forwarded_auth(http, &existing_origin, token)
                .await
                .is_ok()
            {
                let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(existing) = guard.as_mut() {
                    if existing.host_id == profile.id
                        && existing.local_port == existing_local_port
                        && existing.remote_port == existing_remote_port
                        && existing.poll_liveness()
                    {
                        existing.tunnel_gen = self.next_tunnel_gen.fetch_add(1, Ordering::SeqCst);
                        existing.token = token.to_owned();
                        existing.web_assets_etag = healthz.web_assets_etag.clone();
                        existing.disconnected = false;
                        existing.last_error = None;
                        let origin = existing.origin.clone();
                        self.set_allowed_origin(Some(origin.clone()));
                        return Some(SshConnectResult {
                            host_id: profile.id.clone(),
                            name: profile.name.clone(),
                            ssh_target: profile.ssh_target.clone(),
                            origin,
                            token: token.to_owned(),
                            remote_port,
                            local_port: existing_local_port,
                            web_assets_etag: healthz.web_assets_etag,
                        });
                    }
                }
            }
        }

        // Same-host tunnel is stale/unhealthy or targets an old remote port; reap it now
        // so the fresh tunnel reclaims the deterministic local port cleanly.
        let stale = {
            let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
            if guard
                .as_ref()
                .is_some_and(|t| t.host_id == profile.id && t.local_port == existing_local_port)
            {
                self.set_allowed_origin(None);
                guard.take()
            } else {
                None
            }
        };
        if let Some(mut stale) = stale {
            stale.kill_and_reap();
        }
        None
    }

    #[cfg(test)]
    pub(super) fn install_test_tunnel(
        &self,
        host_id: &str,
        ssh_target: &str,
        local_port: u16,
        remote_port: u16,
        token: &str,
        child: Child,
    ) {
        let origin = format!("http://127.0.0.1:{local_port}");
        let tunnel_gen = self.next_tunnel_gen.fetch_add(1, Ordering::SeqCst);
        self.commit_active_tunnel(ActiveTunnel {
            tunnel_gen,
            host_id: host_id.to_owned(),
            ssh_target: ssh_target.to_owned(),
            local_port,
            remote_port,
            origin,
            token: token.to_owned(),
            web_assets_etag: None,
            child,
            stderr_buf: Arc::new(Mutex::new(String::new())),
            disconnected: false,
            last_error: None,
        });
    }

    pub async fn disconnect(&self) -> SshHostsListResponse {
        let _guard = self.connect_lock.lock().await;
        self.disconnect_sync();
        self.list_response()
    }

    pub async fn connect(&self, profile_id: &str) -> Result<SshConnectResult> {
        let _guard = self.connect_lock.lock().await;
        let profile = self
            .store()
            .get(profile_id)
            .ok_or_else(|| anyhow!("未找到对应的 SSH 主机配置"))?;
        let res = self.connect_profile_locked(&profile).await?;
        if let Err(error) = self.store().touch_last_connected(&profile.id) {
            tracing::warn!("failed to update SSH host last_connected_at: {error}");
        }
        Ok(res)
    }

    async fn connect_profile_locked(&self, profile: &SshHostProfile) -> Result<SshConnectResult> {
        // Only clear an already-dead tunnel for the same host before probing so its deterministic
        // local port can be reclaimed; never disconnect a live Host A before Host B is healthy.
        let dead_same_host = {
            let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(existing) = guard.as_mut() {
                if existing.host_id == profile.id && !existing.poll_liveness() {
                    self.set_allowed_origin(None);
                    guard.take()
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some(mut dead) = dead_same_host {
            dead.kill_and_reap();
        }

        let probe = probe_remote_modelcat(
            &profile.ssh_target,
            profile.ssh_port,
            profile.remote_port,
            profile.remote_token.as_deref(),
        )
        .await?;

        let http = loopback_http_client(Duration::from_secs(1))?;

        // If reconnecting to the same host while its SSH child is still alive (e.g. remote
        // ModelCat restarted without dropping sshd), reuse the live tunnel when healthy or reap
        // it if stale so we reclaim the deterministic local port cleanly.
        if let Some(reused) = self
            .try_reuse_or_reap_same_host_tunnel(profile, probe.port, &probe.token, &http)
            .await
        {
            return Ok(reused);
        }

        let local_port = allocate_local_tunnel_port(&profile.id)?;

        let args = build_ssh_forward_args(
            &profile.ssh_target,
            profile.ssh_port,
            local_port,
            probe.port,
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
        let deadline = Instant::now() + TUNNEL_READY_TIMEOUT;
        let mut healthz: Option<HealthzCheck> = None;

        while Instant::now() < deadline {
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
            if let Some(check) = check_forwarded_healthz(&http, &origin).await {
                healthz = Some(check);
                break;
            }
            tokio::time::sleep(TUNNEL_POLL_INTERVAL).await;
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
                "SSH 隧道已建立，但未能在 6 秒内连通远端 ModelCat（127.0.0.1:{}）",
                probe.port
            );
        };

        // Verify the control token against the forwarded endpoint before committing.
        verify_forwarded_auth(&http, &origin, &probe.token).await?;

        // Host B is healthy and authenticated — atomically swap in Host B + allowed_origin
        // before returning, then reap any previous tunnel.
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
            child,
            stderr_buf,
            disconnected: false,
            last_error: None,
        };
        self.commit_active_tunnel(new_tunnel);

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
