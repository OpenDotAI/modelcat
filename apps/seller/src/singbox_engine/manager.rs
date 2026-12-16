use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::io::Write;
use std::net::TcpListener as StdTcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::net::TcpStream;

use super::config::{build_singbox_config, detect_existing_tun_conflict_async, find_singbox_binary};
use super::{
    EgressProfile, EngineMode, PREFERRED_LOCAL_PROXY_PORT, SINGBOX_ORPHAN_TERM_GRACE,
    SINGBOX_POLL_INTERVAL, SINGBOX_READY_TIMEOUT, SINGBOX_TERM_GRACE, SINGBOX_TERM_POLL,
};

#[cfg(unix)]
extern "C" {
    fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
}
#[cfg(unix)]
const SIGKILL: std::ffi::c_int = 9;
#[cfg(unix)]
const SIGTERM: std::ffi::c_int = 15;


#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) struct SingBoxKey {
    gateway_url: String,
    seat_id: String,
    server: String,
    server_port: u16,
    sni: String,
    insecure: bool,
    password_sha256: [u8; 32],
    rules_sha256: [u8; 32],
    mode: EngineMode,
}

impl SingBoxKey {
    pub(crate) fn seat_id(&self) -> &str {
        &self.seat_id
    }

    pub(crate) fn from_profile(gateway_url: &str, profile: &EgressProfile, mode: EngineMode) -> Self {
        let password_sha256: [u8; 32] =
            Sha256::digest(profile.anytls.password.as_bytes()).into();
        let mut rules_hasher = Sha256::new();
        for proc_name in profile
            .rules
            .ai_processes
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
        {
            rules_hasher.update(proc_name.as_bytes());
            rules_hasher.update([0]);
        }
        rules_hasher.update([0x1f]);
        for domain in profile
            .rules
            .ai_domains
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
        {
            rules_hasher.update(domain.as_bytes());
            rules_hasher.update([0]);
        }
        let rules_sha256: [u8; 32] = rules_hasher.finalize().into();

        Self {
            gateway_url: gateway_url.trim().to_owned(),
            seat_id: profile.seat_id.trim().to_owned(),
            server: profile.anytls.server.trim().to_owned(),
            server_port: profile.anytls.server_port,
            sni: profile.anytls.sni.trim().to_owned(),
            insecure: profile.anytls.insecure,
            password_sha256,
            rules_sha256,
            mode,
        }
    }
}

/// Snapshot of an active local `sing-box` proxy instance.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActiveSingBoxProxy {
    pub proxy_url: String,
    pub region: String,
    pub tier: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct SingBoxPidMeta {
    pub(super) pid: u32,
    pub(super) parent_pid: u32,
    pub(super) config_path: String,
}

/// Running embedded `sing-box` child process and its private `0600` config file.
pub struct SingBoxInstance {
    child: Child,
    config_path: PathBuf,
    log_path: Option<PathBuf>,
    pid_path: Option<PathBuf>,
    listen_port: u16,
    mode: EngineMode,
    seat_id: String,
    region: String,
    tier: String,
}

impl SingBoxInstance {
    pub fn listen_port(&self) -> u16 {
        self.listen_port
    }

    pub fn proxy_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.listen_port)
    }

    pub fn mode(&self) -> EngineMode {
        self.mode
    }

    pub fn seat_id(&self) -> &str {
        &self.seat_id
    }

    pub fn region(&self) -> &str {
        &self.region
    }

    pub fn tier(&self) -> &str {
        &self.tier
    }

    pub fn config_path(&self) -> &Path {
        &self.config_path
    }

    pub fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    pub fn stop(&mut self) {
        if matches!(self.child.try_wait(), Ok(None)) {
            #[cfg(unix)]
            {
                if let Ok(pid) = std::ffi::c_int::try_from(self.child.id()) {
                    if pid > 0 {
                        unsafe {
                            kill(pid, SIGTERM);
                        }
                    }
                }
                let deadline = Instant::now() + SINGBOX_TERM_GRACE;
                while Instant::now() < deadline {
                    if !matches!(self.child.try_wait(), Ok(None)) {
                        break;
                    }
                    std::thread::sleep(SINGBOX_TERM_POLL);
                }
            }
            if matches!(self.child.try_wait(), Ok(None)) {
                let _ = self.child.kill();
                let _ = self.child.wait();
            }
        }
        let _ = fs::remove_file(&self.config_path);
        if let Some(ref lp) = self.log_path {
            let _ = fs::remove_file(lp);
        }
        if let Some(ref pp) = self.pid_path {
            let _ = fs::remove_file(pp);
        }
    }
}

