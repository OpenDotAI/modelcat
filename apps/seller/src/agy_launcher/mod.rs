use std::collections::BTreeMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::str::FromStr;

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
    Terminal,
}

impl TerminalApp {
    /// Priority order for terminal auto-detection and default selection.
    pub const ALL: [TerminalApp; 7] = [
        TerminalApp::Cmux,
        TerminalApp::Ghostty,
        TerminalApp::ITerm2,
        TerminalApp::Warp,
        TerminalApp::WezTerm,
        TerminalApp::Kitty,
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
            TerminalApp::Terminal => "Terminal.app",
        }
    }

    const fn app_bundle_names(self) -> &'static [&'static str] {
        match self {
            TerminalApp::Cmux => &["cmux.app", "Cmux.app"],
            TerminalApp::Ghostty => &["Ghostty.app", "ghostty.app"],
            TerminalApp::ITerm2 => &["iTerm.app", "iTerm2.app"],
            TerminalApp::Warp => &["Warp.app", "warp.app"],
            TerminalApp::WezTerm => &["WezTerm.app", "wezterm.app"],
            TerminalApp::Kitty => &["kitty.app", "Kitty.app"],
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
/// `cmux`, `Ghostty`, `iTerm2`, `Warp`, `WezTerm`, `Kitty`, `Terminal.app`.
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

