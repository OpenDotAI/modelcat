#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum ModeParseState {
    #[default]
    Ground,
    Esc,
    EscIntermediate,
    Csi {
        overflowed: bool,
    },
    Osc {
        esc_seen: bool,
    },
    StString {
        esc_seen: bool,
    },
}

const MAX_KITTY_KEYBOARD_STACK: usize = 16;
pub(super) const MAX_MODE_CSI_PARAMS: usize = 128;

/// Streaming-safe tracker for active terminal DEC private modes, Kitty keyboard
/// protocol stack, and xterm `modifyOtherKeys`, so WS reconnect / Lagged resync
/// can synthesize a compact mode preamble even after boot sequences are evicted
/// from the scrollback ring buffer.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct TerminalModeState {
    parse_state: ModeParseState,
    csi_params: Vec<u8>,
    pub(super) alt_screen: bool,
    app_cursor: bool,
    mouse_mode: Option<u16>,
    focus_events: bool,
    sgr_mouse: bool,
    pub(super) bracketed_paste: bool,
    pub(super) modify_other_keys: Option<u8>,
    kitty_stack: Vec<u16>,
    kitty_query_seen: bool,
}

impl TerminalModeState {
    pub(crate) fn reset_modes(&mut self) {
        self.alt_screen = false;
        self.app_cursor = false;
        self.mouse_mode = None;
        self.focus_events = false;
        self.sgr_mouse = false;
        self.bracketed_paste = false;
        self.modify_other_keys = None;
        self.kitty_stack.clear();
        self.kitty_query_seen = false;
    }

