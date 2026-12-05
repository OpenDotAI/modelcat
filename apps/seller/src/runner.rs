use crate::{
    accounts::Tokens,
    connections::InFlight,
    state::{now, App, FailureAt, LocalRecord},
};
use anyhow::{ensure, Result};
use asale_client_core::{
    executor::{self, RecordSink},
    protocol::{Envelope, HttpRequestPayload, Usage},
    security::QuotaVerifier,
};
use async_trait::async_trait;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::sync::{mpsc, oneshot};

#[derive(serde::Deserialize)]
pub struct SignedJob {
    pub request_b64: String,
    pub signature: String,
    pub public_model: String,
    #[serde(default)]
    pub affinity_key: Option<String>,
}

pub(crate) fn normalize_affinity_key(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(128).collect())
}

pub async fn verify_job(
    app: &App,
    id: &str,
    job: SignedJob,
) -> Result<(HttpRequestPayload, QuotaVerifier, Option<String>)> {
    let binding = app
        .binding
        .read()
        .await
        .clone()
        .ok_or_else(|| anyhow::anyhow!("node not bound"))?;
    let public: [u8; 32] = B64
        .decode(&binding.gateway_public_key)?
        .try_into()
        .map_err(|_| anyhow::anyhow!("invalid public key"))?;
    let key = VerifyingKey::from_bytes(&public)?;
    let request = B64.decode(&job.request_b64)?;
    key.verify(
        &request,
        &Signature::from_slice(&B64.decode(&job.signature)?)?,
    )?;
    let mut payload: HttpRequestPayload = serde_json::from_slice(&request)?;
    ensure!(
        payload.task_id == id
            && payload.id == id
            && payload.exp >= now()
            && payload.exp <= now() + 300,
        "invalid task identity or expiry"
    );
    ensure!(
        payload.budget_tokens > 0 && payload.budget_tokens <= 1048576,
        "invalid budget"
    );
    let _guard = app.mutation.lock().await;
    let cfg = app.config.read().await;
    ensure!(!cfg.paused, "node paused");
    let matched_offer = cfg
        .offers
        .iter()
        .find(|o| {
            o.enabled
                && o.model == job.public_model
                && o.provider == payload.upstream.provider
                && o.upstream_model == payload.model
        })
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("task is not an enabled model offer"))?;
    drop(cfg);
    app.market_source_allowed_for_offer(&matched_offer)
        .await
        .map_err(|err| anyhow::anyhow!(err.message()))?;
    if crate::ollama::sale_model(app, &payload.upstream.provider, &payload.model).await.is_some() {
        crate::ollama::prepare_sale(&mut payload)?;
    }
    if app.vm_workspace && payload.upstream.provider == "claude" && !crate::connections::is_model_id(&payload.model) {
        crate::claude_api::prepare_sale(&mut payload)?;
    }
    // SQLite survives restarts; checking only in-memory IDs would permit a replay after restart.
    let mut accepted: std::collections::HashMap<String, i64> = app
        .store
        .get_setting("node.accepted")
        .await?
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    accepted.retain(|_, exp| *exp >= now());
    ensure!(
        !accepted.contains_key(&payload.task_id),
        "task already accepted"
    );
    accepted.insert(payload.task_id.clone(), payload.exp);
    app.store
        .set_setting("node.accepted", &serde_json::to_string(&accepted)?)
        .await?;
    Ok((
        payload,
        QuotaVerifier::from_pubkey_b64(&binding.gateway_public_key)?,
        normalize_affinity_key(job.affinity_key.as_deref()),
    ))
}

struct Sink {
    app: Arc<App>,
    route: LocalRecord,
    claude_revision: Option<String>,
    started: std::time::Instant,
}
#[async_trait]
impl RecordSink for Sink {
    async fn record(
        &self,
        id: &str,
        provider: &str,
        _account: &str,
        _model: &str,
        usage: &Usage,
        status: &str,
    ) {
        if let Some(revision) = self.claude_revision.as_deref().filter(|_| {
            matches!(status, "upstream_error" | "upstream_redirect" | "stream_error")
        }) {
            if let Err(error) = crate::claude_api::pause_source(&self.app, revision).await {
                tracing::error!("could not persist Claude network pause: {error}");
            }
        }
        self.app
            .add_record(LocalRecord {
                id: id.into(),
                status: status.into(),
                input_tokens: usage.input_tokens,
                output_tokens: usage.output_tokens,
                cache_tokens: usage.cache_read_tokens + usage.cache_write_tokens,
                at: now(),
                source_label: self.route.source_label.clone().or_else(|| Some(provider.into())),
                duration_ms: Some(self.started.elapsed().as_millis() as u64),
                ..self.route.clone()
            })
            .await;
    }

