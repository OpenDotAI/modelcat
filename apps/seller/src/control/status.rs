use super::auth::error;
#[cfg(not(test))]
use super::terminal_api::spawn_egress_proxy_warmup;
use crate::{
    claude_api, connections,
    config::Config,
    keychain,
    state::App,
};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(serde::Deserialize, Default)]
pub(super) struct HistoryFilter {
    since: Option<i64>,
    before: Option<i64>,
    source: Option<String>,
    status: Option<String>,
}

pub(super) async fn request_history(State(app): State<Arc<App>>, axum::extract::Query(filter): axum::extract::Query<HistoryFilter>) -> Response {
    use sqlx::Row;
    let result: anyhow::Result<Value> = async {
        let since = filter.since.unwrap_or(0);
        let mut tx = app.store.pool.begin().await?;
        let groups = sqlx::query("SELECT source, count(*) AS n, SUM(status NOT IN ('ok','cancelled')) AS failed FROM request_history WHERE at >= ? GROUP BY source")
            .bind(since).fetch_all(&mut *tx).await?;
        let mut query = sqlx::QueryBuilder::<sqlx::Sqlite>::new("SELECT rowid,payload FROM request_history WHERE at >= ");
        query.push_bind(since);
        if let Some(before) = filter.before {
            query.push(" AND rowid < ").push_bind(before);
        }
        if let Some(source) = filter.source {
            query.push(" AND source = ").push_bind(source);
        }
        match filter.status.as_deref() {
            Some("failed") => { query.push(" AND status NOT IN ('ok','cancelled')"); }
            Some("ok") => { query.push(" AND status = 'ok'"); }
            Some("cancelled") => { query.push(" AND status = 'cancelled'"); }
            _ => {}
        }
        query.push(" ORDER BY rowid DESC LIMIT 51");
        let rows = query.build().fetch_all(&mut *tx).await?;
        let next = (rows.len() > 50).then(|| rows[49].get::<i64,_>("rowid"));
        let mut items = Vec::new();
        for row in rows.iter().take(50) {
            items.push(serde_json::from_str::<Value>(row.get("payload"))?);
        }
        tx.commit().await?;
        let counts: Vec<_> = groups.iter().map(|r| json!({"source":r.get::<String,_>("source"),"count":r.get::<i64,_>("n"),"failed":r.get::<i64,_>("failed")})).collect();
        Ok(json!({"items":items,"next":next,"counts":counts}))
    }.await;
    match result { Ok(data) => Json(data).into_response(), Err(err) => error(err) }
}

pub(super) async fn request_detail(State(app): State<Arc<App>>, Path(id): Path<String>) -> Response {
    match sqlx::query_scalar::<_, String>("SELECT payload FROM request_history WHERE id = ?")
        .bind(id).fetch_optional(&app.store.pool).await {
        Ok(Some(payload)) => ([(axum::http::header::CONTENT_TYPE,"application/json")],payload).into_response(),
        Ok(None) => (StatusCode::NOT_FOUND, Json(json!({"error":"本机未保存这笔请求的明细"}))).into_response(),
        Err(err) => error(err),
    }
}

pub(super) async fn activity(State(app): State<Arc<App>>) -> Json<Value> {
    let runtime = app.runtime.read().await.clone();
    let requests: Vec<_> = app.connection_requests.lock().unwrap_or_else(|e| e.into_inner()).values().cloned().collect();
    let records: Vec<_> = app.records.lock().unwrap_or_else(|e| e.into_inner()).iter().rev()
        .take(24).cloned().collect();
    let local_active = requests.iter().filter(|request| !request.gateway).count();
    Json(json!({"active": runtime.active + local_active, "requests": requests, "recent": records,
        "gateway": {"connection": runtime.connection, "last_error": runtime.last_error,
                    "connecting_since": runtime.connecting_since, "retry_at": runtime.retry_at,
                    "now": crate::state::now()}}))
}

