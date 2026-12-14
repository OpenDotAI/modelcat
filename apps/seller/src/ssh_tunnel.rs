use anyhow::{anyhow, bail, ensure, Context, Result};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fmt,
    io::Read,
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex, RwLock},
    time::{Duration, Instant},
};

pub const SSH_HOSTS_FILE: &str = "ssh_hosts.json";
const MAX_SSH_ALIASES: usize = 20;
const MAX_STDERR_BYTES: usize = 8192;
const PROBE_TIMEOUT: Duration = Duration::from_secs(12);
const TUNNEL_READY_TIMEOUT: Duration = Duration::from_secs(6);
const TUNNEL_POLL_INTERVAL: Duration = Duration::from_millis(100);
const SSH_TUNNEL_PORT_MIN: u16 = 29100;
const SSH_TUNNEL_PORT_COUNT: u64 = 900; // 29100..=29999

pub fn deterministic_local_port(profile_id: &str) -> u16 {
    // FNV-1a 64-bit hash so a given SSH host profile consistently reuses the same
    // loopback origin across reconnects and app restarts (preserving WebView localStorage).
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in profile_id.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    SSH_TUNNEL_PORT_MIN + (hash % SSH_TUNNEL_PORT_COUNT) as u16
}

fn allocate_local_tunnel_port(profile_id: &str) -> Result<u16> {
    let preferred = deterministic_local_port(profile_id);
    if let Ok(listener) = TcpListener::bind(("127.0.0.1", preferred)) {
        let port = listener.local_addr()?.port();
        drop(listener);
        return Ok(port);
    }
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .context("无法在本地分配 SSH 隧道转发端口")?;
    let port = listener.local_addr()?.port();
    drop(listener);
    Ok(port)
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshHostProfile {
    pub id: String,
    pub name: String,
    pub ssh_target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_connected_at: Option<String>,
}

impl fmt::Debug for SshHostProfile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SshHostProfile")
            .field("id", &self.id)
            .field("name", &self.name)
            .field("ssh_target", &self.ssh_target)
            .field("ssh_port", &self.ssh_port)
            .field("remote_port", &self.remote_port)
            .field(
                "remote_token",
                &self.remote_token.as_ref().map(|_| "[REDACTED]"),
            )
            .field("last_connected_at", &self.last_connected_at)
            .finish()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshHostView {
    pub id: String,
    pub name: String,
    pub ssh_target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_port: Option<u16>,
    pub has_saved_token: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_connected_at: Option<String>,
    pub connected: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_origin: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshHostsListResponse {
    pub hosts: Vec<SshHostView>,
    pub active_host_id: Option<String>,
    pub active_origin: Option<String>,
    pub connected: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub ssh_aliases: Vec<String>,
}

#[derive(Clone, Deserialize)]
pub struct SshHostSaveInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub ssh_target: String,
    #[serde(default)]
    pub ssh_port: Option<u16>,
    #[serde(default)]
    pub remote_port: Option<u16>,
    #[serde(default)]
    pub remote_token: Option<String>,
    #[serde(default)]
    pub clear_token: bool,
}

impl fmt::Debug for SshHostSaveInput {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SshHostSaveInput")
            .field("id", &self.id)
            .field("name", &self.name)
            .field("ssh_target", &self.ssh_target)
            .field("ssh_port", &self.ssh_port)
            .field("remote_port", &self.remote_port)
            .field(
                "remote_token",
                &self.remote_token.as_ref().map(|_| "[REDACTED]"),
            )
            .field("clear_token", &self.clear_token)
            .finish()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshHostSaveResponse {
    pub id: String,
    pub hosts: Vec<SshHostView>,
    pub active_host_id: Option<String>,
    pub active_origin: Option<String>,
    pub connected: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub ssh_aliases: Vec<String>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshConnectResult {
    pub host_id: String,
    pub name: String,
    pub ssh_target: String,
    pub origin: String,
    pub token: String,
    pub remote_port: u16,
    pub local_port: u16,
}

impl fmt::Debug for SshConnectResult {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SshConnectResult")
            .field("host_id", &self.host_id)
            .field("name", &self.name)
            .field("ssh_target", &self.ssh_target)
            .field("origin", &self.origin)
            .field("token", &"[REDACTED]")
            .field("remote_port", &self.remote_port)
            .field("local_port", &self.local_port)
            .finish()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshTunnelStatus {
    pub active_host_id: Option<String>,
    pub connected: bool,
    pub origin: Option<String>,
    pub local_port: Option<u16>,
    pub error: Option<String>,
}

#[derive(Clone, PartialEq, Eq)]
pub struct RemoteModelcatProbe {
    pub port: u16,
    pub token: String,
}

impl fmt::Debug for RemoteModelcatProbe {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RemoteModelcatProbe")
            .field("port", &self.port)
            .field("token", &"[REDACTED]")
            .finish()
    }
}

pub fn ssh_binary() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "/usr/bin/ssh"
    }
    #[cfg(not(target_os = "macos"))]
    {
        "ssh"
    }
}

pub fn validate_ssh_target(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    ensure!(!trimmed.is_empty(), "SSH 主机不能为空");
    ensure!(trimmed.len() <= 255, "SSH 主机地址不能超过 255 个字符");
    ensure!(!trimmed.starts_with('-'), "SSH 主机不能以 - 开头");
    ensure!(
        !trimmed
            .chars()
            .any(|c| c.is_whitespace() || c.is_control()),
        "SSH 主机不能包含空格或控制字符"
    );
    Ok(trimmed.to_owned())
}

pub fn validate_host_name(raw: &str, fallback_target: &str) -> Result<String> {
    let trimmed = raw.trim();
    let effective = if trimmed.is_empty() {
        fallback_target.trim()
    } else {
        trimmed
    };
    ensure!(!effective.is_empty(), "主机名称不能为空");
    ensure!(
        !effective.chars().any(|c| c.is_control()),
        "主机名称不能包含控制字符"
    );
    ensure!(
        effective.chars().count() <= 64,
        "主机名称长度不能超过 64 个字符"
    );
    Ok(effective.to_owned())
}

fn validate_optional_port(port: Option<u16>, label: &str) -> Result<Option<u16>> {
    if let Some(p) = port {
        ensure!(p > 0, "{label}必须在 1 到 65535 之间");
        Ok(Some(p))
    } else {
        Ok(None)
    }
}

fn normalize_optional_token(raw: Option<&str>) -> Result<Option<String>> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    ensure!(
        !trimmed.chars().any(|c| c.is_control()),
        "远端管理密钥包含非法控制字符"
    );
    Ok(Some(trimmed.to_owned()))
}

