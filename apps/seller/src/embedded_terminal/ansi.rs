use std::collections::VecDeque;

use super::state_detect::{
    is_attention_osc_payload, is_differential_timer_tick_line,
    is_midline_differential_timer_fragment, sanitize_preview_line, AnsiParseState,
    RECENT_TAIL_LINE_LIMIT, ROLLING_TAIL_MAX_CHARS,
};

const CHUNK_LINES_HIGH_WATER: usize = 128;
const CHUNK_LINES_KEEP_TAIL: usize = 64;

fn push_bounded_chunk_line(chunk_lines: &mut Vec<String>, line: String) {
    if chunk_lines.len() >= CHUNK_LINES_HIGH_WATER {
        let drop_count = chunk_lines.len() - CHUNK_LINES_KEEP_TAIL;
        chunk_lines.drain(..drop_count);
    }
    chunk_lines.push(line);
}

/// Stateful streaming PTY output stripper that extracts clean visible lines,
/// maintains a ~512-char rolling tail, and detects terminal attention bells
/// (outside-OSC BEL `\x07`, OSC 9, OSC 777).
#[derive(Default)]
pub(super) struct PtyOutputTracker {
    utf8_pending: Vec<u8>,
    state: AnsiParseState,
    completed_lines: VecDeque<String>,
    completed_chars: usize,
    current_line: String,
    current_line_midline: bool,
    cr_pending: bool,
    last_cup_row: Option<u16>,
    last_cup_col: Option<u16>,
}

pub(super) struct ChunkScanOutcome {
    pub(super) attention_bell: bool,
    pub(super) visible_bytes: usize,
    pub(super) last_line: Option<String>,
    pub(super) chunk_lines: Vec<String>,
    pub(super) has_differential_timer_tick: bool,
    #[allow(dead_code)]
    pub(super) recent_lines: Vec<String>,
    pub(super) had_erase: bool,
}

