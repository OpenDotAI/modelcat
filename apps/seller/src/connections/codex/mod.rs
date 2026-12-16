mod oauth;
mod quota;
mod token;
mod ws;

#[cfg(test)]
mod tests_oauth;
#[cfg(test)]
mod tests_ws;

const BASE: &str = "https://chatgpt.com/backend-api/codex/";
const AUTH: &str = "https://auth.openai.com";
const DEVICE: &str = "https://auth.openai.com/api/accounts/deviceauth";

pub(super) use token::{discover, Credential};

pub(crate) use oauth::{browser_launch, callback, cancel, poll, start, Pending};
#[allow(unused_imports)]
pub(crate) use oauth::{Callback, Start};

pub(crate) use quota::{
    observe_codex_quota_headers, observe_codex_quota_sse, parse_codex_quota_header_map,
};
#[allow(unused_imports)]
pub(crate) use quota::{
    parse_codex_quota_header_pairs, parse_codex_quota_headers, parse_codex_rate_limits_event,
    parse_codex_rate_limits_json,
};

pub(crate) use token::{authorize, refresh, refresh_if_needed};

pub(crate) use ws::open_ws_sse_stream_with_observer;
#[allow(unused_imports)]
pub(crate) use ws::{
    build_ws_create_frame, open_ws_sse_stream, ws_frame_to_sse, WsFallback, RESPONSES_WS_BETA,
};
