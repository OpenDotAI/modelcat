use super::*;
use crate::state::now;

const BASE: &str = "https://chatgpt.com/backend-api/codex/";
const AUTH: &str = "https://auth.openai.com";
const DEVICE: &str = "https://auth.openai.com/api/accounts/deviceauth";

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Credential {
    refresh: String,
    expires: i64,
    account: String,
}

impl Credential {
    pub(super) fn expires_at(&self) -> i64 {
        self.expires
    }

    pub(super) fn account_id(&self) -> &str {
        &self.account
    }

    pub(super) fn from_tokens(tokens: &Value, previous: Option<&Self>) -> Result<(String, Self)> {
        let access = field(tokens, "access_token")?;
        HeaderValue::from_str(access).context("授权服务返回了无效令牌")?;
        let refresh = tokens["refresh_token"]
            .as_str()
            .filter(|s| !s.is_empty())
            .or_else(|| previous.map(|old| old.refresh.as_str()))
            .context("缺少刷新令牌，请重新授权")?;
        let claims = asale_client_core::cli_import::jwt_claims(access).unwrap_or_default();
        let account = asale_client_core::executor::chatgpt_account_id(access)
            .or_else(|| previous.map(|old| old.account.clone()))
            .unwrap_or_default();
        let expires = tokens["expires_in"]
            .as_i64()
            .map(|ttl| now().saturating_add(ttl))
            .or_else(|| claims["exp"].as_i64())
            .unwrap_or_else(|| now() + 3600);
        Ok((
            access.into(),
            Self {
                refresh: refresh.into(),
                account,
                expires,
            },
        ))
    }
}

fn field<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    value[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .context("OpenAI 授权响应缺少必要字段")
}

pub(crate) struct Pending {
    id: String,
    outcome: Option<Result<Value, String>>,
    started: Instant,
    next_poll: Instant,
    interval: Duration,
    browser: Option<super::codex_browser::Browser>,
    device: String,
    code: String,
    label: String,
    target: Option<String>,
    network_policy: AccountNetworkPolicy,
    cat_relay_key: Option<String>,
    transient_poll_errors: u8,
}

const MAX_TRANSIENT_POLL_ERRORS: u8 = 6;

fn is_transient_poll_error_text(text: &str) -> bool {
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
    browser: bool,
    label: String,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    network_policy: Option<AccountNetworkPolicy>,
    #[serde(default)]
    cat_relay_key: Option<String>,
    #[serde(default)]
    proxy_url: Option<String>,
    #[serde(default)]
    strict_egress_lock: Option<bool>,
}

fn resolve_start_policy(input: &Start, existing: Option<&Connection>) -> AccountNetworkPolicy {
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

async fn json_reply(request: reqwest::RequestBuilder) -> Result<Value> {
    let response = request
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .context("无法连接 OpenAI，请检查账号出口代理")?;
    ensure!(
        response.status().is_success(),
        "OpenAI 返回 HTTP {}，请检查账号授权或网络",
        response.status().as_u16()
    );
    Ok(response.json().await.context("无法读取 OpenAI 响应")?)
}

pub(crate) async fn start(State(app): State<Arc<App>>, Json(input): Json<Start>) -> Response {
    let result = async {
        let label = input.label.trim();
        ensure!(
            !label.is_empty() && label.chars().count() <= 64,
            "请输入 1 到 64 个字符的连接名称"
        );
        let existing = if let Some(id) = &input.id {
            let found = saved()?
                .into_iter()
                .find(|c| c.id == *id && c.oauth.is_some())
                .context("OAuth 连接已删除")?;
            Some(found)
        } else {
            None
        };
        let network_policy = resolve_start_policy(&input, existing.as_ref());
        let cat_relay_key = super::validate_cat_relay_key_input(input.cat_relay_key.as_deref())?;
        let config = app.config.read().await.clone();
        app.resolve_effective_proxy_url_with_token(&network_policy, &config, cat_relay_key.as_deref())
            .await
            .map_err(|e| anyhow!("出口代理配置无效：{e}"))?;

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
            let browser = super::codex_browser::Browser::start().await?;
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
                    if !matches!(advance(&workspace, session).await, Ok(v) if v["pending"] == true) {
                        break;
                    }
                }
            });
            return Ok(data);
        }
        let http = app
            .client_for_policy_with_token(&network_policy, &config, false, cat_relay_key.as_deref())
            .await
            .map_err(|e| anyhow!("出口代理策略错误：{e}"))?;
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
                return reply(Err(anyhow!("出口代理配置无效：未解析到有效代理地址")));
            }
        },
        Err(err) => return reply(Err(anyhow!("出口代理配置无效：{err}"))),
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

async fn poll_device_token(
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
            Err(anyhow!("轮询 OpenAI 授权状态时网络多次中断，请检查网络或代理后重试"))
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
        .map_err(|e| anyhow!("出口代理策略错误：{e}"))?;
    let (code, verifier, redirect) = if let Some(browser) = &s.browser {
        let Some(code) = browser.take()? else {
            return Ok(json!({"pending":true}));
        };
        (
            code,
            browser.verifier.clone(),
            super::codex_browser::CALLBACK,
        )
    } else {
        let response = match poll_device_token(&http, &format!("{DEVICE}/token"), &s.device, &s.code, &mut s.transient_poll_errors).await? {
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
        cat_key_mode: super::CatKeyMode::Global,
    };
    save_authorized(app, connection, s.target.as_deref())
        .await
        .context("保存 OAuth 连接失败")
}

async fn save_authorized(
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
            .context("原连接已删除")?;
        connection.models.clone_from(&previous.models);
        connection.private_bridge_enabled = previous.private_bridge_enabled;
        *previous = connection.clone();
    } else {
        ensure!(entries.len() < 128, "最多保存 128 个模型连接");
        entries.push(connection.clone());
    }
    persist(&entries)?;
    drop(guard);
    app.connection_pool.clear_auth_failure(&connection.id);
    let _ = app.connection_pool.persist_state(&app.store).await;
    match super::check_saved(app, connection.id.clone()).await {
        Ok(updated) => Ok(updated.view_with_pool(Some(&app.connection_pool), now())),
        Err(_) => {
            let mut view = connection.view_with_pool(Some(&app.connection_pool), now());
            view["model_check_failed"] = json!(true);
            Ok(view)
        }
    }
}