impl Drop for SingBoxInstance {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(unix)]
pub(super) fn unix_pid_is_alive(pid: u32) -> bool {
    let Ok(raw_pid) = std::ffi::c_int::try_from(pid) else {
        return false;
    };
    if raw_pid <= 0 {
        return false;
    }
    let rc = unsafe { kill(raw_pid, 0) };
    if rc == 0 {
        return true;
    }
    // EPERM (1 on macOS & Linux) means the process exists under another owner.
    std::io::Error::last_os_error().raw_os_error() == Some(1)
}

#[cfg(unix)]
fn process_command_line(pid: u32) -> Option<String> {
    let output = Command::new("ps")
        .args(["-o", "command=", "-p", &pid.to_string()])
        .stdin(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

fn command_matches_managed_singbox(cmdline: &str, config_path: &str) -> bool {
    let config_filename = Path::new(config_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("");
    if !config_filename.starts_with("modelcat-singbox-") {
        return false;
    }
    cmdline.contains("sing-box")
        && cmdline.contains("modelcat-singbox-")
        && cmdline.contains(config_filename)
}

pub(super) fn reap_orphaned_singbox_processes(dir: &Path) -> BTreeSet<String> {
    let mut protected_stems = BTreeSet::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return protected_stems;
    };
    let current_pid = std::process::id();

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !(name.starts_with("modelcat-singbox-") && name.ends_with(".pid")) {
            continue;
        }
        let stem = name.trim_end_matches(".pid").to_owned();

        let Ok(raw) = fs::read_to_string(&path) else {
            let _ = fs::remove_file(&path);
            continue;
        };
        let Ok(meta) = serde_json::from_str::<SingBoxPidMeta>(&raw) else {
            let _ = fs::remove_file(&path);
            continue;
        };

        if meta.parent_pid == current_pid {
            protected_stems.insert(stem);
            continue;
        }

        #[cfg(unix)]
        {
            if meta.parent_pid > 1 && unix_pid_is_alive(meta.parent_pid) {
                protected_stems.insert(stem);
                continue;
            }
            if meta.pid > 0 && meta.pid != current_pid && unix_pid_is_alive(meta.pid) {
                if let Some(cmdline) = process_command_line(meta.pid) {
                    if command_matches_managed_singbox(&cmdline, &meta.config_path) {
                        tracing::warn!(
                            pid = meta.pid,
                            parent_pid = meta.parent_pid,
                            config_path = %meta.config_path,
                            "reaping orphaned sing-box process from dead ModelCat parent"
                        );
                        if let Ok(raw_pid) = std::ffi::c_int::try_from(meta.pid) {
                            if raw_pid > 0 {
                                unsafe {
                                    kill(raw_pid, SIGTERM);
                                }
                                let deadline = Instant::now() + SINGBOX_ORPHAN_TERM_GRACE;
                                while Instant::now() < deadline && unix_pid_is_alive(meta.pid) {
                                    std::thread::sleep(SINGBOX_TERM_POLL);
                                }
                                if unix_pid_is_alive(meta.pid) {
                                    unsafe {
                                        kill(raw_pid, SIGKILL);
                                    }
                                }
                            }
                        }
                    } else {
                        tracing::debug!(
                            pid = meta.pid,
                            parent_pid = meta.parent_pid,
                            "skipping stale sing-box pid file whose PID no longer matches managed sing-box command"
                        );
                    }
                }
            }
        }

        let _ = fs::remove_file(&path);
    }

    protected_stems
}

pub(super) fn sweep_stale_runtime_files(dir: &Path, protected_stems: &BTreeSet<String>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
            if protected_stems.contains(stem) {
                continue;
            }
        }
        let is_managed = (name.starts_with("modelcat-singbox-")
            && (name.ends_with(".json") || name.ends_with(".log") || name.ends_with(".pid")))
            || (name.starts_with("cfg-") && name.ends_with(".json"))
            || (name.starts_with("sb-") && name.ends_with(".log"));
        if is_managed {
            let _ = fs::remove_file(&path);
        }
    }
}

