//! Rust client VT engine wrapping `alacritty_terminal::Term` + `vte::ansi::Processor`.

use crate::native_terminal::ffi::{
    NativeTerminalCell, OwnedRenderFrame, CELL_FLAG_BOLD, CELL_FLAG_DIM, CELL_FLAG_DOUBLE_UNDERLINE,
    CELL_FLAG_ITALIC, CELL_FLAG_LINK_HOVER, CELL_FLAG_SEARCH_CURRENT, CELL_FLAG_SEARCH_MATCH,
    CELL_FLAG_SELECTED, CELL_FLAG_STRIKETHROUGH, CELL_FLAG_UNDERCURL, CELL_FLAG_UNDERLINE,
    CELL_FLAG_WIDE, CELL_FLAG_WIDE_SPACER, CURSOR_SHAPE_BEAM, CURSOR_SHAPE_BLOCK,
    CURSOR_SHAPE_HIDDEN, CURSOR_SHAPE_HOLLOW_BLOCK, CURSOR_SHAPE_UNDERLINE,
};
use crate::native_terminal::links::{detect_link_at_viewport, DetectedLink};
use crate::native_terminal::palette::{dim_rgba, rgb_to_rgba, TerminalPalette, ThemeKind};
use crate::native_terminal::search::{SearchCellState, SearchState};
use crate::native_terminal::selection::{self, SelectionKind};
use alacritty_terminal::event::{Event, EventListener};
use alacritty_terminal::grid::{Dimensions, Scroll};
use alacritty_terminal::index::{Column, Line, Point};
use alacritty_terminal::term::cell::Flags;
use alacritty_terminal::term::{point_to_viewport, Config, Osc52, Term, TermMode};
use alacritty_terminal::vte::ansi::{CursorShape, Handler, Processor};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const DEFAULT_SCROLLING_HISTORY: usize = 10_000;
pub const MAX_OSC52_CLIPBOARD_BYTES: usize = 1024 * 1024;
/// Minimum interval between automatic search recomputes during high-rate PTY output floods
/// so an open search bar never scans 10,000 scrollback rows thousands of times per second.
pub const SEARCH_RECOMPUTE_MIN_INTERVAL: Duration = Duration::from_millis(150);

#[derive(Debug, Clone, Copy)]
pub struct GridSize {
    pub cols: usize,
    pub rows: usize,
}

impl Dimensions for GridSize {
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

#[derive(Debug, Default)]
pub struct FeedEvents {
    pub pty_writes: Vec<String>,
    pub clipboard_writes: Vec<String>,
    pub title: Option<String>,
    pub bell: bool,
    pub had_output: bool,
}

#[derive(Clone, Default)]
struct CollectedEvents {
    pty_writes: Vec<String>,
    clipboard_writes: Vec<String>,
    color_requests: Vec<(usize, Arc<dyn Fn(alacritty_terminal::vte::ansi::Rgb) -> String + Sync + Send>)>,
    title: Option<String>,
    bell: bool,
}

impl std::fmt::Debug for CollectedEvents {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CollectedEvents")
            .field("pty_writes", &self.pty_writes.len())
            .field("clipboard_writes", &self.clipboard_writes.len())
            .field("color_requests", &self.color_requests.len())
            .field("title", &self.title)
            .field("bell", &self.bell)
            .finish()
    }
}

#[derive(Clone, Default)]
pub struct TerminalEventCollector {
    inner: Arc<Mutex<CollectedEvents>>,
}