impl PtyOutputTracker {
    pub(super) fn feed(&mut self, bytes: &[u8]) -> ChunkScanOutcome {
        let mut bell = false;
        let mut visible_bytes = 0usize;
        let mut chunk_lines = Vec::new();
        let mut current_line_touched = false;
        let mut has_differential_timer_tick = false;
        let mut had_erase = false;
        if bytes.is_empty() {
            return ChunkScanOutcome {
                attention_bell: false,
                visible_bytes: 0,
                last_line: self.extract_last_line(),
                chunk_lines,
                has_differential_timer_tick: false,
                recent_lines: self.recent_visible_lines(RECENT_TAIL_LINE_LIMIT),
                had_erase: false,
            };
        }

        self.utf8_pending.extend_from_slice(bytes);
        let mut decoded = String::new();
        loop {
            if self.utf8_pending.is_empty() {
                break;
            }
            match std::str::from_utf8(&self.utf8_pending) {
                Ok(valid) => {
                    decoded.push_str(valid);
                    self.utf8_pending.clear();
                    break;
                }
                Err(err) => {
                    let valid_up_to = err.valid_up_to();
                    if valid_up_to > 0 {
                        if let Ok(valid) = std::str::from_utf8(&self.utf8_pending[..valid_up_to]) {
                            decoded.push_str(valid);
                        }
                        self.utf8_pending.drain(..valid_up_to);
                    }
                    match err.error_len() {
                        None => break,
                        Some(bad_len) => {
                            self.utf8_pending.drain(..bad_len);
                        }
                    }
                }
            }
        }

        for ch in decoded.chars() {
            let state = std::mem::take(&mut self.state);
            self.state = match state {
                AnsiParseState::Ground => match ch {
                    '\x1b' => AnsiParseState::Esc,
                    '\x07' => {
                        bell = true;
                        AnsiParseState::Ground
                    }
                    '\r' => {
                        self.cr_pending = true;
                        if self.last_cup_row.is_some() || self.last_cup_col.is_some() {
                            self.last_cup_col = Some(1);
                        }
                        AnsiParseState::Ground
                    }
                    '\n' => {
                        self.cr_pending = false;
                        self.last_cup_row = None;
                        self.last_cup_col = None;
                        self.commit_into_chunk(
                            &mut chunk_lines,
                            &mut current_line_touched,
                            &mut has_differential_timer_tick,
                        );
                        visible_bytes += 1;
                        AnsiParseState::Ground
                    }
                    '\x08' => {
                        if !self.cr_pending && self.current_line.pop().is_some() {
                            current_line_touched = true;
                            if let Some(col) = &mut self.last_cup_col {
                                *col = col.saturating_sub(1).max(1);
                            }
                        }
                        AnsiParseState::Ground
                    }
                    '\t' => {
                        if self.cr_pending {
                            self.current_line.clear();
                            self.cr_pending = false;
                            self.current_line_midline = false;
                        }
                        self.current_line.push(' ');
                        if let Some(col) = &mut self.last_cup_col {
                            *col = col.saturating_add(1);
                        }
                        current_line_touched = true;
                        visible_bytes += 1;
                        AnsiParseState::Ground
                    }
                    c if c.is_control() => AnsiParseState::Ground,
                    c => {
                        if self.cr_pending {
                            self.current_line.clear();
                            self.cr_pending = false;
                            self.current_line_midline = false;
                        }
                        self.push_current_char(c);
                        if let Some(col) = &mut self.last_cup_col {
                            *col = col.saturating_add(1);
                        }
                        current_line_touched = true;
                        if !c.is_whitespace() {
                            visible_bytes += c.len_utf8();
                        }
                        AnsiParseState::Ground
                    }
                },
                AnsiParseState::Esc => match ch {
                    '[' => AnsiParseState::Csi {
                        params: String::new(),
                    },
                    ']' => AnsiParseState::Osc {
                        buf: String::new(),
                        esc_seen: false,
                        len: 0,
                    },
                    'P' | '_' | '^' | 'X' => AnsiParseState::StString {
                        esc_seen: false,
                        len: 0,
                    },
                    // DECRC (Restore Cursor): isolate any prior mid-line differential patch.
                    '8' => {
                        if self.current_line_midline {
                            self.cr_pending = false;
                            self.commit_into_chunk(
                                &mut chunk_lines,
                                &mut current_line_touched,
                                &mut has_differential_timer_tick,
                            );
                            self.last_cup_row = None;
                            self.last_cup_col = None;
                        }
                        AnsiParseState::Ground
                    }
                    c if ('\x20'..='\x2f').contains(&c) => AnsiParseState::EscIntermediate,
                    _ => AnsiParseState::Ground,
                },
                AnsiParseState::EscIntermediate => {
                    if ('\x20'..='\x2f').contains(&ch) {
                        AnsiParseState::EscIntermediate
                    } else {
                        AnsiParseState::Ground
                    }
                }
                AnsiParseState::Csi { mut params } => {
                    if ('\x20'..='\x3f').contains(&ch) {
                        if params.len() < 128 {
                            params.push(ch);
                        }
                        AnsiParseState::Csi { params }
                    } else if ('\x40'..='\x7e').contains(&ch) {
                        self.handle_csi_final(
                            ch,
                            &params,
                            &mut chunk_lines,
                            &mut current_line_touched,
                            &mut has_differential_timer_tick,
                            &mut had_erase,
                        );
                        AnsiParseState::Ground
                    } else if ch == '\x1b' {
                        AnsiParseState::Esc
                    } else {
                        AnsiParseState::Ground
                    }
                }
                AnsiParseState::Osc {
                    mut buf,
                    esc_seen,
                    len,
                } => {
                    if esc_seen {
                        if ch == '\\' {
                            if is_attention_osc_payload(&buf) {
                                bell = true;
                            }
                            AnsiParseState::Ground
                        } else if ch == '[' {
                            AnsiParseState::Csi {
                                params: String::new(),
                            }
                        } else {
                            AnsiParseState::Ground
                        }
                    } else if ch == '\x07' || ch == '\u{009c}' {
                        if is_attention_osc_payload(&buf) {
                            bell = true;
                        }
                        AnsiParseState::Ground
                    } else if ch == '\x1b' {
                        AnsiParseState::Osc {
                            buf,
                            esc_seen: true,
                            len,
                        }
                    } else if len >= 2 * 1024 * 1024 {
                        AnsiParseState::Ground
                    } else {
                        if buf.len() < 256 && !ch.is_control() {
                            buf.push(ch);
                        }
                        AnsiParseState::Osc {
                            buf,
                            esc_seen: false,
                            len: len + ch.len_utf8(),
                        }
                    }
                }
                AnsiParseState::StString { esc_seen, len } => {
                    if (esc_seen && ch == '\\')
                        || ch == '\x07'
                        || ch == '\u{009c}'
                        || len >= 2 * 1024 * 1024
                    {
                        AnsiParseState::Ground
                    } else if ch == '\x1b' {
                        AnsiParseState::StString {
                            esc_seen: true,
                            len,
                        }
                    } else {
                        AnsiParseState::StString {
                            esc_seen: false,
                            len: len + ch.len_utf8(),
                        }
                    }
                }
            };
        }

        if current_line_touched {
            if let Some(cur) = sanitize_preview_line(&self.current_line) {
                if self.is_current_line_timer_tick(&cur) {
                    has_differential_timer_tick = true;
                } else {
                    push_bounded_chunk_line(&mut chunk_lines, cur);
                }
            }
        }

        ChunkScanOutcome {
            attention_bell: bell,
            visible_bytes,
            last_line: self.extract_last_line(),
            chunk_lines,
            has_differential_timer_tick,
            recent_lines: self.recent_visible_lines(RECENT_TAIL_LINE_LIMIT),
            had_erase,
        }
    }

