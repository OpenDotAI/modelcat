use super::antigravity;
use super::cat_catalog::{discover_cat_models, resolve_cat_platform_key};
use super::cat_client::cat_platform_key_ref;
use super::claude;
use super::codex;
use super::forward::failure;
use super::gemini;
use super::private_bridge::is_loopback_base_url;
use super::storage::{
    base_url, find_by_id, persist, redact_proxy_url, saved, validate_cat_relay_key_input,
};
use super::types::{CatKeyMode, Connection, ConnectionInput, Protocol};
use crate::{
    keychain,
    net_policy::{AccountNetworkPolicy, EgressMode},
    state::App,
};
use anyhow::{anyhow, ensure, Context, Result};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;
use uuid::Uuid;

#[derive(Debug)]
pub(super) struct LocalServiceUnavailable;

impl std::fmt::Display for LocalServiceUnavailable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("工作区暂时无法连接本地服务")
    }
}

impl std::error::Error for LocalServiceUnavailable {}

#[derive(Default, Deserialize)]
pub(crate) struct ConnectionTest {
    #[serde(default)]
    pub(super) probe_only: bool,
}

pub(crate) async fn connect(
    State(app): State<Arc<App>>,
    Query(test): Query<ConnectionTest>,
    Json(input): Json<ConnectionInput>,
) -> Response {
    test_and_save(&app, None, input, test).await
}

pub(crate) async fn update(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Query(test): Query<ConnectionTest>,
    Json(input): Json<ConnectionInput>,
) -> Response {
    test_and_save(&app, Some(id), input, test).await
}

pub(super) async fn test_and_save(app: &App, id: Option<String>, input: ConnectionInput, test: ConnectionTest) -> Response {
    match if test.probe_only {
        tested_connection(app, id, input)
            .await
            .map(|(connection, _, _)| connection)
    } else {
        save_connection(app, id, input).await
    } {
        Ok(connection) => {
            if !test.probe_only && connection.protocol != Protocol::CatPlatform {
                crate::gateway::sync_private_offers_now(app).await;
            }
            Json(connection.view_with_pool(Some(&app.connection_pool), crate::state::now())).into_response()
        }
        Err(error) if error.is::<LocalServiceUnavailable>() => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({"error":{"code":"local_service_unreachable","message":error.to_string()}})),
        ).into_response(),
        Err(error) => failure(StatusCode::BAD_REQUEST, error),
    }
}

pub(crate) fn merge_network_policy(
    incoming: Option<AccountNetworkPolicy>,
    original: Option<&Connection>,
) -> AccountNetworkPolicy {
    match (incoming, original) {
        (Some(mut policy), orig_opt) => {
            match &mut policy.mode {
                EgressMode::DedicatedProxy { proxy_url: inc_url } => {
                    if let Some(EgressMode::DedicatedProxy { proxy_url: orig_url }) =
                        orig_opt.map(|o| &o.network_policy.mode)
                    {
                        if inc_url.trim() == redact_proxy_url(orig_url) {
                            *inc_url = orig_url.clone();
                        }
                    }
                }
                EgressMode::CatRelay {
                    gateway_url,
                    region,
                    account_slot,
                    auth_key_ref,
                } => {
                    if let Ok(normalized) = crate::cat_relay::validate_gateway_url(gateway_url) {
                        *gateway_url = normalized;
                    } else {
                        *gateway_url = gateway_url.trim().to_owned();
                    }
                    if let Ok(normalized_region) =
                        crate::cat_relay::normalize_region(region.as_deref())
                    {
                        *region = normalized_region;
                    }
                    *account_slot = account_slot
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned);
                    // NEVER trust a client-supplied keychain key reference.
                    *auth_key_ref = orig_opt.and_then(|orig| match &orig.network_policy.mode {
                        EgressMode::CatRelay {
                            auth_key_ref: Some(orig_ref),
                            ..
                        } if crate::cat_relay::is_valid_cat_relay_key_ref(orig_ref) => {
                            Some(orig_ref.clone())
                        }
                        _ => None,
                    });
                }
                EgressMode::Direct | EgressMode::InheritWorkspace => {}
            }
            policy
        }
        (None, Some(orig)) => orig.network_policy.clone(),
        (None, None) => AccountNetworkPolicy::default(),
    }
}

