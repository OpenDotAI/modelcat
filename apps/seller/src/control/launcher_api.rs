use super::auth::error;
use crate::{claude_api, connections, state::App};
use axum::{
    extract::State,
    http::HeaderMap,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;
use std::sync::Arc;

pub(super) async fn models(
    State(app): State<Arc<App>>,
    scope: Option<axum::Extension<connections::RouteScope>>,
) -> Response {
    if let Some(axum::Extension(route_scope)) = scope {
        let mut scoped_ids: std::collections::BTreeSet<String> =
            match connections::list_scoped_models(&route_scope, None) {
                Ok(list) => list.into_iter().collect(),
                Err(err) => return error(err),
            };
        if matches!(route_scope, connections::RouteScope::Auto) {
            for entry in app.ollama_models.read().await.iter() {
                let id = entry.id();
                if !id.trim().is_empty() {
                    scoped_ids.insert(id);
                }
            }
            let cfg = app.config.read().await.clone();
            if let Ok(Some(source)) = claude_api::source() {
                if !source.paused(&cfg) {
                    for model_id in source.models {
                        let clean = model_id.trim();
                        if !clean.is_empty() {
                            scoped_ids.insert(clean.to_owned());
                        }
                    }
                }
            }
        }
        let models: Vec<_> = scoped_ids
            .into_iter()
            .map(|id| json!({"id": id, "object": "model", "owned_by": "local"}))
            .collect();
        return Json(json!({"object": "list", "data": models})).into_response();
    }
    let (ids, aliases) = app.local_catalog().await;
    let mut public_ids: std::collections::BTreeSet<_> = ids.into_iter().collect();
    for (name, route) in aliases {
        public_ids.remove(&route);
        public_ids.insert(name);
    }
    let readable = connections::saved()
        .map(|entries| connections::compute_readable_aliases(&entries))
        .ok();
    let public_ids: std::collections::BTreeSet<String> = public_ids
        .into_iter()
        .map(|id| {
            if connections::is_model_id(&id) {
                readable
                    .as_ref()
                    .and_then(|map| map.alias_for_id(&id))
                    .map(str::to_owned)
                    .unwrap_or(id)
            } else {
                id
            }
        })
        .collect();
    let models: Vec<_> = public_ids.into_iter()
        .map(|id| json!({"id":id,"object":"model","owned_by":"local"}))
        .collect();
    Json(json!({"object":"list","data":models})).into_response()
}

pub(super) async fn local_key(State(app): State<Arc<App>>) -> Response {
    ([ ("cache-control", "no-store") ], Json(json!({"key":app.api_token}))).into_response()
}

const PREFERRED_TERMINAL_SETTING_KEY: &str = "node.preferred_terminal";
const LAUNCHER_PROJECT_DIR_SETTING_KEY: &str = "node.launcher_project_dir";
const LAUNCHER_RECENT_DIRS_SETTING_KEY: &str = "node.launcher_recent_dirs";
const LAUNCHER_LAST_TOOL_SETTING_KEY: &str = "node.launcher_last_tool";
const LAUNCHER_LAST_MODELS_SETTING_KEY: &str = "node.launcher_last_models";
const LAUNCHER_EMBEDDED_PROXY_SETTING_KEY: &str = "node.launcher_embedded_proxy";
const LAUNCHER_MAX_MODEL_LEN: usize = 256;

pub(super) async fn pool_status(State(app): State<Arc<App>>) -> Response {
    let candidates = match connections::pool_candidates() {
        Ok(list) => list,
        Err(err) => return error(err),
    };
    Json(
        app.connection_pool
            .status_snapshot(&candidates, crate::state::now()),
    )
    .into_response()
}

async fn resolve_preferred_terminal(
    app: &App,
    detected: &[crate::agy_launcher::DetectedTerminal],
) -> crate::agy_launcher::TerminalApp {
    if let Ok(Some(saved)) = app.store.get_setting(PREFERRED_TERMINAL_SETTING_KEY).await {
        if let Ok(term) = saved.parse::<crate::agy_launcher::TerminalApp>() {
            return term;
        }
    }
    crate::agy_launcher::default_preferred_terminal(detected)
}

pub(super) fn launcher_base_url(headers: &HeaderMap) -> String {
    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| matches!(*s, "http" | "https"))
        .unwrap_or("http");
    let host = headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.chars().any(char::is_control))
        .unwrap_or("127.0.0.1:19701");
    format!("{proto}://{host}")
}

