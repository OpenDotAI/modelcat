use super::antigravity;
use super::claude;
use super::codex;
use super::gemini;
use super::proxy::is_codex_auth_refresh_error;
use super::types::{Connection, Protocol};
use crate::state::App;
use anyhow::anyhow;
use axum::{
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use reqwest::{Client, Url};
use serde_json::json;
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use uuid::Uuid;

pub(super) struct ProbeReportCtx {
    pub(super) conn_id: String,
    pub(super) conn_label: String,
    pub(super) conn_protocol_str: &'static str,
    pub(super) egress_mode: &'static str,
    pub(super) strict_egress_lock: bool,
    pub(super) egress_proxy: Option<String>,
    pub(super) egress_ip: Option<String>,
    pub(super) proxy_latency_ms: Option<u64>,
    pub(super) started: Instant,
}

pub(super) struct ProbeOutcome {
    pub(super) proxy_ok: Option<bool>,
    pub(super) token_expires_at: Option<i64>,
    pub(super) project: Option<String>,
    pub(super) model_tested: Option<String>,
    pub(super) http_status: Option<u16>,
    pub(super) ttft_ms: Option<u64>,
    pub(super) ok: bool,
    pub(super) error_msg: Option<String>,
    pub(super) cooldown_until: Option<i64>,
    pub(super) retry_after_secs: Option<i64>,
}

pub(super) async fn run_protocol_probe(
    app: &Arc<App>,
    mut conn: Connection,
    http: Client,
    skip_inference: bool,
    ctx: ProbeReportCtx,
    outcome: ProbeOutcome,
) -> Response {
    let ProbeReportCtx {
        conn_id,
        conn_label,
        conn_protocol_str,
        egress_mode,
        strict_egress_lock,
        egress_proxy,
        egress_ip,
        proxy_latency_ms,
        started,
    } = ctx;
    let build_report = |ok: bool,
                        status: &str,
                        egress_proxy: Option<String>,
                        proxy_ok: Option<bool>,
                        egress_ip: Option<String>,
                        proxy_latency_ms: Option<u64>,
                        token_valid: Option<bool>,
                        token_expires_at: Option<i64>,
                        project: Option<String>,
                        model_tested: Option<String>,
                        http_status: Option<u16>,
                        ttft_ms: Option<u64>,
                        cooldown_until: Option<i64>,
                        retry_after_secs: Option<i64>,
                        error: Option<String>| {
        Json(json!({
            "connection_id": &conn_id,
            "label": &conn_label,
            "protocol": conn_protocol_str,
            "ok": ok,
            "status": status,
            "egress_mode": egress_mode,
            "egress_proxy": egress_proxy,
            "strict_egress_lock": strict_egress_lock,
            "proxy_ok": proxy_ok,
            "egress_ip": egress_ip,
            "proxy_latency_ms": proxy_latency_ms,
            "token_valid": token_valid,
            "token_expires_at": token_expires_at,
            "project": project,
            "model_tested": model_tested,
            "http_status": http_status,
            "ttft_ms": ttft_ms,
            "total_ms": started.elapsed().as_millis() as u64,
            "cooldown_until": cooldown_until,
            "retry_after_secs": retry_after_secs,
            "error": error,
        }))
        .into_response()
    };

    let mut proxy_ok = outcome.proxy_ok;
    let mut token_valid: Option<bool>;
    let mut token_expires_at = outcome.token_expires_at;
    let mut project = outcome.project;
    let mut model_tested = outcome.model_tested;
    let mut http_status = outcome.http_status;
    let mut ttft_ms = outcome.ttft_ms;
    let mut ok = outcome.ok;
    let status: &str;
    let mut error_msg = outcome.error_msg;
    let mut cooldown_until = outcome.cooldown_until;
    let mut retry_after_secs = outcome.retry_after_secs;

    match conn.protocol {
        Protocol::Antigravity => {
            let endpoints = app.antigravity_endpoints().await;
            match antigravity::ensure_fresh(&app, &conn.id, false, &endpoints).await {
                Ok(fresh) => {
                    conn = fresh;
                    token_valid = Some(true);
                    token_expires_at = conn.antigravity.as_ref().map(|c| c.expires_at);
                }
                Err(err) => {
                    let msg = format!("{err:#}");
                    let is_auth = msg.contains("被拒绝")
                        || msg.contains("HTTP 400")
                        || msg.contains("HTTP 401")
                        || msg.contains("HTTP 403")
                        || msg.contains("invalid_grant")
                        || msg.contains("缺少刷新令牌");
                    token_valid = Some(false);
                    if !is_auth {
                        proxy_ok = Some(false);
                    }
                    return build_report(
                        false,
                        if is_auth { "auth_expired" } else { "proxy_unreachable" },
                        egress_proxy,
                        proxy_ok,
                        egress_ip,
                        proxy_latency_ms,
                        token_valid,
                        token_expires_at,
                        project,
                        model_tested,
                        None,
                        None,
                        cooldown_until,
                        retry_after_secs,
                        Some(msg),
                    );
                }
            }

            let resolved_proj = match antigravity::ensure_project(&app, &conn.id, &endpoints).await {
                Ok((updated, proj)) => {
                    conn = updated;
                    project = Some(proj.clone());
                    proj
                }
                Err(err) => {
                    let msg = format!("{err:#}");
                    let st = if let Some(api_err) = err.downcast_ref::<asale_client_core::antigravity::ApiError>() {
                        http_status = Some(api_err.status);
                        match api_err.status {
                            401 | 403 => {
                                token_valid = Some(false);
                                "auth_expired"
                            }
                            429 => "rate_limited",
                            _ => "upstream_error",
                        }
                    } else {
                        proxy_ok = Some(false);
                        "proxy_unreachable"
                    };
                    return build_report(
                        false,
                        st,
                        egress_proxy,
                        proxy_ok,
                        egress_ip,
                        proxy_latency_ms,
                        token_valid,
                        token_expires_at,
                        project,
                        model_tested,
                        http_status,
                        None,
                        cooldown_until,
                        retry_after_secs,
                        Some(msg),
                    );
                }
            };

            if skip_inference {
                ok = true;
                status = "healthy";
                proxy_ok = proxy_ok.or(Some(true));
            } else {
                let model = model_tested
                    .clone()
                    .unwrap_or_else(|| "gemini-2.5-flash".to_owned());
                model_tested = Some(model.clone());
                let raw_req = serde_json::to_vec(&json!({
                    "contents": [{"role": "user", "parts": [{"text": "Reply with OK."}]}],
                    "generationConfig": {"maxOutputTokens": 8}
                }))
                .unwrap_or_default();
                let wrapped = match asale_client_core::antigravity::request(
                    &raw_req,
                    &model,
                    &resolved_proj,
                    &Uuid::new_v4().simple().to_string(),
                ) {
                    Ok(bytes) => bytes,
                    Err(err) => {
                        return build_report(
                            false,
                            "upstream_error",
                            egress_proxy,
                            proxy_ok,
                            egress_ip,
                            proxy_latency_ms,
                            token_valid,
                            token_expires_at,
                            project,
                            model_tested,
                            None,
                            None,
                            cooldown_until,
                            retry_after_secs,
                            Some(err.to_string()),
                        );
                    }
                };
                let url = asale_client_core::antigravity::url_at(&endpoints.inference_base, false);
                let req_start = Instant::now();
                match http
                    .post(&url)
                    .bearer_auth(&conn.key)
                    .header("user-agent", asale_client_core::antigravity::user_agent())
                    .header(header::CONTENT_TYPE, "application/json")
                    .timeout(Duration::from_secs(30))
                    .body(wrapped)
                    .send()
                    .await
                {
                    Ok(resp) => {
                        ttft_ms = Some(req_start.elapsed().as_millis() as u64);
                        proxy_ok = Some(true);
                        let code = resp.status();
                        http_status = Some(code.as_u16());
                        let headers = resp.headers().clone();
                        let body_bytes = resp.bytes().await.unwrap_or_default();
                        if code.is_success() {
                            ok = true;
                            status = "healthy";
                        } else if matches!(code, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
                            token_valid = Some(false);
                            status = "auth_expired";
                            error_msg = Some(format!("Antigravity 返回 HTTP {}", code.as_u16()));
                        } else if code == StatusCode::TOO_MANY_REQUESTS {
                            status = "rate_limited";
                            let now_after = crate::state::now();
                            let reset_at = crate::connection_pool::parse_retry_after(
                                &headers,
                                &body_bytes,
                                now_after,
                            );
                            if let Some(ts) = reset_at {
                                cooldown_until = Some(ts);
                                retry_after_secs = Some((ts - now_after).max(1));
                            }
                            error_msg = Some("请求受限（HTTP 429）".into());
                        } else {
                            status = "upstream_error";
                            error_msg = Some(format!("Antigravity 返回 HTTP {}", code.as_u16()));
                        }
                    }
                    Err(err) => {
                        proxy_ok = Some(false);
                        status = "proxy_unreachable";
                        error_msg = Some(format!("请求失败（无法连接代理或模型服务）：{err}"));
                    }
                }
            }
        }
        Protocol::GeminiApiKey => {
            token_valid = Some(!conn.key.is_empty());
            if skip_inference {
                ok = true;
                status = "healthy";
                proxy_ok = proxy_ok.or(Some(true));
            } else {
                let model = model_tested
                    .clone()
                    .unwrap_or_else(|| "gemini-2.5-flash".to_owned());
                model_tested = Some(model.clone());
                let url = match gemini::endpoint_url(&conn.base, &model, "generateContent", false) {
                    Ok(u) => u,
                    Err(err) => {
                        return build_report(
                            false,
                            "upstream_error",
                            egress_proxy,
                            proxy_ok,
                            egress_ip,
                            proxy_latency_ms,
                            token_valid,
                            token_expires_at,
                            project,
                            model_tested,
                            None,
                            None,
                            cooldown_until,
                            retry_after_secs,
                            Some(err.to_string()),
                        );
                    }
                };
                let body = json!({
                    "contents": [{"role": "user", "parts": [{"text": "Reply with OK."}]}],
                    "generationConfig": {"maxOutputTokens": 8}
                });
                let req_start = Instant::now();
                match http
                    .post(url)
                    .header("x-goog-api-key", &conn.key)
                    .header(header::CONTENT_TYPE, "application/json")
                    .timeout(Duration::from_secs(30))
                    .json(&body)
                    .send()
                    .await
                {
                    Ok(resp) => {
                        ttft_ms = Some(req_start.elapsed().as_millis() as u64);
                        proxy_ok = Some(true);
                        let code = resp.status();
                        http_status = Some(code.as_u16());
                        let headers = resp.headers().clone();
                        let body_bytes = resp.bytes().await.unwrap_or_default();
                        if code.is_success() {
                            ok = true;
                            status = "healthy";
                        } else if matches!(code, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
                            let parsed = gemini::format_gemini_probe_error(code, &body_bytes, &conn.key);
                            token_valid = Some(false);
                            status = "auth_expired";
                            error_msg = Some(parsed.message);
                        } else if code == StatusCode::TOO_MANY_REQUESTS {
                            status = "rate_limited";
                            let now_after = crate::state::now();
                            if let Some(ts) = crate::connection_pool::parse_retry_after(
                                &headers,
                                &body_bytes,
                                now_after,
                            ) {
                                cooldown_until = Some(ts);
                                retry_after_secs = Some((ts - now_after).max(1));
                            }
                            error_msg = Some("Gemini API 限流（HTTP 429）".into());
                        } else {
                            let parsed = gemini::format_gemini_probe_error(code, &body_bytes, &conn.key);
                            if parsed.is_invalid_key {
                                token_valid = Some(false);
                                status = "auth_expired";
                            } else {
                                status = "upstream_error";
                            }
                            error_msg = Some(parsed.message);
                        }
                    }
                    Err(err) => {
                        proxy_ok = Some(false);
                        status = "proxy_unreachable";
                        error_msg = Some(format!("请求失败（无法连接代理或模型服务）：{err}"));
                    }
                }
            }
        }
        Protocol::Messages if conn.is_claude_oauth() => {
            token_valid = Some(if conn.claude_oauth.is_some() {
                true
            } else {
                !conn.key.is_empty()
            });

            if skip_inference {
                ok = true;
                status = "healthy";
            } else {
                let model = model_tested
                    .clone()
                    .unwrap_or_else(|| "claude-sonnet-4-6".to_owned());
                model_tested = Some(model.clone());
                let endpoint = match Url::parse(&conn.base).and_then(|base| base.join("messages")) {
                    Ok(u) => u,
                    Err(err) => {
                        return build_report(
                            false,
                            "upstream_error",
                            egress_proxy,
                            proxy_ok,
                            egress_ip,
                            proxy_latency_ms,
                            token_valid,
                            token_expires_at,
                            project,
                            model_tested,
                            None,
                            None,
                            cooldown_until,
                            retry_after_secs,
                            Some(err.to_string()),
                        );
                    }
                };
                let mut body = json!({
                    "model": model,
                    "max_tokens": 16,
                    "stream": false,
                    "messages": [{"role": "user", "content": "Reply with OK."}]
                });
                let sid = conn
                    .claude_oauth
                    .as_ref()
                    .map(claude::Credential::effective_session_id)
                    .unwrap_or_default();
                claude::ensure_claude_code_system(&mut body, &sid, false);
                let send_claude_test = |http_client: &Client, ep: &Url, c: &Connection| {
                    let s = c
                        .claude_oauth
                        .as_ref()
                        .map(claude::Credential::effective_session_id)
                        .unwrap_or_default();
                    claude::apply_claude_oauth_headers(
                        http_client.post(ep.clone()),
                        &c.key,
                        &s,
                        None,
                        false,
                        false,
                    )
                    .header(header::CONTENT_TYPE, "application/json")
                    .timeout(Duration::from_secs(30))
                    .json(&body)
                    .send()
                };
                let req_start = Instant::now();
                let first_resp = send_claude_test(&http, &endpoint, &conn).await;
                let final_resp = match first_resp {
                    Ok(resp)
                        if resp.status() == StatusCode::UNAUTHORIZED
                            && conn.claude_oauth.is_some() =>
                    {
                        let failed_token = conn.key.clone();
                        let old_policy = conn.network_policy.clone();
                        let old_base = conn.base.clone();
                        let endpoints = app.claude_oauth_endpoints().await;
                        match claude::ensure_fresh(
                            &app,
                            &conn.id,
                            Some(&failed_token),
                            &endpoints,
                        )
                        .await
                        {
                            Ok(refreshed) => {
                                token_expires_at =
                                    refreshed.claude_oauth.as_ref().map(|c| c.expires_at);
                                let (retry_http, retry_ep) = if refreshed.network_policy
                                    != old_policy
                                    || refreshed.base != old_base
                                {
                                    let retry_cfg = app.config.read().await.clone();
                                    let rebuilt = async {
                                        let new_ep =
                                            Url::parse(&refreshed.base)?.join("messages")?;
                                        let new_proxy = app
                                            .resolve_effective_proxy_url(
                                                &refreshed.network_policy,
                                                &retry_cfg,
                                            )
                                            .await
                                            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
                                        let new_http = app
                                            .proxy_clients
                                            .client_for_resolved(new_proxy, false, true)
                                            .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
                                        Ok::<_, anyhow::Error>((new_http, new_ep))
                                    }
                                    .await;
                                    match rebuilt {
                                        Ok(pair) => pair,
                                        Err(err) => {
                                            return build_report(
                                                false,
                                                "proxy_unreachable",
                                                egress_proxy,
                                                Some(false),
                                                egress_ip,
                                                proxy_latency_ms,
                                                token_valid,
                                                token_expires_at,
                                                project,
                                                model_tested,
                                                None,
                                                None,
                                                cooldown_until,
                                                retry_after_secs,
                                                Some(format!("{err:#}")),
                                            );
                                        }
                                    }
                                } else {
                                    (http.clone(), endpoint.clone())
                                };
                                conn = refreshed;
                                send_claude_test(&retry_http, &retry_ep, &conn).await
                            }
                            Err(err) => {
                                let is_auth = claude::is_auth_refresh_error(&err);
                                token_valid = Some(false);
                                if !is_auth {
                                    proxy_ok = Some(false);
                                }
                                return build_report(
                                    false,
                                    if is_auth {
                                        "auth_expired"
                                    } else {
                                        "proxy_unreachable"
                                    },
                                    egress_proxy,
                                    proxy_ok,
                                    egress_ip,
                                    proxy_latency_ms,
                                    token_valid,
                                    token_expires_at,
                                    project,
                                    model_tested,
                                    Some(StatusCode::UNAUTHORIZED.as_u16()),
                                    Some(req_start.elapsed().as_millis() as u64),
                                    cooldown_until,
                                    retry_after_secs,
                                    Some(format!("Claude 令牌刷新失败：{err:#}")),
                                );
                            }
                        }
                    }
                    other => other,
                };
                match final_resp {
                    Ok(resp) => {
                        ttft_ms = Some(req_start.elapsed().as_millis() as u64);
                        proxy_ok = Some(true);
                        let code = resp.status();
                        http_status = Some(code.as_u16());
                        let headers = resp.headers().clone();
                        if claude::observe_claude_quota_headers(
                            &app.connection_pool,
                            &conn.id,
                            &headers,
                            crate::state::now(),
                        ) {
                            let _ = app.connection_pool.persist_state(&app.store).await;
                        }
                        if code.is_success() {
                            ok = true;
                            status = "healthy";
                        } else if matches!(code, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
                            token_valid = Some(false);
                            status = "auth_expired";
                            error_msg = Some(format!("Claude OAuth 认证失败（HTTP {}）", code.as_u16()));
                        } else if code == StatusCode::TOO_MANY_REQUESTS {
                            status = "rate_limited";
                            let body_bytes = resp.bytes().await.unwrap_or_default();
                            let now_after = crate::state::now();
                            if let Some(ts) = crate::connection_pool::parse_retry_after(
                                &headers,
                                &body_bytes,
                                now_after,
                            ) {
                                cooldown_until = Some(ts);
                                retry_after_secs = Some((ts - now_after).max(1));
                            }
                            error_msg = Some("Claude 请求受限（HTTP 429）".into());
                        } else {
                            status = "upstream_error";
                            error_msg = Some(format!("Claude 返回 HTTP {}", code.as_u16()));
                        }
                    }
                    Err(err) => {
                        proxy_ok = Some(false);
                        status = "proxy_unreachable";
                        error_msg = Some(format!("请求失败（无法连接代理或模型服务）：{err}"));
                    }
                }
            }
        }
        Protocol::Responses if conn.is_codex_oauth() => {
            match codex::refresh_if_needed(&app, &conn.id, false).await {
                Ok(fresh) => {
                    conn = fresh;
                    token_valid = Some(true);
                    token_expires_at = conn.oauth.as_ref().map(|c| c.expires_at());
                }
                Err(err) => {
                    let msg = format!("{err:#}");
                    let is_auth = is_codex_auth_refresh_error(&err);
                    token_valid = Some(false);
                    if !is_auth {
                        proxy_ok = Some(false);
                    }
                    return build_report(
                        false,
                        if is_auth {
                            "auth_expired"
                        } else {
                            "proxy_unreachable"
                        },
                        egress_proxy,
                        proxy_ok,
                        egress_ip,
                        proxy_latency_ms,
                        token_valid,
                        token_expires_at,
                        project,
                        model_tested,
                        None,
                        None,
                        cooldown_until,
                        retry_after_secs,
                        Some(msg),
                    );
                }
            }

            if skip_inference {
                ok = true;
                status = "healthy";
                proxy_ok = proxy_ok.or(Some(true));
            } else {
                let model = model_tested
                    .clone()
                    .unwrap_or_else(|| "gpt-5.4".to_owned());
                model_tested = Some(model.clone());
                let endpoint = match Url::parse(&conn.base).and_then(|base| base.join("responses")) {
                    Ok(u) => u,
                    Err(err) => {
                        return build_report(
                            false,
                            "upstream_error",
                            egress_proxy,
                            proxy_ok,
                            egress_ip,
                            proxy_latency_ms,
                            token_valid,
                            token_expires_at,
                            project,
                            model_tested,
                            None,
                            None,
                            cooldown_until,
                            retry_after_secs,
                            Some(err.to_string()),
                        );
                    }
                };
                let mut body = json!({
                    "model": model,
                    "input": "Reply with OK.",
                    "instructions": "You are a helpful assistant.",
                    "stream": true,
                    "store": false,
                    "max_output_tokens": 16
                });
                crate::control::prepare_codex_body(&mut body);
                let req_start = Instant::now();
                match codex::authorize(&conn, http.post(endpoint))
                    .header(header::CONTENT_TYPE, "application/json")
                    .timeout(Duration::from_secs(30))
                    .json(&body)
                    .send()
                    .await
                {
                    Ok(resp) => {
                        ttft_ms = Some(req_start.elapsed().as_millis() as u64);
                        proxy_ok = Some(true);
                        let code = resp.status();
                        http_status = Some(code.as_u16());
                        let headers = resp.headers().clone();
                        if codex::observe_codex_quota_headers(
                            &app.connection_pool,
                            &conn.id,
                            &headers,
                            crate::state::now(),
                        ) {
                            let _ = app.connection_pool.persist_state(&app.store).await;
                        }
                        if code.is_success() {
                            ok = true;
                            status = "healthy";
                        } else if matches!(code, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
                            token_valid = Some(false);
                            status = "auth_expired";
                            error_msg = Some(format!("Codex 认证失败（HTTP {}）", code.as_u16()));
                        } else if code == StatusCode::TOO_MANY_REQUESTS {
                            status = "rate_limited";
                            let body_bytes = resp.bytes().await.unwrap_or_default();
                            let now_after = crate::state::now();
                            if let Some(ts) = crate::connection_pool::parse_retry_after(
                                &headers,
                                &body_bytes,
                                now_after,
                            ) {
                                cooldown_until = Some(ts);
                                retry_after_secs = Some((ts - now_after).max(1));
                            }
                            error_msg = Some("Codex 请求受限（HTTP 429）".into());
                        } else {
                            status = "upstream_error";
                            error_msg = Some(format!("Codex 返回 HTTP {}", code.as_u16()));
                        }
                    }
                    Err(err) => {
                        proxy_ok = Some(false);
                        status = "proxy_unreachable";
                        error_msg = Some(format!("请求失败（无法连接代理或模型服务）：{err}"));
                    }
                }
            }
        }
        _ => {
            token_valid = Some(conn.protocol == Protocol::Ollama || !conn.key.is_empty());
            if skip_inference {
                ok = true;
                status = "healthy";
                proxy_ok = proxy_ok.or(Some(true));
            } else {
                let Some(model) = model_tested.clone() else {
                    return build_report(
                        false,
                        "upstream_error",
                        egress_proxy,
                        proxy_ok,
                        egress_ip,
                        proxy_latency_ms,
                        token_valid,
                        token_expires_at,
                        project,
                        model_tested,
                        None,
                        None,
                        cooldown_until,
                        retry_after_secs,
                        Some("此来源没有可测试的模型".into()),
                    );
                };
                let resource = conn.protocol.resource();
                let endpoint = match Url::parse(&conn.base).and_then(|base| {
                    if conn.protocol == Protocol::Ollama {
                        base.join("v1/")?.join(resource)
                    } else {
                        base.join(resource)
                    }
                }) {
                    Ok(u) => u,
                    Err(err) => {
                        return build_report(
                            false,
                            "upstream_error",
                            egress_proxy,
                            proxy_ok,
                            egress_ip,
                            proxy_latency_ms,
                            token_valid,
                            token_expires_at,
                            project,
                            model_tested,
                            None,
                            None,
                            cooldown_until,
                            retry_after_secs,
                            Some(err.to_string()),
                        );
                    }
                };
                let mut body = conn.protocol.test_body("Reply with OK.".into());
                body["model"] = json!(model);
                let client_to_use = if conn.protocol == Protocol::Ollama {
                    crate::ollama::client().clone()
                } else {
                    http
                };
                let req_start = Instant::now();
                let req = conn.protocol.authenticate(client_to_use.post(endpoint), &conn.key);
                match req
                    .header(header::CONTENT_TYPE, "application/json")
                    .timeout(Duration::from_secs(30))
                    .json(&body)
                    .send()
                    .await
                {
                    Ok(resp) => {
                        ttft_ms = Some(req_start.elapsed().as_millis() as u64);
                        proxy_ok = Some(true);
                        let code = resp.status();
                        http_status = Some(code.as_u16());
                        let headers = resp.headers().clone();
                        if code.is_success() {
                            ok = true;
                            status = "healthy";
                        } else if matches!(code, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
                            token_valid = Some(false);
                            status = "auth_expired";
                            error_msg = Some(format!("模型服务认证失败（HTTP {}）", code.as_u16()));
                        } else if code == StatusCode::TOO_MANY_REQUESTS {
                            status = "rate_limited";
                            let body_bytes = resp.bytes().await.unwrap_or_default();
                            let now_after = crate::state::now();
                            if let Some(ts) = crate::connection_pool::parse_retry_after(
                                &headers,
                                &body_bytes,
                                now_after,
                            ) {
                                cooldown_until = Some(ts);
                                retry_after_secs = Some((ts - now_after).max(1));
                            }
                            error_msg = Some("请求受限（HTTP 429）".into());
                        } else {
                            status = "upstream_error";
                            error_msg = Some(format!("模型服务返回 HTTP {}", code.as_u16()));
                        }
                    }
                    Err(err) => {
                        proxy_ok = Some(false);
                        status = "proxy_unreachable";
                        error_msg = Some(format!("请求失败：{err}"));
                    }
                }
            }
        }
    }

    build_report(
        ok,
        status,
        egress_proxy,
        proxy_ok,
        egress_ip,
        proxy_latency_ms,
        token_valid,
        token_expires_at,
        project,
        model_tested,
        http_status,
        ttft_ms,
        cooldown_until,
        retry_after_secs,
        error_msg,
    )
}
