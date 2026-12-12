//! Public base list prices and curated official model catalog (SSOT via CAT
//! `GET <cat_gateway_url>/market/api/pricing`, with disk cache and optional
//! `models.dev` price-only fallback). A service task owns background refresh;
//! management clients read the in-memory snapshot.
use crate::{
    connections,
    state::{data_dir, now, App},
};
use anyhow::{anyhow, ensure, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::PathBuf,
    sync::Arc,
    time::Duration,
};

const MODELS_DEV_URL: &str = "https://models.dev/api.json";
const DAY: i64 = 86400;
const MAX_NON_CHAT_PATTERNS_PER_KIND: usize = 256;
const MAX_NON_CHAT_PATTERN_LEN: usize = 128;
const VENDORS: &[&str] = &[
    "openai",
    "anthropic",
    "deepseek",
    "google",
    "xai",
    "mistral",
    "cohere",
    "moonshotai",
    "zai",
    "alibaba",
];

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Price {
    vendor: String,
    input: f64,
    output: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    release_date: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct NonChatModelFilters {
    #[serde(default)]
    pub exact: Vec<String>,
    #[serde(default)]
    pub prefixes: Vec<String>,
    #[serde(default)]
    pub substrings: Vec<String>,
    #[serde(default)]
    pub suffixes: Vec<String>,
}

fn sanitize_filter_patterns(patterns: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for raw in patterns {
        let trimmed = raw.trim();
        if trimmed.is_empty()
            || trimmed.len() > MAX_NON_CHAT_PATTERN_LEN
            || !trimmed.is_ascii()
            || trimmed.bytes().any(|b| b.is_ascii_control())
        {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if seen.insert(lower.clone()) {
            out.push(lower);
            if out.len() >= MAX_NON_CHAT_PATTERNS_PER_KIND {
                break;
            }
        }
    }
    out
}

fn normalize_model_id_for_filter(raw: &str) -> String {
    let mut clean = raw.trim().to_ascii_lowercase();
    if let Some(rest) = clean.strip_prefix("connection/") {
        if let Some((_, after)) = rest.split_once('/') {
            clean = after.to_owned();
        }
    }
    if let Some(rest) = clean.strip_prefix("pin/") {
        if let Some((_, after)) = rest.split_once('/') {
            clean = after.to_owned();
        }
    }
    if let Some(rest) = clean.strip_prefix("cat/") {
        if let Some((_, after)) = rest.split_once("/my/") {
            clean = after.to_owned();
        } else if let Some((_, after)) = rest.split_once('/') {
            clean = after.to_owned();
        } else {
            clean = rest.to_owned();
        }
    }
    loop {
        if let Some(rest) = clean.strip_prefix("my/") {
            clean = rest.to_owned();
        } else if let Some(rest) = clean.strip_prefix("pool/") {
            clean = rest.to_owned();
        } else if let Some(rest) = clean.strip_prefix("models/") {
            clean = rest.to_owned();
        } else {
            break;
        }
    }
    clean.trim().to_owned()
}

impl NonChatModelFilters {
    pub fn sanitized(self) -> Self {
        Self {
            exact: sanitize_filter_patterns(self.exact),
            prefixes: sanitize_filter_patterns(self.prefixes),
            substrings: sanitize_filter_patterns(self.substrings),
            suffixes: sanitize_filter_patterns(self.suffixes),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.exact.is_empty()
            && self.prefixes.is_empty()
            && self.substrings.is_empty()
            && self.suffixes.is_empty()
    }

    /// Minimal compact offline fallback used ONLY when CAT has not yet returned
    /// `non_chat_filters` via `GET /market/api/pricing`.
    pub fn minimal_offline_fallback() -> Self {
        Self {
            exact: vec!["imagen".into(), "veo".into(), "sora".into()],
            prefixes: vec![
                "tab_".into(),
                "imagen-".into(),
                "veo-".into(),
                "sora-".into(),
                "lyria-".into(),
                "tts-".into(),
                "dall-e".into(),
            ],
            substrings: vec![
                "nano-banana".into(),
                "-image-".into(),
                "-tts".into(),
                "whisper".into(),
                "embedding".into(),
                "moderation".into(),
            ],
            suffixes: vec!["-image".into()],
        }
    }

    pub fn matches(&self, raw_model: &str) -> bool {
        let lower = normalize_model_id_for_filter(raw_model);
        if lower.is_empty() {
            return false;
        }
        fn norm_pattern(p: &str) -> std::borrow::Cow<'_, str> {
            if p.bytes().any(|b| b.is_ascii_uppercase()) {
                std::borrow::Cow::Owned(p.to_ascii_lowercase())
            } else {
                std::borrow::Cow::Borrowed(p)
            }
        }
        self.exact.iter().any(|p| {
            let pat = norm_pattern(p);
            !pat.is_empty() && lower == pat.as_ref()
        }) || self.prefixes.iter().any(|p| {
            let pat = norm_pattern(p);
            !pat.is_empty() && lower.starts_with(pat.as_ref())
        }) || self.substrings.iter().any(|p| {
            let pat = norm_pattern(p);
            !pat.is_empty() && lower.contains(pat.as_ref())
        }) || self.suffixes.iter().any(|p| {
            let pat = norm_pattern(p);
            !pat.is_empty() && lower.ends_with(pat.as_ref())
        })
    }
}

#[derive(Default, Clone, Deserialize, Serialize)]
pub(crate) struct Catalog {
    checked: i64,
    etag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_url: Option<String>,
    #[serde(default)]
    curated_official: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub non_chat_filters: Option<NonChatModelFilters>,
    models: BTreeMap<String, Vec<Price>>,
    #[serde(skip)]
    failed: bool,
}

impl Catalog {
    /// Parse CAT `GET /market/api/pricing` JSON payload.
    pub(crate) fn parse_cat_pricing(body: &[u8]) -> Result<Self> {
        let source: Value = serde_json::from_slice(body)?;
        let rows = source
            .get("models")
            .and_then(Value::as_array)
            .ok_or_else(|| anyhow!("missing models array in CAT pricing response"))?;
        let non_chat_filters = source
            .get("non_chat_filters")
            .and_then(|v| serde_json::from_value::<NonChatModelFilters>(v.clone()).ok())
            .map(NonChatModelFilters::sanitized)
            .filter(|f| !f.is_empty());
        let mut catalog = Self {
            curated_official: true,
            non_chat_filters,
            ..Self::default()
        };
        for item in rows {
            let Some(id) = item
                .get("model")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let official = item.get("official").filter(|v| v.is_object());
            let current = item.get("current").filter(|v| v.is_object());
            let vendor = official
                .and_then(|o| o.get("provider"))
                .and_then(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase())
                .unwrap_or_default();
            let input_micros = official
                .and_then(|o| o.get("input_micros_per_m"))
                .and_then(Value::as_f64)
                .or_else(|| {
                    current
                        .and_then(|c| c.get("input_micros_per_m"))
                        .and_then(Value::as_f64)
                });
            let output_micros = official
                .and_then(|o| o.get("output_micros_per_m"))
                .and_then(Value::as_f64)
                .or_else(|| {
                    current
                        .and_then(|c| c.get("output_micros_per_m"))
                        .and_then(Value::as_f64)
                });
            let (Some(input_micros), Some(output_micros)) = (input_micros, output_micros) else {
                continue;
            };
            if input_micros < 0.0 || output_micros < 0.0 {
                continue;
            }
            let release_date = item
                .get("release_date")
                .and_then(Value::as_str)
                .or_else(|| official.and_then(|o| o.get("release_date")).and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            let price = Price {
                vendor,
                input: input_micros / 1_000_000.0,
                output: output_micros / 1_000_000.0,
                release_date,
            };
            catalog.models.entry(id.to_owned()).or_default().push(price);
        }
        ensure!(!catalog.models.is_empty(), "empty CAT pricing catalog");
        Ok(catalog)
    }

    fn parse_models_dev(body: &[u8]) -> Result<Self> {
        let source: Value = serde_json::from_slice(body)?;
        let mut catalog = Self::default();
        for &vendor in VENDORS {
            let Some(models) = source[vendor]["models"].as_object() else {
                continue;
            };
            for (id, model) in models {
                if !model["modalities"]["output"]
                    .as_array()
                    .is_some_and(|m| m.iter().any(|v| v == "text"))
                {
                    continue;
                }
                let cost = &model["cost"];
                let (Some(input), Some(output)) = (cost["input"].as_f64(), cost["output"].as_f64())
                else {
                    continue;
                };
                if input < 0.0 || output < 0.0 {
                    continue;
                }
                let release_date = model
                    .get("release_date")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
                let price = Price {
                    vendor: vendor.into(),
                    input,
                    output,
                    release_date,
                };
                catalog.models.entry(id.clone()).or_default().push(price);
            }
        }
        ensure!(!catalog.models.is_empty(), "empty pricing catalog");
        Ok(catalog)
    }

    fn lookup(&self, name: &str) -> Option<&Price> {
        if let Some((vendor, id)) = name.split_once('/') {
            if vendor.eq_ignore_ascii_case("my") || vendor.eq_ignore_ascii_case("models") {
                return self.lookup(id);
            }
            return self
                .models
                .get(id)?
                .iter()
                .find(|p| p.vendor.eq_ignore_ascii_case(vendor));
        }
        match self.models.get(name)?.as_slice() {
            [only] => Some(only),
            _ => None,
        }
    }

    pub(crate) fn price(&self, id: &str) -> Option<(f64, f64)> {
        self.lookup(id).map(|p| (p.input, p.output))
    }

    /// Look up the SSOT `release_date` (`YYYY-MM-DD`) for a model ID, accepting
    /// bare IDs, `my/<id>`, `models/<id>`, and `<provider>/<id>` forms.
    pub(crate) fn release_date(&self, id: &str) -> Option<&str> {
        let trimmed = id.trim();
        if trimmed.is_empty() {
            return None;
        }
        let (vendor_hint, bare) = if let Some((prefix, rest)) = trimmed.split_once('/') {
            if prefix.eq_ignore_ascii_case("my") || prefix.eq_ignore_ascii_case("models") {
                (None, rest.trim())
            } else {
                (Some(prefix.trim()), rest.trim())
            }
        } else {
            (None, trimmed)
        };
        if bare.is_empty() {
            return None;
        }
        let entries = self.models.get(bare).or_else(|| {
            self.models
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(bare))
                .map(|(_, v)| v)
        })?;
        if let Some(vendor) = vendor_hint {
            if let Some(rd) = entries
                .iter()
                .filter(|p| p.vendor.eq_ignore_ascii_case(vendor))
                .filter_map(|p| p.release_date.as_deref())
                .max()
            {
                return Some(rd);
            }
        }
        entries.iter().filter_map(|p| p.release_date.as_deref()).max()
    }

    /// Filter & sort official cloud API models against CAT's curated SSOT catalog
    /// for `provider` (e.g. `"google"`, `"openai"`, `"anthropic"`).
    ///
    /// Safe fail-open semantics:
    /// - If this catalog is not hydrated from CAT SSOT or has no entries for `provider`,
    ///   returns `raw` unchanged.
    /// - If the intersection with `raw` is empty (e.g. brand-new model not yet in CAT),
    ///   returns `raw` unchanged so users are never locked out of their own API key.
    /// - Otherwise returns matched models sorted newest `release_date` first, then
    ///   lexicographically ascending.
    pub(crate) fn filter_and_sort_official_models(
        &self,
        provider: &str,
        raw: Vec<String>,
    ) -> Vec<String> {
        if !self.curated_official || raw.is_empty() {
            return raw;
        }
        let provider_norm = provider.trim().to_ascii_lowercase();
        if provider_norm.is_empty() {
            return raw;
        }
        let mut allowed: HashMap<String, Option<&str>> = HashMap::new();
        for (model_id, prices) in &self.models {
            let best_date = prices
                .iter()
                .filter(|p| !p.vendor.is_empty() && p.vendor.eq_ignore_ascii_case(&provider_norm))
                .map(|p| p.release_date.as_deref())
                .max();
            if let Some(release_date) = best_date {
                let key = model_id.to_ascii_lowercase();
                allowed
                    .entry(key)
                    .and_modify(|existing| {
                        if release_date > *existing {
                            *existing = release_date;
                        }
                    })
                    .or_insert(release_date);
            }
        }
        if allowed.is_empty() {
            return raw;
        }

        let mut seen = HashSet::new();
        let mut matched: Vec<(String, Option<&str>)> = Vec::new();
        for item in &raw {
            let trimmed = item.trim();
            if trimmed.is_empty() {
                continue;
            }
            let key = trimmed.to_ascii_lowercase();
            if let Some(&release_date) = allowed.get(&key) {
                if seen.insert(key) {
                    matched.push((trimmed.to_owned(), release_date));
                }
            }
        }
        if matched.is_empty() {
            return raw;
        }

        matched.sort_by(|(a_id, a_date), (b_id, b_date)| {
            b_date.cmp(a_date).then_with(|| a_id.cmp(b_id))
        });
        matched.into_iter().map(|(id, _)| id).collect()
    }

    #[allow(dead_code)]
    pub(crate) fn effective_non_chat_filters(&self) -> NonChatModelFilters {
        self.non_chat_filters
            .clone()
            .filter(|f| !f.is_empty())
            .unwrap_or_else(NonChatModelFilters::minimal_offline_fallback)
    }

    #[allow(dead_code)]
    pub(crate) fn is_non_chat_model(&self, raw_model: &str) -> bool {
        match self.non_chat_filters.as_ref().filter(|f| !f.is_empty()) {
            Some(filters) => filters.matches(raw_model),
            None => NonChatModelFilters::minimal_offline_fallback().matches(raw_model),
        }
    }

    pub(crate) fn view<'a>(&self, names: impl Iterator<Item = &'a str>) -> Value {
        let prices: BTreeMap<_, _> = names
            .filter_map(|id| self.lookup(id).map(|p| (id, p)))
            .collect();
        json!({"checked":self.checked,"failed":self.failed,"prices":prices})
    }
}

fn cache_path() -> PathBuf {
    PathBuf::from(data_dir()).join("reference-prices-v1.json")
}

async fn save_cache(catalog: &Catalog) {
    let path = cache_path();
    let tmp = path.with_extension("tmp");
    let saved: Result<()> = async {
        tokio::fs::write(&tmp, serde_json::to_vec(catalog)?).await?;
        tokio::fs::rename(&tmp, &path).await?;
        Ok(())
    }
    .await;
    if let Err(e) = saved {
        tracing::warn!("price cache write failed: {e}");
    }
}

async fn cat_pricing_url(app: &App) -> String {
    let cfg = app.config.read().await.clone();
    let binding = app.binding.read().await.clone();
    let gateway = app.effective_global_cat_gateway(&cfg, binding.as_ref());
    format!("{}/market/api/pricing", gateway.trim_end_matches('/'))
}

async fn fetch_cat_pricing(url: &str, previous: &Catalog, timeout: Duration) -> Result<Catalog> {
    let http = reqwest::Client::builder().no_proxy().build()?;
    let mut request = http.get(url).timeout(timeout);
    if previous.source_url.as_deref() == Some(url) && previous.non_chat_filters.is_some() {
        if let Some(tag) = &previous.etag {
            request = request.header("If-None-Match", tag);
        }
    }
    let mut response = request.send().await?.error_for_status()?;
    let mut next = if response.status() == reqwest::StatusCode::NOT_MODIFIED
        && previous.checked > 0
        && previous.curated_official
    {
        previous.clone()
    } else {
        let etag = response
            .headers()
            .get("etag")
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!(
                body.len() + chunk.len() <= 32 << 20,
                "pricing catalog exceeds size limit"
            );
            body.extend_from_slice(&chunk);
        }
        let mut next = Catalog::parse_cat_pricing(&body)?;
        next.etag = etag;
        next
    };
    next.source_url = Some(url.to_owned());
    next.curated_official = true;
    next.checked = now();
    next.failed = false;
    Ok(next)
}