fn reply(result: Result<Value>) -> Response {
    match result {
        Ok(v) => Json(v).into_response(),
        Err(e) => failure(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

pub(super) async fn discover(app: &App, c: &Connection, config: &Config) -> Result<Vec<String>> {
    let http = app
        .client_for_policy(&c.network_policy, config, false)
        .await
        .map_err(|e| anyhow!("出口代理策略错误：{e}"))?;
    let base = if c.base.trim().is_empty() {
        BASE
    } else {
        c.base.as_str()
    };
    let url = Url::parse(base)?.join("models")?;
    let data = json_reply(authorize(c, http.get(url)).query(&[(
        "client_version",
        asale_client_core::executor::codex_cli_version(),
    )]))
    .await?;
    let mut models: Vec<String> = data["models"]
        .as_array()
        .context("无法读取订阅模型清单")?
        .iter()
        .filter_map(|r| r["slug"].as_str())
        .filter(|s| !s.is_empty() && s.len() <= 256)
        .map(String::from)
        .collect();
    models.sort();
    models.dedup();
    Ok(models)
}

pub(crate) fn authorize(
    c: &Connection,
    request: reqwest::RequestBuilder,
) -> reqwest::RequestBuilder {
    let mut request = request.bearer_auth(&c.key);
    let account_id = c
        .oauth
        .as_ref()
        .map(|credentials| credentials.account.trim())
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| asale_client_core::executor::chatgpt_account_id(&c.key));
    if let Some(acct) = account_id {
        request = request.header("ChatGPT-Account-Id", acct);
    }
    request
}

pub(crate) async fn refresh_if_needed(app: &App, id: &str, force: bool) -> Result<Connection> {
    refresh_if_needed_at(app, id, force, AUTH).await
}

async fn refresh_if_needed_at(
    app: &App,
    id: &str,
    force: bool,
    auth_base: &str,
) -> Result<Connection> {
    if !force {
        let current = super::find_by_id(id)?;
        let old = current.oauth.as_ref().context("请选择 OAuth 连接")?;
        if old.expires > now() + 120 && !current.key.is_empty() {
            return Ok(current);
        }
    }

    let lock = app.refresh_lock(id);
    let _refresh_guard = lock.lock().await;

    // Double-checked re-read from keychain under per-account lock.
    let current = super::find_by_id(id)?;
    let old = current.oauth.as_ref().context("请选择 OAuth 连接")?;
    if !force && old.expires > now() + 120 && !current.key.is_empty() {
        return Ok(current);
    }

    let config = app.config.read().await.clone();
    let http = app
        .client_for_policy(&current.network_policy, &config, false)
        .await
        .map_err(|e| anyhow!("出口代理策略错误：{e}"))?;
    let token_url = format!("{}/oauth/token", auth_base.trim_end_matches('/'));
    let tokens = json_reply(http.post(token_url).form(&[
        ("client_id", &crate::oauth::codex_client_id()),
        ("grant_type", &"refresh_token".to_owned()),
        ("refresh_token", &old.refresh),
    ]))
    .await
    .context("刷新令牌失败，请检查网络或重新授权")?;
    let (key, credential) = Credential::from_tokens(&tokens, Some(old))?;

    let _setup_guard = app.connection_setup.lock().await;
    let mut entries = saved()?;
    let c = entries
        .iter_mut()
        .find(|c| c.id == id)
        .context("连接已删除")?;
    c.key = key;
    c.oauth = Some(credential);
    let updated = c.clone();
    persist(&entries)?;
    drop(_setup_guard);

    app.connection_pool.clear_auth_failure(id);
    Ok(updated)
}

pub(crate) async fn refresh(State(app): State<Arc<App>>, Path(id): Path<String>) -> Response {
    reply(
        refresh_if_needed(&app, &id, true)
            .await
            .map(|c| c.view_with_pool(Some(&app.connection_pool), now())),
    )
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

// ============================================================================
// Codex Quota Watermark Parsing (HTTP `x-codex-*` Headers + `codex.rate_limits`)
// ============================================================================

fn parse_percent_str(raw: &str) -> Option<f64> {
    let trimmed = raw.trim().trim_end_matches('%').trim();
    let val: f64 = trimmed.parse().ok()?;
    (val.is_finite() && val >= 0.0).then_some(val.clamp(0.0, 100.0))
}

fn parse_percent_value(val: &Value) -> Option<f64> {
    if let Some(n) = val.as_f64() {
        return (n.is_finite() && n >= 0.0).then_some(n.clamp(0.0, 100.0));
    }
    val.as_str().and_then(parse_percent_str)
}

fn normalize_unix_ts(ts: i64) -> Option<i64> {
    if ts <= 0 {
        return None;
    }
    Some(if ts > 10_000_000_000 { ts / 1000 } else { ts })
}

fn parse_reset_ts_str(raw: &str) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(n) = trimmed.parse::<i64>() {
        return normalize_unix_ts(n);
    }
    if let Ok(f) = trimmed.parse::<f64>() {
        if f.is_finite() && f > 0.0 {
            return normalize_unix_ts(f.trunc() as i64);
        }
    }
    chrono::DateTime::parse_from_rfc3339(trimmed)
        .ok()
        .map(|dt| dt.timestamp())
        .and_then(normalize_unix_ts)
}

fn parse_reset_ts_value(val: &Value) -> Option<i64> {
    if let Some(n) = val.as_i64() {
        return normalize_unix_ts(n);
    }
    if let Some(f) = val.as_f64() {
        if f.is_finite() && f > 0.0 {
            return normalize_unix_ts(f.trunc() as i64);
        }
    }
    val.as_str().and_then(parse_reset_ts_str)
}

fn parse_reset_after_str(raw: &str, now_ts: i64) -> Option<i64> {
    let secs: f64 = raw.trim().parse().ok()?;
    if !secs.is_finite() || secs <= 0.0 {
        return None;
    }
    Some(now_ts.saturating_add(secs.ceil() as i64))
}

fn parse_reset_after_value(val: &Value, now_ts: i64) -> Option<i64> {
    if let Some(n) = val.as_i64() {
        return (n > 0).then(|| now_ts.saturating_add(n));
    }
    if let Some(f) = val.as_f64() {
        return (f.is_finite() && f > 0.0).then(|| now_ts.saturating_add(f.ceil() as i64));
    }
    val.as_str().and_then(|s| parse_reset_after_str(s, now_ts))
}

fn extract_window_quota(win: &Value, now_ts: i64) -> (Option<f64>, Option<i64>) {
    let used = win
        .get("used_percent")
        .or_else(|| win.get("usedPercent"))
        .and_then(parse_percent_value);
    let reset_at = win
        .get("resets_at")
        .or_else(|| win.get("reset_at"))
        .or_else(|| win.get("resetsAt"))
        .or_else(|| win.get("resetAt"))
        .and_then(parse_reset_ts_value)
        .or_else(|| {
            win.get("reset_after_seconds")
                .or_else(|| win.get("resets_in_seconds"))
                .or_else(|| win.get("resetAfterSeconds"))
                .and_then(|v| parse_reset_after_value(v, now_ts))
        });
    (used, reset_at)
}

pub(crate) fn parse_codex_quota_header_pairs<'a>(
    pairs: impl Iterator<Item = (&'a str, &'a str)>,
    now_ts: i64,
) -> Option<crate::connection_pool::CodexQuotaSnapshot> {
    let mut primary_used: Option<f64> = None;
    let mut primary_reset_at: Option<i64> = None;
    let mut primary_reset_after: Option<i64> = None;
    let mut secondary_used: Option<f64> = None;
    let mut secondary_reset_at: Option<i64> = None;
    let mut secondary_reset_after: Option<i64> = None;

    for (raw_name, raw_val) in pairs {
        let name = raw_name.trim().to_ascii_lowercase();
        match name.as_str() {
            "x-codex-primary-used-percent" => primary_used = parse_percent_str(raw_val),
            "x-codex-primary-reset-at" => primary_reset_at = parse_reset_ts_str(raw_val),
            "x-codex-primary-reset-after-seconds" => {
                primary_reset_after = parse_reset_after_str(raw_val, now_ts)
            }
            "x-codex-secondary-used-percent" => secondary_used = parse_percent_str(raw_val),
            "x-codex-secondary-reset-at" => secondary_reset_at = parse_reset_ts_str(raw_val),
            "x-codex-secondary-reset-after-seconds" => {
                secondary_reset_after = parse_reset_after_str(raw_val, now_ts)
            }
            _ => {}
        }
    }

    if primary_used.is_none() && secondary_used.is_none() {
        return None;
    }

    Some(crate::connection_pool::CodexQuotaSnapshot {
        primary_used_percent: primary_used,
        primary_reset_at: primary_reset_at.or(primary_reset_after),
        secondary_used_percent: secondary_used,
        secondary_reset_at: secondary_reset_at.or(secondary_reset_after),
        observed_at: now_ts,
    })
}

pub(crate) fn parse_codex_quota_headers(
    headers: &reqwest::header::HeaderMap,
    now_ts: i64,
) -> Option<crate::connection_pool::CodexQuotaSnapshot> {
    parse_codex_quota_header_pairs(
        headers
            .iter()
            .filter_map(|(k, v)| v.to_str().ok().map(|s| (k.as_str(), s))),
        now_ts,
    )
}

pub(crate) fn parse_codex_quota_header_map(
    headers: &std::collections::BTreeMap<String, String>,
    now_ts: i64,
) -> Option<crate::connection_pool::CodexQuotaSnapshot> {
    parse_codex_quota_header_pairs(
        headers.iter().map(|(k, v)| (k.as_str(), v.as_str())),
        now_ts,
    )
}

pub(crate) fn parse_codex_rate_limits_json(
    val: &Value,
    now_ts: i64,
) -> Option<crate::connection_pool::CodexQuotaSnapshot> {
    let event_type = val.get("type").and_then(Value::as_str);
    let has_rate_limits_key = val.get("rate_limits").is_some()
        || val.pointer("/payload/rate_limits").is_some();
    if let Some(kind) = event_type {
        if kind != "codex.rate_limits" && !has_rate_limits_key {
            return None;
        }
    }
    let root = val
        .get("rate_limits")
        .or_else(|| val.pointer("/payload/rate_limits"))
        .unwrap_or(val);
    let (primary_used_percent, primary_reset_at) = root
        .get("primary")
        .or_else(|| root.get("primary_window"))
        .map(|w| extract_window_quota(w, now_ts))
        .unwrap_or((None, None));
    let (secondary_used_percent, secondary_reset_at) = root
        .get("secondary")
        .or_else(|| root.get("secondary_window"))
        .map(|w| extract_window_quota(w, now_ts))
        .unwrap_or((None, None));

    if primary_used_percent.is_none() && secondary_used_percent.is_none() {
        return None;
    }

    Some(crate::connection_pool::CodexQuotaSnapshot {
        primary_used_percent,
        primary_reset_at,
        secondary_used_percent,
        secondary_reset_at,
        observed_at: now_ts,
    })
}

pub(crate) fn parse_codex_rate_limits_event(
    raw: &str,
    now_ts: i64,
) -> Option<crate::connection_pool::CodexQuotaSnapshot> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let val: Value = serde_json::from_str(trimmed).ok()?;
    parse_codex_rate_limits_json(&val, now_ts)
}

