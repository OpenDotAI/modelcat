use super::aliases::resolve;
use super::antigravity;
use super::claude;
use super::codex;
use super::sale_lanes::{CodexSale, SaleDispatch, SaleRoute};
use super::storage::saved;
use super::types::{Connection, Protocol};
use crate::{
    connection_pool::PoolCandidate,
    state::App,
};
use anyhow::{anyhow, ensure, Context, Result};
use asale_client_core::protocol::HttpRequestPayload;
use axum::http::header;
use futures_util::StreamExt;
use reqwest::{Client, StatusCode, Url};
use serde_json::{json, Value};
use std::{sync::Arc, time::Duration};

pub(crate) struct AntigravitySale {
    pub(super) app: Arc<App>,
    pub(super) connection: Connection,
    pub model: String,
    pub(super) is_stream: bool,
    pub(super) body_bytes: Vec<u8>,
    pub(super) project: String,
    pub(super) endpoints: crate::state::AntigravityEndpoints,
    pub(super) http: Client,
    pub(super) lease: Option<crate::connection_pool::LeaseGuard>,
    pub(super) sticky_key: Option<String>,
}

impl AntigravitySale {
    pub(crate) fn id(&self) -> &str {
        &self.connection.id
    }
    pub(crate) fn label(&self) -> &str {
        &self.connection.label
    }
    #[cfg(test)]
    pub(crate) fn body_bytes(&self) -> &[u8] {
        &self.body_bytes
    }

    pub(crate) fn endpoint(&self) -> Option<String> {
        Url::parse(&self.endpoints.inference_base)
            .ok()
            .map(|url| url.authority().to_owned())
    }

    pub(crate) async fn execute(
        mut self,
        payload: HttpRequestPayload,
        out: &tokio::sync::mpsc::UnboundedSender<asale_client_core::protocol::Envelope>,
        sink: Option<&dyn asale_client_core::executor::RecordSink>,
        verifier: &asale_client_core::security::QuotaVerifier,
        mut cancel: tokio::sync::oneshot::Receiver<()>,
    ) {
        use asale_client_core::{
            executor::{usage_from_body, UsageScanner},
            pool::UpstreamErrorKind,
            protocol::{self, Envelope, Usage},
        };
        use base64::{engine::general_purpose::STANDARD as B64, Engine};

        let task_id = payload.task_id.clone();
        let now_ts = crate::state::now();
        if payload.quota_sig.trim().is_empty() {
            let _ = out.send(Envelope::with_id(
                &task_id,
                protocol::T_ERROR,
                json!({"task_id": task_id, "code": "QUOTA_SIG_INVALID", "message": "missing quota grant signature", "retriable": true}),
            ));
            return;
        }
        if let Err(err) = verifier.verify(
            &payload.task_id,
            &payload.model,
            payload.budget_tokens,
            payload.exp,
            &payload.quota_sig,
            now_ts,
        ) {
            let _ = out.send(Envelope::with_id(
                &task_id,
                protocol::T_ERROR,
                json!({"task_id": task_id, "code": "QUOTA_SIG_INVALID", "message": err.to_string(), "retriable": true}),
            ));
            return;
        }

        let wrapped = match asale_client_core::antigravity::request(
            &self.body_bytes,
            &self.model,
            &self.project,
            &task_id,
        ) {
            Ok(bytes) => bytes,
            Err(err) => {
                let _ = out.send(Envelope::with_id(
                    &task_id,
                    protocol::T_ERROR,
                    json!({"task_id": task_id, "code": protocol::codes::UPSTREAM_4XX, "message": format!("Antigravity request build failed: {err}"), "retriable": false}),
                ));
                if let Some(r) = sink {
                    r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "upstream_400").await;
                }
                return;
            }
        };

        let req_url = asale_client_core::antigravity::url_at(
            &self.endpoints.inference_base,
            self.is_stream,
        );
        let ua = asale_client_core::antigravity::user_agent();

        let send_once = |http: &Client, token: &str, body: Vec<u8>, is_stream: bool| {
            let mut req = http
                .post(&req_url)
                .bearer_auth(token)
                .header("user-agent", &ua)
                .header(header::CONTENT_TYPE, "application/json")
                .body(body);
            if !is_stream {
                req = req.timeout(Duration::from_secs(120));
            }
            req.send()
        };