    pub(crate) fn feed(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.parse_state = match self.parse_state {
                ModeParseState::Ground => {
                    if b == 0x1b {
                        ModeParseState::Esc
                    } else {
                        ModeParseState::Ground
                    }
                }
                ModeParseState::Esc => match b {
                    b'[' => {
                        self.csi_params.clear();
                        ModeParseState::Csi { overflowed: false }
                    }
                    b']' => ModeParseState::Osc { esc_seen: false },
                    b'P' | b'_' | b'^' | b'X' => ModeParseState::StString { esc_seen: false },
                    b'c' => {
                        // RIS (Full Reset) clears all tracked terminal modes.
                        self.reset_modes();
                        ModeParseState::Ground
                    }
                    0x20..=0x2f => ModeParseState::EscIntermediate,
                    0x1b => ModeParseState::Esc,
                    _ => ModeParseState::Ground,
                },
                ModeParseState::EscIntermediate => match b {
                    0x20..=0x2f => ModeParseState::EscIntermediate,
                    0x1b => ModeParseState::Esc,
                    _ => ModeParseState::Ground,
                },
                ModeParseState::Csi { overflowed } => match b {
                    0x20..=0x3f => {
                        if overflowed || self.csi_params.len() >= MAX_MODE_CSI_PARAMS {
                            ModeParseState::Csi { overflowed: true }
                        } else {
                            self.csi_params.push(b);
                            ModeParseState::Csi { overflowed: false }
                        }
                    }
                    0x40..=0x7e => {
                        if !overflowed {
                            self.apply_csi(b);
                        }
                        self.csi_params.clear();
                        ModeParseState::Ground
                    }
                    0x1b => {
                        self.csi_params.clear();
                        ModeParseState::Esc
                    }
                    0x18 | 0x1a => {
                        self.csi_params.clear();
                        ModeParseState::Ground
                    }
                    0x00..=0x1f => ModeParseState::Csi { overflowed },
                    _ => {
                        self.csi_params.clear();
                        ModeParseState::Ground
                    }
                },
                ModeParseState::Osc { esc_seen } => {
                    if esc_seen {
                        match b {
                            b'\\' => ModeParseState::Ground,
                            b'[' => {
                                self.csi_params.clear();
                                ModeParseState::Csi { overflowed: false }
                            }
                            0x1b => ModeParseState::Osc { esc_seen: true },
                            _ => ModeParseState::Ground,
                        }
                    } else {
                        match b {
                            0x07 | 0x18 | 0x1a => ModeParseState::Ground,
                            0x1b => ModeParseState::Osc { esc_seen: true },
                            _ => ModeParseState::Osc { esc_seen: false },
                        }
                    }
                }
                ModeParseState::StString { esc_seen } => {
                    if esc_seen {
                        match b {
                            b'\\' => ModeParseState::Ground,
                            b'[' => {
                                self.csi_params.clear();
                                ModeParseState::Csi { overflowed: false }
                            }
                            0x1b => ModeParseState::StString { esc_seen: true },
                            _ => ModeParseState::Ground,
                        }
                    } else {
                        match b {
                            0x07 | 0x18 | 0x1a => ModeParseState::Ground,
                            0x1b => ModeParseState::StString { esc_seen: true },
                            _ => ModeParseState::StString { esc_seen: false },
                        }
                    }
                }
            };
        }
    }

    fn apply_csi(&mut self, final_byte: u8) {
        let Ok(raw) = std::str::from_utf8(&self.csi_params) else {
            return;
        };
        match final_byte {
            b'h' | b'l' => {
                let Some(rest) = raw.strip_prefix('?') else {
                    return;
                };
                if !rest.bytes().all(|b| b.is_ascii_digit() || b == b';') {
                    return;
                }
                let enable = final_byte == b'h';
                for part in rest.split(';') {
                    if part.is_empty() {
                        continue;
                    }
                    let Ok(code) = part.parse::<u16>() else {
                        continue;
                    };
                    match code {
                        1 => self.app_cursor = enable,
                        1000 | 1002 | 1003 => {
                            if enable {
                                self.mouse_mode = Some(code);
                            } else if self.mouse_mode == Some(code) {
                                self.mouse_mode = None;
                            }
                        }
                        1004 => self.focus_events = enable,
                        1006 => self.sgr_mouse = enable,
                        47 | 1047 | 1049 => self.alt_screen = enable,
                        2004 => self.bracketed_paste = enable,
                        _ => {}
                    }
                }
            }
            b'u' => {
                if raw == "?" {
                    self.kitty_query_seen = true;
                } else if let Some(rest) = raw.strip_prefix('>') {
                    let flags = if rest.is_empty() {
                        Some(0u16)
                    } else {
                        rest.parse::<u16>().ok()
                    };
                    if let Some(flags) = flags {
                        if self.kitty_stack.len() >= MAX_KITTY_KEYBOARD_STACK {
                            self.kitty_stack.remove(0);
                        }
                        self.kitty_stack.push(flags);
                    }
                } else if let Some(rest) = raw.strip_prefix('<') {
                    let count = if rest.is_empty() {
                        Some(1usize)
                    } else {
                        rest.parse::<usize>().ok().map(|n| n.max(1))
                    };
                    if let Some(count) = count {
                        let new_len = self.kitty_stack.len().saturating_sub(count);
                        self.kitty_stack.truncate(new_len);
                        if self.kitty_flags() == 0 && self.modify_other_keys.is_none() {
                            self.kitty_query_seen = false;
                        }
                    }
                } else if let Some(rest) = raw.strip_prefix('=') {
                    let mut parts = rest.split(';');
                    let Some(flags_str) = parts.next() else {
                        return;
                    };
                    let mode_str = parts.next();
                    if parts.next().is_some() {
                        return;
                    }
                    let flags = if flags_str.is_empty() {
                        0u16
                    } else {
                        let Ok(v) = flags_str.parse::<u16>() else {
                            return;
                        };
                        v
                    };
                    let mode = match mode_str {
                        None | Some("") => 1u16,
                        Some(s) => {
                            let Ok(v) = s.parse::<u16>() else {
                                return;
                            };
                            v
                        }
                    };
                    let cur = self.kitty_flags();
                    let next = match mode {
                        1 => flags,
                        2 => cur | flags,
                        3 => cur & !flags,
                        _ => return,
                    };
                    if let Some(top) = self.kitty_stack.last_mut() {
                        *top = next;
                    } else if next != 0 {
                        self.kitty_stack.push(next);
                    }
                    if self.kitty_flags() == 0 && self.modify_other_keys.is_none() {
                        self.kitty_query_seen = false;
                    }
                }
            }
            b'm' => {
                let Some(rest) = raw.strip_prefix('>') else {
                    return;
                };
                let mut parts = rest.split(';');
                if parts.next() != Some("4") {
                    return;
                }
                let level = match (parts.next(), parts.next()) {
                    (None, None) => Some(0u8),
                    (Some(""), None) => Some(0u8),
                    (Some(n_str), None) => n_str.parse::<u8>().ok(),
                    _ => None,
                };
                if let Some(n) = level {
                    if n == 0 {
                        self.modify_other_keys = None;
                        if self.kitty_flags() == 0 {
                            self.kitty_query_seen = false;
                        }
                    } else {
                        self.modify_other_keys = Some(n);
                    }
                }
            }
            _ => {}
        }
    }

    pub(crate) fn kitty_flags(&self) -> u16 {
        self.kitty_stack.last().copied().unwrap_or(0)
    }

    pub(crate) fn kitty_keyboard_active(&self) -> bool {
        self.kitty_flags() > 0
            || self.modify_other_keys.is_some_and(|n| n > 0)
            || self.kitty_query_seen
    }

    /// True when the session is currently running a full-screen or mouse-tracked TUI
    /// (e.g. vim, htop, tmux, codex, less) that benefits from a SIGWINCH redraw nudge
    /// on reconnect at identical dimensions. Plain bash/zsh/fish prompts stay false.
    pub(super) fn has_tui_modes(&self) -> bool {
        self.alt_screen || self.mouse_mode.is_some()
    }

    /// Emit compact ANSI enable sequences for all currently active modes in safe order.
    pub(crate) fn mode_preamble(&self) -> Vec<u8> {
        let mut out = Vec::new();
        if self.alt_screen {
            out.extend_from_slice(b"\x1b[?1049h");
        }
        if self.app_cursor {
            out.extend_from_slice(b"\x1b[?1h");
        }
        if let Some(mouse) = self.mouse_mode {
            out.extend_from_slice(format!("\x1b[?{mouse}h").as_bytes());
        }
        if self.focus_events {
            out.extend_from_slice(b"\x1b[?1004h");
        }
        if self.sgr_mouse {
            out.extend_from_slice(b"\x1b[?1006h");
        }
        if self.bracketed_paste {
            out.extend_from_slice(b"\x1b[?2004h");
        }
        if let Some(level) = self.modify_other_keys.filter(|&n| n > 0) {
            out.extend_from_slice(format!("\x1b[>4;{level}m").as_bytes());
        }
        let kitty = self.kitty_flags();
        if kitty > 0 {
            out.extend_from_slice(format!("\x1b[>{kitty}u").as_bytes());
        }
        out
    }
}
