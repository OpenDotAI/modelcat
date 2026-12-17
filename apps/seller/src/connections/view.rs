use super::aliases::{compute_readable_aliases, ReadableModelAliases};
use super::antigravity;
use super::cat_client::cat_platform_key_ref;
use super::claude;
use super::codex;
use super::forward::failure;
use super::gemini;
use super::lifecycle::LocalServiceUnavailable;
use super::private_bridge::{
    build_private_bridge_origin_ctx, check_private_bridge_origin_with_ctx, PrivateBridgeOriginCtx,
};
use super::storage::{client, local_service_host, redacted_network_policy, saved};
use super::types::{
    CatKeyMode, Connection, Protocol, ERR_CAT_PLATFORM_LOCAL_ONLY, MAX_CATALOG_BYTES,
};
use crate::{
    config::Config,
    connection_pool::ConnectionPool,
    keychain,
    net_policy::{EgressMode, ProxyClientCache},
    state::App,
};
use std::time::Duration;
use anyhow::{anyhow, ensure, Context, Result};
use axum::{
    extract::State,
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use futures_util::StreamExt;
use reqwest::{Client, Url};
use serde_json::{json, Value};
use std::sync::Arc;

impl Connection {
    /// Identify the official upstream vendor when this connection targets an
    /// official cloud API endpoint using an API key (never OAuth, Ollama,
    /// CAT platform, or custom third-party endpoints).
    pub(crate) fn official_catalog_provider(&self) -> Option<&'static str> {
        if self.is_codex_oauth() || self.is_claude_oauth() {
            return None;
        }
        match self.protocol {
            Protocol::GeminiApiKey => {
                let normalized = gemini::normalize_base(&self.base)
                    .unwrap_or_else(|_| self.base.trim().to_owned());
                let host = Url::parse(&normalized)
                    .ok()
                    .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
                    .unwrap_or_default();
                (host == "generativelanguage.googleapis.com").then_some("google")
            }
            Protocol::ChatCompletions | Protocol::Responses => {
                let host = Url::parse(self.base.trim())
                    .ok()
                    .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
                    .unwrap_or_default();
                (host == "api.openai.com").then_some("openai")
            }
            Protocol::Messages => {
                let host = Url::parse(self.base.trim())
                    .ok()
                    .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
                    .unwrap_or_default();
                (host == "api.anthropic.com").then_some("anthropic")
            }
            Protocol::Ollama | Protocol::CatPlatform | Protocol::Antigravity => None,
        }
    }

    pub(crate) fn view_with_pool(&self, pool: Option<&ConnectionPool>, now: i64) -> Value {
        self.view_with_context_and_origin(pool, None, None, None, now)
    }

    pub(crate) fn view_with_context_and_origin(
        &self,
        pool: Option<&ConnectionPool>,
        proxy_clients: Option<&ProxyClientCache>,
        quota_guard: Option<&crate::config::QuotaGuardConfig>,
        origin_ctx: Option<&PrivateBridgeOriginCtx>,
        now: i64,
    ) -> Value {
        let mut all = saved().unwrap_or_default();
        if let Some(slot) = all.iter_mut().find(|c| c.id == self.id) {
            *slot = self.clone();
        } else {
            all.push(self.clone());
        }
        let aliases = compute_readable_aliases(&all);
        self.view_with_context_origin_and_aliases(
            pool,
            proxy_clients,
            quota_guard,
            origin_ctx,
            Some(&aliases),
            None,
            now,
        )
    }

    pub(crate) fn view_with_context_origin_and_aliases(
        &self,
        pool: Option<&ConnectionPool>,
        proxy_clients: Option<&ProxyClientCache>,
        quota_guard: Option<&crate::config::QuotaGuardConfig>,
        origin_ctx: Option<&PrivateBridgeOriginCtx>,
        readable_aliases: Option<&ReadableModelAliases>,
        pricing: Option<&crate::pricing::Catalog>,
        now: i64,
    ) -> Value {
        let models: Vec<_> = if self.protocol == Protocol::CatPlatform {
            self.cat_models
                .iter()
                .map(|m| {
                    let canonical_id = self.cat_model_id(&m.route_id);
                    let cli_model = readable_aliases
                        .and_then(|map| map.alias_for_id(&canonical_id))
                        .unwrap_or(canonical_id.as_str());
                    let scoped =
                        readable_aliases.and_then(|map| map.scope_and_bare_for_id(&canonical_id));
                    let bare_opt = scoped.as_ref().map(|(_, bare)| *bare);
                    let auto_opt = readable_aliases
                        .and_then(|map| map.auto_model_for_id(&canonical_id))
                        .filter(|auto| Some(*auto) != bare_opt);
                    let release_date = pricing.and_then(|catalog| {
                        catalog
                            .release_date(&m.model)
                            .or_else(|| catalog.release_date(&m.invoke_model))
                    });
                    let mut row = json!({
                        "id": canonical_id,
                        "cli_model": cli_model,
                        "route_scope": scoped.as_ref().map(|(prefix, _)| prefix.as_str()),
                        "bare_model": bare_opt,
                        "name": m.model,
                        "route_id": m.route_id,
                        "invoke_model": m.invoke_model,
                        "wire": m.wire,
                        "source": m.source.as_str(),
                        "online": m.online,
                        "available": m.available,
                        "ask_input_micros_per_m": m.ask_input_micros_per_m,
                        "ask_output_micros_per_m": m.ask_output_micros_per_m,
                        "currency": m.currency,
                    });
                    if let (Some(auto), Some(obj)) = (auto_opt, row.as_object_mut()) {
                        obj.insert("auto_model".into(), json!(auto));
                    }
                    if let (Some(rd), Some(obj)) = (release_date, row.as_object_mut()) {
                        obj.insert("release_date".into(), json!(rd));
                    }
                    row
                })
                .collect()
        } else {
            let display_models = match (self.official_catalog_provider(), pricing) {
                (Some(provider), Some(catalog)) => {
                    catalog.filter_and_sort_official_models(provider, self.models.clone())
                }
                _ => self.models.clone(),
            };
            display_models
                .iter()
                .map(|name| {
                    let canonical_id = self.model_id_for_name(name);
                    let cli_model = readable_aliases
                        .and_then(|map| map.alias_for_id(&canonical_id))
                        .unwrap_or(canonical_id.as_str());
                    let scoped =
                        readable_aliases.and_then(|map| map.scope_and_bare_for_id(&canonical_id));
                    let bare_opt = scoped.as_ref().map(|(_, bare)| *bare);
                    let auto_opt = readable_aliases
                        .and_then(|map| map.auto_model_for_id(&canonical_id))
                        .filter(|auto| Some(*auto) != bare_opt);
                    let release_date = pricing.and_then(|catalog| catalog.release_date(name));
                    let mut row = json!({
                        "id": canonical_id,
                        "cli_model": cli_model,
                        "route_scope": scoped.as_ref().map(|(prefix, _)| prefix.as_str()),
                        "bare_model": bare_opt,
                        "name": name,
                    });
                    if let (Some(auto), Some(obj)) = (auto_opt, row.as_object_mut()) {
                        obj.insert("auto_model".into(), json!(auto));
                    }
                    if let (Some(rd), Some(obj)) = (release_date, row.as_object_mut()) {
                        obj.insert("release_date".into(), json!(rd));
                    }
                    row
                })
                .collect()
        };
        let plan = self
            .is_codex_oauth()
            .then(|| asale_client_core::cli_import::jwt_claims(&self.key))
            .flatten()
            .and_then(|claims| {
                claims["https://api.openai.com/auth"]["chatgpt_plan_type"]
                    .as_str()
                    .filter(|s| {
                        s.len() <= 40
                            && s.bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                    })
                    .map(str::to_owned)
            })
            .or_else(|| {
                self.antigravity
                    .as_ref()
                    .and_then(|c| c.quota_snapshot.as_ref())
                    .and_then(|q| q.tier.clone())
            });

        let antigravity_meta = self.antigravity.as_ref().map(|c| {
            let pool_quota = pool
                .and_then(|p| p.account_state(&self.id))
                .and_then(|a| a.quota_snapshot);
            let effective_quota = match (pool_quota.as_ref(), c.quota_snapshot.as_ref()) {
                (Some(pq), Some(cq)) => {
                    if pq.updated_at > cq.updated_at
                        || (pq.updated_at == cq.updated_at
                            && pq.remaining_fraction.len() > cq.remaining_fraction.len())
                    {
                        Some(pq)
                    } else {
                        Some(cq)
                    }
                }
                (Some(pq), None) => Some(pq),
                (None, Some(cq)) => Some(cq),
                (None, None) => None,
            };
            json!({
                "email": c.email,
                "project": c.project,
                "expires_at": c.expires_at,
                "tier": effective_quota
                    .and_then(|q| q.tier.as_deref())
                    .or_else(|| c.quota_snapshot.as_ref().and_then(|q| q.tier.as_deref())),
                "has_refresh": !c.refresh_token.is_empty(),
                "quota_updated_at": effective_quota.map(|q| q.updated_at),
                "remaining_fraction": effective_quota
                    .filter(|q| !q.remaining_fraction.is_empty())
                    .map(|q| &q.remaining_fraction),
                "model_resets": effective_quota
                    .filter(|q| !q.model_resets.is_empty())
                    .map(|q| &q.model_resets),
            })
        });

        let claude_meta = self.claude_oauth.as_ref().map(|c| {
            json!({
                "email": c.email,
                "account_id": c.account_id,
                "org_id": c.org_id,
                "expires_at": c.expires_at,
                "has_refresh": !c.refresh_token.is_empty(),
            })
        });

        let pool_health = pool.map(|p| {
            let acct = p.account_state(&self.id);
            let auth_failed = acct.as_ref().is_some_and(|a| a.auth_failed);
            let acct_cd = acct
                .as_ref()
                .and_then(|a| a.account_cooldown_until.filter(|t| *t > now));
            let earliest_lane_cd = acct.as_ref().and_then(|a| {
                a.lanes
                    .values()
                    .filter_map(|l| l.cooldown_until.filter(|t| *t > now))
                    .min()
            });
            let cooldown_until = acct_cd.or(earliest_lane_cd);
            let status = if !self.enabled {
                "disabled"
            } else if auth_failed {
                "auth_failed"
            } else if cooldown_until.is_some() {
                "cooldown"
            } else {
                "healthy"
            };
            json!({
                "status": status,
                "auth_failed": auth_failed,
                "cooldown_until": cooldown_until,
                "retry_after_secs": cooldown_until.map(|t| (t - now).max(1)),
                "in_use": acct.as_ref().map(|a| a.in_use).unwrap_or(0),
            })
        });

        let has_cat_relay_key = matches!(
            &self.network_policy.mode,
            EgressMode::CatRelay {
                auth_key_ref: Some(key_ref),
                ..
            } if crate::cat_relay::is_valid_cat_relay_key_ref(key_ref)
        );

        let canary = proxy_clients.and_then(|c| c.last_canary_for_policy(&self.network_policy));
        let quota_snapshot = if self.is_claude_oauth() {
            pool.and_then(|p| p.claude_quota(&self.id))
                .map(|q| q.effective_view(now))
        } else {
            pool.and_then(|p| p.codex_quota(&self.id))
                .map(|q| q.effective_view(now))
        };
        let market_quota_reserved = self.is_codex_oauth()
            && pool
                .zip(quota_guard)
                .is_some_and(|(p, g)| p.is_market_quota_reserved(&self.id, g, now));

        let source_kind = self.market_source_kind();
        let upstream_origin = self.normalized_origin();

        let (has_cat_key, cat_key_masked) = if self.protocol == Protocol::CatPlatform {
            let key_ref = match self.cat_key_mode {
                CatKeyMode::Global => crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF.to_owned(),
                CatKeyMode::Override => cat_platform_key_ref(&self.id),
            };
            let stored = keychain::get(&key_ref)
                .ok()
                .flatten()
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty());
            let masked = stored
                .as_deref()
                .and_then(crate::cat_relay::mask_api_key);
            (stored.is_some(), masked)
        } else {
            (false, None)
        };

        let private_bridge_ineligible_reason = if let Some(ctx) = origin_ctx {
            check_private_bridge_origin_with_ctx(self, ctx)
                .err()
                .map(|e| e.to_string())
        } else if self.protocol == Protocol::CatPlatform {
            Some(ERR_CAT_PLATFORM_LOCAL_ONLY.to_owned())
        } else {
            None
        };
        let private_bridge_eligible = private_bridge_ineligible_reason.is_none();

        json!({
            "plan": plan,
            "id": self.id,
            "label": self.label,
            "base": self.base.as_str(),
            "protocol": self.protocol,
            "wire": self.protocol.wire(),
            "oauth": self.oauth.is_some() || self.antigravity.is_some() || self.claude_oauth.is_some(),
            "has_key": !self.key.is_empty(),
            "offer_provider": self.offer_provider(),
            "source_kind": source_kind.as_str(),
            "upstream_origin": upstream_origin,
            "models": models,
            "network_policy": redacted_network_policy(&self.network_policy),
            "has_cat_relay_key": has_cat_relay_key,
            "cat_key_mode": self.cat_key_mode,
            "has_cat_key": has_cat_key,
            "cat_key_masked": cat_key_masked,
            "private_bridge_enabled": self.private_bridge_enabled && private_bridge_eligible,
            "private_bridge_eligible": private_bridge_eligible,
            "private_bridge_ineligible_reason": private_bridge_ineligible_reason,
            "enabled": self.enabled,
            "antigravity_meta": antigravity_meta,
            "claude_meta": claude_meta,
            "pool_health": pool_health,
            "quota_snapshot": quota_snapshot,
            "market_quota_reserved": market_quota_reserved,
            "egress_ip": canary.as_ref().map(|c| c.ip.as_str()),
            "egress_loc": canary.as_ref().map(|c| c.loc.as_str()),
        })
    }

    pub(crate) fn offer_provider(&self) -> &'static str {
        if self.is_codex_oauth() {
            "codex"
        } else {
            self.protocol.offer_provider()
        }
    }

    pub(super) async fn http_client(&self, app: &App, config: &Config, streaming: bool) -> Result<Client> {
        self.http_client_with_token(app, config, streaming, None)
            .await
    }

    pub(super) async fn http_client_with_token(
        &self,
        app: &App,
        config: &Config,
        streaming: bool,
        cat_token: Option<&str>,
    ) -> Result<Client> {
        if self.protocol.is_gemini_family()
            || self.oauth.is_some()
            || self.claude_oauth.is_some()
            || !matches!(self.network_policy.mode, EgressMode::InheritWorkspace)
        {
            return app
                .client_for_policy_with_token(&self.network_policy, config, streaming, cat_token)
                .await
                .map_err(|e| anyhow!("网络出口配置无效：{e}"));
        }
        client(config, &self.base)
    }

    pub(super) async fn discover(&self, app: &App, config: &Config) -> Result<Vec<String>> {
        self.discover_with_token(app, config, None).await
    }

    pub(super) async fn discover_with_token(
        &self,
        app: &App,
        config: &Config,
        cat_token: Option<&str>,
    ) -> Result<Vec<String>> {
        if self.is_claude_oauth() {
            return claude::discover_models(app, self, cat_token).await;
        }
        if self.is_codex_oauth() {
            return codex::discover(app, self, config).await;
        }
        if matches!(self.protocol, Protocol::Antigravity) {
            let endpoints = app.antigravity_endpoints().await;
            let catalog = antigravity::discover_catalog(app, self, &endpoints).await?;
            return Ok(catalog.models);
        }
        if matches!(self.protocol, Protocol::GeminiApiKey) {
            let http = app
                .client_for_policy_with_token(&self.network_policy, config, false, cat_token)
                .await
                .map_err(|e| anyhow!("网络出口配置无效：{e}"))?;
            let raw = gemini::discover(self, &http).await?;
            if let Some(provider) = self.official_catalog_provider() {
                let catalog = crate::pricing::ensure_hydrated(app).await;
                return Ok(catalog.filter_and_sort_official_models(provider, raw));
            }
            return Ok(raw);
        }
        if matches!(self.protocol, Protocol::Ollama) {
            return crate::ollama::discover(&crate::ollama::origin(&self.base)?)
                .await
                .context("工作区无法读取 Ollama 的模型列表。请确认服务已启动，再检查地址。");
        }
        let url = Url::parse(&self.base)?.join("models")?;
        let host = url.host_str().unwrap_or_default();
        let local = local_service_host(host) || host.ends_with(".local");
        let http = self.http_client_with_token(app, config, false, cat_token).await?;
        let response = self
            .protocol
            .authenticate(http.get(url), &self.key)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|error| {
                let cause = std::error::Error::source(&error);
                let network_error = std::iter::successors(cause, |&e| e.source())
                    .filter_map(|e| e.downcast_ref::<std::io::Error>())
                    .any(|e| {
                        matches!(
                            e.kind(),
                            std::io::ErrorKind::ConnectionRefused
                                | std::io::ErrorKind::ConnectionReset
                                | std::io::ErrorKind::TimedOut
                                | std::io::ErrorKind::NetworkUnreachable
                                | std::io::ErrorKind::HostUnreachable
                                | std::io::ErrorKind::PermissionDenied
                        )
                    });
                if local && (error.is_timeout() || network_error) {
                    anyhow!(LocalServiceUnavailable)
                } else {
                    anyhow!("工作区无法连接此服务")
                }
            })?;
        if matches!(
            response.status(),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
        ) {
            return Err(anyhow!(
                "服务拒绝了 API Key。请检查密钥是否有效，以及是否有读取模型的权限。"
            ));
        }
        ensure!(
            response.status().is_success(),
            "读取模型列表失败（HTTP {}）",
            response.status().as_u16()
        );
        let mut stream = response.bytes_stream();
        let mut data = Vec::new();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| anyhow!("模型列表读取失败"))?;
            ensure!(
                data.len() + chunk.len() <= MAX_CATALOG_BYTES,
                "模型列表过大"
            );
            data.extend_from_slice(&chunk);
        }
        let listing: Value = serde_json::from_slice(&data)
            .map_err(|_| anyhow!("服务返回的模型列表格式不受支持"))?;
        let mut models: Vec<String> = listing["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|row| row["id"].as_str())
            .filter(|id| !id.is_empty() && id.len() <= 256)
            .map(str::to_owned)
            .collect();
        models.sort_unstable();
        models.dedup();
        ensure!(!models.is_empty(), "此来源未返回可用模型");
        if let Some(provider) = self.official_catalog_provider() {
            let catalog = crate::pricing::ensure_hydrated(app).await;
            return Ok(catalog.filter_and_sort_official_models(provider, models));
        }
        Ok(models)
    }
}

