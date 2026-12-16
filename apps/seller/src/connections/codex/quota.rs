// ============================================================================
// Codex Quota Watermark Parsing (HTTP `x-codex-*` Headers + `codex.rate_limits`)
// ============================================================================

use std::collections::BTreeMap;

use serde_json::Value;

use crate::connection_pool::{CodexQuotaSnapshot, ConnectionPool};

fn parse_percent_str(raw: &str) -> Option<f64> {
    let trimmed = raw.trim().trim_end_matches('%').trim();
    let val: f64 = trimmed.parse().ok()?;
    (val.is_finite() && val >= 0.0).then_some(val.clamp(0.0, 100.0))
}

fn parse_percent_value(val: &Value) -> Option<f64> {
    if let Some(n) = val.as_f64() {
        return (n.is_finite() && n >= 0.0).then_some(n.clamp(0.0, 100.0));
    }
    val.as_str().and_then(parse_percent_str)
}

fn normalize_unix_ts(ts: i64) -> Option<i64> {
    if ts <= 0 {
        return None;
    }
    Some(if ts > 10_000_000_000 { ts / 1000 } else { ts })
}

fn parse_reset_ts_str(raw: &str) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(n) = trimmed.parse::<i64>() {
        return normalize_unix_ts(n);
    }
    if let Ok(f) = trimmed.parse::<f64>() {
        if f.is_finite() && f > 0.0 {
            return normalize_unix_ts(f.trunc() as i64);
        }
    }
    chrono::DateTime::parse_from_rfc3339(trimmed)
        .ok()
        .map(|dt| dt.timestamp())
        .and_then(normalize_unix_ts)
}

fn parse_reset_ts_value(val: &Value) -> Option<i64> {
    if let Some(n) = val.as_i64() {
        return normalize_unix_ts(n);
    }
    if let Some(f) = val.as_f64() {
        if f.is_finite() && f > 0.0 {
            return normalize_unix_ts(f.trunc() as i64);
        }
    }
    val.as_str().and_then(parse_reset_ts_str)
}

fn parse_reset_after_str(raw: &str, now_ts: i64) -> Option<i64> {
    let secs: f64 = raw.trim().parse().ok()?;
    if !secs.is_finite() || secs <= 0.0 {
        return None;
    }
    Some(now_ts.saturating_add(secs.ceil() as i64))
}

fn parse_reset_after_value(val: &Value, now_ts: i64) -> Option<i64> {
    if let Some(n) = val.as_i64() {
        return (n > 0).then(|| now_ts.saturating_add(n));
    }
    if let Some(f) = val.as_f64() {
        return (f.is_finite() && f > 0.0).then(|| now_ts.saturating_add(f.ceil() as i64));
    }
    val.as_str().and_then(|s| parse_reset_after_str(s, now_ts))
}

fn extract_window_quota(win: &Value, now_ts: i64) -> (Option<f64>, Option<i64>) {
    let used = win
        .get("used_percent")
        .or_else(|| win.get("usedPercent"))
        .and_then(parse_percent_value);
    let reset_at = win
        .get("resets_at")
        .or_else(|| win.get("reset_at"))
        .or_else(|| win.get("resetsAt"))
        .or_else(|| win.get("resetAt"))
        .and_then(parse_reset_ts_value)
        .or_else(|| {
            win.get("reset_after_seconds")
                .or_else(|| win.get("resets_in_seconds"))
                .or_else(|| win.get("resetAfterSeconds"))
                .and_then(|v| parse_reset_after_value(v, now_ts))
        });
    (used, reset_at)
}

