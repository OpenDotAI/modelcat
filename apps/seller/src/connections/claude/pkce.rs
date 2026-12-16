use super::{B64URL, CLAUDE_OAUTH_SCOPES};
use crate::state::ClaudeOAuthEndpoints;
use anyhow::{bail, ensure, Context, Result};
use base64::Engine;
use rand::RngCore;
use reqwest::Url;
use sha2::{Digest, Sha256};
use std::collections::HashMap;

/// Generate a cryptographically random PKCE verifier (32 bytes -> 43 base64url chars)
/// and its S256 challenge.
pub(crate) fn generate_pkce() -> (String, String) {
    let mut raw = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut raw);
    let verifier = B64URL.encode(raw);
    let digest = Sha256::digest(verifier.as_bytes());
    let challenge = B64URL.encode(digest);
    (verifier, challenge)
}

/// Generate a cryptographically random 32-char base64url OAuth state token (24 random bytes).
pub(crate) fn generate_state() -> String {
    let mut raw = [0u8; 24];
    rand::rngs::OsRng.fill_bytes(&mut raw);
    B64URL.encode(raw)
}

/// Constant-time equality comparison for OAuth `state` validation (prevents timing side-channels).
pub(crate) fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let mut diff = ab.len() ^ bb.len();
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= usize::from(x ^ y);
    }
    diff == 0
}

