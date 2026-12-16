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
