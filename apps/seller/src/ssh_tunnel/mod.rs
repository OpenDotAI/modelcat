mod manager;
mod probe;
mod store;
mod types;

#[cfg(test)]
mod tests;

pub use manager::SshTunnelManager;
pub use probe::{
    build_ssh_forward_args, build_ssh_forward_args_with_timeout, build_ssh_probe_args,
    build_ssh_probe_args_with_timeout, probe_remote_modelcat, probe_remote_modelcat_with_timeout,
};
pub use store::SshHostStore;
pub use types::{
    RemoteModelcatProbe, SshConnectResult, SshHostProfile, SshHostSaveInput, SshHostSaveResponse,
    SshHostView, SshHostsListResponse, SshTunnelStatus,
};

use anyhow::{ensure, Context, Result};
use std::{collections::HashSet, net::TcpListener};

pub const SSH_HOSTS_FILE: &str = "ssh_hosts.json";
pub const DEFAULT_CONNECT_TIMEOUT_SECS: u16 = 15;
pub const MIN_CONNECT_TIMEOUT_SECS: u16 = 5;
pub const MAX_CONNECT_TIMEOUT_SECS: u16 = 120;
const MAX_SSH_ALIASES: usize = 20;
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

pub(super) fn allocate_local_tunnel_port(profile_id: &str) -> Result<u16> {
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

pub(super) fn validate_optional_port(port: Option<u16>, label: &str) -> Result<Option<u16>> {
    if let Some(p) = port {
        ensure!(p > 0, "{label}必须在 1 到 65535 之间");
        Ok(Some(p))
    } else {
        Ok(None)
    }
}

pub fn validate_optional_connect_timeout(secs: Option<u16>) -> Result<Option<u16>> {
    if let Some(s) = secs {
        ensure!(
            (MIN_CONNECT_TIMEOUT_SECS..=MAX_CONNECT_TIMEOUT_SECS).contains(&s),
            "连接超时必须为 5 到 120 秒之间的整数"
        );
        Ok(Some(s))
    } else {
        Ok(None)
    }
}

pub(super) fn normalize_optional_token(raw: Option<&str>) -> Result<Option<String>> {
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
