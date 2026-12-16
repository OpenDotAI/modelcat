use super::auth::error;
#[cfg(not(test))]
use super::terminal_api::spawn_egress_proxy_warmup;
use crate::{
    connections,
    config::{Binding, Config},
    keychain,
    state::App,
};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::sync::Arc;

pub(super) async fn cat_relay_config_view(app: &App) -> Value {
    let cfg = app.config.read().await.clone();
    let binding = app.binding.read().await.clone();
    let (effective_gateway_url, token, token_source) = app.resolve_global_cat_relay(&cfg).await;
    let global_key = app
        .global_cat_key_for_origin(&effective_gateway_url, &effective_gateway_url)
        .ok()
        .flatten();
    let has_api_key = global_key.is_some();
    let has_quick_bind_credential = if has_api_key {
        true
    } else {
        let mut found = false;
        if let Ok(saved_conns) = connections::saved() {
            for conn in saved_conns {
                if !conn.enabled || conn.protocol != connections::Protocol::CatPlatform {
                    continue;
                }
                if crate::cat_relay::validate_gateway_url(&conn.base).is_err() {
                    continue;
                }
                if let Ok(k) = connections::resolve_cat_platform_key(app, &conn, &cfg, None).await {
                    if !k.trim().is_empty() {
                        found = true;
                        break;
                    }
                }
            }
        }
        found
    };
    let api_key_masked = global_key
        .as_deref()
        .and_then(crate::cat_relay::mask_api_key);
    let bound_gateway = binding
        .as_ref()
        .and_then(|b| crate::cat_relay::validate_gateway_url(&b.gateway_url).ok())
        .or_else(|| {
            binding
                .as_ref()
                .map(|b| b.gateway_url.trim().to_owned())
                .filter(|s| !s.is_empty())
        });
    let bound = binding.is_some();
    let bound_node_id = binding.as_ref().map(|b| b.node_id.clone());
    let bound_node_name = binding
        .as_ref()
        .and_then(|b| b.node_name.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let runtime_connection = app.runtime.read().await.connection.clone();
    let private_bridge_paused = cfg.private_bridge_paused;
    let private_bridge_enabled_count = connections::private_bridge_enabled_count(app, &cfg).await;
    let (private_bridge_model_count, private_bridge_sample_model, private_bridge_sample_wire) =
        connections::private_bridge_model_summary(app, &cfg).await;
    json!({
        "gateway_url": cfg.cat_relay.gateway_url,
        "effective_gateway_url": effective_gateway_url,
        "has_api_key": has_api_key,
        "has_quick_bind_credential": has_quick_bind_credential,
        "api_key_masked": api_key_masked,
        "using_bound_node": token_source == "bound_node",
        "bound_gateway": bound_gateway,
        "bound": bound,
        "bound_node_id": bound_node_id,
        "bound_node_name": bound_node_name,
        "bound_gateway_url": bound_gateway,
        "runtime_connection": runtime_connection,
        "private_bridge_paused": private_bridge_paused,
        "private_bridge_enabled_count": private_bridge_enabled_count,
        "private_bridge_model_count": private_bridge_model_count,
        "private_bridge_sample_model": private_bridge_sample_model,
        "private_bridge_sample_wire": private_bridge_sample_wire,
        "token_source": token_source,
        "ready": token.is_some(),
    })
}

pub(super) async fn cat_relay_config(State(app): State<Arc<App>>) -> Response {
    Json(cat_relay_config_view(&app).await).into_response()
}

#[derive(serde::Deserialize, Default)]
pub(super) struct CatRelayConfigUpdate {
    pub(super) gateway_url: Option<String>,
    pub(super) api_key: Option<String>,
    #[serde(default)]
    pub(super) clear_api_key: bool,
}

pub(super) async fn save_cat_relay_config(
    State(app): State<Arc<App>>,
    Json(input): Json<CatRelayConfigUpdate>,
) -> Response {
    let _guard = app.mutation.lock().await;
    let cfg = app.config.read().await.clone();
    let binding = app.binding.read().await.clone();
    let old_effective_gw = app.effective_global_cat_gateway(&cfg, binding.as_ref());
    let next_gw_update = if let Some(raw_gw) = input.gateway_url {
        let trimmed = raw_gw.trim();
        let next_gw = if trimmed.is_empty() {
            String::new()
        } else {
            match crate::cat_relay::validate_gateway_url(trimmed) {
                Ok(normalized) => normalized,
                Err(reason) => return error(reason),
            }
        };
        if cfg.cat_relay.gateway_url != next_gw {
            Some(next_gw)
        } else {
            None
        }
    } else {
        None
    };

    let validated_key = if !input.clear_api_key {
        if let Some(raw_key) = input.api_key.as_deref() {
            let trimmed = raw_key.trim();
            if !trimmed.is_empty() {
                match connections::validate_cat_relay_key_input(Some(trimmed)) {
                    Ok(Some(secret)) if !secret.is_empty() => Some(secret),
                    Ok(_) => None,
                    Err(e) => return error(e),
                }
            } else {
                None
            }
        } else {
            None
        }
    } else {
        None
    };

    let mut next_cfg = cfg.clone();
    if let Some(ref next_gw) = next_gw_update {
        next_cfg.cat_relay.gateway_url = next_gw.clone();
    }
    let new_effective_gw = app.effective_global_cat_gateway(&next_cfg, binding.as_ref());
    let effective_gw_changed = old_effective_gw != new_effective_gw;

    let mut changed = false;
    let key_supplied = validated_key.is_some();
    if input.clear_api_key {
        if let Err(e) = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF) {
            return error(format!("无法清除全局 CAT API Key：{e}"));
        }
        let _ = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF);
        changed = true;
        if next_gw_update.is_some() {
            if let Err(e) = app.save_config_locked(next_cfg).await {
                return error(e);
            }
        }
    } else if effective_gw_changed {
        // Fail-closed gateway switch: clear any previous secret and origin BEFORE saving the new
        // gateway config or writing the replacement secret, so no partial failure can ever pair
        // the old key with the new gateway OR the new key with the old gateway (even under
        // legacy missing-origin fallback).
        if let Err(e) = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF) {
            return error(format!("无法清除旧网关的 CAT API Key：{e}"));
        }
        let _ = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF);
        changed = true;

        if next_gw_update.is_some() {
            if let Err(e) = app.save_config_locked(next_cfg).await {
                return error(e);
            }
        }

        if let Some(validated) = validated_key {
            if let Err(e) = keychain::set(
                crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF,
                &new_effective_gw,
            ) {
                return error(format!("无法保存全局 CAT 网关绑定：{e}"));
            }
            if let Err(e) = keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF, &validated) {
                let _ = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF);
                return error(format!("无法保存全局 CAT API Key：{e}"));
            }
        }
    } else {
        if next_gw_update.is_some() {
            if let Err(e) = app.save_config_locked(next_cfg).await {
                return error(e);
            }
            changed = true;
        }
        if let Some(validated) = validated_key {
            if let Err(e) = keychain::set(
                crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF,
                &new_effective_gw,
            ) {
                return error(format!("无法保存全局 CAT 网关绑定：{e}"));
            }
            if let Err(e) = keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF, &validated) {
                return error(format!("无法保存全局 CAT API Key：{e}"));
            }
            changed = true;
        }
    }

    if changed {
        app.shutdown_cat_relays();
    }

    drop(_guard);
    if key_supplied {
        if let Err(err) =
            connections::ensure_default_cat_platform_connection(&app, &new_effective_gw).await
        {
            tracing::warn!(
                error = %err,
                "failed to auto-provision default CAT platform connection"
            );
        }
    }
    #[cfg(not(test))]
    if changed {
        spawn_egress_proxy_warmup(Arc::clone(&app), "cat_relay_saved");
    }
    Json(cat_relay_config_view(&app).await).into_response()
}

