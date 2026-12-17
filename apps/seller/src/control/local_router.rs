use super::auth::{auth, error};
use super::launcher_api::models;
use crate::{claude_api, connections, runner, state::App};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signer, SigningKey};
use axum::{
    body::Body,
    extract::State,
    http::{HeaderMap, StatusCode, Uri},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::sync::{mpsc, oneshot};
use tokio_stream::wrappers::ReceiverStream;

fn local_api_routes_at(prefix: &str) -> Router<Arc<App>> {
    Router::new()
        .route(&format!("{prefix}/v1/models"), get(models))
        .route(&format!("{prefix}/v1/responses"), post(local_proxy))
        .route(&format!("{prefix}/v1/chat/completions"), post(local_proxy))
        .route(&format!("{prefix}/v1/messages"), post(local_proxy))
        .route(
            &format!("{prefix}/v1/messages/count_tokens"),
            post(local_proxy),
        )
        .route(
            &format!("{prefix}/v1beta/models"),
            get(crate::gemini_wire::list_models),
        )
        .route(
            &format!("{prefix}/v1beta/models/*rest"),
            get(crate::gemini_wire::get_model).post(crate::gemini_wire::dispatch_model_action),
        )
}

fn is_valid_local_api_tail(tail: &str) -> bool {
    matches!(
        tail,
        "/v1/models"
            | "/v1/responses"
            | "/v1/chat/completions"
            | "/v1/messages"
            | "/v1/messages/count_tokens"
            | "/v1beta/models"
    ) || tail
        .strip_prefix("/v1beta/models/")
        .is_some_and(|rest| !rest.is_empty())
}

pub(super) fn parse_scoped_path(path: &str) -> Result<(connections::RouteScope, &str), StatusCode> {
    let Some(rest) = path.strip_prefix("/r/") else {
        return Err(StatusCode::NOT_FOUND);
    };
    if let Some(after_auto) = rest.strip_prefix("auto") {
        if is_valid_local_api_tail(after_auto) {
            return Ok((connections::RouteScope::Auto, after_auto));
        }
        return Err(StatusCode::NOT_FOUND);
    }
    if let Some(after_my) = rest.strip_prefix("my") {
        if is_valid_local_api_tail(after_my) {
            return Ok((connections::RouteScope::My, after_my));
        }
        return Err(StatusCode::NOT_FOUND);
    }
    if let Some(after_cat) = rest.strip_prefix("cat") {
        if is_valid_local_api_tail(after_cat) {
            return Ok((connections::RouteScope::Cat, after_cat));
        }
        let Some(after_cat_slash) = after_cat.strip_prefix('/') else {
            return Err(StatusCode::NOT_FOUND);
        };
        let Some((slug, after_slug_tail)) = after_cat_slash.split_once('/') else {
            return Err(StatusCode::NOT_FOUND);
        };
        if !connections::is_valid_cat_scope_slug(slug) {
            return Err(StatusCode::BAD_REQUEST);
        }
        let tail_with_slash = &after_cat_slash[slug.len()..];
        if is_valid_local_api_tail(tail_with_slash) {
            return Ok((
                connections::RouteScope::CatSlug(slug.to_owned()),
                tail_with_slash,
            ));
        }
        if let Some(after_my) = after_slug_tail.strip_prefix("my") {
            if is_valid_local_api_tail(after_my) {
                return Ok((
                    connections::RouteScope::CatSlugMy(slug.to_owned()),
                    after_my,
                ));
            }
        }
        return Err(StatusCode::NOT_FOUND);
    }
    if let Some(after_pin) = rest.strip_prefix("pin/") {
        let Some((target, _)) = after_pin.split_once('/') else {
            return Err(StatusCode::NOT_FOUND);
        };
        if !connections::is_valid_scope_segment(target) {
            return Err(StatusCode::BAD_REQUEST);
        }
        let tail_with_slash = &after_pin[target.len()..];
        if is_valid_local_api_tail(tail_with_slash) {
            return Ok((
                connections::RouteScope::Pin(target.to_owned()),
                tail_with_slash,
            ));
        }
        return Err(StatusCode::NOT_FOUND);
    }
    Err(StatusCode::NOT_FOUND)
}

async fn apply_route_scope(mut request: axum::extract::Request, next: Next) -> Response {
    let raw_path = request.uri().path().to_owned();
    let (scope, tail) = match parse_scoped_path(&raw_path) {
        Ok(parsed) => parsed,
        Err(StatusCode::BAD_REQUEST) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "type": "error",
                    "error": {
                        "type": "invalid_request_error",
                        "message": "invalid route scope"
                    }
                })),
            )
                .into_response();
        }
        Err(status) => return status.into_response(),
    };
    let new_path_and_query = match request.uri().query() {
        Some(q) => format!("{tail}?{q}"),
        None => tail.to_owned(),
    };
    let mut parts = request.uri().clone().into_parts();
    let Ok(pq) = new_path_and_query.parse() else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    parts.path_and_query = Some(pq);
    let Ok(rewritten) = Uri::from_parts(parts) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    *request.uri_mut() = rewritten;
    request.extensions_mut().insert(scope);
    next.run(request).await
}

