use super::{
    EgressAuth, EgressProfile, EgressProfileError, EgressProfileOutcome, PROFILE_CONNECT_TIMEOUT,
    PROFILE_FETCH_TIMEOUT, SINGBOX_PROFILE_USER_AGENT,
};

fn non_empty_json_str(val: Option<&serde_json::Value>) -> Option<String> {
    val.and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

pub(super) fn extract_error_fields(body: &str) -> (Option<String>, Option<String>) {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return (None, None);
    }
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
        let top_code = non_empty_json_str(val.get("code"));
        let top_msg = non_empty_json_str(val.get("message"));
        match val.get("error") {
            Some(serde_json::Value::Object(err_obj)) => {
                let code = non_empty_json_str(err_obj.get("code")).or(top_code);
                let msg = non_empty_json_str(err_obj.get("message"))
                    .or_else(|| non_empty_json_str(err_obj.get("error")))
                    .or(top_msg);
                return (code, msg);
            }
            Some(serde_json::Value::String(err_str)) => {
                let err_trimmed = err_str.trim();
                let msg = if !err_trimmed.is_empty() {
                    Some(err_trimmed.to_owned())
                } else {
                    top_msg
                };
                return (top_code, msg);
            }
            _ => {
                return (top_code, top_msg);
            }
        }
    }
    // Never dump raw or truncated JSON payloads back to user-facing messages.
    if trimmed.starts_with('{') || trimmed.starts_with('[') || trimmed.starts_with('"') {
        return (None, None);
    }
    let snippet: String = trimmed.chars().take(200).collect();
    (None, Some(snippet))
}

/// Build the normalized CAT egress profile URL (`GET {gateway_url}/market/api/egress/profile[?region=...][&seat_id=...]`).
pub fn build_egress_profile_url(
    gateway_url: &str,
    region_opt: Option<&str>,
    seat_id_opt: Option<&str>,
) -> std::result::Result<reqwest::Url, EgressProfileError> {
    let normalized_gateway = crate::cat_relay::validate_gateway_url(gateway_url)
        .map_err(EgressProfileError::InvalidGateway)?;
    let normalized_region = crate::cat_relay::normalize_region(region_opt)
        .map_err(EgressProfileError::InvalidRegion)?;
    let normalized_seat_id = crate::cat_relay::normalize_seat_id(seat_id_opt)
        .map_err(EgressProfileError::InvalidSeatId)?;

    let mut url = reqwest::Url::parse(&normalized_gateway)
        .map_err(|e| EgressProfileError::InvalidGateway(e.to_string()))?;
    url.set_path("/market/api/egress/profile");
    if normalized_region.is_some() || normalized_seat_id.is_some() {
        let mut pairs = url.query_pairs_mut();
        if let Some(ref cc) = normalized_region {
            pairs.append_pair("region", cc);
        }
        if let Some(ref sid) = normalized_seat_id {
            pairs.append_pair("seat_id", sid);
        }
    }
    Ok(url)
}

/// Fetch the CAT egress profile from `GET {gateway_url}/market/api/egress/profile[?region=<cc>][&seat_id=<id>]`.
///
/// Behavior:
/// - `200 OK` with `mode == "anytls"` -> `Ok(EgressProfileOutcome::AnyTls(profile))`
/// - `200 OK` with `mode == "wss_relay"` -> `Ok(EgressProfileOutcome::WssRelayFallback)`
/// - `404 Not Found` (older CAT server) -> `Ok(EgressProfileOutcome::WssRelayFallback)`
/// - `503 Service Unavailable` (`egress_node_unavailable`) -> `Err(NodeUnavailable)` (**STRICT FAIL-CLOSED**)
/// - `401 Unauthorized` -> `Err(AuthFailed)`
/// - `403 Forbidden` -> `Err(SeatForbidden)` (**STRICT FAIL-CLOSED**, preserves CAT seat-policy reason)
/// - Never logs `anytls.password` or auth tokens.
pub async fn fetch_egress_profile(
    gateway_url: &str,
    auth: &EgressAuth,
    region_opt: Option<&str>,
    seat_id_opt: Option<&str>,
) -> std::result::Result<EgressProfileOutcome, EgressProfileError> {
    fetch_egress_profile_with_options(gateway_url, auth, region_opt, seat_id_opt, false).await
}

