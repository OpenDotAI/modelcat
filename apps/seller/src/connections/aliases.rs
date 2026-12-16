use super::routing::cat_model_bare_slug;
use super::storage::saved;
use super::types::{CatModel, CatModelSource, Connection, Protocol};
use anyhow::{ensure, Context, Result};

/// Map upstream model names to pinned IDs (when unique) or `pool/<name>` aliases (when offered
/// by 2+ enabled connections) while keeping every pinned `connection/<id>/<hash>` route intact.
///
/// Zero-surprise-billing invariant: `Protocol::CatPlatform` models are emitted ONLY as explicit
/// pinned IDs (`connection/<conn_id>/<sha256(route_id)>`) and NEVER registered as bare names or
/// `pool/<name>` aliases.
pub(crate) fn local_ids_from_entries(
    entries: &[Connection],
    reserved: &std::collections::HashSet<&str>,
) -> (Vec<String>, std::collections::BTreeMap<String, String>) {
    let mut ids = Vec::new();
    let mut aliases = std::collections::BTreeMap::new();
    let mut counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for connection in entries.iter().filter(|c| c.enabled) {
        if connection.protocol == Protocol::CatPlatform {
            for cat_model in &connection.cat_models {
                ids.push(connection.cat_model_id(&cat_model.route_id));
            }
            continue;
        }
        for (index, name) in connection.models.iter().enumerate() {
            let id = connection.model_id(index);
            if !is_model_id(name) && !reserved.contains(name.as_str()) {
                let count = counts.entry(name.clone()).or_insert(0);
                *count += 1;
                if *count == 1 {
                    aliases.insert(name.clone(), id.clone());
                } else {
                    aliases.insert(name.clone(), format!("pool/{name}"));
                }
            }
            ids.push(id);
        }
    }
    (ids, aliases)
}

#[cfg(test)]
pub(crate) fn local_ids(reserved: &std::collections::HashSet<&str>)
    -> (Vec<String>, std::collections::BTreeMap<String, String>)
{
    let entries = saved().unwrap_or_default();
    local_ids_from_entries(&entries, reserved)
}

pub(crate) fn resolve_cat_model(id: &str) -> Result<(Connection, CatModel)> {
    let suffix = id.strip_prefix("connection/").context("模型来源无效")?;
    let (connection_id, _) = suffix.split_once('/').context("模型来源无效")?;
    let connection = saved()?
        .into_iter()
        .find(|entry| entry.id == connection_id)
        .context("模型来源已移除")?;
    ensure!(
        connection.protocol == Protocol::CatPlatform,
        "此来源不属于 CAT 平台"
    );
    let model = connection
        .cat_models
        .iter()
        .find(|m| connection.cat_model_id(&m.route_id) == id)
        .cloned()
        .context("此 CAT 平台来源已不提供该模型")?;
    Ok((connection, model))
}

pub(crate) fn resolve_connection_model(id: &str) -> Result<(Connection, String)> {
    resolve(id)
}

pub(super) fn resolve_in_entries<'a>(entries: &'a [Connection], id: &str) -> Result<(&'a Connection, String)> {
    let suffix = id.strip_prefix("connection/").context("模型来源无效")?;
    let (connection_id, _) = suffix.split_once('/').context("模型来源无效")?;
    let connection = entries
        .iter()
        .find(|entry| entry.id == connection_id)
        .context("模型来源已移除")?;
    if connection.protocol == Protocol::CatPlatform {
        let model = connection
            .cat_models
            .iter()
            .find(|m| connection.cat_model_id(&m.route_id) == id)
            .map(|m| m.model.clone())
            .context("此 CAT 平台来源已不提供该模型")?;
        return Ok((connection, model));
    }
    let model = connection
        .models
        .iter()
        .enumerate()
        .find(|(index, _)| connection.model_id(*index) == id)
        .map(|(_, model)| model.clone())
        .context("此来源已不提供该模型")?;
    Ok((connection, model))
}

