use std::collections::VecDeque;

use super::mode_state::TerminalModeState;

/// Fixed-capacity byte ring buffer for terminal scrollback replay.
pub(super) struct ScrollbackBuffer {
    buf: VecDeque<u8>,
    capacity: usize,
    truncated: bool,
    pub(super) modes: TerminalModeState,
}

/// Returns the byte length of an orphaned leading CSI escape tail (e.g.
/// `;2;101;123;131m`, `[38;2;101;123;131m`, `?2026h`) when scrollback truncation
/// slices through the middle of an ANSI CSI sequence (`ESC [ <params> <interm> <final>`).
fn orphaned_csi_tail_len(bytes: &[u8]) -> usize {
    if bytes.is_empty() {
        return 0;
    }
    let mut i = 0usize;
    if bytes[i] == b'[' {
        i += 1;
    }
    let param_start = i;
    while i < bytes.len() && (0x30..=0x3F).contains(&bytes[i]) {
        i += 1;
    }
    if i == param_start {
        return 0;
    }
    while i < bytes.len() && (0x20..=0x2F).contains(&bytes[i]) {
        i += 1;
    }
    if i < bytes.len() && (0x40..=0x7E).contains(&bytes[i]) {
        i + 1
    } else {
        0
    }
}

impl ScrollbackBuffer {
    pub(super) fn new(capacity: usize) -> Self {
        Self {
            buf: VecDeque::with_capacity(capacity.min(16 * 1024)),
            capacity,
            truncated: false,
            modes: TerminalModeState::default(),
        }
    }

    pub(super) fn push(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        self.modes.feed(bytes);
        if self.capacity == 0 {
            return;
        }
        if bytes.len() >= self.capacity {
            if bytes.len() > self.capacity || !self.buf.is_empty() {
                self.truncated = true;
            }
            self.buf.clear();
            let tail = &bytes[bytes.len() - self.capacity..];
            self.buf.extend(tail);
            return;
        }
        let excess = (self.buf.len() + bytes.len()).saturating_sub(self.capacity);
        if excess > 0 {
            self.buf.drain(..excess);
            self.truncated = true;
        }
        self.buf.extend(bytes);
    }

    /// Snapshot scrollback bytes, trimming up to 3 leading UTF-8 continuation bytes
    /// so replay never begins in the middle of a multi-byte character. When the ring
    /// buffer has dropped leading bytes (`truncated == true`), also advance past any
    /// truncated leading line or orphaned ANSI CSI/escape fragment so xterm.js never
    /// renders garbled escape tails like `;2;101;123;131m`.
    pub(super) fn snapshot(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.buf.len());
        let (a, b) = self.buf.as_slices();
        out.extend_from_slice(a);
        out.extend_from_slice(b);
        let mut skip = 0usize;
        while skip < 3 && skip < out.len() && (out[skip] & 0xC0) == 0x80 {
            skip += 1;
        }
        if skip > 0 {
            out.drain(..skip);
        }
        if self.truncated && !out.is_empty() {
            const MAX_LEADING_SCAN: usize = 512;
            let scan_end = out.len().min(MAX_LEADING_SCAN);
            if let Some(nl_pos) = out[..scan_end].iter().position(|&b| b == b'\n') {
                if nl_pos + 1 < out.len() {
                    out.drain(..=nl_pos);
                } else {
                    let csi_skip = orphaned_csi_tail_len(&out);
                    if csi_skip > 0 {
                        out.drain(..csi_skip);
                    }
                }
            } else {
                let csi_skip = orphaned_csi_tail_len(&out);
                if csi_skip > 0 {
                    out.drain(..csi_skip);
                } else if out[0] != 0x1b {
                    if let Some(esc_pos) = out[..scan_end].iter().position(|&b| b == 0x1b) {
                        out.drain(..esc_pos);
                    }
                }
            }
        }
        out
    }

    /// Snapshot scrollback bytes, prepending active terminal mode preamble ONLY
    /// when the ring buffer has truncated leading bytes (`self.truncated == true`).
    /// When not truncated, the full boot/mode sequence is already verbatim in `snap`
    /// at its original position (so pre-TUI normal-buffer output stays in the normal
    /// buffer rather than being replayed into the alternate screen).
    pub(super) fn snapshot_with_modes(&self) -> Vec<u8> {
        let snap = self.snapshot();
        if !self.truncated {
            return snap;
        }
        let preamble = self.modes.mode_preamble();
        if preamble.is_empty() {
            return snap;
        }
        let mut out = Vec::with_capacity(preamble.len() + snap.len());
        out.extend_from_slice(&preamble);
        out.extend_from_slice(&snap);
        out
    }
}

