fn parse_claude_utilization_percent(raw: &str) -> Option<f64> {
    let val = raw.trim().parse::<f64>().ok()?;
    if !val.is_finite() || val < 0.0 {
        return None;
    }
    Some((val.clamp(0.0, 1.0) * 100.0 * 100.0).round() / 100.0)
}

fn parse_claude_reset_ts(raw: &str) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(ts) = trimmed.parse::<i64>() {
        return (ts > 0).then_some(ts);
    }
    if let Ok(ts) = trimmed.parse::<f64>() {
        if ts.is_finite() && ts > 0.0 {
            return Some(ts.round() as i64);
        }
    }
    asale_client_core::antigravity::parse_rfc3339_unix_secs(trimmed).filter(|&ts| ts > 0)
}

/// Passively parse Anthropic unified 5h/7d rate-limit response headers into the shared
/// rolling-window quota snapshot (zero extra HTTP requests).
pub(crate) fn parse_claude_quota_header_pairs<'a>(
    pairs: impl Iterator<Item = (&'a str, &'a str)>,
    now_ts: i64,
) -> Option<crate::connection_pool::CodexQuotaSnapshot> {
    let mut primary_used: Option<f64> = None;
    let mut primary_reset_at: Option<i64> = None;
    let mut secondary_used: Option<f64> = None;
    let mut secondary_reset_at: Option<i64> = None;

    for (raw_name, raw_val) in pairs {
        let name = raw_name.trim().to_ascii_lowercase();
        match name.as_str() {
            "anthropic-ratelimit-unified-5h-utilization" => {
                primary_used = parse_claude_utilization_percent(raw_val);
            }
            "anthropic-ratelimit-unified-5h-reset" => {
                primary_reset_at = parse_claude_reset_ts(raw_val);
            }
            "anthropic-ratelimit-unified-7d-utilization" => {
                secondary_used = parse_claude_utilization_percent(raw_val);
            }
            "anthropic-ratelimit-unified-7d-reset" => {
                secondary_reset_at = parse_claude_reset_ts(raw_val);
            }
            _ => {}
        }
    }

    if primary_used.is_none() && secondary_used.is_none() {
        return None;
    }

    Some(crate::connection_pool::CodexQuotaSnapshot {
        primary_used_percent: primary_used,
        primary_reset_at,
        secondary_used_percent: secondary_used,
        secondary_reset_at,
        observed_at: now_ts,
    })
}

pub(crate) fn parse_claude_quota_headers(
    headers: &reqwest::header::HeaderMap,
    now_ts: i64,
) -> Option<crate::connection_pool::CodexQuotaSnapshot> {
    parse_claude_quota_header_pairs(
        headers
            .iter()
            .filter_map(|(k, v)| v.to_str().ok().map(|s| (k.as_str(), s))),
        now_ts,
    )
}

pub(crate) fn parse_claude_quota_header_map(
    headers: &std::collections::BTreeMap<String, String>,
    now_ts: i64,
) -> Option<crate::connection_pool::CodexQuotaSnapshot> {
    parse_claude_quota_header_pairs(
        headers.iter().map(|(k, v)| (k.as_str(), v.as_str())),
        now_ts,
    )
}

pub(crate) fn observe_claude_quota_headers(
    pool: &crate::connection_pool::ConnectionPool,
    conn_id: &str,
    headers: &reqwest::header::HeaderMap,
    now_ts: i64,
) -> bool {
    if let Some(snap) = parse_claude_quota_headers(headers, now_ts) {
        pool.update_claude_quota(conn_id, snap);
        return true;
    }
    false
}
