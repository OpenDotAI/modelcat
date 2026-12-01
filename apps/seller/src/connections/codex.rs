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
            EgressMode::DedicatedProxy { proxy_url } => proxy_url.clone(),
            EgressMode::CatRelay { .. } => String::new(),
        },
        Err(_) => String::new(),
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
        network_policy: final_policy,
        enabled: true,
        models: vec![],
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

pub(super) fn authorize(
    c: &Connection,
    request: reqwest::RequestBuilder,
) -> reqwest::RequestBuilder {
    let mut request = request.bearer_auth(&c.key);
    if let Some(credentials) = &c.oauth {
        if !credentials.account.is_empty() {
            request = request.header("ChatGPT-Account-Id", &credentials.account);
        }
    }
    request
}

pub(super) async fn refresh_if_needed(app: &App, id: &str, force: bool) -> Result<Connection> {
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
                    antigravity: None, network_policy: Default::default(), enabled: true,
                    models: vec![],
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
                        network_policy: AccountNetworkPolicy {
                            mode: EgressMode::DedicatedProxy {
                                proxy_url: format!("http://{proxy_addr}"),
                            },
                            strict_egress_lock: true,
                            ip_probe_url: None,
                        },
                        enabled: true,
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
}
