//! Multi-account connection pool, sticky session affinity, cooldown engine,
//! `Retry-After` / Google RPC error delay parser, and SQLite state persistence.
//!
//! Designed as a standalone pure state machine decoupled from `connections.rs`
//! so callers pass lightweight [`PoolCandidate`] descriptors and receive RAII
//! [`LeaseGuard`] leases that automatically release `in_use` on cancellation.

mod health;
mod persistence;
mod quota;
mod retry_after;
mod selection;
mod state;

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_retry_and_persistence;

pub use quota::{CodexQuotaSnapshot, PoolQuotaSnapshot};
pub use retry_after::parse_retry_after;
pub use state::{PoolAccountState, PoolCandidate, PoolLaneState, StickyEntry};

use asale_client_core::store::LocalStore;
use state::PoolInner;
use std::fmt;
use std::sync::{Arc, Mutex};

/// Sliding TTL for local sticky session affinity (30 minutes).
pub const STICKY_TTL_SECS: i64 = 1800;
/// Sliding TTL for CAT market multi-account sticky affinity (1 hour).
pub const MARKET_STICKY_TTL_SECS: i64 = 3600;
/// Hard upper bound on entries retained in the in-memory sticky session map.
pub const STICKY_MAX_ENTRIES: usize = 1024;
/// Maximum pre-stream failover attempts across distinct accounts.
pub const MAX_FAILOVER_ATTEMPTS: usize = 3;
/// Default rate-limit cooldown when upstream does not provide a reset instant (15 minutes).
pub const COOLDOWN_RATE_LIMIT_SECS: i64 = 900;
/// Maximum account-wide cooldown duration (1 hour); lane-level cooldowns keep the full upstream reset.
pub const ACCOUNT_COOLDOWN_CAP_SECS: i64 = 3600;
/// Escalating backoff ladder (seconds) for upstream 5xx / transport errors.
pub const SERVER_ERROR_BACKOFF: [i64; 3] = [30, 120, 600];
/// SQLite `settings` key storing serialized [`PoolAccountState`] entries.
pub const POOL_STATE_SETTING_KEY: &str = "node.connection_pool_state";

/// Multi-account connection pool with sticky session affinity, priority + LRU selection,
/// lane/account cooldowns, and SQLite state persistence.
pub struct ConnectionPool {
    inner: Arc<Mutex<PoolInner>>,
    store: Mutex<Option<Arc<LocalStore>>>,
    persist_lock: Arc<tokio::sync::Mutex<()>>,
}

impl Default for ConnectionPool {
    fn default() -> Self {
        Self::new()
    }
}

/// RAII lease guard returned by [`ConnectionPool::acquire`].
///
/// Automatically decrements `in_use` on [`Drop`] if neither [`ConnectionPool::record_success`]
/// nor [`ConnectionPool::record_error`] was called (e.g., cancelled or dropped requests).
pub struct LeaseGuard {
    pool: Arc<ConnectionPool>,
    pub connection_id: String,
    pub model: String,
    settled: bool,
}

impl LeaseGuard {
    /// Whether this lease has already been settled via `record_success` or `record_error`.
    pub fn is_settled(&self) -> bool {
        self.settled
    }
}

impl fmt::Debug for LeaseGuard {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("LeaseGuard")
            .field("connection_id", &self.connection_id)
            .field("model", &self.model)
            .field("settled", &self.settled)
            .finish()
    }
}

impl Drop for LeaseGuard {
    fn drop(&mut self) {
        if !self.settled {
            self.settled = true;
            let mut inner = self.pool.lock_inner();
            if let Some(acct) = inner.accounts.get_mut(&self.connection_id) {
                acct.in_use = acct.in_use.saturating_sub(1);
            }
        }
    }
}

impl ConnectionPool {
    /// Create an empty in-memory connection pool.
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(PoolInner::default())),
            store: Mutex::new(None),
            persist_lock: Arc::new(tokio::sync::Mutex::new(())),
        }
    }

    /// Attach a [`LocalStore`] so quota snapshot updates automatically persist to disk.
    pub fn attach_store(&self, store: Arc<LocalStore>) {
        *self.store.lock().unwrap_or_else(|e| e.into_inner()) = Some(store);
    }

    fn lock_inner(&self) -> std::sync::MutexGuard<'_, PoolInner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Inspect an account's current state (cloned) for callers/diagnostics.
    pub fn account_state(&self, conn_id: &str) -> Option<PoolAccountState> {
        self.lock_inner().accounts.get(conn_id).cloned()
    }

    /// Current number of entries in the sticky affinity map (including not-yet-pruned expired entries).
    pub fn sticky_len(&self) -> usize {
        self.lock_inner().sticky.len()
    }
}
