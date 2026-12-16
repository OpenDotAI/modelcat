use super::aliases::{is_model_id, resolve, resolve_in_entries};
use super::claude;
use super::codex;
use super::gemini;
use super::sale::AntigravitySale;
use super::storage::saved;
use super::types::{Connection, Protocol};
use crate::connection_pool::ConnectionPool;
use asale_client_core::{
    executor::{LeasedToken, TokenProvider},
    protocol::HttpRequestPayload,
};
use reqwest::{Client, Url};
use serde_json::{json, Value};
use std::sync::Arc;

pub(crate) fn can_serve(provider: &str, id: &str) -> bool {
    resolve(id).is_ok_and(|(connection, _)| {
        connection.enabled
            && connection.protocol != Protocol::CatPlatform
            && connection.offer_provider() == provider
            && !connection.is_claude_oauth()
    })
}

pub(crate) fn can_serve_healthy_in_entries(
    entries: &[Connection],
    pool: &ConnectionPool,
    provider: &str,
    id: &str,
    quota_guard: Option<&crate::config::QuotaGuardConfig>,
    now: i64,
) -> bool {
    can_serve_healthy_with_entries(entries, pool, provider, id, quota_guard, false, false, now)
}

pub(crate) fn can_serve_market_healthy_in_entries(
    entries: &[Connection],
    pool: &ConnectionPool,
    provider: &str,
    id: &str,
    quota_guard: Option<&crate::config::QuotaGuardConfig>,
    oauth_market_allowed: bool,
    now: i64,
) -> bool {
    can_serve_healthy_with_entries(
        entries,
        pool,
        provider,
        id,
        quota_guard,
        true,
        oauth_market_allowed,
        now,
    )
}

pub(super) fn can_serve_healthy_with_entries(
    entries: &[Connection],
    pool: &ConnectionPool,
    provider: &str,
    id: &str,
    quota_guard: Option<&crate::config::QuotaGuardConfig>,
    for_market: bool,
    oauth_market_allowed: bool,
    now: i64,
) -> bool {
    let Ok((connection, model)) = resolve_in_entries(entries, id) else {
        return false;
    };
    if !connection.enabled
        || connection.protocol == Protocol::CatPlatform
        || connection.offer_provider() != provider
        || connection.is_claude_oauth()
    {
        return false;
    }
    if for_market
        && connection
            .market_source_kind()
            .check_market_allowed(oauth_market_allowed)
            .is_err()
    {
        return false;
    }
    let clean_model = model.trim().trim_start_matches("models/");
    let is_conn_healthy = |conn_id: &str, is_codex_oauth: bool| -> bool {
        if is_codex_oauth
            && quota_guard.is_some_and(|guard| pool.is_market_quota_reserved(conn_id, guard, now))
        {
            return false;
        }
        let Some(acct) = pool.account_state(conn_id) else {
            return true;
        };
        if acct.auth_failed {
            return false;
        }
        if acct.account_cooldown_until.is_some_and(|t| t > now) {
            return false;
        }
        if let Some(lane) = acct
            .lanes
            .get(&model)
            .or_else(|| acct.lanes.get(clean_model))
        {
            if lane.cooldown_until.is_some_and(|t| t > now) {
                return false;
            }
        }
        true
    };
    if is_conn_healthy(&connection.id, connection.oauth.is_some()) {
        return true;
    }
    if connection.oauth.is_some() || connection.protocol == Protocol::Antigravity {
        if let Ok(all) = saved() {
            return all.iter().any(|c| {
                c.id != connection.id
                    && c.enabled
                    && c.offer_provider() == provider
                    && c.protocol == connection.protocol
                    && c.oauth.is_some() == connection.oauth.is_some()
                    && (!for_market
                        || c.market_source_kind()
                            .check_market_allowed(oauth_market_allowed)
                            .is_ok())
                    && c.models.iter().any(|m| {
                        m == &model || m.trim().trim_start_matches("models/") == clean_model
                    })
                    && is_conn_healthy(&c.id, c.oauth.is_some())
            });
        }
    }
    false
}

pub(crate) enum SaleDispatch {
    Executor(SaleRoute),
    Codex(CodexSale),
    Antigravity(AntigravitySale),
}

impl SaleDispatch {
    pub(crate) fn id(&self) -> &str {
        match self {
            Self::Executor(route) => route.id(),
            Self::Codex(sale) => sale.route.id(),
            Self::Antigravity(route) => route.id(),
        }
    }
    pub(crate) fn label(&self) -> &str {
        match self {
            Self::Executor(route) => route.label(),
            Self::Codex(sale) => sale.route.label(),
            Self::Antigravity(route) => route.label(),
        }
    }
    pub(crate) fn model(&self) -> &str {
        match self {
            Self::Executor(route) => &route.model,
            Self::Codex(sale) => &sale.route.model,
            Self::Antigravity(route) => &route.model,
        }
    }
    pub(crate) fn endpoint(&self) -> Option<String> {
        match self {
            Self::Executor(route) => route.endpoint(),
            Self::Codex(sale) => sale.route.endpoint(),
            Self::Antigravity(route) => route.endpoint(),
        }
    }
}

