use super::{
    normalize_optional_token, ssh_binary, validate_optional_connect_timeout,
    validate_optional_port, validate_ssh_target, RemoteModelcatProbe,
    DEFAULT_CONNECT_TIMEOUT_SECS,
};
use anyhow::{anyhow, bail, ensure, Context, Result};
use std::{process::Stdio, sync::OnceLock, time::Duration};

const PROBE_HEADROOM_SECS: u64 = 4;

static SSH_SUPPORTS_FORK_AFTER_AUTH: OnceLock<bool> = OnceLock::new();

pub(super) fn ssh_supports_fork_after_auth() -> bool {
    *SSH_SUPPORTS_FORK_AFTER_AUTH.get_or_init(|| {
        std::process::Command::new(ssh_binary())
            .args([
                "-F",
                "/dev/null",
                "-G",
                "-o",
                "ForkAfterAuthentication=no",
                "localhost",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    })
}

pub fn build_ssh_probe_args(
    ssh_target: &str,
    ssh_port: Option<u16>,
    remote_cmd: &str,
) -> Result<Vec<String>> {
    build_ssh_probe_args_with_timeout(
        ssh_target,
        ssh_port,
        DEFAULT_CONNECT_TIMEOUT_SECS,
        remote_cmd,
    )
}

pub fn build_ssh_probe_args_with_timeout(
    ssh_target: &str,
    ssh_port: Option<u16>,
    connect_timeout_secs: u16,
    remote_cmd: &str,
) -> Result<Vec<String>> {
    build_ssh_probe_args_with_options(
        ssh_target,
        ssh_port,
        connect_timeout_secs,
        remote_cmd,
        ssh_supports_fork_after_auth(),
    )
}

pub(super) fn build_ssh_probe_args_with_options(
    ssh_target: &str,
    ssh_port: Option<u16>,
    connect_timeout_secs: u16,
    remote_cmd: &str,
    supports_fork_after_auth: bool,
) -> Result<Vec<String>> {
    let target = validate_ssh_target(ssh_target)?;
    let port = validate_optional_port(ssh_port, "SSH 端口")?;
    let timeout = validate_optional_connect_timeout(Some(connect_timeout_secs))?
        .unwrap_or(DEFAULT_CONNECT_TIMEOUT_SECS);
    let mut args = vec![
        "-o".into(),
        "BatchMode=yes".into(),
        "-o".into(),
        format!("ConnectTimeout={timeout}"),
        "-o".into(),
        "StrictHostKeyChecking=accept-new".into(),
        "-o".into(),
        "ControlMaster=no".into(),
        "-o".into(),
        "ControlPath=none".into(),
        "-o".into(),
        "ControlPersist=no".into(),
    ];
    if supports_fork_after_auth {
        args.push("-o".into());
        args.push("ForkAfterAuthentication=no".into());
    }
    args.extend([
        "-o".into(),
        "RemoteCommand=none".into(),
        "-o".into(),
        "RequestTTY=no".into(),
        "-T".into(),
    ]);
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
    build_ssh_forward_args_with_timeout(
        ssh_target,
        ssh_port,
        local_port,
        remote_port,
        DEFAULT_CONNECT_TIMEOUT_SECS,
    )
}

pub fn build_ssh_forward_args_with_timeout(
    ssh_target: &str,
    ssh_port: Option<u16>,
    local_port: u16,
    remote_port: u16,
    connect_timeout_secs: u16,
) -> Result<Vec<String>> {
    build_ssh_forward_args_with_options(
        ssh_target,
        ssh_port,
        local_port,
        remote_port,
        connect_timeout_secs,
        ssh_supports_fork_after_auth(),
    )
}

pub(super) fn build_ssh_forward_args_with_options(
    ssh_target: &str,
    ssh_port: Option<u16>,
    local_port: u16,
    remote_port: u16,
    connect_timeout_secs: u16,
    supports_fork_after_auth: bool,
) -> Result<Vec<String>> {
    let target = validate_ssh_target(ssh_target)?;
    let port = validate_optional_port(ssh_port, "SSH 端口")?;
    let timeout = validate_optional_connect_timeout(Some(connect_timeout_secs))?
        .unwrap_or(DEFAULT_CONNECT_TIMEOUT_SECS);
    ensure!(local_port > 0, "本地转发端口无效");
    ensure!(remote_port > 0, "远端转发端口无效");
    let mut args = vec![
        "-N".into(),
        "-T".into(),
        "-o".into(),
        "BatchMode=yes".into(),
        "-o".into(),
        "Compression=yes".into(),
        "-o".into(),
        format!("ConnectTimeout={timeout}"),
        "-o".into(),
        "ExitOnForwardFailure=yes".into(),
        "-o".into(),
        "ServerAliveInterval=15".into(),
        "-o".into(),
        "ServerAliveCountMax=3".into(),
        "-o".into(),
        "StrictHostKeyChecking=accept-new".into(),
        "-o".into(),
        "ControlMaster=no".into(),
        "-o".into(),
        "ControlPath=none".into(),
        "-o".into(),
        "ControlPersist=no".into(),
        "-o".into(),
        "ClearAllForwardings=no".into(),
    ];
    if supports_fork_after_auth {
        args.push("-o".into());
        args.push("ForkAfterAuthentication=no".into());
    }
    args.extend([
        "-o".into(),
        "RemoteCommand=none".into(),
        "-o".into(),
        "RequestTTY=no".into(),
        "-L".into(),
        format!("127.0.0.1:{local_port}:127.0.0.1:{remote_port}"),
    ]);
    if let Some(p) = port {
        args.push("-p".into());
        args.push(p.to_string());
    }
    args.push("--".into());
    args.push(target);
    Ok(args)
}

pub(super) fn build_remote_probe_command(remote_port_hint: Option<u16>, need_token: bool) -> String {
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

pub(super) fn format_ssh_stderr_error(
    ssh_target: &str,
    stderr: &str,
    exit_code: Option<i32>,
) -> String {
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
        Some(0) => {
            "SSH 隧道进程意外提前退出（退出码 0），请检查远端 sshd 是否开启 AllowTcpForwarding 或本机 ~/.ssh/config 转发配置".into()
        }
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
    probe_remote_modelcat_with_timeout(ssh_target, ssh_port, remote_port_hint, manual_token, None)
        .await
}

pub async fn probe_remote_modelcat_with_timeout(
    ssh_target: &str,
    ssh_port: Option<u16>,
    remote_port_hint: Option<u16>,
    manual_token: Option<&str>,
    connect_timeout_secs: Option<u16>,
) -> Result<RemoteModelcatProbe> {
    let target = validate_ssh_target(ssh_target)?;
    let port_override = validate_optional_port(ssh_port, "SSH 端口")?;
    let hint = validate_optional_port(remote_port_hint, "远端 ModelCat 端口")?;
    let effective_timeout = validate_optional_connect_timeout(connect_timeout_secs)?
        .unwrap_or(DEFAULT_CONNECT_TIMEOUT_SECS);
    let manual = normalize_optional_token(manual_token)?;
    let remote_cmd = build_remote_probe_command(hint, manual.is_none());
    let args = build_ssh_probe_args_with_timeout(&target, port_override, effective_timeout, &remote_cmd)?;

    let mut cmd = tokio::process::Command::new(ssh_binary());
    cmd.args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let probe_timeout = Duration::from_secs(u64::from(effective_timeout) + PROBE_HEADROOM_SECS);
    let output = tokio::time::timeout(probe_timeout, cmd.output())
        .await
        .map_err(|_| anyhow!("SSH 探测 {target} 超时（{} 秒），请检查网络或适当调大连接超时", effective_timeout))?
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
