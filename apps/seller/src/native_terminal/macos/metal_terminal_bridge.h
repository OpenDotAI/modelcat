#ifndef MODELCAT_METAL_TERMINAL_BRIDGE_H
#define MODELCAT_METAL_TERMINAL_BRIDGE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Cell attribute bitflags (must match Rust src/native_terminal/ffi.rs)
#define MC_CELL_FLAG_BOLD             (1u << 0)
#define MC_CELL_FLAG_ITALIC           (1u << 1)
#define MC_CELL_FLAG_UNDERLINE        (1u << 2)
#define MC_CELL_FLAG_STRIKETHROUGH    (1u << 3)
#define MC_CELL_FLAG_DIM              (1u << 4)
#define MC_CELL_FLAG_WIDE             (1u << 5)
#define MC_CELL_FLAG_WIDE_SPACER      (1u << 6)
#define MC_CELL_FLAG_SELECTED         (1u << 7)
#define MC_CELL_FLAG_SEARCH_MATCH     (1u << 8)
#define MC_CELL_FLAG_SEARCH_CURRENT   (1u << 9)
#define MC_CELL_FLAG_LINK_HOVER       (1u << 10)
#define MC_CELL_FLAG_DOUBLE_UNDERLINE (1u << 11)
#define MC_CELL_FLAG_UNDERCURL        (1u << 12)

// Cursor shapes
#define MC_CURSOR_HIDDEN       0u
#define MC_CURSOR_BLOCK        1u
#define MC_CURSOR_BEAM         2u
#define MC_CURSOR_UNDERLINE    3u
#define MC_CURSOR_HOLLOW_BLOCK 4u

// Mouse event kinds
#define MC_MOUSE_PRESS   0u
#define MC_MOUSE_DRAG    1u
#define MC_MOUSE_RELEASE 2u
#define MC_MOUSE_MOVE    3u

// Mouse buttons
#define MC_MOUSE_BTN_LEFT   0u
#define MC_MOUSE_BTN_MIDDLE 1u
#define MC_MOUSE_BTN_RIGHT  2u

// Smart paste classification results (must match Rust PASTE_ACTION_* constants)
#define MC_PASTE_ACTION_NONE       0u
#define MC_PASTE_ACTION_IMAGE_FILE 1u
#define MC_PASTE_ACTION_IMAGE_DATA 2u
#define MC_PASTE_ACTION_TEXT       3u

// Modifier bitflags (must match Rust src/native_terminal/input.rs)
#define MC_MOD_SHIFT (1u << 0)
#define MC_MOD_ALT   (1u << 1)
#define MC_MOD_CTRL  (1u << 2)
#define MC_MOD_SUPER (1u << 3)

// Special keys (must match Rust src/native_terminal/input.rs)
#define MC_KEY_NONE      0u
#define MC_KEY_ENTER     1u
#define MC_KEY_TAB       2u
#define MC_KEY_BACKSPACE 3u
#define MC_KEY_ESCAPE    4u
#define MC_KEY_UP        5u
#define MC_KEY_DOWN      6u
#define MC_KEY_LEFT      7u
#define MC_KEY_RIGHT     8u
#define MC_KEY_HOME      9u
#define MC_KEY_END       10u
#define MC_KEY_PAGE_UP   11u
#define MC_KEY_PAGE_DOWN 12u
#define MC_KEY_INSERT    13u
#define MC_KEY_DELETE    14u
#define MC_KEY_F1        15u
#define MC_KEY_F2        16u
#define MC_KEY_F3        17u
#define MC_KEY_F4        18u
#define MC_KEY_F5        19u
#define MC_KEY_F6        20u
#define MC_KEY_F7        21u
#define MC_KEY_F8        22u
#define MC_KEY_F9        23u
#define MC_KEY_F10       24u
#define MC_KEY_F11       25u
#define MC_KEY_F12       26u

typedef struct {
    uint32_t codepoint;
    uint32_t extra_offset;
    uint16_t extra_len;
    uint16_t flags;
    uint32_t fg_rgba;
    uint32_t bg_rgba;
} ModelCatTerminalCell;

typedef struct {
    const ModelCatTerminalCell *cells;
    size_t cells_len;
    const uint8_t *extra_utf8;
    size_t extra_utf8_len;
    uint32_t cols;
    uint32_t rows;
    uint32_t cursor_col;
    uint32_t cursor_row;
    uint8_t cursor_shape;
    uint8_t cursor_visible;
    uint8_t alt_screen;
    uint8_t has_new_output;
    uint8_t is_dark;
    uint8_t search_open;
    uint8_t _pad[2];
    uint32_t display_offset;
    uint32_t history_size;
    uint32_t bg_rgba;
    uint32_t fg_rgba;
    uint32_t cursor_rgba;
    uint32_t cursor_accent_rgba;
    uint32_t selection_rgba;
    uint32_t search_match_count;
    uint32_t search_current_index;
} ModelCatTerminalFrame;

