pub(super) const LAST_LINE_MAX_CHARS: usize = 120;
pub(super) const ROLLING_TAIL_MAX_CHARS: usize = 512;
pub(super) const RECENT_TAIL_LINE_LIMIT: usize = 6;
pub(super) const BLOCKED_SETTLE_MS: i64 = 350;
pub(super) const WORKING_SETTLE_MS: i64 = 3500;
pub(super) const ACTIVE_WORKING_STALL_TIMEOUT_MS: i64 = 120_000;
pub(super) const WORKING_SPLIT_FRAME_COALESCE_MS: i64 = 100;
pub(super) const AI_OUTPUT_BURST_VISIBLE_BYTES: usize = 32;
pub(super) const POST_INPUT_ECHO_GUARD_MS: i64 = 50;

#[derive(Clone, Debug)]
pub(super) enum AnsiParseState {
    Ground,
    Esc,
    EscIntermediate,
    Csi { params: String },
    Osc { buf: String, esc_seen: bool, len: usize },
    StString { esc_seen: bool, len: usize },
}

impl Default for AnsiParseState {
    fn default() -> Self {
        Self::Ground
    }
}

pub(super) fn is_attention_osc_payload(osc: &str) -> bool {
    let trimmed = osc.trim_start();
    // OSC 9 (iTerm2 / Ghostty / ConEmu notification), excluding ConEmu progress reset `9;4;0`.
    if let Some(rest) = trimmed.strip_prefix("9;") {
        return !rest.starts_with("4;0") && !rest.trim().is_empty();
    }
    // OSC 777 (`777;notify;<title>;<body>` desktop terminal notification).
    if let Some(rest) = trimmed.strip_prefix("777;") {
        return !rest.trim().is_empty();
    }
    false
}

pub(super) fn is_box_border_char(ch: char) -> bool {
    matches!(
        ch,
        '─' | '━'
            | '═'
            | '╌'
            | '╍'
            | '┄'
            | '┅'
            | '┈'
            | '┉'
            | '╭'
            | '╮'
            | '╯'
            | '╰'
            | '┌'
            | '┐'
            | '└'
            | '┘'
            | '├'
            | '┤'
            | '┬'
            | '┴'
            | '┼'
            | '│'
            | '┃'
            | '║'
            | '▀'
            | '▄'
            | '█'
            | '▌'
            | '▐'
            | '░'
            | '▒'
            | '▓'
    )
}

/// Clean a single visible terminal line by stripping control chars, outer TUI box borders,
/// collapsing internal whitespace runs, and truncating safely on a UTF-8 char boundary.
pub fn sanitize_preview_line(raw: &str) -> Option<String> {
    let trimmed_outer = raw
        .trim_matches(|ch: char| ch.is_whitespace() || ch.is_control() || matches!(ch, '│' | '┃' | '║'));
    if trimmed_outer.is_empty() {
        return None;
    }
    if trimmed_outer
        .chars()
        .all(|ch| ch.is_whitespace() || ch.is_control() || is_box_border_char(ch))
    {
        return None;
    }

    let mut collapsed = String::with_capacity(trimmed_outer.len().min(256));
    let mut prev_space = false;
    for ch in trimmed_outer.chars() {
        if ch.is_control() {
            continue;
        }
        if ch.is_whitespace() {
            if !prev_space && !collapsed.is_empty() {
                collapsed.push(' ');
                prev_space = true;
            }
        } else {
            collapsed.push(ch);
            prev_space = false;
        }
    }
    let clean = collapsed.trim();
    if clean.is_empty() {
        return None;
    }
    let char_count = clean.chars().count();
    if char_count <= LAST_LINE_MAX_CHARS {
        Some(clean.to_owned())
    } else {
        let mut truncated: String = clean.chars().take(LAST_LINE_MAX_CHARS - 1).collect();
        truncated.push('…');
        Some(truncated)
    }
}