pub fn parse_ssh_config_aliases_from_str(content: &str) -> Vec<String> {
    let mut aliases = Vec::new();
    let mut seen = HashSet::new();
    for raw_line in content.lines() {
        let without_comment = raw_line.split('#').next().unwrap_or("").trim();
        if without_comment.is_empty() {
            continue;
        }
        let lower = without_comment.to_ascii_lowercase();
        let rest = if let Some(after) = lower.strip_prefix("host") {
            if let Some(first) = after.chars().next() {
                if first.is_whitespace() || first == '=' {
                    let offset = 4 + first.len_utf8();
                    without_comment[offset..].trim()
                } else {
                    continue;
                }
            } else {
                continue;
            }
        } else {
            continue;
        };
        if rest.is_empty() {
            continue;
        }
        for raw_token in rest.split_whitespace() {
            let token = raw_token.trim_matches('"').trim_matches('\'').trim();
            if token.is_empty()
                || token.contains('*')
                || token.contains('?')
                || token.contains('!')
            {
                continue;
            }
            if let Ok(valid) = validate_ssh_target(token) {
                if seen.insert(valid.clone()) {
                    aliases.push(valid);
                    if aliases.len() >= MAX_SSH_ALIASES {
                        return aliases;
                    }
                }
            }
        }
    }
    aliases
}

pub fn parse_ssh_config_aliases() -> Vec<String> {
    let Some(home) = crate::state::home_dir() else {
        return Vec::new();
    };
    let config_path = home.join(".ssh").join("config");
    let Ok(content) = std::fs::read_to_string(config_path) else {
        return Vec::new();
    };
    parse_ssh_config_aliases_from_str(&content)
}

pub fn build_ssh_probe_args(
    ssh_target: &str,
    ssh_port: Option<u16>,
    remote_cmd: &str,
) -> Result<Vec<String>> {
    let target = validate_ssh_target(ssh_target)?;
    let port = validate_optional_port(ssh_port, "SSH 端口")?;
    let mut args = vec![
        "-o".into(),
        "BatchMode=yes".into(),
        "-o".into(),
        "ConnectTimeout=8".into(),
        "-o".into(),
        "StrictHostKeyChecking=accept-new".into(),
        "-T".into(),
    ];
    if let Some(p) = port {
        args.push("-p".into());
        args.push(p.to_string());
    }
    args.push("--".into());
    args.push(target);
    args.push(remote_cmd.to_owned());
    Ok(args)
}

