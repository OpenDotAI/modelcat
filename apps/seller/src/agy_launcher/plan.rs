use std::collections::BTreeMap;
use std::path::Path;

use anyhow::{anyhow, bail, Context, Result};
use reqwest::Url;

use super::terminal::{
    format_plan_shell_command, normalize_base_url, toml_escape_basic, validate_no_control_chars,
};
use super::{
    maybe_push_skip_permissions_arg, should_push_codex_no_daemon_arg, AgyLaunchPlan,
    EphemeralAgySettings, EphemeralClaudeSettings, EphemeralCodexSettings,
    AGY_SKIP_PERMISSIONS_ARG, CLAUDE_SKIP_PERMISSIONS_ARG, CODEX_NO_DAEMON_ARG,
    CODEX_SKIP_PERMISSIONS_ARG,
};

/// Custom model URI prefix recognized by Antigravity CLI (`agy`) when running with
/// `modelProvider: "gemini"`. Passing `gemini-api://modelcat/models/<model>` bypasses
/// `agy`'s built-in Gemini model whitelist and sends requests to
/// `$GOOGLE_GEMINI_BASE_URL/v1beta/models/modelcat/models/<model>:<method>`.
pub const AGY_CUSTOM_MODEL_URI_PREFIX: &str = "gemini-api://modelcat/models/";

/// Returns `true` only for Gemini model IDs natively recognized by Antigravity CLI (`agy`)
/// in `modelProvider: "gemini"` mode without requiring a custom `gemini-api://` URI.
///
/// Verified empirically against `agy 1.5.32`:
/// - `gemini-4-neon`, `gemini-4-hydrogen`: bare, `-low`, `-medium`, `-high`, `-xhigh`
/// - `gemini-4-carbon`, `gemini-4-argon`: bare, `-low`, `-medium`, `-high`
/// - `gemini-3.8-flash`, `gemini-3.7-flash`, `gemini-3.6-flash`: bare, `-low`, `-medium`, `-high`
/// - `gemini-3.1-pro`: bare, `-low`, `-high`
///
/// All other models (including `claude-opus-5-5-*`, `claude-sonnet-5-5-*`, `gemini-2.5-pro`,
/// `gemini-3-pro-high`, `gemini-3.1-pro-preview`, etc.) are rejected locally by `agy` unless
/// wrapped with `gemini-api://modelcat/models/<model>`.
pub fn is_agy_builtin_gemini_model(model: &str) -> bool {
    let m = model.trim();
    if let Some(suffix) = m
        .strip_prefix("gemini-4-neon")
        .or_else(|| m.strip_prefix("gemini-4-hydrogen"))
    {
        return matches!(suffix, "" | "-low" | "-medium" | "-high" | "-xhigh");
    }
    if let Some(suffix) = m
        .strip_prefix("gemini-4-carbon")
        .or_else(|| m.strip_prefix("gemini-4-argon"))
        .or_else(|| m.strip_prefix("gemini-3.8-flash"))
        .or_else(|| m.strip_prefix("gemini-3.7-flash"))
        .or_else(|| m.strip_prefix("gemini-3.6-flash"))
    {
        return matches!(suffix, "" | "-low" | "-medium" | "-high");
    }
    if let Some(suffix) = m.strip_prefix("gemini-3.1-pro") {
        return matches!(suffix, "" | "-low" | "-high");
    }
    false
}

/// Format a resolved model slug for Antigravity CLI (`agy`) `--settings` and `--model`.
///
/// Built-in Gemini models stay unwrapped so `agy` keeps native effort/UI behavior; all other
/// valid models (e.g. Claude on Antigravity, Gemini 2.5/3.0, custom CAT models) are wrapped as
/// `gemini-api://modelcat/models/<model>`. Already-wrapped `gemini-api://modelcat/models/<model>`
/// values are kept as-is to prevent double-wrapping. Empty, foreign-scheme, or unsafe slugs
/// return an empty string.
pub fn format_agy_cli_model_arg(model: &str) -> String {
    let trimmed = model.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Some(rest) = trimmed.strip_prefix(AGY_CUSTOM_MODEL_URI_PREFIX) {
        return if validate_model_slug_segments(rest, false).is_ok() {
            trimmed.to_owned()
        } else {
            String::new()
        };
    }
    if is_agy_builtin_gemini_model(trimmed) {
        return trimmed.to_owned();
    }
    if validate_model_slug_segments(trimmed, false).is_err() {
        return String::new();
    }
    format!("{AGY_CUSTOM_MODEL_URI_PREFIX}{trimmed}")
}

fn validate_model_slug_segments(slug: &str, allow_colon: bool) -> Result<()> {
    if slug.is_empty() {
        bail!("模型标识不能为空");
    }
    if slug.chars().any(char::is_whitespace) {
        bail!("模型标识不能包含空白字符");
    }
    if slug.contains("://") {
        bail!("模型标识不允许包含自定义协议 URL");
    }
    if slug
        .bytes()
        .any(|b| matches!(b, b'?' | b'#' | b'\\' | b'%') || (!allow_colon && b == b':'))
    {
        bail!("模型标识包含非法字符");
    }
    if slug
        .split('/')
        .any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        bail!("模型标识路径格式无效");
    }
    Ok(())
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
    is_agy: bool,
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
                if is_agy {
                    if let Some(rest) = trimmed.strip_prefix(AGY_CUSTOM_MODEL_URI_PREFIX) {
                        validate_model_slug_segments(rest, false)?;
                    } else {
                        validate_model_slug_segments(trimmed, false)?;
                    }
                } else {
                    validate_model_slug_segments(trimmed, true)?;
                }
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
    let validated = validate_launch_inputs(project_dir, base_url, api_key, model, extra_args, true)?;
    let (scoped_base_url, effective_model) = if auto_split_scope {
        split_optional_launcher_route_scope(&validated.base_url, validated.model)
    } else {
        (
            validated.base_url.clone(),
            validated.model.map(str::to_owned),
        )
    };
    let cli_model = effective_model
        .as_deref()
        .map(format_agy_cli_model_arg)
        .filter(|m| !m.is_empty());

    let settings = EphemeralAgySettings {
        model_provider: "gemini",
        model: cli_model.as_deref(),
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
        3 + usize::from(cli_model.is_some()) * 2
            + usize::from(skip_permissions)
            + extra_args.len(),
    );
    argv.push("agy".to_string());
    argv.push("--settings".to_string());
    argv.push(settings_json.clone());
    if let Some(ref m) = cli_model {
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
    codex_no_daemon: bool,
) -> Result<AgyLaunchPlan> {
    let validated =
        validate_launch_inputs(project_dir, base_url, api_key, model, extra_args, false)?;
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

    let push_no_daemon = should_push_codex_no_daemon_arg(extra_args, codex_no_daemon);
    let mut argv = Vec::with_capacity(
        5 + usize::from(push_no_daemon)
            + usize::from(effective_model.is_some()) * 2
            + usize::from(skip_permissions)
            + extra_args.len(),
    );
    argv.push("codex".to_string());
    if push_no_daemon {
        argv.push(CODEX_NO_DAEMON_ARG.to_string());
    }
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
    let validated =
        validate_launch_inputs(project_dir, base_url, api_key, model, extra_args, false)?;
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