/// Case-insensitive semantic matcher for interactive approval / input prompts.
pub fn is_blocked_prompt(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_lowercase();
    // Note: `"esc to cancel"` is intentionally excluded here because `agy` / `claude` / `codex`
    // display it as the active-working interrupt hint while generating or running tools; real
    // interactive confirmation dialogs carry explicit approval cues (`[y/n]`, `enter to confirm`,
    // `allow `, `approve`, `请确认`, etc.).
    const PATTERNS: &[&str] = &[
        "[y/n]",
        "(y/n)",
        "(yes/no)",
        "[yes/no]",
        "allow ",
        "do you want to",
        "would you like to",
        "proceed?",
        "continue?",
        "press enter",
        "enter to confirm",
        "yes, allow",
        "password:",
        "passphrase",
    ];
    if PATTERNS.iter().any(|pat| lower.contains(pat)) {
        return true;
    }
    // Match "approve" (e.g. "Please approve", "Approve?") without matching past-tense "approved".
    for (idx, _) in lower.match_indices("approve") {
        let rest = &lower[idx + "approve".len()..];
        if !rest.starts_with('d') {
            return true;
        }
    }
    // Match "确认" (e.g. "是否确认", "请确认") without matching past-tense "已确认".
    for (idx, _) in lower.match_indices("确认") {
        let before = &lower[..idx];
        if !before.ends_with('已') {
            return true;
        }
    }
    false
}

fn is_braille_or_wheel_spinner(ch: char) -> bool {
    matches!(
        ch,
        '⠋' | '⠙'
            | '⠹'
            | '⠸'
            | '⠼'
            | '⠴'
            | '⠦'
            | '⠧'
            | '⠇'
            | '⠏'
            | '⣾'
            | '⣽'
            | '⣻'
            | '⢿'
            | '⡿'
            | '⣟'
            | '⣯'
            | '⣷'
            | '◐'
            | '◓'
            | '◑'
            | '◒'
    )
}

fn is_leading_status_decor(ch: char) -> bool {
    ch.is_whitespace()
        || is_braille_or_wheel_spinner(ch)
        || matches!(
            ch,
            '⋮' | '✶'
                | '✳'
                | '✢'
                | '✽'
                | '✻'
                | '●'
                | '○'
                | '◉'
                | '◎'
                | '•'
                | '·'
                | '▸'
                | '▹'
                | '▶'
                | '›'
                | '»'
                | '⏳'
                | '⚙'
                | '⚡'
                | '🔄'
                | '*'
                | '-'
        )
}

fn is_duration_token(tok: &str) -> bool {
    if tok.is_empty() || !tok.is_ascii() {
        return false;
    }
    if tok.contains(':') {
        let parts: Vec<&str> = tok.split(':').collect();
        return (parts.len() == 2 || parts.len() == 3)
            && parts
                .iter()
                .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
            && parts.last().is_some_and(|p| p.len() == 2);
    }
    let bytes = tok.as_bytes();
    let mut i = 0;
    let mut segments = 0usize;
    let mut has_seconds = false;
    let mut last_unit_rank = 0u8;
    while i < bytes.len() {
        let num_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == num_start {
            return false;
        }
        let mut has_dot = false;
        if i < bytes.len() && bytes[i] == b'.' {
            has_dot = true;
            i += 1;
            let frac_start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i == frac_start {
                return false;
            }
        }
        if i >= bytes.len() {
            return false;
        }
        let rank = match bytes[i] {
            b'h' if !has_dot => 1,
            b'm' if !has_dot => 2,
            b's' => {
                has_seconds = true;
                3
            }
            _ => return false,
        };
        if rank <= last_unit_rank {
            return false;
        }
        last_unit_rank = rank;
        segments += 1;
        i += 1;
    }
    has_seconds || segments >= 2
}

fn is_single_unit_duration(tok: &str) -> bool {
    if is_duration_token(tok) {
        return true;
    }
    // Also match bare minute/hour differential ticks like `2m` or `1h`.
    if tok.len() >= 2 && tok.is_ascii() {
        let (num, unit) = tok.split_at(tok.len() - 1);
        if matches!(unit, "m" | "h")
            && !num.is_empty()
            && num.len() <= 4
            && num.bytes().all(|b| b.is_ascii_digit())
        {
            return true;
        }
    }
    false
}

fn is_standalone_spinner_glyph(ch: char) -> bool {
    is_braille_or_wheel_spinner(ch) || matches!(ch, '✶' | '✳' | '✢' | '✽' | '✻')
}