pub(super) fn resolve(id: &str) -> Result<(Connection, String)> {
    let entries = saved()?;
    let (connection, model) = resolve_in_entries(&entries, id)?;
    Ok((connection.clone(), model))
}

pub(crate) fn is_model_id(id: &str) -> bool {
    id.starts_with("connection/")
}

/// Maps local proxy HTTP paths to canonical ModelCat wire protocol names.
pub(crate) fn wire_for_http_path(path: &str) -> Option<&'static str> {
    match path {
        "/v1/responses" => Some("responses"),
        "/v1/chat/completions" => Some("chat_completions"),
        "/v1/messages" | "/v1/messages/count_tokens" => Some("messages"),
        p if p.starts_with("/v1beta/models") => Some("gemini"),
        _ => None,
    }
}

/// Validated routing scope extracted from `/r/{scope}/v1/...` or `/r/{scope}/v1beta/...` URLs.
///
/// Moving the ModelCat scope from the CLI `model` flag into the gateway `base_url` path
/// lets launched CLIs (`codex`, `claude`, `agy`) pass bare official model slugs such as
/// `gpt-6-luna` without losing strict CAT/pinned isolation or surprise-billing guarantees.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RouteScope {
    /// `/r/auto/...` -> smart cross-pool switching: owned/free first (never silently falling back
    /// to paid CAT on 429/failure), CAT `market_paid` only when model is absent from owned/free.
    Auto,
    /// `/r/my/...` -> `my/<model>` (CAT Platform `self_free`)
    My,
    /// `/r/cat/...` -> `cat/<model>` (single CAT Platform `market_paid`)
    Cat,
    /// `/r/cat/<slug>/...` -> `cat/<slug>/<model>` (disambiguated CAT Platform `market_paid`)
    CatSlug(String),
    /// `/r/cat/<slug>/my/...` -> `cat/<slug>/my/<model>` (disambiguated CAT Platform `self_free`)
    CatSlugMy(String),
    /// `/r/pin/<target>/...` -> `pin/<target>/<model>` (connection slug or raw direct connection ID)
    Pin(String),
}

/// Strictly validate a single `/r/...` scope segment (`slug` or `conn_id`).
///
/// Allows only `[A-Za-z0-9._-]`, length `1..=128`, and explicitly rejects `.`, `..`,
/// and any embedded `..` to prevent path traversal or URI smuggling.
pub(crate) fn is_valid_scope_segment(seg: &str) -> bool {
    !seg.is_empty()
        && seg.len() <= 128
        && seg != "."
        && seg != ".."
        && !seg.contains("..")
        && seg
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// Strictly validate a CAT connection slug inside `/r/cat/<slug>/...` or `/r/cat/<slug>/my/...`.
pub(crate) fn is_valid_cat_scope_slug(seg: &str) -> bool {
    is_valid_scope_segment(seg)
        && !matches!(
            seg,
            "my" | "cat" | "pin" | "pool" | "connection" | "models" | "v1" | "v1beta" | "r"
        )
}

impl RouteScope {
    pub(crate) fn path_prefix(&self) -> String {
        match self {
            Self::Auto => "/r/auto".to_owned(),
            Self::My => "/r/my".to_owned(),
            Self::Cat => "/r/cat".to_owned(),
            Self::CatSlug(slug) => format!("/r/cat/{slug}"),
            Self::CatSlugMy(slug) => format!("/r/cat/{slug}/my"),
            Self::Pin(target) => format!("/r/pin/{target}"),
        }
    }

    pub(crate) fn is_cat_scope(&self) -> bool {
        !matches!(self, Self::Pin(_) | Self::Auto)
    }

    /// Extract the bare model slug for a request arriving under this `RouteScope`.
    ///
    /// - Bare models (no ModelCat prefix) are returned as-is (`Some(bare)`).
    /// - Models redundantly carrying THIS EXACT scope's prefix (e.g. `my/gpt-6-luna` on `/r/my`)
    ///   have that matching prefix stripped (`Some(bare)`).
    /// - Models carrying ANY OTHER ModelCat prefix (`cat/...` on `/r/my`, `my/...` on `/r/cat`,
    ///   `pin/other/...` on `/r/pin/work`, `connection/...`, `pool/...`) return `None` so callers
    ///   fail closed with 404 — never escaping the URL's billing/account scope.
    pub(crate) fn extract_scoped_bare_model<'a>(&self, raw_model: &'a str) -> Option<&'a str> {
        let trimmed = raw_model.trim();
        if trimmed.is_empty() {
            return None;
        }
        if matches!(self, Self::Auto) {
            if is_model_id(trimmed)
                || is_readable_alias_prefix(trimmed)
                || trimmed.starts_with("pool/")
            {
                return None;
            }
            return Some(trimmed);
        }
        let own_prefix = match self {
            Self::Auto => unreachable!(),
            Self::My => "my/".to_owned(),
            Self::Cat => "cat/".to_owned(),
            Self::CatSlug(slug) => format!("cat/{slug}/"),
            Self::CatSlugMy(slug) => format!("cat/{slug}/my/"),
            Self::Pin(target) => format!("pin/{target}/"),
        };
        if let Some(rest) = trimmed.strip_prefix(&own_prefix) {
            if matches!(self, Self::CatSlug(_)) && rest.starts_with("my/") {
                return None;
            }
            if matches!(self, Self::Cat)
                && rest
                    .split_once('/')
                    .is_some_and(|(_, tail)| tail.starts_with("my/"))
            {
                return None;
            }
            return (!rest.is_empty()).then_some(rest);
        }
        if is_model_id(trimmed)
            || is_readable_alias_prefix(trimmed)
            || trimmed.starts_with("pool/")
        {
            return None;
        }
        Some(trimmed)
    }
}

