use super::aliases::{
    compute_readable_aliases, is_model_id, is_readable_alias_prefix, wire_for_http_path,
    ReadableAliasTarget, RouteScope,
};
use super::storage::saved;
use super::types::{CatModel, CatModelSource, Connection, Protocol};
use anyhow::Result;

/// Returns true iff `canonical_id` still refers to an existing, enabled CAT Platform route.
pub(crate) fn canonical_cat_route_exists(canonical_id: &str) -> bool {
    let trimmed = canonical_id.trim();
    if !is_model_id(trimmed) {
        return false;
    }
    let Ok(entries) = saved() else {
        return false;
    };
    entries.iter().any(|c| {
        c.enabled
            && c.protocol == Protocol::CatPlatform
            && c.cat_models
                .iter()
                .any(|m| c.cat_model_id(&m.route_id) == trimmed)
    })
}

fn is_responses_bridged_wire(wire: &str, expected_wire: &str) -> bool {
    expected_wire == "responses" && wire == "chat_completions"
}

fn pick_best_alias_target<'a>(
    targets: &'a [ReadableAliasTarget],
    expected_wire: Option<&str>,
) -> Option<&'a ReadableAliasTarget> {
    if targets.len() == 1 {
        return targets.first();
    }
    if let Some(wire) = expected_wire {
        if let Some(hit) = targets.iter().find(|t| t.enabled && t.wire == wire) {
            return Some(hit);
        }
        if wire == "responses" {
            if let Some(hit) = targets
                .iter()
                .find(|t| t.enabled && is_responses_bridged_wire(&t.wire, wire))
            {
                return Some(hit);
            }
        }
        if let Some(hit) = targets.iter().find(|t| t.wire == wire) {
            return Some(hit);
        }
        if wire == "responses" {
            if let Some(hit) = targets
                .iter()
                .find(|t| is_responses_bridged_wire(&t.wire, wire))
            {
                return Some(hit);
            }
        }
    }
    targets
        .iter()
        .find(|t| t.enabled)
        .or_else(|| targets.first())
}

/// Returns the readable alias for `canonical_id` when that alias resolves back to `canonical_id`
/// for a launcher wire (preferring native `responses`, with `chat_completions` bridge fallback
/// when no native `responses` route owns the same alias).
pub(crate) fn readable_alias_for_launcher(
    canonical_id: &str,
    expected_wire: &str,
) -> Option<String> {
    if expected_wire != "responses" {
        return super::aliases::readable_alias_for_id_and_wire(canonical_id, expected_wire);
    }
    let entries = saved().ok()?;
    let aliases = compute_readable_aliases(&entries);
    let alias = aliases.alias_for_id(canonical_id)?;
    let targets = aliases.by_alias.get(alias)?;
    if pick_best_alias_target(targets, Some(expected_wire))
        .map(|t| t.canonical_id.as_str())
        == Some(canonical_id)
    {
        Some(alias.to_owned())
    } else {
        None
    }
}

/// Resolve a readable alias (`my/...`, `cat/...`, `pin/...`) for an incoming `/v1/...` HTTP path,
/// preferring native wire matches first and falling back to bridged `chat_completions` on
/// `/v1/responses` when no native `responses` route owns the alias.
pub(crate) fn resolve_readable_alias_for_v1_path(alias: &str, path: &str) -> Option<String> {
    if path != "/v1/responses" {
        return super::aliases::resolve_readable_alias_for_path(alias, path);
    }
    let trimmed = alias.trim();
    if trimmed.is_empty() || !is_readable_alias_prefix(trimmed) {
        return None;
    }
    let entries = saved().ok()?;
    let aliases = compute_readable_aliases(&entries);
    let targets = aliases.by_alias.get(trimmed)?;
    pick_best_alias_target(targets, wire_for_http_path(path)).map(|t| t.canonical_id.clone())
}

