use super::{
    allocate_local_tunnel_port, build_ssh_forward_args, normalize_optional_token,
    parse_ssh_config_aliases, probe::format_ssh_stderr_error, probe_remote_modelcat, ssh_binary,
    validate_host_name, validate_optional_port, validate_ssh_target, SshConnectResult,
    SshHostProfile, SshHostSaveInput, SshHostSaveResponse, SshHostStore, SshHostView,
    SshHostsListResponse, SshTunnelStatus, SSH_HOSTS_FILE,
};
use anyhow::{anyhow, bail, Context, Result};
use std::{
    io::Read,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex, RwLock},
    time::{Duration, Instant},
};

const MAX_STDERR_BYTES: usize = 8192;
const TUNNEL_READY_TIMEOUT: Duration = Duration::from_secs(6);
const TUNNEL_POLL_INTERVAL: Duration = Duration::from_millis(100);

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
    host_id: String,
    ssh_target: String,
    local_port: u16,
    origin: String,
    token: String,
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

impl SshTunnelManager {
    pub fn new(config_path: PathBuf) -> Self {
        Self {
            config_path: RwLock::new(config_path),
            allowed_origin: RwLock::new(None),
            active: Mutex::new(None),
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
            error: if alive {
                None
            } else {
                tunnel.last_error.clone()
            },
        }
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
        self.set_allowed_origin(None);
        let taken = self
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some(mut tunnel) = taken {
            tunnel.kill_and_reap();
        }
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

    pub async fn connect_ad_hoc(
        &self,
        name: String,
        ssh_target: String,
        ssh_port: Option<u16>,
        remote_port: Option<u16>,
        remote_token: Option<String>,
    ) -> Result<SshConnectResult> {
        let _guard = self.connect_lock.lock().await;
        let target = validate_ssh_target(&ssh_target)?;
        let valid_name = validate_host_name(&name, &target)?;
        let profile = SshHostProfile {
            id: format!("adhoc-{}", uuid::Uuid::new_v4()),
            name: valid_name,
            ssh_target: target,
            ssh_port: validate_optional_port(ssh_port, "SSH 端口")?,
            remote_port: validate_optional_port(remote_port, "远端 ModelCat 端口")?,
            remote_token: normalize_optional_token(remote_token.as_deref())?,
            last_connected_at: None,
        };
        self.connect_profile_locked(&profile).await
    }

    async fn connect_profile_locked(&self, profile: &SshHostProfile) -> Result<SshConnectResult> {
        // Only clear an already-dead tunnel for the same host before probing so its deterministic
        // local port can be reclaimed; never disconnect a live Host A before Host B is healthy.
        {
            let mut guard = self.active.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(existing) = guard.as_mut() {
                if existing.host_id == profile.id && !existing.poll_liveness() {
                    if let Some(mut dead) = guard.take() {
                        dead.kill_and_reap();
                    }
                    self.set_allowed_origin(None);
                }
            }
        }

        let probe = probe_remote_modelcat(
            &profile.ssh_target,
            profile.ssh_port,
            profile.remote_port,
            profile.remote_token.as_deref(),
        )
        .await?;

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
        let http = loopback_http_client(Duration::from_secs(1))?;
        let deadline = Instant::now() + TUNNEL_READY_TIMEOUT;
        let mut healthy = false;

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
            if let Ok(resp) = http.get(format!("{origin}/healthz")).send().await {
                if resp.status().is_success() {
                    if let Ok(val) = resp.json::<serde_json::Value>().await {
                        if val["ok"] == true || val["name"] == "channel-node" {
                            healthy = true;
                            break;
                        }
                    }
                }
            }
            tokio::time::sleep(TUNNEL_POLL_INTERVAL).await;
        }

        if !healthy {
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
        }

        // Verify the control token against the forwarded endpoint before committing.
        let auth_check = http
            .get(format!("{origin}/api/status"))
            .bearer_auth(&probe.token)
            .timeout(Duration::from_secs(3))
            .send()
            .await;
        match auth_check {
            Ok(resp)
                if resp.status() == reqwest::StatusCode::UNAUTHORIZED
                    || resp.status() == reqwest::StatusCode::FORBIDDEN =>
            {
                bail!(
                    "远端管理密钥无效，请检查高级选项中的远端管理密钥或留空自动读取"
                );
            }
            Ok(resp) if !resp.status().is_success() => {
                let status_code = resp.status().as_u16();
                bail!("远端 ModelCat 返回异常状态（HTTP {status_code}）");
            }
            Err(_) => {
                bail!("无法通过 SSH 隧道验证远端 ModelCat 状态，请重试");
            }
            Ok(_) => {}
        }

        // Host B is healthy and authenticated — atomically swap in Host B and reap any previous tunnel.
        let child = child_guard
            .take()
            .ok_or_else(|| anyhow!("SSH 隧道进程状态异常"))?;
        let new_tunnel = ActiveTunnel {
            host_id: profile.id.clone(),
            ssh_target: profile.ssh_target.clone(),
            local_port,
            origin: origin.clone(),
            token: probe.token.clone(),
            child,
            stderr_buf,
            disconnected: false,
            last_error: None,
        };
        let old_tunnel = self
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .replace(new_tunnel);
        self.set_allowed_origin(Some(origin.clone()));
        if let Some(mut previous) = old_tunnel {
            previous.kill_and_reap();
        }

        Ok(SshConnectResult {
            host_id: profile.id.clone(),
            name: profile.name.clone(),
            ssh_target: profile.ssh_target.clone(),
            origin,
            token: probe.token,
            remote_port: probe.port,
            local_port,
        })
    }
}
