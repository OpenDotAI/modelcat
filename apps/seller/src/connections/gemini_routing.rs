use super::aliases::{
    compute_readable_aliases, is_readable_alias_prefix, is_valid_cat_scope_slug,
    is_valid_scope_segment, resolve_readable_alias, RouteScope,
};
use super::routing::{cat_model_bare_slug, find_enabled_cat_lane_model, resolve_scoped_model};
use super::storage::saved;
use super::types::{CatModelSource, Connection, Protocol};
use anyhow::Result;
use serde_json::Value;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ThinkingEffort {
    Minimal,
    Low,
    Medium,
    High,
    XHigh,
    Max,
}

/// Extract requested thinking effort from a Gemini `/v1beta` request body's
/// `generationConfig.thinkingConfig` (`thinkingLevel` or `thinkingBudget`).
pub(crate) fn extract_gemini_thinking_effort(body: &Value) -> Option<ThinkingEffort> {
    let gen_cfg = body
        .get("generationConfig")
        .or_else(|| body.get("generation_config"))?;
    let thinking_cfg = gen_cfg
        .get("thinkingConfig")
        .or_else(|| gen_cfg.get("thinking_config"))?;

    if let Some(level) = thinking_cfg
        .get("thinkingLevel")
        .or_else(|| thinking_cfg.get("thinking_level"))
        .and_then(Value::as_str)
    {
        match level.trim().to_ascii_lowercase().as_str() {
            "minimal" => return Some(ThinkingEffort::Minimal),
            "low" => return Some(ThinkingEffort::Low),
            "medium" => return Some(ThinkingEffort::Medium),
            "high" => return Some(ThinkingEffort::High),
            "xhigh" | "extra_high" | "extra-high" | "very_high" => {
                return Some(ThinkingEffort::XHigh);
            }
            "max" => return Some(ThinkingEffort::Max),
            _ => {}
        }
    }

    if let Some(budget) = thinking_cfg
        .get("thinkingBudget")
        .or_else(|| thinking_cfg.get("thinking_budget"))
        .and_then(Value::as_i64)
    {
        // Negative values (e.g. `-1` sent by `agy` for custom `gemini-api://` models)
        // mean dynamic/automatic thinking budget rather than low effort.
        if budget < 0 {
            return None;
        }
        return Some(match budget {
            ..=4096 => ThinkingEffort::Low,
            4097..=16384 => ThinkingEffort::Medium,
            _ => ThinkingEffort::High,
        });
    }

    None
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct AntigravityVariantMatch {
    is_preview_fallback: bool,
    requested_effort: Option<ThinkingEffort>,
    effort: Option<ThinkingEffort>,
    thinking_mismatch: bool,
    tiered_mismatch: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct DecomposedAntigravityVariant<'a> {
    base: &'a str,
    effort: Option<ThinkingEffort>,
    thinking: bool,
    tiered: bool,
    preview: bool,
}

pub(super) fn strip_effort_suffix(s: &str) -> Option<(&str, ThinkingEffort)> {
    const SUFFIXES: [(&str, ThinkingEffort); 6] = [
        ("-minimal", ThinkingEffort::Minimal),
        ("-low", ThinkingEffort::Low),
        ("-medium", ThinkingEffort::Medium),
        ("-high", ThinkingEffort::High),
        ("-xhigh", ThinkingEffort::XHigh),
        ("-max", ThinkingEffort::Max),
    ];
    for (suffix, effort) in SUFFIXES {
        if let Some(prefix) = s.strip_suffix(suffix) {
            if !prefix.is_empty() {
                return Some((prefix, effort));
            }
        }
    }
    None
}

pub(super) fn decompose_antigravity_variant(s: &str) -> DecomposedAntigravityVariant<'_> {
    let mut cur = s;
    let mut effort: Option<ThinkingEffort> = None;
    let mut thinking = false;
    let mut tiered = false;
    let mut preview = false;

    loop {
        if !tiered {
            if let Some(rest) = cur.strip_suffix("-tiered") {
                if !rest.is_empty() {
                    cur = rest;
                    tiered = true;
                    continue;
                }
            }
        }
        if effort.is_none() {
            if let Some((rest, matched_effort)) = strip_effort_suffix(cur) {
                cur = rest;
                effort = Some(matched_effort);
                continue;
            }
        }
        if !thinking {
            if let Some(rest) = cur.strip_suffix("-thinking") {
                if !rest.is_empty() {
                    cur = rest;
                    thinking = true;
                    continue;
                }
            }
        }
        if !preview {
            if let Some(rest) = cur.strip_suffix("-preview") {
                if !rest.is_empty() {
                    cur = rest;
                    preview = true;
                    continue;
                }
            }
        }
        break;
    }

    DecomposedAntigravityVariant {
        base: cur,
        effort,
        thinking,
        tiered,
        preview,
    }
}