    async fn observe_quota(
        &self,
        provider: &str,
        account_id: &str,
        headers: &std::collections::BTreeMap<String, String>,
    ) {
        if provider == "codex" && !account_id.is_empty() {
            if let Some(snap) =
                crate::connections::codex::parse_codex_quota_header_map(headers, now())
            {
                self.app.connection_pool.update_codex_quota(account_id, snap);
                let _ = self.app.connection_pool.persist_state(&self.app.store).await;
            }
        }
    }
}

pub async fn execute(
    app: Arc<App>,
    payload: HttpRequestPayload,
    verifier: QuotaVerifier,
    out: mpsc::Sender<Envelope>,
    cancel: oneshot::Receiver<()>,
    gateway: bool,
    affinity_key: Option<String>,
) {
    execute_for_public_model(
        app,
        payload,
        verifier,
        out,
        cancel,
        gateway,
        affinity_key,
        None,
    )
    .await;
}

#[allow(clippy::too_many_arguments)]
pub async fn execute_for_public_model(
    app: Arc<App>,
    mut payload: HttpRequestPayload,
    verifier: QuotaVerifier,
    out: mpsc::Sender<Envelope>,
    cancel: oneshot::Receiver<()>,
    gateway: bool,
    affinity_key: Option<String>,
    public_model: Option<String>,
) {
    let id = payload.task_id.clone();
    let model = payload.model.clone();
    if gateway {
        let (paused, matched_offer) = {
            let cfg = app.config.read().await;
            let offer = cfg
                .offers
                .iter()
                .find(|o| {
                    o.enabled
                        && public_model.as_deref().is_none_or(|pm| o.model == pm)
                        && o.provider == payload.upstream.provider
                        && o.upstream_model == model
                })
                .cloned();
            (cfg.paused, offer)
        };
        let Some(matched_offer) = matched_offer.filter(|_| !paused) else {
            let _ = out
                .send(Envelope::with_id(
                    &id,
                    "error",
                    json!({"code":"JOB_REJECTED","message":"node paused or offer disabled"}),
                ))
                .await;
            return;
        };
        if let Err(err) = app.market_source_allowed_for_offer(&matched_offer).await {
            let _ = out
                .send(Envelope::with_id(
                    &id,
                    "error",
                    json!({"code":"JOB_REJECTED","message":err.message()}),
                ))
                .await;
            return;
        }
    } else if !app
        .local_source_allowed(&payload.upstream.provider, &model)
        .await
    {
        let _ = out
            .send(Envelope::with_id(
                &id,
                "error",
                json!({"code":"JOB_REJECTED","message":"offer is unavailable in this workspace"}),
            ))
            .await;
        return;
    }
    if gateway && app.is_daily_market_cap_reached().await {
        let _ = out
            .send(Envelope::with_id(
                &id,
                "error",
                json!({
                    "task_id": id,
                    "code": asale_client_core::protocol::codes::LANE_UNUSABLE,
                    "message": "已达今日对外 Token 上限，暂停对外接单（次日 0 点自动恢复，本机调用不受影响）",
                    "retriable": true
                }),
            ))
            .await;
        return;
    }
    let body_len = B64
        .decode(&payload.upstream.body_b64)
        .map(|b| b.len())
        .unwrap_or(0) as u64;
    let connection = if crate::connections::is_model_id(&model) {
        match crate::connections::sale_route(&app, &mut payload, affinity_key.as_deref()).await {
            Ok(route) => Some(route),
            Err(error) => {
                let err_payload = if error
                    .downcast_ref::<crate::connections::LaneUnusable>()
                    .is_some()
                {
                    json!({
                        "task_id": id,
                        "code": asale_client_core::protocol::codes::LANE_UNUSABLE,
                        "message": error.to_string(),
                        "retriable": true
                    })
                } else {
                    json!({"code": "JOB_REJECTED", "message": error.to_string()})
                };
                let _ = out.send(Envelope::with_id(&id, "error", err_payload)).await;
                return;
            }
        }
    } else { None };
    let claude = if app.vm_workspace && payload.upstream.provider == "claude" && !crate::connections::is_model_id(&payload.model) {
        match crate::claude_api::sale_route(&app, &mut payload).await {
            Ok(route) => Some(route),
            Err(error) => {
                let _ = out.send(Envelope::with_id(&id, "error",
                    json!({"code":"JOB_REJECTED","message":error.to_string()}))).await;
                return;
            }
        }
    } else {
        None
    };
    let capacity = app.config.read().await.concurrency;
    {
        let mut runtime = app.runtime.write().await;
        if runtime.active >= capacity || app.stopping.load(std::sync::atomic::Ordering::SeqCst) {
            drop(runtime);
            let _ = out
                .send(Envelope::with_id(
                    &id,
                    "error",
                    json!({"code":"JOB_REJECTED","message":"node at capacity"}),
                ))
                .await;
            return;
        }
        runtime.active += 1;
    }
    let tokens = Arc::new(Tokens {
        pool: if gateway {
            app.pool.clone()
        } else {
            app.local_pool.clone()
        },
        gateway,
    });
    let (tx, mut rx) = mpsc::unbounded_channel();
    let ollama = crate::ollama::sale_model(&app, &payload.upstream.provider, &payload.model).await;
    let route = LocalRecord {
        id: id.clone(),
        model: connection.as_ref().map_or(model, |route| route.model().to_owned()),
        upstream_bytes_out: body_len,
        gateway,
        source_id: connection.as_ref().map(|route| route.id().to_owned()),
        source_label: connection.as_ref().map(|route| route.label().to_owned())
            .or_else(|| ollama.as_ref().map(|_| "Ollama".into()))
            .or_else(|| claude.as_ref().map(|_| "Claude API".into())),
        endpoint: connection.as_ref().and_then(|route| route.endpoint())
            .or_else(|| ollama.as_ref().and_then(|model| crate::ollama::origin(&model.origin).ok()).map(|url| url.authority().to_owned()))
            .or_else(|| claude.as_ref().map(|route| route.endpoint.clone())),
        ..Default::default()
    };
    let flight = (gateway && route.endpoint.is_some()).then(|| InFlight::start(&app, &route, None));
    let sink = Arc::new(Sink {
        app: app.clone(),
        route,
        claude_revision: claude.as_ref().map(|route| route.revision.clone()),
        started: std::time::Instant::now(),
    });
    let worker = tokio::spawn(async move {
        if let Some(dispatch) = connection {
            match dispatch {
                crate::connections::SaleDispatch::Executor(route) => {
                    executor::execute(
                        &route.http, &route, payload, &tx, Some(sink.as_ref()), &verifier, cancel,
                    ).await;
                }
                crate::connections::SaleDispatch::Codex(sale) => {
                    sale.execute(payload, &tx, Some(sink.as_ref()), &verifier, cancel).await;
                }
                crate::connections::SaleDispatch::Antigravity(sale) => {
                    sale.execute(payload, &tx, Some(sink.as_ref()), &verifier, cancel).await;
                }
            }
            return;
        }
        if let Some(route) = claude {
            executor::execute(
                &route.http, &route, payload, &tx, Some(sink.as_ref()), &verifier, cancel,
            ).await;
            return;
        }
        if let Some(model) = ollama {
            if let Err(error) = crate::ollama::prepare_sale(&mut payload) {
                let _ = tx.send(Envelope::with_id(&payload.task_id, "error",
                    json!({"code":"JOB_REJECTED","message":error.to_string()})));
                return;
            }
            executor::execute(
                crate::ollama::client(), &crate::ollama::SaleToken(model), payload, &tx,
                Some(sink.as_ref()), &verifier, cancel,
            ).await;
            return;
        }
        if payload.upstream.provider == "kiro" {
            crate::kiro::execute(
                tokens.as_ref(),
                payload,
                &tx,
                sink.as_ref(),
                &verifier,
                cancel,
            )
            .await;
            return;
        }
        executor::execute(
            &asale_client_core::http::upstream(),
            tokens.as_ref(),
            payload,
            &tx,
            Some(sink.as_ref()),
            &verifier,
            cancel,
        )
        .await;
    });
    let mut had_terminal = false;
    let mut bytes_in = 0u64;
    let mut http_status = None;
    let mut usage_known = false;
    let mut tracker = Vec::new();
    while let Some(mut event) = rx.recv().await {
        if matches!(event.msg_type.as_str(), "http_response" | "stream_start") {
            http_status = event.payload["status"].as_u64().and_then(|value| u16::try_from(value).ok());
            if let Some(flight) = &flight {
                flight.receiving();
            }
        }
        if event.msg_type == "stream_chunk" {
            if let Some(raw) = event.payload["data_b64"]
                .as_str()
                .and_then(|s| B64.decode(s).ok())
            {
                bytes_in += raw.len() as u64;
                // Inspect usage across chunk boundaries without retaining a conversation.
                tracker.extend_from_slice(&raw);
                if chunk_has_usage(&tracker) {
                    usage_known = true;
                }
                if tracker.len() > 64 {
                    let from = tracker.len() - 64;
                    tracker = tracker[from..].to_vec();
                }
            }
        }
        if event.msg_type == "http_response" {
            if let Some(raw) = event.payload["body_b64"]
                .as_str()
                .and_then(|s| B64.decode(s).ok())
            {
                bytes_in += raw.len() as u64;
                usage_known = body_has_usage(&raw);
            }
        }
        if matches!(event.msg_type.as_str(), "stream_end" | "http_response") {
            event.payload["usage_known"] = json!(usage_known);
            had_terminal = true;
        }
        if out.send(event).await.is_err() {
            break;
        }
    }
    let _ = worker.await;
    if !had_terminal {
        // The core records partial usage on cancellation but emits no stream_end.
        // Reconcile from that record, or explicitly leave the GW reservation for review.
        let record = app
            .records
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .rev()
            .find(|r| r.id == id)
            .cloned();
        if let Some(r) = record {
            let event = Envelope::with_id(
                &id,
                "completion",
                json!({"usage":{"input_tokens":r.input_tokens,"output_tokens":r.output_tokens,"cache_read_tokens":r.cache_tokens,"cache_write_tokens":0},"usage_known":usage_known}),
            );
            let _ = out.send(event).await;
        }
    }
    {
        let _guard = app.mutation.lock().await;
        let encoded = {
            let mut records = app.records.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(record) = records.iter_mut().rev().find(|record| record.id == id) {
                record.upstream_bytes_in = bytes_in;
                record.http_status = http_status;
                record.failure_at = match (record.status.as_str(), http_status) {
                    ("stream_error", _) => Some(FailureAt::ModelRoute),
                    ("upstream_error", Some(400..=599)) => Some(FailureAt::Model),
                    _ => None,
                };
                let detail = record.clone();
                serde_json::to_string(&*records).ok().map(|raw| (raw, detail))
            } else {
                None
            }
        };
        if let Some((raw, detail)) = encoded {
            if let Err(error) = crate::token_usage::update_detail(&app.store.pool, &detail, &raw).await {
                tracing::error!("record persistence failed: {error}");
            }
        }
    }
    drop(flight);
    let mut runtime = app.runtime.write().await;
    runtime.active = runtime.active.saturating_sub(1);
}