#[derive(Clone, Debug)]
pub(super) struct ReadableAliasTarget {
    pub(super) canonical_id: String,
    pub(super) wire: String,
    pub(super) enabled: bool,
    pub(super) scope: RouteScope,
    pub(super) conn_slug: String,
    pub(super) cat_source: Option<CatModelSource>,
    pub(super) bare_model: String,
    pub(super) auto_model: String,
}

impl ReadableAliasTarget {
    pub(super) fn matches_scope(&self, scope: &RouteScope) -> bool {
        match scope {
            RouteScope::Auto => true,
            RouteScope::My => self.scope == RouteScope::My,
            RouteScope::Cat => self.scope == RouteScope::Cat,
            RouteScope::CatSlug(slug) => {
                self.cat_source == Some(CatModelSource::MarketPaid) && self.conn_slug == *slug
            }
            RouteScope::CatSlugMy(slug) => {
                self.cat_source == Some(CatModelSource::SelfFree) && self.conn_slug == *slug
            }
            RouteScope::Pin(pin_target) => {
                self.cat_source.is_none() && self.conn_slug == *pin_target
            }
        }
    }
}

/// Deterministic, human-readable CLI model aliases for all saved connections.
///
/// - CAT Platform `self_free`: `my/<model>` (or `cat/<slug>/my/<model>` when ambiguous)
/// - CAT Platform `market_paid`: `cat/<model>` (or `cat/<slug>/<model>` when ambiguous)
///   — NEVER bare `<model>` so the zero-surprise-billing invariant stays strictly intact
/// - Pinned direct connections: `pin/<slug>/<model>`
///
/// Legacy `connection/<id>/<sha256>` IDs remain the canonical internal IDs and continue
/// to be accepted everywhere for 100% backward compatibility.
pub(crate) struct ReadableModelAliases {
    by_canonical_id: std::collections::HashMap<String, String>,
    pub(super) by_alias: std::collections::HashMap<String, Vec<ReadableAliasTarget>>,
}

impl ReadableModelAliases {
    pub(crate) fn alias_for_id(&self, canonical_id: &str) -> Option<&str> {
        self.by_canonical_id.get(canonical_id).map(String::as_str)
    }