/// Detect short TUI differential repaint fragments that only update a live elapsed timer
/// or spinner cell (e.g. `4s`, `04s`, `12s`, `1.2s`, `1m04s`, `2m`, `1h02m03s`, `00:12`,
/// `01:02:03`, `· 4s`, `⠋`), while rejecting real prose, bare numbers (`42`), prompts,
/// and full status lines (`Generating · 4s`).
pub fn is_differential_timer_tick_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 16 {
        return false;
    }
    // Single spinner glyph alone (e.g. `⠋`, `⠙`, `◐`, `✳`).
    let mut chars = trimmed.chars();
    if let (Some(first), None) = (chars.next(), chars.next()) {
        if is_standalone_spinner_glyph(first) {
            return true;
        }
    }
    let inner = trimmed
        .trim_matches(|c: char| c.is_whitespace() || matches!(c, '·' | '•' | '(' | ')' | '[' | ']'))
        .trim_start_matches(|c: char| {
            is_standalone_spinner_glyph(c) || c.is_whitespace() || matches!(c, '·' | '•')
        })
        .trim();
    if inner.is_empty() {
        return false;
    }
    let lower = inner.to_ascii_lowercase();
    if is_single_unit_duration(&lower) {
        return true;
    }
    // Support spaced multi-unit durations like `1m 04s` or `1h 02m 03s` (2–3 strictly decreasing units).
    let parts: Vec<&str> = lower.split_whitespace().collect();
    if parts.len() == 2 || parts.len() == 3 {
        let mut last_rank = 0u8;
        for part in &parts {
            if !is_single_unit_duration(part) || part.contains(':') {
                return false;
            }
            let rank = match part.as_bytes().last() {
                Some(b'h') => 1,
                Some(b'm') => 2,
                Some(b's') => 3,
                _ => return false,
            };
            if rank <= last_rank {
                return false;
            }
            last_rank = rank;
        }
        return true;
    }
    false
}

