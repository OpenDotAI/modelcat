//! Per-tool (`TerminalToolKind`) background-agent / background-task indicator detection.
//!
//! Each supported AI CLI renders its own live background-agent footer and status rows:
//! - **Agy** (`TerminalToolKind::Agy`): `N subagent(s) · /agents` (including narrow-pane
//!   truncated footers), wide `● Agent(...) ... · 5m0s` rows, `N subagent(s) running|active|working`,
//!   `Waiting for [N] subagent(s)`, `Subagent working...`.
//! - **Claude Code** (`TerminalToolKind::Claude`): `N background agent(s)` / `N local agent(s)` /
//!   `N running agent(s)` / `N background task(s)` / `N background shell(s)` / `N subagent(s)`
//!   footers, `Running N agent(s)…`, `N [background] agent(s)/task(s)/subagent(s) running|active|working`,
//!   `Waiting for [N] agent(s)`.
//! - **Codex CLI** (`TerminalToolKind::Codex`): `N background terminal(s)` / `N background agent(s)` /
//!   `N background task(s)` / `N agent(s) running|active|working` footers & status lines,
//!   `N background terminal(s) running`, `N subagent(s) running|active|working`,
//!   `Waiting for [N] agent(s)/subagent(s)`.
//! - **Shell** (`TerminalToolKind::Shell`): strictly returns `false` so arbitrary shell stdout
//!   (e.g. `echo "1 background agent"`) can never trigger AI background-task working state.

use super::state_detect::{
    contains_word, has_elapsed_timer, is_blocked_prompt, is_leading_status_decor,
    is_single_unit_duration, is_tui_footer_or_chrome_line, RECENT_TAIL_LINE_LIMIT,
};
use super::types::TerminalToolKind;

/// Safety cap (30 minutes) for sessions displaying an explicit live background-agent /
/// background-task indicator without new PTY bytes, preventing orphaned or hung processes
/// from remaining `working` forever while letting quiet multi-minute subagents exceed the
/// ordinary 2-minute spinner cap.
pub(super) const ACTIVE_BACKGROUND_TASK_STALL_TIMEOUT_MS: i64 = 1_800_000;

const DONE_WORDS: &[&str] = &[
    "finished",
    "completed",
    "done",
    "stopped",
    "failed",
    "exited",
    "cancelled",
    "canceled",
    "took",
    "ran",
    "spawned",
];

const ACTIVE_STATUS_VERBS: &[&str] = &["running", "active", "working"];

const SUBAGENT_NOUNS: &[&str] = &["subagent", "subagents"];

const CLAUDE_COMPOUND_FOOTER_NOUNS: &[&str] = &[
    "background agent",
    "background agents",
    "local agent",
    "local agents",
    "running agent",
    "running agents",
    "background task",
    "background tasks",
    "background shell",
    "background shells",
];

const CLAUDE_ALL_COUNT_NOUNS: &[&str] = &[
    "background agent",
    "background agents",
    "local agent",
    "local agents",
    "running agent",
    "running agents",
    "background task",
    "background tasks",
    "background shell",
    "background shells",
    "subagent",
    "subagents",
    "agent",
    "agents",
];

const CLAUDE_RUNNING_PREFIX_NOUNS: &[&str] = &[
    "agent",
    "agents",
    "background agent",
    "background agents",
    "background task",
    "background tasks",
    "background shell",
    "background shells",
    "local agent",
    "local agents",
    "subagent",
    "subagents",
];

const CLAUDE_WAITING_NOUNS: &[&str] = &[
    "agent",
    "agents",
    "subagent",
    "subagents",
    "background agent",
    "background agents",
    "background task",
    "background tasks",
];

const CODEX_COMPOUND_FOOTER_NOUNS: &[&str] = &[
    "background terminal",
    "background terminals",
    "background agent",
    "background agents",
    "background task",
    "background tasks",
];