/// Generically match a candidate model ID against a bare requested model in both directions
/// by stripping only known Antigravity variant qualifiers (`-minimal`, `-low`, `-medium`,
/// `-high`, `-xhigh`, `-max`, `-thinking`, `-tiered`, and `-preview` fallback). Never strips
/// arbitrary model family tokens such as `-sonar`, `-flash`, `-lite`, `-pro`, or `-image`.
pub(super) fn match_antigravity_variant(
    requested_bare: &str,
    candidate: &str,
) -> Option<AntigravityVariantMatch> {
    let req = requested_bare
        .trim()
        .trim_start_matches("models/")
        .to_ascii_lowercase();
    let cand = candidate
        .trim()
        .trim_start_matches("models/")
        .to_ascii_lowercase();
    if req.is_empty() || cand.is_empty() || cand == req {
        return None;
    }

    let req_d = decompose_antigravity_variant(&req);
    let cand_d = decompose_antigravity_variant(&cand);
    if req_d.base != cand_d.base {
        return None;
    }

    Some(AntigravityVariantMatch {
        is_preview_fallback: req_d.preview != cand_d.preview,
        requested_effort: req_d.effort,
        effort: cand_d.effort,
        thinking_mismatch: req_d.thinking != cand_d.thinking,
        tiered_mismatch: req_d.tiered != cand_d.tiered,
    })
}

pub(super) fn effort_preference_rank(
    candidate: Option<ThinkingEffort>,
    requested: Option<ThinkingEffort>,
) -> u8 {
    use ThinkingEffort::*;
    let order: [Option<ThinkingEffort>; 7] = match requested {
        Some(Minimal) => [
            Some(Minimal),
            None,
            Some(Low),
            Some(Medium),
            Some(High),
            Some(XHigh),
            Some(Max),
        ],
        Some(Low) => [
            Some(Low),
            None,
            Some(Minimal),
            Some(Medium),
            Some(High),
            Some(XHigh),
            Some(Max),
        ],
        Some(Medium) => [
            Some(Medium),
            None,
            Some(High),
            Some(Low),
            Some(XHigh),
            Some(Max),
            Some(Minimal),
        ],
        Some(High) => [
            Some(High),
            None,
            Some(XHigh),
            Some(Max),
            Some(Medium),
            Some(Low),
            Some(Minimal),
        ],
        Some(XHigh) => [
            Some(XHigh),
            None,
            Some(Max),
            Some(High),
            Some(Medium),
            Some(Low),
            Some(Minimal),
        ],
        Some(Max) => [
            Some(Max),
            None,
            Some(XHigh),
            Some(High),
            Some(Medium),
            Some(Low),
            Some(Minimal),
        ],
        None => [
            None,
            Some(Medium),
            Some(High),
            Some(Low),
            Some(XHigh),
            Some(Minimal),
            Some(Max),
        ],
    };
    order
        .iter()
        .position(|&entry| entry == candidate)
        .unwrap_or(order.len()) as u8
}

pub(super) fn variant_sort_key(
    matched: AntigravityVariantMatch,
    requested_effort: Option<ThinkingEffort>,
) -> (bool, u8, bool, bool) {
    let effective_effort = requested_effort.or(matched.requested_effort);
    (
        matched.is_preview_fallback,
        effort_preference_rank(matched.effort, effective_effort),
        matched.tiered_mismatch,
        matched.thinking_mismatch,
    )
}

