use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::str::FromStr;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};

mod plan;
mod terminal;

#[cfg(test)]
mod tests_detection;
#[cfg(test)]
mod tests_launch;
#[cfg(test)]
mod tests_terminal_exec;

pub use plan::{
    apply_auto_route_scope_url, apply_cross_pool_auto_scope, build_claude_launch_plan,
    build_claude_launch_plan_with_auto, build_codex_launch_plan, build_codex_launch_plan_with_auto,
    build_launch_plan, build_launch_plan_with_auto, format_agy_cli_model_arg,
    is_agy_builtin_gemini_model, is_pinned_claude_model, split_launcher_route_scope,
    AGY_CUSTOM_MODEL_URI_PREFIX,
};
pub(crate) use plan::{
    build_claude_launch_plan_with_options, build_codex_launch_plan_with_options,
    build_launch_plan_with_options,
};
pub use terminal::{launch_in_terminal, write_ephemeral_script};

use terminal::{default_app_dirs, default_bin_dirs, find_app_bundle, find_cli_binary};

/// Supported macOS terminal emulators ordered by auto-detection preference.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TerminalApp {
    Cmux,
    Ghostty,
    #[serde(rename = "iterm2", alias = "i-term2", alias = "iterm")]
    ITerm2,
    Warp,
    #[serde(rename = "wezterm", alias = "wez-term")]
    WezTerm,
    Kitty,
    #[serde(rename = "herdr", alias = "herdr-app")]
    Herdr,
    Terminal,
}

impl TerminalApp {
    /// Priority order for terminal auto-detection and default selection.
    pub const ALL: [TerminalApp; 8] = [
        TerminalApp::Cmux,
        TerminalApp::Ghostty,
        TerminalApp::ITerm2,
        TerminalApp::Warp,
        TerminalApp::WezTerm,
        TerminalApp::Kitty,
        TerminalApp::Herdr,
        TerminalApp::Terminal,
    ];

    /// Canonical identifier matching serde / HTTP API / CLI representations.
    pub const fn as_str(self) -> &'static str {
        match self {
            TerminalApp::Cmux => "cmux",
            TerminalApp::Ghostty => "ghostty",
            TerminalApp::ITerm2 => "iterm2",
            TerminalApp::Warp => "warp",
            TerminalApp::WezTerm => "wezterm",
            TerminalApp::Kitty => "kitty",
            TerminalApp::Herdr => "herdr",
            TerminalApp::Terminal => "terminal",
        }
    }

    /// Human-readable display name for UI pickers and diagnostics.
    pub const fn display_name(self) -> &'static str {
        match self {
            TerminalApp::Cmux => "cmux",
            TerminalApp::Ghostty => "Ghostty",
            TerminalApp::ITerm2 => "iTerm2",
            TerminalApp::Warp => "Warp",
            TerminalApp::WezTerm => "WezTerm",
            TerminalApp::Kitty => "Kitty",
            TerminalApp::Herdr => "Herdr",
            TerminalApp::Terminal => "Terminal.app",
        }
    }

    pub(super) const fn app_bundle_names(self) -> &'static [&'static str] {
        match self {
            TerminalApp::Cmux => &["cmux.app", "Cmux.app"],
            TerminalApp::Ghostty => &["Ghostty.app", "ghostty.app"],
            TerminalApp::ITerm2 => &["iTerm.app", "iTerm2.app"],
            TerminalApp::Warp => &["Warp.app", "warp.app"],
            TerminalApp::WezTerm => &["WezTerm.app", "wezterm.app"],
            TerminalApp::Kitty => &["kitty.app", "Kitty.app"],
            TerminalApp::Herdr => &["Herdr.app", "herdr.app"],
            TerminalApp::Terminal => &["Terminal.app"],
        }
    }

    const fn cli_binary_names(self) -> &'static [&'static str] {
        match self {
            TerminalApp::Cmux => &["cmux"],
            TerminalApp::Ghostty => &["ghostty"],
            TerminalApp::ITerm2 => &[],
            TerminalApp::Warp => &[],
            TerminalApp::WezTerm => &["wezterm"],
            TerminalApp::Kitty => &["kitty"],
            TerminalApp::Herdr => &["herdr-app"],
            TerminalApp::Terminal => &[],
        }
    }

    /// App-bundle-internal binary directories owned exclusively by this terminal.
    /// Scoped per terminal so another app's bundled binary (e.g., `cmux.app`'s
    /// internal `ghostty` binary) never causes a false-positive detection.
    const fn bundle_bin_dirs(self) -> &'static [&'static str] {
        match self {
            TerminalApp::Cmux => &["/Applications/cmux.app/Contents/Resources/bin"],
            TerminalApp::Ghostty => &["/Applications/Ghostty.app/Contents/MacOS"],
            TerminalApp::ITerm2 => &[],
            TerminalApp::Warp => &[],
            TerminalApp::WezTerm => &["/Applications/WezTerm.app/Contents/MacOS"],
            TerminalApp::Kitty => &["/Applications/kitty.app/Contents/MacOS"],
            TerminalApp::Herdr => &[],
            TerminalApp::Terminal => &[],
        }
    }
}