const CODEX_ALL_COUNT_NOUNS: &[&str] = &[
    "background terminal",
    "background terminals",
    "background agent",
    "background agents",
    "background task",
    "background tasks",
    "subagent",
    "subagents",
    "agent",
    "agents",
];

const CODEX_WAITING_NOUNS: &[&str] = &[
    "agent",
    "agents",
    "subagent",
    "subagents",
    "background terminal",
    "background terminals",
];

const BARE_NOUN_STATUS_ALLOWED: &[&str] = &[
    "subagent",
    "subagents",
    "background agent",
    "background agents",
    "background task",
    "background tasks",
    "background shell",
    "background shells",
    "background terminal",
    "background terminals",
];

fn has_done_word(lower: &str) -> bool {
    DONE_WORDS.iter().any(|w| contains_word(lower, w))
}

fn is_prose_sentence(lower: &str) -> bool {
    let trimmed = lower.trim();
    (trimmed.ends_with('.') && !trimmed.ends_with("..."))
        || trimmed.ends_with('!')
        || trimmed.ends_with('?')
}

fn strip_trailing_ellipsis(s: &str) -> &str {
    s.trim_end_matches('…').trim_end_matches("...")
}

fn collect_tui_tokens(lower: &str) -> Vec<&str> {
    lower
        .split(|c: char| {
            c.is_whitespace() || matches!(c, '·' | '•' | '|' | '(' | ')' | '[' | ']' | ',')
        })
        .map(strip_trailing_ellipsis)
        .filter(|t| !t.is_empty())
        .collect()
}

fn matches_noun_at(tokens: &[&str], start: usize, noun: &str) -> Option<usize> {
    let mut idx = start;
    let mut matched_any = false;
    for word in noun.split_whitespace() {
        if tokens.get(idx).copied() != Some(word) {
            return None;
        }
        idx += 1;
        matched_any = true;
    }
    if matched_any {
        Some(idx)
    } else {
        None
    }
}

fn has_count_matching_for(lower: &str, nouns: &[&str], predicate: impl Fn(u32) -> bool) -> bool {
    let tokens = collect_tui_tokens(lower);
    for (i, tok) in tokens.iter().enumerate() {
        if tok.parse::<u32>().is_ok_and(&predicate)
            && nouns
                .iter()
                .any(|noun| matches_noun_at(&tokens, i + 1, noun).is_some())
        {
            return true;
        }
    }
    false
}

fn has_zero_count_for(lower: &str, nouns: &[&str]) -> bool {
    has_count_matching_for(lower, nouns, |n| n == 0)
}

fn has_positive_count_for(lower: &str, nouns: &[&str]) -> bool {
    has_count_matching_for(lower, nouns, |n| n >= 1)
}

fn has_agy_agents_cmd(lower: &str) -> bool {
    lower.contains("/agents")
        || lower.contains("/ag…")
        || lower.contains("/age…")
        || lower.contains("/agen…")
        || lower.contains("/agent…")
        || lower.contains("/ag...")
        || lower.contains("/age...")
        || lower.contains("/agen...")
        || lower.contains("/agent...")
}

fn is_agents_cmd_fragment(seg: &str) -> bool {
    let trimmed = seg
        .trim()
        .trim_end_matches('…')
        .trim_end_matches("...")
        .trim_end_matches('.');
    !trimmed.is_empty() && "/agents".starts_with(trimmed)
}

fn has_explicit_footer_hint(lower: &str) -> bool {
    lower.contains("? for shortcuts")
        || has_agy_agents_cmd(lower)
        || lower.contains("↓ to manage")
        || lower.contains("↓ to view")
        || lower.contains("ctrl+b")
        || lower.contains("ctrl-b")
        || lower.contains("ctrl+t")
        || lower.contains("ctrl-t")
}

fn has_footer_chrome_context(lower: &str) -> bool {
    has_explicit_footer_hint(lower)
        || lower.contains('·')
        || lower.contains('•')
        || lower.contains('|')
}

fn trim_segment_decor(seg: &str) -> &str {
    seg.trim()
        .trim_start_matches(|c: char| is_leading_status_decor(c) || matches!(c, '⏵' | '⏴'))
        .trim()
}