    fn push_current_char(&mut self, ch: char) {
        self.current_line.push(ch);
        if self.current_line.len() > 1024 {
            let keep: String = self
                .current_line
                .chars()
                .rev()
                .take(256)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            self.current_line = keep;
        }
    }

    fn is_current_line_timer_tick(&self, clean: &str) -> bool {
        is_differential_timer_tick_line(clean)
            || (self.current_line_midline && is_midline_differential_timer_fragment(clean))
    }

    fn current_line_is_empty_or_chrome_or_timer(&self) -> bool {
        match sanitize_preview_line(&self.current_line) {
            None => true,
            Some(clean) => self.is_current_line_timer_tick(&clean),
        }
    }

    fn commit_into_chunk(
        &mut self,
        chunk_lines: &mut Vec<String>,
        current_line_touched: &mut bool,
        has_differential_timer_tick: &mut bool,
    ) {
        if let Some((clean, is_timer)) = self.commit_current_line() {
            if *current_line_touched {
                if is_timer {
                    *has_differential_timer_tick = true;
                } else {
                    push_bounded_chunk_line(chunk_lines, clean);
                }
            }
        }
        *current_line_touched = false;
    }

    fn handle_csi_final(
        &mut self,
        final_ch: char,
        params: &str,
        chunk_lines: &mut Vec<String>,
        current_line_touched: &mut bool,
        has_differential_timer_tick: &mut bool,
        had_erase: &mut bool,
    ) {
        match final_ch {
            // Cursor Forward (CUF): TUI apps emit `\x1b[1C` instead of literal space inside a
            // line, or `\x1b[90C` from column 1 / empty line / border / spinner to patch a mid-line cell.
            'C' => {
                let step = params.parse::<u16>().unwrap_or(1).max(1);
                if self.cr_pending {
                    self.current_line.clear();
                    self.cr_pending = false;
                    self.current_line_midline = true;
                    self.last_cup_col = Some(1u16.saturating_add(step));
                } else if self.current_line.is_empty() {
                    self.current_line_midline = true;
                    self.last_cup_col = Some(self.last_cup_col.unwrap_or(1).saturating_add(step));
                } else if !*current_line_touched
                    || (step > 1 && sanitize_preview_line(&self.current_line).is_none())
                    || (step > 2 && self.current_line_is_empty_or_chrome_or_timer())
                {
                    let base_col = self
                        .last_cup_col
                        .unwrap_or_else(|| 1u16.saturating_add(self.current_line.chars().count().min(u16::MAX as usize) as u16));
                    self.commit_into_chunk(
                        chunk_lines,
                        current_line_touched,
                        has_differential_timer_tick,
                    );
                    self.current_line_midline = true;
                    self.last_cup_col = Some(base_col.saturating_add(step));
                } else {
                    if !self.current_line.ends_with(' ') {
                        self.current_line.push(' ');
                        *current_line_touched = true;
                    }
                    if let Some(col) = &mut self.last_cup_col {
                        *col = col.saturating_add(step);
                    }
                }
            }
            // Cursor Backward (CUB): differential TUI cell overwrite (e.g. `\x1b[2D8`,
            // or coalesced `\x1b[30;90H7s\x1b[2D8s`).
            'D' => {
                let step = params.parse::<u16>().unwrap_or(1).max(1);
                let next_col = self.last_cup_col.map(|c| c.saturating_sub(step).max(1));
                if !*current_line_touched
                    || self.current_line.is_empty()
                    || self.current_line_midline
                    || self.current_line_is_empty_or_chrome_or_timer()
                {
                    self.cr_pending = false;
                    self.commit_into_chunk(
                        chunk_lines,
                        current_line_touched,
                        has_differential_timer_tick,
                    );
                    self.last_cup_col = next_col;
                    self.current_line_midline = next_col.map_or(true, |c| c > 1);
                } else {
                    self.last_cup_col = next_col;
                }
            }
            // Erase in Line (EL): `\x1b[2K` or `\r\x1b[K` clears the active line;
            // mid-line `\x1b[K` only clears cells from cursor to EOL (not a full-line wipe).
            'K' => {
                let at_col_one = self.cr_pending
                    || (!self.current_line_midline
                        && self
                            .last_cup_col
                            .map_or(self.current_line.is_empty(), |c| c <= 1));
                let full_line_erase =
                    params == "2" || ((params.is_empty() || params == "0") && at_col_one);
                if full_line_erase {
                    *had_erase = true;
                }
                if params == "2" || (self.cr_pending && (params.is_empty() || params == "0")) {
                    self.current_line.clear();
                    self.cr_pending = false;
                    self.current_line_midline = self.last_cup_col.is_some_and(|c| c > 1);
                    *current_line_touched = false;
                }
            }
            // Cursor Horizontal Absolute (CHA `G`) & Horizontal Position Absolute (HPA `` ` ``):
            // col 1 acts like `\r`; col > 1 positions a mid-line differential patch.
            'G' | '`' => {
                let col = if params.is_empty() {
                    1u16
                } else {
                    params.parse::<u16>().unwrap_or(1).max(1)
                };
                if col <= 1 {
                    self.cr_pending = true;
                    self.last_cup_col = Some(1);
                } else {
                    let should_split = self.cr_pending
                        || self.current_line.is_empty()
                        || !*current_line_touched
                        || self.last_cup_col.is_some_and(|cur| {
                            col < cur || col > cur.saturating_add(1)
                        });
                    if should_split {
                        if self.cr_pending {
                            self.current_line.clear();
                            self.cr_pending = false;
                        } else {
                            self.commit_into_chunk(
                                chunk_lines,
                                current_line_touched,
                                has_differential_timer_tick,
                            );
                        }
                        *current_line_touched = false;
                        self.last_cup_col = Some(col);
                        self.current_line_midline = true;
                    } else {
                        if !self.current_line.is_empty()
                            && !self.current_line.ends_with(' ')
                            && self.last_cup_col.is_some_and(|cur| col > cur)
                        {
                            self.current_line.push(' ');
                            *current_line_touched = true;
                        }
                        self.last_cup_col = Some(col);
                    }
                }
            }
            // Erase in Display (ED): marks current line replaceable on full clear and records erase.
            'J' => {
                if params.is_empty() || params == "0" || params == "2" || params == "3" {
                    *had_erase = true;
                }
                if params == "2" || params == "3" {
                    self.cr_pending = true;
                }
            }
            // Cursor Up / Down (CUU `A`, CUD `B`) preserve horizontal column while committing row.
            'A' | 'B' => {
                let was_past_col1 = self
                    .last_cup_col
                    .map_or(!self.cr_pending && !self.current_line.is_empty(), |c| c > 1);
                self.cr_pending = false;
                self.commit_into_chunk(
                    chunk_lines,
                    current_line_touched,
                    has_differential_timer_tick,
                );
                self.last_cup_row = None;
                self.current_line_midline = was_past_col1;
            }
            // Cursor Next / Previous Line (CNL `E`, CPL `F`) commit row and move to column 1.
            'E' | 'F' => {
                self.cr_pending = false;
                self.commit_into_chunk(
                    chunk_lines,
                    current_line_touched,
                    has_differential_timer_tick,
                );
                self.last_cup_row = None;
                self.last_cup_col = Some(1);
                self.current_line_midline = false;
            }
            // Vertical Position Absolute (VPA `d`) moves to target row, preserving column.
            'd' => {
                let row = if params.is_empty() {
                    Some(1u16)
                } else {
                    params.parse::<u16>().ok().map(|r| r.max(1))
                };
                if row != self.last_cup_row || !*current_line_touched {
                    let was_past_col1 = self
                        .last_cup_col
                        .map_or(!self.cr_pending && !self.current_line.is_empty(), |c| c > 1);
                    self.cr_pending = false;
                    self.commit_into_chunk(
                        chunk_lines,
                        current_line_touched,
                        has_differential_timer_tick,
                    );
                    self.last_cup_row = row;
                    self.current_line_midline = was_past_col1;
                }
            }
            // SCORC (Restore Cursor `\x1b[u`): isolate any prior mid-line differential patch.
            'u' => {
                if self.current_line_midline {
                    self.cr_pending = false;
                    self.commit_into_chunk(
                        chunk_lines,
                        current_line_touched,
                        has_differential_timer_tick,
                    );
                    self.last_cup_row = None;
                    self.last_cup_col = None;
                }
            }
            // Cursor Position (CUP `row;colH` / `f`) in full-screen TUIs:
            'H' | 'f' => {
                let mut parts = params.split(';');
                let row = parts
                    .next()
                    .and_then(|s| {
                        if s.is_empty() {
                            Some(1u16)
                        } else {
                            s.parse::<u16>().ok()
                        }
                    })
                    .map(|r| r.max(1));
                let col = parts
                    .next()
                    .and_then(|s| {
                        if s.is_empty() {
                            Some(1u16)
                        } else {
                            s.parse::<u16>().ok()
                        }
                    })
                    .map(|c| c.max(1))
                    .or(Some(1u16));
                let same_row_jump = row == self.last_cup_row
                    && col.is_some_and(|c| {
                        if !*current_line_touched {
                            c > 1
                                || self.current_line_midline
                                || self.last_cup_col.is_some_and(|cur| {
                                    c < cur || c > cur.saturating_add(1)
                                })
                        } else {
                            self.last_cup_col.is_some_and(|cur| {
                                c < cur
                                    || (c > cur.saturating_add(1)
                                        && sanitize_preview_line(&self.current_line).is_none())
                                    || (c > cur.saturating_add(2)
                                        && self.current_line_is_empty_or_chrome_or_timer())
                            })
                        }
                    });
                if row != self.last_cup_row || same_row_jump {
                    self.cr_pending = false;
                    self.commit_into_chunk(
                        chunk_lines,
                        current_line_touched,
                        has_differential_timer_tick,
                    );
                    self.last_cup_row = row;
                    self.last_cup_col = col;
                    self.current_line_midline = col.is_some_and(|c| c > 1);
                } else {
                    if !self.current_line.is_empty()
                        && !self.current_line.ends_with(' ')
                        && col.is_some_and(|c| self.last_cup_col.is_some_and(|cur| c > cur))
                    {
                        self.current_line.push(' ');
                        *current_line_touched = true;
                    }
                    if self.current_line.is_empty() {
                        self.current_line_midline = col.is_some_and(|c| c > 1);
                    }
                    self.last_cup_col = col;
                }
            }
            _ => {}
        }
    }

