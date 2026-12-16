mod commands;
mod driver;
mod paths;

#[cfg(test)]
mod tests;

pub use commands::*;
pub use paths::*;

use anyhow::{Context, Result};
use driver::Driver;
use std::{
    path::Path,
    sync::{atomic::AtomicBool, Arc, Mutex},
};

pub(super) const CONFIG: &str = include_str!("../../vm.yaml");
pub(super) const CONFIG_OVERRIDE: &str = include_str!("../../vm-override.yaml");
pub(super) const START_NODE: &str = include_str!("../../vm-start-node.sh");
pub(super) const TOOL: &str = include_str!("../../vm-tool.sh");
pub(super) const PREPARE_TOOL: &str = include_str!("../../../../scripts/prepare-vm-tools.sh");
pub(super) const PLATFORM_GATEWAY: &str = "https://token.opendot.pro";
pub(super) const WORKSPACE_MARKER: &str = "modelcat-vm.marker";
pub(super) const PLATFORM_VERIFIED: &str = "platform-verified";
pub(super) const WORKSPACE_DIRECTORY: &str = "workspace-directory.json";
pub(super) const DATA_DIRECTORY: &str = "ModelCatVMData";
pub(super) const KEEP_WORKSPACE_RUNNING: &str = "keep-workspace-running";
pub(super) const RESOURCE_FILE: &str = "vm-resources.json";

#[derive(Clone, Copy, serde::Serialize, serde::Deserialize)]
pub struct VmResources {
    pub(super) cpus: u32,
    pub(super) memory_gib: u32,
    pub(super) disk_gib: u32,
}

pub(super) fn saved_resources(root: &Path) -> Result<Option<VmResources>> {
    match std::fs::read(root.join(RESOURCE_FILE)) {
        Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

#[derive(Default)]
pub struct VmState {
    lifecycle: Arc<tokio::sync::Mutex<()>>,
    exit_requested: AtomicBool,
    workspace: Mutex<Option<Workspace>>,
}

struct Workspace {
    driver: Driver,
    _lock: std::fs::File,
    management_url: Option<tauri::Url>,
}

#[derive(Default, serde::Serialize)]
pub(super) struct RuntimeHealth {
    pub(super) vm_running: Option<bool>,
    pub(super) docker_ready: Option<bool>,
    pub(super) agent_running: Option<bool>,
    pub(super) node_running: Option<bool>,
    pub(super) issue: Option<&'static str>,
}

impl VmState {
    pub(crate) fn active_management_endpoint(&self) -> Option<(String, String)> {
        let guard = self.workspace.lock().ok()?;
        let url = guard.as_ref()?.management_url.as_ref()?;
        let token = management_token(url).ok()?.to_owned();
        let origin = url.origin().ascii_serialization();
        Some((origin, token))
    }

    pub(crate) fn authorization_profile_id(&self) -> Result<String> {
        use sha2::{Digest, Sha256};
        let workspace = self.workspace.lock().unwrap();
        let root = &workspace.as_ref().context("请先开启工作区")?.driver.root;
        Ok(format!(
            "{:x}",
            Sha256::digest(root.as_os_str().as_encoded_bytes())
        ))
    }

    pub(super) fn stop_on_exit(&self, on_stopping: impl FnOnce()) -> Result<()> {
        if self.workspace.lock().unwrap().is_none() {
            return Ok(());
        }
        let enabled = commands::read_stop_on_exit().unwrap_or_else(|error| {
            eprintln!("无法读取关闭偏好，按默认设置停止工作区：{error:#}");
            true
        });
        if enabled {
            on_stopping();
            self.stop(false)?;
        }
        Ok(())
    }

    pub(super) fn stop(&self, include_saved_workspace: bool) -> Result<()> {
        let mut workspace = self.workspace.lock().unwrap();
        if workspace.is_none() && !include_saved_workspace {
            return Ok(());
        }
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        if let Some(workspace) = workspace.as_ref() {
            runtime.block_on(workspace.driver.shutdown())?;
        } else if include_saved_workspace {
            let root = workspace_root(None)?;
            if root.join(WORKSPACE_MARKER).is_file() {
                runtime.block_on(commands::stop_saved_workspace(root))?;
            }
        }
        *workspace = None;
        Ok(())
    }
}