fn strip_known_chrome_affixes(mut seg: &str) -> &str {
    const LEADING_HINTS: &[&str] = &[
        "? for shortcuts",
        "ctrl+b to background",
        "ctrl-b to background",
        "ctrl+b",
        "ctrl-b",
        "ctrl+t",
        "ctrl-t",
        "↓ to manage",
        "↓ to view",
    ];
    const TRAILING_HINTS: &[&str] = &[
        "(↓ to manage)",
        "(↓ to view)",
        "(ctrl+b to background)",
        "(ctrl-b to background)",
        "(ctrl+b)",
        "(ctrl-b)",
        "(ctrl+t)",
        "(ctrl-t)",
        "(esc to cancel)",
        "↓ to manage",
        "↓ to view",
        "ctrl+b to background",
        "ctrl-b to background",
        "ctrl+b",
        "ctrl-b",
        "ctrl+t",
        "ctrl-t",
        "? for shortcuts",
        "/agents",
        "/agent…",
        "/agen…",
        "/age…",
        "/ag…",
        "/agent...",
        "/agen...",
        "/age...",
        "/ag...",
    ];
    loop {
        let before = seg;
        seg = trim_segment_decor(seg);
        for prefix in LEADING_HINTS {
            if let Some(rest) = seg.strip_prefix(prefix) {
                if rest.is_empty() || rest.starts_with(char::is_whitespace) {
                    seg = rest.trim();
                }
            }
        }
        for suffix in TRAILING_HINTS {
            if let Some(rest) = seg.strip_suffix(suffix) {
                if rest.is_empty() || rest.ends_with(char::is_whitespace) {
                    seg = rest.trim();
                }
            }
        }
        if seg == before {
            break;
        }
    }
    seg
}

fn is_exact_positive_count_noun_segment(seg: &str, nouns: &[&str]) -> bool {
    let clean = strip_trailing_ellipsis(strip_known_chrome_affixes(seg)).trim();
    let tokens: Vec<&str> = clean.split_whitespace().collect();
    if tokens.len() < 2 {
        return false;
    }
    if !tokens[0].parse::<u32>().is_ok_and(|count| count >= 1) {
        return false;
    }
    nouns
        .iter()
        .any(|noun| matches_noun_at(&tokens, 1, noun) == Some(tokens.len()))
}

fn is_exact_positive_count_noun_verb_segment(seg: &str, nouns: &[&str]) -> bool {
    let clean = strip_trailing_ellipsis(strip_known_chrome_affixes(seg)).trim();
    let tokens: Vec<&str> = clean.split_whitespace().collect();
    if tokens.len() < 3 {
        return false;
    }
    if !tokens[0].parse::<u32>().is_ok_and(|count| count >= 1) {
        return false;
    }
    nouns.iter().any(|noun| {
        matches_noun_at(&tokens, 1, noun).is_some_and(|after_noun| {
            after_noun + 1 == tokens.len()
                && ACTIVE_STATUS_VERBS.contains(&tokens[after_noun])
        })
    })
}

fn is_timer_only_segment(seg: &str) -> bool {
    let trimmed = strip_trailing_ellipsis(seg.trim()).trim();
    if trimmed.is_empty() {
        return true;
    }
    trimmed
        .split_whitespace()
        .all(|w| is_single_unit_duration(w))
}

fn is_agy_live_footer(trimmed: &str) -> bool {
    if !trimmed.contains("subagent") {
        return false;
    }
    if has_agy_agents_cmd(trimmed) {
        return has_positive_count_for(trimmed, SUBAGENT_NOUNS);
    }

    // Narrow-pane truncation fallback: `/agents` or `/ag…` clipped off the right edge of
    // the footer. Require footer chrome context and a clean trailing `<N>=1 subagent(s)` segment.
    if !has_footer_chrome_context(trimmed) {
        return false;
    }

    let segments: Vec<&str> = trimmed
        .split(|c: char| matches!(c, '·' | '•' | '|'))
        .map(str::trim)
        .filter(|seg| !seg.is_empty())
        .collect();
    let Some(&last_seg) = segments.last() else {
        return false;
    };

    let candidate = if segments.len() >= 2 && is_agents_cmd_fragment(last_seg) {
        segments[segments.len() - 2]
    } else {
        last_seg
    };

    is_exact_positive_count_noun_segment(candidate, SUBAGENT_NOUNS)
}