pub fn local_router(app: Arc<App>) -> Router {
    let scoped = local_api_routes_at("/r/auto")
        .merge(local_api_routes_at("/r/my"))
        .merge(local_api_routes_at("/r/cat"))
        .merge(local_api_routes_at("/r/cat/:slug"))
        .merge(local_api_routes_at("/r/cat/:slug/my"))
        .merge(local_api_routes_at("/r/pin/:target"))
        .route_layer(middleware::from_fn(apply_route_scope));

    local_api_routes_at("")
        .merge(scoped)
        .route_layer(middleware::from_fn_with_state(app.clone(), auth))
        .layer(axum::extract::DefaultBodyLimit::max(64 << 20))
        .with_state(app)
}

async fn local_proxy(
    State(app): State<Arc<App>>,
    uri: Uri,
    headers: HeaderMap,
    scope: Option<axum::Extension<connections::RouteScope>>,
    body: axum::body::Bytes,
) -> Response {
    local_proxy_with_scope_and_trace(
        app,
        uri,
        headers,
        body,
        scope.map(|axum::Extension(s)| s),
        None,
    )
    .await
}

pub(super) async fn local_proxy_with_trace(
    app: Arc<App>,
    uri: Uri,
    headers: HeaderMap,
    body: axum::body::Bytes,
    trace: Option<uuid::Uuid>,
) -> Response {
    local_proxy_with_scope_and_trace(app, uri, headers, body, None, trace).await
}