pub(crate) fn observe_codex_quota_headers(
    pool: &ConnectionPool,
    conn_id: &str,
    headers: &reqwest::header::HeaderMap,
    now_ts: i64,
) -> bool {
    if let Some(snap) = parse_codex_quota_headers(headers, now_ts) {
        pool.update_codex_quota(conn_id, snap);
        return true;
    }
    false
}

pub(crate) fn observe_codex_quota_sse(
    pool: &ConnectionPool,
    conn_id: &str,
    bytes: &[u8],
    now_ts: i64,
) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    if !text.contains("rate_limits") && !text.contains("used_percent") {
        return false;
    }
    let mut observed = false;
    for line in text.lines() {
        let trimmed = line.trim();
        let Some(data) = trimmed.strip_prefix("data:") else {
            continue;
        };
        let payload = data.trim();
        if payload.is_empty() || payload == "[DONE]" {
            continue;
        }
        if let Some(snap) = parse_codex_rate_limits_event(payload, now_ts) {
            pool.update_codex_quota(conn_id, snap);
            observed = true;
        }
    }
    observed
}

// ============================================================================
// Codex WebSocket Upstream (`responses_websockets=2026-02-06`) + HTTP Fallback
// ============================================================================

pub(crate) const RESPONSES_WS_BETA: &str = "responses_websockets=2026-02-06";
const WS_DIAL_TIMEOUT: Duration = Duration::from_secs(15);
const WS_FIRST_FRAME_TIMEOUT: Duration = Duration::from_secs(60);
const WS_PRELUDE_MAX_FRAMES: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WsFallback {
    NotEligible,
    UnsupportedProxy,
    HandshakeFailed(String),
    ClosedBeforeReply(Option<u16>),
    ServerErrorBeforeReply(String),
    PostSendError(String),
}

impl WsFallback {
    /// Returns true ONLY when the upstream server has definitely not accepted/billed
    /// the turn, so falling back to HTTP SSE cannot double-submit a paid request.
    pub(crate) fn should_fallback_to_http(&self) -> bool {
        matches!(
            self,
            Self::NotEligible
                | Self::UnsupportedProxy
                | Self::HandshakeFailed(_)
                | Self::ClosedBeforeReply(Some(1009))
                | Self::ServerErrorBeforeReply(_)
        )
    }

    pub(crate) fn error_message(&self) -> String {
        match self {
            Self::NotEligible => "Codex WS not eligible".into(),
            Self::UnsupportedProxy => "Codex WS proxy unsupported".into(),
            Self::HandshakeFailed(msg) => format!("Codex WS handshake failed: {msg}"),
            Self::ClosedBeforeReply(Some(code)) => {
                format!("Codex WS closed before reply (code {code})")
            }
            Self::ClosedBeforeReply(None) => {
                "Codex WS closed unexpectedly after request submission".into()
            }
            Self::ServerErrorBeforeReply(msg) => format!("Codex WS error: {msg}"),
            Self::PostSendError(msg) => format!("Codex WS failed after request submission: {msg}"),
        }
    }
}

fn percent_decode_str(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn extract_ws_error_detail(raw: &str) -> String {
    if let Ok(v) = serde_json::from_str::<Value>(raw) {
        for ptr in [
            "/response/error/message",
            "/error/message",
            "/message",
            "/response/error",
            "/error",
        ] {
            if let Some(s) = v
                .pointer(ptr)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return s.to_owned();
            }
        }
    }
    let trimmed = raw.trim();
    if trimmed.len() > 240 {
        format!("{}...", &trimmed[..240])
    } else {
        trimmed.to_owned()
    }
}

pub(crate) fn build_ws_create_frame(body: &Value) -> Result<String> {
    let obj = body
        .as_object()
        .context("Codex WS request body must be a JSON object")?;
    let mut frame = serde_json::Map::with_capacity(obj.len() + 1);
    frame.insert("type".into(), json!("response.create"));
    for (k, v) in obj {
        if k == "stream" || k == "type" {
            continue;
        }
        frame.insert(k.clone(), v.clone());
    }
    Ok(serde_json::to_string(&Value::Object(frame))?)
}

pub(crate) fn ws_frame_to_sse(raw: &str) -> Option<(Option<String>, Vec<u8>)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let kind = serde_json::from_str::<Value>(trimmed)
        .ok()
        .and_then(|v| v.get("type").and_then(Value::as_str).map(str::to_owned))
        .filter(|s| !s.is_empty());
    let sse = match &kind {
        Some(event) => format!("event: {event}\ndata: {trimmed}\n\n").into_bytes(),
        None => format!("data: {trimmed}\n\n").into_bytes(),
    };
    Some((kind, sse))
}

fn is_success_terminal_ws_event(kind: Option<&str>) -> bool {
    matches!(kind, Some("response.completed" | "response.incomplete"))
}

fn is_error_ws_event(kind: Option<&str>) -> bool {
    matches!(kind, Some("response.failed" | "error"))
}

fn ws_url_for_http_endpoint(endpoint: &Url, has_proxy: bool) -> Option<Url> {
    let mut ws = endpoint.clone();
    match endpoint.scheme() {
        "https" => {
            ws.set_scheme("wss").ok()?;
            Some(ws)
        }
        "http" if !has_proxy && crate::net_policy::is_loopback_target(endpoint.as_str()) => {
            ws.set_scheme("ws").ok()?;
            Some(ws)
        }
        _ => None,
    }
}

async fn establish_http_connect_tunnel(
    proxy_url: &Url,
    target_host: &str,
    target_port: u16,
) -> std::result::Result<tokio::net::TcpStream, WsFallback> {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let proxy_host = proxy_url
        .host_str()
        .map(|h| h.trim_matches(['[', ']']))
        .filter(|h| !h.is_empty())
        .ok_or_else(|| WsFallback::HandshakeFailed("proxy URL missing host".into()))?;
    let proxy_port = proxy_url.port_or_known_default().unwrap_or(80);
    let mut stream = tokio::time::timeout(
        WS_DIAL_TIMEOUT,
        tokio::net::TcpStream::connect((proxy_host, proxy_port)),
    )
    .await
    .map_err(|_| WsFallback::HandshakeFailed("proxy connect timed out".into()))?
    .map_err(|e| WsFallback::HandshakeFailed(format!("proxy connect failed: {e}")))?;
    let _ = stream.set_nodelay(true);

    let bare_target = target_host.trim_matches(['[', ']']);
    let authority = if bare_target.contains(':') {
        format!("[{bare_target}]:{target_port}")
    } else {
        format!("{bare_target}:{target_port}")
    };

    let mut req = format!("CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n");
    if !proxy_url.username().is_empty() || proxy_url.password().is_some() {
        let user = percent_decode_str(proxy_url.username());
        let pass = percent_decode_str(proxy_url.password().unwrap_or_default());
        let cred = B64.encode(format!("{user}:{pass}"));
        req.push_str(&format!("Proxy-Authorization: Basic {cred}\r\n"));
    }
    req.push_str("\r\n");

    tokio::time::timeout(WS_DIAL_TIMEOUT, stream.write_all(req.as_bytes()))
        .await
        .map_err(|_| WsFallback::HandshakeFailed("proxy CONNECT write timed out".into()))?
        .map_err(|e| WsFallback::HandshakeFailed(format!("proxy CONNECT write failed: {e}")))?;

    let mut head = Vec::with_capacity(512);
    let mut byte = [0u8; 1];
    let read_res = tokio::time::timeout(WS_DIAL_TIMEOUT, async {
        while head.len() < 8192 {
            let n = stream.read(&mut byte).await?;
            if n == 0 {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "proxy closed during CONNECT",
                ));
            }
            head.push(byte[0]);
            if head.ends_with(b"\r\n\r\n") {
                return Ok(());
            }
        }
        Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "proxy CONNECT response too large",
        ))
    })
    .await
    .map_err(|_| WsFallback::HandshakeFailed("proxy CONNECT response timed out".into()))?
    .map_err(|e| WsFallback::HandshakeFailed(format!("proxy CONNECT read failed: {e}")));
    read_res?;

    let head_str = String::from_utf8_lossy(&head);
    let status_line = head_str.lines().next().unwrap_or_default();
    let code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);
    if code != 200 {
        return Err(WsFallback::HandshakeFailed(format!(
            "proxy CONNECT returned HTTP {code}"
        )));
    }
    Ok(stream)
}

