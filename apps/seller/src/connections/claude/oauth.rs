use super::{
    build_authorize_url,
    client::{read_bounded_bytes, sanitize_upstream_message},
    discover_models_with_client, generate_pkce, generate_state, parse_claude_callback_input,
    CancelInput, CompleteInput, Credential, PendingSession, StartInput, MAX_TOKEN_RESPONSE_BYTES,
    SESSION_TTL,
};
use crate::{
    connections::{
        failure, merge_network_policy, persist, redact_proxy_url, saved,
        validate_cat_relay_key_input, CatKeyMode, Connection, Protocol,
    },
    net_policy::{AccountNetworkPolicy, EgressMode},
    state::{now, App},
};
use anyhow::{anyhow, ensure, Context, Result};
use axum::{
    extract::{Path, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use uuid::Uuid;

fn resolve_start_policy(
    input: &StartInput,
    existing: Option<&Connection>,
) -> AccountNetworkPolicy {
    if let Some(policy) = &input.network_policy {
        let mut merged = merge_network_policy(Some(policy.clone()), existing);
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
        return merge_network_policy(Some(raw), existing);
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

fn no_store_json(value: Value) -> Response {
    let mut resp = Json(value).into_response();
    resp.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

/// Start a Claude Subscription PKCE OAuth flow (`POST /api/connections/claude/oauth/start`).
/// Makes ZERO outbound HTTP requests.
pub(crate) async fn start(
    State(app): State<Arc<App>>,
    Json(input): Json<StartInput>,
) -> Response {
    let result: Result<Value> = async {
        let label = input.label.trim();
        ensure!(
            !label.is_empty() && label.chars().count() <= 64,
            "来源名称须为 1–64 个字符"
        );
        let connection_id = input
            .connection_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let existing = if let Some(ref id) = connection_id {
            let found = saved()?
                .into_iter()
                .find(|c| c.id == *id && c.is_claude_oauth())
                .context("Claude OAuth 账号已移除或类型不匹配")?;
            Some(found)
        } else {
            None
        };

        let network_policy = resolve_start_policy(&input, existing.as_ref());
        let cat_relay_key = validate_cat_relay_key_input(input.cat_relay_key.as_deref())?;
        let cfg = app.config.read().await.clone();
        // Fail fast on invalid proxy / missing CAT relay config before sending user to browser.
        app.resolve_effective_proxy_url_with_token(
            &network_policy,
            &cfg,
            cat_relay_key.as_deref(),
        )
        .await
        .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;

        let endpoints = app.claude_oauth_endpoints().await;
        let (code_verifier, code_challenge) = generate_pkce();
        let state = generate_state();
        let client_id = crate::oauth::claude_client_id();
        let authorize_url = build_authorize_url(&endpoints, &client_id, &code_challenge, &state)?;
        let session_id = Uuid::new_v4().to_string();

        let pending = PendingSession {
            session_id: session_id.clone(),
            label: label.to_owned(),
            connection_id,
            code_verifier,
            state,
            authorize_url: authorize_url.clone(),
            redirect_uri: endpoints.redirect_uri.clone(),
            network_policy,
            cat_relay_key,
            endpoints,
            created_at: Instant::now(),
            completing: false,
            code_redeemed: false,
        };
        app.claude_oauth_sessions.lock().await.insert(pending)?;

        Ok(json!({
            "session_id": session_id,
            "id": session_id,
            "authorize_url": authorize_url,
            "url": authorize_url,
            "expires_in_sec": SESSION_TTL.as_secs(),
        }))
    }
    .await;

    match result {
        Ok(v) => no_store_json(v),
        Err(e) => failure(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

/// Return authorize URL and resolved proxy metadata for opening in isolated Chrome
/// (`GET /api/connections/claude/oauth/:id/browser`).
pub(crate) async fn browser_launch(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
) -> Response {
    let Some(session) = app.claude_oauth_sessions.lock().await.get_active(&id) else {
        return failure(
            StatusCode::NOT_FOUND,
            "授权会话已结束或不存在，请重新发起 Claude 登录",
        );
    };
    let cfg = app.config.read().await.clone();
    let resolved_proxy = match app
        .resolve_effective_proxy_url_with_token(
            &session.network_policy,
            &cfg,
            session.cat_relay_key.as_deref(),
        )
        .await
    {
        Ok(p) => p,
        Err(err) => {
            return failure(
                StatusCode::BAD_REQUEST,
                format!("网络出口配置无效：{err}"),
            )
        }
    };
    let proxy_display: Option<String> = match &session.network_policy.mode {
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
                Some(r) => format!(
                    "固定出口：{} ({effective_gw})",
                    crate::cat_relay::region_label(r)
                ),
                None => format!("固定出口：{effective_gw}"),
            })
        }
        EgressMode::Direct => None,
        _ => resolved_proxy.as_deref().map(redact_proxy_url),
    };
    let egress_mode = match &session.network_policy.mode {
        EgressMode::CatRelay { .. } => "cat_relay",
        EgressMode::DedicatedProxy { .. } => "dedicated_proxy",
        EgressMode::Direct => "direct",
        EgressMode::InheritWorkspace => "inherit_workspace",
    };
    no_store_json(json!({
        "url": session.authorize_url,
        "authorize_url": session.authorize_url,
        "redirect_uri": session.redirect_uri,
        "proxy": resolved_proxy,
        "proxy_display": proxy_display,
        "egress_mode": egress_mode,
    }))
}

/// Complete a Claude PKCE OAuth session (`POST /api/connections/claude/oauth/complete`).
/// Exchanges `code` at Anthropic's token endpoint strictly through the connection's
/// `AccountNetworkPolicy`, discovers models, persists encrypted credentials, and removes
/// the pending session.
pub(crate) async fn complete(
    State(app): State<Arc<App>>,
    Json(input): Json<CompleteInput>,
) -> Response {
    let session_id = input.session_id.trim().to_owned();
    if session_id.is_empty() {
        return failure(StatusCode::BAD_REQUEST, "缺少授权会话 ID");
    }

    let session = match app
        .claude_oauth_sessions
        .lock()
        .await
        .claim_complete(&session_id)
    {
        Ok(s) => s,
        Err((status, msg)) => return failure(status, msg),
    };

    // Step 1: Validate pasted code/URL and constant-time state match BEFORE touching upstream.
    // On format/state typo, release the claim so the user can correct and re-submit.
    let auth_code = match parse_claude_callback_input(
        &input.code,
        &session.state,
        &session.redirect_uri,
    ) {
        Ok(code) => code,
        Err(err) => {
            app.claude_oauth_sessions
                .lock()
                .await
                .release_complete(&session_id);
            return failure(StatusCode::BAD_REQUEST, format!("{err:#}"));
        }
    };

    let outcome = complete_exchange(&app, &session, &auth_code).await;
    match outcome {
        Ok((view, models)) => no_store_json(json!({
            "ok": true,
            "connection": view,
            "models": models,
        })),
        Err((status, message)) => {
            app.claude_oauth_sessions
                .lock()
                .await
                .release_complete(&session_id);
            failure(status, message)
        }
    }
}

async fn complete_exchange(
    app: &App,
    session: &PendingSession,
    auth_code: &str,
) -> std::result::Result<(Value, Vec<String>), (StatusCode, String)> {
    let cfg = app.config.read().await.clone();
    let http = app
        .client_for_policy_with_token(
            &session.network_policy,
            &cfg,
            false,
            session.cat_relay_key.as_deref(),
        )
        .await
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("网络出口配置无效：{e}")))?;

    let token_payload = json!({
        "grant_type": "authorization_code",
        "code": auth_code,
        "state": session.state,
        "client_id": crate::oauth::claude_client_id(),
        "redirect_uri": session.redirect_uri,
        "code_verifier": session.code_verifier,
    });

    let token_resp = http
        .post(&session.endpoints.token_url)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json")
        .timeout(Duration::from_secs(30))
        .json(&token_payload)
        .send()
        .await
        .map_err(|_| {
            (
                StatusCode::BAD_GATEWAY,
                "连接 Anthropic 换取 OAuth 令牌失败，请检查该账号的网络出口后重试".to_owned(),
            )
        })?;

    let status = token_resp.status();
    if status.is_redirection() {
        return Err((
            StatusCode::BAD_GATEWAY,
            "Anthropic 授权服务返回异常重定向，已拒绝连接".to_owned(),
        ));
    }
    if status.is_success() {
        // Single-use authorization code has now been redeemed by Anthropic.
        app.claude_oauth_sessions
            .lock()
            .await
            .mark_code_redeemed(&session.session_id);
    }
    let raw_bytes = read_bounded_bytes(token_resp, MAX_TOKEN_RESPONSE_BYTES)
        .await
        .map_err(|_| {
            (
                StatusCode::BAD_GATEWAY,
                "读取 Anthropic OAuth 令牌响应失败".to_owned(),
            )
        })?;

    if !status.is_success() {
        if matches!(status, StatusCode::BAD_REQUEST | StatusCode::UNAUTHORIZED) {
            let detail = sanitize_upstream_message(&raw_bytes, &[auth_code]);
            let msg = if detail.is_empty() {
                "授权码无效或已过期，请确认完整复制或重新生成授权链接".to_owned()
            } else {
                format!("授权码校验失败：{detail}")
            };
            return Err((StatusCode::BAD_REQUEST, msg));
        }
        return Err((
            StatusCode::BAD_GATEWAY,
            format!("换取 Anthropic OAuth 令牌失败（HTTP {}）", status.as_u16()),
        ));
    }

    let tokens: Value = serde_json::from_slice(&raw_bytes).map_err(|_| {
        (
            StatusCode::BAD_GATEWAY,
            "Anthropic OAuth 令牌响应格式无效，请重新生成授权链接".to_owned(),
        )
    })?;

    let previous_cred = session.connection_id.as_deref().and_then(|cid| {
        saved()
            .ok()?
            .into_iter()
            .find(|c| c.id == cid)
            .and_then(|c| c.claude_oauth)
    });

    // Require a fresh refresh_token from Anthropic for authorization_code exchange;
    // NEVER inherit Account A's refresh_token / email / org_id / account_id onto Account B.
    let (access_token, mut cred) = Credential::from_tokens(&tokens, None)
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("{e:#}")))?;
    if let (Some(prev), Some(new_acct)) = (previous_cred.as_ref(), cred.account_id.as_deref()) {
        let prev_acct = prev
            .account_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let new_acct = new_acct.trim();
        let prev_sid = prev.session_id.trim();
        if !new_acct.is_empty() && prev_acct == Some(new_acct) && !prev_sid.is_empty() {
            cred.session_id = prev_sid.to_owned();
        }
    }

    let discovered = discover_models_with_client(
        &http,
        &session.endpoints.api_base,
        &access_token,
        &cred.effective_session_id(),
    )
    .await
    .map_err(|e| {
        (
            StatusCode::BAD_GATEWAY,
            format!("{e:#}（原授权码已使用，请重新生成授权链接）"),
        )
    })?;

    let conn_id = session
        .connection_id
        .clone()
        .unwrap_or_else(|| Uuid::new_v4().simple().to_string());

    // Serialize commit with per-connection refresh_lock + connection_setup so an in-flight
    // refresh cannot overwrite freshly re-authenticated credentials, and rollback cat_relay_key
    // cleanly if persist fails.
    let refresh_lock = app.refresh_lock(&conn_id);
    let _refresh_guard = refresh_lock.lock().await;
    let _setup_guard = app.connection_setup.lock().await;

    // Re-check session was not cancelled while exchange/discovery was in flight.
    if !app
        .claude_oauth_sessions
        .lock()
        .await
        .is_active(&session.session_id)
    {
        return Err((StatusCode::GONE, "授权会话已取消，未写入凭证".to_owned()));
    }

    let mut entries = saved().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;

    let mut final_policy = session.network_policy.clone();
    let mut staged_secret: Option<(String, String)> = None;
    let mut cleanup_key: Option<String> = None;
    if let EgressMode::CatRelay {
        ref mut auth_key_ref,
        ..
    } = final_policy.mode
    {
        if let Some(secret) = session.cat_relay_key.as_deref() {
            let key_ref = crate::cat_relay::cat_relay_key_ref(&conn_id);
            *auth_key_ref = Some(key_ref.clone());
            staged_secret = Some((key_ref, secret.to_owned()));
        }
    } else {
        cleanup_key = Some(crate::cat_relay::cat_relay_key_ref(&conn_id));
    }

    let mut connection = Connection {
        id: conn_id.clone(),
        label: session.label.clone(),
        base: session.endpoints.api_base.clone(),
        protocol: Protocol::Messages,
        models: discovered.clone(),
        key: access_token,
        oauth: None,
        antigravity: None,
        claude_oauth: Some(cred),
        network_policy: final_policy,
        enabled: true,
        private_bridge_enabled: false,
        cat_models: vec![],
        cat_key_mode: CatKeyMode::Global,
    };

    if let Some(target_id) = &session.connection_id {
        let prev = entries
            .iter_mut()
            .find(|c| c.id == *target_id && c.is_claude_oauth())
            .ok_or_else(|| (StatusCode::NOT_FOUND, "原 Claude OAuth 账号已移除".to_owned()))?;
        connection.enabled = prev.enabled;
        connection.private_bridge_enabled = prev.private_bridge_enabled;
        *prev = connection.clone();
    } else {
        if entries.len() >= 128 {
            return Err((
                StatusCode::BAD_REQUEST,
                "最多保存 128 个模型来源".to_owned(),
            ));
        }
        entries.push(connection.clone());
    }

    let prior_secret = if let Some((ref key_ref, ref secret)) = staged_secret {
        let prev = crate::keychain::get(key_ref).ok().flatten();
        crate::keychain::set(key_ref, secret)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("{e:#}")))?;
        Some((key_ref.clone(), prev))
    } else {
        None
    };

    if let Err(err) = persist(&entries) {
        if let Some((key_ref, prev)) = prior_secret {
            match prev {
                Some(old) => {
                    let _ = crate::keychain::set(&key_ref, &old);
                }
                None => {
                    let _ = crate::keychain::delete(&key_ref);
                }
            }
        }
        return Err((StatusCode::INTERNAL_SERVER_ERROR, format!("{err:#}")));
    }

    if let Some(key_ref) = cleanup_key {
        let _ = crate::keychain::delete(&key_ref);
    }
    app.claude_oauth_sessions
        .lock()
        .await
        .consume(&session.session_id);
    drop(_setup_guard);
    drop(_refresh_guard);

    app.connection_pool.clear_auth_failure(&conn_id);
    let _ = app.connection_pool.persist_state(&app.store).await;
    app.rebuild().await;
    if connection.private_bridge_enabled {
        app.private_offers_changed.notify_one();
    }

    let view = connection.view_with_pool(Some(&app.connection_pool), now());
    Ok((view, discovered))
}

/// Cancel a pending Claude OAuth session (`POST /api/connections/claude/oauth/cancel`).
pub(crate) async fn cancel(
    State(app): State<Arc<App>>,
    Json(input): Json<CancelInput>,
) -> Response {
    let session_id = input.session_id.trim();
    if !session_id.is_empty() {
        app.claude_oauth_sessions.lock().await.consume(session_id);
    }
    no_store_json(json!({"ok": true}))
}

/// Cancel a pending Claude OAuth session by path (`POST /api/connections/claude/oauth/:id/cancel`).
pub(crate) async fn cancel_by_path(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
) -> Response {
    app.claude_oauth_sessions.lock().await.consume(id.trim());
    no_store_json(json!({"ok": true}))
}