pub(super) fn is_ip_literal_host(url: &reqwest::Url) -> bool {
    url.host_str().is_some_and(|h| {
        (h.starts_with('[') && h.ends_with(']')) || h.parse::<std::net::Ipv4Addr>().is_ok()
    })
}

pub(super) fn build_egress_profile_ipv4_client(url: &reqwest::Url) -> Option<reqwest::Client> {
    if is_ip_literal_host(url) {
        return None;
    }
    reqwest::Client::builder()
        .no_proxy()
        .local_address(Some(std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED)))
        .connect_timeout(PROFILE_CONNECT_TIMEOUT)
        .timeout(PROFILE_FETCH_TIMEOUT)
        .user_agent(SINGBOX_PROFILE_USER_AGENT)
        .build()
        .ok()
}

pub(super) async fn send_egress_profile_request(
    url: &reqwest::Url,
    auth: &EgressAuth,
    fresh: bool,
    primary: &reqwest::Client,
    ipv4_fallback: Option<&reqwest::Client>,
) -> std::result::Result<reqwest::Response, EgressProfileError> {
    enum PreparedAuth<'a> {
        Bearer(&'a str),
        SellerNode {
            node_id: &'a str,
            node_secret: &'a str,
        },
    }

    let prepared_auth = match auth {
        EgressAuth::Bearer(token) => {
            let trimmed = token.trim();
            if trimmed.is_empty() {
                return Err(EgressProfileError::AuthMissing(
                    "bearer token is empty".into(),
                ));
            }
            PreparedAuth::Bearer(trimmed)
        }
        EgressAuth::SellerNode {
            node_id,
            node_secret,
        } => {
            let nid = node_id.trim();
            let secret = node_secret.trim();
            if nid.is_empty() || secret.is_empty() {
                return Err(EgressProfileError::AuthMissing(
                    "seller node_id and node_secret are required".into(),
                ));
            }
            PreparedAuth::SellerNode {
                node_id: nid,
                node_secret: secret,
            }
        }
    };

    let build_req = |client: &reqwest::Client| {
        let mut req = client.get(url.clone());
        if fresh {
            req = req
                .header(reqwest::header::CACHE_CONTROL, "no-cache")
                .header(reqwest::header::PRAGMA, "no-cache");
        }
        match prepared_auth {
            PreparedAuth::Bearer(tok) => req.bearer_auth(tok),
            PreparedAuth::SellerNode {
                node_id,
                node_secret,
            } => req.header("X-Node-ID", node_id).bearer_auth(node_secret),
        }
    };

    match build_req(primary).send().await {
        Ok(resp) => Ok(resp),
        Err(first_err) => {
            let can_retry_ipv4 = (first_err.is_connect() || first_err.is_timeout())
                && !is_ip_literal_host(url);
            if can_retry_ipv4 {
                if let Some(v4_client) = ipv4_fallback {
                    tracing::warn!(
                        url = %url,
                        error = %first_err,
                        "CAT egress profile request failed; retrying over IPv4"
                    );
                    return build_req(v4_client)
                        .send()
                        .await
                        .map_err(|e| EgressProfileError::Transport(e.to_string()));
                }
            }
            Err(EgressProfileError::Transport(first_err.to_string()))
        }
    }
}

