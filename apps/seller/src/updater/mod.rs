use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering as AtomicOrdering},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

mod apply;
mod archive;
mod network;
mod verify;

#[cfg(test)]
mod tests_core;
#[cfg(test)]
mod tests_security;

pub use apply::{
    apply_update, apply_update_with_options, check_for_update_report,
    check_for_update_with_options, schedule_macos_app_relaunch,
};
pub use archive::{
    acquire_cross_process_lock, atomic_swap_with_rollback, check_install_writability,
    detect_install_target, detect_install_target_from_exe, safe_extract_targz,
    safe_extract_targz_from_reader, validate_macos_app_bundle, CrossProcessUpdateLock,
};
pub use network::{
    fetch_manifest, parse_scutil_proxy_output, resolve_update_proxy, UpdateProxyDecision,
};
pub use verify::{
    canonical_signing_message, compare_versions, sanitize_terminal_text, validate_update_url,
    verify_artifact_signature,
};

/// Embedded Ed25519 verifying key (32-byte raw public key, standard base64).
///
/// SECURITY INVARIANT: Production builds ALWAYS verify update manifests and archives
/// against this compiled-in public key. No environment variable may ever override it.
pub const DEFAULT_UPDATE_PUBLIC_KEY_B64: &str = "AvJGjfwhEtnpv86L5FntKZjDpzv4Tn/dh3YtMvFQtQk=";

/// Default GitHub Releases manifest URL for the latest signed ModelCat release.
pub const DEFAULT_UPDATE_MANIFEST_URL: &str =
    "https://github.com/OpenDotAI/modelcat/releases/latest/download/latest.json";

/// Maximum accepted manifest payload size (256 KiB).
pub const MAX_MANIFEST_BYTES: usize = 256 * 1024;

/// Maximum accepted update archive download size (128 MiB).
pub const MAX_ARCHIVE_BYTES: u64 = 128 * 1024 * 1024;

/// Maximum total uncompressed bytes allowed during tar.gz extraction (256 MiB).
pub const MAX_EXTRACTED_BYTES: u64 = 256 * 1024 * 1024;

/// Maximum total decompressed gzip stream bytes allowed before aborting (256 MiB).
/// Guards against PAX header / zero-block decompression bombs that bypass per-file limits.
pub const MAX_DECOMPRESSED_STREAM_BYTES: u64 = 256 * 1024 * 1024;

/// Maximum total entries allowed inside a single update tar.gz archive.
pub const MAX_EXTRACTED_ENTRIES: usize = 4096;

/// Maximum HTTP redirect hops followed when downloading manifest or archive.
pub(super) const MAX_REDIRECTS: usize = 5;

/// In-memory check cache TTL (10 minutes).
pub const UPDATE_CHECK_CACHE_TTL: Duration = Duration::from_secs(600);

