//! Byte-stream VT500 + UTF-8 boundary tracking and resync alignment.
//!
//! Server-side `VtScreen::serialize_ansi_snapshot()` always emits a fresh, self-contained
//! snapshot ending in **Ground** state. However, the PTY reader loop reads raw bytes in
//! fixed 4096-byte chunks, so a multi-chunk escape sequence (such as a large OSC 52
//! clipboard Base64 payload, OSC 8 hyperlink, DCS, APC/PM/SOS, CSI, ESC, or multi-byte
//! UTF-8 character) can be split across chunk boundaries.
//!
//! If a WebSocket client connects (`subscribe()`) or recovers from `RecvError::Lagged`
//! (`resync_scrollback_with_size()`) in the middle of such an in-flight sequence, sending
//! the remaining broadcast chunks verbatim after the Ground-state snapshot would cause
//! clients (`xterm.js` and the native Metal `TerminalGrid`) to parse the orphaned tail
//! (e.g. raw Base64) in Ground state and print it directly onto the terminal screen.
//!
//! This module solves that cleanly:
//! - [`StreamBoundaryTracker`] is fed every PTY byte chunk inside `VtScreen::feed` under
//!   the `vt_screen` mutex, maintaining the exact VT500 + UTF-8 parser state at every
//!   chunk boundary.
//! - [`StreamResyncAligner`] is snapshotted atomically from [`StreamBoundaryTracker::state`]
//!   at the moment of `subscribe()` / `resync_scrollback_with_size()`.
//!   - Fast path: when already in [`StreamBoundaryState::Ground`] (or once aligned),
//!     [`StreamResyncAligner::filter`] returns `Some(bytes)` with zero copies and zero
//!     allocations.
//!   - Mid-sequence path: discards only the orphaned remainder of the interrupted sequence
//!     until its terminator or abort boundary, preserving any new escape sequence or
//!     non-continuation byte that aborts it.

/// Byte-level VT500 + UTF-8 parser state at a PTY chunk boundary.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum StreamBoundaryState {
    /// Clean byte boundary: not inside any escape sequence or multi-byte UTF-8 sequence.
    #[default]
    Ground,
    /// Inside a multi-byte UTF-8 character, awaiting `remaining` (`1..=3`) continuation
    /// bytes in `0x80..=0xBF`.
    Utf8Continuation { remaining: u8 },
    /// Immediately after UTF-8 lead byte `0xC2` in Ground state, which may be either a
    /// regular 2-byte UTF-8 character (`0xC2 0xA0..=0xBF`) or a UTF-8-encoded C1 control
    /// (`0xC2 0x9B` CSI, `0xC2 0x9D` OSC, `0xC2 0x90` DCS, `0xC2 0x98`/`0x9E`/`0x9F`
    /// SOS/PM/APC).
    Utf8C2Prefix,
    /// Immediately after `0x1B` (ESC).
    Esc,
    /// After `0x1B` followed by one or more intermediate bytes (`0x20..=0x2F`).
    EscIntermediate,
    /// Inside a CSI sequence (`ESC [` or `C2 9B`), awaiting final byte (`0x40..=0x7E`).
    Csi,
    /// Inside an OSC string (`ESC ]` or `C2 9D`).
    OscString { esc_seen: bool, c2_seen: bool },
    /// Inside a DCS string (`ESC P` or `C2 90`).
    DcsString { esc_seen: bool, c2_seen: bool },
    /// Inside an SOS / PM / APC string (`ESC X`/`^`/`_` or `C2 98`/`9E`/`9F`).
    SosPmApcString { esc_seen: bool, c2_seen: bool },
}

/// Incremental tracker fed every PTY byte chunk inside `VtScreen::feed`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct StreamBoundaryTracker {
    state: StreamBoundaryState,
}

impl StreamBoundaryTracker {
    #[inline]
    pub(crate) fn state(&self) -> StreamBoundaryState {
        self.state
    }