pub fn build_ssh_forward_args(
    ssh_target: &str,
    ssh_port: Option<u16>,
    local_port: u16,
    remote_port: u16,
) -> Result<Vec<String>> {
    let target = validate_ssh_target(ssh_target)?;
    let port = validate_optional_port(ssh_port, "SSH 端口")?;
    ensure!(local_port > 0, "本地转发端口无效");
    ensure!(remote_port > 0, "远端转发端口无效");
    let mut args = vec![
        "-N".into(),
        "-T".into(),
        "-o".into(),
        "BatchMode=yes".into(),
        "-o".into(),
        "ConnectTimeout=10".into(),
        "-o".into(),
        "ExitOnForwardFailure=yes".into(),
        "-o".into(),
        "ServerAliveInterval=15".into(),
        "-o".into(),
        "ServerAliveCountMax=3".into(),
        "-o".into(),
        "StrictHostKeyChecking=accept-new".into(),
        "-L".into(),
        format!("127.0.0.1:{local_port}:127.0.0.1:{remote_port}"),
    ];
    if let Some(p) = port {
        args.push("-p".into());
        args.push(p.to_string());
    }
    args.push("--".into());
    args.push(target);
    Ok(args)
}

fn build_remote_probe_command(remote_port_hint: Option<u16>, need_token: bool) -> String {
    let hint = remote_port_hint.map(|p| p.to_string()).unwrap_or_default();
    let need_tok = if need_token { "1" } else { "0" };
    format!(
        r#"sh -c '
HINT="{hint}"
NEED_TOKEN="{need_tok}"
PORTS=""
if [ -n "$HINT" ]; then
  PORTS="$HINT"
else
  for d in "$CHANNEL_NODE_DATA" "$MODELCAT_DATA" "$HOME/.channel-node" "$HOME/.modelcat" "$HOME/Library/Application Support/ai.opendot.modelcat.experiment" "$HOME/Library/Application Support/ModelCat" "$HOME/Library/Application Support/com.modelcat.desktop" "$HOME/.config/ai.opendot.modelcat.experiment" "$HOME/.local/share/modelcat"; do
    [ -n "$d" ] || continue
    if [ -r "$d/control.port" ]; then
      p=$(tr -cd "0-9" < "$d/control.port" 2>/dev/null)
      [ -n "$p" ] && PORTS="$PORTS $p"
    fi
    if [ -r "$d/target-mode.json" ]; then
      p=$(sed -n "s/.*\"bind\"[[:space:]]*:[[:space:]]*\"[^:\"]*:\([0-9][0-9]*\)\".*/\1/p" "$d/target-mode.json" 2>/dev/null | head -n 1)
      [ -n "$p" ] && PORTS="$PORTS $p"
    fi
  done
  PORTS="$PORTS 19701 19700"
  if command -v lsof >/dev/null 2>&1; then
    for p in $(lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null | awk "/modelcat|channel-node/ {{print \$9}}" | sed -n "s/.*:\([0-9][0-9]*\)$/\1/p"); do
      [ -n "$p" ] && PORTS="$PORTS $p"
    done
  elif command -v ss >/dev/null 2>&1; then
    for p in $(ss -ltnp 2>/dev/null | awk "/modelcat|channel-node/ {{print \$4}}" | sed -n "s/.*:\([0-9][0-9]*\)$/\1/p"); do
      [ -n "$p" ] && PORTS="$PORTS $p"
    done
  fi
fi
FOUND_PORT=""
SEEN=""
for p in $PORTS; do
  case " $SEEN " in *" $p "*) continue ;; esac
  SEEN="$SEEN $p"
  case "$p" in *[!0-9]*|"") continue ;; esac
  if [ "$p" -lt 1 ] || [ "$p" -gt 65535 ]; then continue; fi
  if command -v curl >/dev/null 2>&1; then
    body=$(curl -fsS --noproxy "*" --max-time 2 "http://127.0.0.1:$p/healthz" 2>/dev/null || true)
    case "$body" in *"channel-node"*|*"\"ok\":true"*) FOUND_PORT="$p"; break ;; esac
  elif command -v python3 >/dev/null 2>&1; then
    body=$(python3 -c "import urllib.request; print(urllib.request.urlopen(\"http://127.0.0.1:$p/healthz\", timeout=2).read().decode())" 2>/dev/null || true)
    case "$body" in *"channel-node"*|*"\"ok\":true"*) FOUND_PORT="$p"; break ;; esac
  fi
done
if [ -z "$FOUND_PORT" ] && [ -n "$HINT" ] && ! command -v curl >/dev/null 2>&1 && ! command -v python3 >/dev/null 2>&1; then
  FOUND_PORT="$HINT"
