use crate::{
    config::{Config, Offer},
    connections::{normalize_origin, MarketSourceKind},
    state::App,
};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

fn default_pool_count() -> usize {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Candidate {
    pub(crate) id: String,
    pub(crate) upstream_id: String,
    pub(crate) provider: String,
    pub(crate) wire: String,
    pub(crate) protocol: String,
    pub(crate) oauth: bool,
    pub(crate) enabled: bool,
    pub(crate) label: String,
    pub(crate) source_model: Option<String>,
    #[serde(default)]
    pub(crate) source_kind: String,
    pub(crate) local_pricing: bool,
    #[serde(default = "default_pool_count")]
    pub(crate) pool_count: usize,
    #[serde(skip)]
    pub(crate) pool_upstreams: Vec<String>,
}

impl Candidate {
    fn new(
        id: &str,
        upstream: &str,
        provider: &str,
        wire: &str,
        protocol: &str,
        label: &str,
        source_kind: MarketSourceKind,
    ) -> Self {
        Self {
            id: id.into(),
            upstream_id: upstream.into(),
            provider: provider.into(),
            wire: wire.into(),
            protocol: protocol.into(),
            oauth: false,
            enabled: true,
            label: label.into(),
            source_model: None,
            source_kind: source_kind.as_str().into(),
            local_pricing: provider == "custom" && protocol == "ollama",
            pool_count: 1,
            pool_upstreams: Vec::new(),
        }
    }
}

fn connection_view_source_kind(connection: &Value) -> MarketSourceKind {
    if let Some(kind) = connection["source_kind"]
        .as_str()
        .and_then(MarketSourceKind::parse)
    {
        return kind;
    }
    let is_oauth = connection["oauth"] == true;
    let protocol = connection["protocol"].as_str().unwrap_or("");
    let offer_provider = connection["offer_provider"].as_str().unwrap_or("");
    if protocol == "cat_platform" {
        return MarketSourceKind::CatPlatform;
    }
    if is_oauth {
        if protocol == "messages" || offer_provider == "claude" {
            return MarketSourceKind::OauthClaude;
        }
        if protocol == "antigravity" {
            return MarketSourceKind::OauthAntigravity;
        }
        return MarketSourceKind::OauthCodex;
    }
    if protocol == "antigravity" {
        return MarketSourceKind::OauthAntigravity;
    }
    let base = connection["base"].as_str().unwrap_or("").trim();
    match protocol {
        "ollama" => MarketSourceKind::Ollama,
        "gemini_api_key" => {
            if base.is_empty()
                || normalize_origin(base).as_deref()
                    == Some("https://generativelanguage.googleapis.com")
            {
                MarketSourceKind::GeminiApi
            } else {
                MarketSourceKind::CustomUrl
            }
        }
        "messages" => {
            if normalize_origin(base).as_deref() == Some("https://api.anthropic.com") {
                MarketSourceKind::AnthropicApi
            } else {
                MarketSourceKind::CustomUrl
            }
        }
        "responses" | "chat_completions" => {
            if normalize_origin(base).as_deref() == Some("https://api.openai.com") {
                MarketSourceKind::OpenAiApi
            } else {
                MarketSourceKind::CustomUrl
            }
        }
        _ => MarketSourceKind::CustomUrl,
    }
}

struct OauthPoolMember<'a> {
    connection_id: &'a str,
    upstream_id: &'a str,
    label: &'a str,
    enabled: bool,
    healthy: bool,
}

fn oauth_pool_label(provider: &str, protocol: &str, pool_count: usize) -> String {
    if provider == "codex" || protocol == "responses" {
        format!("Codex 账号池（{pool_count} 个账号）")
    } else if protocol == "antigravity" {
        format!("Antigravity 账号池（{pool_count} 个账号）")
    } else if provider == "gemini" {
        format!("Gemini OAuth 账号池（{pool_count} 个账号）")
    } else {
        format!("{provider} 账号池（{pool_count} 个账号）")
    }
}

fn wire_for_protocol(protocol: &str) -> &'static str {
    match protocol {
        "responses" => "responses",
        "chat_completions" | "ollama" => "chat_completions",
        "gemini_api_key" | "antigravity" => "gemini",
        "messages" => "messages",
        _ => "",
    }
}

