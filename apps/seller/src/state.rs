use crate::{
    accounts::Account,
    config::{Binding, Config},
    keychain,
};
use anyhow::Result;
use asale_client_core::{store::LocalStore, AccountPool, Strategy};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tokio::sync::RwLock;

pub fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}
pub fn data_dir() -> String {
    std::env::var("CHANNEL_NODE_DATA")
        .or_else(|_| std::env::var("MODELCAT_DATA"))
        .unwrap_or_else(|_| {
            let home = home_dir().unwrap_or_else(|| PathBuf::from("."));
            let legacy = home.join(".channel-node");
            (if legacy.exists() {
                legacy
            } else {
                home.join(".modelcat")
            })
            .display()
            .to_string()
        })
}
pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

pub(crate) fn oauth_market_env_allowed() -> bool {
    std::env::var("MODELCAT_ALLOW_OAUTH_MARKET")
        .ok()
        .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true"))
}

/// Return today's local calendar date key (`YYYY-MM-DD`) and local midnight unix timestamp.
pub fn local_date_key_and_midnight() -> (String, i64) {
    use chrono::{Local, TimeZone};
    let now_local = Local::now();
    let date = now_local.date_naive();
    let key = date.format("%Y-%m-%d").to_string();
    let midnight = date
        .and_hms_opt(0, 0, 0)
        .and_then(|ndt| Local.from_local_datetime(&ndt).earliest())
        .map(|dt| dt.timestamp())
        .unwrap_or_else(|| {
            let ts = now();
            ts - ts.rem_euclid(86_400)
        });
    (key, midnight)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UseKind {
    Local,
    CatBuyerSelfFree,
    CatBuyerMarketPaid,
    PrivateSelf,
    PublicMarket,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct LocalRecord {
    pub id: String,
    pub model: String,
    pub status: String,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_tokens: i64,
    pub at: i64,
    pub upstream_bytes_in: u64,
    pub upstream_bytes_out: u64,
    pub gw_bytes_in: u64,
    pub gw_bytes_out: u64,
    #[serde(default)]
    pub source_id: Option<String>,
    #[serde(default)]
    pub source_label: Option<String>,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub http_status: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure_at: Option<FailureAt>,
    #[serde(default)]
    pub duration_ms: Option<u64>,
    #[serde(default)]
    pub gateway: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub use_kind: Option<UseKind>,
}

impl LocalRecord {
    /// Total tokens across input, output, and cache (read + write) tokens.
    pub fn total_tokens(&self) -> u64 {
        (self.input_tokens.max(0) as u64)
            .saturating_add(self.output_tokens.max(0) as u64)
            .saturating_add(self.cache_tokens.max(0) as u64)
    }

    /// Resolve effective accounting classification with backward-compatible fallback
    /// from legacy `gateway` boolean for archived records created before `use_kind`.
    pub fn effective_use_kind(&self) -> UseKind {
        self.use_kind.unwrap_or(if self.gateway {
            UseKind::PublicMarket
        } else {
            UseKind::Local
        })
    }

    /// Strictly true ONLY for public market selling (`UseKind::PublicMarket`).
    /// Local calls, CAT platform buyer calls (`CatBuyerSelfFree`/`CatBuyerMarketPaid`),
    /// and private bridge self-use (`PrivateSelf`) NEVER count toward the daily market cap.
    pub fn counts_toward_market_cap(&self) -> bool {
        self.effective_use_kind() == UseKind::PublicMarket
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureAt {
    ModelRoute,
    Model,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AntigravityEndpoints {
    pub authorize_url: String,
    pub token_url: String,
    pub control_base: String,
    pub inference_base: String,
}

impl Default for AntigravityEndpoints {
    fn default() -> Self {
        Self {
            authorize_url: "https://accounts.google.com/o/oauth2/v2/auth".into(),
            token_url: "https://oauth2.googleapis.com/token".into(),
            control_base: asale_client_core::antigravity::CONTROL.into(),
            inference_base: asale_client_core::antigravity::INFERENCE.into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClaudeOAuthEndpoints {
    pub authorize_url: String,
    pub redirect_uri: String,
    pub token_url: String,
    pub api_base: String,
}

impl Default for ClaudeOAuthEndpoints {
    fn default() -> Self {
        Self {
            authorize_url: crate::connections::claude::CLAUDE_OAUTH_AUTHORIZE_URL.into(),
            redirect_uri: crate::connections::claude::CLAUDE_OAUTH_REDIRECT_URI.into(),
            token_url: crate::connections::claude::CLAUDE_OAUTH_TOKEN_URL.into(),
            api_base: crate::connections::claude::CLAUDE_OAUTH_API_BASE.into(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct OAuthFlowEntry {
    pub value: serde_json::Value,
    pub finished_at: Option<i64>,
}

impl OAuthFlowEntry {
    pub fn pending() -> Self {
        Self {
            value: serde_json::json!({"status": "pending"}),
            finished_at: None,
        }
    }

    pub fn completed(value: serde_json::Value, at: i64) -> Self {
        Self {
            value,
            finished_at: Some(at),
        }
    }
}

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
        | "heal-leaked" | "post-ce-veto" | "mid-comp-veto" | "capslock-veto" | "trim-ta"
        | "shift" | "dead-key" | "recover-s1" | "recover-s2" | "async-refocus"
        | "manual-flush" => raw.to_owned(),
        _ => "other".to_owned(),
    }
}

fn sanitize_ime_reason(raw: &str) -> String {
    match raw {
        "" | "dead-key" | "dead-keydown-streak-s1" | "dead-keydown-streak-s2" | "heal-leaked"
        | "shortcut" | "manual" | "auto" => raw.to_owned(),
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
        if let Some(mut snap) = payload.snapshot {
            snap.last_recovery_stage = snap.last_recovery_stage.min(2);
            self.snapshot = Some(snap);
        }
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

#[derive(Default, Clone, Serialize)]
pub struct Runtime {
    pub connection: String,
    pub last_error: String,
    pub connected_at: i64,
    pub connecting_since: i64,
    pub retry_at: i64,
    pub active: usize,
    pub gw_bytes_in: u64,
    pub gw_bytes_out: u64,
}
pub struct App {
    pub vm_workspace: bool,
    pub(crate) personal_only: bool,
    data_dir: PathBuf,
    pub(crate) pricing: RwLock<crate::pricing::Catalog>,
    pub store: Arc<LocalStore>,
    pub config: RwLock<Config>,
    pub accounts: RwLock<Vec<Account>>,
    pub ollama_models: RwLock<Vec<crate::ollama::Model>>,
    pub pool: Arc<Mutex<AccountPool>>,
    pub local_pool: Arc<Mutex<AccountPool>>,
    pub proxy_clients: Arc<crate::net_policy::ProxyClientCache>,
    pub singbox: Arc<crate::singbox_engine::SingBoxManager>,
    pub cat_relays: Arc<crate::cat_relay::CatRelayManager>,
    pub embedded_terminals: Arc<crate::embedded_terminal::EmbeddedTerminalManager>,
    pub ime_trace: Mutex<ImeTraceStore>,
    pub connection_pool: Arc<crate::connection_pool::ConnectionPool>,
    pub refresh_locks: Mutex<std::collections::HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pub(crate) antigravity_flow: tokio::sync::Mutex<Option<crate::connections::antigravity::Pending>>,
    pub antigravity_endpoints: RwLock<Option<AntigravityEndpoints>>,
    pub(crate) claude_oauth_sessions: tokio::sync::Mutex<crate::connections::claude::PendingStore>,
    pub claude_oauth_endpoints: RwLock<Option<ClaudeOAuthEndpoints>>,
    pub runtime: RwLock<Runtime>,
    pub traffic: RwLock<crate::traffic::History>,
    pub(crate) codex_device: tokio::sync::Mutex<Option<crate::connections::codex::Pending>>,
    pub(crate) quote_submission: tokio::sync::Mutex<()>,
    pub(crate) private_offers_sync: tokio::sync::Mutex<()>,
    pub(crate) quick_bind_in_flight: std::sync::atomic::AtomicBool,
    pub(crate) connection_setup: tokio::sync::Mutex<()>,
    pub(crate) connection_requests: Mutex<std::collections::HashMap<String, crate::connections::ActiveRequest>>,
    pub token: String,
    pub api_token: String,
    pub flows: RwLock<std::collections::HashMap<String, OAuthFlowEntry>>,
    pub submitters: RwLock<std::collections::HashMap<String, crate::oauth::CodeSubmitter>>,
    pub binding: RwLock<Option<Binding>>,
    pub seen: Mutex<std::collections::HashMap<String, i64>>,
    pub records: Mutex<Vec<LocalRecord>>,
    pub mutation: tokio::sync::Mutex<()>,
    pub claude_setup: tokio::sync::Mutex<()>,
    #[cfg(feature = "oauth-preview")]
    pub(crate) claude_oauth_preview: tokio::sync::Mutex<Option<crate::claude_oauth_preview::Session>>,
    pub stopping: std::sync::atomic::AtomicBool,
    pub shutdown_requested: tokio::sync::Notify,
    pub network_stop: tokio::sync::Notify,
    pub private_offers_changed: tokio::sync::Notify,
    pub local_listen_port: std::sync::atomic::AtomicU16,
    pub warmup_state: Mutex<crate::warmup::WarmupRuntimeState>,
    pub warmup_run_lock: tokio::sync::Mutex<()>,
    pub egress_warmup_lock: tokio::sync::Mutex<()>,
    pub egress_warmup_inflight: std::sync::atomic::AtomicBool,
    pub egress_policy_block: Mutex<Option<(u64, String, String)>>,
    pub updater: Arc<crate::updater::UpdaterState>,
    pub daily_market_tokens: Mutex<(String, u64)>,
    pub(crate) pending_quote_disables: Mutex<std::collections::BTreeSet<String>>,
    pub(crate) cat_catalog_gen: std::sync::atomic::AtomicU64,
}
impl App {
    pub async fn open() -> Result<Arc<Self>> {
        Self::open_for_mode(std::env::var_os("MODELCAT_VM_WORKSPACE").is_some()).await
    }

    pub async fn open_for_mode(vm_workspace: bool) -> Result<Arc<Self>> {
        Self::open_with_options(vm_workspace, false).await
    }

    pub async fn open_with_options(vm_workspace: bool, personal_only: bool) -> Result<Arc<Self>> {
        let dir = PathBuf::from(data_dir());
        std::fs::create_dir_all(&dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
        }
        let store = Arc::new(LocalStore::open(&dir.join("node.db").display().to_string()).await?);
        let config: Config = store
            .get_setting("node.config")
            .await?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        config.validate()?;
        config.apply_proxy();
        let accounts = store
            .get_setting("node.accounts")
            .await?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let ollama_models = store
            .get_setting("node.ollama_models")
            .await?
            .map(|value| serde_json::from_str(&value))
            .transpose()?
            .unwrap_or_default();
        let binding =
            keychain::get("node.binding")?.and_then(|s| serde_json::from_str::<Binding>(&s).ok());
        if let Some(b) = &binding {
            b.validate()?;
        }
        let token = match keychain::get("node.local_token")? {
            Some(s) => s,
            None => {
                let s = uuid::Uuid::new_v4().simple().to_string()
                    + &uuid::Uuid::new_v4().simple().to_string();
                keychain::set("node.local_token", &s)?;
                s
            }
        };
        let api_token = match keychain::get("node.api_token")? {
            Some(s) => s,
            None => {
                let s = uuid::Uuid::new_v4().simple().to_string()
                    + &uuid::Uuid::new_v4().simple().to_string();
                keychain::set("node.api_token", &s)?;
                s
            }
        };
        // CLI reads this protected file without loading or printing any subscription credential.
        std::fs::write(dir.join("control.token"), &token)?;
        std::fs::write(dir.join("local-api.token"), &api_token)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(
                dir.join("control.token"),
                std::fs::Permissions::from_mode(0o600),
            )?;
            std::fs::set_permissions(
                dir.join("local-api.token"),
                std::fs::Permissions::from_mode(0o600),
            )?;
        }
        let records: Vec<LocalRecord> = store
            .get_setting("node.records")
            .await?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        crate::token_usage::initialize(&store.pool, &records).await?;
        let (today_key, today_midnight) = local_date_key_and_midnight();
        let initial_market_tokens =
            crate::token_usage::sum_market_tokens_since(&store.pool, today_midnight).await?;
        let traffic = crate::traffic::History::load(&store.pool, now()).await?;
        let (gw_bytes_in, gw_bytes_out) = traffic.totals();
        let connection_pool = Arc::new(crate::connection_pool::ConnectionPool::new());
        connection_pool.load_persisted(&store).await?;
        connection_pool.attach_store(Arc::clone(&store));
        let singbox = Arc::new(crate::singbox_engine::SingBoxManager::with_runtime_dir(
            dir.join("singbox-runtime"),
        ));
        let cat_relays = Arc::new(crate::cat_relay::CatRelayManager::with_singbox(Arc::clone(
            &singbox,
        )));
        let app = Arc::new(Self {
            vm_workspace,
            personal_only,
            data_dir: dir,
            pricing: Default::default(),
            store,
            config: RwLock::new(config),
            accounts: RwLock::new(accounts),
            ollama_models: RwLock::new(ollama_models),
            pool: Arc::new(Mutex::new(AccountPool::new(Strategy::RoundRobin))),
            local_pool: Arc::new(Mutex::new(AccountPool::new(Strategy::RoundRobin))),
            proxy_clients: Arc::new(crate::net_policy::ProxyClientCache::new()),
            singbox,
            cat_relays,
            embedded_terminals: Arc::new(crate::embedded_terminal::EmbeddedTerminalManager::new()),
            ime_trace: Default::default(),
            connection_pool,
            refresh_locks: Default::default(),
            antigravity_flow: Default::default(),
            antigravity_endpoints: Default::default(),
            claude_oauth_sessions: Default::default(),
            claude_oauth_endpoints: Default::default(),
            runtime: RwLock::new(Runtime { gw_bytes_in, gw_bytes_out, ..Runtime::default() }),
            traffic: RwLock::new(traffic),
            codex_device: Default::default(),
            quote_submission: Default::default(),
            private_offers_sync: Default::default(),
            quick_bind_in_flight: std::sync::atomic::AtomicBool::new(false),
            connection_setup: Default::default(),
            connection_requests: Default::default(),
            token,
            api_token,
            flows: Default::default(),
            submitters: Default::default(),
            binding: RwLock::new(binding),
            seen: Default::default(),
            records: Mutex::new(records),
            mutation: Default::default(),
            claude_setup: Default::default(),
            #[cfg(feature = "oauth-preview")]
            claude_oauth_preview: Default::default(),
            stopping: Default::default(),
            shutdown_requested: Default::default(),
            network_stop: Default::default(),
            private_offers_changed: Default::default(),
            local_listen_port: std::sync::atomic::AtomicU16::new(0),
            warmup_state: Default::default(),
            warmup_run_lock: Default::default(),
            egress_warmup_lock: Default::default(),
            egress_warmup_inflight: std::sync::atomic::AtomicBool::new(false),
            egress_policy_block: Mutex::new(None),
            updater: Arc::new(crate::updater::UpdaterState::new()),
            daily_market_tokens: Mutex::new((today_key, initial_market_tokens)),
            pending_quote_disables: Default::default(),
            cat_catalog_gen: Default::default(),
        });
        let _ = app.sanitize_ineligible_market_offers().await?;
        app.rebuild().await;
        Ok(app)
    }

    pub fn oauth_market_allowed(&self) -> bool {
        oauth_market_env_allowed()
    }

    /// Disable any saved enabled market offers whose source is permanently ineligible for public
    /// market selling (while preserving transiently unavailable official API offers and keeping
    /// `local_catalog()` and all local connections 100% intact).
    pub(crate) async fn sanitize_ineligible_market_offers(&self) -> Result<usize> {
        let cfg_snapshot = self.config.read().await.clone();
        let ollama_snapshot = self.ollama_models.read().await.clone();
        let accounts_snapshot = if self.vm_workspace {
            Vec::new()
        } else {
            self.accounts.read().await.clone()
        };
        let mut cfg = cfg_snapshot.clone();
        let mut disabled = 0usize;
        for offer in &mut cfg.offers {
            if !offer.enabled {
                continue;
            }
            if let Err(err) = self.market_source_allowed_with_snapshots(
                &offer.provider,
                &offer.upstream_model,
                Some(&offer.wire),
                &cfg_snapshot,
                &ollama_snapshot,
                &accounts_snapshot,
            ) {
                if err.is_policy_local_only() {
                    tracing::info!(
                        model = %offer.model,
                        provider = %offer.provider,
                        reason = err.message(),
                        "disabling policy-ineligible saved market offer"
                    );
                    offer.enabled = false;
                    disabled += 1;
                } else {
                    tracing::debug!(
                        model = %offer.model,
                        provider = %offer.provider,
                        reason = err.message(),
                        "preserving transiently unavailable market offer on startup"
                    );
                }
            }
        }
        if disabled > 0 {
            self.store
                .set_setting("node.config", &serde_json::to_string(&cfg)?)
                .await?;
            *self.config.write().await = cfg;
        }
        Ok(disabled)
    }

    pub(crate) fn clear_pending_quote_disable(&self, model: &str) {
        self.pending_quote_disables
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(model);
    }

    pub(crate) fn clear_all_pending_quote_disables(&self) {
        self.pending_quote_disables
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
    }

    pub(crate) fn has_pending_quote_disables(&self) -> bool {
        !self
            .pending_quote_disables
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_empty()
    }

    /// Notify CAT gateway to disable quotes, serialized with `quote_submission` so a concurrent
    /// `submit_quotes` cannot race with or overwrite the disable. Any transient failure is logged
    /// at `warn!` and queued in `pending_quote_disables` for retry on next WS reconnect / status sync.
    pub(crate) async fn disable_gateway_quotes(
        &self,
        models: Vec<String>,
        context: &'static str,
    ) -> Vec<String> {
        if models.is_empty() {
            return Vec::new();
        }
        let _batch = self.quote_submission.lock().await;
        let Some(binding) = self.binding.read().await.clone() else {
            return Vec::new();
        };
        let mut failed = Vec::new();
        for model in models {
            let re_enabled = self
                .config
                .read()
                .await
                .offers
                .iter()
                .any(|o| o.model == model && o.enabled);
            if re_enabled {
                self.clear_pending_quote_disable(&model);
                continue;
            }
            match crate::gateway::disable_quote(&binding, &model).await {
                Ok(()) => {
                    self.clear_pending_quote_disable(&model);
                }
                Err(err) => {
                    let gateway_status = err
                        .downcast_ref::<crate::gateway::GatewayHttpError>()
                        .map(|e| e.status);
                    tracing::warn!(
                        model = %model,
                        context,
                        gateway_status = ?gateway_status,
                        error = %err,
                        "CAT quote disable failed; queued for retry"
                    );
                    self.pending_quote_disables
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .insert(model.clone());
                    failed.push(model);
                }
            }
        }
        failed
    }

    /// Retry any previously failed CAT quote disables (invoked on WS reconnect and status sync).
    pub(crate) async fn flush_pending_quote_disables(&self) {
        let pending: Vec<String> = self
            .pending_quote_disables
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .cloned()
            .collect();
        if pending.is_empty() {
            return;
        }
        let _ = self
            .disable_gateway_quotes(pending, "retry_pending_disable")
            .await;
    }
    pub fn data_dir_path(&self) -> PathBuf {
        self.data_dir.clone()
    }
    pub fn refresh_lock(&self, conn_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut locks = self.refresh_locks.lock().unwrap_or_else(|e| e.into_inner());
        locks
            .entry(conn_id.to_owned())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }
    pub async fn antigravity_endpoints(&self) -> AntigravityEndpoints {
        self.antigravity_endpoints
            .read()
            .await
            .clone()
            .unwrap_or_default()
    }
    pub async fn set_antigravity_endpoints(&self, endpoints: Option<AntigravityEndpoints>) {
        *self.antigravity_endpoints.write().await = endpoints;
    }
    pub async fn claude_oauth_endpoints(&self) -> ClaudeOAuthEndpoints {
        self.claude_oauth_endpoints
            .read()
            .await
            .clone()
            .unwrap_or_default()
    }
    pub async fn set_claude_oauth_endpoints(&self, endpoints: Option<ClaudeOAuthEndpoints>) {
        *self.claude_oauth_endpoints.write().await = endpoints;
    }

    /// Compute the effective workspace-global CAT gateway origin given `cfg` and `binding`.
    pub(crate) fn effective_global_cat_gateway(
        &self,
        cfg: &Config,
        binding: Option<&Binding>,
    ) -> String {
        if !cfg.cat_relay.gateway_url.trim().is_empty() {
            crate::cat_relay::validate_gateway_url(&cfg.cat_relay.gateway_url)
                .unwrap_or_else(|_| crate::cat_relay::DEFAULT_CAT_GATEWAY_URL.to_owned())
        } else if let Some(bound_gw) =
            binding.and_then(|b| crate::cat_relay::validate_gateway_url(&b.gateway_url).ok())
        {
            bound_gw
        } else {
            crate::cat_relay::DEFAULT_CAT_GATEWAY_URL.to_owned()
        }
    }

    /// Return the stored global CAT key ONLY if it is bound to `target_origin`.
    /// When `CAT_RELAY_GLOBAL_KEY_ORIGIN_REF` is present, its normalized origin must match
    /// `target_origin`; when absent (legacy key), `effective_global_origin` must match `target_origin`.
    pub(crate) fn global_cat_key_for_origin(
        &self,
        target_origin: &str,
        effective_global_origin: &str,
    ) -> Result<Option<String>> {
        let Some(secret) = keychain::get(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF)?
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
        else {
            return Ok(None);
        };
        let bound_origin = keychain::get(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF)?
            .and_then(|s| crate::cat_relay::validate_gateway_url(&s).ok());
        let allowed_origin = bound_origin.as_deref().unwrap_or(effective_global_origin);
        if allowed_origin == target_origin {
            Ok(Some(secret))
        } else {
            Ok(None)
        }
    }

    /// Resolve the workspace-global CAT relay gateway URL, effective Bearer token, and token source:
    /// - `effective_gateway_url`: `cfg.cat_relay.gateway_url` (if non-empty & valid)
    ///   -> `Binding.gateway_url` (if bound & valid) -> `"https://token.opendot.pro"`.
    /// - `effective_token`: `keychain[CAT_RELAY_GLOBAL_KEY_REF]` bound to `effective_gateway_url` (`"global_key"`)
    ///   -> `Binding.node_secret` when `Binding.gateway_url` matches `effective_gateway_url` (`"bound_node"`)
    ///   -> `None` (`"none"`).
    pub(crate) async fn resolve_global_cat_relay(
        &self,
        cfg: &Config,
    ) -> (String, Option<String>, &'static str) {
        let binding = self.binding.read().await.clone();
        let effective_gateway_url = self.effective_global_cat_gateway(cfg, binding.as_ref());

        if let Ok(Some(secret)) =
            self.global_cat_key_for_origin(&effective_gateway_url, &effective_gateway_url)
        {
            return (effective_gateway_url, Some(secret), "global_key");
        }

        if let Some(bound) = binding {
            if crate::cat_relay::validate_gateway_url(&bound.gateway_url)
                .ok()
                .as_deref()
                == Some(effective_gateway_url.as_str())
                && !bound.node_secret.trim().is_empty()
            {
                return (
                    effective_gateway_url,
                    Some(bound.node_secret.trim().to_owned()),
                    "bound_node",
                );
            }
        }

        (effective_gateway_url, None, "none")
    }

    /// Resolve the CAT relay Bearer token: explicit override -> legacy per-account keychain
    /// (`cat_relay_key.<conn_id>`) -> workspace-global keychain (`cat_relay.global_key`)
    /// -> bound node's `Binding.node_secret` when bound to the same CAT gateway origin.
    pub async fn resolve_cat_relay_token(
        &self,
        gateway_url: &str,
        auth_key_ref: Option<&str>,
        override_token: Option<&str>,
    ) -> std::result::Result<String, crate::net_policy::EgressError> {
        self.resolve_cat_relay_auth(gateway_url, auth_key_ref, override_token)
            .await
            .map(|(token, _)| token)
    }

    /// Resolve CAT relay credentials as `(bearer_token, optional_seller_node_id)`.
    /// When falling back to `Binding.node_secret`, also returns `Some(bound.node_id)` so
    /// `/market/api/egress/profile` can authenticate bound seller nodes with `X-Node-ID`.
    pub async fn resolve_cat_relay_auth(
        &self,
        gateway_url: &str,
        auth_key_ref: Option<&str>,
        override_token: Option<&str>,
    ) -> std::result::Result<(String, Option<String>), crate::net_policy::EgressError> {
        use crate::net_policy::EgressError;

        let normalized_gateway = crate::cat_relay::validate_gateway_url(gateway_url)
            .map_err(EgressError::InvalidProxyUrl)?;

        if let Some(raw) = override_token.map(str::trim).filter(|s| !s.is_empty()) {
            return Ok((raw.to_owned(), None));
        }

        if let Some(key_ref) = auth_key_ref.map(str::trim).filter(|s| !s.is_empty()) {
            if crate::cat_relay::is_valid_cat_relay_key_ref(key_ref) {
                let stored = keychain::get(key_ref).map_err(|e| {
                    EgressError::CatRelayBridgeFailed(format!("无法读取钥匙串：{e}"))
                })?;
                if let Some(secret) = stored
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty())
                {
                    return Ok((secret, None));
                }
            }
        }

        let cfg = self.config.read().await.clone();
        let binding = self.binding.read().await.clone();
        let effective_global_gw = self.effective_global_cat_gateway(&cfg, binding.as_ref());

        let global_stored = self
            .global_cat_key_for_origin(&normalized_gateway, &effective_global_gw)
            .map_err(|e| EgressError::CatRelayBridgeFailed(format!("无法读取凭据库：{e}")))?;
        if let Some(secret) = global_stored {
            return Ok((secret, None));
        }

        if let Some(bound) = binding {
            if crate::cat_relay::validate_gateway_url(&bound.gateway_url)
                .ok()
                .as_deref()
                == Some(normalized_gateway.as_str())
                && !bound.node_secret.trim().is_empty()
            {
                let node_id = (!bound.node_id.trim().is_empty())
                    .then(|| bound.node_id.trim().to_owned());
                return Ok((bound.node_secret.trim().to_owned(), node_id));
            }
        }

        Err(EgressError::CatRelayAuthMissing)
    }

    /// Resolve effective proxy URL for any `AccountNetworkPolicy`, starting or reusing
    /// a local loopback CAT relay bridge (`http://127.0.0.1:<port>`) for `EgressMode::CatRelay`.
    pub async fn resolve_effective_proxy_url(
        &self,
        policy: &crate::net_policy::AccountNetworkPolicy,
        config: &Config,
    ) -> std::result::Result<Option<String>, crate::net_policy::EgressError> {
        self.resolve_effective_proxy_url_with_token(policy, config, None)
            .await
    }

    /// Same as [`resolve_effective_proxy_url`], with an optional in-memory CAT token override
    /// (used during OAuth setup or pre-save probe before persisting to keychain).
    pub async fn resolve_effective_proxy_url_with_token(
        &self,
        policy: &crate::net_policy::AccountNetworkPolicy,
        config: &Config,
        override_token: Option<&str>,
    ) -> std::result::Result<Option<String>, crate::net_policy::EgressError> {
        use crate::net_policy::{EgressError, EgressMode, ProxyClientCache};

        match &policy.mode {
            EgressMode::CatRelay {
                gateway_url,
                region,
                account_slot,
                auth_key_ref,
            } => {
                let normalized_gateway = if !gateway_url.trim().is_empty() {
                    crate::cat_relay::validate_gateway_url(gateway_url)
                        .map_err(EgressError::InvalidProxyUrl)?
                } else if !config.cat_relay.gateway_url.trim().is_empty() {
                    crate::cat_relay::validate_gateway_url(&config.cat_relay.gateway_url)
                        .map_err(EgressError::InvalidProxyUrl)?
                } else {
                    self.resolve_global_cat_relay(config).await.0
                };
                let normalized_region =
                    crate::cat_relay::normalize_region(region.as_deref())
                        .map_err(EgressError::InvalidProxyUrl)?;
                let (token, node_id) = self
                    .resolve_cat_relay_auth(
                        &normalized_gateway,
                        auth_key_ref.as_deref(),
                        override_token,
                    )
                    .await?;
                let bridge_url = self
                    .cat_relays
                    .ensure_proxy_with_node(
                        &normalized_gateway,
                        &token,
                        normalized_region.as_deref(),
                        account_slot.as_deref(),
                        node_id.as_deref(),
                    )
                    .await
                    .map_err(EgressError::CatRelayBridgeFailed)?;
                Ok(Some(bridge_url))
            }
            _ => ProxyClientCache::resolve_proxy(policy, config),
        }
    }

    /// Return a cached strict `reqwest::Client` for `policy` (supporting `CatRelay` via
    /// cached loopback bridge and `bypass_loopback = true`).
    pub async fn client_for_policy(
        &self,
        policy: &crate::net_policy::AccountNetworkPolicy,
        config: &Config,
        streaming: bool,
    ) -> std::result::Result<reqwest::Client, crate::net_policy::EgressError> {
        self.client_for_policy_with_token(policy, config, streaming, None)
            .await
    }

    /// Same as [`client_for_policy`], with an optional in-memory CAT token override.
    pub async fn client_for_policy_with_token(
        &self,
        policy: &crate::net_policy::AccountNetworkPolicy,
        config: &Config,
        streaming: bool,
        override_token: Option<&str>,
    ) -> std::result::Result<reqwest::Client, crate::net_policy::EgressError> {
        let proxy_url = self
            .resolve_effective_proxy_url_with_token(policy, config, override_token)
            .await?;
        self.proxy_clients
            .client_for_resolved(proxy_url, streaming, true)
    }
    pub async fn save_config(&self, cfg: Config) -> Result<()> {
        let _guard = self.mutation.lock().await;
        self.save_config_locked(cfg).await
    }
    pub(crate) async fn save_config_locked(&self, cfg: Config) -> Result<()> {
        cfg.validate()?;
        for model in self.ollama_models.read().await.iter() {
            let id = model.id();
            anyhow::ensure!(
                !cfg.offers.iter().any(|offer| crate::ollama::conflicts(offer, &id)),
                "offer conflicts with registered model {id}"
            );
        }
        if self.config.read().await.claude_api_proxy_setting() != cfg.claude_api_proxy_setting() {
            let _setup = self.claude_setup.lock().await;
            crate::claude_api::require_recheck()?;
            return self.persist_config(cfg).await;
        }
        self.persist_config(cfg).await
    }
    pub async fn set_paused(&self, paused: bool) -> Result<()> {
        let _guard = self.mutation.lock().await;
        self.set_paused_locked(paused).await
    }
    pub(crate) async fn set_paused_locked(&self, paused: bool) -> Result<()> {
        let mut cfg = self.config.read().await.clone();
        cfg.paused = paused;
        self.persist_config(cfg).await
    }
    pub async fn set_private_bridge_paused(&self, paused: bool) -> Result<()> {
        let _guard = self.mutation.lock().await;
        self.set_private_bridge_paused_locked(paused).await
    }
    pub(crate) async fn set_private_bridge_paused_locked(&self, paused: bool) -> Result<()> {
        let mut cfg = self.config.read().await.clone();
        cfg.private_bridge_paused = paused;
        self.persist_config(cfg).await?;
        self.private_offers_changed.notify_one();
        Ok(())
    }
    pub fn set_local_listen_port(&self, port: u16) {
        self.local_listen_port
            .store(port, std::sync::atomic::Ordering::Relaxed);
    }
    pub fn local_listen_port(&self) -> Option<u16> {
        let port = self
            .local_listen_port
            .load(std::sync::atomic::Ordering::Relaxed);
        (port != 0).then_some(port)
    }
    async fn persist_config(&self, cfg: Config) -> Result<()> {
        self.store
            .set_setting("node.config", &serde_json::to_string(&cfg)?)
            .await?;
        cfg.apply_proxy();
        *self.config.write().await = cfg;
        self.rebuild().await;
        Ok(())
    }
    pub fn shutdown_cat_relays(&self) {
        self.cat_relays.shutdown();
        self.singbox.shutdown();
        self.proxy_clients.clear_canaries();
        if let Ok(mut guard) = self.egress_policy_block.lock() {
            *guard = None;
        }
    }
    pub fn set_egress_policy_block(&self, generation: u64, reason: &str, message: &str) {
        if self.cat_relays.current_generation() != generation {
            return;
        }
        if let Ok(mut guard) = self.egress_policy_block.lock() {
            *guard = Some((generation, reason.to_owned(), message.to_owned()));
        }
    }
    pub fn clear_egress_policy_block(&self, generation: u64) {
        if self.cat_relays.current_generation() != generation {
            return;
        }
        if let Ok(mut guard) = self.egress_policy_block.lock() {
            if guard.as_ref().is_some_and(|(stored_gen, _, _)| *stored_gen == generation) {
                *guard = None;
            }
        }
    }
    pub fn current_egress_policy_block(&self) -> Option<(String, String)> {
        let gen = self.cat_relays.current_generation();
        let guard = self.egress_policy_block.lock().ok()?;
        let (stored_gen, reason, message) = guard.as_ref()?;
        if *stored_gen == gen {
            Some((reason.clone(), message.clone()))
        } else {
            None
        }
    }
    pub async fn drain(&self) {
        {
            let _runtime = self.runtime.write().await;
            self.stopping
                .store(true, std::sync::atomic::Ordering::SeqCst);
        }
        self.config.write().await.paused = true;
        let _ = self.connection_pool.persist_state(&self.store).await;
        let terminals = Arc::clone(&self.embedded_terminals);
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            tokio::task::spawn_blocking(move || terminals.shutdown_all()),
        )
        .await;
        self.shutdown_cat_relays();
        self.network_stop.notify_one();
        loop {
            let runtime = self.runtime.read().await;
            if runtime.active == 0 && matches!(runtime.connection.as_str(), "drained" | "unbound") {
                break;
            }
            drop(runtime);
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    }
    pub async fn save_accounts(&self, accounts: Vec<Account>) -> Result<()> {
        self.store
            .set_setting("node.accounts", &serde_json::to_string(&accounts)?)
            .await?;
        *self.accounts.write().await = accounts;
        self.rebuild().await;
        Ok(())
    }
    pub async fn rebuild(&self) {
        let cfg = self.config.read().await.clone();
        let accounts = self.accounts.read().await.clone();
        let allow_oauth_market = self.oauth_market_allowed();
        let mut market_runtime = Vec::new();
        let mut local_runtime = Vec::new();
        for a in accounts.iter().filter(|a| !self.vm_workspace && a.enabled) {
            let market_models: Vec<_> = cfg
                .offers
                .iter()
                .filter(|o| {
                    o.enabled
                        && o.provider == a.provider
                        && (a.models_checked_at.is_none()
                            || a.models.contains(&o.upstream_model))
                })
                .map(|o| o.upstream_model.clone())
                .collect();
            let market_eligible = match a.provider.as_str() {
                "claude" => false,
                "codex" | "kiro" => allow_oauth_market,
                "custom" => a
                    .upstream_base
                    .as_deref()
                    .and_then(crate::connections::normalize_origin)
                    .as_deref()
                    == Some("https://api.openai.com"),
                _ => false,
            };
            let mut m =
                asale_client_core::pool::AccountRuntime::new(&a.provider, &a.id, &a.token_ref)
                    .with_models(&market_models);
            m.sell_enabled = market_eligible && !market_models.is_empty();
            m.sell_models = if market_eligible {
                market_models
            } else {
                Vec::new()
            };
            m.expires_at = a.expires_at;
            m.upstream_account_id = a.upstream_account_id.clone();
            m.upstream_base = a.upstream_base.clone();
            m.upstream_wire = Some(asale_protocol::ids::Wire::Responses);
            m.upstream_responses = true;
            m.concurrency_max = cfg.concurrency as u32;
            market_runtime.push(m);

            let mut local_models: Vec<String> = if a.models_checked_at.is_some() {
                a.models.clone()
            } else {
                let mut ms: Vec<String> = cfg
                    .offers
                    .iter()
                    .filter(|o| o.provider == a.provider)
                    .map(|o| o.upstream_model.clone())
                    .collect();
                ms.extend(a.models.iter().cloned());
                ms
            };
            local_models.sort_unstable();
            local_models.dedup();
            let mut l =
                asale_client_core::pool::AccountRuntime::new(&a.provider, &a.id, &a.token_ref)
                    .with_models(&local_models);
            l.sell_enabled = !local_models.is_empty();
            l.sell_models = local_models;
            l.expires_at = a.expires_at;
            l.upstream_account_id = a.upstream_account_id.clone();
            l.upstream_base = a.upstream_base.clone();
            l.upstream_wire = Some(asale_protocol::ids::Wire::Responses);
            l.upstream_responses = true;
            l.concurrency_max = cfg.concurrency as u32;
            local_runtime.push(l);
        }
        self.pool
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .set_accounts(market_runtime);
        self.local_pool
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .set_accounts(local_runtime);
    }
    /// O(1) read of today's cumulative outbound market/gateway tokens (input + output + cache).
    ///
    /// Strictly excludes local personal calls (`gateway == false`) and automatically resets to `0`
    /// after local midnight rollover.
    pub fn today_market_tokens(&self) -> u64 {
        let (today_key, _) = local_date_key_and_midnight();
        let mut guard = self
            .daily_market_tokens
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if guard.0 != today_key {
            guard.0 = today_key;
            guard.1 = 0;
        }
        guard.1
    }

    /// Whether the seller's daily outbound market token cap is currently reached under `guard`.
    ///
    /// Strictly for CAT market sales — NEVER used to block local user calls.
    pub fn is_daily_market_cap_reached_for(&self, guard: &crate::config::QuotaGuardConfig) -> bool {
        guard.enabled
            && guard.daily_max_tokens > 0
            && self.today_market_tokens() >= guard.daily_max_tokens
    }

    /// Async convenience wrapper checking [`Self::is_daily_market_cap_reached_for`] against
    /// the current workspace config.
    pub async fn is_daily_market_cap_reached(&self) -> bool {
        let guard = self.config.read().await.quota_guard.clone();
        self.is_daily_market_cap_reached_for(&guard)
    }

    pub async fn add_record(&self, record: LocalRecord) {
        let _guard = self.mutation.lock().await;
        let mut recent = self.records.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if !recent.iter().any(|r| r.id == record.id) {
            recent.push(record.clone());
            let excess = recent.len().saturating_sub(1000);
            recent.drain(..excess);
        }
        let encoded = serde_json::to_string(&recent).expect("serializable request records");
        match crate::token_usage::save(&self.store.pool, &record, &encoded).await {
            Ok(inserted) => {
                if inserted {
                    *self.records.lock().unwrap_or_else(|e| e.into_inner()) = recent;
                    if record.counts_toward_market_cap() {
                        let (today_key, today_midnight) = local_date_key_and_midnight();
                        if record.at >= today_midnight {
                            let added = record.total_tokens();
                            let mut daily = self
                                .daily_market_tokens
                                .lock()
                                .unwrap_or_else(|e| e.into_inner());
                            if daily.0 != today_key {
                                daily.0 = today_key;
                                daily.1 = 0;
                            }
                            daily.1 = daily.1.saturating_add(added);
                        }
                    }
                }
            }
            Err(e) => tracing::error!("record persistence failed: {e}"),
        }
    }
}