impl fmt::Display for TerminalApp {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for TerminalApp {
    type Err = anyhow::Error;

    fn from_str(s: &str) -> Result<Self> {
        let normalized = s.trim().to_ascii_lowercase();
        match normalized.as_str() {
            "cmux" | "cmux.app" => Ok(TerminalApp::Cmux),
            "ghostty" | "ghostty.app" => Ok(TerminalApp::Ghostty),
            "iterm2" | "iterm" | "i-term2" | "iterm.app" | "iterm2.app" => Ok(TerminalApp::ITerm2),
            "warp" | "warp.app" => Ok(TerminalApp::Warp),
            "wezterm" | "wez-term" | "wezterm.app" => Ok(TerminalApp::WezTerm),
            "kitty" | "kitty.app" => Ok(TerminalApp::Kitty),
            "herdr" | "herdr.app" | "herdr-app" => Ok(TerminalApp::Herdr),
            "terminal" | "terminal.app" | "apple-terminal" => Ok(TerminalApp::Terminal),
            _ => bail!("不支持此终端：{s}"),
        }
    }
}

/// Detection result for a single macOS terminal candidate.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DetectedTerminal {
    pub id: TerminalApp,
    pub name: String,
    pub available: bool,
    pub path: Option<String>,
    pub supports_direct_launch: bool,
}

/// Request payload for building or executing an ephemeral AGY launch.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgyLaunchRequest {
    pub project_dir: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub terminal: Option<TerminalApp>,
    #[serde(default)]
    pub extra_args: Vec<String>,
    #[serde(default)]
    pub cross_pool_auto: Option<bool>,
    #[serde(default)]
    pub skip_permissions: bool,
}

/// Exact per-tool CLI flags emitted when optional `skip_permissions` (YOLO) mode is enabled.
pub const AGY_SKIP_PERMISSIONS_ARG: &str = "--dangerously-skip-permissions";
pub const CODEX_SKIP_PERMISSIONS_ARG: &str = "--dangerously-bypass-approvals-and-sandbox";
pub const CLAUDE_SKIP_PERMISSIONS_ARG: &str = "--dangerously-skip-permissions";

/// Codex 0.177.1+ flag that skips the shared background server when `-c` overrides are used,
/// eliminating the startup warning without touching `~/.codex/config.toml`.
pub const CODEX_NO_DAEMON_ARG: &str = "--no-daemon";

const CODEX_PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const CODEX_PROBE_POLL_INTERVAL: Duration = Duration::from_millis(10);
const CODEX_PROBE_MAX_STDOUT_BYTES: u64 = 128 * 1024;
const CODEX_PROBE_CACHE_LIMIT: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct CodexProbeCacheKey {
    path: PathBuf,
    len: u64,
    modified: Option<SystemTime>,
}

static CODEX_NO_DAEMON_CACHE: OnceLock<Mutex<HashMap<CodexProbeCacheKey, bool>>> = OnceLock::new();

pub(super) fn should_push_codex_no_daemon_arg(
    extra_args: &[String],
    codex_no_daemon: bool,
) -> bool {
    if !codex_no_daemon {
        return false;
    }
    !extra_args
        .iter()
        .take_while(|arg| arg.as_str() != "--")
        .any(|arg| {
            arg == CODEX_NO_DAEMON_ARG
                || arg == "--remote"
                || arg.starts_with("--remote=")
        })
}

pub(super) fn help_output_supports_no_daemon(stdout: &str) -> bool {
    stdout.split_whitespace().any(|tok| {
        tok.trim_end_matches(|c: char| matches!(c, ',' | ':' | ';' | ')'))
            .trim_start_matches('(')
            == CODEX_NO_DAEMON_ARG
    })
}

fn is_executable_binary(meta: &std::fs::Metadata) -> bool {
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// Probe `bin_path --help` with a bounded timeout and stdout cap.
///
/// Returns `Some(true)` if the binary exited cleanly and advertised `--no-daemon`,
/// `Some(false)` if it exited cleanly without `--no-daemon` or exited non-zero,
/// and `None` on spawn error or timeout (so transient failures are not cached).
pub(super) fn probe_codex_no_daemon_with_timeout(
    bin_path: &Path,
    timeout: Duration,
) -> Option<bool> {
    let mut child = Command::new(bin_path)
        .arg("--help")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    let stdout_handle = child.stdout.take().map(|stdout| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = stdout.take(CODEX_PROBE_MAX_STDOUT_BYTES).read_to_end(&mut buf);
            buf
        })
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(CODEX_PROBE_POLL_INTERVAL);
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };

    let bytes = stdout_handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    if !status.success() {
        return Some(false);
    }
    let text = String::from_utf8_lossy(&bytes);
    Some(help_output_supports_no_daemon(&text))
}