fn is_claude_live_footer(trimmed: &str) -> bool {
    let segments: Vec<&str> = trimmed
        .split(|c: char| matches!(c, '·' | '•' | '|'))
        .map(str::trim)
        .filter(|seg| !seg.is_empty())
        .collect();
    if segments.is_empty() {
        return false;
    }

    // Compound Claude footer nouns (`N background agent(s)`, `N local agent(s)`,
    // `N running agent(s)`, `N background task(s)`, `N background shell(s)`) match with
    // footer chrome context OR as a standalone short footer segment without sentence punct.
    if segments
        .iter()
        .any(|seg| is_exact_positive_count_noun_segment(seg, CLAUDE_COMPOUND_FOOTER_NOUNS))
    {
        return true;
    }

    // `N subagent(s)` in Claude requires explicit footer chrome context (rejecting bare `"1 subagent"`).
    if has_footer_chrome_context(trimmed)
        && segments
            .iter()
            .any(|seg| is_exact_positive_count_noun_segment(seg, SUBAGENT_NOUNS))
    {
        return true;
    }

    // `N [background|local] agent(s)/task(s)/shell(s)/subagent(s) running|active|working`
    // is a live footer only when paired with explicit footer chrome (e.g. `↓ to manage`,
    // `ctrl+b`, `? for shortcuts`) or non-timer chrome segments (not standalone status rows).
    for (idx, seg) in segments.iter().enumerate() {
        if is_exact_positive_count_noun_verb_segment(seg, CLAUDE_ALL_COUNT_NOUNS) {
            let has_non_timer_sibling = segments
                .iter()
                .enumerate()
                .any(|(j, other)| j != idx && !is_timer_only_segment(other));
            if has_explicit_footer_hint(trimmed) || has_non_timer_sibling {
                return true;
            }
        }
    }

    false
}

fn is_codex_live_footer(trimmed: &str) -> bool {
    let segments: Vec<&str> = trimmed
        .split(|c: char| matches!(c, '·' | '•' | '|'))
        .map(str::trim)
        .filter(|seg| !seg.is_empty())
        .collect();
    if segments.is_empty() {
        return false;
    }

    // Compound Codex footer nouns (`N background terminal(s)`, `N background agent(s)`,
    // `N background task(s)`) match with footer chrome context OR as a standalone short footer
    // segment without sentence punctuation.
    if segments
        .iter()
        .any(|seg| is_exact_positive_count_noun_segment(seg, CODEX_COMPOUND_FOOTER_NOUNS))
    {
        return true;
    }

    // `N agent(s) running|active|working` inside a Codex footer bar (paired with explicit
    // footer chrome hints or non-timer chrome segments; standalone or timer-only rows like
    // `"2 agents running"` / `"1 agent active · 3m10s"` stay status lines so Toast preview
    // keeps them visible).
    for (idx, seg) in segments.iter().enumerate() {
        if is_exact_positive_count_noun_verb_segment(seg, CODEX_ALL_COUNT_NOUNS) {
            let has_non_timer_sibling = segments
                .iter()
                .enumerate()
                .any(|(j, other)| j != idx && !is_timer_only_segment(other));
            if has_explicit_footer_hint(trimmed) || has_non_timer_sibling {
                return true;
            }
        }
    }

    false
}