impl EventListener for TerminalEventCollector {
    fn send_event(&self, event: Event) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        match event {
            Event::PtyWrite(data) => {
                guard.pty_writes.push(data);
            }
            Event::ClipboardStore(_, text) => {
                // Strictly write-only OSC 52 with 1 MiB cap.
                if !text.is_empty() && text.len() <= MAX_OSC52_CLIPBOARD_BYTES {
                    guard.clipboard_writes.push(text);
                }
            }
            Event::ClipboardLoad(_, _) => {
                // Security guardrail: NEVER allow PTY to read the macOS clipboard via OSC 52.
            }
            Event::ColorRequest(index, formatter) => {
                guard.color_requests.push((index, formatter));
            }
            Event::Title(title) => {
                guard.title = Some(title);
            }
            Event::ResetTitle => {
                guard.title = Some(String::new());
            }
            Event::Bell => {
                guard.bell = true;
            }
            Event::TextAreaSizeRequest(_)
            | Event::MouseCursorDirty
            | Event::CursorBlinkingChange
            | Event::Wakeup
            | Event::Exit
            | Event::ChildExit(_) => {}
        }
    }
}

pub struct TerminalGrid {
    term: Term<TerminalEventCollector>,
    collector: TerminalEventCollector,
    processor: Processor,
    theme: ThemeKind,
    cols: usize,
    rows: usize,
    has_new_output_while_scrolled_up: bool,
    search: SearchState,
    search_dirty: bool,
    last_search_recompute_at: Option<Instant>,
    hover_link: Option<DetectedLink>,
}

impl TerminalGrid {
    pub fn new(cols: usize, rows: usize, theme: ThemeKind) -> Self {
        let cols = cols.max(2);
        let rows = rows.max(1);
        let collector = TerminalEventCollector::default();
        let config = Config {
            scrolling_history: DEFAULT_SCROLLING_HISTORY,
            kitty_keyboard: true,
            osc52: Osc52::OnlyCopy,
            ..Config::default()
        };
        let size = GridSize { cols, rows };
        let mut term = Term::new(config, &size, collector.clone());
        term.is_focused = true;
        Self {
            term,
            collector,
            processor: Processor::new(),
            theme,
            cols,
            rows,
            has_new_output_while_scrolled_up: false,
            search: SearchState::default(),
            search_dirty: false,
            last_search_recompute_at: None,
            hover_link: None,
        }
    }

    /// Flush any `?2026h` synchronized update buffer whose 150ms safety deadline has expired
    /// so an unclosed BSU frame from a TUI can never freeze the native Metal viewport.
    pub fn flush_expired_sync(&mut self) -> bool {
        if let Some(deadline) = self.processor.sync_timeout().sync_timeout() {
            if Instant::now() >= deadline {
                self.processor.stop_sync(&mut self.term);
                return true;
            }
        }
        false
    }

    /// Feed raw PTY output bytes into the VT parser and collect emitted events
    /// (PTY protocol replies such as Kitty `? u`, DA1/DSR, OSC color replies, OSC 52 writes).
    pub fn feed(&mut self, bytes: &[u8]) -> FeedEvents {
        self.feed_at(bytes, Instant::now())
    }

    /// Timestamped variant of [`Self::feed`] for deterministic search-throttle tests.
    pub fn feed_at(&mut self, bytes: &[u8], now: Instant) -> FeedEvents {
        let was_scrolled_up = self.term.grid().display_offset() > 0 && !self.is_alt_screen();
        let flushed_sync = self.flush_expired_sync();
        if !bytes.is_empty() {
            self.processor.advance(&mut self.term, bytes);
        }

        let mut drained = {
            let mut guard = self.collector.inner.lock().unwrap_or_else(|e| e.into_inner());
            std::mem::take(&mut *guard)
        };

        // Resolve any OSC 4/10/11/12 color queries using the active theme palette so CLI tools
        // (Neovim, Claude Code, Codex, delta) accurately detect light/dark backgrounds.
        if !drained.color_requests.is_empty() {
            let palette = TerminalPalette::for_theme(self.theme);
            let overrides = self.term.colors();
            for (index, formatter) in drained.color_requests.drain(..) {
                let rgb = palette.resolve_color_index(index, overrides);
                drained.pty_writes.push(formatter(rgb));
            }
        }

        let had_output = !bytes.is_empty() || flushed_sync;
        if self.is_alt_screen() || self.term.grid().display_offset() == 0 {
            self.has_new_output_while_scrolled_up = false;
        } else if was_scrolled_up && had_output {
            self.has_new_output_while_scrolled_up = true;
        }

        if self.search.open && !self.search.query.is_empty() && had_output {
            self.search_dirty = true;
            let due = self.last_search_recompute_at.is_none_or(|prev| {
                now.saturating_duration_since(prev) >= SEARCH_RECOMPUTE_MIN_INTERVAL
            });
            if due {
                self.search.recompute(&mut self.term, false);
                self.search_dirty = false;
                self.last_search_recompute_at = Some(now);
            }
        }

        FeedEvents {
            pty_writes: drained.pty_writes,
            clipboard_writes: drained.clipboard_writes,
            title: drained.title,
            bell: drained.bell,
            had_output,
        }
    }

