use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use anyhow::{anyhow, ensure, Context, Result};
use axum::{
    extract::{Path, State},
    http::{HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    connections::{
        check_saved, codex_browser, failure, merge_network_policy, persist, saved,
        validate_cat_relay_key_input, CatKeyMode, Connection, Protocol,
    },
    net_policy::{AccountNetworkPolicy, EgressMode},
    state::{now, App},
};

use super::{
    token::{field, json_reply, reply, Credential},
    AUTH, BASE, DEVICE,
};

pub(crate) struct Pending {
    pub(super) id: String,
    pub(super) outcome: Option<Result<Value, String>>,
    pub(super) started: Instant,
    pub(super) next_poll: Instant,
    pub(super) interval: Duration,
    pub(super) browser: Option<codex_browser::Browser>,
    pub(super) device: String,
    pub(super) code: String,
    pub(super) label: String,
    pub(super) target: Option<String>,
    pub(super) network_policy: AccountNetworkPolicy,
    pub(super) cat_relay_key: Option<String>,
    pub(super) transient_poll_errors: u8,
}

pub(super) const MAX_TRANSIENT_POLL_ERRORS: u8 = 6;

pub(super) fn is_transient_poll_error_text(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("close_notify")
        || lower.contains("unexpected eof")
        || lower.contains("connection closed")
        || lower.contains("broken pipe")
        || lower.contains("reset by peer")
}

fn is_transient_poll_error(err: &reqwest::Error) -> bool {
    if err.is_timeout() || err.is_connect() || err.is_request() {
        return true;
    }
    let full = format!("{err:?} {err}");
    is_transient_poll_error_text(&full)
}

#[derive(Deserialize)]
pub(crate) struct Start {
    #[serde(default)]
    pub(super) browser: bool,
    pub(super) label: String,
    #[serde(default)]
    pub(super) id: Option<String>,
    #[serde(default)]
    pub(super) network_policy: Option<AccountNetworkPolicy>,
    #[serde(default)]
    pub(super) cat_relay_key: Option<String>,
    #[serde(default)]
    pub(super) proxy_url: Option<String>,
    #[serde(default)]
    pub(super) strict_egress_lock: Option<bool>,
}

fn resolve_start_policy(input: &Start, existing: Option<&Connection>) -> AccountNetworkPolicy {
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

pub(crate) async fn start(State(app): State<Arc<App>>, Json(input): Json<Start>) -> Response {
    let result = async {
        let label = input.label.trim();
        ensure!(
            !label.is_empty() && label.chars().count() <= 64,
            "来源名称须为 1–64 个字符"
        );
        let existing = if let Some(id) = &input.id {
            let found = saved()?
                .into_iter()
                .find(|c| c.id == *id && c.oauth.is_some())
                .context("OAuth 账号已移除")?;
            Some(found)
        } else {
            None
        };
        let network_policy = resolve_start_policy(&input, existing.as_ref());
        let cat_relay_key = validate_cat_relay_key_input(input.cat_relay_key.as_deref())?;
        let config = app.config.read().await.clone();
        app.resolve_effective_proxy_url_with_token(
            &network_policy,
            &config,
            cat_relay_key.as_deref(),
        )
        .await
        .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;

        let mut slot = app.codex_device.lock().await;
        if let Some(existing_pending) = slot
            .as_ref()
            .filter(|p| p.outcome.is_none() && p.started.elapsed() < Duration::from_secs(900))
        {
            ensure!(
                existing_pending.label == label
                    && existing_pending.target == input.id
                    && existing_pending.browser.is_some() == input.browser
                    && existing_pending.network_policy == network_policy,
                "已有授权正在进行，请完成或取消后重试"
            );
            return Ok(json!({
                "id": existing_pending.id,
                "code": existing_pending.code,
                "url": existing_pending.browser.as_ref().map(|b| &b.url),
                "interval": existing_pending.interval.as_secs()
            }));
        }
        *slot = None;
        if input.browser {
            let browser = codex_browser::Browser::start().await?;
            let id = Uuid::new_v4().to_string();
            let data = json!({"url":browser.url,"id":id,"interval":2});
            *slot = Some(Pending {
                id: id.clone(),
                outcome: None,
                started: Instant::now(),
                next_poll: Instant::now(),
                interval: Duration::from_secs(2),
                browser: Some(browser),
                device: String::new(),
                code: String::new(),
                label: label.into(),
                target: input.id,
                network_policy,
                cat_relay_key,
                transient_poll_errors: 0,
            });
            let workspace = app.clone();
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    let mut slot = workspace.codex_device.lock().await;
                    let Some(session) = slot.as_mut().filter(|s| s.id == id) else {
                        break;
                    };
                    if session.started.elapsed() >= Duration::from_secs(900) {
                        *slot = None;
                        break;
                    }
                    if !matches!(advance(&workspace, session).await, Ok(v) if v["pending"] == true)
                    {
                        break;
                    }
                }
            });
            return Ok(data);
        }
        let http = app
            .client_for_policy_with_token(&network_policy, &config, false, cat_relay_key.as_deref())
            .await
            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
        let data = json_reply(
            http.post(format!("{DEVICE}/usercode"))
                .json(&json!({"client_id":crate::oauth::codex_client_id()})),
        )
        .await?;
        let id = Uuid::new_v4().to_string();
        let code = data["user_code"]
            .as_str()
            .or(data["usercode"].as_str())
            .context("授权服务未返回设备码")?;
        let seconds = data["interval"]
            .as_u64()
            .or_else(|| data["interval"].as_str()?.parse().ok())
            .unwrap_or(5)
            .clamp(1, 60);
        let interval = Duration::from_secs(seconds);
        let started = Instant::now();
        *slot = Some(Pending {
            id: id.clone(),
            outcome: None,
            started,
            next_poll: started + interval,
            interval,
            browser: None,
            device: field(&data, "device_auth_id")?.into(),
            code: code.into(),
            label: label.into(),
            target: input.id,
            network_policy,
            cat_relay_key,
            transient_poll_errors: 0,
        });
        Ok(json!({"id":id,"code":code,"interval":seconds}))
    }
    .await;
    reply(result)
}

