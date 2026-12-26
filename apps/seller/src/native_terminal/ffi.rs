//! C-ABI structs and FFI bindings shared between Rust (`native_terminal`) and
//! macOS Objective-C Metal renderer (`src/native_terminal/macos/metal_terminal_bridge.h`).

use std::ffi::c_void;

// Cell attribute bitflags (must match metal_terminal_bridge.h MC_CELL_FLAG_* constants).
pub const CELL_FLAG_BOLD: u16 = 1 << 0;
pub const CELL_FLAG_ITALIC: u16 = 1 << 1;
pub const CELL_FLAG_UNDERLINE: u16 = 1 << 2;
pub const CELL_FLAG_STRIKETHROUGH: u16 = 1 << 3;
pub const CELL_FLAG_DIM: u16 = 1 << 4;
pub const CELL_FLAG_WIDE: u16 = 1 << 5;
pub const CELL_FLAG_WIDE_SPACER: u16 = 1 << 6;
pub const CELL_FLAG_SELECTED: u16 = 1 << 7;
pub const CELL_FLAG_SEARCH_MATCH: u16 = 1 << 8;
pub const CELL_FLAG_SEARCH_CURRENT: u16 = 1 << 9;
pub const CELL_FLAG_LINK_HOVER: u16 = 1 << 10;
pub const CELL_FLAG_DOUBLE_UNDERLINE: u16 = 1 << 11;
pub const CELL_FLAG_UNDERCURL: u16 = 1 << 12;

// Cursor shape enum values (must match MC_CURSOR_* constants).
pub const CURSOR_SHAPE_HIDDEN: u8 = 0;
pub const CURSOR_SHAPE_BLOCK: u8 = 1;
pub const CURSOR_SHAPE_BEAM: u8 = 2;
pub const CURSOR_SHAPE_UNDERLINE: u8 = 3;
pub const CURSOR_SHAPE_HOLLOW_BLOCK: u8 = 4;

// Mouse event kind values (must match MC_MOUSE_* constants).
pub const MOUSE_KIND_PRESS: u8 = 0;
pub const MOUSE_KIND_DRAG: u8 = 1;
pub const MOUSE_KIND_RELEASE: u8 = 2;
pub const MOUSE_KIND_MOVE: u8 = 3;

// Mouse button values.
pub const MOUSE_BTN_LEFT: u8 = 0;
pub const MOUSE_BTN_MIDDLE: u8 = 1;
pub const MOUSE_BTN_RIGHT: u8 = 2;

// Smart paste classification results (must match MC_PASTE_ACTION_* constants).
pub const PASTE_ACTION_NONE: u8 = 0;
pub const PASTE_ACTION_IMAGE_FILE: u8 = 1;
pub const PASTE_ACTION_IMAGE_DATA: u8 = 2;
pub const PASTE_ACTION_TEXT: u8 = 3;