pub(crate) fn candidates(
    config: &Config,
    connections: &[Value],
    claude: &Value,
    workspace: bool,
    oauth_market_allowed: bool,
) -> Vec<Candidate> {
    let mut rows: Vec<Candidate> = Vec::new();
    if workspace
        && claude["paused"] == false
        && claude["base_url"].as_str().unwrap_or("").is_empty()
    {
        for id in claude["models"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            rows.push(Candidate::new(
                id,
                &format!("claude-api/{id}"),
                "claude",
                "messages",
                "messages",
                "Claude API Key",
                MarketSourceKind::AnthropicApi,
            ));
        }
    }
    let mut oauth_groups: std::collections::HashMap<
        (String, String, String),
        Vec<OauthPoolMember<'_>>,
    > = std::collections::HashMap::new();
    for connection in connections {
        let source_kind = connection_view_source_kind(connection);
        if source_kind.check_market_allowed(oauth_market_allowed).is_err() {
            continue;
        }
        let is_oauth = matches!(
            source_kind,
            MarketSourceKind::OauthCodex | MarketSourceKind::OauthAntigravity
        );
        if !is_oauth {
            continue;
        }
        let protocol = connection["protocol"].as_str().unwrap_or("");
        let wire = connection["wire"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| wire_for_protocol(protocol));
        let enabled = connection["enabled"].as_bool().unwrap_or(true);
        let healthy = enabled
            && connection["pool_health"]["status"]
                .as_str()
                .is_none_or(|status| status == "healthy");
        let label = connection["label"].as_str().unwrap_or("");
        for model in connection["models"].as_array().into_iter().flatten() {
            let (Some(name), Some(upstream), Some(provider), Some(connection_id)) = (
                model["name"].as_str(),
                model["id"].as_str(),
                connection["offer_provider"].as_str(),
                connection["id"].as_str(),
            ) else {
                continue;
            };
            let canonical = name.trim().trim_start_matches("models/");
            let key = (provider.to_owned(), wire.to_owned(), canonical.to_owned());
            let members = oauth_groups.entry(key).or_default();
            if !members.iter().any(|m| m.connection_id == connection_id) {
                members.push(OauthPoolMember {
                    connection_id,
                    upstream_id: upstream,
                    label,
                    enabled,
                    healthy,
                });
            }
        }
    }

    let mut emitted_oauth: std::collections::HashSet<(String, String, String)> =
        std::collections::HashSet::new();

    for connection in connections {
        let source_kind = connection_view_source_kind(connection);
        if source_kind.check_market_allowed(oauth_market_allowed).is_err() {
            continue;
        }
        let is_oauth = matches!(
            source_kind,
            MarketSourceKind::OauthCodex | MarketSourceKind::OauthAntigravity
        );
        let protocol = connection["protocol"].as_str().unwrap_or("");
        let wire = connection["wire"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| wire_for_protocol(protocol));
        let enabled = connection["enabled"].as_bool().unwrap_or(true);
        for model in connection["models"].as_array().into_iter().flatten() {
            let (Some(name), Some(upstream), Some(provider), Some(connection_id)) = (
                model["name"].as_str(),
                model["id"].as_str(),
                connection["offer_provider"].as_str(),
                connection["id"].as_str(),
            ) else {
                continue;
            };
            let canonical = name.trim().trim_start_matches("models/");
            let clean_id: String = canonical.chars().take(128).collect();
            if is_oauth {
                let key = (provider.to_owned(), wire.to_owned(), canonical.to_owned());
                if !emitted_oauth.insert(key.clone()) {
                    continue;
                }
                let Some(group) = oauth_groups.get(&key) else {
                    continue;
                };
                let existing_offer = config
                    .offers
                    .iter()
                    .find(|o| {
                        o.enabled
                            && o.model == clean_id
                            && group.iter().any(|m| m.upstream_id == o.upstream_model)
                    })
                    .or_else(|| {
                        config.offers.iter().find(|o| {
                            o.model == clean_id
                                && group.iter().any(|m| m.upstream_id == o.upstream_model)
                        })
                    })
                    .or_else(|| {
                        config.offers.iter().find(|o| {
                            o.enabled && group.iter().any(|m| m.upstream_id == o.upstream_model)
                        })
                    })
                    .or_else(|| {
                        config
                            .offers
                            .iter()
                            .find(|o| group.iter().any(|m| m.upstream_id == o.upstream_model))
                    });
                let rep = existing_offer
                    .and_then(|o| group.iter().find(|m| m.upstream_id == o.upstream_model))
                    .or_else(|| group.iter().find(|m| m.enabled && m.healthy))
                    .or_else(|| group.iter().find(|m| m.enabled))
                    .unwrap_or(&group[0]);
                let id = existing_offer
                    .map(|o| o.model.clone())
                    .unwrap_or_else(|| {
                        let taken = clean_id.is_empty()
                            || rows.iter().any(|r| r.id == clean_id)
                            || config.offers.iter().any(|o| {
                                o.model == clean_id
                                    && !group.iter().any(|m| m.upstream_id == o.upstream_model)
                            });
                        if !taken {
                            clean_id.clone()
                        } else {
                            format!(
                                "{}-{}",
                                canonical.chars().take(100).collect::<String>(),
                                rep.connection_id.chars().take(8).collect::<String>()
                            )
                        }
                    });
                let pool_count = group.len();
                let label = if pool_count > 1 {
                    oauth_pool_label(provider, protocol, pool_count)
                } else {
                    rep.label.to_owned()
                };
                let mut row = Candidate::new(
                    &id,
                    rep.upstream_id,
                    provider,
                    wire,
                    protocol,
                    &label,
                    source_kind,
                );
                row.oauth = true;
                row.enabled = group.iter().any(|m| m.enabled);
                row.source_model = Some(canonical.into());
                row.local_pricing = false;
                row.pool_count = pool_count;
                row.pool_upstreams = group.iter().map(|m| m.upstream_id.to_owned()).collect();
                rows.push(row);
                continue;
            }
            let id = config
                .offers
                .iter()
                .find(|o| o.upstream_model == upstream)
                .map(|o| o.model.clone())
                .unwrap_or_else(|| {
                    let taken = clean_id.is_empty()
                        || rows.iter().any(|r| r.id == clean_id)
                        || config
                            .offers
                            .iter()
                            .any(|o| o.model == clean_id && o.upstream_model != upstream);
                    if !taken {
                        clean_id.clone()
                    } else {
                        format!(
                            "{}-{}",
                            canonical.chars().take(100).collect::<String>(),
                            connection_id.chars().take(8).collect::<String>()
                        )
                    }
                });
            let mut row = Candidate::new(
                &id,
                upstream,
                provider,
                wire,
                protocol,
                connection["label"].as_str().unwrap_or(""),
                source_kind,
            );
            row.oauth = false;
            row.enabled = enabled;
            row.source_model = Some(canonical.into());
            row.local_pricing = false;
            rows.push(row);
        }
    }
    rows
}