    fn commit_current_line(&mut self) -> Option<(String, bool)> {
        let was_midline = self.current_line_midline;
        self.current_line_midline = false;
        let raw = std::mem::take(&mut self.current_line);
        let clean = sanitize_preview_line(&raw)?;
        let is_timer = is_differential_timer_tick_line(&clean)
            || (was_midline && is_midline_differential_timer_fragment(&clean));
        if is_timer {
            return Some((clean, true));
        }
        let char_len = clean.chars().count();
        self.completed_chars += char_len;
        self.completed_lines.push_back(clean.clone());
        while self.completed_lines.len() > 1
            && (self.completed_chars > ROLLING_TAIL_MAX_CHARS || self.completed_lines.len() > 12)
        {
            if let Some(removed) = self.completed_lines.pop_front() {
                self.completed_chars = self.completed_chars.saturating_sub(removed.chars().count());
            }
        }
        Some((clean, false))
    }

    fn extract_last_line(&self) -> Option<String> {
        if let Some(current) = sanitize_preview_line(&self.current_line) {
            if !self.is_current_line_timer_tick(&current) {
                return Some(current);
            }
        }
        self.completed_lines.back().cloned()
    }

    fn recent_visible_lines(&self, limit: usize) -> Vec<String> {
        if limit == 0 {
            return Vec::new();
        }
        let current = sanitize_preview_line(&self.current_line)
            .filter(|cur| !self.is_current_line_timer_tick(cur));
        let from_completed = limit.saturating_sub(usize::from(current.is_some()));
        let skip = self.completed_lines.len().saturating_sub(from_completed);
        let mut lines: Vec<String> = self
            .completed_lines
            .iter()
            .skip(skip)
            .cloned()
            .collect();
        if let Some(cur) = current {
            lines.push(cur);
        }
        lines
    }