fn normalize_launcher_dir(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed == "/" {
        return "/".to_owned();
    }
    let stripped = trimmed.trim_end_matches('/');
    if stripped.is_empty() {
        "/".to_owned()
    } else {
        stripped.to_owned()
    }
}

async fn load_launcher_dir_prefs(app: &App) -> (String, Vec<String>) {
    let stored_last_dir = app
        .store
        .get_setting(LAUNCHER_PROJECT_DIR_SETTING_KEY)
        .await
        .ok()
        .flatten()
        .map(|s| normalize_launcher_dir(&s));
    let mut recent: Vec<String> = Vec::new();
    for raw in app
        .store
        .get_setting(LAUNCHER_RECENT_DIRS_SETTING_KEY)
        .await
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
        .unwrap_or_default()
    {
        let norm = normalize_launcher_dir(&raw);
        if !norm.is_empty() && !recent.iter().any(|existing| existing == &norm) {
            recent.push(norm);
            if recent.len() >= 6 {
                break;
            }
        }
    }
    let effective = match stored_last_dir {
        Some(dir) => dir,
        None => recent.first().cloned().unwrap_or_default(),
    };
    (effective, recent)
}

pub(super) async fn save_launcher_project_dir(
    app: &App,
    dir: &str,
    record_recent: bool,
) -> anyhow::Result<(String, Vec<String>)> {
    let clean = normalize_launcher_dir(dir);
    if clean.len() > 2048 || clean.chars().any(char::is_control) {
        anyhow::bail!("项目目录路径格式无效");
    }
    app.store
        .set_setting(LAUNCHER_PROJECT_DIR_SETTING_KEY, &clean)
        .await?;
    let (_, mut recent) = load_launcher_dir_prefs(app).await;
    if record_recent && !clean.is_empty() && std::path::Path::new(&clean).is_dir() {
        recent.retain(|item| item != &clean);
        recent.insert(0, clean.clone());
        recent.truncate(6);
        let encoded = serde_json::to_string(&recent)?;
        app.store
            .set_setting(LAUNCHER_RECENT_DIRS_SETTING_KEY, &encoded)
            .await?;
    }
    Ok((clean, recent))
}

fn normalize_launcher_tool(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "agy" => Some("agy"),
        "codex" => Some("codex"),
        "claude" | "claude_code" => Some("claude"),
        _ => None,
    }
}