pub(crate) struct CodexSale {
    pub route: SaleRoute,
    pub endpoint: Url,
    pub body: Value,
    pub resolved_proxy: Option<String>,
}

impl CodexSale {
    pub(crate) async fn execute(
        self,
        payload: HttpRequestPayload,
        out: &tokio::sync::mpsc::UnboundedSender<asale_client_core::protocol::Envelope>,
        sink: Option<&dyn asale_client_core::executor::RecordSink>,
        verifier: &asale_client_core::security::QuotaVerifier,
        mut cancel: tokio::sync::oneshot::Receiver<()>,
    ) {
        use asale_client_core::{
            executor::{self, UsageScanner},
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

        let account_id = self
            .route
            .connection
            .oauth
            .as_ref()
            .map(|c| c.account_id().to_owned())
            .filter(|s| !s.is_empty());

        let ws_attempt = tokio::select! {
            res = codex::open_ws_sse_stream_with_observer(
                &self.endpoint,
                &self.route.connection.key,
                account_id.as_deref(),
                &self.body,
                self.resolved_proxy.as_deref(),
                Some((
                    Arc::clone(&self.route.pool),
                    self.route.connection.id.clone(),
                )),
            ) => res,
            _ = &mut cancel => {
                if let Some(r) = sink {
                    r.record(&task_id, "codex", self.route.id(), &self.route.model, &Usage::default(), "canceled").await;
                }
                return;
            }
        };

        let mut ws_rx = match ws_attempt {
            Ok(rx) => rx,
            Err(reason) if reason.should_fallback_to_http() => {
                tracing::debug!(task = %task_id, ?reason, "Codex WS unavailable before submission; falling back to HTTP SSE");
                executor::execute(
                    &self.route.http,
                    &self.route,
                    payload,
                    out,
                    sink,
                    verifier,
                    cancel,
                )
                .await;
                return;
            }
            Err(reason) => {
                let msg = reason.error_message();
                tracing::warn!(task = %task_id, ?reason, "Codex WS failed after submission; refusing HTTP double-submit");
                self.route.report(
                    "codex",
                    self.route.id(),
                    &self.route.model,
                    asale_client_core::executor::TaskOutcome::ServerError,
                );
                let _ = out.send(Envelope::with_id(
                    &task_id,
                    protocol::T_ERROR,
                    json!({"task_id": task_id, "code": "UPSTREAM_5XX", "message": msg, "retriable": false}),
                ));
                if let Some(r) = sink {
                    r.record(&task_id, "codex", self.route.id(), &self.route.model, &Usage::default(), "stream_error").await;
                }
                return;
            }
        };

        // WS stream committed: emit standard SSE frames identical to HTTP executor path.
        let _ = out.send(Envelope::with_id(
            &task_id,
            protocol::T_STREAM_START,
            json!({"task_id": task_id, "status": 200, "headers": {"content-type": "text/event-stream"}}),
        ));

        let mut seq: u64 = 0;
        let mut scan = UsageScanner::new();
        let mut budget_hit = false;

        loop {
            let next = tokio::select! {
                chunk = ws_rx.recv() => chunk,
                _ = &mut cancel => {
                    let usage = scan.flush();
                    self.route.report(
                        "codex",
                        self.route.id(),
                        &self.route.model,
                        asale_client_core::executor::TaskOutcome::Success {
                            tokens_used: usage.quota_tokens().max(0) as u64,
                        },
                    );
                    if let Some(r) = sink {
                        r.record(&task_id, "codex", self.route.id(), &self.route.model, &usage, "canceled").await;
                    }
                    return;
                }
            };
            let Some(chunk) = next else { break };
            let bytes = match chunk {
                Ok(b) => b,
                Err(err) => {
                    let usage = scan.flush();
                    self.route.report(
                        "codex",
                        self.route.id(),
                        &self.route.model,
                        asale_client_core::executor::TaskOutcome::ServerError,
                    );
                    let _ = out.send(Envelope::with_id(
                        &task_id,
                        protocol::T_ERROR,
                        json!({"task_id": task_id, "code": "UPSTREAM_5XX", "message": format!("stream: {err}"), "retriable": true}),
                    ));
                    if let Some(r) = sink {
                        r.record(&task_id, "codex", self.route.id(), &self.route.model, &usage, "stream_error").await;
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
        self.route.report(
            "codex",
            self.route.id(),
            &self.route.model,
            asale_client_core::executor::TaskOutcome::Success {
                tokens_used: usage.quota_tokens().max(0) as u64,
            },
        );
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
                "codex",
                self.route.id(),
                &self.route.model,
                &usage,
                if budget_hit { "budget" } else { "ok" },
            )
            .await;
        }
    }
}

pub(crate) struct SaleRoute {
    pub(super) connection: Connection,
    pub model: String,
    pub http: Client,
    pub(super) pool: Arc<ConnectionPool>,
    pub(super) lease: std::sync::Mutex<Option<crate::connection_pool::LeaseGuard>>,
    pub(super) sticky_key: Option<String>,
}

impl SaleRoute {
    pub(crate) fn id(&self) -> &str {
        &self.connection.id
    }
    pub(crate) fn label(&self) -> &str {
        &self.connection.label
    }
    pub(crate) fn endpoint(&self) -> Option<String> {
        Url::parse(&self.connection.base)
            .ok()
            .map(|url| url.authority().to_owned())
    }
}

impl TokenProvider for SaleRoute {
    fn acquire(&self, provider: &str, model: &str) -> Option<LeasedToken> {
        (provider == self.connection.offer_provider() && is_model_id(model)).then(|| {
            let is_claude_oauth = self.connection.is_claude_oauth();
            let upstream_base = if is_claude_oauth {
                None
            } else {
                Some(match self.connection.protocol {
                    Protocol::Ollama => {
                        format!("{}/v1", self.connection.base.trim_end_matches('/'))
                    }
                    Protocol::GeminiApiKey => {
                        let base = gemini::normalize_base(&self.connection.base)
                            .unwrap_or_else(|_| gemini::DEFAULT_GEMINI_BASE.to_owned());
                        format!("{base}/v1beta")
                    }
                    _ => self.connection.base.clone(),
                })
            };
            let upstream_model = if self.connection.protocol == Protocol::GeminiApiKey {
                None
            } else {
                Some(self.model.clone())
            };
            let upstream_account_id = self
                .connection
                .oauth
                .as_ref()
                .map(|c| c.account_id().to_owned())
                .filter(|s| !s.is_empty());
            let session_id = self
                .connection
                .claude_oauth
                .as_ref()
                .map(claude::Credential::effective_session_id);
            LeasedToken {
                token: self.connection.key.clone(),
                account_id: self.connection.id.clone(),
                upstream_account_id,
                upstream_base,
                upstream_model,
                upstream_wire: Some(match self.connection.protocol {
                    Protocol::Messages => asale_protocol::ids::Wire::Claude,
                    Protocol::Responses => asale_protocol::ids::Wire::Responses,
                    Protocol::GeminiApiKey | Protocol::Antigravity => {
                        asale_protocol::ids::Wire::Gemini
                    }
                    _ => asale_protocol::ids::Wire::Openai,
                }),
                session_id,
                ..Default::default()
            }
        })
    }

    fn report(
        &self,
        _provider: &str,
        _account_id: &str,
        _model: &str,
        outcome: asale_client_core::executor::TaskOutcome,
    ) {
        use asale_client_core::{executor::TaskOutcome, pool::UpstreamErrorKind};
        let Ok(mut guard) = self.lease.lock() else {
            return;
        };
        let Some(mut lease) = guard.take() else {
            return;
        };
        let now_ts = crate::state::now();
        match outcome {
            TaskOutcome::Success { .. } => {
                if let Some(sk) = self.sticky_key.as_deref() {
                    self.pool.record_success_with_ttl(
                        &mut lease,
                        Some(sk),
                        crate::connection_pool::MARKET_STICKY_TTL_SECS,
                        now_ts,
                    );
                } else {
                    self.pool.record_success(&mut lease, None, now_ts);
                }
            }
            TaskOutcome::RateLimited { reset_at }
            | TaskOutcome::QuotaExhausted { reset_at } => {
                self.pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::RateLimited { reset_at },
                    "market sale rate limited",
                    false,
                    now_ts,
                );
            }
            TaskOutcome::AuthFailed => {
                self.pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::AuthFailed,
                    "market sale auth failed",
                    false,
                    now_ts,
                );
            }
            TaskOutcome::Blocked | TaskOutcome::ClientUnsupported => {
                self.pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::Blocked,
                    "market sale blocked",
                    false,
                    now_ts,
                );
            }
            TaskOutcome::Unsupported => {
                self.pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::Unsupported,
                    "market sale unsupported",
                    false,
                    now_ts,
                );
            }
            TaskOutcome::ServerError | TaskOutcome::HandedOff => {
                self.pool.record_error(
                    &mut lease,
                    UpstreamErrorKind::ServerError,
                    "market sale server error",
                    false,
                    now_ts,
                );
            }
        }
    }
}