fn encode_oauth_query_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.as_bytes() {
        let unreserved = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~');
        if unreserved {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

pub(crate) fn build_authorize_url(
    endpoints: &ClaudeOAuthEndpoints,
    client_id: &str,
    code_challenge: &str,
    state: &str,
) -> Result<String> {
    let parsed = Url::parse(endpoints.authorize_url.trim()).context("无效的 Claude 授权地址")?;
    ensure!(
        matches!(parsed.scheme(), "https" | "http"),
        "无效的 Claude 授权地址协议"
    );
    let base = endpoints.authorize_url.trim().trim_end_matches('?');
    let params = [
        ("code", "true"),
        ("response_type", "code"),
        ("client_id", client_id),
        ("redirect_uri", endpoints.redirect_uri.as_str()),
        ("scope", CLAUDE_OAUTH_SCOPES),
        ("code_challenge", code_challenge),
        ("code_challenge_method", "S256"),
        ("state", state),
    ];
    let query: String = params
        .iter()
        .map(|(k, v)| {
            format!(
                "{}={}",
                encode_oauth_query_component(k),
                encode_oauth_query_component(v)
            )
        })
        .collect::<Vec<_>>()
        .join("&");
    let sep = if base.contains('?') { '&' } else { '?' };
    Ok(format!("{base}{sep}{query}"))
}

fn is_valid_claude_code_token(code: &str) -> bool {
    if code.is_empty() || code.len() > 1024 {
        return false;
    }
    !code
        .chars()
        .any(|c| (c as u32) <= 0x20 || c == '\x7f' || matches!(c, '?' | '&' | '#' | '='))
}

fn truncate_safe_err(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control())
        .take(64)
        .collect()
}

fn parse_query_pairs(raw: &str) -> HashMap<String, Vec<String>> {
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    let probe = format!("http://localhost/?{raw}");
    if let Ok(parsed) = Url::parse(&probe) {
        for (k, v) in parsed.query_pairs() {
            map.entry(k.into_owned()).or_default().push(v.into_owned());
        }
    }
    map
}

fn redirect_uri_origin_and_path_match(parsed: &Url, expected_redirect_uri: &str) -> bool {
    let Ok(expected) = Url::parse(expected_redirect_uri.trim()) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    let scheme_ok = parsed.scheme().eq_ignore_ascii_case(expected.scheme());
    let host_ok = parsed
        .host_str()
        .zip(expected.host_str())
        .is_some_and(|(a, b)| a.eq_ignore_ascii_case(b));
    let port_ok = parsed.port_or_known_default() == expected.port_or_known_default();
    let path_ok = parsed.path().trim_end_matches('/') == expected.path().trim_end_matches('/');
    scheme_ok && host_ok && port_ok && path_ok
}

/// Extract and strictly validate the authorization code from user paste input:
/// 1. `<code>#<state>` (Anthropic hosted code-display callback format; requires non-empty
///    constant-time `state` match)
/// 2. Full callback URL (`https://console.anthropic.com/oauth/code/callback?code=...&state=...`;
///    validates origin + path match `expected_redirect_uri`, rejects `?error=...`, conflicting
///    params, and requires non-empty constant-time `state` match)
///
/// Bare `<code>` without `#state` is rejected so CSRF `state` binding can never be bypassed.
pub(crate) fn parse_claude_callback_input(
    raw: &str,
    expected_state: &str,
    expected_redirect_uri: &str,
) -> Result<String> {
    let s = raw.trim();
    ensure!(!s.is_empty(), "请粘贴完整的 code#state 授权码或回调链接");
    ensure!(s.len() <= 8192, "粘贴的授权内容过长，请重新复制");
    ensure!(
        !expected_state.trim().is_empty(),
        "授权会话状态无效，请重新生成授权链接"
    );

    // Shape 2: full URL or query/fragment string with code=/error=/state=
    if s.contains("://")
        || s.starts_with('?')
        || s.starts_with('#')
        || s.contains("code=")
        || s.contains("error=")
        || s.contains("state=")
    {
        let (q, frag) = if s.contains("://") {
            let parsed = Url::parse(s).context("回调链接格式无效，请确认完整复制")?;
            ensure!(
                redirect_uri_origin_and_path_match(&parsed, expected_redirect_uri),
                "回调链接来源与本次 Claude 授权回调地址不匹配，请确认完整复制"
            );
            let q = parse_query_pairs(parsed.query().unwrap_or(""));
            let frag = parsed.fragment().unwrap_or("").trim().to_owned();
            (q, frag)
        } else {
            let (base, frag) = match s.split_once('#') {
                Some((left, right)) => (left, right.trim().to_owned()),
                None => (s, String::new()),
            };
            let base = base.strip_prefix('?').unwrap_or(base);
            let q = if base.is_empty() {
                HashMap::new()
            } else {
                parse_query_pairs(base)
            };
            (q, frag)
        };

        let mut frag_q: HashMap<String, Vec<String>> = HashMap::new();
        let mut bare_frag = String::new();
        if !frag.is_empty() {
            if frag.contains('=') || frag.contains('&') {
                frag_q = parse_query_pairs(frag.strip_prefix('?').unwrap_or(&frag));
            } else {
                bare_frag = frag;
            }
        }

        for src in [&q, &frag_q] {
            if let Some(errs) = src.get("error") {
                for raw_err in errs {
                    let trimmed = raw_err.trim();
                    if !trimmed.is_empty() {
                        bail!(
                            "Claude 授权未完成或已被拒绝（{}），请重新授权",
                            truncate_safe_err(trimmed)
                        );
                    }
                }
            }
        }

        let collect_unique = |name: &str| -> Result<String> {
            let mut val: Option<String> = None;
            for src in [&q, &frag_q] {
                if let Some(items) = src.get(name) {
                    for raw_v in items {
                        let v = raw_v.trim();
                        match &val {
                            None => val = Some(v.to_owned()),
                            Some(prev) if prev != v => {
                                bail!("回调链接中包含冲突的 {name} 参数，请重新复制");
                            }
                            _ => {}
                        }
                    }
                }
            }
            Ok(val.unwrap_or_default())
        };

        let mut got_state = collect_unique("state")?;
        if !bare_frag.is_empty() {
            if !got_state.is_empty() && !constant_time_eq(&got_state, &bare_frag) {
                bail!("回调链接中包含冲突的授权状态，请重新复制");
            }
            if got_state.is_empty() {
                got_state = bare_frag;
            }
        }
        ensure!(
            !got_state.is_empty(),
            "回调链接缺少授权状态，请粘贴完整的授权码或回调链接"
        );
        ensure!(
            constant_time_eq(&got_state, expected_state),
            "授权状态不匹配，请确认粘贴的是本次授权页返回的内容"
        );

        let code = collect_unique("code")?;
        ensure!(
            !code.is_empty(),
            "回调链接中未找到授权码，请确认完整复制"
        );
        ensure!(
            is_valid_claude_code_token(&code),
            "授权码格式无效，请重新复制"
        );
        return Ok(code);
    }

    // Shape 1: code#state
    if let Some((left, right)) = s.split_once('#') {
        let code = left.trim();
        let got_state = right.trim();
        ensure!(!code.is_empty(), "授权码为空，请重新复制");
        ensure!(
            !got_state.is_empty() && constant_time_eq(got_state, expected_state),
            "授权状态不匹配，请确认粘贴的是本次授权页返回的授权码"
        );
        ensure!(
            is_valid_claude_code_token(code),
            "授权码格式无效，请重新复制"
        );
        return Ok(code.to_owned());
    }

    // Bare code without #state is rejected (Anthropic's callback page always provides code#state).
    bail!("请粘贴完整的 code#state 授权码或回调链接")
}