/// Lifecycle manager and cache for embedded `sing-box` instances.
pub struct SingBoxManager {
    runtime_dir: Option<PathBuf>,
    instances: Mutex<HashMap<SingBoxKey, SingBoxInstance>>,
    spawn_lock: tokio::sync::Mutex<()>,
    generation: AtomicU64,
}

impl Default for SingBoxManager {
    fn default() -> Self {
        Self::new()
    }
}

impl SingBoxManager {
    pub fn new() -> Self {
        let default_dir = PathBuf::from(crate::state::data_dir()).join("singbox-runtime");
        let protected = reap_orphaned_singbox_processes(&default_dir);
        sweep_stale_runtime_files(&default_dir, &protected);
        Self {
            runtime_dir: None,
            instances: Mutex::new(HashMap::new()),
            spawn_lock: tokio::sync::Mutex::new(()),
            generation: AtomicU64::new(0),
        }
    }

    pub fn with_runtime_dir(runtime_dir: PathBuf) -> Self {
        let protected = reap_orphaned_singbox_processes(&runtime_dir);
        sweep_stale_runtime_files(&runtime_dir, &protected);
        Self {
            runtime_dir: Some(runtime_dir),
            instances: Mutex::new(HashMap::new()),
            spawn_lock: tokio::sync::Mutex::new(()),
            generation: AtomicU64::new(0),
        }
    }

    fn effective_runtime_dir(&self) -> PathBuf {
        self.runtime_dir
            .clone()
            .unwrap_or_else(|| PathBuf::from(crate::state::data_dir()).join("singbox-runtime"))
    }

    /// Ensure a running `sing-box` instance for `(gateway_url, profile, mode)` using
    /// the auto-discovered `sing-box` binary, returning `"http://127.0.0.1:<port>"`.
    pub async fn ensure_proxy(
        &self,
        gateway_url: &str,
        profile: &EgressProfile,
        mode: EngineMode,
    ) -> std::result::Result<String, String> {
        let bin = find_singbox_binary()
            .ok_or_else(|| "未找到内置代理引擎（sing-box）可执行文件".to_owned())?;
        self.ensure_proxy_with_binary(&bin, gateway_url, profile, mode)
            .await
    }

    /// Same as [`ensure_proxy`], using an explicit `sing-box` binary path.
    pub async fn ensure_proxy_with_binary(
        &self,
        bin: &Path,
        gateway_url: &str,
        profile: &EgressProfile,
        mode: EngineMode,
    ) -> std::result::Result<String, String> {
        let start_gen = self.generation.load(Ordering::Acquire);
        let key = SingBoxKey::from_profile(gateway_url, profile, mode);

        // Fast path: reuse live cached instance.
        let dead_fast = {
            let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(inst) = guard.get_mut(&key) {
                if inst.is_alive() {
                    return Ok(inst.proxy_url());
                }
            }
            guard.remove(&key)
        };
        if let Some(mut dead) = dead_fast {
            dead.stop();
        }

        // Serialize spawns to avoid duplicate child processes for identical keys.
        let _spawn_guard = self.spawn_lock.lock().await;

        if self.generation.load(Ordering::Acquire) != start_gen {
            return Err("内置代理引擎（sing-box）管理器已关闭".into());
        }

        // Re-check cache after acquiring spawn lock.
        let dead_recheck = {
            let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(inst) = guard.get_mut(&key) {
                if inst.is_alive() {
                    return Ok(inst.proxy_url());
                }
            }
            guard.remove(&key)
        };
        if let Some(mut dead) = dead_recheck {
            dead.stop();
        }

        if mode == EngineMode::ProcessTun {
            if let Some(warning) = detect_existing_tun_conflict_async().await {
                return Err(warning);
            }
        }

        let runtime_dir = self.effective_runtime_dir();
        let mut instance = spawn_singbox_instance(bin, &runtime_dir, profile, mode).await?;
        let proxy_url = instance.proxy_url();

        let evicted = {
            let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
            if self.generation.load(Ordering::Acquire) != start_gen {
                drop(guard);
                instance.stop();
                return Err("内置代理引擎（sing-box）管理器已关闭".into());
            }

            // Evict any superseded instance for the same (gateway_url, seat_id, mode) under the
            // lock, then terminate children after releasing the registry mutex.
            let mut to_stop = Vec::new();
            if !key.seat_id.is_empty() {
                let superseded_keys: Vec<SingBoxKey> = guard
                    .keys()
                    .filter(|existing| {
                        *existing != &key
                            && existing.gateway_url == key.gateway_url
                            && existing.seat_id == key.seat_id
                            && existing.mode == key.mode
                    })
                    .cloned()
                    .collect();
                for old_key in superseded_keys {
                    if let Some(old_inst) = guard.remove(&old_key) {
                        to_stop.push(old_inst);
                    }
                }
            }
            if let Some(replaced) = guard.insert(key, instance) {
                to_stop.push(replaced);
            }
            to_stop
        };
        for mut old_inst in evicted {
            old_inst.stop();
        }
        Ok(proxy_url)
    }