#[derive(serde::Deserialize, Default)]
pub(super) struct CatRelayRegionsQuery {
    gateway_url: Option<String>,
}

pub(super) async fn cat_relay_regions(
    State(app): State<Arc<App>>,
    Query(query): Query<CatRelayRegionsQuery>,
) -> Response {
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
                return Json(crate::cat_relay::RelayRegionsResult {
                    ok: false,
                    configured: false,
                    gateway_url: raw.to_owned(),
                    enabled: false,
                    default_region: String::new(),
                    regions: Vec::new(),
                    error: Some(reason),
                })
                .into_response();
            }
        },
        None => default_gateway.clone(),
    };

    // Origin-binding guard: only send `cat_relay.global_key` when `target_gateway` matches
    // the key's bound CAT gateway origin!
    let global_token = app
        .global_cat_key_for_origin(&target_gateway, &default_gateway)
        .ok()
        .flatten();

    let effective_token = match global_token {
        Some(secret) => Some(secret),
        None => {
            let binding = app.binding.read().await.clone();
            binding.and_then(|bound| {
                let matches = crate::cat_relay::validate_gateway_url(&bound.gateway_url)
                    .ok()
                    .as_deref()
                    == Some(target_gateway.as_str());
                let secret = bound.node_secret.trim().to_owned();
                (matches && !secret.is_empty()).then_some(secret)
            })
        }
    };

    let Some(token) = effective_token else {
        return Json(crate::cat_relay::RelayRegionsResult {
            ok: false,
            configured: false,
            gateway_url: target_gateway,
            enabled: false,
            default_region: String::new(),
            regions: Vec::new(),
            error: Some("尚未配置全局 CAT 凭据".to_owned()),
        })
        .into_response();
    };

    let result = crate::cat_relay::fetch_live_regions(&target_gateway, &token).await;
    Json(result).into_response()
}