pub(crate) async fn browser_launch(State(app): State<Arc<App>>, Path(id): Path<String>) -> Response {
    let (url, network_policy, cat_relay_key) = {
        let slot = app.codex_device.lock().await;
        let Some(attempt) = slot
            .as_ref()
            .filter(|p| p.id == id && p.started.elapsed() < Duration::from_secs(900))
        else {
            return reply(Err(anyhow!("授权已结束，请重新登录")));
        };
        let url = attempt
            .browser
            .as_ref()
            .map_or("https://auth.openai.com/codex/device".to_owned(), |b| {
                b.url.clone()
            });
        (
            url,
            attempt.network_policy.clone(),
            attempt.cat_relay_key.clone(),
        )
    };
    let config = app.config.read().await.clone();
    let proxy = match app
        .resolve_effective_proxy_url_with_token(&network_policy, &config, cat_relay_key.as_deref())
        .await
    {
        Ok(Some(resolved)) => resolved,
        Ok(None) => match &network_policy.mode {
            EgressMode::Direct => "off".into(),
            EgressMode::InheritWorkspace => match config.upstream_proxy.as_str() {
                "auto" => asale_client_core::http::auto_proxy().unwrap_or_else(|| "auto".into()),
                setting => setting.to_owned(),
            },
            EgressMode::DedicatedProxy { .. } | EgressMode::CatRelay { .. } => {
                return reply(Err(anyhow!("网络出口配置无效：请检查代理地址")));
            }
        },
        Err(err) => return reply(Err(anyhow!("网络出口配置无效：{err}"))),
    };
    let mut response = Json(json!({"url":url, "proxy":proxy})).into_response();
    response
        .headers_mut()
        .insert("cache-control", HeaderValue::from_static("no-store"));
    response
}