        let first = tokio::select! {
            res = send_once(&self.http, &self.connection.key, wrapped.clone(), self.is_stream) => res,
            _ = &mut cancel => {
                if let Some(r) = sink {
                    r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "canceled").await;
                }
                return;
            }
        };

        let resp = match first {
            Ok(resp) if resp.status() == StatusCode::UNAUTHORIZED => {
                match antigravity::ensure_fresh(
                    &self.app,
                    &self.connection.id,
                    true,
                    &self.endpoints,
                )
                .await
                {
                    Ok(refreshed) => {
                        self.connection = refreshed;
                        let retry = tokio::select! {
                            res = send_once(&self.http, &self.connection.key, wrapped, self.is_stream) => res,
                            _ = &mut cancel => {
                                if let Some(r) = sink {
                                    r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "canceled").await;
                                }
                                return;
                            }
                        };
                        match retry {
                            Ok(r) => r,
                            Err(err) => {
                                if let Some(mut lease) = self.lease.take() {
                                    self.app.connection_pool.record_error(
                                        &mut lease,
                                        UpstreamErrorKind::ServerError,
                                        &err.to_string(),
                                        false,
                                        crate::state::now(),
                                    );
                                }
                                let _ = out.send(Envelope::with_id(
                                    &task_id,
                                    protocol::T_ERROR,
                                    json!({"task_id": task_id, "code": "UPSTREAM_5XX", "message": format!("upstream send: {err}"), "retriable": true}),
                                ));
                                if let Some(r) = sink {
                                    r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "upstream_error").await;
                                }
                                return;
                            }
                        }
                    }
                    Err(err) => {
                        if let Some(mut lease) = self.lease.take() {
                            self.app.connection_pool.record_error(
                                &mut lease,
                                UpstreamErrorKind::AuthFailed,
                                &format!("{err:#}"),
                                false,
                                crate::state::now(),
                            );
                        }
                        let _ = out.send(Envelope::with_id(
                            &task_id,
                            protocol::T_ERROR,
                            json!({"task_id": task_id, "code": protocol::codes::TOKEN_EXPIRED, "message": format!("Antigravity re-auth failed: {err:#}"), "retriable": true}),
                        ));
                        if let Some(r) = sink {
                            r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "upstream_401").await;
                        }
                        return;
                    }
                }
            }
            Ok(resp) => resp,
            Err(err) => {
                if let Some(mut lease) = self.lease.take() {
                    self.app.connection_pool.record_error(
                        &mut lease,
                        UpstreamErrorKind::ServerError,
                        &err.to_string(),
                        false,
                        crate::state::now(),
                    );
                }
                let _ = out.send(Envelope::with_id(
                    &task_id,
                    protocol::T_ERROR,
                    json!({"task_id": task_id, "code": "UPSTREAM_5XX", "message": format!("upstream send: {err}"), "retriable": true}),
                ));
                if let Some(r) = sink {
                    r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "upstream_error").await;
                }
                return;
            }
        };

        let status = resp.status().as_u16();
        if status >= 400 {
            let headers = resp.headers().clone();
            let err_bytes = resp.bytes().await.unwrap_or_default();
            let detail = String::from_utf8_lossy(&err_bytes);
            let now_err = crate::state::now();
            let (code, retriable, kind) = if status == 429 {
                let reset_at =
                    crate::connection_pool::parse_retry_after(&headers, &err_bytes, now_err);
                (
                    protocol::codes::UPSTREAM_RATE_LIMIT,
                    true,
                    Some(UpstreamErrorKind::RateLimited { reset_at }),
                )
            } else if matches!(status, 401 | 403) {
                (
                    protocol::codes::TOKEN_EXPIRED,
                    true,
                    Some(UpstreamErrorKind::AuthFailed),
                )
            } else if status >= 500 {
                (
                    protocol::codes::UPSTREAM_5XX,
                    true,
                    Some(UpstreamErrorKind::ServerError),
                )
            } else {
                (protocol::codes::UPSTREAM_4XX, false, None)
            };
            if let Some(mut lease) = self.lease.take() {
                if let Some(kind) = kind {
                    self.app
                        .connection_pool
                        .record_error(&mut lease, kind, &detail, false, now_err);
                } else if let Some(sk) = self.sticky_key.as_deref() {
                    self.app.connection_pool.record_success_with_ttl(
                        &mut lease,
                        Some(sk),
                        crate::connection_pool::MARKET_STICKY_TTL_SECS,
                        now_err,
                    );
                } else {
                    self.app.connection_pool.record_success(&mut lease, None, now_err);
                }
            }
            let _ = out.send(Envelope::with_id(
                &task_id,
                protocol::T_ERROR,
                json!({"task_id": task_id, "code": code, "message": format!("upstream {status}"), "retriable": retriable}),
            ));
            if let Some(r) = sink {
                r.record(
                    &task_id,
                    "gemini",
                    &self.connection.id,
                    &self.model,
                    &Usage::default(),
                    &format!("upstream_{status}"),
                )
                .await;
            }
            return;
        }

        if let Some(mut lease) = self.lease.take() {
            let now_ok = crate::state::now();
            if let Some(sk) = self.sticky_key.as_deref() {
                self.app.connection_pool.record_success_with_ttl(
                    &mut lease,
                    Some(sk),
                    crate::connection_pool::MARKET_STICKY_TTL_SECS,
                    now_ok,
                );
            } else {
                self.app.connection_pool.record_success(&mut lease, None, now_ok);
            }
        }

        if !self.is_stream {
            let raw = tokio::select! {
                b = resp.bytes() => b,
                _ = &mut cancel => {
                    if let Some(r) = sink {
                        r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "canceled").await;
                    }
                    return;
                }
            };
            let raw = match raw {
                Ok(b) => b,
                Err(err) => {
                    let _ = out.send(Envelope::with_id(
                        &task_id,
                        protocol::T_ERROR,
                        json!({"task_id": task_id, "code": "UPSTREAM_5XX", "message": format!("body: {err}"), "retriable": true}),
                    ));
                    if let Some(r) = sink {
                        r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "upstream_error").await;
                    }
                    return;
                }
            };
            let unwrapped = match asale_client_core::gemini::response(&raw) {
                Ok(b) => b,
                Err(err) => {
                    let _ = out.send(Envelope::with_id(
                        &task_id,
                        protocol::T_ERROR,
                        json!({"task_id": task_id, "code": "UPSTREAM_5XX", "message": format!("Antigravity envelope: {err}"), "retriable": true}),
                    ));
                    if let Some(r) = sink {
                        r.record(&task_id, "gemini", &self.connection.id, &self.model, &Usage::default(), "upstream_error").await;
                    }
                    return;
                }
            };
            let usage = usage_from_body(&unwrapped);
            let _ = out.send(Envelope::with_id(
                &task_id,
                protocol::T_HTTP_RESPONSE,
                json!({
                    "task_id": task_id,
                    "status": status,
                    "body_b64": B64.encode(&unwrapped),
                    "content_type": "application/json",
                    "usage": {
                        "input_tokens": usage.input_tokens,
                        "output_tokens": usage.output_tokens,
                        "cache_read_tokens": usage.cache_read_tokens,
                        "cache_write_tokens": usage.cache_write_tokens
                    }
                }),
            ));
            if let Some(r) = sink {
                r.record(&task_id, "gemini", &self.connection.id, &self.model, &usage, "ok").await;
            }
            return;
        }

        // Streaming path: unwrap Antigravity SSE chunks back to native Gemini SSE frames.
        let _ = out.send(Envelope::with_id(
            &task_id,
            protocol::T_STREAM_START,
            json!({"task_id": task_id, "status": status, "headers": {}}),
        ));
        let mut stream = asale_client_core::gemini::stream(resp, true);
        let mut seq: u64 = 0;
        let mut scan = UsageScanner::new();
        let mut budget_hit = false;

        loop {
            let next = tokio::select! {
                chunk = stream.next() => chunk,
                _ = &mut cancel => {
                    let usage = scan.flush();
                    if let Some(r) = sink {
                        r.record(&task_id, "gemini", &self.connection.id, &self.model, &usage, "canceled").await;
                    }
                    return;
                }
            };
            let Some(chunk) = next else { break };
            let bytes = match chunk {
                Ok(b) => b,
                Err(err) => {
                    let usage = scan.flush();
                    let _ = out.send(Envelope::with_id(
                        &task_id,
                        protocol::T_ERROR,
                        json!({"task_id": task_id, "code": "UPSTREAM_5XX", "message": format!("stream: {err}"), "retriable": true}),
                    ));
                    if let Some(r) = sink {
                        r.record(&task_id, "gemini", &self.connection.id, &self.model, &usage, "stream_error").await;
                    }
                    return;
                }
            };
            scan.push(&bytes);
            if scan.usage().output_tokens > payload.budget_tokens && payload.budget_tokens > 0 {
                budget_hit = true;
            }
            let _ = out.send(Envelope::with_id(
                &task_id,
                protocol::T_STREAM_CHUNK,
                json!({"task_id": task_id, "seq": seq, "data_b64": B64.encode(&bytes)}),
            ));
            seq += 1;
            if budget_hit {
                if !scan.completed() {
                    let _ = out.send(Envelope::with_id(
                        &task_id,
                        protocol::T_ERROR,
                        json!({"task_id": task_id, "code": "BUDGET_EXCEEDED", "message": "output exceeded budget", "retriable": false}),
                    ));
                }
                break;
            }
        }

        let usage = scan.flush();
        let _ = out.send(Envelope::with_id(
            &task_id,
            protocol::T_STREAM_END,
            json!({
                "task_id": task_id,
                "finish_reason": if budget_hit { "budget" } else { "end_turn" },
                "usage": {
                    "input_tokens": usage.input_tokens,
                    "output_tokens": usage.output_tokens,
                    "cache_read_tokens": usage.cache_read_tokens,
                    "cache_write_tokens": usage.cache_write_tokens
                }
            }),
        ));
        if let Some(r) = sink {
            r.record(
                &task_id,
                "gemini",
                &self.connection.id,
                &self.model,
                &usage,
                if budget_hit { "budget" } else { "ok" },
            )
            .await;
        }
    }
}