/// Detect a tool-specific live background-agent / background-task footer row (already lowercased),
/// rejecting `0 <noun>`, completed/done/spawned words, `● ...` transcript rows, and prose.
///
/// Used both by background working-state tracking and by `is_preview_chrome_line_for_tool`
/// so footer bars yield to substantive output lines above them in Toast previews.
pub(super) fn is_live_background_footer_for_tool(tool: TerminalToolKind, lower: &str) -> bool {
    if tool == TerminalToolKind::Shell {
        return false;
    }
    let trimmed = lower.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('●')
        || trimmed.chars().count() > 240
        || has_done_word(trimmed)
        || is_prose_sentence(trimmed)
    {
        return false;
    }

    match tool {
        TerminalToolKind::Agy => is_agy_live_footer(trimmed),
        TerminalToolKind::Claude => is_claude_live_footer(trimmed),
        TerminalToolKind::Codex => is_codex_live_footer(trimmed),
        TerminalToolKind::Shell => false,
    }
}

/// Detect `agy` active subagent status rows (`● Agent(self: ...) ... · 5m0s`, even >120 chars wide),
/// excluding completed/finished/failed summaries.
fn is_agy_active_agent_row(body: &str) -> bool {
    if !body.starts_with("agent(") {
        return false;
    }
    if has_done_word(body) {
        return false;
    }
    has_elapsed_timer(body)
        || body.contains("...")
        || body.contains('…')
        || contains_word(body, "running")
        || contains_word(body, "working")
        || contains_word(body, "thinking")
        || contains_word(body, "generating")
}

/// Match `<N>=1 <noun> running|active|working` OR bare `<noun> running|active|working`
/// (for unambiguous nouns in `BARE_NOUN_STATUS_ALLOWED`, e.g. `Subagent working...`)
/// on any delimiter-separated segment.
fn has_active_noun_status_segment(body: &str, nouns: &[&str]) -> bool {
    for seg in body.split(|c: char| matches!(c, '·' | '•' | '|')) {
        if is_exact_positive_count_noun_verb_segment(seg, nouns) {
            return true;
        }
        let clean = strip_trailing_ellipsis(trim_segment_decor(seg)).trim();
        let tokens: Vec<&str> = clean.split_whitespace().collect();
        if tokens.len() >= 2 {
            let matched_bare = nouns.iter().any(|noun| {
                BARE_NOUN_STATUS_ALLOWED.contains(noun)
                    && matches_noun_at(&tokens, 0, noun).is_some_and(|after_noun| {
                        after_noun + 1 == tokens.len()
                            && ACTIVE_STATUS_VERBS.contains(&tokens[after_noun])
                    })
            });
            if matched_bare {
                return true;
            }
        }
    }
    false
}

/// Match `Waiting for [N>=1] <noun>[...]` (e.g. `Waiting for subagent`, `Waiting for 1 agent`,
/// `Waiting for agents…`), strictly rejecting `0` counts and trailing prose sentences.
fn is_waiting_for_status(body: &str, nouns: &[&str]) -> bool {
    let first_seg = body
        .split(|c: char| matches!(c, '·' | '•' | '|'))
        .next()
        .unwrap_or(body);
    let clean = strip_trailing_ellipsis(trim_segment_decor(first_seg)).trim();
    let Some(rest) = clean.strip_prefix("waiting for ") else {
        return false;
    };
    let tokens: Vec<&str> = rest.split_whitespace().collect();
    if tokens.is_empty() {
        return false;
    }
    if let Ok(count) = tokens[0].parse::<u32>() {
        if count == 0 {
            return false;
        }
        nouns
            .iter()
            .any(|noun| matches_noun_at(&tokens, 1, noun) == Some(tokens.len()))
    } else {
        nouns
            .iter()
            .any(|noun| matches_noun_at(&tokens, 0, noun) == Some(tokens.len()))
    }
}

