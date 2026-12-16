use super::cat_client::{
    cat_platform_client, cat_platform_client_ipv4, cat_platform_key_ref, normalize_cat_wire,
    send_cat_platform_request_with_ipv4_fallback,
};
use super::storage::{persist, saved};
use super::types::{
    CatKeyMode, CatModel, CatModelSource, Connection, Protocol, MAX_CATALOG_BYTES,
};
use axum::http::{header, StatusCode};
use futures_util::StreamExt;
use crate::{
    config::Config,
    keychain,
    state::{App, UseKind},
};
use anyhow::{anyhow, ensure, Context, Result};
use serde_json::Value;
use std::time::Duration;

pub(crate) async fn sync_global_cat_platform_models(
    app: &App,
    gateway_origin: &str,
    fetched_api_key: &str,
    cat_models: &[CatModel],
    started_gen: u64,
) -> bool {
    let Ok(normalized_origin) = crate::cat_relay::validate_gateway_url(gateway_origin) else {
        return false;
    };
    let _guard = app.connection_setup.lock().await;
    if app
        .cat_catalog_gen
        .load(std::sync::atomic::Ordering::SeqCst)
        != started_gen
    {
        return false;
    }
    let cfg = app.config.read().await.clone();
    let (effective_gateway, _, _) = app.resolve_global_cat_relay(&cfg).await;
    if effective_gateway != normalized_origin {
        return false;
    }
    let current_global_key = app
        .global_cat_key_for_origin(&normalized_origin, &effective_gateway)
        .ok()
        .flatten();
    if current_global_key.as_deref() != Some(fetched_api_key) {
        return false;
    }
    let Ok(mut entries) = saved() else {
        return false;
    };
    let next_models: Vec<String> = cat_models.iter().map(|m| m.model.clone()).collect();
    let mut changed = false;
    for entry in &mut entries {
        if entry.protocol != Protocol::CatPlatform
            || !entry.enabled
            || entry.cat_key_mode != CatKeyMode::Global
        {
            continue;
        }
        let Ok(entry_origin) = crate::cat_relay::validate_gateway_url(&entry.base) else {
            continue;
        };
        if entry_origin != normalized_origin {
            continue;
        }
        if entry.cat_models != cat_models || entry.models != next_models {
            entry.models = next_models.clone();
            entry.cat_models = cat_models.to_vec();
            changed = true;
        }
    }
    if changed {
        if let Err(err) = persist(&entries) {
            tracing::warn!(
                gateway = %normalized_origin,
                error = %err,
                "failed to persist synced global CAT platform models"
            );
            return false;
        }
        app.cat_catalog_gen
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
    changed
}

pub(crate) fn cat_model_use_kind(model: &CatModel) -> UseKind {
    match model.source {
        CatModelSource::SelfFree => UseKind::CatBuyerSelfFree,
        CatModelSource::MarketPaid => UseKind::CatBuyerMarketPaid,
    }
}

pub(crate) async fn resolve_cat_platform_key(
    app: &App,
    conn: &Connection,
    config: &Config,
    override_input: Option<&str>,
) -> Result<String> {
    let origin = crate::cat_relay::validate_gateway_url(&conn.base)
        .map_err(anyhow::Error::msg)?;
    match conn.cat_key_mode {
        CatKeyMode::Global => {
            let (effective_gateway, _, _) = app.resolve_global_cat_relay(config).await;
            ensure!(
                origin == effective_gateway,
                "全局 CAT API Key 仅限已配置的 CAT 网关地址使用；若连接其他 CAT 网关请切换为「单独填写 CAT API Key」"
            );
            let secret = app
                .global_cat_key_for_origin(&origin, &effective_gateway)?
                .ok_or_else(|| {
                    anyhow!("尚未配置全局 CAT API Key，请先在「设置」配置全局 CAT API Key，或切换为「单独填写 CAT API Key」")
                })?;
            Ok(secret)
        }
        CatKeyMode::Override => {
            if let Some(raw) = override_input.map(str::trim).filter(|s| !s.is_empty()) {
                ensure!(
                    raw.len() <= 4096 && raw.bytes().all(|b| b.is_ascii_graphic()),
                    "CAT API Key 格式无效"
                );
                return Ok(raw.to_owned());
            }
            let secret = keychain::get(&cat_platform_key_ref(&conn.id))?
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    anyhow!("此 CAT 来源未配置 CAT API Key，请编辑来源并填写有效 CAT API Key")
                })?;
            Ok(secret)
        }
    }
}

pub(super) fn parse_cat_price_micros(row: &Value, micros_keys: &[&str], per_m_keys: &[&str]) -> Option<i64> {
    for key in micros_keys {
        if let Some(v) = row.get(*key).and_then(Value::as_i64) {
            if v >= 0 {
                return Some(v);
            }
        }
    }
    for key in per_m_keys {
        let Some(raw) = row.get(*key) else {
            continue;
        };
        let parsed = raw
            .as_f64()
            .or_else(|| raw.as_str().and_then(|s| s.trim().parse::<f64>().ok()));
        if let Some(f) = parsed {
            if f.is_finite() && f >= 0.0 {
                return Some((f * 1_000_000.0).round() as i64);
            }
        }
    }
    None
}

