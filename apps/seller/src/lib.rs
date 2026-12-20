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
pub mod embedded_terminal;
pub mod gateway;
pub mod gemini_wire;
pub mod kiro;
pub mod local_host;
pub mod model_capabilities;
pub mod native_terminal;
pub mod net_policy;
pub mod onboarding;
mod offers;
pub mod ollama;
pub mod pricing;
pub mod runner;
pub mod singbox_engine;
pub mod ssh_tunnel;
pub mod state;
pub mod term_cli;
pub mod traffic;
mod token_usage;
pub mod updater;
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
    struct EnvRestore {
        key: &'static str,
        prev: Option<std::ffi::OsString>,
    }

    impl Drop for EnvRestore {
        fn drop(&mut self) {
            if let Some(value) = &self.prev {
                std::env::set_var(self.key, value);
            } else {
                std::env::remove_var(self.key);
            }
        }
    }

    pub fn with_temp_data_dir<T>(prefix: &str, f: impl FnOnce() -> T) -> T {
        let _lock = crate::codex_catalog::HOME_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let path = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
        let _data_restore = EnvRestore {
            key: "CHANNEL_NODE_DATA",
            prev: std::env::var_os("CHANNEL_NODE_DATA"),
        };
        let _oauth_restore = EnvRestore {
            key: "MODELCAT_ALLOW_OAUTH_MARKET",
            prev: std::env::var_os("MODELCAT_ALLOW_OAUTH_MARKET"),
        };
        std::env::set_var("CHANNEL_NODE_DATA", &path);
        std::env::remove_var("MODELCAT_ALLOW_OAUTH_MARKET");
        let result = f();
        let _ = std::fs::remove_dir_all(path);
        result
    }

    /// Temporarily set `MODELCAT_ALLOW_OAUTH_MARKET` inside a `with_temp_data_dir` test closure.
    pub fn with_oauth_market_env<T>(val: Option<&str>, f: impl FnOnce() -> T) -> T {
        let _restore = EnvRestore {
            key: "MODELCAT_ALLOW_OAUTH_MARKET",
            prev: std::env::var_os("MODELCAT_ALLOW_OAUTH_MARKET"),
        };
        match val {
            Some(v) => std::env::set_var("MODELCAT_ALLOW_OAUTH_MARKET", v),
            None => std::env::remove_var("MODELCAT_ALLOW_OAUTH_MARKET"),
        }
        f()
    }
}
