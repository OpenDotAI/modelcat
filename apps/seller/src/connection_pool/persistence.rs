use super::state::PoolInner;
use super::{ConnectionPool, PoolAccountState, POOL_STATE_SETTING_KEY};
use asale_client_core::store::LocalStore;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

impl ConnectionPool {
    async fn persist_inner_to_store(
        inner: &Arc<Mutex<PoolInner>>,
        persist_lock: &Arc<tokio::sync::Mutex<()>>,
        store: &LocalStore,
    ) -> anyhow::Result<()> {
        let _guard = persist_lock.lock().await;
        let snapshot = {
            let guard = inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.accounts.clone()
        };
        let encoded = serde_json::to_string(&snapshot)?;
        store.set_setting(POOL_STATE_SETTING_KEY, &encoded).await?;
        Ok(())
    }

    pub(super) fn schedule_background_persist(&self) {
        let store = self
            .store
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let Some(store) = store else {
            return;
        };
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let inner = Arc::clone(&self.inner);
        let persist_lock = Arc::clone(&self.persist_lock);
        handle.spawn(async move {
            if let Err(err) = Self::persist_inner_to_store(&inner, &persist_lock, &store).await {
                tracing::debug!(error = %err, "background connection_pool persist failed");
            }
        });
    }

    /// Load previously persisted [`PoolAccountState`] map from SQLite `settings`,
    /// discarding stale `codex_quota` windows whose `reset_at` is already in the past.
    pub async fn load_persisted(&self, store: &LocalStore) -> anyhow::Result<()> {
        self.load_persisted_at(store, crate::state::now()).await
    }

    /// Deterministic variant of [`Self::load_persisted`] evaluating staleness at `now`.
    pub async fn load_persisted_at(&self, store: &LocalStore, now: i64) -> anyhow::Result<()> {
        let Some(raw) = store.get_setting(POOL_STATE_SETTING_KEY).await? else {
            return Ok(());
        };
        if raw.trim().is_empty() {
            return Ok(());
        }
        let mut loaded: BTreeMap<String, PoolAccountState> = serde_json::from_str(&raw)?;
        for acct in loaded.values_mut() {
            acct.in_use = 0;
            acct.last_use_seq = 0;
            acct.codex_quota = acct.codex_quota.take().and_then(|q| q.prune_expired(now));
            acct.claude_quota = acct.claude_quota.take().and_then(|q| q.prune_expired(now));
        }
        let mut inner = self.lock_inner();
        inner.accounts = loaded;
        Ok(())
    }

    /// Persist the current [`PoolAccountState`] map to SQLite `settings`.
    pub async fn persist_state(&self, store: &LocalStore) -> anyhow::Result<()> {
        Self::persist_inner_to_store(&self.inner, &self.persist_lock, store).await
    }
}