/// Match Claude's `Running N agent(s)…` / `Running N background task(s)…` status rows.
fn is_running_count_status(body: &str, nouns: &[&str]) -> bool {
    let first_seg = body
        .split(|c: char| matches!(c, '·' | '•' | '|'))
        .next()
        .unwrap_or(body);
    let clean = strip_trailing_ellipsis(trim_segment_decor(first_seg)).trim();
    let Some(rest) = clean.strip_prefix("running ") else {
        return false;
    };
    let tokens: Vec<&str> = rest.split_whitespace().collect();
    if tokens.len() < 2 {
        return false;
    }
    if !tokens[0].parse::<u32>().is_ok_and(|count| count >= 1) {
        return false;
    }
    nouns
        .iter()
        .any(|noun| matches_noun_at(&tokens, 1, noun) == Some(tokens.len()))
}

pub(super) fn is_active_background_parts_for_tool(
    tool: TerminalToolKind,
    char_len: usize,
    trimmed: &str,
    lower: &str,
    body: &str,
) -> bool {
    if tool == TerminalToolKind::Shell {
        return false;
    }
    if is_live_background_footer_for_tool(tool, lower) {
        return true;
    }
    if body.is_empty() {
        return false;
    }

    // Wide `agy` active subagent status rows (`● Agent(...) ... · 5m0s`, up to 512 chars).
    if tool == TerminalToolKind::Agy && is_agy_active_agent_row(body) {
        return true;
    }

    // Strict guards for all non-footer status lines across every tool.
    if char_len > 240
        || trimmed.starts_with('●')
        || has_done_word(body)
        || is_prose_sentence(body)
    {
        return false;
    }

    match tool {
        TerminalToolKind::Agy => {
            body.contains("subagent")
                && !has_zero_count_for(body, SUBAGENT_NOUNS)
                && (has_active_noun_status_segment(body, SUBAGENT_NOUNS)
                    || is_waiting_for_status(body, SUBAGENT_NOUNS))
        }
        TerminalToolKind::Claude => {
            !has_zero_count_for(body, CLAUDE_ALL_COUNT_NOUNS)
                && (is_running_count_status(body, CLAUDE_RUNNING_PREFIX_NOUNS)
                    || has_active_noun_status_segment(body, CLAUDE_ALL_COUNT_NOUNS)
                    || is_waiting_for_status(body, CLAUDE_WAITING_NOUNS))
        }
        TerminalToolKind::Codex => {
            !has_zero_count_for(body, CODEX_ALL_COUNT_NOUNS)
                && (has_active_noun_status_segment(body, CODEX_ALL_COUNT_NOUNS)
                    || is_waiting_for_status(body, CODEX_WAITING_NOUNS))
        }
        TerminalToolKind::Shell => false,
    }
}

/// Case-insensitive, tool-aware matcher for explicit live background-agent / background-task
/// indicators on a screen row, excluding `0 <noun>`, completed/done/spawned summaries,
/// `● ...` transcript rows (except Agy's explicit `● Agent(...)` active row), blocked prompts,
/// and ordinary prose sentences.
pub(super) fn is_active_background_line_for_tool(tool: TerminalToolKind, line: &str) -> bool {
    if tool == TerminalToolKind::Shell {
        return false;
    }
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }
    let char_len = trimmed.chars().count();
    if char_len > 512 || is_blocked_prompt(trimmed) {
        return false;
    }
    let lower = trimmed.to_lowercase();
    let body = lower.trim_start_matches(is_leading_status_decor);
    is_active_background_parts_for_tool(tool, char_len, trimmed, &lower, body)
}

/// Scan the bottom of a visible line window (`<= RECENT_TAIL_LINE_LIMIT` lines) to determine
/// whether an explicit live background-agent / background-task indicator for `tool` is currently
/// visible (possibly sitting above TUI footer chrome), stopping as soon as substantive
/// non-background output supersedes it.
pub(super) fn tail_has_active_background_indicator(
    tool: TerminalToolKind,
    lines: &[String],
) -> bool {
    if tool == TerminalToolKind::Shell {
        return false;
    }
    for line in lines.iter().rev().take(RECENT_TAIL_LINE_LIMIT) {
        if is_active_background_line_for_tool(tool, line) {
            return true;
        }
        if !is_tui_footer_or_chrome_line(line) {
            return false;
        }
    }
    false
}
