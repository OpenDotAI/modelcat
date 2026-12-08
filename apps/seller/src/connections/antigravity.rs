//! Explicit-only Antigravity PKCE OAuth flow, single-flight lazy token refresh,
//! and persistent managed project caching.
//!
//! Anti-ban invariants enforced here:
//! - AB-1: Zero background polling. `poll` inspects only in-memory callback state.
//! - AB-2: Every outbound call (token exchange, refresh, `loadCodeAssist`,
//!   `fetchAvailableModels`) goes strictly through `ProxyClientCache::client_for`
//!   (fail-closed, never falls back to direct or global `http::upstream()`).
//! - AB-3: Single-flight lazy refresh (`expires_at <= now + 180`) serialized by
//!   per-account `App::refresh_lock` with double-checked keychain re-read.
//! - AB-4: Managed `project` is cached in keychain during login (or resolved once
//!   lazily if absent); steady-state inference makes zero `:loadCodeAssist` calls.

use super::{failure, persist, saved, Connection, Protocol};
use crate::{
    net_policy::{AccountNetworkPolicy, EgressMode},
    state::{now, App},
};
use anyhow::{anyhow, bail, ensure, Context, Result};
use axum::{
    extract::{Path, State},
    http::{HeaderValue, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::get,
    Json,
};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    future::IntoFuture,
    sync::Arc,
    time::{Duration, Instant},
};
use uuid::Uuid;

pub(crate) use crate::connection_pool::PoolQuotaSnapshot as QuotaSnapshot;
pub(crate) use crate::state::AntigravityEndpoints as Endpoints;

/// Refresh threshold: strictly 180 seconds before expiry (locked decision AB-3).
pub(crate) const REFRESH_MARGIN_SECS: i64 = 180;
pub(crate) const CALLBACK_PORT: u16 = 51121;
pub(crate) const CALLBACK_PATH: &str = "/oauth-callback";
pub(crate) const CALLBACK_URI: &str = "http://localhost:51121/oauth-callback";
const FLOW_TTL: Duration = Duration::from_secs(900);

const MISSING_SECRET_MESSAGE: &str = "未配置 Antigravity OAuth 客户端密钥。请先设置环境变量 ASALE_OAUTH_CLIENT_SECRET_ANTIGRAVITY 后重试，或改用 Gemini API Key 连接。";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Credential {
    pub(crate) refresh_token: String,
    pub(crate) expires_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) email: Option<String>,
    /// Cached `cloudaicompanionProject` from `loadCodeAssist`. NEVER fetched per request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) project: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) project_resolved_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) models_cached_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) quota_snapshot: Option<QuotaSnapshot>,
}

impl Credential {
    pub(crate) fn from_tokens(tokens: &Value, previous: Option<&Self>) -> Result<(String, Self)> {
        let access = tokens["access_token"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .context("Google 授权响应缺少 access_token")?;
        HeaderValue::from_str(access).context("Google 授权服务返回了无效访问令牌")?;

        let refresh = tokens["refresh_token"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                previous
                    .map(|old| old.refresh_token.as_str())
                    .filter(|s| !s.is_empty())
            })
            .context("缺少 refresh_token，请重新授权 Antigravity 账号")?;

        let expires_in = tokens["expires_in"].as_i64().unwrap_or(3600).max(1);
        let expires_at = now().saturating_add(expires_in);
        let email = crate::oauth::id_token_claim(tokens, "email")
            .or_else(|| previous.and_then(|old| old.email.clone()));

        Ok((
            access.to_owned(),
            Self {
                refresh_token: refresh.to_owned(),
                expires_at,
                email,
                project: previous.and_then(|old| old.project.clone()),
                project_resolved_at: previous.and_then(|old| old.project_resolved_at),
                models_cached_at: previous.and_then(|old| old.models_cached_at),
                quota_snapshot: previous.and_then(|old| old.quota_snapshot.clone()),
            },
        ))
    }
}

#[derive(Clone)]
struct FlowParams {
    label: String,
    target: Option<String>,
    verifier: String,
    state: String,
    redirect_uri: String,
    network_policy: AccountNetworkPolicy,
    cat_relay_key: Option<String>,
    provider: crate::oauth::OAuthProvider,
    endpoints: Endpoints,
}

#[derive(Default)]
struct FlowState {
    code_submitted: bool,
    outcome: Option<std::result::Result<Value, String>>,
}

pub(crate) struct Pending {
    id: String,
    url: String,
    started: Instant,
    params: FlowParams,
    flow_state: Arc<tokio::sync::Mutex<FlowState>>,
    listeners: Vec<tokio::task::JoinHandle<()>>,
}