/// Pick the best concrete Gemini/Antigravity model variant for `requested_bare` from `candidates`.
/// Callers should always check exact matches first; this only matches qualified variants.
pub(crate) fn select_best_gemini_variant<'a, I>(
    requested_bare: &str,
    candidates: I,
    requested_effort: Option<ThinkingEffort>,
) -> Option<String>
where
    I: IntoIterator<Item = &'a str>,
{
    let mut best: Option<((bool, u8, bool, bool), String)> = None;
    for raw in candidates {
        let clean = raw.trim().trim_start_matches("models/");
        let Some(matched) = match_antigravity_variant(requested_bare, clean) else {
            continue;
        };
        let key = variant_sort_key(matched, requested_effort);
        let replace = match &best {
            None => true,
            Some((best_key, best_name)) => (key, clean) < (*best_key, best_name.as_str()),
        };
        if replace {
            best = Some((key, clean.to_owned()));
        }
    }
    best.map(|(_, name)| name)
}

pub(super) fn find_enabled_cat_lane_gemini_variant(
    entries: &[Connection],
    bare_model: &str,
    lane: CatModelSource,
    requested_effort: Option<ThinkingEffort>,
) -> Option<String> {
    let bare = bare_model.trim().trim_start_matches("models/");
    if bare.is_empty() {
        return None;
    }
    let mut best: Option<((bool, bool, u8, bool, bool), String, String)> = None;
    for conn in entries
        .iter()
        .filter(|c| c.enabled && c.protocol == Protocol::CatPlatform)
    {
        for cat_model in &conn.cat_models {
            if cat_model.source != lane || cat_model.wire != "gemini" {
                continue;
            }
            let slug = cat_model_bare_slug(cat_model);
            let raw_model = cat_model.model.trim().trim_start_matches("models/");
            let matched = match_antigravity_variant(bare, slug)
                .or_else(|| match_antigravity_variant(bare, raw_model));
            let Some(matched) = matched else {
                continue;
            };
            let online = cat_model.online && cat_model.available;
            let (preview, rank, tiered, thinking) = variant_sort_key(matched, requested_effort);
            let key = (!online, preview, rank, tiered, thinking);
            let canonical_id = conn.cat_model_id(&cat_model.route_id);
            let replace = match &best {
                None => true,
                Some((best_key, best_slug, best_id)) => {
                    (key, slug, canonical_id.as_str())
                        < (*best_key, best_slug.as_str(), best_id.as_str())
                }
            };
            if replace {
                best = Some((key, slug.to_owned(), canonical_id));
            }
        }
    }
    best.map(|(_, _, canonical_id)| canonical_id)
}

/// Resolve a bare Gemini model slug inside a validated `RouteScope`, falling back to generic
/// Antigravity effort/variant matching when an exact match does not exist.
pub(crate) fn resolve_scoped_gemini_model(
    scope: &RouteScope,
    bare_model: &str,
    requested_effort: Option<ThinkingEffort>,
) -> Option<String> {
    if let Some(exact) = resolve_scoped_model(scope, bare_model, Some("gemini")) {
        return Some(exact);
    }
    let bare = bare_model.trim().trim_start_matches("models/");
    if bare.is_empty() {
        return None;
    }
    let entries = saved().ok()?;
    let aliases = compute_readable_aliases(&entries);

    let mut cat_online: std::collections::HashMap<String, bool> = std::collections::HashMap::new();
    for conn in entries
        .iter()
        .filter(|c| c.protocol == Protocol::CatPlatform)
    {
        for cat_model in &conn.cat_models {
            cat_online.insert(
                conn.cat_model_id(&cat_model.route_id),
                cat_model.online && cat_model.available,
            );
        }
    }

    let mut best: Option<((bool, bool, bool, u8, bool, bool), String, String)> = None;
    for target in aliases.by_alias.values().flatten() {
        if !target.matches_scope(scope) || target.wire != "gemini" {
            continue;
        }
        let Some(matched) = match_antigravity_variant(bare, &target.bare_model) else {
            continue;
        };
        let online = cat_online.get(&target.canonical_id).copied().unwrap_or(true);
        let (preview, rank, tiered, thinking) = variant_sort_key(matched, requested_effort);
        let key = (!target.enabled, !online, preview, rank, tiered, thinking);
        let replace = match &best {
            None => true,
            Some((best_key, best_bare, best_id)) => {
                (key, target.bare_model.as_str(), target.canonical_id.as_str())
                    < (*best_key, best_bare.as_str(), best_id.as_str())
            }
        };
        if replace {
            best = Some((key, target.bare_model.clone(), target.canonical_id.clone()));
        }
    }
    if let Some((_, _, canonical_id)) = best {
        return Some(canonical_id);
    }

    // For `/r/pin/<conn_id>/...`, also support raw direct connection IDs.
    if let RouteScope::Pin(target) = scope {
        if let Some(conn) = entries
            .iter()
            .find(|c| c.protocol.is_gemini_family() && c.id == *target)
        {
            let mut best_pin: Option<((bool, u8, bool, bool), String, usize)> = None;
            for (idx, raw) in conn.models.iter().enumerate() {
                let candidate = raw.trim().trim_start_matches("models/");
                let Some(matched) = match_antigravity_variant(bare, candidate) else {
                    continue;
                };
                let key = variant_sort_key(matched, requested_effort);
                let replace = match &best_pin {
                    None => true,
                    Some((best_key, best_cand, _)) => (key, candidate) < (*best_key, best_cand.as_str()),
                };
                if replace {
                    best_pin = Some((key, candidate.to_owned(), idx));
                }
            }
            if let Some((_, _, idx)) = best_pin {
                return Some(conn.model_id(idx));
            }
        }
    }

    None
}