pub(super) async fn token_usage(State(app): State<Arc<App>>, Path(range): Path<String>) -> Response {
    let (window, step) = match range.as_str() {
        "5m" => (300, 60), "1h" => (3600, 60), "24h" => (86400, 900),
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    // Include the current (partial) bucket and whole preceding buckets.
    let now = crate::state::now();
    let end = now / 60 * 60 + 60;
    let start = end - window;
    let rows = sqlx::query_as::<_, (i64,i64,i64,i64,i64)>(
        "SELECT (minute - ?) / ? * ? + ?, SUM(requests), SUM(input), SUM(output), SUM(cache)
         FROM token_minutes WHERE minute >= ? AND minute <= ? GROUP BY 1 ORDER BY 1"
    ).bind(start).bind(step).bind(step).bind(start).bind(start).bind(now).fetch_all(&app.store.pool).await;
    match rows {
        Ok(rows) => Json(json!({"now": now, "start": start, "end": end, "step": step, "rows": rows})).into_response(),
        Err(e) => error(e),
    }
}

pub(super) async fn traffic(State(app): State<Arc<App>>, Path(range): Path<String>) -> Response {
    let window = match range.as_str() {
        "5m" => 300,
        "1h" => 3600,
        "24h" => 86400,
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    let history = app.traffic.read().await;
    let now = crate::state::now();
    let samples = history.rates(now, window);
    let latest = history.latest(now);
    let (total_rx, total_tx) = history.totals();
    Json(json!({
        "now": now,
        "samples": samples,
        "latest": latest,
        "totals": { "rx": total_rx, "tx": total_tx }
    }))
    .into_response()
}

pub(crate) fn claude_view(cfg: &Config) -> Value {
    match claude_api::source() {
        Ok(Some(source)) => json!({"models":source.models,"paused":source.paused(cfg),"workspace_id":source.workspace_id,"base_url":source.base_url}),
        Ok(None) => Value::Null,
        Err(e) => json!({"error":e.to_string()}),
    }
}

pub(super) async fn status(State(app): State<Arc<App>>) -> Response {
    if app.has_pending_quote_disables() && app.binding.read().await.is_some() {
        let retry_app = app.clone();
        tokio::spawn(async move {
            retry_app.flush_pending_quote_disables().await;
        });
    }
    let accounts = if app.vm_workspace { vec![] } else { app.accounts.read().await.clone() };
    let cfg = app.config.read().await.clone();
    let binding = app.binding.read().await.clone();
    let pool = app
        .pool
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .statuses(crate::state::now());
    let records = app
        .records
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let claude = claude_view(&cfg);
    let workspace = app.vm_workspace;
    let saved_connections = connections::saved().unwrap_or_default();
    let connections =
        connections::views_for_app_with_entries(&app, &cfg, &saved_connections, None).await;
    let (pricing, non_chat_filters) = {
        let catalog = app.pricing.read().await;
        let connection_names = connections
            .iter()
            .filter(|c| c["protocol"] != "ollama" && c["protocol"] != "cat_platform" && c["oauth"] != true)
            .filter_map(|c| c["models"].as_array()).flatten().filter_map(|m| m["name"].as_str());
        let names = connection_names.chain(accounts.iter().flat_map(|a| a.models.iter().map(String::as_str)))
            .chain(claude["models"].as_array().into_iter().flatten().filter_map(Value::as_str));
        (catalog.view(names), catalog.non_chat_filters.clone())
    };
    let oauth_market_allowed = app.oauth_market_allowed();
    let local_only_oauth_count = connections
        .iter()
        .filter(|c| {
            matches!(c["source_kind"].as_str(), Some("oauth_claude"))
                || (!oauth_market_allowed
                    && matches!(
                        c["source_kind"].as_str(),
                        Some("oauth_codex" | "oauth_antigravity")
                    ))
        })
        .count();
    let ollama_models: Vec<_> = app.ollama_models.read().await.iter().map(|model| model.id()).collect();
    let candidates = crate::offers::candidates(&cfg, &connections, &claude, workspace, oauth_market_allowed);
    let (local_models, local_aliases) = app
        .local_catalog_with_entries(&cfg, &saved_connections)
        .await;
    let available_models = app
        .available_models_with_entries(&cfg, &saved_connections)
        .await;
    let warmup_status = crate::warmup::status_view(&app, &cfg);
    let codex_conns: Vec<&Value> = connections
        .iter()
        .filter(|c| c["offer_provider"] == "codex" && c["oauth"] == true && c["enabled"] == true)
        .collect();
    let reserved_accounts: Vec<Value> = codex_conns
        .iter()
        .filter(|c| c["market_quota_reserved"] == true)
        .map(|c| {
            json!({
                "id": c["id"],
                "label": c["label"],
                "quota_snapshot": c["quota_snapshot"],
            })
        })
        .collect();
    let observed_count = codex_conns
        .iter()
        .filter(|c| c["quota_snapshot"].is_object())
        .count();
    let max_observed_5h = codex_conns
        .iter()
        .filter_map(|c| c["quota_snapshot"]["primary_used_percent"].as_f64())
        .reduce(f64::max);
    let max_observed_7d = codex_conns
        .iter()
        .filter_map(|c| c["quota_snapshot"]["secondary_used_percent"].as_f64())
        .reduce(f64::max);
    let today_market_tokens = app.today_market_tokens();
    let daily_cap_reached = app.is_daily_market_cap_reached_for(&cfg.quota_guard);
    let quota_guard = json!({
        "enabled": cfg.quota_guard.enabled,
        "max_5h_used_percent": cfg.quota_guard.max_5h_used_percent,
        "max_7d_used_percent": cfg.quota_guard.max_7d_used_percent,
        "monthly_subscription_usd": cfg.quota_guard.monthly_subscription_usd,
        "daily_max_tokens": cfg.quota_guard.daily_max_tokens,
        "today_market_tokens": today_market_tokens,
        "daily_cap_reached": daily_cap_reached,
        "codex_accounts_total": codex_conns.len(),
        "codex_accounts_observed": observed_count,
        "reserved_count": reserved_accounts.len(),
        "reserved_accounts": reserved_accounts,
        "max_observed_5h_used_percent": max_observed_5h,
        "max_observed_7d_used_percent": max_observed_7d,
    });
    let private_bridge_enabled_count =
        connections::private_bridge_enabled_count_from_entries(&app, &cfg, &saved_connections)
            .await;
    Json(json!({"version":env!("CARGO_PKG_VERSION"),"web_assets_etag":super::assets::web_assets_etag(),"scoped_route_prefixes":true,"auto_route_prefix":true,"runtime":app.runtime.read().await.clone(),"config":cfg,"accounts":accounts,"account_status":pool,"records":records,"binding":binding.map(|b|json!({"gateway_url":b.gateway_url,"node_id":b.node_id,"node_name":b.node_name,"currency":b.currency})),"available_models":available_models,"local_models":local_models,"local_aliases":local_aliases,"connections":connections,"quote_candidates":candidates,"oauth_market_allowed":oauth_market_allowed,"local_only_oauth_count":local_only_oauth_count,"reference_prices":pricing,"non_chat_filters":non_chat_filters,"ollama_models":ollama_models,"claude_api":claude,"vm_workspace":workspace,"oauth_preview":workspace&&cfg!(feature="oauth-preview"),"warmup_status":warmup_status,"quota_guard":quota_guard,"private_bridge_enabled_count":private_bridge_enabled_count})).into_response()
}
pub(super) async fn config(State(app): State<Arc<App>>) -> Response {
    Json(json!(app.config.read().await.clone())).into_response()
}
pub(super) async fn save_config(State(app): State<Arc<App>>, Json(mut raw): Json<Value>) -> Response {
    let _guard = app.mutation.lock().await;
    let binding = app.binding.read().await.clone();
    let (prev_cfg, prev_cat_relay, prev_warmup, prev_quota_guard, prev_proxy, prev_private_bridge_paused, prev_enabled_models) = {
        let current = app.config.read().await;
        let enabled_models: std::collections::HashSet<String> = current
            .offers
            .iter()
            .filter(|o| o.enabled)
            .map(|o| o.model.clone())
            .collect();
        (
            current.clone(),
            current.cat_relay.clone(),
            current.warmup.clone(),
            current.quota_guard.clone(),
            current.upstream_proxy.clone(),
            current.private_bridge_paused,
            enabled_models,
        )
    };
    let old_effective_gw = app.effective_global_cat_gateway(&prev_cfg, binding.as_ref());
    let has_explicit_cat_relay = raw.get("cat_relay").is_some_and(|v| !v.is_null());
    let has_explicit_warmup = raw.get("warmup").is_some_and(|v| !v.is_null());
    let has_explicit_quota_guard = raw.get("quota_guard").is_some_and(|v| !v.is_null());
    let has_explicit_private_paused = raw.get("private_bridge_paused").is_some_and(|v| !v.is_null());
    if let Some(obj) = raw.as_object_mut() {
        if !has_explicit_private_paused {
            obj.insert(
                "private_bridge_paused".into(),
                json!(prev_private_bridge_paused),
            );
        }
        if !has_explicit_cat_relay {
            if let Ok(val) = serde_json::to_value(&prev_cat_relay) {
                obj.insert("cat_relay".into(), val);
            }
        }
        if !has_explicit_warmup {
            if let Ok(val) = serde_json::to_value(&prev_warmup) {
                obj.insert("warmup".into(), val);
            }
        }
        if !has_explicit_quota_guard {
            if let Ok(val) = serde_json::to_value(&prev_quota_guard) {
                obj.insert("quota_guard".into(), val);
            }
        } else if let Some(qg_obj) = obj.get_mut("quota_guard").and_then(Value::as_object_mut) {
            if !qg_obj.contains_key("daily_max_tokens") {
                qg_obj.insert("daily_max_tokens".into(), json!(prev_quota_guard.daily_max_tokens));
            }
        }
    }
    if app.personal_only && raw.get("paused").and_then(Value::as_bool) == Some(false) {
        return error("桌面个人版不支持公开接单");
    }
    let mut cfg: Config = match serde_json::from_value(raw) {
        Ok(cfg) => cfg,
        Err(e) => return error(format!("配置格式无效：{e}")),
    };
    if app.personal_only {
        cfg.paused = true;
    }
    if let Err(e) = cfg.validate() {
        return error(e);
    }
    for offer in &mut cfg.offers {
        if !offer.enabled {
            continue;
        }
        match app.market_source_allowed_for_offer(offer).await {
            Ok(meta) => {
                offer.source_kind = meta.source_kind.as_str().to_owned();
            }
            Err(err) if err.is_policy_local_only() => {
                offer.enabled = false;
            }
            Err(_) => {
                // Preserve valid official API offers when their connection or Claude API is
                // only transiently paused/unavailable.
            }
        }
    }
    let next_enabled_models: std::collections::HashSet<String> = cfg
        .offers
        .iter()
        .filter(|o| o.enabled)
        .map(|o| o.model.clone())
        .collect();
    let newly_disabled: Vec<String> = prev_enabled_models
        .into_iter()
        .filter(|m| !next_enabled_models.contains(m))
        .collect();
    cfg.warmup.hours = crate::warmup::normalize_hours(&cfg.warmup.hours);
    let next_cat_relay = cfg.cat_relay.clone();
    let next_proxy = cfg.upstream_proxy.clone();
    let new_effective_gw = app.effective_global_cat_gateway(&cfg, binding.as_ref());
    let effective_gw_changed = old_effective_gw != new_effective_gw;
    let saved = app.save_config_locked(cfg).await;
    if saved.is_ok() && effective_gw_changed {
        let _ = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF);
        let _ = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF);
    }
    let relays_reset = saved.is_ok() && (prev_cat_relay != next_cat_relay || effective_gw_changed);
    if relays_reset {
        app.shutdown_cat_relays();
    }
    drop(_guard);
    match saved {
        Ok(()) => {
            if relays_reset {
                #[cfg(not(test))]
                spawn_egress_proxy_warmup(Arc::clone(&app), "config_saved");
            } else if prev_proxy != next_proxy {
                app.proxy_clients.clear_canaries();
            }
            if prev_proxy != next_proxy {
                app.updater.invalidate_cache().await;
            }
            for model in &next_enabled_models {
                app.clear_pending_quote_disable(model);
            }
            let disable_warnings = app
                .disable_gateway_quotes(newly_disabled, "save_config")
                .await;
            if disable_warnings.is_empty() {
                Json(json!({"ok":true})).into_response()
            } else {
                Json(json!({"ok":true,"disable_warnings":disable_warnings})).into_response()
            }
        }
        Err(e) => error(e),
    }
}

pub(super) async fn run_warmup(State(app): State<Arc<App>>) -> Response {
    let summary = crate::warmup::run_once(&app, "manual").await;
    let cfg = app.config.read().await.clone();
    let mut view = crate::warmup::status_view(&app, &cfg);
    if let Some(obj) = view.as_object_mut() {
        obj.insert("ok".into(), json!(summary.ok));
        obj.insert("result".into(), json!(summary));
    }
    Json(view).into_response()
}