typedef struct {
    const uint8_t *action_utf8;
    size_t action_len;
    const uint8_t *key_utf8;
    size_t key_len;
    uint8_t cmd;
    uint8_t ctrl;
    uint8_t alt;
    uint8_t shift;
} ModelCatShortcutBinding;

typedef struct ModelCatCutoutRect {
    double x;
    double y;
    double width;
    double height;
    double radius;
} ModelCatCutoutRect;

typedef struct {
    void (*on_text_input)(void *ctx, const uint8_t *utf8, size_t len);
    void (*on_key_event)(void *ctx, uint16_t special_key, uint32_t codepoint, uint8_t mods);
    void (*on_mouse_event)(
        void *ctx,
        uint8_t kind,
        uint8_t button,
        uint32_t col,
        uint32_t row,
        uint8_t click_count,
        uint8_t mods,
        uint8_t side_right
    );
    void (*on_scroll)(void *ctx, int32_t delta_lines, uint32_t col, uint32_t row, uint8_t mods);
    void (*on_resize)(void *ctx, uint32_t cols, uint32_t rows);
    void (*on_focus)(void *ctx, uint8_t focused);
    void (*on_shortcut)(void *ctx, const uint8_t *action_utf8, size_t len);
    void (*on_copy_request)(void *ctx);
    void (*on_paste_text)(void *ctx, const uint8_t *utf8, size_t len);
    void (*on_paste_image)(void *ctx, const uint8_t *png_bytes, size_t len);
    void (*on_search_query)(void *ctx, const uint8_t *utf8, size_t len);
    void (*on_search_step)(void *ctx, int8_t direction);
    void (*on_scroll_to_bottom)(void *ctx);
    void (*on_link_click)(void *ctx, uint32_t col, uint32_t row);
    uint8_t (*on_link_hover)(void *ctx, uint32_t col, uint32_t row, uint8_t cmd_down);
    void (*on_paste_peek_action)(void *ctx, uint64_t peek_id, const uint8_t *action_utf8, size_t len);
    uint8_t (*on_classify_paste)(
        void *ctx,
        size_t file_url_count,
        const uint8_t *single_file_url_utf8,
        size_t single_file_url_len,
        uint8_t has_image_data,
        const uint8_t *text_utf8,
        size_t text_len
    );
} ModelCatTerminalCallbacks;

void *modelcat_metal_view_create(
    void *ns_window_ptr,
    double x,
    double y,
    double w,
    double h,
    double font_size,
    bool is_dark,
    const ModelCatTerminalCallbacks *callbacks,
    void *ctx
);

void modelcat_metal_view_destroy(void *view_ptr);

void modelcat_metal_view_set_frame(
    void *view_ptr,
    double x,
    double y,
    double w,
    double h,
    bool visible,
    bool live_resizing
);

void modelcat_metal_view_set_font_size(void *view_ptr, double font_size);

void modelcat_metal_view_set_theme(void *view_ptr, bool is_dark, uint32_t bg_rgba);

void modelcat_metal_view_focus(void *view_ptr);

void modelcat_metal_view_unfocus(void *view_ptr);

bool modelcat_metal_view_update_frame(void *view_ptr, const ModelCatTerminalFrame *frame);

void modelcat_metal_view_set_search_open(void *view_ptr, bool open);

void modelcat_metal_view_set_show_fps(void *view_ptr, bool show);

void modelcat_metal_view_set_shortcuts(
    void *view_ptr,
    const ModelCatShortcutBinding *bindings,
    size_t count
);

void modelcat_metal_view_set_cutouts(
    void *view_ptr,
    const ModelCatCutoutRect *rects,
    size_t count
);

void modelcat_metal_view_set_overlay_dimmed(void *view_ptr, bool dimmed);

void modelcat_metal_view_get_grid_size(void *view_ptr, uint32_t *out_cols, uint32_t *out_rows);

void modelcat_metal_view_trigger_paste(void *view_ptr);

void modelcat_metal_view_show_paste_peek(
    void *view_ptr,
    uint64_t peek_id,
    const uint8_t *image_bytes,
    size_t image_len,
    const uint8_t *title_utf8,
    size_t title_len,
    const uint8_t *meta_utf8,
    size_t meta_len,
    bool is_dark
);

void modelcat_metal_view_dismiss_paste_peek(void *view_ptr);

bool modelcat_metal_view_copy_utf8(const uint8_t *utf8, size_t len);

double modelcat_metal_window_content_height(void *ns_window_ptr);

#ifdef __cplusplus
}
#endif

#endif // MODELCAT_METAL_TERMINAL_BRIDGE_H