    pub(crate) fn feed(&mut self, bytes: &[u8]) {
        let mut state = self.state;
        for &b in bytes {
            state = advance_tracker_byte(state, b);
        }
        self.state = state;
    }
}

#[inline]
fn advance_ground(b: u8) -> StreamBoundaryState {
    match b {
        0x1b => StreamBoundaryState::Esc,
        0xc2 => StreamBoundaryState::Utf8C2Prefix,
        0xc3..=0xdf => StreamBoundaryState::Utf8Continuation { remaining: 1 },
        0xe0..=0xef => StreamBoundaryState::Utf8Continuation { remaining: 2 },
        0xf0..=0xf4 => StreamBoundaryState::Utf8Continuation { remaining: 3 },
        _ => StreamBoundaryState::Ground,
    }
}

#[inline]
fn advance_esc(b: u8) -> StreamBoundaryState {
    match b {
        b'[' => StreamBoundaryState::Csi,
        b']' => StreamBoundaryState::OscString {
            esc_seen: false,
            c2_seen: false,
        },
        b'P' => StreamBoundaryState::DcsString {
            esc_seen: false,
            c2_seen: false,
        },
        b'X' | b'^' | b'_' => StreamBoundaryState::SosPmApcString {
            esc_seen: false,
            c2_seen: false,
        },
        0x20..=0x2f => StreamBoundaryState::EscIntermediate,
        0x30..=0x7e | 0x18 | 0x1a => StreamBoundaryState::Ground,
        0x1b => StreamBoundaryState::Esc,
        _ => StreamBoundaryState::Esc,
    }
}

#[inline]
fn advance_string_tracker(
    b: u8,
    esc_seen: bool,
    c2_seen: bool,
    allow_bel: bool,
    make: fn(bool, bool) -> StreamBoundaryState,
) -> StreamBoundaryState {
    if esc_seen {
        match b {
            b'\\' | 0x18 | 0x1a => StreamBoundaryState::Ground,
            0x1b => make(true, false),
            other => advance_esc(other),
        }
    } else if c2_seen {
        match b {
            0x9c | 0x18 | 0x1a => StreamBoundaryState::Ground,
            0x07 if allow_bel => StreamBoundaryState::Ground,
            0x1b => make(true, false),
            0xc2 => make(false, true),
            _ => make(false, false),
        }
    } else {
        match b {
            0x07 if allow_bel => StreamBoundaryState::Ground,
            0x18 | 0x1a => StreamBoundaryState::Ground,
            0x1b => make(true, false),
            0xc2 => make(false, true),
            _ => make(false, false),
        }
    }
}

