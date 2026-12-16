use super::{
    apply_claude_oauth_headers, Credential, FALLBACK_CLAUDE_MODELS, MAX_MODELS_BYTES,
    MAX_MODELS_PAGES, MAX_TOKEN_RESPONSE_BYTES, REFRESH_MARGIN_SECS,
};
use crate::{
    connections::{find_by_id, persist, saved, Connection},
    state::{now, App, ClaudeOAuthEndpoints},
};
use anyhow::{anyhow, bail, ensure, Context, Result};
use axum::http::{header, StatusCode};
use futures_util::StreamExt;
use reqwest::Url;
use serde_json::{json, Value};
use std::{collections::HashSet, time::Duration};
use uuid::Uuid;

/// Sanitize upstream Anthropic error responses without ever reflecting OAuth secrets or auth codes.
pub(super) fn sanitize_upstream_message(body: &[u8], secrets_to_scrub: &[&str]) -> String {
    let parsed: Option<String> = serde_json::from_slice::<Value>(body).ok().and_then(|v| {
        v["error"]["message"]
            .as_str()
            .or_else(|| v["error_description"].as_str())
            .or_else(|| v["message"].as_str())
            .or_else(|| v["error"].as_str())
            .map(str::to_owned)
    });
    let mut msg = parsed.unwrap_or_default();
    for secret in secrets_to_scrub {
        if !secret.is_empty() && msg.contains(secret) {
            msg = msg.replace(secret, "[REDACTED]");
        }
    }
    msg.chars()
        .filter(|c| !c.is_control())
        .take(200)
        .collect::<String>()
        .trim()
        .to_owned()
}

pub(crate) fn is_auth_refresh_error(err: &anyhow::Error) -> bool {
    let msg = format!("{err:#}").to_ascii_lowercase();
    msg.contains("http 400")
        || msg.contains("http 401")
        || msg.contains("http 403")
        || msg.contains("invalid_grant")
        || msg.contains("refresh_token_reused")
        || msg.contains("invalid_token")
        || msg.contains("缺少刷新令牌")
        || msg.contains("重新授权")
}

