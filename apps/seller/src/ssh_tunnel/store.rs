use super::{
    normalize_optional_token, validate_host_name, validate_optional_connect_timeout,
    validate_optional_port, validate_ssh_target, SshHostProfile, SshHostSaveInput,
};
use anyhow::{bail, Context, Result};
use chrono::Utc;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct SshHostStore {
    path: PathBuf,
}

pub fn validate_host_id(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        bail!("主机标识长度必须为 1 到 64 个字符");
    }
    if trimmed.eq_ignore_ascii_case("local") {
        bail!("主机标识不能为保留名称 local");
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        bail!("主机标识仅支持字母、数字、下划线和连字符");
    }
    Ok(trimmed.to_owned())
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
            .map(|mut item| {
                if validate_optional_connect_timeout(item.connect_timeout_secs).is_err() {
                    item.connect_timeout_secs = None;
                }
                item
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
        let connect_timeout_secs = validate_optional_connect_timeout(input.connect_timeout_secs)?;
        let incoming_token = normalize_optional_token(input.remote_token.as_deref())?;

        let mut hosts = self.load();
        let target_id = match input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(raw_id) => Some(validate_host_id(raw_id)?),
            None => None,
        };

        let saved_id = if let Some(id) = target_id {
            if let Some(existing) = hosts.iter_mut().find(|h| h.id == id) {
                existing.name = name;
                existing.ssh_target = ssh_target;
                existing.ssh_port = ssh_port;
                existing.remote_port = remote_port;
                existing.connect_timeout_secs = connect_timeout_secs;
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
                    connect_timeout_secs,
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
                connect_timeout_secs,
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
