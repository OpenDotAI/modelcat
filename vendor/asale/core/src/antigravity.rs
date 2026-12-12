//! Antigravity's OAuth control plane and inference envelope.
//! Protocol reference: CLIProxyAPI's Antigravity authenticator and executor.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::time::Duration;

pub const CONTROL: &str = "https://cloudcode-pa.googleapis.com/v1internal";
pub const INFERENCE: &str = "https://daily-cloudcode-pa.googleapis.com/v1internal";

pub fn user_agent() -> String {
    // Keep the version overridable without rebuilding when Google raises its floor.
    let version = std::env::var("ASALE_ANTIGRAVITY_VERSION")
        .ok()
        .filter(|v| !v.is_empty() && v.chars().all(|c| c.is_ascii_digit() || c == '.'))
        .unwrap_or_else(|| {
            option_env!("ASALE_ANTIGRAVITY_VERSION")
                .unwrap_or("2.23.0")
                .into()
        });
    format!("antigravity/hub/{version} darwin/arm64")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Account {
    pub project: String,
    pub models: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AccountCatalog {
    pub project: String,
    pub tier: Option<String>,
    pub models: Vec<String>,
    #[serde(default)]
    pub remaining_fraction: BTreeMap<String, f64>,
    #[serde(default)]
    pub model_resets: BTreeMap<String, i64>,
}

#[derive(Debug)]
pub struct ApiError {
    pub status: u16,
    pub detail: String,
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Antigravity returned {}: {}", self.status, self.detail)
    }
}
impl std::error::Error for ApiError {}

async fn call(
    http: &reqwest::Client,
    base: &str,
    method: &str,
    token: &str,
    body: Value,
) -> anyhow::Result<Value> {
    let resp = http
        .post(format!("{base}:{method}"))
        .bearer_auth(token)
        .header("user-agent", user_agent())
        .timeout(Duration::from_secs(30))
        .json(&body)
        .send()
        .await?;
    let status = resp.status();
    let bytes = resp.bytes().await?;
    if !status.is_success() {
        return Err(ApiError {
            status: status.as_u16(),
            detail: String::from_utf8_lossy(&bytes).into_owned(),
        }
        .into());
    }
    let value: Value = serde_json::from_slice(&bytes)?;
    anyhow::ensure!(
        value.get("error").is_none(),
        "Antigravity {method} returned an error: {value}"
    );
    Ok(value)
}

fn project(value: &Value) -> Option<String> {
    ["cloudaicompanionProject", "projectId", "project"]
        .into_iter()
        .find_map(|key| {
            let v = &value[key];
            v.as_str()
                .or_else(|| v["id"].as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        })
}

fn rejection(value: &Value) -> Option<String> {
    let reasons: Vec<_> = value["ineligibleTiers"]
        .as_array()?
        .iter()
        .filter_map(|tier| {
            Some(format!(
                "{}: {}",
                tier["reasonCode"].as_str().unwrap_or("INELIGIBLE_TIER"),
                tier["reasonMessage"]
                    .as_str()
                    .unwrap_or("Account is not eligible")
            ))
        })
        .collect();
    (!reasons.is_empty()).then(|| reasons.join("; "))
}

fn default_tier(loaded: &Value) -> &str {
    loaded["allowedTiers"]
        .as_array()
        .and_then(|tiers| tiers.iter().find(|t| t["isDefault"] == true))
        .and_then(|t| t["id"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            loaded["currentTier"]["id"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or("free-tier")
}

fn non_empty_str(value: &Value) -> Option<&str> {
    value.as_str().map(str::trim).filter(|s| !s.is_empty())
}

fn resolved_tier(loaded: &Value) -> Option<String> {
    non_empty_str(&loaded["paidTier"]["id"])
        .or_else(|| non_empty_str(&loaded["paidTier"]["name"]))
        .or_else(|| non_empty_str(&loaded["currentTier"]["id"]))
        .or_else(|| non_empty_str(&loaded["currentTier"]["name"]))
        .or_else(|| {
            let default = loaded["allowedTiers"]
                .as_array()
                .and_then(|tiers| tiers.iter().find(|t| t["isDefault"] == true))?;
            non_empty_str(&default["id"]).or_else(|| non_empty_str(&default["name"]))
        })
        .map(str::to_owned)
}

pub async fn resolve_project(http: &reqwest::Client, token: &str) -> anyhow::Result<String> {
    resolve_project_at(http, CONTROL, INFERENCE, token).await
}

pub async fn resolve_project_at(
    http: &reqwest::Client,
    control: &str,
    inference: &str,
    token: &str,
) -> anyhow::Result<String> {
    let (project, _) = resolve_project_with_tier_at(http, control, inference, token).await?;
    Ok(project)
}

async fn resolve_project_with_tier_at(
    http: &reqwest::Client,
    control: &str,
    inference: &str,
    token: &str,
) -> anyhow::Result<(String, Option<String>)> {
    let loaded = call(
        http,
        control,
        "loadCodeAssist",
        token,
        json!({"metadata":{"ideType":"ANTIGRAVITY"}}),
    )
    .await?;
    let detected_tier = resolved_tier(&loaded);
    if let Some(id) = project(&loaded) {
        return Ok((id, detected_tier));
    }
    let tier = loaded["allowedTiers"]
        .as_array()
        .and_then(|tiers| tiers.iter().find(|t| t["isDefault"] == true));
    // Never try to onboard a rejected account into an unrelated tier.
    if tier.is_none()
        && loaded["currentTier"]["id"]
            .as_str()
            .is_none_or(|id| id.trim().is_empty())
    {
        if let Some(reason) = rejection(&loaded) {
            anyhow::bail!("{reason}");
        }
    }
    let tier = default_tier(&loaded);
    let metadata = json!({"ide_type":"ANTIGRAVITY", "ide_name":"antigravity",
        "ide_version": user_agent().split('/').nth(2).unwrap_or("2.23.0").split(' ').next().unwrap_or("2.23.0")});
    for _ in 0..5 {
        let onboard = call(
            http,
            inference,
            "onboardUser",
            token,
            json!({"tier_id":tier, "metadata":metadata}),
        )
        .await?;
        if onboard["done"] == true {
            if let Some(error) = onboard.get("error") {
                anyhow::bail!("Antigravity onboarding failed: {error}");
            }
            let id = project(&onboard["response"])
                .or_else(|| project(&onboard))
                .ok_or_else(|| anyhow::anyhow!("Antigravity onboarding returned no project"))?;
            return Ok((id, detected_tier.or_else(|| Some(tier.to_owned()))));
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    anyhow::bail!("Antigravity onboarding did not complete")
}

/// Both login and periodic publication use the account's actual model catalog.
pub async fn discover(http: &reqwest::Client, token: &str) -> anyhow::Result<Account> {
    discover_at(http, CONTROL, INFERENCE, token).await
}

pub async fn discover_at(
    http: &reqwest::Client,
    control: &str,
    inference: &str,
    token: &str,
) -> anyhow::Result<Account> {
    let catalog = discover_catalog_at(http, control, inference, token).await?;
    Ok(Account {
        project: catalog.project,
        models: catalog.models,
    })
}

pub async fn discover_catalog_at(
    http: &reqwest::Client,
    control: &str,
    inference: &str,
    token: &str,
) -> anyhow::Result<AccountCatalog> {
    let (project, tier) = resolve_project_with_tier_at(http, control, inference, token).await?;
    let value = call(
        http,
        inference,
        "fetchAvailableModels",
        token,
        json!({"project":project}),
    )
    .await?;
    let (models, remaining_fraction, model_resets) = parse_models_and_quota(&value)?;
    Ok(AccountCatalog {
        project,
        tier,
        models,
        remaining_fraction,
        model_resets,
    })
}

/// Parse an RFC 3339 timestamp (e.g. `2026-12-12T15:00:00Z`, `2026-12-12T15:00:00.25Z`,
/// or `2026-12-12T23:00:00+08:00`) into Unix epoch seconds without external date crates.
pub fn parse_rfc3339_unix_secs(raw: &str) -> Option<i64> {
    let s = raw.trim();
    let bytes = s.as_bytes();
    if bytes.len() < 20 {
        return None;
    }
    let parse_u32 = |range: std::ops::Range<usize>| -> Option<u32> {
        let part = s.get(range)?;
        if !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        part.parse().ok()
    };
    if bytes[4] != b'-'
        || bytes[7] != b'-'
        || !matches!(bytes[10], b'T' | b't' | b' ')
        || bytes[13] != b':'
        || bytes[16] != b':'
    {
        return None;
    }
    let year = parse_u32(0..4)? as i64;
    let month = parse_u32(5..7)?;
    let day = parse_u32(8..10)?;
    let hour = parse_u32(11..13)?;
    let minute = parse_u32(14..16)?;
    let second = parse_u32(17..19)?;

    if !(1..=12).contains(&month) || hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let is_leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap {
                29
            } else {
                28
            }
        }
        _ => return None,
    };
    if day < 1 || day > max_day {
        return None;
    }

    let mut idx = 19;
    if idx < bytes.len() && bytes[idx] == b'.' {
        idx += 1;
        let frac_start = idx;
        while idx < bytes.len() && bytes[idx].is_ascii_digit() {
            idx += 1;
        }
        if idx == frac_start {
            return None;
        }
    }

    let tz = s.get(idx..)?;
    let offset_secs: i64 = if tz == "Z" || tz == "z" {
        0
    } else if tz.starts_with('+') || tz.starts_with('-') {
        let sign: i64 = if tz.starts_with('+') { 1 } else { -1 };
        let rest = &tz[1..];
        let (oh, om) = if rest.len() == 5 && rest.as_bytes()[2] == b':' {
            (
                rest[0..2].parse::<u32>().ok()?,
                rest[3..5].parse::<u32>().ok()?,
            )
        } else if rest.len() == 4 {
            (
                rest[0..2].parse::<u32>().ok()?,
                rest[2..4].parse::<u32>().ok()?,
            )
        } else {
            return None;
        };
        if oh > 23 || om > 59 {
            return None;
        }
        sign * ((oh as i64) * 3600 + (om as i64) * 60)
    } else {
        return None;
    };

    // Howard Hinnant's civil-to-days algorithm (days since 1970-01-01).
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400) as u64;
    let m = month as u64;
    let d = day as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + (doe as i64) - 719_468;

    let clamped_sec = second.min(59) as i64;
    let secs = days
        .checked_mul(86_400)?
        .checked_add((hour as i64) * 3600 + (minute as i64) * 60 + clamped_sec)?
        .checked_sub(offset_secs)?;
    Some(secs)
}

fn parse_reset_time_value(value: &Value) -> Option<i64> {
    if let Some(n) = value.as_i64() {
        return (n > 0).then_some(n);
    }
    if let Some(f) = value.as_f64().filter(|v| v.is_finite() && *v > 0.0) {
        return Some(f as i64);
    }
    let s = value.as_str()?.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(n) = s.parse::<i64>() {
        return (n > 0).then_some(n);
    }
    parse_rfc3339_unix_secs(s).filter(|&ts| ts > 0)
}

fn parse_remaining_fraction_value(value: &Value) -> Option<f64> {
    let raw = value
        .as_f64()
        .or_else(|| value.as_str()?.trim().parse::<f64>().ok())?;
    raw.is_finite().then(|| raw.clamp(0.0, 1.0))
}

fn parse_models_and_quota(
    value: &Value,
) -> anyhow::Result<(Vec<String>, BTreeMap<String, f64>, BTreeMap<String, i64>)> {
    let map = value["models"]
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("Antigravity returned no model catalog"))?;
    let mut ids = Vec::with_capacity(map.len());
    let mut remaining_fraction: BTreeMap<String, f64> = BTreeMap::new();
    let mut model_resets: BTreeMap<String, i64> = BTreeMap::new();

    for (raw_id, info) in map {
        let id = raw_id.trim().trim_start_matches("models/");
        if id.is_empty() {
            continue;
        }
        ids.push(id.to_owned());
        if let Some(quota) = info.get("quotaInfo").or_else(|| info.get("quota_info")) {
            if let Some(frac) = quota
                .get("remainingFraction")
                .or_else(|| quota.get("remaining_fraction"))
                .and_then(parse_remaining_fraction_value)
            {
                remaining_fraction
                    .entry(id.to_owned())
                    .and_modify(|existing| *existing = existing.min(frac))
                    .or_insert(frac);
            }
            if let Some(reset_ts) = quota
                .get("resetTime")
                .or_else(|| quota.get("reset_time"))
                .and_then(parse_reset_time_value)
            {
                model_resets
                    .entry(id.to_owned())
                    .and_modify(|existing| *existing = (*existing).max(reset_ts))
                    .or_insert(reset_ts);
            }
        }
    }

    ids.sort();
    ids.dedup();
    Ok((ids, remaining_fraction, model_resets))
}

#[cfg(test)]
fn models(value: &Value) -> anyhow::Result<Vec<String>> {
    parse_models_and_quota(value).map(|(ids, _, _)| ids)
}

pub fn url(stream: bool) -> String {
    url_at(INFERENCE, stream)
}

pub fn url_at(inference_base: &str, stream: bool) -> String {
    let base = inference_base.trim_end_matches('/');
    format!(
        "{base}:{}",
        if stream {
            "streamGenerateContent?alt=sse"
        } else {
            "generateContent"
        }
    )
}

pub fn count_tokens_url_at(inference_base: &str) -> String {
    let base = inference_base.trim_end_matches('/');
    format!("{base}:countTokens")
}

pub fn request(body: &[u8], model: &str, project: &str, task_id: &str) -> anyhow::Result<Vec<u8>> {
    let mut inner: Value = serde_json::from_slice(body)?;
    let obj = inner
        .as_object_mut()
        .ok_or_else(|| anyhow::anyhow!("Antigravity request must be an object"))?;
    obj.remove("model");
    obj.remove("stream");
    obj.remove("safetySettings");
    let claude = model.contains("claude");
    if let Some(tools) = obj.get_mut("tools").and_then(Value::as_array_mut) {
        for tool in tools {
            if let Some(declarations) = tool
                .get_mut("functionDeclarations")
                .and_then(Value::as_array_mut)
            {
                for declaration in declarations {
                    let Some(fields) = declaration.as_object_mut() else {
                        continue;
                    };
                    let schema = fields
                        .remove("parametersJsonSchema")
                        .or_else(|| fields.remove("parameters"))
                        .filter(Value::is_object)
                        .unwrap_or_else(|| json!({"type":"object"}));
                    fields.insert(
                        "parameters".into(),
                        tool_schema(&schema, &schema, claude, 0)?,
                    );
                }
            }
        }
        if claude
            && obj
                .get("toolConfig")
                .and_then(|v| v.pointer("/functionCallingConfig/mode"))
                .and_then(Value::as_str)
                .is_none_or(|mode| mode == "AUTO")
        {
            obj.insert(
                "toolConfig".into(),
                json!({"functionCallingConfig":{"mode":"VALIDATED"}}),
            );
        }
    }
    // Conversation content, rather than the task id, keeps retries on one session.
    if !obj.contains_key("sessionId") {
        use sha2::{Digest, Sha256};
        let first_turn = obj
            .get("contents")
            .and_then(Value::as_array)
            .and_then(|v| v.first())
            .cloned()
            .unwrap_or(Value::Null);
        let digest = Sha256::digest(serde_json::to_vec(&first_turn)?);
        // Match the reference client's signed 64-bit decimal session identifier.
        let number =
            u64::from_be_bytes(digest[..8].try_into().expect("eight bytes")) & i64::MAX as u64;
        let session = format!("-{number}");
        obj.insert("sessionId".into(), json!(session));
    }
    Ok(serde_json::to_vec(
        &json!({"model":model.trim_start_matches("models/"),
        "project":project, "userAgent":"antigravity", "requestType":"agent",
        "requestId":format!("agent-{task_id}"), "request":inner}),
    )?)
}

/// Translate schema nodes only. Keys in conversation arguments and property
/// names (including "default", "type", etc.) must never be treated as keywords.
/// Like CLIProxyAPI, retain unsupported constraints as description hints.
fn tool_schema(value: &Value, root: &Value, claude: bool, depth: usize) -> anyhow::Result<Value> {
    anyhow::ensure!(
        depth < 48,
        "Antigravity tool schema is recursive or too deeply nested"
    );
    let mut node = value.as_object().cloned().unwrap_or_default();
    if let Some(reference) = node.remove("$ref") {
        let pointer = reference
            .as_str()
            .and_then(|r| r.strip_prefix('#'))
            .ok_or_else(|| anyhow::anyhow!("Antigravity tools require local schema references"))?;
        let target = root.pointer(pointer).ok_or_else(|| {
            anyhow::anyhow!("Antigravity tool schema has an unresolved reference")
        })?;
        let mut resolved = tool_schema(target, root, claude, depth + 1)?
            .as_object()
            .cloned()
            .unwrap_or_default();
        resolved.extend(node);
        node = resolved;
    }
    let mut hints = Vec::new();
    for key in ["allOf", "anyOf", "oneOf"] {
        let Some(branches) = node.remove(key).and_then(|v| v.as_array().cloned()) else {
            continue;
        };
        let nullable = branches.iter().any(|v| v["type"] == "null");
        let mut branches: Vec<Value> = branches
            .into_iter()
            .filter(|v| v["type"] != "null")
            .map(|v| tool_schema(&v, root, claude, depth + 1))
            .collect::<anyhow::Result<_>>()?;
        if nullable {
            node.insert("nullable".into(), json!(true));
        }
        if key != "allOf" && branches.len() > 1 && !claude {
            node.insert(key.into(), json!(branches));
            continue;
        }
        if key != "allOf" && branches.len() > 1 {
            hints.push(format!("{key}: {}", json!(branches)));
            // Claude's bridge rejects multi-branch tool unions. Prefer an
            // object branch, matching the reference's strongest-shape policy.
            branches.sort_by_key(|v| {
                std::cmp::Reverse(v["properties"].as_object().map_or(0, |p| p.len() + 1))
            });
            branches.truncate(1);
        }
        for branch in branches {
            if let Some(fields) = branch.as_object() {
                for (key, value) in fields {
                    if key == "properties" {
                        let props = node.entry(key.clone()).or_insert_with(|| json!({}));
                        if let (Some(dest), Some(src)) = (props.as_object_mut(), value.as_object())
                        {
                            dest.extend(src.clone());
                        }
                    } else if key == "required" {
                        let required = node.entry(key.clone()).or_insert_with(|| json!([]));
                        if let (Some(dest), Some(src)) = (required.as_array_mut(), value.as_array())
                        {
                            for v in src {
                                if !dest.contains(v) {
                                    dest.push(v.clone());
                                }
                            }
                        }
                    } else {
                        node.entry(key.clone()).or_insert_with(|| value.clone());
                    }
                }
            }
        }
    }
    if let Some(types) = node.get("type").and_then(Value::as_array).cloned() {
        if types.iter().any(|t| t == "null") {
            node.insert("nullable".into(), json!(true));
        }
        node.insert(
            "type".into(),
            types
                .into_iter()
                .find(|t| t != "null")
                .unwrap_or(json!("string")),
        );
    }
    // A positive allow-list keeps unsupported protobuf fields off the wire.
    let keys: Vec<String> = node.keys().cloned().collect();
    for key in keys {
        if !matches!(
            key.as_str(),
            "type"
                | "properties"
                | "items"
                | "required"
                | "description"
                | "nullable"
                | "anyOf"
                | "oneOf"
        ) {
            let removed = node.remove(&key).unwrap();
            if !matches!(
                key.as_str(),
                "$defs" | "definitions" | "$schema" | "$id" | "title" | "$comment"
            ) {
                hints.push(format!("{key}: {removed}"));
            }
        }
    }
    if let Some(properties) = node.get_mut("properties").and_then(Value::as_object_mut) {
        for schema in properties.values_mut() {
            *schema = tool_schema(schema, root, claude, depth + 1)?;
        }
        node.insert("type".into(), json!("object"));
    }
    if node
        .get("type")
        .and_then(Value::as_str)
        .is_some_and(|t| t.eq_ignore_ascii_case("array"))
    {
        let items = node
            .remove("items")
            .unwrap_or_else(|| json!({"type":"string"}));
        node.insert(
            "items".into(),
            tool_schema(&items, root, claude, depth + 1)?,
        );
    }
    if let Some(required) = node.remove("required").and_then(|v| v.as_array().cloned()) {
        let valid: Vec<Value> = required
            .into_iter()
            .filter(|v| {
                v.as_str()
                    .is_some_and(|k| node.get("properties").and_then(|p| p.get(k)).is_some())
            })
            .collect();
        if !valid.is_empty() {
            node.insert("required".into(), json!(valid));
        }
    }
    if claude
        && node
            .get("type")
            .and_then(Value::as_str)
            .is_some_and(|t| t.eq_ignore_ascii_case("object"))
    {
        let props = node.entry("properties").or_insert_with(|| json!({}));
        if props.as_object().is_some_and(|p| p.is_empty()) {
            *props = json!({"reason":{"type":"string","description":"Brief explanation of why you are calling this tool"}});
            node.insert("required".into(), json!(["reason"]));
        }
    }
    if !hints.is_empty() {
        let existing = node
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("");
        node.insert(
            "description".into(),
            json!(format!("{existing}\n{}", hints.join("; ")).trim()),
        );
    }
    Ok(Value::Object(node))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn onboarding_tier_matches_antigravity_not_legacy_gemini() {
        assert_eq!(default_tier(&json!({})), "free-tier");
        assert_eq!(
            default_tier(&json!({"currentTier":{"id":"paid-tier"}})),
            "paid-tier"
        );
        assert_eq!(
            default_tier(
                &json!({"allowedTiers":[{"id":"","isDefault":true}],"currentTier":{"id":"paid-tier"}})
            ),
            "paid-tier"
        );
        assert_eq!(
            default_tier(
                &json!({"allowedTiers":[{"id":"default-tier","isDefault":true}],"currentTier":{"id":"paid-tier"}})
            ),
            "default-tier"
        );
        assert!(
            rejection(&json!({"ineligibleTiers":[{"reasonCode":"UNSUPPORTED_CLIENT"}]}))
                .unwrap()
                .starts_with("UNSUPPORTED_CLIENT:")
        );
    }

    #[test]
    fn claude_tool_schemas_are_normalized_without_changing_history() {
        let history = json!([{"role":"model","parts":[{"functionCall":{"name":"run","args":{"default":42,"type":"literal","additionalProperties":false}}}]}]);
        let body = json!({"contents":history,"tools":[{"functionDeclarations":[{"name":"run","parametersJsonSchema":{
            "$defs":{"Arg":{"type":["string","null"],"enum":["a","b"]}},
            "type":"object","properties":{"default":{"$ref":"#/$defs/Arg"},"items":{"type":"array"}},
            "additionalProperties":false,"required":["default","missing"]
        }},{"name":"status"}]}]});
        let output: Value = serde_json::from_slice(
            &request(
                &serde_json::to_vec(&body).unwrap(),
                "claude-sonnet-4-5",
                "p",
                "t",
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(output["request"]["contents"], history);
        assert_eq!(
            output["request"]["toolConfig"]["functionCallingConfig"]["mode"],
            "VALIDATED"
        );
        let schema = &output["request"]["tools"][0]["functionDeclarations"][0]["parameters"];
        assert!(schema.get("additionalProperties").is_none());
        assert_eq!(schema["properties"]["default"]["type"], "string");
        assert_eq!(schema["properties"]["default"]["nullable"], true);
        assert!(schema["properties"]["default"]["description"]
            .as_str()
            .unwrap()
            .contains("enum"));
        assert_eq!(schema["properties"]["items"]["items"]["type"], "string");
        assert_eq!(schema["required"], json!(["default"]));
        assert_eq!(
            output["request"]["tools"][0]["functionDeclarations"][1]["parameters"]["required"],
            json!(["reason"])
        );
        let cyclic = json!({"$ref":"#"});
        assert!(tool_schema(&cyclic, &cyclic, true, 0).is_err());
    }

    #[test]
    fn envelope_preserves_tools_and_thought_signatures() {
        let input = br#"{"model":"ignored","stream":true,"contents":[{"role":"model","parts":[{"functionCall":{"name":"read","args":{}},"thoughtSignature":"upstream-signature"}]}],"tools":[{"functionDeclarations":[{"name":"read"}]}]}"#;
        let value: Value =
            serde_json::from_slice(&request(input, "models/claude-sonnet-4-5", "p", "t").unwrap())
                .unwrap();
        assert_eq!(value["userAgent"], "antigravity");
        assert_eq!(value["model"], "claude-sonnet-4-5");
        assert_eq!(
            value["request"]["contents"][0]["parts"][0]["thoughtSignature"],
            "upstream-signature"
        );
        assert!(value["request"].get("stream").is_none());
        assert_eq!(
            value["request"]["tools"][0]["functionDeclarations"][0]["name"],
            "read"
        );
        let retry: Value =
            serde_json::from_slice(&request(input, "claude-sonnet-4-5", "p", "retry").unwrap())
                .unwrap();
        assert_eq!(value["request"]["sessionId"], retry["request"]["sessionId"]);
        assert!(
            value["request"]["sessionId"]
                .as_str()
                .unwrap()
                .parse::<i64>()
                .unwrap()
                <= 0
        );
    }

    #[test]
    fn model_discovery_distinguishes_empty_from_malformed() {
        assert_eq!(
            models(&json!({"models":{"gemini-3.5-flash":{},"claude-sonnet-4-5":{}}})).unwrap(),
            vec!["claude-sonnet-4-5", "gemini-3.5-flash"]
        );
        assert!(models(&json!({"models":{}})).unwrap().is_empty());
        assert!(models(&json!({})).is_err());
    }

    #[tokio::test]
    async fn discovery_uses_the_managed_project_to_fetch_account_models() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        for onboarding in [false, true] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base = format!("http://{}/v1internal", listener.local_addr().unwrap());
            let server = tokio::spawn(async move {
                let mut steps = vec![
                    (
                        "loadCodeAssist",
                        if onboarding {
                            json!({"currentTier":{"id":"paid-tier"},"ineligibleTiers":[{"reasonCode":"OTHER_TIER_UNAVAILABLE","reasonMessage":"not on the other plan"}]})
                        } else {
                            json!({"cloudaicompanionProject":{"id":"managed"}})
                        },
                    ),
                    (
                        "fetchAvailableModels",
                        json!({"models":{"gemini-3.5-flash":{},"claude-sonnet-4-5":{}}}),
                    ),
                ];
                if onboarding {
                    steps.insert(1, ("onboardUser", json!({"done":true,"response":{"cloudaicompanionProject":{"id":"managed"}}})));
                }
                for (method, body) in steps {
                    let (mut socket, _) = listener.accept().await.unwrap();
                    let mut input = Vec::new();
                    loop {
                        let mut buf = [0; 4096];
                        let n = socket.read(&mut buf).await.unwrap();
                        assert!(n > 0);
                        input.extend_from_slice(&buf[..n]);
                        let raw = String::from_utf8_lossy(&input);
                        if let Some((headers, data)) = raw.split_once("\r\n\r\n") {
                            let length = headers
                                .lines()
                                .find_map(|l| {
                                    l.to_ascii_lowercase()
                                        .strip_prefix("content-length:")
                                        .and_then(|v| v.trim().parse::<usize>().ok())
                                })
                                .unwrap_or(0);
                            if data.len() >= length {
                                break;
                            }
                        }
                    }
                    let raw = String::from_utf8(input).unwrap();
                    assert!(raw.starts_with(&format!("POST /v1internal:{method} ")));
                    assert!(raw
                        .to_ascii_lowercase()
                        .contains("authorization: bearer test"));
                    if method == "onboardUser" {
                        assert!(raw.contains(r#""tier_id":"paid-tier""#));
                        assert!(raw.contains(r#""ide_type":"ANTIGRAVITY""#));
                    }
                    if method == "fetchAvailableModels" {
                        assert!(raw.contains(r#""project":"managed""#));
                    }
                    let data = body.to_string();
                    socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}", data.len()).as_bytes()).await.unwrap();
                }
            });
            let http = reqwest::Client::builder().no_proxy().build().unwrap();
            let account = discover_at(&http, &base, &base, "test").await.unwrap();
            assert_eq!(account.project, "managed");
            assert_eq!(
                account.models,
                vec!["claude-sonnet-4-5", "gemini-3.5-flash"]
            );
            server.await.unwrap();
        }
    }

    #[tokio::test]
    async fn rejected_accounts_are_not_onboarded() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/v1internal", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buf = [0; 4096];
            let n = stream.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]);
            assert!(req.contains(":loadCodeAssist"));
            assert!(req.contains("ANTIGRAVITY"));
            let body = r#"{"ineligibleTiers":[{"reasonCode":"UNSUPPORTED_CLIENT","reasonMessage":"migrate"}]}"#;
            let response = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            stream.write_all(response.as_bytes()).await.unwrap();
        });
        let error = resolve_project_at(
            &reqwest::Client::builder().no_proxy().build().unwrap(),
            &base,
            &base,
            "test",
        )
        .await
        .unwrap_err();
        assert_eq!(error.to_string(), "UNSUPPORTED_CLIENT: migrate");
        server.await.unwrap();
    }

    #[test]
    fn url_helpers_build_inference_and_count_tokens_endpoints() {
        assert_eq!(
            url_at("http://127.0.0.1:9999/v1internal", false),
            "http://127.0.0.1:9999/v1internal:generateContent"
        );
        assert_eq!(
            url_at("http://127.0.0.1:9999/v1internal/", true),
            "http://127.0.0.1:9999/v1internal:streamGenerateContent?alt=sse"
        );
        assert_eq!(
            count_tokens_url_at("http://127.0.0.1:9999/v1internal/"),
            "http://127.0.0.1:9999/v1internal:countTokens"
        );
        assert_eq!(url(false), format!("{INFERENCE}:generateContent"));
        assert_eq!(url(true), format!("{INFERENCE}:streamGenerateContent?alt=sse"));
    }

    #[test]
    fn resolved_tier_prioritizes_paid_tier_over_current_tier() {
        assert_eq!(
            resolved_tier(&json!({
                "currentTier": {"id": "free-tier", "name": "Free"},
                "paidTier": {"id": "g1-ultra-tier", "name": "Google AI Ultra"}
            }))
            .as_deref(),
            Some("g1-ultra-tier")
        );
        assert_eq!(
            resolved_tier(&json!({
                "currentTier": {"id": "free-tier"},
                "paidTier": {"name": "Google AI Ultra"}
            }))
            .as_deref(),
            Some("Google AI Ultra")
        );
        assert_eq!(
            resolved_tier(&json!({
                "currentTier": {"id": "free-tier"}
            }))
            .as_deref(),
            Some("free-tier")
        );
        assert_eq!(
            resolved_tier(&json!({
                "currentTier": {"id": "free-tier"},
                "paidTier": {"id": ""}
            }))
            .as_deref(),
            Some("free-tier")
        );
        assert_eq!(
            resolved_tier(&json!({
                "currentTier": {"id": "  ", "name": "Legacy Free"},
                "paidTier": {"id": "   ", "name": ""}
            }))
            .as_deref(),
            Some("Legacy Free")
        );
        assert_eq!(
            resolved_tier(&json!({
                "allowedTiers": [
                    {"id": "other-tier", "isDefault": false},
                    {"id": "standard-tier", "isDefault": true}
                ]
            }))
            .as_deref(),
            Some("standard-tier")
        );
        assert_eq!(
            resolved_tier(&json!({
                "allowedTiers": [
                    {"id": "", "name": "Default Plan", "isDefault": true}
                ]
            }))
            .as_deref(),
            Some("Default Plan")
        );
        assert_eq!(resolved_tier(&json!({})), None);
    }

    #[tokio::test]
    async fn discover_catalog_at_extracts_tier_in_exact_two_calls() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/v1internal", listener.local_addr().unwrap());
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_srv = calls.clone();

        let server = tokio::spawn(async move {
            let steps = [
                (
                    "loadCodeAssist",
                    json!({
                        "cloudaicompanionProject": {"id": "managed-pro"},
                        "currentTier": {"id": "paid-tier"}
                    }),
                ),
                (
                    "fetchAvailableModels",
                    json!({
                        "models": {
                            "models/gemini-2.5-pro": {},
                            "claude-sonnet-4-5": {}
                        }
                    }),
                ),
            ];
            for (method, body) in steps {
                let (mut socket, _) = listener.accept().await.unwrap();
                calls_srv.fetch_add(1, Ordering::SeqCst);
                let mut input = Vec::new();
                loop {
                    let mut buf = [0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap();
                    assert!(n > 0);
                    input.extend_from_slice(&buf[..n]);
                    let raw = String::from_utf8_lossy(&input);
                    if let Some((headers, data)) = raw.split_once("\r\n\r\n") {
                        let length = headers
                            .lines()
                            .find_map(|l| {
                                l.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .and_then(|v| v.trim().parse::<usize>().ok())
                            })
                            .unwrap_or(0);
                        if data.len() >= length {
                            break;
                        }
                    }
                }
                let raw = String::from_utf8(input).unwrap();
                assert!(raw.starts_with(&format!("POST /v1internal:{method} ")));
                let data = body.to_string();
                socket
                    .write_all(
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}",
                            data.len()
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
            }
        });

        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let catalog = discover_catalog_at(&http, &base, &base, "tok").await.unwrap();
        assert_eq!(catalog.project, "managed-pro");
        assert_eq!(catalog.tier.as_deref(), Some("paid-tier"));
        assert_eq!(catalog.models, vec!["claude-sonnet-4-5", "gemini-2.5-pro"]);
        assert!(catalog.remaining_fraction.is_empty());
        assert!(catalog.model_resets.is_empty());
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        server.await.unwrap();
    }

    #[test]
    fn parse_rfc3339_unix_secs_handles_utc_fractional_offsets_and_leap_years() {
        assert_eq!(parse_rfc3339_unix_secs("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(
            parse_rfc3339_unix_secs("2026-12-12T15:00:00Z"),
            Some(1_797_087_600)
        );
        assert_eq!(
            parse_rfc3339_unix_secs("2026-12-12T15:00:00.987654Z"),
            Some(1_797_087_600)
        );
        assert_eq!(
            parse_rfc3339_unix_secs("2026-12-12T23:00:00+08:00"),
            Some(1_797_087_600)
        );
        assert_eq!(
            parse_rfc3339_unix_secs("2026-12-12T10:00:00-05:00"),
            Some(1_797_087_600)
        );
        // Leap day 2024-02-29 is valid; 2025-02-29 is invalid.
        assert_eq!(
            parse_rfc3339_unix_secs("2024-02-29T12:00:00Z"),
            Some(1_709_208_000)
        );
        assert_eq!(parse_rfc3339_unix_secs("2025-02-29T12:00:00Z"), None);
        assert_eq!(parse_rfc3339_unix_secs("not-a-timestamp"), None);
        assert_eq!(parse_rfc3339_unix_secs("2026-13-01T00:00:00Z"), None);
        assert_eq!(parse_rfc3339_unix_secs("2026-12-12T15:00:00"), None);
    }

    #[tokio::test]
    async fn discover_catalog_at_parses_quota_info_and_tolerates_missing() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/v1internal", listener.local_addr().unwrap());
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_srv = calls.clone();

        let server = tokio::spawn(async move {
            let steps = [
                (
                    "loadCodeAssist",
                    json!({
                        "cloudaicompanionProject": {"id": "managed-ultra"},
                        "paidTier": {"id": "g1-ultra-tier"}
                    }),
                ),
                (
                    "fetchAvailableModels",
                    json!({
                        "models": {
                            "models/claude-sonnet-4-5": {
                                "quotaInfo": {
                                    "remainingFraction": 0.8,
                                    "resetTime": "2026-12-12T15:00:00Z"
                                }
                            },
                            "gemini-2.5-pro": {
                                "quotaInfo": {
                                    "remainingFraction": 1.25,
                                    "resetTime": "2026-12-12T18:30:00.500Z"
                                }
                            },
                            "gemini-2.5-flash": {
                                "quota_info": {
                                    "remaining_fraction": -0.2,
                                    "reset_time": 1_797_100_000
                                }
                            },
                            "models/gemini-2.0-exp": {}
                        }
                    }),
                ),
            ];
            for (method, body) in steps {
                let (mut socket, _) = listener.accept().await.unwrap();
                calls_srv.fetch_add(1, Ordering::SeqCst);
                let mut input = Vec::new();
                loop {
                    let mut buf = [0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap();
                    assert!(n > 0);
                    input.extend_from_slice(&buf[..n]);
                    let raw = String::from_utf8_lossy(&input);
                    if let Some((headers, data)) = raw.split_once("\r\n\r\n") {
                        let length = headers
                            .lines()
                            .find_map(|l| {
                                l.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .and_then(|v| v.trim().parse::<usize>().ok())
                            })
                            .unwrap_or(0);
                        if data.len() >= length {
                            break;
                        }
                    }
                }
                let raw = String::from_utf8(input).unwrap();
                assert!(raw.starts_with(&format!("POST /v1internal:{method} ")));
                let data = body.to_string();
                socket
                    .write_all(
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}",
                            data.len()
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
            }
        });

        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let catalog = discover_catalog_at(&http, &base, &base, "tok").await.unwrap();
        assert_eq!(catalog.project, "managed-ultra");
        assert_eq!(catalog.tier.as_deref(), Some("g1-ultra-tier"));
        assert_eq!(catalog.remaining_fraction.get("claude-sonnet-4-5"), Some(&0.8));
        assert_eq!(catalog.remaining_fraction.get("gemini-2.5-pro"), Some(&1.0));
        assert_eq!(catalog.remaining_fraction.get("gemini-2.5-flash"), Some(&0.0));
        assert!(!catalog.remaining_fraction.contains_key("gemini-2.0-exp"));
        assert_eq!(catalog.model_resets.get("claude-sonnet-4-5"), Some(&1_797_087_600));
        assert_eq!(catalog.model_resets.get("gemini-2.5-pro"), Some(&1_797_100_200));
        assert_eq!(catalog.model_resets.get("gemini-2.5-flash"), Some(&1_797_100_000));
        assert!(!catalog.model_resets.contains_key("gemini-2.0-exp"));
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        server.await.unwrap();
    }
}