pub(super) async fn read_bounded_bytes(
    resp: reqwest::Response,
    max_bytes: usize,
) -> Result<Vec<u8>> {
    let mut stream = resp.bytes_stream();
    let mut data = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.context("读取 Anthropic 响应失败")?;
        ensure!(data.len() + chunk.len() <= max_bytes, "Anthropic 响应过大");
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

fn fallback_models() -> Vec<String> {
    FALLBACK_CLAUDE_MODELS
        .iter()
        .map(|s| (*s).to_owned())
        .collect()
}

/// Discover available Claude models from `<api_base>/models?limit=100` using OAuth Bearer auth.
/// Falls back to curated `FALLBACK_CLAUDE_MODELS` ONLY if `/v1/models` returns empty or
/// HTTP 404/405/501 (unsupported). Auth errors (401/403) always fail loudly.
pub(crate) async fn discover_models_with_client(
    http: &reqwest::Client,
    api_base: &str,
    access_token: &str,
    session_id: &str,
) -> Result<Vec<String>> {
    let mut base = Url::parse(api_base.trim()).context("无效的 Anthropic API 地址")?;
    if !base.path().ends_with('/') {
        let next_path = format!("{}/", base.path());
        base.set_path(&next_path);
    }
    let models_base = base
        .join("models")
        .context("无效的 Anthropic models 地址")?;

    let mut discovered: Vec<String> = Vec::new();
    let mut after_id: Option<String> = None;
    let mut seen_cursors: HashSet<String> = HashSet::new();

    for _ in 0..MAX_MODELS_PAGES {
        let mut endpoint = models_base.clone();
        {
            let mut pairs = endpoint.query_pairs_mut();
            pairs.append_pair("limit", "100");
            if let Some(cursor) = &after_id {
                pairs.append_pair("after_id", cursor);
            }
        }
        let req = apply_claude_oauth_headers(
            http.get(endpoint),
            access_token,
            session_id,
            None,
            false,
            false,
        )
        .timeout(Duration::from_secs(20));

        let resp = req
            .send()
            .await
            .context("无法连接 Anthropic 接口校验模型列表，请检查网络出口")?;
        let status = resp.status();
        if status.is_redirection() {
            bail!("Anthropic 模型接口返回异常重定向，已拒绝连接");
        }
        let body = read_bounded_bytes(resp, MAX_MODELS_BYTES).await?;
        if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
            let detail = sanitize_upstream_message(&body, &[access_token]);
            if detail.is_empty() {
                bail!(
                    "Anthropic 拒绝了 OAuth 访问令牌（HTTP {}），请重新授权",
                    status.as_u16()
                );
            }
            bail!(
                "Anthropic 拒绝了 OAuth 访问令牌（HTTP {}）：{detail}",
                status.as_u16()
            );
        }
        if matches!(
            status,
            StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED | StatusCode::NOT_IMPLEMENTED
        ) {
            return Ok(fallback_models());
        }
        ensure!(
            status.is_success(),
            "读取 Anthropic 模型列表失败（HTTP {}）",
            status.as_u16()
        );
        let page: Value =
            serde_json::from_slice(&body).context("Anthropic 返回的模型列表格式无效")?;
        if let Some(rows) = page["data"].as_array() {
            for row in rows {
                if let Some(id) = row["id"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && s.len() <= 256)
                {
                    discovered.push(id.to_owned());
                }
            }
        }
        let has_more = page["has_more"].as_bool().unwrap_or(false);
        let next_cursor = page["last_id"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        if !has_more {
            break;
        }
        let Some(cursor) = next_cursor else {
            break;
        };
        if !seen_cursors.insert(cursor.clone()) {
            break;
        }
        after_id = Some(cursor);
    }

    discovered.sort_unstable();
    discovered.dedup();
    if discovered.is_empty() {
        return Ok(fallback_models());
    }
    Ok(discovered)
}

pub(crate) async fn discover_models(
    app: &App,
    conn: &Connection,
    cat_token: Option<&str>,
) -> Result<Vec<String>> {
    let endpoints = app.claude_oauth_endpoints().await;
    let fresh = if conn.claude_oauth.is_some() {
        ensure_fresh(app, &conn.id, None, &endpoints).await?
    } else {
        conn.clone()
    };
    let cfg = app.config.read().await.clone();
    let http = app
        .client_for_policy_with_token(&fresh.network_policy, &cfg, false, cat_token)
        .await
        .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
    let session_id = fresh
        .claude_oauth
        .as_ref()
        .map(Credential::effective_session_id)
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let api_base = if fresh.base.trim().is_empty() {
        endpoints.api_base.as_str()
    } else {
        fresh.base.as_str()
    };
    discover_models_with_client(&http, api_base, &fresh.key, &session_id).await
}

/// Lazily refresh a Claude Subscription OAuth access token ONLY when:
/// - `force_rejected_access_token` is `None` AND `expires_at <= now + REFRESH_MARGIN_SECS` (5 min); OR
/// - `force_rejected_access_token` is `Some(rejected)` AND the currently stored access token still
///   equals `rejected` (deduplicating concurrent 401 forced refreshes so N waiters trigger ONLY 1
///   upstream refresh!).
///
/// Serialized by per-connection `App::refresh_lock` with double-checked keychain re-read and
/// compare-and-swap protection against concurrent re-auth, ALWAYS routed through
/// `app.client_for_policy` (fail-closed, never leaking direct IP).
pub(crate) async fn ensure_fresh(
    app: &App,
    conn_id: &str,
    force_rejected_access_token: Option<&str>,
    endpoints: &ClaudeOAuthEndpoints,
) -> Result<Connection> {
    if force_rejected_access_token.is_none() {
        let current = find_by_id(conn_id)?;
        if let Some(cred) = &current.claude_oauth {
            if cred.expires_at > now().saturating_add(REFRESH_MARGIN_SECS)
                && !current.key.is_empty()
            {
                return Ok(current);
            }
        }
    }

    let lock = app.refresh_lock(conn_id);
    let _refresh_guard = lock.lock().await;

    // Double-checked re-read from encrypted keychain under per-connection single-flight lock.
    let current = find_by_id(conn_id)?;
    let cred = current
        .claude_oauth
        .as_ref()
        .context("不是有效的 Claude OAuth 账号")?;
    if let Some(rejected) = force_rejected_access_token {
        if !current.key.is_empty() && current.key != rejected {
            return Ok(current);
        }
    } else if cred.expires_at > now().saturating_add(REFRESH_MARGIN_SECS) && !current.key.is_empty()
    {
        return Ok(current);
    }
    ensure!(
        !cred.refresh_token.trim().is_empty(),
        "缺少刷新令牌，请重新授权 Claude 账号"
    );

    let expected_access_token = current.key.clone();
    let expected_refresh_token = cred.refresh_token.clone();

    let cfg = app.config.read().await.clone();
    let http = app
        .client_for_policy(&current.network_policy, &cfg, false)
        .await
        .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;

    let refresh_payload = json!({
        "grant_type": "refresh_token",
        "refresh_token": cred.refresh_token,
        "client_id": crate::oauth::claude_client_id(),
    });

    let resp = http
        .post(&endpoints.token_url)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json")
        .timeout(Duration::from_secs(30))
        .json(&refresh_payload)
        .send()
        .await
        .context("刷新 Claude OAuth 令牌失败，请检查该账号的网络出口")?;
    let status = resp.status();
    if status.is_redirection() {
        bail!("Anthropic 令牌刷新返回异常重定向，已拒绝连接");
    }
    let body_bytes = read_bounded_bytes(resp, MAX_TOKEN_RESPONSE_BYTES)
        .await
        .context("无法读取 Claude OAuth 令牌刷新响应")?;

    if !status.is_success() {
        let lower = String::from_utf8_lossy(&body_bytes).to_ascii_lowercase();
        if matches!(
            status,
            StatusCode::BAD_REQUEST | StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
        ) && (status == StatusCode::UNAUTHORIZED
            || lower.contains("invalid_grant")
            || lower.contains("refresh_token_reused")
            || lower.contains("invalid_token"))
        {
            bail!(
                "Claude OAuth 授权已失效（HTTP {}），请重新授权",
                status.as_u16()
            );
        }
        let detail = sanitize_upstream_message(&body_bytes, &[&cred.refresh_token, &current.key]);
        if detail.is_empty() {
            bail!("刷新 Claude OAuth 令牌失败（HTTP {}）", status.as_u16());
        }
        bail!(
            "刷新 Claude OAuth 令牌失败（HTTP {}）：{detail}",
            status.as_u16()
        );
    }

    let tokens: Value = serde_json::from_slice(&body_bytes)
        .context("Anthropic OAuth 刷新返回非 JSON 响应")?;
    let (new_access, new_cred) = Credential::from_tokens(&tokens, Some(cred))?;

    let _setup_guard = app.connection_setup.lock().await;
    let mut entries = saved()?;
    let entry = entries
        .iter_mut()
        .find(|c| c.id == conn_id)
        .context("来源已移除")?;
    let stored_matches = entry.key == expected_access_token
        && entry
            .claude_oauth
            .as_ref()
            .is_some_and(|stored| stored.refresh_token == expected_refresh_token);
    if !stored_matches {
        // Re-auth replaced the stored credential mid-flight: discard stale refresh result
        // and return the newly stored credential cleanly.
        let latest = entry.clone();
        drop(_setup_guard);
        return Ok(latest);
    }
    entry.key = new_access;
    entry.claude_oauth = Some(new_cred);
    let updated = entry.clone();
    persist(&entries)?;
    drop(_setup_guard);

    app.connection_pool.clear_auth_failure(conn_id);
    Ok(updated)
}