    pub fn is_search_dirty(&self) -> bool {
        self.search_dirty && self.search.open && !self.search.query.is_empty()
    }

    /// Remaining delay before a deferred search recompute becomes due.
    pub fn search_recompute_remaining(&self, now: Instant) -> Duration {
        if !self.is_search_dirty() {
            return Duration::ZERO;
        }
        match self.last_search_recompute_at {
            None => Duration::ZERO,
            Some(prev) => {
                SEARCH_RECOMPUTE_MIN_INTERVAL.saturating_sub(now.saturating_duration_since(prev))
            }
        }
    }

    /// Recompute deferred search matches if dirty and [`SEARCH_RECOMPUTE_MIN_INTERVAL`] has elapsed.
    pub fn flush_search_if_due(&mut self) -> bool {
        self.flush_search_if_due_at(Instant::now())
    }

    /// Timestamped variant of [`Self::flush_search_if_due`].
    pub fn flush_search_if_due_at(&mut self, now: Instant) -> bool {
        if !self.search_dirty {
            return false;
        }
        if !self.search.open || self.search.query.is_empty() {
            self.search_dirty = false;
            return false;
        }
        let due = self.last_search_recompute_at.is_none_or(|prev| {
            now.saturating_duration_since(prev) >= SEARCH_RECOMPUTE_MIN_INTERVAL
        });
        if !due {
            return false;
        }
        self.search.recompute(&mut self.term, false);
        self.search_dirty = false;
        self.last_search_recompute_at = Some(now);
        true
    }

    /// Immediately recompute deferred search matches (used for explicit user actions such as
    /// stepping to next/previous match).
    pub fn flush_search_now(&mut self) -> bool {
        if !self.search_dirty {
            return false;
        }
        if !self.search.open || self.search.query.is_empty() {
            self.search_dirty = false;
            return false;
        }
        self.search.recompute(&mut self.term, false);
        self.search_dirty = false;
        self.last_search_recompute_at = Some(Instant::now());
        true
    }

    pub fn reset(&mut self) {
        self.term.reset_state();
        self.processor = Processor::new();
        self.has_new_output_while_scrolled_up = false;
        self.hover_link = None;
        self.search_dirty = false;
        if self.search.open && !self.search.query.is_empty() {
            self.search.recompute(&mut self.term, false);
            self.last_search_recompute_at = Some(Instant::now());
        } else {
            self.last_search_recompute_at = None;
        }
        let mut guard = self.collector.inner.lock().unwrap_or_else(|e| e.into_inner());
        *guard = CollectedEvents::default();
    }

    pub fn clear_scrollback_and_screen(&mut self) {
        self.term.clear_screen(alacritty_terminal::vte::ansi::ClearMode::Saved);
        self.term.clear_screen(alacritty_terminal::vte::ansi::ClearMode::All);
        self.term.goto(0, 0);
        self.term.scroll_display(Scroll::Bottom);
        self.has_new_output_while_scrolled_up = false;
        self.hover_link = None;
        self.search_dirty = false;
        if self.search.open && !self.search.query.is_empty() {
            self.search.recompute(&mut self.term, false);
            self.last_search_recompute_at = Some(Instant::now());
        } else {
            self.last_search_recompute_at = None;
        }
    }