    /// Stop and evict a specific managed `sing-box` instance by key.
    pub(crate) fn stop_by_key(&self, key: &SingBoxKey) {
        let removed = {
            let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
            guard.remove(key)
        };
        if let Some(mut inst) = removed {
            inst.stop();
        }
    }

    /// Check whether a previously returned proxy URL still corresponds to a live `sing-box` child.
    /// Automatically evicts and cleans up any dead matching instance.
    pub fn is_proxy_url_alive(&self, proxy_url: &str) -> bool {
        let (alive, dead_instances) = {
            let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
            let mut dead_keys = Vec::new();
            let mut alive = false;
            for (k, inst) in guard.iter_mut() {
                if inst.proxy_url() == proxy_url {
                    if inst.is_alive() {
                        alive = true;
                    } else {
                        dead_keys.push(k.clone());
                    }
                }
            }
            let mut dead_instances = Vec::with_capacity(dead_keys.len());
            for k in dead_keys {
                if let Some(dead) = guard.remove(&k) {
                    dead_instances.push(dead);
                }
            }
            (alive, dead_instances)
        };
        for mut dead in dead_instances {
            dead.stop();
        }
        alive
    }

    /// Number of currently live `sing-box` child instances.
    pub fn active_count(&self) -> usize {
        let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
        let mut count = 0;
        for inst in guard.values_mut() {
            if inst.is_alive() {
                count += 1;
            }
        }
        count
    }

    /// Return metadata for a live `sing-box` local proxy instance if one is running.
    /// Prefers `"dedicated"` tier seats when multiple instances are active.
    pub fn active_proxy_snapshot(&self) -> Option<ActiveSingBoxProxy> {
        let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
        let mut fallback: Option<ActiveSingBoxProxy> = None;
        for inst in guard.values_mut() {
            if !inst.is_alive() {
                continue;
            }
            let snap = ActiveSingBoxProxy {
                proxy_url: inst.proxy_url(),
                region: inst.region.clone(),
                tier: inst.tier.clone(),
            };
            if inst.tier.eq_ignore_ascii_case("dedicated") {
                return Some(snap);
            }
            if fallback.is_none() {
                fallback = Some(snap);
            }
        }
        fallback
    }

    /// Return metadata for a specific live `sing-box` instance matching `proxy_url`.
    pub fn active_proxy_snapshot_for_url(&self, proxy_url: &str) -> Option<ActiveSingBoxProxy> {
        let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
        for inst in guard.values_mut() {
            if inst.proxy_url() == proxy_url && inst.is_alive() {
                return Some(ActiveSingBoxProxy {
                    proxy_url: inst.proxy_url(),
                    region: inst.region.clone(),
                    tier: inst.tier.clone(),
                });
            }
        }
        None
    }

    /// Return paths of active temp config files (useful for diagnostics and tests).
    pub fn active_config_paths(&self) -> Vec<PathBuf> {
        let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
        let mut paths = Vec::new();
        for inst in guard.values_mut() {
            if inst.is_alive() {
                paths.push(inst.config_path.clone());
            }
        }
        paths
    }