async fn local_proxy_with_scope_and_trace(
    app: Arc<App>,
    uri: Uri,
    headers: HeaderMap,
    body: axum::body::Bytes,
    scope: Option<connections::RouteScope>,
    trace: Option<uuid::Uuid>,
) -> Response {
    if app.stopping.load(std::sync::atomic::Ordering::SeqCst) {
        return claude_error(StatusCode::SERVICE_UNAVAILABLE, "工作区正在停止");
    }
    let Ok(request) = serde_json::from_slice::<Value>(&body) else {
        return error("请求体必须是有效的 JSON");
    };
    let model = request["model"].as_str().unwrap_or_default().trim();
    if let Some(ref route_scope) = scope {
        if model.is_empty() {
            return claude_error(StatusCode::BAD_REQUEST, "请选择模型");
        }
        if matches!(route_scope, connections::RouteScope::Auto) {
            let Some(bare) = route_scope.extract_scoped_bare_model(model).map(str::to_owned) else {
                return claude_error(
                    StatusCode::NOT_FOUND,
                    format!(
                        "模型 '{model}' 在当前路由范围内不可用（{}）",
                        route_scope.path_prefix()
                    ),
                );
            };
            // Step 1: owned / free pool FIRST — read saved connections ONCE (fail closed on I/O
            // error) and check all owned/free sources before EVER considering paid CAT `market_paid`.
            let auto_target = match connections::resolve_auto_v1_route(&bare, uri.path()) {
                Ok(target) => target,
                Err(err) => {
                    return claude_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("无法读取模型来源：{err}"),
                    );
                }
            };
            if matches!(auto_target, Some(connections::AutoV1Target::LocalPooled)) {
                return connections::proxy_pooled(
                    app,
                    &bare,
                    uri.path(),
                    Some(&headers),
                    request,
                )
                .await;
            }
            // Check configured owned offer aliases (non-CAT) before any paid CAT fallback.
            let owned_offer_upstream = {
                let cfg = app.config.read().await;
                cfg.offers
                    .iter()
                    .find(|offer| {
                        offer.enabled
                            && offer.provider != "cat_platform"
                            && offer.model == bare
                            && connections::is_model_id(&offer.upstream_model)
                    })
                    .map(|offer| offer.upstream_model.clone())
            };
            if let Some(id) = owned_offer_upstream {
                return connections::proxy(app, &id, uri.path(), Some(&headers), request).await;
            }
            let snapshot = |source: &str, host: Option<String>| crate::state::LocalRecord {
                model: bare.clone(),
                source_label: Some(source.to_owned()),
                endpoint: host,
                upstream_bytes_out: body.len() as u64,
                ..Default::default()
            };
            let ollama_model = app
                .ollama_models
                .read()
                .await
                .iter()
                .find(|entry| entry.id() == bare)
                .cloned();
            if let Some(ollama_model) = ollama_model {
                let record = snapshot(
                    "Ollama",
                    crate::ollama::origin(&ollama_model.origin)
                        .ok()
                        .map(|url| url.authority().to_owned()),
                );
                return connections::trace_response(app, record, trace, async {
                    crate::ollama::forward(ollama_model, &uri, request)
                        .await
                        .map_err(|error| claude_error(StatusCode::BAD_GATEWAY, error))
                })
                .await;
            }
            if matches!(uri.path(), "/v1/messages" | "/v1/messages/count_tokens") {
                let cfg = app.config.read().await.clone();
                let source = match claude_api::source() {
                    Ok(source) => source,
                    Err(e) => return claude_error(StatusCode::INTERNAL_SERVER_ERROR, e),
                };
                if let Some(source) = source.filter(|source| source.models.iter().any(|id| id == &bare)) {
                    if source.paused(&cfg) {
                        return claude_error(
                            StatusCode::SERVICE_UNAVAILABLE,
                            format!(
                                "自有 Claude API Key 来源 '{bare}' 当前不可用，已阻止自动切换至付费 CAT 平台"
                            ),
                        );
                    }
                    let record = snapshot(
                        "Claude API Key",
                        source.origin().ok().map(|url| url.authority().to_owned()),
                    );
                    return connections::trace_response(app.clone(), record, trace, async {
                        claude_api::forward(&app, source, uri, headers, body)
                            .await
                            .map_err(|error| claude_error(StatusCode::BAD_GATEWAY, error))
                    })
                    .await;
                }
            }
            // Check legacy local non-VM accounts before any paid CAT fallback.
            if !app.vm_workspace {
                let has_legacy_owned = app
                    .accounts
                    .read()
                    .await
                    .iter()
                    .any(|a| a.enabled && a.models.iter().any(|m| m == &bare));
                if has_legacy_owned {
                    return local_request(app, uri, request).await;
                }
            }
            if let Some(connections::AutoV1Target::CatSelfFree(id)) = auto_target {
                return connections::proxy(app, &id, uri.path(), Some(&headers), request).await;
            }
            // Step 2: cross-pool to CAT `market_paid` ONLY when `bare` is absent from owned/free pool.
            if let Some(connections::AutoV1Target::CatMarketPaid(id)) = auto_target {
                return connections::proxy(app, &id, uri.path(), Some(&headers), request).await;
            }
            return claude_error(
                StatusCode::NOT_FOUND,
                format!(
                    "模型 '{model}' 在当前路由范围内不可用（{}）",
                    route_scope.path_prefix()
                ),
            );
        }
        if let Some(bare) = route_scope.extract_scoped_bare_model(model) {
            if let Some(id) =
                connections::resolve_scoped_model_for_path(route_scope, bare, uri.path())
            {
                return connections::proxy(app, &id, uri.path(), Some(&headers), request).await;
            }
        }
        return claude_error(
            StatusCode::NOT_FOUND,
            format!(
                "模型 '{model}' 在当前路由范围内不可用（{}）",
                route_scope.path_prefix()
            ),
        );
    }
    let snapshot = |source: &str, host: Option<String>| crate::state::LocalRecord {
        model: model.to_owned(),
        source_label: Some(source.to_owned()),
        endpoint: host,
        upstream_bytes_out: body.len() as u64,
        ..Default::default()
    };
    if connections::is_model_id(model) {
        return connections::proxy(app, model, uri.path(), Some(&headers), request.clone()).await;
    }
    if let Some(pooled) = model.strip_prefix("pool/") {
        return connections::proxy_pooled(
            app,
            pooled,
            uri.path(),
            Some(&headers),
            request.clone(),
        )
        .await;
    }
    let connection_alias = {
        let cfg = app.config.read().await;
        cfg.offers
            .iter()
            .find(|offer| offer.enabled && offer.model == model && connections::is_model_id(&offer.upstream_model))
            .or_else(|| {
                cfg.offers.iter().find(|offer| {
                    offer.model == model
                        && connections::is_model_id(&offer.upstream_model)
                        && connections::can_serve(&offer.provider, &offer.upstream_model)
                })
            })
            .map(|offer| offer.upstream_model.clone())
    };
    if let Some(id) = connection_alias {
        return connections::proxy(app, &id, uri.path(), Some(&headers), request).await;
    }
    let (_, aliases) = app.local_catalog().await;
    if let Some(id) = aliases.get(model) {
        if let Some(pooled) = id.strip_prefix("pool/") {
            return connections::proxy_pooled(
                app,
                pooled,
                uri.path(),
                Some(&headers),
                request,
            )
            .await;
        }
        return connections::proxy(app, id, uri.path(), Some(&headers), request).await;
    }
    if let Some(id) = connections::resolve_readable_alias_for_v1_path(model, uri.path()) {
        return connections::proxy(app, &id, uri.path(), Some(&headers), request).await;
    }
    if uri.path() == "/v1/chat/completions" {
        return claude_error(StatusCode::NOT_FOUND, "请选择支持 Chat Completions 的来源");
    }
    #[cfg(feature = "oauth-preview")]
    if app.vm_workspace && model == crate::claude_oauth_preview::MODEL
        && matches!(uri.path(), "/v1/messages" | "/v1/messages/count_tokens")
    {
        let record = snapshot("Claude 模拟授权", Some(crate::claude_oauth_preview::HOST.into()));
        return connections::trace_response(app.clone(), record, trace, async {
            crate::claude_oauth_preview::forward(&app, &uri, body).await
                .map_err(|error| claude_error(StatusCode::BAD_GATEWAY, error))
        }).await;
    }
    let ollama_model = app.ollama_models.read().await.iter()
        .find(|entry| entry.id() == model).cloned();
    if let Some(ollama_model) = ollama_model {
        let record = snapshot("Ollama", crate::ollama::origin(&ollama_model.origin).ok().map(|url| url.authority().to_owned()));
        return connections::trace_response(app, record, trace, async {
            crate::ollama::forward(ollama_model, &uri, request).await
                .map_err(|error| claude_error(StatusCode::BAD_GATEWAY, error))
        }).await;
    }
    if matches!(uri.path(), "/v1/messages" | "/v1/messages/count_tokens") {
        let cfg = app.config.read().await.clone();
        let source = match claude_api::source() {
            Ok(source) => source,
            Err(e) => return claude_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        if let Some(source) = source.filter(|source| {
            !source.paused(&cfg) && source.models.iter().any(|id| id == model)
        }) {
            let record = snapshot("Claude API Key", source.origin().ok().map(|url| url.authority().to_owned()));
            return connections::trace_response(app.clone(), record, trace, async {
                claude_api::forward(&app, source, uri, headers, body).await
                    .map_err(|error| claude_error(StatusCode::BAD_GATEWAY, error))
            }).await;
        }
    }
    local_request(app, uri, request).await
}

