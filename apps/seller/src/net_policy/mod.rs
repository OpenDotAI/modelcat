//! Per-account strict network egress policy and cached HTTP client pool.
//!
//! Every outbound request for an account obtains its `reqwest::Client` through
//! [`ProxyClientCache::client_for`] so proxy errors fail closed and never
//! silently fall back to the host's direct network or ambient `HTTPS_PROXY`
//! environment variables.

mod canary;
mod client_cache;
mod policy;

#[cfg(test)]
mod tests_cache;
#[cfg(test)]
mod tests_canary;

pub use canary::{
    format_canary_transport_error, is_loopback_target, is_restricted_region, parse_cdn_cgi_trace,
    EgressCanary, CANARY_TTL, CAT_RELAY_CANARY_URL, CUSTOM_PROXY_CANARY_URL,
};
pub use client_cache::ProxyClientCache;
pub use policy::{AccountNetworkPolicy, EgressError, EgressMode};