#[derive(serde::Deserialize, Default)]
pub(super) struct CatPlatformAccountSummaryQuery {
    connection_id: Option<String>,
}

struct CatAccountLocalBridgeSnapshot {
    bound: bool,
    bound_node_id: Option<String>,
    bound_node_name: Option<String>,
    bound_gateway_url: Option<String>,
    runtime_connection: String,
    private_bridge_paused: bool,
    private_bridge_enabled_count: usize,
    private_bridge_model_count: usize,
    private_bridge_sample_model: Option<String>,
    private_bridge_sample_wire: Option<String>,
}

async fn snapshot_local_bridge_state(
    app: &App,
    cfg: &Config,
    binding: Option<&Binding>,
) -> CatAccountLocalBridgeSnapshot {
    let bound = binding.is_some();
    let bound_node_id = binding.map(|b| b.node_id.clone());
    let bound_node_name = binding
        .and_then(|b| b.node_name.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let bound_gateway_url = binding.and_then(|b| {
        crate::cat_relay::validate_gateway_url(&b.gateway_url)
            .ok()
            .or_else(|| {
                let s = b.gateway_url.trim();
                (!s.is_empty()).then(|| s.to_owned())
            })
    });
    let runtime_connection = app.runtime.read().await.connection.clone();
    let private_bridge_paused = cfg.private_bridge_paused;
    let private_bridge_enabled_count = connections::private_bridge_enabled_count(app, cfg).await;
    let (private_bridge_model_count, private_bridge_sample_model, private_bridge_sample_wire) =
        connections::private_bridge_model_summary(app, cfg).await;
    CatAccountLocalBridgeSnapshot {
        bound,
        bound_node_id,
        bound_node_name,
        bound_gateway_url,
        runtime_connection,
        private_bridge_paused,
        private_bridge_enabled_count,
        private_bridge_model_count,
        private_bridge_sample_model,
        private_bridge_sample_wire,
    }
}

pub(super) async fn cat_platform_account_summary(
    State(app): State<Arc<App>>,
    Query(query): Query<CatPlatformAccountSummaryQuery>,
) -> Response {
    // Atomically snapshot (origin, key, local_state) under lock and drop locks BEFORE any network await.
    let (local_bridge, gateway_url, maybe_key, used_global_key) = if let Some(conn_id) = query
        .connection_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let _mut_guard = app.mutation.lock().await;
        let _setup_guard = app.connection_setup.lock().await;
        let cfg = app.config.read().await.clone();
        let binding = app.binding.read().await.clone();
        let local_bridge = snapshot_local_bridge_state(&app, &cfg, binding.as_ref()).await;

        let conn = match connections::find_by_id(conn_id) {
            Ok(c) => c,
            Err(_) => {
                return (
                    StatusCode::NOT_FOUND,
                    Json(json!({"error": "未找到该来源"})),
                )
                    .into_response();
            }
        };
        if conn.protocol != connections::Protocol::CatPlatform {
            return error("此来源不属于 CAT 平台");
        }
        let origin = match crate::cat_relay::validate_gateway_url(&conn.base) {
            Ok(normalized) => normalized,
            Err(reason) => return error(reason),
        };
        let is_global_key = conn.cat_key_mode == connections::CatKeyMode::Global;
        // Skip remote CAT fetch when connection is disabled.
        let key = if conn.enabled {
            // Strictly honors Global vs Override and origin isolation; never falls back to binding.node_secret.
            connections::resolve_cat_platform_key(&app, &conn, &cfg, None)
                .await
                .ok()
        } else {
            None
        };
        (local_bridge, origin, key, is_global_key)
    } else {
        let _mut_guard = app.mutation.lock().await;
        let cfg = app.config.read().await.clone();
        let binding = app.binding.read().await.clone();
        let local_bridge = snapshot_local_bridge_state(&app, &cfg, binding.as_ref()).await;
        let effective_gateway = app.effective_global_cat_gateway(&cfg, binding.as_ref());
        // Strictly uses buyer global key for this origin; NEVER falls back to binding.node_secret.
        let key = app
            .global_cat_key_for_origin(&effective_gateway, &effective_gateway)
            .ok()
            .flatten();
        (local_bridge, effective_gateway, key, true)
    };

    let (configured, remote, models_synced) = if let Some(api_key) = maybe_key {
        let started_gen = app
            .cat_catalog_gen
            .load(std::sync::atomic::Ordering::SeqCst);
        let fetched = connections::fetch_cat_platform_remote_summary(&gateway_url, &api_key)
            .await
            .unwrap_or_else(|e| {
                tracing::warn!(
                    gateway_url = %gateway_url,
                    error = %e,
                    "CAT platform remote summary request setup failed"
                );
                let msg = e.to_string();
                let user_msg = if msg.contains("网关地址") {
                    msg
                } else {
                    "无法连接 CAT 网关，请检查网络或代理设置后重试".to_owned()
                };
                connections::CatPlatformRemoteSummary {
                    currency: "USD".to_owned(),
                    error: Some(user_msg),
                    ..Default::default()
                }
            });
        let synced = if used_global_key {
            if let Some(cat_models) = fetched.models.as_deref() {
                connections::sync_global_cat_platform_models(
                    &app,
                    &gateway_url,
                    &api_key,
                    cat_models,
                    started_gen,
                )
                .await
            } else {
                false
            }
        } else {
            false
        };
        (true, fetched, synced)
    } else {
        (
            false,
            connections::CatPlatformRemoteSummary {
                currency: "USD".to_owned(),
                ..Default::default()
            },
            false,
        )
    };

    Json(json!({
        "configured": configured,
        "gateway_url": gateway_url,
        "display_name": remote.display_name,
        "balance_ok": remote.balance_ok,
        "balance_auth_failed": remote.balance_auth_failed,
        "error": remote.error,
        "balance_usd": remote.balance_usd,
        "remaining_usd": remote.remaining_usd,
        "used_usd": remote.used_usd,
        "total_recharged_usd": remote.total_recharged_usd,
        "unlimited": remote.unlimited,
        "currency": remote.currency,
        "preferences_ok": remote.preferences_ok,
        "allow_paid_fallback": remote.allow_paid_fallback,
        "self_free_count": remote.self_free_count,
        "market_paid_count": remote.market_paid_count,
        "models_synced": models_synced,
        "bound": local_bridge.bound,
        "bound_node_id": local_bridge.bound_node_id,
        "bound_node_name": local_bridge.bound_node_name,
        "bound_gateway_url": local_bridge.bound_gateway_url,
        "runtime_connection": local_bridge.runtime_connection,
        "private_bridge_paused": local_bridge.private_bridge_paused,
        "private_bridge_enabled_count": local_bridge.private_bridge_enabled_count,
        "private_bridge_model_count": local_bridge.private_bridge_model_count,
        "private_bridge_sample_model": local_bridge.private_bridge_sample_model,
        "private_bridge_sample_wire": local_bridge.private_bridge_sample_wire,
    }))
    .into_response()
}