    pub(crate) fn scope_and_bare_for_id(&self, canonical_id: &str) -> Option<(String, &str)> {
        let alias = self.by_canonical_id.get(canonical_id)?;
        let target = self
            .by_alias
            .get(alias)?
            .iter()
            .find(|t| t.canonical_id == canonical_id)?;
        Some((target.scope.path_prefix(), target.bare_model.as_str()))
    }

    pub(crate) fn auto_model_for_id(&self, canonical_id: &str) -> Option<&str> {
        let alias = self.by_canonical_id.get(canonical_id)?;
        let target = self
            .by_alias
            .get(alias)?
            .iter()
            .find(|t| t.canonical_id == canonical_id)?;
        Some(target.auto_model.as_str())
    }

    pub(crate) fn resolve(&self, alias: &str, expected_wire: Option<&str>) -> Option<&str> {
        let targets = self.by_alias.get(alias)?;
        if targets.len() == 1 {
            return Some(targets[0].canonical_id.as_str());
        }
        if let Some(wire) = expected_wire {
            if let Some(hit) = targets.iter().find(|t| t.enabled && t.wire == wire) {
                return Some(hit.canonical_id.as_str());
            }
            if let Some(hit) = targets.iter().find(|t| t.wire == wire) {
                return Some(hit.canonical_id.as_str());
            }
        }
        targets
            .iter()
            .find(|t| t.enabled)
            .or_else(|| targets.first())
            .map(|t| t.canonical_id.as_str())
    }
}

