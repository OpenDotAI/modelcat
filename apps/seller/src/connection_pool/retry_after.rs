use chrono::{DateTime, NaiveDateTime};
use reqwest::header::{HeaderMap, RETRY_AFTER};
use serde_json::Value;

/// Parse an upstream rate-limit reset instant (absolute unix seconds) from HTTP headers or a
/// Google RPC / Gemini JSON error body.
///
/// Supported formats (in precedence order):
/// 1. `Retry-After` header: integer seconds (e.g. `"120"`)
/// 2. `Retry-After` header: RFC 7231 HTTP-date (e.g. `"Wed, 21 Oct 2015 07:28:00 GMT"`)
/// 3. Google JSON `error.details[].retryDelay` (e.g. `"37s"`, `"1.5s"`, `"500ms"`, `"2m30s"`)
/// 4. Google JSON `quotaResetDelay` / `quotaResetTimeStamp` (either directly on `error.details[]`,
///    inside `error.details[].metadata`, or directly on `error`).
pub fn parse_retry_after(headers: &HeaderMap, body: &[u8], now: i64) -> Option<i64> {
    if let Some(raw) = headers.get(RETRY_AFTER).and_then(|v| v.to_str().ok()) {
        if let Some(ts) = parse_retry_after_header(raw, now) {
            return Some(ts);
        }
    }
    parse_google_error_retry_after(body, now)
}

fn parse_retry_after_header(raw: &str, now: i64) -> Option<i64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    // 1. Delta-seconds (integer).
    if let Ok(secs) = trimmed.parse::<i64>() {
        if secs >= 0 {
            return Some(now.saturating_add(secs));
        }
        return None;
    }
    // 2. RFC 7231 HTTP-date (IMF-fixdate, RFC 850, asctime).
    parse_http_date(trimmed)
}

fn parse_http_date(s: &str) -> Option<i64> {
    if let Ok(dt) = DateTime::parse_from_rfc2822(s) {
        return Some(dt.timestamp());
    }
    for fmt in [
        "%a, %d %b %Y %H:%M:%S GMT",
        "%a, %d %b %Y %H:%M:%S UTC",
        "%A, %d-%b-%y %H:%M:%S GMT",
        "%a %b %e %H:%M:%S %Y",
    ] {
        if let Ok(ndt) = NaiveDateTime::parse_from_str(s, fmt) {
            return Some(ndt.and_utc().timestamp());
        }
    }
    None
}

fn parse_google_error_retry_after(body: &[u8], now: i64) -> Option<i64> {
    if body.is_empty() {
        return None;
    }
    let val: Value = serde_json::from_slice(body).ok()?;
    let error = val
        .get("error")
        .or_else(|| val.as_array().and_then(|a| a.first()).and_then(|v| v.get("error")))?;

    if let Some(details) = error.get("details").and_then(|d| d.as_array()) {
        for detail in details {
            if let Some(ts) = extract_retry_from_object(detail, now) {
                return Some(ts);
            }
            if let Some(meta) = detail.get("metadata") {
                if let Some(ts) = extract_retry_from_object(meta, now) {
                    return Some(ts);
                }
            }
        }
    }

    extract_retry_from_object(error, now)
}

fn extract_retry_from_object(obj: &Value, now: i64) -> Option<i64> {
    if let Some(delay) = obj.get("retryDelay").and_then(|v| v.as_str()) {
        if let Some(secs) = parse_duration_secs(delay) {
            return Some(now.saturating_add(secs));
        }
    }
    if let Some(ts_val) = obj.get("quotaResetTimeStamp") {
        if let Some(ts) = parse_timestamp_value(ts_val) {
            return Some(ts);
        }
    }
    if let Some(delay) = obj.get("quotaResetDelay").and_then(|v| v.as_str()) {
        if let Some(secs) = parse_duration_secs(delay) {
            return Some(now.saturating_add(secs));
        }
    }
    None
}

fn parse_timestamp_value(val: &Value) -> Option<i64> {
    if let Some(n) = val.as_i64() {
        return Some(if n > 10_000_000_000 { n / 1000 } else { n });
    }
    let s = val.as_str()?.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Some(dt.timestamp());
    }
    if let Ok(n) = s.parse::<i64>() {
        return Some(if n > 10_000_000_000 { n / 1000 } else { n });
    }
    parse_http_date(s)
}

/// Parse protobuf / Go duration strings (`"37s"`, `"1.5s"`, `"500ms"`, `"2m30s"`, `"1h2m3.5s"`)
/// into whole seconds, rounding fractional durations upward (`ceil`) so callers do not retry early.
fn parse_duration_secs(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.is_empty() || s.starts_with('-') {
        return None;
    }
    let bytes = s.as_bytes();
    let mut i = 0usize;
    let mut total_secs = 0.0_f64;
    let mut matched_any = false;

    while i < bytes.len() {
        let num_start = i;
        let mut saw_dot = false;
        let mut saw_digit = false;
        while i < bytes.len() {
            let b = bytes[i];
            if b.is_ascii_digit() {
                saw_digit = true;
                i += 1;
            } else if b == b'.' && !saw_dot {
                saw_dot = true;
                i += 1;
            } else {
                break;
            }
        }
        if !saw_digit {
            return None;
        }
        let num: f64 = s[num_start..i].parse().ok()?;
        if !num.is_finite() || num < 0.0 {
            return None;
        }

        let unit_start = i;
        while i < bytes.len() && !bytes[i].is_ascii_digit() && bytes[i] != b'.' {
            i += 1;
        }
        let unit = &s[unit_start..i];
        let part_secs = match unit {
            "h" => num * 3600.0,
            "m" => num * 60.0,
            "s" => num,
            "ms" => num / 1_000.0,
            "us" | "µs" | "μs" => num / 1_000_000.0,
            "ns" => num / 1_000_000_000.0,
            _ => return None,
        };
        total_secs += part_secs;
        matched_any = true;
    }

    if !matched_any || !total_secs.is_finite() || total_secs < 0.0 {
        return None;
    }
    let ceil = total_secs.ceil();
    if ceil > i64::MAX as f64 {
        return Some(i64::MAX);
    }
    Some(ceil as i64)
}