#[inline]
fn advance_tracker_byte(state: StreamBoundaryState, b: u8) -> StreamBoundaryState {
    match state {
        StreamBoundaryState::Ground => advance_ground(b),
        StreamBoundaryState::Utf8Continuation { remaining } => {
            if (0x80..=0xbf).contains(&b) {
                if remaining <= 1 {
                    StreamBoundaryState::Ground
                } else {
                    StreamBoundaryState::Utf8Continuation {
                        remaining: remaining - 1,
                    }
                }
            } else {
                // Invalid/aborted UTF-8 sequence: re-process this byte from Ground.
                advance_ground(b)
            }
        }
        StreamBoundaryState::Utf8C2Prefix => match b {
            0x9b => StreamBoundaryState::Csi,
            0x9d => StreamBoundaryState::OscString {
                esc_seen: false,
                c2_seen: false,
            },
            0x90 => StreamBoundaryState::DcsString {
                esc_seen: false,
                c2_seen: false,
            },
            0x98 | 0x9e | 0x9f => StreamBoundaryState::SosPmApcString {
                esc_seen: false,
                c2_seen: false,
            },
            0x80..=0xbf => StreamBoundaryState::Ground,
            // Invalid/aborted UTF-8 sequence: re-process this byte from Ground.
            other => advance_ground(other),
        },
        StreamBoundaryState::Esc => advance_esc(b),
        StreamBoundaryState::EscIntermediate => match b {
            0x20..=0x2f => StreamBoundaryState::EscIntermediate,
            0x30..=0x7e | 0x18 | 0x1a => StreamBoundaryState::Ground,
            0x1b => StreamBoundaryState::Esc,
            _ => StreamBoundaryState::EscIntermediate,
        },
        StreamBoundaryState::Csi => match b {
            0x40..=0x7e | 0x18 | 0x1a => StreamBoundaryState::Ground,
            0x1b => StreamBoundaryState::Esc,
            _ => StreamBoundaryState::Csi,
        },
        StreamBoundaryState::OscString { esc_seen, c2_seen } => {
            advance_string_tracker(b, esc_seen, c2_seen, true, |e, c| {
                StreamBoundaryState::OscString {
                    esc_seen: e,
                    c2_seen: c,
                }
            })
        }
        StreamBoundaryState::DcsString { esc_seen, c2_seen } => {
            advance_string_tracker(b, esc_seen, c2_seen, false, |e, c| {
                StreamBoundaryState::DcsString {
                    esc_seen: e,
                    c2_seen: c,
                }
            })
        }
        StreamBoundaryState::SosPmApcString { esc_seen, c2_seen } => {
            advance_string_tracker(b, esc_seen, c2_seen, false, |e, c| {
                StreamBoundaryState::SosPmApcString {
                    esc_seen: e,
                    c2_seen: c,
                }
            })
        }
    }
}

enum AlignerStep {
    /// Byte absorbed; stay unaligned in the updated state.
    Continue(StreamBoundaryState),
    /// Byte terminated or cancelled the orphaned sequence; aligned starting at the NEXT byte.
    AlignedAfterByte,
    /// Byte aborted the orphaned sequence and starts a valid stream itself; aligned INCLUDING this byte.
    AlignedKeepByte,
    /// Inside an OSC/DCS/SOS/PM/APC string after `ESC`, a non-`\` byte started a new ESC sequence;
    /// aligned and MUST emit `0x1B` followed by this byte and the rest of the chunk.
    AlignedPrependEscKeepByte,
}

#[inline]
fn step_string_aligner(
    b: u8,
    esc_seen: bool,
    c2_seen: bool,
    allow_bel: bool,
    make: fn(bool, bool) -> StreamBoundaryState,
) -> AlignerStep {
    if esc_seen {
        match b {
            b'\\' | 0x18 | 0x1a => AlignerStep::AlignedAfterByte,
            0x1b => AlignerStep::Continue(make(true, false)),
            _ => AlignerStep::AlignedPrependEscKeepByte,
        }
    } else if c2_seen {
        match b {
            0x9c | 0x18 | 0x1a => AlignerStep::AlignedAfterByte,
            0x07 if allow_bel => AlignerStep::AlignedAfterByte,
            0x1b => AlignerStep::Continue(make(true, false)),
            0xc2 => AlignerStep::Continue(make(false, true)),
            _ => AlignerStep::Continue(make(false, false)),
        }
    } else {
        match b {
            0x07 if allow_bel => AlignerStep::AlignedAfterByte,
            0x18 | 0x1a => AlignerStep::AlignedAfterByte,
            0x1b => AlignerStep::Continue(make(true, false)),
            0xc2 => AlignerStep::Continue(make(false, true)),
            _ => AlignerStep::Continue(make(false, false)),
        }
    }
}