/// Resolve a launcher model selection (`connection/<id>/<hash>` or readable alias) against
/// saved connections into its exact `(RouteScope, bare_model)` pair.
///
/// Returns `None` for bare/pooled models, literal local models that happen to look like an
/// alias prefix (e.g. `cat/main/g`), or unknown/unsaved models.
pub(crate) fn resolve_launcher_scope_and_model(
    raw_model: &str,
    expected_wire: &str,
) -> Option<(RouteScope, String)> {
    let trimmed = raw_model.trim();
    if trimmed.is_empty() {
        return None;
    }
    let entries = saved().ok()?;
    let aliases = compute_readable_aliases(&entries);

    let (alias_key, target_canonical) = if is_model_id(trimmed) {
        let alias = aliases.alias_for_id(trimmed)?;
        let targets = aliases.by_alias.get(alias)?;
        if pick_best_alias_target(targets, Some(expected_wire))
            .map(|t| t.canonical_id.as_str())
            != Some(trimmed)
        {
            return None;
        }
        (alias, Some(trimmed))
    } else if is_readable_alias_prefix(trimmed) {
        (trimmed, None)
    } else {
        return None;
    };

    let targets = aliases.by_alias.get(alias_key)?;
    let chosen = if let Some(cid) = target_canonical {
        targets.iter().find(|t| t.canonical_id == cid)
    } else {
        pick_best_alias_target(targets, Some(expected_wire))
    }?;

    Some((chosen.scope.clone(), chosen.bare_model.clone()))
}

/// Returns true if an enabled non-CAT connection literally exposes `model_name` as a model.
pub(crate) fn is_literal_non_cat_model(model_name: &str) -> bool {
    let trimmed = model_name.trim();
    if trimmed.is_empty() {
        return false;
    }
    let Ok(entries) = saved() else {
        return false;
    };
    entries
        .iter()
        .filter(|c| c.enabled && c.protocol != Protocol::CatPlatform)
        .any(|c| {
            let is_gemini = c.protocol.is_gemini_family();
            c.models.iter().any(|raw| {
                let clean = raw.trim();
                clean == trimmed
                    || (is_gemini && clean.trim_start_matches("models/") == trimmed)
            })
        })
}

/// Resolve a bare model slug inside a validated `RouteScope` to a canonical `connection/...` ID.
///
/// Uses structured target metadata (`scope`, `conn_slug`, `cat_source`, `bare_model`) rather than
/// string concatenation, so namespaced model names (e.g. `vendor/model`) can never be conflated
/// with connection slugs or different billing lanes.
///
/// Never falls back to unscoped local/paid pools: callers MUST fail closed when this returns `None`.
pub(crate) fn resolve_scoped_model(
    scope: &RouteScope,
    bare_model: &str,
    expected_wire: Option<&str>,
) -> Option<String> {
    let bare = bare_model.trim();
    if bare.is_empty() {
        return None;
    }
    let entries = saved().ok()?;
    let aliases = compute_readable_aliases(&entries);

    let mut matches: Vec<&ReadableAliasTarget> = aliases
        .by_alias
        .values()
        .flatten()
        .filter(|t| t.matches_scope(scope) && t.bare_model == bare)
        .collect();
    if !matches.is_empty() {
        if matches.len() == 1 {
            return Some(matches[0].canonical_id.clone());
        }
        if let Some(wire) = expected_wire {
            if let Some(hit) = matches.iter().find(|t| t.enabled && t.wire == wire) {
                return Some(hit.canonical_id.clone());
            }
            if wire == "responses" {
                if let Some(hit) = matches
                    .iter()
                    .find(|t| t.enabled && is_responses_bridged_wire(&t.wire, wire))
                {
                    return Some(hit.canonical_id.clone());
                }
            }
            if let Some(hit) = matches.iter().find(|t| t.wire == wire) {
                return Some(hit.canonical_id.clone());
            }
            if wire == "responses" {
                if let Some(hit) = matches
                    .iter()
                    .find(|t| is_responses_bridged_wire(&t.wire, wire))
                {
                    return Some(hit.canonical_id.clone());
                }
            }
        }
        if let Some(hit) = matches.iter().find(|t| t.enabled) {
            return Some(hit.canonical_id.clone());
        }
        return matches.pop().map(|t| t.canonical_id.clone());
    }

    // For `/r/pin/<conn_id>/...`, also accept a raw direct (non-CAT) connection ID in addition
    // to its human-readable slug. CAT connections intentionally use `/r/my` and `/r/cat*` only.
    if let RouteScope::Pin(target) = scope {
        if let Some(conn) = entries
            .iter()
            .find(|c| c.protocol != Protocol::CatPlatform && c.id == *target)
        {
            let is_gemini = conn.protocol.is_gemini_family();
            let normalized_bare = if is_gemini {
                bare.trim_start_matches("models/")
            } else {
                bare
            };
            if let Some((idx, _)) = conn.models.iter().enumerate().find(|(_, raw)| {
                let candidate = if is_gemini {
                    raw.trim().trim_start_matches("models/")
                } else {
                    raw.trim()
                };
                candidate == normalized_bare
            }) {
                return Some(conn.model_id(idx));
            }
        }
    }
    None
}