pub(super) fn parse_gemini_sale_path(path: &str) -> Option<&'static str> {
    let rest = path.strip_prefix("/v1beta/models/")?;
    let (model_part, method) = rest.rsplit_once(':')?;
    if model_part.is_empty() {
        return None;
    }
    match method {
        "generateContent" => Some("generateContent"),
        "streamGenerateContent" => Some("streamGenerateContent"),
        _ => None,
    }
}

#[derive(Debug)]
pub(crate) struct LaneUnusable(pub(crate) String);

impl std::fmt::Display for LaneUnusable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for LaneUnusable {}

pub(super) fn cap_gemini_output_tokens(body: &mut Value, budget_tokens: i64) -> Result<()> {
    let gen_cfg = body
        .as_object_mut()
        .context("任务消息格式无效")?
        .entry("generationConfig")
        .or_insert_with(|| json!({}));
    if !gen_cfg.is_object() {
        *gen_cfg = json!({});
    }
    let obj = gen_cfg.as_object_mut().expect("verified object");
    let limit = obj
        .get("maxOutputTokens")
        .and_then(Value::as_i64)
        .unwrap_or(budget_tokens);
    ensure!(limit > 0, "任务输出上限无效");
    obj.insert("maxOutputTokens".into(), json!(limit.min(budget_tokens)));
    Ok(())
}