pub(crate) async fn cancel(State(app): State<Arc<App>>, Path(id): Path<String>) -> Response {
    let mut slot = app.codex_device.lock().await;
    if slot.as_ref().is_some_and(|s| s.id == id) {
        *slot = None;
    }
    Json(json!({"ok":true})).into_response()
}

pub(crate) async fn poll(State(app): State<Arc<App>>, Path(id): Path<String>) -> Response {
    let mut slot = app.codex_device.lock().await;
    let Some(session) = slot.as_mut().filter(|s| s.id == id) else {
        return failure(StatusCode::NOT_FOUND, "授权已取消或过期");
    };
    if session.started.elapsed() >= Duration::from_secs(900) {
        let is_browser = session.browser.is_some() || session.device.is_empty();
        *slot = None;
        let msg = if is_browser {
            "授权已超时或失效，请重新点击登录"
        } else {
            "设备码已过期，请重新获取"
        };
        return failure(StatusCode::GONE, msg);
    }
    reply(advance(&app, session).await)
}

async fn advance(app: &App, session: &mut Pending) -> Result<Value> {
    if let Some(outcome) = &session.outcome {
        return outcome.clone().map_err(anyhow::Error::msg);
    }
    let result = finish(app, session).await;
    if !matches!(&result, Ok(v) if v["pending"] == true) {
        session.browser.take();
        session.outcome = Some(result.as_ref().map(Clone::clone).map_err(|e| format!("{e:#}")));
    }
    result
}

pub(super) async fn poll_device_token(
    http: &reqwest::Client,
    url: &str,
    device_auth_id: &str,
    user_code: &str,
    transient_poll_errors: &mut u8,
) -> Result<Option<reqwest::Response>> {
    match http
        .post(url)
        .header(reqwest::header::CONNECTION, "close")
        .json(&json!({"device_auth_id": device_auth_id, "user_code": user_code}))
        .timeout(Duration::from_secs(20))
        .send()
        .await
    {
        Ok(response) => {
            *transient_poll_errors = 0;
            Ok(Some(response))
        }
        Err(err) => {
            if is_transient_poll_error(&err) {
                *transient_poll_errors = transient_poll_errors.saturating_add(1);
                tracing::warn!(
                    count = *transient_poll_errors,
                    "transient Codex device-code poll error: {err}"
                );
                if *transient_poll_errors <= MAX_TRANSIENT_POLL_ERRORS {
                    return Ok(None);
                }
            } else {
                tracing::warn!("non-transient Codex device-code poll error: {err}");
            }
            Err(anyhow!(
                "轮询 OpenAI 授权状态时网络多次中断，请检查网络或代理后重试"
            ))
        }
    }
}