async fn fetch_models_dev_fallback(app: &App, previous: &Catalog) -> Result<Catalog> {
    let cfg = app.config.read().await.clone();
    let mut request = connections::client(&cfg, MODELS_DEV_URL)?
        .get(MODELS_DEV_URL)
        .timeout(Duration::from_secs(40));
    if previous.source_url.as_deref() == Some(MODELS_DEV_URL) {
        if let Some(tag) = &previous.etag {
            request = request.header("If-None-Match", tag);
        }
    }
    let mut response = request.send().await?.error_for_status()?;
    let mut next = if response.status() == reqwest::StatusCode::NOT_MODIFIED && previous.checked > 0
    {
        previous.clone()
    } else {
        let etag = response
            .headers()
            .get("etag")
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!(
                body.len() + chunk.len() <= 32 << 20,
                "pricing catalog exceeds size limit"
            );
            body.extend_from_slice(&chunk);
        }
        let mut next = Catalog::parse_models_dev(&body)?;
        next.etag = etag;
        next
    };
    next.source_url = Some(MODELS_DEV_URL.to_owned());
    next.curated_official = false;
    next.non_chat_filters = previous.non_chat_filters.clone();
    next.checked = now();
    next.failed = false;
    Ok(next)
}

async fn update(app: &App, previous: &Catalog) -> Result<Catalog> {
    let url = cat_pricing_url(app).await;
    match fetch_cat_pricing(&url, previous, Duration::from_secs(20)).await {
        Ok(next) => Ok(next),
        Err(cat_err) => {
            if previous.models.is_empty() {
                tracing::warn!(
                    url = %url,
                    error = %cat_err,
                    "CAT /market/api/pricing fetch failed on empty catalog; trying models.dev price fallback"
                );
                fetch_models_dev_fallback(app, previous)
                    .await
                    .map_err(|_| cat_err)
            } else {
                Err(cat_err)
            }
        }
    }
}