pub(super) async fn tested_connection(
    app: &App,
    id: Option<String>,
    input: ConnectionInput,
) -> Result<(Connection, Option<Connection>, Option<String>)> {
    let original = id
        .as_ref()
        .map(|id| {
            saved()?
                .into_iter()
                .find(|entry| entry.id == *id)
                .context("来源已移除")
        })
        .transpose()?;

    let label = input.label.trim();
    ensure!(
        !label.is_empty() && label.chars().count() <= 64,
        "来源名称须为 1–64 个字符"
    );

    let config = app.config.read().await.clone();
    let network_policy = merge_network_policy(input.network_policy, original.as_ref());
    let cat_relay_key = validate_cat_relay_key_input(input.cat_relay_key.as_deref())?;

    if input.protocol == Protocol::CatPlatform {
        ensure!(
            original
                .as_ref()
                .is_none_or(|c| c.protocol == Protocol::CatPlatform),
            "无法将已有来源修改为 CAT 平台类型，请直接添加新的 CAT 平台来源"
        );
        ensure!(
            !matches!(network_policy.mode, EgressMode::CatRelay { .. }),
            "CAT 平台来源禁止使用固定出口，避免重复转发"
        );
        let (default_gw, _, _) = app.resolve_global_cat_relay(&config).await;
        let base_raw = input.base.trim();
        let origin = if base_raw.is_empty() {
            default_gw
        } else {
            crate::cat_relay::validate_gateway_url(base_raw).map_err(anyhow::Error::msg)?
        };
        let cat_key_mode = input
            .cat_key_mode
            .or_else(|| original.as_ref().map(|c| c.cat_key_mode))
            .unwrap_or(CatKeyMode::Global);
        let override_secret = if cat_key_mode == CatKeyMode::Override {
            let trimmed = input.key.trim();
            if !trimmed.is_empty() {
                ensure!(
                    trimmed.len() <= 4096 && trimmed.bytes().all(|b| b.is_ascii_graphic()),
                    "CAT API Key 格式无效"
                );
                Some(trimmed.to_owned())
            } else {
                ensure!(
                    original
                        .as_ref()
                        .is_some_and(|old| old.base == origin && old.cat_key_mode == CatKeyMode::Override),
                    "新建 CAT 平台来源或更换网关地址时请填写有效的 CAT API Key"
                );
                None
            }
        } else {
            None
        };
        let enabled = input
            .enabled
            .or_else(|| original.as_ref().map(|c| c.enabled))
            .unwrap_or(true);
        let mut connection = Connection {
            id: id.unwrap_or_else(|| Uuid::new_v4().simple().to_string()),
            label: label.to_owned(),
            base: origin.clone(),
            protocol: Protocol::CatPlatform,
            models: vec![],
            // NEVER store plaintext CAT buyer key in Connection.key!
            key: String::new(),
            oauth: None,
            antigravity: None,
            claude_oauth: None,
            network_policy: AccountNetworkPolicy {
                mode: EgressMode::Direct,
                strict_egress_lock: false,
                ip_probe_url: None,
            },
            enabled,
            private_bridge_enabled: false,
            cat_models: vec![],
            cat_key_mode,
        };
        let api_key =
            resolve_cat_platform_key(app, &connection, &config, override_secret.as_deref()).await?;
        let (cat_models, _) = discover_cat_models(&origin, &api_key).await?;
        connection.models = cat_models.iter().map(|m| m.model.clone()).collect();
        connection.cat_models = cat_models;
        return Ok((connection, original, override_secret));
    }
    ensure!(
        original
            .as_ref()
            .is_none_or(|c| c.protocol != Protocol::CatPlatform),
        "无法更改 CAT 平台来源的协议类型"
    );

    app.resolve_effective_proxy_url_with_token(&network_policy, &config, cat_relay_key.as_deref())
        .await
        .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;

    // Updating an existing Claude OAuth connection's metadata/proxy/enabled state
    // preserves OAuth tokens & discovered models without triggering re-auth.
    if let Some(orig) = original.as_ref().filter(|c| c.is_claude_oauth()) {
        ensure!(
            input.protocol == Protocol::Messages,
            "无法更改 Claude OAuth 来源的协议类型"
        );
        let mut updated = orig.clone();
        updated.label = label.to_owned();
        updated.network_policy = network_policy;
        if let Some(enabled) = input.enabled {
            updated.enabled = enabled;
        }
        return Ok((updated, Some(orig.clone()), cat_relay_key));
    }

    // Updating an existing Codex OAuth connection's metadata/proxy/enabled state
    // preserves OAuth tokens & discovered models without triggering re-auth.
    if let Some(orig) = original.as_ref().filter(|c| c.is_codex_oauth()) {
        ensure!(
            input.protocol == Protocol::Responses,
            "无法更改 Codex OAuth 来源的协议类型"
        );
        let mut updated = orig.clone();
        updated.label = label.to_owned();
        updated.network_policy = network_policy;
        if let Some(enabled) = input.enabled {
            updated.enabled = enabled;
        }
        return Ok((updated, Some(orig.clone()), cat_relay_key));
    }

    // Updating an existing Antigravity connection's metadata/proxy/enabled state
    // preserves OAuth tokens & cached project without triggering re-auth or extra Google calls.
    if input.protocol == Protocol::Antigravity {
        let orig = original
            .clone()
            .filter(|c| c.protocol == Protocol::Antigravity)
            .context("请通过 Antigravity OAuth 登录流程添加来源")?;
        let mut updated = orig.clone();
        updated.label = label.to_owned();
        updated.network_policy = network_policy;
        if let Some(enabled) = input.enabled {
            updated.enabled = enabled;
        }
        return Ok((updated, Some(orig), cat_relay_key));
    }
    ensure!(
        original
            .as_ref()
            .is_none_or(|c| c.protocol != Protocol::Antigravity),
        "无法更改 Antigravity OAuth 来源的协议类型"
    );

    let base: String = if input.protocol == Protocol::Ollama {
        crate::ollama::origin(&input.base)?.into()
    } else if input.protocol == Protocol::GeminiApiKey {
        gemini::normalize_base(&input.base)?
    } else {
        base_url(&input.base)?.into()
    };

    let local = matches!(input.protocol, Protocol::Ollama);
    let loopback_key_optional = matches!(
        input.protocol,
        Protocol::ChatCompletions | Protocol::Responses | Protocol::Messages
    ) && is_loopback_base_url(&base);
    let can_reuse_saved_key = |old: &Connection| {
        old.base.trim_end_matches('/') == base.trim_end_matches('/')
            && !old.key.is_empty()
            && !matches!(
                old.protocol,
                Protocol::Ollama | Protocol::CatPlatform | Protocol::Antigravity
            )
            && !old.is_codex_oauth()
            && !old.is_claude_oauth()
    };
    let key = if local {
        ""
    } else if input.key.trim().is_empty() {
        original
            .as_ref()
            .filter(|old| can_reuse_saved_key(old))
            .map(|old| old.key.as_str())
            .unwrap_or("")
    } else {
        input.key.trim()
    };
    let key_valid = key.len() <= 4096 && key.bytes().all(|b| b.is_ascii_graphic());
    ensure!(
        local
            || (loopback_key_optional && (key.is_empty() || key_valid))
            || (!key.is_empty() && key_valid),
        "请输入有效的 API Key"
    );
    let enabled = input
        .enabled
        .or_else(|| original.as_ref().map(|c| c.enabled))
        .unwrap_or(true);
    let preserve_private_bridge = original
        .as_ref()
        .is_some_and(|old| old.private_bridge_enabled && old.base == base && old.protocol == input.protocol);
    let mut connection = Connection {
        id: id.unwrap_or_else(|| Uuid::new_v4().simple().to_string()),
        label: label.to_owned(),
        base,
        protocol: input.protocol,
        models: vec![],
        key: key.to_owned(),
        oauth: None,
        antigravity: None,
        claude_oauth: None,
        network_policy,
        enabled,
        private_bridge_enabled: preserve_private_bridge,
        cat_models: vec![],
        cat_key_mode: CatKeyMode::Global,
    };
    connection.models = connection
        .discover_with_token(app, &config, cat_relay_key.as_deref())
        .await?;
    Ok((connection, original, cat_relay_key))
}