fn has_non_empty_object_field(bytes: &[u8], key: &[u8]) -> bool {
    if bytes.len() < key.len() + 3 {
        return false;
    }
    let mut idx = 0;
    while idx + key.len() <= bytes.len() {
        let Some(rel) = bytes[idx..].windows(key.len()).position(|w| w == key) else {
            break;
        };
        let mut pos = idx + rel + key.len();
        while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
            pos += 1;
        }
        if pos < bytes.len() && bytes[pos] == b':' {
            pos += 1;
            while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
                pos += 1;
            }
            if pos < bytes.len() && bytes[pos] == b'{' {
                pos += 1;
                while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
                    pos += 1;
                }
                if pos < bytes.len() && bytes[pos] != b'}' {
                    return true;
                }
            }
        }
        idx = idx + rel + 1;
    }
    false
}

pub(crate) fn chunk_has_usage(bytes: &[u8]) -> bool {
    has_non_empty_object_field(bytes, b"\"usage\"")
        || has_non_empty_object_field(bytes, b"\"usageMetadata\"")
}

fn is_non_empty_object(v: Option<&Value>) -> bool {
    v.and_then(Value::as_object).is_some_and(|obj| !obj.is_empty())
}

pub(crate) fn body_has_usage(raw: &[u8]) -> bool {
    serde_json::from_slice::<Value>(raw).ok().is_some_and(|v| {
        is_non_empty_object(v.get("usage"))
            || is_non_empty_object(v.get("usageMetadata"))
            || is_non_empty_object(v.pointer("/response/usage"))
            || is_non_empty_object(v.pointer("/response/usageMetadata"))
            || is_non_empty_object(v.pointer("/message/usage"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunk_has_usage_rejects_null_and_empty_usage_objects() {
        assert!(!chunk_has_usage(
            br#"data:{"type":"response.created","response":{"id":"r1","usage":null}}"#
        ));
        assert!(!chunk_has_usage(
            br#"data:{"type":"response.created","response":{"id":"r1","usage": null}}"#
        ));
        assert!(!chunk_has_usage(
            br#"data:{"usageMetadata": null, "candidates": []}"#
        ));
        assert!(!chunk_has_usage(br#"data:{"usage": {}}"#));
        assert!(chunk_has_usage(
            br#"data:{"type":"response.completed","response":{"usage":{"input_tokens":12,"output_tokens":5}}}"#
        ));
        assert!(chunk_has_usage(
            br#"data:{"usageMetadata": {"promptTokenCount": 9, "candidatesTokenCount": 3}}"#
        ));
    }
}
