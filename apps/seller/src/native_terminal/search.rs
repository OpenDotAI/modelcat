//! Incremental case-insensitive scrollback + viewport search over `alacritty_terminal::Term`.

use alacritty_terminal::event::EventListener;
use alacritty_terminal::grid::Dimensions;
use alacritty_terminal::index::{Column, Line, Point};
use alacritty_terminal::term::cell::Flags;
use alacritty_terminal::term::Term;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SearchMatch {
    pub start: Point,
    pub end: Point,
}

impl SearchMatch {
    #[inline]
    pub fn contains(&self, point: Point) -> bool {
        point >= self.start && point <= self.end
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchCellState {
    None,
    Match,
    Current,
}

#[derive(Debug, Default, Clone)]
pub struct SearchState {
    pub open: bool,
    pub query: String,
    pub matches: Vec<SearchMatch>,
    pub current_index: Option<usize>,
}

impl SearchState {
    pub fn clear(&mut self) {
        self.query.clear();
        self.matches.clear();
        self.current_index = None;
    }

    pub fn close(&mut self) {
        self.open = false;
        self.clear();
    }

    pub fn open_bar(&mut self) {
        self.open = true;
    }

    /// Recomputes all matches for `query` across the full scrollback + viewport grid.
    /// Returns `true` if matches exist and scrolls the active match into view.
    pub fn set_query<T: EventListener>(&mut self, term: &mut Term<T>, query: &str) -> bool {
        self.query = query.to_string();
        self.recompute(term, true)
    }

    /// Refresh matches against current grid contents without forcing scroll unless `jump` is true.
    pub fn recompute<T: EventListener>(&mut self, term: &mut Term<T>, jump: bool) -> bool {
        self.matches.clear();
        if self.query.is_empty() {
            self.current_index = None;
            return false;
        }

        let needle = self.query.to_lowercase();
        let needle_chars: Vec<char> = needle.chars().collect();
        if needle_chars.is_empty() {
            self.current_index = None;
            return false;
        }

        let top = term.topmost_line().0;
        let bottom = term.bottommost_line().0;
        let cols = term.columns();
        let grid = term.grid();

        let mut logical_chars: Vec<char> = Vec::with_capacity(cols * 2);
        let mut char_points: Vec<(Point, Point)> = Vec::with_capacity(cols * 2);

        let mut row_idx = top;
        while row_idx <= bottom {
            logical_chars.clear();
            char_points.clear();

            loop {
                let line = Line(row_idx);
                let row = &grid[line];
                let mut col = 0usize;
                while col < cols {
                    let cell = &row[Column(col)];
                    if cell
                        .flags
                        .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
                    {
                        col += 1;
                        continue;
                    }
                    let start_pt = Point::new(line, Column(col));
                    let end_col = if cell.flags.contains(Flags::WIDE_CHAR) && col + 1 < cols {
                        col + 1
                    } else {
                        col
                    };
                    let end_pt = Point::new(line, Column(end_col));

                    for lc in cell.c.to_lowercase() {
                        logical_chars.push(lc);
                        char_points.push((start_pt, end_pt));
                    }
                    if let Some(extra) = cell.zerowidth() {
                        for &ec in extra {
                            for lc in ec.to_lowercase() {
                                logical_chars.push(lc);
                                char_points.push((start_pt, end_pt));
                            }
                        }
                    }
                    col += 1;
                }

                let wrapped = cols > 0 && row[Column(cols - 1)].flags.contains(Flags::WRAPLINE);
                if wrapped && row_idx < bottom {
                    row_idx += 1;
                } else {
                    break;
                }
            }

            // Scan logical line for all non-overlapping matches of `needle_chars`.
            if logical_chars.len() >= needle_chars.len() {
                let mut i = 0usize;
                let max_i = logical_chars.len() - needle_chars.len();
                while i <= max_i {
                    if logical_chars[i..i + needle_chars.len()] == needle_chars[..] {
                        let start = char_points[i].0;
                        let end = char_points[i + needle_chars.len() - 1].1;
                        self.matches.push(SearchMatch { start, end });
                        i += needle_chars.len();
                    } else {
                        i += 1;
                    }
                }
            }

            row_idx += 1;
        }

        if self.matches.is_empty() {
            self.current_index = None;
            return false;
        }

        if jump {
            // Prefer the last match visible in or above the current viewport (most recent output).
            let viewport_bottom_line =
                Line(term.screen_lines() as i32 - 1 - term.grid().display_offset() as i32);
            let idx = self
                .matches
                .iter()
                .rposition(|m| m.start.line <= viewport_bottom_line)
                .unwrap_or(self.matches.len() - 1);
            self.current_index = Some(idx);
            let target = self.matches[idx].start;
            term.scroll_to_point(target);
        } else if let Some(idx) = self.current_index {
            if idx >= self.matches.len() {
                self.current_index = Some(self.matches.len() - 1);
            }
        } else {
            self.current_index = Some(self.matches.len() - 1);
        }

        true
    }

    pub fn next_match<T: EventListener>(&mut self, term: &mut Term<T>) -> Option<SearchMatch> {
        if self.matches.is_empty() {
            return None;
        }
        let next = match self.current_index {
            Some(i) => (i + 1) % self.matches.len(),
            None => 0,
        };
        self.current_index = Some(next);
        let m = self.matches[next];
        term.scroll_to_point(m.start);
        Some(m)
    }

    pub fn prev_match<T: EventListener>(&mut self, term: &mut Term<T>) -> Option<SearchMatch> {
        if self.matches.is_empty() {
            return None;
        }
        let prev = match self.current_index {
            Some(0) | None => self.matches.len() - 1,
            Some(i) => i - 1,
        };
        self.current_index = Some(prev);
        let m = self.matches[prev];
        term.scroll_to_point(m.start);
        Some(m)
    }

    pub fn match_count(&self) -> usize {
        self.matches.len()
    }

    /// 1-based active match index for HUD display (`3/12`), or `0` if none.
    pub fn current_index_one_based(&self) -> usize {
        self.current_index.map_or(0, |i| i + 1)
    }

    /// Classify a grid point against current search matches.
    pub fn cell_state(&self, point: Point) -> SearchCellState {
        if self.matches.is_empty() {
            return SearchCellState::None;
        }
        if let Some(cur) = self.current_index {
            if let Some(m) = self.matches.get(cur) {
                if m.contains(point) {
                    return SearchCellState::Current;
                }
            }
        }
        // Binary search by `start` to keep per-cell lookup O(log M).
        let idx = self.matches.partition_point(|m| m.start <= point);
        if idx > 0 && self.matches[idx - 1].contains(point) {
            return SearchCellState::Match;
        }
        SearchCellState::None
    }
}
