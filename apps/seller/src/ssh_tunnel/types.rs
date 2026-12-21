use serde::{Deserialize, Serialize};
use std::fmt;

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
    pub connect_timeout_secs: Option<u16>,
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
            .field("connect_timeout_secs", &self.connect_timeout_secs)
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connect_timeout_secs: Option<u16>,
    pub has_saved_token: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_connected_at: Option<String>,
    pub connected: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_origin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshHostsListResponse {
    pub hosts: Vec<SshHostView>,
    pub active_host_id: Option<String>,
    pub active_origin: Option<String>,
    pub connected: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web_assets_etag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub connected_host_ids: Vec<String>,
    #[serde(default)]
    pub tunnels: Vec<SshTunnelStatus>,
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
    pub connect_timeout_secs: Option<u16>,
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
            .field("connect_timeout_secs", &self.connect_timeout_secs)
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
    pub web_assets_etag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub connected_host_ids: Vec<String>,
    #[serde(default)]
    pub tunnels: Vec<SshTunnelStatus>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web_assets_etag: Option<String>,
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
            .field("web_assets_etag", &self.web_assets_etag)
            .finish()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshTunnelStatus {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_id: Option<String>,
    pub active_host_id: Option<String>,
    pub connected: bool,
    pub origin: Option<String>,
    pub local_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web_assets_etag: Option<String>,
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
