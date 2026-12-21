mod accounts_api;
mod assets;
mod auth;
mod bridge_api;
mod cat_api;
mod cat_check_api;
mod compression;
mod launcher_api;
mod local_router;
mod ssh_proxy;
mod status;
mod terminal_api;
mod terminal_clipboard;
mod terminal_files;
mod terminal_ws;

#[cfg(test)]
mod tests_compat_cat_relay;
#[cfg(test)]
mod tests_compat_routing;
#[cfg(test)]
mod tests_compat_terminal;
#[cfg(test)]
mod tests_compression;
#[cfg(test)]
mod tests_terminal_files;
#[cfg(test)]
mod tests_terminal_policy;

pub use local_router::local_router;
pub(crate) use local_router::{buffered_response, prepare_codex_body, trial_saved_model};
pub(crate) use ssh_proxy::SshProxyWsTicketStore;
pub(crate) use status::claude_view;
pub use terminal_api::{spawn_egress_proxy_warmup, warm_up_default_egress_proxy};
pub use terminal_files::{is_forbidden_preview_path, is_forbidden_preview_path_with_home};

#[cfg(test)]
#[allow(unused_imports)]
use {
    accounts_api::submit_quotes,
    axum::{
        body::Body,
        extract::{Query, State},
        http::{HeaderMap, StatusCode, Uri},
        response::IntoResponse,
        Json,
    },
    base64::{engine::general_purpose::STANDARD as B64, Engine},
    cat_api::{save_cat_relay_config, CatRelayConfigUpdate},
    cat_check_api::{cat_relay_check, cat_relay_profile, CatRelayCheckInput, CatRelayProfileQuery},
    crate::{
        config::{Binding, Config},
        connections, keychain,
        state::App,
    },
    launcher_api::{
        launcher_agy_preview, launcher_claude_preview, launcher_codex_preview,
        resolve_launcher_target,
    },
    local_router::{local_proxy_with_trace, parse_scoped_path, upstream_error},
    serde_json::{json, Value},
    status::save_config,
    terminal_api::{classify_egress_proxy_error, TerminalProxyFailureReason},
    terminal_clipboard::{prune_clipboard_images_dir_with_limits, CLIPBOARD_IMAGE_MAX_AGE},
    terminal_files::{
        build_download_content_disposition,
        open_regular_preview_file_nofollow, percent_encode_header_value, preview_home_dir,
        sanitize_download_filename, TERMINAL_TEXT_MAX_BYTES,
    },
};

use crate::{connections as conns, state::App as AppState};
use axum::{
    middleware,
    routing::{delete, get, post, put},
    Router,
};
use std::sync::Arc;