/// Detect short mid-line TUI differential cell patches (`col > 1` via CUP/HVP/CHA/HPA or
/// relative CUF/CUB/CUU) that only repaint changed numeric/clock/timer/spinner digits in-place
/// (e.g. `7s → 8s` emitting `"8"`, `0m07s → 0m08s` emitting `"8"` / `"08"` / `"m08"`,
/// `01:07 → 01:08` emitting `":08"`, `1.2s → 1.3s` emitting `".3"` / `"1.3"`, `45%`, `·`),
/// while rejecting real prose, approval prompts, and normal identifiers.
///
/// MUST ONLY be called when the line fragment originated at a mid-line cursor position, so
/// genuine column-1 / newline-delimited numeric output (`echo 42\r\n> `) is never suppressed.
pub fn is_midline_differential_timer_fragment(line: &str) -> bool {
    if is_differential_timer_tick_line(line) {
        return true;
    }
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 16 {
        return false;
    }
    let inner = trimmed
        .trim_matches(|c: char| {
            c.is_whitespace() || matches!(c, '·' | '•' | '(' | ')' | '[' | ']' | '|' | ',' | '/')
        })
        .trim_start_matches(|c: char| {
            is_standalone_spinner_glyph(c) || c.is_whitespace() || matches!(c, '·' | '•')
        })
        .trim();
    if inner.is_empty() {
        return true;
    }
    if !inner.is_ascii() {
        return false;
    }
    let lower = inner.to_ascii_lowercase();
    if lower.contains(char::is_whitespace) {
        let parts: Vec<&str> = lower.split_whitespace().collect();
        if parts.len() == 2 || parts.len() == 3 {
            // Case A: Spaced partial multi-unit timer updates where trailing unit didn't change
            // (e.g. `1m 08`, `1h 02`, `1h 02m 08`).
            let leading = &parts[..parts.len() - 1];
            let last = parts[parts.len() - 1];
            let mut last_rank = 0u8;
            let mut leading_units_ok = true;
            for part in leading {
                if !is_single_unit_duration(part) || part.contains(':') {
                    leading_units_ok = false;
                    break;
                }
                let rank = match part.as_bytes().last() {
                    Some(b'h') => 1,
                    Some(b'm') => 2,
                    _ => {
                        leading_units_ok = false;
                        break;
                    }
                };
                if rank <= last_rank {
                    leading_units_ok = false;
                    break;
                }
                last_rank = rank;
            }
            if leading_units_ok
                && !last.is_empty()
                && last.len() <= 2
                && last.bytes().all(|b| b.is_ascii_digit())
            {
                return true;
            }

            // Case B: Separator-skipped differential rollovers where an unchanged 1-col
            // separator (`m`, `:`, `.`) becomes a space (e.g. `0m59s → 1m00s` as `1 00`,
            // `00:59 → 01:00` as `01 00`, `0.9s → 1.0s` as `1 0`, `0:59:59 → 1:00:00` as `1 00 00`).
            let leading_digits_ok = leading
                .iter()
                .all(|p| !p.is_empty() && p.len() <= 2 && p.bytes().all(|b| b.is_ascii_digit()));
            let last_digits = last.strip_suffix('s').unwrap_or(last);
            if leading_digits_ok
                && !last_digits.is_empty()
                && last_digits.len() <= 2
                && last_digits.bytes().all(|b| b.is_ascii_digit())
            {
                return true;
            }
        }
        return false;
    }
    if lower.len() > 12 {
        return false;
    }
    // 1) Bare 1–4 digit counter/timer cell patch (`8`, `08`, `18`, `123`).
    if lower.len() <= 4 && lower.bytes().all(|b| b.is_ascii_digit()) {
        return true;
    }
    // 2) Short percentage cell patch (`8%`, `45%`, `100%`, `12.3%`).
    if let Some(num) = lower.strip_suffix('%') {
        if !num.is_empty() && num.len() <= 5 {
            let mut dots = 0usize;
            let mut has_digit = false;
            let mut ok = true;
            for b in num.bytes() {
                if b.is_ascii_digit() {
                    has_digit = true;
                } else if b == b'.' && dots == 0 {
                    dots += 1;
                } else {
                    ok = false;
                    break;
                }
            }
            if ok && has_digit && !num.ends_with('.') {
                return true;
            }
        }
        return false;
    }
    // 3) Partial clock/decimal/unit-split timer fragment (`:08`, `.3`, `.3s`, `1.2`, `m08`,
    //    `m08s`, `h02`, `1m08`, `0:08`, `1h02m08`), rejecting semver (`0.2.2`), adjacent letters
    //    (`2ms`, `sh`), and non-increasing units (`s1m`, `m1m`).
    let bytes = lower.as_bytes();
    let mut has_digit = false;
    let mut has_timer_marker = false;
    let mut dot_count = 0usize;
    let mut colon_count = 0usize;
    let mut last_unit_rank = 0u8;
    let mut prev_was_alpha = false;
    let mut prev_was_sep = false;
    for &b in bytes {
        match b {
            b'0'..=b'9' => {
                has_digit = true;
                prev_was_alpha = false;
                prev_was_sep = false;
            }
            b':' => {
                if prev_was_sep || colon_count >= 2 || dot_count > 0 || last_unit_rank > 0 {
                    return false;
                }
                colon_count += 1;
                has_timer_marker = true;
                prev_was_alpha = false;
                prev_was_sep = true;
            }
            b'.' => {
                if prev_was_sep || dot_count >= 1 || colon_count > 0 {
                    return false;
                }
                dot_count += 1;
                has_timer_marker = true;
                prev_was_alpha = false;
                prev_was_sep = true;
            }
            b'h' | b'm' | b's' => {
                if prev_was_alpha || colon_count > 0 {
                    return false;
                }
                let rank = match b {
                    b'h' => 1,
                    b'm' => 2,
                    b's' => 3,
                    _ => unreachable!(),
                };
                if rank <= last_unit_rank {
                    return false;
                }
                if dot_count > 0 && b != b's' {
                    return false;
                }
                last_unit_rank = rank;
                has_timer_marker = true;
                prev_was_alpha = true;
                prev_was_sep = false;
            }
            _ => return false,
        }
    }
    has_digit && has_timer_marker && !bytes.ends_with(b":") && !bytes.ends_with(b".")
}

fn has_elapsed_timer(lower: &str) -> bool {
    lower
        .split(|c: char| {
            c.is_whitespace() || matches!(c, '(' | ')' | '[' | ']' | '·' | '•' | '|' | ',' | ';')
        })
        .any(is_duration_token)
}

fn has_active_cancel_hint(lower: &str) -> bool {
    const HINTS: &[&str] = &[
        "esc to cancel",
        "esc to interrupt",
        "ctrl+c to interrupt",
        "ctrl-c to interrupt",
        "ctrl+c to cancel",
        "ctrl-c to cancel",
    ];
    let char_len = lower.chars().count();
    for pat in HINTS {
        for (idx, _) in lower.match_indices(pat) {
            let before_ok = lower[..idx]
                .chars()
                .next_back()
                .is_none_or(|c| !c.is_alphanumeric());
            if !before_ok {
                continue;
            }
            let after = lower[idx + pat.len()..].trim_start();
            let after_ok = after.is_empty()
                || after.starts_with(|c: char| {
                    matches!(c, ')' | ']' | '·' | '•' | '|' | '/' | ',' | '—' | '–' | '-')
                })
                || (after == "." && char_len <= 36);
            if after_ok {
                return true;
            }
        }
    }
    false
}

