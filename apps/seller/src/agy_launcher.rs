use std::collections::BTreeMap;
use std::fmt;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::str::FromStr;
use std::time::{Duration, SystemTime};

use anyhow::{anyhow, bail, Context, Result};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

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

fn maybe_push_skip_permissions_arg(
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
struct EphemeralAgySettings<'a> {
    model_provider: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<&'a str>,
}

#[derive(Serialize)]
struct EphemeralCodexSettings<'a> {
    model_provider: &'static str,
    base_url: String,
    env_key: &'static str,
    wire_api: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<&'a str>,
}

#[derive(Serialize)]
struct EphemeralClaudeSettings<'a> {
    base_url: String,
    env_key: &'static str,
    wire_api: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<&'a str>,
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

struct ValidatedLaunchInputs<'a> {
    project_dir: &'a str,
    base_url: String,
    model: Option<&'a str>,
}

fn validate_launch_inputs<'a>(
    project_dir: &'a Path,
    base_url: &str,
    api_key: &str,
    model: Option<&'a str>,
    extra_args: &[String],
) -> Result<ValidatedLaunchInputs<'a>> {
    let project_dir_str = project_dir
        .to_str()
        .ok_or_else(|| anyhow!("项目目录路径编码无效"))?;
    validate_no_control_chars("project_dir", project_dir_str)?;
    if project_dir_str.is_empty() {
        bail!("请选择项目目录");
    }
    if !project_dir.exists() {
        bail!("项目目录不存在：{project_dir_str}");
    }
    if !project_dir.is_dir() {
        bail!("请选择有效的项目目录：{project_dir_str}");
    }

    validate_no_control_chars("base_url", base_url)?;
    let normalized_base_url = normalize_base_url(base_url)?;

    validate_no_control_chars("api_key", api_key)?;
    if api_key.trim().is_empty() {
        bail!("本地网关密钥不能为空");
    }

    let normalized_model = match model {
        Some(raw) => {
            validate_no_control_chars("model", raw)?;
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        None => None,
    };

    for (idx, arg) in extra_args.iter().enumerate() {
        validate_no_control_chars(&format!("extra_args[{idx}]"), arg)?;
    }

    Ok(ValidatedLaunchInputs {
        project_dir: project_dir_str,
        base_url: normalized_base_url,
        model: normalized_model,
    })
}

fn url_path_ends_with_v1(parsed: &Url) -> bool {
    let path = parsed.path().trim_end_matches('/');
    path == "/v1" || path.ends_with("/v1")
}

/// Move a ModelCat readable routing scope (`my/`, `cat/`, `cat/<slug>/`, `cat/<slug>/my/`,
/// `pin/<target>/`) out of the CLI `model` argument and into the gateway `base_url` path
/// (`/r/my`, `/r/cat`, `/r/cat/<slug>`, `/r/cat/<slug>/my`, `/r/pin/<target>`), so launched
/// CLIs always receive the bare official model slug (e.g. `gpt-6-luna`, `claude-sonnet-4-6`,
/// `gemini-2.5-pro`).
///
/// Preserves any trailing `/v1` URL path segment on `base_url` (never mutating hostnames like
/// `http://v1`). Leaves bare models, `pool/...`, legacy `connection/...`, unsafe scope segments,
/// or URLs with query/fragment/conflicting `/r/` prefixes unchanged.
pub fn split_launcher_route_scope(base_url: &str, model: &str) -> (String, String) {
    let trimmed_base = base_url.trim().trim_end_matches('/');
    let trimmed_model = model.trim();
    if trimmed_base.is_empty() || trimmed_model.is_empty() {
        return (trimmed_base.to_owned(), trimmed_model.to_owned());
    }
    let Ok(parsed) = Url::parse(trimmed_base) else {
        return (trimmed_base.to_owned(), trimmed_model.to_owned());
    };
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return (trimmed_base.to_owned(), trimmed_model.to_owned());
    }

    let (scope_suffix, bare_model): (String, &str) =
        if let Some(bare) = trimmed_model.strip_prefix("my/") {
            ("/r/my".to_owned(), bare)
        } else if let Some(rest) = trimmed_model.strip_prefix("pin/") {
            let Some((target, bare)) = rest.split_once('/') else {
                return (trimmed_base.to_owned(), trimmed_model.to_owned());
            };
            if !crate::connections::is_valid_scope_segment(target) {
                return (trimmed_base.to_owned(), trimmed_model.to_owned());
            }
            (format!("/r/pin/{target}"), bare)
        } else if let Some(rest) = trimmed_model.strip_prefix("cat/") {
            if let Some((first, after_first)) = rest.split_once('/') {
                if !crate::connections::is_valid_cat_scope_slug(first) {
                    return (trimmed_base.to_owned(), trimmed_model.to_owned());
                }
                if let Some(bare) = after_first.strip_prefix("my/") {
                    (format!("/r/cat/{first}/my"), bare)
                } else {
                    (format!("/r/cat/{first}"), after_first)
                }
            } else {
                ("/r/cat".to_owned(), rest)
            }
        } else {
            return (trimmed_base.to_owned(), trimmed_model.to_owned());
        };

    if bare_model.is_empty()
        || bare_model == "."
        || bare_model == ".."
        || bare_model.starts_with('/')
    {
        return (trimmed_base.to_owned(), trimmed_model.to_owned());
    }

    let had_v1 = url_path_ends_with_v1(&parsed);
    let root = if had_v1 {
        trimmed_base.strip_suffix("/v1").unwrap_or(trimmed_base)
    } else {
        trimmed_base
    };

    if let Ok(root_url) = Url::parse(root) {
        let root_path = root_url.path().trim_end_matches('/');
        if root_path == scope_suffix || root_path.ends_with(&scope_suffix) {
            return (trimmed_base.to_owned(), bare_model.to_owned());
        }
        if root_path.starts_with("/r/") || root_path.contains("/r/") {
            return (trimmed_base.to_owned(), trimmed_model.to_owned());
        }
    }

    let scoped_base = if had_v1 {
        format!("{root}{scope_suffix}/v1")
    } else {
        format!("{root}{scope_suffix}")
    };
    (scoped_base, bare_model.to_owned())
}

/// Append `/r/auto` to a gateway `base_url` while preserving any trailing `/v1` path segment.
///
/// Idempotent when `base_url` already ends with `/r/auto` (or `/r/auto/v1`). Leaves URLs with
/// query/fragment or a conflicting `/r/...` scope prefix unchanged.
pub fn apply_auto_route_scope_url(base_url: &str) -> String {
    let trimmed_base = base_url.trim().trim_end_matches('/');
    if trimmed_base.is_empty() {
        return String::new();
    }
    let Ok(parsed) = Url::parse(trimmed_base) else {
        return trimmed_base.to_owned();
    };
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return trimmed_base.to_owned();
    }
    let had_v1 = url_path_ends_with_v1(&parsed);
    let root = if had_v1 {
        trimmed_base.strip_suffix("/v1").unwrap_or(trimmed_base)
    } else {
        trimmed_base
    };
    if let Ok(root_url) = Url::parse(root) {
        let root_path = root_url.path().trim_end_matches('/');
        if root_path == "/r/auto" || root_path.ends_with("/r/auto") {
            return trimmed_base.to_owned();
        }
        if root_path.starts_with("/r/") || root_path.contains("/r/") {
            return trimmed_base.to_owned();
        }
    }
    if had_v1 {
        format!("{root}/r/auto/v1")
    } else {
        format!("{root}/r/auto")
    }
}

/// Rewrite a launcher `(base_url, model)` pair to `/r/auto` + bare official model slug when
/// `cross_pool_auto` is enabled for Auto (`None`) or bare unscoped models.
///
/// Explicit route scopes (`my/*`, `cat/*`, `pin/*`) are preserved via `split_launcher_route_scope`
/// and NEVER downgraded to `/r/auto`. Legacy `connection/...` and `pool/...` IDs, invalid scope
/// prefixes, and URLs with query, fragment, or conflicting `/r/...` prefixes are left untouched.
pub fn apply_cross_pool_auto_scope(
    base_url: &str,
    model: Option<&str>,
) -> (String, Option<String>) {
    let trimmed_base = base_url.trim().trim_end_matches('/');
    let Some(raw_model) = model.map(str::trim).filter(|m| !m.is_empty()) else {
        return (apply_auto_route_scope_url(trimmed_base), None);
    };
    if raw_model.starts_with("connection/") || raw_model.starts_with("pool/") {
        return (trimmed_base.to_owned(), Some(raw_model.to_owned()));
    }
    if crate::connections::is_readable_alias_prefix(raw_model) {
        let (split_base, bare) = split_launcher_route_scope(trimmed_base, raw_model);
        return (split_base, Some(bare));
    }
    let auto_base = apply_auto_route_scope_url(trimmed_base);
    if auto_base == trimmed_base {
        // Conflicting `/r/...` prefix, query/fragment, or unparseable URL (unless already `/r/auto`).
        let already_auto = Url::parse(trimmed_base).is_ok_and(|u| {
            let p = u.path().trim_end_matches('/');
            p == "/r/auto" || p.ends_with("/r/auto") || p == "/r/auto/v1" || p.ends_with("/r/auto/v1")
        });
        if !already_auto {
            return (trimmed_base.to_owned(), Some(raw_model.to_owned()));
        }
    }
    (auto_base, Some(raw_model.to_owned()))
}

fn split_optional_launcher_route_scope(
    base_url: &str,
    model: Option<&str>,
) -> (String, Option<String>) {
    match model {
        Some(m) => {
            let (scoped_base, bare_model) = split_launcher_route_scope(base_url, m);
            (scoped_base, Some(bare_model))
        }
        None => (base_url.to_owned(), None),
    }
}

/// Construct an ephemeral AGY launch plan.
///
/// This function NEVER opens, reads, or modifies `~/.gemini/antigravity-cli/settings.json`.
pub fn build_launch_plan(
    project_dir: &Path,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
    extra_args: &[String],
) -> Result<AgyLaunchPlan> {
    build_launch_plan_with_options(
        project_dir,
        base_url,
        api_key,
        model,
        extra_args,
        true,
        false,
    )
}

pub fn build_launch_plan_with_auto(
    project_dir: &Path,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
    extra_args: &[String],
    cross_pool_auto: bool,
) -> Result<AgyLaunchPlan> {
    if cross_pool_auto {
        let (auto_base, bare_model) = apply_cross_pool_auto_scope(base_url, model);
        return build_launch_plan_with_options(
            project_dir,
            &auto_base,
            api_key,
            bare_model.as_deref(),
            extra_args,
            false,
            false,
        );
    }
    build_launch_plan_with_options(
        project_dir,
        base_url,
        api_key,
        model,
        extra_args,
        true,
        false,
    )
}

pub(crate) fn build_launch_plan_with_options(
    project_dir: &Path,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
    extra_args: &[String],
    auto_split_scope: bool,
    skip_permissions: bool,
) -> Result<AgyLaunchPlan> {
    let validated = validate_launch_inputs(project_dir, base_url, api_key, model, extra_args)?;
    let (scoped_base_url, effective_model) = if auto_split_scope {
        split_optional_launcher_route_scope(&validated.base_url, validated.model)
    } else {
        (
            validated.base_url.clone(),
            validated.model.map(str::to_owned),
        )
    };

    let settings = EphemeralAgySettings {
        model_provider: "gemini",
        model: effective_model.as_deref(),
    };
    let settings_json =
        serde_json::to_string(&settings).context("无法生成 Antigravity 启动配置")?;

    let mut env = BTreeMap::new();
    env.insert("GEMINI_API_KEY".to_string(), api_key.to_string());
    env.insert(
        "GOOGLE_GEMINI_BASE_URL".to_string(),
        scoped_base_url.clone(),
    );

    let mut masked_env = env.clone();
    masked_env.insert("GEMINI_API_KEY".to_string(), "••••".to_string());

    let mut argv = Vec::with_capacity(
        3 + usize::from(effective_model.is_some()) * 2
            + usize::from(skip_permissions)
            + extra_args.len(),
    );
    argv.push("agy".to_string());
    argv.push("--settings".to_string());
    argv.push(settings_json.clone());
    if let Some(ref m) = effective_model {
        argv.push("--model".to_string());
        argv.push(m.clone());
    }
    maybe_push_skip_permissions_arg(
        &mut argv,
        extra_args,
        skip_permissions,
        AGY_SKIP_PERMISSIONS_ARG,
    );
    argv.extend(extra_args.iter().cloned());

    let shell_command = format_plan_shell_command(validated.project_dir, &env, &argv);
    let display_command = format_plan_shell_command(validated.project_dir, &masked_env, &argv);

    Ok(AgyLaunchPlan {
        project_dir: validated.project_dir.to_string(),
        base_url: scoped_base_url,
        settings_json,
        env,
        argv,
        shell_command,
        display_command,
    })
}

/// Construct an ephemeral Codex CLI launch plan using `-c` overrides.
///
/// This function NEVER opens, reads, or modifies `~/.codex/config.toml`.
pub fn build_codex_launch_plan(
    project_dir: &Path,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
    extra_args: &[String],
) -> Result<AgyLaunchPlan> {
    build_codex_launch_plan_with_options(
        project_dir,
        base_url,
        api_key,
        model,
        extra_args,
        true,
        false,
    )
}

pub fn build_codex_launch_plan_with_auto(
    project_dir: &Path,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
    extra_args: &[String],
    cross_pool_auto: bool,
) -> Result<AgyLaunchPlan> {
    if cross_pool_auto {
        let (auto_base, bare_model) = apply_cross_pool_auto_scope(base_url, model);
        return build_codex_launch_plan_with_options(
            project_dir,
            &auto_base,
            api_key,
            bare_model.as_deref(),
            extra_args,
            false,
            false,
        );
    }
    build_codex_launch_plan_with_options(
        project_dir,
        base_url,
        api_key,
        model,
        extra_args,
        true,
        false,
    )
}

pub(crate) fn build_codex_launch_plan_with_options(
    project_dir: &Path,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
    extra_args: &[String],
    auto_split_scope: bool,
    skip_permissions: bool,
) -> Result<AgyLaunchPlan> {
    let validated = validate_launch_inputs(project_dir, base_url, api_key, model, extra_args)?;
    // Determine whether the caller's base_url already ends with `/v1` in its URL path BEFORE
    // appending `/r/{scope}` (so e.g. `/r/pin/v1` still gets its required `/v1` API suffix and
    // hostnames like `http://v1` are never misread as `/v1`).
    let input_had_v1 =
        Url::parse(&validated.base_url).is_ok_and(|parsed| url_path_ends_with_v1(&parsed));
    let (scoped_base_url, effective_model) = if auto_split_scope {
        split_optional_launcher_route_scope(&validated.base_url, validated.model)
    } else {
        (
            validated.base_url.clone(),
            validated.model.map(str::to_owned),
        )
    };

    let codex_base_url = if input_had_v1 {
        scoped_base_url.clone()
    } else {
        format!("{scoped_base_url}/v1")
    };
    let settings = EphemeralCodexSettings {
        model_provider: "modelcat",
        base_url: codex_base_url.clone(),
        env_key: "MODELCAT_API_KEY",
        wire_api: "responses",
        model: effective_model.as_deref(),
    };
    let settings_json =
        serde_json::to_string(&settings).context("无法生成 Codex 启动配置")?;

    let mut env = BTreeMap::new();
    env.insert("MODELCAT_API_KEY".to_string(), api_key.to_string());

    let mut masked_env = BTreeMap::new();
    masked_env.insert("MODELCAT_API_KEY".to_string(), "••••".to_string());

    let provider_table = format!(
        "model_providers.modelcat={{ name=\"ModelCat\", base_url=\"{}\", env_key=\"MODELCAT_API_KEY\", wire_api=\"responses\" }}",
        toml_escape_basic(&codex_base_url),
    );

    let mut argv = Vec::with_capacity(
        5 + usize::from(effective_model.is_some()) * 2
            + usize::from(skip_permissions)
            + extra_args.len(),
    );
    argv.push("codex".to_string());
    argv.push("-c".to_string());
    argv.push("model_provider=\"modelcat\"".to_string());
    argv.push("-c".to_string());
    argv.push(provider_table);
    if let Some(ref m) = effective_model {
        argv.push("-m".to_string());
        argv.push(m.clone());
    }
    maybe_push_skip_permissions_arg(
        &mut argv,
        extra_args,
        skip_permissions,
        CODEX_SKIP_PERMISSIONS_ARG,
    );
    argv.extend(extra_args.iter().cloned());

    let shell_command = format_plan_shell_command(validated.project_dir, &env, &argv);
    let display_command = format_plan_shell_command(validated.project_dir, &masked_env, &argv);

    Ok(AgyLaunchPlan {
        project_dir: validated.project_dir.to_string(),
        base_url: scoped_base_url,
        settings_json,
        env,
        argv,
        shell_command,
        display_command,
    })
}

