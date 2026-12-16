use super::auth::error;
use crate::{claude_api, gateway, state::App};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::sync::Arc;

pub(super) async fn import(State(app): State<Arc<App>>, Json(v): Json<Value>) -> Response {
    match app.import_cli(v["provider"].as_str().unwrap_or("")).await {
        Ok(n) => {
            let models = app.discover_models().await.ok();
            Json(json!({"imported":n,"discovery":models})).into_response()
        }
        Err(e) => error(e),
    }
}
pub(super) async fn discover(State(app): State<Arc<App>>) -> Response {
    match app.discover_models().await {
        Ok(v) => Json(v).into_response(),
        Err(e) => error(e),
    }
}
pub(super) async fn import_kiro(State(app): State<Arc<App>>, Json(v): Json<Value>) -> Response {
    match crate::kiro::import(&app, v).await {
        Ok(()) => {
            let _ = app.discover_models().await;
            Json(json!({"ok":true})).into_response()
        }
        Err(e) => error(e),
    }
}
pub(super) async fn account_state(State(app): State<Arc<App>>, Json(v): Json<Value>) -> Response {
    match app
        .set_account_enabled(
            v["provider"].as_str().unwrap_or(""),
            v["id"].as_str().unwrap_or(""),
            v["enabled"].as_bool().unwrap_or(false),
        )
        .await
    {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(e) => error(e),
    }
}
pub(super) async fn oauth_start(State(app): State<Arc<App>>, Json(v): Json<Value>) -> Response {
    let provider = v["provider"].as_str().unwrap_or("");
    match app.begin_oauth(provider).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => error(e),
    }
}
pub(super) async fn oauth_result(State(app): State<Arc<App>>, Path(id): Path<String>) -> Response {
    let mut flows = app.flows.write().await;
    let value = flows
        .get(&id)
        .map(|entry| entry.value.clone())
        .unwrap_or(json!({"status":"missing"}));
    if value["status"] != "pending" {
        flows.remove(&id);
    }
    Json(value).into_response()
}
pub(super) async fn oauth_code(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Json(v): Json<Value>,
) -> Response {
    let Some(code) = crate::oauth::extract_pasted_code(v["code"].as_str().unwrap_or("")) else {
        return error("未找到授权码");
    };
    if let Some(submitter) = app.submitters.read().await.get(&id) {
        if submitter.submit(code) {
            return Json(json!({"ok":true})).into_response();
        }
    }
    error("授权已失效，请重新登录")
}
pub(super) async fn save_quotes(State(app): State<Arc<App>>, Json(edits): Json<Vec<crate::offers::Edit>>) -> Response {
    match crate::offers::save(&app, edits).await {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(e) => error(e),
    }
}
pub(super) async fn submit_quotes(State(app): State<Arc<App>>, Json(selection): Json<Value>) -> Response {
    let selected_models: Option<Vec<String>> = match selection.get("models") {
        None | Some(Value::Null) => None,
        Some(Value::Array(arr)) => {
            let mut out = Vec::with_capacity(arr.len());
            for item in arr {
                let Some(s) = item.as_str() else {
                    return error("models 参数须为字符串数组");
                };
                out.push(s.to_owned());
            }
            Some(out)
        }
        Some(_) => return error("models 参数须为数组"),
    };
    let _batch = app.quote_submission.lock().await;
    let Some(binding) = app.binding.read().await.clone() else { return error("请先绑定节点"); };
    let account = match gateway::bound_account(&binding).await {
        Ok(account) => account,
        Err(err) => return error(format!("无法核对已有报价：{err}")),
    };
    let existing = match account.get("quotes") {
        Some(Value::Array(rows)) => rows.as_slice(),
        Some(Value::Null) => &[],
        _ => return error("无法读取已有报价"),
    };
    let requested_platform_bid = selection["use_platform_bid"].as_bool();
    let mut skipped = 0;
    let target_models: Vec<String> = app
        .config
        .read()
        .await
        .offers
        .iter()
        .filter(|o| {
            o.enabled
                && selected_models
                    .as_ref()
                    .is_none_or(|models| models.iter().any(|m| m == &o.model))
        })
        .map(|o| o.model.clone())
        .collect();
    let mut results = vec![];
    let mut pending = Vec::new();
    let mut blocked: Vec<(String, &'static str)> = Vec::new();
    for target_model in target_models {
        // Re-read current config.offers before each HTTP submission so a concurrent disable
        // can never be overwritten by a stale submit snapshot.
        let Some(o) = app
            .config
            .read()
            .await
            .offers
            .iter()
            .find(|offer| offer.model == target_model && offer.enabled)
            .cloned()
        else {
            continue;
        };
        let meta = match app.market_source_allowed_for_offer(&o).await {
            Ok(meta) => meta,
            Err(err) => {
                blocked.push((o.model.clone(), err.message()));
                continue;
            }
        };
        let use_platform_bid = requested_platform_bid.unwrap_or(o.use_platform_bid);
        let micros = |price: &str| price.parse::<f64>().ok().map(|n| (n * 1e6).round() as i64);
        fn norm_wire(raw: &str) -> &str {
            raw.trim()
        }
        let active = existing.iter().filter(|q| {
            q["node_id"] == binding.node_id
                && q["enabled"].as_bool() != Some(false)
                && q["model"] == o.model
        });
        let existing_uses_platform_bid = |q: &Value| {
            q["use_platform_bid"].as_bool() == Some(true)
                || q["pricing_mode"].as_str() == Some("platform_bid")
        };
        let same_quote = |q: &Value| {
            !existing_uses_platform_bid(q)
                && q["currency"] == binding.currency
                && q["provider"] == o.provider
                && q["upstream_model"] == o.upstream_model
                && norm_wire(q["wire"].as_str().unwrap_or("")) == norm_wire(&o.wire)
                && q["input_micros_per_m"].as_i64() == micros(&o.input_price_per_m)
                && q["output_micros_per_m"].as_i64() == micros(&o.output_price_per_m)
        };
        let same_platform_bid_quote = |q: &Value| {
            q["currency"] == binding.currency
                && q["provider"] == o.provider
                && q["upstream_model"] == o.upstream_model
                && norm_wire(q["wire"].as_str().unwrap_or("")) == norm_wire(&o.wire)
                && existing_uses_platform_bid(q)
                && q["source_kind"].as_str() == Some(meta.source_kind.as_str())
        };
        if !use_platform_bid && active.clone().any(|q| q["approved"] == false && !same_quote(q)) {
            pending.push(o.model.clone());
            continue;
        }
        if active.clone().any(|q| {
            if use_platform_bid {
                same_platform_bid_quote(q)
            } else {
                same_quote(q)
            }
        }) {
            app.clear_pending_quote_disable(&o.model);
            skipped += 1;
            continue;
        }
        match gateway::submit_quote_with_bid(&binding, &o, use_platform_bid, Some(&meta)).await {
            Ok(v) => {
                app.clear_pending_quote_disable(&o.model);
                results.push(v);
            }
            Err(e) => return error(format!("报价 {} 提交失败（已提交 {} 项）：{e}", o.model, results.len())),
        }
    }
    if results.is_empty() && skipped == 0 && pending.is_empty() && !blocked.is_empty() {
        return error(blocked[0].1);
    }
    let blocked_json: Vec<Value> = blocked
        .into_iter()
        .map(|(model, reason)| json!({"model": model, "reason": reason}))
        .collect();
    Json(json!({
        "quotes": results,
        "skipped": skipped,
        "pending_models": pending,
        "blocked": blocked_json,
    }))
    .into_response()
}
pub(super) async fn market_pricing(State(app): State<Arc<App>>) -> Response {
    let Some(binding) = app.binding.read().await.clone() else {
        return Json(json!({"bound": false, "prices": []})).into_response();
    };
    match gateway::market_pricing(&binding).await {
        Ok(mut value) => {
            if let Some(obj) = value.as_object_mut() {
                obj.entry("bound".to_owned()).or_insert(json!(true));
                obj.entry("prices".to_owned()).or_insert(json!([]));
            }
            Json(value).into_response()
        }
        Err(err) => Json(json!({
            "bound": true,
            "offline": true,
            "error": err.to_string(),
            "prices": []
        }))
        .into_response(),
    }
}
pub(super) async fn earnings(State(app): State<Arc<App>>) -> Response {
    let Some(binding) = app.binding.read().await.clone() else {
        return error("请先绑定节点");
    };
    match gateway::bound_account(&binding).await {
        Ok(mut v) => {
            if let Some(obj) = v.as_object_mut() {
                let has_currency = obj
                    .get("currency")
                    .and_then(|c| c.as_str())
                    .is_some_and(|s| !s.trim().is_empty());
                if !has_currency && !binding.currency.trim().is_empty() {
                    obj.insert("currency".into(), json!(binding.currency.trim()));
                }
                let has_withdrawable = obj
                    .get("withdrawable_nanos")
                    .is_some_and(|val| !val.is_null());
                if !has_withdrawable {
                    let pending_nanos = obj
                        .get("pending_nanos")
                        .and_then(|val| val.as_i64())
                        .unwrap_or(0)
                        .max(0);
                    let open_invoice_amount_nanos: i64 = obj
                        .get("invoices")
                        .and_then(|val| val.as_array())
                        .map(|invoices| {
                            invoices
                                .iter()
                                .filter(|inv| {
                                    inv.get("status")
                                        .and_then(|s| s.as_str())
                                        .map(|s| s.trim().to_ascii_lowercase())
                                        .is_some_and(|st| {
                                            matches!(
                                                st.as_str(),
                                                "draft" | "approved" | "pending" | "paying"
                                            )
                                        })
                                })
                                .filter_map(|inv| {
                                    inv.get("amount_nanos").and_then(|val| val.as_i64())
                                })
                                .filter(|&amt| amt > 0)
                                .fold(0_i64, |acc, amt| acc.saturating_add(amt))
                        })
                        .unwrap_or(0);
                    let fallback = pending_nanos
                        .saturating_sub(open_invoice_amount_nanos)
                        .max(0);
                    obj.insert("withdrawable_nanos".into(), json!(fallback));
                }
            }
            Json(v).into_response()
        }
        Err(e)
            if e.downcast_ref::<gateway::GatewayHttpError>()
                .is_some_and(|http_err| http_err.status == 403) =>
        {
            let currency = if binding.currency.trim().is_empty() {
                "USD"
            } else {
                binding.currency.trim()
            };
            Json(json!({
                "private_only": true,
                "currency": currency,
                "pending_nanos": 0,
                "withdrawable_nanos": 0,
                "in_payout_nanos": 0,
                "total_paid_nanos": 0,
                "has_payout_method": false,
                "invoices": [],
                "requests": [],
                "quotes": []
            }))
            .into_response()
        }
        Err(e) => error(e),
    }
}
pub(super) async fn withdraw_earnings(State(app): State<Arc<App>>) -> Response {
    let Some(binding) = app.binding.read().await.clone() else {
        return error("请先绑定卖家节点后再申请提现。");
    };
    match gateway::request_withdrawal(&binding).await {
        Ok(invoice) => (StatusCode::CREATED, Json(invoice)).into_response(),
        Err(e) => {
            if let Some(http_err) = e.downcast_ref::<gateway::GatewayHttpError>() {
                let status = match http_err.status {
                    400 => StatusCode::BAD_REQUEST,
                    404 => StatusCode::NOT_FOUND,
                    409 => StatusCode::CONFLICT,
                    422 => StatusCode::UNPROCESSABLE_ENTITY,
                    s if s >= 500 => StatusCode::BAD_GATEWAY,
                    _ => StatusCode::BAD_REQUEST,
                };
                return (status, Json(json!({ "error": http_err.message }))).into_response();
            }
            error(e)
        }
    }
}
pub(super) async fn proxy_test(State(app): State<Arc<App>>) -> Response {
    let started = std::time::Instant::now();
    match claude_api::check_network(&app).await {
        Ok(status) => Json(json!({
            "reachable": true,
            "http_status": status.as_u16(),
            "elapsed_ms": started.elapsed().as_millis()
        })).into_response(),
        Err(e) => error(e),
    }
}

pub(super) async fn oauth_proxy_test(State(app): State<Arc<App>>) -> Response {
    let config = app.config.read().await.clone();
    match claude_api::check_oauth_network(&config).await {
        Ok((authorization_status, token_status)) => Json(json!({
            "node_reachable":true,
            "metadata_verified":true,
            "authorization_http_status":authorization_status.as_u16(),
            "token_probe_http_status":token_status.as_u16(),
            "proxy_configured":true,
            "browser_route_verified":false,
        })).into_response(),
        Err(e) => error(e),
    }
}
pub(super) async fn pause(State(app): State<Arc<App>>, Json(v): Json<Value>) -> Response {
    let paused = v["paused"].as_bool().unwrap_or(true);
    if app.personal_only && !paused {
        return error("桌面个人版仅支持个人使用，不支持公开接单");
    }
    match app.set_paused(paused).await {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(e) => error(e),
    }
}
pub(super) async fn set_private_bridge_pause(State(app): State<Arc<App>>, Json(v): Json<Value>) -> Response {
    let paused = v["paused"].as_bool().unwrap_or(true);
    match app.set_private_bridge_paused(paused).await {
        Ok(()) => {
            gateway::sync_private_offers_best_effort(Arc::clone(&app));
            Json(json!({"ok": true, "private_bridge_paused": paused})).into_response()
        }
        Err(e) => error(e),
    }
}
#[derive(Default, serde::Deserialize)]
pub(super) struct UpdateCheckQuery {
    #[serde(default)]
    force: bool,
}

#[derive(Default, serde::Deserialize)]
pub(super) struct UpdateApplyRequest {
    #[serde(default)]
    expected_version: Option<String>,
    #[serde(default)]
    expected_sha256: Option<String>,
}

pub(super) async fn update_check(
    State(app): State<Arc<App>>,
    Query(query): Query<UpdateCheckQuery>,
) -> Response {
    let upstream_proxy = app.config.read().await.upstream_proxy.clone();
    let options = crate::updater::CheckOptions {
        upstream_proxy: Some(upstream_proxy),
    };
    let report = app.updater.check(query.force, options).await;
    ([("cache-control", "no-store")], Json(report)).into_response()
}

pub(super) async fn update_apply(State(app): State<Arc<App>>, body: axum::body::Bytes) -> Response {
    let req: UpdateApplyRequest = if body.iter().all(|b| b.is_ascii_whitespace()) {
        UpdateApplyRequest::default()
    } else {
        match serde_json::from_slice(&body) {
            Ok(parsed) => parsed,
            Err(err) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({"error": format!("无效的更新请求体：{err}")})),
                )
                    .into_response();
            }
        }
    };
    let Some(_lock) = app.updater.try_begin_apply() else {
        return (
            StatusCode::CONFLICT,
            Json(json!({"error": "正在下载并安装更新，请稍候"})),
        )
            .into_response();
    };
    let upstream_proxy = app.config.read().await.upstream_proxy.clone();
    let options = crate::updater::ApplyOptions {
        expected_version: req.expected_version,
        expected_sha256: req.expected_sha256,
        verify_codesign: true,
        upstream_proxy: Some(upstream_proxy),
    };
    match crate::updater::apply_update(None, options).await {
        Ok(outcome) => {
            app.updater.invalidate_cache().await;
            let version_label = format!("v{}", outcome.updated_to.trim_start_matches('v'));
            let message = match outcome.restart_target {
                crate::updater::RestartTarget::MacApp(_) => {
                    format!("已更新至 {version_label}，请重启 ModelCat 应用以生效")
                }
                crate::updater::RestartTarget::Binary(_) => {
                    format!("已更新至 {version_label}，请重启 ModelCat 服务以生效")
                }
            };
            Json(json!({
                "ok": true,
                "previous_version": outcome.previous_version,
                "version": outcome.updated_to,
                "restarting": false,
                "message": message
            }))
            .into_response()
        }
        Err(err) if crate::updater::is_update_in_progress_error(&err) => (
            StatusCode::CONFLICT,
            Json(json!({"error": err.to_string()})),
        )
            .into_response(),
        Err(err) => error(err),
    }
}