/// Same as [`fetch_egress_profile`], with an optional `fresh` flag that attaches
/// `Cache-Control: no-cache` / `Pragma: no-cache` headers so live UI traffic polling
/// bypasses any intermediate HTTP caches.
pub async fn fetch_egress_profile_with_options(
    gateway_url: &str,
    auth: &EgressAuth,
    region_opt: Option<&str>,
    seat_id_opt: Option<&str>,
    fresh: bool,
) -> std::result::Result<EgressProfileOutcome, EgressProfileError> {
    let url = build_egress_profile_url(gateway_url, region_opt, seat_id_opt)?;

    // Dial CAT directly with `.no_proxy()` so credentials and profile probes never
    // leak to ambient `HTTP_PROXY`/`HTTPS_PROXY` env vars or recursively loop.
    let client = reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(PROFILE_CONNECT_TIMEOUT)
        .timeout(PROFILE_FETCH_TIMEOUT)
        .user_agent(SINGBOX_PROFILE_USER_AGENT)
        .build()
        .map_err(|e| EgressProfileError::Transport(format!("failed building HTTP client: {e}")))?;
    let ipv4_client = build_egress_profile_ipv4_client(&url);
    let resp =
        send_egress_profile_request(&url, auth, fresh, &client, ipv4_client.as_ref()).await?;
    let code_u16 = resp.status().as_u16();

    // Classify HTTP status BEFORE reading response body so truncated/dropped
    // 503/401/403 responses always fail closed with their semantic error variant.
    match code_u16 {
        200 => {
            let body = resp.text().await.map_err(|e| {
                EgressProfileError::Transport(format!("failed reading response body: {e}"))
            })?;
            let val: serde_json::Value = serde_json::from_str(&body)
                .map_err(|e| EgressProfileError::InvalidPayload(format!("invalid JSON: {e}")))?;
            let mode = val
                .get("mode")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .unwrap_or("");
            match mode {
                "wss_relay" => Ok(EgressProfileOutcome::WssRelayFallback),
                "anytls" => {
                    let profile: EgressProfile = serde_json::from_value(val).map_err(|e| {
                        EgressProfileError::InvalidPayload(format!(
                            "failed to parse anytls egress profile: {e}"
                        ))
                    })?;
                    if profile.anytls.server.trim().is_empty() {
                        return Err(EgressProfileError::InvalidPayload(
                            "anytls.server is empty".into(),
                        ));
                    }
                    if profile.anytls.server_port == 0 {
                        return Err(EgressProfileError::InvalidPayload(
                            "anytls.server_port must be non-zero".into(),
                        ));
                    }
                    if profile.anytls.password.is_empty() {
                        return Err(EgressProfileError::InvalidPayload(
                            "anytls.password is empty".into(),
                        ));
                    }
                    Ok(EgressProfileOutcome::AnyTls(profile))
                }
                other => Err(EgressProfileError::InvalidPayload(format!(
                    "unsupported egress profile mode: {other:?}"
                ))),
            }
        }
        404 => Ok(EgressProfileOutcome::WssRelayFallback),
        503 => {
            let body = resp.text().await.unwrap_or_default();
            let (err_code, err_msg) = extract_error_fields(&body);
            Err(EgressProfileError::NodeUnavailable {
                code: err_code.unwrap_or_else(|| "egress_node_unavailable".to_owned()),
                message: err_msg.unwrap_or_else(|| {
                    "assigned egress node is offline (fail-closed)".to_owned()
                }),
            })
        }
        401 => {
            let body = resp.text().await.unwrap_or_default();
            let (_, err_msg) = extract_error_fields(&body);
            Err(EgressProfileError::AuthFailed {
                status: 401,
                message: err_msg.unwrap_or_else(|| "unauthorized".to_owned()),
            })
        }
        403 => {
            let body = resp.text().await.unwrap_or_default();
            let (err_code, err_msg) = extract_error_fields(&body);
            Err(EgressProfileError::SeatForbidden {
                status: 403,
                code: err_code,
                message: err_msg
                    .unwrap_or_else(|| "固定出口当前不可用，请前往 CAT 控制台查看状态".to_owned()),
            })
        }
        _ => {
            let body = resp.text().await.unwrap_or_default();
            let (_, err_msg) = extract_error_fields(&body);
            Err(EgressProfileError::UnexpectedStatus {
                status: code_u16,
                message: err_msg.unwrap_or_else(|| format!("HTTP {code_u16}")),
            })
        }
    }
}