/// Detect whether the `codex` binary at `bin_path` supports `--no-daemon` (Codex 0.177.1+).
///
/// Results are cached per `(canonical_path, file_size, mtime)` so repeated preview/launch calls
/// incur zero subprocess overhead, while binary upgrades invalidate the cache automatically.
/// Fails safely to `false` on any error, missing binary, or timeout so older Codex versions
/// never receive an unsupported flag.
pub fn codex_supports_no_daemon(bin_path: &Path) -> bool {
    let canonical = std::fs::canonicalize(bin_path).unwrap_or_else(|_| bin_path.to_path_buf());
    let Ok(meta) = std::fs::metadata(&canonical) else {
        return false;
    };
    if !is_executable_binary(&meta) {
        return false;
    }
    let key = CodexProbeCacheKey {
        path: canonical.clone(),
        len: meta.len(),
        modified: meta.modified().ok(),
    };

    let cache = CODEX_NO_DAEMON_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(&cached) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
        return cached;
    }

    let Some(supported) = probe_codex_no_daemon_with_timeout(&canonical, CODEX_PROBE_TIMEOUT) else {
        return false;
    };

    let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
    if guard.len() >= CODEX_PROBE_CACHE_LIMIT {
        guard.clear();
    }
    guard.insert(key, supported);
    supported
}

pub(super) fn maybe_push_skip_permissions_arg(
    argv: &mut Vec<String>,
    extra_args: &[String],
    skip_permissions: bool,
    flag: &str,
) {
    if !skip_permissions {
        return;
    }
    let already_present = extra_args
        .iter()
        .take_while(|arg| arg.as_str() != "--")
        .any(|arg| arg == flag);
    if !already_present {
        argv.push(flag.to_string());
    }
}

/// Fully constructed, zero-config-mutation ephemeral CLI launch specification
/// (shared by AGY, Codex, and Claude Code managed launchers).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgyLaunchPlan {
    pub project_dir: String,
    pub base_url: String,
    pub settings_json: String,
    pub env: BTreeMap<String, String>,
    pub argv: Vec<String>,
    /// Ready-to-paste POSIX single-line command containing the real API key.
    pub shell_command: String,
    /// Display-safe POSIX command with secret API key values masked as `'••••'`.
    pub display_command: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EphemeralAgySettings<'a> {
    pub(super) model_provider: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) model: Option<&'a str>,
}

#[derive(Serialize)]
pub(super) struct EphemeralCodexSettings<'a> {
    pub(super) model_provider: &'static str,
    pub(super) base_url: String,
    pub(super) env_key: &'static str,
    pub(super) wire_api: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) model: Option<&'a str>,
}

#[derive(Serialize)]
pub(super) struct EphemeralClaudeSettings<'a> {
    pub(super) base_url: String,
    pub(super) env_key: &'static str,
    pub(super) wire_api: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) model: Option<&'a str>,
}

/// Pure filesystem terminal detector with injectable search roots for offline tests.
/// Results are returned in strict preference order:
/// `cmux`, `Ghostty`, `iTerm2`, `Warp`, `WezTerm`, `Kitty`, `Herdr`, `Terminal.app`.
pub fn detect_terminals_in(app_dirs: &[&Path], bin_dirs: &[&Path]) -> Vec<DetectedTerminal> {
    TerminalApp::ALL
        .iter()
        .copied()
        .map(|id| {
            let found = find_app_bundle(id, app_dirs)
                .or_else(|| find_cli_binary(id, bin_dirs));
            DetectedTerminal {
                id,
                name: id.display_name().to_string(),
                available: found.is_some(),
                path: found.map(|p| p.to_string_lossy().into_owned()),
                supports_direct_launch: true,
            }
        })
        .collect()
}

/// Detect installed macOS terminals using standard `/Applications` and `PATH` locations.
pub fn detect_terminals() -> Vec<DetectedTerminal> {
    let app_dirs = default_app_dirs();
    let shared_bin_dirs = default_bin_dirs();
    let app_refs: Vec<&Path> = app_dirs.iter().map(PathBuf::as_path).collect();
    TerminalApp::ALL
        .iter()
        .copied()
        .map(|id| {
            let mut term_bin_dirs: Vec<&Path> =
                shared_bin_dirs.iter().map(PathBuf::as_path).collect();
            for owned in id.bundle_bin_dirs() {
                let p = Path::new(owned);
                if !term_bin_dirs.contains(&p) {
                    term_bin_dirs.push(p);
                }
            }
            let found = find_app_bundle(id, &app_refs)
                .or_else(|| find_cli_binary(id, &term_bin_dirs));
            DetectedTerminal {
                id,
                name: id.display_name().to_string(),
                available: found.is_some(),
                path: found.map(|p| p.to_string_lossy().into_owned()),
                supports_direct_launch: true,
            }
        })
        .collect()
}

/// Pick the highest-priority available terminal, falling back to `Terminal.app`.
pub fn default_preferred_terminal(detected: &[DetectedTerminal]) -> TerminalApp {
    detected
        .iter()
        .find(|entry| entry.available)
        .map(|entry| entry.id)
        .unwrap_or(TerminalApp::Terminal)
}