pub(crate) fn views_with_context(
    pool: &ConnectionPool,
    proxy_clients: Option<&ProxyClientCache>,
    quota_guard: Option<&crate::config::QuotaGuardConfig>,
    now: i64,
) -> Result<Vec<Value>> {
    let entries = saved()?;
    let aliases = compute_readable_aliases(&entries);
    Ok(entries
        .iter()
        .map(|c| {
            c.view_with_context_origin_and_aliases(
                Some(pool),
                proxy_clients,
                quota_guard,
                None,
                Some(&aliases),
                None,
                now,
            )
        })
        .collect())
}

pub(crate) async fn views_for_app_with_entries(
    app: &App,
    cfg: &Config,
    entries: &[Connection],
    host_header: Option<&str>,
) -> Vec<Value> {
    let origin_ctx = build_private_bridge_origin_ctx(app, cfg, host_header).await;
    let pricing = app.pricing.read().await.clone();
    let now_ts = crate::state::now();
    let aliases = compute_readable_aliases(entries);
    entries
        .iter()
        .map(|c| {
            c.view_with_context_origin_and_aliases(
                Some(&app.connection_pool),
                Some(&app.proxy_clients),
                Some(&cfg.quota_guard),
                Some(&origin_ctx),
                Some(&aliases),
                Some(&pricing),
                now_ts,
            )
        })
        .collect()
}

pub(crate) async fn views_for_app(app: &App, host_header: Option<&str>) -> Result<Vec<Value>> {
    let cfg = app.config.read().await.clone();
    let entries = saved()?;
    Ok(views_for_app_with_entries(app, &cfg, &entries, host_header).await)
}

pub(crate) async fn list(
    State(app): State<Arc<App>>,
    headers: axum::http::HeaderMap,
) -> Response {
    let host_header = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    match views_for_app(&app, host_header.as_deref()).await {
        Ok(connections) => Json(json!({"connections":connections})).into_response(),
        Err(error) => failure(StatusCode::INTERNAL_SERVER_ERROR, error),
    }
}