fn is_loopback_url(url: &str) -> bool {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
        .is_some_and(|host| {
            host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1" || host == "::1"
        })
}

/// Ensure the CAT SSOT pricing catalog is hydrated when possible (fast path if
/// already loaded; otherwise checks disk cache and performs at most one short
/// direct fetch so even an immediate first-add benefits from SSOT filtering).
pub(crate) async fn ensure_hydrated(app: &App) -> Catalog {
    let current = app.pricing.read().await.clone();
    if current.curated_official && !current.models.is_empty() {
        return current;
    }
    if let Ok(bytes) = tokio::fs::read(cache_path()).await {
        if let Ok(cached) = serde_json::from_slice::<Catalog>(&bytes) {
            if cached.curated_official && !cached.models.is_empty() {
                *app.pricing.write().await = cached.clone();
                return cached;
            }
        }
    }
    let url = cat_pricing_url(app).await;
    if cfg!(test) && !is_loopback_url(&url) {
        return current;
    }
    match fetch_cat_pricing(&url, &current, Duration::from_secs(4)).await {
        Ok(next) => {
            save_cache(&next).await;
            *app.pricing.write().await = next.clone();
            next
        }
        Err(err) => {
            tracing::debug!(url = %url, error = %err, "on-demand CAT pricing hydration skipped (fail-open)");
            current
        }
    }
}