#[derive(Deserialize)]
pub(crate) struct Edit {
    model: String,
    upstream: Option<String>,
    input: Option<String>,
    output: Option<String>,
    #[serde(default)]
    enabled: Option<bool>,
    #[serde(default)]
    use_platform_bid: Option<bool>,
}

async fn ineligible_reason_for_edit(app: &App, edit: &Edit, connections: &[Value]) -> Option<&'static str> {
    if let Some(upstream) = edit.upstream.as_deref() {
        if crate::connections::is_model_id(upstream) {
            if let Ok((conn, _)) = crate::connections::resolve_connection_model(upstream) {
                if let Err(err) = app
                    .market_source_allowed(conn.offer_provider(), upstream)
                    .await
                {
                    return Some(err.message());
                }
            }
        }
        if upstream.starts_with("ollama/") {
            return Some(crate::connections::ERR_CUSTOM_LOCAL_ONLY);
        }
    }
    let clean_model = edit.model.trim().trim_start_matches("models/");
    for connection in connections {
        let source_kind = connection_view_source_kind(connection);
        let Err(reason) = source_kind.check_market_allowed(app.oauth_market_allowed()) else {
            continue;
        };
        let matches = connection["models"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|m| {
                let name = m["name"].as_str().unwrap_or("").trim().trim_start_matches("models/");
                let id = m["id"].as_str().unwrap_or("");
                name == clean_model
                    || id == edit.model
                    || edit.upstream.as_deref() == Some(id)
            });
        if matches {
            return Some(reason);
        }
    }
    if app
        .ollama_models
        .read()
        .await
        .iter()
        .any(|m| m.id() == edit.model || m.name == edit.model)
    {
        return Some(crate::connections::ERR_CUSTOM_LOCAL_ONLY);
    }
    None
}