pub(super) fn market_sticky_key(affinity_key: Option<&str>) -> Option<String> {
    crate::runner::normalize_affinity_key(affinity_key).map(|key| format!("market:{key}"))
}

pub(super) fn select_pool_connection(
    app: &App,
    pinned: Connection,
    model: &str,
    quota_guard: &crate::config::QuotaGuardConfig,
    affinity_key: Option<&str>,
) -> Result<(Connection, Option<crate::connection_pool::LeaseGuard>)> {
    let allow_oauth_market = app.oauth_market_allowed();
    pinned
        .market_source_kind()
        .check_market_allowed(allow_oauth_market)
        .map_err(|reason| anyhow!(reason))?;
    if pinned.oauth.is_none() && pinned.protocol != Protocol::Antigravity {
        return Ok((pinned, None));
    }
    let clean_model = model.trim().trim_start_matches("models/");
    let entries = saved()?;
    let mut matching: Vec<Connection> = entries
        .into_iter()
        .filter(|c| {
            c.enabled
                && c.protocol == pinned.protocol
                && c.oauth.is_some() == pinned.oauth.is_some()
                && c.market_source_kind()
                    .check_market_allowed(allow_oauth_market)
                    .is_ok()
                && c.models.iter().any(|m| {
                    m == model || m.trim().trim_start_matches("models/") == clean_model
                })
        })
        .collect();
    if pinned.enabled
        && pinned
            .market_source_kind()
            .check_market_allowed(allow_oauth_market)
            .is_ok()
        && !matching.iter().any(|c| c.id == pinned.id)
    {
        matching.push(pinned.clone());
    }
    let candidates: Vec<PoolCandidate> = matching
        .iter()
        .map(|c| PoolCandidate {
            id: c.id.clone(),
            label: c.label.clone(),
            protocol: c.protocol.as_str().to_owned(),
            models: c.models.clone(),
            enabled: c.enabled,
            priority: 0,
        })
        .collect();
    let now_ts = crate::state::now();
    let mut excluded = std::collections::HashSet::new();
    if pinned.oauth.is_some() {
        for c in &matching {
            if app
                .connection_pool
                .is_market_quota_reserved(&c.id, quota_guard, now_ts)
            {
                excluded.insert(c.id.clone());
            }
        }
    }
    let acquired = if let Some(sticky) = market_sticky_key(affinity_key) {
        app.connection_pool.acquire_with_ttl(
            &candidates,
            clean_model,
            Some(&sticky),
            None,
            &excluded,
            crate::connection_pool::MARKET_STICKY_TTL_SECS,
            now_ts,
        )
    } else {
        // Without a market affinity key, prefer the pinned connection when healthy and
        // below market reserve watermark, falling back to a healthy sibling in the pool.
        app.connection_pool
            .acquire(&candidates, clean_model, None, Some(&pinned.id), &excluded, now_ts)
            .or_else(|| {
                app.connection_pool
                    .acquire(&candidates, clean_model, None, None, &excluded, now_ts)
            })
    };
    if let Some((cand, lease)) = acquired {
        if let Some(conn) = matching.into_iter().find(|c| c.id == cand.id) {
            return Ok((conn, Some(lease)));
        }
    }
    if !excluded.is_empty() {
        return Err(anyhow::Error::new(LaneUnusable(
            "Codex 订阅已达自留水位线，暂停对外接单（本机自用不受影响）".to_owned(),
        )));
    }
    Err(anyhow::Error::new(LaneUnusable(format!(
        "暂无可用账号支持模型 {clean_model}"
    ))))
}

