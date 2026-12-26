use std::fmt::Write as _;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use alacritty_terminal::event::{Event, EventListener};
use alacritty_terminal::grid::Dimensions;
use alacritty_terminal::index::{Column, Line};
use alacritty_terminal::term::cell::{Cell, Flags};
use alacritty_terminal::term::{Config as TermConfig, Osc52, Term, TermMode};
use alacritty_terminal::vte::ansi::{Color, CursorShape, NamedColor, Processor, Rgb};

use super::ansi::{ChunkScanOutcome, PtyOutputTracker};
use super::artifacts::{
    extract_session_artifacts_from_term, SessionArtifactRecord, DEFAULT_ARTIFACT_MAX_ITEMS,
    DEFAULT_ARTIFACT_SCAN_LOGICAL_LINES,
};
use super::mode_state::TerminalModeState;
use super::state_detect::{clean_screen_line_untruncated, is_blocked_prompt};
use super::stream_align::{StreamBoundaryState, StreamBoundaryTracker};
use super::types::TerminalToolKind;

/// Number of scrollback history rows retained on the server-side VT engine.
pub const SERVER_VT_SCROLLBACK_LINES: usize = 4000;

/// Maximum physical rows above the bottommost non-empty row scanned for bottom-tail
/// working indicators (prevents stale text 15+ blank lines up from pinning `working`).
const BOTTOM_TAIL_MAX_PHYSICAL_SPAN: usize = 10;

/// Stop scanning upward for bottom-tail working indicators once this many consecutive
/// blank physical rows separate the footer area from older content above.
const BOTTOM_TAIL_MAX_BLANK_GAP: usize = 4;

const STYLE_FLAGS_MASK: Flags = Flags::from_bits_truncate(
    Flags::BOLD.bits()
        | Flags::DIM.bits()
        | Flags::ITALIC.bits()
        | Flags::INVERSE.bits()
        | Flags::HIDDEN.bits()
        | Flags::STRIKEOUT.bits()
        | Flags::ALL_UNDERLINES.bits(),
);

struct VtDimensions {
    cols: usize,
    rows: usize,
}

impl Dimensions for VtDimensions {
    fn total_lines(&self) -> usize {
        self.rows
    }

    fn screen_lines(&self) -> usize {
        self.rows
    }