fn claude_error(status: StatusCode, error: impl std::fmt::Display) -> Response {
    let error_type = if status == StatusCode::NOT_FOUND { "not_found_error" } else { "api_error" };
    (status, Json(json!({"type":"error","error":{"type":error_type,"message":error.to_string()}}))).into_response()
}

pub(crate) async fn trial_saved_model(app: Arc<App>, model: &str, prompt: &str, trace: Option<uuid::Uuid>, stream: bool) -> Response {
    let offer = {
        let cfg = app.config.read().await;
        cfg.offers
            .iter()
            .find(|offer| offer.enabled && offer.model == model)
            .or_else(|| cfg.offers.iter().find(|offer| offer.model == model))
            .cloned()
    };
    if let Some(offer) = &offer {
        if offer.provider == "cat_platform" {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"error":{"message": connections::ERR_CAT_PLATFORM_LOCAL_ONLY}})),
            )
                .into_response();
        }
        if connections::is_model_id(&offer.upstream_model) {
            if let Ok((conn, _)) = connections::resolve_connection_model(&offer.upstream_model) {
                if conn.protocol == connections::Protocol::CatPlatform {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(json!({"error":{"message": connections::ERR_CAT_PLATFORM_LOCAL_ONLY}})),
                    )
                        .into_response();
                }
            }
            return connections::run_trial_with_trace(app, &offer.upstream_model, prompt, trace, stream).await;
        }
    }
    let claude_key_model = {
        let cfg = app.config.read().await;
        claude_api::source().is_ok_and(|source| {
            source.is_some_and(|source| {
                !source.paused(&cfg) && source.models.iter().any(|id| id == model)
            })
        })
    };
    let claude_preview = {
        #[cfg(feature = "oauth-preview")]
        { model == crate::claude_oauth_preview::MODEL }
        #[cfg(not(feature = "oauth-preview"))]
        { false }
    };
    let upstream = offer.as_ref().map_or(model, |o| o.upstream_model.as_str());
    let limit = connections::TRIAL_OUTPUT_TOKENS.min(crate::model_capabilities::local_output_limit(upstream));
    let is_messages = claude_key_model || claude_preview
        || offer.is_some_and(|offer| offer.provider == "claude");
    let (uri, request) = if is_messages {
        ("/v1/messages", json!({"model":model, "messages":[{"role":"user","content":prompt}], "max_tokens":limit,"stream":stream}))
    } else {
        ("/v1/responses", json!({"model":model,"input":prompt,"max_output_tokens":limit,"stream":stream}))
    };
    let mut response = local_proxy_with_trace(
        app,
        uri.parse().expect("static local route"),
        HeaderMap::new(),
        axum::body::Bytes::from(request.to_string()),
        trace,
    ).await;
    response.headers_mut().insert("x-modelcat-output-limit", limit.into());
    response
}