fi
dir_matches_port() {{
  _d="$1"
  _target="$2"
  if [ -r "$_d/control.port" ]; then
    _p=$(tr -cd "0-9" < "$_d/control.port" 2>/dev/null)
    [ "$_p" = "$_target" ] && return 0
  fi
  if [ -r "$_d/target-mode.json" ]; then
    _p=$(sed -n "s/.*\"bind\"[[:space:]]*:[[:space:]]*\"[^:\"]*:\([0-9][0-9]*\)\".*/\1/p" "$_d/target-mode.json" 2>/dev/null | head -n 1)
    [ "$_p" = "$_target" ] && return 0
  fi
  return 1
}}
verify_token() {{
  _port="$1"
  _tok="$2"
  [ -n "$_port" ] && [ -n "$_tok" ] || return 1
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --noproxy "*" --max-time 2 -H "Authorization: Bearer $_tok" "http://127.0.0.1:$_port/api/status" >/dev/null 2>&1
    return $?
  elif command -v python3 >/dev/null 2>&1; then
    _MC_PORT="$_port" _MC_TOK="$_tok" python3 -c "import os, urllib.request; req = urllib.request.Request(\"http://127.0.0.1:%s/api/status\" % os.environ[\"_MC_PORT\"], headers={{\"Authorization\": \"Bearer \" + os.environ[\"_MC_TOK\"]}}); urllib.request.urlopen(req, timeout=2).read()" >/dev/null 2>&1
    return $?
  fi
  return 2
}}
FOUND_TOKEN=""
if [ "$NEED_TOKEN" = "1" ] && [ -n "$FOUND_PORT" ]; then
  for d in "$CHANNEL_NODE_DATA" "$MODELCAT_DATA" "$HOME/.channel-node" "$HOME/.modelcat" "$HOME/Library/Application Support/ai.opendot.modelcat.experiment" "$HOME/Library/Application Support/ModelCat" "$HOME/Library/Application Support/com.modelcat.desktop" "$HOME/.config/ai.opendot.modelcat.experiment" "$HOME/.local/share/modelcat"; do
    [ -n "$d" ] || continue
    dir_matches_port "$d" "$FOUND_PORT" || continue
    if [ -r "$d/control.token" ]; then
      t=$(tr -d "\r\n" < "$d/control.token" 2>/dev/null)
      [ -n "$t" ] || continue
      verify_token "$FOUND_PORT" "$t"
      rc=$?
      if [ "$rc" -eq 0 ] || [ "$rc" -eq 2 ]; then
        FOUND_TOKEN="$t"
        break
      fi
    fi
  done
  if [ -z "$FOUND_TOKEN" ]; then
    for d in "$CHANNEL_NODE_DATA" "$MODELCAT_DATA" "$HOME/.channel-node" "$HOME/.modelcat" "$HOME/Library/Application Support/ai.opendot.modelcat.experiment" "$HOME/Library/Application Support/ModelCat" "$HOME/Library/Application Support/com.modelcat.desktop" "$HOME/.config/ai.opendot.modelcat.experiment" "$HOME/.local/share/modelcat"; do
      [ -n "$d" ] || continue
      if [ -r "$d/control.token" ]; then
        t=$(tr -d "\r\n" < "$d/control.token" 2>/dev/null)
        [ -n "$t" ] || continue
        verify_token "$FOUND_PORT" "$t"
        rc=$?
        if [ "$rc" -eq 0 ] || [ "$rc" -eq 2 ]; then
          FOUND_TOKEN="$t"
          break
        fi
      fi
    done
  fi
fi
printf "MODELCAT_PORT=%s\nMODELCAT_TOKEN=%s\n" "$FOUND_PORT" "$FOUND_TOKEN"
'"#
    )
}

fn format_ssh_stderr_error(ssh_target: &str, stderr: &str, exit_code: Option<i32>) -> String {
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("permission denied")
        || lower.contains("authentication failed")
        || lower.contains("publickey")
    {
        return format!(
            "SSH 认证失败，请确认已为 {ssh_target} 配置免密公钥或 ssh-agent（可在终端先测试 ssh {ssh_target}）"
        );
    }
    if lower.contains("could not resolve hostname")
        || lower.contains("nodename nor servname")
        || lower.contains("name or service not known")
    {
        return format!("无法解析 SSH 主机「{ssh_target}」，请检查地址或 ~/.ssh/config 配置");
    }
    if lower.contains("connection refused") {
        return format!("SSH 连接被拒绝（{ssh_target}），请确认远端已开启 SSH 服务且端口正确");
    }
    if lower.contains("timed out") || lower.contains("timeout") {
        return format!("SSH 连接 {ssh_target} 超时，请检查网络连通性或主机地址");
    }
    if lower.contains("host key verification failed") {
        return format!(
            "远端主机指纹校验失败，请在终端手动运行 ssh {ssh_target} 确认后重试"
        );
    }
    if lower.contains("could not request local forwarding")
        || lower.contains("cannot listen to port")
    {
        return "SSH 本地端口转发失败，请重试".into();
    }
    let first_line = stderr
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.starts_with("Warning: Permanently added"))
        .unwrap_or("");
    if !first_line.is_empty() {
        let clipped: String = first_line.chars().take(160).collect();
        return format!("SSH 连接失败：{clipped}");
    }
    match exit_code {
        Some(code) => format!("SSH 连接失败（退出码 {code}）"),
        None => "SSH 连接意外中断".into(),
    }
}