    fn columns(&self) -> usize {
        self.cols
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct CellStyle {
    fg: Color,
    bg: Color,
    underline_color: Option<Color>,
    flags: Flags,
}

impl Default for CellStyle {
    fn default() -> Self {
        Self {
            fg: Color::Named(NamedColor::Foreground),
            bg: Color::Named(NamedColor::Background),
            underline_color: None,
            flags: Flags::empty(),
        }
    }
}

impl CellStyle {
    fn from_cell(cell: &Cell) -> Self {
        Self {
            fg: cell.fg,
            bg: cell.bg,
            underline_color: cell.underline_color(),
            flags: cell.flags & STYLE_FLAGS_MASK,
        }
    }

    fn is_default(&self) -> bool {
        *self == Self::default()
    }

    fn has_visible_blank_style(&self) -> bool {
        self.bg != Color::Named(NamedColor::Background)
            || self.flags.intersects(
                Flags::INVERSE | Flags::STRIKEOUT | Flags::ALL_UNDERLINES,
            )
    }
}

/// Snapshot of rendered visible screen rows used for semantic agent-state detection.
#[derive(Clone, Debug, Default)]
pub(super) struct RenderedScreenState {
    /// Non-empty logical lines currently on the visible viewport (with `WRAPLINE`
    /// soft-wrapped rows joined, outer box borders stripped, UNTRUNCATED so wide
    /// >120-char `● Agent(...) ... · 5m11s` lines remain intact).
    pub(super) visible_lines: Vec<String>,
    /// Bottom tail window of non-empty logical lines within the active bottom region.
    pub(super) bottom_tail_lines: Vec<String>,
    /// True while `vte::ansi::Processor` is buffering an unclosed `?2026h` sync frame.
    pub(super) sync_pending: bool,
}

pub(super) struct VtFeedOutcome {
    pub(super) scan: ChunkScanOutcome,
    pub(super) screen: RenderedScreenState,
    pub(super) did_extract_screen: bool,
    pub(super) kitty_keyboard_active: bool,
}

const OSC_RAW_TITLE_MAX_CHARS: usize = 120;
const OSC_MEANINGFUL_TITLE_MAX_CHARS: usize = 64;

/// Lightweight event listener for server-side `alacritty_terminal::Term` capturing OSC 0/2
/// window titles without allocating or holding unnecessary state.
#[derive(Clone, Default)]
pub(crate) struct VtEventListener {
    osc_title: Arc<Mutex<Option<String>>>,
}

impl VtEventListener {
    #[cfg(test)]
    fn current_title(&self) -> Option<String> {
        self.osc_title
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

fn is_invisible_or_bidi_format_char(c: char) -> bool {
    matches!(
        c,
        '\u{061C}'
            | '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}'
            | '\u{FEFF}'
    )
}

fn clean_osc_title_chars(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_space = false;
    for c in raw.chars() {
        if is_invisible_or_bidi_format_char(c) {
            continue;
        }
        if c == '\t' || c == '\n' || c == '\r' || c.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
            continue;
        }
        if c.is_control() {
            continue;
        }
        out.push(c);
        prev_space = false;
    }
    out.trim().to_owned()
}

impl EventListener for VtEventListener {
    fn send_event(&self, event: Event) {
        match event {
            Event::Title(title) => {
                let cleaned: String = clean_osc_title_chars(&title)
                    .chars()
                    .take(OSC_RAW_TITLE_MAX_CHARS)
                    .collect::<String>()
                    .trim_end()
                    .to_owned();
                let mut guard = self.osc_title.lock().unwrap_or_else(|e| e.into_inner());
                *guard = if cleaned.is_empty() {
                    None
                } else {
                    Some(cleaned)
                };
            }
            Event::ResetTitle => {
                let mut guard = self.osc_title.lock().unwrap_or_else(|e| e.into_inner());
                *guard = None;
            }
            _ => {}
        }
    }
}

fn is_leading_osc_status_symbol(c: char) -> bool {
    c.is_whitespace()
        || ('\u{2800}'..='\u{28FF}').contains(&c)
        || matches!(
            c,
            '✳' | '✽' | '✶' | '✢' | '✦' | '•' | '●' | '◐' | '◓' | '◑' | '◒' | '-' | '*' | '›' | '❯'
        )
}

fn looks_like_version_token(s: &str) -> bool {
    let rest = s
        .strip_prefix('v')
        .or_else(|| s.strip_prefix('V'))
        .unwrap_or(s);
    !rest.is_empty()
        && rest
            .split('.')
            .all(|seg| !seg.is_empty() && seg.bytes().all(|b| b.is_ascii_digit()))
}

fn looks_like_user_host_title(s: &str) -> bool {
    let Some((left, right)) = s.split_once('@') else {
        return false;
    };
    if left.is_empty() || right.is_empty() || left.chars().any(char::is_whitespace) {
        return false;
    }
    let mut tokens = right.split_whitespace();
    let Some(host_token) = tokens.next() else {
        return false;
    };
    let next_token = tokens.next();
    if next_token.is_none() {
        return !looks_like_version_token(host_token);
    }
    if host_token.contains(':') {
        return true;
    }
    next_token.is_some_and(|t| t == "~" || t.starts_with("~/") || t.starts_with('/'))
}

fn shorten_home_prefix(path: &str) -> Option<String> {
    let trimmed = path.trim_end_matches('/');
    let rest = trimmed
        .strip_prefix("/Users/")
        .or_else(|| trimmed.strip_prefix("/home/"))?;
    match rest.split_once('/') {
        Some((_, tail)) if !tail.is_empty() => Some(format!("~/{tail}")),
        _ => Some("~".to_owned()),
    }
}

fn path_basename(path: &str) -> &str {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        return "/";
    }
    trimmed.rsplit('/').next().unwrap_or(trimmed)
}

/// Sanitize a raw OSC 0/2 terminal title into a calm, distinguishing session label.
///
/// Strips TUI spinner glyphs (e.g. Claude Code's `✳` / Braille spinners) so tab titles
/// never jitter on animation frames, and rejects generic boilerplate (`user@host`, shell/tool
/// names, raw `cwd`, `~`, or `basename(cwd)`).
pub(crate) fn sanitize_meaningful_osc_title(
    raw: &str,
    tool_kind: TerminalToolKind,
    cwd: &str,
) -> Option<String> {
    let cleaned = clean_osc_title_chars(raw);
    let stripped = cleaned
        .trim_start_matches(is_leading_osc_status_symbol)
        .trim();

    if stripped.chars().count() < 2 {
        return None;
    }

    if looks_like_user_host_title(stripped) {
        return None;
    }

    let lower = stripped.to_ascii_lowercase();
    const GENERIC_TITLES: &[&str] = &[
        "zsh",
        "bash",
        "sh",
        "fish",
        "nu",
        "pwsh",
        "antigravity",
        "agy",
        "claude",
        "claude code",
        "codex",
        "terminal",
        "modelcat",
    ];
    if GENERIC_TITLES.contains(&lower.as_str())
        || lower == tool_kind.as_str()
        || lower == tool_kind.display_name().to_ascii_lowercase()
    {
        return None;
    }

    let cleaned_path = stripped.trim_end_matches('/');
    let cwd_trimmed = cwd.trim().trim_end_matches('/');
    if stripped == "~" || stripped == "/" {
        return None;
    }
    if !cwd_trimmed.is_empty() {
        if cleaned_path == cwd_trimmed {
            return None;
        }
        if let Some(short_cwd) = shorten_home_prefix(cwd_trimmed) {
            if cleaned_path == short_cwd.trim_end_matches('/') {
                return None;
            }
        }
        let base = path_basename(cwd_trimmed);
        if !base.is_empty()
            && base != "/"
            && (cleaned_path == base || cleaned_path.eq_ignore_ascii_case(base))
        {
            return None;
        }
    }

    let capped: String = stripped
        .chars()
        .take(OSC_MEANINGFUL_TITLE_MAX_CHARS)
        .collect();
    let final_title = capped.trim_end().to_owned();
    if final_title.chars().count() < 2 {
        return None;
    }
    Some(final_title)
}

/// Headless server-side VT100/xterm terminal emulator backed by `alacritty_terminal::Term`.
///
/// Maintains the true 2D screen grid + scrollback history in lockstep with PTY resizes so:
/// 1. Reconnect / resync snapshots serialize a clean, self-contained ANSI/SGR byte stream
///    with zero differential-redraw smearing, zero orphaned escape tails, and zero OSC 52 leaks.
/// 2. Agent state detection inspects the actual rendered screen rows instead of brittle raw
///    escape fragments.
pub(crate) struct VtScreen {
    term: Term<VtEventListener>,
    listener: VtEventListener,
    processor: Processor,
    modes: TerminalModeState,
    output_tracker: PtyOutputTracker,
    stream_boundary: StreamBoundaryTracker,
    cols: u16,
    rows: u16,
    has_received_output: bool,
}

impl VtScreen {
    pub(crate) fn new(cols: u16, rows: u16) -> Self {
        let cols = cols.max(2);
        let rows = rows.max(1);
        let config = TermConfig {
            scrolling_history: SERVER_VT_SCROLLBACK_LINES,
            kitty_keyboard: true,
            osc52: Osc52::Disabled,
            ..TermConfig::default()
        };
        let dims = VtDimensions {
            cols: cols as usize,
            rows: rows as usize,
        };
        let listener = VtEventListener::default();
        Self {
            term: Term::new(config, &dims, listener.clone()),
            listener,
            processor: Processor::new(),
            modes: TerminalModeState::default(),
            output_tracker: PtyOutputTracker::default(),
            stream_boundary: StreamBoundaryTracker::default(),
            cols,
            rows,
            has_received_output: false,
        }
    }

    #[cfg(test)]
    pub(crate) fn osc_title(&self) -> Option<String> {
        self.listener.current_title()
    }

    pub(crate) fn osc_title_handle(&self) -> Arc<Mutex<Option<String>>> {
        Arc::clone(&self.listener.osc_title)
    }

    pub(crate) fn stream_boundary_state(&self) -> StreamBoundaryState {
        self.stream_boundary.state()
    }

    pub(crate) fn cols(&self) -> u16 {
        self.cols
    }

    pub(crate) fn rows(&self) -> u16 {
        self.rows
    }

    pub(crate) fn kitty_keyboard_active(&self) -> bool {
        self.modes.kitty_keyboard_active()
            || self
                .term
                .mode()
                .intersects(TermMode::KITTY_KEYBOARD_PROTOCOL)
    }

    pub(crate) fn has_received_output(&self) -> bool {
        self.has_received_output
    }

    pub(crate) fn has_tui_modes(&self) -> bool {
        let m = *self.term.mode();
        self.modes.has_tui_modes()
            || m.intersects(
                TermMode::ALT_SCREEN
                    | TermMode::APP_CURSOR
                    | TermMode::MOUSE_MODE
                    | TermMode::FOCUS_IN_OUT
                    | TermMode::SGR_MOUSE
                    | TermMode::KITTY_KEYBOARD_PROTOCOL,
            )
    }

    pub(crate) fn resize(&mut self, cols: u16, rows: u16) {
        let cols = cols.max(2);
        let rows = rows.max(1);
        self.flush_expired_sync();
        if self.cols == cols && self.rows == rows {
            return;
        }
        self.cols = cols;
        self.rows = rows;
        self.term.resize(VtDimensions {
            cols: cols as usize,
            rows: rows as usize,
        });
    }

    fn flush_expired_sync(&mut self) {
        if let Some(deadline) = self.processor.sync_timeout().sync_timeout() {
            if Instant::now() >= deadline {
                self.processor.stop_sync(&mut self.term);
            }
        }
    }

    /// Flush any active (including unexpired) `?2026h` synchronized update buffer into `self.term`
    /// so client snapshots include all screen mutations and cursor moves already received before
    /// the snapshot cut point.
    fn flush_active_sync(&mut self) {
        if self.processor.sync_timeout().sync_timeout().is_some() {
            self.processor.stop_sync(&mut self.term);
        }
    }

    #[allow(dead_code)]
    pub(super) fn feed(&mut self, bytes: &[u8]) -> VtFeedOutcome {
        self.feed_with_screen_extract(bytes, true)
    }

    pub(super) fn feed_with_screen_extract(
        &mut self,
        bytes: &[u8],
        extract_screen: bool,
    ) -> VtFeedOutcome {
        let scan = self.output_tracker.feed(bytes);
        if !bytes.is_empty() {
            self.has_received_output = true;
            self.modes.feed(bytes);
            self.stream_boundary.feed(bytes);
            self.flush_expired_sync();
            self.processor.advance(&mut self.term, bytes);
        }
        // Attention bells or interactive blocked prompts ALWAYS force a full screen scan so
        // approval dialogs are never deferred even during a sustained output flood.
        let prompt_hint = scan.last_line.as_deref().is_some_and(is_blocked_prompt);
        let do_extract = extract_screen || scan.attention_bell || prompt_hint;
        let screen = if do_extract {
            self.extract_screen_state()
        } else {
            RenderedScreenState {
                visible_lines: Vec::new(),
                bottom_tail_lines: Vec::new(),
                sync_pending: self.processor.sync_timeout().sync_timeout().is_some(),
            }
        };
        let kitty_keyboard_active = self.kitty_keyboard_active();
        VtFeedOutcome {
            scan,
            screen,
            did_extract_screen: do_extract,
            kitty_keyboard_active,
        }
    }

    /// Feed raw PTY bytes directly into the VT engine (primarily for unit tests / round-trip checks).
    #[cfg(test)]
    pub(crate) fn feed_bytes(&mut self, bytes: &[u8]) {
        let _ = self.feed(bytes);
    }

    #[cfg(test)]
    pub(crate) fn term(&self) -> &Term<VtEventListener> {
        &self.term
    }

    #[cfg(test)]
    pub(crate) fn visible_logical_lines(&self) -> Vec<String> {
        self.extract_screen_state().visible_lines
    }

    /// Extract logical visible screen lines (joining soft-wrapped `WRAPLINE` rows) plus
    /// the bottom-tail window for semantic agent-state detection.
    pub(super) fn extract_screen_state(&self) -> RenderedScreenState {
        let grid = self.term.grid();
        let screen_lines = grid.screen_lines();
        let cols = grid.columns();
        let sync_pending = self.processor.sync_timeout().sync_timeout().is_some();

        // Group physical screen rows `0..screen_lines` into logical lines via `WRAPLINE`,
        // recording the `(first_row, last_row)` physical span of each logical line.
        let mut logical_entries: Vec<(usize, usize, String)> = Vec::new();
        let mut r = 0usize;
        while r < screen_lines {
            let start_row = r;
            let mut raw = String::new();
            loop {
                let row = &grid[Line(r as i32)];
                let wrapped = cols > 0 && row[Column(cols - 1)].flags.contains(Flags::WRAPLINE);
                let limit = if wrapped {
                    cols
                } else {
                    row_plain_text_len(row, cols)
                };
                for c in 0..limit {
                    let cell = &row[Column(c)];
                    if cell
                        .flags
                        .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
                    {
                        continue;
                    }
                    raw.push(sanitize_cell_char(cell.c));
                    if let Some(zw) = cell.zerowidth() {
                        for &z in zw {
                            if !z.is_control() {
                                raw.push(z);
                            }
                        }
                    }
                }
                if wrapped && r + 1 < screen_lines {
                    r += 1;
                } else {
                    break;
                }
            }
            let end_row = r;
            if let Some(clean) = clean_screen_line_untruncated(&raw) {
                logical_entries.push((start_row, end_row, clean));
            }
            r += 1;
        }

        let visible_lines: Vec<String> = logical_entries
            .iter()
            .map(|(_, _, line)| line.clone())
            .collect();

        // Build `bottom_tail_lines` by walking upward from the bottommost non-empty row,
        // stopping if a gap of >= `BOTTOM_TAIL_MAX_BLANK_GAP` empty physical rows appears
        // or if we move more than `BOTTOM_TAIL_MAX_PHYSICAL_SPAN` physical rows above the bottom.
        let mut bottom_tail_rev: Vec<String> = Vec::new();
        if let Some(&(_, bottom_row, _)) = logical_entries.last() {
            let mut prev_start = bottom_row + 1;
            for (start_row, end_row, line) in logical_entries.iter().rev() {
                if bottom_row.saturating_sub(*end_row) >= BOTTOM_TAIL_MAX_PHYSICAL_SPAN {
                    break;
                }
                let blank_gap = prev_start.saturating_sub(end_row + 1);
                if !bottom_tail_rev.is_empty() && blank_gap >= BOTTOM_TAIL_MAX_BLANK_GAP {
                    break;
                }
                bottom_tail_rev.push(line.clone());
                prev_start = *start_row;
            }
        }
        bottom_tail_rev.reverse();

        RenderedScreenState {
            visible_lines,
            bottom_tail_lines: bottom_tail_rev,
            sync_pending,
        }
    }

    /// Reconstruct a clean, self-contained ANSI/SGR byte stream representing the full
    /// live terminal screen (plus scrollback history in normal screen), exact cursor
    /// position & visibility, and active terminal modes — never emitting historical OSC 52.
    pub(crate) fn serialize_ansi_snapshot(&mut self) -> Vec<u8> {
        self.flush_active_sync();
        if !self.has_received_output {
            return Vec::new();
        }
        let term_mode = *self.term.mode();
        let alt_screen = term_mode.contains(TermMode::ALT_SCREEN);
        let alt_scroll = term_mode.contains(TermMode::ALTERNATE_SCROLL);
        let show_cursor = term_mode.contains(TermMode::SHOW_CURSOR);
        let line_wrap = term_mode.contains(TermMode::LINE_WRAP);
        let cursor_style = self.term.cursor_style();
        let mode_preamble = self.build_mode_preamble(alt_screen);

        let grid = self.term.grid();
        let screen_lines = grid.screen_lines();
        let cols = grid.columns();
        let history_size = if alt_screen { 0 } else { grid.history_size() };
        let cursor_line = grid.cursor.point.line.0.clamp(0, screen_lines.saturating_sub(1) as i32);
        let cursor_col = grid.cursor.point.column.0.min(cols.saturating_sub(1));
        let cursor_template = CellStyle::from_cell(&grid.cursor.template);

        if !alt_screen && history_size == 0 {
            let last_non_empty = find_last_non_empty_visible_row(grid, screen_lines, cols);
            if last_non_empty.is_none()
                && cursor_line == 0
                && cursor_col == 0
                && mode_preamble.is_empty()
                && show_cursor
                && line_wrap
                && cursor_template.is_default()
            {
                return Vec::new();
            }
        }

        let mut out = Vec::with_capacity(4096);

        if alt_screen {
            // Emit active modes starting with `\x1b[?1049h` before painting the alt screen.
            out.extend_from_slice(&mode_preamble);
            out.extend_from_slice(b"\x1b[0m\x1b[2J\x1b[H");
            serialize_line_range(grid, 0, screen_lines as i32 - 1, cols, &mut out);
        } else {
            let first_line = -(history_size as i32);
            let last_line = if history_size > 0 {
                // Emit full viewport after scrollback so viewport rows align 1:1 with cursor row.
                screen_lines as i32 - 1
            } else {
                let last_non_empty = find_last_non_empty_visible_row(grid, screen_lines, cols)
                    .unwrap_or(0) as i32;
                last_non_empty.max(cursor_line)
            };
            out.extend_from_slice(b"\x1b[0m\x1b[2J\x1b[3J\x1b[H");
            serialize_line_range(grid, first_line, last_line, cols, &mut out);
        }

        // Restore exact 1-indexed cursor position (`\x1b[row;colH`).
        let mut tail = String::with_capacity(64);
        let _ = write!(tail, "\x1b[{};{}H", cursor_line + 1, cursor_col + 1);
        out.extend_from_slice(tail.as_bytes());

        // Restore cursor's active template SGR so subsequent live bytes inherit exact attributes.
        if !cursor_template.is_default() {
            emit_sgr_transition(&CellStyle::default(), &cursor_template, &mut out);
        }

        // In normal screen, enable active non-alt modes after painting content.
        if !alt_screen && !mode_preamble.is_empty() {
            out.extend_from_slice(&mode_preamble);
        }

        if !line_wrap {
            out.extend_from_slice(b"\x1b[?7l");
        }
        if alt_scroll {
            out.extend_from_slice(b"\x1b[?1007h");
        }
        match cursor_style.shape {
            CursorShape::Beam => {
                out.extend_from_slice(if cursor_style.blinking { b"\x1b[5 q" } else { b"\x1b[6 q" });
            }
            CursorShape::Underline => {
                out.extend_from_slice(if cursor_style.blinking { b"\x1b[3 q" } else { b"\x1b[4 q" });
            }
            _ => {}
        }
        if show_cursor {
            out.extend_from_slice(b"\x1b[?25h");
        } else {
            out.extend_from_slice(b"\x1b[?25l");
        }

        out
    }

    /// Serialize clean rendered scrollback + visible rows with SGR colors ONLY (no mode
    /// toggles like `?1049h`, no cursor positioning or `?25l`) for HTTP `/scrollback` and
    /// `modelcat term logs` stdout output.
    pub(crate) fn serialize_scrollback_text(&mut self) -> Vec<u8> {
        self.flush_expired_sync();
        if !self.has_received_output {
            return Vec::new();
        }
        let alt_screen = self.term.mode().contains(TermMode::ALT_SCREEN);
        let grid = self.term.grid();
        let screen_lines = grid.screen_lines();
        let cols = grid.columns();
        let history_size = if alt_screen { 0 } else { grid.history_size() };
        let Some(last_non_empty) = find_last_non_empty_visible_row(grid, screen_lines, cols) else {
            if history_size == 0 {
                return Vec::new();
            }
            let mut out = Vec::with_capacity(2048);
            serialize_line_range(grid, -(history_size as i32), -1, cols, &mut out);
            return out;
        };
        let first_line = -(history_size as i32);
        let mut out = Vec::with_capacity(2048);
        serialize_line_range(grid, first_line, last_non_empty as i32, cols, &mut out);
        out
    }

    /// Extract deduplicated session file artifacts (most-recent-first) directly from the
    /// live VT grid (scrollback + visible rows), joining `WRAPLINE` soft-wrapped rows and
    /// reading both OSC 8 `file://` hyperlinks and plain-text file paths.
    pub(crate) fn extract_artifacts(&mut self) -> Vec<SessionArtifactRecord> {
        self.flush_expired_sync();
        if !self.has_received_output {
            return Vec::new();
        }
        extract_session_artifacts_from_term(
            &self.term,
            DEFAULT_ARTIFACT_SCAN_LOGICAL_LINES,
            DEFAULT_ARTIFACT_MAX_ITEMS,
        )
    }

    fn build_mode_preamble(&self, alt_screen: bool) -> Vec<u8> {
        let mut preamble = self.modes.mode_preamble();
        if alt_screen && !preamble.starts_with(b"\x1b[?1049h") {
            let mut with_alt = Vec::with_capacity(8 + preamble.len());
            with_alt.extend_from_slice(b"\x1b[?1049h");
            with_alt.extend_from_slice(&preamble);
            preamble = with_alt;
        } else if !alt_screen && preamble.starts_with(b"\x1b[?1049h") {
            preamble.drain(..8);
        }
        preamble
    }
}

fn sanitize_cell_char(ch: char) -> char {
    if ch.is_control() {
        ' '
    } else {
        ch
    }
}

fn cell_has_visible_content(cell: &Cell) -> bool {
    if cell.c != ' ' && !cell.c.is_control() {
        return true;
    }
    if cell.flags.contains(Flags::WIDE_CHAR) {
        return true;
    }
    if cell.zerowidth().is_some_and(|zw| !zw.is_empty()) {
        return true;
    }
    if cell.hyperlink().is_some() {
        return true;
    }
    CellStyle::from_cell(cell).has_visible_blank_style()
}

fn row_plain_text_len(row: &alacritty_terminal::grid::Row<Cell>, cols: usize) -> usize {
    let mut end = cols;
    while end > 0 {
        let cell = &row[Column(end - 1)];
        let is_blank = (cell.c == ' ' || cell.c.is_control())
            && !cell.flags.intersects(Flags::WIDE_CHAR | Flags::WIDE_CHAR_SPACER)
            && cell.zerowidth().is_none_or(|zw| zw.is_empty());
        if is_blank {
            end -= 1;
        } else {
            break;
        }
    }
    end
}

fn row_styled_len(row: &alacritty_terminal::grid::Row<Cell>, cols: usize) -> usize {
    let mut end = cols;
    while end > 0 {
        let cell = &row[Column(end - 1)];
        if !cell.flags.contains(Flags::WIDE_CHAR_SPACER) && !cell_has_visible_content(cell) {
            end -= 1;
        } else {
            break;
        }
    }
    end
}

fn find_last_non_empty_visible_row(
    grid: &alacritty_terminal::Grid<Cell>,
    screen_lines: usize,
    cols: usize,
) -> Option<usize> {
    for r in (0..screen_lines).rev() {
        let row = &grid[Line(r as i32)];
        if !row.is_clear() || row_styled_len(row, cols) > 0 {
            return Some(r);
        }
    }
    None
}

fn serialize_line_range(
    grid: &alacritty_terminal::Grid<Cell>,
    first_line: i32,
    last_line: i32,
    cols: usize,
    out: &mut Vec<u8>,
) {
    if first_line > last_line || cols == 0 {
        return;
    }
    let mut cur_style = CellStyle::default();
    let mut cur_hyperlink: Option<String> = None;

    for line_idx in first_line..=last_line {
        let row = &grid[Line(line_idx)];
        let has_next = line_idx < last_line;
        let last_cell_flags = row[Column(cols - 1)].flags;
        let raw_wrap = last_cell_flags.contains(Flags::WRAPLINE);
        let leading_wide_spacer_at_end = last_cell_flags.contains(Flags::LEADING_WIDE_CHAR_SPACER);

        // Preserve soft-wrap (`WRAPLINE`) when the next row has content (and if the last cell
        // is `LEADING_WIDE_CHAR_SPACER`, the next row starts with `WIDE_CHAR`).
        let preserve_wrap = if raw_wrap && has_next {
            let next_row = &grid[Line(line_idx + 1)];
            let next_has_cells = next_row[Column(0)].flags.contains(Flags::WIDE_CHAR)
                || row_styled_len(next_row, cols) > 0
                || next_row[Column(cols - 1)].flags.contains(Flags::WRAPLINE);
            if leading_wide_spacer_at_end {
                next_row[Column(0)].flags.contains(Flags::WIDE_CHAR)
            } else {
                next_has_cells
            }
        } else {
            false
        };

        let emit_cols = if preserve_wrap {
            if leading_wide_spacer_at_end {
                cols - 1
            } else {
                cols
            }
        } else {
            row_styled_len(row, cols)
        };

        let mut c = 0usize;
        while c < emit_cols {
            let cell = &row[Column(c)];
            if cell
                .flags
                .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
            {
                c += 1;
                continue;
            }

            let next_style = CellStyle::from_cell(cell);
            if next_style != cur_style {
                emit_sgr_transition(&cur_style, &next_style, out);
                cur_style = next_style;
            }

            let next_uri = cell.hyperlink().map(|h| sanitize_osc8_uri(h.uri()));
            if next_uri != cur_hyperlink {
                emit_osc8_hyperlink(next_uri.as_deref(), out);
                cur_hyperlink = next_uri;
            }

            let ch = sanitize_cell_char(cell.c);
            let mut utf8_buf = [0u8; 4];
            out.extend_from_slice(ch.encode_utf8(&mut utf8_buf).as_bytes());
            if let Some(zw) = cell.zerowidth() {
                for &z in zw {
                    if !z.is_control() {
                        out.extend_from_slice(z.encode_utf8(&mut utf8_buf).as_bytes());
                    }
                }
            }
            c += 1;
        }

        if has_next && !preserve_wrap {
            if cur_hyperlink.is_some() {
                emit_osc8_hyperlink(None, out);
                cur_hyperlink = None;
            }
            // Reset SGR before CRLF so Background Color Erase (BCE) never bleeds onto the next row.
            if !cur_style.is_default() {
                out.extend_from_slice(b"\x1b[0m");
                cur_style = CellStyle::default();
            }
            out.extend_from_slice(b"\r\n");
        }
    }

    if cur_hyperlink.is_some() {
        emit_osc8_hyperlink(None, out);
    }
    if !cur_style.is_default() {
        out.extend_from_slice(b"\x1b[0m");
    }
}

fn sanitize_osc8_uri(uri: &str) -> String {
    uri.chars()
        .filter(|&c| !c.is_control())
        .take(2048)
        .collect()
}

fn emit_osc8_hyperlink(uri: Option<&str>, out: &mut Vec<u8>) {
    out.extend_from_slice(b"\x1b]8;;");
    if let Some(u) = uri {
        out.extend_from_slice(u.as_bytes());
    }
    out.extend_from_slice(b"\x1b\\");
}

fn emit_sgr_transition(prev: &CellStyle, next: &CellStyle, out: &mut Vec<u8>) {
    if prev == next {
        return;
    }
    if next.is_default() {
        out.extend_from_slice(b"\x1b[0m");
        return;
    }

    let mut params = String::with_capacity(32);
    let mut push_param = |p: &str| {
        if !params.is_empty() {
            params.push(';');
        }
        params.push_str(p);
    };

    let prev_f = prev.flags;
    let next_f = next.flags;

    // Bold & Dim share SGR 22 for reset.
    let bold_off = prev_f.contains(Flags::BOLD) && !next_f.contains(Flags::BOLD);
    let dim_off = prev_f.contains(Flags::DIM) && !next_f.contains(Flags::DIM);
    if bold_off || dim_off {
        push_param("22");
        if next_f.contains(Flags::BOLD) {
            push_param("1");
        }
        if next_f.contains(Flags::DIM) {
            push_param("2");
        }
    } else {
        if !prev_f.contains(Flags::BOLD) && next_f.contains(Flags::BOLD) {
            push_param("1");
        }
        if !prev_f.contains(Flags::DIM) && next_f.contains(Flags::DIM) {
            push_param("2");
        }
    }

    if prev_f.contains(Flags::ITALIC) != next_f.contains(Flags::ITALIC) {
        push_param(if next_f.contains(Flags::ITALIC) { "3" } else { "23" });
    }

    let prev_ul = prev_f & Flags::ALL_UNDERLINES;
    let next_ul = next_f & Flags::ALL_UNDERLINES;
    if prev_ul != next_ul {
        if next_ul.is_empty() {
            push_param("24");
        } else if next_ul.contains(Flags::DOUBLE_UNDERLINE) {
            push_param("4:2");
        } else if next_ul.contains(Flags::UNDERCURL) {
            push_param("4:3");
        } else if next_ul.contains(Flags::DOTTED_UNDERLINE) {
            push_param("4:4");
        } else if next_ul.contains(Flags::DASHED_UNDERLINE) {
            push_param("4:5");
        } else {
            push_param("4");
        }
    }

    if prev_f.contains(Flags::INVERSE) != next_f.contains(Flags::INVERSE) {
        push_param(if next_f.contains(Flags::INVERSE) { "7" } else { "27" });
    }
    if prev_f.contains(Flags::HIDDEN) != next_f.contains(Flags::HIDDEN) {
        push_param(if next_f.contains(Flags::HIDDEN) { "8" } else { "28" });
    }
    if prev_f.contains(Flags::STRIKEOUT) != next_f.contains(Flags::STRIKEOUT) {
        push_param(if next_f.contains(Flags::STRIKEOUT) { "9" } else { "29" });
    }

    if prev.fg != next.fg {
        let mut buf = String::new();
        format_fg_color(next.fg, &mut buf);
        push_param(&buf);
    }
    if prev.bg != next.bg {
        let mut buf = String::new();
        format_bg_color(next.bg, &mut buf);
        push_param(&buf);
    }
    if prev.underline_color != next.underline_color {
        let mut buf = String::new();
        format_underline_color(next.underline_color, &mut buf);
        push_param(&buf);
    }

    if !params.is_empty() {
        out.extend_from_slice(b"\x1b[");
        out.extend_from_slice(params.as_bytes());
        out.push(b'm');
    }
}

fn format_fg_color(color: Color, out: &mut String) {
    match color {
        Color::Named(named) => match named {
            NamedColor::Black | NamedColor::DimBlack => out.push_str("30"),
            NamedColor::Red | NamedColor::DimRed => out.push_str("31"),
            NamedColor::Green | NamedColor::DimGreen => out.push_str("32"),
            NamedColor::Yellow | NamedColor::DimYellow => out.push_str("33"),
            NamedColor::Blue | NamedColor::DimBlue => out.push_str("34"),
            NamedColor::Magenta | NamedColor::DimMagenta => out.push_str("35"),
            NamedColor::Cyan | NamedColor::DimCyan => out.push_str("36"),
            NamedColor::White | NamedColor::DimWhite => out.push_str("37"),
            NamedColor::BrightBlack => out.push_str("90"),
            NamedColor::BrightRed => out.push_str("91"),
            NamedColor::BrightGreen => out.push_str("92"),
            NamedColor::BrightYellow => out.push_str("93"),
            NamedColor::BrightBlue => out.push_str("94"),
            NamedColor::BrightMagenta => out.push_str("95"),
            NamedColor::BrightCyan => out.push_str("96"),
            NamedColor::BrightWhite => out.push_str("97"),
            NamedColor::Foreground
            | NamedColor::Background
            | NamedColor::Cursor
            | NamedColor::BrightForeground
            | NamedColor::DimForeground => out.push_str("39"),
        },
        Color::Indexed(idx) => {
            let _ = write!(out, "38;5;{idx}");
        }
        Color::Spec(Rgb { r, g, b }) => {
            let _ = write!(out, "38;2;{r};{g};{b}");
        }
    }
}

fn format_bg_color(color: Color, out: &mut String) {
    match color {
        Color::Named(named) => match named {
            NamedColor::Black | NamedColor::DimBlack => out.push_str("40"),
            NamedColor::Red | NamedColor::DimRed => out.push_str("41"),
            NamedColor::Green | NamedColor::DimGreen => out.push_str("42"),
            NamedColor::Yellow | NamedColor::DimYellow => out.push_str("43"),
            NamedColor::Blue | NamedColor::DimBlue => out.push_str("44"),
            NamedColor::Magenta | NamedColor::DimMagenta => out.push_str("45"),
            NamedColor::Cyan | NamedColor::DimCyan => out.push_str("46"),
            NamedColor::White | NamedColor::DimWhite => out.push_str("47"),
            NamedColor::BrightBlack => out.push_str("100"),
            NamedColor::BrightRed => out.push_str("101"),
            NamedColor::BrightGreen => out.push_str("102"),
            NamedColor::BrightYellow => out.push_str("103"),
            NamedColor::BrightBlue => out.push_str("104"),
            NamedColor::BrightMagenta => out.push_str("105"),
            NamedColor::BrightCyan => out.push_str("106"),
            NamedColor::BrightWhite => out.push_str("107"),
            NamedColor::Foreground
            | NamedColor::Background
            | NamedColor::Cursor
            | NamedColor::BrightForeground
            | NamedColor::DimForeground => out.push_str("49"),
        },
        Color::Indexed(idx) => {
            let _ = write!(out, "48;5;{idx}");
        }
        Color::Spec(Rgb { r, g, b }) => {
            let _ = write!(out, "48;2;{r};{g};{b}");
        }
    }
}

fn format_underline_color(color: Option<Color>, out: &mut String) {
    match color {
        None => out.push_str("59"),
        Some(Color::Indexed(idx)) => {
            let _ = write!(out, "58;5;{idx}");
        }
        Some(Color::Spec(Rgb { r, g, b })) => {
            let _ = write!(out, "58;2;{r};{g};{b}");
        }
        Some(Color::Named(named)) => {
            let idx = match named {
                NamedColor::Black | NamedColor::DimBlack => Some(0u8),
                NamedColor::Red | NamedColor::DimRed => Some(1),
                NamedColor::Green | NamedColor::DimGreen => Some(2),
                NamedColor::Yellow | NamedColor::DimYellow => Some(3),
                NamedColor::Blue | NamedColor::DimBlue => Some(4),
                NamedColor::Magenta | NamedColor::DimMagenta => Some(5),
                NamedColor::Cyan | NamedColor::DimCyan => Some(6),
                NamedColor::White | NamedColor::DimWhite => Some(7),
                NamedColor::BrightBlack => Some(8),
                NamedColor::BrightRed => Some(9),
                NamedColor::BrightGreen => Some(10),
                NamedColor::BrightYellow => Some(11),
                NamedColor::BrightBlue => Some(12),
                NamedColor::BrightMagenta => Some(13),
                NamedColor::BrightCyan => Some(14),
                NamedColor::BrightWhite => Some(15),
                _ => None,
            };
            match idx {
                Some(i) => {
                    let _ = write!(out, "58;5;{i}");
                }
                None => out.push_str("59"),
            }
        }
    }
}