/// Returns true when a Claude Code model identifier targets a pinned connection or
/// CAT Platform route (as opposed to a bare/pooled local Anthropic model), so
/// background Haiku / small-fast helper calls must also be pinned to the same route.
pub fn is_pinned_claude_model(model: &str) -> bool {
    model.starts_with("connection/")
        || model.starts_with("cat/")
        || model.starts_with("my/")
        || model.starts_with("pin/")
}

/// Construct an ephemeral Claude Code CLI launch plan using session-scoped
/// `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` environment variables (with
/// `ANTHROPIC_API_KEY` explicitly unset to prevent auth conflicts).
///
/// This function NEVER opens, reads, or modifies `~/.claude/`.
pub fn build_claude_launch_plan(
    project_dir: &Path,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
    extra_args: &[String],
) -> Result<AgyLaunchPlan> {
    build_claude_launch_plan_with_options(
        project_dir,
        base_url,
        api_key,
        model,
        extra_args,
        true,
        false,
        false,
    )
}

pub fn build_claude_launch_plan_with_auto(
    project_dir: &Path,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
    extra_args: &[String],
    cross_pool_auto: bool,
) -> Result<AgyLaunchPlan> {
    if cross_pool_auto {
        let trimmed = model.map(str::trim).unwrap_or("");
        let pin_helpers = !trimmed.is_empty() && !trimmed.starts_with("pool/");
        let (auto_base, bare_model) = apply_cross_pool_auto_scope(base_url, model);
        return build_claude_launch_plan_with_options(
            project_dir,
            &auto_base,
            api_key,
            bare_model.as_deref(),
            extra_args,
            false,
            pin_helpers,
            false,
        );
    }
    build_claude_launch_plan_with_options(
        project_dir,
        base_url,
        api_key,
        model,
        extra_args,
        true,
        false,
        false,
    )
}

pub(crate) fn build_claude_launch_plan_with_options(
    project_dir: &Path,
    base_url: &str,
    api_key: &str,
    model: Option<&str>,
    extra_args: &[String],
    auto_split_scope: bool,
    force_pin_helpers: bool,
    skip_permissions: bool,
) -> Result<AgyLaunchPlan> {
    let validated = validate_launch_inputs(project_dir, base_url, api_key, model, extra_args)?;
    let pin_helper_models = force_pin_helpers
        || (auto_split_scope && validated.model.is_some_and(is_pinned_claude_model));
    let (scoped_base_url, effective_model) = if auto_split_scope {
        split_optional_launcher_route_scope(&validated.base_url, validated.model)
    } else {
        (
            validated.base_url.clone(),
            validated.model.map(str::to_owned),
        )
    };

    let settings = EphemeralClaudeSettings {
        base_url: scoped_base_url.clone(),
        env_key: "ANTHROPIC_AUTH_TOKEN",
        wire_api: "messages",
        model: effective_model.as_deref(),
    };
    let settings_json =
        serde_json::to_string(&settings).context("无法生成 Claude 启动配置")?;

    let mut env = BTreeMap::new();
    env.insert("ANTHROPIC_AUTH_TOKEN".to_string(), api_key.to_string());
    env.insert("ANTHROPIC_BASE_URL".to_string(), scoped_base_url.clone());
    env.insert(
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC".to_string(),
        "1".to_string(),
    );
    if let Some(ref m) = effective_model {
        env.insert("ANTHROPIC_MODEL".to_string(), m.clone());
        if pin_helper_models {
            env.insert("ANTHROPIC_DEFAULT_HAIKU_MODEL".to_string(), m.clone());
            env.insert("ANTHROPIC_SMALL_FAST_MODEL".to_string(), m.clone());
        }
    }

    let mut masked_env = env.clone();
    masked_env.insert("ANTHROPIC_AUTH_TOKEN".to_string(), "••••".to_string());

    let mut argv = Vec::with_capacity(
        1 + usize::from(effective_model.is_some()) * 2
            + usize::from(skip_permissions)
            + extra_args.len(),
    );
    argv.push("claude".to_string());
    if let Some(ref m) = effective_model {
        argv.push("--model".to_string());
        argv.push(m.clone());
    }
    maybe_push_skip_permissions_arg(
        &mut argv,
        extra_args,
        skip_permissions,
        CLAUDE_SKIP_PERMISSIONS_ARG,
    );
    argv.extend(extra_args.iter().cloned());

    let shell_command = format_plan_shell_command(validated.project_dir, &env, &argv);
    let display_command = format_plan_shell_command(validated.project_dir, &masked_env, &argv);

    Ok(AgyLaunchPlan {
        project_dir: validated.project_dir.to_string(),
        base_url: scoped_base_url,
        settings_json,
        env,
        argv,
        shell_command,
        display_command,
    })
}

const STALE_EPHEMERAL_SCRIPT_MAX_AGE: Duration = Duration::from_secs(60 * 60);
const CMUX_BOOT_POLL_INTERVAL: Duration = Duration::from_millis(250);
const CMUX_BOOT_POLL_ATTEMPTS: usize = 20;
const TERMINAL_COLD_START_APPLESCRIPT: &str = r#"on run argv
    if application id "com.apple.Terminal" is running then error number 1
    set shellCmd to item 1 of argv
    tell application id "com.apple.Terminal"
        activate
        set targetTab to missing value
        repeat 20 times
            set winCount to count of windows
            if winCount > 1 then exit repeat
            if winCount = 1 then
                try
                    set tabCount to count of tabs of front window
                    if tabCount > 1 then exit repeat
                    if tabCount = 1 then
                        set candidateTab to tab 1 of front window
                        if not (busy of candidateTab) then
                            set targetTab to candidateTab
                            exit repeat
                        end if
                    end if
                end try
            end if
            delay 0.05
        end repeat
        if targetTab is not missing value then
            do script shellCmd in targetTab
        else
            do script shellCmd
        end if
    end tell
end run"#;

/// Best-effort sweep of leftover `*.command` files in `launchers_dir` older than `max_age`.
fn sweep_stale_ephemeral_scripts(launchers_dir: &Path, max_age: Duration) {
    let Ok(entries) = fs::read_dir(launchers_dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("command") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let Ok(modified) = meta.modified() else {
            continue;
        };
        if now
            .duration_since(modified)
            .is_ok_and(|age| age >= max_age)
        {
            let _ = fs::remove_file(&path);
        }
    }
}

/// Write a `0700` self-deleting POSIX shell script under `launchers_dir` that
/// `cd`s into `plan.project_dir`, exports every entry in `plan.env`, schedules
/// a delayed background cleanup (`(sleep 3 && rm -f -- "$0") >/dev/null 2>&1 &`)
/// to avoid racing macOS LaunchServices / Finder handoff, and `exec`s `plan.argv`.
pub fn write_ephemeral_script(launchers_dir: &Path, plan: &AgyLaunchPlan) -> Result<PathBuf> {
    validate_no_control_chars("project_dir", &plan.project_dir)?;
    if plan.project_dir.is_empty() {
        bail!("启动配置缺少项目目录");
    }

    if !plan.base_url.is_empty() {
        validate_no_control_chars("base_url", &plan.base_url)?;
        let _ = normalize_base_url(&plan.base_url)?;
    }

    for (key, value) in &plan.env {
        validate_env_name(key)?;
        validate_no_control_chars(key, value)?;
        if value.trim().is_empty() {
            bail!("启动配置中的环境变量 {key} 不能为空");
        }
        if key == "GOOGLE_GEMINI_BASE_URL" || key == "ANTHROPIC_BASE_URL" {
            let _ = normalize_base_url(value)?;
        }
    }

    if plan.argv.is_empty() {
        bail!("启动配置缺少执行命令");
    }
    for (idx, arg) in plan.argv.iter().enumerate() {
        validate_no_control_chars(&format!("argv[{idx}]"), arg)?;
    }

    fs::create_dir_all(launchers_dir).with_context(|| {
        format!(
            "无法创建启动器目录：{}",
            launchers_dir.display()
        )
    })?;
    let launchers_dir = fs::canonicalize(launchers_dir).with_context(|| {
        format!(
            "无法解析启动器目录：{}",
            launchers_dir.display()
        )
    })?;
    #[cfg(unix)]
    {
        let _ = fs::set_permissions(&launchers_dir, fs::Permissions::from_mode(0o700));
    }

    sweep_stale_ephemeral_scripts(&launchers_dir, STALE_EPHEMERAL_SCRIPT_MAX_AGE);

    let prefix = plan
        .argv
        .first()
        .map(String::as_str)
        .filter(|s| {
            !s.is_empty()
                && s.len() <= 32
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        })
        .unwrap_or("launcher");
    let script_path = launchers_dir.join(format!("{prefix}-{}.command", Uuid::new_v4()));

    let mut script_body = format!(
        "#!/bin/sh\n\
         trap 'rm -f -- \"$0\"' EXIT\n\
         set -e\n\
         cd {project_dir}\n",
        project_dir = posix_shell_quote(&plan.project_dir),
    );
    if plan.argv.first().map(String::as_str) == Some("claude") {
        script_body.push_str("unset ANTHROPIC_API_KEY\n");
    }
    for (key, value) in &plan.env {
        script_body.push_str(&format!("export {key}={}\n", posix_shell_quote(value)));
    }
    let exec_line = format_exec_argv(&plan.argv);
    script_body.push_str(&format!(
        "(sleep 3 && rm -f -- \"$0\") >/dev/null 2>&1 &\n\
         exec {exec_line}\n"
    ));

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        opts.mode(0o700);
    }

    let mut file = opts.open(&script_path).with_context(|| {
        format!(
            "无法创建启动脚本：{}",
            script_path.display()
        )
    })?;

    if let Err(err) = file.write_all(script_body.as_bytes()) {
        drop(file);
        let _ = fs::remove_file(&script_path);
        return Err(err).context("无法写入启动脚本");
    }
    if let Err(err) = file.sync_all() {
        drop(file);
        let _ = fs::remove_file(&script_path);
        return Err(err).context("无法保存启动脚本");
    }
    drop(file);

    #[cfg(unix)]
    {
        if let Err(err) = fs::set_permissions(&script_path, fs::Permissions::from_mode(0o700)) {
            let _ = fs::remove_file(&script_path);
            return Err(err).context("无法设置启动脚本权限");
        }
    }

    Ok(script_path)
}

