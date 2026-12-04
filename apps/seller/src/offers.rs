use crate::{
    accounts::Account,
    config::{Config, Offer},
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
            local_pricing: provider == "custom" && protocol == "ollama",
            pool_count: 1,
            pool_upstreams: Vec::new(),
        }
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
        format!("Codex 账号池 · {pool_count} 个账号")
    } else if protocol == "antigravity" || provider == "gemini" {
        format!("Gemini OAuth 账号池 · {pool_count} 个账号")
    } else {
        format!("{provider} 账号池 · {pool_count} 个账号")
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

fn wire_for_account_provider(provider: &str) -> &'static str {
    match provider {
        "codex" => "responses",
        "claude" => "messages",
        "gemini" => "gemini",
        _ => "chat_completions",
    }
}

pub(crate) fn candidates(
    config: &Config,
    accounts: &[Account],
    connections: &[Value],
    ollama: &[String],
    claude: &Value,
    workspace: bool,
) -> Vec<Candidate> {
    let mut rows: Vec<_> = ollama
        .iter()
        .map(|id| Candidate::new(id, id, "custom", "chat_completions", "ollama", "Ollama"))
        .collect();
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
            ));
        }
    }
    for account in accounts {
        for id in &account.models {
            if !rows
                .iter()
                .any(|r| r.id == *id && r.provider == account.provider)
            {
                let mut row = Candidate::new(
                    id,
                    id,
                    &account.provider,
                    wire_for_account_provider(&account.provider),
                    &account.provider,
                    &account.provider,
                );
                row.local_pricing = account.provider == "custom";
                rows.push(row);
            }
        }
    }
    let mut oauth_groups: std::collections::HashMap<
        (String, String, String),
        Vec<OauthPoolMember<'_>>,
    > = std::collections::HashMap::new();
    for connection in connections {
        let is_oauth = connection["oauth"] == true;
        if !is_oauth {
            continue;
        }
        let protocol = connection["protocol"].as_str().unwrap_or("");
        let offer_provider = connection["offer_provider"].as_str().unwrap_or("");
        // Claude OAuth stays deferred/excluded; Codex OAuth and Antigravity (Gemini) OAuth are sellable.
        if offer_provider == "claude" || protocol == "messages" {
            continue;
        }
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
        let is_oauth = connection["oauth"] == true;
        let protocol = connection["protocol"].as_str().unwrap_or("");
        let offer_provider = connection["offer_provider"].as_str().unwrap_or("");
        // Claude OAuth stays deferred/excluded; Codex OAuth and Antigravity (Gemini) OAuth are sellable.
        if is_oauth && (offer_provider == "claude" || protocol == "messages") {
            continue;
        }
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
                let mut row =
                    Candidate::new(&id, rep.upstream_id, provider, wire, protocol, &label);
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
            );
            row.oauth = false;
            row.enabled = enabled;
            row.source_model = Some(canonical.into());
            row.local_pricing = protocol == "ollama";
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
}

pub(crate) async fn save(app: &App, edits: Vec<Edit>) -> Result<()> {
    ensure!(
        !edits.is_empty() && edits.len() <= 128,
        "请选择 1 至 128 个模型"
    );
    let _guard = app.mutation.lock().await;
    let mut cfg = app.config.read().await.clone();
    let accounts = if app.vm_workspace {
        vec![]
    } else {
        app.accounts.read().await.clone()
    };
    let now_ts = crate::state::now();
    let connections = crate::connections::views_with_context(
        &app.connection_pool,
        Some(&app.proxy_clients),
        Some(&cfg.quota_guard),
        now_ts,
    )?;
    let ollama: Vec<_> = app
        .ollama_models
        .read()
        .await
        .iter()
        .map(|m| m.id())
        .collect();
    let claude = super::control::claude_view(&cfg);
    let rows = candidates(
        &cfg,
        &accounts,
        &connections,
        &ollama,
        &claude,
        app.vm_workspace,
    );
    let catalog = app.pricing.read().await;
    let mut seen = std::collections::HashSet::new();
    for edit in edits {
        ensure!(seen.insert(edit.model.clone()), "一个模型只能提交一项报价");
        let mut matches = rows.iter().filter(|r| {
            r.id == edit.model
                && edit.upstream.as_ref().is_none_or(|id| {
                    *id == r.upstream_id || r.pool_upstreams.iter().any(|u| u == id)
                })
        });
        let row = matches
            .next()
            .context("找不到可报价的模型，请刷新模型列表")?;
        ensure!(matches.next().is_none(), "请指定上游模型 ID");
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
        let mut offer = Offer {
            model: row.id.clone(),
            provider: row.provider.clone(),
            upstream_model: row.upstream_id.clone(),
            input_price_per_m: price(edit.input, reference.map(|pair| pair.0))?,
            output_price_per_m: price(edit.output, reference.map(|pair| pair.1))?,
            enabled: edit.enabled.unwrap_or(true),
            wire: row.wire.clone(),
        };
        if let Some(old) = cfg.offers.iter_mut().find(|o| o.model == offer.model) {
            offer.enabled = edit.enabled.unwrap_or(old.enabled);
            *old = offer;
        } else {
            cfg.offers.push(offer);
        }
    }
    drop(catalog);
    app.save_config_locked(cfg).await
}
