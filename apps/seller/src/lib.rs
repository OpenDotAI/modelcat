pub mod accounts;
pub mod agy_launcher;
pub mod cat_relay;
mod claude_api;
#[cfg(feature = "oauth-preview")]
mod claude_oauth_preview;
pub mod config;
pub mod connection_pool;
mod connections;
pub mod control;
pub mod desktop_install;
pub mod discovery;
pub mod gateway;
pub mod gemini_wire;
pub mod kiro;
pub mod local_host;
pub mod model_capabilities;
pub mod net_policy;
pub mod onboarding;
mod offers;
pub mod ollama;
pub mod pricing;
pub mod runner;
pub mod singbox_engine;
pub mod state;
pub mod traffic;
mod token_usage;
pub mod warmup;

#[cfg(test)]
mod tests;

// Reuse the upstream implementations directly. Their source and license are pinned
// under vendor/asale; no Asale market login, wallet or auto-updater is started.
#[path = "../../../vendor/asale/daemon/src/cli_scan.rs"]
pub mod cli_scan;
#[path = "../../../vendor/asale/daemon/src/keychain.rs"]
pub mod keychain;
#[path = "../../../vendor/asale/daemon/src/oauth.rs"]
pub mod oauth;

pub mod tool_config {
    pub const TOOLS: &[&str] = &["claude", "codex"];
}

#[cfg(test)]
pub mod codex_catalog {
    pub static HOME_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
}
#[cfg(test)]
pub mod testenv {
    pub fn with_temp_data_dir<T>(prefix: &str, f: impl FnOnce() -> T) -> T {
        let _lock = crate::codex_catalog::HOME_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let path = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
        let original = std::env::var_os("CHANNEL_NODE_DATA");
        std::env::set_var("CHANNEL_NODE_DATA", &path);
        let result = f();
        if let Some(value) = original {
            std::env::set_var("CHANNEL_NODE_DATA", value);
        } else {
            std::env::remove_var("CHANNEL_NODE_DATA");
        }
        let _ = std::fs::remove_dir_all(path);
        result
    }
}