/// Spawn the selected macOS terminal executing an ephemeral, self-deleting AGY script.
pub fn launch_in_terminal(
    terminal: TerminalApp,
    plan: &AgyLaunchPlan,
    launchers_dir: &Path,
) -> Result<()> {
    let script_path = write_ephemeral_script(launchers_dir, plan)?;
    let mut bin_dirs = default_bin_dirs();
    for owned in terminal.bundle_bin_dirs() {
        let p = PathBuf::from(owned);
        if !bin_dirs.contains(&p) {
            bin_dirs.push(p);
        }
    }
    let bin_refs: Vec<&Path> = bin_dirs.iter().map(PathBuf::as_path).collect();

    let result = match terminal {
        TerminalApp::Cmux => launch_cmux(&plan.project_dir, &script_path, &bin_refs),
        TerminalApp::Terminal => launch_terminal_app(&script_path),
        other => {
            let spec = build_terminal_launch_spec(other, &plan.project_dir, &script_path, &bin_refs)?;
            execute_launch_spec(&spec)
        }
    };

    if result.is_err() {
        let _ = fs::remove_file(&script_path);
    }
    result
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct LaunchCommandSpec {
    program: String,
    args: Vec<String>,
    detached: bool,
}

fn launch_cmux(project_dir: &str, script_path: &Path, bin_dirs: &[&Path]) -> Result<()> {
    launch_cmux_with(
        project_dir,
        script_path,
        bin_dirs,
        execute_launch_spec,
        CMUX_BOOT_POLL_INTERVAL,
        CMUX_BOOT_POLL_ATTEMPTS,
    )
}

fn launch_cmux_with<F>(
    project_dir: &str,
    script_path: &Path,
    bin_dirs: &[&Path],
    mut exec: F,
    poll_interval: Duration,
    max_attempts: usize,
) -> Result<()>
where
    F: FnMut(&LaunchCommandSpec) -> Result<()>,
{
    if let Some(cmux_bin) = find_cli_binary(TerminalApp::Cmux, bin_dirs) {
        let primary = build_cmux_cli_spec(&cmux_bin, project_dir, script_path)?;
        if exec(&primary).is_ok() {
            return Ok(());
        }
        // cmux.app may be closed (no live CLI socket yet). Launch cmux.app cleanly
        // via pure `open -a cmux` (without passing the .command file to LaunchServices)
        // and poll until its CLI socket comes up.
        let boot = build_open_app_only_spec("cmux");
        if exec(&boot).is_ok() {
            for _ in 0..max_attempts {
                if !poll_interval.is_zero() {
                    std::thread::sleep(poll_interval);
                }
                if exec(&primary).is_ok() {
                    return Ok(());
                }
            }
        }
    }
    let fallback = build_open_app_spec("cmux", script_path)?;
    exec(&fallback)
}

fn is_terminal_running_from_pgrep_code(code: Option<i32>) -> bool {
    // `pgrep` exits with 1 iff it succeeded and found no matching process.
    // Exit code 0 (process found), >= 2 (error), or None (signal) conservatively
    // assumes Terminal.app is running so we use `open -a Terminal` and never
    // send commands into an existing user window.
    code != Some(1)
}

fn is_terminal_app_running() -> bool {
    match Command::new("pgrep")
        .args(["-q", "-x", "Terminal"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
    {
        Ok(status) => is_terminal_running_from_pgrep_code(status.code()),
        Err(_) => true,
    }
}

fn build_terminal_cold_start_spec(script_path: &Path) -> Result<LaunchCommandSpec> {
    let script_str = path_to_utf8(script_path)?;
    validate_no_control_chars("script_path", script_str)?;
    let shell_cmd = format!("exec /bin/sh {}", posix_shell_quote(script_str));
    Ok(LaunchCommandSpec {
        program: "osascript".to_string(),
        args: vec![
            "-e".to_string(),
            TERMINAL_COLD_START_APPLESCRIPT.to_string(),
            "--".to_string(),
            shell_cmd,
        ],
        detached: false,
    })
}

fn should_fallback_terminal_cold_start_error(err: &anyhow::Error) -> bool {
    // AppleEvent reply timeout (-1712) can occur after Terminal already accepted
    // `do script`; avoid re-submitting the same one-shot `.command` file via `open`.
    !err.to_string().contains("(-1712)")
}

fn launch_terminal_app(script_path: &Path) -> Result<()> {
    launch_terminal_app_with(script_path, is_terminal_app_running, execute_launch_spec)
}

fn launch_terminal_app_with<R, F>(
    script_path: &Path,
    is_running: R,
    mut exec: F,
) -> Result<()>
where
    R: FnOnce() -> bool,
    F: FnMut(&LaunchCommandSpec) -> Result<()>,
{
    if !is_running() {
        let cold_start = build_terminal_cold_start_spec(script_path)?;
        match exec(&cold_start) {
            Ok(()) => return Ok(()),
            Err(err) if !should_fallback_terminal_cold_start_error(&err) => return Err(err),
            Err(_) => {}
        }
    }
    let fallback = build_open_app_spec("Terminal", script_path)?;
    exec(&fallback)
}

fn cmux_workspace_name(project_dir: &str, script_path: &Path) -> String {
    let basename = Path::new(project_dir)
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.chars().filter(|c| !c.is_control()).collect::<String>())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let Some(folder) = basename else {
        return "ModelCat".to_string();
    };
    let tool = script_path
        .file_name()
        .and_then(|s| s.to_str())
        .and_then(|name| {
            let lower = name.to_ascii_lowercase();
            if lower.starts_with("codex-") || lower == "codex.command" {
                Some("Codex")
            } else if lower.starts_with("agy-") || lower == "agy.command" {
                Some("Antigravity")
            } else if lower.starts_with("claude-") || lower == "claude.command" {
                Some("Claude")
            } else {
                None
            }
        });
    match tool {
        Some(prefix) => format!("{prefix}（{folder}）"),
        None => folder,
    }
}

fn build_cmux_cli_spec(
    cmux_bin: &Path,
    project_dir: &str,
    script_path: &Path,
) -> Result<LaunchCommandSpec> {
    let script_str = path_to_utf8(script_path)?;
    let workspace_name = cmux_workspace_name(project_dir, script_path);
    Ok(LaunchCommandSpec {
        program: path_to_utf8(cmux_bin)?.to_string(),
        args: vec![
            "new-workspace".to_string(),
            "--name".to_string(),
            workspace_name,
            "--cwd".to_string(),
            project_dir.to_string(),
            "--focus".to_string(),
            "true".to_string(),
            "--command".to_string(),
            format!("/bin/sh {}", posix_shell_quote(script_str)),
        ],
        detached: false,
    })
}

fn build_open_app_only_spec(app_name: &str) -> LaunchCommandSpec {
    LaunchCommandSpec {
        program: "open".to_string(),
        args: vec!["-a".to_string(), app_name.to_string()],
        detached: false,
    }
}

fn build_open_app_spec(app_name: &str, script_path: &Path) -> Result<LaunchCommandSpec> {
    let script_str = path_to_utf8(script_path)?;
    Ok(LaunchCommandSpec {
        program: "open".to_string(),
        args: vec![
            "-a".to_string(),
            app_name.to_string(),
            script_str.to_string(),
        ],
        detached: false,
    })
}

fn build_terminal_launch_spec(
    terminal: TerminalApp,
    project_dir: &str,
    script_path: &Path,
    bin_dirs: &[&Path],
) -> Result<LaunchCommandSpec> {
    let script_str = path_to_utf8(script_path)?;
    match terminal {
        TerminalApp::Cmux => {
            if let Some(cmux_bin) = find_cli_binary(TerminalApp::Cmux, bin_dirs) {
                build_cmux_cli_spec(&cmux_bin, project_dir, script_path)
            } else {
                build_open_app_spec("cmux", script_path)
            }
        }
        TerminalApp::Ghostty => Ok(LaunchCommandSpec {
            program: "open".to_string(),
            args: vec![
                "-na".to_string(),
                "Ghostty".to_string(),
                "--args".to_string(),
                "-e".to_string(),
                "/bin/sh".to_string(),
                script_str.to_string(),
            ],
            detached: false,
        }),
        TerminalApp::ITerm2 => {
            let shell_cmd = format!("/bin/sh {}", posix_shell_quote(script_str));
            let escaped = applescript_escape(&shell_cmd);
            Ok(LaunchCommandSpec {
                program: "osascript".to_string(),
                args: vec![
                    "-e".to_string(),
                    "tell application \"iTerm2\"".to_string(),
                    "-e".to_string(),
                    "activate".to_string(),
                    "-e".to_string(),
                    format!("create window with default profile command \"{escaped}\""),
                    "-e".to_string(),
                    "end tell".to_string(),
                ],
                detached: false,
            })
        }
        TerminalApp::Warp => build_open_app_spec("Warp", script_path),
        TerminalApp::WezTerm => {
            if let Some(bin) = find_cli_binary(TerminalApp::WezTerm, bin_dirs) {
                Ok(LaunchCommandSpec {
                    program: path_to_utf8(&bin)?.to_string(),
                    args: vec![
                        "start".to_string(),
                        "--cwd".to_string(),
                        project_dir.to_string(),
                        "--".to_string(),
                        "/bin/sh".to_string(),
                        script_str.to_string(),
                    ],
                    detached: true,
                })
            } else {
                Ok(LaunchCommandSpec {
                    program: "open".to_string(),
                    args: vec![
                        "-na".to_string(),
                        "WezTerm".to_string(),
                        "--args".to_string(),
                        "start".to_string(),
                        "--cwd".to_string(),
                        project_dir.to_string(),
                        "--".to_string(),
                        "/bin/sh".to_string(),
                        script_str.to_string(),
                    ],
                    detached: false,
                })
            }
        }
        TerminalApp::Kitty => {
            if let Some(bin) = find_cli_binary(TerminalApp::Kitty, bin_dirs) {
                Ok(LaunchCommandSpec {
                    program: path_to_utf8(&bin)?.to_string(),
                    args: vec![
                        "--directory".to_string(),
                        project_dir.to_string(),
                        "/bin/sh".to_string(),
                        script_str.to_string(),
                    ],
                    detached: true,
                })
            } else {
                Ok(LaunchCommandSpec {
                    program: "open".to_string(),
                    args: vec![
                        "-na".to_string(),
                        "kitty".to_string(),
                        "--args".to_string(),
                        "--directory".to_string(),
                        project_dir.to_string(),
                        "/bin/sh".to_string(),
                        script_str.to_string(),
                    ],
                    detached: false,
                })
            }
        }
        TerminalApp::Terminal => build_open_app_spec("Terminal", script_path),
    }
}

fn execute_launch_spec(spec: &LaunchCommandSpec) -> Result<()> {
    let mut cmd = Command::new(&spec.program);
    cmd.args(&spec.args);

    if spec.detached {
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .with_context(|| format!("无法启动 {}", spec.program))?;
        return Ok(());
    }

    let output = cmd
        .output()
        .with_context(|| format!("无法执行 {}", spec.program))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = stderr.trim();
        if detail.is_empty() {
            bail!(
                "{} exited with status {}",
                spec.program,
                output.status
            );
        } else {
            bail!(
                "{} exited with status {}: {detail}",
                spec.program,
                output.status
            );
        }
    }
    Ok(())
}

fn find_app_bundle(terminal: TerminalApp, app_dirs: &[&Path]) -> Option<PathBuf> {
    for dir in app_dirs {
        for bundle in terminal.app_bundle_names() {
            let candidate = dir.join(bundle);
            if candidate.is_dir() {
                return Some(candidate);
            }
        }
    }
    None
}

fn belongs_to_other_app_bundle(terminal: TerminalApp, candidate: &Path) -> bool {
    for component in candidate.components() {
        let Some(name) = component.as_os_str().to_str() else {
            continue;
        };
        if name.ends_with(".app") {
            let owned = terminal
                .app_bundle_names()
                .iter()
                .any(|bundle| bundle.eq_ignore_ascii_case(name));
            if !owned {
                return true;
            }
        }
    }
    false
}

fn find_cli_binary(terminal: TerminalApp, bin_dirs: &[&Path]) -> Option<PathBuf> {
    for dir in bin_dirs {
        for bin in terminal.cli_binary_names() {
            let candidate = dir.join(bin);
            if candidate.is_file() && !belongs_to_other_app_bundle(terminal, &candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

fn default_app_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from("/Applications"),
        PathBuf::from("/System/Applications"),
        PathBuf::from("/System/Applications/Utilities"),
    ];
    if let Some(home) = std::env::var_os("HOME") {
        let user_apps = PathBuf::from(home).join("Applications");
        if !dirs.contains(&user_apps) {
            dirs.push(user_apps);
        }
    }
    dirs
}

fn default_bin_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(path_var) = std::env::var_os("PATH") {
        for entry in std::env::split_paths(&path_var) {
            if !entry.as_os_str().is_empty() && !dirs.contains(&entry) {
                dirs.push(entry);
            }
        }
    }
    for extra in ["/opt/homebrew/bin", "/usr/local/bin"] {
        let path = PathBuf::from(extra);
        if !dirs.contains(&path) {
            dirs.push(path);
        }
    }
    dirs
}

fn validate_no_control_chars(field: &str, value: &str) -> Result<()> {
    if value.chars().any(char::is_control) {
        bail!("{field} 不能包含控制字符");
    }
    Ok(())
}

fn validate_env_name(name: &str) -> Result<()> {
    let mut bytes = name.bytes();
    let Some(first) = bytes.next() else {
        bail!("启动配置中的环境变量名不能为空");
    };
    if !(first.is_ascii_alphabetic() || first == b'_')
        || !bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        bail!("启动配置包含无效的环境变量名：{name}");
    }
    Ok(())
}

fn toml_escape_basic(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

fn normalize_base_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        bail!("服务地址不能为空");
    }
    let Some((_, after_scheme)) = trimmed.split_once("://") else {
        bail!("服务地址缺少协议头：{trimmed}");
    };
    if after_scheme.is_empty() || after_scheme.starts_with('/') {
        bail!("服务地址缺少主机名：{trimmed}");
    }
    let parsed = Url::parse(trimmed).with_context(|| format!("服务地址无效：{trimmed}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        scheme => bail!("服务地址仅支持 http 或 https：{scheme}"),
    }
    if parsed.host_str().map(str::is_empty).unwrap_or(true) {
        bail!("服务地址缺少主机名：{trimmed}");
    }
    let stripped = trimmed.trim_end_matches('/').to_string();
    let reparsed =
        Url::parse(&stripped).with_context(|| format!("服务地址无效：{stripped}"))?;
    if reparsed.host_str().map(str::is_empty).unwrap_or(true) {
        bail!("服务地址缺少主机名：{stripped}");
    }
    Ok(stripped)
}

fn posix_shell_quote(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('\'');
    for ch in value.chars() {
        if ch == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

fn format_plan_shell_command(
    project_dir: &str,
    env: &BTreeMap<String, String>,
    argv: &[String],
) -> String {
    let mut cmd = format!("cd {} &&", posix_shell_quote(project_dir));
    if argv.first().map(String::as_str) == Some("claude") {
        cmd.push_str(" env -u ANTHROPIC_API_KEY");
    }
    for (key, value) in env {
        cmd.push(' ');
        cmd.push_str(key);
        cmd.push('=');
        cmd.push_str(&posix_shell_quote(value));
    }
    cmd.push(' ');
    cmd.push_str(&format_exec_argv(argv));
    cmd
}

fn format_exec_argv(argv: &[String]) -> String {
    if argv.len() >= 3 && argv[0] == "agy" && argv[1] == "--settings" {
        let mut out = format!("agy --settings {}", posix_shell_quote(&argv[2]));
        let mut idx = 3;
        if argv.len() >= 5 && argv[3] == "--model" {
            out.push_str(&format!(" --model {}", posix_shell_quote(&argv[4])));
            idx = 5;
        }
        if argv.get(idx).map(String::as_str) == Some(AGY_SKIP_PERMISSIONS_ARG) {
            out.push(' ');
            out.push_str(AGY_SKIP_PERMISSIONS_ARG);
            idx += 1;
        }
        for arg in &argv[idx..] {
            out.push(' ');
            out.push_str(&posix_shell_quote(arg));
        }
        out
    } else if argv.len() >= 5 && argv[0] == "codex" && argv[1] == "-c" && argv[3] == "-c" {
        let mut out = format!(
            "codex -c {} -c {}",
            posix_shell_quote(&argv[2]),
            posix_shell_quote(&argv[4]),
        );
        let mut idx = 5;
        if argv.len() >= 7 && argv[5] == "-m" {
            out.push_str(&format!(" -m {}", posix_shell_quote(&argv[6])));
            idx = 7;
        }
        if argv.get(idx).map(String::as_str) == Some(CODEX_SKIP_PERMISSIONS_ARG) {
            out.push(' ');
            out.push_str(CODEX_SKIP_PERMISSIONS_ARG);
            idx += 1;
        }
        for arg in &argv[idx..] {
            out.push(' ');
            out.push_str(&posix_shell_quote(arg));
        }
        out
    } else if argv.first().map(String::as_str) == Some("claude") {
        let mut out = String::from("claude");
        let mut idx = 1;
        if argv.len() >= 3 && argv[1] == "--model" {
            out.push_str(&format!(" --model {}", posix_shell_quote(&argv[2])));
            idx = 3;
        }
        if argv.get(idx).map(String::as_str) == Some(CLAUDE_SKIP_PERMISSIONS_ARG) {
            out.push(' ');
            out.push_str(CLAUDE_SKIP_PERMISSIONS_ARG);
            idx += 1;
        }
        for arg in &argv[idx..] {
            out.push(' ');
            out.push_str(&posix_shell_quote(arg));
        }
        out
    } else {
        argv.iter()
            .map(|a| posix_shell_quote(a))
            .collect::<Vec<_>>()
            .join(" ")
    }
}

fn applescript_escape(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

fn path_to_utf8(path: &Path) -> Result<&str> {
    path.to_str()
        .ok_or_else(|| anyhow!("路径编码无效：{}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(prefix: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
            fs::create_dir_all(&dir).expect("create temp test dir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn terminal_app_serde_and_from_str() {
        let cases = [
            (TerminalApp::Cmux, "cmux", "cmux"),
            (TerminalApp::Ghostty, "ghostty", "Ghostty"),
            (TerminalApp::ITerm2, "iterm2", "iTerm2"),
            (TerminalApp::Warp, "warp", "Warp"),
            (TerminalApp::WezTerm, "wezterm", "WezTerm"),
            (TerminalApp::Kitty, "kitty", "Kitty"),
            (TerminalApp::Terminal, "terminal", "Terminal.app"),
        ];

        for (variant, expected_id, expected_display) in cases {
            assert_eq!(variant.as_str(), expected_id);
            assert_eq!(variant.to_string(), expected_id);
            assert_eq!(variant.display_name(), expected_display);
            assert_eq!(TerminalApp::from_str(expected_id).unwrap(), variant);
            assert_eq!(
                TerminalApp::from_str(&expected_id.to_ascii_uppercase()).unwrap(),
                variant
            );
            let encoded = serde_json::to_string(&variant).unwrap();
            assert_eq!(encoded, format!("\"{expected_id}\""));
            let decoded: TerminalApp = serde_json::from_str(&encoded).unwrap();
            assert_eq!(decoded, variant);
        }

        // Verify serde kebab-case aliases and common FromStr aliases.
        assert_eq!(
            serde_json::from_str::<TerminalApp>("\"i-term2\"").unwrap(),
            TerminalApp::ITerm2
        );
        assert_eq!(
            serde_json::from_str::<TerminalApp>("\"wez-term\"").unwrap(),
            TerminalApp::WezTerm
        );
        assert_eq!(TerminalApp::from_str("iTerm").unwrap(), TerminalApp::ITerm2);
        assert_eq!(
            TerminalApp::from_str("Terminal.app").unwrap(),
            TerminalApp::Terminal
        );
        assert!(TerminalApp::from_str("unknown-term").is_err());
    }

    #[test]
    fn detects_all_seven_terminals_in_priority_order() {
        let root = TempDirGuard::new("agy-detect-all");
        let apps = root.path().join("Applications");
        let utils = root.path().join("Utilities");
        let bins = root.path().join("bin");
        fs::create_dir_all(&apps).unwrap();
        fs::create_dir_all(&utils).unwrap();
        fs::create_dir_all(&bins).unwrap();

        fs::create_dir_all(apps.join("cmux.app")).unwrap();
        fs::create_dir_all(apps.join("Ghostty.app")).unwrap();
        fs::create_dir_all(apps.join("iTerm.app")).unwrap();
        fs::create_dir_all(apps.join("Warp.app")).unwrap();
        fs::create_dir_all(apps.join("WezTerm.app")).unwrap();
        fs::create_dir_all(apps.join("kitty.app")).unwrap();
        fs::create_dir_all(utils.join("Terminal.app")).unwrap();

        let detected = detect_terminals_in(&[apps.as_path(), utils.as_path()], &[bins.as_path()]);
        let ids: Vec<TerminalApp> = detected.iter().map(|t| t.id).collect();
        assert_eq!(
            ids,
            vec![
                TerminalApp::Cmux,
                TerminalApp::Ghostty,
                TerminalApp::ITerm2,
                TerminalApp::Warp,
                TerminalApp::WezTerm,
                TerminalApp::Kitty,
                TerminalApp::Terminal,
            ]
        );
        for item in &detected {
            assert!(item.available, "expected {} to be available", item.name);
            assert!(item.path.is_some());
            assert!(item.supports_direct_launch);
        }
        assert_eq!(default_preferred_terminal(&detected), TerminalApp::Cmux);

        // Removing cmux should promote Ghostty as default preferred terminal.
        fs::remove_dir_all(apps.join("cmux.app")).unwrap();
        let without_cmux =
            detect_terminals_in(&[apps.as_path(), utils.as_path()], &[bins.as_path()]);
        assert!(!without_cmux[0].available);
        assert_eq!(
            default_preferred_terminal(&without_cmux),
            TerminalApp::Ghostty
        );

        // Empty directories should mark all unavailable and fall back to Terminal.app.
        let empty = root.path().join("empty");
        fs::create_dir_all(&empty).unwrap();
        let none = detect_terminals_in(&[empty.as_path()], &[empty.as_path()]);
        assert!(none.iter().all(|t| !t.available && t.path.is_none()));
        assert_eq!(default_preferred_terminal(&none), TerminalApp::Terminal);
    }

    #[test]
    fn detects_cli_binaries_when_app_bundles_absent() {
        let root = TempDirGuard::new("agy-detect-bin");
        let empty_apps = root.path().join("apps");
        let bins = root.path().join("bin");
        fs::create_dir_all(&empty_apps).unwrap();
        fs::create_dir_all(&bins).unwrap();

        fs::write(bins.join("cmux"), b"#!/bin/sh\n").unwrap();
        fs::write(bins.join("wezterm"), b"#!/bin/sh\n").unwrap();
        fs::write(bins.join("kitty"), b"#!/bin/sh\n").unwrap();

        let detected = detect_terminals_in(&[empty_apps.as_path()], &[bins.as_path()]);
        let by_id = |id: TerminalApp| detected.iter().find(|t| t.id == id).unwrap();

        assert!(by_id(TerminalApp::Cmux).available);
        assert_eq!(
            by_id(TerminalApp::Cmux).path.as_deref(),
            Some(bins.join("cmux").to_str().unwrap())
        );
        assert!(!by_id(TerminalApp::Ghostty).available);
        assert!(!by_id(TerminalApp::ITerm2).available);
        assert!(!by_id(TerminalApp::Warp).available);
        assert!(by_id(TerminalApp::WezTerm).available);
        assert!(by_id(TerminalApp::Kitty).available);
        assert!(!by_id(TerminalApp::Terminal).available);
        assert_eq!(default_preferred_terminal(&detected), TerminalApp::Cmux);
    }

    #[test]
    fn build_launch_plan_escapes_spaces_and_single_quotes_and_masks_key() {
        let root = TempDirGuard::new("agy-plan");
        let project = root.path().join("my 'dev' proj");
        fs::create_dir_all(&project).unwrap();

        let secret = "mc-secret-'key'-12345";
        let plan = build_launch_plan(
            &project,
            "http://127.0.0.1:19701///",
            secret,
            Some("gemini-2.5-pro"),
            &["--prompt".to_string(), "hello 'world'".to_string()],
        )
        .unwrap();

        assert_eq!(plan.base_url, "http://127.0.0.1:19701");
        assert_eq!(plan.project_dir, project.to_str().unwrap());

        // Validate ephemeral --settings JSON.
        let parsed: serde_json::Value = serde_json::from_str(&plan.settings_json).unwrap();
        assert_eq!(
            parsed,
            serde_json::json!({
                "modelProvider": "gemini",
                "model": "gemini-2.5-pro"
            })
        );
        assert_eq!(
            plan.settings_json,
            r#"{"modelProvider":"gemini","model":"gemini-2.5-pro"}"#
        );

        assert_eq!(
            plan.env.get("GEMINI_API_KEY").map(String::as_str),
            Some(secret)
        );
        assert_eq!(
            plan.env.get("GOOGLE_GEMINI_BASE_URL").map(String::as_str),
            Some("http://127.0.0.1:19701")
        );
        assert_eq!(
            plan.argv,
            vec![
                "agy",
                "--settings",
                r#"{"modelProvider":"gemini","model":"gemini-2.5-pro"}"#,
                "--model",
                "gemini-2.5-pro",
                "--prompt",
                "hello 'world'",
            ]
        );

        // Verify POSIX single-quote escaping on path, secret, and extra args.
        let expected_quoted_dir = posix_shell_quote(project.to_str().unwrap());
        assert!(expected_quoted_dir.contains("my '\\''dev'\\'' proj"));
        assert!(plan
            .shell_command
            .starts_with(&format!("cd {expected_quoted_dir} && ")));
        assert!(plan
            .shell_command
            .contains("GEMINI_API_KEY='mc-secret-'\\''key'\\''-12345'"));
        assert!(plan
            .shell_command
            .contains("GOOGLE_GEMINI_BASE_URL='http://127.0.0.1:19701'"));
        assert!(plan.shell_command.contains(
            r#"agy --settings '{"modelProvider":"gemini","model":"gemini-2.5-pro"}' --model 'gemini-2.5-pro'"#
        ));
        assert!(plan
            .shell_command
            .ends_with(" '--prompt' 'hello '\\''world'\\'''"));

        // Display command must mask the API key and NEVER leak any part of it.
        assert!(plan.display_command.contains("GEMINI_API_KEY='••••'"));
        assert!(!plan.display_command.contains(secret));
        assert!(!plan.display_command.contains("mc-secret"));
    }

    #[test]
    fn build_launch_plan_omits_model_when_none_or_blank() {
        let root = TempDirGuard::new("agy-plan-nomodel");
        for model in [None, Some(""), Some("   ")] {
            let plan = build_launch_plan(
                root.path(),
                "https://gateway.example.com/",
                "test-api-key",
                model,
                &[],
            )
            .unwrap();
            assert_eq!(plan.base_url, "https://gateway.example.com");
            assert_eq!(plan.settings_json, r#"{"modelProvider":"gemini"}"#);
            assert_eq!(
                plan.argv,
                vec!["agy", "--settings", r#"{"modelProvider":"gemini"}"#]
            );
            assert!(!plan.argv.iter().any(|a| a == "--model"));
            assert!(!plan.shell_command.contains("--model"));
            assert!(!plan.display_command.contains("--model"));
        }
    }

    #[test]
    fn build_launch_plan_passes_model_cli_flag_when_selected_and_omits_when_none() {
        let root = TempDirGuard::new("agy-plan-model-flag");

        let bare = build_launch_plan(
            root.path(),
            "http://127.0.0.1:19701",
            "sk-agy-flag",
            Some("gemini-4-neon"),
            &[],
        )
        .unwrap();
        assert_eq!(
            bare.argv,
            vec![
                "agy",
                "--settings",
                r#"{"modelProvider":"gemini","model":"gemini-4-neon"}"#,
                "--model",
                "gemini-4-neon",
            ]
        );
        assert!(bare.shell_command.ends_with(
            r#" agy --settings '{"modelProvider":"gemini","model":"gemini-4-neon"}' --model 'gemini-4-neon'"#
        ));
        assert!(bare.display_command.ends_with(
            r#" agy --settings '{"modelProvider":"gemini","model":"gemini-4-neon"}' --model 'gemini-4-neon'"#
        ));

        let scoped = build_launch_plan(
            root.path(),
            "http://127.0.0.1:19701",
            "sk-agy-flag",
            Some("my/gemini-4-neon"),
            &[],
        )
        .unwrap();
        assert_eq!(scoped.base_url, "http://127.0.0.1:19701/r/my");
        assert_eq!(
            scoped.argv,
            vec![
                "agy",
                "--settings",
                r#"{"modelProvider":"gemini","model":"gemini-4-neon"}"#,
                "--model",
                "gemini-4-neon",
            ]
        );
        assert!(!scoped.shell_command.contains("--model 'my/"));

        let none_plan = build_launch_plan(
            root.path(),
            "http://127.0.0.1:19701",
            "sk-agy-flag",
            None,
            &[],
        )
        .unwrap();
        assert_eq!(
            none_plan.argv,
            vec!["agy", "--settings", r#"{"modelProvider":"gemini"}"#]
        );
        assert!(!none_plan.shell_command.contains("--model"));
        assert!(!none_plan.display_command.contains("--model"));
    }

    #[test]
    fn build_launch_plan_rejects_invalid_inputs_and_control_chars() {
        let root = TempDirGuard::new("agy-plan-invalid");
        let missing = root.path().join("does-not-exist");
        let file = root.path().join("not-a-dir.txt");
        fs::write(&file, b"hello").unwrap();

        // Missing / non-directory project_dir.
        assert!(build_launch_plan(&missing, "http://127.0.0.1:19701", "k", None, &[]).is_err());
        assert!(build_launch_plan(&file, "http://127.0.0.1:19701", "k", None, &[]).is_err());

        // Invalid base_url schemes / missing host / empty.
        for bad_url in [
            "",
            "   ",
            "ftp://127.0.0.1:19701",
            "javascript:alert(1)",
            "not-a-url",
            "http:///no-host",
        ] {
            assert!(
                build_launch_plan(root.path(), bad_url, "k", None, &[]).is_err(),
                "expected base_url '{bad_url}' to be rejected"
            );
        }

        // Empty API key.
        assert!(build_launch_plan(root.path(), "http://127.0.0.1:19701", "", None, &[]).is_err());
        assert!(
            build_launch_plan(root.path(), "http://127.0.0.1:19701", "   ", None, &[]).is_err()
        );

        // Control chars (\n, \r, \0) rejected in every string input.
        for bad in ["foo\nbar", "foo\rbar", "foo\0bar"] {
            assert!(
                build_launch_plan(Path::new(bad), "http://127.0.0.1:19701", "k", None, &[])
                    .is_err()
            );
            assert!(build_launch_plan(
                root.path(),
                &format!("http://127.0.0.1:19701/{bad}"),
                "k",
                None,
                &[]
            )
            .is_err());
            assert!(build_launch_plan(
                root.path(),
                "http://127.0.0.1:19701",
                bad,
                None,
                &[]
            )
            .is_err());
            assert!(build_launch_plan(
                root.path(),
                "http://127.0.0.1:19701",
                "k",
                Some(bad),
                &[]
            )
            .is_err());
            assert!(build_launch_plan(
                root.path(),
                "http://127.0.0.1:19701",
                "k",
                None,
                &[bad.to_string()]
            )
            .is_err());
        }
    }

    #[test]
    fn write_ephemeral_script_sets_0700_and_contains_self_delete() {
        let root = TempDirGuard::new("agy-script");
        let project = root.path().join("my 'dev' proj");
        let launchers = root.path().join("launchers");
        fs::create_dir_all(&project).unwrap();

        let plan = build_launch_plan(
            &project,
            "http://127.0.0.1:19701/",
            "sk-local-secret",
            Some("gemini-2.5-pro"),
            &["--verbose".to_string()],
        )
        .unwrap();

        let script = write_ephemeral_script(&launchers, &plan).unwrap();
        assert!(script.is_file());
        assert_eq!(script.extension().and_then(|s| s.to_str()), Some("command"));

        #[cfg(unix)]
        {
            let mode = fs::metadata(&script).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o700, "ephemeral script must be 0700, got {:o}", mode);
        }

        let content = fs::read_to_string(&script).unwrap();
        assert!(content.starts_with("#!/bin/sh\n"));
        assert!(content.contains("trap 'rm -f -- \"$0\"' EXIT\n"));
        assert!(content.contains(&format!(
            "cd {}\n",
            posix_shell_quote(project.to_str().unwrap())
        )));
        assert!(content.contains("export GEMINI_API_KEY='sk-local-secret'\n"));
        assert!(content.contains("export GOOGLE_GEMINI_BASE_URL='http://127.0.0.1:19701'\n"));
        assert!(content.contains("(sleep 3 && rm -f -- \"$0\") >/dev/null 2>&1 &\n"));
        assert!(!content.contains("\nrm -f -- \"$0\"\n"));
        assert!(content.contains(
            "exec agy --settings '{\"modelProvider\":\"gemini\",\"model\":\"gemini-2.5-pro\"}' --model 'gemini-2.5-pro' '--verbose'\n"
        ));

        // Confirm generated script has valid POSIX /bin/sh syntax.
        #[cfg(unix)]
        {
            let status = Command::new("/bin/sh")
                .arg("-n")
                .arg(&script)
                .status()
                .expect("run /bin/sh -n");
            assert!(status.success(), "ephemeral script failed /bin/sh -n check");
        }
    }

    #[test]
    fn never_touches_global_agy_settings_json() {
        let _home_lock = crate::codex_catalog::HOME_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let root = TempDirGuard::new("agy-sentinel-home");
        let fake_home = root.path().join("home");
        let settings_dir = fake_home.join(".gemini").join("antigravity-cli");
        let settings_file = settings_dir.join("settings.json");
        let project = root.path().join("repo");
        let launchers = root.path().join("launchers");

        fs::create_dir_all(&settings_dir).unwrap();
        fs::create_dir_all(&project).unwrap();

        let sentinel = br#"{"sentinel":true,"modelProvider":"original"}"#;
        fs::write(&settings_file, sentinel).unwrap();
        let before_meta = fs::metadata(&settings_file).unwrap();
        let before_mtime = before_meta.modified().unwrap();

        let original_home = std::env::var_os("HOME");
        std::env::set_var("HOME", &fake_home);

        let result = (|| -> Result<()> {
            let plan = build_launch_plan(
                &project,
                "http://127.0.0.1:19701",
                "ephemeral-key-999",
                Some("gemini-2.5-pro"),
                &[],
            )?;
            let _script = write_ephemeral_script(&launchers, &plan)?;
            Ok(())
        })();

        if let Some(prev) = original_home {
            std::env::set_var("HOME", prev);
        } else {
            std::env::remove_var("HOME");
        }

        result.unwrap();

        let after_bytes = fs::read(&settings_file).unwrap();
        let after_mtime = fs::metadata(&settings_file).unwrap().modified().unwrap();
        assert_eq!(
            after_bytes.as_slice(),
            sentinel,
            "global ~/.gemini/antigravity-cli/settings.json must remain byte-for-byte untouched"
        );
        assert_eq!(after_mtime, before_mtime);
    }

    #[test]
    fn terminal_launch_specs_cover_all_seven_terminals() {
        let root = TempDirGuard::new("agy-specs");
        let bins = root.path().join("bin");
        fs::create_dir_all(&bins).unwrap();
        fs::write(bins.join("cmux"), b"").unwrap();
        fs::write(bins.join("wezterm"), b"").unwrap();
        fs::write(bins.join("kitty"), b"").unwrap();

        let script = root.path().join("agy-test \"quoted\".command");
        let project = "/tmp/my 'dev' proj";

        let cmux = build_terminal_launch_spec(TerminalApp::Cmux, project, &script, &[&bins]).unwrap();
        assert_eq!(cmux.program, bins.join("cmux").to_str().unwrap());
        assert_eq!(
            cmux.args[0..7],
            [
                "new-workspace",
                "--name",
                "Antigravity（my 'dev' proj）",
                "--cwd",
                project,
                "--focus",
                "true"
            ]
        );
        assert_eq!(cmux.args[7], "--command");

        let ghostty =
            build_terminal_launch_spec(TerminalApp::Ghostty, project, &script, &[&bins]).unwrap();
        assert_eq!(ghostty.program, "open");
        assert_eq!(ghostty.args[0..4], ["-na", "Ghostty", "--args", "-e"]);

        let iterm =
            build_terminal_launch_spec(TerminalApp::ITerm2, project, &script, &[&bins]).unwrap();
        assert_eq!(iterm.program, "osascript");
        assert!(iterm.args.iter().any(|a| a.contains("iTerm2")));
        assert!(iterm
            .args
            .iter()
            .any(|a| a.contains("\\\"quoted\\\"")));

        let warp =
            build_terminal_launch_spec(TerminalApp::Warp, project, &script, &[&bins]).unwrap();
        assert_eq!(warp.program, "open");
        assert_eq!(warp.args[0..2], ["-a", "Warp"]);

        let wezterm =
            build_terminal_launch_spec(TerminalApp::WezTerm, project, &script, &[&bins]).unwrap();
        assert_eq!(wezterm.program, bins.join("wezterm").to_str().unwrap());
        assert!(wezterm.detached);
        assert_eq!(wezterm.args[0..3], ["start", "--cwd", project]);

        let kitty =
            build_terminal_launch_spec(TerminalApp::Kitty, project, &script, &[&bins]).unwrap();
        assert_eq!(kitty.program, bins.join("kitty").to_str().unwrap());
        assert!(kitty.detached);
        assert_eq!(kitty.args[0..2], ["--directory", project]);

        let terminal =
            build_terminal_launch_spec(TerminalApp::Terminal, project, &script, &[&bins]).unwrap();
        assert_eq!(terminal.program, "open");
        assert_eq!(terminal.args[0..2], ["-a", "Terminal"]);
    }

    #[cfg(unix)]
    #[test]
    fn ephemeral_script_executes_with_env_args_and_self_deletes() {
        let root = TempDirGuard::new("agy-exec-e2e");
        let project = root.path().join("my 'dev' proj");
        let launchers = root.path().join("launchers");
        let fake_bin = root.path().join("fake-bin");
        let capture = root.path().join("captured.txt");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(&fake_bin).unwrap();

        let fake_agy = fake_bin.join("agy");
        let fake_agy_body = format!(
            "#!/bin/sh\n\
             {{\n\
               printf 'PWD=%s\\n' \"$(pwd -P)\"\n\
               printf 'KEY=%s\\n' \"$GEMINI_API_KEY\"\n\
               printf 'URL=%s\\n' \"$GOOGLE_GEMINI_BASE_URL\"\n\
               printf 'ARGC=%s\\n' \"$#\"\n\
               for arg in \"$@\"; do\n\
                 printf 'ARG=%s\\n' \"$arg\"\n\
               done\n\
             }} > {out}\n",
            out = posix_shell_quote(capture.to_str().unwrap())
        );
        fs::write(&fake_agy, fake_agy_body).unwrap();
        fs::set_permissions(&fake_agy, fs::Permissions::from_mode(0o700)).unwrap();

        let secret = "sk-live-'quote'-xyz";
        let plan = build_launch_plan(
            &project,
            "http://127.0.0.1:19701/",
            secret,
            Some("gemini-2.5-pro"),
            &["--prompt".to_string(), "hello 'world'".to_string()],
        )
        .unwrap();
        let script = write_ephemeral_script(&launchers, &plan).unwrap();
        assert!(script.exists());

        let path_env = format!(
            "{}:{}",
            fake_bin.display(),
            std::env::var("PATH").unwrap_or_default()
        );
        let status = Command::new("/bin/sh")
            .arg(&script)
            .env("PATH", path_env)
            .status()
            .expect("execute ephemeral script");
        assert!(status.success());

        // Script uses a delayed background self-delete so LaunchServices/Finder handoff
        // never races with immediate unlink; verify it stays intact briefly and removes itself.
        let deadline = std::time::Instant::now() + Duration::from_secs(6);
        while script.exists() && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(
            !script.exists(),
            "ephemeral script should have removed itself after delayed cleanup"
        );

        let captured = fs::read_to_string(&capture).unwrap();
        let canonical_project = fs::canonicalize(&project).unwrap();
        assert!(captured.contains(&format!("PWD={}\n", canonical_project.display())));
        assert!(captured.contains(&format!("KEY={secret}\n")));
        assert!(captured.contains("URL=http://127.0.0.1:19701\n"));
        assert!(captured.contains("ARGC=6\n"));
        assert!(captured.contains("ARG=--settings\n"));
        assert!(
            captured.contains("ARG={\"modelProvider\":\"gemini\",\"model\":\"gemini-2.5-pro\"}\n")
        );
        assert!(captured.contains("ARG=--model\n"));
        assert!(captured.contains("ARG=gemini-2.5-pro\n"));
        assert!(captured.contains("ARG=--prompt\n"));
        assert!(captured.contains("ARG=hello 'world'\n"));
    }

    #[test]
    fn build_codex_launch_plan_escapes_masks_key_and_includes_provider_and_model() {
        let root = TempDirGuard::new("codex-plan");
        let project = root.path().join("my 'codex' repo");
        fs::create_dir_all(&project).unwrap();

        let secret = "mc-codex-'secret'-98765";
        let plan = build_codex_launch_plan(
            &project,
            "http://127.0.0.1:19701///",
            secret,
            Some("gpt-5.4"),
            &["--search".to_string(), "fix 'bug'".to_string()],
        )
        .unwrap();

        assert_eq!(plan.base_url, "http://127.0.0.1:19701");
        assert_eq!(plan.project_dir, project.to_str().unwrap());
        assert_eq!(plan.env.len(), 1);
        assert_eq!(
            plan.env.get("MODELCAT_API_KEY").map(String::as_str),
            Some(secret)
        );
        assert_eq!(
            plan.argv,
            vec![
                "codex",
                "-c",
                "model_provider=\"modelcat\"",
                "-c",
                "model_providers.modelcat={ name=\"ModelCat\", base_url=\"http://127.0.0.1:19701/v1\", env_key=\"MODELCAT_API_KEY\", wire_api=\"responses\" }",
                "-m",
                "gpt-5.4",
                "--search",
                "fix 'bug'",
            ]
        );

        let expected_dir = posix_shell_quote(project.to_str().unwrap());
        assert!(plan.shell_command.starts_with(&format!("cd {expected_dir} && ")));
        assert!(plan
            .shell_command
            .contains("MODELCAT_API_KEY='mc-codex-'\\''secret'\\''-98765'"));
        assert!(plan.shell_command.contains(
            "codex -c 'model_provider=\"modelcat\"' -c 'model_providers.modelcat={ name=\"ModelCat\", base_url=\"http://127.0.0.1:19701/v1\", env_key=\"MODELCAT_API_KEY\", wire_api=\"responses\" }' -m 'gpt-5.4' '--search' 'fix '\\''bug'\\'''"
        ));

        // Display command masks the secret and NEVER leaks any part of api_key.
        assert!(plan.display_command.contains("MODELCAT_API_KEY='••••'"));
        assert!(!plan.display_command.contains(secret));
        assert!(!plan.display_command.contains("mc-codex"));
        assert!(!plan.settings_json.contains(secret));
    }

    #[test]
    fn build_codex_launch_plan_omits_model_when_none_or_blank_and_rejects_invalid_inputs() {
        let root = TempDirGuard::new("codex-plan-nomodel");
        for model in [None, Some(""), Some("   ")] {
            let plan = build_codex_launch_plan(
                root.path(),
                "https://gateway.example.com/",
                "codex-key",
                model,
                &[],
            )
            .unwrap();
            assert_eq!(plan.base_url, "https://gateway.example.com");
            assert!(!plan.argv.iter().any(|a| a == "-m"));
            assert_eq!(plan.argv.len(), 5);
            assert!(plan.shell_command.contains("base_url=\"https://gateway.example.com/v1\""));
        }

        let missing = root.path().join("nope");
        assert!(build_codex_launch_plan(&missing, "http://127.0.0.1:19701", "k", None, &[]).is_err());
        assert!(build_codex_launch_plan(root.path(), "http://127.0.0.1:19701", "  ", None, &[]).is_err());
        assert!(build_codex_launch_plan(root.path(), "ftp://127.0.0.1:19701", "k", None, &[]).is_err());
        assert!(build_codex_launch_plan(root.path(), "http://127.0.0.1:19701", "k\n", None, &[]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn ephemeral_script_executes_codex_plan_and_never_touches_codex_config_toml() {
        let _home_lock = crate::codex_catalog::HOME_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let root = TempDirGuard::new("codex-exec-e2e");
        let fake_home = root.path().join("home");
        let codex_dir = fake_home.join(".codex");
        let config_file = codex_dir.join("config.toml");
        let project = root.path().join("codex 'proj'");
        let launchers = root.path().join("launchers");
        let fake_bin = root.path().join("fake-bin");
        let capture = root.path().join("captured.txt");
        fs::create_dir_all(&codex_dir).unwrap();
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(&fake_bin).unwrap();

        let sentinel = b"model_provider = \"openai\"\n";
        fs::write(&config_file, sentinel).unwrap();

        let fake_codex = fake_bin.join("codex");
        let fake_codex_body = format!(
            "#!/bin/sh\n\
             {{\n\
               printf 'PWD=%s\\n' \"$(pwd -P)\"\n\
               printf 'KEY=%s\\n' \"$MODELCAT_API_KEY\"\n\
               printf 'ARGC=%s\\n' \"$#\"\n\
               for arg in \"$@\"; do\n\
                 printf 'ARG=%s\\n' \"$arg\"\n\
               done\n\
             }} > {out}\n",
            out = posix_shell_quote(capture.to_str().unwrap())
        );
        fs::write(&fake_codex, fake_codex_body).unwrap();
        fs::set_permissions(&fake_codex, fs::Permissions::from_mode(0o700)).unwrap();

        let original_home = std::env::var_os("HOME");
        std::env::set_var("HOME", &fake_home);

        let secret = "sk-codex-'quote'-42";
        let run_res = (|| -> Result<(PathBuf, std::process::ExitStatus)> {
            let plan = build_codex_launch_plan(
                &project,
                "http://127.0.0.1:19701/",
                secret,
                Some("gpt-5.4"),
                &["--full-auto".to_string()],
            )?;
            let script = write_ephemeral_script(&launchers, &plan)?;
            let mode = fs::metadata(&script)?.permissions().mode() & 0o777;
            assert_eq!(mode, 0o700);
            assert!(
                script
                    .file_name()
                    .and_then(|s| s.to_str())
                    .is_some_and(|n| n.starts_with("codex-") && n.ends_with(".command"))
            );
            let syntax = Command::new("/bin/sh").arg("-n").arg(&script).status()?;
            assert!(syntax.success());

            let path_env = format!(
                "{}:{}",
                fake_bin.display(),
                std::env::var("PATH").unwrap_or_default()
            );
            let status = Command::new("/bin/sh")
                .arg(&script)
                .env("PATH", path_env)
                .status()?;
            Ok((script, status))
        })();

        if let Some(prev) = original_home {
            std::env::set_var("HOME", prev);
        } else {
            std::env::remove_var("HOME");
        }

        let (script, status) = run_res.unwrap();
        assert!(status.success());
        let deadline = std::time::Instant::now() + Duration::from_secs(6);
        while script.exists() && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(!script.exists(), "ephemeral codex script must self-delete");
        assert_eq!(
            fs::read(&config_file).unwrap().as_slice(),
            sentinel,
            "~/.codex/config.toml must remain untouched"
        );

        let captured = fs::read_to_string(&capture).unwrap();
        let canonical_project = fs::canonicalize(&project).unwrap();
        assert!(captured.contains(&format!("PWD={}\n", canonical_project.display())));
        assert!(captured.contains(&format!("KEY={secret}\n")));
        assert!(captured.contains("ARGC=7\n"));
        assert!(captured.contains("ARG=-c\n"));
        assert!(captured.contains("ARG=model_provider=\"modelcat\"\n"));
        assert!(captured.contains(
            "ARG=model_providers.modelcat={ name=\"ModelCat\", base_url=\"http://127.0.0.1:19701/v1\", env_key=\"MODELCAT_API_KEY\", wire_api=\"responses\" }\n"
        ));
        assert!(captured.contains("ARG=-m\n"));
        assert!(captured.contains("ARG=gpt-5.4\n"));
        assert!(captured.contains("ARG=--full-auto\n"));
    }

    #[test]
    fn detect_terminals_ignores_ghostty_bundled_inside_cmux_app() {
        let dir = TempDirGuard::new("cmux-ghostty-isolation");
        let apps = dir.path().join("Applications");
        let cmux_bin = apps.join("cmux.app/Contents/Resources/bin");
        fs::create_dir_all(&cmux_bin).unwrap();
        fs::write(cmux_bin.join("cmux"), b"#!/bin/sh\n").unwrap();
        fs::write(cmux_bin.join("ghostty"), b"#!/bin/sh\n").unwrap();

        let detected = detect_terminals_in(&[&apps], &[&cmux_bin]);
        let cmux = detected.iter().find(|t| t.id == TerminalApp::Cmux).unwrap();
        let ghostty = detected.iter().find(|t| t.id == TerminalApp::Ghostty).unwrap();
        assert!(cmux.available, "cmux.app should be detected");
        assert!(
            !ghostty.available,
            "ghostty binary bundled inside cmux.app must NOT mark Ghostty as installed"
        );
    }

    #[test]
    fn cmux_cold_boot_opens_app_without_script_and_polls_focus_workspace() {
        let root = TempDirGuard::new("cmux-cold-boot");
        let bins = root.path().join("bin");
        fs::create_dir_all(&bins).unwrap();
        let cmux_bin = bins.join("cmux");
        fs::write(&cmux_bin, b"#!/bin/sh\n").unwrap();
        let script = root.path().join("agy-cold.command");
        fs::write(&script, b"#!/bin/sh\n").unwrap();
        let project = "/tmp/cmux-project";

        // 1. Cold-boot succeeds on 3rd poll after pure `open -a cmux`.
        let mut calls: Vec<LaunchCommandSpec> = Vec::new();
        let mut primary_calls = 0usize;
        let res = launch_cmux_with(
            project,
            &script,
            &[bins.as_path()],
            |spec| {
                calls.push(spec.clone());
                if spec.program == "open" {
                    return Ok(());
                }
                primary_calls += 1;
                if primary_calls >= 3 {
                    Ok(())
                } else {
                    bail!("socket not ready")
                }
            },
            Duration::ZERO,
            5,
        );
        assert!(res.is_ok());
        assert_eq!(calls.len(), 4);
        assert_eq!(calls[0].program, cmux_bin.to_str().unwrap());
        assert_eq!(
            calls[0].args[0..7],
            [
                "new-workspace",
                "--name",
                "Antigravity（cmux-project）",
                "--cwd",
                project,
                "--focus",
                "true"
            ]
        );
        // Boot call MUST be pure `open -a cmux` with NO script path argument.
        assert_eq!(calls[1].program, "open");
        assert_eq!(calls[1].args, vec!["-a", "cmux"]);
        assert_eq!(calls[2].program, cmux_bin.to_str().unwrap());
        assert_eq!(calls[3].program, cmux_bin.to_str().unwrap());

        // 2. If polling times out, falls back to `open -a cmux <script>`.
        let mut fallback_calls: Vec<LaunchCommandSpec> = Vec::new();
        let res = launch_cmux_with(
            project,
            &script,
            &[bins.as_path()],
            |spec| {
                fallback_calls.push(spec.clone());
                if spec.program == "open" {
                    Ok(())
                } else {
                    bail!("socket still unavailable")
                }
            },
            Duration::ZERO,
            2,
        );
        assert!(res.is_ok());
        assert_eq!(fallback_calls.len(), 5);
        assert_eq!(fallback_calls[1].args, vec!["-a", "cmux"]);
        assert_eq!(
            fallback_calls[4].args,
            vec!["-a", "cmux", script.to_str().unwrap()]
        );
    }

    #[test]
    fn sweep_stale_ephemeral_scripts_cleans_only_expired_command_files() {
        let root = TempDirGuard::new("agy-sweep");
        let stale = root.path().join("old.command");
        let keep_other = root.path().join("notes.txt");
        fs::write(&stale, b"#!/bin/sh\n").unwrap();
        fs::write(&keep_other, b"keep").unwrap();

        // Zero max_age sweeps *.command immediately while leaving non-.command files alone.
        sweep_stale_ephemeral_scripts(root.path(), Duration::ZERO);
        assert!(!stale.exists(), "expired .command file should be swept");
        assert!(keep_other.exists(), "non-.command file must remain untouched");

        // Fresh .command file is preserved under the 1-hour threshold.
        let fresh = root.path().join("fresh.command");
        fs::write(&fresh, b"#!/bin/sh\n").unwrap();
        sweep_stale_ephemeral_scripts(root.path(), STALE_EPHEMERAL_SCRIPT_MAX_AGE);
        assert!(fresh.exists(), "fresh .command file should not be swept");
    }

    #[test]
    fn build_cmux_cli_spec_sets_readable_workspace_name_with_fallback() {
        let cmux_bin = Path::new("/Applications/cmux.app/Contents/Resources/bin/cmux");

        let codex_spec = build_cmux_cli_spec(
            cmux_bin,
            "/Users/creek/Downloads",
            Path::new("/tmp/codex-1234.command"),
        )
        .unwrap();
        assert_eq!(
            codex_spec.args[0..3],
            ["new-workspace", "--name", "Codex（Downloads）"]
        );

        let agy_spec = build_cmux_cli_spec(
            cmux_bin,
            "/Volumes/Lexar SSD/Dev/modelcat/repo",
            Path::new("/tmp/agy-5678.command"),
        )
        .unwrap();
        assert_eq!(
            agy_spec.args[0..3],
            ["new-workspace", "--name", "Antigravity（repo）"]
        );

        let claude_spec = build_cmux_cli_spec(
            cmux_bin,
            "/Volumes/Lexar SSD/Dev/modelcat/repo",
            Path::new("/tmp/claude-4321.command"),
        )
        .unwrap();
        assert_eq!(
            claude_spec.args[0..3],
            ["new-workspace", "--name", "Claude（repo）"]
        );

        let generic_spec = build_cmux_cli_spec(
            cmux_bin,
            "/Users/creek/workspace",
            Path::new("/tmp/launcher-9999.command"),
        )
        .unwrap();
        assert_eq!(
            generic_spec.args[0..3],
            ["new-workspace", "--name", "workspace"]
        );

        let fallback_spec = build_cmux_cli_spec(
            cmux_bin,
            "/",
            Path::new("/tmp/codex-root.command"),
        )
        .unwrap();
        assert_eq!(
            fallback_spec.args[0..3],
            ["new-workspace", "--name", "ModelCat"]
        );

        let empty_spec = build_cmux_cli_spec(
            cmux_bin,
            "",
            Path::new("/tmp/codex-empty.command"),
        )
        .unwrap();
        assert_eq!(
            empty_spec.args[0..3],
            ["new-workspace", "--name", "ModelCat"]
        );
    }

    #[test]
    fn build_claude_launch_plan_escapes_masks_key_and_includes_base_url_and_model() {
        let root = TempDirGuard::new("claude-plan");
        let project = root.path().join("my 'claude' repo");
        fs::create_dir_all(&project).unwrap();

        let secret = "mc-claude-'secret'-54321";
        let plan = build_claude_launch_plan(
            &project,
            "http://127.0.0.1:19701///",
            secret,
            Some("claude-sonnet-4-5"),
            &["--print".to_string(), "explain 'diff'".to_string()],
        )
        .unwrap();

        assert_eq!(plan.base_url, "http://127.0.0.1:19701");
        assert_eq!(plan.project_dir, project.to_str().unwrap());
        assert_eq!(plan.env.len(), 4);
        assert!(!plan.env.contains_key("ANTHROPIC_API_KEY"));
        assert_eq!(
            plan.env.get("ANTHROPIC_AUTH_TOKEN").map(String::as_str),
            Some(secret)
        );
        assert_eq!(
            plan.env.get("ANTHROPIC_BASE_URL").map(String::as_str),
            Some("http://127.0.0.1:19701")
        );
        assert_eq!(
            plan.env.get("ANTHROPIC_MODEL").map(String::as_str),
            Some("claude-sonnet-4-5")
        );
        assert_eq!(
            plan.env
                .get("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC")
                .map(String::as_str),
            Some("1")
        );
        assert!(!plan.env.contains_key("ANTHROPIC_DEFAULT_HAIKU_MODEL"));
        assert!(!plan.env.contains_key("ANTHROPIC_SMALL_FAST_MODEL"));
        assert_eq!(
            plan.argv,
            vec![
                "claude",
                "--model",
                "claude-sonnet-4-5",
                "--print",
                "explain 'diff'",
            ]
        );

        let expected_dir = posix_shell_quote(project.to_str().unwrap());
        assert!(plan
            .shell_command
            .starts_with(&format!("cd {expected_dir} && env -u ANTHROPIC_API_KEY ")));
        assert!(plan
            .shell_command
            .contains("ANTHROPIC_AUTH_TOKEN='mc-claude-'\\''secret'\\''-54321'"));
        assert!(plan
            .shell_command
            .contains("ANTHROPIC_BASE_URL='http://127.0.0.1:19701'"));
        assert!(plan
            .shell_command
            .contains("ANTHROPIC_MODEL='claude-sonnet-4-5'"));
        assert!(plan
            .shell_command
            .contains("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1'"));
        assert!(plan.shell_command.contains(
            "claude --model 'claude-sonnet-4-5' '--print' 'explain '\\''diff'\\'''"
        ));

        // Display command masks the secret and NEVER leaks any part of api_key.
        assert!(plan
            .display_command
            .contains("env -u ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN='••••'"));
        assert!(plan
            .display_command
            .contains("ANTHROPIC_BASE_URL='http://127.0.0.1:19701'"));
        assert!(plan
            .display_command
            .contains("ANTHROPIC_MODEL='claude-sonnet-4-5'"));
        assert!(plan
            .display_command
            .contains("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1'"));
        assert!(!plan.display_command.contains(secret));
        assert!(!plan.display_command.contains("mc-claude"));
        assert!(!plan.settings_json.contains(secret));

        // Pooled local models also leave Haiku / small-fast unpinned.
        let pooled_plan = build_claude_launch_plan(
            &project,
            "http://127.0.0.1:19701",
            secret,
            Some("pool/claude-sonnet-4-5"),
            &[],
        )
        .unwrap();
        assert!(!pooled_plan.env.contains_key("ANTHROPIC_DEFAULT_HAIKU_MODEL"));
        assert!(!pooled_plan.env.contains_key("ANTHROPIC_SMALL_FAST_MODEL"));

        // Pinned / CAT models (my/*, cat/*, pin/*) move the route scope into ANTHROPIC_BASE_URL
        // and pass the bare official model slug to Claude Code (while STILL pinning background
        // Haiku / small-fast helper calls to that bare model slug so they stay inside the scope).
        for (input_model, expected_base, expected_bare) in [
            ("my/claude-sonnet-4-6", "http://127.0.0.1:19701/r/my", "claude-sonnet-4-6"),
            ("cat/claude-sonnet-4-6", "http://127.0.0.1:19701/r/cat", "claude-sonnet-4-6"),
            (
                "cat/main/claude-sonnet-4-6",
                "http://127.0.0.1:19701/r/cat/main",
                "claude-sonnet-4-6",
            ),
            (
                "cat/main/my/claude-sonnet-4-6",
                "http://127.0.0.1:19701/r/cat/main/my",
                "claude-sonnet-4-6",
            ),
            (
                "pin/work-claude/claude-sonnet-4-6",
                "http://127.0.0.1:19701/r/pin/work-claude",
                "claude-sonnet-4-6",
            ),
            // Legacy connection/* fallback cannot be reduced to a bare slug, so base_url stays unscoped.
            (
                "connection/cat1/deadbeef",
                "http://127.0.0.1:19701",
                "connection/cat1/deadbeef",
            ),
        ] {
            let pinned_plan = build_claude_launch_plan(
                &project,
                "http://127.0.0.1:19701",
                secret,
                Some(input_model),
                &[],
            )
            .unwrap();
            assert_eq!(pinned_plan.base_url, expected_base, "base_url for {input_model}");
            assert_eq!(
                pinned_plan.env.get("ANTHROPIC_BASE_URL").map(String::as_str),
                Some(expected_base),
                "ANTHROPIC_BASE_URL for {input_model}"
            );
            assert_eq!(
                pinned_plan.env.get("ANTHROPIC_MODEL").map(String::as_str),
                Some(expected_bare),
                "ANTHROPIC_MODEL for {input_model}"
            );
            assert_eq!(
                pinned_plan
                    .env
                    .get("ANTHROPIC_DEFAULT_HAIKU_MODEL")
                    .map(String::as_str),
                Some(expected_bare),
                "expected Haiku model pin for {input_model}"
            );
            assert_eq!(
                pinned_plan
                    .env
                    .get("ANTHROPIC_SMALL_FAST_MODEL")
                    .map(String::as_str),
                Some(expected_bare),
                "expected small-fast model pin for {input_model}"
            );
            assert_eq!(
                pinned_plan.argv,
                vec!["claude", "--model", expected_bare],
                "argv for {input_model}"
            );
            assert!(pinned_plan
                .shell_command
                .contains(&format!("ANTHROPIC_BASE_URL='{expected_base}'")));
            assert!(pinned_plan
                .shell_command
                .contains(&format!("ANTHROPIC_DEFAULT_HAIKU_MODEL='{expected_bare}'")));
            assert!(pinned_plan
                .shell_command
                .contains(&format!("ANTHROPIC_SMALL_FAST_MODEL='{expected_bare}'")));
        }
    }

    #[test]
    fn cross_pool_auto_launch_plans_emit_r_auto_and_bare_slug_vs_locked_scope() {
        let root = TempDirGuard::new("cross-pool-auto-plans");

        // Explicit `my/*` stays locked to `/r/my` EVEN when `cross_pool_auto == true`!
        let codex_explicit_my = build_codex_launch_plan_with_auto(
            root.path(),
            "http://127.0.0.1:19701",
            "tok_secret",
            Some("my/gpt-6-luna"),
            &[],
            true,
        )
        .unwrap();
        assert_eq!(codex_explicit_my.base_url, "http://127.0.0.1:19701/r/my");
        assert!(codex_explicit_my
            .argv
            .iter()
            .any(|a| a.contains(r#"base_url="http://127.0.0.1:19701/r/my/v1""#)));
        assert_eq!(
            codex_explicit_my.argv.windows(2).find(|w| w[0] == "-m"),
            Some(&["-m".to_string(), "gpt-6-luna".to_string()][..])
        );

        // Bare unscoped model with `cross_pool_auto == true` emits `/r/auto`.
        let codex_auto = build_codex_launch_plan_with_auto(
            root.path(),
            "http://127.0.0.1:19701",
            "tok_secret",
            Some("gpt-6-luna"),
            &[],
            true,
        )
        .unwrap();
        assert_eq!(codex_auto.base_url, "http://127.0.0.1:19701/r/auto");
        assert!(codex_auto
            .argv
            .iter()
            .any(|a| a.contains(r#"base_url="http://127.0.0.1:19701/r/auto/v1""#)));
        assert_eq!(
            codex_auto.argv.windows(2).find(|w| w[0] == "-m"),
            Some(&["-m".to_string(), "gpt-6-luna".to_string()][..])
        );

        let codex_locked = build_codex_launch_plan_with_auto(
            root.path(),
            "http://127.0.0.1:19701",
            "tok_secret",
            Some("my/gpt-6-luna"),
            &[],
            false,
        )
        .unwrap();
        assert_eq!(codex_locked.base_url, "http://127.0.0.1:19701/r/my");
        assert!(codex_locked
            .argv
            .iter()
            .any(|a| a.contains(r#"base_url="http://127.0.0.1:19701/r/my/v1""#)));
        assert_eq!(
            codex_locked.argv.windows(2).find(|w| w[0] == "-m"),
            Some(&["-m".to_string(), "gpt-6-luna".to_string()][..])
        );

        // Explicit `my/*` Claude stays locked to `/r/my` and pins Haiku helpers even when `cross_pool_auto == true`.
        let claude_explicit_my = build_claude_launch_plan_with_auto(
            root.path(),
            "http://127.0.0.1:19701",
            "tok_secret",
            Some("my/claude-fable-5-2"),
            &[],
            true,
        )
        .unwrap();
        assert_eq!(claude_explicit_my.base_url, "http://127.0.0.1:19701/r/my");
        assert_eq!(
            claude_explicit_my.env.get("ANTHROPIC_BASE_URL").map(String::as_str),
            Some("http://127.0.0.1:19701/r/my")
        );
        assert_eq!(
            claude_explicit_my.env.get("ANTHROPIC_MODEL").map(String::as_str),
            Some("claude-fable-5-2")
        );
        assert_eq!(
            claude_explicit_my
                .env
                .get("ANTHROPIC_DEFAULT_HAIKU_MODEL")
                .map(String::as_str),
            Some("claude-fable-5-2")
        );

        // Bare unscoped Claude model with `cross_pool_auto == true` emits `/r/auto` and pins helpers.
        let claude_auto_bare = build_claude_launch_plan_with_auto(
            root.path(),
            "http://127.0.0.1:19701",
            "tok_secret",
            Some("claude-fable-5-2"),
            &[],
            true,
        )
        .unwrap();
        assert_eq!(claude_auto_bare.base_url, "http://127.0.0.1:19701/r/auto");
        assert_eq!(
            claude_auto_bare.env.get("ANTHROPIC_BASE_URL").map(String::as_str),
            Some("http://127.0.0.1:19701/r/auto")
        );
        assert_eq!(
            claude_auto_bare
                .env
                .get("ANTHROPIC_DEFAULT_HAIKU_MODEL")
                .map(String::as_str),
            Some("claude-fable-5-2")
        );

        // Explicit `cat/*` AGY stays locked to `/r/cat` even when `cross_pool_auto == true`.
        let agy_explicit_cat = build_launch_plan_with_auto(
            root.path(),
            "http://127.0.0.1:19701",
            "tok_secret",
            Some("cat/gemini-2.5-pro"),
            &[],
            true,
        )
        .unwrap();
        assert_eq!(agy_explicit_cat.base_url, "http://127.0.0.1:19701/r/cat");
        assert_eq!(
            agy_explicit_cat.env.get("GOOGLE_GEMINI_BASE_URL").map(String::as_str),
            Some("http://127.0.0.1:19701/r/cat")
        );
        assert!(agy_explicit_cat.settings_json.contains(r#""model":"gemini-2.5-pro""#));
        assert_eq!(
            agy_explicit_cat.argv.windows(2).find(|w| w[0] == "--model"),
            Some(&["--model".to_string(), "gemini-2.5-pro".to_string()][..])
        );

        // Auto (`None`) and bare unscoped AGY model with `cross_pool_auto == true` emit `/r/auto`.
        let agy_auto_none = build_launch_plan_with_auto(
            root.path(),
            "http://127.0.0.1:19701",
            "tok_secret",
            None,
            &[],
            true,
        )
        .unwrap();
        assert_eq!(agy_auto_none.base_url, "http://127.0.0.1:19701/r/auto");
        let agy_auto_bare = build_launch_plan_with_auto(
            root.path(),
            "http://127.0.0.1:19701",
            "tok_secret",
            Some("gemini-2.5-pro"),
            &[],
            true,
        )
        .unwrap();
        assert_eq!(agy_auto_bare.base_url, "http://127.0.0.1:19701/r/auto");

        // Legacy `pool/` and `connection/` stay untouched even when `cross_pool_auto == true`.
        assert_eq!(
            apply_cross_pool_auto_scope("http://127.0.0.1:19701", Some("pool/gpt-6-luna")),
            ("http://127.0.0.1:19701".to_string(), Some("pool/gpt-6-luna".to_string()))
        );
        assert_eq!(
            apply_cross_pool_auto_scope("http://127.0.0.1:19701", Some("connection/abc/def")),
            ("http://127.0.0.1:19701".to_string(), Some("connection/abc/def".to_string()))
        );
        // Explicit `my/`, `cat/`, `pin/` scopes preserve their locked scope path (never `/r/auto`).
        assert_eq!(
            apply_cross_pool_auto_scope("http://127.0.0.1:19701/v1", Some("my/gpt-6-luna")),
            ("http://127.0.0.1:19701/r/my/v1".to_string(), Some("gpt-6-luna".to_string()))
        );
        assert_eq!(
            apply_cross_pool_auto_scope("http://127.0.0.1:19701/v1", Some("cat/alpha/my/gpt-6-luna")),
            ("http://127.0.0.1:19701/r/cat/alpha/my/v1".to_string(), Some("gpt-6-luna".to_string()))
        );
        assert_eq!(
            apply_cross_pool_auto_scope("http://127.0.0.1:19701", Some("pin/nova/gemini-4-neon")),
            ("http://127.0.0.1:19701/r/pin/nova".to_string(), Some("gemini-4-neon".to_string()))
        );
        // Bare model and `None` emit `/r/auto`.
        assert_eq!(
            apply_cross_pool_auto_scope("http://127.0.0.1:19701/v1", Some("gpt-6-luna")),
            ("http://127.0.0.1:19701/r/auto/v1".to_string(), Some("gpt-6-luna".to_string()))
        );
        assert_eq!(
            apply_cross_pool_auto_scope("http://127.0.0.1:19701/v1", None),
            ("http://127.0.0.1:19701/r/auto/v1".to_string(), None)
        );
    }

    #[test]
    fn split_launcher_route_scope_moves_scope_to_base_url_and_preserves_bare_slug() {
        assert_eq!(
            split_launcher_route_scope("http://127.0.0.1:19701", "my/gpt-6-luna"),
            ("http://127.0.0.1:19701/r/my".to_string(), "gpt-6-luna".to_string())
        );
        assert_eq!(
            split_launcher_route_scope("http://127.0.0.1:19701/v1", "my/gpt-6-luna"),
            ("http://127.0.0.1:19701/r/my/v1".to_string(), "gpt-6-luna".to_string())
        );
        assert_eq!(
            split_launcher_route_scope("http://127.0.0.1:19701", "cat/gpt-6-luna"),
            ("http://127.0.0.1:19701/r/cat".to_string(), "gpt-6-luna".to_string())
        );
        assert_eq!(
            split_launcher_route_scope("http://127.0.0.1:19701", "cat/main/gpt-6-luna"),
            ("http://127.0.0.1:19701/r/cat/main".to_string(), "gpt-6-luna".to_string())
        );
        assert_eq!(
            split_launcher_route_scope("http://127.0.0.1:19701", "cat/main/my/gpt-6-luna"),
            ("http://127.0.0.1:19701/r/cat/main/my".to_string(), "gpt-6-luna".to_string())
        );
        assert_eq!(
            split_launcher_route_scope("http://127.0.0.1:19701", "pin/conn_1/gpt-6-luna"),
            ("http://127.0.0.1:19701/r/pin/conn_1".to_string(), "gpt-6-luna".to_string())
        );
        // Hostname literally named `v1` must never be mistaken for a `/v1` path segment.
        assert_eq!(
            split_launcher_route_scope("http://v1", "my/gpt-6-luna"),
            ("http://v1/r/my".to_string(), "gpt-6-luna".to_string())
        );
        // Pin target literally named `v1` must still receive `/v1` in Codex base_url.
        let root_v1 = TempDirGuard::new("codex-pin-v1");
        let codex_pin_v1 = build_codex_launch_plan(
            root_v1.path(),
            "http://127.0.0.1:19701",
            "sk-test",
            Some("pin/v1/gpt-5.4"),
            &[],
        )
        .unwrap();
        assert_eq!(codex_pin_v1.base_url, "http://127.0.0.1:19701/r/pin/v1");
        assert!(
            codex_pin_v1
                .argv
                .iter()
                .any(|a| a.contains(r#"base_url="http://127.0.0.1:19701/r/pin/v1/v1""#)),
            "pin target named `v1` must still append Codex `/v1` suffix: {:?}",
            codex_pin_v1.argv
        );
        // Idempotent when base_url already carries the matching scope.
        assert_eq!(
            split_launcher_route_scope("http://127.0.0.1:19701/r/my", "my/gpt-6-luna"),
            ("http://127.0.0.1:19701/r/my".to_string(), "gpt-6-luna".to_string())
        );
        // Bare, pooled, legacy connection/*, and unsafe traversal scopes stay untouched.
        for (base, model) in [
            ("http://127.0.0.1:19701", "gpt-6-luna"),
            ("http://127.0.0.1:19701", "pool/gpt-6-luna"),
            ("http://127.0.0.1:19701", "connection/conn1/abcdef"),
            ("http://127.0.0.1:19701", "pin/../gpt-6-luna"),
            ("http://127.0.0.1:19701", "cat/../gpt-6-luna"),
            ("http://127.0.0.1:19701", "cat/v1/gpt-6-luna"),
            ("http://127.0.0.1:19701", "pin/bad$id/gpt-6-luna"),
            ("http://127.0.0.1:19701", "my/"),
            ("http://127.0.0.1:19701", "my/.."),
            ("http://127.0.0.1:19701?x=1", "my/gpt-6-luna"),
            ("http://127.0.0.1:19701/r/cat", "my/gpt-6-luna"),
        ] {
            assert_eq!(
                split_launcher_route_scope(base, model),
                (base.to_string(), model.to_string()),
                "must not rewrite ({base}, {model})"
            );
        }
    }

    #[test]
    fn codex_and_agy_launch_plans_emit_scoped_base_url_and_bare_model_slug() {
        let root = TempDirGuard::new("scoped-launch-plans");
        for (model, expected_scope_base, expected_bare) in [
            ("my/gpt-6-luna", "http://127.0.0.1:19701/r/my", "gpt-6-luna"),
            ("cat/gpt-6-luna", "http://127.0.0.1:19701/r/cat", "gpt-6-luna"),
            (
                "cat/main/gpt-6-luna",
                "http://127.0.0.1:19701/r/cat/main",
                "gpt-6-luna",
            ),
            (
                "cat/main/my/gpt-6-luna",
                "http://127.0.0.1:19701/r/cat/main/my",
                "gpt-6-luna",
            ),
            (
                "pin/conn_1/gpt-6-luna",
                "http://127.0.0.1:19701/r/pin/conn_1",
                "gpt-6-luna",
            ),
        ] {
            let codex = build_codex_launch_plan(
                root.path(),
                "http://127.0.0.1:19701",
                "sk-test",
                Some(model),
                &[],
            )
            .unwrap();
            assert_eq!(codex.base_url, expected_scope_base);
            assert!(
                codex
                    .argv
                    .iter()
                    .any(|a| a.contains(&format!("base_url=\"{expected_scope_base}/v1\""))),
                "codex argv must embed scoped /v1 base_url for {model}: {:?}",
                codex.argv
            );
            assert_eq!(
                codex.argv.windows(2).find(|w| w[0] == "-m").map(|w| w[1].as_str()),
                Some(expected_bare),
                "codex -m must be bare model slug for {model}"
            );
            assert!(codex
                .settings_json
                .contains(&format!(r#""base_url":"{expected_scope_base}/v1""#)));
            assert!(codex
                .settings_json
                .contains(&format!(r#""model":"{expected_bare}""#)));
        }

        for (model, expected_scope_base, expected_bare) in [
            (
                "my/antigravity-preview-05-2026",
                "http://127.0.0.1:19701/r/my",
                "antigravity-preview-05-2026",
            ),
            (
                "cat/gemini-2.5-pro",
                "http://127.0.0.1:19701/r/cat",
                "gemini-2.5-pro",
            ),
            (
                "pin/conn_1/gemini-2.5-pro",
                "http://127.0.0.1:19701/r/pin/conn_1",
                "gemini-2.5-pro",
            ),
        ] {
            let agy = build_launch_plan(
                root.path(),
                "http://127.0.0.1:19701",
                "sk-test",
                Some(model),
                &[],
            )
            .unwrap();
            assert_eq!(agy.base_url, expected_scope_base);
            assert_eq!(
                agy.env.get("GOOGLE_GEMINI_BASE_URL").map(String::as_str),
                Some(expected_scope_base)
            );
            assert!(agy
                .settings_json
                .contains(&format!(r#""model":"{expected_bare}""#)));
            assert_eq!(
                agy.argv
                    .windows(2)
                    .find(|w| w[0] == "--model")
                    .map(|w| w[1].as_str()),
                Some(expected_bare),
                "agy --model must be bare model slug for {model}: {:?}",
                agy.argv
            );
            assert!(agy
                .shell_command
                .contains(&format!("--model '{expected_bare}'")));
            assert!(agy
                .display_command
                .contains(&format!("--model '{expected_bare}'")));
        }
    }

    #[test]
    fn build_claude_launch_plan_omits_model_when_none_or_blank_and_rejects_invalid_inputs() {
        let root = TempDirGuard::new("claude-plan-nomodel");
        for model in [None, Some(""), Some("   ")] {
            let plan = build_claude_launch_plan(
                root.path(),
                "https://gateway.example.com/",
                "claude-key",
                model,
                &[],
            )
            .unwrap();
            assert_eq!(plan.base_url, "https://gateway.example.com");
            assert_eq!(plan.env.len(), 3);
            assert!(!plan.env.contains_key("ANTHROPIC_MODEL"));
            assert!(!plan.env.contains_key("ANTHROPIC_API_KEY"));
            assert_eq!(plan.argv, vec!["claude"]);
            assert!(plan
                .shell_command
                .contains("env -u ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN='claude-key'"));
            assert!(plan
                .shell_command
                .contains("ANTHROPIC_BASE_URL='https://gateway.example.com'"));
            assert!(plan
                .shell_command
                .contains("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1'"));
            assert!(plan.shell_command.ends_with(" claude"));
            assert!(plan.display_command.contains("ANTHROPIC_AUTH_TOKEN='••••'"));
            assert!(!plan.display_command.contains("claude-key"));
        }

        let missing = root.path().join("nope");
        let file = root.path().join("not-a-dir.txt");
        fs::write(&file, b"hello").unwrap();
        assert!(build_claude_launch_plan(&missing, "http://127.0.0.1:19701", "k", None, &[]).is_err());
        assert!(build_claude_launch_plan(&file, "http://127.0.0.1:19701", "k", None, &[]).is_err());
        assert!(build_claude_launch_plan(root.path(), "http://127.0.0.1:19701", "  ", None, &[]).is_err());
        assert!(build_claude_launch_plan(root.path(), "ftp://127.0.0.1:19701", "k", None, &[]).is_err());
        assert!(build_claude_launch_plan(root.path(), "http://127.0.0.1:19701", "k\n", None, &[]).is_err());
        assert!(build_claude_launch_plan(root.path(), "http://127.0.0.1:19701", "k", Some("bad\0model"), &[]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn ephemeral_script_executes_claude_plan_and_never_touches_claude_settings() {
        let _home_lock = crate::codex_catalog::HOME_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let root = TempDirGuard::new("claude-exec-e2e");
        let fake_home = root.path().join("home");
        let claude_dir = fake_home.join(".claude");
        let settings_file = claude_dir.join("settings.json");
        let project = root.path().join("claude 'proj'");
        let launchers = root.path().join("launchers");
        let fake_bin = root.path().join("fake-bin");
        let capture = root.path().join("captured.txt");
        fs::create_dir_all(&claude_dir).unwrap();
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(&fake_bin).unwrap();

        let sentinel = br#"{"sentinel":true,"model":"original"}"#;
        fs::write(&settings_file, sentinel).unwrap();

        let fake_claude = fake_bin.join("claude");
        let fake_claude_body = format!(
            "#!/bin/sh\n\
             {{\n\
               printf 'PWD=%s\\n' \"$(pwd -P)\"\n\
               printf 'API_KEY=%s\\n' \"${{ANTHROPIC_API_KEY:-UNSET}}\"\n\
               printf 'TOKEN=%s\\n' \"$ANTHROPIC_AUTH_TOKEN\"\n\
               printf 'URL=%s\\n' \"$ANTHROPIC_BASE_URL\"\n\
               printf 'MODEL=%s\\n' \"$ANTHROPIC_MODEL\"\n\
               printf 'HAIKU=%s\\n' \"$ANTHROPIC_DEFAULT_HAIKU_MODEL\"\n\
               printf 'SMALL=%s\\n' \"$ANTHROPIC_SMALL_FAST_MODEL\"\n\
               printf 'NONESS=%s\\n' \"$CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC\"\n\
               printf 'ARGC=%s\\n' \"$#\"\n\
               for arg in \"$@\"; do\n\
                 printf 'ARG=%s\\n' \"$arg\"\n\
               done\n\
             }} > {out}\n",
            out = posix_shell_quote(capture.to_str().unwrap())
        );
        fs::write(&fake_claude, fake_claude_body).unwrap();
        fs::set_permissions(&fake_claude, fs::Permissions::from_mode(0o700)).unwrap();

        let original_home = std::env::var_os("HOME");
        std::env::set_var("HOME", &fake_home);

        let secret = "sk-claude-'quote'-77";
        let run_res = (|| -> Result<(PathBuf, std::process::ExitStatus)> {
            let plan = build_claude_launch_plan(
                &project,
                "http://127.0.0.1:19701/",
                secret,
                Some("connection/cat1/abc"),
                &["--verbose".to_string()],
            )?;
            let script = write_ephemeral_script(&launchers, &plan)?;
            assert!(script.is_absolute(), "ephemeral script path must be canonicalized absolute");
            let mode = fs::metadata(&script)?.permissions().mode() & 0o777;
            assert_eq!(mode, 0o700);
            assert!(
                script
                    .file_name()
                    .and_then(|s| s.to_str())
                    .is_some_and(|n| n.starts_with("claude-") && n.ends_with(".command"))
            );
            let script_text = fs::read_to_string(&script)?;
            assert!(script_text.contains("unset ANTHROPIC_API_KEY\n"));
            let syntax = Command::new("/bin/sh").arg("-n").arg(&script).status()?;
            assert!(syntax.success());

            let path_env = format!(
                "{}:{}",
                fake_bin.display(),
                std::env::var("PATH").unwrap_or_default()
            );
            let status = Command::new("/bin/sh")
                .arg(&script)
                .env("PATH", path_env)
                .env("ANTHROPIC_API_KEY", "stale-shell-key-must-be-unset")
                .status()?;
            Ok((script, status))
        })();

        if let Some(prev) = original_home {
            std::env::set_var("HOME", prev);
        } else {
            std::env::remove_var("HOME");
        }

        let (script, status) = run_res.unwrap();
        assert!(status.success());
        let deadline = std::time::Instant::now() + Duration::from_secs(6);
        while script.exists() && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(!script.exists(), "ephemeral claude script must self-delete");
        assert_eq!(
            fs::read(&settings_file).unwrap().as_slice(),
            sentinel,
            "~/.claude/settings.json must remain untouched"
        );

        let captured = fs::read_to_string(&capture).unwrap();
        let canonical_project = fs::canonicalize(&project).unwrap();
        assert!(captured.contains(&format!("PWD={}\n", canonical_project.display())));
        assert!(captured.contains("API_KEY=UNSET\n"));
        assert!(captured.contains(&format!("TOKEN={secret}\n")));
        assert!(captured.contains("URL=http://127.0.0.1:19701\n"));
        assert!(captured.contains("MODEL=connection/cat1/abc\n"));
        assert!(captured.contains("HAIKU=connection/cat1/abc\n"));
        assert!(captured.contains("SMALL=connection/cat1/abc\n"));
        assert!(captured.contains("NONESS=1\n"));
        assert!(captured.contains("ARGC=3\n"));
        assert!(captured.contains("ARG=--model\n"));
        assert!(captured.contains("ARG=connection/cat1/abc\n"));
        assert!(captured.contains("ARG=--verbose\n"));
    }

    #[test]
    fn write_ephemeral_script_canonicalizes_relative_launchers_dir() {
        let root = TempDirGuard::new("agy-relative-dir");
        let project = root.path().join("proj");
        fs::create_dir_all(&project).unwrap();
        let plan = build_launch_plan(
            &project,
            "http://127.0.0.1:19701",
            "sk-rel-test",
            None,
            &[],
        )
        .unwrap();

        let rel_dir = PathBuf::from(".").join("target-rel-launchers-test");
        // Use a non-canonical path with `..` components so we don't mutate process CWD across parallel tests.
        let non_canonical = root.path().join("sub").join("..").join("launchers");
        let _ = rel_dir;
        let script = write_ephemeral_script(&non_canonical, &plan).unwrap();
        assert!(script.is_absolute());
        assert!(!script.to_string_lossy().contains(".."));
        assert!(script.is_file());
    }

    #[test]
    fn terminal_running_pgrep_exit_code_interpretation() {
        assert!(!is_terminal_running_from_pgrep_code(Some(1)));
        assert!(is_terminal_running_from_pgrep_code(Some(0)));
        assert!(is_terminal_running_from_pgrep_code(Some(2)));
        assert!(is_terminal_running_from_pgrep_code(None));
    }

    #[test]
    fn terminal_app_running_uses_open_without_osascript() {
        let script = Path::new("/tmp/codex-warm.command");
        let mut calls: Vec<LaunchCommandSpec> = Vec::new();
        let res = launch_terminal_app_with(
            script,
            || true,
            |spec| {
                calls.push(spec.clone());
                Ok(())
            },
        );
        assert!(res.is_ok());
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].program, "open");
        assert_eq!(calls[0].args, vec!["-a", "Terminal", "/tmp/codex-warm.command"]);
        assert!(!calls[0].detached);
    }

    #[test]
    fn terminal_app_cold_start_uses_single_window_applescript_with_escaping() {
        let script = Path::new(r#"/tmp/目录 with space/a'b "c" \d/codex-cold.command"#);
        let mut calls: Vec<LaunchCommandSpec> = Vec::new();
        let res = launch_terminal_app_with(
            script,
            || false,
            |spec| {
                calls.push(spec.clone());
                Ok(())
            },
        );
        assert!(res.is_ok());
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].program, "osascript");
        assert!(!calls[0].detached);

        // Verify `on run argv` argument passing (no AppleScript source interpolation)
        // and POSIX single-quote escaping of the script path.
        let expected_shell_cmd = format!(
            "exec /bin/sh {}",
            posix_shell_quote(script.to_str().unwrap())
        );
        assert_eq!(calls[0].args.len(), 4);
        assert_eq!(calls[0].args[0], "-e");
        assert_eq!(calls[0].args[2], "--");
        assert_eq!(calls[0].args[3], expected_shell_cmd);
        assert!(calls[0].args[3].contains(r#"a'\''b "c" \d"#));

        let applescript = &calls[0].args[1];
        assert!(applescript
            .contains(r#"if application id "com.apple.Terminal" is running then error number 1"#));
        assert!(applescript.contains(r#"tell application id "com.apple.Terminal""#));
        assert!(applescript.contains("if not (busy of candidateTab) then"));
        assert!(applescript.contains("do script shellCmd in targetTab"));
        assert!(applescript.contains("do script shellCmd\n"));

        // Control characters in script_path must be rejected before building the spec.
        let bad_script = Path::new("/tmp/bad\nscript.command");
        assert!(build_terminal_cold_start_spec(bad_script).is_err());

        // On macOS, verify the generated AppleScript compiles cleanly with `osacompile`
        // without launching Terminal.app, and that `-- <shell_cmd>` round-trips via `on run argv`.
        #[cfg(target_os = "macos")]
        {
            let tmp = TempDirGuard::new("terminal-cold-osacompile");
            let compiled = tmp.path().join("cold-start.scpt");
            let status = Command::new("osacompile")
                .arg("-o")
                .arg(&compiled)
                .arg("-e")
                .arg(applescript)
                .status()
                .expect("run osacompile");
            assert!(
                status.success(),
                "generated Terminal.app cold-start AppleScript failed osacompile"
            );

            let echo = Command::new("osascript")
                .args(["-e", "on run argv\nreturn item 1 of argv\nend run", "--"])
                .arg(&calls[0].args[3])
                .output()
                .expect("run osascript argv echo");
            assert!(echo.status.success());
            assert_eq!(
                String::from_utf8_lossy(&echo.stdout).trim_end_matches('\n'),
                expected_shell_cmd
            );
        }
    }

    #[test]
    fn terminal_app_cold_start_falls_back_to_open_when_osascript_fails() {
        let script = Path::new("/tmp/codex-fallback.command");

        // 1. osascript fails pre-dispatch (e.g. macOS TCC Automation denied -1743)
        //    -> immediately falls back to `open -a Terminal`.
        let mut calls: Vec<LaunchCommandSpec> = Vec::new();
        let res = launch_terminal_app_with(
            script,
            || false,
            |spec| {
                calls.push(spec.clone());
                if spec.program == "osascript" {
                    bail!("osascript exited with status 1: Not authorized to send Apple events to Terminal (-1743)")
                } else {
                    Ok(())
                }
            },
        );
        assert!(res.is_ok());
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].program, "osascript");
        assert_eq!(calls[1].program, "open");
        assert_eq!(
            calls[1].args,
            vec!["-a", "Terminal", "/tmp/codex-fallback.command"]
        );

        // 2. AppleEvent reply timeout (-1712) does NOT double-launch via `open`.
        let mut timeout_calls: Vec<LaunchCommandSpec> = Vec::new();
        let res_timeout = launch_terminal_app_with(
            script,
            || false,
            |spec| {
                timeout_calls.push(spec.clone());
                bail!("osascript exited with status 1: Terminal got an error: AppleEvent timed out. (-1712)")
            },
        );
        assert!(res_timeout.is_err());
        assert_eq!(timeout_calls.len(), 1);
        assert_eq!(timeout_calls[0].program, "osascript");

        // 3. If both osascript and fallback `open` fail, propagate the fallback error.
        let res_both_fail = launch_terminal_app_with(
            script,
            || false,
            |spec| bail!("{} failed", spec.program),
        );
        assert!(res_both_fail.is_err());
        assert!(res_both_fail.unwrap_err().to_string().contains("open failed"));
    }

    #[test]
    fn skip_permissions_defaults_off_and_emits_exact_per_tool_flag_without_duplication() {
        let dir = TempDirGuard::new("skip-perms");

        // Deserialization defaults `skip_permissions` to false.
        let req: AgyLaunchRequest = serde_json::from_str(&format!(
            r#"{{"project_dir":"{}"}}"#,
            dir.path().display()
        ))
        .unwrap();
        assert!(!req.skip_permissions);

        // 1) Antigravity: default OFF omits flag; ON adds `--dangerously-skip-permissions`; no duplicate.
        let agy_off = build_launch_plan_with_options(
            dir.path(),
            "http://127.0.0.1:19701",
            "sk-secret",
            Some("gemini-2.5-pro"),
            &[],
            true,
            false,
        )
        .unwrap();
        assert!(!agy_off.argv.iter().any(|a| a == AGY_SKIP_PERMISSIONS_ARG));
        assert!(!agy_off.shell_command.contains(AGY_SKIP_PERMISSIONS_ARG));
        assert!(!agy_off.display_command.contains(AGY_SKIP_PERMISSIONS_ARG));

        let agy_on = build_launch_plan_with_options(
            dir.path(),
            "http://127.0.0.1:19701",
            "sk-secret",
            Some("gemini-2.5-pro"),
            &[],
            true,
            true,
        )
        .unwrap();
        assert_eq!(
            agy_on.argv.iter().filter(|a| a.as_str() == AGY_SKIP_PERMISSIONS_ARG).count(),
            1
        );
        assert!(agy_on.shell_command.contains(AGY_SKIP_PERMISSIONS_ARG));
        assert!(agy_on.display_command.contains(AGY_SKIP_PERMISSIONS_ARG));

        let agy_dedup = build_launch_plan_with_options(
            dir.path(),
            "http://127.0.0.1:19701",
            "sk-secret",
            None,
            &[AGY_SKIP_PERMISSIONS_ARG.to_string(), "--debug".to_string()],
            true,
            true,
        )
        .unwrap();
        assert_eq!(
            agy_dedup.argv.iter().filter(|a| a.as_str() == AGY_SKIP_PERMISSIONS_ARG).count(),
            1
        );

        // 2) Codex: default OFF omits flag; ON adds `--dangerously-bypass-approvals-and-sandbox`; no duplicate.
        let codex_off = build_codex_launch_plan_with_options(
            dir.path(),
            "http://127.0.0.1:19701",
            "sk-secret",
            Some("gpt-5.4"),
            &[],
            true,
            false,
        )
        .unwrap();
        assert!(!codex_off.argv.iter().any(|a| a == CODEX_SKIP_PERMISSIONS_ARG));
        assert!(!codex_off.shell_command.contains(CODEX_SKIP_PERMISSIONS_ARG));
        assert!(!codex_off.display_command.contains(CODEX_SKIP_PERMISSIONS_ARG));

        let codex_on = build_codex_launch_plan_with_options(
            dir.path(),
            "http://127.0.0.1:19701",
            "sk-secret",
            Some("gpt-5.4"),
            &[],
            true,
            true,
        )
        .unwrap();
        assert_eq!(
            codex_on.argv.iter().filter(|a| a.as_str() == CODEX_SKIP_PERMISSIONS_ARG).count(),
            1
        );
        assert!(codex_on.shell_command.contains(CODEX_SKIP_PERMISSIONS_ARG));
        assert!(codex_on.display_command.contains(CODEX_SKIP_PERMISSIONS_ARG));

        let codex_dedup = build_codex_launch_plan_with_options(
            dir.path(),
            "http://127.0.0.1:19701",
            "sk-secret",
            Some("gpt-5.4"),
            &[CODEX_SKIP_PERMISSIONS_ARG.to_string()],
            true,
            true,
        )
        .unwrap();
        assert_eq!(
            codex_dedup.argv.iter().filter(|a| a.as_str() == CODEX_SKIP_PERMISSIONS_ARG).count(),
            1
        );

        // 3) Claude Code: default OFF omits flag; ON adds `--dangerously-skip-permissions`; no duplicate.
        let claude_off = build_claude_launch_plan_with_options(
            dir.path(),
            "http://127.0.0.1:19701",
            "sk-secret",
            Some("claude-sonnet-4-5"),
            &[],
            true,
            false,
            false,
        )
        .unwrap();
        assert!(!claude_off.argv.iter().any(|a| a == CLAUDE_SKIP_PERMISSIONS_ARG));
        assert!(!claude_off.shell_command.contains(CLAUDE_SKIP_PERMISSIONS_ARG));
        assert!(!claude_off.display_command.contains(CLAUDE_SKIP_PERMISSIONS_ARG));

        let claude_on = build_claude_launch_plan_with_options(
            dir.path(),
            "http://127.0.0.1:19701",
            "sk-secret",
            Some("claude-sonnet-4-5"),
            &[],
            true,
            false,
            true,
        )
        .unwrap();
        assert_eq!(
            claude_on.argv.iter().filter(|a| a.as_str() == CLAUDE_SKIP_PERMISSIONS_ARG).count(),
            1
        );
        assert!(claude_on.shell_command.contains(CLAUDE_SKIP_PERMISSIONS_ARG));
        assert!(claude_on.display_command.contains(CLAUDE_SKIP_PERMISSIONS_ARG));

        let claude_dedup = build_claude_launch_plan_with_options(
            dir.path(),
            "http://127.0.0.1:19701",
            "sk-secret",
            None,
            &[CLAUDE_SKIP_PERMISSIONS_ARG.to_string()],
            true,
            false,
            true,
        )
        .unwrap();
        assert_eq!(
            claude_dedup.argv.iter().filter(|a| a.as_str() == CLAUDE_SKIP_PERMISSIONS_ARG).count(),
            1
        );
    }
}