    pub fn resize(&mut self, cols: usize, rows: usize) -> bool {
        let cols = cols.max(2);
        let rows = rows.max(1);
        self.flush_expired_sync();
        if cols == self.cols && rows == self.rows {
            return false;
        }
        self.cols = cols;
        self.rows = rows;
        self.term.resize(GridSize { cols, rows });
        self.hover_link = None;
        self.search_dirty = false;
        if self.search.open && !self.search.query.is_empty() {
            self.search.recompute(&mut self.term, false);
            self.last_search_recompute_at = Some(Instant::now());
        }
        true
    }

    pub fn cols(&self) -> usize {
        self.cols
    }

    pub fn rows(&self) -> usize {
        self.rows
    }

    pub fn theme(&self) -> ThemeKind {
        self.theme
    }

    pub fn set_theme(&mut self, theme: ThemeKind) {
        self.theme = theme;
    }

    pub fn set_focused(&mut self, focused: bool) -> Option<Vec<u8>> {
        let changed = self.term.is_focused != focused;
        self.term.is_focused = focused;
        if changed && self.term.mode().contains(TermMode::FOCUS_IN_OUT) {
            Some(if focused {
                b"\x1b[I".to_vec()
            } else {
                b"\x1b[O".to_vec()
            })
        } else {
            None
        }
    }

    pub fn is_focused(&self) -> bool {
        self.term.is_focused
    }

    pub fn mode(&self) -> TermMode {
        *self.term.mode()
    }

    pub fn is_alt_screen(&self) -> bool {
        self.term.mode().contains(TermMode::ALT_SCREEN)
    }

    pub fn is_bracketed_paste(&self) -> bool {
        self.term.mode().contains(TermMode::BRACKETED_PASTE)
    }

    pub fn is_app_cursor(&self) -> bool {
        self.term.mode().contains(TermMode::APP_CURSOR)
    }

    /// Returns the active Kitty keyboard protocol flags bitmask (0..31).
    pub fn kitty_keyboard_flags(&self) -> u8 {
        let m = *self.term.mode();
        let mut flags = 0u8;
        if m.contains(TermMode::DISAMBIGUATE_ESC_CODES) {
            flags |= 1 << 0;
        }
        if m.contains(TermMode::REPORT_EVENT_TYPES) {
            flags |= 1 << 1;
        }
        if m.contains(TermMode::REPORT_ALTERNATE_KEYS) {
            flags |= 1 << 2;
        }
        if m.contains(TermMode::REPORT_ALL_KEYS_AS_ESC) {
            flags |= 1 << 3;
        }
        if m.contains(TermMode::REPORT_ASSOCIATED_TEXT) {
            flags |= 1 << 4;
        }
        flags
    }

    pub fn display_offset(&self) -> usize {
        self.term.grid().display_offset()
    }

    pub fn history_size(&self) -> usize {
        self.term.history_size()
    }

    pub fn has_new_output(&self) -> bool {
        self.has_new_output_while_scrolled_up && self.display_offset() > 0 && !self.is_alt_screen()
    }

    /// Scroll viewport by `delta_lines` (positive = scroll up into history, negative = scroll down toward live bottom).
    pub fn scroll_lines(&mut self, delta_lines: i32) {
        if delta_lines == 0 {
            return;
        }
        self.term.scroll_display(Scroll::Delta(delta_lines));
        if self.term.grid().display_offset() == 0 {
            self.has_new_output_while_scrolled_up = false;
        }
    }

    pub fn scroll_to_bottom(&mut self) {
        self.term.scroll_display(Scroll::Bottom);
        self.has_new_output_while_scrolled_up = false;
    }

    // --- Selection ---

