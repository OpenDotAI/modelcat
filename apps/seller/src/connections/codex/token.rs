use std::{sync::Arc, time::Duration};

use anyhow::{anyhow, ensure, Context, Result};
use axum::{
    extract::{Path, State},
    http::{HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    config::Config,
    connections::{failure, find_by_id, persist, saved, Connection},
    state::{now, App},
};

use super::{AUTH, BASE};

#[derive(Clone, Serialize, Deserialize)]
pub(in crate::connections) struct Credential {
    refresh: String,
    expires: i64,
    account: String,
}

impl Credential {
    pub(in crate::connections) fn expires_at(&self) -> i64 {
        self.expires
    }

    pub(in crate::connections) fn account_id(&self) -> &str {
        &self.account
    }

    pub(in crate::connections) fn from_tokens(
        tokens: &Value,
        previous: Option<&Self>,
    ) -> Result<(String, Self)> {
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

pub(super) fn field<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    value[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .context("OpenAI 授权响应缺少必要字段")
}

pub(super) async fn json_reply(request: reqwest::RequestBuilder) -> Result<Value> {
    let response = request
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .context("无法连接 OpenAI，请检查该账号的网络出口")?;
    ensure!(
        response.status().is_success(),
        "OpenAI 返回 HTTP {}，请检查账号授权或网络",
        response.status().as_u16()
    );
    Ok(response.json().await.context("无法读取 OpenAI 响应")?)
}

pub(super) fn reply(result: Result<Value>) -> Response {
    match result {
        Ok(v) => Json(v).into_response(),
        Err(e) => failure(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

pub(in crate::connections) async fn discover(
    app: &App,
    c: &Connection,
    config: &Config,
) -> Result<Vec<String>> {
    let http = app
        .client_for_policy(&c.network_policy, config, false)
        .await
        .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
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

pub(super) async fn refresh_if_needed_at(
    app: &App,
    id: &str,
    force: bool,
    auth_base: &str,
) -> Result<Connection> {
    if !force {
        let current = find_by_id(id)?;
        let old = current.oauth.as_ref().context("请选择 OAuth 账号")?;
        if old.expires > now() + 120 && !current.key.is_empty() {
            return Ok(current);
        }
    }

    let lock = app.refresh_lock(id);
    let _refresh_guard = lock.lock().await;

    // Double-checked re-read from keychain under per-account lock.
    let current = find_by_id(id)?;
    let old = current.oauth.as_ref().context("请选择 OAuth 账号")?;
    if !force && old.expires > now() + 120 && !current.key.is_empty() {
        return Ok(current);
    }

    let config = app.config.read().await.clone();
    let http = app
        .client_for_policy(&current.network_policy, &config, false)
        .await
        .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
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
        .context("来源已移除")?;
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