/// Resolve an unscoped Gemini readable alias (`my/*`, `cat/*`, `pin/*`), falling back to
/// generic Antigravity variant resolution within the alias's implied scope.
pub(crate) fn resolve_readable_alias_gemini(
    alias: &str,
    requested_effort: Option<ThinkingEffort>,
) -> Option<String> {
    if let Some(exact) = resolve_readable_alias(alias, Some("gemini")) {
        return Some(exact);
    }
    let trimmed = alias.trim().trim_start_matches("models/");
    if !is_readable_alias_prefix(trimmed) {
        return None;
    }
    if let Some(bare) = trimmed.strip_prefix("my/") {
        return resolve_scoped_gemini_model(&RouteScope::My, bare, requested_effort);
    }
    if let Some(rest) = trimmed.strip_prefix("pin/") {
        let (target, bare) = rest.split_once('/')?;
        if !is_valid_scope_segment(target) {
            return None;
        }
        return resolve_scoped_gemini_model(
            &RouteScope::Pin(target.to_owned()),
            bare,
            requested_effort,
        );
    }
    if let Some(rest) = trimmed.strip_prefix("cat/") {
        if let Some((first, after_first)) = rest.split_once('/') {
            if is_valid_cat_scope_slug(first) {
                if let Some(bare) = after_first.strip_prefix("my/") {
                    return resolve_scoped_gemini_model(
                        &RouteScope::CatSlugMy(first.to_owned()),
                        bare,
                        requested_effort,
                    );
                }
                if let Some(id) = resolve_scoped_gemini_model(
                    &RouteScope::CatSlug(first.to_owned()),
                    after_first,
                    requested_effort,
                ) {
                    return Some(id);
                }
            }
        }
        return resolve_scoped_gemini_model(&RouteScope::Cat, rest, requested_effort);
    }
    None
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum AutoGeminiTarget {
    /// Declared by at least one enabled local Antigravity / GeminiApiKey connection.
    /// Contains the concrete model slug to dispatch (exact match or resolved variant).
    LocalPooled(String),
    /// Declared by enabled CAT Platform `self_free` (`$0`).
    CatSelfFree(String),
    /// Declared only by enabled CAT Platform `market_paid`.
    CatMarketPaid(String),
}

/// Atomic single-read zero-surprise-billing resolution for `/r/auto/v1beta/models/...` (Gemini wire).
/// Preserves strict tier precedence: local (exact -> variant) > CAT `self_free` (exact -> variant)
/// > CAT `market_paid` (exact -> variant), so owned/free variants are never bypassed for paid models.
pub(crate) fn resolve_auto_model_for_gemini(
    bare_model: &str,
    requested_effort: Option<ThinkingEffort>,
) -> Result<Option<AutoGeminiTarget>> {
    let bare = bare_model.trim().trim_start_matches("models/");
    if bare.is_empty() {
        return Ok(None);
    }
    let entries = saved()?;
    let has_local_exact = entries.iter().any(|c| {
        c.enabled
            && c.protocol.is_gemini_family()
            && c.models
                .iter()
                .any(|m| m.trim().trim_start_matches("models/") == bare)
    });
    if has_local_exact {
        return Ok(Some(AutoGeminiTarget::LocalPooled(bare.to_owned())));
    }
    if let Some(variant) = select_best_gemini_variant(
        bare,
        entries
            .iter()
            .filter(|c| c.enabled && c.protocol.is_gemini_family())
            .flat_map(|c| c.models.iter().map(String::as_str)),
        requested_effort,
    ) {
        return Ok(Some(AutoGeminiTarget::LocalPooled(variant)));
    }
    if let Some(id) =
        find_enabled_cat_lane_model(&entries, bare, "gemini", CatModelSource::SelfFree)
    {
        return Ok(Some(AutoGeminiTarget::CatSelfFree(id)));
    }
    if let Some(id) = find_enabled_cat_lane_gemini_variant(
        &entries,
        bare,
        CatModelSource::SelfFree,
        requested_effort,
    ) {
        return Ok(Some(AutoGeminiTarget::CatSelfFree(id)));
    }
    if let Some(id) =
        find_enabled_cat_lane_model(&entries, bare, "gemini", CatModelSource::MarketPaid)
    {
        return Ok(Some(AutoGeminiTarget::CatMarketPaid(id)));
    }
    if let Some(id) = find_enabled_cat_lane_gemini_variant(
        &entries,
        bare,
        CatModelSource::MarketPaid,
        requested_effort,
    ) {
        return Ok(Some(AutoGeminiTarget::CatMarketPaid(id)));
    }
    Ok(None)
}

/// List deduplicated bare model slugs served by enabled connections within `scope`.
pub(crate) fn list_scoped_models(
    scope: &RouteScope,
    wire_filter: Option<&str>,
) -> Result<Vec<String>> {
    let entries = saved()?;
    let mut out = std::collections::BTreeSet::new();

    if matches!(scope, RouteScope::Auto) {
        for conn in entries.iter().filter(|c| c.enabled) {
            if conn.protocol == Protocol::CatPlatform {
                for cat_model in &conn.cat_models {
                    if !(cat_model.online && cat_model.available) {
                        continue;
                    }
                    if !wire_filter.is_none_or(|expected| cat_model.wire == expected) {
                        continue;
                    }
                    let bare = cat_model_bare_slug(cat_model);
                    if !bare.is_empty() {
                        out.insert(bare.to_owned());
                    }
                }
            } else {
                let wire_ok = match wire_filter {
                    Some("gemini") => conn.protocol.is_gemini_family(),
                    Some(expected) => conn.protocol.wire() == expected,
                    None => true,
                };
                if !wire_ok {
                    continue;
                }
                let is_gemini = conn.protocol.is_gemini_family();
                for raw in &conn.models {
                    let clean = if is_gemini {
                        raw.trim().trim_start_matches("models/")
                    } else {
                        raw.trim()
                    };
                    if !clean.is_empty() {
                        out.insert(clean.to_owned());
                    }
                }
            }
        }
        return Ok(out.into_iter().collect());
    }

    let aliases = compute_readable_aliases(&entries);

    for target in aliases.by_alias.values().flatten() {
        if target.enabled
            && wire_filter.is_none_or(|expected| target.wire == expected)
            && target.matches_scope(scope)
            && !target.bare_model.is_empty()
        {
            out.insert(target.bare_model.clone());
        }
    }

    // If `/r/pin/<conn_id>` references a raw direct connection ID (rather than slug), expose
    // its enabled bare models directly too.
    if let RouteScope::Pin(pin_target) = scope {
        if let Some(conn) = entries
            .iter()
            .find(|c| c.enabled && c.protocol != Protocol::CatPlatform && c.id == *pin_target)
        {
            if wire_filter.is_none_or(|expected| conn.protocol.wire() == expected) {
                let is_gemini = conn.protocol.is_gemini_family();
                for raw in &conn.models {
                    let clean = if is_gemini {
                        raw.trim().trim_start_matches("models/")
                    } else {
                        raw.trim()
                    };
                    if !clean.is_empty() {
                        out.insert(clean.to_owned());
                    }
                }
            }
        }
    }

    Ok(out.into_iter().collect())
}

