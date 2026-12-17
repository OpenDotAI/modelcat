use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::types::{
    CreateTerminalSpec, ResolvedPtyCommand, TerminalError, TerminalToolKind, NO_PROXY_ENV_KEYS,
    NO_PROXY_LOOPBACK, PROXY_ENV_KEYS,
};

pub(super) fn default_session_title(tool: TerminalToolKind, cwd: &Path) -> String {
    let folder = cwd
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("/");
    format!("{}（{folder}）", tool.display_name())
}

/// Validate `cwd` and build the exact PTY command, arguments, and environment variables.
///
/// Reuses `agy_launcher`'s `build_codex_launch_plan`, `build_claude_launch_plan`,
/// and `build_launch_plan` directly so CLI invocation stays 100% consistent with
/// external terminal launches.
pub fn resolve_pty_command(spec: &CreateTerminalSpec) -> Result<ResolvedPtyCommand, TerminalError> {
    let augmented_path = build_augmented_path();
    resolve_pty_command_with_path(spec, &augmented_path)
}

pub(crate) fn resolve_pty_command_with_path(
    spec: &CreateTerminalSpec,
    search_path: &str,
) -> Result<ResolvedPtyCommand, TerminalError> {
    let cwd_str = spec
        .cwd
        .to_str()
        .ok_or_else(|| TerminalError::InvalidInput("工作目录必须为有效 UTF-8 路径".into()))?;
    if cwd_str.trim().is_empty() {
        return Err(TerminalError::InvalidInput("工作目录不能为空".into()));
    }
    if cwd_str.chars().any(char::is_control) {
        return Err(TerminalError::InvalidInput("工作目录包含非法控制字符".into()));
    }
    if !spec.cwd.exists() {
        return Err(TerminalError::InvalidInput(format!(
            "工作目录不存在：{cwd_str}"
        )));
    }
    if !spec.cwd.is_dir() {
        return Err(TerminalError::InvalidInput(format!(
            "路径不是有效目录：{cwd_str}"
        )));
    }

    let mut env_set = BTreeMap::new();
    let mut env_remove = Vec::new();

    env_set.insert("TERM".to_owned(), "xterm-256color".to_owned());
    env_set.insert("COLORTERM".to_owned(), "truecolor".to_owned());

    // Fail-closed proxy env injection.
    if spec.proxy_enabled {
        let proxy_url = spec
            .proxy_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                TerminalError::ProxyUnavailable(
                    "当前未检测到可用的本地固定出口代理，请先在左侧「固定出口」启用后再开启终端代理。"
                        .into(),
                )
            })?;
        for key in PROXY_ENV_KEYS {
            env_set.insert(key.to_owned(), proxy_url.to_owned());
        }
        for key in NO_PROXY_ENV_KEYS {
            env_set.insert(key.to_owned(), NO_PROXY_LOOPBACK.to_owned());
        }
    } else {
        for key in PROXY_ENV_KEYS {
            env_remove.push(key.to_owned());
        }
        for key in NO_PROXY_ENV_KEYS {
            env_remove.push(key.to_owned());
        }
    }

    if !search_path.is_empty() {
        env_set.insert("PATH".to_owned(), search_path.to_owned());
    }

    let (effective_base_url, effective_model, auto_split_scope, force_pin_claude_helpers) =
        match spec.launch_override {
            Some(ref ov) => (
                ov.base_url.as_str(),
                ov.model.as_deref(),
                ov.auto_split_scope,
                ov.force_pin_claude_helpers,
            ),
            None => (spec.base_url.as_str(), spec.model_id.as_deref(), true, false),
        };

    let (program, args) = match spec.tool_kind {
        TerminalToolKind::Shell => resolve_interactive_shell(),
        TerminalToolKind::Codex => {
            let codex_no_daemon = detect_codex_supports_no_daemon_in_path(search_path);
            let plan = crate::agy_launcher::build_codex_launch_plan_with_options(
                &spec.cwd,
                effective_base_url,
                &spec.api_key,
                effective_model,
                &spec.extra_args,
                auto_split_scope,
                spec.skip_permissions,
                codex_no_daemon,
            )
            .map_err(|e| TerminalError::InvalidInput(e.to_string()))?;
            for (k, v) in plan.env {
                env_set.insert(k, v);
            }
            split_argv_strict(plan.argv, search_path, spec.tool_kind)?
        }
        TerminalToolKind::Claude => {
            let plan = crate::agy_launcher::build_claude_launch_plan_with_options(
                &spec.cwd,
                effective_base_url,
                &spec.api_key,
                effective_model,
                &spec.extra_args,
                auto_split_scope,
                force_pin_claude_helpers,
                spec.skip_permissions,
            )
            .map_err(|e| TerminalError::InvalidInput(e.to_string()))?;
            env_remove.push("ANTHROPIC_API_KEY".to_owned());
            for (k, v) in plan.env {
                env_set.insert(k, v);
            }
            split_argv_strict(plan.argv, search_path, spec.tool_kind)?
        }
        TerminalToolKind::Agy => {
            let plan = crate::agy_launcher::build_launch_plan_with_options(
                &spec.cwd,
                effective_base_url,
                &spec.api_key,
                effective_model,
                &spec.extra_args,
                auto_split_scope,
                spec.skip_permissions,
            )
            .map_err(|e| TerminalError::InvalidInput(e.to_string()))?;
            for (k, v) in plan.env {
                env_set.insert(k, v);
            }
            split_argv_strict(plan.argv, search_path, spec.tool_kind)?
        }
    };

    Ok(ResolvedPtyCommand {
        program,
        args,
        cwd: spec.cwd.clone(),
        env_set,
        env_remove,
    })
}