pub async fn probe_remote_modelcat(
    ssh_target: &str,
    ssh_port: Option<u16>,
    remote_port_hint: Option<u16>,
    manual_token: Option<&str>,
) -> Result<RemoteModelcatProbe> {
    let target = validate_ssh_target(ssh_target)?;
    let port_override = validate_optional_port(ssh_port, "SSH 端口")?;
    let hint = validate_optional_port(remote_port_hint, "远端 ModelCat 端口")?;
    let manual = normalize_optional_token(manual_token)?;
    let remote_cmd = build_remote_probe_command(hint, manual.is_none());
    let args = build_ssh_probe_args(&target, port_override, &remote_cmd)?;

    let mut cmd = tokio::process::Command::new(ssh_binary());
    cmd.args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let output = tokio::time::timeout(PROBE_TIMEOUT, cmd.output())
        .await
        .map_err(|_| anyhow!("SSH 探测 {target} 超时，请检查网络或 SSH 配置"))?
        .with_context(|| format!("无法启动 SSH 客户端（{}）", ssh_binary()))?;

    let stderr_text = String::from_utf8_lossy(&output.stderr).into_owned();
    if !output.status.success() {
        bail!(
            "{}",
            format_ssh_stderr_error(&target, &stderr_text, output.status.code())
        );
    }

    let stdout_text = String::from_utf8_lossy(&output.stdout);
    let mut found_port: Option<u16> = None;
    let mut found_token: Option<String> = None;
    for line in stdout_text.lines() {
        if let Some(val) = line.strip_prefix("MODELCAT_PORT=") {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                if let Ok(p) = trimmed.parse::<u16>() {
                    if p > 0 {
                        found_port = Some(p);
                    }
                }
            }
        } else if let Some(val) = line.strip_prefix("MODELCAT_TOKEN=") {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                found_token = Some(trimmed.to_owned());
            }
        }
    }

    let port = match found_port {
        Some(p) => p,
        None => {
            if let Some(h) = hint {
                bail!(
                    "SSH 已连通 {target}，但端口 {h} 上未检测到运行中的 ModelCat 服务。请确认远端 ModelCat 已启动"
                );
            }
            bail!(
                "SSH 已连通 {target}，但未检测到运行中的 ModelCat 服务（默认端口 19701）。请先在远端主机启动 ModelCat"
            );
        }
    };

    let token = match manual.or(found_token) {
        Some(tok) if !tok.is_empty() => tok,
        _ => {
            bail!(
                "SSH 已连通 {target}（端口 {port}），但未在远端读取到有效的管理密钥。请在高级选项中手动填写远端管理密钥"
            );
        }
    };

    Ok(RemoteModelcatProbe { port, token })
}

#[derive(Clone, Debug)]
pub struct SshHostStore {
    path: PathBuf,
}

impl SshHostStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn load(&self) -> Vec<SshHostProfile> {
        let bytes = match std::fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Vec::new(),
            Err(error) => {
                tracing::warn!("failed to read {}: {error}", self.path.display());
                return Vec::new();
            }
        };
        let parsed: Vec<SshHostProfile> = match serde_json::from_slice(&bytes) {
            Ok(items) => items,
            Err(error) => {
                tracing::warn!("invalid SSH hosts JSON in {}: {error}", self.path.display());
                return Vec::new();
            }
        };
        parsed
            .into_iter()
            .filter(|item| {
                !item.id.trim().is_empty()
                    && validate_ssh_target(&item.ssh_target).is_ok()
                    && validate_host_name(&item.name, &item.ssh_target).is_ok()
            })
            .collect()
    }

    pub fn save_all(&self, hosts: &[SshHostProfile]) -> Result<()> {
        let parent = self
            .path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        std::fs::create_dir_all(parent)
            .with_context(|| format!("无法创建配置目录 {}", parent.display()))?;
        let payload = serde_json::to_vec_pretty(hosts)?;
        let tmp = parent.join(format!(".ssh-hosts-{}.tmp", uuid::Uuid::new_v4()));
        std::fs::write(&tmp, payload)
            .with_context(|| format!("无法写入临时 SSH 配置文件 {}", tmp.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))
                .with_context(|| format!("无法设置 SSH 配置文件权限 {}", tmp.display()))?;
        }
        if let Err(error) = std::fs::rename(&tmp, &self.path) {
            let _ = std::fs::remove_file(&tmp);
            return Err(error)
                .with_context(|| format!("无法保存 SSH 主机配置到 {}", self.path.display()));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&self.path, std::fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }

    pub fn upsert(&self, input: SshHostSaveInput) -> Result<(String, Vec<SshHostProfile>)> {
        let ssh_target = validate_ssh_target(&input.ssh_target)?;
        let name = validate_host_name(&input.name, &ssh_target)?;
        let ssh_port = validate_optional_port(input.ssh_port, "SSH 端口")?;
        let remote_port = validate_optional_port(input.remote_port, "远端 ModelCat 端口")?;
        let incoming_token = normalize_optional_token(input.remote_token.as_deref())?;

        let mut hosts = self.load();
        let target_id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);

        let saved_id = if let Some(id) = target_id {
            if let Some(existing) = hosts.iter_mut().find(|h| h.id == id) {
                existing.name = name;
                existing.ssh_target = ssh_target;
                existing.ssh_port = ssh_port;
                existing.remote_port = remote_port;
                if input.clear_token {
                    existing.remote_token = None;
                } else if let Some(tok) = incoming_token {
                    existing.remote_token = Some(tok);
                }
                id
            } else {
                let new_profile = SshHostProfile {
                    id: id.clone(),
                    name,
                    ssh_target,
                    ssh_port,
                    remote_port,
                    remote_token: if input.clear_token {
                        None
                    } else {
                        incoming_token
                    },
                    last_connected_at: None,
                };
                hosts.push(new_profile);
                id
            }
        } else {
            let new_id = uuid::Uuid::new_v4().to_string();
            hosts.push(SshHostProfile {
                id: new_id.clone(),
                name,
                ssh_target,
                ssh_port,
                remote_port,
                remote_token: if input.clear_token {
                    None
                } else {
                    incoming_token
                },
                last_connected_at: None,
            });
            new_id
        };

        self.save_all(&hosts)?;
        Ok((saved_id, hosts))
    }

    pub fn delete(&self, id: &str) -> Result<Vec<SshHostProfile>> {
        let mut hosts = self.load();
        hosts.retain(|h| h.id != id);
        self.save_all(&hosts)?;
        Ok(hosts)
    }

    pub fn touch_last_connected(&self, id: &str) -> Result<()> {
        let mut hosts = self.load();
        if let Some(profile) = hosts.iter_mut().find(|h| h.id == id) {
            profile.last_connected_at = Some(Utc::now().to_rfc3339());
            self.save_all(&hosts)?;
        }
        Ok(())
    }

    pub fn get(&self, id: &str) -> Option<SshHostProfile> {
        self.load().into_iter().find(|h| h.id == id)
    }
}