async fn dial_ws_with_proxy(
    ws_url: &Url,
    request: tokio_tungstenite::tungstenite::http::Request<()>,
    resolved_proxy: Option<&str>,
) -> std::result::Result<
    (
        tokio_tungstenite::WebSocketStream<
            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
        >,
        tokio_tungstenite::tungstenite::handshake::client::Response,
    ),
    WsFallback,
> {
    if let Some(proxy_raw) = resolved_proxy.map(str::trim).filter(|s| !s.is_empty()) {
        // Strict anti-leak: NEVER connect directly when a proxy is configured.
        // HTTP proxies (including local CAT relay CONNECT bridges) tunnel WS via CONNECT + TLS.
        // SOCKS5 / other schemes fall back cleanly to the proxy-bound reqwest HTTP SSE path.
        let proxy_url = Url::parse(proxy_raw).map_err(|_| WsFallback::UnsupportedProxy)?;
        if proxy_url.scheme() != "http" {
            return Err(WsFallback::UnsupportedProxy);
        }
        let target_host = ws_url
            .host_str()
            .ok_or_else(|| WsFallback::HandshakeFailed("WS URL missing host".into()))?;
        let target_port = ws_url
            .port_or_known_default()
            .unwrap_or(if ws_url.scheme() == "wss" { 443 } else { 80 });
        let tcp = establish_http_connect_tunnel(&proxy_url, target_host, target_port).await?;
        let (ws, resp) = tokio::time::timeout(
            WS_DIAL_TIMEOUT,
            tokio_tungstenite::client_async_tls_with_config(request, tcp, None, None),
        )
        .await
        .map_err(|_| WsFallback::HandshakeFailed("WS TLS handshake timed out".into()))?
        .map_err(|e| WsFallback::HandshakeFailed(format!("{e}")))?;
        return Ok((ws, resp));
    }

    let (ws, resp) =
        tokio::time::timeout(WS_DIAL_TIMEOUT, tokio_tungstenite::connect_async(request))
            .await
            .map_err(|_| WsFallback::HandshakeFailed("WS connect timed out".into()))?
            .map_err(|e| WsFallback::HandshakeFailed(format!("{e}")))?;
    Ok((ws, resp))
}

/// Attempt to stream a Codex Responses turn over OpenAI's WebSocket Responses API
/// (`OpenAI-Beta: responses_websockets=2026-02-06`), translating incoming WS JSON event
/// frames into standard SSE (`event: <type>\ndata: <json>\n\n`) chunks.
///
/// If the handshake fails, the proxy scheme is unsupported (e.g. SOCKS5), or the socket
/// closes/errors before emitting any real response event (including close `1009`), returns
/// `Err(WsFallback)` so the caller can seamlessly fall back to HTTP SSE.
#[allow(dead_code)]
pub(crate) async fn open_ws_sse_stream(
    endpoint: &Url,
    token: &str,
    account_id: Option<&str>,
    body: &Value,
    resolved_proxy: Option<&str>,
) -> std::result::Result<
    tokio::sync::mpsc::Receiver<std::result::Result<Bytes, std::io::Error>>,
    WsFallback,
> {
    open_ws_sse_stream_with_observer(endpoint, token, account_id, body, resolved_proxy, None).await
}

pub(crate) async fn open_ws_sse_stream_with_observer(
    endpoint: &Url,
    token: &str,
    account_id: Option<&str>,
    body: &Value,
    resolved_proxy: Option<&str>,
    quota_observer: Option<(Arc<ConnectionPool>, String)>,
) -> std::result::Result<
    tokio::sync::mpsc::Receiver<std::result::Result<Bytes, std::io::Error>>,
    WsFallback,
