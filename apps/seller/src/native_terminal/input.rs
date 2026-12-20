//! Keyboard, paste, and mouse encoder for the native Metal terminal.
//!
//! Supports standard xterm / VT100 sequences, DECCKM (`APP_CURSOR`),
//! Bracketed Paste (`?2004h`), SGR Mouse (`?1006h`), Alternate Scroll (`?1007h`),
//! and the Kitty Keyboard Protocol (`CSI > N u` / `DISAMBIGUATE_ESC_CODES` /
//! `REPORT_ALL_KEYS_AS_ESC`).

use alacritty_terminal::term::TermMode;

// Modifier bitmask (matches MC_MOD_* in metal_terminal_bridge.h).
pub const MOD_SHIFT: u8 = 1 << 0;
pub const MOD_ALT: u8 = 1 << 1;
pub const MOD_CTRL: u8 = 1 << 2;
pub const MOD_SUPER: u8 = 1 << 3;

// Special key codes (matches MC_KEY_* in metal_terminal_bridge.h).
pub const KEY_NONE: u16 = 0;
pub const KEY_ENTER: u16 = 1;
pub const KEY_TAB: u16 = 2;
pub const KEY_BACKSPACE: u16 = 3;
pub const KEY_ESCAPE: u16 = 4;
pub const KEY_UP: u16 = 5;
pub const KEY_DOWN: u16 = 6;
pub const KEY_LEFT: u16 = 7;
pub const KEY_RIGHT: u16 = 8;
pub const KEY_HOME: u16 = 9;
pub const KEY_END: u16 = 10;
pub const KEY_PAGE_UP: u16 = 11;
pub const KEY_PAGE_DOWN: u16 = 12;
pub const KEY_INSERT: u16 = 13;
pub const KEY_DELETE: u16 = 14;
pub const KEY_F1: u16 = 15;
pub const KEY_F2: u16 = 16;
pub const KEY_F3: u16 = 17;
pub const KEY_F4: u16 = 18;
pub const KEY_F5: u16 = 19;
pub const KEY_F6: u16 = 20;
pub const KEY_F7: u16 = 21;
pub const KEY_F8: u16 = 22;
pub const KEY_F9: u16 = 23;
pub const KEY_F10: u16 = 24;
pub const KEY_F11: u16 = 25;
pub const KEY_F12: u16 = 26;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MouseEventKind {
    Press,
    Drag,
    Release,
    Move,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MouseButton {
    Left,
    Middle,
    Right,
    WheelUp,
    WheelDown,
}

/// Compute the xterm / Kitty modifier parameter (`1 + bitmask`).
#[inline]
fn xterm_modifier_param(mods: u8) -> u8 {
    1 + (mods & (MOD_SHIFT | MOD_ALT | MOD_CTRL | MOD_SUPER))
}

#[inline]
fn kitty_csi_u(codepoint: u32, mods: u8) -> Vec<u8> {
    let mod_param = xterm_modifier_param(mods);
    if mod_param == 1 {
        format!("\x1b[{codepoint}u").into_bytes()
    } else {
        format!("\x1b[{codepoint};{mod_param}u").into_bytes()
    }
}

/// Encode a key event into PTY bytes respecting `TermMode` (Kitty keyboard protocol,
/// `APP_CURSOR`, `LINE_FEED_NEW_LINE`, etc.).
///
/// NOTE: Normal committed UTF-8 text (including Chinese IME characters like `“` or `你好`)
/// arrives via `<NSTextInputClient> insertText:` and is sent directly as raw UTF-8 without
/// passing through `encode_key_event`, so CJK punctuation is never mangled into CSI u escapes.
pub fn encode_key_event(
    special_key: u16,
    codepoint: u32,
    mods: u8,
    mode: TermMode,
) -> Option<Vec<u8>> {
    let disambiguate = mode.contains(TermMode::DISAMBIGUATE_ESC_CODES);
    let report_all = mode.contains(TermMode::REPORT_ALL_KEYS_AS_ESC);
    let app_cursor = mode.contains(TermMode::APP_CURSOR);

    let has_shift = (mods & MOD_SHIFT) != 0;
    let has_alt = (mods & MOD_ALT) != 0;
    let has_ctrl = (mods & MOD_CTRL) != 0;
    let has_any_mod = (mods & (MOD_SHIFT | MOD_ALT | MOD_CTRL | MOD_SUPER)) != 0;

    match special_key {
        KEY_ENTER => {
            if has_any_mod && (disambiguate || report_all) {
                return Some(kitty_csi_u(13, mods));
            }
            if has_shift {
                // Standard multiline newline fallback for Claude Code / Codex / TUIs when Kitty mode isn't enabled.
                return Some(b"\x1b\r".to_vec());
            }
            if has_alt {
                return Some(b"\x1b\r".to_vec());
            }
            if report_all {
                return Some(kitty_csi_u(13, 0));
            }
            if mode.contains(TermMode::LINE_FEED_NEW_LINE) {
                Some(b"\r\n".to_vec())
            } else {
                Some(b"\r".to_vec())
            }
        }
        KEY_TAB => {
            if has_any_mod && report_all {
                return Some(kitty_csi_u(9, mods));
            }
            if has_shift && !has_ctrl && !has_alt {
                return Some(b"\x1b[Z".to_vec());
            }
            if has_any_mod && disambiguate {
                return Some(kitty_csi_u(9, mods));
            }
            if report_all {
                return Some(kitty_csi_u(9, 0));
            }
            Some(b"\t".to_vec())
        }
        KEY_BACKSPACE => {
            if (has_ctrl || (has_any_mod && report_all)) && (disambiguate || report_all) {
                return Some(kitty_csi_u(127, mods));
            }
            if report_all {
                return Some(kitty_csi_u(127, mods));
            }
            if has_alt {
                return Some(b"\x1b\x7f".to_vec());
            }
            if has_ctrl {
                return Some(b"\x08".to_vec());
            }
            Some(b"\x7f".to_vec())
        }
        KEY_ESCAPE => {
            if disambiguate || report_all {
                return Some(kitty_csi_u(27, mods));
            }
            Some(b"\x1b".to_vec())
        }
        KEY_UP | KEY_DOWN | KEY_RIGHT | KEY_LEFT => {
            let final_ch = match special_key {
                KEY_UP => 'A',
                KEY_DOWN => 'B',
                KEY_RIGHT => 'C',
                KEY_LEFT => 'D',
                _ => unreachable!(),
            };
            if has_any_mod {
                let m = xterm_modifier_param(mods);
                Some(format!("\x1b[1;{m}{final_ch}").into_bytes())
            } else if app_cursor {
                Some(format!("\x1bO{final_ch}").into_bytes())
            } else {
                Some(format!("\x1b[{final_ch}").into_bytes())
            }
        }
        KEY_HOME | KEY_END => {
            let final_ch = if special_key == KEY_HOME { 'H' } else { 'F' };
            if has_any_mod {
                let m = xterm_modifier_param(mods);
                Some(format!("\x1b[1;{m}{final_ch}").into_bytes())
            } else if app_cursor {
                Some(format!("\x1bO{final_ch}").into_bytes())
            } else {
                Some(format!("\x1b[{final_ch}").into_bytes())
            }
        }
        KEY_INSERT | KEY_DELETE | KEY_PAGE_UP | KEY_PAGE_DOWN => {
            let num = match special_key {
                KEY_INSERT => 2,
                KEY_DELETE => 3,
                KEY_PAGE_UP => 5,
                KEY_PAGE_DOWN => 6,
                _ => unreachable!(),
            };
            if has_any_mod {
                let m = xterm_modifier_param(mods);
                Some(format!("\x1b[{num};{m}~").into_bytes())
            } else {
                Some(format!("\x1b[{num}~").into_bytes())
            }
        }
        KEY_F1..=KEY_F4 => {
            let letter = match special_key {
                KEY_F1 => 'P',
                KEY_F2 => 'Q',
                KEY_F3 => 'R',
                KEY_F4 => 'S',
                _ => unreachable!(),
            };
            if has_any_mod {
                let m = xterm_modifier_param(mods);
                Some(format!("\x1b[1;{m}{letter}").into_bytes())
            } else {
                Some(format!("\x1bO{letter}").into_bytes())
            }
        }
        KEY_F5..=KEY_F12 => {
            let num = match special_key {
                KEY_F5 => 15,
                KEY_F6 => 17,
                KEY_F7 => 18,
                KEY_F8 => 19,
                KEY_F9 => 20,
                KEY_F10 => 21,
                KEY_F11 => 23,
                KEY_F12 => 24,
                _ => unreachable!(),
            };
            if has_any_mod {
                let m = xterm_modifier_param(mods);
                Some(format!("\x1b[{num};{m}~").into_bytes())
            } else {
                Some(format!("\x1b[{num}~").into_bytes())
            }
        }
        KEY_NONE => {
            let ch = char::from_u32(codepoint)?;
            encode_char_key(ch, mods, disambiguate, report_all)
        }
        _ => None,
    }
}

fn encode_char_key(
    ch: char,
    mods: u8,
    disambiguate: bool,
    report_all: bool,
) -> Option<Vec<u8>> {
    let has_alt = (mods & MOD_ALT) != 0;
    let has_ctrl = (mods & MOD_CTRL) != 0;
    let has_super = (mods & MOD_SUPER) != 0;
    let has_non_shift_mod = has_alt || has_ctrl || has_super;

    // Kitty keyboard protocol:
    // - When DISAMBIGUATE_ESC_CODES is enabled: any key with Ctrl/Alt/Super uses `CSI <lower_cp>;<mod>u`.
    // - When REPORT_ALL_KEYS_AS_ESC is enabled: all ASCII keys use `CSI u`.
    if (disambiguate && has_non_shift_mod) || (report_all && ch.is_ascii()) {
        let base_cp = if ch.is_ascii_uppercase() {
            ch.to_ascii_lowercase() as u32
        } else {
            ch as u32
        };
        return Some(kitty_csi_u(base_cp, mods));
    }

    // Standard Ctrl+<key> legacy encoding.
    if has_ctrl {
        let ctrl_byte = match ch {
            'a'..='z' => Some((ch as u8) - b'a' + 1),
            'A'..='Z' => Some((ch as u8) - b'A' + 1),
            ' ' | '@' | '2' => Some(0x00),
            '[' | '3' => Some(0x1b),
            '\\' | '4' => Some(0x1c),
            ']' | '5' => Some(0x1d),
            '^' | '6' | '~' => Some(0x1e),
            '_' | '7' | '/' => Some(0x1f),
            '8' | '?' => Some(0x7f),
            _ => None,
        };
        if let Some(byte) = ctrl_byte {
            return if has_alt {
                Some(vec![0x1b, byte])
            } else {
                Some(vec![byte])
            };
        }
    }

    // Standard Alt/Option+<char> sends ESC prefix.
    if has_alt {
        let mut out = Vec::with_capacity(5);
        out.push(0x1b);
        let mut buf = [0u8; 4];
        out.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
        return Some(out);
    }

    // Plain UTF-8 character.
    let mut buf = [0u8; 4];
    Some(ch.encode_utf8(&mut buf).as_bytes().to_vec())
}

/// Encode pasted text, normalizing line endings and applying Bracketed Paste (`?2004h`)
/// when enabled in `mode`.
pub fn encode_paste(text: &str, mode: TermMode) -> Vec<u8> {
    if text.is_empty() {
        return Vec::new();
    }
    let normalized = text.replace("\r\n", "\r").replace('\n', "\r");
    if mode.contains(TermMode::BRACKETED_PASTE) {
        // Strip embedded bracketed-paste end sequences to prevent paste injection.
        let safe = normalized.replace("\x1b[201~", "");
        let mut out = Vec::with_capacity(safe.len() + 12);
        out.extend_from_slice(b"\x1b[200~");
        out.extend_from_slice(safe.as_bytes());
        out.extend_from_slice(b"\x1b[201~");
        out
    } else {
        normalized.into_bytes()
    }
}

/// Encode a mouse event into SGR (`\x1b[<btn;col;rowM/m`) or legacy X10 bytes when
/// the terminal application has enabled mouse reporting.
pub fn encode_mouse_event(
    kind: MouseEventKind,
    button: MouseButton,
    col_zero_based: usize,
    row_zero_based: usize,
    mods: u8,
    mode: TermMode,
) -> Option<Vec<u8>> {
    let any_mouse = mode.intersects(TermMode::MOUSE_MODE);
    if !any_mouse {
        // Alternate scroll mode: wheel in alt screen maps to Up/Down arrows.
        if mode.contains(TermMode::ALT_SCREEN) && mode.contains(TermMode::ALTERNATE_SCROLL) {
            let app_cursor = mode.contains(TermMode::APP_CURSOR);
            return match button {
                MouseButton::WheelUp => Some(if app_cursor {
                    b"\x1bOA".to_vec()
                } else {
                    b"\x1b[A".to_vec()
                }),
                MouseButton::WheelDown => Some(if app_cursor {
                    b"\x1bOB".to_vec()
                } else {
                    b"\x1b[B".to_vec()
                }),
                _ => None,
            };
        }
        return None;
    }

    match kind {
        MouseEventKind::Move if !mode.contains(TermMode::MOUSE_MOTION) => return None,
        MouseEventKind::Drag
            if !mode.intersects(TermMode::MOUSE_DRAG | TermMode::MOUSE_MOTION) =>
        {
            return None
        }
        _ => {}
    }

    let mut cb: u8 = match button {
        MouseButton::Left => 0,
        MouseButton::Middle => 1,
        MouseButton::Right => 2,
        MouseButton::WheelUp => 64,
        MouseButton::WheelDown => 65,
    };

    if matches!(kind, MouseEventKind::Drag | MouseEventKind::Move) {
        cb |= 32;
        if kind == MouseEventKind::Move {
            cb = (cb & !0b11) | 3; // motion without button
        }
    }
    if (mods & MOD_SHIFT) != 0 {
        cb |= 4;
    }
    if (mods & MOD_ALT) != 0 {
        cb |= 8;
    }
    if (mods & MOD_CTRL) != 0 {
        cb |= 16;
    }

    let col = col_zero_based.saturating_add(1);
    let row = row_zero_based.saturating_add(1);

    if mode.contains(TermMode::SGR_MOUSE) {
        let suffix = if kind == MouseEventKind::Release {
            'm'
        } else {
            'M'
        };
        Some(format!("\x1b[<{cb};{col};{row}{suffix}").into_bytes())
    } else {
        // Legacy X10/normal mouse (coordinates clamped to 223).
        if kind == MouseEventKind::Release {
            cb = (cb & !0b11) | 3;
        }
        let cx = (col.min(223) as u8).saturating_add(32);
        let cy = (row.min(223) as u8).saturating_add(32);
        Some(vec![0x1b, b'[', b'M', cb.saturating_add(32), cx, cy])
    }
}