struct ChildKillGuard {
    child: Option<Child>,
}

impl ChildKillGuard {
    fn new(child: Child) -> Self {
        Self { child: Some(child) }
    }

    fn as_mut(&mut self) -> Option<&mut Child> {
        self.child.as_mut()
    }

    fn take(&mut self) -> Option<Child> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_ssh_target_accepts_valid_and_rejects_injection() {
        assert_eq!(validate_ssh_target("macmini").unwrap(), "macmini");
        assert_eq!(
            validate_ssh_target("creek@192.168.1.10").unwrap(),
            "creek@192.168.1.10"
        );
        assert_eq!(
            validate_ssh_target("user@host.example.com").unwrap(),
            "user@host.example.com"
        );
        assert_eq!(
            validate_ssh_target("  dev_1@10.0.0.8  ").unwrap(),
            "dev_1@10.0.0.8"
        );

        assert!(validate_ssh_target("").is_err());
        assert!(validate_ssh_target("   ").is_err());
        assert!(validate_ssh_target("-oProxyCommand=id").is_err());
        assert!(validate_ssh_target("-F/tmp/evil").is_err());
        assert!(validate_ssh_target("host name").is_err());
        assert!(validate_ssh_target("host\tname").is_err());
        assert!(validate_ssh_target("host\nname").is_err());
        assert!(validate_ssh_target("host\0name").is_err());
        assert!(validate_ssh_target(&"a".repeat(256)).is_err());
    }

    #[test]
    fn parse_ssh_config_aliases_filters_wildcards_and_deduplicates() {
        let sample = r#"
# Global defaults
Host *
    ServerAliveInterval 30

Host macmini mac-mini-2
    HostName 192.168.1.10
    User creek

host seoul !seoul-bad prod-* test-?
    HostName 203.0.113.5

Host=macmini
    Port 2222

Host -badflag "gpu-box" # inline comment
    HostName 10.0.0.9
"#;
        let aliases = parse_ssh_config_aliases_from_str(sample);
        assert_eq!(aliases, vec!["macmini", "mac-mini-2", "seoul", "gpu-box"]);
    }