/// Strictly resolve a managed CLI binary to an absolute executable path from
/// trusted `PATH` directories. NEVER returns a bare relative binary name, because
/// `portable-pty` resolves relative names against `cwd` before `PATH`.
fn split_argv_strict(
    argv: Vec<String>,
    search_path: &str,
    tool: TerminalToolKind,
) -> Result<(String, Vec<String>), TerminalError> {
    let mut iter = argv.into_iter();
    let bin = iter
        .next()
        .ok_or_else(|| TerminalError::InvalidInput("启动命令为空".into()))?;
    let resolved = resolve_binary_in_path(&bin, search_path).ok_or_else(|| {
        TerminalError::SpawnFailed(format!(
            "本机未找到 `{bin}` 命令，请先安装 {} 后再启动",
            tool.display_name()
        ))
    })?;
    Ok((resolved, iter.collect()))
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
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

fn resolve_interactive_shell() -> (String, Vec<String>) {
    if let Ok(shell) = std::env::var("SHELL") {
        let trimmed = shell.trim();
        let path = Path::new(trimmed);
        if !trimmed.is_empty() && path.is_absolute() && is_executable_file(path) {
            let base = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            let args = if matches!(base, "zsh" | "bash" | "fish") {
                vec!["-l".to_owned()]
            } else {
                vec!["-i".to_owned()]
            };
            return (trimmed.to_owned(), args);
        }
    }
    if is_executable_file(Path::new("/bin/zsh")) {
        ("/bin/zsh".to_owned(), vec!["-l".to_owned()])
    } else {
        ("/bin/sh".to_owned(), vec!["-i".to_owned()])
    }
}

fn build_augmented_path() -> String {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(existing) = std::env::var_os("PATH") {
        for p in std::env::split_paths(&existing) {
            // Only accept absolute directories in PATH (never `.` or relative entries).
            if p.is_absolute() && !dirs.contains(&p) {
                dirs.push(p);
            }
        }
    }
    let mut extras: Vec<PathBuf> = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/opt/homebrew/sbin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/local/sbin"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
    ];
    if let Some(home) = crate::state::home_dir() {
        extras.push(home.join(".local/bin"));
        extras.push(home.join(".cargo/bin"));
        extras.push(home.join(".volta/bin"));
        extras.push(home.join(".bun/bin"));
        extras.push(home.join(".npm-global/bin"));
        let nvm_versions = home.join(".nvm/versions/node");
        if let Ok(entries) = std::fs::read_dir(nvm_versions) {
            let mut versions: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path().join("bin"))
                .filter(|p| p.is_dir())
                .collect();
            versions.sort();
            if let Some(latest) = versions.pop() {
                extras.push(latest);
            }
        }
    }
    for p in extras {
        if p.is_absolute() && p.is_dir() && !dirs.contains(&p) {
            dirs.push(p);
        }
    }
    std::env::join_paths(dirs)
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CliToolStatus {
    pub bin: String,
    pub installed: bool,
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub supports_no_daemon: bool,
}

/// Detect whether the installed `codex` binary in the augmented `PATH` supports `--no-daemon`.
/// Cached per `(canonical_path, size, mtime)` in `agy_launcher::codex_supports_no_daemon`.
pub(crate) fn detect_codex_supports_no_daemon() -> bool {
    detect_codex_supports_no_daemon_in_path(&build_augmented_path())
}

pub(crate) fn detect_codex_supports_no_daemon_in_path(search_path: &str) -> bool {
    resolve_binary_in_path("codex", search_path)
        .is_some_and(|p| crate::agy_launcher::codex_supports_no_daemon(Path::new(&p)))
}

/// Pre-flight check for managed CLI binaries (`agy`, `codex`, `claude`) using the exact same
/// augmented `PATH` and `resolve_binary_in_path` logic as `split_argv_strict` (plus cached
/// `--no-daemon` capability detection for `codex`).
pub(crate) fn detect_cli_tools() -> BTreeMap<&'static str, CliToolStatus> {
    detect_cli_tools_in_path(&build_augmented_path())
}

pub(super) fn detect_cli_tools_in_path(search_path: &str) -> BTreeMap<&'static str, CliToolStatus> {
    const TOOLS: [(&str, &str); 3] = [("agy", "agy"), ("codex", "codex"), ("claude", "claude")];
    let mut out = BTreeMap::new();
    for (tool_id, bin) in TOOLS {
        let resolved = resolve_binary_in_path(bin, search_path);
        let supports_no_daemon = if tool_id == "codex" {
            resolved
                .as_deref()
                .is_some_and(|p| crate::agy_launcher::codex_supports_no_daemon(Path::new(p)))
        } else {
            false
        };
        out.insert(
            tool_id,
            CliToolStatus {
                bin: bin.to_owned(),
                installed: resolved.is_some(),
                path: resolved,
                supports_no_daemon,
            },
        );
    }
    out
}

pub(super) fn resolve_binary_in_path(bin: &str, path_env: &str) -> Option<String> {
    let candidate = Path::new(bin);
    if candidate.is_absolute() {
        return is_executable_file(candidate).then(|| bin.to_owned());
    }
    for dir in std::env::split_paths(path_env) {
        if !dir.is_absolute() {
            continue;
        }
        let full = dir.join(bin);
        if is_executable_file(&full) {
            return Some(full.to_string_lossy().into_owned());
        }
    }
    None
}