#[inline]
fn step_aligner(state: StreamBoundaryState, b: u8) -> AlignerStep {
    match state {
        StreamBoundaryState::Ground => AlignerStep::AlignedKeepByte,
        StreamBoundaryState::Utf8Continuation { remaining } => {
            if (0x80..=0xbf).contains(&b) {
                if remaining <= 1 {
                    AlignerStep::AlignedAfterByte
                } else {
                    AlignerStep::Continue(StreamBoundaryState::Utf8Continuation {
                        remaining: remaining - 1,
                    })
                }
            } else {
                AlignerStep::AlignedKeepByte
            }
        }
        StreamBoundaryState::Utf8C2Prefix => match b {
            0x9b => AlignerStep::Continue(StreamBoundaryState::Csi),
            0x9d => AlignerStep::Continue(StreamBoundaryState::OscString {
                esc_seen: false,
                c2_seen: false,
            }),
            0x90 => AlignerStep::Continue(StreamBoundaryState::DcsString {
                esc_seen: false,
                c2_seen: false,
            }),
            0x98 | 0x9e | 0x9f => AlignerStep::Continue(StreamBoundaryState::SosPmApcString {
                esc_seen: false,
                c2_seen: false,
            }),
            0x80..=0xbf => AlignerStep::AlignedAfterByte,
            _ => AlignerStep::AlignedKeepByte,
        },
        StreamBoundaryState::Esc => match b {
            b'[' => AlignerStep::Continue(StreamBoundaryState::Csi),
            b']' => AlignerStep::Continue(StreamBoundaryState::OscString {
                esc_seen: false,
                c2_seen: false,
            }),
            b'P' => AlignerStep::Continue(StreamBoundaryState::DcsString {
                esc_seen: false,
                c2_seen: false,
            }),
            b'X' | b'^' | b'_' => AlignerStep::Continue(StreamBoundaryState::SosPmApcString {
                esc_seen: false,
                c2_seen: false,
            }),
            0x20..=0x2f => AlignerStep::Continue(StreamBoundaryState::EscIntermediate),
            0x30..=0x7e | 0x18 | 0x1a => AlignerStep::AlignedAfterByte,
            // A fresh ESC supersedes the orphaned lone ESC and starts a valid new sequence.
            0x1b => AlignerStep::AlignedKeepByte,
            _ => AlignerStep::Continue(StreamBoundaryState::Esc),
        },
        StreamBoundaryState::EscIntermediate => match b {
            0x20..=0x2f => AlignerStep::Continue(StreamBoundaryState::EscIntermediate),
            0x30..=0x7e | 0x18 | 0x1a => AlignerStep::AlignedAfterByte,
            0x1b => AlignerStep::AlignedKeepByte,
            _ => AlignerStep::Continue(StreamBoundaryState::EscIntermediate),
        },
        StreamBoundaryState::Csi => match b {
            0x40..=0x7e | 0x18 | 0x1a => AlignerStep::AlignedAfterByte,
            0x1b => AlignerStep::AlignedKeepByte,
            _ => AlignerStep::Continue(StreamBoundaryState::Csi),
        },
        StreamBoundaryState::OscString { esc_seen, c2_seen } => {
            step_string_aligner(b, esc_seen, c2_seen, true, |e, c| {
                StreamBoundaryState::OscString {
                    esc_seen: e,
                    c2_seen: c,
                }
            })
        }
        StreamBoundaryState::DcsString { esc_seen, c2_seen } => {
            step_string_aligner(b, esc_seen, c2_seen, false, |e, c| {
                StreamBoundaryState::DcsString {
                    esc_seen: e,
                    c2_seen: c,
                }
            })
        }
        StreamBoundaryState::SosPmApcString { esc_seen, c2_seen } => {
            step_string_aligner(b, esc_seen, c2_seen, false, |e, c| {
                StreamBoundaryState::SosPmApcString {
                    esc_seen: e,
                    c2_seen: c,
                }
            })
        }
    }
}

/// Per-subscriber stream aligner that strips any orphaned mid-sequence tail immediately
/// following a Ground-state VT snapshot, then switches to a zero-copy pass-through.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StreamResyncAligner {
    state: StreamBoundaryState,
    aligned: bool,
}

