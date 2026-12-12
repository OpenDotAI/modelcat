use crate::{
    keychain, oauth,
    state::{now, App},
};
use anyhow::{ensure, Result};
use asale_client_core::{
    cli_import,
    executor::{LeasedToken, TaskOutcome, TokenProvider},
    pool::{AccountPool, UpstreamErrorKind},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Account {
    pub id: String,
    pub provider: String,
    pub label: String,
    pub token_ref: String,
    pub refresh_ref: String,
    pub enabled: bool,
    pub expires_at: Option<i64>,
    pub upstream_account_id: Option<String>,
    pub upstream_base: Option<String>,
    pub origin: String,
    #[serde(default)]
    pub last_error: String,
    #[serde(default)]
    pub models: Vec<String>,
    #[serde(default)]
    pub models_checked_at: Option<i64>,
    #[serde(default)]
    pub discovery_error: String,
}

impl App {
    pub(crate) fn require_legacy_accounts(&self) -> Result<()> {
        ensure!(
            !self.vm_workspace,
            "请在「模型配置」连接 Claude API Key 或登记 Ollama 模型。"
        );
        Ok(())
    }

    pub(crate) async fn local_source_allowed(&self, provider: &str, upstream_model: &str) -> bool {
        if crate::connections::is_model_id(upstream_model) {
            return crate::connections::can_serve(provider, upstream_model);
        }
        if !self.vm_workspace {
            return true;
        }
        match provider {
            "claude" => crate::claude_api::sale_models(&*self.config.read().await)
                .iter()
                .any(|id| id == upstream_model),
            "custom" => crate::ollama::sale_model(self, provider, upstream_model)
                .await
                .is_some(),
            _ => false,
        }
    }

    pub(crate) async fn market_source_allowed(
        &self,
        provider: &str,
        upstream_model: &str,
    ) -> std::result::Result<
        crate::connections::MarketSourceMeta,
        crate::connections::MarketEligibilityError,
    > {
        self.market_source_allowed_with_wire(provider, upstream_model, None)
            .await
    }

    pub(crate) async fn market_source_allowed_for_offer(
        &self,
        offer: &crate::config::Offer,
    ) -> std::result::Result<
        crate::connections::MarketSourceMeta,
        crate::connections::MarketEligibilityError,
    > {
        self.market_source_allowed_with_wire(
            &offer.provider,
            &offer.upstream_model,
            Some(&offer.wire),
        )
        .await
    }

    pub(crate) async fn market_source_allowed_with_wire(
        &self,
        provider: &str,
        upstream_model: &str,
        wire: Option<&str>,
    ) -> std::result::Result<
        crate::connections::MarketSourceMeta,
        crate::connections::MarketEligibilityError,
    > {
        if crate::connections::is_model_id(upstream_model) {
            let empty_cfg = crate::config::Config::default();
            return self.market_source_allowed_with_snapshots(
                provider,
                upstream_model,
                wire,
                &empty_cfg,
                &[],
                &[],
            );
        }
        let cfg = self.config.read().await.clone();
        let ollama = self.ollama_models.read().await.clone();
        let accounts = if self.vm_workspace {
            Vec::new()
        } else {
            self.accounts.read().await.clone()
        };
        self.market_source_allowed_with_snapshots(
            provider,
            upstream_model,
            wire,
            &cfg,
            &ollama,
            &accounts,
        )
    }

    /// Pure snapshot-based market eligibility classifier (NEVER acquires any async lock,
    /// avoiding Tokio RwLock writer-starvation deadlocks when called from `available_offers`).
    pub(crate) fn market_source_allowed_with_snapshots(
        &self,
        provider: &str,
        upstream_model: &str,
        wire: Option<&str>,
        cfg: &crate::config::Config,
        ollama_models: &[crate::ollama::Model],
        accounts: &[Account],
    ) -> std::result::Result<
        crate::connections::MarketSourceMeta,
        crate::connections::MarketEligibilityError,
    > {
        use crate::connections::{
            MarketEligibilityError, MarketSourceKind, MarketSourceMeta, ERR_CUSTOM_LOCAL_ONLY,
            ERR_OAUTH_LOCAL_ONLY,
        };

        let allow_oauth = self.oauth_market_allowed();

        if crate::connections::is_model_id(upstream_model) {
            let connections = crate::connections::saved().map_err(|_| {
                MarketEligibilityError::TemporarilyUnavailable("无法读取模型连接配置")
            })?;
            let suffix = upstream_model.strip_prefix("connection/").ok_or(
                MarketEligibilityError::PolicyLocalOnly("模型来源无效"),
            )?;
            let (connection_id, _) = suffix.split_once('/').ok_or(
                MarketEligibilityError::PolicyLocalOnly("模型来源无效"),
            )?;
            let conn = connections
                .into_iter()
                .find(|entry| entry.id == connection_id)
                .ok_or(MarketEligibilityError::TemporarilyUnavailable(
                    "模型连接不存在或已移除",
                ))?;
            let kind = conn
                .market_source_kind()
                .check_market_allowed(allow_oauth)
                .map_err(MarketEligibilityError::PolicyLocalOnly)?;
            let model = conn
                .models
                .iter()
                .enumerate()
                .find(|(index, _)| conn.model_id(*index) == upstream_model)
                .map(|(_, m)| m.clone())
                .ok_or(MarketEligibilityError::TemporarilyUnavailable(
                    "此连接已不提供该模型",
                ))?;
            if !conn.enabled {
                return Err(MarketEligibilityError::TemporarilyUnavailable(
                    "此模型连接已停用",
                ));
            }
            if conn.offer_provider() != provider {
                return Err(MarketEligibilityError::PolicyLocalOnly(
                    "模型来源与提供商不匹配",
                ));
            }
            if let Some(w) = wire.map(str::trim).filter(|s| !s.is_empty()) {
                if w != conn.protocol.wire() {
                    return Err(MarketEligibilityError::PolicyLocalOnly(
                        "模型协议与连接配置不匹配",
                    ));
                }
            }
            let source_model = model.trim().trim_start_matches("models/").to_owned();
            return Ok(MarketSourceMeta {
                source_kind: kind,
                upstream_origin: conn.normalized_origin(),
                source_model,
            });
        }

        if provider == "claude" {
            if let Some(bare) = upstream_model.strip_prefix("claude-api/") {
                let source = match crate::claude_api::source() {
                    Ok(Some(s)) => s,
                    Ok(None) => {
                        return Err(MarketEligibilityError::TemporarilyUnavailable(
                            "未配置可用的官方 Claude API Key",
                        ));
                    }
                    Err(_) => {
                        return Err(MarketEligibilityError::TemporarilyUnavailable(
                            "无法读取 Claude API Key 配置",
                        ));
                    }
                };
                if source.base_url.is_some() {
                    return Err(MarketEligibilityError::PolicyLocalOnly(ERR_CUSTOM_LOCAL_ONLY));
                }
                if !source.models.iter().any(|m| m == bare) {
                    return Err(MarketEligibilityError::TemporarilyUnavailable(
                        "此 Claude API Key 不包含该模型",
                    ));
                }
                if source.paused(cfg) {
                    return Err(MarketEligibilityError::TemporarilyUnavailable(
                        "Claude API Key 路由已暂停，请重新检测后再接单",
                    ));
                }
                return Ok(MarketSourceMeta {
                    source_kind: MarketSourceKind::AnthropicApi,
                    upstream_origin: "https://api.anthropic.com".to_owned(),
                    source_model: bare.to_owned(),
                });
            }
            return Err(MarketEligibilityError::PolicyLocalOnly(ERR_OAUTH_LOCAL_ONLY));
        }

        if provider == "custom"
            && (upstream_model.starts_with("ollama/")
                || ollama_models.iter().any(|m| m.id() == upstream_model))
        {
            return Err(MarketEligibilityError::PolicyLocalOnly(ERR_CUSTOM_LOCAL_ONLY));
        }

        if self.vm_workspace {
            return Err(MarketEligibilityError::PolicyLocalOnly(ERR_CUSTOM_LOCAL_ONLY));
        }

        match provider {
            "codex" => {
                if allow_oauth {
                    Ok(MarketSourceMeta {
                        source_kind: MarketSourceKind::OauthCodex,
                        upstream_origin: "https://chatgpt.com".to_owned(),
                        source_model: upstream_model.to_owned(),
                    })
                } else {
                    Err(MarketEligibilityError::PolicyLocalOnly(ERR_OAUTH_LOCAL_ONLY))
                }
            }
            "kiro" => {
                if allow_oauth {
                    Ok(MarketSourceMeta {
                        source_kind: MarketSourceKind::OauthCodex,
                        upstream_origin: "https://kiro.dev".to_owned(),
                        source_model: upstream_model.to_owned(),
                    })
                } else {
                    Err(MarketEligibilityError::PolicyLocalOnly(ERR_OAUTH_LOCAL_ONLY))
                }
            }
            "custom" => {
                let matching_official = |a: &&Account| {
                    a.provider == "custom"
                        && (a.models_checked_at.is_none()
                            || a.models.iter().any(|m| m == upstream_model))
                        && a.upstream_base
                            .as_deref()
                            .and_then(crate::connections::normalize_origin)
                            .as_deref()
                            == Some("https://api.openai.com")
                };
                if accounts.iter().any(|a| a.enabled && matching_official(&a)) {
                    Ok(MarketSourceMeta {
                        source_kind: MarketSourceKind::OpenAiApi,
                        upstream_origin: "https://api.openai.com".to_owned(),
                        source_model: upstream_model.to_owned(),
                    })
                } else if accounts.iter().any(|a| matching_official(&a)) {
                    Err(MarketEligibilityError::TemporarilyUnavailable(
                        "此模型账号已停用",
                    ))
                } else {
                    Err(MarketEligibilityError::PolicyLocalOnly(ERR_CUSTOM_LOCAL_ONLY))
                }
            }
            _ => Err(MarketEligibilityError::PolicyLocalOnly(ERR_CUSTOM_LOCAL_ONLY)),
        }
    }

    pub async fn import_cli(&self, provider: &str) -> Result<usize> {
        self.require_legacy_accounts()?;
        if provider == "kiro" {
            return crate::kiro::import_local(self).await;
        }
        ensure!(
            matches!(provider, "claude" | "codex"),
            "unsupported subscription provider"
        );
        let provider = provider.to_string();
        let found =
            tokio::task::spawn_blocking(move || crate::cli_scan::load_all(&provider)).await?;
        ensure!(
            !found.is_empty(),
            "no CLI login found; sign in with the vendor CLI or use OAuth"
        );
        let mut count = 0;
        for item in found {
            self.persist_credential(item.cred, "imported", None).await?;
            count += 1;
        }
        Ok(count)
    }
    pub async fn persist_credential(
        &self,
        cred: cli_import::CliCred,
        origin: &str,
        base: Option<String>,
    ) -> Result<()> {
        self.require_legacy_accounts()?;
        let _guard = self.mutation.lock().await;
        let id = cred.account_hint.clone().unwrap_or_else(|| {
            format!("{}-{}", cred.provider, cli_import::token_fingerprint(&cred))
        });
        let reference = keychain::token_ref(&cred.provider, &id);
        let refresh_ref = keychain::refresh_ref(&cred.provider, &id);
        keychain::set(&reference, &cred.access_token)?;
        if let Some(refresh) = &cred.refresh_token {
            keychain::set(&refresh_ref, refresh)?;
        }
        let account = Account {
            id: id.clone(),
            provider: cred.provider,
            label: id,
            token_ref: reference,
            refresh_ref,
            enabled: true,
            expires_at: cred.expires_at,
            upstream_account_id: cred.upstream_account_id,
            upstream_base: base,
            origin: origin.into(),
            last_error: String::new(),
            models: vec![],
            models_checked_at: None,
            discovery_error: String::new(),
        };
        let mut accounts = self.accounts.read().await.clone();
        if let Some(old) = accounts
            .iter_mut()
            .find(|a| a.id == account.id && a.provider == account.provider)
        {
            *old = account;
        } else {
            accounts.push(account);
        }
        self.save_accounts(accounts).await
    }
    pub const OAUTH_COMPLETED_FLOW_TTL_SECS: i64 = 120;

    /// Prune completed OAuth flows older than `ttl_secs`, and if completed unpolled flows
    /// would still block the 8-flow cap, evict oldest completed entries while keeping active
    /// pending flows intact.
    pub(crate) fn prune_oauth_flows_map(
        flows: &mut std::collections::HashMap<String, crate::state::OAuthFlowEntry>,
        current_ts: i64,
        ttl_secs: i64,
    ) {
        flows.retain(|_, entry| {
            entry
                .finished_at
                .is_none_or(|done_at| current_ts.saturating_sub(done_at) < ttl_secs)
        });
        while flows.len() >= 8 {
            let oldest_completed = flows
                .iter()
                .filter_map(|(id, entry)| entry.finished_at.map(|ts| (id.clone(), ts)))
                .min_by_key(|(_, ts)| *ts)
                .map(|(id, _)| id);
            match oldest_completed {
                Some(id) => {
                    flows.remove(&id);
                }
                None => break,
            }
        }
    }

    pub async fn begin_oauth(self: &Arc<Self>, provider: &str) -> Result<Value> {
        self.require_legacy_accounts()?;
        ensure!(
            matches!(provider, "claude" | "codex"),
            "unsupported provider"
        );
        {
            let mut flows = self.flows.write().await;
            Self::prune_oauth_flows_map(&mut flows, now(), Self::OAUTH_COMPLETED_FLOW_TTL_SECS);
            ensure!(flows.len() < 8, "too many active flows");
        }
        let p =
            oauth::provider(provider).ok_or_else(|| anyhow::anyhow!("provider not configured"))?;
        let (url, future) = oauth::begin(&p).await?;
        let id = uuid::Uuid::new_v4().simple().to_string();
        self.submitters
            .write()
            .await
            .insert(id.clone(), future.submitter());
        self.flows
            .write()
            .await
            .insert(id.clone(), crate::state::OAuthFlowEntry::pending());
        let app = self.clone();
        let flow = id.clone();
        let provider = provider.to_string();
        tokio::spawn(async move {
            let result: Result<()> = async {
                let code = tokio::time::timeout(std::time::Duration::from_secs(300), future.wait())
                    .await??;
                let tokens = oauth::exchange(&p, &code).await?;
                let access = tokens["access_token"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| anyhow::anyhow!("provider did not return an access token"))?;
                let metadata =
                    cli_import::jwt_claims(tokens["id_token"].as_str().unwrap_or(access))
                        .unwrap_or_default();
                let cred = cli_import::CliCred {
                    provider: provider.clone(),
                    access_token: access.into(),
                    refresh_token: tokens["refresh_token"].as_str().map(String::from),
                    expires_at: tokens["expires_in"].as_i64().map(|v| now() + v),
                    account_hint: metadata["email"].as_str().map(String::from),
                    plan: None,
                    upstream_account_id: metadata["https://api.openai.com/auth"]
                        ["chatgpt_account_id"]
                        .as_str()
                        .map(String::from),
                };
                app.persist_credential(cred, "oauth", None).await
            }
            .await;
            app.submitters.write().await.remove(&flow);
            let value = match result {
                Ok(()) => json!({"status":"ok"}),
                Err(e) => {
                    tracing::warn!("provider login failed");
                    json!({"status":"error","error":e.to_string()})
                }
            };
            let finished_at = now();
            app.flows.write().await.insert(
                flow.clone(),
                crate::state::OAuthFlowEntry::completed(value, finished_at),
            );
            // TTL-prune completed unpolled flows independently of client polling.
            tokio::time::sleep(std::time::Duration::from_secs(
                Self::OAUTH_COMPLETED_FLOW_TTL_SECS as u64,
            ))
            .await;
            let mut flows = app.flows.write().await;
            if flows
                .get(&flow)
                .is_some_and(|e| e.finished_at == Some(finished_at))
            {
                flows.remove(&flow);
            }
        });
        Ok(json!({"flow_id":id,"auth_url":url}))
    }
    pub async fn set_account_enabled(&self, provider: &str, id: &str, enabled: bool) -> Result<()> {
        self.require_legacy_accounts()?;
        let _guard = self.mutation.lock().await;
        let mut accounts = self.accounts.read().await.clone();
        let a = accounts
            .iter_mut()
            .find(|a| a.id == id && a.provider == provider)
            .ok_or_else(|| anyhow::anyhow!("unknown account"))?;
        a.enabled = enabled;
        self.save_accounts(accounts).await
    }
    pub async fn refresh_accounts(&self) {
        if self.vm_workspace {
            return;
        }
        let accounts = self.accounts.read().await.clone();
        for a in accounts {
            if a.provider == "custom"
                || a.provider == "kiro"
                || a.expires_at.is_none_or(|exp| exp > now() + 300)
            {
                continue;
            }
            let result:Result<()>=async {
                let refresh=keychain::get(&a.refresh_ref)?.ok_or_else(||anyhow::anyhow!("refresh token unavailable; reconnect account"))?;
                let p=oauth::provider(&a.provider).ok_or_else(||anyhow::anyhow!("unknown provider"))?;
                let http=asale_client_core::http::upstream();
                let params=json!({"grant_type":"refresh_token","refresh_token":refresh,"client_id":p.client_id});
                let req=http.post(p.token_url).timeout(std::time::Duration::from_secs(30));
                let res=if p.anthropic_style{req.json(&params).send().await?}else{req.form(&params).send().await?};
                ensure!(res.status().is_success(),"provider rejected token refresh");
                let tokens:Value=res.json().await?;
                let access=tokens["access_token"].as_str().filter(|s|!s.is_empty()).ok_or_else(||anyhow::anyhow!("refresh returned no access token"))?;
                let _guard=self.mutation.lock().await;
                keychain::set(&a.token_ref,access)?;
                if let Some(r)=tokens["refresh_token"].as_str(){keychain::set(&a.refresh_ref,r)?;}
                let mut current=self.accounts.read().await.clone();
                if let Some(row)=current.iter_mut().find(|x|x.id==a.id&&x.provider==a.provider){row.expires_at=Some(now()+tokens["expires_in"].as_i64().unwrap_or(3600));row.last_error.clear();}
                self.save_accounts(current).await
            }.await;
            if result.is_err() {
                let _guard = self.mutation.lock().await;
                let mut current = self.accounts.read().await.clone();
                if let Some(row) = current
                    .iter_mut()
                    .find(|x| x.id == a.id && x.provider == a.provider)
                {
                    row.last_error =
                        "Token refresh failed; check network or reconnect the account".into();
                }
                let _ = self.save_accounts(current).await;
            }
        }
    }
    pub async fn available_models(&self) -> Vec<String> {
        if self.personal_only {
            return vec![];
        }
        let cfg = self.config.read().await.clone();
        if cfg.paused {
            return vec![];
        }
        let entries = crate::connections::saved().unwrap_or_default();
        self.available_offers_with_entries(&cfg, &entries, true).await
    }
    pub(crate) async fn available_models_with_entries(
        &self,
        cfg: &crate::config::Config,
        entries: &[crate::connections::Connection],
    ) -> Vec<String> {
        if self.personal_only || cfg.paused {
            return vec![];
        }
        self.available_offers_with_entries(cfg, entries, true).await
    }
    pub(crate) async fn local_catalog(&self) -> (Vec<String>, std::collections::BTreeMap<String, String>) {
        let cfg = self.config.read().await.clone();
        let entries = crate::connections::saved().unwrap_or_default();
        self.local_catalog_with_entries(&cfg, &entries).await
    }
    pub(crate) async fn local_catalog_with_entries(
        &self,
        cfg: &crate::config::Config,
        entries: &[crate::connections::Connection],
    ) -> (Vec<String>, std::collections::BTreeMap<String, String>) {
        let mut models = self.available_offers_with_entries(cfg, entries, false).await;
        if let Ok(Some(source)) = crate::claude_api::source() {
            if !source.paused(cfg) {
                models.extend(source.models);
            }
        }
        models.extend(self.ollama_models.read().await.iter().map(|model| model.id()));
        if !self.vm_workspace {
            let accounts = self.accounts.read().await.clone();
            let now_ts = now();
            let local_pool = self.local_pool.lock().unwrap_or_else(|e| e.into_inner());
            for a in accounts.iter().filter(|a| a.enabled) {
                for m in &a.models {
                    if local_pool.any_sellable(&a.provider, m, now_ts) {
                        models.push(m.clone());
                    }
                }
            }
        }
        #[cfg(feature = "oauth-preview")]
        if crate::claude_oauth_preview::model_ready(self).await {
            models.push(crate::claude_oauth_preview::MODEL.into());
        }
        let mut reserved: std::collections::HashSet<&str> = models.iter().map(String::as_str).collect();
        for offer in cfg.offers.iter() {
            if offer.enabled || reserved.contains(offer.model.as_str()) {
                reserved.extend([offer.model.as_str(), offer.upstream_model.as_str()]);
            }
        }
        let (ids, aliases) = crate::connections::local_ids_from_entries(entries, &reserved);
        models.extend(ids);
        models.sort_unstable();
        models.dedup();
        (models, aliases)
    }
    pub async fn local_models(&self) -> Vec<String> {
        self.local_catalog().await.0
    }
    async fn available_offers_with_entries(
        &self,
        cfg: &crate::config::Config,
        entries: &[crate::connections::Connection],
        for_market: bool,
    ) -> Vec<String> {
        if for_market && self.is_daily_market_cap_reached_for(&cfg.quota_guard) {
            return vec![];
        }
        let local = self.ollama_models.read().await.clone();
        let accounts = if self.vm_workspace {
            Vec::new()
        } else {
            self.accounts.read().await.clone()
        };
        let claude = if self.vm_workspace {
            crate::claude_api::sale_models(cfg)
        } else {
            vec![]
        };
        let now_ts = now();
        let quota_guard = for_market.then_some(&cfg.quota_guard);
        let oauth_market_allowed = self.oauth_market_allowed();
        let mut out = Vec::new();
        for o in cfg.offers.iter() {
            if for_market && !o.enabled {
                continue;
            }
            if for_market
                && self
                    .market_source_allowed_with_snapshots(
                        &o.provider,
                        &o.upstream_model,
                        Some(&o.wire),
                        cfg,
                        &local,
                        &accounts,
                    )
                    .is_err()
            {
                continue;
            }
            let conn_ready = if for_market {
                crate::connections::can_serve_market_healthy_in_entries(
                    entries,
                    &self.connection_pool,
                    &o.provider,
                    &o.upstream_model,
                    quota_guard,
                    oauth_market_allowed,
                    now_ts,
                )
            } else {
                crate::connections::can_serve_healthy_in_entries(
                    entries,
                    &self.connection_pool,
                    &o.provider,
                    &o.upstream_model,
                    None,
                    now_ts,
                )
            };
            let pool_ready = if for_market {
                let pool = self.pool.lock().unwrap_or_else(|e| e.into_inner());
                pool.any_sellable(&o.provider, &o.upstream_model, now_ts)
            } else {
                let local_pool = self.local_pool.lock().unwrap_or_else(|e| e.into_inner());
                local_pool.any_sellable(&o.provider, &o.upstream_model, now_ts)
            };
            let ready = conn_ready
                || (!for_market
                    && o.provider == "custom"
                    && local.iter().any(|model| model.id() == o.upstream_model))
                || (o.provider == "claude" && claude.contains(&o.upstream_model))
                || pool_ready;
            if ready {
                out.push(o.model.clone());
            }
        }
        out
    }
}

pub struct Tokens {
    pub pool: Arc<Mutex<AccountPool>>,
    pub gateway: bool,
}
impl TokenProvider for Tokens {
    fn acquire(&self, provider: &str, model: &str) -> Option<LeasedToken> {
        let mut pool = self.pool.lock().ok()?;
        let account = pool.pick_for_sale(provider, model, None, now())?;
        let token = match keychain::get(&account.keychain_ref).ok().flatten() {
            Some(t) => t,
            None => {
                pool.on_error(
                    provider,
                    &account.account_id,
                    model,
                    UpstreamErrorKind::AuthFailed,
                    "credential unavailable",
                    now(),
                );
                return None;
            }
        };
        let session_key = format!("session:{}:{}", provider, account.account_id);
        let session = keychain::get(&session_key)
            .ok()
            .flatten()
            .unwrap_or_else(|| {
                let s = uuid::Uuid::new_v4().to_string();
                let _ = keychain::set(&session_key, &s);
                s
            });
        Some(LeasedToken {
            token,
            account_id: account.account_id,
            session_id: Some(session),
            upstream_account_id: account.upstream_account_id,
            upstream_base: account.upstream_base,
            upstream_wire: account.upstream_wire,
            upstream_model: account.upstream_model,
        })
    }
    fn saturated(&self, provider: &str, model: &str) -> bool {
        self.pool
            .lock()
            .is_ok_and(|p| p.lane_saturated(provider, model, None, now()))
    }
    fn has_alternate(&self, provider: &str, model: &str, except: &str) -> bool {
        self.pool
            .lock()
            .is_ok_and(|p| p.alternate_available(provider, model, except, now()))
    }
    fn report(&self, provider: &str, id: &str, model: &str, outcome: TaskOutcome) {
        let Ok(mut pool) = self.pool.lock() else {
            return;
        };
        match outcome {
            TaskOutcome::Success { tokens_used } => {
                pool.on_success(provider, id, model, tokens_used)
            }
            TaskOutcome::HandedOff => pool.on_handoff(provider, id, model, now()),
            other => {
                let kind = match other {
                    TaskOutcome::AuthFailed => UpstreamErrorKind::AuthFailed,
                    TaskOutcome::Blocked => UpstreamErrorKind::Blocked,
                    TaskOutcome::Unsupported => UpstreamErrorKind::Unsupported,
                    TaskOutcome::ClientUnsupported => UpstreamErrorKind::ClientUnsupported,
                    TaskOutcome::RateLimited { reset_at }
                    | TaskOutcome::QuotaExhausted { reset_at } => {
                        UpstreamErrorKind::RateLimited { reset_at }
                    }
                    _ => UpstreamErrorKind::ServerError,
                };
                pool.on_error(provider, id, model, kind, "upstream request failed", now());
            }
        }
    }
}

pub fn validate_custom_base(base: &str, allow_loopback: bool) -> Result<()> {
    let u = reqwest::Url::parse(base)?;
    let local = matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    ensure!(
        u.scheme() == "https" || (allow_loopback && local && u.scheme() == "http"),
        "custom upstream requires HTTPS (loopback HTTP requires explicit development option)"
    );
    ensure!(
        u.username().is_empty()
            && u.password().is_none()
            && u.query().is_none()
            && u.fragment().is_none(),
        "invalid upstream URL"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::OAuthFlowEntry;

    #[test]
    fn prune_oauth_flows_evicts_expired_and_unpolled_completed_flows_without_dropping_pending() {
        let mut flows = std::collections::HashMap::new();
        // 8 completed unpolled flows at t=100..107
        for i in 0..8 {
            flows.insert(
                format!("done-{i}"),
                OAuthFlowEntry::completed(json!({"status": "ok"}), 100 + i),
            );
        }

        // Before TTL expires, pruning still frees at least 1 slot so the 8-flow cap cannot lock up.
        App::prune_oauth_flows_map(&mut flows, 150, App::OAUTH_COMPLETED_FLOW_TTL_SECS);
        assert_eq!(flows.len(), 7, "oldest completed flow should be evicted when at 8-flow cap");
        assert!(!flows.contains_key("done-0"));

        // Past TTL, all completed unpolled flows are pruned automatically.
        flows.insert("active-1".into(), OAuthFlowEntry::pending());
        App::prune_oauth_flows_map(
            &mut flows,
            100 + 8 + App::OAUTH_COMPLETED_FLOW_TTL_SECS,
            App::OAUTH_COMPLETED_FLOW_TTL_SECS,
        );
        assert_eq!(flows.len(), 1);
        assert!(flows.contains_key("active-1"));
    }
}