    pub fn start_selection(
        &mut self,
        viewport_col: usize,
        viewport_row: usize,
        side_right: bool,
        kind: SelectionKind,
    ) {
        selection::start_selection(&mut self.term, viewport_col, viewport_row, side_right, kind);
    }

    pub fn update_selection(
        &mut self,
        viewport_col: usize,
        viewport_row: usize,
        side_right: bool,
    ) {
        selection::update_selection(&mut self.term, viewport_col, viewport_row, side_right);
    }

    pub fn clear_selection(&mut self) {
        selection::clear_selection(&mut self.term);
    }

    pub fn selected_text(&self) -> Option<String> {
        selection::selected_text(&self.term)
    }

    pub fn has_selection(&self) -> bool {
        selection::has_selection(&self.term)
    }

    // --- Incremental Search ---

    pub fn open_search(&mut self) {
        self.search.open_bar();
    }

    pub fn close_search(&mut self) {
        self.search.close();
        self.search_dirty = false;
        self.last_search_recompute_at = None;
    }

    pub fn is_search_open(&self) -> bool {
        self.search.open
    }

    pub fn set_search_query(&mut self, query: &str) -> bool {
        self.search.open = true;
        let found = self.search.set_query(&mut self.term, query);
        self.search_dirty = false;
        self.last_search_recompute_at = (!query.is_empty()).then(Instant::now);
        if self.term.grid().display_offset() == 0 {
            self.has_new_output_while_scrolled_up = false;
        }
        found
    }

    pub fn search_next(&mut self) -> bool {
        self.flush_search_now();
        let found = self.search.next_match(&mut self.term).is_some();
        if self.term.grid().display_offset() == 0 {
            self.has_new_output_while_scrolled_up = false;
        }
        found
    }

    pub fn search_prev(&mut self) -> bool {
        self.flush_search_now();
        let found = self.search.prev_match(&mut self.term).is_some();
        if self.term.grid().display_offset() == 0 {
            self.has_new_output_while_scrolled_up = false;
        }
        found
    }

    pub fn search_match_count(&self) -> usize {
        self.search.match_count()
    }

    pub fn search_current_index_one_based(&self) -> usize {
        self.search.current_index_one_based()
    }

    // --- Hover / Clickable Links ---

    pub fn detect_link_at(&self, viewport_col: usize, viewport_row: usize) -> Option<DetectedLink> {
        detect_link_at_viewport(&self.term, viewport_col, viewport_row)
    }

    pub fn update_hover_link(
        &mut self,
        viewport_col: usize,
        viewport_row: usize,
        cmd_down: bool,
    ) -> bool {
        self.update_hover_link_checked(viewport_col, viewport_row, cmd_down)
            .0
    }

    /// Update hovered link state and return `(is_hovering_link, visual_state_changed)`.
    pub fn update_hover_link_checked(
        &mut self,
        viewport_col: usize,
        viewport_row: usize,
        cmd_down: bool,
    ) -> (bool, bool) {
        if !cmd_down {
            let changed = self.hover_link.take().is_some();
            return (false, changed);
        }
        let detected = detect_link_at_viewport(&self.term, viewport_col, viewport_row);
        let has_link = detected.is_some();
        let changed = self.hover_link != detected;
        self.hover_link = detected;
        (has_link, changed)
    }

    pub fn clear_hover_link(&mut self) {
        self.hover_link = None;
    }

    pub fn term(&self) -> &Term<TerminalEventCollector> {
        &self.term
    }