    #[cfg(test)]
    pub(super) fn rolling_tail_text(&self) -> String {
        let mut lines: Vec<String> = self.completed_lines.iter().cloned().collect();
        if let Some(cur) = sanitize_preview_line(&self.current_line)
            .filter(|cur| !self.is_current_line_timer_tick(cur))
        {
            lines.push(cur);
        }
        lines.join("\n")
    }
}

/// Strip ANSI/OSC sequences from a byte slice into clean newline-separated visible text
/// without rolling-tail or 120-char preview truncation, returning `(stripped_text, detected_attention_bell)`.
pub fn strip_ansi_to_plain_text(bytes: &[u8]) -> (String, bool) {
    let text = String::from_utf8_lossy(bytes);
    let mut out = String::with_capacity(text.len());
    let mut state = AnsiParseState::Ground;
    let mut bell = false;
    for ch in text.chars() {
        state = match state {
            AnsiParseState::Ground => match ch {
                '\x1b' => AnsiParseState::Esc,
                '\x07' => {
                    bell = true;
                    AnsiParseState::Ground
                }
                '\n' => {
                    out.push('\n');
                    AnsiParseState::Ground
                }
                '\r' => AnsiParseState::Ground,
                '\t' => {
                    out.push(' ');
                    AnsiParseState::Ground
                }
                c if c.is_control() => AnsiParseState::Ground,
                c => {
                    out.push(c);
                    AnsiParseState::Ground
                }
            },
            AnsiParseState::Esc => match ch {
                '[' => AnsiParseState::Csi {
                    params: String::new(),
                },
                ']' => AnsiParseState::Osc {
                    buf: String::new(),
                    esc_seen: false,
                    len: 0,
                },
                'P' | '_' | '^' | 'X' => AnsiParseState::StString {
                    esc_seen: false,
                    len: 0,
                },
                c if ('\x20'..='\x2f').contains(&c) => AnsiParseState::EscIntermediate,
                _ => AnsiParseState::Ground,
            },
            AnsiParseState::EscIntermediate => {
                if ('\x20'..='\x2f').contains(&ch) {
                    AnsiParseState::EscIntermediate
                } else {
                    AnsiParseState::Ground
                }
            }
            AnsiParseState::Csi { mut params } => {
                if ('\x20'..='\x3f').contains(&ch) {
                    if params.len() < 32 {
                        params.push(ch);
                    }
                    AnsiParseState::Csi { params }
                } else if ('\x40'..='\x7e').contains(&ch) {
                    if ch == 'C' && !out.ends_with(' ') && !out.ends_with('\n') && !out.is_empty() {
                        out.push(' ');
                    } else if matches!(ch, 'B' | 'E' | 'H' | 'f') && !out.ends_with('\n') && !out.is_empty() {
                        out.push('\n');
                    }
                    AnsiParseState::Ground
                } else if ch == '\x1b' {
                    AnsiParseState::Esc
                } else {
                    AnsiParseState::Ground
                }
            }
            AnsiParseState::Osc {
                mut buf,
                esc_seen,
                len,
            } => {
                if esc_seen {
                    if ch == '\\' {
                        if is_attention_osc_payload(&buf) {
                            bell = true;
                        }
                        AnsiParseState::Ground
                    } else if ch == '[' {
                        AnsiParseState::Csi {
                            params: String::new(),
                        }
                    } else {
                        AnsiParseState::Ground
                    }
                } else if ch == '\x07' || ch == '\u{009c}' {
                    if is_attention_osc_payload(&buf) {
                        bell = true;
                    }
                    AnsiParseState::Ground
                } else if ch == '\x1b' {
                    AnsiParseState::Osc {
                        buf,
                        esc_seen: true,
                        len,
                    }
                } else if len >= 2 * 1024 * 1024 {
                    AnsiParseState::Ground
                } else {
                    if buf.len() < 256 && !ch.is_control() {
                        buf.push(ch);
                    }
                    AnsiParseState::Osc {
                        buf,
                        esc_seen: false,
                        len: len + ch.len_utf8(),
                    }
                }
            }
            AnsiParseState::StString { esc_seen, len } => {
                if (esc_seen && ch == '\\')
                    || ch == '\x07'
                    || ch == '\u{009c}'
                    || len >= 2 * 1024 * 1024
                {
                    AnsiParseState::Ground
                } else if ch == '\x1b' {
                    AnsiParseState::StString {
                        esc_seen: true,
                        len,
                    }
                } else {
                    AnsiParseState::StString {
                        esc_seen: false,
                        len: len + ch.len_utf8(),
                    }
                }
            }
        };
    }
    (out, bell)
}