pub(super) fn extract_cat_wires(row: &Value) -> Vec<String> {
    let mut wires = Vec::new();
    if let Some(arr) = row.get("wires").and_then(Value::as_array) {
        for item in arr {
            if let Some(raw) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                let norm = normalize_cat_wire(raw).to_owned();
                if !wires.contains(&norm) {
                    wires.push(norm);
                }
            }
        }
    }
    if wires.is_empty() {
        if let Some(raw) = row.get("wire").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
            wires.push(normalize_cat_wire(raw).to_owned());
        } else {
            wires.push("chat_completions".to_owned());
        }
    }
    wires
}

pub(super) fn parse_buyer_models_payload(data: &[u8]) -> Result<Vec<CatModel>> {
    let listing: Value = serde_json::from_slice(data)
        .map_err(|_| anyhow!("CAT 平台返回的模型目录格式不受支持"))?;
    parse_buyer_models_value(&listing)
}

pub(super) fn parse_buyer_models_value(listing: &Value) -> Result<Vec<CatModel>> {
    let top_currency = listing
        .get("currency")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("USD");

    let mut tagged_rows: Vec<(&Value, Option<CatModelSource>)> = Vec::new();
    let has_native_lanes = listing.get("self_free").is_some_and(Value::is_array)
        || listing.get("market_paid").is_some_and(Value::is_array);
    if has_native_lanes {
        if let Some(arr) = listing.get("self_free").and_then(Value::as_array) {
            for row in arr {
                tagged_rows.push((row, Some(CatModelSource::SelfFree)));
            }
        }
        if let Some(arr) = listing.get("market_paid").and_then(Value::as_array) {
            for row in arr {
                tagged_rows.push((row, Some(CatModelSource::MarketPaid)));
            }
        }
    } else if let Some(rows) = listing
        .get("models")
        .and_then(Value::as_array)
        .or_else(|| listing.get("data").and_then(Value::as_array))
    {
        for row in rows {
            tagged_rows.push((row, None));
        }
    } else {
        return Err(anyhow!("CAT 返回的模型列表格式异常"));
    }

    let mut out = Vec::new();
    let mut seen_routes = std::collections::HashSet::new();
    for (row, default_source) in tagged_rows {
        let Some(invoke_model) = row
            .get("invoke_model")
            .or_else(|| row.get("id"))
            .or_else(|| row.get("model"))
            .or_else(|| row.get("canonical_model"))
            .or_else(|| row.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 512)
            .map(str::to_owned)
        else {
            continue;
        };
        let Some(model) = row
            .get("canonical_model")
            .or_else(|| row.get("model"))
            .or_else(|| row.get("id"))
            .or_else(|| row.get("name"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 256)
        else {
            continue;
        };
        let source = match row
            .get("lane")
            .or_else(|| row.get("source"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .as_deref()
        {
            Some("self_free" | "private_self" | "private-self" | "self") => {
                CatModelSource::SelfFree
            }
            Some("market_paid" | "market-paid" | "market") => CatModelSource::MarketPaid,
            _ => {
                if let Some(src) = default_source {
                    src
                } else if invoke_model.starts_with("my/")
                    || row.get("self_free").and_then(Value::as_bool) == Some(true)
                    || row.get("free").and_then(Value::as_bool) == Some(true)
                {
                    CatModelSource::SelfFree
                } else {
                    CatModelSource::MarketPaid
                }
            }
        };
        let online = row.get("online").and_then(Value::as_bool).unwrap_or(true);
        let paused = row.get("paused").and_then(Value::as_bool).unwrap_or(false);
        let available = row
            .get("available")
            .and_then(Value::as_bool)
            .map(|a| a && online && !paused)
            .unwrap_or(online && !paused);
        let ask_input_micros_per_m = parse_cat_price_micros(
            row,
            &["ask_input_micros_per_m", "input_micros_per_m"],
            &["input_price_per_m"],
        );
        let ask_output_micros_per_m = parse_cat_price_micros(
            row,
            &["ask_output_micros_per_m", "output_micros_per_m"],
            &["output_price_per_m"],
        );
        let currency = row
            .get("currency")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(top_currency)
            .to_owned();
        let server_route_id = row
            .get("route_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 512);
        let wires = extract_cat_wires(row);
        let multi_wire = wires.len() > 1;
        for wire in wires {
            let route_id = match (server_route_id, multi_wire) {
                (Some(rid), false) => rid.to_owned(),
                (Some(rid), true) => format!("{rid}:{wire}"),
                (None, _) => format!("{}:{}:{}", source.as_str(), invoke_model, wire),
            };
            if !seen_routes.insert(route_id.clone()) {
                continue;
            }
            out.push(CatModel {
                route_id,
                model: model.to_owned(),
                invoke_model: invoke_model.clone(),
                wire,
                source,
                online,
                available,
                ask_input_micros_per_m,
                ask_output_micros_per_m,
                currency: currency.clone(),
            });
        }
    }
    Ok(out)
}

pub(crate) async fn discover_cat_models(origin: &str, api_key: &str) -> Result<(Vec<CatModel>, u16)> {
    let normalized_origin = crate::cat_relay::validate_gateway_url(origin)
        .map_err(anyhow::Error::msg)?;
    let http = cat_platform_client(&normalized_origin, false)?;
    let ipv4_http = cat_platform_client_ipv4(&normalized_origin, false)
        .ok()
        .flatten();
    let buyer_url = format!("{normalized_origin}/market/api/buyer/models");
    let response = send_cat_platform_request_with_ipv4_fallback(
        &http,
        ipv4_http.as_ref(),
        false,
        |client| {
            client
                .get(&buyer_url)
                .bearer_auth(api_key)
                .header(header::USER_AGENT, "ModelCat/0.2")
                .timeout(Duration::from_secs(15))
        },
    )
    .await
    .context("无法连接 CAT 平台网关，请检查地址与网络")?;

    let status = response.status();
    if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
        return Err(anyhow!(
            "CAT API Key 验证失败（HTTP {}），请检查 CAT API Key 是否有效",
            status.as_u16()
        ));
    }

    if status == StatusCode::NOT_FOUND {
        // Graceful fallback for older CAT gateways without `/market/api/buyer/models`.
        let fallback_url = format!("{normalized_origin}/v1/models");
        let fb_resp = send_cat_platform_request_with_ipv4_fallback(
            &http,
            ipv4_http.as_ref(),
            false,
            |client| {
                client
                    .get(&fallback_url)
                    .bearer_auth(api_key)
                    .header(header::USER_AGENT, "ModelCat/0.2")
                    .timeout(Duration::from_secs(15))
            },
        )
        .await
        .context("无法连接 CAT 平台模型列表接口")?;
        let fb_status = fb_resp.status();
        if matches!(fb_status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
            return Err(anyhow!(
                "CAT API Key 验证失败（HTTP {}），请检查 CAT API Key 是否有效",
                fb_status.as_u16()
            ));
        }
        ensure!(
            fb_status.is_success(),
            "读取 CAT 平台模型列表失败（HTTP {}）",
            fb_status.as_u16()
        );
        let mut stream = fb_resp.bytes_stream();
        let mut data = Vec::new();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| anyhow!("读取 CAT 模型列表失败"))?;
            ensure!(data.len() + chunk.len() <= MAX_CATALOG_BYTES, "模型列表过大");
            data.extend_from_slice(&chunk);
        }
        let listing: Value = serde_json::from_slice(&data)
            .map_err(|_| anyhow!("CAT 返回的模型列表格式异常"))?;
        let mut out = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for row in listing["data"].as_array().into_iter().flatten() {
            let Some(id) = row["id"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 512)
            else {
                continue;
            };
            let lane_str = row
                .get("lane")
                .or_else(|| row.get("source"))
                .and_then(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase());
            let source = if matches!(
                lane_str.as_deref(),
                Some("self_free" | "private_self" | "private-self" | "self")
            ) || id.starts_with("my/")
            {
                CatModelSource::SelfFree
            } else {
                CatModelSource::MarketPaid
            };
            let model_name = row
                .get("canonical_model")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 256)
                .unwrap_or(id);
            let currency = row
                .get("currency")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("USD")
                .to_owned();
            let online = row.get("online").and_then(Value::as_bool).unwrap_or(true);
            let paused = row.get("paused").and_then(Value::as_bool).unwrap_or(false);
            let available = row
                .get("available")
                .and_then(Value::as_bool)
                .map(|a| a && online && !paused)
                .unwrap_or(online && !paused);
            for wire in extract_cat_wires(row) {
                let route_id = format!("fallback:{}:{}:{}", source.as_str(), id, wire);
                if !seen.insert(route_id.clone()) {
                    continue;
                }
                out.push(CatModel {
                    route_id,
                    model: model_name.to_owned(),
                    invoke_model: id.to_owned(),
                    wire,
                    source,
                    online,
                    available,
                    ask_input_micros_per_m: None,
                    ask_output_micros_per_m: None,
                    currency: currency.clone(),
                });
            }
        }
        return Ok((out, fb_status.as_u16()));
    }

    ensure!(
        status.is_success(),
        "读取 CAT 平台模型列表失败（HTTP {}）",
        status.as_u16()
    );
    let mut stream = response.bytes_stream();
    let mut data = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| anyhow!("读取 CAT 模型列表失败"))?;
        ensure!(data.len() + chunk.len() <= MAX_CATALOG_BYTES, "模型列表过大");
        data.extend_from_slice(&chunk);
    }
    let models = parse_buyer_models_payload(&data)?;
    Ok((models, status.as_u16()))
}