    /// Counts visible viewport rows that contain at least one non-space character,
    /// zero-width combining glyph, non-default background, or inverse-video cell.
    /// Used to detect post-resize blank or sparse transitional frames (e.g. Ink/React TUIs
    /// emitting a 1-line footer before repainting the full viewport).
    pub fn visible_non_blank_row_count(&self) -> usize {
        let content = self.term.renderable_content();
        let display_offset = content.display_offset as i32;
        let grid = self.term.grid();
        let default_bg = alacritty_terminal::vte::ansi::Color::Named(
            alacritty_terminal::vte::ansi::NamedColor::Background,
        );

        let mut non_blank_rows = 0usize;
        for row in 0..self.rows {
            let line = Line(row as i32 - display_offset);
            let grid_row = &grid[line];
            for col in 0..self.cols {
                let cell = &grid_row[Column(col)];
                let has_char = cell.c != ' ' && cell.c != '\0';
                let has_zw = cell.zerowidth().is_some_and(|zw| !zw.is_empty());
                let has_bg = cell.bg != default_bg || cell.flags.contains(Flags::INVERSE);
                if has_char || has_zw || has_bg {
                    non_blank_rows += 1;
                    break;
                }
            }
        }
        non_blank_rows
    }

    /// Returns `true` when every visible viewport cell is space/empty with default background.
    /// Used to detect post-resize `\x1b[2J` clear-screen frames before a TUI finishes repainting.
    pub fn is_visible_screen_blank(&self) -> bool {
        self.visible_non_blank_row_count() == 0
    }