pub(crate) async fn save(app: &App, edits: Vec<Edit>) -> Result<()> {
    ensure!(
        !edits.is_empty() && edits.len() <= 128,
        "请选择 1 至 128 个模型"
    );
    let disabled_models: Vec<String> = {
        let _guard = app.mutation.lock().await;
        let mut cfg = app.config.read().await.clone();
        let now_ts = crate::state::now();
        let connections = crate::connections::views_with_context(
            &app.connection_pool,
            Some(&app.proxy_clients),
            Some(&cfg.quota_guard),
            now_ts,
        )?;
        let claude = super::control::claude_view(&cfg);
        let rows = candidates(
            &cfg,
            &connections,
            &claude,
            app.vm_workspace,
            app.oauth_market_allowed(),
        );
        let catalog = app.pricing.read().await;
        let mut seen = std::collections::HashSet::new();
        let mut newly_disabled = Vec::new();
        for edit in edits {
            ensure!(seen.insert(edit.model.clone()), "一个模型只能提交一项报价");
            let mut matches = rows.iter().filter(|r| {
                r.id == edit.model
                    && edit.upstream.as_ref().is_none_or(|id| {
                        *id == r.upstream_id || r.pool_upstreams.iter().any(|u| u == id)
                    })
            });
            let row = match matches.next() {
                Some(row) => row,
                None => {
                    if let Some(reason) = ineligible_reason_for_edit(app, &edit, &connections).await {
                        anyhow::bail!(reason);
                    }
                    anyhow::bail!("找不到可报价的模型，请刷新模型列表");
                }
            };
            ensure!(matches.next().is_none(), "请指定来源模型 ID");
            let meta = app
                .market_source_allowed_with_wire(&row.provider, &row.upstream_id, Some(&row.wire))
                .await
                .map_err(|err| anyhow::anyhow!(err.message()))?;
            let reference = if row.local_pricing {
                None
            } else {
                catalog.price(row.source_model.as_ref().unwrap_or(&row.id))
            };
            let price = |value: Option<String>, fallback: Option<f64>| {
                value
                    .filter(|v| !v.trim().is_empty())
                    .or_else(|| fallback.map(|v| v.to_string()))
                    .context("缺少参考价，请填写单价")
            };
            let existing = cfg.offers.iter().find(|o| o.model == row.id).cloned();
            let next_enabled = edit
                .enabled
                .unwrap_or_else(|| existing.as_ref().map_or(true, |old| old.enabled));
            let next_use_platform_bid = edit
                .use_platform_bid
                .unwrap_or_else(|| existing.as_ref().is_some_and(|old| old.use_platform_bid));
            if existing.as_ref().is_some_and(|old| old.enabled) && !next_enabled {
                newly_disabled.push(row.id.clone());
            } else if next_enabled {
                app.clear_pending_quote_disable(&row.id);
            }
            let offer = Offer {
                model: row.id.clone(),
                provider: row.provider.clone(),
                upstream_model: row.upstream_id.clone(),
                input_price_per_m: price(edit.input, reference.map(|pair| pair.0))?,
                output_price_per_m: price(edit.output, reference.map(|pair| pair.1))?,
                enabled: next_enabled,
                wire: row.wire.clone(),
                use_platform_bid: next_use_platform_bid,
                source_kind: meta.source_kind.as_str().to_owned(),
            };
            if let Some(old) = cfg.offers.iter_mut().find(|o| o.model == offer.model) {
                *old = offer;
            } else {
                cfg.offers.push(offer);
            }
        }
        drop(catalog);
        app.save_config_locked(cfg).await?;
        newly_disabled
    };
    if !disabled_models.is_empty() {
        app.disable_gateway_quotes(disabled_models, "save_quotes")
            .await;
    }
    Ok(())
}