    #[test]
    fn ssh_host_store_persists_atomically_with_0600_and_redacts_token() {
        let dir = std::env::temp_dir().join(format!("modelcat-ssh-store-{}", uuid::Uuid::new_v4()));
        let path = dir.join(SSH_HOSTS_FILE);
        let mgr = SshTunnelManager::new(path.clone());

        let saved = mgr
            .save_host(SshHostSaveInput {
                id: None,
                name: "Mac Mini".into(),
                ssh_target: "macmini".into(),
                ssh_port: Some(2222),
                remote_port: Some(19701),
                remote_token: Some("super-secret-remote-token".into()),
                clear_token: false,
            })
            .unwrap();
        assert_eq!(saved.hosts.len(), 1);
        assert_eq!(saved.hosts[0].id, saved.id);
        assert_eq!(saved.hosts[0].name, "Mac Mini");
        assert_eq!(saved.hosts[0].ssh_target, "macmini");
        assert_eq!(saved.hosts[0].ssh_port, Some(2222));
        assert_eq!(saved.hosts[0].remote_port, Some(19701));
        assert!(saved.hosts[0].has_saved_token);

        // Serialized view returned to frontend must never leak raw remote_token.
        let view_json = serde_json::to_string(&saved).unwrap();
        assert!(!view_json.contains("super-secret-remote-token"));

        // Debug representation of profile must redact token.
        let raw_profile = mgr.store().get(&saved.id).unwrap();
        let debug_str = format!("{raw_profile:?}");
        assert!(!debug_str.contains("super-secret-remote-token"));
        assert!(debug_str.contains("[REDACTED]"));

        // Unix permissions must be 0o600.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "ssh_hosts.json must be 0o600, got {mode:o}");
        }

        // Update without supplying token preserves saved token.
        let updated = mgr
            .save_host(SshHostSaveInput {
                id: Some(saved.id.clone()),
                name: "Studio Mac Mini".into(),
                ssh_target: "creek@192.168.1.10".into(),
                ssh_port: None,
                remote_port: None,
                remote_token: None,
                clear_token: false,
            })
            .unwrap();
        assert_eq!(updated.hosts.len(), 1);
        assert_eq!(updated.hosts[0].name, "Studio Mac Mini");
        assert_eq!(updated.hosts[0].ssh_target, "creek@192.168.1.10");
        assert!(updated.hosts[0].has_saved_token);
        assert_eq!(
            mgr.store().get(&saved.id).unwrap().remote_token.as_deref(),
            Some("super-secret-remote-token")
        );

        // Clearing token explicitly removes it.
        let cleared = mgr
            .save_host(SshHostSaveInput {
                id: Some(saved.id.clone()),
                name: "Studio Mac Mini".into(),
                ssh_target: "creek@192.168.1.10".into(),
                ssh_port: None,
                remote_port: None,
                remote_token: None,
                clear_token: true,
            })
            .unwrap();
        assert!(!cleared.hosts[0].has_saved_token);