fn starts_with_word(s: &str, prefix: &str) -> bool {
    s.strip_prefix(prefix)
        .is_some_and(|rest| rest.chars().next().is_none_or(|c| !c.is_alphanumeric()))
}

fn contains_word(haystack: &str, word: &str) -> bool {
    for (idx, _) in haystack.match_indices(word) {
        let before_ok = haystack[..idx]
            .chars()
            .next_back()
            .is_none_or(|c| !c.is_alphanumeric());
        let after_ok = haystack[idx + word.len()..]
            .chars()
            .next()
            .is_none_or(|c| !c.is_alphanumeric());
        if before_ok && after_ok {
            return true;
        }
    }
    false
}

/// Case-insensitive matcher for active agent/subagent progress lines in `agy` / `claude` / `codex`
/// TUIs (e.g. `Generating · 8m27s`, `Running command...`, `esc to cancel`, `1 subagent running`,
/// Braille spinners) while avoiding false positives on normal completed prose such as
/// `"Thought for 31.6s"` or `"I finished generating the report."`.
pub fn is_active_working_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }
    let char_len = trimmed.chars().count();
    if char_len > LAST_LINE_MAX_CHARS || is_blocked_prompt(trimmed) {
        return false;
    }
    // Active Braille / quarter-circle spinner prefix on a short status line.
    if trimmed
        .chars()
        .next()
        .is_some_and(is_braille_or_wheel_spinner)
    {
        let after = trimmed.trim_start_matches(|c: char| {
            is_braille_or_wheel_spinner(c) || c.is_whitespace()
        });
        if !after.is_empty() {
            return true;
        }
    }

    let lower = trimmed.to_lowercase();
    if has_active_cancel_hint(&lower) {
        return true;
    }
    if char_len > 100 {
        return false;
    }

    let body = lower.trim_start_matches(is_leading_status_decor);
    if body.is_empty() {
        return false;
    }

    // Active subagent status lines (e.g. `1 subagent running`, `2 subagents running · 3m12s`,
    // `Subagent working...`, `Waiting for subagent`), excluding completed summaries.
    if body.contains("subagent") {
        const SUBAGENT_DONE_WORDS: &[&str] = &[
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
        ];
        if !SUBAGENT_DONE_WORDS.iter().any(|w| contains_word(body, w))
            && (body.contains("subagent running")
                || body.contains("subagents running")
                || body.contains("subagent active")
                || body.contains("subagents active")
                || body.contains("subagent working")
                || body.contains("subagents working")
                || body.starts_with("waiting for ")
                || body.contains("...")
                || body.contains('…')
                || has_elapsed_timer(body))
        {
            return true;
        }
    }

    // Active progress headers (must start with a present-participle progress verb AND carry a
    // live-progress cue such as `...`, `…`, `·`, `•`, or an elapsed timer, while rejecting
    // completed summary words like `passed` / `done` / `failed`).
    const ACTIVE_VERBS: &[&str] = &[
        "generating",
        "running command",
        "running tool",
        "running",
        "thinking",
        "reasoning",
        "working",
        "streaming",
        "compacting",
        "waiting for",
        "executing",
        "analyzing",
        "searching",
        "reading",
        "editing",
    ];
    const ACTIVE_DONE_WORDS: &[&str] = &[
        "passed",
        "done",
        "completed",
        "finished",
        "failed",
        "ok",
        "succeeded",
    ];
    let has_progress_cue = body.contains("...")
        || body.contains('…')
        || body.contains('·')
        || body.contains('•')
        || has_elapsed_timer(body);
    has_progress_cue
        && !ACTIVE_DONE_WORDS.iter().any(|w| contains_word(body, w))
        && ACTIVE_VERBS.iter().any(|verb| starts_with_word(body, verb))
}

