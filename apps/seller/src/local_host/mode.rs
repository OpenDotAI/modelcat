use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
};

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

pub(super) fn has_limactl_in_runtime(runtime_dir: &Path) -> bool {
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

pub(super) fn is_loopback_host(host: &str) -> bool {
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

pub(super) fn has_remote_token() -> bool {
    get_remote_vps_token().ok().flatten().is_some()
}

pub(super) fn read_local_control_token() -> Option<String> {
    let path = PathBuf::from(crate::state::data_dir()).join("control.token");
    std::fs::read_to_string(path)
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
}

pub(super) fn origin_for_mode(mode: &TargetMode) -> Option<String> {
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