    /// Gracefully terminate all managed `sing-box` child processes and wipe their `0600` configs.
    pub fn shutdown(&self) {
        self.generation.fetch_add(1, Ordering::AcqRel);
        let drained: Vec<SingBoxInstance> = {
            let mut guard = self.instances.lock().unwrap_or_else(|e| e.into_inner());
            guard.drain().map(|(_, inst)| inst).collect()
        };
        for mut inst in drained {
            inst.stop();
        }
    }
}

impl Drop for SingBoxManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub(super) fn ensure_private_dir(dir: &Path) -> std::result::Result<(), String> {
    fs::create_dir_all(dir)
        .map_err(|e| format!("无法创建 sing-box 运行目录 {}: {e}", dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("无法设置运行目录权限 {}: {e}", dir.display()))?;
    }
    Ok(())
}

pub(super) fn write_private_file(path: &Path, bytes: &[u8]) -> std::result::Result<(), String> {
    #[cfg(unix)]
    let mut file = {
        use std::os::unix::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(path)
            .map_err(|e| format!("无法创建私密配置文件 {}: {e}", path.display()))?
    };
    #[cfg(not(unix))]
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| format!("无法创建配置文件 {}: {e}", path.display()))?;

    file.write_all(bytes)
        .and_then(|_| file.flush())
        .map_err(|e| {
            let _ = fs::remove_file(path);
            format!("写入 sing-box 配置失败：{e}")
        })?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(|e| {
            let _ = fs::remove_file(path);
            format!("设置 sing-box 配置权限 0600 失败：{e}")
        })?;
    }

    Ok(())
}

fn create_private_log_file(path: &Path) -> std::result::Result<fs::File, String> {
    #[cfg(unix)]
    let file = {
        use std::os::unix::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(path)
            .map_err(|e| format!("无法创建 sing-box 日志文件 {}: {e}", path.display()))?
    };
    #[cfg(not(unix))]
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| format!("无法创建 sing-box 日志文件 {}: {e}", path.display()))?;

    Ok(file)
}