pub(super) const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const MANIFEST_TIMEOUT: Duration = Duration::from_secs(20);
pub(super) const ARCHIVE_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateManifest {
    pub version: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub pub_date: String,
    pub platforms: BTreeMap<String, PlatformAsset>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlatformAsset {
    pub url: String,
    pub sha256: String,
    pub signature: String,
    pub kind: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InstallTarget {
    MacApp { app_path: PathBuf, exe_path: PathBuf },
    UnixBinary { exe_path: PathBuf },
}

impl InstallTarget {
    pub fn expected_kind(&self) -> &'static str {
        match self {
            Self::MacApp { .. } => "macos-app",
            Self::UnixBinary { .. } => "unix-binary",
        }
    }

    pub fn parent_dir(&self) -> Option<&Path> {
        match self {
            Self::MacApp { app_path, .. } => app_path.parent(),
            Self::UnixBinary { exe_path } => exe_path.parent(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RestartTarget {
    MacApp(PathBuf),
    Binary(PathBuf),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct UpdateCheckReport {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub platform_supported: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_sha256: Option<String>,
    pub target: String,
    pub install_kind: String,
    pub can_apply: bool,
    pub cannot_apply_reason: Option<String>,
    pub notes: String,
    pub pub_date: String,
    pub checked_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Optional parameters when checking for updates.
#[derive(Clone, Debug, Default)]
pub struct CheckOptions {
    /// ModelCat's configured `config.upstream_proxy` (`"auto"`, `"off"`, or explicit proxy URL).
    pub upstream_proxy: Option<String>,
}

/// Optional pinning & verification parameters when applying an update.
#[derive(Clone, Debug)]
pub struct ApplyOptions {
    /// If set, abort if the fetched manifest version no longer matches what the user confirmed.
    pub expected_version: Option<String>,
    /// If set, abort if the fetched asset SHA-256 no longer matches what the user confirmed.
    pub expected_sha256: Option<String>,
    /// On macOS, verify staged `ModelCat.app` via `/usr/bin/codesign --verify --deep --strict`.
    /// Always `true` in production; may be set `false` only for synthetic mock-bundle tests.
    pub verify_codesign: bool,
    /// ModelCat's configured `config.upstream_proxy` (`"auto"`, `"off"`, or explicit proxy URL).
    pub upstream_proxy: Option<String>,
}

impl Default for ApplyOptions {
    fn default() -> Self {
        Self {
            expected_version: None,
            expected_sha256: None,
            verify_codesign: true,
            upstream_proxy: None,
        }
    }
}

/// Typed error returned when another process or task already holds the update apply lock.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UpdateInProgressError;

impl std::fmt::Display for UpdateInProgressError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("正在下载并安装更新，请稍候")
    }
}

impl std::error::Error for UpdateInProgressError {}

pub fn is_update_in_progress_error(err: &anyhow::Error) -> bool {
    err.downcast_ref::<UpdateInProgressError>().is_some()
}

#[derive(Clone, Debug)]
pub struct ApplyOutcome {
    pub previous_version: String,
    pub updated_to: String,
    pub restart_target: RestartTarget,
}

struct CachedCheck {
    fetched_at: Instant,
    upstream_proxy: Option<String>,
    report: UpdateCheckReport,
}

/// Shared runtime state for update checks (10-minute cache) and single-flight apply locking.
#[derive(Default)]
pub struct UpdaterState {
    cache: Mutex<Option<CachedCheck>>,
    apply_in_flight: AtomicBool,
}

pub struct ApplyLockGuard<'a> {
    flag: &'a AtomicBool,
    keep_locked: bool,
}

impl<'a> ApplyLockGuard<'a> {
    /// Keep the lock set when the process is about to shut down and restart.
    pub fn keep_locked_for_restart(&mut self) {
        self.keep_locked = true;
    }
}

impl Drop for ApplyLockGuard<'_> {
    fn drop(&mut self) {
        if !self.keep_locked {
            self.flag.store(false, AtomicOrdering::SeqCst);
        }
    }
}

impl UpdaterState {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn try_begin_apply(&self) -> Option<ApplyLockGuard<'_>> {
        if self
            .apply_in_flight
            .compare_exchange(false, true, AtomicOrdering::SeqCst, AtomicOrdering::SeqCst)
            .is_ok()
        {
            Some(ApplyLockGuard {
                flag: &self.apply_in_flight,
                keep_locked: false,
            })
        } else {
            None
        }
    }

    pub async fn check(&self, force: bool, options: CheckOptions) -> UpdateCheckReport {
        if !force {
            let guard = self.cache.lock().await;
            if let Some(cached) = guard.as_ref() {
                if cached.fetched_at.elapsed() < UPDATE_CHECK_CACHE_TTL
                    && cached.upstream_proxy == options.upstream_proxy
                {
                    return cached.report.clone();
                }
            }
        }
        let report = check_for_update_report(None, &options).await;
        if report.error.is_none() {
            *self.cache.lock().await = Some(CachedCheck {
                fetched_at: Instant::now(),
                upstream_proxy: options.upstream_proxy,
                report: report.clone(),
            });
        }
        report
    }

    pub async fn invalidate_cache(&self) {
        *self.cache.lock().await = None;
    }
}

/// Current compiled-in ModelCat version (`MODELCAT_VERSION` if set at build time, else `CARGO_PKG_VERSION`).
pub fn current_version() -> &'static str {
    option_env!("MODELCAT_VERSION")
        .filter(|v| !v.trim().is_empty())
        .unwrap_or(env!("CARGO_PKG_VERSION"))
}

/// Current compile-time release target triple.
pub fn current_target() -> &'static str {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "aarch64-apple-darwin"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "x86_64-apple-darwin"
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
    {
        "x86_64-unknown-linux-gnu"
    }
    #[cfg(all(target_os = "linux", target_arch = "aarch64", target_env = "gnu"))]
    {
        "aarch64-unknown-linux-gnu"
    }
    #[cfg(not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "x86_64", target_env = "gnu"),
        all(target_os = "linux", target_arch = "aarch64", target_env = "gnu")
    )))]
    {
        "unknown"
    }
}

/// Resolve the production manifest URL (`override_url` -> `MODELCAT_UPDATE_URL` -> default GitHub Releases URL).
/// Note: The returned URL is STILL validated against `validate_update_url(..., false)`.
pub fn resolve_manifest_url(override_url: Option<&str>) -> String {
    if let Some(url) = override_url.map(str::trim).filter(|s| !s.is_empty()) {
        return url.to_owned();
    }
    if let Ok(env_url) = std::env::var("MODELCAT_UPDATE_URL") {
        let trimmed = env_url.trim();
        if !trimmed.is_empty() {
            return trimmed.to_owned();
        }
    }
    DEFAULT_UPDATE_MANIFEST_URL.to_owned()
}