pub(super) async fn save_connection(
    app: &App,
    id: Option<String>,
    input: ConnectionInput,
) -> Result<Connection> {
    let (mut connection, original, extra_secret) = tested_connection(app, id, input).await?;
    let _guard = app.connection_setup.lock().await;
    let mut connections = saved()?;
    let mut staged_secret: Option<(String, String)> = None;
    let mut cleanup_keys: Vec<String> = Vec::new();
    if connection.protocol == Protocol::CatPlatform {
        connection.key.clear();
        connection.private_bridge_enabled = false;
        cleanup_keys.push(crate::cat_relay::cat_relay_key_ref(&connection.id));
        match connection.cat_key_mode {
            CatKeyMode::Override => {
                if let Some(secret) = extra_secret {
                    staged_secret = Some((cat_platform_key_ref(&connection.id), secret));
                }
            }
            CatKeyMode::Global => {
                cleanup_keys.push(cat_platform_key_ref(&connection.id));
            }
        }
    } else if let EgressMode::CatRelay {
        ref mut auth_key_ref,
        ..
    } = connection.network_policy.mode
    {
        if let Some(secret) = extra_secret {
            let key_ref = crate::cat_relay::cat_relay_key_ref(&connection.id);
            *auth_key_ref = Some(key_ref.clone());
            staged_secret = Some((key_ref, secret));
        }
    } else {
        cleanup_keys.push(crate::cat_relay::cat_relay_key_ref(&connection.id));
    }
    let mut endpoint_changed = false;
    let mut became_disabled = false;
    let mut private_bridge_affected = connection.private_bridge_enabled;
    if let Some(original) = original {
        let prior = connections
            .iter_mut()
            .find(|entry| entry.id == original.id)
            .context("来源已移除")?;
        ensure!(
            same_settings(prior, &original),
            "来源配置已更改，请重新打开编辑页"
        );
        endpoint_changed = prior.base != connection.base || prior.protocol != connection.protocol;
        became_disabled = prior.enabled && !connection.enabled;
        if endpoint_changed {
            connection.private_bridge_enabled = false;
        }
        private_bridge_affected =
            prior.private_bridge_enabled || connection.private_bridge_enabled;
        *prior = connection.clone();
    } else {
        ensure!(connections.len() < 128, "最多保存 128 个模型来源");
        connections.push(connection.clone());
    }
    let prior_secret = if let Some((ref key_ref, ref secret)) = staged_secret {
        let prev = keychain::get(key_ref).ok().flatten();
        keychain::set(key_ref, secret)?;
        Some((key_ref.clone(), prev))
    } else {
        None
    };
    if let Err(err) = persist(&connections) {
        if let Some((key_ref, prev)) = prior_secret {
            match prev {
                Some(old) => {
                    let _ = keychain::set(&key_ref, &old);
                }
                None => {
                    let _ = keychain::delete(&key_ref);
                }
            }
        }
        return Err(err);
    }
    if connection.protocol == Protocol::CatPlatform {
        app.cat_catalog_gen
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
    for key_ref in cleanup_keys {
        let _ = keychain::delete(&key_ref);
    }
    drop(_guard);
    if endpoint_changed || became_disabled {
        let disabled_models = disable_offers_for_connection(app, &connection.id).await?;
        let ctx = if became_disabled {
            "disable_connection"
        } else {
            "edit_connection"
        };
        app.disable_gateway_quotes(disabled_models, ctx).await;
    }
    if private_bridge_affected {
        app.private_offers_changed.notify_one();
    }
    Ok(connection)
}

/// Auto-provision a default `CAT 平台` connection reusing the global CAT API Key
/// when no `cat_platform` connection exists yet, and trigger a best-effort
/// non-blocking catalog refresh. Never fails saving the global key on transient
/// network errors.
pub(crate) async fn ensure_default_cat_platform_connection(
    app: &Arc<App>,
    gateway_url: &str,
) -> Result<Option<String>> {
    let origin =
        crate::cat_relay::validate_gateway_url(gateway_url).map_err(anyhow::Error::msg)?;
    let _guard = app.connection_setup.lock().await;
    let mut entries = saved()?;
    if entries
        .iter()
        .any(|entry| entry.protocol == Protocol::CatPlatform)
    {
        return Ok(None);
    }
    if entries.len() >= 128 {
        return Ok(None);
    }
    let connection = Connection {
        id: Uuid::new_v4().simple().to_string(),
        label: "CAT 平台".to_owned(),
        base: origin,
        protocol: Protocol::CatPlatform,
        models: vec![],
        key: String::new(),
        oauth: None,
        antigravity: None,
        claude_oauth: None,
        network_policy: AccountNetworkPolicy {
            mode: EgressMode::Direct,
            strict_egress_lock: false,
            ip_probe_url: None,
        },
        enabled: true,
        private_bridge_enabled: false,
        cat_models: vec![],
        cat_key_mode: CatKeyMode::Global,
    };
    let conn_id = connection.id.clone();
    entries.push(connection);
    persist(&entries)?;
    drop(_guard);

    let app_bg = Arc::clone(app);
    let refresh_id = conn_id.clone();
    tokio::spawn(async move {
        if let Err(err) = check_saved(&app_bg, refresh_id.clone()).await {
            tracing::debug!(
                connection_id = %refresh_id,
                error = %err,
                "best-effort initial CAT platform model refresh skipped"
            );
        }
    });
    Ok(Some(conn_id))
}

pub(crate) async fn disable_offers_for_connection(
    app: &App,
    connection_id: &str,
) -> Result<Vec<String>> {
    let _guard = app.mutation.lock().await;
    let mut cfg = app.config.read().await.clone();
    let prefix = format!("connection/{connection_id}/");
    let mut disabled = Vec::new();
    for offer in &mut cfg.offers {
        if offer.enabled && offer.upstream_model.starts_with(&prefix) {
            offer.enabled = false;
            disabled.push(offer.model.clone());
        }
    }
    if !disabled.is_empty() {
        app.save_config_locked(cfg).await?;
    }
    Ok(disabled)
}

#[derive(Deserialize)]
pub(crate) struct ConnectionName {
    label: String,
}

pub(crate) async fn rename(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Json(input): Json<ConnectionName>,
) -> Response {
    let label = input.label.trim();
    if label.is_empty() || label.chars().count() > 64 {
        return failure(StatusCode::BAD_REQUEST, "来源名称须为 1–64 个字符");
    }
    let _guard = app.connection_setup.lock().await;
    let result = saved().and_then(|mut entries| {
        let entry = entries.iter_mut().find(|entry| entry.id == id).context("来源已移除")?;
        entry.label = label.to_owned();
        let view = entry.view_with_pool(Some(&app.connection_pool), crate::state::now());
        persist(&entries)?;
        Ok(view)
    });
    match result {
        Ok(view) => Json(view).into_response(),
        Err(error) => failure(StatusCode::BAD_REQUEST, error),
    }
}

pub(crate) async fn refresh(State(app): State<Arc<App>>, Path(id): Path<String>) -> Response {
    let conn = match find_by_id(&id) {
        Ok(c) => c,
        Err(err) => return failure(StatusCode::NOT_FOUND, err),
    };
    if conn.protocol == Protocol::CatPlatform {
        return recheck(State(app), Path(id)).await;
    }
    if conn.protocol == Protocol::Antigravity {
        let endpoints = app.antigravity_endpoints().await;
        return match antigravity::ensure_fresh(&app, &id, true, &endpoints).await {
            Ok(updated) => Json(updated.view_with_pool(Some(&app.connection_pool), crate::state::now())).into_response(),
            Err(err) => failure(StatusCode::BAD_REQUEST, format!("{err:#}")),
        };
    }
    if conn.is_claude_oauth() {
        let endpoints = app.claude_oauth_endpoints().await;
        return match claude::ensure_fresh(&app, &id, Some(conn.key.as_str()), &endpoints).await {
            Ok(updated) => Json(updated.view_with_pool(Some(&app.connection_pool), crate::state::now())).into_response(),
            Err(err) => failure(StatusCode::BAD_REQUEST, format!("{err:#}")),
        };
    }
    codex::refresh(State(app), Path(id)).await
}

pub(crate) async fn recheck(State(app): State<Arc<App>>, Path(id): Path<String>) -> Response {
    match check_saved(&app, id).await {
        Ok(connection) => {
            if connection.private_bridge_enabled {
                crate::gateway::sync_private_offers_best_effort(Arc::clone(&app));
            }
            Json(connection.view_with_pool(Some(&app.connection_pool), crate::state::now())).into_response()
        }
        Err(error) => failure(StatusCode::BAD_REQUEST, error),
    }
}

pub(super) async fn check_saved(app: &App, id: String) -> Result<Connection> {
    let mut connection = saved()?
        .into_iter()
        .find(|entry| entry.id == id)
        .context("来源已移除")?;
    let config = app.config.read().await.clone();
    if connection.protocol == Protocol::CatPlatform {
        let api_key = resolve_cat_platform_key(app, &connection, &config, None).await?;
        let (cat_models, _) = discover_cat_models(&connection.base, &api_key).await?;
        let _guard = app.connection_setup.lock().await;
        let mut entries = saved()?;
        let entry = entries
            .iter_mut()
            .find(|entry| entry.id == id)
            .context("来源已移除")?;
        ensure!(same_settings(entry, &connection), "来源配置已更改，请重新检测");
        let current_config = app.config.read().await.clone();
        let current_key = resolve_cat_platform_key(app, entry, &current_config, None).await?;
        ensure!(current_key == api_key, "来源配置已更改，请重新检测");
        let next_models: Vec<String> = cat_models.iter().map(|m| m.model.clone()).collect();
        let changed = entry.cat_models != cat_models || entry.models != next_models;
        if changed {
            entry.models = next_models;
            entry.cat_models = cat_models;
        }
        let updated = entry.clone();
        if changed {
            persist(&entries)?;
            app.cat_catalog_gen
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }
        return Ok(updated);
    }
    if connection.protocol == Protocol::Antigravity {
        let endpoints = app.antigravity_endpoints().await;
        let catalog = antigravity::discover_catalog(app, &connection, &endpoints).await?;
        let ts = crate::state::now();
        let _guard = app.connection_setup.lock().await;
        let mut entries = saved()?;
        let entry = entries
            .iter_mut()
            .find(|entry| entry.id == id)
            .context("来源已移除")?;
        entry.models = catalog.models;
        if let Some(cred) = entry.antigravity.as_mut() {
            cred.project = Some(catalog.project);
            cred.project_resolved_at = Some(ts);
            cred.models_cached_at = Some(ts);
            let prev_resets = cred
                .quota_snapshot
                .as_ref()
                .map(|q| {
                    q.model_resets
                        .iter()
                        .filter(|&(_, &reset)| reset > ts)
                        .map(|(k, &v)| (k.clone(), v))
                        .collect()
                })
                .unwrap_or_default();
            let prev_fractions = cred
                .quota_snapshot
                .as_ref()
                .map(|q| q.remaining_fraction.clone())
                .unwrap_or_default();
            let snapshot = antigravity::QuotaSnapshot {
                updated_at: ts,
                tier: catalog
                    .tier
                    .or_else(|| cred.quota_snapshot.as_ref().and_then(|q| q.tier.clone())),
                model_resets: if catalog.model_resets.is_empty() {
                    prev_resets
                } else {
                    catalog.model_resets
                },
                remaining_fraction: if catalog.remaining_fraction.is_empty() {
                    prev_fractions
                } else {
                    catalog.remaining_fraction
                },
            };
            cred.quota_snapshot = Some(snapshot.clone());
            app.connection_pool.update_quota_snapshot(&id, snapshot);
        }
        let was_private = entry.private_bridge_enabled;
        let updated = entry.clone();
        persist(&entries)?;
        drop(_guard);
        let _ = app.connection_pool.persist_state(&app.store).await;
        if was_private {
            app.private_offers_changed.notify_one();
        }
        return Ok(updated);
    }
    if connection.is_claude_oauth() {
        let endpoints = app.claude_oauth_endpoints().await;
        if connection.claude_oauth.is_some() {
            connection = claude::ensure_fresh(app, &id, None, &endpoints).await?;
        }
        let models = claude::discover_models(app, &connection, None).await?;
        let _guard = app.connection_setup.lock().await;
        let mut entries = saved()?;
        let entry = entries
            .iter_mut()
            .find(|entry| entry.id == id)
            .context("来源已移除")?;
        entry.models = models;
        let was_private = entry.private_bridge_enabled;
        let updated = entry.clone();
        persist(&entries)?;
        drop(_guard);
        if was_private {
            app.private_offers_changed.notify_one();
        }
        return Ok(updated);
    }
    if connection.is_codex_oauth() {
        connection = codex::refresh_if_needed(app, &id, false).await?;
    }
    let models = connection.discover(app, &config).await?;
    let _guard = app.connection_setup.lock().await;
    let mut entries = saved()?;
    let entry = entries
        .iter_mut()
        .find(|entry| entry.id == id)
        .context("来源已移除")?;
    ensure!(same_settings(entry, &connection), "来源配置已更改，请重新检测");
    let was_private = entry.private_bridge_enabled;
    connection.models = models;
    *entry = connection.clone();
    persist(&entries)?;
    drop(_guard);
    if was_private {
        app.private_offers_changed.notify_one();
    }
    Ok(connection)
}

pub(super) fn same_settings(a: &Connection, b: &Connection) -> bool {
    a.base == b.base
        && a.label == b.label
        && a.protocol == b.protocol
        && a.key == b.key
        && a.network_policy == b.network_policy
        && a.enabled == b.enabled
        && a.private_bridge_enabled == b.private_bridge_enabled
        && a.cat_key_mode == b.cat_key_mode
}

pub(crate) async fn remove(State(app): State<Arc<App>>, Path(id): Path<String>) -> Response {
    let result = {
        let _guard = app.connection_setup.lock().await;
        let result = saved().and_then(|mut entries| {
            let had_private = entries
                .iter()
                .any(|entry| entry.id == id && entry.private_bridge_enabled);
            entries.retain(|entry| entry.id != id);
            persist(&entries).map(|()| had_private)
        });
        if result.is_ok() {
            let _ = keychain::delete(&crate::cat_relay::cat_relay_key_ref(&id));
            let _ = keychain::delete(&cat_platform_key_ref(&id));
        }
        result
    };
    match result {
        Ok(had_private) => {
            match disable_offers_for_connection(&app, &id).await {
                Ok(disabled_models) => {
                    app.disable_gateway_quotes(disabled_models, "remove_connection")
                        .await;
                }
                Err(err) => {
                    tracing::warn!(connection_id = %id, error = %err, "failed to disable offers after connection removal");
                }
            }
            if had_private {
                app.private_offers_changed.notify_one();
                crate::gateway::sync_private_offers_best_effort(Arc::clone(&app));
            }
            Json(json!({"ok":true})).into_response()
        }
        Err(error) => failure(StatusCode::INTERNAL_SERVER_ERROR, error),
    }
}