/// Detect TUI footer / input-chrome lines that frequently render below an active working
/// spinner or `esc to cancel` hint (e.g. `Gemini 4 Neon · medium   ~/proj`, `>`, `? for shortcuts`)
/// without matching substantive completed prose.
pub(super) fn is_tui_footer_or_chrome_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return true;
    }
    if matches!(trimmed, ">" | "❯" | "›" | "»" | "$" | "%") {
        return true;
    }
    let lower = trimmed.to_lowercase();
    if let Some(after_prompt) = lower
        .strip_prefix("> ")
        .or_else(|| lower.strip_prefix("❯ "))
        .or_else(|| lower.strip_prefix("› "))
    {
        let ap = after_prompt.trim();
        if ap.is_empty()
            || ap.starts_with("type ")
            || ap.starts_with("ask ")
            || ap.starts_with("send ")
            || ap.starts_with("enter ")
            || ap.starts_with("try ")
            || ap.starts_with("describe ")
            || ap.starts_with("message")
        {
            return true;
        }
    }
    const SHORTCUT_HINTS: &[&str] = &[
        "? for shortcuts",
        "shift+tab",
        "ctrl+",
        "ctrl-",
        "alt+",
        "cmd+",
        "tab to ",
        "enter to send",
        "enter to submit",
    ];
    if SHORTCUT_HINTS.iter().any(|pat| lower.contains(pat)) {
        return true;
    }
    if trimmed.ends_with('.') || trimmed.ends_with('!') || trimmed.ends_with('?') {
        return false;
    }
    if trimmed.starts_with("~/") || (trimmed.starts_with('/') && !trimmed.contains("  ")) {
        return true;
    }
    const COMPLETION_STARTERS: &[&str] = &[
        "done",
        "finished",
        "completed",
        "fixed",
        "all ",
        "passed",
        "failed",
        "error",
        "thought for",
        "worked for",
    ];
    if (trimmed.contains(" · ") || trimmed.contains(" | "))
        && !COMPLETION_STARTERS
            .iter()
            .any(|prefix| lower.starts_with(prefix))
    {
        return true;
    }
    const STATUS_BAR_MARKERS: &[&str] = &[
        "% context",
        "% left",
        "tokens",
        "bypass permissions",
        "auto-accept",
        "plan mode",
        "yolo",
    ];
    STATUS_BAR_MARKERS.iter().any(|pat| lower.contains(pat))
}

/// Scan the bottom of a visible line window (`<= RECENT_TAIL_LINE_LIMIT` lines) to determine
/// whether an active working indicator is currently live (possibly sitting 1–4 lines above
/// TUI footer chrome), stopping as soon as substantive non-working output supersedes it.
pub(super) fn tail_has_active_working_indicator(lines: &[String]) -> bool {
    for line in lines.iter().rev().take(RECENT_TAIL_LINE_LIMIT) {
        if is_active_working_line(line) {
            return true;
        }
        if !is_tui_footer_or_chrome_line(line) {
            return false;
        }
    }
    false
}

/// Detect automated terminal emulator protocol replies (`xterm.js` FocusIn/FocusOut,
/// Cursor Position Report, Device Attributes, SGR mouse tracking, OSC color replies)
/// so non-user protocol traffic never clears `blocked` or auto-acknowledges `done`.
pub(super) fn is_terminal_protocol_report(data: &[u8]) -> bool {
    if data.is_empty() || data[0] != 0x1b {
        return false;
    }
    if data == b"\x1b[I" || data == b"\x1b[O" || data == b"\x1b[0n" {
        return true;
    }
    if let Some(csi) = data.strip_prefix(b"\x1b[") {
        let Some((&final_byte, body)) = csi.split_last() else {
            return false;
        };
        // SGR mouse report: `\x1b[<btn;x;yM` or `m`
        if matches!(final_byte, b'M' | b'm') && body.first() == Some(&b'<') {
            return body[1..]
                .iter()
                .all(|b| b.is_ascii_digit() || *b == b';');
        }
        // Cursor Position Report (`\x1b[row;colR`), DA (`\x1b[?...c` / `\x1b[>...c`), DECRPM (`\x1b[?...$y`)
        if matches!(final_byte, b'R' | b'c') && !body.is_empty() {
            return body
                .iter()
                .all(|b| b.is_ascii_digit() || matches!(*b, b';' | b'?' | b'>'));
        }
        if final_byte == b'y' && body.ends_with(b"$") {
            return body[..body.len() - 1]
                .iter()
                .all(|b| b.is_ascii_digit() || matches!(*b, b';' | b'?'));
        }
    }
    if let Some(osc) = data.strip_prefix(b"\x1b]") {
        let terminated = osc.ends_with(b"\x07") || osc.ends_with(b"\x1b\\");
        if terminated
            && (osc.starts_with(b"4;")
                || osc.starts_with(b"10;")
                || osc.starts_with(b"11;")
                || osc.starts_with(b"12;"))
        {
            return true;
        }
    }
    false
}
