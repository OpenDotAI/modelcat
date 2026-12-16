use super::args::EgressAction;
use anyhow::{ensure, Context, Result};
use channel_node::{
    config::{Binding, Config},
    state,
};
use std::{fs, path::PathBuf, time::Duration};

async fn resolve_egress_cli_credentials(
    gateway: Option<&str>,
    key: Option<&str>,
) -> Result<(String, channel_node::singbox_engine::EgressAuth)> {
    use channel_node::{cat_relay, keychain, singbox_engine::EgressAuth};

    let binding = keychain::get("node.binding")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<Binding>(&s).ok());

    let mut configured_from_db = None;
    let db_path = PathBuf::from(state::data_dir()).join("node.db");
    if db_path.is_file() {
        if let Ok(store) =
            asale_client_core::store::LocalStore::open(&db_path.display().to_string()).await
        {
            if let Ok(Some(cfg_str)) = store.get_setting("node.config").await {
                if let Ok(cfg) = serde_json::from_str::<Config>(&cfg_str) {
                    let gw = cfg.cat_relay.gateway_url.trim();
                    if !gw.is_empty() {
                        configured_from_db = Some(gw.to_owned());
                    }
                }
            }
        }
    }

    let configured_origin = if let Some(gw) = configured_from_db.as_deref() {
        cat_relay::validate_gateway_url(gw)
            .unwrap_or_else(|_| cat_relay::DEFAULT_CAT_GATEWAY_URL.to_owned())
    } else if let Some(b) = binding
        .as_ref()
        .and_then(|b| cat_relay::validate_gateway_url(&b.gateway_url).ok())
    {
        b
    } else {
        cat_relay::DEFAULT_CAT_GATEWAY_URL.to_owned()
    };

    let raw_gateway = if let Some(gw) = gateway.map(str::trim).filter(|s| !s.is_empty()) {
        gw.to_owned()
    } else if let Some(env_gw) = std::env::var("MODELCAT_CAT_GATEWAY")
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
    {
        env_gw
    } else {
        configured_origin.clone()
    };

    let normalized_gateway =
        cat_relay::validate_gateway_url(&raw_gateway).map_err(anyhow::Error::msg)?;

    let auth = if let Some(k) = key.map(str::trim).filter(|s| !s.is_empty()) {
        EgressAuth::Bearer(k.to_owned())
    } else if let Some(env_key) = std::env::var("MODELCAT_CAT_KEY")
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
    {
        EgressAuth::Bearer(env_key)
    } else if let Ok(Some(stored)) = keychain::get(cat_relay::CAT_RELAY_GLOBAL_KEY_REF) {
        let trimmed = stored.trim();
        let bound_origin = keychain::get(cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF)
            .ok()
            .flatten()
            .and_then(|s| cat_relay::validate_gateway_url(&s).ok());
        let allowed_origin = bound_origin.as_deref().unwrap_or(&configured_origin);
        if !trimmed.is_empty() && allowed_origin == normalized_gateway {
            EgressAuth::Bearer(trimmed.to_owned())
        } else if let Some(bound) = binding.filter(|b| {
            cat_relay::validate_gateway_url(&b.gateway_url)
                .ok()
                .as_deref()
                == Some(normalized_gateway.as_str())
                && !b.node_secret.trim().is_empty()
        }) {
            if !bound.node_id.trim().is_empty() {
                EgressAuth::SellerNode {
                    node_id: bound.node_id.trim().to_owned(),
                    node_secret: bound.node_secret.trim().to_owned(),
                }
            } else {
                EgressAuth::Bearer(bound.node_secret.trim().to_owned())
            }
        } else {
            anyhow::bail!("missing CAT API Key for {normalized_gateway}: pass --key or configure a matching global CAT API Key");
        }
    } else if let Some(bound) = binding.filter(|b| {
        cat_relay::validate_gateway_url(&b.gateway_url)
            .ok()
            .as_deref()
            == Some(normalized_gateway.as_str())
            && !b.node_secret.trim().is_empty()
    }) {
        if !bound.node_id.trim().is_empty() {
            EgressAuth::SellerNode {
                node_id: bound.node_id.trim().to_owned(),
                node_secret: bound.node_secret.trim().to_owned(),
            }
        } else {
            EgressAuth::Bearer(bound.node_secret.trim().to_owned())
        }
    } else {
        anyhow::bail!(
            "missing CAT API Key: pass --key <sk> or configure a global CAT API Key / node binding"
        );
    };

    Ok((normalized_gateway, auth))
}

async fn probe_egress_canary_through_proxy(
    proxy_url: &str,
    canary_url: &str,
) -> Result<(String, String, u64)> {
    let client = asale_client_core::http::build_strict(
        Some(proxy_url),
        Duration::from_secs(15),
        Some(Duration::from_secs(15)),
        false,
    )
    .map_err(anyhow::Error::msg)?;

    let started = std::time::Instant::now();
    let resp = client
        .get(canary_url)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .with_context(|| format!("canary request via {proxy_url} to {canary_url} failed"))?;
    let status = resp.status();
    let body = resp.text().await?;
    let latency_ms = started.elapsed().as_millis() as u64;
    ensure!(
        status.is_success(),
        "canary probe returned HTTP {}",
        status.as_u16()
    );
    let (ip, loc) = channel_node::net_policy::parse_cdn_cgi_trace(&body)?;
    Ok((ip, loc, latency_ms))
}

