use anyhow::{bail, Result};
use chrono::{DateTime, Utc};

use crate::embedded_terminal::{TerminalSessionSummary, TerminalToolKind};

use super::EMPTY_SESSIONS_HINT;

pub fn tool_label(kind: TerminalToolKind) -> &'static str {
    match kind {
        TerminalToolKind::Agy => "Antigravity",
        TerminalToolKind::Codex => "Codex",
        TerminalToolKind::Claude => "Claude",
        TerminalToolKind::Shell => "Shell",
    }
}

pub fn short_id(id: &str) -> &str {
    let end = id
        .char_indices()
        .nth(8)
        .map(|(idx, _)| idx)
        .unwrap_or(id.len());
    &id[..end]
}

pub fn unique_short_id(sessions: &[TerminalSessionSummary], target_id: &str) -> String {
    let chars: Vec<char> = target_id.chars().collect();
    if chars.len() <= 8 {
        return target_id.to_owned();
    }
    for len in 8..=chars.len() {
        let candidate: String = chars[..len].iter().collect();
        let matches = sessions
            .iter()
            .filter(|s| {
                s.id.to_ascii_lowercase()
                    .starts_with(&candidate.to_ascii_lowercase())
            })
            .count();
        if matches <= 1 {
            return candidate;
        }
    }
    target_id.to_owned()
}

pub fn effective_agent_state(session: &TerminalSessionSummary) -> &'static str {
    if session.status.eq_ignore_ascii_case("exited")
        || session.agent_state.eq_ignore_ascii_case("exited")
    {
        return "exited";
    }
    match session.agent_state.trim().to_ascii_lowercase().as_str() {
        "blocked" => "blocked",
        "working" => "working",
        "done" => "done",
        "idle" => "idle",
        _ => {
            if session.unread_since.is_some() {
                "done"
            } else {
                "idle"
            }
        }
    }
}

pub fn format_status(session: &TerminalSessionSummary) -> String {
    match effective_agent_state(session) {
        "blocked" => "待确认!".to_owned(),
        "working" => "运行中".to_owned(),
        "done" => "已完成*".to_owned(),
        "idle" => "空闲".to_owned(),
        "exited" => match session.exit_code {
            Some(code) => format!("已退出({code})"),
            None => "已退出".to_owned(),
        },
        other => other.to_owned(),
    }
}

pub fn format_egress(session: &TerminalSessionSummary) -> String {
    if !session.proxy_enabled {
        return "直连".to_owned();
    }
    let tier = if session
        .proxy_tier
        .as_deref()
        .is_some_and(|t| t.eq_ignore_ascii_case("dedicated"))
    {
        "独享"
    } else {
        "共享"
    };
    match session
        .proxy_region
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(region) => format!("{} {tier}", region.to_ascii_uppercase()),
        None => format!("固定出口 {tier}"),
    }
}

pub fn shorten_home_dir(path: &str, home: Option<&std::path::Path>) -> String {
    let Some(home_str) = home
        .and_then(|p| p.to_str())
        .map(|s| s.trim_end_matches('/'))
    else {
        return path.to_owned();
    };
    if home_str.is_empty() {
        return path.to_owned();
    }
    if path == home_str {
        "~".to_owned()
    } else if let Some(rest) = path.strip_prefix(home_str) {
        if rest.starts_with('/') {
            format!("~{rest}")
        } else {
            path.to_owned()
        }
    } else {
        path.to_owned()
    }
}

pub fn format_relative_age(rfc3339: &str, now: DateTime<Utc>) -> String {
    let Ok(parsed) = DateTime::parse_from_rfc3339(rfc3339) else {
        return "-".to_owned();
    };
    let delta = now.signed_duration_since(parsed.with_timezone(&Utc));
    let secs = delta.num_seconds().max(0);
    if secs < 5 {
        "刚刚".to_owned()
    } else if secs < 60 {
        format!("{secs}s前")
    } else if secs < 3600 {
        format!("{}m前", secs / 60)
    } else if secs < 86_400 {
        format!("{}h前", secs / 3600)
    } else {
        format!("{}d前", secs / 86_400)
    }
}

fn char_display_width(ch: char) -> usize {
    let cp = ch as u32;
    if ch.is_control() {
        return 0;
    }
    // East Asian Wide / CJK Unified Ideographs / Fullwidth Forms.
    if matches!(
        cp,
        0x1100..=0x115F
            | 0x2E80..=0x303E
            | 0x3040..=0xA4CF
            | 0xAC00..=0xD7A3
            | 0xF900..=0xFAFF
            | 0xFE10..=0xFE19
            | 0xFE30..=0xFE6F
            | 0xFF00..=0xFF60
            | 0xFFE0..=0xFFE6
            | 0x20000..=0x3FFFD
    ) {
        2
    } else {
        1
    }
}

fn display_width(s: &str) -> usize {
    s.chars().map(char_display_width).sum()
}

fn pad_display_right(s: &str, target_width: usize) -> String {
    let w = display_width(s);
    if w >= target_width {
        s.to_owned()
    } else {
        format!("{s}{}", " ".repeat(target_width - w))
    }
}

pub fn format_sessions_table(
    sessions: &[TerminalSessionSummary],
    home: Option<&std::path::Path>,
    now: DateTime<Utc>,
) -> String {
    format_sessions_table_with_options(sessions, home, now, false)
}