impl StreamResyncAligner {
    #[inline]
    pub fn new(initial_state: StreamBoundaryState) -> Self {
        Self {
            state: initial_state,
            aligned: initial_state == StreamBoundaryState::Ground,
        }
    }

    #[inline]
    pub fn is_aligned(&self) -> bool {
        self.aligned
    }

    #[inline]
    pub fn state(&self) -> StreamBoundaryState {
        self.state
    }

    /// Filter a live broadcast chunk for a client that just received a Ground-state snapshot.
    ///
    /// - Fast path (`self.aligned`): returns `Some(bytes)` directly with zero copies or allocations.
    /// - Unaligned path: discards bytes belonging to the interrupted sequence and returns
    ///   `None` if the entire chunk was absorbed, or `Some(remainder)` once aligned.
    #[inline]
    pub fn filter(&mut self, bytes: Vec<u8>) -> Option<Vec<u8>> {
        if self.aligned {
            return if bytes.is_empty() { None } else { Some(bytes) };
        }
        if bytes.is_empty() {
            return None;
        }
        self.filter_unaligned(bytes)
    }

    #[cold]
    fn filter_unaligned(&mut self, bytes: Vec<u8>) -> Option<Vec<u8>> {
        let mut state = self.state;
        for (i, &b) in bytes.iter().enumerate() {
            match step_aligner(state, b) {
                AlignerStep::Continue(next) => {
                    state = next;
                }
                AlignerStep::AlignedAfterByte => {
                    self.state = StreamBoundaryState::Ground;
                    self.aligned = true;
                    let next_idx = i + 1;
                    return if next_idx < bytes.len() {
                        Some(bytes[next_idx..].to_vec())
                    } else {
                        None
                    };
                }
                AlignerStep::AlignedKeepByte => {
                    self.state = StreamBoundaryState::Ground;
                    self.aligned = true;
                    return if i == 0 {
                        Some(bytes)
                    } else {
                        Some(bytes[i..].to_vec())
                    };
                }
                AlignerStep::AlignedPrependEscKeepByte => {
                    self.state = StreamBoundaryState::Ground;
                    self.aligned = true;
                    let mut out = Vec::with_capacity(1 + bytes.len() - i);
                    out.push(0x1b);
                    out.extend_from_slice(&bytes[i..]);
                    return Some(out);
                }
            }
        }
        self.state = state;
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn split_and_filter(prefix: &[u8], tail_chunks: &[&[u8]]) -> (StreamBoundaryState, Vec<u8>) {
        let mut tracker = StreamBoundaryTracker::default();
        tracker.feed(prefix);
        let boundary = tracker.state();
        let mut aligner = StreamResyncAligner::new(boundary);
        let mut out = Vec::new();
        for chunk in tail_chunks {
            if let Some(filtered) = aligner.filter(chunk.to_vec()) {
                out.extend_from_slice(&filtered);
            }
        }
        assert!(
            aligner.is_aligned(),
            "aligner should reach aligned state after complete tail (start={boundary:?})"
        );
        (boundary, out)
    }

    #[test]
    fn ground_fast_path_is_zero_copy_passthrough() {
        let mut tracker = StreamBoundaryTracker::default();
        tracker.feed(b"hello world\r\n\x1b[32mgreen\x1b[0m");
        assert_eq!(tracker.state(), StreamBoundaryState::Ground);

        let mut aligner = StreamResyncAligner::new(tracker.state());
        assert!(aligner.is_aligned());

        let buf = b"next live chunk".to_vec();
        let ptr = buf.as_ptr();
        let out = aligner.filter(buf).expect("non-empty chunk");
        assert_eq!(out.as_ptr(), ptr, "fast path must return Vec without reallocating");
        assert_eq!(out, b"next live chunk");
    }

    #[test]
    fn absorbs_multi_chunk_osc52_bel_and_st_tails() {
        let (st_bel, out_bel) = split_and_filter(
            b"prompt> \x1b]52;c;AAAA",
            &[b"BBBB", b"CCCC\x07AFTER_BEL"],
        );
        assert_eq!(
            st_bel,
            StreamBoundaryState::OscString {
                esc_seen: false,
                c2_seen: false
            }
        );
        assert_eq!(out_bel, b"AFTER_BEL");

        // Split right between ESC and `\` of ST terminator
        let (st_esc, out_st) = split_and_filter(
            b"\x1b]52;c;AAAA\x1b",
            &[b"\\AFTER_SPLIT_ST"],
        );
        assert_eq!(
            st_esc,
            StreamBoundaryState::OscString {
                esc_seen: true,
                c2_seen: false
            }
        );
        assert_eq!(out_st, b"AFTER_SPLIT_ST");

        // Split OSC aborted by `ESC [31mRED` across chunk boundary (`ESC` at end of chunk N)
        let (st_abort, out_abort) = split_and_filter(
            b"\x1b]52;c;AAAA\x1b",
            &[b"[31mRED\x1b[0m"],
        );
        assert_eq!(
            st_abort,
            StreamBoundaryState::OscString {
                esc_seen: true,
                c2_seen: false
            }
        );
        assert_eq!(out_abort, b"\x1b[31mRED\x1b[0m");

        // Extra ESC across boundary before `[31m` or `\`
        let (_, out_double_esc_csi) = split_and_filter(
            b"\x1b]52;c;AAAA\x1b",
            &[b"\x1b", b"[32mGREEN"],
        );
        assert_eq!(out_double_esc_csi, b"\x1b[32mGREEN");

        let (_, out_double_esc_st) = split_and_filter(
            b"\x1b]52;c;AAAA\x1b",
            &[b"\x1b", b"\\CLEAN"],
        );
        assert_eq!(out_double_esc_st, b"CLEAN");
    }

    #[test]
    fn absorbs_split_after_lone_esc_before_osc_csi_dcs_apc_and_intermediate() {
        let (st, out) = split_and_filter(b"hi\x1b", &[b"]52;c;SGVsbG8=\x07DONE"]);
        assert_eq!(st, StreamBoundaryState::Esc);
        assert_eq!(out, b"DONE");

        let (_, out_csi) = split_and_filter(b"hi\x1b", &[b"[38;2;255;0;0mTEXT"]);
        assert_eq!(out_csi, b"TEXT");

        let (_, out_dcs) = split_and_filter(b"hi\x1b", &[b"P+q544e\x1b\\AFTER_DCS"]);
        assert_eq!(out_dcs, b"AFTER_DCS");

        let (_, out_apc) = split_and_filter(b"hi\x1b", &[b"_Ga=q;AAAA\x1b\\AFTER_APC"]);
        assert_eq!(out_apc, b"AFTER_APC");

        let (_, out_inter) = split_and_filter(b"hi\x1b", &[b"(BCHARSET_DONE"]);
        assert_eq!(out_inter, b"CHARSET_DONE");

        // Fresh ESC after orphan ESC starts a new valid sequence -> preserve it
        let (_, out_fresh_esc) = split_and_filter(b"hi\x1b", &[b"\x1b[31mRED"]);
        assert_eq!(out_fresh_esc, b"\x1b[31mRED");
    }

    #[test]
    fn absorbs_split_csi_dcs_apc_and_esc_intermediate_including_esc_aborts() {
        let (st_csi, out_csi) = split_and_filter(b"\x1b[38;2;255;", &[b"128;64mVISIBLE"]);
        assert_eq!(st_csi, StreamBoundaryState::Csi);
        assert_eq!(out_csi, b"VISIBLE");

        let (_, out_csi_abort) = split_and_filter(b"\x1b[38;2;", &[b"\x1b[32mGREEN"]);
        assert_eq!(out_csi_abort, b"\x1b[32mGREEN");

        let (st_inter, out_inter) = split_and_filter(b"\x1b(", &[b"BOK"]);
        assert_eq!(st_inter, StreamBoundaryState::EscIntermediate);
        assert_eq!(out_inter, b"OK");

        let (_, out_inter_abort) = split_and_filter(b"\x1b(", &[b"\x1b[1mBOLD"]);
        assert_eq!(out_inter_abort, b"\x1b[1mBOLD");

        let (st_dcs, out_dcs) = split_and_filter(b"\x1bP1$r", &[b"payload\x1b", b"\\AFTER"]);
        assert_eq!(
            st_dcs,
            StreamBoundaryState::DcsString {
                esc_seen: false,
                c2_seen: false
            }
        );
        assert_eq!(out_dcs, b"AFTER");

        let (st_apc, out_apc) = split_and_filter(b"\x1b_Gi=1;", &[b"AAAA\x1b", b"[33mYELLOW"]);
        assert_eq!(
            st_apc,
            StreamBoundaryState::SosPmApcString {
                esc_seen: false,
                c2_seen: false
            }
        );
        assert_eq!(out_apc, b"\x1b[33mYELLOW");
    }

    #[test]
    fn absorbs_split_utf8_multibyte_and_c1_sequences() {
        // 3-byte CJK '中' = E4 B8 AD split 1+2 and 2+1
        let cjk = "中".as_bytes();
        let (st1, out1) = split_and_filter(&[b'A', cjk[0]], &[&[cjk[1], cjk[2], b'B']]);
        assert_eq!(st1, StreamBoundaryState::Utf8Continuation { remaining: 2 });
        assert_eq!(out1, b"B");

        let (st2, out2) = split_and_filter(&[b'A', cjk[0], cjk[1]], &[&[cjk[2], b'B']]);
        assert_eq!(st2, StreamBoundaryState::Utf8Continuation { remaining: 1 });
        assert_eq!(out2, b"B");

        // Aborted UTF-8 lead byte followed immediately by ESC sequence -> preserve ESC!
        let (_, out_utf8_abort) = split_and_filter(&[cjk[0]], &[b"\x1b[31mRED"]);
        assert_eq!(out_utf8_abort, b"\x1b[31mRED");

        // UTF-8 C1 OSC 52 (`\xC2\x9D 52;c;... \xC2\x9C`) split at every interesting point:
        // 1) After 0xC2 prefix
        let (st_c2, out_c2) = split_and_filter(b"pre\xc2", &[b"\x9d52;c;SGVsbG8=\xc2\x9cPOST"]);
        assert_eq!(st_c2, StreamBoundaryState::Utf8C2Prefix);
        assert_eq!(out_c2, b"POST");

        // 2) Mid-payload, with CJK char '东' (E4 B8 9C) inside payload NOT falsely terminating OSC!
        let mut mid_tail = Vec::new();
        mid_tail.extend_from_slice("东".as_bytes());
        mid_tail.extend_from_slice(b"still_osc\xc2");
        let (_, out_mid_c1) =
            split_and_filter(b"\xc2\x9d52;c;AA", &[&mid_tail, b"\x9cAFTER_C1_ST"]);
        assert_eq!(out_mid_c1, b"AFTER_C1_ST");

        // 3) Normal 2-byte UTF-8 starting with 0xC2 (NBSP = C2 A0) split across chunks
        let (_, out_nbsp) = split_and_filter(b"x\xc2", &[b"\xa0y"]);
        assert_eq!(out_nbsp, b"y");

        // 4) UTF-8 C1 CSI (`\xC2\x9B 31m`) split after 0xC2
        let (_, out_c1_csi) = split_and_filter(b"\xc2", &[b"\x9b31mHELLO"]);
        assert_eq!(out_c1_csi, b"HELLO");
    }
}