#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NativeTerminalCell {
    pub codepoint: u32,
    pub extra_offset: u32,
    pub extra_len: u16,
    pub flags: u16,
    pub fg_rgba: u32,
    pub bg_rgba: u32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct NativeTerminalFrame {
    pub cells: *const NativeTerminalCell,
    pub cells_len: usize,
    pub extra_utf8: *const u8,
    pub extra_utf8_len: usize,
    pub cols: u32,
    pub rows: u32,
    pub cursor_col: u32,
    pub cursor_row: u32,
    pub cursor_shape: u8,
    pub cursor_visible: u8,
    pub alt_screen: u8,
    pub has_new_output: u8,
    pub is_dark: u8,
    pub search_open: u8,
    pub _pad: [u8; 2],
    pub display_offset: u32,
    pub history_size: u32,
    pub bg_rgba: u32,
    pub fg_rgba: u32,
    pub cursor_rgba: u32,
    pub cursor_accent_rgba: u32,
    pub selection_rgba: u32,
    pub search_match_count: u32,
    pub search_current_index: u32,
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct NativeShortcutBindingFfi {
    pub action_utf8: *const u8,
    pub action_len: usize,
    pub key_utf8: *const u8,
    pub key_len: usize,
    pub cmd: u8,
    pub ctrl: u8,
    pub alt: u8,
    pub shift: u8,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NativeCutoutRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct NativeTerminalCallbacks {
    pub on_text_input: Option<extern "C" fn(ctx: *mut c_void, utf8: *const u8, len: usize)>,
    pub on_key_event: Option<extern "C" fn(ctx: *mut c_void, special_key: u16, codepoint: u32, mods: u8)>,
    pub on_mouse_event: Option<
        extern "C" fn(
            ctx: *mut c_void,
            kind: u8,
            button: u8,
            col: u32,
            row: u32,
            click_count: u8,
            mods: u8,
            side_right: u8,
        ),
    >,
    pub on_scroll: Option<extern "C" fn(ctx: *mut c_void, delta_lines: i32, col: u32, row: u32, mods: u8)>,
    pub on_resize: Option<extern "C" fn(ctx: *mut c_void, cols: u32, rows: u32)>,
    pub on_focus: Option<extern "C" fn(ctx: *mut c_void, focused: u8)>,
    pub on_shortcut: Option<extern "C" fn(ctx: *mut c_void, action_utf8: *const u8, len: usize)>,
    pub on_copy_request: Option<extern "C" fn(ctx: *mut c_void)>,
    pub on_paste_text: Option<extern "C" fn(ctx: *mut c_void, utf8: *const u8, len: usize)>,
    pub on_paste_image: Option<extern "C" fn(ctx: *mut c_void, png_bytes: *const u8, len: usize)>,
    pub on_search_query: Option<extern "C" fn(ctx: *mut c_void, utf8: *const u8, len: usize)>,
    pub on_search_step: Option<extern "C" fn(ctx: *mut c_void, direction: i8)>,
    pub on_scroll_to_bottom: Option<extern "C" fn(ctx: *mut c_void)>,
    pub on_link_click: Option<extern "C" fn(ctx: *mut c_void, col: u32, row: u32)>,
    pub on_link_hover: Option<extern "C" fn(ctx: *mut c_void, col: u32, row: u32, cmd_down: u8) -> u8>,
    pub on_paste_peek_action:
        Option<extern "C" fn(ctx: *mut c_void, peek_id: u64, action_utf8: *const u8, len: usize)>,
    pub on_classify_paste: Option<
        extern "C" fn(
            ctx: *mut c_void,
            file_url_count: usize,
            single_file_url_utf8: *const u8,
            single_file_url_len: usize,
            has_image_data: u8,
            text_utf8: *const u8,
            text_len: usize,
        ) -> u8,
    >,
}

/// Owned snapshot backing a `NativeTerminalFrame` pointer safely during an FFI call.
#[derive(Debug, Clone)]
pub struct OwnedRenderFrame {
    pub cells: Vec<NativeTerminalCell>,
    pub extra_utf8: Vec<u8>,
    pub cols: u32,
    pub rows: u32,
    pub cursor_col: u32,
    pub cursor_row: u32,
    pub cursor_shape: u8,
    pub cursor_visible: bool,
    pub alt_screen: bool,
    pub has_new_output: bool,
    pub is_dark: bool,
    pub search_open: bool,
    pub display_offset: u32,
    pub history_size: u32,
    pub bg_rgba: u32,
    pub fg_rgba: u32,
    pub cursor_rgba: u32,
    pub cursor_accent_rgba: u32,
    pub selection_rgba: u32,
    pub search_match_count: u32,
    pub search_current_index: u32,
}

impl OwnedRenderFrame {
    pub fn as_ffi(&self) -> NativeTerminalFrame {
        NativeTerminalFrame {
            cells: self.cells.as_ptr(),
            cells_len: self.cells.len(),
            extra_utf8: self.extra_utf8.as_ptr(),
            extra_utf8_len: self.extra_utf8.len(),
            cols: self.cols,
            rows: self.rows,
            cursor_col: self.cursor_col,
            cursor_row: self.cursor_row,
            cursor_shape: self.cursor_shape,
            cursor_visible: u8::from(self.cursor_visible),
            alt_screen: u8::from(self.alt_screen),
            has_new_output: u8::from(self.has_new_output),
            is_dark: u8::from(self.is_dark),
            search_open: u8::from(self.search_open),
            _pad: [0; 2],
            display_offset: self.display_offset,
            history_size: self.history_size,
            bg_rgba: self.bg_rgba,
            fg_rgba: self.fg_rgba,
            cursor_rgba: self.cursor_rgba,
            cursor_accent_rgba: self.cursor_accent_rgba,
            selection_rgba: self.selection_rgba,
            search_match_count: self.search_match_count,
            search_current_index: self.search_current_index,
        }
    }
}

#[cfg(all(target_os = "macos", feature = "desktop"))]
extern "C" {
    pub fn modelcat_metal_view_create(
        ns_window_ptr: *mut c_void,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        font_size: f64,
        is_dark: bool,
        callbacks: *const NativeTerminalCallbacks,
        ctx: *mut c_void,
    ) -> *mut c_void;

    pub fn modelcat_metal_view_destroy(view_ptr: *mut c_void);

    pub fn modelcat_metal_view_set_frame(
        view_ptr: *mut c_void,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
        visible: bool,
        live_resizing: bool,
    );

    pub fn modelcat_metal_view_set_font_size(view_ptr: *mut c_void, font_size: f64);

    pub fn modelcat_metal_view_set_theme(view_ptr: *mut c_void, is_dark: bool, bg_rgba: u32);

    pub fn modelcat_metal_view_focus(view_ptr: *mut c_void);

    pub fn modelcat_metal_view_unfocus(view_ptr: *mut c_void);

    pub fn modelcat_metal_view_update_frame(
        view_ptr: *mut c_void,
        frame: *const NativeTerminalFrame,
    ) -> bool;

    pub fn modelcat_metal_view_set_search_open(view_ptr: *mut c_void, open: bool);

    pub fn modelcat_metal_view_set_show_fps(view_ptr: *mut c_void, show: bool);

    pub fn modelcat_metal_view_set_shortcuts(
        view_ptr: *mut c_void,
        bindings: *const NativeShortcutBindingFfi,
        count: usize,
    );

    pub fn modelcat_metal_view_set_cutouts(
        view_ptr: *mut c_void,
        rects: *const NativeCutoutRect,
        count: usize,
    );

    pub fn modelcat_metal_view_set_overlay_dimmed(view_ptr: *mut c_void, dimmed: bool);

    pub fn modelcat_metal_view_get_grid_size(
        view_ptr: *mut c_void,
        out_cols: *mut u32,
        out_rows: *mut u32,
    );

    pub fn modelcat_metal_view_trigger_paste(view_ptr: *mut c_void);

    pub fn modelcat_metal_view_show_paste_peek(
        view_ptr: *mut c_void,
        peek_id: u64,
        image_bytes: *const u8,
        image_len: usize,
        title_utf8: *const u8,
        title_len: usize,
        meta_utf8: *const u8,
        meta_len: usize,
        is_dark: bool,
    );

    pub fn modelcat_metal_view_dismiss_paste_peek(view_ptr: *mut c_void);

    pub fn modelcat_metal_view_copy_utf8(utf8: *const u8, len: usize) -> bool;

    pub fn modelcat_metal_window_content_height(ns_window_ptr: *mut c_void) -> f64;
}