pub(super) fn pick_listen_port_prefer(preferred: Option<u16>) -> std::result::Result<u16, String> {
    if let Some(port) = preferred.filter(|&p| p != 0) {
        if let Ok(listener) = StdTcpListener::bind(("127.0.0.1", port)) {
            let bound = listener
                .local_addr()
                .map_err(|e| format!("无法获取本地端口：{e}"))?
                .port();
            drop(listener);
            return Ok(bound);
        }
    }
    let listener = StdTcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("无法分配本地空闲端口：{e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("无法获取本地端口：{e}"))?
        .port();
    drop(listener);
    Ok(port)
}

pub(super) fn pick_listen_port() -> std::result::Result<u16, String> {
    #[cfg(test)]
    {
        pick_listen_port_prefer(None)
    }
    #[cfg(not(test))]
    {
        pick_listen_port_prefer(Some(PREFERRED_LOCAL_PROXY_PORT))
    }
}

fn read_redacted_log_tail(log_path: &Path, secret: &str) -> String {
    let raw = fs::read_to_string(log_path).unwrap_or_default();
    let redacted = if !secret.is_empty() {
        raw.replace(secret, "[REDACTED]")
    } else {
        raw
    };
    let trimmed = redacted.trim();
    if trimmed.is_empty() {
        String::new()
    } else {
        trimmed.chars().take(400).collect()
    }
}

async fn spawn_singbox_instance(
    bin: &Path,
    runtime_dir: &Path,
    profile: &EgressProfile,
    mode: EngineMode,
) -> std::result::Result<SingBoxInstance, String> {
    ensure_private_dir(runtime_dir)?;
    let preferred_port = pick_listen_port()?;
    match spawn_singbox_instance_on_port(bin, runtime_dir, profile, mode, preferred_port).await {
        Ok(inst) => Ok(inst),
        Err(first_err) if preferred_port == PREFERRED_LOCAL_PROXY_PORT => {
            tracing::debug!(
                port = preferred_port,
                error = %first_err,
                "preferred sing-box loopback port failed, retrying with ephemeral port"
            );
            let fallback_port = pick_listen_port_prefer(None)?;
            spawn_singbox_instance_on_port(bin, runtime_dir, profile, mode, fallback_port).await
        }
        Err(err) => Err(err),
    }
}

async fn spawn_singbox_instance_on_port(
    bin: &Path,
    runtime_dir: &Path,
    profile: &EgressProfile,
    mode: EngineMode,
    port: u16,
) -> std::result::Result<SingBoxInstance, String> {
    let id = uuid::Uuid::new_v4().simple().to_string();
    let config_path = runtime_dir.join(format!("modelcat-singbox-{id}.json"));
    let log_path = runtime_dir.join(format!("modelcat-singbox-{id}.log"));
    let pid_path = runtime_dir.join(format!("modelcat-singbox-{id}.pid"));

    let config_json = build_singbox_config(profile, port, mode);
    let config_bytes = serde_json::to_vec_pretty(&config_json)
        .map_err(|e| format!("序列化 sing-box 配置失败：{e}"))?;
    write_private_file(&config_path, &config_bytes)?;

    let stderr_file = match create_private_log_file(&log_path) {
        Ok(f) => f,
        Err(e) => {
            let _ = fs::remove_file(&config_path);
            return Err(e);
        }
    };

    let child = match Command::new(bin)
        .args(["run", "-c"])
        .arg(&config_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::from(stderr_file))
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            let _ = fs::remove_file(&config_path);
            let _ = fs::remove_file(&log_path);
            return Err(format!(
                "启动 sing-box 进程失败（{}）：{e}",
                bin.display()
            ));
        }
    };

    let pid_meta = SingBoxPidMeta {
        pid: child.id(),
        parent_pid: std::process::id(),
        config_path: config_path.to_string_lossy().into_owned(),
    };
    let pid_path_saved = match serde_json::to_vec(&pid_meta)
        .map_err(|e| format!("序列化 sing-box PID 元数据失败：{e}"))
        .and_then(|bytes| write_private_file(&pid_path, &bytes))
    {
        Ok(()) => Some(pid_path),
        Err(err) => {
            tracing::warn!(error = %err, "failed to write sing-box pid sidecar metadata");
            None
        }
    };

    let mut inst = SingBoxInstance {
        child,
        config_path,
        log_path: Some(log_path.clone()),
        pid_path: pid_path_saved,
        listen_port: port,
        mode,
        seat_id: profile.seat_id.clone(),
        region: profile.region.clone(),
        tier: profile.tier.clone(),
    };

    let deadline = Instant::now() + SINGBOX_READY_TIMEOUT;
    loop {
        if let Ok(Some(status)) = inst.child.try_wait() {
            let tail = read_redacted_log_tail(&log_path, &profile.anytls.password);
            inst.stop();
            let detail = if tail.is_empty() {
                format!("sing-box 启动后提前退出（{status}）")
            } else {
                format!("sing-box 启动后提前退出（{status}）：{tail}")
            };
            return Err(detail);
        }

        if TcpStream::connect(("127.0.0.1", port)).await.is_ok() {
            // Confirm our child is still alive briefly after the loopback port accepts connections
            // so a third-party process racing on PREFERRED_LOCAL_PROXY_PORT cannot mask a child bind failure.
            tokio::time::sleep(Duration::from_millis(30)).await;
            if let Ok(Some(status)) = inst.child.try_wait() {
                let tail = read_redacted_log_tail(&log_path, &profile.anytls.password);
                inst.stop();
                let detail = if tail.is_empty() {
                    format!("sing-box 启动后提前退出（{status}）")
                } else {
                    format!("sing-box 启动后提前退出（{status}）：{tail}")
                };
                return Err(detail);
            }
            tracing::info!(
                seat_id = %inst.seat_id,
                region = %inst.region,
                port = inst.listen_port,
                mode = ?inst.mode,
                "embedded sing-box instance ready"
            );
            return Ok(inst);
        }

        if Instant::now() >= deadline {
            let tail = read_redacted_log_tail(&log_path, &profile.anytls.password);
            inst.stop();
            let detail = if tail.is_empty() {
                format!("sing-box 未在 {}s 内就绪（127.0.0.1:{port}）", SINGBOX_READY_TIMEOUT.as_secs())
            } else {
                format!(
                    "sing-box 未在 {}s 内就绪（127.0.0.1:{port}）：{tail}",
                    SINGBOX_READY_TIMEOUT.as_secs()
                )
            };
            return Err(detail);
        }

        tokio::time::sleep(SINGBOX_POLL_INTERVAL).await;
    }
}