impl Drop for Pending {
    fn drop(&mut self) {
        for handle in self.listeners.drain(..) {
            handle.abort();
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct StartInput {
    pub(crate) label: String,
    #[serde(default)]
    pub(crate) id: Option<String>,
    #[serde(default)]
    pub(crate) network_policy: Option<AccountNetworkPolicy>,
    #[serde(default)]
    pub(crate) cat_relay_key: Option<String>,
    #[serde(default)]
    pub(crate) proxy_url: Option<String>,
    #[serde(default)]
    pub(crate) strict_egress_lock: Option<bool>,
}

#[derive(Deserialize)]
pub(crate) struct CallbackInput {
    #[serde(default)]
    pub(crate) url: Option<String>,
    #[serde(default)]
    pub(crate) code: Option<String>,
}

fn reply(result: Result<Value>) -> Response {
    match result {
        Ok(v) => Json(v).into_response(),
        Err(e) => failure(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

fn resolve_start_policy(
    input: &StartInput,
    existing: Option<&Connection>,
) -> AccountNetworkPolicy {
    if let Some(policy) = &input.network_policy {
        let mut merged = super::merge_network_policy(Some(policy.clone()), existing);
        if let Some(strict) = input.strict_egress_lock {
            merged.strict_egress_lock = strict;
        }
        return merged;
    }
    if let Some(proxy) = input
        .proxy_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let raw = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: proxy.to_owned(),
            },
            strict_egress_lock: input.strict_egress_lock.unwrap_or(true),
            ip_probe_url: existing.and_then(|c| c.network_policy.ip_probe_url.clone()),
        };
        return super::merge_network_policy(Some(raw), existing);
    }
    if let Some(prev) = existing {
        let mut policy = prev.network_policy.clone();
        if let Some(strict) = input.strict_egress_lock {
            policy.strict_egress_lock = strict;
        }
        return policy;
    }
    AccountNetworkPolicy {
        mode: EgressMode::InheritWorkspace,
        strict_egress_lock: input.strict_egress_lock.unwrap_or(true),
        ip_probe_url: None,
    }
}

/// Start an explicit-only Antigravity PKCE OAuth flow (`POST /api/connections/antigravity/start`).
/// Makes ZERO outbound HTTP requests.
pub(crate) async fn start(
    State(app): State<Arc<App>>,
    Json(input): Json<StartInput>,
) -> Response {
    let result: Result<Value> = async {
        let label = input.label.trim();
        ensure!(
            !label.is_empty() && label.chars().count() <= 64,
            "请输入 1 到 64 个字符的连接名称"
        );

        let provider = crate::oauth::provider("antigravity")
            .ok_or_else(|| anyhow!("{MISSING_SECRET_MESSAGE}"))?;

        let existing = if let Some(id) = &input.id {
            let found = saved()?
                .into_iter()
                .find(|c| c.id == *id && c.protocol == Protocol::Antigravity)
                .context("Antigravity 连接已删除")?;
            Some(found)
        } else {
            None
        };

        let network_policy = resolve_start_policy(&input, existing.as_ref());
        let cat_relay_key = super::validate_cat_relay_key_input(input.cat_relay_key.as_deref())?;
        let cfg = app.config.read().await.clone();
        // Fail fast on misconfigured proxy or missing CAT auth before opening the browser (AB-2).
        app.resolve_effective_proxy_url_with_token(&network_policy, &cfg, cat_relay_key.as_deref())
            .await
            .map_err(|e| anyhow!("出口代理配置无效：{e}"))?;

        let mut slot = app.antigravity_flow.lock().await;
        if let Some(active) = slot.as_ref().filter(|p| p.started.elapsed() < FLOW_TTL) {
            let state = active.flow_state.lock().await;
            if state.outcome.is_none() {
                ensure!(
                    active.params.label == label
                        && active.params.target == input.id
                        && active.params.network_policy == network_policy,
                    "已有 Antigravity 授权正在进行，请完成或取消后重试"
                );
                return Ok(json!({
                    "id": active.id,
                    "url": active.url,
                    "redirect_uri": active.params.redirect_uri,
                    "loopback_listening": !active.listeners.is_empty(),
                }));
            }
        }
        *slot = None;

        let endpoints = app.antigravity_endpoints().await;
        let pkce = crate::oauth::gen_pkce();
        let state_token = Uuid::new_v4().to_string();
        let mut auth_url = Url::parse(&endpoints.authorize_url)
            .context("无效的 Antigravity 授权地址")?;
        auth_url
            .query_pairs_mut()
            .extend_pairs([
                ("response_type", "code"),
                ("client_id", provider.client_id.as_str()),
                ("redirect_uri", CALLBACK_URI),
                ("scope", provider.scope),
                ("code_challenge", pkce.challenge.as_str()),
                ("code_challenge_method", "S256"),
                ("state", state_token.as_str()),
            ])
            .extend_pairs(provider.extra_authorize_params);

        let params = FlowParams {
            label: label.to_owned(),
            target: input.id,
            verifier: pkce.verifier,
            state: state_token,
            redirect_uri: CALLBACK_URI.to_owned(),
            network_policy,
            cat_relay_key,
            provider,
            endpoints,
        };
        let flow_state = Arc::new(tokio::sync::Mutex::new(FlowState::default()));
        let mut listeners = Vec::new();

        // Bind local loopback callback listener(s) on :51121. If the port is busy,
        // manual callback URL paste via POST /callback remains available.
        for addr in [
            std::net::SocketAddr::from(([127, 0, 0, 1], CALLBACK_PORT)),
            std::net::SocketAddr::from(([0, 0, 0, 0, 0, 0, 0, 1], CALLBACK_PORT)),
        ] {
            if let Ok(socket) = tokio::net::TcpListener::bind(addr).await {
                let app_cb = Arc::clone(&app);
                let params_cb = params.clone();
                let state_cb = Arc::clone(&flow_state);
                let handler = get(move |uri: axum::http::Uri| {
                    let app_cb = Arc::clone(&app_cb);
                    let params_cb = params_cb.clone();
                    let state_cb = Arc::clone(&state_cb);
                    async move {
                        let location =
                            format!("{CALLBACK_URI}?{}", uri.query().unwrap_or_default());
                        match parse_callback_url(&location, &params_cb.state) {
                            Ok(Ok(code)) => {
                                let should_exchange = {
                                    let mut guard = state_cb.lock().await;
                                    if guard.code_submitted {
                                        false
                                    } else {
                                        guard.code_submitted = true;
                                        true
                                    }
                                };
                                if should_exchange {
                                    let app_ex = Arc::clone(&app_cb);
                                    let params_ex = params_cb.clone();
                                    let state_ex = Arc::clone(&state_cb);
                                    tokio::spawn(async move {
                                        let outcome =
                                            complete_exchange(&app_ex, &params_ex, code)
                                                .await
                                                .map_err(|e| format!("{e:#}"));
                                        state_ex.lock().await.outcome = Some(outcome);
                                    });
                                }
                                callback_page(
                                    StatusCode::OK,
                                    "已收到授权回调",
                                    "请返回 ModelCat 查看 Antigravity 连接状态。",
                                )
                            }
                            Ok(Err(msg)) => {
                                let mut guard = state_cb.lock().await;
                                if !guard.code_submitted {
                                    guard.code_submitted = true;
                                    guard.outcome = Some(Err(msg));
                                }
                                callback_page(
                                    StatusCode::OK,
                                    "授权未完成",
                                    "请返回 ModelCat 重新发起授权。",
                                )
                            }
                            Err(_) => callback_page(
                                StatusCode::BAD_REQUEST,
                                "授权链接已失效",
                                "请从 ModelCat 当前窗口重新打开 Antigravity 授权页。",
                            ),
                        }
                    }
                });
                let handle = tokio::spawn(async move {
                    let service = axum::Router::new().route(CALLBACK_PATH, handler);
                    let _ = tokio::time::timeout(
                        FLOW_TTL,
                        axum::serve(socket, service).into_future(),
                    )
                    .await;
                });
                listeners.push(handle);
            }
        }

        let id = Uuid::new_v4().to_string();
        let url_str: String = auth_url.into();
        let loopback_listening = !listeners.is_empty();
        *slot = Some(Pending {
            id: id.clone(),
            url: url_str.clone(),
            started: Instant::now(),
            params,
            flow_state,
            listeners,
        });

        Ok(json!({
            "id": id,
            "url": url_str,
            "redirect_uri": CALLBACK_URI,
            "loopback_listening": loopback_listening,
        }))
    }
    .await;
    reply(result)
}

/// Return authorize URL and resolved proxy URL for opening in isolated Chrome or browser
/// (`GET /api/connections/antigravity/:id/browser`).
pub(crate) async fn browser_launch(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
) -> Response {
    let (url, redirect_uri, network_policy, cat_relay_key) = {
        let slot = app.antigravity_flow.lock().await;
        let Some(attempt) = slot
            .as_ref()
            .filter(|p| p.id == id && p.started.elapsed() < FLOW_TTL)
        else {
            return reply(Err(anyhow!("授权已结束，请重新发起 Antigravity 登录")));
        };
        (
            attempt.url.clone(),
            attempt.params.redirect_uri.clone(),
            attempt.params.network_policy.clone(),
            attempt.params.cat_relay_key.clone(),
        )
    };
    let cfg = app.config.read().await.clone();
    let resolved_proxy = match app
        .resolve_effective_proxy_url_with_token(&network_policy, &cfg, cat_relay_key.as_deref())
        .await
    {
        Ok(p) => p,
        Err(err) => return reply(Err(anyhow!("出口代理配置无效：{err}"))),
    };
    let proxy_display: Option<String> = match &network_policy.mode {
        EgressMode::CatRelay {
            gateway_url,
            region,
            ..
        } => {
            let effective_gw = if !gateway_url.trim().is_empty() {
                gateway_url.clone()
            } else {
                app.resolve_global_cat_relay(&cfg).await.0
            };
            Some(match region.as_deref().filter(|s| !s.is_empty()) {
                Some(r) => format!("CAT 托管 · {} ({effective_gw})", crate::cat_relay::region_label(r)),
                None => format!("CAT 托管 · {effective_gw}"),
            })
        }
        EgressMode::Direct => None,
        _ => resolved_proxy.as_deref().map(super::redact_proxy_url),
    };
    let egress_mode = match &network_policy.mode {
        EgressMode::CatRelay { .. } => "cat_relay",
        EgressMode::DedicatedProxy { .. } => "dedicated_proxy",
        EgressMode::Direct => "direct",
        EgressMode::InheritWorkspace => "inherit_workspace",
    };
    let mut response = Json(json!({
        "url": url,
        "authorize_url": url,
        "redirect_uri": redirect_uri,
        "proxy": resolved_proxy,
        "proxy_display": proxy_display,
        "egress_mode": egress_mode,
    }))
    .into_response();
    response
        .headers_mut()
        .insert("cache-control", HeaderValue::from_static("no-store"));
    response
}

/// Submit callback URL or authorization code manually (`POST /api/connections/antigravity/:id/callback`).
/// Triggers the one-time token exchange + catalog discovery through the account's locked proxy.
pub(crate) async fn callback(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Json(input): Json<CallbackInput>,
) -> Response {
    let (params, flow_state, code) = {
        let slot = app.antigravity_flow.lock().await;
        let Some(session) = slot
            .as_ref()
            .filter(|s| s.id == id && s.started.elapsed() < FLOW_TTL)
        else {
            return failure(StatusCode::NOT_FOUND, "授权已结束或不存在");
        };

        let parsed = if let Some(raw_url) = input.url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            parse_callback_url(raw_url, &session.params.state)
        } else if let Some(raw_code) = input.code.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if raw_code.contains("://") || raw_code.contains("state=") {
                parse_callback_url(raw_code, &session.params.state)
            } else {
                match crate::oauth::extract_pasted_code(raw_code) {
                    Some(c) => Ok(Ok(c)),
                    None => Err(anyhow!("未在输入中找到有效授权码")),
                }
            }
        } else {
            Err(anyhow!("请提供完整的回调地址或授权码"))
        };

        let code = match parsed {
            Ok(Ok(code)) => code,
            Ok(Err(denied)) => {
                let mut guard = session.flow_state.lock().await;
                if !guard.code_submitted {
                    guard.code_submitted = true;
                    guard.outcome = Some(Err(denied.clone()));
                }
                return failure(StatusCode::BAD_REQUEST, denied);
            }
            Err(err) => return failure(StatusCode::BAD_REQUEST, format!("{err:#}")),
        };

        let mut guard = session.flow_state.lock().await;
        if guard.code_submitted {
            if let Some(outcome) = &guard.outcome {
                return match outcome {
                    Ok(view) => Json(json!({"ok": true, "connection": view})).into_response(),
                    Err(msg) => failure(StatusCode::BAD_REQUEST, msg),
                };
            }
            return Json(json!({"ok": true, "pending": true})).into_response();
        }
        guard.code_submitted = true;
        (session.params.clone(), Arc::clone(&session.flow_state), code)
    };

    let outcome = complete_exchange(&app, &params, code)
        .await
        .map_err(|e| format!("{e:#}"));
    flow_state.lock().await.outcome = Some(outcome.clone());

    match outcome {
        Ok(view) => Json(json!({"ok": true, "connection": view})).into_response(),
        Err(err) => failure(StatusCode::BAD_REQUEST, err),
    }
}

/// Inspect ONLY local loopback / in-memory callback state (`POST /api/connections/antigravity/:id/poll`).
/// Anti-ban AB-1: makes ZERO outbound HTTP requests.
pub(crate) async fn poll(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
) -> Response {
    let mut slot = app.antigravity_flow.lock().await;
    let Some(session) = slot.as_mut().filter(|s| s.id == id) else {
        return failure(StatusCode::NOT_FOUND, "授权已取消或过期");
    };
    if session.started.elapsed() >= FLOW_TTL {
        *slot = None;
        return failure(StatusCode::GONE, "授权会话已过期，请重新发起登录");
    }
    let outcome = session.flow_state.lock().await.outcome.clone();
    match outcome {
        None => Json(json!({"pending": true})).into_response(),
        Some(Ok(view)) => {
            for handle in session.listeners.drain(..) {
                handle.abort();
            }
            Json(view).into_response()
        }
        Some(Err(err)) => {
            for handle in session.listeners.drain(..) {
                handle.abort();
            }
            failure(StatusCode::BAD_REQUEST, err)
        }
    }
}

/// Cancel an in-progress Antigravity OAuth flow and close its local loopback listener.
pub(crate) async fn cancel(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
) -> Response {
    let mut slot = app.antigravity_flow.lock().await;
    if slot.as_ref().is_some_and(|s| s.id == id) {
        *slot = None;
    }
    Json(json!({"ok": true})).into_response()
}

/// One-time OAuth code exchange + `loadCodeAssist` + `fetchAvailableModels` handshake
/// strictly through `app.client_for_policy` (AB-2, AB-4).
async fn complete_exchange(app: &App, params: &FlowParams, code: String) -> Result<Value> {
    let cfg = app.config.read().await.clone();
    let http = app
        .client_for_policy_with_token(
            &params.network_policy,
            &cfg,
            false,
            params.cat_relay_key.as_deref(),
        )
        .await
        .map_err(|e| anyhow!("出口代理策略错误：{e}"))?;

    let auth_code = crate::oauth::AuthCode {
        code,
        redirect_uri: params.redirect_uri.clone(),
        verifier: params.verifier.clone(),
        state: params.state.clone(),
    };

    let tokens = exchange_code(&http, &params.provider, &params.endpoints.token_url, &auth_code)
        .await
        .context("已收到授权码，但换取 Google 令牌失败，请检查账号代理")?;

    if let Some(err) = tokens.get("error").and_then(Value::as_str) {
        let desc = tokens
            .get("error_description")
            .and_then(Value::as_str)
            .unwrap_or(err);
        bail!("Google 授权换取令牌失败：{desc}");
    }

    let (access_token, mut cred) = Credential::from_tokens(&tokens, None)?;

    // One-time catalog discovery: loadCodeAssist (+ onboardUser if needed) + fetchAvailableModels.
    let catalog = asale_client_core::antigravity::discover_catalog_at(
        &http,
        &params.endpoints.control_base,
        &params.endpoints.inference_base,
        &access_token,
    )
    .await
    .context("Antigravity 项目初始化或模型发现失败")?;

    let ts = now();
    let quota_snapshot = QuotaSnapshot {
        updated_at: ts,
        tier: catalog.tier.clone(),
        model_resets: Default::default(),
        remaining_fraction: Default::default(),
    };
    cred.project = Some(catalog.project);
    cred.project_resolved_at = Some(ts);
    cred.models_cached_at = Some(ts);
    cred.quota_snapshot = Some(quota_snapshot.clone());

    let conn_id = params
        .target
        .clone()
        .unwrap_or_else(|| Uuid::new_v4().simple().to_string());

    let mut final_policy = params.network_policy.clone();
    if let EgressMode::CatRelay {
        ref mut auth_key_ref,
        ..
    } = final_policy.mode
    {
        if let Some(secret) = params.cat_relay_key.as_deref() {
            let key_ref = crate::cat_relay::cat_relay_key_ref(&conn_id);
            crate::keychain::set(&key_ref, secret)?;
            *auth_key_ref = Some(key_ref);
        }
    } else {
        let _ = crate::keychain::delete(&crate::cat_relay::cat_relay_key_ref(&conn_id));
    }

    let mut connection = Connection {
        id: conn_id.clone(),
        label: params.label.clone(),
        base: params.endpoints.inference_base.clone(),
        protocol: Protocol::Antigravity,
        models: catalog.models,
        key: access_token,
        oauth: None,
        antigravity: Some(cred),
        claude_oauth: None,
        network_policy: final_policy,
        enabled: true,
        private_bridge_enabled: false,
        cat_models: vec![],
        cat_key_mode: super::CatKeyMode::Global,
    };

    let guard = app.connection_setup.lock().await;
    let mut entries = saved()?;
    if let Some(target_id) = &params.target {
        let prev = entries
            .iter_mut()
            .find(|c| c.id == *target_id && c.protocol == Protocol::Antigravity)
            .context("原 Antigravity 连接已删除")?;
        connection.private_bridge_enabled = prev.private_bridge_enabled;
        *prev = connection.clone();
    } else {
        ensure!(entries.len() < 128, "最多保存 128 个模型连接");
        entries.push(connection.clone());
    }
    persist(&entries)?;
    drop(guard);

    app.connection_pool.clear_auth_failure(&conn_id);
    app.connection_pool
        .update_quota_snapshot(&conn_id, quota_snapshot);
    let _ = app.connection_pool.persist_state(&app.store).await;

    Ok(connection.view_with_pool(Some(&app.connection_pool), ts))
}

async fn exchange_code(
    http: &reqwest::Client,
    provider: &crate::oauth::OAuthProvider,
    token_url: &str,
    auth_code: &crate::oauth::AuthCode,
) -> Result<Value> {
    if token_url == provider.token_url {
        return crate::oauth::exchange_with_client(http, provider, auth_code).await;
    }
    let mut params = vec![
        ("grant_type", "authorization_code".to_owned()),
        ("code", auth_code.code.clone()),
        ("redirect_uri", auth_code.redirect_uri.clone()),
        ("client_id", provider.client_id.clone()),
        ("code_verifier", auth_code.verifier.clone()),
    ];
    if let Some(secret) = &provider.client_secret {
        params.push(("client_secret", secret.clone()));
    }
    let resp = http
        .post(token_url)
        .timeout(Duration::from_secs(30))
        .form(&params)
        .send()
        .await?;
    let value: Value = resp.json().await?;
    Ok(value)
}

/// Lazily refresh an Antigravity access token ONLY if `force || expires_at <= now + 180`.
/// Serialized by per-account `App::refresh_lock` with double-checked keychain re-read (AB-3),
/// and ALWAYS routed through `app.proxy_clients.client_for` (fail-closed, AB-2).
pub(crate) async fn ensure_fresh(
    app: &App,
    conn_id: &str,
    force: bool,
    endpoints: &Endpoints,
) -> Result<Connection> {
    if !force {
        let current = super::find_by_id(conn_id)?;
        if let Some(cred) = &current.antigravity {
            if cred.expires_at > now().saturating_add(REFRESH_MARGIN_SECS)
                && !current.key.is_empty()
            {
                return Ok(current);
            }
        }
    }

    let lock = app.refresh_lock(conn_id);
    let _refresh_guard = lock.lock().await;

    // Double-checked re-read from keychain under the per-account mutex (AB-3).
    let current = super::find_by_id(conn_id)?;
    let cred = current
        .antigravity
        .as_ref()
        .context("不是有效的 Antigravity 连接")?;
    if !force
        && cred.expires_at > now().saturating_add(REFRESH_MARGIN_SECS)
        && !current.key.is_empty()
    {
        return Ok(current);
    }
    ensure!(
        !cred.refresh_token.trim().is_empty(),
        "缺少刷新令牌，请重新授权 Antigravity 账号"
    );

    let client_id = crate::oauth::antigravity_client_id();
    let client_secret = crate::oauth::antigravity_client_secret();
    if client_secret.is_empty() && endpoints.token_url == "https://oauth2.googleapis.com/token" {
        bail!("{MISSING_SECRET_MESSAGE}");
    }

    let cfg = app.config.read().await.clone();
    let http = app
        .client_for_policy(&current.network_policy, &cfg, false)
        .await
        .map_err(|e| anyhow!("出口代理策略错误：{e}"))?;

    let mut form = vec![
        ("grant_type", "refresh_token".to_owned()),
        ("refresh_token", cred.refresh_token.clone()),
        ("client_id", client_id),
    ];
    if !client_secret.is_empty() {
        form.push(("client_secret", client_secret));
    }

    let resp = http
        .post(&endpoints.token_url)
        .timeout(Duration::from_secs(30))
        .form(&form)
        .send()
        .await
        .context("刷新 Antigravity 令牌失败，请检查该账号的出口代理")?;
    let status = resp.status();
    let body_bytes = resp
        .bytes()
        .await
        .context("无法读取 Antigravity 令牌刷新响应")?;
    let tokens: Value = serde_json::from_slice(&body_bytes)
        .with_context(|| format!("Antigravity 令牌刷新返回非 JSON 响应（HTTP {}）", status.as_u16()))?;

    if !status.is_success() || tokens.get("error").is_some() {
        let detail = tokens["error_description"]
            .as_str()
            .or_else(|| tokens["error"].as_str())
            .unwrap_or("refresh rejected");
        bail!(
            "刷新 Antigravity 令牌被拒绝（HTTP {}）：{detail}",
            status.as_u16()
        );
    }

    let (new_access, new_cred) = Credential::from_tokens(&tokens, Some(cred))?;

    let _setup_guard = app.connection_setup.lock().await;
    let mut entries = saved()?;
    let entry = entries
        .iter_mut()
        .find(|c| c.id == conn_id)
        .context("连接已删除")?;
    entry.key = new_access;
    entry.antigravity = Some(new_cred);
    let updated = entry.clone();
    persist(&entries)?;
    drop(_setup_guard);

    app.connection_pool.clear_auth_failure(conn_id);
    Ok(updated)
}

/// Return cached `project` with ZERO network calls in steady state (AB-4).
/// Only calls `resolve_project_at` once under `refresh_lock` when `project.is_none()`,
/// then immediately persists it to keychain.
pub(crate) async fn ensure_project(
    app: &App,
    conn_id: &str,
    endpoints: &Endpoints,
) -> Result<(Connection, String)> {
    let current = super::find_by_id(conn_id)?;
    if let Some(proj) = current
        .antigravity
        .as_ref()
        .and_then(|c| c.project.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let project = proj.to_owned();
        return Ok((current, project));
    }

    let lock = app.refresh_lock(conn_id);
    let _refresh_guard = lock.lock().await;

    let current = super::find_by_id(conn_id)?;
    if let Some(proj) = current
        .antigravity
        .as_ref()
        .and_then(|c| c.project.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let project = proj.to_owned();
        return Ok((current, project));
    }

    let cfg = app.config.read().await.clone();
    let http = app
        .client_for_policy(&current.network_policy, &cfg, false)
        .await
        .map_err(|e| anyhow!("出口代理策略错误：{e}"))?;

    let project = asale_client_core::antigravity::resolve_project_at(
        &http,
        &endpoints.control_base,
        &endpoints.inference_base,
        &current.key,
    )
    .await?;

    let _setup_guard = app.connection_setup.lock().await;
    let mut entries = saved()?;
    let entry = entries
        .iter_mut()
        .find(|c| c.id == conn_id)
        .context("连接已删除")?;
    if let Some(cred) = entry.antigravity.as_mut() {
        cred.project = Some(project.clone());
        cred.project_resolved_at = Some(now());
    }
    let updated = entry.clone();
    persist(&entries)?;
    Ok((updated, project))
}

/// Explicit user-triggered catalog refresh (`POST /api/connections/:id/check`).
pub(crate) async fn discover_catalog(
    app: &App,
    conn: &Connection,
    endpoints: &Endpoints,
) -> Result<asale_client_core::antigravity::AccountCatalog> {
    let fresh = ensure_fresh(app, &conn.id, false, endpoints).await?;
    let cfg = app.config.read().await.clone();
    let http = app
        .client_for_policy(&fresh.network_policy, &cfg, false)
        .await
        .map_err(|e| anyhow!("出口代理策略错误：{e}"))?;
    asale_client_core::antigravity::discover_catalog_at(
        &http,
        &endpoints.control_base,
        &endpoints.inference_base,
        &fresh.key,
    )
    .await
}

fn callback_page(status: StatusCode, title: &str, detail: &str) -> Response {
    let html = include_str!("../../web/oauth-callback.html")
        .replace("<!--logo-->", include_str!("../../web/modelcat.svg"))
        .replace("<!--title-->", title)
        .replace("<!--detail-->", detail);
    (
        status,
        [
            ("cache-control", "no-store"),
            ("referrer-policy", "no-referrer"),
            (
                "content-security-policy",
                "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
            ),
        ],
        Html(html),
    )
        .into_response()
}

fn parse_callback_url(raw: &str, expected_state: &str) -> Result<std::result::Result<String, String>> {
    ensure!(raw.len() <= 12000, "回调地址过长");
    let url = Url::parse(raw.trim()).context("请粘贴浏览器的完整回调地址")?;
    let base_part = url.as_str().split('?').next().unwrap_or("");
    ensure!(
        base_part == CALLBACK_URI
            || base_part == format!("http://127.0.0.1:{CALLBACK_PORT}{CALLBACK_PATH}"),
        "回调地址不匹配（应为 {CALLBACK_URI}）"
    );
    let query = |key: &str| {
        url.query_pairs()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.into_owned())
    };
    ensure!(
        query("state").as_deref() == Some(expected_state),
        "回调 state 不属于本次授权，请重新检查"
    );
    if let Some(err) = query("error") {
        let desc = query("error_description").unwrap_or(err);
        return Ok(Err(format!("Google 授权已取消或被拒绝：{desc}")));
    }
    Ok(Ok(query("code")
        .filter(|c| !c.is_empty())
        .context("回调缺少授权码")?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{routing::post, Router};
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn parse_callback_validates_uri_state_and_error() {
        assert!(parse_callback_url(&format!("{CALLBACK_URI}?state=wrong&code=abc"), "right").is_err());
        assert!(parse_callback_url("https://evil.example/?state=right&code=abc", "right").is_err());
        assert!(parse_callback_url(
            &format!("{CALLBACK_URI}?state=right&error=access_denied"),
            "right"
        )
        .unwrap()
        .is_err());
        assert_eq!(
            parse_callback_url(&format!("{CALLBACK_URI}?state=right&code=xyz"), "right")
                .unwrap()
                .unwrap(),
            "xyz"
        );
    }

    #[test]
    fn single_flight_refresh_and_cached_project_enforce_ab3_and_ab4() {
        crate::testenv::with_temp_data_dir("agy-single-flight", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let token_hits = Arc::new(AtomicUsize::new(0));
                let load_hits = Arc::new(AtomicUsize::new(0));
                let token_hits_srv = Arc::clone(&token_hits);
                let load_hits_srv = Arc::clone(&load_hits);

                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let router = Router::new()
                    .route(
                        "/oauth2/token",
                        post(move || {
                            let counter = Arc::clone(&token_hits_srv);
                            async move {
                                counter.fetch_add(1, Ordering::SeqCst);
                                tokio::time::sleep(Duration::from_millis(40)).await;
                                Json(json!({
                                    "access_token": "fresh-access-token",
                                    "expires_in": 3600
                                }))
                            }
                        }),
                    )
                    .route(
                        "/v1internal:loadCodeAssist",
                        post(move || {
                            let counter = Arc::clone(&load_hits_srv);
                            async move {
                                counter.fetch_add(1, Ordering::SeqCst);
                                Json(json!({"cloudaicompanionProject": {"id": "resolved-proj"}}))
                            }
                        }),
                    );
                let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

                let app = App::open_for_mode(false).await.unwrap();
                let endpoints = Endpoints {
                    authorize_url: format!("http://{addr}/auth"),
                    token_url: format!("http://{addr}/oauth2/token"),
                    control_base: format!("http://{addr}/v1internal"),
                    inference_base: format!("http://{addr}/v1internal"),
                };

                let conn = Connection {
                    id: "agy-1".into(),
                    label: "AGY".into(),
                    base: endpoints.inference_base.clone(),
                    protocol: Protocol::Antigravity,
                    models: vec!["gemini-2.5-pro".into()],
                    key: "stale-token".into(),
                    oauth: None,
                    antigravity: Some(Credential {
                        refresh_token: "rt-1".into(),
                        expires_at: now() + 60, // <= now + 180 -> must refresh lazily
                        email: Some("user@example.com".into()),
                        project: Some("cached-proj".into()),
                        project_resolved_at: Some(now()),
                        models_cached_at: Some(now()),
                        quota_snapshot: None,
                    }),
                    claude_oauth: None,
                    network_policy: AccountNetworkPolicy {
                        mode: EgressMode::Direct,
                        strict_egress_lock: true,
                        ip_probe_url: None,
                    },
                    enabled: true,
                    private_bridge_enabled: false,
                    cat_models: vec![],
                    cat_key_mode: crate::connections::CatKeyMode::Global,
                };
                persist(&[conn]).unwrap();

                // Idle wait: zero background calls (AB-1).
                tokio::time::sleep(Duration::from_millis(100)).await;
                assert_eq!(token_hits.load(Ordering::SeqCst), 0);
                assert_eq!(load_hits.load(Ordering::SeqCst), 0);

                // 8 concurrent refreshes -> strictly 1 HTTP call (AB-3).
                let mut tasks = Vec::new();
                for _ in 0..8 {
                    let app_c = Arc::clone(&app);
                    let ep = endpoints.clone();
                    tasks.push(tokio::spawn(async move {
                        ensure_fresh(&app_c, "agy-1", false, &ep).await.unwrap()
                    }));
                }
                for t in tasks {
                    let updated = t.await.unwrap();
                    assert_eq!(updated.key, "fresh-access-token");
                }
                assert_eq!(token_hits.load(Ordering::SeqCst), 1);

                // Cached project -> zero :loadCodeAssist calls (AB-4).
                for _ in 0..5 {
                    let (_, proj) = ensure_project(&app, "agy-1", &endpoints).await.unwrap();
                    assert_eq!(proj, "cached-proj");
                }
                assert_eq!(load_hits.load(Ordering::SeqCst), 0);

                server.abort();
            });
        });
    }
}