pub(super) async fn shutdown(State(app): State<Arc<App>>) -> Response {
    app.shutdown_requested.notify_one();
    Json(json!({"draining":true})).into_response()
}

#[derive(serde::Deserialize)]
pub(super) struct ClaudeKey {
    key: String,
    workspace_id: Option<String>,
    base_url: Option<String>,
}

pub(super) async fn connect_claude(State(app): State<Arc<App>>, Json(body): Json<ClaudeKey>) -> Response {
    let _guard = app.claude_setup.lock().await;
    let config = app.config.read().await.clone();
    match claude_api::connect(&config, &body.key, body.workspace_id.as_deref(), body.base_url.as_deref()).await {
        Ok(models) => Json(json!({"models":models})).into_response(),
        Err(e) => error(e),
    }
}

pub(super) async fn disconnect_claude(State(app): State<Arc<App>>) -> Response {
    let _guard = app.claude_setup.lock().await;
    match claude_api::disconnect() {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(e) => error(e),
    }
}

pub(super) async fn recheck_claude(State(app): State<Arc<App>>) -> Response {
    let _guard = app.claude_setup.lock().await;
    let config = app.config.read().await.clone();
    match claude_api::recheck(&config).await {
        Ok(models) => Json(json!({"models":models})).into_response(),
        Err(e) => error(e),
    }
}

pub(super) async fn discover_ollama(Json(body): Json<Value>) -> Response {
    let origin = match crate::ollama::origin(body["origin"].as_str().unwrap_or_default()) {
        Ok(origin) => origin,
        Err(e) => return error(e),
    };
    match crate::ollama::discover(&origin).await {
        Ok(models) => Json(json!({"models":models})).into_response(),
        Err(e) => error(e),
    }
}

pub(super) async fn register_ollama(State(app): State<Arc<App>>, Json(body): Json<Value>) -> Response {
    let origin = match crate::ollama::origin(body["origin"].as_str().unwrap_or_default()) {
        Ok(origin) => origin,
        Err(e) => return error(e),
    };
    let name = body["model"].as_str().unwrap_or_default().to_owned();
    let model = crate::ollama::Model { origin: origin.to_string(), name };
    let model_id = model.id();
    match crate::ollama::register(&app, model).await {
        Ok(()) => Json(json!({"ok":true,"model_id":model_id})).into_response(),
        Err(e) => error(e),
    }
}
