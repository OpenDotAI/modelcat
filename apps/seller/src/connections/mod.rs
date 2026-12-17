pub(crate) mod antigravity;
pub(crate) mod claude;
pub(crate) mod codex;
mod codex_browser;
pub(crate) mod gemini;

mod aliases;
mod cat_catalog;
mod cat_client;
mod forward;
mod gemini_routing;
mod lifecycle;
mod private_bridge;
mod probe;
mod probe_providers;
mod proxy;
pub(crate) mod responses_bridge;
mod routing;
mod sale;
mod sale_lanes;
mod storage;
mod types;
mod view;

#[cfg(test)]
mod responses_bridge_tests;
#[cfg(test)]
mod tests_cat_and_variants;
#[cfg(test)]
mod tests_core;
#[cfg(test)]
mod tests_pool_and_catalog;

#[allow(unused_imports)]
pub use aliases::RouteScope;
#[allow(unused_imports)]
pub(crate) use aliases::{
    compute_readable_aliases, is_model_id, is_readable_alias_prefix, is_valid_cat_scope_slug,
    is_valid_scope_segment, local_ids_from_entries, readable_alias_for_id_and_wire,
    resolve_cat_model, resolve_connection_model, resolve_readable_alias,
    resolve_readable_alias_for_path, wire_for_http_path, ReadableModelAliases,
};
#[cfg(test)]
#[allow(unused_imports)]
pub(crate) use aliases::local_ids;
#[allow(unused_imports)]
pub(crate) use cat_catalog::{
    cat_model_use_kind, discover_cat_models, resolve_cat_platform_key,
    sync_global_cat_platform_models,
};
#[allow(unused_imports)]
pub(crate) use cat_client::{
    cat_platform_client, cat_platform_client_ipv4, cat_platform_key_ref,
    cat_platform_quick_bind_client, cat_platform_summary_client, cat_platform_summary_client_ipv4,
    encode_cat_gemini_model_path, encode_path_segment, fetch_cat_platform_remote_summary,
    normalize_cat_wire, parse_cat_platform_remote_summary, CatPlatformRemoteSummary,
};
#[allow(unused_imports)]
pub(crate) use forward::{
    forward_cat_platform, forward_cat_platform_gemini, read_usage, trace_response, ActiveRequest,
    InFlight,
};
#[allow(unused_imports)]
pub(crate) use gemini_routing::{
    extract_gemini_thinking_effort, list_scoped_models, resolve_auto_model_for_gemini,
    resolve_readable_alias_gemini, resolve_scoped_gemini_model, select_best_gemini_variant,
    AutoGeminiTarget, ThinkingEffort,
};
#[allow(unused_imports)]
pub(crate) use lifecycle::{
    connect, disable_offers_for_connection, ensure_default_cat_platform_connection,
    merge_network_policy, recheck, refresh, remove, rename, update, ConnectionName, ConnectionTest,
};
#[allow(unused_imports)]
pub(crate) use private_bridge::{
    build_private_bridge_origin_ctx, check_private_bridge_origin_with_ctx,
    private_bridge_enabled_count, private_bridge_enabled_count_from_entries,
    private_bridge_model_summary, private_bridge_offers, private_route, reset_all_private_bridges,
    set_enabled, set_private_bridge, validate_private_bridge_origin, ConnectionEnabledToggle,
    PrivateBridgeOriginCtx, PrivateBridgeToggle,
};
#[allow(unused_imports)]
pub(crate) use probe::{test_connection, TestConnectionInput};
#[allow(unused_imports)]
pub(crate) use proxy::{proxy, proxy_pooled, run_trial, run_trial_with_trace, trial, Trial};
#[allow(unused_imports)]
pub(crate) use routing::{
    canonical_cat_route_exists, cat_model_bare_slug, is_literal_non_cat_model,
    readable_alias_for_launcher, resolve_auto_v1_route, resolve_launcher_scope_and_model,
    resolve_readable_alias_for_v1_path, resolve_scoped_model, resolve_scoped_model_for_path,
    AutoV1Target,
};
#[allow(unused_imports)]
pub(crate) use sale::{sale_route, AntigravitySale, LaneUnusable};
#[allow(unused_imports)]
pub(crate) use sale_lanes::{
    can_serve, can_serve_healthy_in_entries, can_serve_market_healthy_in_entries, CodexSale,
    SaleDispatch, SaleRoute,
};
#[allow(unused_imports)]
pub(crate) use storage::{
    client, find_by_id, gemini_connections, local_service_host, persist, pool_candidates,
    redact_proxy_url, saved, validate_cat_relay_key_input,
};
#[allow(unused_imports)]
pub(crate) use types::{
    normalize_origin, CatKeyMode, CatModel, CatModelSource, Connection, ConnectionInput,
    MarketEligibilityError, MarketSourceKind, MarketSourceMeta, PrivateBridgeOffer, Protocol,
    ERR_CAT_PLATFORM_LOCAL_ONLY, ERR_CUSTOM_LOCAL_ONLY, ERR_OAUTH_LOCAL_ONLY,
    MAX_PRIVATE_BRIDGE_OFFERS, TRIAL_OUTPUT_TOKENS,
};
#[allow(unused_imports)]
pub(crate) use view::{list, views_for_app, views_for_app_with_entries, views_with_context};

// Prelude re-imports inherited via `use super::*;` by existing sibling submodules
// (`codex.rs`, `codex_browser.rs`, `claude.rs`, `antigravity.rs`, `gemini.rs`) and tests.
#[allow(unused_imports)]
use {
    crate::{
        config::Config,
        connection_pool::{ConnectionPool, PoolCandidate},
        keychain,
        net_policy::{AccountNetworkPolicy, EgressMode, ProxyClientCache},
        state::{App, FailureAt, LocalRecord, UseKind},
    },
    anyhow::{anyhow, ensure, Context, Result},
    asale_client_core::{
        executor::{LeasedToken, TokenProvider},
        protocol::HttpRequestPayload,
    },
    axum::{
        body::{Body, Bytes},
        extract::{Path, Query, State},
        http::{header, HeaderValue, StatusCode},
        response::{IntoResponse, Response},
        Json,
    },
    forward::{apply_anthropic_headers, failure, forward, gemini_rpc_error},
    futures_util::StreamExt,
    lifecycle::check_saved,
    private_bridge::is_loopback_base_url,
    reqwest::{Client, Url},
    serde::{Deserialize, Serialize},
    serde_json::{json, Value},
    std::{
        sync::Arc,
        time::{Duration, Instant},
    },
    storage::base_url,
    types::MAX_CATALOG_BYTES,
    uuid::Uuid,
};

#[cfg(test)]
#[allow(unused_imports)]
use {
    axum::{
        routing::{get, post},
        Router,
    },
    cat_catalog::parse_buyer_models_payload,
    cat_client::{
        fetch_cat_json_with_retry, is_safe_cat_preconnect_error,
        send_cat_platform_request_with_ipv4_fallback,
    },
    gemini_routing::match_antigravity_variant,
    lifecycle::{save_connection, test_and_save},
    probe::pick_probe_model,
    sale::select_pool_connection,
};