pub(crate) fn parse_codex_quota_header_pairs<'a>(
    pairs: impl Iterator<Item = (&'a str, &'a str)>,
    now_ts: i64,
) -> Option<CodexQuotaSnapshot> {
    let mut primary_used: Option<f64> = None;
    let mut primary_reset_at: Option<i64> = None;
    let mut primary_reset_after: Option<i64> = None;
    let mut secondary_used: Option<f64> = None;
    let mut secondary_reset_at: Option<i64> = None;
    let mut secondary_reset_after: Option<i64> = None;

    for (raw_name, raw_val) in pairs {
        let name = raw_name.trim().to_ascii_lowercase();
        match name.as_str() {
            "x-codex-primary-used-percent" => primary_used = parse_percent_str(raw_val),
            "x-codex-primary-reset-at" => primary_reset_at = parse_reset_ts_str(raw_val),
            "x-codex-primary-reset-after-seconds" => {
                primary_reset_after = parse_reset_after_str(raw_val, now_ts)
            }
            "x-codex-secondary-used-percent" => secondary_used = parse_percent_str(raw_val),
            "x-codex-secondary-reset-at" => secondary_reset_at = parse_reset_ts_str(raw_val),
            "x-codex-secondary-reset-after-seconds" => {
                secondary_reset_after = parse_reset_after_str(raw_val, now_ts)
            }
            _ => {}
        }
    }

    if primary_used.is_none() && secondary_used.is_none() {
        return None;
    }

    Some(CodexQuotaSnapshot {
        primary_used_percent: primary_used,
        primary_reset_at: primary_reset_at.or(primary_reset_after),
        secondary_used_percent: secondary_used,
        secondary_reset_at: secondary_reset_at.or(secondary_reset_after),
        observed_at: now_ts,
    })
}

pub(crate) fn parse_codex_quota_headers(
    headers: &reqwest::header::HeaderMap,
    now_ts: i64,
) -> Option<CodexQuotaSnapshot> {
    parse_codex_quota_header_pairs(
        headers
            .iter()
            .filter_map(|(k, v)| v.to_str().ok().map(|s| (k.as_str(), s))),
        now_ts,
    )
}

pub(crate) fn parse_codex_quota_header_map(
    headers: &BTreeMap<String, String>,
    now_ts: i64,
) -> Option<CodexQuotaSnapshot> {
    parse_codex_quota_header_pairs(
        headers.iter().map(|(k, v)| (k.as_str(), v.as_str())),
        now_ts,
    )
}

pub(crate) fn parse_codex_rate_limits_json(val: &Value, now_ts: i64) -> Option<CodexQuotaSnapshot> {
    let event_type = val.get("type").and_then(Value::as_str);
    let has_rate_limits_key =
        val.get("rate_limits").is_some() || val.pointer("/payload/rate_limits").is_some();
    if let Some(kind) = event_type {
        if kind != "codex.rate_limits" && !has_rate_limits_key {
            return None;
        }
    }
    let root = val
        .get("rate_limits")
        .or_else(|| val.pointer("/payload/rate_limits"))
        .unwrap_or(val);
    let (primary_used_percent, primary_reset_at) = root
        .get("primary")
        .or_else(|| root.get("primary_window"))
        .map(|w| extract_window_quota(w, now_ts))
        .unwrap_or((None, None));
    let (secondary_used_percent, secondary_reset_at) = root
        .get("secondary")
        .or_else(|| root.get("secondary_window"))
        .map(|w| extract_window_quota(w, now_ts))
        .unwrap_or((None, None));

    if primary_used_percent.is_none() && secondary_used_percent.is_none() {
        return None;
    }

    Some(CodexQuotaSnapshot {
        primary_used_percent,
        primary_reset_at,
        secondary_used_percent,
        secondary_reset_at,
        observed_at: now_ts,
    })
}

pub(crate) fn parse_codex_rate_limits_event(raw: &str, now_ts: i64) -> Option<CodexQuotaSnapshot> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let val: Value = serde_json::from_str(trimmed).ok()?;
    parse_codex_rate_limits_json(&val, now_ts)
}

pub(crate) fn observe_codex_quota_headers(
    pool: &ConnectionPool,
    conn_id: &str,
    headers: &reqwest::header::HeaderMap,
    now_ts: i64,
) -> bool {
    if let Some(snap) = parse_codex_quota_headers(headers, now_ts) {
        pool.update_codex_quota(conn_id, snap);
        return true;
    }
    false
}

pub(crate) fn observe_codex_quota_sse(
    pool: &ConnectionPool,
    conn_id: &str,
    bytes: &[u8],
    now_ts: i64,
) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    if !text.contains("rate_limits") && !text.contains("used_percent") {
        return false;
    }
    let mut observed = false;
    for line in text.lines() {
        let trimmed = line.trim();
        let Some(data) = trimmed.strip_prefix("data:") else {
            continue;
        };
        let payload = data.trim();
        if payload.is_empty() || payload == "[DONE]" {
            continue;
        }
        if let Some(snap) = parse_codex_rate_limits_event(payload, now_ts) {
            pool.update_codex_quota(conn_id, snap);
            observed = true;
        }
    }
    observed
}