    /// Build a flat C-ABI render snapshot for the Metal GPU renderer.
    pub fn build_render_frame(&self) -> OwnedRenderFrame {
        let palette = TerminalPalette::for_theme(self.theme);
        let content = self.term.renderable_content();
        let cols = self.cols;
        let rows = self.rows;
        let total = cols * rows;

        let default_fg = rgb_to_rgba(palette.foreground);
        let default_bg = rgb_to_rgba(palette.background);

        let mut cells = vec![
            NativeTerminalCell {
                codepoint: ' ' as u32,
                extra_offset: 0,
                extra_len: 0,
                flags: 0,
                fg_rgba: default_fg,
                bg_rgba: default_bg,
            };
            total
        ];
        let mut extra_utf8: Vec<u8> = Vec::new();

        let display_offset = content.display_offset;
        let selection_range = content.selection;
        let colors = content.colors;
        let grid = self.term.grid();

        for row in 0..rows {
            let line = Line(row as i32 - display_offset as i32);
            let grid_row = &grid[line];
            let row_base = row * cols;

            for col in 0..cols {
                let cell = &grid_row[Column(col)];
                let point = Point::new(line, Column(col));

                let mut fg_rgb = palette.resolve_color(cell.fg, colors);
                let mut bg_rgb = palette.resolve_color(cell.bg, colors);

                // Bold brightens standard ANSI 0..7 foreground colors in dark terminals if named.
                if cell.flags.contains(Flags::INVERSE) {
                    std::mem::swap(&mut fg_rgb, &mut bg_rgb);
                }

                let mut fg_rgba = rgb_to_rgba(fg_rgb);
                let bg_rgba = rgb_to_rgba(bg_rgb);

                if cell.flags.contains(Flags::DIM) {
                    fg_rgba = dim_rgba(fg_rgba);
                }
                if cell.flags.contains(Flags::HIDDEN) {
                    fg_rgba = bg_rgba;
                }

                let mut out_flags: u16 = 0;
                if cell.flags.contains(Flags::BOLD) {
                    out_flags |= CELL_FLAG_BOLD;
                }
                if cell.flags.contains(Flags::ITALIC) {
                    out_flags |= CELL_FLAG_ITALIC;
                }
                if cell.flags.contains(Flags::DOUBLE_UNDERLINE) {
                    out_flags |= CELL_FLAG_DOUBLE_UNDERLINE;
                } else if cell.flags.contains(Flags::UNDERCURL) {
                    out_flags |= CELL_FLAG_UNDERCURL;
                } else if cell.flags.intersects(Flags::ALL_UNDERLINES) {
                    out_flags |= CELL_FLAG_UNDERLINE;
                }
                if cell.flags.contains(Flags::STRIKEOUT) {
                    out_flags |= CELL_FLAG_STRIKETHROUGH;
                }
                if cell.flags.contains(Flags::DIM) {
                    out_flags |= CELL_FLAG_DIM;
                }
                if cell.flags.contains(Flags::WIDE_CHAR) {
                    out_flags |= CELL_FLAG_WIDE;
                }
                if cell
                    .flags
                    .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
                {
                    out_flags |= CELL_FLAG_WIDE_SPACER;
                }

                if let Some(sel) = selection_range {
                    if sel.contains(point)
                        || (cell.flags.contains(Flags::WIDE_CHAR)
                            && col + 1 < cols
                            && sel.contains(Point::new(line, Column(col + 1))))
                    {
                        out_flags |= CELL_FLAG_SELECTED;
                    }
                }

                match self.search.cell_state(point) {
                    SearchCellState::Current => out_flags |= CELL_FLAG_SEARCH_CURRENT,
                    SearchCellState::Match => out_flags |= CELL_FLAG_SEARCH_MATCH,
                    SearchCellState::None => {}
                }

                if self.hover_link.as_ref().is_some_and(|l| l.contains(point)) {
                    out_flags |= CELL_FLAG_LINK_HOVER;
                }

                let (extra_offset, extra_len) = match cell.zerowidth() {
                    Some(extra) if !extra.is_empty() => {
                        let start = extra_utf8.len();
                        let mut buf = [0u8; 4];
                        extra_utf8.extend_from_slice(cell.c.encode_utf8(&mut buf).as_bytes());
                        for &ec in extra {
                            extra_utf8.extend_from_slice(ec.encode_utf8(&mut buf).as_bytes());
                        }
                        let len = extra_utf8.len().saturating_sub(start);
                        if len <= u16::MAX as usize && start <= u32::MAX as usize {
                            (start as u32, len as u16)
                        } else {
                            (0, 0)
                        }
                    }
                    _ => (0, 0),
                };

                cells[row_base + col] = NativeTerminalCell {
                    codepoint: cell.c as u32,
                    extra_offset,
                    extra_len,
                    flags: out_flags,
                    fg_rgba,
                    bg_rgba,
                };
            }
        }

        let cursor_viewport = point_to_viewport(display_offset, content.cursor.point);
        let (cursor_col, cursor_row, cursor_visible, cursor_shape) = match cursor_viewport {
            Some(vp) if vp.line < rows && vp.column.0 < cols => {
                let shape = match content.cursor.shape {
                    CursorShape::Hidden => CURSOR_SHAPE_HIDDEN,
                    CursorShape::Block => {
                        if self.term.is_focused {
                            CURSOR_SHAPE_BLOCK
                        } else {
                            CURSOR_SHAPE_HOLLOW_BLOCK
                        }
                    }
                    CursorShape::Beam => CURSOR_SHAPE_BEAM,
                    CursorShape::Underline => CURSOR_SHAPE_UNDERLINE,
                    CursorShape::HollowBlock => CURSOR_SHAPE_HOLLOW_BLOCK,
                };
                (
                    vp.column.0 as u32,
                    vp.line as u32,
                    shape != CURSOR_SHAPE_HIDDEN,
                    shape,
                )
            }
            _ => (0, 0, false, CURSOR_SHAPE_HIDDEN),
        };

        OwnedRenderFrame {
            cells,
            extra_utf8,
            cols: cols as u32,
            rows: rows as u32,
            cursor_col,
            cursor_row,
            cursor_shape,
            cursor_visible,
            alt_screen: self.is_alt_screen(),
            has_new_output: self.has_new_output(),
            is_dark: self.theme.is_dark(),
            search_open: self.search.open,
            display_offset: display_offset as u32,
            history_size: self.history_size() as u32,
            bg_rgba: default_bg,
            fg_rgba: default_fg,
            cursor_rgba: rgb_to_rgba(palette.cursor),
            cursor_accent_rgba: rgb_to_rgba(palette.cursor_accent),
            selection_rgba: palette.selection_rgba,
            search_match_count: self.search.match_count() as u32,
            search_current_index: self.search.current_index_one_based() as u32,
        }
    }
}
