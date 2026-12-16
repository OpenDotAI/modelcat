use super::cat_catalog::{discover_cat_models, resolve_cat_platform_key};
use super::claude;
use super::forward::failure;
use super::probe_providers::{run_protocol_probe, ProbeOutcome, ProbeReportCtx};
use super::storage::{egress_mode_str, find_by_id, redact_proxy_url};
use super::types::{Connection, Protocol};
use crate::{
    net_policy::{EgressMode, ProxyClientCache},
    state::App,
};
use anyhow::Result;
use axum::{
    body::Bytes,
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::json;
use std::{sync::Arc, time::Instant};

#[derive(Default, Deserialize)]
pub(crate) struct TestConnectionInput {
    #[serde(default)]
    pub(crate) model: Option<String>,
    #[serde(default)]
    pub(crate) check_ip: Option<bool>,
    #[serde(default)]
    pub(crate) skip_inference: Option<bool>,
    #[serde(default)]
    pub(crate) ip_probe_url: Option<String>,
}

pub(super) fn pick_probe_model(
    conn: &Connection,
    explicit_model: Option<&str>,
    pricing: Option<&crate::pricing::Catalog>,
) -> Option<String> {
    if let Some(explicit) = explicit_model
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.trim_start_matches("models/").to_owned())
    {
        return Some(explicit);
    }
    if let (Some(provider), Some(catalog)) = (conn.official_catalog_provider(), pricing) {
        let filtered = catalog.filter_and_sort_official_models(provider, conn.models.clone());
        if let Some(first) = filtered.into_iter().next() {
            return Some(first);
        }
    }
    conn.models.first().cloned()
}