pub(super) fn slugify_connection_label(label: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in label.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if (ch == '-' || ch == '_' || ch == '.' || ch.is_whitespace())
            && !out.is_empty()
            && !prev_dash
        {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 20 {
            break;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

pub(super) fn sanitized_connection_id_prefix(id: &str, max_len: usize) -> String {
    let clean: String = id
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .map(|ch| ch.to_ascii_lowercase())
        .take(max_len)
        .collect();
    if clean.is_empty() {
        "0".to_owned()
    } else {
        clean
    }
}

pub(super) fn protocol_short_slug(conn: &Connection) -> &'static str {
    match conn.protocol {
        Protocol::CatPlatform => "cat",
        Protocol::Antigravity => "agy",
        Protocol::GeminiApiKey => "gemini",
        Protocol::Messages => {
            if conn.is_claude_oauth() {
                "claude"
            } else {
                "anthropic"
            }
        }
        Protocol::Responses => {
            if conn.is_codex_oauth() {
                "codex"
            } else {
                "openai"
            }
        }
        Protocol::ChatCompletions => "openai",
        Protocol::Ollama => "ollama",
    }
}

pub(super) fn is_reserved_slug(slug: &str) -> bool {
    matches!(
        slug,
        "my" | "cat" | "pin" | "pool" | "connection" | "models" | "v1" | "v1beta" | "r" | "auto"
    )
}

pub(super) fn is_clean_cli_model_name(name: &str, is_gemini: bool) -> bool {
    if name.is_empty() || name.len() > 160 {
        return false;
    }
    if name
        .split('/')
        .any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        return false;
    }
    name.bytes().all(|b| {
        !b.is_ascii_control()
            && !b.is_ascii_whitespace()
            && b != b'?'
            && b != b'#'
            && b != b'%'
            && b != b'\\'
            && (!is_gemini || b != b':')
    })
}

pub(crate) fn is_readable_alias_prefix(alias: &str) -> bool {
    alias.starts_with("my/") || alias.starts_with("cat/") || alias.starts_with("pin/")
}

pub(super) fn short_route_hash(seed: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = format!("{:x}", Sha256::digest(seed.as_bytes()));
    digest[..6].to_owned()
}

pub(super) fn compute_connection_slugs(entries: &[Connection]) -> std::collections::HashMap<String, String> {
    use std::collections::{HashMap, HashSet};

    let mut base_slugs: Vec<(String, String, bool)> = Vec::with_capacity(entries.len());
    let mut base_counts: HashMap<String, usize> = HashMap::new();

    for conn in entries {
        let mut raw = slugify_connection_label(&conn.label);
        if conn.protocol == Protocol::CatPlatform {
            if raw == "cat" {
                raw.clear();
            } else if let Some(stripped) = raw.strip_prefix("cat-") {
                raw = stripped.to_owned();
            }
        }
        let short_id = sanitized_connection_id_prefix(&conn.id, 6);
        let (base, already_has_id) = if raw.is_empty() {
            if conn.protocol == Protocol::CatPlatform {
                (short_id, true)
            } else {
                (format!("{}-{short_id}", protocol_short_slug(conn)), true)
            }
        } else if is_reserved_slug(&raw) {
            (format!("{raw}-{short_id}"), true)
        } else {
            (raw, false)
        };
        *base_counts.entry(base.clone()).or_insert(0) += 1;
        base_slugs.push((conn.id.clone(), base, already_has_id));
    }

    let mut used: HashSet<String> = HashSet::with_capacity(entries.len());
    let mut out: HashMap<String, String> = HashMap::with_capacity(entries.len());

    for (conn_id, base, already_has_id) in base_slugs {
        let mut candidate = if base_counts.get(&base).copied().unwrap_or(0) > 1 && !already_has_id {
            let short_id = sanitized_connection_id_prefix(&conn_id, 6);
            format!("{base}-{short_id}")
        } else {
            base.clone()
        };
        if used.contains(&candidate) {
            let full_id = sanitized_connection_id_prefix(&conn_id, 32);
            candidate = format!("{base}-{full_id}");
            if used.contains(&candidate) {
                let mut suffix = 2usize;
                while used.contains(&format!("{base}-{suffix}")) {
                    suffix += 1;
                }
                candidate = format!("{base}-{suffix}");
            }
        }
        used.insert(candidate.clone());
        out.insert(conn_id, candidate);
    }

    out
}

pub(crate) fn compute_readable_aliases(entries: &[Connection]) -> ReadableModelAliases {
    use std::collections::{HashMap, HashSet};

    let slugs = compute_connection_slugs(entries);
    let mut by_canonical_id: HashMap<String, String> = HashMap::new();
    let mut by_alias: HashMap<String, Vec<ReadableAliasTarget>> = HashMap::new();
    let mut used_alias_wire: HashSet<(String, String)> = HashSet::new();

    // Collect enabled non-CAT model names so a CAT short alias never shadows a real local model.
    let mut non_cat_models: HashSet<String> = HashSet::new();
    for conn in entries
        .iter()
        .filter(|c| c.enabled && c.protocol != Protocol::CatPlatform)
    {
        for raw in &conn.models {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                non_cat_models.insert(trimmed.to_owned());
                let stripped = trimmed.trim_start_matches("models/");
                if !stripped.is_empty() {
                    non_cat_models.insert(stripped.to_owned());
                }
            }
        }
    }

    // 1. Pinned direct connections -> `pin/<slug>/<model>`
    for conn in entries.iter().filter(|c| c.protocol != Protocol::CatPlatform) {
        let slug = slugs
            .get(&conn.id)
            .map(String::as_str)
            .unwrap_or("conn");
        let wire = conn.protocol.wire().to_owned();
        let is_gemini = conn.protocol.is_gemini_family();
        for (index, raw) in conn.models.iter().enumerate() {
            let canonical_id = conn.model_id(index);
            let clean_model = if is_gemini {
                raw.trim().trim_start_matches("models/")
            } else {
                raw.trim()
            };
            let mut alias = if is_clean_cli_model_name(clean_model, is_gemini) {
                format!("pin/{slug}/{clean_model}")
            } else {
                canonical_id.clone()
            };
            if alias != canonical_id
                && (used_alias_wire.contains(&(alias.clone(), wire.clone()))
                    || non_cat_models.contains(&alias))
            {
                let disambig = format!("{alias}-{}", short_route_hash(raw));
                alias = if is_clean_cli_model_name(&disambig, is_gemini)
                    && !used_alias_wire.contains(&(disambig.clone(), wire.clone()))
                    && !non_cat_models.contains(&disambig)
                {
                    disambig
                } else {
                    canonical_id.clone()
                };
            }
            if alias != canonical_id {
                let pin_prefix = format!("pin/{slug}/");
                let bare_model = alias
                    .strip_prefix(&pin_prefix)
                    .unwrap_or(clean_model)
                    .to_owned();
                used_alias_wire.insert((alias.clone(), wire.clone()));
                by_alias
                    .entry(alias.clone())
                    .or_default()
                    .push(ReadableAliasTarget {
                        canonical_id: canonical_id.clone(),
                        wire: wire.clone(),
                        enabled: conn.enabled,
                        scope: RouteScope::Pin(slug.to_owned()),
                        conn_slug: slug.to_owned(),
                        cat_source: None,
                        bare_model,
                        auto_model: clean_model.to_owned(),
                    });
            }
            by_canonical_id.insert(canonical_id, alias);
        }
    }

    // 2. CAT Platform connections -> `my/<model>` (self_free) or `cat/<model>` (market_paid),
    //    disambiguated to `cat/<slug>/...` whenever 2+ connections/routes share `(short_alias, wire)`.
    let cat_short_parts = |cat_model: &CatModel| -> (String, String) {
        if cat_model.source == CatModelSource::SelfFree {
            let invoke = cat_model.invoke_model.trim().trim_start_matches("models/");
            let short = if invoke.starts_with("my/") && !invoke[3..].is_empty() {
                invoke.to_owned()
            } else {
                let bare = cat_model.model.trim().trim_start_matches("models/");
                format!("my/{bare}")
            };
            let tail = short.clone();
            (short, tail)
        } else {
            let invoke = cat_model.invoke_model.trim().trim_start_matches("models/");
            let bare = if !invoke.is_empty() {
                invoke
            } else {
                cat_model.model.trim().trim_start_matches("models/")
            };
            (format!("cat/{bare}"), bare.to_owned())
        }
    };

    // Count occurrences across ALL saved CAT connections (enabled and disabled) both per
    // `(short_alias, wire)` and by distinct connections owning `short_alias`, so toggling
    // enabled/disabled between two CAT connections never silently transfers credentials, and
    // two different CAT connections never share a short alias across different wires.
    let mut cat_alias_wire_counts: HashMap<(String, String), usize> = HashMap::new();
    let mut cat_alias_conns: HashMap<String, HashSet<String>> = HashMap::new();
    for conn in entries.iter().filter(|c| c.protocol == Protocol::CatPlatform) {
        for cat_model in &conn.cat_models {
            let (short_alias, _) = cat_short_parts(cat_model);
            *cat_alias_wire_counts
                .entry((short_alias.clone(), cat_model.wire.clone()))
                .or_insert(0) += 1;
            cat_alias_conns
                .entry(short_alias)
                .or_default()
                .insert(conn.id.clone());
        }
    }

    for conn in entries.iter().filter(|c| c.protocol == Protocol::CatPlatform) {
        let slug = slugs
            .get(&conn.id)
            .map(String::as_str)
            .unwrap_or("cat");
        for cat_model in &conn.cat_models {
            let canonical_id = conn.cat_model_id(&cat_model.route_id);
            let is_gemini = cat_model.wire == "gemini";
            let (short_alias, tail) = cat_short_parts(cat_model);
            let wire_count = cat_alias_wire_counts
                .get(&(short_alias.clone(), cat_model.wire.clone()))
                .copied()
                .unwrap_or(0);
            let conn_count = cat_alias_conns
                .get(&short_alias)
                .map(HashSet::len)
                .unwrap_or(0);
            let shadowed_by_local = non_cat_models.contains(&short_alias);

            let use_short = !shadowed_by_local && wire_count == 1 && conn_count == 1;

            let mut candidate = if use_short {
                short_alias.clone()
            } else {
                format!("cat/{slug}/{tail}")
            };
            if !is_clean_cli_model_name(&candidate, is_gemini) {
                candidate = canonical_id.clone();
            } else if used_alias_wire.contains(&(candidate.clone(), cat_model.wire.clone()))
                || non_cat_models.contains(&candidate)
            {
                let disambig = format!(
                    "cat/{slug}/{tail}-{}",
                    short_route_hash(&cat_model.route_id)
                );
                candidate = if is_clean_cli_model_name(&disambig, is_gemini)
                    && !used_alias_wire.contains(&(disambig.clone(), cat_model.wire.clone()))
                    && !non_cat_models.contains(&disambig)
                {
                    disambig
                } else {
                    canonical_id.clone()
                };
            }

            if candidate != canonical_id {
                let target_scope = if use_short && candidate == short_alias {
                    if cat_model.source == CatModelSource::SelfFree {
                        RouteScope::My
                    } else {
                        RouteScope::Cat
                    }
                } else if cat_model.source == CatModelSource::SelfFree {
                    RouteScope::CatSlugMy(slug.to_owned())
                } else {
                    RouteScope::CatSlug(slug.to_owned())
                };
                let bare_model = match &target_scope {
                    RouteScope::My => candidate.strip_prefix("my/").unwrap_or(&candidate),
                    RouteScope::Cat => candidate.strip_prefix("cat/").unwrap_or(&candidate),
                    RouteScope::CatSlugMy(s) => candidate
                        .strip_prefix(&format!("cat/{s}/my/"))
                        .unwrap_or(&candidate),
                    RouteScope::CatSlug(s) => candidate
                        .strip_prefix(&format!("cat/{s}/"))
                        .unwrap_or(&candidate),
                    RouteScope::Auto | RouteScope::Pin(_) => &candidate,
                }
                .to_owned();
                used_alias_wire.insert((candidate.clone(), cat_model.wire.clone()));
                by_alias
                    .entry(candidate.clone())
                    .or_default()
                    .push(ReadableAliasTarget {
                        canonical_id: canonical_id.clone(),
                        wire: cat_model.wire.clone(),
                        enabled: conn.enabled,
                        scope: target_scope,
                        conn_slug: slug.to_owned(),
                        cat_source: Some(cat_model.source),
                        bare_model,
                        auto_model: cat_model_bare_slug(cat_model).to_owned(),
                    });
            }
            by_canonical_id.insert(canonical_id, candidate);
        }
    }

    ReadableModelAliases {
        by_canonical_id,
        by_alias,
    }
}

/// Returns the readable alias for `canonical_id` only when that alias resolves back to
/// `canonical_id` on `expected_wire` (preventing legacy wrong-wire IDs from rebinding).
pub(crate) fn readable_alias_for_id_and_wire(
    canonical_id: &str,
    expected_wire: &str,
) -> Option<String> {
    let entries = saved().ok()?;
    let aliases = compute_readable_aliases(&entries);
    let alias = aliases.alias_for_id(canonical_id)?;
    if aliases.resolve(alias, Some(expected_wire)) == Some(canonical_id) {
        Some(alias.to_owned())
    } else {
        None
    }
}

pub(crate) fn resolve_readable_alias(alias: &str, expected_wire: Option<&str>) -> Option<String> {
    let trimmed = alias.trim();
    if trimmed.is_empty() || !is_readable_alias_prefix(trimmed) {
        return None;
    }
    let entries = saved().ok()?;
    let aliases = compute_readable_aliases(&entries);
    aliases.resolve(trimmed, expected_wire).map(str::to_owned)
}

pub(crate) fn resolve_readable_alias_for_path(alias: &str, path: &str) -> Option<String> {
    resolve_readable_alias(alias, wire_for_http_path(path))
}

