use super::aliases::{compute_readable_aliases, is_model_id, resolve};
use super::antigravity;
use super::claude;
use super::codex;
use super::forward::failure;
use super::gemini;
use super::lifecycle::disable_offers_for_connection;
use super::sale::{cap_gemini_output_tokens, parse_gemini_sale_path, AntigravitySale, LaneUnusable};
use super::sale_lanes::{CodexSale, SaleDispatch, SaleRoute};
use super::storage::{persist, saved};
use super::types::{
    normalize_origin, Connection, PrivateBridgeOffer, Protocol, ERR_CAT_PLATFORM_LOCAL_ONLY,
    MAX_PRIVATE_BRIDGE_OFFERS,
};
use crate::{
    config::Config,
    net_policy::EgressMode,
    state::App,
};
use anyhow::{anyhow, ensure, Context, Result};
use asale_client_core::protocol::HttpRequestPayload;
use axum::{
    extract::{Path, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use reqwest::Url;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

pub(super) fn is_loopback_host(host: &str) -> bool {
    let bare = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.');
    bare.eq_ignore_ascii_case("localhost")
        || bare.to_ascii_lowercase().ends_with(".localhost")
        || bare
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

pub(super) fn is_loopback_base_url(base: &str) -> bool {
    let Ok(url) = Url::parse(base.trim()) else {
        return false;
    };
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    url.host_str().is_some_and(is_loopback_host)
}

pub(super) fn parse_loopback_host_port(raw_host: &str) -> Option<u16> {
    let trimmed = raw_host.trim();
    if trimmed.is_empty() {
        return None;
    }
    let url = Url::parse(&format!("http://{trimmed}")).ok()?;
    let host = url.host_str()?;
    if !is_loopback_host(host) {
        return None;
    }
    url.port_or_known_default()
}

pub(crate) struct PrivateBridgeOriginCtx {
    effective_cat_origin: Option<String>,
    bound_cat_origin: Option<String>,
    own_loopback_ports: Vec<u16>,
}

pub(crate) async fn build_private_bridge_origin_ctx(
    app: &App,
    cfg: &Config,
    host_header: Option<&str>,
) -> PrivateBridgeOriginCtx {
    let (effective_gw, _, _) = app.resolve_global_cat_relay(cfg).await;
    let effective_cat_origin = normalize_origin(&effective_gw);
    let bound_cat_origin = app
        .binding
        .read()
        .await
        .as_ref()
        .and_then(|b| normalize_origin(&b.gateway_url));
    let mut own_loopback_ports = Vec::new();
    if let Some(p) = app.local_listen_port() {
        own_loopback_ports.push(p);
    }
    if let Some(p) = host_header.and_then(parse_loopback_host_port) {
        if !own_loopback_ports.contains(&p) {
            own_loopback_ports.push(p);
        }
    }
    PrivateBridgeOriginCtx {
        effective_cat_origin,
        bound_cat_origin,
        own_loopback_ports,
    }
}

pub(crate) fn check_private_bridge_origin_with_ctx(
    conn: &Connection,
    ctx: &PrivateBridgeOriginCtx,
) -> Result<()> {
    ensure!(
        conn.protocol != Protocol::CatPlatform,
        ERR_CAT_PLATFORM_LOCAL_ONLY
    );
    let conn_origin = normalize_origin(&conn.normalized_origin());
    if let (Some(co), Some(gw)) = (conn_origin.as_deref(), ctx.effective_cat_origin.as_deref()) {
        ensure!(
            !co.eq_ignore_ascii_case(gw),
            "此来源指向当前 CAT 网关地址，暂不支持映射到 CAT，避免重复转发"
        );
    }
    if let (Some(co), Some(bgw)) = (conn_origin.as_deref(), ctx.bound_cat_origin.as_deref()) {
        ensure!(
            !co.eq_ignore_ascii_case(bgw),
            "此来源指向已绑定的 CAT 网关地址，暂不支持映射到 CAT，避免重复转发"
        );
    }
    if let Ok(parsed) = Url::parse(conn.base.trim()) {
        if let Some(host) = parsed.host_str() {
            if is_loopback_host(host) {
                if let Some(tp) = parsed.port_or_known_default() {
                    ensure!(
                        !ctx.own_loopback_ports.contains(&tp),
                        "此来源指向 ModelCat 本机端口，暂不支持映射到 CAT，避免重复转发"
                    );
                }
            }
        }
    }
    Ok(())
}

pub(crate) async fn validate_private_bridge_origin(
    app: &App,
    conn: &Connection,
    cfg: &Config,
    host_header: Option<&str>,
) -> Result<()> {
    let ctx = build_private_bridge_origin_ctx(app, cfg, host_header).await;
    check_private_bridge_origin_with_ctx(conn, &ctx)
}

#[derive(Deserialize)]
pub(crate) struct PrivateBridgeToggle {
    enabled: bool,
}

pub(crate) async fn set_private_bridge(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: axum::http::HeaderMap,
    Json(input): Json<PrivateBridgeToggle>,
) -> Response {
    let host_header = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let _mutation_guard = app.mutation.lock().await;
    let _guard = app.connection_setup.lock().await;
    let mut entries = match saved() {
        Ok(list) => list,
        Err(err) => return failure(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    let Some(idx) = entries.iter().position(|e| e.id == id) else {
        return failure(StatusCode::NOT_FOUND, "未找到该来源");
    };
    if entries[idx].protocol == Protocol::CatPlatform {
        return failure(StatusCode::BAD_REQUEST, ERR_CAT_PLATFORM_LOCAL_ONLY);
    }
    let cfg = app.config.read().await.clone();
    if input.enabled {
        if let Err(err) = validate_private_bridge_origin(
            &app,
            &entries[idx],
            &cfg,
            host_header.as_deref(),
        )
        .await
        {
            return failure(StatusCode::BAD_REQUEST, err);
        }
    }
    entries[idx].private_bridge_enabled = input.enabled;
    if let Err(err) = persist(&entries) {
        return failure(StatusCode::INTERNAL_SERVER_ERROR, err);
    }
    let origin_ctx = build_private_bridge_origin_ctx(&app, &cfg, host_header.as_deref()).await;
    let view = entries[idx].view_with_context_and_origin(
        Some(&app.connection_pool),
        Some(&app.proxy_clients),
        Some(&cfg.quota_guard),
        Some(&origin_ctx),
        crate::state::now(),
    );
    drop(_guard);
    drop(_mutation_guard);
    app.private_offers_changed.notify_one();
    crate::gateway::sync_private_offers_best_effort(Arc::clone(&app));
    Json(view).into_response()
}

#[derive(Deserialize)]
pub(crate) struct ConnectionEnabledToggle {
    enabled: bool,
}

pub(crate) async fn set_enabled(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    headers: axum::http::HeaderMap,
    Json(input): Json<ConnectionEnabledToggle>,
) -> Response {
    let host_header = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let _mutation_guard = app.mutation.lock().await;
    let _guard = app.connection_setup.lock().await;
    let mut entries = match saved() {
        Ok(list) => list,
        Err(err) => return failure(StatusCode::INTERNAL_SERVER_ERROR, err),
    };
    let Some(idx) = entries.iter().position(|e| e.id == id) else {
        return failure(StatusCode::NOT_FOUND, "未找到该来源");
    };
    let became_disabled = entries[idx].enabled && !input.enabled;
    let is_cat_platform = entries[idx].protocol == Protocol::CatPlatform;
    let bridge_affected = entries[idx].private_bridge_enabled;
    entries[idx].enabled = input.enabled;
    if let Err(err) = persist(&entries) {
        return failure(StatusCode::INTERNAL_SERVER_ERROR, err);
    }
    if is_cat_platform {
        app.cat_catalog_gen
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
    let cfg = app.config.read().await.clone();
    let origin_ctx = build_private_bridge_origin_ctx(&app, &cfg, host_header.as_deref()).await;
    let aliases = compute_readable_aliases(&entries);
    let pricing = app.pricing.read().await.clone();
    let view = entries[idx].view_with_context_origin_and_aliases(
        Some(&app.connection_pool),
        Some(&app.proxy_clients),
        Some(&cfg.quota_guard),
        Some(&origin_ctx),
        Some(&aliases),
        Some(&pricing),
        crate::state::now(),
    );
    drop(_guard);
    drop(_mutation_guard);
    if became_disabled {
        match disable_offers_for_connection(&app, &id).await {
            Ok(disabled_models) => {
                app.disable_gateway_quotes(disabled_models, "disable_connection")
                    .await;
            }
            Err(err) => {
                tracing::warn!(
                    connection_id = %id,
                    error = %err,
                    "failed to disable offers after pausing connection"
                );
            }
        }
    }
    if bridge_affected {
        app.private_offers_changed.notify_one();
        crate::gateway::sync_private_offers_best_effort(Arc::clone(&app));
    }
    Json(view).into_response()
}

pub(crate) async fn reset_all_private_bridges(app: &App) -> Result<usize> {
    let _guard = app.connection_setup.lock().await;
    let mut entries = saved()?;
    let mut changed = 0usize;
    for entry in &mut entries {
        if entry.private_bridge_enabled {
            entry.private_bridge_enabled = false;
            changed += 1;
        }
    }
    if changed > 0 {
        persist(&entries)?;
    }
    Ok(changed)
}

pub(crate) async fn private_bridge_enabled_count_from_entries(
    app: &App,
    cfg: &Config,
    entries: &[Connection],
) -> usize {
    let origin_ctx = build_private_bridge_origin_ctx(app, cfg, None).await;
    entries
        .iter()
        .filter(|conn| {
            conn.enabled
                && conn.private_bridge_enabled
                && conn.protocol != Protocol::CatPlatform
                && check_private_bridge_origin_with_ctx(conn, &origin_ctx).is_ok()
        })
        .count()
}

pub(crate) async fn private_bridge_enabled_count(app: &App, cfg: &Config) -> usize {
    let entries = match saved() {
        Ok(list) => list,
        Err(_) => return 0,
    };
    private_bridge_enabled_count_from_entries(app, cfg, &entries).await
}

pub(crate) async fn private_bridge_model_summary(
    app: &App,
    cfg: &Config,
) -> (usize, Option<String>, Option<String>) {
    let offers = match private_bridge_offers(app, cfg).await {
        Ok(list) => list,
        Err(_) => return (0, None, None),
    };
    let mut unique: Vec<(String, String)> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for offer in offers {
        if seen.insert(offer.model.clone()) {
            unique.push((offer.model, offer.wire));
        }
    }
    let sample = unique.first().map(|(m, _)| format!("my/{m}"));
    let sample_wire = unique
        .first()
        .map(|(_, w)| w.trim().to_owned())
        .filter(|w| !w.is_empty());
    (unique.len(), sample, sample_wire)
}

pub(super) fn is_valid_private_bridge_model_name(canonical: &str) -> bool {
    !canonical.is_empty()
        && canonical.len() <= 128
        && !canonical.starts_with("my/")
        && !canonical.contains('/')
        && !canonical.contains('|')
        && !canonical
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
}

pub(crate) async fn private_bridge_offers(
    app: &App,
    cfg: &Config,
) -> Result<Vec<PrivateBridgeOffer>> {
    let entries = saved()?;
    let origin_ctx = build_private_bridge_origin_ctx(app, cfg, None).await;
    let non_chat_filters = app.pricing.read().await.effective_non_chat_filters();
    let mut out = Vec::new();
    let mut seen: std::collections::HashSet<(String, String, String)> =
        std::collections::HashSet::new();
    'outer: for conn in entries {
        if !conn.enabled || !conn.private_bridge_enabled || conn.protocol == Protocol::CatPlatform {
            continue;
        }
        if check_private_bridge_origin_with_ctx(&conn, &origin_ctx).is_err() {
            continue;
        }
        let provider = conn.offer_provider().to_owned();
        let wire = conn.protocol.wire().to_owned();
        if wire.is_empty() {
            continue;
        }
        let source_kind = conn.market_source_kind().as_str().to_owned();
        for (index, raw_model) in conn.models.iter().enumerate() {
            let canonical = raw_model.trim().trim_start_matches("models/");
            if !is_valid_private_bridge_model_name(canonical)
                || non_chat_filters.matches(canonical)
            {
                continue;
            }
            if !seen.insert((conn.id.clone(), canonical.to_owned(), wire.clone())) {
                continue;
            }
            let (context_window, max_output_tokens) =
                crate::model_capabilities::local_limits(canonical);
            out.push(PrivateBridgeOffer {
                connection_ref: conn.id.clone(),
                model: canonical.to_owned(),
                upstream_model: conn.model_id(index),
                provider: provider.clone(),
                wire: wire.clone(),
                source_kind: source_kind.clone(),
                context_window,
                max_output_tokens,
                paused: cfg.private_bridge_paused,
            });
            if out.len() >= MAX_PRIVATE_BRIDGE_OFFERS {
                break 'outer;
            }
        }
    }
    Ok(out)
}

pub(super) async fn resolve_private_route_proxy_and_canary(
    app: &App,
    pinned: &Connection,
    config: &Config,
    provider: &str,
    target_url: &str,
) -> Result<Option<String>> {
    let resolved_proxy = app
        .resolve_effective_proxy_url(&pinned.network_policy, config)
        .await
        .map_err(|e| anyhow::Error::new(LaneUnusable(format!("网络出口配置无效：{e}"))))?;
    let is_oauth = pinned.protocol == Protocol::Antigravity
        || pinned.is_codex_oauth()
        || pinned.is_claude_oauth();
    let needs_canary = matches!(
        pinned.network_policy.mode,
        EgressMode::DedicatedProxy { .. } | EgressMode::CatRelay { .. }
    ) || (is_oauth
        && matches!(pinned.network_policy.mode, EgressMode::InheritWorkspace)
        && resolved_proxy.is_some());
    if needs_canary {
        let canary_client = app
            .proxy_clients
            .client_for_resolved(resolved_proxy.clone(), false, true)
            .map_err(|e| anyhow::Error::new(LaneUnusable(format!("网络出口配置无效：{e}"))))?;
        if let Err(err) = app
            .proxy_clients
            .verify_egress_canary(
                &pinned.network_policy,
                &canary_client,
                provider,
                target_url,
                resolved_proxy.as_deref(),
                None,
                None,
            )
            .await
        {
            return Err(anyhow::Error::new(LaneUnusable(err)));
        }
    }
    Ok(resolved_proxy)
}

/// Dedicated exact-pin dispatch for signed `private_self` jobs.
///
/// Security invariants:
/// - NEVER calls `sale_route` or `select_pool_connection` (zero sibling substitution).
/// - Bypasses `cfg.paused`, `daily_market_cap`, `quota_guard`, and public market checks.
/// - Enforces `!cfg.private_bridge_paused`, exact `conn.id == target.connection_ref`,
///   `conn.enabled && conn.private_bridge_enabled`, non-`CatPlatform`, provider & wire match,
///   anti-loop origin validation, and preserves `conn.network_policy` + `verify_egress_canary`
///   consistently across all connection types.
pub(crate) async fn private_route(
    app: &Arc<App>,
    payload: &mut HttpRequestPayload,
    target: &asale_client_core::protocol::PrivateTarget,
) -> Result<SaleDispatch> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let config = app.config.read().await.clone();
    ensure!(!config.private_bridge_paused, "远程访问已暂停");
    ensure!(is_model_id(&payload.model), "远程访问任务缺少远程调用 ID");
    let (pinned, model) = resolve(&payload.model)?;
    ensure!(
        pinned.id == target.connection_ref,
        "远程访问目标来源不匹配"
    );
    ensure!(pinned.enabled, "此模型来源已停用");
    ensure!(pinned.private_bridge_enabled, "此来源未映射到 CAT");
    ensure!(
        pinned.protocol != Protocol::CatPlatform,
        ERR_CAT_PLATFORM_LOCAL_ONLY
    );
    ensure!(
        payload.upstream.provider == pinned.offer_provider(),
        "远程访问任务与来源提供商不符"
    );
    if !target.upstream_model.trim().is_empty() {
        ensure!(
            target.upstream_model == payload.model,
            "远程访问任务模型与签名目标不符"
        );
    }
    if !target.provider.trim().is_empty() {
        ensure!(
            target.provider == payload.upstream.provider,
            "远程访问任务提供商与签名目标不符"
        );
    }
    if !target.model.trim().is_empty() {
        let target_canonical = target
            .model
            .trim()
            .strip_prefix("my/")
            .unwrap_or(target.model.trim())
            .trim_start_matches("models/");
        let resolved_canonical = model.trim().trim_start_matches("models/");
        ensure!(
            target_canonical == resolved_canonical,
            "远程访问任务模型与签名目标不符"
        );
    }
    ensure!(
        !target.wire.is_empty() && target.wire == pinned.protocol.wire(),
        "远程访问任务与来源协议不符"
    );
    ensure!(payload.upstream.method == "POST", "远程访问请求方法无效");
    validate_private_bridge_origin(app, &pinned, &config, None).await?;

    let protocol = pinned.protocol;
    let path = Url::parse(&payload.upstream.url)?.path().to_owned();

    if protocol == Protocol::Antigravity {
        let method = parse_gemini_sale_path(&path).context("请求协议与来源不匹配")?;
        let is_stream = method == "streamGenerateContent";
        let mut body: Value = serde_json::from_slice(&STANDARD.decode(&payload.upstream.body_b64)?)?;
        ensure!(body.is_object(), "任务消息格式无效");
        cap_gemini_output_tokens(&mut body, payload.budget_tokens)?;
        let clean_model = model.trim().trim_start_matches("models/").to_owned();
        let endpoints = app.antigravity_endpoints().await;
        let resolved_proxy = resolve_private_route_proxy_and_canary(
            app,
            &pinned,
            &config,
            "antigravity",
            &endpoints.inference_base,
        )
        .await?;
        let chosen = antigravity::ensure_fresh(app, &pinned.id, false, &endpoints).await?;
        let (chosen, project) = antigravity::ensure_project(app, &chosen.id, &endpoints).await?;
        let http = app
            .proxy_clients
            .client_for_resolved(resolved_proxy, is_stream, true)
            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
        let body_bytes = serde_json::to_vec(&body)?;
        return Ok(SaleDispatch::Antigravity(AntigravitySale {
            app: Arc::clone(app),
            connection: chosen,
            model: clean_model,
            is_stream,
            body_bytes,
            project,
            endpoints,
            http,
            lease: None,
            sticky_key: None,
        }));
    }

    if protocol == Protocol::GeminiApiKey {
        let method = parse_gemini_sale_path(&path).context("请求协议与来源不匹配")?;
        let is_stream = method == "streamGenerateContent";
        let mut body: Value = serde_json::from_slice(&STANDARD.decode(&payload.upstream.body_b64)?)?;
        ensure!(body.is_object(), "任务消息格式无效");
        cap_gemini_output_tokens(&mut body, payload.budget_tokens)?;
        let clean_model = model.trim().trim_start_matches("models/").to_owned();
        let gemini_base = gemini::normalize_base(&pinned.base)
            .unwrap_or_else(|_| gemini::DEFAULT_GEMINI_BASE.to_owned());
        let resolved_proxy = resolve_private_route_proxy_and_canary(
            app,
            &pinned,
            &config,
            pinned.offer_provider(),
            &gemini_base,
        )
        .await?;
        payload.stream = is_stream;
        payload.upstream.body_b64 = STANDARD.encode(serde_json::to_vec(&body)?);
        payload.upstream.url = if is_stream {
            format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{clean_model}:streamGenerateContent?alt=sse"
            )
        } else {
            format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{clean_model}:generateContent"
            )
        };
        payload.upstream.headers.clear();
        payload
            .upstream
            .headers
            .insert("content-type".into(), json!("application/json"));
        let http = app
            .proxy_clients
            .client_for_resolved(resolved_proxy, is_stream, true)
            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
        return Ok(SaleDispatch::Executor(SaleRoute {
            connection: pinned,
            model: clean_model,
            http,
            pool: Arc::clone(&app.connection_pool),
            lease: std::sync::Mutex::new(None),
            sticky_key: None,
        }));
    }

    let path_ok = if protocol == Protocol::Responses {
        path == "/v1/responses" || path == "/backend-api/codex/responses"
    } else {
        path == format!("/v1/{}", protocol.resource())
    };
    ensure!(path_ok, "请求协议与来源不匹配");
    let mut body: Value = serde_json::from_slice(&STANDARD.decode(&payload.upstream.body_b64)?)?;
    ensure!(body.is_object(), "任务消息格式无效");

    if pinned.is_codex_oauth() {
        if let Some(limit) = body["max_output_tokens"].as_i64() {
            ensure!(limit > 0, "任务输出上限无效");
            body["max_output_tokens"] = json!(limit.min(payload.budget_tokens));
        }
        crate::control::prepare_codex_body(&mut body);
        body["stream"] = json!(true);
        body["store"] = json!(false);
        if !body["instructions"].is_string() {
            body["instructions"] = json!("You are a helpful assistant.");
        }
        let codex_endpoint = Url::parse(&pinned.base)
            .and_then(|base| base.join("responses"))
            .unwrap_or_else(|_| {
                Url::parse("https://chatgpt.com/backend-api/codex/responses")
                    .expect("static codex responses url")
            });
        let resolved_proxy = resolve_private_route_proxy_and_canary(
            app,
            &pinned,
            &config,
            "codex",
            codex_endpoint.as_str(),
        )
        .await?;
        let chosen = codex::refresh_if_needed(app, &pinned.id, false).await?;
        let mut ws_body = body.clone();
        ws_body["model"] = json!(model);
        payload.upstream.body_b64 = STANDARD.encode(serde_json::to_vec(&body)?);
        payload.upstream.url = "https://chatgpt.com/backend-api/codex/responses".into();
        payload.upstream.headers.clear();
        payload
            .upstream
            .headers
            .insert("content-type".into(), json!("application/json"));
        payload.upstream.headers.insert(
            "user-agent".into(),
            json!(asale_client_core::executor::codex_user_agent()),
        );
        let http = app
            .proxy_clients
            .client_for_resolved(resolved_proxy.clone(), true, true)
            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
        let route = SaleRoute {
            connection: chosen,
            model,
            http,
            pool: Arc::clone(&app.connection_pool),
            lease: std::sync::Mutex::new(None),
            sticky_key: None,
        };
        return Ok(SaleDispatch::Codex(CodexSale {
            route,
            endpoint: codex_endpoint,
            body: ws_body,
            resolved_proxy,
        }));
    }

    let limit_key = if protocol == Protocol::Responses {
        "max_output_tokens"
    } else if body.get("max_completion_tokens").is_some() {
        "max_completion_tokens"
    } else {
        "max_tokens"
    };
    let limit = body[limit_key].as_i64().unwrap_or(payload.budget_tokens);
    ensure!(limit > 0, "任务输出上限无效");
    body[limit_key] = json!(limit.min(payload.budget_tokens));
    if path == "/v1/chat/completions"
        && (payload.stream || body.get("stream").and_then(Value::as_bool) == Some(true))
    {
        let opts = body
            .as_object_mut()
            .expect("verified object")
            .entry("stream_options")
            .or_insert_with(|| json!({}));
        if !opts.is_object() {
            *opts = json!({});
        }
        let obj = opts.as_object_mut().expect("verified object");
        if obj.get("include_usage").is_none_or(Value::is_null) {
            obj.insert("include_usage".into(), json!(true));
        }
    }
    let preserved_beta = if protocol == Protocol::Messages {
        payload
            .upstream
            .headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("anthropic-beta"))
            .and_then(|(_, v)| v.as_str())
            .map(str::to_owned)
    } else {
        None
    };
    let preserved_version = if protocol == Protocol::Messages {
        payload
            .upstream
            .headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("anthropic-version"))
            .and_then(|(_, v)| v.as_str())
            .map(str::to_owned)
    } else {
        None
    };
    payload.upstream.body_b64 = STANDARD.encode(serde_json::to_vec(&body)?);
    payload.upstream.url = if protocol == Protocol::Messages {
        "https://api.anthropic.com/v1/messages".into()
    } else {
        format!("https://placeholder.invalid{path}")
    };
    payload.upstream.headers.clear();
    payload
        .upstream
        .headers
        .insert("content-type".into(), json!("application/json"));
    if let Some(beta) = preserved_beta {
        payload
            .upstream
            .headers
            .insert("anthropic-beta".into(), json!(beta));
    }
    if let Some(version) = preserved_version {
        payload
            .upstream
            .headers
            .insert("anthropic-version".into(), json!(version));
    }
    let pinned = if pinned.is_claude_oauth() && pinned.claude_oauth.is_some() {
        let endpoints = app.claude_oauth_endpoints().await;
        claude::ensure_fresh(app, &pinned.id, None, &endpoints).await?
    } else {
        pinned
    };
    let http = if matches!(protocol, Protocol::Ollama)
        && !matches!(
            pinned.network_policy.mode,
            EgressMode::DedicatedProxy { .. } | EgressMode::CatRelay { .. }
        )
    {
        crate::ollama::client().clone()
    } else {
        let resolved_proxy = resolve_private_route_proxy_and_canary(
            app,
            &pinned,
            &config,
            pinned.offer_provider(),
            &pinned.base,
        )
        .await?;
        if matches!(protocol, Protocol::Ollama) {
            app.proxy_clients
                .client_for_resolved(resolved_proxy, payload.stream, true)
                .map_err(|e| anyhow!("网络出口配置无效：{e}"))?
        } else if matches!(pinned.network_policy.mode, EgressMode::InheritWorkspace)
            && resolved_proxy.is_none()
        {
            pinned.http_client(app, &config, payload.stream).await?
        } else {
            app.proxy_clients
                .client_for_resolved(resolved_proxy, payload.stream, true)
                .map_err(|e| anyhow!("网络出口配置无效：{e}"))?
        }
    };
    Ok(SaleDispatch::Executor(SaleRoute {
        connection: pinned,
        model,
        http,
        pool: Arc::clone(&app.connection_pool),
        lease: std::sync::Mutex::new(None),
        sticky_key: None,
    }))
}