pub fn router(app: Arc<AppState>) -> Router {
    let protected = Router::new()
        .route("/api/status", get(status::status))
        .route("/api/activity", get(status::activity))
        .route("/api/request-history", get(status::request_history))
        .route("/api/request-history/:id", get(status::request_detail))
        .route("/api/traffic/:range", get(status::traffic))
        .route("/api/token-usage/:range", get(status::token_usage))
        .route("/api/connections", get(conns::list).post(conns::connect))
        .route("/api/connections/:id", post(conns::update))
        .route("/api/connections/codex/start", post(conns::codex::start))
        .route("/api/connections/codex/:id/browser", get(conns::codex::browser_launch))
        .route("/api/connections/codex/:id/callback", post(conns::codex::callback))
        .route("/api/connections/codex/:id/poll", post(conns::codex::poll))
        .route("/api/connections/codex/:id/cancel", post(conns::codex::cancel))
        .route("/api/connections/antigravity/start", post(conns::antigravity::start))
        .route("/api/connections/antigravity/:id/browser", get(conns::antigravity::browser_launch))
        .route("/api/connections/antigravity/:id/callback", post(conns::antigravity::callback))
        .route("/api/connections/antigravity/:id/poll", post(conns::antigravity::poll))
        .route("/api/connections/antigravity/:id/cancel", post(conns::antigravity::cancel))
        .route("/api/connections/claude/oauth/start", post(conns::claude::start))
        .route("/api/connections/claude/oauth/complete", post(conns::claude::complete))
        .route("/api/connections/claude/oauth/cancel", post(conns::claude::cancel))
        .route("/api/connections/claude/oauth/:id/browser", get(conns::claude::browser_launch))
        .route("/api/connections/claude/oauth/:id/cancel", post(conns::claude::cancel_by_path))
        .route("/api/connections/:id/test", post(conns::test_connection))
        .route("/api/connections/:id/refresh", post(conns::refresh))
        .route("/api/connections/:id/rename", post(conns::rename))
        .route("/api/connections/:id/check", post(conns::recheck))
        .route("/api/connections/:id/private-bridge", put(conns::set_private_bridge))
        .route("/api/connections/:id/enabled", put(conns::set_enabled))
        .route("/api/connections/:id/remove", post(conns::remove))
        .route("/api/private-bridge/pause", put(accounts_api::set_private_bridge_pause))
        .route("/api/pool/status", get(launcher_api::pool_status))
        .route("/api/launcher/terminals", get(launcher_api::launcher_terminals))
        .route("/api/launcher/terminals/preferred", post(launcher_api::launcher_set_preferred))
        .route("/api/launcher/project-dir", post(launcher_api::launcher_set_project_dir))
        .route("/api/launcher/preferences", post(launcher_api::launcher_set_preferences))
        .route("/api/launcher/agy/preview", post(launcher_api::launcher_agy_preview))
        .route("/api/launcher/agy/launch", post(launcher_api::launcher_agy_launch))
        .route("/api/launcher/codex/preview", post(launcher_api::launcher_codex_preview))
        .route("/api/launcher/codex/launch", post(launcher_api::launcher_codex_launch))
        .route("/api/launcher/claude/preview", post(launcher_api::launcher_claude_preview))
        .route("/api/launcher/claude/launch", post(launcher_api::launcher_claude_launch))
        .route("/api/terminal/proxy-status", get(terminal_api::terminal_proxy_status))
        .route(
            "/api/terminal/sessions",
            get(terminal_api::terminal_sessions_list).post(terminal_api::terminal_sessions_create),
        )
        .route(
            "/api/terminal/sessions/:id",
            delete(terminal_api::terminal_sessions_delete),
        )
        .route(
            "/api/terminal/sessions/:id/resize",
            post(terminal_api::terminal_sessions_resize),
        )
        .route(
            "/api/terminal/sessions/:id/ticket",
            post(terminal_api::terminal_sessions_ticket),
        )
        .route(
            "/api/terminal/sessions/:id/scrollback",
            get(terminal_api::terminal_sessions_scrollback),
        )
        .route(
            "/api/terminal/sessions/:id/artifacts",
            get(terminal_api::terminal_sessions_artifacts),
        )
        .route(
            "/api/terminal/sessions/:id/input",
            post(terminal_api::terminal_sessions_input),
        )
        .route(
            "/api/terminal/sessions/:id/ack",
            post(terminal_api::terminal_sessions_ack),
        )
        .route("/api/terminal/files", get(terminal_files::terminal_files_list))
        .route("/api/terminal/files-stat", post(terminal_files::terminal_files_stat))
        .route("/api/terminal/file-content", get(terminal_files::terminal_file_content))
        .route("/api/terminal/files/download", get(terminal_files::terminal_file_download))
        .route(
            "/api/terminal/clipboard-image",
            post(terminal_clipboard::terminal_clipboard_image)
                .layer(axum::extract::DefaultBodyLimit::max(24 << 20)),
        )
        .route(
            "/api/ssh-proxy/:host_id/api/terminal/sessions/:id/ws-ticket",
            post(ssh_proxy::ssh_proxy_terminal_ws_ticket),
        )
        .route(
            "/api/ssh-proxy/:host_id/api/terminal/clipboard-image",
            post(ssh_proxy::ssh_proxy_clipboard_image)
                .layer(axum::extract::DefaultBodyLimit::max(24 << 20)),
        )
        .route(
            "/api/ssh-proxy/:host_id/*rest",
            axum::routing::any(ssh_proxy::ssh_proxy_http),
        )
        .route(
            "/api/terminal/ime-trace",
            get(terminal_api::terminal_ime_trace_get)
                .post(terminal_api::terminal_ime_trace_post)
                .delete(terminal_api::terminal_ime_trace_delete)
                .layer(axum::extract::DefaultBodyLimit::max(64 << 10)),
        )
        .route("/api/inference/test", post(conns::trial))
        .route("/api/config", get(status::config).post(status::save_config))
        .route("/api/warmup/run", post(status::run_warmup))
        .route(
            "/api/cat-relay/config",
            get(cat_api::cat_relay_config).put(cat_api::save_cat_relay_config),
        )
        .route("/api/cat-relay/regions", get(cat_api::cat_relay_regions))
        .route("/api/cat-relay/profile", get(cat_check_api::cat_relay_profile))
        .route("/api/cat-relay/check", post(cat_check_api::cat_relay_check))
        .route("/api/cat-platform/account-summary", get(cat_api::cat_platform_account_summary))
        .route(
            "/api/cat-platform/bridge/quick-bind",
            post(bridge_api::cat_platform_bridge_quick_bind),
        )
        .route("/api/bind", post(bridge_api::bind))
        .route("/api/unbind", post(bridge_api::unbind))
        .route("/api/import", post(accounts_api::import))
        .route("/api/models/discover", post(accounts_api::discover))
        .route("/api/import/kiro", post(accounts_api::import_kiro))
        .route("/api/accounts/state", post(accounts_api::account_state))
        .route("/api/oauth/start", post(accounts_api::oauth_start))
        .route("/api/oauth/:id", get(accounts_api::oauth_result))
        .route("/api/oauth/:id/code", post(accounts_api::oauth_code))
        .route("/api/quotes/save", post(accounts_api::save_quotes))
        .route("/api/quotes/submit", post(accounts_api::submit_quotes))
        .route("/api/market/pricing", get(accounts_api::market_pricing))
        .route("/api/earnings", get(accounts_api::earnings))
        .route("/api/earnings/withdraw", post(accounts_api::withdraw_earnings))
        .route("/api/proxy/test", post(accounts_api::proxy_test))
        .route("/api/proxy/claude-oauth", post(accounts_api::oauth_proxy_test))
        .route("/api/probe", post(local_router::probe))
        .route("/api/local-key", get(launcher_api::local_key))
        .route("/api/claude-key", post(accounts_api::connect_claude))
        .route("/api/claude-key/recheck", post(accounts_api::recheck_claude))
        .route("/api/claude-key/disconnect", post(accounts_api::disconnect_claude))
        .route("/api/ollama/discover", post(accounts_api::discover_ollama))
        .route("/api/ollama/register", post(accounts_api::register_ollama))
        .route("/api/pause", post(accounts_api::pause))
        .route("/api/update/check", get(accounts_api::update_check))
        .route("/api/update/apply", post(accounts_api::update_apply))
        .route("/api/shutdown", post(accounts_api::shutdown));
    #[cfg(feature = "oauth-preview")]
    let protected = protected.merge(crate::claude_oauth_preview::management());
    let protected = protected
        .layer(middleware::from_fn(compression::gzip_control_middleware))
        .layer(middleware::from_fn_with_state(app.clone(), auth::auth));
    let public = assets::public_routes();
    #[cfg(feature = "oauth-preview")]
    let public = public.merge(crate::claude_oauth_preview::browser());
    public
        .merge(protected)
        .layer(axum::extract::DefaultBodyLimit::max(8 << 20))
        .with_state(app.clone())
        .merge(local_router(app))
}