pub(crate) async fn sale_route(
    app: &Arc<App>,
    payload: &mut HttpRequestPayload,
    affinity_key: Option<&str>,
) -> Result<SaleDispatch> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    if app.is_daily_market_cap_reached().await {
        return Err(anyhow::Error::new(LaneUnusable(
            "已达今日对外 Token 上限，暂停对外接单（次日 0 点自动恢复，本机调用不受影响）"
                .to_owned(),
        )));
    }
    let sticky_key = market_sticky_key(affinity_key);
    let (pinned, model) = resolve(&payload.model)?;
    ensure!(pinned.enabled, "此模型来源已停用");
    pinned
        .market_source_kind()
        .check_market_allowed(app.oauth_market_allowed())
        .map_err(|reason| anyhow!(reason))?;
    let protocol = pinned.protocol;
    ensure!(
        payload.upstream.provider == pinned.offer_provider(),
        "任务与报价来源不符"
    );
    ensure!(payload.upstream.method == "POST", "任务协议与报价来源不符");
    let path = Url::parse(&payload.upstream.url)?.path().to_owned();

    if protocol == Protocol::Antigravity {
        let method = parse_gemini_sale_path(&path).context("任务协议与报价来源不符")?;
        let is_stream = method == "streamGenerateContent";
        let mut body: Value = serde_json::from_slice(&STANDARD.decode(&payload.upstream.body_b64)?)?;
        ensure!(body.is_object(), "任务消息格式无效");
        cap_gemini_output_tokens(&mut body, payload.budget_tokens)?;
        let clean_model = model.trim().trim_start_matches("models/").to_owned();
        let config = app.config.read().await.clone();
        let (chosen, lease) =
            select_pool_connection(app, pinned, &clean_model, &config.quota_guard, affinity_key)?;
        let endpoints = app.antigravity_endpoints().await;
        let resolved_proxy = app
            .resolve_effective_proxy_url(&chosen.network_policy, &config)
            .await
            .map_err(|e| anyhow::Error::new(LaneUnusable(format!("网络出口配置无效：{e}"))))?;
        let canary_client = app
            .proxy_clients
            .client_for_resolved(resolved_proxy.clone(), false, true)
            .map_err(|e| anyhow::Error::new(LaneUnusable(format!("网络出口配置无效：{e}"))))?;
        if let Err(err) = app
            .proxy_clients
            .verify_egress_canary(
                &chosen.network_policy,
                &canary_client,
                "antigravity",
                &endpoints.inference_base,
                resolved_proxy.as_deref(),
                None,
                None,
            )
            .await
        {
            return Err(anyhow::Error::new(LaneUnusable(err)));
        }
        let chosen = antigravity::ensure_fresh(app, &chosen.id, false, &endpoints).await?;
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
            lease,
            sticky_key,
        }));
    }

    if protocol == Protocol::GeminiApiKey {
        let method = parse_gemini_sale_path(&path).context("任务协议与报价来源不符")?;
        let is_stream = method == "streamGenerateContent";
        let mut body: Value = serde_json::from_slice(&STANDARD.decode(&payload.upstream.body_b64)?)?;
        ensure!(body.is_object(), "任务消息格式无效");
        cap_gemini_output_tokens(&mut body, payload.budget_tokens)?;
        let clean_model = model.trim().trim_start_matches("models/").to_owned();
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
        let config = app.config.read().await.clone();
        let http = pinned.http_client(app, &config, is_stream).await?;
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
    ensure!(path_ok, "任务协议与报价来源不符");
    let mut body: Value = serde_json::from_slice(&STANDARD.decode(&payload.upstream.body_b64)?)?;
    ensure!(body.is_object(), "任务消息格式无效");

    if pinned.oauth.is_some() {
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
        let config = app.config.read().await.clone();
        let (chosen, lease) =
            select_pool_connection(app, pinned, &model, &config.quota_guard, affinity_key)?;
        let resolved_proxy = app
            .resolve_effective_proxy_url(&chosen.network_policy, &config)
            .await
            .map_err(|e| anyhow::Error::new(LaneUnusable(format!("网络出口配置无效：{e}"))))?;
        let canary_client = app
            .proxy_clients
            .client_for_resolved(resolved_proxy.clone(), false, true)
            .map_err(|e| anyhow::Error::new(LaneUnusable(format!("网络出口配置无效：{e}"))))?;
        let codex_endpoint = Url::parse(&chosen.base)
            .and_then(|base| base.join("responses"))
            .unwrap_or_else(|_| {
                Url::parse("https://chatgpt.com/backend-api/codex/responses")
                    .expect("static codex responses url")
            });
        if let Err(err) = app
            .proxy_clients
            .verify_egress_canary(
                &chosen.network_policy,
                &canary_client,
                "codex",
                codex_endpoint.as_str(),
                resolved_proxy.as_deref(),
                None,
                None,
            )
            .await
        {
            return Err(anyhow::Error::new(LaneUnusable(err)));
        }
        let chosen = codex::refresh_if_needed(app, &chosen.id, false).await?;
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
            lease: std::sync::Mutex::new(lease),
            sticky_key,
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
    let config = app.config.read().await.clone();
    let pinned = if pinned.is_claude_oauth() && pinned.claude_oauth.is_some() {
        let endpoints = app.claude_oauth_endpoints().await;
        claude::ensure_fresh(app, &pinned.id, None, &endpoints).await?
    } else {
        pinned
    };
    let http = if matches!(protocol, Protocol::Ollama) {
        crate::ollama::client().clone()
    } else {
        pinned.http_client(app, &config, payload.stream).await?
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