async fn finish(app: &App, s: &mut Pending) -> Result<Value> {
    if Instant::now() < s.next_poll {
        return Ok(json!({"pending":true}));
    }
    s.next_poll = Instant::now() + s.interval;
    let config = app.config.read().await.clone();
    let http = app
        .client_for_policy_with_token(&s.network_policy, &config, false, s.cat_relay_key.as_deref())
        .await
        .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
    let (code, verifier, redirect) = if let Some(browser) = &s.browser {
        let Some(code) = browser.take()? else {
            return Ok(json!({"pending":true}));
        };
        (
            code,
            browser.verifier.clone(),
            codex_browser::CALLBACK,
        )
    } else {
        let response = match poll_device_token(
            &http,
            &format!("{DEVICE}/token"),
            &s.device,
            &s.code,
            &mut s.transient_poll_errors,
        )
        .await?
        {
            Some(response) => response,
            None => return Ok(json!({"pending": true})),
        };
        if matches!(
            response.status(),
            StatusCode::FORBIDDEN | StatusCode::NOT_FOUND
        ) {
            return Ok(json!({"pending":true}));
        }
        ensure!(
            response.status().is_success(),
            "设备授权失败，请重试（HTTP {}）",
            response.status().as_u16()
        );
        let data: Value = response.json().await?;
        (
            field(&data, "authorization_code")?.to_owned(),
            field(&data, "code_verifier")?.to_owned(),
            "https://auth.openai.com/deviceauth/callback",
        )
    };
    let tokens = json_reply(http.post(format!("{AUTH}/oauth/token")).form(&[
        ("grant_type", "authorization_code"),
        ("code", code.as_str()),
        ("client_id", &crate::oauth::codex_client_id()),
        ("code_verifier", verifier.as_str()),
        ("redirect_uri", redirect),
    ]))
    .await
    .context("已收到授权码，换取令牌失败")?;
    let (key, credential) = Credential::from_tokens(&tokens, None).context("无法读取授权凭据")?;
    let conn_id = s
        .target
        .clone()
        .unwrap_or_else(|| Uuid::new_v4().simple().to_string());
    let mut final_policy = s.network_policy.clone();
    if let EgressMode::CatRelay {
        ref mut auth_key_ref,
        ..
    } = final_policy.mode
    {
        if let Some(secret) = s.cat_relay_key.as_deref() {
            let key_ref = crate::cat_relay::cat_relay_key_ref(&conn_id);
            crate::keychain::set(&key_ref, secret)?;
            *auth_key_ref = Some(key_ref);
        }
    } else {
        let _ = crate::keychain::delete(&crate::cat_relay::cat_relay_key_ref(&conn_id));
    }
    let connection = Connection {
        id: conn_id,
        label: s.label.clone(),
        base: BASE.into(),
        protocol: Protocol::Responses,
        key,
        oauth: Some(credential),
        antigravity: None,
        claude_oauth: None,
        network_policy: final_policy,
        enabled: true,
        models: vec![],
        private_bridge_enabled: false,
        cat_models: vec![],
        cat_key_mode: CatKeyMode::Global,
    };
    save_authorized(app, connection, s.target.as_deref())
        .await
        .context("保存 OAuth 账号失败")
}

pub(super) async fn save_authorized(
    app: &App,
    mut connection: Connection,
    target: Option<&str>,
) -> Result<Value> {
    let guard = app.connection_setup.lock().await;
    let mut entries = saved()?;
    if let Some(id) = target {
        let previous = entries
            .iter_mut()
            .find(|c| c.id == *id && c.oauth.is_some())
            .context("原来源已移除")?;
        connection.models.clone_from(&previous.models);
        connection.private_bridge_enabled = previous.private_bridge_enabled;
        *previous = connection.clone();
    } else {
        ensure!(entries.len() < 128, "最多保存 128 个模型来源");
        entries.push(connection.clone());
    }
    persist(&entries)?;
    drop(guard);
    app.connection_pool.clear_auth_failure(&connection.id);
    let _ = app.connection_pool.persist_state(&app.store).await;
    match check_saved(app, connection.id.clone()).await {
        Ok(updated) => Ok(updated.view_with_pool(Some(&app.connection_pool), now())),
        Err(_) => {
            let mut view = connection.view_with_pool(Some(&app.connection_pool), now());
            view["model_check_failed"] = json!(true);
            Ok(view)
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct Callback {
    url: String,
}

pub(crate) async fn callback(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Json(input): Json<Callback>,
) -> Response {
    let slot = app.codex_device.lock().await;
    reply(
        slot.as_ref()
            .filter(|s| s.id == id && s.started.elapsed() < Duration::from_secs(900))
            .and_then(|s| s.browser.as_ref())
            .context("授权已结束")
            .and_then(|b| b.submit(&input.url))
            .map(|_| json!({"ok":true})),
    )
}