pub fn format_sessions_table_with_options(
    sessions: &[TerminalSessionSummary],
    home: Option<&std::path::Path>,
    now: DateTime<Utc>,
    wide: bool,
) -> String {
    let headers: &[&str] = if wide {
        &[
            "ID",
            "TOOL",
            "STATUS",
            "EGRESS",
            "DIR",
            "LAST OUTPUT",
            "LAST LINE",
        ]
    } else {
        &["ID", "TOOL", "STATUS", "EGRESS", "DIR", "LAST OUTPUT"]
    };
    let col_count = headers.len();
    let mut rows: Vec<Vec<String>> = Vec::with_capacity(sessions.len());
    for session in sessions {
        let mut row = vec![
            unique_short_id(sessions, &session.id),
            tool_label(session.tool_kind).to_owned(),
            format_status(session),
            format_egress(session),
            shorten_home_dir(&session.cwd, home),
            format_relative_age(&session.last_output_at, now),
        ];
        if wide {
            let preview = session
                .last_line
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("-")
                .to_owned();
            row.push(preview);
        }
        rows.push(row);
    }

    let mut widths = vec![0usize; col_count];
    for (i, h) in headers.iter().enumerate() {
        widths[i] = display_width(h);
    }
    for row in &rows {
        for (i, cell) in row.iter().enumerate() {
            widths[i] = widths[i].max(display_width(cell));
        }
    }

    let mut out = String::new();
    for (i, h) in headers.iter().enumerate() {
        if i > 0 {
            out.push_str("  ");
        }
        if i + 1 < col_count {
            out.push_str(&pad_display_right(h, widths[i]));
        } else {
            out.push_str(h);
        }
    }
    for row in &rows {
        out.push('\n');
        for (i, cell) in row.iter().enumerate() {
            if i > 0 {
                out.push_str("  ");
            }
            if i + 1 < col_count {
                out.push_str(&pad_display_right(cell, widths[i]));
            } else {
                out.push_str(cell);
            }
        }
    }
    out
}

pub fn tail_lines(text: &str, max_lines: Option<usize>) -> String {
    let Some(limit) = max_lines else {
        return text.to_owned();
    };
    if limit == 0 || text.is_empty() {
        return String::new();
    }
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.len().saturating_sub(limit);
    lines[start..].join("\n")
}

/// Resolve a session from `sessions` using either an explicit ID / unique prefix /
/// unique title or tool substring, or (when `target` is `None`) the single running
/// session / most recently active running session.
pub fn resolve_session_target<'a>(
    sessions: &'a [TerminalSessionSummary],
    target: Option<&str>,
) -> Result<&'a TerminalSessionSummary> {
    let query = target.map(str::trim).filter(|s| !s.is_empty());
    let Some(q) = query else {
        let running: Vec<(usize, &TerminalSessionSummary)> = sessions
            .iter()
            .enumerate()
            .filter(|(_, s)| s.status.eq_ignore_ascii_case("running"))
            .collect();
        if running.is_empty() {
            bail!("{EMPTY_SESSIONS_HINT}");
        }
        if running.len() == 1 {
            return Ok(running[0].1);
        }
        let best = running
            .into_iter()
            .max_by(|(idx_a, a), (idx_b, b)| {
                let ts_a = parse_session_activity_ts(a);
                let ts_b = parse_session_activity_ts(b);
                ts_a.cmp(&ts_b).then_with(|| idx_a.cmp(idx_b))
            })
            .map(|(_, s)| s)
            .unwrap();
        return Ok(best);
    };

    // 1. Exact ID match.
    if let Some(exact) = sessions.iter().find(|s| s.id == q) {
        return Ok(exact);
    }

    let q_lower = q.to_ascii_lowercase();

    // 2. Unique ID prefix match (case-insensitive).
    let prefix_matches: Vec<&TerminalSessionSummary> = sessions
        .iter()
        .filter(|s| s.id.to_ascii_lowercase().starts_with(&q_lower))
        .collect();
    if prefix_matches.len() == 1 {
        return Ok(prefix_matches[0]);
    }
    if prefix_matches.len() > 1 {
        bail!(
            "会话前缀 `{q}` 匹配到多个会话，请提供更长 ID：\n{}",
            format_ambiguous_candidates(sessions, &prefix_matches)
        );
    }

    // 3. Unique title / tool substring match (case-insensitive).
    let sub_matches: Vec<&TerminalSessionSummary> = sessions
        .iter()
        .filter(|s| {
            s.title.to_ascii_lowercase().contains(&q_lower)
                || s.tool_kind.as_str().contains(&q_lower)
                || s.tool_kind
                    .display_name()
                    .to_ascii_lowercase()
                    .contains(&q_lower)
                || tool_label(s.tool_kind)
                    .to_ascii_lowercase()
                    .contains(&q_lower)
        })
        .collect();
    if sub_matches.len() == 1 {
        return Ok(sub_matches[0]);
    }
    if sub_matches.len() > 1 {
        bail!(
            "关键词 `{q}` 匹配到多个会话，请改用会话 ID 前缀：\n{}",
            format_ambiguous_candidates(sessions, &sub_matches)
        );
    }

    bail!("未找到匹配 `{q}` 的终端会话，可用 modelcat term ls 查看列表")
}

fn parse_session_activity_ts(s: &TerminalSessionSummary) -> i64 {
    DateTime::parse_from_rfc3339(&s.last_output_at)
        .or_else(|_| DateTime::parse_from_rfc3339(&s.created_at))
        .map(|dt| {
            dt.timestamp_nanos_opt()
                .unwrap_or(dt.timestamp() * 1_000_000_000)
        })
        .unwrap_or(i64::MIN)
}

fn format_ambiguous_candidates(
    all: &[TerminalSessionSummary],
    candidates: &[&TerminalSessionSummary],
) -> String {
    let home = crate::state::home_dir();
    candidates
        .iter()
        .map(|s| {
            format!(
                "  {}  {}  {}  {}",
                unique_short_id(all, &s.id),
                tool_label(s.tool_kind),
                format_status(s),
                shorten_home_dir(&s.cwd, home.as_deref())
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}
