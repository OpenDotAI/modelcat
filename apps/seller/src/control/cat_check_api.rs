use super::terminal_api::{classify_egress_seat_forbidden, TerminalProxyFailureReason};
use crate::state::App;
use axum::{
    extract::{Query, State},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(serde::Deserialize, Default)]
pub(super) struct CatRelayProfileQuery {
    pub(super) region: Option<String>,
    pub(super) seat_id: Option<String>,
    pub(super) gateway_url: Option<String>,
    #[serde(default)]
    pub(super) fresh: Option<String>,
}

pub(super) fn is_truthy_query_flag(raw: Option<&str>) -> bool {
    raw.map(str::trim).is_some_and(|v| {
        matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes")
    })
}

pub(super) fn no_store_json(body: Value) -> Response {
    ([(axum::http::header::CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

pub(super) async fn cat_relay_profile(
    State(app): State<Arc<App>>,
    Query(query): Query<CatRelayProfileQuery>,
) -> Response {
    use crate::singbox_engine::{
        detect_existing_tun_conflict_async, fetch_egress_profile_with_options, find_singbox_binary,
        EgressAuth, EgressProfileError, EgressProfileOutcome,
    };

    let fresh = is_truthy_query_flag(query.fresh.as_deref());
    let singbox_ready = find_singbox_binary().is_some();
    let tun_conflict = detect_existing_tun_conflict_async().await;
    let start_gen = app.cat_relays.current_generation();
    let cfg = app.config.read().await.clone();
    let (default_gateway, _, _) = app.resolve_global_cat_relay(&cfg).await;

    let target_gateway = match query
        .gateway_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => match crate::cat_relay::validate_gateway_url(raw) {
            Ok(normalized) => normalized,
            Err(reason) => {
                return no_store_json(json!({
                    "ok": false,
                    "mode": "unconfigured",
                    "error": reason,
                    "singbox_ready": singbox_ready,
                    "tun_conflict": tun_conflict,
                }));
            }
        },
        None => default_gateway.clone(),
    };

    let (token, node_id) = match app.resolve_cat_relay_auth(&target_gateway, None, None).await {
        Ok(creds) => creds,
        Err(_) => {
            return no_store_json(json!({
                "ok": false,
                "mode": "unconfigured",
                "error": "未配置 CAT 网关或 CAT API Key",
                "singbox_ready": singbox_ready,
                "tun_conflict": tun_conflict,
            }));
        }
    };

    let token_for_cache = token.clone();
    let auth = match node_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(nid) => EgressAuth::SellerNode {
            node_id: nid.to_owned(),
            node_secret: token,
        },
        None => EgressAuth::Bearer(token),
    };

    let is_default_profile = target_gateway == default_gateway
        && query
            .region
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_none()
        && query
            .seat_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_none();

    match fetch_egress_profile_with_options(
        &target_gateway,
        &auth,
        query.region.as_deref(),
        query.seat_id.as_deref(),
        fresh,
    )
    .await
    {
        Ok(EgressProfileOutcome::AnyTls(p)) => {
            if is_default_profile {
                app.clear_egress_policy_block(start_gen);
            }
            no_store_json(json!({
                "ok": true,
                "mode": "anytls",
                "seat_id": p.seat_id,
                "node_id": p.node_id,
                "region": p.region,
                "ip_type": p.ip_type,
                "tier": p.tier,
                "node_status": p.node_status,
                "server": p.anytls.server,
                "server_port": p.anytls.server_port,
                "quota_bytes": p.quota_bytes,
                "bonus_quota_bytes": p.bonus_quota_bytes,
                "used_bytes": p.used_bytes,
                "bandwidth_mbps": p.bandwidth_mbps,
                "expires_at": p.expires_at,
                "seat_status": p.seat_status,
                "provisioned": p.provisioned,
                "singbox_ready": singbox_ready,
                "tun_conflict": tun_conflict,
            }))
        }
        Ok(EgressProfileOutcome::WssRelayFallback) => {
            if is_default_profile {
                app.clear_egress_policy_block(start_gen);
            }
            no_store_json(json!({
                "ok": true,
                "mode": "wss_relay",
                "singbox_ready": singbox_ready,
                "tun_conflict": tun_conflict,
            }))
        }
        Err(EgressProfileError::NodeUnavailable { code, message }) => {
            app.cat_relays.invalidate_region(
                &target_gateway,
                &token_for_cache,
                query.region.as_deref(),
            );
            app.proxy_clients.clear_canaries();
            let error_code = if code.trim().is_empty() {
                "egress_node_unavailable"
            } else {
                code.as_str()
            };
            tracing::warn!(error_code = %error_code, detail = %message, "CAT egress profile node unavailable");
            let user_error = crate::cat_relay::sanitize_egress_user_error(&message);
            if is_default_profile {
                app.set_egress_policy_block(
                    start_gen,
                    TerminalProxyFailureReason::NodeOffline.as_str(),
                    &user_error,
                );
            }
            no_store_json(json!({
                "ok": false,
                "mode": "offline",
                "error_code": error_code,
                "error": user_error,
                "singbox_ready": singbox_ready,
                "tun_conflict": tun_conflict,
            }))
        }
        Err(EgressProfileError::SeatForbidden { code, message, .. }) => {
            if let Ok(Some(ref sid)) =
                crate::cat_relay::normalize_seat_id(query.seat_id.as_deref())
            {
                app.cat_relays
                    .invalidate_seat(&target_gateway, &token_for_cache, sid);
            } else {
                app.cat_relays.invalidate_region(
                    &target_gateway,
                    &token_for_cache,
                    query.region.as_deref(),
                );
            }
            app.proxy_clients.clear_canaries();
            tracing::warn!(
                error_code = code.as_deref().unwrap_or("seat_forbidden"),
                detail = %message,
                "CAT egress profile seat forbidden"
            );
            if is_default_profile {
                let reason = classify_egress_seat_forbidden(code.as_deref(), &message);
                app.set_egress_policy_block(start_gen, reason.as_str(), &message);
            }
            no_store_json(json!({
                "ok": false,
                "mode": "suspended",
                "error_code": code,
                "error": message,
                "singbox_ready": singbox_ready,
                "tun_conflict": tun_conflict,
            }))
        }
        Err(err @ EgressProfileError::AuthFailed { .. }) => {
            tracing::warn!(detail = %err, "CAT egress profile auth failed");
            app.cat_relays
                .invalidate_region(&target_gateway, &token_for_cache, None);
            app.proxy_clients.clear_canaries();
            no_store_json(json!({
                "ok": false,
                "mode": "error",
                "error": crate::cat_relay::sanitize_egress_user_error(&err.to_string()),
                "singbox_ready": singbox_ready,
                "tun_conflict": tun_conflict,
            }))
        }
        Err(other) => {
            tracing::warn!(detail = %other, "CAT egress profile probe failed");
            no_store_json(json!({
                "ok": false,
                "mode": "error",
                "error": crate::cat_relay::sanitize_egress_user_error(&other.to_string()),
                "singbox_ready": singbox_ready,
                "tun_conflict": tun_conflict,
            }))
        }
    }
}

#[derive(serde::Deserialize, Default)]
pub(super) struct CatRelayCheckInput {
    pub(super) region: Option<String>,
    pub(super) seat_id: Option<String>,
    pub(super) gateway_url: Option<String>,
}

pub(super) async fn cat_relay_check(
    State(app): State<Arc<App>>,
    body: Option<Json<CatRelayCheckInput>>,
) -> Response {
    use crate::singbox_engine::detect_existing_tun_conflict_async;

    let input = body.map(|Json(v)| v).unwrap_or_default();
    let tun_conflict = detect_existing_tun_conflict_async().await;
    let cfg = app.config.read().await.clone();
    let (default_gateway, _, _) = app.resolve_global_cat_relay(&cfg).await;

    let target_gateway = match input
        .gateway_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => match crate::cat_relay::validate_gateway_url(raw) {
            Ok(normalized) => normalized,
            Err(reason) => {
                return Json(json!({
                    "ok": false,
                    "error": reason,
                    "tun_conflict": tun_conflict,
                }))
                .into_response();
            }
        },
        None => default_gateway,
    };

    let normalized_region = match crate::cat_relay::normalize_region(input.region.as_deref()) {
        Ok(r) => r,
        Err(reason) => {
            return Json(json!({
                "ok": false,
                "error": reason,
                "tun_conflict": tun_conflict,
            }))
            .into_response();
        }
    };

    let normalized_seat_id = match crate::cat_relay::normalize_seat_id(input.seat_id.as_deref()) {
        Ok(sid) => sid,
        Err(reason) => {
            return Json(json!({
                "ok": false,
                "error": reason,
                "tun_conflict": tun_conflict,
            }))
            .into_response();
        }
    };

    let (token, node_id) = match app.resolve_cat_relay_auth(&target_gateway, None, None).await {
        Ok(creds) => creds,
        Err(_) => {
            return Json(json!({
                "ok": false,
                "mode": "unconfigured",
                "error": "未配置 CAT 网关或 CAT API Key",
                "tun_conflict": tun_conflict,
            }))
            .into_response();
        }
    };

    let proxy_url = match app
        .cat_relays
        .ensure_proxy_with_node_and_seat_fresh_detailed(
            &target_gateway,
            &token,
            normalized_region.as_deref(),
            normalized_seat_id.as_deref(),
            None,
            node_id.as_deref(),
        )
        .await
    {
        Ok(url) => url,
        Err(crate::cat_relay::EnsureProxyError::SeatForbidden { code, message }) => {
            tracing::warn!(
                error_code = code.as_deref().unwrap_or("seat_forbidden"),
                detail = %message,
                "CAT relay check blocked by seat policy"
            );
            app.proxy_clients.clear_canaries();
            return Json(json!({
                "ok": false,
                "mode": "suspended",
                "error_code": code,
                "error": message,
                "tun_conflict": tun_conflict,
            }))
            .into_response();
        }
        Err(crate::cat_relay::EnsureProxyError::NodeUnavailable { code, message }) => {
            let error_code = if code.trim().is_empty() {
                "egress_node_unavailable"
            } else {
                code.as_str()
            };
            let clean_msg = crate::cat_relay::sanitize_egress_user_error(&message);
            tracing::warn!(
                error_code = %error_code,
                detail = %message,
                "CAT relay check blocked because assigned egress node is unavailable"
            );
            app.proxy_clients.clear_canaries();
            return Json(json!({
                "ok": false,
                "mode": "offline",
                "error_code": error_code,
                "error": format!("CAT 专属出口节点离线（{error_code}）：{clean_msg}"),
                "tun_conflict": tun_conflict,
            }))
            .into_response();
        }
        Err(crate::cat_relay::EnsureProxyError::AuthFailed { status, message }) => {
            tracing::warn!(
                status,
                detail = %message,
                "CAT relay check failed authentication"
            );
            app.proxy_clients.clear_canaries();
            return Json(json!({
                "ok": false,
                "mode": "error",
                "error": crate::cat_relay::sanitize_egress_user_error(&format!(
                    "CAT 出口配置鉴权失败（HTTP {status}）：{message}"
                )),
                "tun_conflict": tun_conflict,
            }))
            .into_response();
        }
        Err(crate::cat_relay::EnsureProxyError::Other(err)) => {
            tracing::warn!(detail = %err, "CAT relay check failed to establish egress proxy");
            app.proxy_clients.clear_canaries();
            return Json(json!({
                "ok": false,
                "error": crate::cat_relay::sanitize_egress_user_error(&err),
                "tun_conflict": tun_conflict,
            }))
            .into_response();
        }
    };

    let mode = if app.cat_relays.is_anytls_proxy_url(&proxy_url) {
        "anytls"
    } else {
        "wss_relay"
    };

    let client = match app
        .proxy_clients
        .client_for_resolved(Some(proxy_url.clone()), false, true)
    {
        Ok(c) => c,
        Err(err) => {
            return Json(json!({
                "ok": false,
                "mode": mode,
                "error": err.to_string(),
                "tun_conflict": tun_conflict,
            }))
            .into_response();
        }
    };

    let policy = crate::net_policy::AccountNetworkPolicy {
        mode: crate::net_policy::EgressMode::CatRelay {
            gateway_url: target_gateway,
            region: normalized_region.clone(),
            account_slot: None,
            auth_key_ref: None,
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };

    let started = std::time::Instant::now();
    match app
        .proxy_clients
        .verify_egress_canary_fresh(
            &policy,
            &client,
            "cat-relay-check",
            "https://www.cloudflare.com/cdn-cgi/trace",
            Some(&proxy_url),
            normalized_region.as_deref(),
            None,
        )
        .await
    {
        Ok(Some(canary)) => Json(json!({
            "ok": true,
            "mode": mode,
            "egress_ip": canary.ip,
            "egress_loc": canary.loc,
            "latency_ms": started.elapsed().as_millis() as u64,
            "tun_conflict": tun_conflict,
        }))
        .into_response(),
        Ok(None) => Json(json!({
            "ok": false,
            "mode": mode,
            "error": "出口探测未返回有效结果",
            "tun_conflict": tun_conflict,
        }))
        .into_response(),
        Err(err) => {
            tracing::warn!(detail = %err, "CAT relay check canary failed");
            Json(json!({
                "ok": false,
                "mode": mode,
                "error": crate::cat_relay::sanitize_egress_user_error(&err),
                "tun_conflict": tun_conflict,
            }))
            .into_response()
        }
    }
}