/// Single-account targeted diagnostic probe (`POST /api/connections/:id/test`).
/// Bypasses `ConnectionPool` rotation, strictly uses `app.proxy_clients.client_for`
/// (fail-closed, AB-2), optionally probes egress IP, verifies token/project, and
/// optionally executes a minimal inference ping reporting TTFT & status diagnostics.
pub(crate) async fn test_connection(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    raw_body: Bytes,
) -> Response {
    let input: TestConnectionInput = if raw_body.trim_ascii().is_empty() {
        TestConnectionInput::default()
    } else {
        match serde_json::from_slice(&raw_body) {
            Ok(v) => v,
            Err(err) => return failure(StatusCode::BAD_REQUEST, format!("请求体 JSON 无效：{err}")),
        }
    };

    let mut conn = match find_by_id(&id) {
        Ok(c) => c,
        Err(_) => return failure(StatusCode::NOT_FOUND, "未找到该来源"),
    };

    let started = Instant::now();
    // Refresh Claude OAuth BEFORE resolving egress proxy/client so fresh credentials and any
    // updated network_policy are consistently applied across IP probe and inference test.
    let mut claude_pre_refresh: Option<Result<()>> = None;
    if conn.protocol == Protocol::Messages && conn.is_claude_oauth() && conn.claude_oauth.is_some() {
        let endpoints = app.claude_oauth_endpoints().await;
        match claude::ensure_fresh(&app, &conn.id, None, &endpoints).await {
            Ok(fresh) => {
                conn = fresh;
                claude_pre_refresh = Some(Ok(()));
            }
            Err(err) => {
                claude_pre_refresh = Some(Err(err));
            }
        }
    }

    let now_ts = crate::state::now();
    let egress_mode = egress_mode_str(&conn.network_policy.mode);
    let strict_egress_lock = conn.network_policy.strict_egress_lock;

    let pricing_catalog = if conn.official_catalog_provider().is_some() {
        Some(crate::pricing::ensure_hydrated(&app).await)
    } else {
        None
    };
    let model_tested = pick_probe_model(
        &conn,
        input.model.as_deref(),
        pricing_catalog.as_ref(),
    );

    let acct_state = app.connection_pool.account_state(&conn.id);
    let cooldown_until: Option<i64> = acct_state.as_ref().and_then(|a| {
        let acct_cd = a.account_cooldown_until.filter(|t| *t > now_ts);
        let lane_cd = model_tested
            .as_deref()
            .and_then(|m| a.lanes.get(m))
            .and_then(|l| l.cooldown_until.filter(|t| *t > now_ts))
            .or_else(|| {
                a.lanes
                    .values()
                    .filter_map(|l| l.cooldown_until.filter(|t| *t > now_ts))
                    .min()
            });
        match (acct_cd, lane_cd) {
            (Some(x), Some(y)) => Some(x.max(y)),
            (x, y) => x.or(y),
        }
    });
    let retry_after_secs: Option<i64> = cooldown_until.map(|t| (t - now_ts).max(1));

    let conn_id = conn.id.clone();
    let conn_label = conn.label.clone();
    let conn_protocol_str = conn.protocol.as_str();

    let mut proxy_ok: Option<bool> = None;
    let mut egress_ip: Option<String> = None;
    let mut proxy_latency_ms: Option<u64> = None;
    let token_expires_at: Option<i64> = conn
        .antigravity
        .as_ref()
        .map(|c| c.expires_at)
        .or_else(|| conn.claude_oauth.as_ref().map(|c| c.expires_at))
        .or_else(|| conn.oauth.as_ref().map(|c| c.expires_at()));
    let project: Option<String> = conn.antigravity.as_ref().and_then(|c| c.project.clone());
    let http_status: Option<u16> = None;
    let ttft_ms: Option<u64> = None;
    let ok = false;
    let error_msg: Option<String> = None;

    let cfg = app.config.read().await.clone();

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

    // Step 1: Resolve strict per-account proxy client (fail-closed, AB-2), including CatRelay bridge.
    if conn.protocol == Protocol::CatPlatform {
        // Read-only catalog discovery probe — NEVER executes paid inference tokens!
        let req_start = Instant::now();
        let api_key = match resolve_cat_platform_key(&app, &conn, &cfg, None).await {
            Ok(k) => k,
            Err(err) => {
                return build_report(
                    false,
                    "auth_expired",
                    None,
                    None,
                    None,
                    None,
                    Some(false),
                    None,
                    None,
                    None,
                    None,
                    None,
                    cooldown_until,
                    retry_after_secs,
                    Some(err.to_string()),
                );
            }
        };
        return match discover_cat_models(&conn.base, &api_key).await {
            Ok((models, code)) => build_report(
                true,
                "healthy",
                None,
                Some(true),
                None,
                None,
                Some(true),
                None,
                None,
                Some(format!("已发现 {} 个模型（只读）", models.len())),
                Some(code),
                Some(req_start.elapsed().as_millis() as u64),
                cooldown_until,
                retry_after_secs,
                None,
            ),
            Err(err) => {
                let msg = err.to_string();
                let is_auth = msg.contains("HTTP 401") || msg.contains("HTTP 403") || msg.contains("拒绝");
                build_report(
                    false,
                    if is_auth { "auth_expired" } else { "upstream_error" },
                    None,
                    Some(!is_auth),
                    None,
                    None,
                    Some(!is_auth),
                    None,
                    None,
                    None,
                    None,
                    Some(req_start.elapsed().as_millis() as u64),
                    cooldown_until,
                    retry_after_secs,
                    Some(msg),
                )
            }
        };
    }

    if let Some(Err(err)) = claude_pre_refresh {
        let msg = format!("{err:#}");
        let is_auth = claude::is_auth_refresh_error(&err);
        let preview_proxy = match &conn.network_policy.mode {
            EgressMode::CatRelay {
                gateway_url,
                region,
                ..
            } => Some(match region.as_deref().filter(|s| !s.is_empty()) {
                Some(r) => format!("固定出口：{gateway_url} ({r})"),
                None => format!("固定出口：{gateway_url}"),
            }),
            EgressMode::DedicatedProxy { proxy_url } => Some(redact_proxy_url(proxy_url)),
            _ => None,
        };
        return build_report(
            false,
            if is_auth {
                "auth_expired"
            } else {
                "proxy_unreachable"
            },
            preview_proxy,
            if is_auth { None } else { Some(false) },
            None,
            None,
            Some(false),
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

    let resolved_proxy = match app
        .resolve_effective_proxy_url(&conn.network_policy, &cfg)
        .await
    {
        Ok(p) => p,
        Err(err) => {
            let status = if matches!(err, crate::net_policy::EgressError::CatRelayBridgeFailed(_)) {
                "proxy_unreachable"
            } else {
                "proxy_misconfigured"
            };
            return build_report(
                false,
                status,
                None,
                Some(false),
                None,
                None,
                None,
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
    let egress_proxy: Option<String> = match &conn.network_policy.mode {
        EgressMode::CatRelay {
            gateway_url,
            region,
            ..
        } => Some(match region.as_deref().filter(|s| !s.is_empty()) {
            Some(r) => format!("固定出口：{gateway_url} ({r})"),
            None => format!("固定出口：{gateway_url}"),
        }),
        _ => resolved_proxy.as_deref().map(redact_proxy_url),
    };

    let http = match app
        .proxy_clients
        .client_for_resolved(resolved_proxy, false, true)
    {
        Ok(c) => c,
        Err(err) => {
            return build_report(
                false,
                "proxy_misconfigured",
                egress_proxy,
                Some(false),
                None,
                None,
                None,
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

    // Step 2: Optional egress IP probe strictly through `http`.
    let probe_url = input
        .ip_probe_url
        .as_deref()
        .or(conn.network_policy.ip_probe_url.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if input.check_ip != Some(false) {
        if let Some(url) = probe_url {
            match ProxyClientCache::probe_egress_ip(&http, url).await {
                Ok((ip, lat_ms)) => {
                    egress_ip = Some(ip);
                    proxy_latency_ms = Some(lat_ms);
                    proxy_ok = Some(true);
                }
                Err(err) => {
                    return build_report(
                        false,
                        "proxy_unreachable",
                        egress_proxy,
                        Some(false),
                        None,
                        None,
                        None,
                        token_expires_at,
                        project,
                        model_tested,
                        None,
                        None,
                        cooldown_until,
                        retry_after_secs,
                        Some(format!("代理不可达或出口 IP 探测失败：{err}")),
                    );
                }
            }
        }
    }

    // Step 3: Protocol-specific credential / project / inference probe.
    let skip_inference = input.skip_inference == Some(true);
    let ctx = ProbeReportCtx {
        conn_id,
        conn_label,
        conn_protocol_str,
        egress_mode,
        strict_egress_lock,
        egress_proxy,
        egress_ip,
        proxy_latency_ms,
        started,
    };
    let outcome = ProbeOutcome {
        proxy_ok,
        token_expires_at,
        project,
        model_tested,
        http_status,
        ttft_ms,
        ok,
        error_msg,
        cooldown_until,
        retry_after_secs,
    };
    run_protocol_probe(
        &app,
        conn,
        http,
        skip_inference,
        ctx,
        outcome,
    )
    .await
}