pub(super) async fn probe(State(app): State<Arc<App>>, Json(v): Json<Value>) -> Response {
    let model = v["model"].as_str().unwrap_or("");
    let cfg = app.config.read().await.clone();
    let Some(offer) = cfg.offers.iter().find(|o| o.model == model && o.enabled) else {
        return error("未找到已启用的模型");
    };
    if offer.provider == "cat_platform" {
        return error(connections::ERR_CAT_PLATFORM_LOCAL_ONLY);
    }
    if connections::is_model_id(&offer.upstream_model) {
        if let Ok((conn, _)) = connections::resolve_connection_model(&offer.upstream_model) {
            if conn.protocol == connections::Protocol::CatPlatform {
                return error(connections::ERR_CAT_PLATFORM_LOCAL_ONLY);
            }
        }
        return connections::run_trial(app, &offer.upstream_model, "Reply with OK.").await;
    }
    let uri = if offer.provider == "claude" {
        "/v1/messages"
    } else {
        "/v1/responses"
    };
    let body = if uri == "/v1/messages" {
        json!({"model":model,"max_tokens":32,"messages":[{"role":"user","content":"Reply with OK."}],"stream":false})
    } else {
        json!({"model":model,"max_output_tokens":32,"input":"Reply with OK.","stream":false})
    };
    local_request(app, uri.parse().unwrap(), body).await
}