> {
    use futures_util::SinkExt;
    use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};

    let has_proxy = resolved_proxy.is_some_and(|s| !s.trim().is_empty());
    let ws_url = ws_url_for_http_endpoint(endpoint, has_proxy).ok_or(WsFallback::NotEligible)?;

    let mut request = ws_url
        .as_str()
        .into_client_request()
        .map_err(|e| WsFallback::HandshakeFailed(format!("invalid WS request: {e}")))?;
    let auth_header = HeaderValue::from_str(&format!("Bearer {token}"))
        .map_err(|_| WsFallback::HandshakeFailed("invalid bearer token header".into()))?;
    request.headers_mut().insert("authorization", auth_header);
    let effective_account_id = account_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| asale_client_core::executor::chatgpt_account_id(token));
    if let Some(acct) = effective_account_id.as_deref() {
        if let Ok(val) = HeaderValue::from_str(acct) {
            request.headers_mut().insert("chatgpt-account-id", val);
        }
    }
    if let Ok(ua) = HeaderValue::from_str(&asale_client_core::executor::codex_user_agent()) {
        request.headers_mut().insert("user-agent", ua);
    }
    request
        .headers_mut()
        .insert("openai-beta", HeaderValue::from_static(RESPONSES_WS_BETA));

    let create_frame =
        build_ws_create_frame(body).map_err(|e| WsFallback::HandshakeFailed(e.to_string()))?;

    let (mut ws, handshake_resp) = dial_ws_with_proxy(&ws_url, request, resolved_proxy).await?;

    if let Some((pool, conn_id)) = quota_observer.as_ref() {
        if let Some(snap) = parse_codex_quota_header_pairs(
            handshake_resp
                .headers()
                .iter()
                .filter_map(|(k, v)| v.to_str().ok().map(|s| (k.as_str(), s))),
            now(),
        ) {
            pool.update_codex_quota(conn_id, snap);
        }
    }

    if let Err(err) = tokio::time::timeout(WS_DIAL_TIMEOUT, ws.send(Message::Text(create_frame)))
        .await
        .map_err(|_| WsFallback::PostSendError("WS write timed out".into()))?
    {
        return Err(WsFallback::PostSendError(format!("WS send failed: {err}")));
    }

    let mut prelude_chunks: Vec<Bytes> = Vec::new();
    let mut terminal_in_prelude = false;

    for _ in 0..WS_PRELUDE_MAX_FRAMES {
        let next = tokio::time::timeout(WS_FIRST_FRAME_TIMEOUT, ws.next())
            .await
            .map_err(|_| WsFallback::PostSendError("WS first frame timed out".into()))?;
        match next {
            None => return Err(WsFallback::ClosedBeforeReply(None)),
            Some(Err(err)) => return Err(WsFallback::PostSendError(format!("{err}"))),
            Some(Ok(Message::Ping(payload))) => {
                let _ = ws.send(Message::Pong(payload)).await;
            }
            Some(Ok(Message::Pong(_))) => {}
            Some(Ok(Message::Close(frame))) => {
                let code = frame.map(|f| u16::from(f.code));
                return Err(WsFallback::ClosedBeforeReply(code));
            }
            Some(Ok(Message::Frame(_))) => {}
            Some(Ok(Message::Text(text))) => {
                let Some((kind, sse)) = ws_frame_to_sse(&text) else {
                    continue;
                };
                if kind.as_deref() == Some("codex.rate_limits") {
                    if let Some((pool, conn_id)) = quota_observer.as_ref() {
                        if let Some(snap) = parse_codex_rate_limits_event(&text, now()) {
                            pool.update_codex_quota(conn_id, snap);
                        }
                    }
                }
                match kind.as_deref() {
                    Some("codex.rate_limits" | "codex.response.metadata") => {
                        prelude_chunks.push(Bytes::from(sse));
                    }
                    Some("error") => {
                        return Err(WsFallback::ServerErrorBeforeReply(text));
                    }
                    Some("response.failed") => {
                        let _ = ws.close(None).await;
                        return Err(WsFallback::PostSendError(format!(
                            "response.failed: {}",
                            extract_ws_error_detail(&text)
                        )));
                    }
                    _ => {
                        terminal_in_prelude = is_success_terminal_ws_event(kind.as_deref());
                        prelude_chunks.push(Bytes::from(sse));
                        break;
                    }
                }
            }
            Some(Ok(Message::Binary(bin))) => {
                let Ok(text) = String::from_utf8(bin) else {
                    continue;
                };
                let Some((kind, sse)) = ws_frame_to_sse(&text) else {
                    continue;
                };
                if kind.as_deref() == Some("codex.rate_limits") {
                    if let Some((pool, conn_id)) = quota_observer.as_ref() {
                        if let Some(snap) = parse_codex_rate_limits_event(&text, now()) {
                            pool.update_codex_quota(conn_id, snap);
                        }
                    }
                }
                match kind.as_deref() {
                    Some("codex.rate_limits" | "codex.response.metadata") => {
                        prelude_chunks.push(Bytes::from(sse));
                    }
                    Some("error") => {
                        return Err(WsFallback::ServerErrorBeforeReply(text));
                    }
                    Some("response.failed") => {
                        let _ = ws.close(None).await;
                        return Err(WsFallback::PostSendError(format!(
                            "response.failed: {}",
                            extract_ws_error_detail(&text)
                        )));
                    }
                    _ => {
                        terminal_in_prelude = is_success_terminal_ws_event(kind.as_deref());
                        prelude_chunks.push(Bytes::from(sse));
                        break;
                    }
                }
            }
        }
    }

    if prelude_chunks.is_empty() {
        return Err(WsFallback::ClosedBeforeReply(None));
    }

    let (tx, rx) = tokio::sync::mpsc::channel::<std::result::Result<Bytes, std::io::Error>>(32);
    tokio::spawn(async move {
        for chunk in prelude_chunks {
            if tx.send(Ok(chunk)).await.is_err() {
                let _ = ws.close(None).await;
                return;
            }
        }
        if terminal_in_prelude {
            let _ = ws.close(None).await;
            return;
        }
        loop {
            let item = tokio::select! {
                biased;
                _ = tx.closed() => {
                    let _ = ws.close(None).await;
                    return;
                }
                next = ws.next() => next,
            };
            let Some(item) = item else {
                let _ = tx
                    .send(Err(std::io::Error::new(
                        std::io::ErrorKind::UnexpectedEof,
                        "codex ws closed before response.completed",
                    )))
                    .await;
                return;
            };
            match item {
                Ok(Message::Ping(payload)) => {
                    let _ = ws.send(Message::Pong(payload)).await;
                }
                Ok(Message::Pong(_) | Message::Frame(_)) => {}
                Ok(Message::Close(frame)) => {
                    let detail = frame
                        .map(|f| format!("code {}", u16::from(f.code)))
                        .unwrap_or_else(|| "no close frame".into());
                    let _ = tx
                        .send(Err(std::io::Error::new(
                            std::io::ErrorKind::UnexpectedEof,
                            format!("codex ws closed before response.completed ({detail})"),
                        )))
                        .await;
                    return;
                }
                Ok(Message::Text(text)) => {
                    let Some((kind, sse)) = ws_frame_to_sse(&text) else {
                        continue;
                    };
                    if kind.as_deref() == Some("codex.rate_limits") {
                        if let Some((pool, conn_id)) = quota_observer.as_ref() {
                            if let Some(snap) = parse_codex_rate_limits_event(&text, now()) {
                                pool.update_codex_quota(conn_id, snap);
                            }
                        }
                    }
                    if is_error_ws_event(kind.as_deref()) {
                        let label = kind.as_deref().unwrap_or("error");
                        let _ = tx
                            .send(Err(std::io::Error::other(format!(
                                "codex ws {label}: {}",
                                extract_ws_error_detail(&text)
                            ))))
                            .await;
                        let _ = ws.close(None).await;
                        return;
                    }
                    let terminal = is_success_terminal_ws_event(kind.as_deref());
                    if tx.send(Ok(Bytes::from(sse))).await.is_err() {
                        let _ = ws.close(None).await;
                        return;
                    }
                    if terminal {
                        let _ = ws.close(None).await;
                        return;
                    }
                }
                Ok(Message::Binary(bin)) => {
                    let Ok(text) = String::from_utf8(bin) else {
                        continue;
                    };
                    let Some((kind, sse)) = ws_frame_to_sse(&text) else {
                        continue;
                    };
                    if kind.as_deref() == Some("codex.rate_limits") {
                        if let Some((pool, conn_id)) = quota_observer.as_ref() {
                            if let Some(snap) = parse_codex_rate_limits_event(&text, now()) {
                                pool.update_codex_quota(conn_id, snap);
                            }
                        }
                    }
                    if is_error_ws_event(kind.as_deref()) {
                        let label = kind.as_deref().unwrap_or("error");
                        let _ = tx
                            .send(Err(std::io::Error::other(format!(
                                "codex ws {label}: {}",
                                extract_ws_error_detail(&text)
                            ))))
                            .await;
                        let _ = ws.close(None).await;
                        return;
                    }
                    let terminal = is_success_terminal_ws_event(kind.as_deref());
                    if tx.send(Ok(Bytes::from(sse))).await.is_err() {
                        let _ = ws.close(None).await;
                        return;
                    }
                    if terminal {
                        let _ = ws.close(None).await;
                        return;
                    }
                }
                Err(err) => {
                    let _ = tx
                        .send(Err(std::io::Error::other(format!("codex ws stream: {err}"))))
                        .await;
                    return;
                }
            }
        }
    });

    Ok(rx)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authorization_survives_unavailable_model_list() {
        crate::testenv::with_temp_data_dir("oauth-save-before-discover", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let app = App::open_for_mode(true).await.unwrap();
                // The test proxy immediately rejects upstream connections.
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                app.config.write().await.upstream_proxy = format!("http://{}", listener.local_addr().unwrap());
                tokio::spawn(async move { while let Ok((socket, _)) = listener.accept().await { drop(socket); } });
                let (key, credential) = Credential::from_tokens(&json!({
                    "access_token":"fixture", "refresh_token":"fixture-refresh", "expires_in":3600
                }), None).unwrap();
                let mut connection = Connection {
                    id: "fixture".into(), label: "fixture".into(), base: BASE.into(),
                    protocol: Protocol::Responses, key, oauth: Some(credential),
                    antigravity: None, claude_oauth: None, network_policy: Default::default(), enabled: true,
                    models: vec![],
                    private_bridge_enabled: false,
                    cat_models: vec![],
                    cat_key_mode: super::CatKeyMode::Global,
                };
                let view = save_authorized(&app, connection.clone(), None).await.unwrap();
                assert_eq!(view["model_check_failed"], true);
                let mut entries = saved().unwrap();
                assert_eq!(entries.len(), 1);
                assert!(entries[0].oauth.is_some());
                entries[0].models.push("previous-model".into());
                persist(&entries).unwrap();
                connection.key = "renewed".into();
                save_authorized(&app, connection, Some("fixture")).await.unwrap();
                let entries = saved().unwrap();
                assert_eq!(entries.len(), 1);
                assert_eq!(entries[0].key, "renewed");
                assert_eq!(entries[0].models, ["previous-model"]);
            });
        });
    }

    async fn spawn_codex_mock_proxy(
        models_body: &'static str,
        token_body: &'static str,
    ) -> (
        std::net::SocketAddr,
        Arc<std::sync::atomic::AtomicUsize>,
        tokio::task::JoinHandle<()>,
    ) {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let counter = hits.clone();
        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                counter.fetch_add(1, Ordering::SeqCst);
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let body = if req.contains("/oauth/token") {
                        token_body
                    } else {
                        models_body
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                    let _ = socket.shutdown().await;
                });
            }
        });
        (addr, hits, handle)
    }

    #[test]
    fn start_validates_and_retains_per_account_network_policy() {
        crate::testenv::with_temp_data_dir("codex-start-policy", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let app = App::open_for_mode(true).await.unwrap();
                // Empty dedicated proxy must fail closed immediately.
                let bad_resp = start(
                    State(app.clone()),
                    Json(Start {
                        browser: true,
                        label: "Bad Proxy".into(),
                        id: None,
                        network_policy: Some(AccountNetworkPolicy {
                            mode: EgressMode::DedicatedProxy {
                                proxy_url: "   ".into(),
                            },
                            strict_egress_lock: true,
                            ip_probe_url: None,
                        }),
                        cat_relay_key: None,
                        proxy_url: None,
                        strict_egress_lock: None,
                    }),
                )
                .await;
                assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

                // Valid dedicated proxy via proxy_url defaults strict_egress_lock = true.
                let ok_resp = start(
                    State(app.clone()),
                    Json(Start {
                        browser: true,
                        label: "Codex A".into(),
                        id: None,
                        network_policy: None,
                        cat_relay_key: None,
                        proxy_url: Some("socks5://127.0.0.1:10801".into()),
                        strict_egress_lock: None,
                    }),
                )
                .await;
                assert_eq!(ok_resp.status(), StatusCode::OK);
                let start_bytes = axum::body::to_bytes(ok_resp.into_body(), 4096).await.unwrap();
                let start_json: Value = serde_json::from_slice(&start_bytes).unwrap();
                let flow_id = start_json["id"].as_str().unwrap().to_owned();

                {
                    let slot = app.codex_device.lock().await;
                    let pending = slot.as_ref().unwrap();
                    assert!(pending.network_policy.strict_egress_lock);
                    assert_eq!(
                        pending.network_policy.mode,
                        EgressMode::DedicatedProxy {
                            proxy_url: "socks5://127.0.0.1:10801".into()
                        }
                    );
                }

                let launch_resp = browser_launch(State(app.clone()), Path(flow_id.clone())).await;
                assert_eq!(launch_resp.status(), StatusCode::OK);
                let launch_bytes = axum::body::to_bytes(launch_resp.into_body(), 4096)
                    .await
                    .unwrap();
                let launch_json: Value = serde_json::from_slice(&launch_bytes).unwrap();
                assert_eq!(launch_json["proxy"], "socks5h://127.0.0.1:10801");

                let _ = cancel(State(app), Path(flow_id)).await;
            });
        });
    }

    #[test]
    fn codex_discover_and_refresh_isolate_per_account_proxies_and_fail_closed() {
        use std::sync::atomic::Ordering;
        crate::testenv::with_temp_data_dir("codex-proxy-isolation", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let (proxy_a, hits_a, handle_a) = spawn_codex_mock_proxy(
                    r#"{"models":[{"slug":"gpt-5.4"}]}"#,
                    r#"{"access_token":"tok-a-fresh","refresh_token":"ref-a-2","expires_in":3600}"#,
                )
                .await;
                let (proxy_b, hits_b, handle_b) = spawn_codex_mock_proxy(
                    r#"{"models":[{"slug":"gpt-5.4"},{"slug":"codex-mini"}]}"#,
                    r#"{"access_token":"tok-b-fresh","refresh_token":"ref-b-2","expires_in":3600}"#,
                )
                .await;
                let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let dead_addr = dead_listener.local_addr().unwrap();
                drop(dead_listener);

                let app = App::open_for_mode(true).await.unwrap();
                let make_conn = |id: &str, proxy_addr: std::net::SocketAddr, tok: &str| {
                    let (key, cred) = Credential::from_tokens(
                        &json!({"access_token": tok, "refresh_token": format!("ref-{id}"), "expires_in": 60}),
                        None,
                    )
                    .unwrap();
                    Connection {
                        id: id.into(),
                        label: id.into(),
                        base: "http://codex.fixture.invalid/backend-api/codex/".into(),
                        protocol: Protocol::Responses,
                        models: vec![],
                        key,
                        oauth: Some(cred),
                        antigravity: None,
                        claude_oauth: None,
                        network_policy: AccountNetworkPolicy {
                            mode: EgressMode::DedicatedProxy {
                                proxy_url: format!("http://{proxy_addr}"),
                            },
                            strict_egress_lock: true,
                            ip_probe_url: None,
                        },
                        enabled: true,
                        private_bridge_enabled: false,
                        cat_models: vec![],
                        cat_key_mode: super::CatKeyMode::Global,
                    }
                };

                let conn_a = make_conn("codex-a", proxy_a, "tok-a-old");
                let conn_b = make_conn("codex-b", proxy_b, "tok-b-old");
                let conn_dead = make_conn("codex-dead", dead_addr, "tok-dead");
                persist(&[conn_a.clone(), conn_b.clone(), conn_dead.clone()]).unwrap();

                let cfg = app.config.read().await.clone();

                // Account A discover + refresh strictly hit Proxy A (zero hits on Proxy B).
                let models_a = discover(&app, &conn_a, &cfg).await.unwrap();
                assert_eq!(models_a, vec!["gpt-5.4"]);
                assert_eq!(hits_a.load(Ordering::SeqCst), 1);
                assert_eq!(hits_b.load(Ordering::SeqCst), 0);

                let refreshed_a = refresh_if_needed_at(
                    &app,
                    "codex-a",
                    false,
                    "http://auth.fixture.invalid",
                )
                .await
                .unwrap();
                assert_eq!(refreshed_a.key, "tok-a-fresh");
                assert_eq!(hits_a.load(Ordering::SeqCst), 2);
                assert_eq!(hits_b.load(Ordering::SeqCst), 0);

                // Account B discover + refresh strictly hit Proxy B (no additional hits on Proxy A).
                let models_b = discover(&app, &conn_b, &cfg).await.unwrap();
                assert_eq!(models_b, vec!["codex-mini", "gpt-5.4"]);
                assert_eq!(hits_a.load(Ordering::SeqCst), 2);
                assert_eq!(hits_b.load(Ordering::SeqCst), 1);

                let refreshed_b = refresh_if_needed_at(
                    &app,
                    "codex-b",
                    false,
                    "http://auth.fixture.invalid",
                )
                .await
                .unwrap();
                assert_eq!(refreshed_b.key, "tok-b-fresh");
                assert_eq!(hits_a.load(Ordering::SeqCst), 2);
                assert_eq!(hits_b.load(Ordering::SeqCst), 2);

                // Unreachable dedicated proxy fails closed with zero cross-hits.
                assert!(discover(&app, &conn_dead, &cfg).await.is_err());
                assert!(refresh_if_needed_at(
                    &app,
                    "codex-dead",
                    true,
                    "http://auth.fixture.invalid",
                )
                .await
                .is_err());
                assert_eq!(hits_a.load(Ordering::SeqCst), 2);
                assert_eq!(hits_b.load(Ordering::SeqCst), 2);

                handle_a.abort();
                handle_b.abort();
            });
        });
    }

    #[test]
    fn device_code_poll_recovers_from_transient_connection_eof_and_bounds_retries() {
        assert!(is_transient_poll_error_text(
            "connection error: peer closed connection without sending TLS close_notify: https://docs.rs/rustls"
        ));
        assert!(is_transient_poll_error_text("unexpected EOF during handshake"));
        assert!(is_transient_poll_error_text("broken pipe"));
        assert!(is_transient_poll_error_text("Connection reset by peer"));
        assert!(!is_transient_poll_error_text("invalid certificate"));

        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            use std::sync::atomic::{AtomicUsize, Ordering};
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let hits = Arc::new(AtomicUsize::new(0));
            let hits_srv = Arc::clone(&hits);
            let server = tokio::spawn(async move {
                loop {
                    let Ok((mut stream, _)) = listener.accept().await else {
                        break;
                    };
                    let n = hits_srv.fetch_add(1, Ordering::SeqCst);
                    tokio::spawn(async move {
                        let mut buf = [0u8; 1024];
                        let _ = stream.read(&mut buf).await;
                        if n < 2 {
                            // Abruptly close without HTTP response to simulate unexpected EOF.
                            drop(stream);
                            return;
                        }
                        let resp = "HTTP/1.1 404 Not Found\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
                        let _ = stream.write_all(resp.as_bytes()).await;
                    });
                }
            });

            let http = asale_client_core::http::build_strict(
                None,
                Duration::from_secs(3),
                Some(Duration::from_secs(5)),
                true,
            )
            .unwrap();
            let url = format!("http://{addr}/token");
            let mut errors = 0u8;

            // First two polls encounter abrupt EOF -> tolerated as pending (Ok(None)).
            assert!(poll_device_token(&http, &url, "dev", "ABCD", &mut errors)
                .await
                .unwrap()
                .is_none());
            assert_eq!(errors, 1);
            assert!(poll_device_token(&http, &url, "dev", "ABCD", &mut errors)
                .await
                .unwrap()
                .is_none());
            assert_eq!(errors, 2);

            // Third poll succeeds (HTTP 404 pending) and resets transient counter back to 0.
            let resp = poll_device_token(&http, &url, "dev", "ABCD", &mut errors)
                .await
                .unwrap()
                .expect("expected HTTP response after recovery");
            assert_eq!(resp.status(), StatusCode::NOT_FOUND);
            assert_eq!(errors, 0);

            // Exceeding MAX_TRANSIENT_POLL_ERRORS returns clean Chinese error without leaking rustls URLs.
            server.abort();
            let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let dead_addr = dead_listener.local_addr().unwrap();
            drop(dead_listener);
            let dead_url = format!("http://{dead_addr}/token");
            errors = MAX_TRANSIENT_POLL_ERRORS;
            let err = poll_device_token(&http, &dead_url, "dev", "ABCD", &mut errors)
                .await
                .unwrap_err();
            let msg = err.to_string();
            assert!(msg.contains("轮询 OpenAI 授权状态时网络多次中断"), "unexpected msg: {msg}");
            assert!(!msg.contains("rustls"));
        });
    }

    #[tokio::test]
    async fn codex_ws_streams_response_create_as_sse_with_usage_extraction() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::{handshake::server::Request as WsReq, Message};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut saw_beta = false;
            let mut saw_auth = false;
            let mut saw_acct = false;
            let mut ws = tokio_tungstenite::accept_hdr_async(stream, |req: &WsReq, resp| {
                saw_beta = req
                    .headers()
                    .get("openai-beta")
                    .and_then(|v| v.to_str().ok())
                    == Some(RESPONSES_WS_BETA);
                saw_auth = req
                    .headers()
                    .get("authorization")
                    .and_then(|v| v.to_str().ok())
                    == Some("Bearer tok-ws");
                saw_acct = req
                    .headers()
                    .get("chatgpt-account-id")
                    .and_then(|v| v.to_str().ok())
                    == Some("acct-ws");
                Ok(resp)
            })
            .await
            .unwrap();
            assert!(saw_beta, "expected OpenAI-Beta header");
            assert!(saw_auth, "expected Authorization header");
            assert!(saw_acct, "expected ChatGPT-Account-Id header");

            let incoming = ws.next().await.unwrap().unwrap();
            let Message::Text(text) = incoming else {
                panic!("expected response.create text frame");
            };
            let parsed: Value = serde_json::from_str(&text).unwrap();
            assert_eq!(parsed["type"], "response.create");
            assert!(parsed.get("stream").is_none(), "WS create frame must omit stream");
            assert_eq!(parsed["model"], "gpt-5.4");

            ws.send(Message::Text(
                json!({"type":"response.created","response":{"id":"resp_ws_1","status":"in_progress"}})
                    .to_string(),
            ))
            .await
            .unwrap();
            ws.send(Message::Text(
                json!({"type":"response.output_text.delta","delta":"hello "}).to_string(),
            ))
            .await
            .unwrap();
            ws.send(Message::Text(
                json!({
                    "type":"response.completed",
                    "response":{
                        "id":"resp_ws_1",
                        "status":"completed",
                        "output":[{"type":"message","content":[{"type":"output_text","text":"hello world"}]}],
                        "usage":{"input_tokens":14,"output_tokens":7}
                    }
                })
                .to_string(),
            ))
            .await
            .unwrap();
        });

        let endpoint = Url::parse(&format!("http://{addr}/backend-api/codex/responses")).unwrap();
        let body = json!({
            "model": "gpt-5.4",
            "input": [{"role":"user","content":[{"type":"input_text","text":"hi"}]}],
            "stream": true,
            "store": false
        });
        let mut rx = open_ws_sse_stream(&endpoint, "tok-ws", Some("acct-ws"), &body, None)
            .await
            .expect("WS stream should open");

        let mut raw_sse = Vec::new();
        let mut scanner = asale_client_core::executor::UsageScanner::new();
        while let Some(chunk) = rx.recv().await {
            let bytes = chunk.unwrap();
            scanner.push(&bytes);
            raw_sse.extend_from_slice(&bytes);
        }
        let usage = scanner.flush();
        assert_eq!(usage.input_tokens, 14);
        assert_eq!(usage.output_tokens, 7);

        let text = String::from_utf8(raw_sse.clone()).unwrap();
        assert!(text.contains("event: response.created\n"));
        assert!(text.contains("event: response.completed\n"));

        let buffered = crate::control::buffered_response(&raw_sse).unwrap();
        assert_eq!(buffered["id"], "resp_ws_1");
        assert_eq!(buffered["usage"]["output_tokens"], 7);

        server.await.unwrap();
    }

    #[tokio::test]
    async fn codex_ws_triggers_fallback_on_426_or_1009_or_socks5_proxy() {
        use futures_util::SinkExt;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio_tungstenite::tungstenite::{
            protocol::{frame::coding::CloseCode, CloseFrame},
            Message,
        };

        // 1. Server rejecting WS upgrade with HTTP 426 Upgrade Required -> HandshakeFailed fallback.
        let listener_426 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr_426 = listener_426.local_addr().unwrap();
        let srv_426 = tokio::spawn(async move {
            let (mut sock, _) = listener_426.accept().await.unwrap();
            let mut buf = [0u8; 2048];
            let _ = sock.read(&mut buf).await;
            let _ = sock
                .write_all(b"HTTP/1.1 426 Upgrade Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .await;
        });

        let endpoint_426 = Url::parse(&format!("http://{addr_426}/backend-api/codex/responses")).unwrap();
        let body = json!({"model": "gpt-5.4", "input": "hi", "stream": true});
        let err_426 = open_ws_sse_stream(&endpoint_426, "tok", None, &body, None)
            .await
            .unwrap_err();
        assert!(matches!(err_426, WsFallback::HandshakeFailed(_)));
        srv_426.await.unwrap();

        // 2. Server accepting WS but closing with 1009 (Message Too Big) before reply -> ClosedBeforeReply(Some(1009)).
        let listener_1009 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr_1009 = listener_1009.local_addr().unwrap();
        let srv_1009 = tokio::spawn(async move {
            let (stream, _) = listener_1009.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            let _ = ws.next().await;
            let _ = ws
                .send(Message::Close(Some(CloseFrame {
                    code: CloseCode::Size,
                    reason: "too big".into(),
                })))
                .await;
        });

        let endpoint_1009 = Url::parse(&format!("http://{addr_1009}/backend-api/codex/responses")).unwrap();
        let err_1009 = open_ws_sse_stream(&endpoint_1009, "tok", None, &body, None)
            .await
            .unwrap_err();
        assert_eq!(err_1009, WsFallback::ClosedBeforeReply(Some(1009)));
        srv_1009.await.unwrap();

        // 3. SOCKS5 proxy must NEVER bypass directly; cleanly returns UnsupportedProxy for HTTP fallback.
        let https_endpoint = Url::parse("https://chatgpt.com/backend-api/codex/responses").unwrap();
        let err_socks = open_ws_sse_stream(
            &https_endpoint,
            "tok",
            None,
            &body,
            Some("socks5h://127.0.0.1:10801"),
        )
        .await
        .unwrap_err();
        assert_eq!(err_socks, WsFallback::UnsupportedProxy);
        assert!(err_socks.should_fallback_to_http());
        assert!(err_426.should_fallback_to_http());
        assert!(err_1009.should_fallback_to_http());
        assert!(WsFallback::ServerErrorBeforeReply("bad".into()).should_fallback_to_http());
        assert!(!WsFallback::PostSendError("timeout".into()).should_fallback_to_http());
        assert!(!WsFallback::ClosedBeforeReply(None).should_fallback_to_http());
        assert!(!WsFallback::ClosedBeforeReply(Some(1006)).should_fallback_to_http());
    }

    #[tokio::test]
    async fn codex_ws_rejects_truncated_close_and_response_failed() {
        use futures_util::SinkExt;
        use tokio_tungstenite::tungstenite::Message;

        // 1. Truncated WS close after response.created (without response.completed) must yield Err.
        let listener_trunc = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr_trunc = listener_trunc.local_addr().unwrap();
        let srv_trunc = tokio::spawn(async move {
            let (stream, _) = listener_trunc.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            let _ = ws.next().await;
            ws.send(Message::Text(
                json!({"type":"response.created","response":{"id":"r_trunc","usage":null}})
                    .to_string(),
            ))
            .await
            .unwrap();
            let _ = ws.close(None).await;
        });

        let endpoint_trunc =
            Url::parse(&format!("http://{addr_trunc}/backend-api/codex/responses")).unwrap();
        let body = json!({"model": "gpt-5.4", "input": "hi", "stream": true});
        let mut rx = open_ws_sse_stream(&endpoint_trunc, "tok", None, &body, None)
            .await
            .expect("prelude created");
        let first = rx.recv().await.unwrap().unwrap();
        assert!(String::from_utf8_lossy(&first).contains("response.created"));
        let second = rx.recv().await.expect("must emit EOF error on truncated close");
        assert!(second.is_err(), "truncated WS close must surface as stream error");
        srv_trunc.await.unwrap();

        // 2. response.failed mid-stream must yield Err (never clean completion).
        let listener_fail = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr_fail = listener_fail.local_addr().unwrap();
        let srv_fail = tokio::spawn(async move {
            let (stream, _) = listener_fail.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            let _ = ws.next().await;
            ws.send(Message::Text(
                json!({"type":"response.created","response":{"id":"r_fail"}}).to_string(),
            ))
            .await
            .unwrap();
            ws.send(Message::Text(
                json!({"type":"response.failed","response":{"status":"failed","error":{"message":"server boom"}}})
                    .to_string(),
            ))
            .await
            .unwrap();
        });

        let endpoint_fail =
            Url::parse(&format!("http://{addr_fail}/backend-api/codex/responses")).unwrap();
        let mut rx_fail = open_ws_sse_stream(&endpoint_fail, "tok", None, &body, None)
            .await
            .expect("prelude created");
        assert!(rx_fail.recv().await.unwrap().is_ok());
        let err = rx_fail
            .recv()
            .await
            .expect("expected error chunk")
            .unwrap_err();
        assert!(err.to_string().contains("server boom"));
        srv_fail.await.unwrap();

        assert_eq!(percent_decode_str("user%40corp:p%3Ass%2F1"), "user@corp:p:ss/1");
    }

    #[tokio::test]
    async fn parse_codex_quota_headers_and_rate_limits_events() {
        use futures_util::SinkExt;
        use reqwest::header::HeaderMap;
        use tokio_tungstenite::tungstenite::Message;

        let now_ts = 1_796_000_000i64;
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-codex-primary-used-percent",
            HeaderValue::from_static("42.5"),
        );
        headers.insert(
            "x-codex-primary-reset-at",
            HeaderValue::from_static("1796018000"),
        );
        headers.insert(
            "x-codex-secondary-used-percent",
            HeaderValue::from_static("18"),
        );
        headers.insert(
            "x-codex-secondary-reset-after-seconds",
            HeaderValue::from_static("86400"),
        );
        let parsed_hdr = parse_codex_quota_headers(&headers, now_ts).expect("header snapshot");
        assert_eq!(parsed_hdr.primary_used_percent, Some(42.5));
        assert_eq!(parsed_hdr.primary_reset_at, Some(1_796_018_000));
        assert_eq!(parsed_hdr.secondary_used_percent, Some(18.0));
        assert_eq!(parsed_hdr.secondary_reset_at, Some(now_ts + 86_400));
        assert_eq!(parsed_hdr.observed_at, now_ts);

        // Nested `rate_limits.primary`/`secondary` JSON event shape.
        let ev_a = json!({
            "type": "codex.rate_limits",
            "rate_limits": {
                "primary": { "used_percent": 72, "resets_at": 1_796_010_000 },
                "secondary": { "used_percent": 31.5, "resets_at": 1_796_500_000 }
            }
        });
        let snap_a = parse_codex_rate_limits_json(&ev_a, now_ts).expect("event A snapshot");
        assert_eq!(snap_a.primary_used_percent, Some(72.0));
        assert_eq!(snap_a.primary_reset_at, Some(1_796_010_000));
        assert_eq!(snap_a.secondary_used_percent, Some(31.5));
        assert_eq!(snap_a.secondary_reset_at, Some(1_796_500_000));

        // Alternative `primary_window`/`secondary_window` JSON shape.
        let ev_b = json!({
            "type": "codex.rate_limits",
            "primary_window": { "used_percent": 65, "reset_at": "2026-12-02T18:00:00Z" },
            "secondary_window": { "used_percent": 88, "reset_after_seconds": 3600 }
        });
        let snap_b = parse_codex_rate_limits_json(&ev_b, now_ts).expect("event B snapshot");
        assert_eq!(snap_b.primary_used_percent, Some(65.0));
        assert!(snap_b.primary_reset_at.is_some());
        assert_eq!(snap_b.secondary_used_percent, Some(88.0));
        assert_eq!(snap_b.secondary_reset_at, Some(now_ts + 3600));

        // Live WS `codex.rate_limits` prelude frame updates ConnectionPool observer.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
            let _ = ws.next().await;
            ws.send(Message::Text(
                json!({
                    "type": "codex.rate_limits",
                    "rate_limits": {
                        "primary": { "used_percent": 74, "resets_at": now() + 3600 },
                        "secondary": { "used_percent": 22, "resets_at": now() + 86400 }
                    }
                })
                .to_string(),
            ))
            .await
            .unwrap();
            ws.send(Message::Text(
                json!({"type": "response.completed", "response": {"id": "r_q", "status": "completed"}})
                    .to_string(),
            ))
            .await
            .unwrap();
        });

        let pool = Arc::new(ConnectionPool::new());
        let endpoint = Url::parse(&format!("http://{addr}/backend-api/codex/responses")).unwrap();
        let body = json!({"model": "gpt-5.4", "input": "hi", "stream": true});
        let mut rx = open_ws_sse_stream_with_observer(
            &endpoint,
            "tok",
            None,
            &body,
            None,
            Some((Arc::clone(&pool), "codex-ws-q".to_string())),
        )
        .await
        .expect("ws stream with quota observer");
        while rx.recv().await.is_some() {}
        srv.await.unwrap();

        let observed = pool
            .codex_quota("codex-ws-q")
            .expect("WS rate_limits frame must populate pool codex_quota");
        assert_eq!(observed.primary_used_percent, Some(74.0));
        assert_eq!(observed.secondary_used_percent, Some(22.0));
    }

    #[test]
    fn codex_browser_launch_fails_closed_when_cat_relay_proxy_fails() {
        crate::testenv::with_temp_data_dir("codex-browser-launch-fail-closed", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                use axum::{routing::get, Router};

                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let srv = tokio::spawn(async move {
                    let app = Router::new().route(
                        "/market/api/egress/profile",
                        get(|| async {
                            (
                                StatusCode::SERVICE_UNAVAILABLE,
                                r#"{"error":{"code":"egress_node_unavailable","message":"node offline"}}"#,
                            )
                        }),
                    );
                    axum::serve(listener, app).await.unwrap();
                });

                let app = App::open_for_mode(true).await.unwrap();
                let flow_id = "codex-fail-closed-flow".to_owned();
                {
                    let mut slot = app.codex_device.lock().await;
                    let started = Instant::now();
                    *slot = Some(Pending {
                        id: flow_id.clone(),
                        outcome: None,
                        started,
                        next_poll: started + Duration::from_secs(5),
                        interval: Duration::from_secs(5),
                        browser: None,
                        device: String::new(),
                        code: String::new(),
                        label: "Codex CAT Offline".into(),
                        target: None,
                        network_policy: AccountNetworkPolicy {
                            mode: EgressMode::CatRelay {
                                gateway_url: format!("http://{addr}"),
                                region: Some("kr".into()),
                                account_slot: None,
                                auth_key_ref: None,
                            },
                            strict_egress_lock: true,
                            ip_probe_url: None,
                        },
                        cat_relay_key: Some("sk-cat-offline".into()),
                        transient_poll_errors: 0,
                    });
                }

                let launch_resp =
                    browser_launch(State(app.clone()), Path(flow_id.clone())).await;
                assert_eq!(
                    launch_resp.status(),
                    StatusCode::BAD_REQUEST,
                    "browser_launch must fail closed (400) instead of falling back to empty proxy"
                );
                let body = axum::body::to_bytes(launch_resp.into_body(), 4096)
                    .await
                    .unwrap();
                let json_body: Value = serde_json::from_slice(&body).unwrap();
                let err_msg = json_body["error"]["message"]
                    .as_str()
                    .or_else(|| json_body["error"].as_str())
                    .unwrap_or("");
                assert!(
                    err_msg.contains("出口代理配置无效")
                        && err_msg.contains("egress_node_unavailable"),
                    "unexpected error payload: {json_body}"
                );

                let _ = cancel(State(app), Path(flow_id)).await;
                srv.abort();
            });
        });
    }
}
