//! Mouse selection helpers backed by `alacritty_terminal::selection::Selection`.

use alacritty_terminal::event::EventListener;
use alacritty_terminal::grid::Dimensions;
use alacritty_terminal::index::{Column, Point, Side};
use alacritty_terminal::selection::{Selection, SelectionType};
use alacritty_terminal::term::{viewport_to_point, Term};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SelectionKind {
    /// Character-by-character drag selection (single click).
    Simple,
    /// Word/semantic selection (double click).
    Semantic,
    /// Full line selection (triple click).
    Lines,
    /// Rectangular block selection (Option + drag).
    Block,
}

impl SelectionKind {
    pub fn from_click_count(click_count: u8, alt_held: bool) -> Self {
        if alt_held && click_count <= 1 {
            return Self::Block;
        }
        match click_count {
            2 => Self::Semantic,
            n if n >= 3 => Self::Lines,
            _ => Self::Simple,
        }
    }

    fn to_alacritty(self) -> SelectionType {
        match self {
            Self::Simple => SelectionType::Simple,
            Self::Semantic => SelectionType::Semantic,
            Self::Lines => SelectionType::Lines,
            Self::Block => SelectionType::Block,
        }
    }
}

pub fn viewport_cell_to_point<T>(
    term: &Term<T>,
    viewport_col: usize,
    viewport_row: usize,
) -> Point {
    let max_col = term.columns().saturating_sub(1);
    let max_row = term.screen_lines().saturating_sub(1);
    let clamped_col = viewport_col.min(max_col);
    let clamped_row = viewport_row.min(max_row);
    let display_offset = term.grid().display_offset();
    viewport_to_point(display_offset, Point::new(clamped_row, Column(clamped_col)))
}

pub fn start_selection<T: EventListener>(
    term: &mut Term<T>,
    viewport_col: usize,
    viewport_row: usize,
    side_right: bool,
    kind: SelectionKind,
) {
    let point = viewport_cell_to_point(term, viewport_col, viewport_row);
    let side = if side_right { Side::Right } else { Side::Left };
    let mut selection = Selection::new(kind.to_alacritty(), point, side);
    if matches!(kind, SelectionKind::Semantic | SelectionKind::Lines) {
        selection.include_all();
    }
    term.selection = Some(selection);
}

pub fn update_selection<T: EventListener>(
    term: &mut Term<T>,
    viewport_col: usize,
    viewport_row: usize,
    side_right: bool,
) {
    let point = viewport_cell_to_point(term, viewport_col, viewport_row);
    let side = if side_right { Side::Right } else { Side::Left };
    if let Some(selection) = term.selection.as_mut() {
        selection.update(point, side);
    }
}

pub fn clear_selection<T>(term: &mut Term<T>) {
    term.selection = None;
}

pub fn selected_text<T>(term: &Term<T>) -> Option<String> {
    term.selection_to_string().filter(|s| !s.is_empty())
}

pub fn has_selection<T>(term: &Term<T>) -> bool {
    term.selection
        .as_ref()
        .is_some_and(|sel| !sel.is_empty())
}