pub async fn maintain(app: Arc<App>) {
    let path = cache_path();
    let mut catalog: Catalog = tokio::fs::read(&path)
        .await
        .ok()
        .and_then(|v| serde_json::from_slice(&v).ok())
        .unwrap_or_default();
    *app.pricing.write().await = catalog.clone();
    let target_url = cat_pricing_url(&app).await;
    let age = now().saturating_sub(catalog.checked);
    if (0..DAY).contains(&age)
        && !catalog.models.is_empty()
        && catalog.curated_official
        && catalog.non_chat_filters.is_some()
        && catalog.source_url.as_deref() == Some(target_url.as_str())
    {
        tokio::time::sleep(Duration::from_secs((DAY - age) as u64)).await;
    }
    let mut retry = 900;
    loop {
        let wait = match update(&app, &catalog).await {
            Ok(next) => {
                catalog = next;
                save_cache(&catalog).await;
                retry = 900;
                DAY as u64
            }
            Err(e) => {
                tracing::warn!("price catalog refresh failed: {e}");
                catalog.failed = true;
                let wait = retry;
                retry = (retry * 2).min(21600);
                wait
            }
        };
        *app.pricing.write().await = catalog.clone();
        tokio::time::sleep(Duration::from_secs(wait)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_cat_pricing_json() -> Vec<u8> {
        serde_json::to_vec(&json!({
            "currency": "USD",
            "models": [
                {
                    "model": "gemini-4-neon",
                    "release_date": "2026-11-18",
                    "official": {
                        "provider": "google",
                        "input_micros_per_m": 3000000,
                        "output_micros_per_m": 15000000,
                        "release_date": "2026-11-18"
                    },
                    "current": {
                        "input_micros_per_m": 2500000,
                        "output_micros_per_m": 12000000
                    }
                },
                {
                    "model": "gemini-3.1-pro-preview",
                    "release_date": "2026-02-19",
                    "official": {
                        "provider": "google",
                        "input_micros_per_m": 2000000,
                        "output_micros_per_m": 12000000,
                        "release_date": "2026-02-19"
                    }
                },
                {
                    "model": "gemini-3.1-flash-lite-preview",
                    "release_date": "2026-03-03",
                    "official": {
                        "provider": "google",
                        "input_micros_per_m": 250000,
                        "output_micros_per_m": 1500000,
                        "release_date": "2026-03-03"
                    }
                },
                {
                    "model": "gemini-3.1-flash-image",
                    "current": {
                        "input_micros_per_m": 500000,
                        "output_micros_per_m": 3000000
                    }
                },
                {
                    "model": "gpt-6.2-astra",
                    "release_date": "2026-11-17",
                    "official": {
                        "provider": "openai",
                        "input_micros_per_m": 2500000,
                        "output_micros_per_m": 10000000,
                        "release_date": "2026-11-17"
                    }
                },
                {
                    "model": "gpt-5.2",
                    "release_date": "2025-12-10",
                    "official": {
                        "provider": "openai",
                        "input_micros_per_m": 1750000,
                        "output_micros_per_m": 14000000,
                        "release_date": "2025-12-10"
                    }
                }
            ]
        }))
        .unwrap()
    }

    #[test]
    fn parse_cat_pricing_extracts_provider_usd_and_release_date() {
        let catalog = Catalog::parse_cat_pricing(&sample_cat_pricing_json()).unwrap();
        assert!(catalog.curated_official);
        assert_eq!(catalog.price("gemini-4-neon"), Some((3.0, 15.0)));
        assert_eq!(catalog.price("google/gemini-4-neon"), Some((3.0, 15.0)));
        assert_eq!(catalog.price("gemini-3.1-flash-image"), Some((0.5, 3.0)));
        assert_eq!(catalog.price("my/gpt-6.2-astra"), Some((2.5, 10.0)));
        assert_eq!(catalog.release_date("gemini-4-neon"), Some("2026-11-18"));
        assert_eq!(catalog.release_date("my/gpt-6.2-astra"), Some("2026-11-17"));
        assert_eq!(catalog.release_date("openai/gpt-5.2"), Some("2025-12-10"));
        assert_eq!(catalog.release_date("gpt-6-luna"), None);
    }

    #[test]
    fn filter_and_sort_official_models_drops_non_text_noise_and_sorts_newest_first() {
        let catalog = Catalog::parse_cat_pricing(&sample_cat_pricing_json()).unwrap();
        let raw = vec![
            "gemini-3.1-pro-preview".to_owned(),
            "lyria-3-clip-preview".to_owned(),
            "gemini-3.1-flash-image".to_owned(),
            "gemini-3.8-flash-tts".to_owned(),
            "gemini-3.5-transcribe".to_owned(),
            "gemini-3.1-flash-lite-preview".to_owned(),
            "gemini-4-neon".to_owned(),
        ];
        let filtered = catalog.filter_and_sort_official_models("google", raw);
        assert_eq!(
            filtered,
            vec![
                "gemini-4-neon",
                "gemini-3.1-flash-lite-preview",
                "gemini-3.1-pro-preview",
            ]
        );
    }

    #[test]
    fn filter_and_sort_official_models_fails_open_when_empty_or_no_intersection() {
        let empty = Catalog::default();
        let raw = vec!["gemini-next-99".to_owned(), "lyria-3-clip-preview".to_owned()];
        assert_eq!(empty.filter_and_sort_official_models("google", raw.clone()), raw);

        let catalog = Catalog::parse_cat_pricing(&sample_cat_pricing_json()).unwrap();
        let brand_new = vec!["gemini-brand-new-2027".to_owned()];
        assert_eq!(
            catalog.filter_and_sort_official_models("google", brand_new.clone()),
            brand_new
        );

        let unknown_provider = vec!["custom-x".to_owned()];
        assert_eq!(
            catalog.filter_and_sort_official_models("unknown_vendor", unknown_provider.clone()),
            unknown_provider
        );
    }

    #[test]
    fn parse_cat_pricing_extracts_sanitizes_and_persists_non_chat_filters() {
        let payload = serde_json::to_vec(&json!({
            "currency": "USD",
            "non_chat_filters": {
                "exact": [" Imagen ", "veo", "VEO", "", "非ascii", "x".repeat(200)],
                "prefixes": [" TAB_ ", "Lyria-", "lyria-", "bad\nctrl"],
                "substrings": ["-Transcribe", "deep-research", "-robotics-", "-omni-"],
                "suffixes": ["-IMAGE", "-live", "-transcribe", "-robotics"]
            },
            "models": [
                {
                    "model": "gemini-4-neon",
                    "official": {
                        "provider": "google",
                        "input_micros_per_m": 3000000,
                        "output_micros_per_m": 15000000
                    }
                }
            ]
        }))
        .unwrap();

        let catalog = Catalog::parse_cat_pricing(&payload).unwrap();
        let filters = catalog
            .non_chat_filters
            .as_ref()
            .expect("CAT pricing should parse non_chat_filters");
        assert_eq!(filters.exact, vec!["imagen", "veo"]);
        assert_eq!(filters.prefixes, vec!["tab_", "lyria-"]);
        assert_eq!(
            filters.substrings,
            vec!["-transcribe", "deep-research", "-robotics-", "-omni-"]
        );
        assert_eq!(
            filters.suffixes,
            vec!["-image", "-live", "-transcribe", "-robotics"]
        );

        // Persist and reload as disk cache (`reference-prices-v1.json`) across offline restarts.
        let cached_bytes = serde_json::to_vec(&catalog).unwrap();
        let reloaded: Catalog = serde_json::from_slice(&cached_bytes).unwrap();
        assert_eq!(reloaded.non_chat_filters, catalog.non_chat_filters);

        // Legacy cached catalogs without `non_chat_filters` still deserialize cleanly and use minimal fallback.
        let legacy = Catalog::parse_cat_pricing(&sample_cat_pricing_json()).unwrap();
        assert_eq!(legacy.non_chat_filters, None);
        assert!(legacy.is_non_chat_model("models/tab_flash_lite_preview"));
        assert!(!legacy.is_non_chat_model("gemini-4-neon-medium"));
    }

    #[test]
    fn non_chat_model_filters_matches_all_rule_kinds_and_passes_chat_models() {
        let filters = NonChatModelFilters {
            exact: vec!["imagen".into(), "veo".into(), "sora".into()],
            prefixes: vec!["tab_".into(), "lyria-".into()],
            substrings: vec![
                "-transcribe".into(),
                "deep-research".into(),
                "-robotics-".into(),
                "-omni-".into(),
            ],
            suffixes: vec![
                "-image".into(),
                "-live".into(),
                "-transcribe".into(),
                "-robotics".into(),
            ],
        };

        assert!(filters.matches("my/lyria-3.5"));
        assert!(filters.matches("models/tab_flash_lite_preview"));
        assert!(filters.matches("pin/test/gemini-transcribe-1"));
        assert!(filters.matches("cat/slug/my/imagen"));
        assert!(filters.matches("cat/veo"));
        assert!(filters.matches("connection/acc1/gemini-3-robotics"));
        assert!(filters.matches("my/gemini-deep-research-pro"));
        assert!(filters.matches("models/gemini-3.5-flash-image"));
        assert!(filters.matches("my/gemini-live"));

        assert!(!filters.matches("gemini-4-neon-medium"));
        assert!(!filters.matches("claude-opus-5-5-high"));
        assert!(!filters.matches("my/gpt-6.2-astra"));
        assert!(!filters.matches("pin/test/claude-sonnet-4-6"));
        assert!(!filters.matches(""));
    }
}