        // Delete removes the host.
        let rt = tokio::runtime::Runtime::new().unwrap();
        let after_del = rt.block_on(mgr.delete_host(&saved.id)).unwrap();
        assert!(after_del.hosts.is_empty());

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn build_ssh_forward_args_enforces_security_options_and_separator() {
        let args = build_ssh_forward_args("macmini", None, 41234, 19701).unwrap();
        assert!(args.contains(&"-N".to_string()));
        assert!(args.contains(&"-T".to_string()));
        assert!(args.contains(&"BatchMode=yes".to_string()));
        assert!(args.contains(&"ExitOnForwardFailure=yes".to_string()));
        assert!(args.contains(&"127.0.0.1:41234:127.0.0.1:19701".to_string()));
        let sep_idx = args.iter().position(|a| a == "--").unwrap();
        assert_eq!(args[sep_idx + 1], "macmini");
        assert!(!args.contains(&"-p".to_string()));

        let args_with_port =
            build_ssh_forward_args("creek@192.168.1.10", Some(2222), 51000, 19700).unwrap();
        let p_idx = args_with_port.iter().position(|a| a == "-p").unwrap();
        assert_eq!(args_with_port[p_idx + 1], "2222");
        let sep_idx2 = args_with_port.iter().position(|a| a == "--").unwrap();
        assert_eq!(args_with_port[sep_idx2 + 1], "creek@192.168.1.10");

        // Reject leading dash target & zero ports.
        assert!(build_ssh_forward_args("-oProxyCommand=id", None, 41234, 19701).is_err());
        assert!(build_ssh_forward_args("macmini", Some(0), 41234, 19701).is_err());
        assert!(build_ssh_forward_args("macmini", None, 0, 19701).is_err());
        assert!(build_ssh_forward_args("macmini", None, 41234, 0).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn remote_probe_command_discovers_port_and_token_under_sh() {
        use std::io::Write;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let expected_token = "probe-secret-token-xyz";
        let server = std::thread::spawn(move || {
            for _ in 0..4 {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let mut req = [0u8; 2048];
                let n = stream.read(&mut req).unwrap_or(0);
                let text = String::from_utf8_lossy(&req[..n]);
                let first_line = text.lines().next().unwrap_or("");
                let (status, body) = if first_line.contains("GET /healthz ") {
                    ("200 OK", r#"{"ok":true,"name":"channel-node"}"#)
                } else if first_line.contains("GET /api/status ") {
                    let authed = text
                        .lines()
                        .any(|line| line.eq_ignore_ascii_case(&format!("authorization: Bearer {expected_token}")));
                    if authed {
                        ("200 OK", r#"{"ok":true}"#)
                    } else {
                        ("401 Unauthorized", r#"{"error":"unauthorized"}"#)
                    }
                } else {
                    ("404 Not Found", r#"{"error":"not_found"}"#)
                };
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
                if first_line.contains("GET /api/status ")
                    && text
                        .lines()
                        .any(|line| line.eq_ignore_ascii_case(&format!("authorization: Bearer {expected_token}")))
                {
                    break;
                }
            }
        });

        let base = std::env::temp_dir().join(format!("modelcat-probe-{}", uuid::Uuid::new_v4()));
        let stale_dir = base.join("stale");
        let active_dir = base.join("active");
        std::fs::create_dir_all(&stale_dir).unwrap();
        std::fs::create_dir_all(&active_dir).unwrap();
        // Put a stale token in CHANNEL_NODE_DATA (checked first) and the valid token in MODELCAT_DATA
        // whose control.port matches the live port.
        std::fs::write(stale_dir.join("control.port"), "19999\n").unwrap();
        std::fs::write(stale_dir.join("control.token"), "stale-old-token-401\n").unwrap();
        std::fs::write(active_dir.join("control.port"), format!("{port}\n")).unwrap();
        std::fs::write(active_dir.join("control.token"), format!("{expected_token}\n")).unwrap();

        let cmd_str = build_remote_probe_command(Some(port), true);
        let output = Command::new("/bin/sh")
            .arg("-c")
            .arg(&cmd_str)
            .env("HOME", &base)
            .env("CHANNEL_NODE_DATA", &stale_dir)
            .env("MODELCAT_DATA", &active_dir)
            .output()
            .unwrap();
        let _ = server.join();
        let _ = std::fs::remove_dir_all(&base);

        assert!(
            output.status.success(),
            "probe script failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            stdout.contains(&format!("MODELCAT_PORT={port}")),
            "expected port {port} in stdout: {stdout}"
        );
        assert!(
            stdout.contains(&format!("MODELCAT_TOKEN={expected_token}")),
            "expected verified active token (skipping stale token) in stdout: {stdout}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn child_kill_guard_kills_and_reaps_on_drop_and_disarms_on_take() {
        let child = Command::new("/bin/sleep")
            .arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn sleep");
        let pid = child.id() as libc::pid_t;
        {
            let _guard = ChildKillGuard::new(child);
            assert_eq!(unsafe { libc::kill(pid, 0) }, 0, "child should be alive before drop");
        }
        // After Drop, child must be killed and reaped (ESRCH).
        assert_ne!(
            unsafe { libc::kill(pid, 0) },
            0,
            "ChildKillGuard must kill and reap child on drop"
        );

        // Disarming via take() must NOT kill the child when the guard drops.
        let child2 = Command::new("/bin/sleep")
            .arg("30")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn sleep 2");
        let pid2 = child2.id() as libc::pid_t;
        let mut taken = {
            let mut guard = ChildKillGuard::new(child2);
            guard.take().expect("taken child")
        };
        assert_eq!(
            unsafe { libc::kill(pid2, 0) },
            0,
            "disarmed guard must leave taken child alive"
        );
        let _ = taken.kill();
        let _ = taken.wait();
    }

    #[test]
    fn deterministic_local_port_is_stable_and_in_range() {
        let samples = [
            "mac-mini-studio",
            "00000000-0000-0000-0000-000000000001",
            "a9c4b218-6d3e-4f10-81c9-2b9f3a11e704",
            "gpu-box",
            "",
        ];
        for id in samples {
            let p1 = deterministic_local_port(id);
            let p2 = deterministic_local_port(id);
            assert_eq!(p1, p2, "port must be deterministic for profile {id:?}");
            assert!(
                (29100..=29999).contains(&p1),
                "port {p1} out of expected 29100..=29999 range for {id:?}"
            );
        }
        assert_ne!(
            deterministic_local_port("host-alpha"),
            deterministic_local_port("host-beta")
        );
    }

    #[test]
    fn allocate_local_tunnel_port_prefers_deterministic_and_falls_back_when_occupied() {
        let profile_id = "test-profile-stable-port-check";
        let preferred = deterministic_local_port(profile_id);
        // Occupy the preferred port to test fallback cleanly even if something else is on it.
        if let Ok(blocker) = TcpListener::bind(("127.0.0.1", preferred)) {
            let fallback = allocate_local_tunnel_port(profile_id).unwrap();
            assert_ne!(fallback, preferred);
            assert!(fallback > 0);
            drop(blocker);

            let reclaimed = allocate_local_tunnel_port(profile_id).unwrap();
            assert_eq!(reclaimed, preferred);
        } else {
            let fallback = allocate_local_tunnel_port(profile_id).unwrap();
            assert!(fallback > 0);
        }
    }
}
