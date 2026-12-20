use serde::{Deserialize, Serialize};

pub const IME_TRACE_MAX_ENTRIES: usize = 200;

/// Normalize keyboard keyCode for zero-PII IME diagnostics:
/// preserve only structural codes (0, 13=Enter, 16=Shift, 20=CapsLock, 32=Space, 229=IME),
/// mapping all printable/other keyCodes to 1 so typed characters can never be reconstructed.
pub fn sanitize_ime_key_code(kc: u16) -> u16 {
    match kc {
        0 | 13 | 16 | 20 | 32 | 229 => kc,
        _ => 1,
    }
}

fn sanitize_ime_ev(raw: &str) -> String {
    match raw {
        "keydown" | "keypress" | "keyup" | "input" | "compstart" | "compupdate" | "compend"
        | "timer" | "blur" | "focus" | "flush" => raw.to_owned(),
        _ => "other".to_owned(),
    }
}

fn sanitize_ime_kind(raw: &str) -> String {
    match raw {
        "" | "space" | "enter" | "caps" | "mod" | "ime229" | "print" | "shortcut" | "other" => {
            raw.to_owned()
        }
        _ => "other".to_owned(),
    }
}

fn sanitize_ime_input_type(raw: &str) -> String {
    match raw {
        "" | "insertText" | "insertCompositionText" | "insertFromComposition"
        | "insertReplacementText" | "deleteContentBackward" | "deleteCompositionText"
        | "insertLineBreak" => raw.to_owned(),
        _ => "other".to_owned(),
    }
}

fn sanitize_ime_action(raw: &str) -> String {
    match raw {
        "compstart" | "compend" | "direct-emit" | "direct-emit-alt" | "dedup-drop"
        | "heal-leaked" | "heal-orphaned" | "post-ce-veto" | "mid-comp-veto" | "capslock-veto"
        | "meta-veto" | "trim-ta" | "shift" | "dead-key" | "recover-s1" | "recover-s2"
        | "async-refocus" | "manual-flush" => raw.to_owned(),
        _ => "other".to_owned(),
    }
}

fn sanitize_ime_reason(raw: &str) -> String {
    match raw {
        "" | "dead-key" | "dead-keydown-streak-s1" | "dead-keydown-streak-s2" | "heal-leaked"
        | "heal-orphaned" | "shortcut" | "manual" | "auto" => raw.to_owned(),
        _ => "other".to_owned(),
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImeTraceEntry {
    #[serde(default)]
    pub t: u64,
    #[serde(default)]
    pub ev: String,
    #[serde(default)]
    pub kc: u16,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub it: String,
    #[serde(default)]
    pub len: u32,
    #[serde(rename = "taLen", default)]
    pub ta_len: u32,
    #[serde(default)]
    pub flags: u16,
    #[serde(default)]
    pub action: String,
}

impl ImeTraceEntry {
    pub fn sanitized(self) -> Self {
        Self {
            t: self.t,
            ev: sanitize_ime_ev(&self.ev),
            kc: sanitize_ime_key_code(self.kc),
            kind: sanitize_ime_kind(&self.kind),
            it: sanitize_ime_input_type(&self.it),
            len: self.len,
            ta_len: self.ta_len,
            flags: self.flags,
            action: sanitize_ime_action(&self.action),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImeTraceSnapshot {
    #[serde(default)]
    pub has_focus: bool,
    #[serde(default)]
    pub active_is_ta: bool,
    #[serde(default)]
    pub ta_len: u32,
    #[serde(default)]
    pub is_textarea_composing: bool,
    #[serde(default)]
    pub is_xterm_composing: bool,
    #[serde(default)]
    pub is_xterm_sending: bool,
    #[serde(default)]
    pub has_visible_preedit: bool,
    #[serde(default)]
    pub dead_streak: u32,
    #[serde(default)]
    pub recovery_attempts: u32,
    #[serde(default)]
    pub last_recovery_stage: u8,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImeTracePayload {
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub snapshot: Option<ImeTraceSnapshot>,
    #[serde(default)]
    pub entries: Vec<ImeTraceEntry>,
}

#[derive(Clone, Debug, Default)]
pub struct ImeTraceStore {
    pub updated_at_ms: Option<u64>,
    pub reason: String,
    pub snapshot: Option<ImeTraceSnapshot>,
    pub entries: std::collections::VecDeque<ImeTraceEntry>,
}

impl ImeTraceStore {
    pub fn record(&mut self, payload: ImeTracePayload) {
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        self.updated_at_ms = Some(now_ms);
        self.reason = sanitize_ime_reason(&payload.reason);
        self.snapshot = payload.snapshot.map(|mut s| {
            s.last_recovery_stage = s.last_recovery_stage.min(2);
            s
        });
        self.entries.clear();
        let start = payload.entries.len().saturating_sub(IME_TRACE_MAX_ENTRIES);
        for entry in payload.entries.into_iter().skip(start) {
            self.entries.push_back(entry.sanitized());
        }
    }

    pub fn clear(&mut self) {
        self.updated_at_ms = None;
        self.reason.clear();
        self.snapshot = None;
        self.entries.clear();
    }
}
