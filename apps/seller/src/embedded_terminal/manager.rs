use std::collections::HashMap;
use std::io::Read;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU16, AtomicU32, AtomicU64};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Instant;

use chrono::Utc;
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use sha2::{Digest, Sha256};
use tokio::sync::broadcast;
use uuid::Uuid;

use super::proxy::constant_time_eq_32;
use super::pty_command::{default_session_title, resolve_pty_command};
use super::session::{SessionMeta, TerminalSession};
use super::types::{
    CreateTerminalSpec, ResolvedPtyCommand, TerminalError, TerminalSessionSummary, TerminalStatus,
    TerminalToolKind, BROADCAST_CAPACITY, DEFAULT_COLS, DEFAULT_ROWS, MAX_PENDING_TICKETS,
    MAX_TERMINAL_SESSIONS, WS_TICKET_TTL,
};
use super::vt_screen::VtScreen;

struct WsTicketEntry {
    session_id: String,
    token_sha256: [u8; 32],
    expires_at: Instant,
}

struct RegistryState {
    sessions: HashMap<String, Arc<TerminalSession>>,
    order: Vec<String>,
    reserved_slots: usize,
    shutting_down: bool,
}

struct SlotReservation<'a> {
    registry: &'a Mutex<RegistryState>,
    active: bool,
}

impl<'a> SlotReservation<'a> {
    fn disarm(&mut self) {
        self.active = false;
    }
}

impl Drop for SlotReservation<'_> {
    fn drop(&mut self) {
        if self.active {
            let mut reg = self.registry.lock().unwrap_or_else(|e| e.into_inner());
            reg.reserved_slots = reg.reserved_slots.saturating_sub(1);
        }
    }
}

pub struct EmbeddedTerminalManager {
    registry: Mutex<RegistryState>,
    tickets: Mutex<Vec<WsTicketEntry>>,
    max_sessions: usize,
}

impl Default for EmbeddedTerminalManager {
    fn default() -> Self {
        Self::new()
    }
}

impl EmbeddedTerminalManager {
    pub fn new() -> Self {
        Self::with_max_sessions(MAX_TERMINAL_SESSIONS)
    }

    pub fn with_max_sessions(max_sessions: usize) -> Self {
        Self {
            registry: Mutex::new(RegistryState {
                sessions: HashMap::new(),
                order: Vec::new(),
                reserved_slots: 0,
                shutting_down: false,
            }),
            tickets: Mutex::new(Vec::new()),
            max_sessions: max_sessions.max(1),
        }
    }

    pub fn list_sessions(&self) -> Vec<TerminalSessionSummary> {
        let sessions: Vec<Arc<TerminalSession>> = {
            let reg = self.registry.lock().unwrap_or_else(|e| e.into_inner());
            reg.order
                .iter()
                .filter_map(|id| reg.sessions.get(id).cloned())
                .collect()
        };
        sessions.iter().map(|s| s.summary()).collect()
    }

    pub fn get_session(&self, id: &str) -> Option<Arc<TerminalSession>> {
        self.registry
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .sessions
            .get(id)
            .cloned()
    }

    pub fn active_count(&self) -> usize {
        self.registry
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .sessions
            .len()
    }