async fn local_request(
    app: Arc<App>,
    uri: axum::http::Uri,
    mut body: Value,
) -> Response {
    let model = body["model"].as_str().unwrap_or("").to_string();
    if uri.path() == "/v1/messages/count_tokens" {
        return claude_error(StatusCode::NOT_FOUND, "该模型不支持 Token 统计");
    }
    let cfg = app.config.read().await.clone();
    let resolved_pair: Option<(String, String)> = cfg
        .offers
        .iter()
        .find(|o| o.enabled && (o.model == model || o.upstream_model == model))
        .or_else(|| {
            cfg.offers
                .iter()
                .find(|o| o.model == model || o.upstream_model == model)
        })
        .map(|o| (o.provider.clone(), o.upstream_model.clone()))
        .or_else(|| None);
    let (offer_provider, offer_upstream_model) = match resolved_pair {
        Some(pair) => pair,
        None => {
            let legacy_match = if !app.vm_workspace {
                app.accounts
                    .read()
                    .await
                    .iter()
                    .find(|a| a.enabled && a.models.iter().any(|m| m == &model))
                    .map(|a| (a.provider.clone(), model.clone()))
            } else {
                None
            };
            match legacy_match {
                Some(pair) => pair,
                None => return error("模型未配置"),
            }
        }
    };
    if !app
        .local_source_allowed(&offer_provider, &offer_upstream_model)
        .await
    {
        return claude_error(StatusCode::FORBIDDEN, "请在「模型来源」中添加 Claude API Key 或 Ollama 模型。");
    }
    if (uri.path() == "/v1/messages") != (offer_provider == "claude") {
        if offer_provider != "custom" && offer_provider != "kiro" {
            return error("请求协议与模型提供商不匹配");
        }
    }
    let stream = body["stream"].as_bool().unwrap_or(false);
    let budget = body["max_output_tokens"]
        .as_i64()
        .or(body["max_tokens"].as_i64())
        .unwrap_or(4096);
    if !(1..=crate::model_capabilities::local_output_limit(&offer_upstream_model)).contains(&budget)
    {
        return error("输出 Token 上限无效");
    }
    body["model"] = json!(offer_upstream_model);
    let path = if uri.path() == "/v1/messages" {
        "messages"
    } else {
        "responses"
    };
    let url = if offer_provider == "claude" {
        "https://api.anthropic.com/v1/messages"
    } else if offer_provider == "custom" {
        if path == "messages" {
            "https://placeholder.invalid/v1/messages"
        } else {
            "https://placeholder.invalid/v1/responses"
        }
    } else {
        "https://chatgpt.com/backend-api/codex/responses"
    };
    if path == "responses" {
        body["stream"] = json!(true);
        body["store"] = json!(false);
        body["max_output_tokens"] = json!(budget);
        if body["instructions"].as_str().unwrap_or("").is_empty() {
            body["instructions"] = json!("You are a helpful assistant.")
        }
    }
    if offer_provider == "codex" {
        prepare_codex_body(&mut body);
    }
    let id = format!("local_{}", uuid::Uuid::new_v4().simple());
    let exp = crate::state::now() + 120;
    let key = SigningKey::generate(&mut rand::rngs::OsRng);
    let sig = B64.encode(
        key.sign(format!("{id}|{}|{budget}|{exp}", offer_upstream_model).as_bytes())
            .to_bytes(),
    );
    let payload = asale_client_core::protocol::HttpRequestPayload {
        id: id.clone(),
        task_id: id.clone(),
        quota_sig: sig,
        model: offer_upstream_model,
        exp,
        budget_tokens: budget,
        stream,
        private_self: false,
        private_target: None,
        upstream: asale_client_core::protocol::UpstreamPayload {
            provider: offer_provider,
            method: "POST".into(),
            url: url.into(),
            headers: serde_json::from_value(
                json!({"content-type":"application/json","anthropic-version":"2023-06-01"}),
            )
            .unwrap(),
            body_b64: B64.encode(serde_json::to_vec(&body).unwrap()),
        },
    };
    let verifier = asale_client_core::security::QuotaVerifier::from_pubkey_b64(
        &B64.encode(key.verifying_key().to_bytes()),
    )
    .unwrap();
    let (tx, mut rx) = mpsc::channel(32);
    let (cancel, cancel_rx) = oneshot::channel();
    tokio::spawn(runner::execute(app, payload, verifier, tx, cancel_rx, false, None));
    if stream {
        let (output, output_rx) = mpsc::channel::<Result<Vec<u8>, std::io::Error>>(32);
        tokio::spawn(async move {
            let _cancel = cancel;
            while let Some(event) = rx.recv().await {
                match event.msg_type.as_str() {
                    "stream_chunk" => {
                        if let Some(data) = event.payload["data_b64"]
                            .as_str()
                            .and_then(|s| B64.decode(s).ok())
                        {
                            if output.send(Ok(data)).await.is_err() {
                                break;
                            }
                        }
                    }
                    "http_response" => {
                        if let Some(data) = event.payload["body_b64"]
                            .as_str()
                            .and_then(|s| B64.decode(s).ok())
                        {
                            let _ = output.send(Ok(data)).await;
                        }
                        break;
                    }
                    "stream_end" | "completion" => break,
                    "error" => {
                        let _ = output
                            .send(Ok(
                                format!("event: error\ndata: {}\n\n", event.payload).into_bytes()
                            ))
                            .await;
                        break;
                    }
                    _ => {}
                }
            }
        });
        (
            [
                ("content-type", "text/event-stream"),
                ("cache-control", "no-cache"),
            ],
            Body::from_stream(ReceiverStream::new(output_rx)),
        )
            .into_response()
    } else {
        let _cancel = cancel;
        let mut bytes = Vec::new();
        while let Some(event) = rx.recv().await {
            match event.msg_type.as_str() {
                "http_response" => {
                    let raw = event.payload["body_b64"]
                        .as_str()
                        .and_then(|s| B64.decode(s).ok())
                        .unwrap_or_default();
                    return ([("content-type", "application/json")], raw).into_response();
                }
                "stream_chunk" => {
                    if let Some(chunk) = event.payload["data_b64"]
                        .as_str()
                        .and_then(|s| B64.decode(s).ok())
                    {
                        bytes.extend(chunk);
                        if bytes.len() > 64 << 20 {
                            return error("回复过大");
                        }
                    }
                }
                "stream_end" => {
                    if let Some(response) = buffered_response(&bytes) {
                        return Json(response).into_response();
                    }
                    return error("未收到完整回复");
                }
                "error" => return upstream_error(&event.payload),
                _ => {}
            }
        }
        error("模型服务连接中断")
    }
}