pub(super) fn verify_egress_canary_policy(
    egress_ip: &str,
    egress_loc: &str,
    expected_region: Option<&str>,
) -> Result<()> {
    if channel_node::net_policy::is_restricted_region("egress_check", egress_loc) {
        anyhow::bail!(
            "egress check failed: ip={egress_ip} is in restricted jurisdiction loc={egress_loc}"
        );
    }
    if let Some(raw_region) = expected_region.map(str::trim).filter(|s| !s.is_empty()) {
        let upper = raw_region.to_ascii_uppercase();
        if upper.len() == 2 && upper.bytes().all(|b| b.is_ascii_alphabetic()) && upper != "EU" {
            if !egress_loc.eq_ignore_ascii_case(&upper) {
                anyhow::bail!(
                    "egress check failed: ip={egress_ip} reported loc={egress_loc}, expected region {upper}"
                );
            }
        }
    }
    Ok(())
}

pub(super) async fn run_egress_cli(action: &EgressAction) -> Result<()> {
    use channel_node::singbox_engine::{
        detect_existing_tun_conflict, fetch_egress_profile, find_singbox_binary, EgressAuth,
        EgressProfileOutcome, EngineMode, SingBoxManager,
    };

    match action {
        EgressAction::TunCheck => {
            let warning = detect_existing_tun_conflict();
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "conflict": warning.is_some(),
                    "warning": warning,
                }))?
            );
            Ok(())
        }
        EgressAction::Profile {
            gateway,
            key,
            region,
            seat_id,
        } => {
            let (gw, auth) =
                resolve_egress_cli_credentials(gateway.as_deref(), key.as_deref()).await?;
            let outcome = fetch_egress_profile(&gw, &auth, region.as_deref(), seat_id.as_deref())
                .await
                .map_err(anyhow::Error::msg)?;
            let singbox_bin = find_singbox_binary().map(|p| p.display().to_string());
            let out = match outcome {
                EgressProfileOutcome::AnyTls(profile) => {
                    let mut val = profile.redacted_summary();
                    if let Some(obj) = val.as_object_mut() {
                        obj.insert("gateway_url".into(), serde_json::json!(gw));
                        obj.insert("singbox_binary".into(), serde_json::json!(singbox_bin));
                    }
                    val
                }
                EgressProfileOutcome::WssRelayFallback => serde_json::json!({
                    "mode": "wss_relay",
                    "gateway_url": gw,
                    "fallback_wss_relay": true,
                    "singbox_binary": singbox_bin,
                }),
            };
            println!("{}", serde_json::to_string_pretty(&out)?);
            Ok(())
        }
        EgressAction::Check {
            gateway,
            key,
            region,
            seat_id,
            canary_url,
        } => {
            let (gw, auth) =
                resolve_egress_cli_credentials(gateway.as_deref(), key.as_deref()).await?;
            let outcome = fetch_egress_profile(&gw, &auth, region.as_deref(), seat_id.as_deref())
                .await
                .map_err(anyhow::Error::msg)?;
            let tun_conflict = detect_existing_tun_conflict();
            let probe_url = canary_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(channel_node::net_policy::CAT_RELAY_CANARY_URL);

            match outcome {
                EgressProfileOutcome::AnyTls(profile) => {
                    let runtime_dir = std::env::temp_dir()
                        .join(format!("modelcat-egress-check-{}", uuid::Uuid::new_v4()));
                    let sb_manager = SingBoxManager::with_runtime_dir(runtime_dir.clone());
                    let proxy_res = sb_manager
                        .ensure_proxy(&gw, &profile, EngineMode::LocalProxy)
                        .await;
                    let proxy_url = match proxy_res {
                        Ok(u) => u,
                        Err(e) => {
                            sb_manager.shutdown();
                            let _ = fs::remove_dir_all(&runtime_dir);
                            anyhow::bail!(e);
                        }
                    };
                    let probe_res = probe_egress_canary_through_proxy(&proxy_url, probe_url).await;
                    sb_manager.shutdown();
                    let _ = fs::remove_dir_all(&runtime_dir);
                    let (egress_ip, egress_loc, latency_ms) = probe_res?;
                    let expected_region = region
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .or_else(|| {
                            let r = profile.region.trim();
                            (!r.is_empty()).then_some(r)
                        });
                    verify_egress_canary_policy(&egress_ip, &egress_loc, expected_region)?;

                    println!(
                        "{}",
                        serde_json::to_string_pretty(&serde_json::json!({
                            "ok": true,
                            "mode": "anytls",
                            "seat_id": profile.seat_id,
                            "node_id": profile.node_id,
                            "region": profile.region,
                            "egress_ip": egress_ip,
                            "egress_loc": egress_loc,
                            "canary_url": probe_url,
                            "latency_ms": latency_ms,
                            "tun_conflict": tun_conflict,
                        }))?
                    );
                    Ok(())
                }
                EgressProfileOutcome::WssRelayFallback => {
                    let token = match &auth {
                        EgressAuth::Bearer(t) => t.as_str(),
                        EgressAuth::SellerNode { node_secret, .. } => node_secret.as_str(),
                    };
                    let relay_manager = channel_node::cat_relay::CatRelayManager::new();
                    let proxy_url = relay_manager
                        .ensure_wss_proxy(&gw, token, region.as_deref(), None)
                        .await
                        .map_err(anyhow::Error::msg)?;
                    let probe_res = probe_egress_canary_through_proxy(&proxy_url, probe_url).await;
                    relay_manager.shutdown();
                    let (egress_ip, egress_loc, latency_ms) = probe_res?;
                    verify_egress_canary_policy(&egress_ip, &egress_loc, region.as_deref())?;

                    println!(
                        "{}",
                        serde_json::to_string_pretty(&serde_json::json!({
                            "ok": true,
                            "mode": "wss_relay",
                            "region": region,
                            "egress_ip": egress_ip,
                            "egress_loc": egress_loc,
                            "canary_url": probe_url,
                            "latency_ms": latency_ms,
                            "tun_conflict": tun_conflict,
                        }))?
                    );
                    Ok(())
                }
            }
        }
    }
}