    /// Issue a single-use 30-second WebSocket upgrade ticket bound to `session_id`.
    pub fn issue_ws_ticket(&self, session_id: &str) -> Result<String, TerminalError> {
        if self.get_session(session_id).is_none() {
            return Err(TerminalError::NotFound("未找到指定的终端会话".into()));
        }
        let raw = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let hash: [u8; 32] = Sha256::digest(raw.as_bytes()).into();
        let now = Instant::now();
        let mut guard = self.tickets.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|entry| entry.expires_at > now);
        if guard.len() >= MAX_PENDING_TICKETS {
            let drain = guard.len() + 1 - MAX_PENDING_TICKETS;
            guard.drain(..drain);
        }
        guard.push(WsTicketEntry {
            session_id: session_id.to_owned(),
            token_sha256: hash,
            expires_at: now + WS_TICKET_TTL,
        });
        Ok(raw)
    }

    /// Validate and consume a single-use WebSocket upgrade ticket for `session_id`.
    pub fn consume_ws_ticket(&self, session_id: &str, ticket: &str) -> bool {
        let trimmed = ticket.trim();
        if trimmed.is_empty() {
            return false;
        }
        let presented: [u8; 32] = Sha256::digest(trimmed.as_bytes()).into();
        let now = Instant::now();
        let mut guard = self.tickets.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|entry| entry.expires_at > now);
        let mut matched_idx = None;
        for (idx, entry) in guard.iter().enumerate() {
            if entry.session_id == session_id && constant_time_eq_32(&entry.token_sha256, &presented)
            {
                matched_idx = Some(idx);
                break;
            }
        }
        if let Some(idx) = matched_idx {
            guard.swap_remove(idx);
            true
        } else {
            false
        }
    }

    pub fn create_session(
        &self,
        spec: CreateTerminalSpec,
    ) -> Result<TerminalSessionSummary, TerminalError> {
        let resolved = resolve_pty_command(&spec)?;
        self.spawn_resolved(spec, resolved)
    }

    #[cfg(test)]
    pub(crate) fn create_session_with_command(
        &self,
        spec: CreateTerminalSpec,
        resolved: ResolvedPtyCommand,
    ) -> Result<TerminalSessionSummary, TerminalError> {
        self.spawn_resolved(spec, resolved)
    }

    fn spawn_resolved(
        &self,
        spec: CreateTerminalSpec,
        resolved: ResolvedPtyCommand,
    ) -> Result<TerminalSessionSummary, TerminalError> {
        // Atomically reserve a session slot & check shutdown BEFORE allocating OS PTYs.
        let mut reservation = {
            let mut reg = self.registry.lock().unwrap_or_else(|e| e.into_inner());
            if reg.shutting_down {
                return Err(TerminalError::SpawnFailed("服务正在关闭，无法新建终端会话".into()));
            }
            if reg.sessions.len() + reg.reserved_slots >= self.max_sessions {
                return Err(TerminalError::TooManySessions(self.max_sessions));
            }
            reg.reserved_slots += 1;
            SlotReservation {
                registry: &self.registry,
                active: true,
            }
        };

        let cols = clamp_cols(spec.cols);
        let rows = clamp_rows(spec.rows);

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| TerminalError::SpawnFailed(format!("无法创建终端：{e}")))?;

        // Acquire reader & writer handles BEFORE spawning the child so partial setup
        // can never leak an unreaped child process.
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| TerminalError::SpawnFailed(format!("无法初始化终端：{e}")))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| TerminalError::SpawnFailed(format!("无法初始化终端：{e}")))?;

        let mut cmd = CommandBuilder::new(&resolved.program);
        for arg in &resolved.args {
            cmd.arg(arg);
        }
        cmd.cwd(&resolved.cwd);
        for key in &resolved.env_remove {
            cmd.env_remove(key);
        }
        for (key, value) in &resolved.env_set {
            cmd.env(key, value);
        }

        let mut child = pair.slave.spawn_command(cmd).map_err(|e| {
            let hint = if spec.tool_kind != TerminalToolKind::Shell {
                format!(
                    "启动 {} 失败（请确认已安装 `{}` 且可在终端运行）：{e}",
                    spec.tool_kind.display_name(),
                    spec.tool_kind.as_str()
                )
            } else {
                format!("启动本地 Shell 失败：{e}")
            };
            TerminalError::SpawnFailed(hint)
        })?;
        // Drop slave side in parent so EOF is observed cleanly when child exits.
        drop(pair.slave);

        let child_pid = child.process_id();
        let killer = child.clone_killer();

        let id = Uuid::new_v4().to_string();
        let cwd_str = resolved.cwd.to_string_lossy().into_owned();
        let title = spec
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| default_session_title(spec.tool_kind, &resolved.cwd));

        let now = Utc::now();
        let (events, _) = broadcast::channel(BROADCAST_CAPACITY);
        let vt_screen = VtScreen::new(cols, rows);
        let osc_title = vt_screen.osc_title_handle();
        let session = Arc::new(TerminalSession {
            id: id.clone(),
            title,
            tool_kind: spec.tool_kind,
            cwd: cwd_str,
            model_id: spec
                .model_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned),
            cross_pool_auto: spec.cross_pool_auto,
            pinned_canonical_id: spec.pinned_canonical_id.clone(),
            skip_permissions: spec.tool_kind != TerminalToolKind::Shell && spec.skip_permissions,
            created_at: now,
            proxy_enabled: spec.proxy_enabled,
            proxy_url: if spec.proxy_enabled {
                spec.proxy_url.clone()
            } else {
                None
            },
            proxy_tier: if spec.proxy_enabled {
                spec.proxy_tier.clone()
            } else {
                None
            },
            proxy_region: if spec.proxy_enabled {
                spec.proxy_region.clone()
            } else {
                None
            },
            child_pid,
            meta: Mutex::new(SessionMeta {
                status: TerminalStatus::Running,
                last_output_at: now,
                last_input_at: now,
                input_after_last_output: false,
                has_worked_since_ack: false,
                acknowledged: true,
                attention_bell: false,
                command_armed: false,
                visible_bytes_since_input: 0,
                last_line: None,
                active_working_indicator: false,
                last_working_indicator_at: None,
                active_background_task_indicator: false,
                last_background_task_indicator_at: None,
                prev_screen_lines: Vec::new(),
                pending_sync_visible_bytes: 0,
                pending_sync_had_erase: false,
                pending_sync_timer_tick: false,
                pending_sync_chunk_lines: Vec::new(),
                resize_gen: 0,
                last_redraw_nudge_at: None,
                redraw_nudge_suppress_until: None,
                unread_since: None,
                active_subscribers: 0,
            }),
            osc_title,
            vt_screen: Mutex::new(vt_screen),
            cols: AtomicU16::new(cols),
            rows: AtomicU16::new(rows),
            kitty_keyboard_active: AtomicBool::new(false),
            last_screen_scan_ms: AtomicI64::new(i64::MIN),
            flood_chunks_since_scan: AtomicU32::new(0),
            flood_bytes_since_scan: AtomicU32::new(0),
            already_working: AtomicBool::new(false),
            full_screen_scan_count: AtomicU64::new(0),
            events,
            pty_master: Mutex::new(pair.master),
            pty_writer: Mutex::new(Some(writer)),
            child_killer: Mutex::new(Some(killer)),
            exited: AtomicBool::new(false),
            exit_signal: (Mutex::new(false), Condvar::new()),
        });

        // Commit into registry atomically under the same lock, checking shutdown.
        {
            let mut reg = self.registry.lock().unwrap_or_else(|e| e.into_inner());
            if reg.shutting_down {
                drop(reg);
                session.kill();
                let _ = child.wait();
                return Err(TerminalError::SpawnFailed("服务正在关闭，无法新建终端会话".into()));
            }
            reg.reserved_slots = reg.reserved_slots.saturating_sub(1);
            reservation.disarm();
            reg.sessions.insert(id.clone(), Arc::clone(&session));
            reg.order.push(id.clone());
        }

        // Spawn dedicated waiter/reaper thread first so the child is ALWAYS reaped
        // independently of whether a grandchild holds the slave PTY open.
        let waiter_session = Arc::clone(&session);
        let waiter_name = format!("pty-wait-{}", &id[..8]);
        let waiter_spawn = std::thread::Builder::new().name(waiter_name).spawn(move || {
            let exit_code = match child.wait() {
                Ok(status) => Some(status.exit_code() as i32),
                Err(_) => None,
            };
            waiter_session.record_exit(exit_code);
        });
        if let Err(err) = waiter_spawn {
            let _ = self.delete_session(&id);
            return Err(TerminalError::SpawnFailed(format!(
                "无法启动终端会话：{err}"
            )));
        }

        // Spawn dedicated blocking output reader thread.
        let reader_session = Arc::clone(&session);
        let reader_name = format!("pty-read-{}", &id[..8]);
        let reader_spawn = std::thread::Builder::new().name(reader_name).spawn(move || {
            run_pty_reader_loop(reader, reader_session);
        });
        if let Err(err) = reader_spawn {
            let _ = self.delete_session(&id);
            return Err(TerminalError::SpawnFailed(format!(
                "无法启动终端会话：{err}"
            )));
        }

        tracing::info!(
            session_id = %session.id,
            tool = %session.tool_kind.as_str(),
            cwd = %session.cwd,
            proxy_enabled = session.proxy_enabled,
            "spawned embedded terminal session"
        );

        Ok(session.summary())
    }

    pub fn delete_session(&self, id: &str) -> Result<(), TerminalError> {
        let removed = {
            let mut reg = self.registry.lock().unwrap_or_else(|e| e.into_inner());
            reg.order.retain(|entry| entry != id);
            reg.sessions.remove(id)
        };
        self.tickets
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|entry| entry.session_id != id);
        match removed {
            Some(session) => {
                session.kill();
                tracing::info!(session_id = %id, "closed embedded terminal session");
                Ok(())
            }
            None => Err(TerminalError::NotFound("未找到指定的终端会话".into())),
        }
    }

    pub fn resize_session(&self, id: &str, cols: u16, rows: u16) -> Result<(), TerminalError> {
        let session = self
            .get_session(id)
            .ok_or_else(|| TerminalError::NotFound("未找到指定的终端会话".into()))?;
        session.resize(cols, rows)
    }

    /// Terminate all active PTY sessions cleanly and prevent new sessions from racing shutdown.
    pub fn shutdown_all(&self) {
        let drained: Vec<Arc<TerminalSession>> = {
            let mut reg = self.registry.lock().unwrap_or_else(|e| e.into_inner());
            reg.shutting_down = true;
            reg.order.clear();
            reg.sessions.drain().map(|(_, s)| s).collect()
        };
        self.tickets
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        for session in drained {
            session.kill();
        }
    }
}

impl Drop for EmbeddedTerminalManager {
    fn drop(&mut self) {
        self.shutdown_all();
    }
}

fn run_pty_reader_loop(mut reader: Box<dyn Read + Send>, session: Arc<TerminalSession>) {
    let mut buf = [0u8; 4096];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                session.record_output(buf[..n].to_vec());
            }
            Err(err) => {
                if err.kind() == std::io::ErrorKind::Interrupted {
                    continue;
                }
                break;
            }
        }
    }
}

pub fn clamp_cols(cols: u16) -> u16 {
    if cols == 0 {
        DEFAULT_COLS
    } else {
        cols.clamp(20, 500)
    }
}

pub fn clamp_rows(rows: u16) -> u16 {
    if rows == 0 {
        DEFAULT_ROWS
    } else {
        rows.clamp(5, 200)
    }
}