fn normalize_launcher_model_pref(raw: &str) -> anyhow::Result<String> {
    let clean = raw.trim();
    if clean.len() > LAUNCHER_MAX_MODEL_LEN || clean.chars().any(char::is_control) {
        anyhow::bail!("模型标识格式无效");
    }
    if clean.is_empty() {
        Ok("__auto__".to_owned())
    } else {
        Ok(clean.to_owned())
    }
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(super) struct LauncherPreferencesSnapshot {
    last_tool: Option<String>,
    last_models: std::collections::BTreeMap<String, String>,
    embedded_proxy: Option<bool>,
}

async fn load_launcher_preferences(app: &App) -> LauncherPreferencesSnapshot {
    let last_tool = app
        .store
        .get_setting(LAUNCHER_LAST_TOOL_SETTING_KEY)
        .await
        .ok()
        .flatten()
        .and_then(|raw| normalize_launcher_tool(&raw).map(str::to_owned));

    let mut last_models = std::collections::BTreeMap::new();
    if let Some(raw) = app
        .store
        .get_setting(LAUNCHER_LAST_MODELS_SETTING_KEY)
        .await
        .ok()
        .flatten()
    {
        if let Ok(parsed) =
            serde_json::from_str::<std::collections::BTreeMap<String, String>>(&raw)
        {
            for (k, v) in parsed {
                if let Some(tool) = normalize_launcher_tool(&k) {
                    if let Ok(model) = normalize_launcher_model_pref(&v) {
                        last_models.insert(tool.to_owned(), model);
                    }
                }
            }
        }
    }

    let embedded_proxy = app
        .store
        .get_setting(LAUNCHER_EMBEDDED_PROXY_SETTING_KEY)
        .await
        .ok()
        .flatten()
        .and_then(|raw| match raw.trim().to_ascii_lowercase().as_str() {
            "true" | "1" => Some(true),
            "false" | "0" => Some(false),
            _ => None,
        });

    LauncherPreferencesSnapshot {
        last_tool,
        last_models,
        embedded_proxy,
    }
}

pub(super) async fn save_launcher_preferences(
    app: &App,
    tool: Option<&str>,
    model: Option<&str>,
    last_tool: Option<&str>,
    embedded_proxy: Option<bool>,
) -> anyhow::Result<LauncherPreferencesSnapshot> {
    let canonical_tool = match tool {
        Some(raw) => Some(
            normalize_launcher_tool(raw)
                .ok_or_else(|| anyhow::anyhow!("不支持的启动器工具：{raw}"))?,
        ),
        None => None,
    };
    let canonical_last_tool = match last_tool {
        Some(raw) => Some(
            normalize_launcher_tool(raw)
                .ok_or_else(|| anyhow::anyhow!("不支持的启动器工具：{raw}"))?,
        ),
        None => None,
    };
    if model.is_some() && canonical_tool.is_none() {
        anyhow::bail!("请选择开发工具");
    }

    let _guard = app.mutation.lock().await;
    let mut prefs = load_launcher_preferences(app).await;

    if let (Some(tool_key), Some(raw_model)) = (canonical_tool, model) {
        let clean_model = normalize_launcher_model_pref(raw_model)?;
        prefs.last_models.insert(tool_key.to_owned(), clean_model);
        let encoded = serde_json::to_string(&prefs.last_models)?;
        app.store
            .set_setting(LAUNCHER_LAST_MODELS_SETTING_KEY, &encoded)
            .await?;
    }

    if let Some(next_tool) = canonical_last_tool {
        app.store
            .set_setting(LAUNCHER_LAST_TOOL_SETTING_KEY, next_tool)
            .await?;
        prefs.last_tool = Some(next_tool.to_owned());
    }

    if let Some(enabled) = embedded_proxy {
        app.store
            .set_setting(
                LAUNCHER_EMBEDDED_PROXY_SETTING_KEY,
                if enabled { "true" } else { "false" },
            )
            .await?;
        prefs.embedded_proxy = Some(enabled);
    }

    Ok(prefs)
}

pub(super) async fn launcher_terminals(State(app): State<Arc<App>>) -> Response {
    let terminals = crate::agy_launcher::detect_terminals();
    let preferred = match app.store.get_setting(PREFERRED_TERMINAL_SETTING_KEY).await {
        Ok(Some(saved)) if saved.trim().eq_ignore_ascii_case("embedded") => "embedded".to_owned(),
        Ok(Some(saved)) => match saved.parse::<crate::agy_launcher::TerminalApp>() {
            Ok(term) => term.as_str().to_owned(),
            Err(_) => "embedded".to_owned(),
        },
        _ => "embedded".to_owned(),
    };
    let (last_project_dir, recent_projects) = load_launcher_dir_prefs(&app).await;
    let prefs = load_launcher_preferences(&app).await;
    let cli_tools = tokio::task::spawn_blocking(crate::embedded_terminal::detect_cli_tools)
        .await
        .unwrap_or_else(|_| crate::embedded_terminal::detect_cli_tools());
    Json(json!({
        "terminals": terminals,
        "preferred": preferred,
        "last_project_dir": last_project_dir,
        "recent_projects": recent_projects,
        "last_tool": prefs.last_tool,
        "last_models": prefs.last_models,
        "embedded_proxy": prefs.embedded_proxy,
        "cli_tools": cli_tools,
    }))
    .into_response()
}

#[derive(serde::Deserialize)]
pub(super) struct LauncherPreferencesInput {
    #[serde(default)]
    tool: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    last_tool: Option<String>,
    #[serde(default)]
    embedded_proxy: Option<bool>,
}

pub(super) async fn launcher_set_preferences(
    State(app): State<Arc<App>>,
    Json(input): Json<LauncherPreferencesInput>,
) -> Response {
    match save_launcher_preferences(
        &app,
        input.tool.as_deref(),
        input.model.as_deref(),
        input.last_tool.as_deref(),
        input.embedded_proxy,
    )
    .await
    {
        Ok(prefs) => Json(json!({
            "ok": true,
            "last_tool": prefs.last_tool,
            "last_models": prefs.last_models,
            "embedded_proxy": prefs.embedded_proxy,
        }))
        .into_response(),
        Err(err) => error(err),
    }
}

fn default_record_recent() -> bool {
    true
}

#[derive(serde::Deserialize)]
pub(super) struct LauncherProjectDirInput {
    project_dir: String,
    #[serde(default = "default_record_recent")]
    record_recent: bool,
}

pub(super) async fn launcher_set_project_dir(
    State(app): State<Arc<App>>,
    Json(input): Json<LauncherProjectDirInput>,
) -> Response {
    match save_launcher_project_dir(&app, &input.project_dir, input.record_recent).await {
        Ok((last_project_dir, recent_projects)) => Json(json!({
            "ok": true,
            "last_project_dir": last_project_dir,
            "recent_projects": recent_projects,
        }))
        .into_response(),
        Err(err) => error(err),
    }
}

#[derive(serde::Deserialize)]
pub(super) struct PreferredTerminalInput {
    terminal: String,
}

pub(super) async fn launcher_set_preferred(
    State(app): State<Arc<App>>,
    Json(input): Json<PreferredTerminalInput>,
) -> Response {
    let normalized = input.terminal.trim();
    let saved_value: String = if normalized.eq_ignore_ascii_case("embedded") {
        "embedded".to_owned()
    } else {
        match normalized.parse::<crate::agy_launcher::TerminalApp>() {
            Ok(term) => term.as_str().to_owned(),
            Err(err) => return error(err),
        }
    };
    match app
        .store
        .set_setting(PREFERRED_TERMINAL_SETTING_KEY, &saved_value)
        .await
    {
        Ok(()) => Json(json!({"ok": true, "preferred": saved_value})).into_response(),
        Err(err) => error(err),
    }
}

fn normalize_launcher_model(model: Option<&str>, expected_wire: &str) -> Option<String> {
    let raw = model?.trim();
    if raw.is_empty() {
        return None;
    }
    if connections::is_model_id(raw) {
        if let Some(readable) = connections::readable_alias_for_launcher(raw, expected_wire) {
            return Some(readable);
        }
    }
    Some(raw.to_owned())
}

pub(super) fn resolve_launcher_target(
    base_url: &str,
    model: Option<&str>,
    expected_wire: &str,
    cross_pool_auto: bool,
) -> crate::embedded_terminal::LaunchTargetOverride {
    if cross_pool_auto {
        if let Some(raw_input) = model.map(str::trim).filter(|s| !s.is_empty()) {
            // Respect explicit legacy `connection/...` and `pool/...` pins BEFORE normalization.
            if connections::is_model_id(raw_input) || raw_input.starts_with("pool/") {
                return crate::embedded_terminal::LaunchTargetOverride {
                    base_url: base_url.to_owned(),
                    model: Some(raw_input.to_owned()),
                    auto_split_scope: false,
                    force_pin_claude_helpers: connections::is_model_id(raw_input),
                };
            }
        }
        let normalized = normalize_launcher_model(model, expected_wire);
        let Some(ref raw) = normalized else {
            return crate::embedded_terminal::LaunchTargetOverride {
                base_url: crate::agy_launcher::apply_auto_route_scope_url(base_url),
                model: None,
                auto_split_scope: false,
                force_pin_claude_helpers: false,
            };
        };
        // Explicit route scopes (`my/*`, `cat/*`, `cat/<slug>/*`, `cat/<slug>/my/*`, `pin/*`)
        // MUST NEVER be downgraded to `/r/auto`, even if a caller passes `cross_pool_auto = true`.
        if let Some((scope, locked_bare)) =
            connections::resolve_launcher_scope_and_model(raw, expected_wire)
        {
            if connections::is_readable_alias_prefix(&locked_bare)
                || connections::is_model_id(&locked_bare)
                || locked_bare.starts_with("pool/")
            {
                return crate::embedded_terminal::LaunchTargetOverride {
                    base_url: base_url.to_owned(),
                    model: normalized,
                    auto_split_scope: false,
                    force_pin_claude_helpers: true,
                };
            }
            if !matches!(scope, connections::RouteScope::Auto) {
                let clean_base = base_url.trim_end_matches('/');
                return crate::embedded_terminal::LaunchTargetOverride {
                    base_url: format!("{clean_base}{}", scope.path_prefix()),
                    model: Some(locked_bare),
                    auto_split_scope: false,
                    force_pin_claude_helpers: true,
                };
            }
            return crate::embedded_terminal::LaunchTargetOverride {
                base_url: crate::agy_launcher::apply_auto_route_scope_url(base_url),
                model: Some(locked_bare),
                auto_split_scope: false,
                force_pin_claude_helpers: false,
            };
        }
        if connections::is_model_id(raw)
            || raw.starts_with("pool/")
            || (connections::is_readable_alias_prefix(raw)
                && connections::is_literal_non_cat_model(raw))
        {
            return crate::embedded_terminal::LaunchTargetOverride {
                base_url: base_url.to_owned(),
                model: normalized,
                auto_split_scope: false,
                force_pin_claude_helpers: false,
            };
        }
        // If an explicit `my/...`, `cat/...`, or `pin/...` alias did not resolve to any currently
        // saved connection (for example, a source was deleted before restart), fail closed on its
        // locked scope instead of rewriting to `/r/auto` and hijacking or billing another pool.
        if connections::is_readable_alias_prefix(raw) {
            return crate::embedded_terminal::LaunchTargetOverride {
                base_url: base_url.to_owned(),
                model: normalized,
                auto_split_scope: true,
                force_pin_claude_helpers: false,
            };
        }
        let (auto_base, auto_model) =
            crate::agy_launcher::apply_cross_pool_auto_scope(base_url, Some(raw));
        return crate::embedded_terminal::LaunchTargetOverride {
            base_url: auto_base,
            model: auto_model,
            auto_split_scope: false,
            force_pin_claude_helpers: true,
        };
    }
    let normalized = normalize_launcher_model(model, expected_wire);
    let Some(ref raw) = normalized else {
        return crate::embedded_terminal::LaunchTargetOverride {
            base_url: base_url.to_owned(),
            model: None,
            auto_split_scope: true,
            force_pin_claude_helpers: false,
        };
    };
    if let Some((scope, bare)) =
        connections::resolve_launcher_scope_and_model(raw, expected_wire)
    {
        if connections::is_readable_alias_prefix(&bare)
            || connections::is_model_id(&bare)
            || bare.starts_with("pool/")
        {
            return crate::embedded_terminal::LaunchTargetOverride {
                base_url: base_url.to_owned(),
                model: normalized,
                auto_split_scope: false,
                force_pin_claude_helpers: true,
            };
        }
        let clean_base = base_url.trim_end_matches('/');
        return crate::embedded_terminal::LaunchTargetOverride {
            base_url: format!("{clean_base}{}", scope.path_prefix()),
            model: Some(bare),
            auto_split_scope: false,
            force_pin_claude_helpers: true,
        };
    }
    if connections::is_readable_alias_prefix(raw) && connections::is_literal_non_cat_model(raw) {
        return crate::embedded_terminal::LaunchTargetOverride {
            base_url: base_url.to_owned(),
            model: normalized,
            auto_split_scope: false,
            force_pin_claude_helpers: false,
        };
    }
    crate::embedded_terminal::LaunchTargetOverride {
        base_url: base_url.to_owned(),
        model: normalized,
        auto_split_scope: true,
        force_pin_claude_helpers: false,
    }
}

pub(super) async fn launcher_agy_preview(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<crate::agy_launcher::AgyLaunchRequest>,
) -> Response {
    let base_url = launcher_base_url(&headers);
    let target = resolve_launcher_target(
        &base_url,
        req.model.as_deref(),
        "gemini",
        req.cross_pool_auto.unwrap_or(false),
    );
    match crate::agy_launcher::build_launch_plan_with_options(
        std::path::Path::new(&req.project_dir),
        &target.base_url,
        &app.api_token,
        target.model.as_deref(),
        &req.extra_args,
        target.auto_split_scope,
        req.skip_permissions,
    ) {
        Ok(plan) => ([("cache-control", "no-store")], Json(plan)).into_response(),
        Err(err) => error(err),
    }
}

pub(super) async fn launcher_agy_launch(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<crate::agy_launcher::AgyLaunchRequest>,
) -> Response {
    let base_url = launcher_base_url(&headers);
    let model = normalize_launcher_model(req.model.as_deref(), "gemini");
    let target = resolve_launcher_target(
        &base_url,
        req.model.as_deref(),
        "gemini",
        req.cross_pool_auto.unwrap_or(false),
    );
    let plan = match crate::agy_launcher::build_launch_plan_with_options(
        std::path::Path::new(&req.project_dir),
        &target.base_url,
        &app.api_token,
        target.model.as_deref(),
        &req.extra_args,
        target.auto_split_scope,
        req.skip_permissions,
    ) {
        Ok(plan) => plan,
        Err(err) => return error(err),
    };
    let terminal = match req.terminal {
        Some(term) => term,
        None => {
            let detected = crate::agy_launcher::detect_terminals();
            resolve_preferred_terminal(&app, &detected).await
        }
    };
    let launchers_dir = app.data_dir_path().join("launchers");
    match crate::agy_launcher::launch_in_terminal(terminal, &plan, &launchers_dir) {
        Ok(()) => {
            let _ = save_launcher_preferences(
                &app,
                Some("agy"),
                Some(model.as_deref().unwrap_or("")),
                Some("agy"),
                None,
            )
            .await;
            Json(json!({"ok": true, "terminal": terminal})).into_response()
        }
        Err(err) => error(err),
    }
}

pub(super) async fn launcher_codex_preview(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<crate::agy_launcher::AgyLaunchRequest>,
) -> Response {
    let base_url = launcher_base_url(&headers);
    let target = resolve_launcher_target(
        &base_url,
        req.model.as_deref(),
        "responses",
        req.cross_pool_auto.unwrap_or(false),
    );
    let codex_no_daemon =
        tokio::task::spawn_blocking(crate::embedded_terminal::detect_codex_supports_no_daemon)
            .await
            .unwrap_or(false);
    match crate::agy_launcher::build_codex_launch_plan_with_options(
        std::path::Path::new(&req.project_dir),
        &target.base_url,
        &app.api_token,
        target.model.as_deref(),
        &req.extra_args,
        target.auto_split_scope,
        req.skip_permissions,
        codex_no_daemon,
    ) {
        Ok(plan) => ([("cache-control", "no-store")], Json(plan)).into_response(),
        Err(err) => error(err),
    }
}

pub(super) async fn launcher_codex_launch(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<crate::agy_launcher::AgyLaunchRequest>,
) -> Response {
    let base_url = launcher_base_url(&headers);
    let model = normalize_launcher_model(req.model.as_deref(), "responses");
    let target = resolve_launcher_target(
        &base_url,
        req.model.as_deref(),
        "responses",
        req.cross_pool_auto.unwrap_or(false),
    );
    let codex_no_daemon =
        tokio::task::spawn_blocking(crate::embedded_terminal::detect_codex_supports_no_daemon)
            .await
            .unwrap_or(false);
    let plan = match crate::agy_launcher::build_codex_launch_plan_with_options(
        std::path::Path::new(&req.project_dir),
        &target.base_url,
        &app.api_token,
        target.model.as_deref(),
        &req.extra_args,
        target.auto_split_scope,
        req.skip_permissions,
        codex_no_daemon,
    ) {
        Ok(plan) => plan,
        Err(err) => return error(err),
    };
    let terminal = match req.terminal {
        Some(term) => term,
        None => {
            let detected = crate::agy_launcher::detect_terminals();
            resolve_preferred_terminal(&app, &detected).await
        }
    };
    let launchers_dir = app.data_dir_path().join("launchers");
    match crate::agy_launcher::launch_in_terminal(terminal, &plan, &launchers_dir) {
        Ok(()) => {
            let _ = save_launcher_preferences(
                &app,
                Some("codex"),
                Some(model.as_deref().unwrap_or("")),
                Some("codex"),
                None,
            )
            .await;
            Json(json!({"ok": true, "terminal": terminal})).into_response()
        }
        Err(err) => error(err),
    }
}

pub(super) async fn launcher_claude_preview(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<crate::agy_launcher::AgyLaunchRequest>,
) -> Response {
    let base_url = launcher_base_url(&headers);
    let target = resolve_launcher_target(
        &base_url,
        req.model.as_deref(),
        "messages",
        req.cross_pool_auto.unwrap_or(false),
    );
    match crate::agy_launcher::build_claude_launch_plan_with_options(
        std::path::Path::new(&req.project_dir),
        &target.base_url,
        &app.api_token,
        target.model.as_deref(),
        &req.extra_args,
        target.auto_split_scope,
        target.force_pin_claude_helpers,
        req.skip_permissions,
    ) {
        Ok(plan) => ([("cache-control", "no-store")], Json(plan)).into_response(),
        Err(err) => error(err),
    }
}

pub(super) async fn launcher_claude_launch(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<crate::agy_launcher::AgyLaunchRequest>,
) -> Response {
    let base_url = launcher_base_url(&headers);
    let model = normalize_launcher_model(req.model.as_deref(), "messages");
    let target = resolve_launcher_target(
        &base_url,
        req.model.as_deref(),
        "messages",
        req.cross_pool_auto.unwrap_or(false),
    );
    let plan = match crate::agy_launcher::build_claude_launch_plan_with_options(
        std::path::Path::new(&req.project_dir),
        &target.base_url,
        &app.api_token,
        target.model.as_deref(),
        &req.extra_args,
        target.auto_split_scope,
        target.force_pin_claude_helpers,
        req.skip_permissions,
    ) {
        Ok(plan) => plan,
        Err(err) => return error(err),
    };
    let terminal = match req.terminal {
        Some(term) => term,
        None => {
            let detected = crate::agy_launcher::detect_terminals();
            resolve_preferred_terminal(&app, &detected).await
        }
    };
    let launchers_dir = app.data_dir_path().join("launchers");
    match crate::agy_launcher::launch_in_terminal(terminal, &plan, &launchers_dir) {
        Ok(()) => {
            let _ = save_launcher_preferences(
                &app,
                Some("claude"),
                Some(model.as_deref().unwrap_or("")),
                Some("claude"),
                None,
            )
            .await;
            Json(json!({"ok": true, "terminal": terminal})).into_response()
        }
        Err(err) => error(err),
    }
}