pub(crate) fn buffered_response(bytes: &[u8]) -> Option<Value> {
    let mut items = std::collections::BTreeMap::new();
    for line in bytes.split(|b| *b == b'\n') {
        let Some(raw) = line.strip_prefix(b"data:") else {
            continue;
        };
        let Ok(event) = serde_json::from_slice::<Value>(raw) else {
            continue;
        };
        match event["type"].as_str() {
            Some("response.output_item.done") => {
                if let Some(index) = event["output_index"].as_u64().filter(|i| *i < 4096) {
                    if event["item"].is_object() {
                        items.insert(index, event["item"].clone());
                    }
                }
            }
            Some("response.completed" | "response.incomplete") => {
                let mut response = event["response"].clone();
                if !response.is_object() {
                    return None;
                }
                if response["output"].as_array().is_none_or(Vec::is_empty) && !items.is_empty() {
                    response["output"] = Value::Array(items.into_values().collect());
                }
                return Some(response);
            }
            _ => {}
        }
    }
    None
}

pub(crate) fn prepare_codex_body(body: &mut Value) {
    if let Some(fields) = body.as_object_mut() {
        for key in ["max_tokens", "max_completion_tokens"] {
            fields.remove(key);
        }
        if let Some(text) = fields.get("input").and_then(Value::as_str) {
            let text = text.to_owned();
            fields.insert(
                "input".into(),
                json!([{"role":"user","content":[{"type":"input_text","text":text}]}]),
            );
        }
    }
}

pub(super) fn upstream_error(payload: &Value) -> Response {
    // Never expose arbitrary provider messages, which can echo credentials or
    // prompts. Surface only fixed categories and the validated HTTP status.
    let code = payload["code"].as_str().unwrap_or("");
    let category = match code {
        "UPSTREAM_4XX" => "请求参数被拒绝",
        "UPSTREAM_5XX" => "模型服务或网络异常",
        "UPSTREAM_RATE_LIMIT" => "账号限流或额度不足",
        "TOKEN_EXPIRED" => "登录凭证失效，请重新授权",
        "LANE_UNUSABLE" => "账号或模型不可用",
        "JOB_REJECTED" => "节点繁忙或正在停止",
        _ => "模型请求失败",
    };
    let status = payload["message"]
        .as_str()
        .and_then(|s| s.strip_prefix("upstream "))
        .and_then(|s| s.parse::<u16>().ok())
        .filter(|s| (400..=599).contains(s));
    match status {
        Some(status) => error(format!("{category}（HTTP {status}）")),
        None => error(category),
    }
}