pub(crate) fn resolve_scoped_model_for_path(
    scope: &RouteScope,
    bare_model: &str,
    path: &str,
) -> Option<String> {
    resolve_scoped_model(scope, bare_model, wire_for_http_path(path))
}

/// Extract the bare official model slug for a CAT Platform catalog entry.
pub(crate) fn cat_model_bare_slug(cat_model: &CatModel) -> &str {
    let invoke = cat_model.invoke_model.trim().trim_start_matches("models/");
    if cat_model.source == CatModelSource::SelfFree {
        if let Some(rest) = invoke.strip_prefix("my/") {
            if !rest.is_empty() {
                return rest;
            }
        }
        cat_model.model.trim().trim_start_matches("models/")
    } else if !invoke.is_empty() {
        invoke
    } else {
        cat_model.model.trim().trim_start_matches("models/")
    }
}

pub(super) fn local_conn_matches_v1_path(conn: &Connection, path: &str) -> bool {
    let wanted_suffix = path.strip_prefix("/v1/").unwrap_or("");
    conn.enabled
        && conn.protocol != Protocol::CatPlatform
        && !conn.protocol.is_gemini_family()
        && (conn.protocol.resource() == wanted_suffix
            || (matches!(conn.protocol, Protocol::ChatCompletions | Protocol::Ollama)
                && wanted_suffix == "responses")
            || (conn.protocol == Protocol::Ollama && wanted_suffix == "messages")
            || (matches!(conn.protocol, Protocol::Messages | Protocol::Ollama)
                && wanted_suffix == "messages/count_tokens"))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum AutoV1Target {
    /// Declared by at least one enabled local/owned non-CAT connection for this `/v1/...` path.
    LocalPooled,
    /// Declared by enabled CAT Platform `self_free` (`$0`) for this wire.
    CatSelfFree(String),
    /// Declared ONLY by enabled CAT Platform `market_paid` for this wire (absent from local + self_free).
    CatMarketPaid(String),
}

pub(super) fn find_enabled_cat_lane_model(
    entries: &[Connection],
    bare_model: &str,
    expected_wire: &str,
    lane: CatModelSource,
) -> Option<String> {
    let bare = bare_model.trim().trim_start_matches("models/");
    if bare.is_empty() {
        return None;
    }
    let mut fallback: Option<String> = None;
    for conn in entries
        .iter()
        .filter(|c| c.enabled && c.protocol == Protocol::CatPlatform)
    {
        for cat_model in &conn.cat_models {
            if cat_model.source != lane || cat_model.wire != expected_wire {
                continue;
            }
            let slug = cat_model_bare_slug(cat_model);
            let raw_model = cat_model.model.trim().trim_start_matches("models/");
            if slug != bare && raw_model != bare {
                continue;
            }
            let canonical_id = conn.cat_model_id(&cat_model.route_id);
            if cat_model.online && cat_model.available {
                return Some(canonical_id);
            }
            if fallback.is_none() {
                fallback = Some(canonical_id);
            }
        }
    }
    fallback
}

/// Atomic single-read resolution for `/r/auto/v1/...`: reads saved connections ONCE so a
/// transient storage read error fails closed (`Err`) and can never fall through to `market_paid`.
pub(crate) fn resolve_auto_v1_route(bare_model: &str, path: &str) -> Result<Option<AutoV1Target>> {
    let bare = bare_model.trim();
    if bare.is_empty() {
        return Ok(None);
    }
    let entries = saved()?;
    if entries
        .iter()
        .any(|c| local_conn_matches_v1_path(c, path) && c.models.iter().any(|m| m.trim() == bare))
    {
        return Ok(Some(AutoV1Target::LocalPooled));
    }
    let Some(wire) = wire_for_http_path(path) else {
        return Ok(None);
    };
    if let Some(id) = find_enabled_cat_lane_model(&entries, bare, wire, CatModelSource::SelfFree)
        .or_else(|| {
            (wire == "responses").then(|| {
                find_enabled_cat_lane_model(
                    &entries,
                    bare,
                    "chat_completions",
                    CatModelSource::SelfFree,
                )
            })?
        })
    {
        return Ok(Some(AutoV1Target::CatSelfFree(id)));
    }
    if let Some(id) = find_enabled_cat_lane_model(&entries, bare, wire, CatModelSource::MarketPaid)
        .or_else(|| {
            (wire == "responses").then(|| {
                find_enabled_cat_lane_model(
                    &entries,
                    bare,
                    "chat_completions",
                    CatModelSource::MarketPaid,
                )
            })?
        })
    {
        return Ok(Some(AutoV1Target::CatMarketPaid(id)));
    }
    Ok(None)
}

