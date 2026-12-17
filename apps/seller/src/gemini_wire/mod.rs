//! Gemini native wire endpoints (`/v1beta/models*`), sticky session extraction,
//! and pre-stream multi-account failover across Antigravity OAuth & Gemini API Key connections.

mod dispatch;
mod models;
mod response;
mod upstream;

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_variants;

pub use crate::state::AntigravityEndpoints;
pub use dispatch::{dispatch_model_action, dispatch_trial, extract_session_key};
pub use models::{get_model, list_models};

const SUPPORTED_METHODS: [&str; 3] = ["generateContent", "streamGenerateContent", "countTokens"];
const CAT_GEMINI_SUPPORTED_METHODS: [&str; 2] = ["generateContent", "streamGenerateContent"];

/// Exact URL path prefix sent by Antigravity CLI (`agy`) when invoked with
/// `gemini-api://modelcat/models/<model>`.
///
/// Security invariant: ONLY strip this exact constant prefix — never strip arbitrary
/// `<host>/models/` prefixes (e.g. `evil.com/models/foo` must fail closed with 404).
pub(super) const MODELCAT_CUSTOM_MODEL_PATH_PREFIX: &str = "modelcat/models/";

pub(super) fn strip_gemini_model_prefix(raw: &str) -> &str {
    let trimmed = raw.trim().trim_start_matches('/');
    let without_custom = trimmed
        .strip_prefix(MODELCAT_CUSTOM_MODEL_PATH_PREFIX)
        .unwrap_or(trimmed);
    without_custom
        .strip_prefix("models/")
        .unwrap_or(without_custom)
}
