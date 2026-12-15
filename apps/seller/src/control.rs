use crate::{
    claude_api, connections,
    config::{Binding, Config},
    gateway, keychain, runner,
    state::App,
};
use axum::{
    body::Body,
    extract::{
        ws::{Message as WsMessage, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::{HeaderMap, StatusCode, Uri},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{delete, get, post, put},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signer, SigningKey};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::sync::{mpsc, oneshot};
use tokio_stream::wrappers::ReceiverStream;

pub fn router(app: Arc<App>) -> Router {
    let protected = Router::new()
        .route("/api/status", get(status))
        .route("/api/activity", get(activity))
        .route("/api/request-history", get(request_history))
        .route("/api/request-history/:id", get(request_detail))
        .route("/api/traffic/:range", get(traffic))
        .route("/api/token-usage/:range", get(token_usage))
        .route("/api/connections", get(connections::list).post(connections::connect))
        .route("/api/connections/:id", post(connections::update))
        .route("/api/connections/codex/start", post(connections::codex::start))
        .route("/api/connections/codex/:id/browser", get(connections::codex::browser_launch))
        .route("/api/connections/codex/:id/callback", post(connections::codex::callback))
        .route("/api/connections/codex/:id/poll", post(connections::codex::poll))
        .route("/api/connections/codex/:id/cancel", post(connections::codex::cancel))
        .route("/api/connections/antigravity/start", post(connections::antigravity::start))
        .route("/api/connections/antigravity/:id/browser", get(connections::antigravity::browser_launch))
        .route("/api/connections/antigravity/:id/callback", post(connections::antigravity::callback))
        .route("/api/connections/antigravity/:id/poll", post(connections::antigravity::poll))
        .route("/api/connections/antigravity/:id/cancel", post(connections::antigravity::cancel))
        .route("/api/connections/claude/oauth/start", post(connections::claude::start))
        .route("/api/connections/claude/oauth/complete", post(connections::claude::complete))
        .route("/api/connections/claude/oauth/cancel", post(connections::claude::cancel))
        .route("/api/connections/claude/oauth/:id/browser", get(connections::claude::browser_launch))
        .route("/api/connections/claude/oauth/:id/cancel", post(connections::claude::cancel_by_path))
        .route("/api/connections/:id/test", post(connections::test_connection))
        .route("/api/connections/:id/refresh", post(connections::refresh))
        .route("/api/connections/:id/rename", post(connections::rename))
        .route("/api/connections/:id/check", post(connections::recheck))
        .route("/api/connections/:id/private-bridge", put(connections::set_private_bridge))
        .route("/api/connections/:id/enabled", put(connections::set_enabled))
        .route("/api/connections/:id/remove", post(connections::remove))
        .route("/api/private-bridge/pause", put(set_private_bridge_pause))
        .route("/api/pool/status", get(pool_status))
        .route("/api/launcher/terminals", get(launcher_terminals))
        .route("/api/launcher/terminals/preferred", post(launcher_set_preferred))
        .route("/api/launcher/project-dir", post(launcher_set_project_dir))
        .route("/api/launcher/preferences", post(launcher_set_preferences))
        .route("/api/launcher/agy/preview", post(launcher_agy_preview))
        .route("/api/launcher/agy/launch", post(launcher_agy_launch))
        .route("/api/launcher/codex/preview", post(launcher_codex_preview))
        .route("/api/launcher/codex/launch", post(launcher_codex_launch))
        .route("/api/launcher/claude/preview", post(launcher_claude_preview))
        .route("/api/launcher/claude/launch", post(launcher_claude_launch))
        .route("/api/terminal/proxy-status", get(terminal_proxy_status))
        .route(
            "/api/terminal/sessions",
            get(terminal_sessions_list).post(terminal_sessions_create),
        )
        .route(
            "/api/terminal/sessions/:id",
            delete(terminal_sessions_delete),
        )
        .route(
            "/api/terminal/sessions/:id/resize",
            post(terminal_sessions_resize),
        )
        .route(
            "/api/terminal/sessions/:id/ticket",
            post(terminal_sessions_ticket),
        )
        .route(
            "/api/terminal/sessions/:id/scrollback",
            get(terminal_sessions_scrollback),
        )
        .route(
            "/api/terminal/sessions/:id/input",
            post(terminal_sessions_input),
        )
        .route(
            "/api/terminal/sessions/:id/ack",
            post(terminal_sessions_ack),
        )
        .route("/api/terminal/files", get(terminal_files_list))
        .route("/api/terminal/files-stat", post(terminal_files_stat))
        .route("/api/terminal/file-content", get(terminal_file_content))
        .route(
            "/api/terminal/clipboard-image",
            post(terminal_clipboard_image)
                .layer(axum::extract::DefaultBodyLimit::max(24 << 20)),
        )
        .route("/api/inference/test", post(connections::trial))
        .route("/api/config", get(config).post(save_config))
        .route("/api/warmup/run", post(run_warmup))
        .route("/api/cat-relay/config", get(cat_relay_config).put(save_cat_relay_config))
        .route("/api/cat-relay/regions", get(cat_relay_regions))
        .route("/api/cat-relay/profile", get(cat_relay_profile))
        .route("/api/cat-relay/check", post(cat_relay_check))
        .route("/api/cat-platform/account-summary", get(cat_platform_account_summary))
        .route(
            "/api/cat-platform/bridge/quick-bind",
            post(cat_platform_bridge_quick_bind),
        )
        .route("/api/bind", post(bind))
        .route("/api/unbind", post(unbind))
        .route("/api/import", post(import))
        .route("/api/models/discover", post(discover))
        .route("/api/import/kiro", post(import_kiro))
        .route("/api/accounts/state", post(account_state))
        .route("/api/oauth/start", post(oauth_start))
        .route("/api/oauth/:id", get(oauth_result))
        .route("/api/oauth/:id/code", post(oauth_code))
        .route("/api/quotes/save", post(save_quotes))
        .route("/api/quotes/submit", post(submit_quotes))
        .route("/api/market/pricing", get(market_pricing))
        .route("/api/earnings", get(earnings))
        .route("/api/earnings/withdraw", post(withdraw_earnings))
        .route("/api/proxy/test", post(proxy_test))
        .route("/api/proxy/claude-oauth", post(oauth_proxy_test))
        .route("/api/probe", post(probe))
        .route("/api/local-key", get(local_key))
        .route("/api/claude-key", post(connect_claude))
        .route("/api/claude-key/recheck", post(recheck_claude))
        .route("/api/claude-key/disconnect", post(disconnect_claude))
        .route("/api/ollama/discover", post(discover_ollama))
        .route("/api/ollama/register", post(register_ollama))
        .route("/api/pause", post(pause))
        .route("/api/update/check", get(update_check))
        .route("/api/update/apply", post(update_apply))
        .route("/api/shutdown", post(shutdown));
    #[cfg(feature = "oauth-preview")]
    let protected = protected.merge(crate::claude_oauth_preview::management());
    let protected = protected.layer(middleware::from_fn_with_state(app.clone(), auth));
    let public = Router::new()
        .route(
            "/",
            get(|| async { Html(include_str!("../web/index.html")) }),
        )
        .route(
            "/modelcat.svg",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "image/svg+xml")],
                    include_str!("../web/modelcat.svg"),
                )
            }),
        )
        .route(
            "/grain.png",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "image/png")],
                    include_bytes!("../web/grain.png").as_slice(),
                )
            }),
        )
        .route(
            "/workspace.css",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("../web/workspace.css"),
                )
            }),
        )
        .route(
            "/navigation.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/navigation.js"),
                )
            }),
        )
        .route(
            "/visuals.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/visuals.js"),
                )
            }),
        )
        .route(
            "/drawer.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/drawer.js"),
                )
            }),
        )
        .route(
            "/request-history.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/request-history.js"),
                )
            }),
        )
        .route(
            "/connections.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/connections.js"),
                )
            }),
        )
        .route(
            "/launcher.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/launcher.js"),
                )
            }),
        )
        .route(
            "/terminal.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/terminal.js"),
                )
            }),
        )
        .route(
            "/vendor/xterm/xterm.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/vendor/xterm/xterm.js"),
                )
            }),
        )
        .route(
            "/vendor/xterm/xterm.css",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("../web/vendor/xterm/xterm.css"),
                )
            }),
        )
        .route(
            "/vendor/xterm/addon-fit.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/vendor/xterm/addon-fit.js"),
                )
            }),
        )
        .route(
            "/vendor/xterm/addon-web-links.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/vendor/xterm/addon-web-links.js"),
                )
            }),
        )
        .route("/api/terminal/sessions/:id/ws", get(terminal_sessions_ws))
        .route(
            "/healthz",
            get(|| async { Json(json!({"ok":true,"name":"channel-node"})) }),
        );
    #[cfg(feature = "oauth-preview")]
    let public = public.merge(crate::claude_oauth_preview::browser());
    public
        .merge(protected)
        .layer(axum::extract::DefaultBodyLimit::max(8 << 20))
        .with_state(app.clone())
        .merge(local_router(app))
}

fn local_api_routes_at(prefix: &str) -> Router<Arc<App>> {
    Router::new()
        .route(&format!("{prefix}/v1/models"), get(models))
        .route(&format!("{prefix}/v1/responses"), post(local_proxy))
        .route(&format!("{prefix}/v1/chat/completions"), post(local_proxy))
        .route(&format!("{prefix}/v1/messages"), post(local_proxy))
        .route(
            &format!("{prefix}/v1/messages/count_tokens"),
            post(local_proxy),
        )
        .route(
            &format!("{prefix}/v1beta/models"),
            get(crate::gemini_wire::list_models),
        )
        .route(
            &format!("{prefix}/v1beta/models/*rest"),
            get(crate::gemini_wire::get_model).post(crate::gemini_wire::dispatch_model_action),
        )
}

fn is_valid_local_api_tail(tail: &str) -> bool {
    matches!(
        tail,
        "/v1/models"
            | "/v1/responses"
            | "/v1/chat/completions"
            | "/v1/messages"
            | "/v1/messages/count_tokens"
            | "/v1beta/models"
    ) || tail
        .strip_prefix("/v1beta/models/")
        .is_some_and(|rest| !rest.is_empty())
}

fn parse_scoped_path(path: &str) -> Result<(connections::RouteScope, &str), StatusCode> {
    let Some(rest) = path.strip_prefix("/r/") else {
        return Err(StatusCode::NOT_FOUND);
    };
    if let Some(after_auto) = rest.strip_prefix("auto") {
        if is_valid_local_api_tail(after_auto) {
            return Ok((connections::RouteScope::Auto, after_auto));
        }
        return Err(StatusCode::NOT_FOUND);
    }
    if let Some(after_my) = rest.strip_prefix("my") {
        if is_valid_local_api_tail(after_my) {
            return Ok((connections::RouteScope::My, after_my));
        }
        return Err(StatusCode::NOT_FOUND);
    }
    if let Some(after_cat) = rest.strip_prefix("cat") {
        if is_valid_local_api_tail(after_cat) {
            return Ok((connections::RouteScope::Cat, after_cat));
        }
        let Some(after_cat_slash) = after_cat.strip_prefix('/') else {
            return Err(StatusCode::NOT_FOUND);
        };
        let Some((slug, after_slug_tail)) = after_cat_slash.split_once('/') else {
            return Err(StatusCode::NOT_FOUND);
        };
        if !connections::is_valid_cat_scope_slug(slug) {
            return Err(StatusCode::BAD_REQUEST);
        }
        let tail_with_slash = &after_cat_slash[slug.len()..];
        if is_valid_local_api_tail(tail_with_slash) {
            return Ok((
                connections::RouteScope::CatSlug(slug.to_owned()),
                tail_with_slash,
            ));
        }
        if let Some(after_my) = after_slug_tail.strip_prefix("my") {
            if is_valid_local_api_tail(after_my) {
                return Ok((
                    connections::RouteScope::CatSlugMy(slug.to_owned()),
                    after_my,
                ));
            }
        }
        return Err(StatusCode::NOT_FOUND);
    }
    if let Some(after_pin) = rest.strip_prefix("pin/") {
        let Some((target, _)) = after_pin.split_once('/') else {
            return Err(StatusCode::NOT_FOUND);
        };
        if !connections::is_valid_scope_segment(target) {
            return Err(StatusCode::BAD_REQUEST);
        }
        let tail_with_slash = &after_pin[target.len()..];
        if is_valid_local_api_tail(tail_with_slash) {
            return Ok((
                connections::RouteScope::Pin(target.to_owned()),
                tail_with_slash,
            ));
        }
        return Err(StatusCode::NOT_FOUND);
    }
    Err(StatusCode::NOT_FOUND)
}

async fn apply_route_scope(mut request: axum::extract::Request, next: Next) -> Response {
    let raw_path = request.uri().path().to_owned();
    let (scope, tail) = match parse_scoped_path(&raw_path) {
        Ok(parsed) => parsed,
        Err(StatusCode::BAD_REQUEST) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "type": "error",
                    "error": {
                        "type": "invalid_request_error",
                        "message": "invalid route scope"
                    }
                })),
            )
                .into_response();
        }
        Err(status) => return status.into_response(),
    };
    let new_path_and_query = match request.uri().query() {
        Some(q) => format!("{tail}?{q}"),
        None => tail.to_owned(),
    };
    let mut parts = request.uri().clone().into_parts();
    let Ok(pq) = new_path_and_query.parse() else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    parts.path_and_query = Some(pq);
    let Ok(rewritten) = Uri::from_parts(parts) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    *request.uri_mut() = rewritten;
    request.extensions_mut().insert(scope);
    next.run(request).await
}

pub fn local_router(app: Arc<App>) -> Router {
    let scoped = local_api_routes_at("/r/auto")
        .merge(local_api_routes_at("/r/my"))
        .merge(local_api_routes_at("/r/cat"))
        .merge(local_api_routes_at("/r/cat/:slug"))
        .merge(local_api_routes_at("/r/cat/:slug/my"))
        .merge(local_api_routes_at("/r/pin/:target"))
        .route_layer(middleware::from_fn(apply_route_scope));

    local_api_routes_at("")
        .merge(scoped)
        .route_layer(middleware::from_fn_with_state(app.clone(), auth))
        .layer(axum::extract::DefaultBodyLimit::max(64 << 20))
        .with_state(app)
}

fn extract_query_key(query: Option<&str>) -> Option<String> {
    let q = query?;
    let parsed = reqwest::Url::parse(&format!("http://localhost/?{q}")).ok()?;
    parsed
        .query_pairs()
        .find(|(k, _)| k == "key")
        .map(|(_, v)| v.into_owned())
}

async fn auth(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    request: axum::extract::Request,
    next: Next,
) -> Response {
    // No browser page on a different origin may drive the node, even if it guesses a local port.
    if let Some(origin) = headers.get("origin") {
        let host = headers
            .get("host")
            .and_then(|h| h.to_str().ok())
            .unwrap_or("");
        let ok = origin
            .to_str()
            .ok()
            .and_then(|o| reqwest::Url::parse(o).ok())
            .is_some_and(|u| {
                u.host_str().is_some()
                    && format!(
                        "{}:{}",
                        u.host_str().unwrap(),
                        u.port_or_known_default().unwrap_or(80)
                    ) == host
            });
        if !ok {
            return StatusCode::FORBIDDEN.into_response();
        }
    }
    let path = request.uri().path();
    let local_api =
        path.starts_with("/v1/") || path.starts_with("/v1beta/") || path.starts_with("/r/");
    let presented: String = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::to_owned)
        .or_else(|| {
            local_api
                .then(|| {
                    headers
                        .get("x-goog-api-key")
                        .and_then(|v| v.to_str().ok())
                        .map(str::to_owned)
                })
                .flatten()
        })
        .or_else(|| {
            local_api
                .then(|| {
                    headers
                        .get("x-api-key")
                        .and_then(|v| v.to_str().ok())
                        .map(str::to_owned)
                })
                .flatten()
        })
        .or_else(|| {
            if local_api {
                extract_query_key(request.uri().query())
            } else {
                None
            }
        })
        .unwrap_or_default();
    use sha2::{Digest, Sha256};
    let a = Sha256::digest(presented.as_bytes());
    let expected = if local_api {
        &app.api_token
    } else {
        &app.token
    };
    let b = Sha256::digest(expected.as_bytes());
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    if diff != 0 {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    next.run(request).await
}
fn error(e: impl std::fmt::Display) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({"error":e.to_string()})),
    )
        .into_response()
}
#[derive(serde::Deserialize, Default)]
struct HistoryFilter {
    since: Option<i64>,
    before: Option<i64>,
    source: Option<String>,
    status: Option<String>,
}

async fn request_history(State(app): State<Arc<App>>, axum::extract::Query(filter): axum::extract::Query<HistoryFilter>) -> Response {
    use sqlx::Row;
    let result: anyhow::Result<Value> = async {
        let since = filter.since.unwrap_or(0);
        let mut tx = app.store.pool.begin().await?;
        let groups = sqlx::query("SELECT source, count(*) AS n, SUM(status NOT IN ('ok','cancelled')) AS failed FROM request_history WHERE at >= ? GROUP BY source")
            .bind(since).fetch_all(&mut *tx).await?;
        let mut query = sqlx::QueryBuilder::<sqlx::Sqlite>::new("SELECT rowid,payload FROM request_history WHERE at >= ");
        query.push_bind(since);
        if let Some(before) = filter.before {
            query.push(" AND rowid < ").push_bind(before);
        }
        if let Some(source) = filter.source {
            query.push(" AND source = ").push_bind(source);
        }
        match filter.status.as_deref() {
            Some("failed") => { query.push(" AND status NOT IN ('ok','cancelled')"); }
            Some("ok") => { query.push(" AND status = 'ok'"); }
            Some("cancelled") => { query.push(" AND status = 'cancelled'"); }
            _ => {}
        }
        query.push(" ORDER BY rowid DESC LIMIT 51");
        let rows = query.build().fetch_all(&mut *tx).await?;
        let next = (rows.len() > 50).then(|| rows[49].get::<i64,_>("rowid"));
        let mut items = Vec::new();
        for row in rows.iter().take(50) {
            items.push(serde_json::from_str::<Value>(row.get("payload"))?);
        }
        tx.commit().await?;
        let counts: Vec<_> = groups.iter().map(|r| json!({"source":r.get::<String,_>("source"),"count":r.get::<i64,_>("n"),"failed":r.get::<i64,_>("failed")})).collect();
        Ok(json!({"items":items,"next":next,"counts":counts}))
    }.await;
    match result { Ok(data) => Json(data).into_response(), Err(err) => error(err) }
}

async fn request_detail(State(app): State<Arc<App>>, Path(id): Path<String>) -> Response {
    match sqlx::query_scalar::<_, String>("SELECT payload FROM request_history WHERE id = ?")
        .bind(id).fetch_optional(&app.store.pool).await {
        Ok(Some(payload)) => ([(axum::http::header::CONTENT_TYPE,"application/json")],payload).into_response(),
        Ok(None) => (StatusCode::NOT_FOUND, Json(json!({"error":"本机未保存这笔请求的明细"}))).into_response(),
        Err(err) => error(err),
    }
}

async fn activity(State(app): State<Arc<App>>) -> Json<Value> {
    let runtime = app.runtime.read().await.clone();
    let requests: Vec<_> = app.connection_requests.lock().unwrap_or_else(|e| e.into_inner()).values().cloned().collect();
    let records: Vec<_> = app.records.lock().unwrap_or_else(|e| e.into_inner()).iter().rev()
        .take(24).cloned().collect();
    let local_active = requests.iter().filter(|request| !request.gateway).count();
    Json(json!({"active": runtime.active + local_active, "requests": requests, "recent": records,
        "gateway": {"connection": runtime.connection, "last_error": runtime.last_error,
                    "connecting_since": runtime.connecting_since, "retry_at": runtime.retry_at,
                    "now": crate::state::now()}}))
}

async fn token_usage(State(app): State<Arc<App>>, Path(range): Path<String>) -> Response {
    let (window, step) = match range.as_str() {
        "5m" => (300, 60), "1h" => (3600, 60), "24h" => (86400, 900),
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    // Include the current (partial) bucket and whole preceding buckets.
    let now = crate::state::now();
    let end = now / 60 * 60 + 60;
    let start = end - window;
    let rows = sqlx::query_as::<_, (i64,i64,i64,i64,i64)>(
        "SELECT (minute - ?) / ? * ? + ?, SUM(requests), SUM(input), SUM(output), SUM(cache)
         FROM token_minutes WHERE minute >= ? AND minute <= ? GROUP BY 1 ORDER BY 1"
    ).bind(start).bind(step).bind(step).bind(start).bind(start).bind(now).fetch_all(&app.store.pool).await;
    match rows {
        Ok(rows) => Json(json!({"now": now, "start": start, "end": end, "step": step, "rows": rows})).into_response(),
        Err(e) => error(e),
    }
}

async fn traffic(State(app): State<Arc<App>>, Path(range): Path<String>) -> Response {
    let window = match range.as_str() {
        "5m" => 300,
        "1h" => 3600,
        "24h" => 86400,
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    let history = app.traffic.read().await;
    let now = crate::state::now();
    let samples = history.rates(now, window);
    let latest = history.latest(now);
    Json(json!({"now": now, "samples": samples, "latest": latest})).into_response()
}

pub(crate) fn claude_view(cfg: &Config) -> Value {
    match claude_api::source() {
        Ok(Some(source)) => json!({"models":source.models,"paused":source.paused(cfg),"workspace_id":source.workspace_id,"base_url":source.base_url}),
        Ok(None) => Value::Null,
        Err(e) => json!({"error":e.to_string()}),
    }
}

async fn status(State(app): State<Arc<App>>) -> Response {
    if app.has_pending_quote_disables() && app.binding.read().await.is_some() {
        let retry_app = app.clone();
        tokio::spawn(async move {
            retry_app.flush_pending_quote_disables().await;
        });
    }
    let accounts = if app.vm_workspace { vec![] } else { app.accounts.read().await.clone() };
    let cfg = app.config.read().await.clone();
    let binding = app.binding.read().await.clone();
    let pool = app
        .pool
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .statuses(crate::state::now());
    let records = app
        .records
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let claude = claude_view(&cfg);
    let workspace = app.vm_workspace;
    let saved_connections = connections::saved().unwrap_or_default();
    let connections =
        connections::views_for_app_with_entries(&app, &cfg, &saved_connections, None).await;
    let (pricing, non_chat_filters) = {
        let catalog = app.pricing.read().await;
        let connection_names = connections
            .iter()
            .filter(|c| c["protocol"] != "ollama" && c["protocol"] != "cat_platform" && c["oauth"] != true)
            .filter_map(|c| c["models"].as_array()).flatten().filter_map(|m| m["name"].as_str());
        let names = connection_names.chain(accounts.iter().flat_map(|a| a.models.iter().map(String::as_str)))
            .chain(claude["models"].as_array().into_iter().flatten().filter_map(Value::as_str));
        (catalog.view(names), catalog.non_chat_filters.clone())
    };
    let oauth_market_allowed = app.oauth_market_allowed();
    let local_only_oauth_count = connections
        .iter()
        .filter(|c| {
            matches!(c["source_kind"].as_str(), Some("oauth_claude"))
                || (!oauth_market_allowed
                    && matches!(
                        c["source_kind"].as_str(),
                        Some("oauth_codex" | "oauth_antigravity")
                    ))
        })
        .count();
    let ollama_models: Vec<_> = app.ollama_models.read().await.iter().map(|model| model.id()).collect();
    let candidates = crate::offers::candidates(&cfg, &connections, &claude, workspace, oauth_market_allowed);
    let (local_models, local_aliases) = app
        .local_catalog_with_entries(&cfg, &saved_connections)
        .await;
    let available_models = app
        .available_models_with_entries(&cfg, &saved_connections)
        .await;
    let warmup_status = crate::warmup::status_view(&app, &cfg);
    let codex_conns: Vec<&Value> = connections
        .iter()
        .filter(|c| c["offer_provider"] == "codex" && c["oauth"] == true && c["enabled"] == true)
        .collect();
    let reserved_accounts: Vec<Value> = codex_conns
        .iter()
        .filter(|c| c["market_quota_reserved"] == true)
        .map(|c| {
            json!({
                "id": c["id"],
                "label": c["label"],
                "quota_snapshot": c["quota_snapshot"],
            })
        })
        .collect();
    let observed_count = codex_conns
        .iter()
        .filter(|c| c["quota_snapshot"].is_object())
        .count();
    let max_observed_5h = codex_conns
        .iter()
        .filter_map(|c| c["quota_snapshot"]["primary_used_percent"].as_f64())
        .reduce(f64::max);
    let max_observed_7d = codex_conns
        .iter()
        .filter_map(|c| c["quota_snapshot"]["secondary_used_percent"].as_f64())
        .reduce(f64::max);
    let today_market_tokens = app.today_market_tokens();
    let daily_cap_reached = app.is_daily_market_cap_reached_for(&cfg.quota_guard);
    let quota_guard = json!({
        "enabled": cfg.quota_guard.enabled,
        "max_5h_used_percent": cfg.quota_guard.max_5h_used_percent,
        "max_7d_used_percent": cfg.quota_guard.max_7d_used_percent,
        "monthly_subscription_usd": cfg.quota_guard.monthly_subscription_usd,
        "daily_max_tokens": cfg.quota_guard.daily_max_tokens,
        "today_market_tokens": today_market_tokens,
        "daily_cap_reached": daily_cap_reached,
        "codex_accounts_total": codex_conns.len(),
        "codex_accounts_observed": observed_count,
        "reserved_count": reserved_accounts.len(),
        "reserved_accounts": reserved_accounts,
        "max_observed_5h_used_percent": max_observed_5h,
        "max_observed_7d_used_percent": max_observed_7d,
    });
    let private_bridge_enabled_count =
        connections::private_bridge_enabled_count_from_entries(&app, &cfg, &saved_connections)
            .await;
    Json(json!({"version":env!("CARGO_PKG_VERSION"),"scoped_route_prefixes":true,"auto_route_prefix":true,"runtime":app.runtime.read().await.clone(),"config":cfg,"accounts":accounts,"account_status":pool,"records":records,"binding":binding.map(|b|json!({"gateway_url":b.gateway_url,"node_id":b.node_id,"node_name":b.node_name,"currency":b.currency})),"available_models":available_models,"local_models":local_models,"local_aliases":local_aliases,"connections":connections,"quote_candidates":candidates,"oauth_market_allowed":oauth_market_allowed,"local_only_oauth_count":local_only_oauth_count,"reference_prices":pricing,"non_chat_filters":non_chat_filters,"ollama_models":ollama_models,"claude_api":claude,"vm_workspace":workspace,"oauth_preview":workspace&&cfg!(feature="oauth-preview"),"warmup_status":warmup_status,"quota_guard":quota_guard,"private_bridge_enabled_count":private_bridge_enabled_count})).into_response()
}
async fn config(State(app): State<Arc<App>>) -> Response {
    Json(json!(app.config.read().await.clone())).into_response()
}
async fn save_config(State(app): State<Arc<App>>, Json(mut raw): Json<Value>) -> Response {
    let _guard = app.mutation.lock().await;
    let binding = app.binding.read().await.clone();
    let (prev_cfg, prev_cat_relay, prev_warmup, prev_quota_guard, prev_proxy, prev_private_bridge_paused, prev_enabled_models) = {
        let current = app.config.read().await;
        let enabled_models: std::collections::HashSet<String> = current
            .offers
            .iter()
            .filter(|o| o.enabled)
            .map(|o| o.model.clone())
            .collect();
        (
            current.clone(),
            current.cat_relay.clone(),
            current.warmup.clone(),
            current.quota_guard.clone(),
            current.upstream_proxy.clone(),
            current.private_bridge_paused,
            enabled_models,
        )
    };
    let old_effective_gw = app.effective_global_cat_gateway(&prev_cfg, binding.as_ref());
    let has_explicit_cat_relay = raw.get("cat_relay").is_some_and(|v| !v.is_null());
    let has_explicit_warmup = raw.get("warmup").is_some_and(|v| !v.is_null());
    let has_explicit_quota_guard = raw.get("quota_guard").is_some_and(|v| !v.is_null());
    let has_explicit_private_paused = raw.get("private_bridge_paused").is_some_and(|v| !v.is_null());
    if let Some(obj) = raw.as_object_mut() {
        if !has_explicit_private_paused {
            obj.insert(
                "private_bridge_paused".into(),
                json!(prev_private_bridge_paused),
            );
        }
        if !has_explicit_cat_relay {
            if let Ok(val) = serde_json::to_value(&prev_cat_relay) {
                obj.insert("cat_relay".into(), val);
            }
        }
        if !has_explicit_warmup {
            if let Ok(val) = serde_json::to_value(&prev_warmup) {
                obj.insert("warmup".into(), val);
            }
        }
        if !has_explicit_quota_guard {
            if let Ok(val) = serde_json::to_value(&prev_quota_guard) {
                obj.insert("quota_guard".into(), val);
            }
        } else if let Some(qg_obj) = obj.get_mut("quota_guard").and_then(Value::as_object_mut) {
            if !qg_obj.contains_key("daily_max_tokens") {
                qg_obj.insert("daily_max_tokens".into(), json!(prev_quota_guard.daily_max_tokens));
            }
        }
    }
    if app.personal_only && raw.get("paused").and_then(Value::as_bool) == Some(false) {
        return error("桌面个人版不支持公开接单");
    }
    let mut cfg: Config = match serde_json::from_value(raw) {
        Ok(cfg) => cfg,
        Err(e) => return error(format!("配置格式无效：{e}")),
    };
    if app.personal_only {
        cfg.paused = true;
    }
    if let Err(e) = cfg.validate() {
        return error(e);
    }
    for offer in &mut cfg.offers {
        if !offer.enabled {
            continue;
        }
        match app.market_source_allowed_for_offer(offer).await {
            Ok(meta) => {
                offer.source_kind = meta.source_kind.as_str().to_owned();
            }
            Err(err) if err.is_policy_local_only() => {
                offer.enabled = false;
            }
            Err(_) => {
                // Preserve valid official API offers when their connection or Claude API is
                // only transiently paused/unavailable.
            }
        }
    }
    let next_enabled_models: std::collections::HashSet<String> = cfg
        .offers
        .iter()
        .filter(|o| o.enabled)
        .map(|o| o.model.clone())
        .collect();
    let newly_disabled: Vec<String> = prev_enabled_models
        .into_iter()
        .filter(|m| !next_enabled_models.contains(m))
        .collect();
    cfg.warmup.hours = crate::warmup::normalize_hours(&cfg.warmup.hours);
    let next_cat_relay = cfg.cat_relay.clone();
    let next_proxy = cfg.upstream_proxy.clone();
    let new_effective_gw = app.effective_global_cat_gateway(&cfg, binding.as_ref());
    let effective_gw_changed = old_effective_gw != new_effective_gw;
    let saved = app.save_config_locked(cfg).await;
    if saved.is_ok() && effective_gw_changed {
        let _ = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF);
        let _ = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF);
    }
    let relays_reset = saved.is_ok() && (prev_cat_relay != next_cat_relay || effective_gw_changed);
    if relays_reset {
        app.shutdown_cat_relays();
    }
    drop(_guard);
    match saved {
        Ok(()) => {
            if relays_reset {
                #[cfg(not(test))]
                spawn_egress_proxy_warmup(Arc::clone(&app), "config_saved");
            } else if prev_proxy != next_proxy {
                app.proxy_clients.clear_canaries();
            }
            if prev_proxy != next_proxy {
                app.updater.invalidate_cache().await;
            }
            for model in &next_enabled_models {
                app.clear_pending_quote_disable(model);
            }
            let disable_warnings = app
                .disable_gateway_quotes(newly_disabled, "save_config")
                .await;
            if disable_warnings.is_empty() {
                Json(json!({"ok":true})).into_response()
            } else {
                Json(json!({"ok":true,"disable_warnings":disable_warnings})).into_response()
            }
        }
        Err(e) => error(e),
    }
}

async fn run_warmup(State(app): State<Arc<App>>) -> Response {
    let summary = crate::warmup::run_once(&app, "manual").await;
    let cfg = app.config.read().await.clone();
    let mut view = crate::warmup::status_view(&app, &cfg);
    if let Some(obj) = view.as_object_mut() {
        obj.insert("ok".into(), json!(summary.ok));
        obj.insert("result".into(), json!(summary));
    }
    Json(view).into_response()
}

async fn cat_relay_config_view(app: &App) -> Value {
    let cfg = app.config.read().await.clone();
    let binding = app.binding.read().await.clone();
    let (effective_gateway_url, token, token_source) = app.resolve_global_cat_relay(&cfg).await;
    let global_key = app
        .global_cat_key_for_origin(&effective_gateway_url, &effective_gateway_url)
        .ok()
        .flatten();
    let has_api_key = global_key.is_some();
    let has_quick_bind_credential = if has_api_key {
        true
    } else {
        let mut found = false;
        if let Ok(saved_conns) = connections::saved() {
            for conn in saved_conns {
                if !conn.enabled || conn.protocol != connections::Protocol::CatPlatform {
                    continue;
                }
                if crate::cat_relay::validate_gateway_url(&conn.base).is_err() {
                    continue;
                }
                if let Ok(k) = connections::resolve_cat_platform_key(app, &conn, &cfg, None).await {
                    if !k.trim().is_empty() {
                        found = true;
                        break;
                    }
                }
            }
        }
        found
    };
    let api_key_masked = global_key
        .as_deref()
        .and_then(crate::cat_relay::mask_api_key);
    let bound_gateway = binding
        .as_ref()
        .and_then(|b| crate::cat_relay::validate_gateway_url(&b.gateway_url).ok())
        .or_else(|| {
            binding
                .as_ref()
                .map(|b| b.gateway_url.trim().to_owned())
                .filter(|s| !s.is_empty())
        });
    let bound = binding.is_some();
    let bound_node_id = binding.as_ref().map(|b| b.node_id.clone());
    let bound_node_name = binding
        .as_ref()
        .and_then(|b| b.node_name.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let runtime_connection = app.runtime.read().await.connection.clone();
    let private_bridge_paused = cfg.private_bridge_paused;
    let private_bridge_enabled_count = connections::private_bridge_enabled_count(app, &cfg).await;
    let (private_bridge_model_count, private_bridge_sample_model, private_bridge_sample_wire) =
        connections::private_bridge_model_summary(app, &cfg).await;
    json!({
        "gateway_url": cfg.cat_relay.gateway_url,
        "effective_gateway_url": effective_gateway_url,
        "has_api_key": has_api_key,
        "has_quick_bind_credential": has_quick_bind_credential,
        "api_key_masked": api_key_masked,
        "using_bound_node": token_source == "bound_node",
        "bound_gateway": bound_gateway,
        "bound": bound,
        "bound_node_id": bound_node_id,
        "bound_node_name": bound_node_name,
        "bound_gateway_url": bound_gateway,
        "runtime_connection": runtime_connection,
        "private_bridge_paused": private_bridge_paused,
        "private_bridge_enabled_count": private_bridge_enabled_count,
        "private_bridge_model_count": private_bridge_model_count,
        "private_bridge_sample_model": private_bridge_sample_model,
        "private_bridge_sample_wire": private_bridge_sample_wire,
        "token_source": token_source,
        "ready": token.is_some(),
    })
}

async fn cat_relay_config(State(app): State<Arc<App>>) -> Response {
    Json(cat_relay_config_view(&app).await).into_response()
}

#[derive(serde::Deserialize, Default)]
struct CatRelayConfigUpdate {
    gateway_url: Option<String>,
    api_key: Option<String>,
    #[serde(default)]
    clear_api_key: bool,
}

async fn save_cat_relay_config(
    State(app): State<Arc<App>>,
    Json(input): Json<CatRelayConfigUpdate>,
) -> Response {
    let _guard = app.mutation.lock().await;
    let cfg = app.config.read().await.clone();
    let binding = app.binding.read().await.clone();
    let old_effective_gw = app.effective_global_cat_gateway(&cfg, binding.as_ref());
    let next_gw_update = if let Some(raw_gw) = input.gateway_url {
        let trimmed = raw_gw.trim();
        let next_gw = if trimmed.is_empty() {
            String::new()
        } else {
            match crate::cat_relay::validate_gateway_url(trimmed) {
                Ok(normalized) => normalized,
                Err(reason) => return error(reason),
            }
        };
        if cfg.cat_relay.gateway_url != next_gw {
            Some(next_gw)
        } else {
            None
        }
    } else {
        None
    };

    let validated_key = if !input.clear_api_key {
        if let Some(raw_key) = input.api_key.as_deref() {
            let trimmed = raw_key.trim();
            if !trimmed.is_empty() {
                match connections::validate_cat_relay_key_input(Some(trimmed)) {
                    Ok(Some(secret)) if !secret.is_empty() => Some(secret),
                    Ok(_) => None,
                    Err(e) => return error(e),
                }
            } else {
                None
            }
        } else {
            None
        }
    } else {
        None
    };

    let mut next_cfg = cfg.clone();
    if let Some(ref next_gw) = next_gw_update {
        next_cfg.cat_relay.gateway_url = next_gw.clone();
    }
    let new_effective_gw = app.effective_global_cat_gateway(&next_cfg, binding.as_ref());
    let effective_gw_changed = old_effective_gw != new_effective_gw;

    let mut changed = false;
    let key_supplied = validated_key.is_some();
    if input.clear_api_key {
        if let Err(e) = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF) {
            return error(format!("无法清除全局 CAT API Key：{e}"));
        }
        let _ = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF);
        changed = true;
        if next_gw_update.is_some() {
            if let Err(e) = app.save_config_locked(next_cfg).await {
                return error(e);
            }
        }
    } else if effective_gw_changed {
        // Fail-closed gateway switch: clear any previous secret and origin BEFORE saving the new
        // gateway config or writing the replacement secret, so no partial failure can ever pair
        // the old key with the new gateway OR the new key with the old gateway (even under
        // legacy missing-origin fallback).
        if let Err(e) = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF) {
            return error(format!("无法清除旧网关的 CAT API Key：{e}"));
        }
        let _ = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF);
        changed = true;

        if next_gw_update.is_some() {
            if let Err(e) = app.save_config_locked(next_cfg).await {
                return error(e);
            }
        }

        if let Some(validated) = validated_key {
            if let Err(e) = keychain::set(
                crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF,
                &new_effective_gw,
            ) {
                return error(format!("无法保存全局 CAT 网关绑定：{e}"));
            }
            if let Err(e) = keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF, &validated) {
                let _ = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF);
                return error(format!("无法保存全局 CAT API Key：{e}"));
            }
        }
    } else {
        if next_gw_update.is_some() {
            if let Err(e) = app.save_config_locked(next_cfg).await {
                return error(e);
            }
            changed = true;
        }
        if let Some(validated) = validated_key {
            if let Err(e) = keychain::set(
                crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF,
                &new_effective_gw,
            ) {
                return error(format!("无法保存全局 CAT 网关绑定：{e}"));
            }
            if let Err(e) = keychain::set(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF, &validated) {
                return error(format!("无法保存全局 CAT API Key：{e}"));
            }
            changed = true;
        }
    }

    if changed {
        app.shutdown_cat_relays();
    }

    drop(_guard);
    if key_supplied {
        if let Err(err) =
            connections::ensure_default_cat_platform_connection(&app, &new_effective_gw).await
        {
            tracing::warn!(
                error = %err,
                "failed to auto-provision default CAT platform connection"
            );
        }
    }
    #[cfg(not(test))]
    if changed {
        spawn_egress_proxy_warmup(Arc::clone(&app), "cat_relay_saved");
    }
    Json(cat_relay_config_view(&app).await).into_response()
}

#[derive(serde::Deserialize, Default)]
struct CatRelayRegionsQuery {
    gateway_url: Option<String>,
}

async fn cat_relay_regions(
    State(app): State<Arc<App>>,
    Query(query): Query<CatRelayRegionsQuery>,
) -> Response {
    let cfg = app.config.read().await.clone();
    let (default_gateway, _, _) = app.resolve_global_cat_relay(&cfg).await;

    let target_gateway = match query
        .gateway_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => match crate::cat_relay::validate_gateway_url(raw) {
            Ok(normalized) => normalized,
            Err(reason) => {
                return Json(crate::cat_relay::RelayRegionsResult {
                    ok: false,
                    configured: false,
                    gateway_url: raw.to_owned(),
                    enabled: false,
                    default_region: String::new(),
                    regions: Vec::new(),
                    error: Some(reason),
                })
                .into_response();
            }
        },
        None => default_gateway.clone(),
    };

    // Origin-binding guard: only send `cat_relay.global_key` when `target_gateway` matches
    // the key's bound CAT gateway origin!
    let global_token = app
        .global_cat_key_for_origin(&target_gateway, &default_gateway)
        .ok()
        .flatten();

    let effective_token = match global_token {
        Some(secret) => Some(secret),
        None => {
            let binding = app.binding.read().await.clone();
            binding.and_then(|bound| {
                let matches = crate::cat_relay::validate_gateway_url(&bound.gateway_url)
                    .ok()
                    .as_deref()
                    == Some(target_gateway.as_str());
                let secret = bound.node_secret.trim().to_owned();
                (matches && !secret.is_empty()).then_some(secret)
            })
        }
    };

    let Some(token) = effective_token else {
        return Json(crate::cat_relay::RelayRegionsResult {
            ok: false,
            configured: false,
            gateway_url: target_gateway,
            enabled: false,
            default_region: String::new(),
            regions: Vec::new(),
            error: Some("尚未配置全局 CAT 凭据".to_owned()),
        })
        .into_response();
    };

    let result = crate::cat_relay::fetch_live_regions(&target_gateway, &token).await;
    Json(result).into_response()
}

#[derive(serde::Deserialize, Default)]
struct CatPlatformAccountSummaryQuery {
    connection_id: Option<String>,
}

struct CatAccountLocalBridgeSnapshot {
    bound: bool,
    bound_node_id: Option<String>,
    bound_node_name: Option<String>,
    bound_gateway_url: Option<String>,
    runtime_connection: String,
    private_bridge_paused: bool,
    private_bridge_enabled_count: usize,
    private_bridge_model_count: usize,
    private_bridge_sample_model: Option<String>,
    private_bridge_sample_wire: Option<String>,
}

async fn snapshot_local_bridge_state(
    app: &App,
    cfg: &Config,
    binding: Option<&Binding>,
) -> CatAccountLocalBridgeSnapshot {
    let bound = binding.is_some();
    let bound_node_id = binding.map(|b| b.node_id.clone());
    let bound_node_name = binding
        .and_then(|b| b.node_name.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let bound_gateway_url = binding.and_then(|b| {
        crate::cat_relay::validate_gateway_url(&b.gateway_url)
            .ok()
            .or_else(|| {
                let s = b.gateway_url.trim();
                (!s.is_empty()).then(|| s.to_owned())
            })
    });
    let runtime_connection = app.runtime.read().await.connection.clone();
    let private_bridge_paused = cfg.private_bridge_paused;
    let private_bridge_enabled_count = connections::private_bridge_enabled_count(app, cfg).await;
    let (private_bridge_model_count, private_bridge_sample_model, private_bridge_sample_wire) =
        connections::private_bridge_model_summary(app, cfg).await;
    CatAccountLocalBridgeSnapshot {
        bound,
        bound_node_id,
        bound_node_name,
        bound_gateway_url,
        runtime_connection,
        private_bridge_paused,
        private_bridge_enabled_count,
        private_bridge_model_count,
        private_bridge_sample_model,
        private_bridge_sample_wire,
    }
}

async fn cat_platform_account_summary(
    State(app): State<Arc<App>>,
    Query(query): Query<CatPlatformAccountSummaryQuery>,
) -> Response {
    // Atomically snapshot (origin, key, local_state) under lock and drop locks BEFORE any network await.
    let (local_bridge, gateway_url, maybe_key, used_global_key) = if let Some(conn_id) = query
        .connection_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let _mut_guard = app.mutation.lock().await;
        let _setup_guard = app.connection_setup.lock().await;
        let cfg = app.config.read().await.clone();
        let binding = app.binding.read().await.clone();
        let local_bridge = snapshot_local_bridge_state(&app, &cfg, binding.as_ref()).await;

        let conn = match connections::find_by_id(conn_id) {
            Ok(c) => c,
            Err(_) => {
                return (
                    StatusCode::NOT_FOUND,
                    Json(json!({"error": "未找到该来源"})),
                )
                    .into_response();
            }
        };
        if conn.protocol != connections::Protocol::CatPlatform {
            return error("此来源不属于 CAT 平台");
        }
        let origin = match crate::cat_relay::validate_gateway_url(&conn.base) {
            Ok(normalized) => normalized,
            Err(reason) => return error(reason),
        };
        let is_global_key = conn.cat_key_mode == connections::CatKeyMode::Global;
        // Skip remote CAT fetch when connection is disabled.
        let key = if conn.enabled {
            // Strictly honors Global vs Override and origin isolation; never falls back to binding.node_secret.
            connections::resolve_cat_platform_key(&app, &conn, &cfg, None)
                .await
                .ok()
        } else {
            None
        };
        (local_bridge, origin, key, is_global_key)
    } else {
        let _mut_guard = app.mutation.lock().await;
        let cfg = app.config.read().await.clone();
        let binding = app.binding.read().await.clone();
        let local_bridge = snapshot_local_bridge_state(&app, &cfg, binding.as_ref()).await;
        let effective_gateway = app.effective_global_cat_gateway(&cfg, binding.as_ref());
        // Strictly uses buyer global key for this origin; NEVER falls back to binding.node_secret.
        let key = app
            .global_cat_key_for_origin(&effective_gateway, &effective_gateway)
            .ok()
            .flatten();
        (local_bridge, effective_gateway, key, true)
    };

    let (configured, remote, models_synced) = if let Some(api_key) = maybe_key {
        let started_gen = app
            .cat_catalog_gen
            .load(std::sync::atomic::Ordering::SeqCst);
        let fetched = connections::fetch_cat_platform_remote_summary(&gateway_url, &api_key)
            .await
            .unwrap_or_else(|e| {
                tracing::warn!(
                    gateway_url = %gateway_url,
                    error = %e,
                    "CAT platform remote summary request setup failed"
                );
                let msg = e.to_string();
                let user_msg = if msg.contains("网关地址") {
                    msg
                } else {
                    "无法连接 CAT 网关，请检查网络或代理设置后重试".to_owned()
                };
                connections::CatPlatformRemoteSummary {
                    currency: "USD".to_owned(),
                    error: Some(user_msg),
                    ..Default::default()
                }
            });
        let synced = if used_global_key {
            if let Some(cat_models) = fetched.models.as_deref() {
                connections::sync_global_cat_platform_models(
                    &app,
                    &gateway_url,
                    &api_key,
                    cat_models,
                    started_gen,
                )
                .await
            } else {
                false
            }
        } else {
            false
        };
        (true, fetched, synced)
    } else {
        (
            false,
            connections::CatPlatformRemoteSummary {
                currency: "USD".to_owned(),
                ..Default::default()
            },
            false,
        )
    };

    Json(json!({
        "configured": configured,
        "gateway_url": gateway_url,
        "display_name": remote.display_name,
        "balance_ok": remote.balance_ok,
        "balance_auth_failed": remote.balance_auth_failed,
        "error": remote.error,
        "balance_usd": remote.balance_usd,
        "remaining_usd": remote.remaining_usd,
        "used_usd": remote.used_usd,
        "total_recharged_usd": remote.total_recharged_usd,
        "unlimited": remote.unlimited,
        "currency": remote.currency,
        "preferences_ok": remote.preferences_ok,
        "allow_paid_fallback": remote.allow_paid_fallback,
        "self_free_count": remote.self_free_count,
        "market_paid_count": remote.market_paid_count,
        "models_synced": models_synced,
        "bound": local_bridge.bound,
        "bound_node_id": local_bridge.bound_node_id,
        "bound_node_name": local_bridge.bound_node_name,
        "bound_gateway_url": local_bridge.bound_gateway_url,
        "runtime_connection": local_bridge.runtime_connection,
        "private_bridge_paused": local_bridge.private_bridge_paused,
        "private_bridge_enabled_count": local_bridge.private_bridge_enabled_count,
        "private_bridge_model_count": local_bridge.private_bridge_model_count,
        "private_bridge_sample_model": local_bridge.private_bridge_sample_model,
        "private_bridge_sample_wire": local_bridge.private_bridge_sample_wire,
    }))
    .into_response()
}

#[derive(serde::Deserialize, Default)]
struct CatRelayProfileQuery {
    region: Option<String>,
    seat_id: Option<String>,
    gateway_url: Option<String>,
    #[serde(default)]
    fresh: Option<String>,
}

fn is_truthy_query_flag(raw: Option<&str>) -> bool {
    raw.map(str::trim).is_some_and(|v| {
        matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes")
    })
}

fn no_store_json(body: Value) -> Response {
    ([(axum::http::header::CACHE_CONTROL, "no-store")], Json(body)).into_response()
}

async fn cat_relay_profile(
    State(app): State<Arc<App>>,
    Query(query): Query<CatRelayProfileQuery>,
) -> Response {
    use crate::singbox_engine::{
        detect_existing_tun_conflict_async, fetch_egress_profile_with_options, find_singbox_binary,
        EgressAuth, EgressProfileError, EgressProfileOutcome,
    };

    let fresh = is_truthy_query_flag(query.fresh.as_deref());
    let singbox_ready = find_singbox_binary().is_some();
    let tun_conflict = detect_existing_tun_conflict_async().await;
    let start_gen = app.cat_relays.current_generation();
    let cfg = app.config.read().await.clone();
    let (default_gateway, _, _) = app.resolve_global_cat_relay(&cfg).await;

    let target_gateway = match query
        .gateway_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => match crate::cat_relay::validate_gateway_url(raw) {
            Ok(normalized) => normalized,
            Err(reason) => {
                return no_store_json(json!({
                    "ok": false,
                    "mode": "unconfigured",
                    "error": reason,
                    "singbox_ready": singbox_ready,
                    "tun_conflict": tun_conflict,
                }));
            }
        },
        None => default_gateway.clone(),
    };

    let (token, node_id) = match app.resolve_cat_relay_auth(&target_gateway, None, None).await {
        Ok(creds) => creds,
        Err(_) => {
            return no_store_json(json!({
                "ok": false,
                "mode": "unconfigured",
                "error": "未配置 CAT 网关或 CAT API Key",
                "singbox_ready": singbox_ready,
                "tun_conflict": tun_conflict,
            }));
        }
    };

    let token_for_cache = token.clone();
    let auth = match node_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(nid) => EgressAuth::SellerNode {
            node_id: nid.to_owned(),
            node_secret: token,
        },
        None => EgressAuth::Bearer(token),
    };

    let is_default_profile = target_gateway == default_gateway
        && query
            .region
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_none()
        && query
            .seat_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_none();

    match fetch_egress_profile_with_options(
        &target_gateway,
        &auth,
        query.region.as_deref(),
        query.seat_id.as_deref(),
        fresh,
    )
    .await
    {
        Ok(EgressProfileOutcome::AnyTls(p)) => {
            if is_default_profile {
                app.clear_egress_policy_block(start_gen);
            }
            no_store_json(json!({
                "ok": true,
                "mode": "anytls",
                "seat_id": p.seat_id,
                "node_id": p.node_id,
                "region": p.region,
                "ip_type": p.ip_type,
                "tier": p.tier,
                "node_status": p.node_status,
                "server": p.anytls.server,
                "server_port": p.anytls.server_port,
                "quota_bytes": p.quota_bytes,
                "bonus_quota_bytes": p.bonus_quota_bytes,
                "used_bytes": p.used_bytes,
                "bandwidth_mbps": p.bandwidth_mbps,
                "expires_at": p.expires_at,
                "seat_status": p.seat_status,
                "provisioned": p.provisioned,
                "singbox_ready": singbox_ready,
                "tun_conflict": tun_conflict,
            }))
        }
        Ok(EgressProfileOutcome::WssRelayFallback) => {
            if is_default_profile {
                app.clear_egress_policy_block(start_gen);
            }
            no_store_json(json!({
                "ok": true,
                "mode": "wss_relay",
                "singbox_ready": singbox_ready,
                "tun_conflict": tun_conflict,
            }))
        }
        Err(EgressProfileError::NodeUnavailable { code, message }) => {
            app.cat_relays.invalidate_region(
                &target_gateway,
                &token_for_cache,
                query.region.as_deref(),
            );
            app.proxy_clients.clear_canaries();
            let error_code = if code.trim().is_empty() {
                "egress_node_unavailable"
            } else {
                code.as_str()
            };
            tracing::warn!(error_code = %error_code, detail = %message, "CAT egress profile node unavailable");
            let user_error = crate::cat_relay::sanitize_egress_user_error(&message);
            if is_default_profile {
                app.set_egress_policy_block(
                    start_gen,
                    TerminalProxyFailureReason::NodeOffline.as_str(),
                    &user_error,
                );
            }
            no_store_json(json!({
                "ok": false,
                "mode": "offline",
                "error_code": error_code,
                "error": user_error,
                "singbox_ready": singbox_ready,
                "tun_conflict": tun_conflict,
            }))
        }
        Err(EgressProfileError::SeatForbidden { code, message, .. }) => {
            if let Ok(Some(ref sid)) =
                crate::cat_relay::normalize_seat_id(query.seat_id.as_deref())
            {
                app.cat_relays
                    .invalidate_seat(&target_gateway, &token_for_cache, sid);
            } else {
                app.cat_relays.invalidate_region(
                    &target_gateway,
                    &token_for_cache,
                    query.region.as_deref(),
                );
            }
            app.proxy_clients.clear_canaries();
            tracing::warn!(
                error_code = code.as_deref().unwrap_or("seat_forbidden"),
                detail = %message,
                "CAT egress profile seat forbidden"
            );
            if is_default_profile {
                let reason = classify_egress_seat_forbidden(code.as_deref(), &message);
                app.set_egress_policy_block(start_gen, reason.as_str(), &message);
            }
            no_store_json(json!({
                "ok": false,
                "mode": "suspended",
                "error_code": code,
                "error": message,
                "singbox_ready": singbox_ready,
                "tun_conflict": tun_conflict,
            }))
        }
        Err(err @ EgressProfileError::AuthFailed { .. }) => {
            tracing::warn!(detail = %err, "CAT egress profile auth failed");
            app.cat_relays
                .invalidate_region(&target_gateway, &token_for_cache, None);
            app.proxy_clients.clear_canaries();
            no_store_json(json!({
                "ok": false,
                "mode": "error",
                "error": crate::cat_relay::sanitize_egress_user_error(&err.to_string()),
                "singbox_ready": singbox_ready,
                "tun_conflict": tun_conflict,
            }))
        }
        Err(other) => {
            tracing::warn!(detail = %other, "CAT egress profile probe failed");
            no_store_json(json!({
                "ok": false,
                "mode": "error",
                "error": crate::cat_relay::sanitize_egress_user_error(&other.to_string()),
                "singbox_ready": singbox_ready,
                "tun_conflict": tun_conflict,
            }))
        }
    }
}

#[derive(serde::Deserialize, Default)]
struct CatRelayCheckInput {
    region: Option<String>,
    seat_id: Option<String>,
    gateway_url: Option<String>,
}

async fn cat_relay_check(
    State(app): State<Arc<App>>,
    body: Option<Json<CatRelayCheckInput>>,
) -> Response {
    use crate::singbox_engine::detect_existing_tun_conflict_async;

    let input = body.map(|Json(v)| v).unwrap_or_default();
    let tun_conflict = detect_existing_tun_conflict_async().await;
    let cfg = app.config.read().await.clone();
    let (default_gateway, _, _) = app.resolve_global_cat_relay(&cfg).await;

    let target_gateway = match input
        .gateway_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => match crate::cat_relay::validate_gateway_url(raw) {
            Ok(normalized) => normalized,
            Err(reason) => {
                return Json(json!({
                    "ok": false,
                    "error": reason,
                    "tun_conflict": tun_conflict,
                }))
                .into_response();
            }
        },
        None => default_gateway,
    };

    let normalized_region = match crate::cat_relay::normalize_region(input.region.as_deref()) {
        Ok(r) => r,
        Err(reason) => {
            return Json(json!({
                "ok": false,
                "error": reason,
                "tun_conflict": tun_conflict,
            }))
            .into_response();
        }
    };

    let normalized_seat_id = match crate::cat_relay::normalize_seat_id(input.seat_id.as_deref()) {
        Ok(sid) => sid,
        Err(reason) => {
            return Json(json!({
                "ok": false,
                "error": reason,
                "tun_conflict": tun_conflict,
            }))
            .into_response();
        }
    };

    let (token, node_id) = match app.resolve_cat_relay_auth(&target_gateway, None, None).await {
        Ok(creds) => creds,
        Err(_) => {
            return Json(json!({
                "ok": false,
                "mode": "unconfigured",
                "error": "未配置 CAT 网关或 CAT API Key",
                "tun_conflict": tun_conflict,
            }))
            .into_response();
        }
    };

    let proxy_url = match app
        .cat_relays
        .ensure_proxy_with_node_and_seat_fresh_detailed(
            &target_gateway,
            &token,
            normalized_region.as_deref(),
            normalized_seat_id.as_deref(),
            None,
            node_id.as_deref(),
        )
        .await
    {
        Ok(url) => url,
        Err(crate::cat_relay::EnsureProxyError::SeatForbidden { code, message }) => {
            tracing::warn!(
                error_code = code.as_deref().unwrap_or("seat_forbidden"),
                detail = %message,
                "CAT relay check blocked by seat policy"
            );
            app.proxy_clients.clear_canaries();
            return Json(json!({
                "ok": false,
                "mode": "suspended",
                "error_code": code,
                "error": message,
                "tun_conflict": tun_conflict,
            }))
            .into_response();
        }
        Err(crate::cat_relay::EnsureProxyError::NodeUnavailable { code, message }) => {
            let error_code = if code.trim().is_empty() {
                "egress_node_unavailable"
            } else {
                code.as_str()
            };
            let clean_msg = crate::cat_relay::sanitize_egress_user_error(&message);
            tracing::warn!(
                error_code = %error_code,
                detail = %message,
                "CAT relay check blocked because assigned egress node is unavailable"
            );
            app.proxy_clients.clear_canaries();
            return Json(json!({
                "ok": false,
                "mode": "offline",
                "error_code": error_code,
                "error": format!("CAT 专属出口节点离线（{error_code}）：{clean_msg}"),
                "tun_conflict": tun_conflict,
            }))
            .into_response();
        }
        Err(crate::cat_relay::EnsureProxyError::AuthFailed { status, message }) => {
            tracing::warn!(
                status,
                detail = %message,
                "CAT relay check failed authentication"
            );
            app.proxy_clients.clear_canaries();
            return Json(json!({
                "ok": false,
                "mode": "error",
                "error": crate::cat_relay::sanitize_egress_user_error(&format!(
                    "CAT 出口配置鉴权失败（HTTP {status}）：{message}"
                )),
                "tun_conflict": tun_conflict,
            }))
            .into_response();
        }
        Err(crate::cat_relay::EnsureProxyError::Other(err)) => {
            tracing::warn!(detail = %err, "CAT relay check failed to establish egress proxy");
            app.proxy_clients.clear_canaries();
            return Json(json!({
                "ok": false,
                "error": crate::cat_relay::sanitize_egress_user_error(&err),
                "tun_conflict": tun_conflict,
            }))
            .into_response();
        }
    };

    let mode = if app.cat_relays.is_anytls_proxy_url(&proxy_url) {
        "anytls"
    } else {
        "wss_relay"
    };

    let client = match app
        .proxy_clients
        .client_for_resolved(Some(proxy_url.clone()), false, true)
    {
        Ok(c) => c,
        Err(err) => {
            return Json(json!({
                "ok": false,
                "mode": mode,
                "error": err.to_string(),
                "tun_conflict": tun_conflict,
            }))
            .into_response();
        }
    };

    let policy = crate::net_policy::AccountNetworkPolicy {
        mode: crate::net_policy::EgressMode::CatRelay {
            gateway_url: target_gateway,
            region: normalized_region.clone(),
            account_slot: None,
            auth_key_ref: None,
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };

    let started = std::time::Instant::now();
    match app
        .proxy_clients
        .verify_egress_canary_fresh(
            &policy,
            &client,
            "cat-relay-check",
            "https://www.cloudflare.com/cdn-cgi/trace",
            Some(&proxy_url),
            normalized_region.as_deref(),
            None,
        )
        .await
    {
        Ok(Some(canary)) => Json(json!({
            "ok": true,
            "mode": mode,
            "egress_ip": canary.ip,
            "egress_loc": canary.loc,
            "latency_ms": started.elapsed().as_millis() as u64,
            "tun_conflict": tun_conflict,
        }))
        .into_response(),
        Ok(None) => Json(json!({
            "ok": false,
            "mode": mode,
            "error": "出口探测未返回有效结果",
            "tun_conflict": tun_conflict,
        }))
        .into_response(),
        Err(err) => {
            tracing::warn!(detail = %err, "CAT relay check canary failed");
            Json(json!({
                "ok": false,
                "mode": mode,
                "error": crate::cat_relay::sanitize_egress_user_error(&err),
                "tun_conflict": tun_conflict,
            }))
            .into_response()
        }
    }
}

const MAX_QUICK_BIND_RESPONSE_BYTES: usize = 256 * 1024;
const MAX_QUICK_BIND_ERROR_CHARS: usize = 240;

fn sanitize_bridge_device_name(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed: String = collapsed.chars().take(64).collect();
    let final_name = trimmed.trim();
    (!final_name.is_empty()).then(|| final_name.to_owned())
}

const BRIDGE_DEVICE_NAME_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(15);
const BRIDGE_DEVICE_NAME_PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);
static BRIDGE_DEVICE_NAME_CACHE: std::sync::OnceLock<
    std::sync::Mutex<Option<(std::time::Instant, Option<String>)>>,
> = std::sync::OnceLock::new();

#[cfg(target_os = "macos")]
fn detect_macos_bridge_device_name() -> Option<String> {
    for key in ["ComputerName", "LocalHostName"] {
        if let Ok(out) = std::process::Command::new("/usr/sbin/scutil")
            .args(["--get", key])
            .stdin(std::process::Stdio::null())
            .output()
        {
            if out.status.success() {
                if let Ok(text) = String::from_utf8(out.stdout) {
                    if let Some(name) = sanitize_bridge_device_name(&text) {
                        return Some(name);
                    }
                }
            }
        }
    }
    None
}

#[cfg(not(target_os = "macos"))]
fn detect_macos_bridge_device_name() -> Option<String> {
    None
}

fn default_bridge_device_name_fallback() -> String {
    for env_key in ["HOSTNAME", "COMPUTERNAME"] {
        if let Ok(val) = std::env::var(env_key) {
            if let Some(name) = sanitize_bridge_device_name(&val) {
                return name;
            }
        }
    }
    "ModelCat Desktop".to_owned()
}

async fn default_bridge_device_name_async(override_name: Option<&str>) -> String {
    if let Some(name) = override_name.and_then(sanitize_bridge_device_name) {
        return name;
    }
    #[cfg(target_os = "macos")]
    {
        let cache = BRIDGE_DEVICE_NAME_CACHE.get_or_init(|| std::sync::Mutex::new(None));
        let cached = {
            let guard = cache.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .as_ref()
                .filter(|(ts, _)| ts.elapsed() < BRIDGE_DEVICE_NAME_CACHE_TTL)
                .map(|(_, val)| val.clone())
        };
        if let Some(hit) = cached {
            if let Some(name) = hit {
                return name;
            }
        } else if let Ok(Ok(detected)) = tokio::time::timeout(
            BRIDGE_DEVICE_NAME_PROBE_TIMEOUT,
            tokio::task::spawn_blocking(detect_macos_bridge_device_name),
        )
        .await
        {
            let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
            *guard = Some((std::time::Instant::now(), detected.clone()));
            if let Some(name) = detected {
                return name;
            }
        }
    }
    default_bridge_device_name_fallback()
}

fn is_valid_bridge_device_id(id: &str) -> bool {
    id.starts_with("mc_dev_")
        && id.len() > "mc_dev_".len()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn load_or_create_bridge_device_id() -> anyhow::Result<String> {
    use std::io::Write;

    let dir = std::path::PathBuf::from(crate::state::data_dir());
    let path = dir.join("bridge_device_id");
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let trimmed = existing.trim();
        if is_valid_bridge_device_id(trimmed) {
            return Ok(trimmed.to_owned());
        }
    }
    std::fs::create_dir_all(&dir)?;
    let generated = format!("mc_dev_{}", uuid::Uuid::new_v4().simple());

    let mut open_opts = std::fs::OpenOptions::new();
    open_opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open_opts.mode(0o600);
    }
    match open_opts.open(&path) {
        Ok(mut file) => {
            file.write_all(format!("{generated}\n").as_bytes())?;
            file.sync_all().ok();
            return Ok(generated);
        }
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
            if let Ok(existing) = std::fs::read_to_string(&path) {
                let trimmed = existing.trim();
                if is_valid_bridge_device_id(trimmed) {
                    return Ok(trimmed.to_owned());
                }
            }
        }
        Err(err) => return Err(err.into()),
    }

    // Existing file was corrupted/invalid; replace atomically.
    let tmp = dir.join(format!("bridge_device_id.{}.tmp", uuid::Uuid::new_v4().simple()));
    std::fs::write(&tmp, format!("{generated}\n"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    if let Err(err) = std::fs::rename(&tmp, &path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err.into());
    }
    Ok(generated)
}

fn json_non_empty_str(v: &Value, path: &[&str]) -> Option<String> {
    let mut cur = v;
    for key in path {
        cur = cur.get(*key)?;
    }
    let trimmed = cur.as_str()?.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

fn parse_strict_optional_u64_at(v: &Value, path: &[&str]) -> Result<Option<u64>, &'static str> {
    let mut cur = v;
    for key in path {
        let Some(next) = cur.get(*key) else {
            return Ok(None);
        };
        cur = next;
    }
    if cur.is_null() {
        return Ok(None);
    }
    if let Some(n) = cur.as_u64() {
        return (n > 0)
            .then_some(Some(n))
            .ok_or("CAT 返回了无效的账号标识");
    }
    if let Some(s) = cur.as_str() {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            return Err("CAT 返回了无效的账号标识");
        }
        let parsed = trimmed
            .parse::<u64>()
            .map_err(|_| "CAT 返回了无效的账号标识")?;
        return (parsed > 0)
            .then_some(Some(parsed))
            .ok_or("CAT 返回了无效的账号标识");
    }
    Err("CAT 返回了无效的账号标识")
}

fn parse_quick_bind_owner_user_id(payload: &Value) -> Result<Option<u64>, &'static str> {
    for path in [
        &["owner_user_id"][..],
        &["node", "owner_user_id"][..],
        &["binding", "owner_user_id"][..],
    ] {
        if let Some(id) = parse_strict_optional_u64_at(payload, path)? {
            return Ok(Some(id));
        }
    }
    Ok(None)
}

fn normalize_quick_bind_gateway_origin(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let mut parsed =
        reqwest::Url::parse(trimmed).map_err(|_| "CAT 返回的网关地址格式无效".to_owned())?;
    let next_scheme = match parsed.scheme() {
        "https" | "wss" => "https",
        "http" | "ws" => "http",
        _ => return Err("CAT 返回的网关协议无效".to_owned()),
    };
    parsed
        .set_scheme(next_scheme)
        .map_err(|_| "CAT 返回的网关协议无效".to_owned())?;
    parsed.set_path("");
    parsed.set_query(None);
    parsed.set_fragment(None);
    crate::cat_relay::validate_gateway_url(parsed.as_str().trim_end_matches('/'))
        .map_err(|e| format!("CAT 返回的网关地址无效：{e}"))
}

fn looks_like_sensitive_secret(msg: &str, api_key: &str) -> bool {
    if !api_key.is_empty() && msg.contains(api_key) {
        return true;
    }
    let lower = msg.to_ascii_lowercase();
    lower.contains("bearer ") || lower.contains("sk-") || lower.contains("node_secret")
}

fn extract_sanitized_remote_error(body: &[u8], api_key: &str) -> Option<String> {
    let parsed = serde_json::from_slice::<Value>(body).ok()?;
    let raw = json_non_empty_str(&parsed, &["error"])
        .or_else(|| json_non_empty_str(&parsed, &["message"]))
        .or_else(|| json_non_empty_str(&parsed, &["detail"]))?;
    if looks_like_sensitive_secret(&raw, api_key) {
        return None;
    }
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let truncated: String = collapsed.chars().take(MAX_QUICK_BIND_ERROR_CHARS).collect();
    let final_msg = truncated.trim();
    (!final_msg.is_empty() && !looks_like_sensitive_secret(final_msg, api_key))
        .then(|| final_msg.to_owned())
}

async fn read_bounded_bytes(
    mut response: reqwest::Response,
    max_bytes: usize,
) -> Result<Vec<u8>, &'static str> {
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "读取 CAT 响应失败")? {
        if data.len().saturating_add(chunk.len()) > max_bytes {
            return Err("CAT 响应体过大");
        }
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

#[derive(Clone, PartialEq, Eq)]
struct BindingFingerprint {
    gateway_url: String,
    node_id: String,
    node_secret: String,
}

impl BindingFingerprint {
    fn from_opt(binding: Option<&Binding>) -> Option<Self> {
        binding.map(|b| Self {
            gateway_url: b.gateway_url.clone(),
            node_id: b.node_id.clone(),
            node_secret: b.node_secret.clone(),
        })
    }
}

enum QuickBindSource {
    Global {
        origin: String,
        key: String,
    },
    OverrideConn {
        conn_id: String,
        origin: String,
        key: String,
    },
}

impl QuickBindSource {
    fn origin(&self) -> &str {
        match self {
            Self::Global { origin, .. } | Self::OverrideConn { origin, .. } => origin,
        }
    }
    fn key(&self) -> &str {
        match self {
            Self::Global { key, .. } | Self::OverrideConn { key, .. } => key,
        }
    }
}

struct QuickBindCommitGuard<'a> {
    source: &'a QuickBindSource,
    expected_prev_binding: &'a Option<BindingFingerprint>,
}

struct QuickBindFlightGuard {
    app: Arc<App>,
}

impl QuickBindFlightGuard {
    fn try_acquire(app: Arc<App>) -> Option<Self> {
        app.quick_bind_in_flight
            .compare_exchange(
                false,
                true,
                std::sync::atomic::Ordering::AcqRel,
                std::sync::atomic::Ordering::Acquire,
            )
            .ok()
            .map(|_| Self { app })
    }
}

impl Drop for QuickBindFlightGuard {
    fn drop(&mut self) {
        self.app
            .quick_bind_in_flight
            .store(false, std::sync::atomic::Ordering::Release);
    }
}

async fn apply_binding_internal(
    app: &Arc<App>,
    binding: Binding,
    unpause_private_bridge: bool,
    commit_guard: Option<QuickBindCommitGuard<'_>>,
) -> Result<Binding, (StatusCode, String)> {
    if let Err(e) = binding.validate() {
        return Err((StatusCode::BAD_REQUEST, e.to_string()));
    }
    let _guard = app.mutation.lock().await;
    let _setup_guard = if commit_guard.is_some() {
        Some(app.connection_setup.lock().await)
    } else {
        None
    };
    if app.runtime.read().await.active > 0 {
        return Err((
            StatusCode::CONFLICT,
            "请等待当前请求完成后再重新绑定".to_owned(),
        ));
    }
    let prev = app.binding.read().await.clone();
    let cfg = app.config.read().await.clone();
    if let Some(guard) = commit_guard {
        if &BindingFingerprint::from_opt(prev.as_ref()) != guard.expected_prev_binding {
            return Err((
                StatusCode::CONFLICT,
                "节点绑定状态已变更，请重试".to_owned(),
            ));
        }
        match guard.source {
            QuickBindSource::Global { origin, key } => {
                let current_origin = app.effective_global_cat_gateway(&cfg, prev.as_ref());
                let current_key = app
                    .global_cat_key_for_origin(&current_origin, &current_origin)
                    .ok()
                    .flatten();
                if current_origin != *origin || current_key.as_deref() != Some(key.as_str()) {
                    return Err((
                        StatusCode::CONFLICT,
                        "CAT 账号配置已变更，请重试".to_owned(),
                    ));
                }
            }
            QuickBindSource::OverrideConn {
                conn_id,
                origin,
                key,
            } => {
                let valid = connections::find_by_id(conn_id)
                    .ok()
                    .filter(|c| c.enabled && c.protocol == connections::Protocol::CatPlatform)
                    .and_then(|c| {
                        let cur_origin = crate::cat_relay::validate_gateway_url(&c.base).ok()?;
                        (cur_origin == *origin).then_some(c)
                    });
                let still_matches = match valid {
                    Some(conn) => connections::resolve_cat_platform_key(app, &conn, &cfg, None)
                        .await
                        .ok()
                        .as_deref()
                        == Some(key.as_str()),
                    None => false,
                };
                if !still_matches {
                    return Err((
                        StatusCode::CONFLICT,
                        "CAT 账号配置已变更，请重试".to_owned(),
                    ));
                }
            }
        }
    }
    let is_rebind = prev.as_ref().is_some_and(|old| {
        old.gateway_url != binding.gateway_url || old.node_id != binding.node_id
    });
    let secret_changed = prev
        .as_ref()
        .is_some_and(|old| old.node_secret != binding.node_secret);
    if is_rebind {
        if let Err(e) = connections::reset_all_private_bridges(app).await {
            return Err((
                StatusCode::BAD_REQUEST,
                format!("重置远程访问映射失败，已取消重新绑定：{e}"),
            ));
        }
    }
    let old_effective_gw = app.effective_global_cat_gateway(&cfg, prev.as_ref());
    let new_effective_gw = app.effective_global_cat_gateway(&cfg, Some(&binding));
    let clear_global_cat_key =
        cfg.cat_relay.gateway_url.trim().is_empty() && old_effective_gw != new_effective_gw;
    if unpause_private_bridge && cfg.private_bridge_paused {
        if let Err(e) = app.set_private_bridge_paused_locked(false).await {
            return Err((
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("恢复远程访问状态失败：{e}"),
            ));
        }
    }
    let serialized = serde_json::to_string(&binding)
        .map_err(|e| (StatusCode::BAD_REQUEST, e.to_string()))?;
    if let Err(e) = keychain::set("node.binding", &serialized) {
        return Err((StatusCode::BAD_REQUEST, e.to_string()));
    }
    if clear_global_cat_key {
        match keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF) {
            Ok(()) => {
                let _ = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF);
            }
            Err(e) => {
                tracing::warn!(error = %e, "failed to delete global CAT relay key during rebind; keeping origin ref");
            }
        }
    }
    *app.binding.write().await = Some(binding.clone());
    app.shutdown_cat_relays();
    drop(_setup_guard);
    drop(_guard);
    app.clear_all_pending_quote_disables();
    #[cfg(not(test))]
    spawn_egress_proxy_warmup(Arc::clone(app), "node_bound");
    app.private_offers_changed.notify_one();
    if is_rebind || secret_changed {
        app.network_stop.notify_one();
    }
    gateway::sync_private_offers_best_effort(Arc::clone(app));
    Ok(binding)
}

async fn bind(State(app): State<Arc<App>>, Json(binding): Json<Binding>) -> Response {
    match apply_binding_internal(&app, binding, false, None).await {
        Ok(_) => Json(json!({"ok":true})).into_response(),
        Err((_, msg)) => error(msg),
    }
}

#[derive(Default, serde::Deserialize)]
struct QuickBindRequest {
    #[serde(default)]
    name: Option<String>,
}

async fn cat_platform_bridge_quick_bind(
    State(app): State<Arc<App>>,
    body: axum::body::Bytes,
) -> Response {
    let req: QuickBindRequest = if body.iter().all(|b| b.is_ascii_whitespace()) {
        QuickBindRequest::default()
    } else {
        match serde_json::from_slice(&body) {
            Ok(parsed) => parsed,
            Err(err) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": format!("请求体格式无效：{err}") })),
                )
                    .into_response();
            }
        }
    };

    let Some(_flight_guard) = QuickBindFlightGuard::try_acquire(Arc::clone(&app)) else {
        return (
            StatusCode::CONFLICT,
            Json(json!({ "error": "正在开启远程访问，请稍候" })),
        )
            .into_response();
    };

    // Snapshot CAT credentials, current binding fingerprint, and stable device_id under locks,
    // then drop locks BEFORE network I/O.
    let (source, prev_binding_fp, device_id) = {
        let _guard = app.mutation.lock().await;
        let _setup_guard = app.connection_setup.lock().await;
        if app.runtime.read().await.active > 0 {
            return (
                StatusCode::CONFLICT,
                Json(json!({ "error": "请等待当前进行中的请求完成后再开启远程访问" })),
            )
                .into_response();
        }
        let cfg = app.config.read().await.clone();
        let binding = app.binding.read().await.clone();
        let prev_fp = BindingFingerprint::from_opt(binding.as_ref());
        let effective_gateway = app.effective_global_cat_gateway(&cfg, binding.as_ref());
        let global_key = app
            .global_cat_key_for_origin(&effective_gateway, &effective_gateway)
            .ok()
            .flatten();

        let resolved = if let Some(key) = global_key {
            match crate::cat_relay::validate_gateway_url(&effective_gateway) {
                Ok(origin) => Some(QuickBindSource::Global { origin, key }),
                Err(reason) => {
                    return (StatusCode::BAD_REQUEST, Json(json!({ "error": reason })))
                        .into_response();
                }
            }
        } else {
            let mut fallback = None;
            if let Ok(saved_conns) = connections::saved() {
                for conn in saved_conns {
                    if !conn.enabled || conn.protocol != connections::Protocol::CatPlatform {
                        continue;
                    }
                    let Ok(origin) = crate::cat_relay::validate_gateway_url(&conn.base) else {
                        continue;
                    };
                    if let Ok(key) =
                        connections::resolve_cat_platform_key(&app, &conn, &cfg, None).await
                    {
                        if !key.trim().is_empty() {
                            fallback = Some(QuickBindSource::OverrideConn {
                                conn_id: conn.id.clone(),
                                origin,
                                key,
                            });
                            break;
                        }
                    }
                }
            }
            fallback
        };

        let Some(src) = resolved else {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "请先绑定 CAT 账号" })),
            )
                .into_response();
        };

        let device_id = match load_or_create_bridge_device_id() {
            Ok(id) => id,
            Err(err) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": format!("初始化本机设备标识失败：{err}") })),
                )
                    .into_response();
            }
        };
        (src, prev_fp, device_id)
    };

    let gateway_origin = source.origin().to_owned();
    let api_key = source.key();
    let device_name = default_bridge_device_name_async(req.name.as_deref()).await;
    let client = match connections::cat_platform_quick_bind_client(&gateway_origin) {
        Ok(c) => c,
        Err(err) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": format!("创建 CAT 请求客户端失败：{err}") })),
            )
                .into_response();
        }
    };
    let endpoint = format!("{gateway_origin}/market/api/private-bridge/quick-bind");
    let resp = match client
        .post(&endpoint)
        .bearer_auth(api_key)
        .header(reqwest::header::USER_AGENT, "ModelCat/0.2")
        .json(&json!({
            "name": device_name,
            "device_id": device_id,
            "capacity": 4,
        }))
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "error": "无法连接到 CAT 服务，请检查网络后重试" })),
            )
                .into_response();
        }
    };

    let status = resp.status();
    let raw_bytes = match read_bounded_bytes(resp, MAX_QUICK_BIND_RESPONSE_BYTES).await {
        Ok(b) => b,
        Err(reason) => {
            return (StatusCode::BAD_GATEWAY, Json(json!({ "error": reason }))).into_response();
        }
    };

    if !status.is_success() {
        let remote_msg = extract_sanitized_remote_error(&raw_bytes, api_key);
        let (out_status, message) = match status {
            StatusCode::UNAUTHORIZED => (
                StatusCode::UNAUTHORIZED,
                "CAT API Key 无效或已过期，请前往「设置 → CAT 账号」重新配置".to_owned(),
            ),
            StatusCode::FORBIDDEN => (
                StatusCode::FORBIDDEN,
                remote_msg.unwrap_or_else(|| {
                    "当前 CAT API Key 权限受限（如限制了可用模型），请前往「设置 → CAT 账号」更换完整权限的 CAT API Key 后重试".to_owned()
                }),
            ),
            StatusCode::CONFLICT => (
                StatusCode::CONFLICT,
                remote_msg.unwrap_or_else(|| {
                    "该设备已有在线远程会话，请先断开已有连接后重试".to_owned()
                }),
            ),
            StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => (
                StatusCode::BAD_REQUEST,
                remote_msg.unwrap_or_else(|| "CAT 拒绝了当前绑定参数，请检查后重试".to_owned()),
            ),
            StatusCode::TOO_MANY_REQUESTS => (
                StatusCode::TOO_MANY_REQUESTS,
                "请求过于频繁，请稍后重试".to_owned(),
            ),
            StatusCode::NOT_FOUND => (
                StatusCode::BAD_GATEWAY,
                "当前 CAT 网关暂不支持自动开启，请使用下方「高级：手动导入绑定配置」".to_owned(),
            ),
            _ => (
                StatusCode::BAD_GATEWAY,
                format!("CAT 服务返回异常（HTTP {}），请稍后重试", status.as_u16()),
            ),
        };
        return (out_status, Json(json!({ "error": message }))).into_response();
    }

    let payload: Value = match serde_json::from_slice::<Value>(&raw_bytes) {
        Ok(v) if v.is_object() => v,
        _ => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({ "error": "CAT 返回了无效的绑定响应格式" })),
            )
                .into_response();
        }
    };

    let node_id = json_non_empty_str(&payload, &["node_id"])
        .or_else(|| json_non_empty_str(&payload, &["node", "id"]))
        .or_else(|| json_non_empty_str(&payload, &["binding", "node_id"]));
    let node_secret = json_non_empty_str(&payload, &["node_secret"])
        .or_else(|| json_non_empty_str(&payload, &["binding", "node_secret"]));
    let gateway_public_key = json_non_empty_str(&payload, &["gateway_public_key"])
        .or_else(|| json_non_empty_str(&payload, &["binding", "gateway_public_key"]));
    let (Some(node_id), Some(node_secret), Some(gateway_public_key)) =
        (node_id, node_secret, gateway_public_key)
    else {
        return (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "error": "CAT 返回的绑定配置缺少必要凭据字段" })),
        )
            .into_response();
    };

    let raw_gateway_url = json_non_empty_str(&payload, &["gateway_url"])
        .or_else(|| json_non_empty_str(&payload, &["binding", "gateway_url"]))
        .or_else(|| json_non_empty_str(&payload, &["gateway_ws_url"]))
        .or_else(|| json_non_empty_str(&payload, &["binding", "gateway_ws_url"]));
    let resolved_gateway_url = match raw_gateway_url {
        Some(raw) => match normalize_quick_bind_gateway_origin(&raw) {
            Ok(origin) if origin == gateway_origin => origin,
            Ok(_) => {
                return (
                    StatusCode::BAD_GATEWAY,
                    Json(json!({ "error": "CAT 返回的网关地址与当前账号网关不一致，已取消绑定" })),
                )
                    .into_response();
            }
            Err(msg) => {
                return (StatusCode::BAD_GATEWAY, Json(json!({ "error": msg }))).into_response();
            }
        },
        None => gateway_origin.clone(),
    };

    let currency = json_non_empty_str(&payload, &["currency"])
        .or_else(|| json_non_empty_str(&payload, &["binding", "currency"]))
        .unwrap_or_else(|| "USD".to_owned());
    let owner_user_id = match parse_quick_bind_owner_user_id(&payload) {
        Ok(id) => id,
        Err(msg) => {
            return (StatusCode::BAD_GATEWAY, Json(json!({ "error": msg }))).into_response();
        }
    };
    let node_name = json_non_empty_str(&payload, &["node_name"])
        .or_else(|| json_non_empty_str(&payload, &["node", "name"]))
        .or_else(|| json_non_empty_str(&payload, &["binding", "node_name"]))
        .and_then(|s| sanitize_bridge_device_name(&s))
        .unwrap_or_else(|| device_name.clone());
    let reused = payload
        .get("reused")
        .and_then(Value::as_bool)
        .unwrap_or(status == StatusCode::OK);

    let binding = Binding {
        gateway_url: resolved_gateway_url,
        node_id,
        node_secret,
        gateway_public_key,
        currency,
        owner_user_id,
        node_name: Some(node_name),
    };

    let commit_guard = QuickBindCommitGuard {
        source: &source,
        expected_prev_binding: &prev_binding_fp,
    };
    match apply_binding_internal(&app, binding, true, Some(commit_guard)).await {
        Ok(applied) => Json(json!({
            "ok": true,
            "node_id": applied.node_id,
            "node_name": applied.node_name,
            "gateway_url": applied.gateway_url,
            "currency": applied.currency,
            "reused": reused,
        }))
        .into_response(),
        Err((code, msg)) => (code, Json(json!({ "error": msg }))).into_response(),
    }
}
async fn unbind(State(app): State<Arc<App>>) -> Response {
    let _guard = app.mutation.lock().await;
    if app.runtime.read().await.active > 0 {
        return (
            StatusCode::CONFLICT,
            Json(json!({ "error": "请等待当前请求完成后再解绑" })),
        )
            .into_response();
    }
    let prev = app.binding.read().await.clone();
    let persisted_present = match keychain::get("node.binding") {
        Ok(v) => v.is_some(),
        Err(e) => return error(format!("读取节点绑定失败：{e}")),
    };
    if prev.is_none() && !persisted_present {
        return Json(json!({ "ok": true, "unbound": true })).into_response();
    }
    if let Err(e) = connections::reset_all_private_bridges(&app).await {
        return error(format!("重置远程访问映射失败，已取消解绑：{e}"));
    }
    let cfg = app.config.read().await.clone();
    let old_effective_gw = app.effective_global_cat_gateway(&cfg, prev.as_ref());
    let new_effective_gw = app.effective_global_cat_gateway(&cfg, None);
    let clear_global_cat_key =
        cfg.cat_relay.gateway_url.trim().is_empty() && old_effective_gw != new_effective_gw;
    if !cfg.paused {
        if let Err(e) = app.set_paused_locked(true).await {
            return error(format!("暂停节点接单状态持久化失败，已取消解绑：{e}"));
        }
    }
    if let Err(e) = keychain::delete("node.binding") {
        return error(format!("移除节点绑定失败：{e}"));
    }
    if clear_global_cat_key {
        match keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF) {
            Ok(()) => {
                let _ = keychain::delete(crate::cat_relay::CAT_RELAY_GLOBAL_KEY_ORIGIN_REF);
            }
            Err(e) => {
                tracing::warn!(error = %e, "failed to delete global CAT relay key during unbind; keeping origin ref");
            }
        }
    }
    *app.binding.write().await = None;
    {
        let mut rt = app.runtime.write().await;
        if rt.connection != "drained" {
            rt.connection = "unbound".into();
            rt.connected_at = 0;
            rt.connecting_since = 0;
            rt.retry_at = 0;
            rt.last_error.clear();
        }
    }
    app.shutdown_cat_relays();
    drop(_guard);
    app.clear_all_pending_quote_disables();
    app.private_offers_changed.notify_one();
    app.network_stop.notify_one();
    Json(json!({ "ok": true, "unbound": true })).into_response()
}
async fn import(State(app): State<Arc<App>>, Json(v): Json<Value>) -> Response {
    match app.import_cli(v["provider"].as_str().unwrap_or("")).await {
        Ok(n) => {
            let models = app.discover_models().await.ok();
            Json(json!({"imported":n,"discovery":models})).into_response()
        }
        Err(e) => error(e),
    }
}
async fn discover(State(app): State<Arc<App>>) -> Response {
    match app.discover_models().await {
        Ok(v) => Json(v).into_response(),
        Err(e) => error(e),
    }
}
async fn import_kiro(State(app): State<Arc<App>>, Json(v): Json<Value>) -> Response {
    match crate::kiro::import(&app, v).await {
        Ok(()) => {
            let _ = app.discover_models().await;
            Json(json!({"ok":true})).into_response()
        }
        Err(e) => error(e),
    }
}
async fn account_state(State(app): State<Arc<App>>, Json(v): Json<Value>) -> Response {
    match app
        .set_account_enabled(
            v["provider"].as_str().unwrap_or(""),
            v["id"].as_str().unwrap_or(""),
            v["enabled"].as_bool().unwrap_or(false),
        )
        .await
    {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(e) => error(e),
    }
}
async fn oauth_start(State(app): State<Arc<App>>, Json(v): Json<Value>) -> Response {
    let provider = v["provider"].as_str().unwrap_or("");
    match app.begin_oauth(provider).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => error(e),
    }
}
async fn oauth_result(State(app): State<Arc<App>>, Path(id): Path<String>) -> Response {
    let mut flows = app.flows.write().await;
    let value = flows
        .get(&id)
        .map(|entry| entry.value.clone())
        .unwrap_or(json!({"status":"missing"}));
    if value["status"] != "pending" {
        flows.remove(&id);
    }
    Json(value).into_response()
}
async fn oauth_code(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Json(v): Json<Value>,
) -> Response {
    let Some(code) = crate::oauth::extract_pasted_code(v["code"].as_str().unwrap_or("")) else {
        return error("未找到授权码");
    };
    if let Some(submitter) = app.submitters.read().await.get(&id) {
        if submitter.submit(code) {
            return Json(json!({"ok":true})).into_response();
        }
    }
    error("授权已失效，请重新登录")
}
async fn save_quotes(State(app): State<Arc<App>>, Json(edits): Json<Vec<crate::offers::Edit>>) -> Response {
    match crate::offers::save(&app, edits).await {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(e) => error(e),
    }
}
async fn submit_quotes(State(app): State<Arc<App>>, Json(selection): Json<Value>) -> Response {
    let selected_models: Option<Vec<String>> = match selection.get("models") {
        None | Some(Value::Null) => None,
        Some(Value::Array(arr)) => {
            let mut out = Vec::with_capacity(arr.len());
            for item in arr {
                let Some(s) = item.as_str() else {
                    return error("models 参数须为字符串数组");
                };
                out.push(s.to_owned());
            }
            Some(out)
        }
        Some(_) => return error("models 参数须为数组"),
    };
    let _batch = app.quote_submission.lock().await;
    let Some(binding) = app.binding.read().await.clone() else { return error("请先绑定节点"); };
    let account = match gateway::bound_account(&binding).await {
        Ok(account) => account,
        Err(err) => return error(format!("无法核对已有报价：{err}")),
    };
    let existing = match account.get("quotes") {
        Some(Value::Array(rows)) => rows.as_slice(),
        Some(Value::Null) => &[],
        _ => return error("无法读取已有报价"),
    };
    let requested_platform_bid = selection["use_platform_bid"].as_bool();
    let mut skipped = 0;
    let target_models: Vec<String> = app
        .config
        .read()
        .await
        .offers
        .iter()
        .filter(|o| {
            o.enabled
                && selected_models
                    .as_ref()
                    .is_none_or(|models| models.iter().any(|m| m == &o.model))
        })
        .map(|o| o.model.clone())
        .collect();
    let mut results = vec![];
    let mut pending = Vec::new();
    let mut blocked: Vec<(String, &'static str)> = Vec::new();
    for target_model in target_models {
        // Re-read current config.offers before each HTTP submission so a concurrent disable
        // can never be overwritten by a stale submit snapshot.
        let Some(o) = app
            .config
            .read()
            .await
            .offers
            .iter()
            .find(|offer| offer.model == target_model && offer.enabled)
            .cloned()
        else {
            continue;
        };
        let meta = match app.market_source_allowed_for_offer(&o).await {
            Ok(meta) => meta,
            Err(err) => {
                blocked.push((o.model.clone(), err.message()));
                continue;
            }
        };
        let use_platform_bid = requested_platform_bid.unwrap_or(o.use_platform_bid);
        let micros = |price: &str| price.parse::<f64>().ok().map(|n| (n * 1e6).round() as i64);
        fn norm_wire(raw: &str) -> &str {
            raw.trim()
        }
        let active = existing.iter().filter(|q| {
            q["node_id"] == binding.node_id
                && q["enabled"].as_bool() != Some(false)
                && q["model"] == o.model
        });
        let existing_uses_platform_bid = |q: &Value| {
            q["use_platform_bid"].as_bool() == Some(true)
                || q["pricing_mode"].as_str() == Some("platform_bid")
        };
        let same_quote = |q: &Value| {
            !existing_uses_platform_bid(q)
                && q["currency"] == binding.currency
                && q["provider"] == o.provider
                && q["upstream_model"] == o.upstream_model
                && norm_wire(q["wire"].as_str().unwrap_or("")) == norm_wire(&o.wire)
                && q["input_micros_per_m"].as_i64() == micros(&o.input_price_per_m)
                && q["output_micros_per_m"].as_i64() == micros(&o.output_price_per_m)
        };
        let same_platform_bid_quote = |q: &Value| {
            q["currency"] == binding.currency
                && q["provider"] == o.provider
                && q["upstream_model"] == o.upstream_model
                && norm_wire(q["wire"].as_str().unwrap_or("")) == norm_wire(&o.wire)
                && existing_uses_platform_bid(q)
                && q["source_kind"].as_str() == Some(meta.source_kind.as_str())
        };
        if !use_platform_bid && active.clone().any(|q| q["approved"] == false && !same_quote(q)) {
            pending.push(o.model.clone());
            continue;
        }
        if active.clone().any(|q| {
            if use_platform_bid {
                same_platform_bid_quote(q)
            } else {
                same_quote(q)
            }
        }) {
            app.clear_pending_quote_disable(&o.model);
            skipped += 1;
            continue;
        }
        match gateway::submit_quote_with_bid(&binding, &o, use_platform_bid, Some(&meta)).await {
            Ok(v) => {
                app.clear_pending_quote_disable(&o.model);
                results.push(v);
            }
            Err(e) => return error(format!("报价 {} 提交失败（已提交 {} 项）：{e}", o.model, results.len())),
        }
    }
    if results.is_empty() && skipped == 0 && pending.is_empty() && !blocked.is_empty() {
        return error(blocked[0].1);
    }
    let blocked_json: Vec<Value> = blocked
        .into_iter()
        .map(|(model, reason)| json!({"model": model, "reason": reason}))
        .collect();
    Json(json!({
        "quotes": results,
        "skipped": skipped,
        "pending_models": pending,
        "blocked": blocked_json,
    }))
    .into_response()
}
async fn market_pricing(State(app): State<Arc<App>>) -> Response {
    let Some(binding) = app.binding.read().await.clone() else {
        return Json(json!({"bound": false, "prices": []})).into_response();
    };
    match gateway::market_pricing(&binding).await {
        Ok(mut value) => {
            if let Some(obj) = value.as_object_mut() {
                obj.entry("bound".to_owned()).or_insert(json!(true));
                obj.entry("prices".to_owned()).or_insert(json!([]));
            }
            Json(value).into_response()
        }
        Err(err) => Json(json!({
            "bound": true,
            "offline": true,
            "error": err.to_string(),
            "prices": []
        }))
        .into_response(),
    }
}
async fn earnings(State(app): State<Arc<App>>) -> Response {
    let Some(binding) = app.binding.read().await.clone() else {
        return error("请先绑定节点");
    };
    match gateway::bound_account(&binding).await {
        Ok(mut v) => {
            if let Some(obj) = v.as_object_mut() {
                let has_currency = obj
                    .get("currency")
                    .and_then(|c| c.as_str())
                    .is_some_and(|s| !s.trim().is_empty());
                if !has_currency && !binding.currency.trim().is_empty() {
                    obj.insert("currency".into(), json!(binding.currency.trim()));
                }
                let has_withdrawable = obj
                    .get("withdrawable_nanos")
                    .is_some_and(|val| !val.is_null());
                if !has_withdrawable {
                    let pending_nanos = obj
                        .get("pending_nanos")
                        .and_then(|val| val.as_i64())
                        .unwrap_or(0)
                        .max(0);
                    let open_invoice_amount_nanos: i64 = obj
                        .get("invoices")
                        .and_then(|val| val.as_array())
                        .map(|invoices| {
                            invoices
                                .iter()
                                .filter(|inv| {
                                    inv.get("status")
                                        .and_then(|s| s.as_str())
                                        .map(|s| s.trim().to_ascii_lowercase())
                                        .is_some_and(|st| {
                                            matches!(
                                                st.as_str(),
                                                "draft" | "approved" | "pending" | "paying"
                                            )
                                        })
                                })
                                .filter_map(|inv| {
                                    inv.get("amount_nanos").and_then(|val| val.as_i64())
                                })
                                .filter(|&amt| amt > 0)
                                .fold(0_i64, |acc, amt| acc.saturating_add(amt))
                        })
                        .unwrap_or(0);
                    let fallback = pending_nanos
                        .saturating_sub(open_invoice_amount_nanos)
                        .max(0);
                    obj.insert("withdrawable_nanos".into(), json!(fallback));
                }
            }
            Json(v).into_response()
        }
        Err(e)
            if e.downcast_ref::<gateway::GatewayHttpError>()
                .is_some_and(|http_err| http_err.status == 403) =>
        {
            let currency = if binding.currency.trim().is_empty() {
                "USD"
            } else {
                binding.currency.trim()
            };
            Json(json!({
                "private_only": true,
                "currency": currency,
                "pending_nanos": 0,
                "withdrawable_nanos": 0,
                "in_payout_nanos": 0,
                "total_paid_nanos": 0,
                "has_payout_method": false,
                "invoices": [],
                "requests": [],
                "quotes": []
            }))
            .into_response()
        }
        Err(e) => error(e),
    }
}
async fn withdraw_earnings(State(app): State<Arc<App>>) -> Response {
    let Some(binding) = app.binding.read().await.clone() else {
        return error("请先绑定卖家节点后再申请提现。");
    };
    match gateway::request_withdrawal(&binding).await {
        Ok(invoice) => (StatusCode::CREATED, Json(invoice)).into_response(),
        Err(e) => {
            if let Some(http_err) = e.downcast_ref::<gateway::GatewayHttpError>() {
                let status = match http_err.status {
                    400 => StatusCode::BAD_REQUEST,
                    404 => StatusCode::NOT_FOUND,
                    409 => StatusCode::CONFLICT,
                    422 => StatusCode::UNPROCESSABLE_ENTITY,
                    s if s >= 500 => StatusCode::BAD_GATEWAY,
                    _ => StatusCode::BAD_REQUEST,
                };
                return (status, Json(json!({ "error": http_err.message }))).into_response();
            }
            error(e)
        }
    }
}
async fn proxy_test(State(app): State<Arc<App>>) -> Response {
    let started = std::time::Instant::now();
    match claude_api::check_network(&app).await {
        Ok(status) => Json(json!({
            "reachable": true,
            "http_status": status.as_u16(),
            "elapsed_ms": started.elapsed().as_millis()
        })).into_response(),
        Err(e) => error(e),
    }
}

async fn oauth_proxy_test(State(app): State<Arc<App>>) -> Response {
    let config = app.config.read().await.clone();
    match claude_api::check_oauth_network(&config).await {
        Ok((authorization_status, token_status)) => Json(json!({
            "node_reachable":true,
            "metadata_verified":true,
            "authorization_http_status":authorization_status.as_u16(),
            "token_probe_http_status":token_status.as_u16(),
            "proxy_configured":true,
            "browser_route_verified":false,
        })).into_response(),
        Err(e) => error(e),
    }
}
async fn pause(State(app): State<Arc<App>>, Json(v): Json<Value>) -> Response {
    let paused = v["paused"].as_bool().unwrap_or(true);
    if app.personal_only && !paused {
        return error("桌面个人版仅支持个人使用，不支持公开接单");
    }
    match app.set_paused(paused).await {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(e) => error(e),
    }
}
async fn set_private_bridge_pause(State(app): State<Arc<App>>, Json(v): Json<Value>) -> Response {
    let paused = v["paused"].as_bool().unwrap_or(true);
    match app.set_private_bridge_paused(paused).await {
        Ok(()) => {
            gateway::sync_private_offers_best_effort(Arc::clone(&app));
            Json(json!({"ok": true, "private_bridge_paused": paused})).into_response()
        }
        Err(e) => error(e),
    }
}
#[derive(Default, serde::Deserialize)]
struct UpdateCheckQuery {
    #[serde(default)]
    force: bool,
}

#[derive(Default, serde::Deserialize)]
struct UpdateApplyRequest {
    #[serde(default)]
    expected_version: Option<String>,
    #[serde(default)]
    expected_sha256: Option<String>,
}

async fn update_check(
    State(app): State<Arc<App>>,
    Query(query): Query<UpdateCheckQuery>,
) -> Response {
    let upstream_proxy = app.config.read().await.upstream_proxy.clone();
    let options = crate::updater::CheckOptions {
        upstream_proxy: Some(upstream_proxy),
    };
    let report = app.updater.check(query.force, options).await;
    ([("cache-control", "no-store")], Json(report)).into_response()
}

async fn update_apply(State(app): State<Arc<App>>, body: axum::body::Bytes) -> Response {
    let req: UpdateApplyRequest = if body.iter().all(|b| b.is_ascii_whitespace()) {
        UpdateApplyRequest::default()
    } else {
        match serde_json::from_slice(&body) {
            Ok(parsed) => parsed,
            Err(err) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({"error": format!("无效的更新请求体：{err}")})),
                )
                    .into_response();
            }
        }
    };
    let Some(_lock) = app.updater.try_begin_apply() else {
        return (
            StatusCode::CONFLICT,
            Json(json!({"error": "正在下载并安装更新，请稍候"})),
        )
            .into_response();
    };
    let upstream_proxy = app.config.read().await.upstream_proxy.clone();
    let options = crate::updater::ApplyOptions {
        expected_version: req.expected_version,
        expected_sha256: req.expected_sha256,
        verify_codesign: true,
        upstream_proxy: Some(upstream_proxy),
    };
    match crate::updater::apply_update(None, options).await {
        Ok(outcome) => {
            app.updater.invalidate_cache().await;
            let version_label = format!("v{}", outcome.updated_to.trim_start_matches('v'));
            let message = match outcome.restart_target {
                crate::updater::RestartTarget::MacApp(_) => {
                    format!("已更新至 {version_label}，请重启 ModelCat 应用以生效")
                }
                crate::updater::RestartTarget::Binary(_) => {
                    format!("已更新至 {version_label}，请重启 ModelCat 服务以生效")
                }
            };
            Json(json!({
                "ok": true,
                "previous_version": outcome.previous_version,
                "version": outcome.updated_to,
                "restarting": false,
                "message": message
            }))
            .into_response()
        }
        Err(err) if crate::updater::is_update_in_progress_error(&err) => (
            StatusCode::CONFLICT,
            Json(json!({"error": err.to_string()})),
        )
            .into_response(),
        Err(err) => error(err),
    }
}

async fn shutdown(State(app): State<Arc<App>>) -> Response {
    app.shutdown_requested.notify_one();
    Json(json!({"draining":true})).into_response()
}
async fn models(
    State(app): State<Arc<App>>,
    scope: Option<axum::Extension<connections::RouteScope>>,
) -> Response {
    if let Some(axum::Extension(route_scope)) = scope {
        let mut scoped_ids: std::collections::BTreeSet<String> =
            match connections::list_scoped_models(&route_scope, None) {
                Ok(list) => list.into_iter().collect(),
                Err(err) => return error(err),
            };
        if matches!(route_scope, connections::RouteScope::Auto) {
            for entry in app.ollama_models.read().await.iter() {
                let id = entry.id();
                if !id.trim().is_empty() {
                    scoped_ids.insert(id);
                }
            }
            let cfg = app.config.read().await.clone();
            if let Ok(Some(source)) = claude_api::source() {
                if !source.paused(&cfg) {
                    for model_id in source.models {
                        let clean = model_id.trim();
                        if !clean.is_empty() {
                            scoped_ids.insert(clean.to_owned());
                        }
                    }
                }
            }
        }
        let models: Vec<_> = scoped_ids
            .into_iter()
            .map(|id| json!({"id": id, "object": "model", "owned_by": "local"}))
            .collect();
        return Json(json!({"object": "list", "data": models})).into_response();
    }
    let (ids, aliases) = app.local_catalog().await;
    let mut public_ids: std::collections::BTreeSet<_> = ids.into_iter().collect();
    for (name, route) in aliases {
        public_ids.remove(&route);
        public_ids.insert(name);
    }
    let readable = connections::saved()
        .map(|entries| connections::compute_readable_aliases(&entries))
        .ok();
    let public_ids: std::collections::BTreeSet<String> = public_ids
        .into_iter()
        .map(|id| {
            if connections::is_model_id(&id) {
                readable
                    .as_ref()
                    .and_then(|map| map.alias_for_id(&id))
                    .map(str::to_owned)
                    .unwrap_or(id)
            } else {
                id
            }
        })
        .collect();
    let models: Vec<_> = public_ids.into_iter()
        .map(|id| json!({"id":id,"object":"model","owned_by":"local"}))
        .collect();
    Json(json!({"object":"list","data":models})).into_response()
}

async fn local_key(State(app): State<Arc<App>>) -> Response {
    ([ ("cache-control", "no-store") ], Json(json!({"key":app.api_token}))).into_response()
}

const PREFERRED_TERMINAL_SETTING_KEY: &str = "node.preferred_terminal";
const LAUNCHER_PROJECT_DIR_SETTING_KEY: &str = "node.launcher_project_dir";
const LAUNCHER_RECENT_DIRS_SETTING_KEY: &str = "node.launcher_recent_dirs";
const LAUNCHER_LAST_TOOL_SETTING_KEY: &str = "node.launcher_last_tool";
const LAUNCHER_LAST_MODELS_SETTING_KEY: &str = "node.launcher_last_models";
const LAUNCHER_EMBEDDED_PROXY_SETTING_KEY: &str = "node.launcher_embedded_proxy";
const LAUNCHER_MAX_MODEL_LEN: usize = 256;

async fn pool_status(State(app): State<Arc<App>>) -> Response {
    let candidates = match connections::pool_candidates() {
        Ok(list) => list,
        Err(err) => return error(err),
    };
    Json(
        app.connection_pool
            .status_snapshot(&candidates, crate::state::now()),
    )
    .into_response()
}

async fn resolve_preferred_terminal(
    app: &App,
    detected: &[crate::agy_launcher::DetectedTerminal],
) -> crate::agy_launcher::TerminalApp {
    if let Ok(Some(saved)) = app.store.get_setting(PREFERRED_TERMINAL_SETTING_KEY).await {
        if let Ok(term) = saved.parse::<crate::agy_launcher::TerminalApp>() {
            return term;
        }
    }
    crate::agy_launcher::default_preferred_terminal(detected)
}

fn launcher_base_url(headers: &HeaderMap) -> String {
    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| matches!(*s, "http" | "https"))
        .unwrap_or("http");
    let host = headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.chars().any(char::is_control))
        .unwrap_or("127.0.0.1:19701");
    format!("{proto}://{host}")
}

fn normalize_launcher_dir(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed == "/" {
        return "/".to_owned();
    }
    let stripped = trimmed.trim_end_matches('/');
    if stripped.is_empty() {
        "/".to_owned()
    } else {
        stripped.to_owned()
    }
}

async fn load_launcher_dir_prefs(app: &App) -> (String, Vec<String>) {
    let stored_last_dir = app
        .store
        .get_setting(LAUNCHER_PROJECT_DIR_SETTING_KEY)
        .await
        .ok()
        .flatten()
        .map(|s| normalize_launcher_dir(&s));
    let mut recent: Vec<String> = Vec::new();
    for raw in app
        .store
        .get_setting(LAUNCHER_RECENT_DIRS_SETTING_KEY)
        .await
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
        .unwrap_or_default()
    {
        let norm = normalize_launcher_dir(&raw);
        if !norm.is_empty() && !recent.iter().any(|existing| existing == &norm) {
            recent.push(norm);
            if recent.len() >= 6 {
                break;
            }
        }
    }
    let effective = match stored_last_dir {
        Some(dir) => dir,
        None => recent.first().cloned().unwrap_or_default(),
    };
    (effective, recent)
}

async fn save_launcher_project_dir(
    app: &App,
    dir: &str,
    record_recent: bool,
) -> anyhow::Result<(String, Vec<String>)> {
    let clean = normalize_launcher_dir(dir);
    if clean.len() > 2048 || clean.chars().any(char::is_control) {
        anyhow::bail!("项目目录路径格式无效");
    }
    app.store
        .set_setting(LAUNCHER_PROJECT_DIR_SETTING_KEY, &clean)
        .await?;
    let (_, mut recent) = load_launcher_dir_prefs(app).await;
    if record_recent && !clean.is_empty() && std::path::Path::new(&clean).is_dir() {
        recent.retain(|item| item != &clean);
        recent.insert(0, clean.clone());
        recent.truncate(6);
        let encoded = serde_json::to_string(&recent)?;
        app.store
            .set_setting(LAUNCHER_RECENT_DIRS_SETTING_KEY, &encoded)
            .await?;
    }
    Ok((clean, recent))
}

fn normalize_launcher_tool(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "agy" => Some("agy"),
        "codex" => Some("codex"),
        "claude" | "claude_code" => Some("claude"),
        _ => None,
    }
}

fn normalize_launcher_model_pref(raw: &str) -> anyhow::Result<String> {
    let clean = raw.trim();
    if clean.len() > LAUNCHER_MAX_MODEL_LEN || clean.chars().any(char::is_control) {
        anyhow::bail!("模型标识格式无效");
    }
    if clean.is_empty() {
        Ok("__auto__".to_owned())
    } else {
        Ok(clean.to_owned())
    }
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
struct LauncherPreferencesSnapshot {
    last_tool: Option<String>,
    last_models: std::collections::BTreeMap<String, String>,
    embedded_proxy: Option<bool>,
}

async fn load_launcher_preferences(app: &App) -> LauncherPreferencesSnapshot {
    let last_tool = app
        .store
        .get_setting(LAUNCHER_LAST_TOOL_SETTING_KEY)
        .await
        .ok()
        .flatten()
        .and_then(|raw| normalize_launcher_tool(&raw).map(str::to_owned));

    let mut last_models = std::collections::BTreeMap::new();
    if let Some(raw) = app
        .store
        .get_setting(LAUNCHER_LAST_MODELS_SETTING_KEY)
        .await
        .ok()
        .flatten()
    {
        if let Ok(parsed) =
            serde_json::from_str::<std::collections::BTreeMap<String, String>>(&raw)
        {
            for (k, v) in parsed {
                if let Some(tool) = normalize_launcher_tool(&k) {
                    if let Ok(model) = normalize_launcher_model_pref(&v) {
                        last_models.insert(tool.to_owned(), model);
                    }
                }
            }
        }
    }

    let embedded_proxy = app
        .store
        .get_setting(LAUNCHER_EMBEDDED_PROXY_SETTING_KEY)
        .await
        .ok()
        .flatten()
        .and_then(|raw| match raw.trim().to_ascii_lowercase().as_str() {
            "true" | "1" => Some(true),
            "false" | "0" => Some(false),
            _ => None,
        });

    LauncherPreferencesSnapshot {
        last_tool,
        last_models,
        embedded_proxy,
    }
}

async fn save_launcher_preferences(
    app: &App,
    tool: Option<&str>,
    model: Option<&str>,
    last_tool: Option<&str>,
    embedded_proxy: Option<bool>,
) -> anyhow::Result<LauncherPreferencesSnapshot> {
    let canonical_tool = match tool {
        Some(raw) => Some(
            normalize_launcher_tool(raw)
                .ok_or_else(|| anyhow::anyhow!("不支持的启动器工具：{raw}"))?,
        ),
        None => None,
    };
    let canonical_last_tool = match last_tool {
        Some(raw) => Some(
            normalize_launcher_tool(raw)
                .ok_or_else(|| anyhow::anyhow!("不支持的启动器工具：{raw}"))?,
        ),
        None => None,
    };
    if model.is_some() && canonical_tool.is_none() {
        anyhow::bail!("请选择开发工具");
    }

    let _guard = app.mutation.lock().await;
    let mut prefs = load_launcher_preferences(app).await;

    if let (Some(tool_key), Some(raw_model)) = (canonical_tool, model) {
        let clean_model = normalize_launcher_model_pref(raw_model)?;
        prefs.last_models.insert(tool_key.to_owned(), clean_model);
        let encoded = serde_json::to_string(&prefs.last_models)?;
        app.store
            .set_setting(LAUNCHER_LAST_MODELS_SETTING_KEY, &encoded)
            .await?;
    }

    if let Some(next_tool) = canonical_last_tool {
        app.store
            .set_setting(LAUNCHER_LAST_TOOL_SETTING_KEY, next_tool)
            .await?;
        prefs.last_tool = Some(next_tool.to_owned());
    }

    if let Some(enabled) = embedded_proxy {
        app.store
            .set_setting(
                LAUNCHER_EMBEDDED_PROXY_SETTING_KEY,
                if enabled { "true" } else { "false" },
            )
            .await?;
        prefs.embedded_proxy = Some(enabled);
    }

    Ok(prefs)
}

async fn launcher_terminals(State(app): State<Arc<App>>) -> Response {
    let terminals = crate::agy_launcher::detect_terminals();
    let preferred = match app.store.get_setting(PREFERRED_TERMINAL_SETTING_KEY).await {
        Ok(Some(saved)) if saved.trim().eq_ignore_ascii_case("embedded") => "embedded".to_owned(),
        Ok(Some(saved)) => match saved.parse::<crate::agy_launcher::TerminalApp>() {
            Ok(term) => term.as_str().to_owned(),
            Err(_) => "embedded".to_owned(),
        },
        _ => "embedded".to_owned(),
    };
    let (last_project_dir, recent_projects) = load_launcher_dir_prefs(&app).await;
    let prefs = load_launcher_preferences(&app).await;
    let cli_tools = crate::embedded_terminal::detect_cli_tools();
    Json(json!({
        "terminals": terminals,
        "preferred": preferred,
        "last_project_dir": last_project_dir,
        "recent_projects": recent_projects,
        "last_tool": prefs.last_tool,
        "last_models": prefs.last_models,
        "embedded_proxy": prefs.embedded_proxy,
        "cli_tools": cli_tools,
    }))
    .into_response()
}

#[derive(serde::Deserialize)]
struct LauncherPreferencesInput {
    #[serde(default)]
    tool: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    last_tool: Option<String>,
    #[serde(default)]
    embedded_proxy: Option<bool>,
}

async fn launcher_set_preferences(
    State(app): State<Arc<App>>,
    Json(input): Json<LauncherPreferencesInput>,
) -> Response {
    match save_launcher_preferences(
        &app,
        input.tool.as_deref(),
        input.model.as_deref(),
        input.last_tool.as_deref(),
        input.embedded_proxy,
    )
    .await
    {
        Ok(prefs) => Json(json!({
            "ok": true,
            "last_tool": prefs.last_tool,
            "last_models": prefs.last_models,
            "embedded_proxy": prefs.embedded_proxy,
        }))
        .into_response(),
        Err(err) => error(err),
    }
}

fn default_record_recent() -> bool {
    true
}

#[derive(serde::Deserialize)]
struct LauncherProjectDirInput {
    project_dir: String,
    #[serde(default = "default_record_recent")]
    record_recent: bool,
}

async fn launcher_set_project_dir(
    State(app): State<Arc<App>>,
    Json(input): Json<LauncherProjectDirInput>,
) -> Response {
    match save_launcher_project_dir(&app, &input.project_dir, input.record_recent).await {
        Ok((last_project_dir, recent_projects)) => Json(json!({
            "ok": true,
            "last_project_dir": last_project_dir,
            "recent_projects": recent_projects,
        }))
        .into_response(),
        Err(err) => error(err),
    }
}

#[derive(serde::Deserialize)]
struct PreferredTerminalInput {
    terminal: String,
}

async fn launcher_set_preferred(
    State(app): State<Arc<App>>,
    Json(input): Json<PreferredTerminalInput>,
) -> Response {
    let normalized = input.terminal.trim();
    let saved_value: String = if normalized.eq_ignore_ascii_case("embedded") {
        "embedded".to_owned()
    } else {
        match normalized.parse::<crate::agy_launcher::TerminalApp>() {
            Ok(term) => term.as_str().to_owned(),
            Err(err) => return error(err),
        }
    };
    match app
        .store
        .set_setting(PREFERRED_TERMINAL_SETTING_KEY, &saved_value)
        .await
    {
        Ok(()) => Json(json!({"ok": true, "preferred": saved_value})).into_response(),
        Err(err) => error(err),
    }
}

fn normalize_launcher_model(model: Option<&str>, expected_wire: &str) -> Option<String> {
    let raw = model?.trim();
    if raw.is_empty() {
        return None;
    }
    if connections::is_model_id(raw) {
        if let Some(readable) = connections::readable_alias_for_id_and_wire(raw, expected_wire) {
            return Some(readable);
        }
    }
    Some(raw.to_owned())
}

fn resolve_launcher_target(
    base_url: &str,
    model: Option<&str>,
    expected_wire: &str,
    cross_pool_auto: bool,
) -> crate::embedded_terminal::LaunchTargetOverride {
    if cross_pool_auto {
        if let Some(raw_input) = model.map(str::trim).filter(|s| !s.is_empty()) {
            // Respect explicit legacy `connection/...` and `pool/...` pins BEFORE normalization.
            if connections::is_model_id(raw_input) || raw_input.starts_with("pool/") {
                return crate::embedded_terminal::LaunchTargetOverride {
                    base_url: base_url.to_owned(),
                    model: Some(raw_input.to_owned()),
                    auto_split_scope: false,
                    force_pin_claude_helpers: connections::is_model_id(raw_input),
                };
            }
        }
        let normalized = normalize_launcher_model(model, expected_wire);
        let Some(ref raw) = normalized else {
            return crate::embedded_terminal::LaunchTargetOverride {
                base_url: crate::agy_launcher::apply_auto_route_scope_url(base_url),
                model: None,
                auto_split_scope: false,
                force_pin_claude_helpers: false,
            };
        };
        // Explicit route scopes (`my/*`, `cat/*`, `cat/<slug>/*`, `cat/<slug>/my/*`, `pin/*`)
        // MUST NEVER be downgraded to `/r/auto`, even if a caller passes `cross_pool_auto = true`.
        if let Some((scope, locked_bare)) =
            connections::resolve_launcher_scope_and_model(raw, expected_wire)
        {
            if connections::is_readable_alias_prefix(&locked_bare)
                || connections::is_model_id(&locked_bare)
                || locked_bare.starts_with("pool/")
            {
                return crate::embedded_terminal::LaunchTargetOverride {
                    base_url: base_url.to_owned(),
                    model: normalized,
                    auto_split_scope: false,
                    force_pin_claude_helpers: true,
                };
            }
            if !matches!(scope, connections::RouteScope::Auto) {
                let clean_base = base_url.trim_end_matches('/');
                return crate::embedded_terminal::LaunchTargetOverride {
                    base_url: format!("{clean_base}{}", scope.path_prefix()),
                    model: Some(locked_bare),
                    auto_split_scope: false,
                    force_pin_claude_helpers: true,
                };
            }
            return crate::embedded_terminal::LaunchTargetOverride {
                base_url: crate::agy_launcher::apply_auto_route_scope_url(base_url),
                model: Some(locked_bare),
                auto_split_scope: false,
                force_pin_claude_helpers: false,
            };
        }
        if connections::is_model_id(raw)
            || raw.starts_with("pool/")
            || (connections::is_readable_alias_prefix(raw)
                && connections::is_literal_non_cat_model(raw))
        {
            return crate::embedded_terminal::LaunchTargetOverride {
                base_url: base_url.to_owned(),
                model: normalized,
                auto_split_scope: false,
                force_pin_claude_helpers: false,
            };
        }
        // If an explicit `my/...`, `cat/...`, or `pin/...` alias did not resolve to any currently
        // saved connection (for example, a source was deleted before restart), fail closed on its
        // locked scope instead of rewriting to `/r/auto` and hijacking or billing another pool.
        if connections::is_readable_alias_prefix(raw) {
            return crate::embedded_terminal::LaunchTargetOverride {
                base_url: base_url.to_owned(),
                model: normalized,
                auto_split_scope: true,
                force_pin_claude_helpers: false,
            };
        }
        let (auto_base, auto_model) =
            crate::agy_launcher::apply_cross_pool_auto_scope(base_url, Some(raw));
        return crate::embedded_terminal::LaunchTargetOverride {
            base_url: auto_base,
            model: auto_model,
            auto_split_scope: false,
            force_pin_claude_helpers: true,
        };
    }
    let normalized = normalize_launcher_model(model, expected_wire);
    let Some(ref raw) = normalized else {
        return crate::embedded_terminal::LaunchTargetOverride {
            base_url: base_url.to_owned(),
            model: None,
            auto_split_scope: true,
            force_pin_claude_helpers: false,
        };
    };
    if let Some((scope, bare)) =
        connections::resolve_launcher_scope_and_model(raw, expected_wire)
    {
        if connections::is_readable_alias_prefix(&bare)
            || connections::is_model_id(&bare)
            || bare.starts_with("pool/")
        {
            return crate::embedded_terminal::LaunchTargetOverride {
                base_url: base_url.to_owned(),
                model: normalized,
                auto_split_scope: false,
                force_pin_claude_helpers: true,
            };
        }
        let clean_base = base_url.trim_end_matches('/');
        return crate::embedded_terminal::LaunchTargetOverride {
            base_url: format!("{clean_base}{}", scope.path_prefix()),
            model: Some(bare),
            auto_split_scope: false,
            force_pin_claude_helpers: true,
        };
    }
    if connections::is_readable_alias_prefix(raw) && connections::is_literal_non_cat_model(raw) {
        return crate::embedded_terminal::LaunchTargetOverride {
            base_url: base_url.to_owned(),
            model: normalized,
            auto_split_scope: false,
            force_pin_claude_helpers: false,
        };
    }
    crate::embedded_terminal::LaunchTargetOverride {
        base_url: base_url.to_owned(),
        model: normalized,
        auto_split_scope: true,
        force_pin_claude_helpers: false,
    }
}

async fn launcher_agy_preview(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<crate::agy_launcher::AgyLaunchRequest>,
) -> Response {
    let base_url = launcher_base_url(&headers);
    let target = resolve_launcher_target(
        &base_url,
        req.model.as_deref(),
        "gemini",
        req.cross_pool_auto.unwrap_or(false),
    );
    match crate::agy_launcher::build_launch_plan_with_options(
        std::path::Path::new(&req.project_dir),
        &target.base_url,
        &app.api_token,
        target.model.as_deref(),
        &req.extra_args,
        target.auto_split_scope,
        req.skip_permissions,
    ) {
        Ok(plan) => ([("cache-control", "no-store")], Json(plan)).into_response(),
        Err(err) => error(err),
    }
}

async fn launcher_agy_launch(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<crate::agy_launcher::AgyLaunchRequest>,
) -> Response {
    let base_url = launcher_base_url(&headers);
    let model = normalize_launcher_model(req.model.as_deref(), "gemini");
    let target = resolve_launcher_target(
        &base_url,
        req.model.as_deref(),
        "gemini",
        req.cross_pool_auto.unwrap_or(false),
    );
    let plan = match crate::agy_launcher::build_launch_plan_with_options(
        std::path::Path::new(&req.project_dir),
        &target.base_url,
        &app.api_token,
        target.model.as_deref(),
        &req.extra_args,
        target.auto_split_scope,
        req.skip_permissions,
    ) {
        Ok(plan) => plan,
        Err(err) => return error(err),
    };
    let terminal = match req.terminal {
        Some(term) => term,
        None => {
            let detected = crate::agy_launcher::detect_terminals();
            resolve_preferred_terminal(&app, &detected).await
        }
    };
    let launchers_dir = app.data_dir_path().join("launchers");
    match crate::agy_launcher::launch_in_terminal(terminal, &plan, &launchers_dir) {
        Ok(()) => {
            let _ = save_launcher_preferences(
                &app,
                Some("agy"),
                Some(model.as_deref().unwrap_or("")),
                Some("agy"),
                None,
            )
            .await;
            Json(json!({"ok": true, "terminal": terminal})).into_response()
        }
        Err(err) => error(err),
    }
}

async fn launcher_codex_preview(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<crate::agy_launcher::AgyLaunchRequest>,
) -> Response {
    let base_url = launcher_base_url(&headers);
    let target = resolve_launcher_target(
        &base_url,
        req.model.as_deref(),
        "responses",
        req.cross_pool_auto.unwrap_or(false),
    );
    match crate::agy_launcher::build_codex_launch_plan_with_options(
        std::path::Path::new(&req.project_dir),
        &target.base_url,
        &app.api_token,
        target.model.as_deref(),
        &req.extra_args,
        target.auto_split_scope,
        req.skip_permissions,
    ) {
        Ok(plan) => ([("cache-control", "no-store")], Json(plan)).into_response(),
        Err(err) => error(err),
    }
}

async fn launcher_codex_launch(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<crate::agy_launcher::AgyLaunchRequest>,
) -> Response {
    let base_url = launcher_base_url(&headers);
    let model = normalize_launcher_model(req.model.as_deref(), "responses");
    let target = resolve_launcher_target(
        &base_url,
        req.model.as_deref(),
        "responses",
        req.cross_pool_auto.unwrap_or(false),
    );
    let plan = match crate::agy_launcher::build_codex_launch_plan_with_options(
        std::path::Path::new(&req.project_dir),
        &target.base_url,
        &app.api_token,
        target.model.as_deref(),
        &req.extra_args,
        target.auto_split_scope,
        req.skip_permissions,
    ) {
        Ok(plan) => plan,
        Err(err) => return error(err),
    };
    let terminal = match req.terminal {
        Some(term) => term,
        None => {
            let detected = crate::agy_launcher::detect_terminals();
            resolve_preferred_terminal(&app, &detected).await
        }
    };
    let launchers_dir = app.data_dir_path().join("launchers");
    match crate::agy_launcher::launch_in_terminal(terminal, &plan, &launchers_dir) {
        Ok(()) => {
            let _ = save_launcher_preferences(
                &app,
                Some("codex"),
                Some(model.as_deref().unwrap_or("")),
                Some("codex"),
                None,
            )
            .await;
            Json(json!({"ok": true, "terminal": terminal})).into_response()
        }
        Err(err) => error(err),
    }
}

async fn launcher_claude_preview(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<crate::agy_launcher::AgyLaunchRequest>,
) -> Response {
    let base_url = launcher_base_url(&headers);
    let target = resolve_launcher_target(
        &base_url,
        req.model.as_deref(),
        "messages",
        req.cross_pool_auto.unwrap_or(false),
    );
    match crate::agy_launcher::build_claude_launch_plan_with_options(
        std::path::Path::new(&req.project_dir),
        &target.base_url,
        &app.api_token,
        target.model.as_deref(),
        &req.extra_args,
        target.auto_split_scope,
        target.force_pin_claude_helpers,
        req.skip_permissions,
    ) {
        Ok(plan) => ([("cache-control", "no-store")], Json(plan)).into_response(),
        Err(err) => error(err),
    }
}

async fn launcher_claude_launch(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(req): Json<crate::agy_launcher::AgyLaunchRequest>,
) -> Response {
    let base_url = launcher_base_url(&headers);
    let model = normalize_launcher_model(req.model.as_deref(), "messages");
    let target = resolve_launcher_target(
        &base_url,
        req.model.as_deref(),
        "messages",
        req.cross_pool_auto.unwrap_or(false),
    );
    let plan = match crate::agy_launcher::build_claude_launch_plan_with_options(
        std::path::Path::new(&req.project_dir),
        &target.base_url,
        &app.api_token,
        target.model.as_deref(),
        &req.extra_args,
        target.auto_split_scope,
        target.force_pin_claude_helpers,
        req.skip_permissions,
    ) {
        Ok(plan) => plan,
        Err(err) => return error(err),
    };
    let terminal = match req.terminal {
        Some(term) => term,
        None => {
            let detected = crate::agy_launcher::detect_terminals();
            resolve_preferred_terminal(&app, &detected).await
        }
    };
    let launchers_dir = app.data_dir_path().join("launchers");
    match crate::agy_launcher::launch_in_terminal(terminal, &plan, &launchers_dir) {
        Ok(()) => {
            let _ = save_launcher_preferences(
                &app,
                Some("claude"),
                Some(model.as_deref().unwrap_or("")),
                Some("claude"),
                None,
            )
            .await;
            Json(json!({"ok": true, "terminal": terminal})).into_response()
        }
        Err(err) => error(err),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TerminalProxyFailureReason {
    Unconfigured,
    SeatSuspended,
    QuotaExhausted,
    SeatExpired,
    NodeOffline,
    ProxyError,
}

impl TerminalProxyFailureReason {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Unconfigured => "unconfigured",
            Self::SeatSuspended => "seat_suspended",
            Self::QuotaExhausted => "quota_exhausted",
            Self::SeatExpired => "seat_expired",
            Self::NodeOffline => "node_offline",
            Self::ProxyError => "proxy_error",
        }
    }
}

fn classify_egress_seat_forbidden(code: Option<&str>, message: &str) -> TerminalProxyFailureReason {
    let code_lc = code.unwrap_or("").trim().to_ascii_lowercase();
    let msg_lc = message.to_ascii_lowercase();
    if code_lc.contains("quota")
        || msg_lc.contains("quota")
        || message.contains("流量已用尽")
        || message.contains("加油包")
    {
        return TerminalProxyFailureReason::QuotaExhausted;
    }
    if code_lc.contains("expir")
        || code_lc.contains("grace")
        || msg_lc.contains("expired")
        || message.contains("已到期")
        || message.contains("已过期")
    {
        return TerminalProxyFailureReason::SeatExpired;
    }
    TerminalProxyFailureReason::SeatSuspended
}

fn classify_egress_proxy_error(err: &crate::cat_relay::EnsureProxyError) -> TerminalProxyFailureReason {
    use crate::cat_relay::EnsureProxyError;
    match err {
        EnsureProxyError::SeatForbidden { code, message } => {
            classify_egress_seat_forbidden(code.as_deref(), message)
        }
        EnsureProxyError::NodeUnavailable { .. } => TerminalProxyFailureReason::NodeOffline,
        EnsureProxyError::AuthFailed { .. } | EnsureProxyError::Other(_) => {
            TerminalProxyFailureReason::ProxyError
        }
    }
}

fn terminal_proxy_unavailable_response(
    reason: TerminalProxyFailureReason,
    message: String,
) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({
            "error": message,
            "code": "proxy_unavailable",
            "egress_reason": reason.as_str(),
        })),
    )
        .into_response()
}

fn terminal_error_response(err: crate::embedded_terminal::TerminalError) -> Response {
    use crate::embedded_terminal::TerminalError;
    if let TerminalError::ProxyUnavailable(msg) = err {
        return terminal_proxy_unavailable_response(TerminalProxyFailureReason::ProxyError, msg);
    }
    let status = match &err {
        TerminalError::TooManySessions(_) => StatusCode::TOO_MANY_REQUESTS,
        TerminalError::NotFound(_) => StatusCode::NOT_FOUND,
        TerminalError::InvalidInput(_)
        | TerminalError::ProxyUnavailable(_)
        | TerminalError::SpawnFailed(_)
        | TerminalError::Io(_) => StatusCode::BAD_REQUEST,
    };
    (status, Json(json!({ "error": err.to_string() }))).into_response()
}

type MaybeConnectInfo =
    Option<axum::Extension<axum::extract::ConnectInfo<std::net::SocketAddr>>>;

fn require_local_terminal_boundary(
    app: &App,
    headers: &HeaderMap,
    connect_info: MaybeConnectInfo,
) -> Option<Response> {
    let remote_non_loopback = connect_info.is_some_and(|ext| !ext.0 .0.ip().is_loopback());
    if app.vm_workspace
        || remote_non_loopback
        || !crate::embedded_terminal::is_loopback_request_headers(headers)
    {
        return Some(
            (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": "内置终端仅允许通过本机回环地址访问" })),
            )
                .into_response(),
        );
    }
    None
}

async fn resolve_active_terminal_proxy(app: &App) -> Option<crate::cat_relay::ActiveLocalProxy> {
    let cfg = app.config.read().await.clone();
    let (default_gateway, _, _) = app.resolve_global_cat_relay(&cfg).await;
    let (token, _) = app
        .resolve_cat_relay_auth(&default_gateway, None, None)
        .await
        .ok()?;
    app.cat_relays
        .active_local_proxy_for(Some(&default_gateway), Some(&token))
}

fn terminal_gateway_base_url(app: &App, headers: &HeaderMap) -> String {
    if let Some(port) = app.local_listen_port() {
        return format!("http://127.0.0.1:{port}");
    }
    launcher_base_url(headers)
}

struct WarmupInflightGuard<'a>(&'a std::sync::atomic::AtomicBool);
impl Drop for WarmupInflightGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, std::sync::atomic::Ordering::Release);
    }
}

/// Non-blocking warm-up of the default local anti-ban egress proxy (`sing-box` or WSS relay).
///
/// - Deduplicates concurrent warm-ups via `app.egress_warmup_lock`.
/// - Atomically snapshots `(relay_gen, gateway, auth)` under `app.mutation` so credential/gateway
///   edits or shutdowns can never send a new key to an old gateway or resurrect a cleared relay.
/// - Skips silently (`Ok(None)`) when CAT credentials are not configured or when shutting down.
/// - Reuses an already-running local proxy without restarting it.
pub async fn warm_up_default_egress_proxy(
    app: &App,
    reason: &str,
) -> Result<Option<String>, String> {
    use std::sync::atomic::Ordering;

    if app.stopping.load(Ordering::Acquire) {
        return Ok(None);
    }
    let _warmup_guard = app.egress_warmup_lock.lock().await;
    if app.stopping.load(Ordering::Acquire) {
        return Ok(None);
    }

    // Snapshot gateway + auth + relay generation under mutation lock so concurrent saves/clears
    // cannot interleave a new key with an old gateway or old generation.
    let (start_gen, default_gateway, token, node_id) = {
        let _mut_guard = app.mutation.lock().await;
        if app.stopping.load(Ordering::Acquire) {
            return Ok(None);
        }
        if let Some(active) = resolve_active_terminal_proxy(app).await {
            return Ok(Some(active.proxy_url));
        }
        let gen = app.cat_relays.current_generation();
        let cfg = app.config.read().await.clone();
        let (gw, _, _) = app.resolve_global_cat_relay(&cfg).await;
        let Ok((tok, nid)) = app.resolve_cat_relay_auth(&gw, None, None).await else {
            tracing::debug!(
                reason,
                "skipping local egress proxy auto-start: CAT credentials not configured"
            );
            return Ok(None);
        };
        (gen, gw, tok, nid)
    };

    app.egress_warmup_inflight.store(true, Ordering::Release);
    let _inflight = WarmupInflightGuard(&app.egress_warmup_inflight);

    match app
        .cat_relays
        .ensure_proxy_with_node_detailed(&default_gateway, &token, None, None, node_id.as_deref())
        .await
    {
        Ok(proxy_url) => {
            if app.stopping.load(Ordering::Acquire) {
                app.shutdown_cat_relays();
                return Ok(None);
            }
            if app.cat_relays.current_generation() != start_gen {
                app.cat_relays
                    .invalidate_region(&default_gateway, &token, None);
                tracing::debug!(
                    reason,
                    "discarded stale egress proxy warm-up after credential/config change"
                );
                return Ok(None);
            }
            app.clear_egress_policy_block(start_gen);
            tracing::info!(
                reason,
                proxy_url = %proxy_url,
                "local anti-ban egress proxy auto-started"
            );
            Ok(Some(proxy_url))
        }
        Err(err) => {
            let failure_reason = classify_egress_proxy_error(&err);
            let is_policy_block = matches!(
                err,
                crate::cat_relay::EnsureProxyError::SeatForbidden { .. }
                    | crate::cat_relay::EnsureProxyError::NodeUnavailable { .. }
            );
            let user_msg = crate::cat_relay::sanitize_egress_user_error(&err.into_user_message());
            if is_policy_block {
                app.set_egress_policy_block(start_gen, failure_reason.as_str(), &user_msg);
            }
            tracing::debug!(
                reason,
                egress_reason = failure_reason.as_str(),
                error = %user_msg,
                "background local egress proxy warm-up did not start"
            );
            Err(user_msg)
        }
    }
}

/// Spawn a non-blocking background task to auto-start the local anti-ban proxy when configured.
pub fn spawn_egress_proxy_warmup(
    app: Arc<App>,
    reason: &'static str,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let _ = warm_up_default_egress_proxy(&app, reason).await;
    })
}

async fn ensure_active_terminal_proxy(
    app: &App,
) -> Result<crate::cat_relay::ActiveLocalProxy, (TerminalProxyFailureReason, String)> {
    if let Some(active) = resolve_active_terminal_proxy(app).await {
        return Ok(active);
    }
    let _warmup_guard = app.egress_warmup_lock.lock().await;
    if let Some(active) = resolve_active_terminal_proxy(app).await {
        return Ok(active);
    }
    let (start_gen, default_gateway, token, node_id) = {
        let _mut_guard = app.mutation.lock().await;
        let gen = app.cat_relays.current_generation();
        let cfg = app.config.read().await.clone();
        let (gw, _, _) = app.resolve_global_cat_relay(&cfg).await;
        let (tok, nid) = app
            .resolve_cat_relay_auth(&gw, None, None)
            .await
            .map_err(|_| {
                (
                    TerminalProxyFailureReason::Unconfigured,
                    "当前未配置可用的固定出口 IP，请先在左侧「固定出口」配置后重试。"
                        .to_owned(),
                )
            })?;
        (gen, gw, tok, nid)
    };
    let proxy_url = app
        .cat_relays
        .ensure_proxy_with_node_detailed(
            &default_gateway,
            &token,
            None,
            None,
            node_id.as_deref(),
        )
        .await
        .map_err(|err| {
            let reason = classify_egress_proxy_error(&err);
            let is_policy_block = matches!(
                err,
                crate::cat_relay::EnsureProxyError::SeatForbidden { .. }
                    | crate::cat_relay::EnsureProxyError::NodeUnavailable { .. }
            );
            let msg = crate::cat_relay::sanitize_egress_user_error(&err.into_user_message());
            if is_policy_block {
                app.set_egress_policy_block(start_gen, reason.as_str(), &msg);
            }
            (reason, msg)
        })?;

    app.clear_egress_policy_block(start_gen);
    if let Some(active) = resolve_active_terminal_proxy(app).await {
        return Ok(active);
    }
    Ok(crate::cat_relay::ActiveLocalProxy {
        proxy_url,
        region: None,
        tier: None,
    })
}

async fn terminal_proxy_status(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let active = resolve_active_terminal_proxy(&app).await;
    let mut status = crate::embedded_terminal::build_proxy_status(active);
    if !status.available {
        let cfg = app.config.read().await.clone();
        let (default_gateway, _, _) = app.resolve_global_cat_relay(&cfg).await;
        if app.resolve_cat_relay_auth(&default_gateway, None, None).await.is_ok() {
            if let Some((reason, msg)) = app.current_egress_policy_block() {
                status.available = false;
                status.starting = false;
                status.egress_reason = Some(reason);
                status.note = msg;
            } else {
                status.available = true;
                status.starting = app
                    .egress_warmup_inflight
                    .load(std::sync::atomic::Ordering::Acquire);
                status.note = if status.starting {
                    "已配置固定出口，正在启动本地出口代理…".to_owned()
                } else {
                    "已配置固定出口，点击「检测」或启动终端时将自动拉起本地代理。".to_owned()
                };
            }
        } else {
            status.egress_reason = Some(TerminalProxyFailureReason::Unconfigured.as_str().to_owned());
        }
    }
    Json(status).into_response()
}

async fn terminal_sessions_list(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let sessions = app.embedded_terminals.list_sessions();
    Json(json!({ "sessions": sessions })).into_response()
}

#[derive(serde::Deserialize)]
struct CreateTerminalInput {
    tool: crate::embedded_terminal::TerminalToolKind,
    #[serde(default, alias = "project_dir")]
    cwd: Option<String>,
    #[serde(default)]
    title: Option<String>,
    #[serde(default, alias = "model")]
    model_id: Option<String>,
    #[serde(default)]
    extra_args: Vec<String>,
    #[serde(default)]
    proxy_enabled: bool,
    #[serde(default)]
    cols: Option<u16>,
    #[serde(default)]
    rows: Option<u16>,
    #[serde(default)]
    cross_pool_auto: Option<bool>,
    #[serde(default)]
    pinned_canonical_id: Option<String>,
    #[serde(default)]
    skip_permissions: Option<bool>,
}

async fn terminal_sessions_create(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Json(input): Json<CreateTerminalInput>,
) -> Response {
    use crate::embedded_terminal::{
        CreateTerminalSpec, TerminalError, TerminalToolKind, DEFAULT_COLS, DEFAULT_ROWS,
    };

    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }

    let cwd_path = match input.cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => std::path::PathBuf::from(raw),
        None if input.tool == TerminalToolKind::Shell => crate::state::home_dir()
            .or_else(|| std::env::current_dir().ok())
            .unwrap_or_else(|| std::path::PathBuf::from("/")),
        None => {
            return terminal_error_response(TerminalError::InvalidInput(
                "请先选择项目目录".into(),
            ));
        }
    };

    let (proxy_url, proxy_tier, proxy_region) = if input.proxy_enabled {
        match ensure_active_terminal_proxy(&app).await {
            Ok(active) => (Some(active.proxy_url), active.tier, active.region),
            Err((reason, msg)) => {
                return terminal_proxy_unavailable_response(reason, msg);
            }
        }
    } else {
        (None, None, None)
    };
    if input.tool != TerminalToolKind::Shell {
        if let Some(raw_cwd) = cwd_path.to_str() {
            let _ = save_launcher_project_dir(&app, raw_cwd, true).await;
        }
        let tool_key = match input.tool {
            TerminalToolKind::Agy => Some("agy"),
            TerminalToolKind::Codex => Some("codex"),
            TerminalToolKind::Claude => Some("claude"),
            TerminalToolKind::Shell => None,
        };
        if let Some(tk) = tool_key {
            let _ = save_launcher_preferences(
                &app,
                Some(tk),
                Some(input.model_id.as_deref().unwrap_or("")),
                Some(tk),
                Some(input.proxy_enabled),
            )
            .await;
        }
    }

    let base_url = terminal_gateway_base_url(&app, &headers);
    let expected_wire = match input.tool {
        TerminalToolKind::Codex => Some("responses"),
        TerminalToolKind::Claude => Some("messages"),
        TerminalToolKind::Agy => Some("gemini"),
        TerminalToolKind::Shell => None,
    };
    let requested_pinned_canonical = input
        .pinned_canonical_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    if let Some(ref cid) = requested_pinned_canonical {
        if !connections::canonical_cat_route_exists(cid) {
            return terminal_error_response(TerminalError::InvalidInput(
                "原付费 CAT 来源或模型已移除，无法沿原计费账号重启；请从启动器重新选择模型".into(),
            ));
        }
    }
    let cross_pool_auto = input.cross_pool_auto.unwrap_or(false);
    let resolve_model_ref = requested_pinned_canonical
        .as_deref()
        .or(input.model_id.as_deref());
    let launch_override = expected_wire.map(|wire| {
        resolve_launcher_target(
            &base_url,
            resolve_model_ref,
            wire,
            cross_pool_auto,
        )
    });
    let effective_cross_pool_auto = expected_wire.is_some()
        && cross_pool_auto
        && launch_override
            .as_ref()
            .is_some_and(|o| o.base_url.ends_with("/r/auto"));
    let pinned_canonical_id = requested_pinned_canonical.or_else(|| {
        if effective_cross_pool_auto {
            return None;
        }
        let wire = expected_wire?;
        let raw = input.model_id.as_deref()?.trim();
        let (scope, _) = connections::resolve_launcher_scope_and_model(raw, wire)?;
        if !matches!(
            scope,
            connections::RouteScope::Cat | connections::RouteScope::CatSlug(_)
        ) {
            return None;
        }
        if connections::is_model_id(raw) {
            Some(raw.to_owned())
        } else {
            connections::resolve_readable_alias(raw, Some(wire))
        }
    });
    let spec = CreateTerminalSpec {
        tool_kind: input.tool,
        cwd: cwd_path,
        title: input.title,
        model_id: input.model_id,
        cross_pool_auto: effective_cross_pool_auto,
        pinned_canonical_id,
        launch_override,
        skip_permissions: input.skip_permissions.unwrap_or(false),
        extra_args: input.extra_args,
        cols: input.cols.unwrap_or(DEFAULT_COLS),
        rows: input.rows.unwrap_or(DEFAULT_ROWS),
        proxy_enabled: input.proxy_enabled,
        proxy_url,
        proxy_tier,
        proxy_region,
        base_url,
        api_key: app.api_token.clone(),
    };

    let manager = Arc::clone(&app.embedded_terminals);
    match tokio::task::spawn_blocking(move || manager.create_session(spec)).await {
        Ok(Ok(summary)) => (StatusCode::CREATED, Json(summary)).into_response(),
        Ok(Err(err)) => terminal_error_response(err),
        Err(join_err) => terminal_error_response(TerminalError::SpawnFailed(format!(
            "无法创建终端会话：{join_err}"
        ))),
    }
}

async fn terminal_sessions_delete(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Path(id): Path<String>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let manager = Arc::clone(&app.embedded_terminals);
    match tokio::task::spawn_blocking(move || manager.delete_session(&id)).await {
        Ok(Ok(())) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(err)) => terminal_error_response(err),
        Err(join_err) => terminal_error_response(crate::embedded_terminal::TerminalError::Io(
            format!("无法关闭终端会话：{join_err}"),
        )),
    }
}

#[derive(serde::Deserialize)]
struct ResizeTerminalInput {
    cols: u16,
    rows: u16,
}

async fn terminal_sessions_resize(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Path(id): Path<String>,
    Json(input): Json<ResizeTerminalInput>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    match app.embedded_terminals.resize_session(&id, input.cols, input.rows) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(err) => terminal_error_response(err),
    }
}

async fn terminal_sessions_ticket(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Path(id): Path<String>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    match app.embedded_terminals.issue_ws_ticket(&id) {
        Ok(ticket) => (
            [("cache-control", "no-store")],
            Json(json!({ "ticket": ticket })),
        )
            .into_response(),
        Err(err) => terminal_error_response(err),
    }
}

async fn terminal_sessions_scrollback(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Path(id): Path<String>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let Some(session) = app.embedded_terminals.get_session(&id) else {
        return terminal_error_response(crate::embedded_terminal::TerminalError::NotFound(
            "未找到指定的终端会话".into(),
        ));
    };
    let raw = session.snapshot_scrollback();
    let text = String::from_utf8_lossy(&raw).into_owned();
    (
        [("cache-control", "no-store")],
        Json(json!({
            "id": session.id,
            "session": session.summary(),
            "bytes": raw.len(),
            "text": text,
        })),
    )
        .into_response()
}

const TERMINAL_DIRECT_INPUT_MAX_BYTES: usize = 64 * 1024;

#[derive(serde::Deserialize)]
struct DirectTerminalInputRequest {
    #[serde(default)]
    data: String,
    #[serde(default)]
    press_enter: bool,
}

async fn terminal_sessions_input(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Path(id): Path<String>,
    Json(input): Json<DirectTerminalInputRequest>,
) -> Response {
    use crate::embedded_terminal::TerminalError;

    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    if input.data.len() > TERMINAL_DIRECT_INPUT_MAX_BYTES {
        return terminal_error_response(TerminalError::InvalidInput(format!(
            "单次发送输入长度不能超过 {} 字节",
            TERMINAL_DIRECT_INPUT_MAX_BYTES
        )));
    }
    let Some(session) = app.embedded_terminals.get_session(&id) else {
        return terminal_error_response(TerminalError::NotFound(
            "未找到指定的终端会话".into(),
        ));
    };
    let mut payload = input.data;
    if input.press_enter {
        payload.push('\r');
    }
    let session_for_write = Arc::clone(&session);
    match tokio::task::spawn_blocking(move || session_for_write.write_input(payload.as_bytes())).await
    {
        Ok(Ok(())) => (
            [("cache-control", "no-store")],
            Json(json!({
                "ok": true,
                "session": session.summary(),
            })),
        )
            .into_response(),
        Ok(Err(err)) => terminal_error_response(err),
        Err(join_err) => terminal_error_response(TerminalError::Io(format!(
            "写入终端输入失败：{join_err}"
        ))),
    }
}

async fn terminal_sessions_ack(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Path(id): Path<String>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let Some(session) = app.embedded_terminals.get_session(&id) else {
        return terminal_error_response(crate::embedded_terminal::TerminalError::NotFound(
            "未找到指定的终端会话".into(),
        ));
    };
    session.acknowledge();
    (
        [("cache-control", "no-store")],
        Json(json!({
            "ok": true,
            "session": session.summary(),
        })),
    )
        .into_response()
}

const TERMINAL_FILES_DEFAULT_LIMIT: usize = 250;
const TERMINAL_FILES_MAX_LIMIT: usize = 500;
const TERMINAL_FILES_STAT_MAX_PATHS: usize = 32;
const TERMINAL_FILES_STAT_MAX_PATH_LEN: usize = 4096;
const TERMINAL_IMAGE_MAX_BYTES: u64 = 20 * 1024 * 1024;
const TERMINAL_TEXT_MAX_BYTES: usize = 512 * 1024;
const TERMINAL_CLIPBOARD_IMAGE_MAX_BYTES: usize = 15 * 1024 * 1024;

#[derive(serde::Deserialize, Default)]
struct TerminalFilesQuery {
    #[serde(default)]
    dir: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
    #[serde(default)]
    show_hidden: Option<bool>,
}

#[derive(serde::Deserialize)]
struct TerminalFilesStatInput {
    #[serde(default)]
    paths: Vec<String>,
    #[serde(default)]
    cwd: Option<String>,
}

#[derive(serde::Serialize)]
struct TerminalFileStatItem {
    input: String,
    path: String,
    name: String,
    size: u64,
    is_image: bool,
}

#[derive(serde::Deserialize)]
struct TerminalFileContentQuery {
    path: String,
    #[serde(default)]
    cwd: Option<String>,
}

#[derive(serde::Deserialize)]
struct TerminalClipboardImageInput {
    data_base64: String,
    #[serde(default)]
    #[allow(dead_code)]
    mime: Option<String>,
    #[serde(default)]
    #[allow(dead_code)]
    filename: Option<String>,
}

#[derive(serde::Serialize)]
struct TerminalFileEntry {
    name: String,
    path: String,
    kind: &'static str,
    ext: String,
    size: u64,
    modified_ms: u64,
}

fn preview_home_dir() -> Option<std::path::PathBuf> {
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .map(std::path::PathBuf::from)
}

fn expand_tilde_path(raw: &str, home: Option<&std::path::Path>) -> std::path::PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        if let Some(h) = home {
            return h.to_path_buf();
        }
    } else if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Some(h) = home {
            return h.join(rest);
        }
    }
    std::path::PathBuf::from(trimmed)
}

fn canonicalize_or_parent_join(path: &std::path::Path) -> std::path::PathBuf {
    if let Ok(canon) = std::fs::canonicalize(path) {
        return canon;
    }
    let mut missing_tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = path.to_path_buf();
    while let Some(name) = cur.file_name() {
        missing_tail.push(name.to_os_string());
        if !cur.pop() {
            break;
        }
        if let Ok(mut base) = std::fs::canonicalize(&cur) {
            for part in missing_tail.iter().rev() {
                base.push(part);
            }
            return base;
        }
    }
    path.to_path_buf()
}

fn is_forbidden_preview_path(canonical: &std::path::Path, data_dir: &std::path::Path) -> bool {
    // Dotfiles matching `.env` or `.env.*` are strictly blocked except explicit template examples.
    if let Some(fname) = canonical.file_name().and_then(|n| n.to_str()) {
        let lower = fname.to_ascii_lowercase();
        if (lower == ".env" || lower.starts_with(".env."))
            && !matches!(
                lower.as_str(),
                ".env.example" | ".env.sample" | ".env.template"
            )
        {
            return true;
        }
    }

    // Explicit carve-out for ModelCat's own `clipboard-images/` directory so pasted screenshots
    // remain previewable while all other ModelCat secret/data files stay strictly blocked.
    let clipboard_raw = data_dir.join("clipboard-images");
    let clipboard_canon = canonicalize_or_parent_join(&clipboard_raw);
    let in_clipboard_images =
        canonical.starts_with(&clipboard_raw) || canonical.starts_with(&clipboard_canon);

    if !in_clipboard_images {
        let mut modelcat_roots: Vec<std::path::PathBuf> = vec![
            data_dir.to_path_buf(),
            canonicalize_or_parent_join(data_dir),
        ];
        if let Some(home) = preview_home_dir() {
            for rel in [
                "Library/Application Support/ai.opendot.modelcat.experiment",
                "Library/Application Support/ModelCat",
                "Library/Application Support/com.modelcat.desktop",
                ".config/ai.opendot.modelcat.experiment",
                ".local/share/modelcat",
                ".channel-node",
                ".modelcat",
            ] {
                let raw = home.join(rel);
                let resolved = canonicalize_or_parent_join(&raw);
                modelcat_roots.push(raw);
                modelcat_roots.push(resolved);
            }
        }
        if modelcat_roots.iter().any(|root| canonical.starts_with(root)) {
            return true;
        }
    }

    let mut roots: Vec<std::path::PathBuf> = vec![
        std::path::PathBuf::from("/etc/shadow"),
        std::path::PathBuf::from("/etc/sudoers"),
        std::path::PathBuf::from("/private/etc/shadow"),
        std::path::PathBuf::from("/private/etc/sudoers"),
    ];
    if let Some(home) = preview_home_dir() {
        for rel in [
            ".ssh",
            ".gnupg",
            ".aws",
            "Library/Keychains",
            ".netrc",
            ".git-credentials",
            ".kube",
            ".docker/config.json",
            ".config/gh",
            ".config/gcloud",
            ".azure",
            ".npmrc",
            ".pypirc",
            ".cargo/credentials",
            ".cargo/credentials.toml",
            ".codex/auth.json",
            ".claude/.credentials.json",
            ".claude.json",
            "Library/Cookies",
            "Library/Safari",
            "Library/Application Support/Google/Chrome",
        ] {
            let raw = home.join(rel);
            let resolved = canonicalize_or_parent_join(&raw);
            roots.push(raw);
            roots.push(resolved);
        }
    }
    roots.iter().any(|root| canonical.starts_with(root))
}

fn open_regular_preview_file_nofollow(
    path: &std::path::Path,
) -> Result<(std::fs::File, std::fs::Metadata), (StatusCode, String)> {
    let mut open_opts = std::fs::OpenOptions::new();
    open_opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open_opts.custom_flags(libc::O_NOFOLLOW);
    }
    let file = open_opts.open(path).map_err(|err| {
        #[cfg(unix)]
        if err.raw_os_error() == Some(libc::ELOOP) {
            return (
                StatusCode::FORBIDDEN,
                "安全策略禁止读取符号链接目标".to_owned(),
            );
        }
        match err.kind() {
            std::io::ErrorKind::NotFound => (StatusCode::NOT_FOUND, "文件不存在".to_owned()),
            std::io::ErrorKind::PermissionDenied => {
                (StatusCode::FORBIDDEN, "无权读取该文件".to_owned())
            }
            _ => (StatusCode::BAD_REQUEST, format!("打开文件失败：{err}")),
        }
    })?;
    let meta = file.metadata().map_err(|err| match err.kind() {
        std::io::ErrorKind::NotFound => (StatusCode::NOT_FOUND, "文件不存在".to_owned()),
        std::io::ErrorKind::PermissionDenied => {
            (StatusCode::FORBIDDEN, "无权读取该文件".to_owned())
        }
        _ => (StatusCode::BAD_REQUEST, format!("无法读取文件信息：{err}")),
    })?;
    if !meta.is_file() {
        return Err((StatusCode::BAD_REQUEST, "目标路径不是普通文件".to_owned()));
    }
    Ok((file, meta))
}

const CLIPBOARD_IMAGE_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(7 * 24 * 3600);
const CLIPBOARD_IMAGE_MAX_FILES: usize = 64;
const CLIPBOARD_IMAGE_MAX_TOTAL_BYTES: u64 = 256 * 1024 * 1024;

fn prune_clipboard_images_dir(dir: &std::path::Path, keep_name: Option<&str>) {
    prune_clipboard_images_dir_with_limits(
        dir,
        keep_name,
        std::time::SystemTime::now(),
        CLIPBOARD_IMAGE_MAX_AGE,
        CLIPBOARD_IMAGE_MAX_FILES,
        CLIPBOARD_IMAGE_MAX_TOTAL_BYTES,
    );
}

fn prune_clipboard_images_dir_with_limits(
    dir: &std::path::Path,
    keep_name: Option<&str>,
    now: std::time::SystemTime,
    max_age: std::time::Duration,
    max_files: usize,
    max_total_bytes: u64,
) {
    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return;
    };
    let mut kept_files: Vec<(std::time::SystemTime, String, std::path::PathBuf, u64)> = Vec::new();
    let mut total_bytes: u64 = 0;

    for entry in read_dir.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let is_paste = name.starts_with("paste-");
        let is_tmp = name.starts_with(".tmp-");
        if !is_paste && !is_tmp {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let modified = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
        let is_keep = keep_name == Some(name.as_str());
        let expired = !is_keep
            && now
                .duration_since(modified)
                .is_ok_and(|age| age > max_age);
        if expired {
            let _ = std::fs::remove_file(&path);
            continue;
        }
        if is_paste {
            let size = meta.len();
            total_bytes = total_bytes.saturating_add(size);
            kept_files.push((modified, name, path, size));
        }
    }

    if kept_files.len() <= max_files && total_bytes <= max_total_bytes {
        return;
    }
    // Sort oldest first; tie-break by filename for deterministic pruning.
    kept_files.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let mut remaining_count = kept_files.len();
    for (_modified, name, path, size) in kept_files {
        if remaining_count <= max_files && total_bytes <= max_total_bytes {
            break;
        }
        if keep_name == Some(name.as_str()) {
            continue;
        }
        if std::fs::remove_file(&path).is_ok() {
            remaining_count = remaining_count.saturating_sub(1);
            total_bytes = total_bytes.saturating_sub(size);
        }
    }
}

fn classify_preview_file(path: &std::path::Path, is_dir: bool) -> (&'static str, String) {
    if is_dir {
        return ("dir", String::new());
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let kind = match ext.as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg" | "bmp" | "ico" => "image",
        "md" | "mdx" => "markdown",
        "txt" | "log" | "json" | "jsonl" | "yaml" | "yml" | "toml" | "rs" | "ts" | "tsx"
        | "js" | "jsx" | "mjs" | "cjs" | "go" | "py" | "sh" | "bash" | "zsh" | "fish" | "css"
        | "scss" | "less" | "html" | "htm" | "csv" | "tsv" | "diff" | "patch" | "xml" | "sql"
        | "c" | "h" | "cc" | "cpp" | "hpp" | "java" | "kt" | "swift" | "rb" | "php" | "lua"
        | "ini" | "cfg" | "conf" | "env" | "lock" | "proto" | "graphql" | "gql" | "vue"
        | "svelte" | "astro" | "gitignore" | "dockerignore" | "editorconfig" => "text",
        "" => {
            let fname = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            match fname.as_str() {
                "readme" | "license" | "changelog" | "makefile" | "dockerfile" | "justfile"
                | "gemfile" | "procfile" | ".gitignore" | ".env" | ".env.example"
                | ".editorconfig" | ".zshrc" | ".bashrc" | ".profile" => "text",
                _ => "binary",
            }
        }
        _ => "binary",
    };
    (kind, ext)
}

fn image_mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        _ => "application/octet-stream",
    }
}

fn percent_encode_header_value(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for &b in input.as_bytes() {
        let safe = b.is_ascii_alphanumeric()
            || matches!(b, b'-' | b'_' | b'.' | b'~' | b'/');
        if safe {
            out.push(b as char);
        } else {
            use std::fmt::Write;
            let _ = write!(out, "%{:02X}", b);
        }
    }
    out
}

fn truncate_utf8_boundary(buf: &[u8]) -> &[u8] {
    if buf.is_empty() {
        return buf;
    }
    if std::str::from_utf8(buf).is_ok() {
        return buf;
    }
    // Trim up to 3 trailing bytes if a multi-byte UTF-8 character was split at the cap boundary.
    let max_trim = buf.len().min(3);
    for trim in 1..=max_trim {
        let end = buf.len() - trim;
        if std::str::from_utf8(&buf[..end]).is_ok() {
            return &buf[..end];
        }
    }
    // Fallback: if invalid bytes exist earlier in the file, still trim an incomplete trailing sequence.
    let mut end = buf.len();
    let mut back = 0usize;
    while end > 0 && back < 4 && (buf[end - 1] & 0b1100_0000) == 0b1000_0000 {
        end -= 1;
        back += 1;
    }
    if end > 0 && back > 0 {
        let lead = buf[end - 1];
        let expected_len = if (lead & 0b1110_0000) == 0b1100_0000 {
            2
        } else if (lead & 0b1111_0000) == 0b1110_0000 {
            3
        } else if (lead & 0b1111_1000) == 0b1111_0000 {
            4
        } else {
            1
        };
        if 1 + back < expected_len {
            return &buf[..end - 1];
        }
    }
    buf
}

fn detect_clipboard_image_magic(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        return Some(("png", "image/png"));
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some(("jpg", "image/jpeg"));
    }
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return Some(("gif", "image/gif"));
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(("webp", "image/webp"));
    }
    None
}

async fn terminal_files_list(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Query(query): Query<TerminalFilesQuery>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let limit = query
        .limit
        .unwrap_or(TERMINAL_FILES_DEFAULT_LIMIT)
        .clamp(1, TERMINAL_FILES_MAX_LIMIT);
    let show_hidden = query.show_hidden.unwrap_or(false);
    let raw_dir = query.dir.unwrap_or_default();
    let data_dir = app.data_dir_path();

    let res = tokio::task::spawn_blocking(move || -> Result<Value, (StatusCode, String)> {
        let home = preview_home_dir();
        let target = if raw_dir.trim().is_empty() {
            home.clone()
                .or_else(|| std::env::current_dir().ok())
                .ok_or_else(|| (StatusCode::BAD_REQUEST, "无法解析默认主目录".to_owned()))?
        } else {
            expand_tilde_path(&raw_dir, home.as_deref())
        };
        let canonical = std::fs::canonicalize(&target).map_err(|err| match err.kind() {
            std::io::ErrorKind::NotFound => (StatusCode::NOT_FOUND, "目录不存在".to_owned()),
            std::io::ErrorKind::PermissionDenied => {
                (StatusCode::FORBIDDEN, "无权访问该目录".to_owned())
            }
            _ => (StatusCode::BAD_REQUEST, format!("无法打开目录：{err}")),
        })?;
        if is_forbidden_preview_path(&canonical, &data_dir) {
            return Err((
                StatusCode::FORBIDDEN,
                "安全策略禁止浏览此敏感目录".to_owned(),
            ));
        }
        let meta = std::fs::metadata(&canonical).map_err(|err| match err.kind() {
            std::io::ErrorKind::NotFound => (StatusCode::NOT_FOUND, "目录不存在".to_owned()),
            std::io::ErrorKind::PermissionDenied => {
                (StatusCode::FORBIDDEN, "无权访问该目录".to_owned())
            }
            _ => (StatusCode::BAD_REQUEST, format!("无法读取目录信息：{err}")),
        })?;
        if !meta.is_dir() {
            return Err((StatusCode::BAD_REQUEST, "目标路径不是目录".to_owned()));
        }

        let read_dir = std::fs::read_dir(&canonical).map_err(|err| match err.kind() {
            std::io::ErrorKind::PermissionDenied => {
                (StatusCode::FORBIDDEN, "无权读取该目录内容".to_owned())
            }
            _ => (StatusCode::BAD_REQUEST, format!("无法读取目录内容：{err}")),
        })?;

        let mut entries: Vec<TerminalFileEntry> = Vec::new();
        for item in read_dir {
            let Ok(entry) = item else { continue };
            let name = entry.file_name().to_string_lossy().into_owned();
            if !show_hidden && name.starts_with('.') {
                continue;
            }
            let entry_path = entry.path();
            if is_forbidden_preview_path(&entry_path, &data_dir) {
                continue;
            }
            let Ok(entry_meta) = std::fs::metadata(&entry_path) else {
                continue;
            };
            let Ok(entry_canon) = std::fs::canonicalize(&entry_path) else {
                continue;
            };
            if is_forbidden_preview_path(&entry_canon, &data_dir) {
                continue;
            }
            let is_dir = entry_meta.is_dir();
            let (kind, ext) = classify_preview_file(&entry_path, is_dir);
            let size = if is_dir { 0 } else { entry_meta.len() };
            let modified_ms = entry_meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
                .unwrap_or(0);
            entries.push(TerminalFileEntry {
                name,
                path: entry_path.to_string_lossy().into_owned(),
                kind,
                ext,
                size,
                modified_ms,
            });
        }

        entries.sort_by(|a, b| {
            let a_dir = a.kind == "dir";
            let b_dir = b.kind == "dir";
            b_dir
                .cmp(&a_dir)
                .then_with(|| b.modified_ms.cmp(&a.modified_ms))
                .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
        });
        entries.truncate(limit);

        let parent = canonical
            .parent()
            .filter(|p| !is_forbidden_preview_path(p, &data_dir))
            .map(|p| p.to_string_lossy().into_owned());

        Ok(json!({
            "dir": canonical.to_string_lossy().into_owned(),
            "parent": parent,
            "entries": entries,
        }))
    })
    .await;

    match res {
        Ok(Ok(payload)) => ([("cache-control", "no-store")], Json(payload)).into_response(),
        Ok(Err((status, msg))) => (status, Json(json!({ "error": msg }))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("读取目录任务失败：{err}") })),
        )
            .into_response(),
    }
}

async fn terminal_files_stat(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Json(input): Json<TerminalFilesStatInput>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }

    let raw_paths = input.paths;
    let raw_cwd = input.cwd.unwrap_or_default();
    let data_dir = app.data_dir_path();

    let res = tokio::task::spawn_blocking(move || -> Vec<TerminalFileStatItem> {
        let home = preview_home_dir();
        let cwd_base = if !raw_cwd.trim().is_empty() {
            Some(expand_tilde_path(&raw_cwd, home.as_deref()))
        } else {
            None
        };
        let mut seen_inputs = std::collections::HashSet::new();
        let mut existing = Vec::new();

        for raw in raw_paths.into_iter().take(TERMINAL_FILES_STAT_MAX_PATHS) {
            let trimmed = raw.trim();
            if trimmed.is_empty()
                || trimmed.len() > TERMINAL_FILES_STAT_MAX_PATH_LEN
                || trimmed.chars().any(char::is_control)
            {
                continue;
            }
            if !seen_inputs.insert(trimmed.to_owned()) {
                continue;
            }
            let expanded = expand_tilde_path(trimmed, home.as_deref());
            let candidate = if expanded.is_relative() {
                let Some(base) = cwd_base.as_ref() else {
                    continue;
                };
                base.join(expanded)
            } else {
                expanded
            };
            let Ok(canonical) = std::fs::canonicalize(&candidate) else {
                continue;
            };
            if is_forbidden_preview_path(&canonical, &data_dir) {
                continue;
            }
            let Ok(meta) = std::fs::symlink_metadata(&canonical) else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let canonical_str = canonical.to_string_lossy().into_owned();
            let name = canonical
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| canonical_str.clone());
            let (kind, _ext) = classify_preview_file(&canonical, false);
            existing.push(TerminalFileStatItem {
                input: raw,
                path: canonical_str,
                name,
                size: meta.len(),
                is_image: kind == "image",
            });
        }
        existing
    })
    .await;

    match res {
        Ok(existing) => (
            [("cache-control", "no-store")],
            Json(json!({ "existing": existing })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("检查文件状态任务失败：{err}") })),
        )
            .into_response(),
    }
}

enum PreviewFilePayload {
    Image {
        bytes: Vec<u8>,
        mime: &'static str,
        is_svg: bool,
        canonical_path: String,
        size: u64,
    },
    Json(Value),
}

async fn terminal_file_content(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    Query(query): Query<TerminalFileContentQuery>,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }
    let raw_path = query.path.trim().to_owned();
    if raw_path.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "缺少文件路径参数" })),
        )
            .into_response();
    }
    let raw_cwd = query.cwd.unwrap_or_default();
    let data_dir = app.data_dir_path();

    let res =
        tokio::task::spawn_blocking(move || -> Result<PreviewFilePayload, (StatusCode, String)> {
            let home = preview_home_dir();
            let expanded = expand_tilde_path(&raw_path, home.as_deref());
            let candidate = if expanded.is_relative() && !raw_cwd.trim().is_empty() {
                expand_tilde_path(&raw_cwd, home.as_deref()).join(expanded)
            } else {
                expanded
            };
            let canonical = std::fs::canonicalize(&candidate).map_err(|err| match err.kind() {
                std::io::ErrorKind::NotFound => (StatusCode::NOT_FOUND, "文件不存在".to_owned()),
                std::io::ErrorKind::PermissionDenied => {
                    (StatusCode::FORBIDDEN, "无权访问该文件".to_owned())
                }
                _ => (StatusCode::BAD_REQUEST, format!("无法解析文件路径：{err}")),
            })?;
            if is_forbidden_preview_path(&canonical, &data_dir) {
                return Err((
                    StatusCode::FORBIDDEN,
                    "安全策略禁止预览此敏感文件".to_owned(),
                ));
            }
            let (file, meta) = open_regular_preview_file_nofollow(&canonical)?;
            let size = meta.len();
            let canonical_path = canonical.to_string_lossy().into_owned();
            let name = canonical
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| canonical_path.clone());
            let (kind, ext) = classify_preview_file(&canonical, false);

            if kind == "image" {
                use std::io::Read;
                if size > TERMINAL_IMAGE_MAX_BYTES {
                    return Err((
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "图片大小超过 20 MiB 预览限制".to_owned(),
                    ));
                }
                let mut bytes = Vec::with_capacity(size.min(TERMINAL_IMAGE_MAX_BYTES) as usize);
                file.take(TERMINAL_IMAGE_MAX_BYTES + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|err| match err.kind() {
                        std::io::ErrorKind::PermissionDenied => {
                            (StatusCode::FORBIDDEN, "无权读取图片文件".to_owned())
                        }
                        _ => (StatusCode::BAD_REQUEST, format!("读取图片失败：{err}")),
                    })?;
                if bytes.len() as u64 > TERMINAL_IMAGE_MAX_BYTES {
                    return Err((
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "图片大小超过 20 MiB 预览限制".to_owned(),
                    ));
                }
                let actual_size = bytes.len() as u64;
                return Ok(PreviewFilePayload::Image {
                    bytes,
                    mime: image_mime_for_ext(&ext),
                    is_svg: ext == "svg",
                    canonical_path,
                    size: actual_size,
                });
            }

            if kind == "markdown" || kind == "text" {
                use std::io::Read;
                let mut buf = Vec::with_capacity(size.min(TERMINAL_TEXT_MAX_BYTES as u64) as usize);
                file.take((TERMINAL_TEXT_MAX_BYTES as u64) + 1)
                    .read_to_end(&mut buf)
                    .map_err(|err| (StatusCode::BAD_REQUEST, format!("读取文件失败：{err}")))?;
                let truncated =
                    buf.len() > TERMINAL_TEXT_MAX_BYTES || size > TERMINAL_TEXT_MAX_BYTES as u64;
                if buf.len() > TERMINAL_TEXT_MAX_BYTES {
                    buf.truncate(TERMINAL_TEXT_MAX_BYTES);
                }
                let valid_slice = if truncated {
                    truncate_utf8_boundary(&buf)
                } else {
                    &buf[..]
                };
                let content = String::from_utf8_lossy(valid_slice).into_owned();
                return Ok(PreviewFilePayload::Json(json!({
                    "path": canonical_path,
                    "name": name,
                    "kind": kind,
                    "size": size,
                    "truncated": truncated,
                    "content": content,
                })));
            }

            Ok(PreviewFilePayload::Json(json!({
                "path": canonical_path,
                "name": name,
                "kind": "binary",
                "size": size,
                "truncated": false,
                "content": Value::Null,
            })))
        })
        .await;

    match res {
        Ok(Ok(PreviewFilePayload::Image {
            bytes,
            mime,
            is_svg,
            canonical_path,
            size,
        })) => {
            let mut builder = Response::builder()
                .status(StatusCode::OK)
                .header(axum::http::header::CONTENT_TYPE, mime)
                .header(axum::http::header::CACHE_CONTROL, "no-store")
                .header("x-content-type-options", "nosniff")
                .header(
                    "x-modelcat-file-path",
                    percent_encode_header_value(&canonical_path),
                )
                .header("x-modelcat-file-size", size.to_string());
            if is_svg {
                builder = builder.header(
                    "content-security-policy",
                    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
                );
            }
            builder
                .body(Body::from(bytes))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }
        Ok(Ok(PreviewFilePayload::Json(payload))) => {
            ([("cache-control", "no-store")], Json(payload)).into_response()
        }
        Ok(Err((status, msg))) => (status, Json(json!({ "error": msg }))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("读取文件任务失败：{err}") })),
        )
            .into_response(),
    }
}

async fn terminal_clipboard_image(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    body: axum::body::Bytes,
) -> Response {
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }

    let content_type = headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or("").trim().to_ascii_lowercase())
        .unwrap_or_default();
    let is_raw_binary =
        content_type.starts_with("image/") || content_type == "application/octet-stream";

    let dir = app.data_dir_path().join("clipboard-images");
    let save_res = tokio::task::spawn_blocking(
        move || -> Result<(String, String, usize, &'static str), (StatusCode, String)> {
            let image_bytes: axum::body::Bytes = if is_raw_binary {
                if body.is_empty() {
                    return Err((StatusCode::BAD_REQUEST, "剪贴板图片内容为空".to_owned()));
                }
                if body.len() > TERMINAL_CLIPBOARD_IMAGE_MAX_BYTES {
                    return Err((
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "剪贴板图片超过 15 MiB 大小限制".to_owned(),
                    ));
                }
                body
            } else {
                let input: TerminalClipboardImageInput = serde_json::from_slice(&body)
                    .map_err(|_| (StatusCode::BAD_REQUEST, "无效的剪贴板图片请求".to_owned()))?;
                let raw_b64 = input.data_base64.trim();
                let payload_b64 = if let Some((_, rest)) = raw_b64.split_once(";base64,") {
                    rest.trim()
                } else {
                    raw_b64
                };
                if payload_b64.is_empty() {
                    return Err((StatusCode::BAD_REQUEST, "剪贴板图片内容为空".to_owned()));
                }
                // 15 MiB decoded is 20,971,520 base64 chars; allow a little whitespace slack before decode.
                if payload_b64.len() > 22 * 1024 * 1024 {
                    return Err((
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "剪贴板图片超过 15 MiB 大小限制".to_owned(),
                    ));
                }
                let compact: String = payload_b64
                    .chars()
                    .filter(|c| !c.is_ascii_whitespace())
                    .collect();
                let decoded = B64.decode(compact.as_bytes()).map_err(|_| {
                    (StatusCode::BAD_REQUEST, "无效的 Base64 图片数据".to_owned())
                })?;
                if decoded.is_empty() {
                    return Err((StatusCode::BAD_REQUEST, "剪贴板图片内容为空".to_owned()));
                }
                if decoded.len() > TERMINAL_CLIPBOARD_IMAGE_MAX_BYTES {
                    return Err((
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "剪贴板图片超过 15 MiB 大小限制".to_owned(),
                    ));
                }
                axum::body::Bytes::from(decoded)
            };

            let Some((ext, mime)) = detect_clipboard_image_magic(&image_bytes) else {
                return Err((
                    StatusCode::BAD_REQUEST,
                    "仅支持有效的 PNG、JPEG、GIF 或 WEBP 图片".to_owned(),
                ));
            };

            use rand::RngCore;
            use std::io::Write;
            std::fs::create_dir_all(&dir).map_err(|err| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("保存剪贴板图片失败：{err}"),
                )
            })?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
            }
            let ts = chrono::Local::now().format("%Y%m%d-%H%M%S");
            let mut rnd = [0u8; 3];
            rand::rngs::OsRng.fill_bytes(&mut rnd);
            let hex = format!("{:02x}{:02x}{:02x}", rnd[0], rnd[1], rnd[2]);
            let name = format!("paste-{ts}-{hex}.{ext}");
            let tmp_path = dir.join(format!(".tmp-{name}"));
            let final_path = dir.join(&name);

            let write_res = (|| -> Result<(), std::io::Error> {
                let mut file = std::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&tmp_path)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = file.set_permissions(std::fs::Permissions::from_mode(0o600));
                }
                file.write_all(&image_bytes)?;
                file.flush()?;
                drop(file);
                std::fs::rename(&tmp_path, &final_path)?;
                Ok(())
            })();

            if let Err(err) = write_res {
                let _ = std::fs::remove_file(&tmp_path);
                return Err((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("保存剪贴板图片失败：{err}"),
                ));
            }

            prune_clipboard_images_dir(&dir, Some(&name));

            Ok((
                final_path.to_string_lossy().into_owned(),
                name,
                image_bytes.len(),
                mime,
            ))
        },
    )
    .await;

    match save_res {
        Ok(Ok((path, name, size, mime))) => (
            StatusCode::CREATED,
            [("cache-control", "no-store")],
            Json(json!({
                "path": path,
                "name": name,
                "size": size,
                "mime": mime,
            })),
        )
            .into_response(),
        Ok(Err((status, msg))) => (status, Json(json!({ "error": msg }))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("保存剪贴板图片任务失败：{err}") })),
        )
            .into_response(),
    }
}

#[derive(serde::Deserialize, Default)]
struct TerminalWsQuery {
    ticket: Option<String>,
}

fn verify_control_bearer_header(headers: &HeaderMap, expected: &str) -> bool {
    let Some(presented) = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
    else {
        return false;
    };
    use sha2::{Digest, Sha256};
    let a = Sha256::digest(presented.as_bytes());
    let b = Sha256::digest(expected.as_bytes());
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

async fn terminal_sessions_ws(
    State(app): State<Arc<App>>,
    Path(id): Path<String>,
    Query(query): Query<TerminalWsQuery>,
    headers: HeaderMap,
    connect_info: MaybeConnectInfo,
    ws: Result<WebSocketUpgrade, axum::extract::ws::rejection::WebSocketUpgradeRejection>,
) -> Response {
    // 0. Strict local loopback boundary (never expose interactive shell over remote/forwarded listeners).
    if let Some(resp) = require_local_terminal_boundary(&app, &headers, connect_info) {
        return resp;
    }

    // 1. Strict Origin validation (prevent cross-origin WebSocket hijacking).
    if let Some(origin_val) = headers.get("origin") {
        let host = headers.get("host").and_then(|h| h.to_str().ok());
        let allowed = origin_val
            .to_str()
            .ok()
            .is_some_and(|origin| crate::embedded_terminal::is_allowed_terminal_ws_origin(origin, host));
        if !allowed {
            return StatusCode::FORBIDDEN.into_response();
        }
    }

    // 2. Strict local control auth: Bearer control token OR single-use session ticket.
    let bearer_ok = verify_control_bearer_header(&headers, &app.token);
    let ticket_ok = !bearer_ok
        && query
            .ticket
            .as_deref()
            .is_some_and(|t| app.embedded_terminals.consume_ws_ticket(&id, t));
    if !bearer_ok && !ticket_ok {
        return StatusCode::UNAUTHORIZED.into_response();
    }

    // 3. Session must exist.
    let Some(session) = app.embedded_terminals.get_session(&id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "未找到指定的终端会话" })),
        )
            .into_response();
    };

    // 4. Complete WebSocket upgrade.
    let ws = match ws {
        Ok(upgrade) => upgrade,
        Err(rejection) => return rejection.into_response(),
    };

    ws.max_message_size(1 << 20)
        .on_upgrade(move |socket| handle_terminal_ws(socket, session))
}

#[derive(serde::Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum ClientTerminalMsg {
    Input { data: String },
    Resize { cols: u16, rows: u16 },
    Ping,
}

async fn handle_terminal_ws(
    mut socket: WebSocket,
    session: Arc<crate::embedded_terminal::TerminalSession>,
) {
    use crate::embedded_terminal::{TerminalEvent, TerminalStatus};

    let mut sub = session.subscribe();
    let ready_payload = json!({
        "type": "ready",
        "session": session.summary(),
    });
    if socket
        .send(WsMessage::Text(ready_payload.to_string()))
        .await
        .is_err()
    {
        return;
    }

    if !sub.scrollback.is_empty()
        && socket
            .send(WsMessage::Binary(std::mem::take(&mut sub.scrollback)))
            .await
            .is_err()
    {
        return;
    }

    let mut exit_sent = false;
    if let TerminalStatus::Exited(code) = sub.status {
        exit_sent = true;
        let _ = socket
            .send(WsMessage::Text(
                json!({ "type": "exit", "code": code }).to_string(),
            ))
            .await;
    }

    loop {
        tokio::select! {
            ev = sub.receiver.recv() => {
                match ev {
                    Ok(TerminalEvent::Output(bytes)) => {
                        if socket.send(WsMessage::Binary(bytes)).await.is_err() {
                            break;
                        }
                    }
                    Ok(TerminalEvent::Exit(code)) => {
                        if !exit_sent {
                            exit_sent = true;
                            if socket
                                .send(WsMessage::Text(json!({ "type": "exit", "code": code }).to_string()))
                                .await
                                .is_err()
                            {
                                break;
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        // Resync lagged client atomically under the scrollback lock so buffered
                        // chunks already present in the snapshot are never replayed twice.
                        if socket
                            .send(WsMessage::Text(json!({ "type": "reset" }).to_string()))
                            .await
                            .is_err()
                        {
                            break;
                        }
                        let (snap, fresh_rx, latest_status) = session.resync_scrollback();
                        sub.receiver = fresh_rx;
                        if !snap.is_empty() && socket.send(WsMessage::Binary(snap)).await.is_err() {
                            break;
                        }
                        if !exit_sent {
                            if let TerminalStatus::Exited(code) = latest_status {
                                exit_sent = true;
                                if socket
                                    .send(WsMessage::Text(json!({ "type": "exit", "code": code }).to_string()))
                                    .await
                                    .is_err()
                                {
                                    break;
                                }
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => {
                        break;
                    }
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(WsMessage::Text(text))) => {
                        match serde_json::from_str::<ClientTerminalMsg>(&text) {
                            Ok(ClientTerminalMsg::Input { data }) => {
                                if !data.is_empty() {
                                    let s = Arc::clone(&session);
                                    let bytes = data.into_bytes();
                                    let write_res = tokio::task::spawn_blocking(move || s.write_input(&bytes)).await;
                                    if let Ok(Err(err)) = write_res {
                                        let _ = socket
                                            .send(WsMessage::Text(json!({ "type": "error", "message": err.to_string() }).to_string()))
                                            .await;
                                    }
                                }
                            }
                            Ok(ClientTerminalMsg::Resize { cols, rows }) => {
                                let _ = session.resize(cols, rows);
                            }
                            Ok(ClientTerminalMsg::Ping) => {
                                let _ = socket
                                    .send(WsMessage::Text(json!({ "type": "pong" }).to_string()))
                                    .await;
                            }
                            Err(_) => {}
                        }
                    }
                    Some(Ok(WsMessage::Binary(bytes))) => {
                        if !bytes.is_empty() {
                            let s = Arc::clone(&session);
                            let _ = tokio::task::spawn_blocking(move || s.write_input(&bytes)).await;
                        }
                    }
                    Some(Ok(WsMessage::Close(_))) | None => break,
                    Some(Ok(WsMessage::Ping(_))) | Some(Ok(WsMessage::Pong(_))) => {}
                    Some(Err(_)) => break,
                }
            }
        }
    }
}

#[derive(serde::Deserialize)]
struct ClaudeKey {
    key: String,
    workspace_id: Option<String>,
    base_url: Option<String>,
}

async fn connect_claude(State(app): State<Arc<App>>, Json(body): Json<ClaudeKey>) -> Response {
    let _guard = app.claude_setup.lock().await;
    let config = app.config.read().await.clone();
    match claude_api::connect(&config, &body.key, body.workspace_id.as_deref(), body.base_url.as_deref()).await {
        Ok(models) => Json(json!({"models":models})).into_response(),
        Err(e) => error(e),
    }
}

async fn disconnect_claude(State(app): State<Arc<App>>) -> Response {
    let _guard = app.claude_setup.lock().await;
    match claude_api::disconnect() {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(e) => error(e),
    }
}

async fn recheck_claude(State(app): State<Arc<App>>) -> Response {
    let _guard = app.claude_setup.lock().await;
    let config = app.config.read().await.clone();
    match claude_api::recheck(&config).await {
        Ok(models) => Json(json!({"models":models})).into_response(),
        Err(e) => error(e),
    }
}

async fn discover_ollama(Json(body): Json<Value>) -> Response {
    let origin = match crate::ollama::origin(body["origin"].as_str().unwrap_or_default()) {
        Ok(origin) => origin,
        Err(e) => return error(e),
    };
    match crate::ollama::discover(&origin).await {
        Ok(models) => Json(json!({"models":models})).into_response(),
        Err(e) => error(e),
    }
}

async fn register_ollama(State(app): State<Arc<App>>, Json(body): Json<Value>) -> Response {
    let origin = match crate::ollama::origin(body["origin"].as_str().unwrap_or_default()) {
        Ok(origin) => origin,
        Err(e) => return error(e),
    };
    let name = body["model"].as_str().unwrap_or_default().to_owned();
    let model = crate::ollama::Model { origin: origin.to_string(), name };
    let model_id = model.id();
    match crate::ollama::register(&app, model).await {
        Ok(()) => Json(json!({"ok":true,"model_id":model_id})).into_response(),
        Err(e) => error(e),
    }
}

async fn local_proxy(
    State(app): State<Arc<App>>,
    uri: Uri,
    headers: HeaderMap,
    scope: Option<axum::Extension<connections::RouteScope>>,
    body: axum::body::Bytes,
) -> Response {
    local_proxy_with_scope_and_trace(
        app,
        uri,
        headers,
        body,
        scope.map(|axum::Extension(s)| s),
        None,
    )
    .await
}

async fn local_proxy_with_trace(
    app: Arc<App>,
    uri: Uri,
    headers: HeaderMap,
    body: axum::body::Bytes,
    trace: Option<uuid::Uuid>,
) -> Response {
    local_proxy_with_scope_and_trace(app, uri, headers, body, None, trace).await
}

async fn local_proxy_with_scope_and_trace(
    app: Arc<App>,
    uri: Uri,
    headers: HeaderMap,
    body: axum::body::Bytes,
    scope: Option<connections::RouteScope>,
    trace: Option<uuid::Uuid>,
) -> Response {
    if app.stopping.load(std::sync::atomic::Ordering::SeqCst) {
        return claude_error(StatusCode::SERVICE_UNAVAILABLE, "工作区正在停止");
    }
    let Ok(request) = serde_json::from_slice::<Value>(&body) else {
        return error("请求体必须是有效的 JSON");
    };
    let model = request["model"].as_str().unwrap_or_default().trim();
    if let Some(ref route_scope) = scope {
        if model.is_empty() {
            return claude_error(StatusCode::BAD_REQUEST, "请选择模型");
        }
        if matches!(route_scope, connections::RouteScope::Auto) {
            let Some(bare) = route_scope.extract_scoped_bare_model(model).map(str::to_owned) else {
                return claude_error(
                    StatusCode::NOT_FOUND,
                    format!(
                        "模型 '{model}' 在当前路由范围内不可用（{}）",
                        route_scope.path_prefix()
                    ),
                );
            };
            // Step 1: owned / free pool FIRST — read saved connections ONCE (fail closed on I/O
            // error) and check all owned/free sources before EVER considering paid CAT `market_paid`.
            let auto_target = match connections::resolve_auto_v1_route(&bare, uri.path()) {
                Ok(target) => target,
                Err(err) => {
                    return claude_error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("无法读取模型来源：{err}"),
                    );
                }
            };
            if matches!(auto_target, Some(connections::AutoV1Target::LocalPooled)) {
                return connections::proxy_pooled(
                    app,
                    &bare,
                    uri.path(),
                    Some(&headers),
                    request,
                )
                .await;
            }
            // Check configured owned offer aliases (non-CAT) before any paid CAT fallback.
            let owned_offer_upstream = {
                let cfg = app.config.read().await;
                cfg.offers
                    .iter()
                    .find(|offer| {
                        offer.enabled
                            && offer.provider != "cat_platform"
                            && offer.model == bare
                            && connections::is_model_id(&offer.upstream_model)
                    })
                    .map(|offer| offer.upstream_model.clone())
            };
            if let Some(id) = owned_offer_upstream {
                return connections::proxy(app, &id, uri.path(), Some(&headers), request).await;
            }
            let snapshot = |source: &str, host: Option<String>| crate::state::LocalRecord {
                model: bare.clone(),
                source_label: Some(source.to_owned()),
                endpoint: host,
                upstream_bytes_out: body.len() as u64,
                ..Default::default()
            };
            let ollama_model = app
                .ollama_models
                .read()
                .await
                .iter()
                .find(|entry| entry.id() == bare)
                .cloned();
            if let Some(ollama_model) = ollama_model {
                let record = snapshot(
                    "Ollama",
                    crate::ollama::origin(&ollama_model.origin)
                        .ok()
                        .map(|url| url.authority().to_owned()),
                );
                return connections::trace_response(app, record, trace, async {
                    crate::ollama::forward(ollama_model, &uri, request)
                        .await
                        .map_err(|error| claude_error(StatusCode::BAD_GATEWAY, error))
                })
                .await;
            }
            if matches!(uri.path(), "/v1/messages" | "/v1/messages/count_tokens") {
                let cfg = app.config.read().await.clone();
                let source = match claude_api::source() {
                    Ok(source) => source,
                    Err(e) => return claude_error(StatusCode::INTERNAL_SERVER_ERROR, e),
                };
                if let Some(source) = source.filter(|source| source.models.iter().any(|id| id == &bare)) {
                    if source.paused(&cfg) {
                        return claude_error(
                            StatusCode::SERVICE_UNAVAILABLE,
                            format!(
                                "自有 Claude API Key 来源 '{bare}' 当前不可用，已阻止自动切换至付费 CAT 平台"
                            ),
                        );
                    }
                    let record = snapshot(
                        "Claude API Key",
                        source.origin().ok().map(|url| url.authority().to_owned()),
                    );
                    return connections::trace_response(app.clone(), record, trace, async {
                        claude_api::forward(&app, source, uri, headers, body)
                            .await
                            .map_err(|error| claude_error(StatusCode::BAD_GATEWAY, error))
                    })
                    .await;
                }
            }
            // Check legacy local non-VM accounts before any paid CAT fallback.
            if !app.vm_workspace {
                let has_legacy_owned = app
                    .accounts
                    .read()
                    .await
                    .iter()
                    .any(|a| a.enabled && a.models.iter().any(|m| m == &bare));
                if has_legacy_owned {
                    return local_request(app, uri, request).await;
                }
            }
            if let Some(connections::AutoV1Target::CatSelfFree(id)) = auto_target {
                return connections::proxy(app, &id, uri.path(), Some(&headers), request).await;
            }
            // Step 2: cross-pool to CAT `market_paid` ONLY when `bare` is absent from owned/free pool.
            if let Some(connections::AutoV1Target::CatMarketPaid(id)) = auto_target {
                return connections::proxy(app, &id, uri.path(), Some(&headers), request).await;
            }
            return claude_error(
                StatusCode::NOT_FOUND,
                format!(
                    "模型 '{model}' 在当前路由范围内不可用（{}）",
                    route_scope.path_prefix()
                ),
            );
        }
        if let Some(bare) = route_scope.extract_scoped_bare_model(model) {
            if let Some(id) =
                connections::resolve_scoped_model_for_path(route_scope, bare, uri.path())
            {
                return connections::proxy(app, &id, uri.path(), Some(&headers), request).await;
            }
        }
        return claude_error(
            StatusCode::NOT_FOUND,
            format!(
                "模型 '{model}' 在当前路由范围内不可用（{}）",
                route_scope.path_prefix()
            ),
        );
    }
    let snapshot = |source: &str, host: Option<String>| crate::state::LocalRecord {
        model: model.to_owned(),
        source_label: Some(source.to_owned()),
        endpoint: host,
        upstream_bytes_out: body.len() as u64,
        ..Default::default()
    };
    if connections::is_model_id(model) {
        return connections::proxy(app, model, uri.path(), Some(&headers), request.clone()).await;
    }
    if let Some(pooled) = model.strip_prefix("pool/") {
        return connections::proxy_pooled(
            app,
            pooled,
            uri.path(),
            Some(&headers),
            request.clone(),
        )
        .await;
    }
    let connection_alias = {
        let cfg = app.config.read().await;
        cfg.offers
            .iter()
            .find(|offer| offer.enabled && offer.model == model && connections::is_model_id(&offer.upstream_model))
            .or_else(|| {
                cfg.offers.iter().find(|offer| {
                    offer.model == model
                        && connections::is_model_id(&offer.upstream_model)
                        && connections::can_serve(&offer.provider, &offer.upstream_model)
                })
            })
            .map(|offer| offer.upstream_model.clone())
    };
    if let Some(id) = connection_alias {
        return connections::proxy(app, &id, uri.path(), Some(&headers), request).await;
    }
    let (_, aliases) = app.local_catalog().await;
    if let Some(id) = aliases.get(model) {
        if let Some(pooled) = id.strip_prefix("pool/") {
            return connections::proxy_pooled(
                app,
                pooled,
                uri.path(),
                Some(&headers),
                request,
            )
            .await;
        }
        return connections::proxy(app, id, uri.path(), Some(&headers), request).await;
    }
    if let Some(id) = connections::resolve_readable_alias_for_path(model, uri.path()) {
        return connections::proxy(app, &id, uri.path(), Some(&headers), request).await;
    }
    if uri.path() == "/v1/chat/completions" {
        return claude_error(StatusCode::NOT_FOUND, "请选择支持 Chat Completions 的来源");
    }
    #[cfg(feature = "oauth-preview")]
    if app.vm_workspace && model == crate::claude_oauth_preview::MODEL
        && matches!(uri.path(), "/v1/messages" | "/v1/messages/count_tokens")
    {
        let record = snapshot("Claude 模拟授权", Some(crate::claude_oauth_preview::HOST.into()));
        return connections::trace_response(app.clone(), record, trace, async {
            crate::claude_oauth_preview::forward(&app, &uri, body).await
                .map_err(|error| claude_error(StatusCode::BAD_GATEWAY, error))
        }).await;
    }
    let ollama_model = app.ollama_models.read().await.iter()
        .find(|entry| entry.id() == model).cloned();
    if let Some(ollama_model) = ollama_model {
        let record = snapshot("Ollama", crate::ollama::origin(&ollama_model.origin).ok().map(|url| url.authority().to_owned()));
        return connections::trace_response(app, record, trace, async {
            crate::ollama::forward(ollama_model, &uri, request).await
                .map_err(|error| claude_error(StatusCode::BAD_GATEWAY, error))
        }).await;
    }
    if matches!(uri.path(), "/v1/messages" | "/v1/messages/count_tokens") {
        let cfg = app.config.read().await.clone();
        let source = match claude_api::source() {
            Ok(source) => source,
            Err(e) => return claude_error(StatusCode::INTERNAL_SERVER_ERROR, e),
        };
        if let Some(source) = source.filter(|source| {
            !source.paused(&cfg) && source.models.iter().any(|id| id == model)
        }) {
            let record = snapshot("Claude API Key", source.origin().ok().map(|url| url.authority().to_owned()));
            return connections::trace_response(app.clone(), record, trace, async {
                claude_api::forward(&app, source, uri, headers, body).await
                    .map_err(|error| claude_error(StatusCode::BAD_GATEWAY, error))
            }).await;
        }
    }
    local_request(app, uri, request).await
}

fn claude_error(status: StatusCode, error: impl std::fmt::Display) -> Response {
    let error_type = if status == StatusCode::NOT_FOUND { "not_found_error" } else { "api_error" };
    (status, Json(json!({"type":"error","error":{"type":error_type,"message":error.to_string()}}))).into_response()
}

pub(crate) async fn trial_saved_model(app: Arc<App>, model: &str, prompt: &str, trace: Option<uuid::Uuid>, stream: bool) -> Response {
    let offer = {
        let cfg = app.config.read().await;
        cfg.offers
            .iter()
            .find(|offer| offer.enabled && offer.model == model)
            .or_else(|| cfg.offers.iter().find(|offer| offer.model == model))
            .cloned()
    };
    if let Some(offer) = &offer {
        if offer.provider == "cat_platform" {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"error":{"message": connections::ERR_CAT_PLATFORM_LOCAL_ONLY}})),
            )
                .into_response();
        }
        if connections::is_model_id(&offer.upstream_model) {
            if let Ok((conn, _)) = connections::resolve_connection_model(&offer.upstream_model) {
                if conn.protocol == connections::Protocol::CatPlatform {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(json!({"error":{"message": connections::ERR_CAT_PLATFORM_LOCAL_ONLY}})),
                    )
                        .into_response();
                }
            }
            return connections::run_trial_with_trace(app, &offer.upstream_model, prompt, trace, stream).await;
        }
    }
    let claude_key_model = {
        let cfg = app.config.read().await;
        claude_api::source().is_ok_and(|source| {
            source.is_some_and(|source| {
                !source.paused(&cfg) && source.models.iter().any(|id| id == model)
            })
        })
    };
    let claude_preview = {
        #[cfg(feature = "oauth-preview")]
        { model == crate::claude_oauth_preview::MODEL }
        #[cfg(not(feature = "oauth-preview"))]
        { false }
    };
    let upstream = offer.as_ref().map_or(model, |o| o.upstream_model.as_str());
    let limit = connections::TRIAL_OUTPUT_TOKENS.min(crate::model_capabilities::local_output_limit(upstream));
    let is_messages = claude_key_model || claude_preview
        || offer.is_some_and(|offer| offer.provider == "claude");
    let (uri, request) = if is_messages {
        ("/v1/messages", json!({"model":model, "messages":[{"role":"user","content":prompt}], "max_tokens":limit,"stream":stream}))
    } else {
        ("/v1/responses", json!({"model":model,"input":prompt,"max_output_tokens":limit,"stream":stream}))
    };
    let mut response = local_proxy_with_trace(
        app,
        uri.parse().expect("static local route"),
        HeaderMap::new(),
        axum::body::Bytes::from(request.to_string()),
        trace,
    ).await;
    response.headers_mut().insert("x-modelcat-output-limit", limit.into());
    response
}

async fn probe(State(app): State<Arc<App>>, Json(v): Json<Value>) -> Response {
    let model = v["model"].as_str().unwrap_or("");
    let cfg = app.config.read().await.clone();
    let Some(offer) = cfg.offers.iter().find(|o| o.model == model && o.enabled) else {
        return error("未找到已启用的模型");
    };
    if offer.provider == "cat_platform" {
        return error(connections::ERR_CAT_PLATFORM_LOCAL_ONLY);
    }
    if connections::is_model_id(&offer.upstream_model) {
        if let Ok((conn, _)) = connections::resolve_connection_model(&offer.upstream_model) {
            if conn.protocol == connections::Protocol::CatPlatform {
                return error(connections::ERR_CAT_PLATFORM_LOCAL_ONLY);
            }
        }
        return connections::run_trial(app, &offer.upstream_model, "Reply with OK.").await;
    }
    let uri = if offer.provider == "claude" {
        "/v1/messages"
    } else {
        "/v1/responses"
    };
    let body = if uri == "/v1/messages" {
        json!({"model":model,"max_tokens":32,"messages":[{"role":"user","content":"Reply with OK."}],"stream":false})
    } else {
        json!({"model":model,"max_output_tokens":32,"input":"Reply with OK.","stream":false})
    };
    local_request(app, uri.parse().unwrap(), body).await
}

async fn local_request(
    app: Arc<App>,
    uri: axum::http::Uri,
    mut body: Value,
) -> Response {
    let model = body["model"].as_str().unwrap_or("").to_string();
    if uri.path() == "/v1/messages/count_tokens" {
        return claude_error(StatusCode::NOT_FOUND, "该模型不支持 Token 统计");
    }
    let cfg = app.config.read().await.clone();
    let resolved_pair: Option<(String, String)> = cfg
        .offers
        .iter()
        .find(|o| o.enabled && (o.model == model || o.upstream_model == model))
        .or_else(|| {
            cfg.offers
                .iter()
                .find(|o| o.model == model || o.upstream_model == model)
        })
        .map(|o| (o.provider.clone(), o.upstream_model.clone()))
        .or_else(|| None);
    let (offer_provider, offer_upstream_model) = match resolved_pair {
        Some(pair) => pair,
        None => {
            let legacy_match = if !app.vm_workspace {
                app.accounts
                    .read()
                    .await
                    .iter()
                    .find(|a| a.enabled && a.models.iter().any(|m| m == &model))
                    .map(|a| (a.provider.clone(), model.clone()))
            } else {
                None
            };
            match legacy_match {
                Some(pair) => pair,
                None => return error("模型未配置"),
            }
        }
    };
    if !app
        .local_source_allowed(&offer_provider, &offer_upstream_model)
        .await
    {
        return claude_error(StatusCode::FORBIDDEN, "请在「模型来源」中添加 Claude API Key 或 Ollama 模型。");
    }
    if (uri.path() == "/v1/messages") != (offer_provider == "claude") {
        if offer_provider != "custom" && offer_provider != "kiro" {
            return error("请求协议与模型提供商不匹配");
        }
    }
    let stream = body["stream"].as_bool().unwrap_or(false);
    let budget = body["max_output_tokens"]
        .as_i64()
        .or(body["max_tokens"].as_i64())
        .unwrap_or(4096);
    if !(1..=crate::model_capabilities::local_output_limit(&offer_upstream_model)).contains(&budget)
    {
        return error("输出 Token 上限无效");
    }
    body["model"] = json!(offer_upstream_model);
    let path = if uri.path() == "/v1/messages" {
        "messages"
    } else {
        "responses"
    };
    let url = if offer_provider == "claude" {
        "https://api.anthropic.com/v1/messages"
    } else if offer_provider == "custom" {
        if path == "messages" {
            "https://placeholder.invalid/v1/messages"
        } else {
            "https://placeholder.invalid/v1/responses"
        }
    } else {
        "https://chatgpt.com/backend-api/codex/responses"
    };
    if path == "responses" {
        body["stream"] = json!(true);
        body["store"] = json!(false);
        body["max_output_tokens"] = json!(budget);
        if body["instructions"].as_str().unwrap_or("").is_empty() {
            body["instructions"] = json!("You are a helpful assistant.")
        }
    }
    if offer_provider == "codex" {
        prepare_codex_body(&mut body);
    }
    let id = format!("local_{}", uuid::Uuid::new_v4().simple());
    let exp = crate::state::now() + 120;
    let key = SigningKey::generate(&mut rand::rngs::OsRng);
    let sig = B64.encode(
        key.sign(format!("{id}|{}|{budget}|{exp}", offer_upstream_model).as_bytes())
            .to_bytes(),
    );
    let payload = asale_client_core::protocol::HttpRequestPayload {
        id: id.clone(),
        task_id: id.clone(),
        quota_sig: sig,
        model: offer_upstream_model,
        exp,
        budget_tokens: budget,
        stream,
        private_self: false,
        private_target: None,
        upstream: asale_client_core::protocol::UpstreamPayload {
            provider: offer_provider,
            method: "POST".into(),
            url: url.into(),
            headers: serde_json::from_value(
                json!({"content-type":"application/json","anthropic-version":"2023-06-01"}),
            )
            .unwrap(),
            body_b64: B64.encode(serde_json::to_vec(&body).unwrap()),
        },
    };
    let verifier = asale_client_core::security::QuotaVerifier::from_pubkey_b64(
        &B64.encode(key.verifying_key().to_bytes()),
    )
    .unwrap();
    let (tx, mut rx) = mpsc::channel(32);
    let (cancel, cancel_rx) = oneshot::channel();
    tokio::spawn(runner::execute(app, payload, verifier, tx, cancel_rx, false, None));
    if stream {
        let (output, output_rx) = mpsc::channel::<Result<Vec<u8>, std::io::Error>>(32);
        tokio::spawn(async move {
            let _cancel = cancel;
            while let Some(event) = rx.recv().await {
                match event.msg_type.as_str() {
                    "stream_chunk" => {
                        if let Some(data) = event.payload["data_b64"]
                            .as_str()
                            .and_then(|s| B64.decode(s).ok())
                        {
                            if output.send(Ok(data)).await.is_err() {
                                break;
                            }
                        }
                    }
                    "http_response" => {
                        if let Some(data) = event.payload["body_b64"]
                            .as_str()
                            .and_then(|s| B64.decode(s).ok())
                        {
                            let _ = output.send(Ok(data)).await;
                        }
                        break;
                    }
                    "stream_end" | "completion" => break,
                    "error" => {
                        let _ = output
                            .send(Ok(
                                format!("event: error\ndata: {}\n\n", event.payload).into_bytes()
                            ))
                            .await;
                        break;
                    }
                    _ => {}
                }
            }
        });
        (
            [
                ("content-type", "text/event-stream"),
                ("cache-control", "no-cache"),
            ],
            Body::from_stream(ReceiverStream::new(output_rx)),
        )
            .into_response()
    } else {
        let _cancel = cancel;
        let mut bytes = Vec::new();
        while let Some(event) = rx.recv().await {
            match event.msg_type.as_str() {
                "http_response" => {
                    let raw = event.payload["body_b64"]
                        .as_str()
                        .and_then(|s| B64.decode(s).ok())
                        .unwrap_or_default();
                    return ([("content-type", "application/json")], raw).into_response();
                }
                "stream_chunk" => {
                    if let Some(chunk) = event.payload["data_b64"]
                        .as_str()
                        .and_then(|s| B64.decode(s).ok())
                    {
                        bytes.extend(chunk);
                        if bytes.len() > 64 << 20 {
                            return error("回复过大");
                        }
                    }
                }
                "stream_end" => {
                    if let Some(response) = buffered_response(&bytes) {
                        return Json(response).into_response();
                    }
                    return error("未收到完整回复");
                }
                "error" => return upstream_error(&event.payload),
                _ => {}
            }
        }
        error("模型服务连接中断")
    }
}

pub(crate) fn buffered_response(bytes: &[u8]) -> Option<Value> {
    let mut items = std::collections::BTreeMap::new();
    for line in bytes.split(|b| *b == b'\n') {
        let Some(raw) = line.strip_prefix(b"data:") else {
            continue;
        };
        let Ok(event) = serde_json::from_slice::<Value>(raw) else {
            continue;
        };
        match event["type"].as_str() {
            Some("response.output_item.done") => {
                if let Some(index) = event["output_index"].as_u64().filter(|i| *i < 4096) {
                    if event["item"].is_object() {
                        items.insert(index, event["item"].clone());
                    }
                }
            }
            Some("response.completed" | "response.incomplete") => {
                let mut response = event["response"].clone();
                if !response.is_object() {
                    return None;
                }
                if response["output"].as_array().is_none_or(Vec::is_empty) && !items.is_empty() {
                    response["output"] = Value::Array(items.into_values().collect());
                }
                return Some(response);
            }
            _ => {}
        }
    }
    None
}

pub(crate) fn prepare_codex_body(body: &mut Value) {
    if let Some(fields) = body.as_object_mut() {
        for key in ["max_tokens", "max_completion_tokens"] {
            fields.remove(key);
        }
        if let Some(text) = fields.get("input").and_then(Value::as_str) {
            let text = text.to_owned();
            fields.insert(
                "input".into(),
                json!([{"role":"user","content":[{"type":"input_text","text":text}]}]),
            );
        }
    }
}

fn upstream_error(payload: &Value) -> Response {
    // Never expose arbitrary provider messages, which can echo credentials or
    // prompts. Surface only fixed categories and the validated HTTP status.
    let code = payload["code"].as_str().unwrap_or("");
    let category = match code {
        "UPSTREAM_4XX" => "请求参数被拒绝",
        "UPSTREAM_5XX" => "模型服务或网络异常",
        "UPSTREAM_RATE_LIMIT" => "账号限流或额度不足",
        "TOKEN_EXPIRED" => "登录凭证失效，请重新授权",
        "LANE_UNUSABLE" => "账号或模型不可用",
        "JOB_REJECTED" => "节点繁忙或正在停止",
        _ => "模型请求失败",
    };
    let status = payload["message"]
        .as_str()
        .and_then(|s| s.strip_prefix("upstream "))
        .and_then(|s| s.parse::<u16>().ok())
        .filter(|s| (400..=599).contains(s));
    match status {
        Some(status) => error(format!("{category}（HTTP {status}）")),
        None => error(category),
    }
}

#[cfg(test)]
mod compatibility_tests {
    use super::*;

    #[test]
    fn concurrent_quote_retries_and_pending_price_changes_do_not_duplicate_reviews() {
        crate::testenv::with_temp_data_dir("quote-retry", || {
            tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
                let rows = Arc::new(tokio::sync::Mutex::new(Vec::<Value>::new()));
                let gateway = Router::new()
                    .route("/market/api/node/account", get({
                        let rows = rows.clone();
                        move || async move { Json(json!({"quotes":*rows.lock().await})) }
                    }))
                    .route("/market/api/node/quotes", post({
                        let rows = rows.clone();
                        move |Json(body): Json<Value>| async move {
                            let rate = body["input_price_per_m"].as_str().unwrap().parse::<f64>().unwrap();
                            let quote = json!({"node_id":"test","currency":"USD","enabled":true,"approved":false,
                                "model":body["model"],"provider":body["provider"],"upstream_model":body["upstream_model"],
                                "wire":body.get("wire").and_then(Value::as_str).unwrap_or(""),
                                "input_micros_per_m":(rate * 1e6).round() as i64,"output_micros_per_m":600000});
                            rows.lock().await.push(quote.clone());
                            Json(quote)
                        }
                    }));
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let endpoint = format!("http://{}", listener.local_addr().unwrap());
                let server = tokio::spawn(async move { axum::serve(listener, gateway).await.unwrap(); });
                let app = App::open_for_mode(false).await.unwrap();
                *app.binding.write().await = Some(Binding { gateway_url:endpoint, node_id:"test".into(),
                    currency:"USD".into(), ..Default::default() });
                crate::keychain::set(
                    "node.model_connections",
                    &json!([{
                        "id": "openai-official-retry",
                        "label": "OpenAI Official",
                        "base": "https://api.openai.com/v1/",
                        "protocol": "responses",
                        "models": ["test-model"],
                        "key": "sk-test",
                        "enabled": true
                    }]).to_string(),
                ).unwrap();
                let upstream_id = crate::connections::saved().unwrap()[0].model_id(0);
                app.config.write().await.offers = vec![crate::config::Offer {
                    model:"test-model".into(), provider:"custom".into(), upstream_model:upstream_id,
                    input_price_per_m:"0.150000".into(), output_price_per_m:"0.60".into(), enabled:true, wire:String::new(),
                    use_platform_bid:false, source_kind:"openai_api".into(),
                }];
                let submit = || submit_quotes(State(app.clone()), Json(json!({})));
                let (first, second) = tokio::join!(submit(),submit());
                assert_eq!(first.status(), StatusCode::OK);
                assert_eq!(second.status(), StatusCode::OK);
                assert_eq!(rows.lock().await.len(),1);
                app.config.write().await.offers[0].input_price_per_m = "0.150001".into();
                let blocked = submit().await;
                let body = axum::body::to_bytes(blocked.into_body(), 4096).await.unwrap();
                let body: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(body["pending_models"], json!(["test-model"]));
                assert_eq!(body["quotes"], json!([]));
                assert_eq!(rows.lock().await.len(),1);
                rows.lock().await[0]["approved"] = json!(true);
                assert_eq!(submit().await.status(), StatusCode::OK);
                assert_eq!(rows.lock().await.len(),2);
                // Updating wire must not be skipped by dedup; matching wire is deduplicated.
                rows.lock().await[1]["approved"] = json!(true);
                app.config.write().await.offers[0].wire = "responses".into();
                assert_eq!(submit().await.status(), StatusCode::OK);
                assert_eq!(rows.lock().await.len(), 3);
                assert_eq!(submit().await.status(), StatusCode::OK);
                assert_eq!(rows.lock().await.len(), 3);
                server.abort();
            });
        });
    }

    #[test]
    fn completed_response_keeps_items_when_terminal_event_omits_output() {
        let events = [
            json!({"type":"response.output_item.done","output_index":1,"item":{"type":"message","content":[{"type":"output_text","text":"OK"}]}}),
            json!({"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","call_id":"c1","name":"read","arguments":"{}"}}),
            json!({"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":20,"output_tokens":6}}}),
        ];
        let wire = events
            .iter()
            .map(|v| format!("data:{v}\n\n"))
            .collect::<String>();
        let response = buffered_response(wire.as_bytes()).unwrap();
        assert_eq!(response["output"][0]["type"], "function_call");
        assert_eq!(response["output"][1]["content"][0]["text"], "OK");
        assert_eq!(response["usage"]["output_tokens"], 6);
    }

    #[test]
    fn codex_probe_preserves_responses_output_limit_and_normalizes_input() {
        let mut body = json!({"input":"Reply with OK.","max_output_tokens":32,"max_tokens":32,"max_completion_tokens":32,"stream":true,"store":false,"instructions":"rules"});
        prepare_codex_body(&mut body);
        assert_eq!(body["input"][0]["content"][0]["text"], "Reply with OK.");
        assert_eq!(body["input"][0]["role"], "user");
        assert_eq!(body["max_output_tokens"], 32);
        for key in ["max_tokens", "max_completion_tokens"] {
            assert!(body.get(key).is_none());
        }
        assert_eq!(body["stream"], true);
        assert_eq!(body["instructions"], "rules");
        let mut tools = json!({"input":[{"type":"function_call_output","call_id":"c1","output":"result"}],"tools":[{"type":"function","name":"read"}]});
        let before = tools.clone();
        prepare_codex_body(&mut tools);
        assert_eq!(tools, before);
    }

    #[tokio::test]
    async fn local_errors_show_http_status_without_raw_provider_text() {
        let response = upstream_error(
            &json!({"code":"UPSTREAM_4XX","message":"upstream 400","detail":"secret prompt or token"}),
        );
        let bytes = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .unwrap();
        let text = String::from_utf8(bytes.to_vec()).unwrap();
        assert!(text.contains("HTTP 400"));
        assert!(!text.contains("secret"));
    }

    #[test]
    fn codex_launcher_preview_route_returns_no_store_and_masked_command() {
        crate::testenv::with_temp_data_dir("codex-launcher-preview", || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    let app = App::open_for_mode(false).await.unwrap();
                    let project_dir = app.data_dir_path().join("proj");
                    std::fs::create_dir_all(&project_dir).unwrap();

                    let mut headers = HeaderMap::new();
                    headers.insert(
                        axum::http::header::HOST,
                        axum::http::HeaderValue::from_static("127.0.0.1:19701"),
                    );
                    let resp = launcher_codex_preview(
                        State(app.clone()),
                        headers,
                        Json(crate::agy_launcher::AgyLaunchRequest {
                            project_dir: project_dir.display().to_string(),
                            model: Some("gpt-5.4".into()),
                            terminal: None,
                            extra_args: vec!["--search".into()],
                            cross_pool_auto: None,
                            skip_permissions: false,
                        }),
                    )
                    .await;
                    assert_eq!(resp.status(), StatusCode::OK);
                    assert_eq!(
                        resp.headers()
                            .get(axum::http::header::CACHE_CONTROL)
                            .and_then(|v| v.to_str().ok()),
                        Some("no-store")
                    );
                    let bytes = axum::body::to_bytes(resp.into_body(), 8192).await.unwrap();
                    let plan: crate::agy_launcher::AgyLaunchPlan =
                        serde_json::from_slice(&bytes).unwrap();
                    assert_eq!(plan.base_url, "http://127.0.0.1:19701");
                    assert!(plan.shell_command.contains(&app.api_token));
                    assert!(plan.display_command.contains("MODELCAT_API_KEY='••••'"));
                    assert!(!plan.display_command.contains(&app.api_token));
                    assert!(plan.shell_command.contains("model_provider=\"modelcat\""));
                    assert!(plan
                        .shell_command
                        .contains("base_url=\"http://127.0.0.1:19701/v1\""));
                    assert!(plan.shell_command.contains("-m 'gpt-5.4'"));
                });
        });
    }

    #[test]
    fn claude_launcher_preview_route_returns_no_store_and_masked_command() {
        crate::testenv::with_temp_data_dir("claude-launcher-preview", || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    let app = App::open_for_mode(false).await.unwrap();
                    let project_dir = app.data_dir_path().join("proj");
                    std::fs::create_dir_all(&project_dir).unwrap();

                    let mut headers = HeaderMap::new();
                    headers.insert(
                        axum::http::header::HOST,
                        axum::http::HeaderValue::from_static("127.0.0.1:19701"),
                    );
                    let resp = launcher_claude_preview(
                        State(app.clone()),
                        headers,
                        Json(crate::agy_launcher::AgyLaunchRequest {
                            project_dir: project_dir.display().to_string(),
                            model: Some("my/claude-sonnet-4-5".into()),
                            terminal: None,
                            extra_args: vec!["--print".into()],
                            cross_pool_auto: None,
                            skip_permissions: false,
                        }),
                    )
                    .await;
                    assert_eq!(resp.status(), StatusCode::OK);
                    assert_eq!(
                        resp.headers()
                            .get(axum::http::header::CACHE_CONTROL)
                            .and_then(|v| v.to_str().ok()),
                        Some("no-store")
                    );
                    let bytes = axum::body::to_bytes(resp.into_body(), 8192).await.unwrap();
                    let plan: crate::agy_launcher::AgyLaunchPlan =
                        serde_json::from_slice(&bytes).unwrap();
                    assert_eq!(plan.base_url, "http://127.0.0.1:19701/r/my");
                    assert!(plan.shell_command.contains(&app.api_token));
                    assert!(plan
                        .shell_command
                        .contains("env -u ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN="));
                    assert!(plan
                        .shell_command
                        .contains("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1'"));
                    assert!(plan
                        .display_command
                        .contains("env -u ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN='••••'"));
                    assert!(plan
                        .display_command
                        .contains("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1'"));
                    assert!(!plan.display_command.contains(&app.api_token));
                    assert!(plan
                        .shell_command
                        .contains("ANTHROPIC_BASE_URL='http://127.0.0.1:19701/r/my'"));
                    assert!(plan
                        .shell_command
                        .contains("ANTHROPIC_MODEL='claude-sonnet-4-5'"));
                    assert!(plan
                        .shell_command
                        .contains("ANTHROPIC_DEFAULT_HAIKU_MODEL='claude-sonnet-4-5'"));
                    assert!(plan
                        .shell_command
                        .contains("ANTHROPIC_SMALL_FAST_MODEL='claude-sonnet-4-5'"));
                    assert!(plan
                        .shell_command
                        .contains("claude --model 'claude-sonnet-4-5' '--print'"));
                });
        });
    }

    #[test]
    fn launcher_preview_routes_reflect_skip_permissions_across_all_three_tools() {
        crate::testenv::with_temp_data_dir("launcher-preview-skip-perms", || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    let app = App::open_for_mode(false).await.unwrap();
                    let project_dir = app.data_dir_path().join("proj");
                    std::fs::create_dir_all(&project_dir).unwrap();
                    let mut headers = HeaderMap::new();
                    headers.insert(
                        axum::http::header::HOST,
                        axum::http::HeaderValue::from_static("127.0.0.1:19701"),
                    );

                    // Antigravity: OFF vs ON
                    let agy_off_resp = launcher_agy_preview(
                        State(app.clone()),
                        headers.clone(),
                        Json(crate::agy_launcher::AgyLaunchRequest {
                            project_dir: project_dir.display().to_string(),
                            model: Some("gemini-2.5-pro".into()),
                            terminal: None,
                            extra_args: vec![],
                            cross_pool_auto: None,
                            skip_permissions: false,
                        }),
                    )
                    .await;
                    assert_eq!(agy_off_resp.status(), StatusCode::OK);
                    let agy_off: crate::agy_launcher::AgyLaunchPlan = serde_json::from_slice(
                        &axum::body::to_bytes(agy_off_resp.into_body(), 8192).await.unwrap(),
                    )
                    .unwrap();
                    assert!(!agy_off.argv.iter().any(|a| a == "--dangerously-skip-permissions"));
                    assert!(!agy_off.display_command.contains("--dangerously-skip-permissions"));

                    let agy_on_resp = launcher_agy_preview(
                        State(app.clone()),
                        headers.clone(),
                        Json(crate::agy_launcher::AgyLaunchRequest {
                            project_dir: project_dir.display().to_string(),
                            model: Some("gemini-2.5-pro".into()),
                            terminal: None,
                            extra_args: vec![],
                            cross_pool_auto: None,
                            skip_permissions: true,
                        }),
                    )
                    .await;
                    assert_eq!(agy_on_resp.status(), StatusCode::OK);
                    let agy_on: crate::agy_launcher::AgyLaunchPlan = serde_json::from_slice(
                        &axum::body::to_bytes(agy_on_resp.into_body(), 8192).await.unwrap(),
                    )
                    .unwrap();
                    assert!(agy_on.argv.iter().any(|a| a == "--dangerously-skip-permissions"));
                    assert!(agy_on.display_command.contains("--dangerously-skip-permissions"));

                    // Codex: OFF vs ON
                    let codex_on_resp = launcher_codex_preview(
                        State(app.clone()),
                        headers.clone(),
                        Json(crate::agy_launcher::AgyLaunchRequest {
                            project_dir: project_dir.display().to_string(),
                            model: Some("gpt-5.4".into()),
                            terminal: None,
                            extra_args: vec![],
                            cross_pool_auto: None,
                            skip_permissions: true,
                        }),
                    )
                    .await;
                    assert_eq!(codex_on_resp.status(), StatusCode::OK);
                    let codex_on: crate::agy_launcher::AgyLaunchPlan = serde_json::from_slice(
                        &axum::body::to_bytes(codex_on_resp.into_body(), 8192).await.unwrap(),
                    )
                    .unwrap();
                    assert!(codex_on
                        .argv
                        .iter()
                        .any(|a| a == "--dangerously-bypass-approvals-and-sandbox"));
                    assert!(codex_on
                        .display_command
                        .contains("--dangerously-bypass-approvals-and-sandbox"));

                    // Claude Code: ON
                    let claude_on_resp = launcher_claude_preview(
                        State(app.clone()),
                        headers,
                        Json(crate::agy_launcher::AgyLaunchRequest {
                            project_dir: project_dir.display().to_string(),
                            model: Some("claude-sonnet-4-5".into()),
                            terminal: None,
                            extra_args: vec![],
                            cross_pool_auto: None,
                            skip_permissions: true,
                        }),
                    )
                    .await;
                    assert_eq!(claude_on_resp.status(), StatusCode::OK);
                    let claude_on: crate::agy_launcher::AgyLaunchPlan = serde_json::from_slice(
                        &axum::body::to_bytes(claude_on_resp.into_body(), 8192).await.unwrap(),
                    )
                    .unwrap();
                    assert!(claude_on.argv.iter().any(|a| a == "--dangerously-skip-permissions"));
                    assert!(claude_on.display_command.contains("--dangerously-skip-permissions"));
                });
        });
    }

    #[test]
    fn parse_scoped_path_validates_scopes_and_rejects_traversal_or_unknown() {
        use crate::connections::RouteScope;
        assert_eq!(
            parse_scoped_path("/r/my/v1/responses"),
            Ok((RouteScope::My, "/v1/responses"))
        );
        assert_eq!(
            parse_scoped_path("/r/cat/v1/chat/completions"),
            Ok((RouteScope::Cat, "/v1/chat/completions"))
        );
        assert_eq!(
            parse_scoped_path("/r/cat/main/v1/messages"),
            Ok((RouteScope::CatSlug("main".into()), "/v1/messages"))
        );
        assert_eq!(
            parse_scoped_path("/r/cat/main/my/v1/models"),
            Ok((RouteScope::CatSlugMy("main".into()), "/v1/models"))
        );
        assert_eq!(
            parse_scoped_path("/r/pin/conn_1/v1beta/models/gemini-2.5-pro:generateContent"),
            Ok((
                RouteScope::Pin("conn_1".into()),
                "/v1beta/models/gemini-2.5-pro:generateContent"
            ))
        );
        for bad in [
            "/r/pin/../v1/responses",
            "/r/pin/./v1/responses",
            "/r/pin/%2e%2e/v1/responses",
            "/r/pin/a%2Fb/v1/responses",
            "/r/pin/bad$id/v1/responses",
            "/r/cat/../v1/responses",
            "/r/cat/v1/v1/responses",
            "/r/cat/v1beta/v1/responses",
            "/r/cat/my/v1/responses",
        ] {
            assert_eq!(
                parse_scoped_path(bad),
                Err(StatusCode::BAD_REQUEST),
                "expected 400 for malformed scope path {bad}"
            );
        }
        for not_found in [
            "/r/unknown/v1/responses",
            "/r/my/api/status",
            "/r/my/healthz",
            "/r/my/v1/unknown",
            "/r/pin/conn_1/api/status",
            "/v1/responses",
        ] {
            assert_eq!(
                parse_scoped_path(not_found),
                Err(StatusCode::NOT_FOUND),
                "expected 404 for unsupported scoped path {not_found}"
            );
        }
    }

    #[test]
    fn messages_proxy_forwards_anthropic_beta_and_version_headers() {
        crate::testenv::with_temp_data_dir("messages-anthropic-headers", || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    use std::sync::Mutex as StdMutex;
                    use tokio::io::{AsyncReadExt, AsyncWriteExt};

                    let captured: Arc<StdMutex<Vec<String>>> = Arc::new(StdMutex::new(Vec::new()));
                    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                    let addr = listener.local_addr().unwrap();
                    let captured_srv = captured.clone();
                    let server = tokio::spawn(async move {
                        loop {
                            let Ok((mut stream, _)) = listener.accept().await else {
                                break;
                            };
                            let captured_srv = captured_srv.clone();
                            tokio::spawn(async move {
                                let mut buf = vec![0u8; 8192];
                                let n = stream.read(&mut buf).await.unwrap_or(0);
                                let raw = String::from_utf8_lossy(&buf[..n]).into_owned();
                                captured_srv.lock().unwrap().push(raw);
                                let body = r#"{"id":"msg_1","type":"message","role":"assistant","content":[{"type":"text","text":"ok"}]}"#;
                                let resp = format!(
                                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                    body.len(),
                                    body
                                );
                                let _ = stream.write_all(resp.as_bytes()).await;
                                let _ = stream.shutdown().await;
                            });
                        }
                    });

                    let app = App::open_for_mode(false).await.unwrap();
                    let conn_id = "msg-hdr-conn".to_string();
                    let base = format!("http://{addr}/v1/");
                    let conn: crate::connections::Connection = serde_json::from_value(json!({
                        "id": conn_id,
                        "label": "Claude Test",
                        "base": base,
                        "protocol": "messages",
                        "models": ["claude-sonnet-4-5"],
                        "key": "sk-ant-test-key",
                        "network_policy": {
                            "mode": "direct",
                            "strict_egress_lock": false
                        },
                        "enabled": true
                    }))
                    .unwrap();
                    let pinned_id = conn.model_id(0);
                    crate::connections::persist(&[conn]).unwrap();

                    // 1) Pinned /v1/messages forwards custom anthropic-version & anthropic-beta cleanly.
                    let mut headers = HeaderMap::new();
                    headers.insert(
                        "anthropic-version",
                        axum::http::HeaderValue::from_static("2024-10-22"),
                    );
                    headers.insert(
                        "anthropic-beta",
                        axum::http::HeaderValue::from_static(
                            "prompt-caching-2024-07-31,interleaved-thinking-2025-05-14",
                        ),
                    );
                    let resp = local_proxy_with_trace(
                        app.clone(),
                        "/v1/messages".parse().unwrap(),
                        headers.clone(),
                        axum::body::Bytes::from(
                            json!({"model": pinned_id, "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]})
                                .to_string(),
                        ),
                        None,
                    )
                    .await;
                    assert_eq!(resp.status(), StatusCode::OK);

                    // 2) Pooled pool/<model> on /v1/messages forwards the same headers cleanly.
                    let resp_pool = local_proxy_with_trace(
                        app.clone(),
                        "/v1/messages".parse().unwrap(),
                        headers,
                        axum::body::Bytes::from(
                            json!({"model": "pool/claude-sonnet-4-5", "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]})
                                .to_string(),
                        ),
                        None,
                    )
                    .await;
                    assert_eq!(resp_pool.status(), StatusCode::OK);

                    // 3) Omitting anthropic-version falls back to 2023-06-01 (single header).
                    let resp_default = local_proxy_with_trace(
                        app.clone(),
                        "/v1/messages".parse().unwrap(),
                        HeaderMap::new(),
                        axum::body::Bytes::from(
                            json!({"model": "pool/claude-sonnet-4-5", "max_tokens": 16, "messages": [{"role": "user", "content": "hi"}]})
                                .to_string(),
                        ),
                        None,
                    )
                    .await;
                    assert_eq!(resp_default.status(), StatusCode::OK);

                    let seen = captured.lock().unwrap().clone();
                    assert_eq!(seen.len(), 3, "expected 3 upstream hits");
                    for idx in [0, 1] {
                        let lower = seen[idx].to_ascii_lowercase();
                        assert_eq!(
                            lower.matches("anthropic-version:").count(),
                            1,
                            "must send exactly one anthropic-version header: {}",
                            seen[idx]
                        );
                        assert!(lower.contains("anthropic-version: 2024-10-22\r\n"), "req={}", seen[idx]);
                        assert!(
                            lower.contains("anthropic-beta: prompt-caching-2024-07-31,interleaved-thinking-2025-05-14\r\n"),
                            "req={}",
                            seen[idx]
                        );
                    }
                    let lower_def = seen[2].to_ascii_lowercase();
                    assert_eq!(lower_def.matches("anthropic-version:").count(), 1);
                    assert!(lower_def.contains("anthropic-version: 2023-06-01\r\n"));
                    assert!(!lower_def.contains("anthropic-beta:"));

                    server.abort();
                });
        });
    }

    #[test]
    fn save_config_preserves_warmup_when_omitted_and_normalizes_hours() {
        crate::testenv::with_temp_data_dir("save-config-warmup", || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    let app = App::open_for_mode(false).await.unwrap();
                    let resp = save_config(
                        State(app.clone()),
                        Json(json!({
                            "name": "ModelCat",
                            "paused": true,
                            "concurrency": 2,
                            "offers": [],
                            "upstream_proxy": "auto",
                            "proxy_mode": "rules",
                            "claude_api_direct": false,
                            "warmup": { "enabled": true, "hours": [18, 8, 13, 8] }
                        })),
                    )
                    .await;
                    assert_eq!(resp.status(), StatusCode::OK);
                    {
                        let cfg = app.config.read().await;
                        assert!(cfg.warmup.enabled);
                        assert_eq!(cfg.warmup.hours, vec![8, 13, 18]);
                    }
                    // Saving config without `warmup` preserves previously saved warmup config.
                    let resp2 = save_config(
                        State(app.clone()),
                        Json(json!({
                            "name": "Renamed node",
                            "paused": true,
                            "concurrency": 3,
                            "offers": [],
                            "upstream_proxy": "auto",
                            "proxy_mode": "rules",
                            "claude_api_direct": false
                        })),
                    )
                    .await;
                    assert_eq!(resp2.status(), StatusCode::OK);
                    let cfg = app.config.read().await;
                    assert_eq!(cfg.name, "Renamed node");
                    assert!(cfg.warmup.enabled);
                    assert_eq!(cfg.warmup.hours, vec![8, 13, 18]);
                });
        });
    }

    #[test]
    fn save_config_preserves_quota_guard_when_omitted_and_validates_bounds() {
        crate::testenv::with_temp_data_dir("save-config-quota-guard", || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    let app = App::open_for_mode(false).await.unwrap();
                    // Default quota_guard is enabled at 70% / 85% / $20 / unlimited daily tokens.
                    {
                        let cfg = app.config.read().await;
                        assert!(cfg.quota_guard.enabled);
                        assert_eq!(cfg.quota_guard.max_5h_used_percent, 70);
                        assert_eq!(cfg.quota_guard.max_7d_used_percent, 85);
                        assert!((cfg.quota_guard.monthly_subscription_usd - 20.0).abs() < 1e-9);
                        assert_eq!(cfg.quota_guard.daily_max_tokens, 0);
                    }

                    // Explicit update persists custom quota_guard values including daily_max_tokens.
                    let resp = save_config(
                        State(app.clone()),
                        Json(json!({
                            "name": "ModelCat",
                            "paused": true,
                            "concurrency": 2,
                            "offers": [],
                            "upstream_proxy": "auto",
                            "proxy_mode": "rules",
                            "claude_api_direct": false,
                            "quota_guard": {
                                "enabled": true,
                                "max_5h_used_percent": 65,
                                "max_7d_used_percent": 80,
                                "monthly_subscription_usd": 200.0,
                                "daily_max_tokens": 5_000_000
                            }
                        })),
                    )
                    .await;
                    assert_eq!(resp.status(), StatusCode::OK);

                    // Saving config without `quota_guard` preserves previously saved settings.
                    let resp2 = save_config(
                        State(app.clone()),
                        Json(json!({
                            "name": "Updated node",
                            "paused": true,
                            "concurrency": 3,
                            "offers": [],
                            "upstream_proxy": "auto",
                            "proxy_mode": "rules",
                            "claude_api_direct": false
                        })),
                    )
                    .await;
                    assert_eq!(resp2.status(), StatusCode::OK);
                    {
                        let cfg = app.config.read().await;
                        assert_eq!(cfg.name, "Updated node");
                        assert!(cfg.quota_guard.enabled);
                        assert_eq!(cfg.quota_guard.max_5h_used_percent, 65);
                        assert_eq!(cfg.quota_guard.max_7d_used_percent, 80);
                        assert!((cfg.quota_guard.monthly_subscription_usd - 200.0).abs() < 1e-9);
                        assert_eq!(cfg.quota_guard.daily_max_tokens, 5_000_000);
                    }

                    // Saving `quota_guard` without `daily_max_tokens` also preserves `daily_max_tokens`.
                    let resp3 = save_config(
                        State(app.clone()),
                        Json(json!({
                            "name": "Updated node",
                            "paused": true,
                            "concurrency": 3,
                            "offers": [],
                            "upstream_proxy": "auto",
                            "proxy_mode": "rules",
                            "claude_api_direct": false,
                            "quota_guard": {
                                "enabled": true,
                                "max_5h_used_percent": 68,
                                "max_7d_used_percent": 82,
                                "monthly_subscription_usd": 200.0
                            }
                        })),
                    )
                    .await;
                    assert_eq!(resp3.status(), StatusCode::OK);
                    {
                        let cfg = app.config.read().await;
                        assert_eq!(cfg.quota_guard.max_5h_used_percent, 68);
                        assert_eq!(cfg.quota_guard.daily_max_tokens, 5_000_000);
                    }

                    // Out-of-bounds values are rejected (both 5h% and daily_max_tokens > 100B).
                    let bad = save_config(
                        State(app.clone()),
                        Json(json!({
                            "name": "Updated node",
                            "paused": true,
                            "concurrency": 3,
                            "offers": [],
                            "upstream_proxy": "auto",
                            "proxy_mode": "rules",
                            "claude_api_direct": false,
                            "quota_guard": {
                                "enabled": true,
                                "max_5h_used_percent": 5,
                                "max_7d_used_percent": 80,
                                "monthly_subscription_usd": 20.0
                            }
                        })),
                    )
                    .await;
                    assert_eq!(bad.status(), StatusCode::BAD_REQUEST);

                    let bad_cap = save_config(
                        State(app.clone()),
                        Json(json!({
                            "name": "Updated node",
                            "paused": true,
                            "concurrency": 3,
                            "offers": [],
                            "upstream_proxy": "auto",
                            "proxy_mode": "rules",
                            "claude_api_direct": false,
                            "quota_guard": {
                                "enabled": true,
                                "max_5h_used_percent": 70,
                                "max_7d_used_percent": 85,
                                "monthly_subscription_usd": 20.0,
                                "daily_max_tokens": 100_000_000_001u64
                            }
                        })),
                    )
                    .await;
                    assert_eq!(bad_cap.status(), StatusCode::BAD_REQUEST);
                });
        });
    }

    #[test]
    fn cat_relay_check_and_profile_fail_closed_immediately_on_503() {
        use futures_util::{SinkExt, StreamExt};
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
        use tokio::net::TcpListener;

        struct RestoreEnv {
            prev_canary: Option<std::ffi::OsString>,
            prev_disable: Option<std::ffi::OsString>,
        }
        impl Drop for RestoreEnv {
            fn drop(&mut self) {
                match &self.prev_canary {
                    Some(v) => std::env::set_var("MODELCAT_CANARY_URL", v),
                    None => std::env::remove_var("MODELCAT_CANARY_URL"),
                }
                match &self.prev_disable {
                    Some(v) => std::env::set_var("MODELCAT_DISABLE_ANYTLS", v),
                    None => std::env::remove_var("MODELCAT_DISABLE_ANYTLS"),
                }
            }
        }

        crate::testenv::with_temp_data_dir("cat-relay-fail-closed-503", || {
            let _env_guard = RestoreEnv {
                prev_canary: std::env::var_os("MODELCAT_CANARY_URL"),
                prev_disable: std::env::var_os("MODELCAT_DISABLE_ANYTLS"),
            };
            std::env::set_var(
                "MODELCAT_CANARY_URL",
                "http://canary.fixture.invalid/cdn-cgi/trace",
            );
            std::env::remove_var("MODELCAT_DISABLE_ANYTLS");

            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    let offline = Arc::new(AtomicBool::new(false));
                    let profile_hits = Arc::new(AtomicUsize::new(0));
                    let tunnel_hits = Arc::new(AtomicUsize::new(0));

                    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
                    let gw_addr = listener.local_addr().unwrap();

                    let offline_srv = Arc::clone(&offline);
                    let profile_hits_srv = Arc::clone(&profile_hits);
                    let tunnel_hits_srv = Arc::clone(&tunnel_hits);

                    let gw_server = tokio::spawn(async move {
                        use tokio::io::{AsyncReadExt, AsyncWriteExt};
                        use tokio_tungstenite::tungstenite::Message as WsMsg;

                        loop {
                            let Ok((mut stream, _)) = listener.accept().await else {
                                break;
                            };
                            let offline_srv = Arc::clone(&offline_srv);
                            let profile_hits_srv = Arc::clone(&profile_hits_srv);
                            let tunnel_hits_srv = Arc::clone(&tunnel_hits_srv);
                            tokio::spawn(async move {
                                let mut peek_buf = [0u8; 512];
                                let Ok(n) = stream.peek(&mut peek_buf).await else {
                                    return;
                                };
                                let head = String::from_utf8_lossy(&peek_buf[..n]);
                                if head.starts_with("GET /market/api/egress/profile") {
                                    let mut req_buf = [0u8; 4096];
                                    let _ = stream.read(&mut req_buf).await;
                                    profile_hits_srv.fetch_add(1, Ordering::SeqCst);
                                    let (status_line, body) = if offline_srv.load(Ordering::SeqCst)
                                    {
                                        (
                                            "HTTP/1.1 503 Service Unavailable",
                                            r#"{"error":{"code":"egress_node_unavailable","message":"KR node offline"}}"#,
                                        )
                                    } else {
                                        (
                                            "HTTP/1.1 200 OK",
                                            r#"{"mode":"wss_relay","fallback_wss_relay":true}"#,
                                        )
                                    };
                                    let resp = format!(
                                        "{status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                        body.len(),
                                        body
                                    );
                                    let _ = stream.write_all(resp.as_bytes()).await;
                                    let _ = stream.shutdown().await;
                                } else if head.starts_with("GET /market/relay/tunnel") {
                                    tunnel_hits_srv.fetch_add(1, Ordering::SeqCst);
                                    let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await
                                    else {
                                        return;
                                    };
                                    let _ = ws.next().await;
                                    let trace = "fl=10f1\nip=198.51.100.77\nloc=KR\n";
                                    let http_resp = format!(
                                        "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                        trace.len(),
                                        trace
                                    );
                                    let _ = ws.send(WsMsg::Binary(http_resp.into_bytes())).await;
                                    let _ = ws.send(WsMsg::Close(None)).await;
                                }
                            });
                        }
                    });

                    let app = App::open_for_mode(false).await.unwrap();
                    let gw_url = format!("http://{gw_addr}");
                    let save_resp = save_cat_relay_config(
                        State(app.clone()),
                        Json(CatRelayConfigUpdate {
                            gateway_url: Some(gw_url.clone()),
                            api_key: Some("sk-test-relay-key-123456".into()),
                            clear_api_key: false,
                        }),
                    )
                    .await;
                    assert_eq!(save_resp.status(), StatusCode::OK);

                    // 1) Initial check succeeds via wss_relay and warms bridge + canary caches.
                    let resp1 = cat_relay_check(
                        State(app.clone()),
                        Some(Json(CatRelayCheckInput {
                            region: Some("kr".into()),
                            seat_id: None,
                            gateway_url: None,
                        })),
                    )
                    .await;
                    let body1: Value = serde_json::from_slice(
                        &axum::body::to_bytes(resp1.into_body(), 16384).await.unwrap(),
                    )
                    .unwrap();
                    assert_eq!(body1["ok"], true, "body1={body1}");
                    assert_eq!(body1["mode"], "wss_relay");
                    assert_eq!(body1["egress_ip"], "198.51.100.77");
                    assert_eq!(body1["egress_loc"], "KR");
                    assert_eq!(app.cat_relays.active_bridge_count(), 1);
                    assert_eq!(profile_hits.load(Ordering::SeqCst), 1);
                    assert_eq!(tunnel_hits.load(Ordering::SeqCst), 1);

                    // 2) Second immediate check while online still bypasses both 60s profile & 30s canary caches.
                    let resp2 = cat_relay_check(
                        State(app.clone()),
                        Some(Json(CatRelayCheckInput {
                            region: Some("kr".into()),
                            seat_id: None,
                            gateway_url: None,
                        })),
                    )
                    .await;
                    let body2: Value = serde_json::from_slice(
                        &axum::body::to_bytes(resp2.into_body(), 16384).await.unwrap(),
                    )
                    .unwrap();
                    assert_eq!(body2["ok"], true, "body2={body2}");
                    assert_eq!(profile_hits.load(Ordering::SeqCst), 2);
                    assert_eq!(tunnel_hits.load(Ordering::SeqCst), 2);

                    // 3) Gateway switches to 503 -> immediate POST /api/cat-relay/check (0s!) fails closed & evicts bridge!
                    offline.store(true, Ordering::SeqCst);
                    let resp3 = cat_relay_check(
                        State(app.clone()),
                        Some(Json(CatRelayCheckInput {
                            region: Some("kr".into()),
                            seat_id: None,
                            gateway_url: None,
                        })),
                    )
                    .await;
                    let body3: Value = serde_json::from_slice(
                        &axum::body::to_bytes(resp3.into_body(), 16384).await.unwrap(),
                    )
                    .unwrap();
                    assert_eq!(body3["ok"], false, "503 must immediately return ok:false: {body3}");
                    assert!(
                        body3["error"]
                            .as_str()
                            .unwrap_or("")
                            .contains("egress_node_unavailable"),
                        "body3={body3}"
                    );
                    assert_eq!(
                        app.cat_relays.active_bridge_count(),
                        0,
                        "cached bridge must be evicted immediately on 503 check"
                    );

                    // 4) Re-warm bridge while online, then switch to 503 and call GET /api/cat-relay/profile -> evicts bridge immediately!
                    offline.store(false, Ordering::SeqCst);
                    let resp4 = cat_relay_check(
                        State(app.clone()),
                        Some(Json(CatRelayCheckInput {
                            region: Some("kr".into()),
                            seat_id: None,
                            gateway_url: None,
                        })),
                    )
                    .await;
                    let body4: Value = serde_json::from_slice(
                        &axum::body::to_bytes(resp4.into_body(), 16384).await.unwrap(),
                    )
                    .unwrap();
                    assert_eq!(body4["ok"], true, "re-warm failed: {body4}");
                    assert_eq!(app.cat_relays.active_bridge_count(), 1);

                    offline.store(true, Ordering::SeqCst);
                    let prof_resp = cat_relay_profile(
                        State(app.clone()),
                        Query(CatRelayProfileQuery {
                            region: Some("kr".into()),
                            ..Default::default()
                        }),
                    )
                    .await;
                    let prof_body: Value = serde_json::from_slice(
                        &axum::body::to_bytes(prof_resp.into_body(), 16384)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(prof_body["ok"], false, "prof_body={prof_body}");
                    assert_eq!(prof_body["mode"], "offline");
                    assert_eq!(
                        app.cat_relays.active_bridge_count(),
                        0,
                        "GET /api/cat-relay/profile 503 must evict cached bridge immediately"
                    );

                    app.shutdown_cat_relays();
                    gw_server.abort();
                });
        });
    }

    #[test]
    fn cat_relay_profile_and_check_surface_403_seat_forbidden_and_telemetry() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::net::TcpListener;

        crate::testenv::with_temp_data_dir("cat-relay-403-seat-policy", || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    // 0 = 200 anytls with telemetry, 1 = 403 suspended_quota, 2 = 401 unauthorized
                    let mode_stage = Arc::new(AtomicUsize::new(0));
                    let seen_queries = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
                    let stage_srv = Arc::clone(&mode_stage);
                    let queries_srv = Arc::clone(&seen_queries);

                    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
                    let gw_addr = listener.local_addr().unwrap();

                    let gw_server = tokio::spawn(async move {
                        let mock = Router::new().route(
                            "/market/api/egress/profile",
                            get(move |uri: Uri| {
                                let stage_srv = Arc::clone(&stage_srv);
                                let queries_srv = Arc::clone(&queries_srv);
                                async move {
                                    queries_srv
                                        .lock()
                                        .unwrap()
                                        .push(uri.query().unwrap_or("").to_owned());
                                    match stage_srv.load(Ordering::SeqCst) {
                                        0 => (
                                            StatusCode::OK,
                                            Json(json!({
                                                "mode": "anytls",
                                                "seat_id": "es_paid_7",
                                                "node_id": "en_jp_1",
                                                "region": "jp",
                                                "ip_type": "residential",
                                                "tier": "shared",
                                                "node_status": "online",
                                                "quota_bytes": 107_374_182_400_i64,
                                                "bonus_quota_bytes": 10_737_418_240_i64,
                                                "used_bytes": 13_314_398_618_i64,
                                                "bandwidth_mbps": 100,
                                                "expires_at": "2027-01-08T00:00:00Z",
                                                "seat_status": "active",
                                                "provisioned": true,
                                                "anytls": {
                                                    "server": "jp.example.net",
                                                    "server_port": 8443,
                                                    "sni": "jp.example.net",
                                                    "username": "seat_paid_7",
                                                    "password": "SECRET_SHOULD_NEVER_LEAK",
                                                    "insecure": false
                                                },
                                                "fallback_wss_relay": false
                                            })),
                                        ),
                                        1 => (
                                            StatusCode::FORBIDDEN,
                                            Json(json!({
                                                "error": "流量已用尽，请购买加油包或等待下月重置",
                                                "code": "suspended_quota"
                                            })),
                                        ),
                                        _ => (
                                            StatusCode::UNAUTHORIZED,
                                            Json(json!({
                                                "error": {
                                                    "code": "unauthorized",
                                                    "message": "invalid api key"
                                                }
                                            })),
                                        ),
                                    }
                                }
                            }),
                        );
                        axum::serve(listener, mock).await.unwrap();
                    });

                    let app = App::open_for_mode(false).await.unwrap();
                    let gw_url = format!("http://{gw_addr}");
                    let save_resp = save_cat_relay_config(
                        State(app.clone()),
                        Json(CatRelayConfigUpdate {
                            gateway_url: Some(gw_url.clone()),
                            api_key: Some("sk-test-seat-policy-123456".into()),
                            clear_api_key: false,
                        }),
                    )
                    .await;
                    assert_eq!(save_resp.status(), StatusCode::OK);

                    // 1) Profile 200 passes through telemetry fields & forwards ?seat_id= without leaking password.
                    let prof_ok = cat_relay_profile(
                        State(app.clone()),
                        Query(CatRelayProfileQuery {
                            region: Some("jp".into()),
                            seat_id: Some("es_paid_7".into()),
                            ..Default::default()
                        }),
                    )
                    .await;
                    let prof_ok_bytes = axum::body::to_bytes(prof_ok.into_body(), 16384)
                        .await
                        .unwrap();
                    let prof_ok_text = String::from_utf8_lossy(&prof_ok_bytes);
                    assert!(!prof_ok_text.contains("SECRET_SHOULD_NEVER_LEAK"));
                    let prof_ok_json: Value = serde_json::from_slice(&prof_ok_bytes).unwrap();
                    assert_eq!(prof_ok_json["ok"], true);
                    assert_eq!(prof_ok_json["mode"], "anytls");
                    assert_eq!(prof_ok_json["tier"], "shared");
                    assert_eq!(prof_ok_json["quota_bytes"], 107_374_182_400_i64);
                    assert_eq!(prof_ok_json["bonus_quota_bytes"], 10_737_418_240_i64);
                    assert_eq!(prof_ok_json["used_bytes"], 13_314_398_618_i64);
                    assert_eq!(prof_ok_json["bandwidth_mbps"], 100);
                    assert_eq!(prof_ok_json["expires_at"], "2027-01-08T00:00:00Z");
                    assert_eq!(prof_ok_json["seat_status"], "active");
                    assert_eq!(prof_ok_json["provisioned"], true);
                    assert_eq!(
                        seen_queries.lock().unwrap().last().map(String::as_str),
                        Some("region=jp&seat_id=es_paid_7")
                    );

                    // Warm a WSS bridge to prove region-scoped 403 evicts cached bridges immediately
                    // while seat_id-scoped 403 does not disconnect unrelated healthy bridges!
                    let _ = app
                        .cat_relays
                        .ensure_wss_proxy(&gw_url, "sk-test-seat-policy-123456", Some("jp"), None)
                        .await
                        .unwrap();
                    assert_eq!(app.cat_relays.active_bridge_count(), 1);

                    // 2a) seat_id-scoped 403 returns mode="suspended" without evicting unrelated region bridge.
                    mode_stage.store(1, Ordering::SeqCst);
                    let prof_403_seat = cat_relay_profile(
                        State(app.clone()),
                        Query(CatRelayProfileQuery {
                            region: Some("jp".into()),
                            seat_id: Some("es_paid_7".into()),
                            ..Default::default()
                        }),
                    )
                    .await;
                    let prof_403_seat_json: Value = serde_json::from_slice(
                        &axum::body::to_bytes(prof_403_seat.into_body(), 16384)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(prof_403_seat_json["ok"], false);
                    assert_eq!(prof_403_seat_json["mode"], "suspended");
                    assert_eq!(prof_403_seat_json["error_code"], "suspended_quota");
                    assert_eq!(
                        prof_403_seat_json["error"],
                        "流量已用尽，请购买加油包或等待下月重置"
                    );
                    assert_eq!(app.cat_relays.active_bridge_count(), 1);

                    // 2b) region-scoped 403 on GET /api/cat-relay/profile evicts cached region bridge immediately.
                    let prof_403 = cat_relay_profile(
                        State(app.clone()),
                        Query(CatRelayProfileQuery {
                            region: Some("jp".into()),
                            ..Default::default()
                        }),
                    )
                    .await;
                    let prof_403_json: Value = serde_json::from_slice(
                        &axum::body::to_bytes(prof_403.into_body(), 16384)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(prof_403_json["ok"], false);
                    assert_eq!(prof_403_json["mode"], "suspended");
                    assert_eq!(prof_403_json["error_code"], "suspended_quota");
                    assert_eq!(
                        prof_403_json["error"],
                        "流量已用尽，请购买加油包或等待下月重置"
                    );
                    assert_eq!(app.cat_relays.active_bridge_count(), 0);

                    // 3) 403 on POST /api/cat-relay/check -> mode="suspended", exact Chinese message, forwards seat_id.
                    let chk_403 = cat_relay_check(
                        State(app.clone()),
                        Some(Json(CatRelayCheckInput {
                            region: Some("jp".into()),
                            seat_id: Some("es_paid_7".into()),
                            gateway_url: None,
                        })),
                    )
                    .await;
                    let chk_403_json: Value = serde_json::from_slice(
                        &axum::body::to_bytes(chk_403.into_body(), 16384)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(chk_403_json["ok"], false);
                    assert_eq!(chk_403_json["mode"], "suspended");
                    assert_eq!(chk_403_json["error_code"], "suspended_quota");
                    assert_eq!(
                        chk_403_json["error"],
                        "流量已用尽，请购买加油包或等待下月重置"
                    );
                    assert_eq!(app.cat_relays.active_bridge_count(), 0);

                    // 4) 401 on GET /api/cat-relay/profile -> mode="error" with API key auth guidance.
                    mode_stage.store(2, Ordering::SeqCst);
                    let prof_401 = cat_relay_profile(
                        State(app.clone()),
                        Query(CatRelayProfileQuery {
                            region: Some("jp".into()),
                            ..Default::default()
                        }),
                    )
                    .await;
                    let prof_401_json: Value = serde_json::from_slice(
                        &axum::body::to_bytes(prof_401.into_body(), 16384)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(prof_401_json["ok"], false);
                    assert_eq!(prof_401_json["mode"], "error");
                    assert!(
                        prof_401_json["error"]
                            .as_str()
                            .unwrap_or("")
                            .contains("API Key"),
                        "401 should guide user to check API Key: {prof_401_json}"
                    );

                    app.shutdown_cat_relays();
                    gw_server.abort();
                });
        });
    }

    #[test]
    fn cat_relay_profile_fresh_bypasses_cache_and_returns_live_traffic_updates() {
        use axum::routing::get as axum_get;
        use std::sync::atomic::{AtomicU64, Ordering};

        crate::testenv::with_temp_data_dir("modelcat-cat-relay-profile-fresh", || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    let used_counter = Arc::new(AtomicU64::new(128_849_019)); // ~0.12 GiB
                    let seen_cache_headers = Arc::new(std::sync::Mutex::new(Vec::<Option<String>>::new()));
                    let used_c = Arc::clone(&used_counter);
                    let seen_h = Arc::clone(&seen_cache_headers);

                    let gw_app = Router::new().route(
                        "/market/api/egress/profile",
                        axum_get(move |headers: axum::http::HeaderMap| {
                            let used_c = Arc::clone(&used_c);
                            let seen_h = Arc::clone(&seen_h);
                            async move {
                                let cc = headers
                                    .get(axum::http::header::CACHE_CONTROL)
                                    .and_then(|v| v.to_str().ok())
                                    .map(str::to_owned);
                                seen_h.lock().unwrap().push(cc);
                                let used = used_c.load(Ordering::SeqCst);
                                (
                                    StatusCode::OK,
                                    Json(json!({
                                        "mode": "anytls",
                                        "seat_id": "es_live_1",
                                        "node_id": "en_live_1",
                                        "region": "jp",
                                        "ip_type": "isp",
                                        "tier": "shared",
                                        "node_status": "online",
                                        "quota_bytes": 107_374_182_400_i64,
                                        "bonus_quota_bytes": 0_i64,
                                        "used_bytes": used,
                                        "bandwidth_mbps": 100,
                                        "expires_at": "2027-01-09T00:00:00Z",
                                        "seat_status": "active",
                                        "provisioned": true,
                                        "anytls": {
                                            "server": "jp.example.net",
                                            "server_port": 8443,
                                            "sni": "jp.example.net",
                                            "username": "u_live",
                                            "password": "SECRET_LIVE_NEVER_LEAK",
                                            "insecure": false
                                        },
                                        "rules": { "ai_processes": [], "ai_domains": [] },
                                        "fallback_wss_relay": false
                                    })),
                                )
                            }
                        }),
                    );
                    let gw_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                    let gw_addr = gw_listener.local_addr().unwrap();
                    let gw_url = format!("http://{gw_addr}");
                    let gw_server = tokio::spawn(async move {
                        let _ = axum::serve(gw_listener, gw_app).await;
                    });

                    let app = App::open_for_mode(false).await.unwrap();
                    {
                        let mut cfg = app.config.write().await;
                        cfg.cat_relay.gateway_url = gw_url.clone();
                    }
                    keychain::set(
                        crate::cat_relay::CAT_RELAY_GLOBAL_KEY_REF,
                        "sk-test-live-traffic-123456",
                    )
                    .unwrap();

                    // First poll without fresh -> returns Cache-Control: no-store to client and initial used_bytes.
                    let resp1 = cat_relay_profile(
                        State(app.clone()),
                        Query(CatRelayProfileQuery::default()),
                    )
                    .await;
                    assert_eq!(
                        resp1
                            .headers()
                            .get(axum::http::header::CACHE_CONTROL)
                            .and_then(|v| v.to_str().ok()),
                        Some("no-store")
                    );
                    let body1: Value = serde_json::from_slice(
                        &axum::body::to_bytes(resp1.into_body(), 16384).await.unwrap(),
                    )
                    .unwrap();
                    assert_eq!(body1["used_bytes"], 128_849_019);
                    assert_eq!(body1["quota_bytes"], 107_374_182_400_i64);
                    assert_eq!(body1["bandwidth_mbps"], 100);
                    assert_eq!(body1["expires_at"], "2027-01-09T00:00:00Z");

                    // Second poll with fresh=true -> forwards Cache-Control: no-cache upstream & pulls updated used_bytes.
                    used_counter.store(13_314_398_618, Ordering::SeqCst); // ~12.4 GiB
                    let resp2 = cat_relay_profile(
                        State(app.clone()),
                        Query(CatRelayProfileQuery {
                            fresh: Some("true".into()),
                            ..Default::default()
                        }),
                    )
                    .await;
                    assert_eq!(
                        resp2
                            .headers()
                            .get(axum::http::header::CACHE_CONTROL)
                            .and_then(|v| v.to_str().ok()),
                        Some("no-store")
                    );
                    let body2: Value = serde_json::from_slice(
                        &axum::body::to_bytes(resp2.into_body(), 16384).await.unwrap(),
                    )
                    .unwrap();
                    assert_eq!(body2["used_bytes"], 13_314_398_618_i64);
                    assert_eq!(body2["bonus_quota_bytes"], 0);

                    let headers_log = seen_cache_headers.lock().unwrap().clone();
                    assert_eq!(headers_log.len(), 2);
                    assert_eq!(headers_log[0], None);
                    assert_eq!(headers_log[1].as_deref(), Some("no-cache"));

                    app.shutdown_cat_relays();
                    gw_server.abort();
                });
        });
    }

    #[test]
    fn update_routes_enforce_auth_and_single_flight_conflict() {
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt;

        crate::testenv::with_temp_data_dir("modelcat-update-http", || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    let app = App::open_for_mode(false).await.unwrap();
                    let router = router(Arc::clone(&app));

                    // Unauthenticated GET /api/update/check -> 401
                    let unauth = router
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri("/api/update/check")
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

                    // Invalid JSON body -> 400 Bad Request
                    let bad_json = router
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/update/apply")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from("{not-json"))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(bad_json.status(), StatusCode::BAD_REQUEST);

                    // Concurrent POST /api/update/apply while lock held -> 409 Conflict
                    let _guard = app.updater.try_begin_apply().unwrap();
                    let conflict = router
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/update/apply")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(conflict.status(), StatusCode::CONFLICT);
                    let body: Value = serde_json::from_slice(
                        &axum::body::to_bytes(conflict.into_body(), 4096)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(body["error"], "正在下载并安装更新，请稍候");
                });
        });
    }

    #[test]
    fn save_cat_relay_config_auto_provisions_single_default_cat_platform_connection() {
        use axum::routing::get;
        use axum::Router;

        crate::testenv::with_temp_data_dir("cat-relay-auto-provision", || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    let gw_router = Router::new().route(
                        "/market/api/buyer/models",
                        get(|| async {
                            Json(json!({
                                "currency": "USD",
                                "models": [
                                    {
                                        "route_id": "market:gpt-5.4:responses",
                                        "model": "gpt-5.4",
                                        "invoke_model": "gpt-5.4",
                                        "wire": "responses",
                                        "source": "market_paid",
                                        "online": true,
                                        "available": true,
                                        "ask_input_micros_per_m": 2_000_000,
                                        "ask_output_micros_per_m": 8_000_000
                                    }
                                ]
                            }))
                        }),
                    );
                    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                    let gw_url = format!("http://{}", listener.local_addr().unwrap());
                    let gw_server = tokio::spawn(async move {
                        let _ = axum::serve(listener, gw_router).await;
                    });

                    let app = App::open_for_mode(false).await.unwrap();
                    assert!(
                        connections::saved().unwrap().is_empty(),
                        "expected 0 connections initially"
                    );

                    // 1) Saving a new global CAT API Key when 0 cat_platform connections exist auto-creates 1 default connection.
                    let resp1 = save_cat_relay_config(
                        State(app.clone()),
                        Json(CatRelayConfigUpdate {
                            gateway_url: Some(gw_url.clone()),
                            api_key: Some("sk-auto-provision-test-1".into()),
                            clear_api_key: false,
                        }),
                    )
                    .await;
                    assert_eq!(resp1.status(), StatusCode::OK);

                    let saved_after_1 = connections::saved().unwrap();
                    let cat_conns_1: Vec<_> = saved_after_1
                        .iter()
                        .filter(|c| c.protocol == connections::Protocol::CatPlatform)
                        .collect();
                    assert_eq!(
                        cat_conns_1.len(),
                        1,
                        "saving global CAT key must auto-create exactly 1 CAT 平台 connection"
                    );
                    assert_eq!(cat_conns_1[0].label, "CAT 平台");
                    assert_eq!(cat_conns_1[0].base, gw_url);
                    assert_eq!(cat_conns_1[0].cat_key_mode, connections::CatKeyMode::Global);
                    assert!(cat_conns_1[0].enabled);
                    let first_id = cat_conns_1[0].id.clone();

                    // Best-effort background refresh populates models shortly after.
                    for _ in 0..20 {
                        let current = connections::find_by_id(&first_id).unwrap();
                        if !current.cat_models.is_empty() {
                            break;
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
                    }
                    let refreshed = connections::find_by_id(&first_id).unwrap();
                    assert_eq!(
                        refreshed.models,
                        vec!["gpt-5.4".to_owned()],
                        "background refresh should populate discovered CAT models"
                    );

                    // 2) Saving again (rotating key) MUST NOT create duplicates.
                    let resp2 = save_cat_relay_config(
                        State(app.clone()),
                        Json(CatRelayConfigUpdate {
                            gateway_url: Some(gw_url.clone()),
                            api_key: Some("sk-auto-provision-test-2".into()),
                            clear_api_key: false,
                        }),
                    )
                    .await;
                    assert_eq!(resp2.status(), StatusCode::OK);
                    let cat_conns_2: Vec<_> = connections::saved()
                        .unwrap()
                        .into_iter()
                        .filter(|c| c.protocol == connections::Protocol::CatPlatform)
                        .collect();
                    assert_eq!(cat_conns_2.len(), 1, "re-saving global key must NOT duplicate CAT 平台");
                    assert_eq!(cat_conns_2[0].id, first_id);

                    // 3) If user removes the CAT connection and saves unrelated settings without api_key, do NOT recreate it.
                    connections::persist(&[]).unwrap();
                    let resp3 = save_cat_relay_config(
                        State(app.clone()),
                        Json(CatRelayConfigUpdate {
                            gateway_url: Some(gw_url.clone()),
                            api_key: None,
                            clear_api_key: false,
                        }),
                    )
                    .await;
                    assert_eq!(resp3.status(), StatusCode::OK);
                    assert!(
                        connections::saved().unwrap().is_empty(),
                        "saving without api_key must NOT recreate a manually deleted CAT 平台 connection"
                    );

                    // 4) Even if the gateway is unreachable, saving a new key STILL succeeds and persists the default CAT connection!
                    gw_server.abort();
                    let unreachable_gw = "http://127.0.0.1:1";
                    let resp4 = save_cat_relay_config(
                        State(app.clone()),
                        Json(CatRelayConfigUpdate {
                            gateway_url: Some(unreachable_gw.into()),
                            api_key: Some("sk-auto-provision-offline".into()),
                            clear_api_key: false,
                        }),
                    )
                    .await;
                    assert_eq!(resp4.status(), StatusCode::OK);
                    let cat_conns_4: Vec<_> = connections::saved()
                        .unwrap()
                        .into_iter()
                        .filter(|c| c.protocol == connections::Protocol::CatPlatform)
                        .collect();
                    assert_eq!(cat_conns_4.len(), 1);
                    assert_eq!(cat_conns_4[0].label, "CAT 平台");
                    assert_eq!(cat_conns_4[0].base, unreachable_gw);
                    assert_eq!(cat_conns_4[0].cat_key_mode, connections::CatKeyMode::Global);
                });
        });
    }

    #[test]
    fn embedded_terminal_routes_enforce_auth_origin_proxy_fail_closed_and_live_ws() {
        use axum::body::Body;
        use axum::http::Request;
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message as TWsMsg};
        use tower::ServiceExt;

        crate::testenv::with_temp_data_dir("embedded-terminal-http-ws", || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    let app = App::open_for_mode(false).await.unwrap();
                    let project_dir = app.data_dir_path().join("term-proj");
                    std::fs::create_dir_all(&project_dir).unwrap();
                    let r = router(Arc::clone(&app));

                    // 1) Vendored xterm.js assets + terminal.js served offline with 200 OK.
                    for asset in [
                        "/terminal.js",
                        "/vendor/xterm/xterm.js",
                        "/vendor/xterm/xterm.css",
                        "/vendor/xterm/addon-fit.js",
                        "/vendor/xterm/addon-web-links.js",
                    ] {
                        let resp = r
                            .clone()
                            .oneshot(Request::builder().uri(asset).body(Body::empty()).unwrap())
                            .await
                            .unwrap();
                        assert_eq!(resp.status(), StatusCode::OK, "asset {asset} failed");
                    }

                    // 2) Unauthenticated /api/terminal/sessions -> 401
                    let unauth = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri("/api/terminal/sessions")
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

                    // 2b) Non-loopback Host & forwarded requests rejected with 403!
                    let remote_host = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri("/api/terminal/sessions")
                                .header("host", "remote.example.com:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(remote_host.status(), StatusCode::FORBIDDEN);

                    let forwarded = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri("/api/terminal/sessions")
                                .header("host", "127.0.0.1:19701")
                                .header("x-forwarded-for", "203.0.113.5")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(forwarded.status(), StatusCode::FORBIDDEN);

                    // 3) proxy_enabled: true when no local proxy is running -> 400 fail-closed!
                    let proxy_fail = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/sessions")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({
                                        "tool": "shell",
                                        "cwd": project_dir.display().to_string(),
                                        "proxy_enabled": true
                                    })
                                    .to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(proxy_fail.status(), StatusCode::BAD_REQUEST);
                    let pf_body: Value = serde_json::from_slice(
                        &axum::body::to_bytes(proxy_fail.into_body(), 8192).await.unwrap(),
                    )
                    .unwrap();
                    assert!(
                        pf_body["error"]
                            .as_str()
                            .unwrap_or("")
                            .contains("固定出口 IP"),
                        "pf_body={pf_body}"
                    );

                    // 4) Create live shell session via REST API.
                    let create_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/sessions")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({
                                        "tool": "shell",
                                        "cwd": project_dir.display().to_string(),
                                        "proxy_enabled": false,
                                        "cols": 100,
                                        "rows": 30
                                    })
                                    .to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(create_resp.status(), StatusCode::CREATED);
                    let created: Value = serde_json::from_slice(
                        &axum::body::to_bytes(create_resp.into_body(), 8192).await.unwrap(),
                    )
                    .unwrap();
                    let sid = created["id"].as_str().unwrap().to_owned();
                    assert_eq!(created["tool_kind"], "shell");
                    assert_eq!(created["status"], "running");

                    // 5) WS Origin security: cross-origin rejected with 403 BEFORE auth/upgrade.
                    let evil_origin = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!("/api/terminal/sessions/{sid}/ws"))
                                .header("host", "127.0.0.1:19701")
                                .header("origin", "https://evil.example.com")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(evil_origin.status(), StatusCode::FORBIDDEN);

                    // 6) WS auth security: allowed origin without token/ticket -> 401.
                    let ws_unauth = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!("/api/terminal/sessions/{sid}/ws"))
                                .header("host", "127.0.0.1:19701")
                                .header("origin", "http://127.0.0.1:19701")
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(ws_unauth.status(), StatusCode::UNAUTHORIZED);

                    // 7) Issue single-use WS ticket & perform real live WebSocket PTY I/O!
                    let ticket_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri(format!("/api/terminal/sessions/{sid}/ticket"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(ticket_resp.status(), StatusCode::OK);
                    let ticket_json: Value = serde_json::from_slice(
                        &axum::body::to_bytes(ticket_resp.into_body(), 4096).await.unwrap(),
                    )
                    .unwrap();
                    let ticket = ticket_json["ticket"].as_str().unwrap().to_owned();

                    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                    let addr = listener.local_addr().unwrap();
                    let srv_router = r.clone();
                    let srv = tokio::spawn(async move {
                        let _ = axum::serve(
                            listener,
                            srv_router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
                        )
                        .await;
                    });

                    let ws_url = format!("ws://{addr}/api/terminal/sessions/{sid}/ws?ticket={ticket}");
                    let mut req = ws_url.into_client_request().unwrap();
                    req.headers_mut().insert(
                        "origin",
                        format!("http://{addr}").parse().unwrap(),
                    );
                    let (mut ws_stream, _) = tokio_tungstenite::connect_async(req).await.unwrap();

                    // First message is JSON ready frame.
                    let first = tokio::time::timeout(
                        std::time::Duration::from_secs(3),
                        ws_stream.next(),
                    )
                    .await
                    .unwrap()
                    .unwrap()
                    .unwrap();
                    let TWsMsg::Text(ready_text) = first else {
                        panic!("expected ready text frame, got {first:?}");
                    };
                    let ready_val: Value = serde_json::from_str(&ready_text).unwrap();
                    assert_eq!(ready_val["type"], "ready");
                    assert_eq!(ready_val["session"]["id"], sid);

                    // Send input + resize over WS and verify PTY output returns as binary frame!
                    ws_stream
                        .send(TWsMsg::Text(
                            json!({ "type": "resize", "cols": 110, "rows": 32 }).to_string(),
                        ))
                        .await
                        .unwrap();
                    ws_stream
                        .send(TWsMsg::Text(
                            json!({ "type": "input", "data": "echo WS_PTY_LIVE_OK\n" }).to_string(),
                        ))
                        .await
                        .unwrap();

                    let mut captured = Vec::new();
                    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(5);
                    while tokio::time::Instant::now() < deadline {
                        match tokio::time::timeout(
                            std::time::Duration::from_millis(200),
                            ws_stream.next(),
                        )
                        .await
                        {
                            Ok(Some(Ok(TWsMsg::Binary(b)))) => {
                                captured.extend_from_slice(&b);
                                if String::from_utf8_lossy(&captured).contains("WS_PTY_LIVE_OK") {
                                    break;
                                }
                            }
                            Ok(Some(Ok(_))) => {}
                            _ => {}
                        }
                    }
                    assert!(
                        String::from_utf8_lossy(&captured).contains("WS_PTY_LIVE_OK"),
                        "expected WS_PTY_LIVE_OK in ws output, got: {:?}",
                        String::from_utf8_lossy(&captured)
                    );
                    let _ = ws_stream.close(None).await;

                    // 8) DELETE session cleans up cleanly.
                    let del_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("DELETE")
                                .uri(format!("/api/terminal/sessions/{sid}"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(del_resp.status(), StatusCode::OK);
                    assert_eq!(app.embedded_terminals.active_count(), 0);

                    // 9) Default preferred terminal is "embedded", and switching works both ways.
                    let terms_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri("/api/launcher/terminals")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(terms_resp.status(), StatusCode::OK);
                    let terms_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(terms_resp.into_body(), 8192).await.unwrap(),
                    )
                    .unwrap();
                    assert_eq!(terms_val["preferred"], "embedded");
                    for (tool_id, expected_bin) in
                        [("agy", "agy"), ("codex", "codex"), ("claude", "claude")]
                    {
                        assert_eq!(
                            terms_val["cli_tools"][tool_id]["bin"], expected_bin,
                            "GET /api/launcher/terminals must report cli_tools.{tool_id}.bin"
                        );
                        assert!(
                            terms_val["cli_tools"][tool_id]["installed"].is_boolean(),
                            "GET /api/launcher/terminals must report boolean cli_tools.{tool_id}.installed"
                        );
                    }

                    let pref_resp = r
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/launcher/terminals/preferred")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(json!({ "terminal": "embedded" }).to_string()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(pref_resp.status(), StatusCode::OK);

                    srv.abort();
                });
        });
    }

    #[test]
    fn terminal_ws_multi_subscriber_live_sync_detach_and_scrollback() {
        use axum::body::Body;
        use axum::http::Request;
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message as TWsMsg};
        use tower::ServiceExt;

        crate::testenv::with_temp_data_dir("modelcat-term-multi-sync", || {
            let project_dir = std::path::PathBuf::from(crate::state::data_dir()).join("proj");
            std::fs::create_dir_all(&project_dir).unwrap();

            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    let app = Arc::new(App::open().await.unwrap());
                    let r = router(Arc::clone(&app));

                    // 1) Spawn a real PTY shell session via REST API.
                    let create_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/sessions")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({
                                        "tool": "shell",
                                        "cwd": project_dir.display().to_string(),
                                        "proxy_enabled": false,
                                        "cols": 100,
                                        "rows": 30
                                    })
                                    .to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(create_resp.status(), StatusCode::CREATED);
                    let created: Value = serde_json::from_slice(
                        &axum::body::to_bytes(create_resp.into_body(), 8192).await.unwrap(),
                    )
                    .unwrap();
                    let sid = created["id"].as_str().unwrap().to_owned();

                    // 2) Scrollback endpoint enforces Bearer auth (401) and local boundary (403).
                    let unauth_sb = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!("/api/terminal/sessions/{sid}/scrollback"))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(unauth_sb.status(), StatusCode::UNAUTHORIZED);

                    let remote_sb = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!("/api/terminal/sessions/{sid}/scrollback"))
                                .header("host", "remote.example.com:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(remote_sb.status(), StatusCode::FORBIDDEN);

                    // 3) Start local TCP listener and attach TWO concurrent WS clients
                    //    (Client A = Desktop UI, Client B = `modelcat term attach`).
                    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                    let addr = listener.local_addr().unwrap();
                    let srv_router = r.clone();
                    let srv = tokio::spawn(async move {
                        let _ = axum::serve(
                            listener,
                            srv_router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
                        )
                        .await;
                    });

                    let issue_ticket = |router: Router, token: String, session_id: String| async move {
                        let resp = router
                            .oneshot(
                                Request::builder()
                                    .method("POST")
                                    .uri(format!("/api/terminal/sessions/{session_id}/ticket"))
                                    .header("host", "127.0.0.1:19701")
                                    .header("authorization", format!("Bearer {token}"))
                                    .body(Body::empty())
                                    .unwrap(),
                            )
                            .await
                            .unwrap();
                        assert_eq!(resp.status(), StatusCode::OK);
                        let v: Value = serde_json::from_slice(
                            &axum::body::to_bytes(resp.into_body(), 4096).await.unwrap(),
                        )
                        .unwrap();
                        v["ticket"].as_str().unwrap().to_owned()
                    };

                    let ticket_a = issue_ticket(r.clone(), app.token.clone(), sid.clone()).await;
                    let ticket_b = issue_ticket(r.clone(), app.token.clone(), sid.clone()).await;

                    let connect_ws = |session_id: String, ticket: String| async move {
                        let ws_url = format!(
                            "ws://{addr}/api/terminal/sessions/{session_id}/ws?ticket={ticket}"
                        );
                        let mut req = ws_url.into_client_request().unwrap();
                        req.headers_mut()
                            .insert("origin", format!("http://{addr}").parse().unwrap());
                        let (mut ws, _) = tokio_tungstenite::connect_async(req).await.unwrap();
                        let first = tokio::time::timeout(
                            std::time::Duration::from_secs(3),
                            ws.next(),
                        )
                        .await
                        .unwrap()
                        .unwrap()
                        .unwrap();
                        let TWsMsg::Text(ready_text) = first else {
                            panic!("expected ready text frame, got {first:?}");
                        };
                        let ready_val: Value = serde_json::from_str(&ready_text).unwrap();
                        assert_eq!(ready_val["type"], "ready");
                        ws
                    };

                    let mut client_a = connect_ws(sid.clone(), ticket_a).await;
                    let mut client_b = connect_ws(sid.clone(), ticket_b).await;

                    // 4) Send `echo SYNC_OK` from Client B and verify BOTH A and B receive it!
                    client_b
                        .send(TWsMsg::Text(
                            json!({ "type": "input", "data": "echo SYNC_OK\n" }).to_string(),
                        ))
                        .await
                        .unwrap();

                    async fn wait_for_marker(
                        ws: &mut tokio_tungstenite::WebSocketStream<
                            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
                        >,
                        marker: &str,
                    ) -> String {
                        let mut buf = Vec::new();
                        let deadline =
                            tokio::time::Instant::now() + std::time::Duration::from_secs(5);
                        while tokio::time::Instant::now() < deadline {
                            match tokio::time::timeout(
                                std::time::Duration::from_millis(200),
                                ws.next(),
                            )
                            .await
                            {
                                Ok(Some(Ok(TWsMsg::Binary(b)))) => {
                                    buf.extend_from_slice(&b);
                                    let s = String::from_utf8_lossy(&buf);
                                    if s.contains(marker) {
                                        return s.into_owned();
                                    }
                                }
                                Ok(Some(Ok(_))) => {}
                                _ => {}
                            }
                        }
                        String::from_utf8_lossy(&buf).into_owned()
                    }

                    let (out_a, out_b) = tokio::join!(
                        wait_for_marker(&mut client_a, "SYNC_OK"),
                        wait_for_marker(&mut client_b, "SYNC_OK")
                    );
                    assert!(out_a.contains("SYNC_OK"), "client A missed SYNC_OK: {out_a:?}");
                    assert!(out_b.contains("SYNC_OK"), "client B missed SYNC_OK: {out_b:?}");

                    // 5) Authenticated GET /scrollback returns buffered output containing SYNC_OK.
                    let sb_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!("/api/terminal/sessions/{sid}/scrollback"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(sb_resp.status(), StatusCode::OK);
                    let sb_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(sb_resp.into_body(), 256 * 1024)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(sb_val["id"], sid);
                    assert!(
                        sb_val["text"].as_str().unwrap_or("").contains("SYNC_OK"),
                        "scrollback missing SYNC_OK: {sb_val}"
                    );

                    // 6) Disconnect Client B (detach) -> session stays running & Client A stays alive!
                    let _ = client_b.close(None).await;
                    drop(client_b);

                    let list_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri("/api/terminal/sessions")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(list_resp.status(), StatusCode::OK);
                    let list_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(list_resp.into_body(), 16 * 1024)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    let sessions = list_val["sessions"].as_array().unwrap();
                    let found = sessions.iter().find(|s| s["id"] == sid).unwrap();
                    assert_eq!(found["status"], "running");

                    client_a
                        .send(TWsMsg::Text(
                            json!({ "type": "input", "data": "echo STILL_ALIVE\n" }).to_string(),
                        ))
                        .await
                        .unwrap();
                    let out_after_detach = wait_for_marker(&mut client_a, "STILL_ALIVE").await;
                    assert!(
                        out_after_detach.contains("STILL_ALIVE"),
                        "client A not responsive after B detached: {out_after_detach:?}"
                    );
                    let _ = client_a.close(None).await;

                    // 7) Cleanup session.
                    let del_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("DELETE")
                                .uri(format!("/api/terminal/sessions/{sid}"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(del_resp.status(), StatusCode::OK);
                    assert_eq!(app.embedded_terminals.active_count(), 0);

                    srv.abort();
                });
        });
    }

    #[test]
    fn terminal_direct_input_and_ack_drive_real_pty_blocked_done_idle_lifecycle() {
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt;

        crate::testenv::with_temp_data_dir("modelcat-term-agent-lifecycle", || {
            let project_dir = std::path::PathBuf::from(crate::state::data_dir()).join("proj");
            std::fs::create_dir_all(&project_dir).unwrap();

            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    let app = Arc::new(App::open().await.unwrap());
                    let r = router(Arc::clone(&app));

                    let create_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/sessions")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({
                                        "tool": "shell",
                                        "cwd": project_dir.display().to_string(),
                                        "proxy_enabled": false,
                                        "cols": 100,
                                        "rows": 30
                                    })
                                    .to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(create_resp.status(), StatusCode::CREATED);
                    let created: Value = serde_json::from_slice(
                        &axum::body::to_bytes(create_resp.into_body(), 8192).await.unwrap(),
                    )
                    .unwrap();
                    let sid = created["id"].as_str().unwrap().to_owned();
                    assert_eq!(created["agent_state"], "idle");

                    // Security boundary checks for /input and /ack (401 unauthenticated, 403 forwarded).
                    let unauth_input = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri(format!("/api/terminal/sessions/{sid}/input"))
                                .header("content-type", "application/json")
                                .body(Body::from(json!({"data": "ls", "press_enter": true}).to_string()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(unauth_input.status(), StatusCode::UNAUTHORIZED);

                    let fwd_ack = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri(format!("/api/terminal/sessions/{sid}/ack"))
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("x-forwarded-for", "203.0.113.9")
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(fwd_ack.status(), StatusCode::FORBIDDEN);

                    // Wait briefly for login shell prompt initialization before sending interactive command.
                    let init_deadline =
                        tokio::time::Instant::now() + std::time::Duration::from_millis(1200);
                    while tokio::time::Instant::now() < init_deadline {
                        if let Some(sess) = app.embedded_terminals.get_session(&sid) {
                            if !sess.snapshot_scrollback().is_empty() {
                                break;
                            }
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(120)).await;

                    // 1) Send interactive confirmation prompt -> settles into `blocked` with clean `last_line`.
                    let send_prompt = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri(format!("/api/terminal/sessions/{sid}/input"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({
                                        "data": "printf 'Allow action? [y/N] '; read ans && echo DONE_WORK",
                                        "press_enter": true
                                    })
                                    .to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(send_prompt.status(), StatusCode::OK);

                    let mut blocked_summary = Value::Null;
                    let blocked_deadline =
                        tokio::time::Instant::now() + std::time::Duration::from_secs(5);
                    while tokio::time::Instant::now() < blocked_deadline {
                        let list_resp = r
                            .clone()
                            .oneshot(
                                Request::builder()
                                    .uri("/api/terminal/sessions")
                                    .header("host", "127.0.0.1:19701")
                                    .header("authorization", format!("Bearer {}", app.token))
                                    .body(Body::empty())
                                    .unwrap(),
                            )
                            .await
                            .unwrap();
                        let list_json: Value = serde_json::from_slice(
                            &axum::body::to_bytes(list_resp.into_body(), 16384).await.unwrap(),
                        )
                        .unwrap();
                        let cur = list_json["sessions"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .find(|s| s["id"] == sid)
                            .unwrap()
                            .clone();
                        if cur["agent_state"] == "blocked" {
                            blocked_summary = cur;
                            break;
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                    }
                    assert_eq!(
                        blocked_summary["agent_state"], "blocked",
                        "expected session to settle into blocked state, got: {blocked_summary}"
                    );
                    assert!(
                        blocked_summary["last_line"]
                            .as_str()
                            .unwrap_or("")
                            .contains("Allow action? [y/N]"),
                        "expected last_line to contain prompt, got: {blocked_summary}"
                    );

                    // 2) Send "y" -> command outputs DONE_WORK -> settles into `done`.
                    let send_yes = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri(format!("/api/terminal/sessions/{sid}/input"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({
                                        "data": "y",
                                        "press_enter": true
                                    })
                                    .to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(send_yes.status(), StatusCode::OK);

                    let mut done_summary = Value::Null;
                    let done_deadline =
                        tokio::time::Instant::now() + std::time::Duration::from_secs(6);
                    while tokio::time::Instant::now() < done_deadline {
                        let list_resp = r
                            .clone()
                            .oneshot(
                                Request::builder()
                                    .uri("/api/terminal/sessions")
                                    .header("host", "127.0.0.1:19701")
                                    .header("authorization", format!("Bearer {}", app.token))
                                    .body(Body::empty())
                                    .unwrap(),
                            )
                            .await
                            .unwrap();
                        let list_json: Value = serde_json::from_slice(
                            &axum::body::to_bytes(list_resp.into_body(), 16384).await.unwrap(),
                        )
                        .unwrap();
                        let cur = list_json["sessions"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .find(|s| s["id"] == sid)
                            .unwrap()
                            .clone();
                        if cur["agent_state"] == "done" {
                            done_summary = cur;
                            break;
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(120)).await;
                    }
                    assert_eq!(
                        done_summary["agent_state"], "done",
                        "expected session to settle into done state after answering prompt, got: {done_summary}"
                    );

                    let sb_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!("/api/terminal/sessions/{sid}/scrollback"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    let sb_json: Value = serde_json::from_slice(
                        &axum::body::to_bytes(sb_resp.into_body(), 32768).await.unwrap(),
                    )
                    .unwrap();
                    assert!(
                        sb_json["text"].as_str().unwrap_or("").contains("DONE_WORK"),
                        "expected DONE_WORK in scrollback, got: {sb_json}"
                    );

                    // 3) POST /api/terminal/sessions/:id/ack -> transitions cleanly to `idle`!
                    let ack_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri(format!("/api/terminal/sessions/{sid}/ack"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(ack_resp.status(), StatusCode::OK);
                    let ack_json: Value = serde_json::from_slice(
                        &axum::body::to_bytes(ack_resp.into_body(), 8192).await.unwrap(),
                    )
                    .unwrap();
                    assert_eq!(ack_json["ok"], true);
                    assert_eq!(ack_json["session"]["agent_state"], "idle");

                    // Cleanup
                    let del_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("DELETE")
                                .uri(format!("/api/terminal/sessions/{sid}"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(del_resp.status(), StatusCode::OK);
                });
        });
    }
}

#[cfg(test)]
mod terminal_proxy_policy_tests {
    use super::*;

    #[test]
    fn classify_egress_proxy_errors_covers_seat_policies_and_offline() {
        use crate::cat_relay::EnsureProxyError;

        assert_eq!(
            classify_egress_proxy_error(&EnsureProxyError::SeatForbidden {
                code: Some("suspended_quota".into()),
                message: "流量已用尽，请购买加油包或等待续期".into(),
            }),
            TerminalProxyFailureReason::QuotaExhausted
        );
        assert_eq!(
            classify_egress_proxy_error(&EnsureProxyError::SeatForbidden {
                code: Some("quota_exhausted".into()),
                message: "quota exceeded".into(),
            }),
            TerminalProxyFailureReason::QuotaExhausted
        );
        assert_eq!(
            classify_egress_proxy_error(&EnsureProxyError::SeatForbidden {
                code: Some("expired".into()),
                message: "固定出口已到期".into(),
            }),
            TerminalProxyFailureReason::SeatExpired
        );
        assert_eq!(
            classify_egress_proxy_error(&EnsureProxyError::SeatForbidden {
                code: Some("grace".into()),
                message: "固定出口宽限期已过".into(),
            }),
            TerminalProxyFailureReason::SeatExpired
        );
        assert_eq!(
            classify_egress_proxy_error(&EnsureProxyError::SeatForbidden {
                code: Some("no_seat".into()),
                message: "当前账号尚未开通固定出口".into(),
            }),
            TerminalProxyFailureReason::SeatSuspended
        );
        assert_eq!(
            classify_egress_proxy_error(&EnsureProxyError::SeatForbidden {
                code: Some("seat_required".into()),
                message: "seat required".into(),
            }),
            TerminalProxyFailureReason::SeatSuspended
        );
        assert_eq!(
            classify_egress_proxy_error(&EnsureProxyError::NodeUnavailable {
                code: "egress_node_unavailable".into(),
                message: "node offline".into(),
            }),
            TerminalProxyFailureReason::NodeOffline
        );
        assert_eq!(
            classify_egress_proxy_error(&EnsureProxyError::AuthFailed {
                status: 401,
                message: "invalid api key".into(),
            }),
            TerminalProxyFailureReason::ProxyError
        );
    }

    #[test]
    fn terminal_sessions_create_and_proxy_status_report_structured_egress_reasons() {
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt;

        crate::testenv::with_temp_data_dir("terminal-proxy-structured-reasons", || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    let app = App::open_for_mode(false).await.unwrap();
                    let r = router(Arc::clone(&app));

                    // 1) Unconfigured proxy launch returns structured code + egress_reason="unconfigured"
                    let uncfg_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/sessions")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({
                                        "tool": "shell",
                                        "proxy_enabled": true
                                    })
                                    .to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(uncfg_resp.status(), StatusCode::BAD_REQUEST);
                    let uncfg_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(uncfg_resp.into_body(), 8192)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(uncfg_val["code"], "proxy_unavailable");
                    assert_eq!(uncfg_val["egress_reason"], "unconfigured");

                    let status_uncfg = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri("/api/terminal/proxy-status")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(status_uncfg.status(), StatusCode::OK);
                    let status_uncfg_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(status_uncfg.into_body(), 8192)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(status_uncfg_val["available"], false);
                    assert_eq!(status_uncfg_val["running"], false);
                    assert_eq!(status_uncfg_val["egress_reason"], "unconfigured");

                    // 2) Mock CAT gateway returning 403 suspended_quota:
                    let mock_gw = Router::new().route(
                        "/market/api/egress/profile",
                        axum::routing::get(|| async {
                            (
                                StatusCode::FORBIDDEN,
                                Json(json!({
                                    "error": "流量已用尽，请购买加油包或等待续期",
                                    "code": "suspended_quota"
                                })),
                            )
                        }),
                    );
                    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                    let gw_addr = listener.local_addr().unwrap();
                    let gw_url = format!("http://{gw_addr}");
                    let gw_srv = tokio::spawn(async move {
                        let _ = axum::serve(listener, mock_gw).await;
                    });

                    let save_resp = save_cat_relay_config(
                        State(Arc::clone(&app)),
                        Json(CatRelayConfigUpdate {
                            gateway_url: Some(gw_url.clone()),
                            api_key: Some("sk-test-quota-exhausted".into()),
                            clear_api_key: false,
                        }),
                    )
                    .await;
                    assert_eq!(save_resp.status(), StatusCode::OK);

                    // Configured but cold (not yet started): available=true, running=false.
                    let status_cold = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri("/api/terminal/proxy-status")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(status_cold.status(), StatusCode::OK);
                    let status_cold_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(status_cold.into_body(), 8192)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(status_cold_val["available"], true);
                    assert_eq!(status_cold_val["running"], false);

                    let quota_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/sessions")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({
                                        "tool": "shell",
                                        "proxy_enabled": true
                                    })
                                    .to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(quota_resp.status(), StatusCode::BAD_REQUEST);
                    let quota_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(quota_resp.into_body(), 8192)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(quota_val["code"], "proxy_unavailable");
                    assert_eq!(quota_val["egress_reason"], "quota_exhausted");
                    assert!(
                        quota_val["error"]
                            .as_str()
                            .unwrap_or("")
                            .contains("流量已用尽"),
                        "should preserve CAT's exact error copy: {quota_val}"
                    );

                    // 3) /api/terminal/proxy-status reflects the recorded policy block!
                    let status_blocked = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri("/api/terminal/proxy-status")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(status_blocked.status(), StatusCode::OK);
                    let status_blocked_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(status_blocked.into_body(), 8192)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(status_blocked_val["available"], false);
                    assert_eq!(status_blocked_val["running"], false);
                    assert_eq!(status_blocked_val["egress_reason"], "quota_exhausted");

                    app.shutdown_cat_relays();
                    gw_srv.abort();
                });
        });
    }

    #[test]
    fn connections_set_enabled_toggles_persists_and_returns_404_for_missing() {
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt;

        crate::testenv::with_temp_data_dir("connections-set-enabled", || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    let app = App::open_for_mode(false).await.unwrap();
                    let r = router(Arc::clone(&app));

                    let conn_id = "conn-toggle-test".to_string();
                    let sample: connections::Connection = serde_json::from_value(json!({
                        "id": conn_id,
                        "label": "测试来源",
                        "base": "https://api.example.com/v1",
                        "protocol": "chat_completions",
                        "models": ["gpt-5.4"],
                        "key": "sk-test-toggle",
                        "enabled": true,
                        "private_bridge_enabled": true
                    }))
                    .unwrap();
                    connections::persist(&[sample]).unwrap();

                    // 1) Pause connection
                    let pause_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("PUT")
                                .uri(format!("/api/connections/{conn_id}/enabled"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(json!({ "enabled": false }).to_string()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(pause_resp.status(), StatusCode::OK);
                    let pause_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(pause_resp.into_body(), 16_384)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(pause_val["id"], conn_id);
                    assert_eq!(pause_val["enabled"], false);
                    let saved_after_pause = connections::saved().unwrap();
                    assert_eq!(saved_after_pause.len(), 1);
                    assert!(!saved_after_pause[0].enabled);

                    // 2) Resume connection
                    let resume_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("PUT")
                                .uri(format!("/api/connections/{conn_id}/enabled"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(json!({ "enabled": true }).to_string()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(resume_resp.status(), StatusCode::OK);
                    let resume_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(resume_resp.into_body(), 16_384)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(resume_val["enabled"], true);
                    let saved_after_resume = connections::saved().unwrap();
                    assert!(saved_after_resume[0].enabled);

                    // 3) Unknown ID returns 404
                    let missing_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("PUT")
                                .uri("/api/connections/does-not-exist/enabled")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(json!({ "enabled": false }).to_string()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(missing_resp.status(), StatusCode::NOT_FOUND);
                    let missing_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(missing_resp.into_body(), 4096)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(missing_val["error"]["message"], "未找到该来源");
                });
        });
    }

    #[test]
    fn terminal_file_preview_and_clipboard_image_endpoints_enforce_auth_and_security() {
        use axum::http::Request;
        use tower::ServiceExt;
        crate::testenv::with_temp_data_dir("terminal-file-preview-security", || {
            tokio::runtime::Runtime::new()
                .unwrap()
                .block_on(async {
                    let app = App::open_for_mode(false).await.unwrap();
                    let r = router(Arc::clone(&app));
                    let workdir = std::env::temp_dir().join(format!(
                        "modelcat-preview-fixture-{}",
                        uuid::Uuid::new_v4()
                    ));
                    std::fs::create_dir_all(workdir.join("subdir")).unwrap();
                    std::fs::write(workdir.join(".hidden.txt"), "secret dotfile").unwrap();
                    std::fs::write(
                        workdir.join("notes.md"),
                        "# Title\n\nHello **ModelCat**!\n",
                    )
                    .unwrap();
                    std::fs::write(workdir.join("blob.bin"), [0u8, 1, 2, 3, 255]).unwrap();

                    // Minimal valid 1x1 PNG bytes
                    let png_bytes: Vec<u8> = vec![
                        0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D,
                        b'I', b'H', b'D', b'R', 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
                        0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xDE, 0x00, 0x00, 0x00,
                        0x0C, b'I', b'D', b'A', b'T', 0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00,
                        0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D, 0xB0, 0x00, 0x00, 0x00,
                        0x00, b'I', b'E', b'N', b'D', 0xAE, 0x42, 0x60, 0x82,
                    ];
                    std::fs::write(workdir.join("shot.png"), &png_bytes).unwrap();
                    std::fs::write(
                        workdir.join("vector.svg"),
                        r#"<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>"#,
                    )
                    .unwrap();

                    // Large UTF-8 text file (> 512 KiB) with multi-byte Chinese characters across boundary
                    let big_text = "中".repeat(200_000); // 600,000 bytes > 512 KiB
                    std::fs::write(workdir.join("big.log"), &big_text).unwrap();

                    // Symlink escaping into forbidden path (/etc/sudoers or ~/.ssh)
                    #[cfg(unix)]
                    let escape_target = {
                        let ssh = preview_home_dir().map(|h| h.join(".ssh"));
                        if let Some(ref s) = ssh {
                            if s.exists() {
                                Some(s.clone())
                            } else if std::path::Path::new("/etc/sudoers").exists() {
                                Some(std::path::PathBuf::from("/etc/sudoers"))
                            } else {
                                None
                            }
                        } else if std::path::Path::new("/etc/sudoers").exists() {
                            Some(std::path::PathBuf::from("/etc/sudoers"))
                        } else {
                            None
                        }
                    };
                    #[cfg(unix)]
                    if let Some(ref target) = escape_target {
                        let _ = std::os::unix::fs::symlink(target, workdir.join("escape-link"));
                    }

                    let enc_dir = percent_encode_header_value(&workdir.to_string_lossy());

                    // 1) Unauthenticated requests return 401
                    let unauth_files = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!("/api/terminal/files?dir={enc_dir}"))
                                .header("host", "127.0.0.1:19701")
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(unauth_files.status(), StatusCode::UNAUTHORIZED);

                    let unauth_content = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!(
                                    "/api/terminal/file-content?path=shot.png&cwd={enc_dir}"
                                ))
                                .header("host", "127.0.0.1:19701")
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(unauth_content.status(), StatusCode::UNAUTHORIZED);

                    let unauth_paste = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/clipboard-image")
                                .header("host", "127.0.0.1:19701")
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({ "data_base64": B64.encode(&png_bytes) }).to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(unauth_paste.status(), StatusCode::UNAUTHORIZED);

                    // 2) Authenticated GET /api/terminal/files lists directory cleanly
                    let list_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!("/api/terminal/files?dir={enc_dir}"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(list_resp.status(), StatusCode::OK);
                    let list_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(list_resp.into_body(), 65_536)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    let entries = list_val["entries"].as_array().unwrap();
                    // Directories sorted first
                    assert_eq!(entries[0]["name"], "subdir");
                    assert_eq!(entries[0]["kind"], "dir");
                    // Hidden dotfiles excluded by default & forbidden symlink omitted
                    let names: Vec<&str> = entries
                        .iter()
                        .filter_map(|e| e["name"].as_str())
                        .collect();
                    assert!(!names.contains(&".hidden.txt"));
                    assert!(!names.contains(&"escape-link"));
                    assert!(names.contains(&"shot.png"));
                    assert!(names.contains(&"notes.md"));
                    assert!(names.contains(&"blob.bin"));

                    let shot_entry = entries.iter().find(|e| e["name"] == "shot.png").unwrap();
                    assert_eq!(shot_entry["kind"], "image");
                    assert_eq!(shot_entry["ext"], "png");

                    // 3) Forbidden sensitive path guard (unit + HTTP)
                    let data_dir = app.data_dir_path();
                    assert!(is_forbidden_preview_path(&data_dir, &data_dir));
                    assert!(is_forbidden_preview_path(
                        &data_dir.join("control.token"),
                        &data_dir
                    ));
                    assert!(is_forbidden_preview_path(
                        &data_dir.join("connections.json"),
                        &data_dir
                    ));
                    // Carve-out: pasted screenshots in clipboard-images/ MUST remain previewable!
                    assert!(!is_forbidden_preview_path(
                        &data_dir.join("clipboard-images"),
                        &data_dir
                    ));
                    assert!(!is_forbidden_preview_path(
                        &data_dir.join("clipboard-images/paste-20261213-120000-abcdef.png"),
                        &data_dir
                    ));
                    // `.env` and `.env.*` blocked except explicit example templates.
                    assert!(is_forbidden_preview_path(&workdir.join(".env"), &data_dir));
                    assert!(is_forbidden_preview_path(
                        &workdir.join(".env.local"),
                        &data_dir
                    ));
                    assert!(is_forbidden_preview_path(
                        &workdir.join(".env.production"),
                        &data_dir
                    ));
                    assert!(!is_forbidden_preview_path(
                        &workdir.join(".env.example"),
                        &data_dir
                    ));
                    assert!(!is_forbidden_preview_path(
                        &workdir.join(".env.sample"),
                        &data_dir
                    ));
                    assert!(!is_forbidden_preview_path(
                        &workdir.join(".env.template"),
                        &data_dir
                    ));
                    if let Some(home) = preview_home_dir() {
                        assert!(is_forbidden_preview_path(&home.join(".ssh"), &data_dir));
                        assert!(is_forbidden_preview_path(
                            &home.join(".ssh/id_ed25519"),
                            &data_dir
                        ));
                        assert!(is_forbidden_preview_path(
                            &home.join(".gnupg/secring.gpg"),
                            &data_dir
                        ));
                        assert!(is_forbidden_preview_path(
                            &home.join(".aws/credentials"),
                            &data_dir
                        ));
                        assert!(is_forbidden_preview_path(
                            &home.join("Library/Keychains/login.keychain-db"),
                            &data_dir
                        ));
                        assert!(is_forbidden_preview_path(&home.join(".kube/config"), &data_dir));
                        assert!(is_forbidden_preview_path(
                            &home.join(".codex/auth.json"),
                            &data_dir
                        ));
                        assert!(is_forbidden_preview_path(
                            &home.join(".claude/.credentials.json"),
                            &data_dir
                        ));
                        assert!(is_forbidden_preview_path(&home.join(".claude.json"), &data_dir));
                        assert!(is_forbidden_preview_path(&home.join(".netrc"), &data_dir));
                        assert!(is_forbidden_preview_path(
                            &home.join(".git-credentials"),
                            &data_dir
                        ));
                        assert!(is_forbidden_preview_path(
                            &home.join(".docker/config.json"),
                            &data_dir
                        ));
                        assert!(is_forbidden_preview_path(&home.join(".config/gh/hosts.yml"), &data_dir));
                        assert!(is_forbidden_preview_path(&home.join(".npmrc"), &data_dir));
                        assert!(is_forbidden_preview_path(
                            &home.join(".cargo/credentials.toml"),
                            &data_dir
                        ));
                        assert!(is_forbidden_preview_path(
                            &home.join("Library/Application Support/Google/Chrome/Default/Cookies"),
                            &data_dir
                        ));
                        assert!(is_forbidden_preview_path(
                            &home.join("Library/Application Support/ai.opendot.modelcat.experiment/control.token"),
                            &data_dir
                        ));
                    }
                    assert!(is_forbidden_preview_path(
                        std::path::Path::new("/etc/sudoers"),
                        &data_dir
                    ));
                    assert!(is_forbidden_preview_path(
                        std::path::Path::new("/private/etc/sudoers"),
                        &data_dir
                    ));

                    // Verify O_NOFOLLOW helper rejects symlinks directly to prevent TOCTOU swaps.
                    #[cfg(unix)]
                    {
                        let sym_path = workdir.join("nofollow-check-link.md");
                        let _ = std::fs::remove_file(&sym_path);
                        std::os::unix::fs::symlink(workdir.join("notes.md"), &sym_path).unwrap();
                        let err = open_regular_preview_file_nofollow(&sym_path)
                            .expect_err("O_NOFOLLOW must reject symlink");
                        assert_eq!(err.0, StatusCode::FORBIDDEN);
                        let _ = std::fs::remove_file(&sym_path);
                    }

                    // Verify missing Host and non-loopback ConnectInfo are rejected with 403.
                    let missing_host_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri("/api/terminal/sessions")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(missing_host_resp.status(), StatusCode::FORBIDDEN);

                    let non_loopback_peer: std::net::SocketAddr =
                        "192.168.1.50:54321".parse().unwrap();
                    for (method, uri, body_bytes) in [
                        ("GET", "/api/terminal/sessions", Vec::new()),
                        (
                            "POST",
                            "/api/terminal/sessions/nonexistent/input",
                            br#"{"data":"hi"}"#.to_vec(),
                        ),
                        ("POST", "/api/terminal/sessions/nonexistent/ack", Vec::new()),
                        ("GET", "/api/terminal/sessions/nonexistent/ws", Vec::new()),
                        (
                            "GET",
                            "/api/terminal/file-content?path=notes.md",
                            Vec::new(),
                        ),
                        (
                            "POST",
                            "/api/terminal/files-stat",
                            br#"{"paths":["notes.md"]}"#.to_vec(),
                        ),
                    ] {
                        let mut req = Request::builder()
                            .method(method)
                            .uri(uri)
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(body_bytes))
                            .unwrap();
                        req.extensions_mut()
                            .insert(axum::extract::ConnectInfo(non_loopback_peer));
                        let resp = r.clone().oneshot(req).await.unwrap();
                        assert_eq!(
                            resp.status(),
                            StatusCode::FORBIDDEN,
                            "non-loopback ConnectInfo must be rejected on {method} {uri}"
                        );
                    }

                    #[cfg(unix)]
                    if escape_target.is_some() {
                        let esc_path = percent_encode_header_value(
                            &workdir.join("escape-link").to_string_lossy(),
                        );
                        let esc_files = r
                            .clone()
                            .oneshot(
                                Request::builder()
                                    .uri(format!("/api/terminal/files?dir={esc_path}"))
                                    .header("host", "127.0.0.1:19701")
                                    .header("authorization", format!("Bearer {}", app.token))
                                    .body(Body::empty())
                                    .unwrap(),
                            )
                            .await
                            .unwrap();
                        assert_eq!(esc_files.status(), StatusCode::FORBIDDEN);

                        let esc_content = r
                            .clone()
                            .oneshot(
                                Request::builder()
                                    .uri(format!("/api/terminal/file-content?path={esc_path}"))
                                    .header("host", "127.0.0.1:19701")
                                    .header("authorization", format!("Bearer {}", app.token))
                                    .body(Body::empty())
                                    .unwrap(),
                            )
                            .await
                            .unwrap();
                        assert_eq!(esc_content.status(), StatusCode::FORBIDDEN);
                    }

                    // 4) GET /api/terminal/file-content for PNG image
                    let png_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!(
                                    "/api/terminal/file-content?path=shot.png&cwd={enc_dir}"
                                ))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(png_resp.status(), StatusCode::OK);
                    assert_eq!(
                        png_resp.headers().get("content-type").unwrap(),
                        "image/png"
                    );
                    assert_eq!(
                        png_resp.headers().get("x-content-type-options").unwrap(),
                        "nosniff"
                    );
                    assert_eq!(
                        png_resp.headers().get("cache-control").unwrap(),
                        "no-store"
                    );
                    assert!(png_resp.headers().get("x-modelcat-file-path").is_some());
                    assert_eq!(
                        png_resp.headers().get("x-modelcat-file-size").unwrap(),
                        &png_bytes.len().to_string()
                    );
                    let got_png = axum::body::to_bytes(png_resp.into_body(), 16_384)
                        .await
                        .unwrap();
                    assert_eq!(got_png.as_ref(), png_bytes.as_slice());

                    // 5) GET /api/terminal/file-content for SVG adds strict sandbox CSP
                    let svg_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!(
                                    "/api/terminal/file-content?path=vector.svg&cwd={enc_dir}"
                                ))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(svg_resp.status(), StatusCode::OK);
                    assert_eq!(
                        svg_resp.headers().get("content-type").unwrap(),
                        "image/svg+xml"
                    );
                    assert_eq!(
                        svg_resp.headers().get("content-security-policy").unwrap(),
                        "default-src 'none'; style-src 'unsafe-inline'; sandbox"
                    );

                    // 6) GET /api/terminal/file-content for Markdown, truncated >512KiB UTF-8 log, and binary
                    let md_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!(
                                    "/api/terminal/file-content?path=notes.md&cwd={enc_dir}"
                                ))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(md_resp.status(), StatusCode::OK);
                    let md_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(md_resp.into_body(), 16_384)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(md_val["kind"], "markdown");
                    assert_eq!(md_val["truncated"], false);
                    assert!(md_val["content"].as_str().unwrap().contains("ModelCat"));

                    let big_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!(
                                    "/api/terminal/file-content?path=big.log&cwd={enc_dir}"
                                ))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(big_resp.status(), StatusCode::OK);
                    let big_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(big_resp.into_body(), 1024 * 1024)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(big_val["kind"], "text");
                    assert_eq!(big_val["truncated"], true);
                    let content_str = big_val["content"].as_str().unwrap();
                    assert!(content_str.len() <= TERMINAL_TEXT_MAX_BYTES);
                    assert!(content_str.chars().all(|c| c == '中'));

                    let bin_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!(
                                    "/api/terminal/file-content?path=blob.bin&cwd={enc_dir}"
                                ))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(bin_resp.status(), StatusCode::OK);
                    let bin_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(bin_resp.into_body(), 16_384)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(bin_val["kind"], "binary");
                    assert!(bin_val["content"].is_null());

                    // 7) POST /api/terminal/clipboard-image rejects spoofed payload & invalid base64
                    let fake_png = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/clipboard-image")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({
                                        "data_base64": B64.encode(b"<html>not a png</html>"),
                                        "mime": "image/png"
                                    })
                                    .to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(fake_png.status(), StatusCode::BAD_REQUEST);

                    let bad_b64 = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/clipboard-image")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({ "data_base64": "%%%not-base64%%%" }).to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(bad_b64.status(), StatusCode::BAD_REQUEST);

                    // 8) POST /api/terminal/clipboard-image accepts valid PNG and saves atomically
                    let ok_paste = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/clipboard-image")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({
                                        "data_base64": B64.encode(&png_bytes),
                                        "mime": "image/png",
                                        "filename": "screenshot.png"
                                    })
                                    .to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(ok_paste.status(), StatusCode::CREATED);
                    let paste_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(ok_paste.into_body(), 16_384)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    let saved_path = paste_val["path"].as_str().unwrap();
                    let saved_name = paste_val["name"].as_str().unwrap();
                    assert!(saved_name.starts_with("paste-"));
                    assert!(saved_name.ends_with(".png"));
                    assert_eq!(paste_val["mime"], "image/png");
                    assert_eq!(paste_val["size"], png_bytes.len());
                    assert!(saved_path.contains("clipboard-images"));
                    assert_eq!(std::fs::read(saved_path).unwrap(), png_bytes);

                    // 9) Verify route-level 24 MiB body limit override accepts > 8 MiB valid PNG
                    let mut large_png = png_bytes.clone();
                    large_png.resize(9 * 1024 * 1024, 0x00);
                    let big_paste = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/clipboard-image")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({ "data_base64": B64.encode(&large_png) }).to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(big_paste.status(), StatusCode::CREATED);

                    // 10) Oversized > 15 MiB decoded payload returns 413 Payload Too Large
                    let mut oversized_png = png_bytes.clone();
                    oversized_png.resize(15 * 1024 * 1024 + 64, 0x00);
                    let too_big_paste = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/clipboard-image")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({ "data_base64": B64.encode(&oversized_png) }).to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(too_big_paste.status(), StatusCode::PAYLOAD_TOO_LARGE);

                    // 11) Raw binary POST /api/terminal/clipboard-image enforces auth, magic bytes, and size limit
                    let unauth_raw_paste = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/clipboard-image")
                                .header("host", "127.0.0.1:19701")
                                .header("content-type", "image/png")
                                .body(Body::from(png_bytes.clone()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(unauth_raw_paste.status(), StatusCode::UNAUTHORIZED);

                    let spoofed_raw_paste = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/clipboard-image")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "image/png")
                                .body(Body::from(b"<html>spoofed binary</html>".to_vec()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(spoofed_raw_paste.status(), StatusCode::BAD_REQUEST);

                    let empty_raw_paste = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/clipboard-image")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "image/png")
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(empty_raw_paste.status(), StatusCode::BAD_REQUEST);

                    let ok_raw_paste = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/clipboard-image")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "image/png")
                                .body(Body::from(png_bytes.clone()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(ok_raw_paste.status(), StatusCode::CREATED);
                    let raw_paste_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(ok_raw_paste.into_body(), 16_384)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    let raw_saved_path = raw_paste_val["path"].as_str().unwrap();
                    let raw_saved_name = raw_paste_val["name"].as_str().unwrap();
                    assert!(raw_saved_name.starts_with("paste-"));
                    assert!(raw_saved_name.ends_with(".png"));
                    assert_eq!(raw_paste_val["mime"], "image/png");
                    assert_eq!(raw_paste_val["size"], png_bytes.len());
                    assert!(raw_saved_path.contains("clipboard-images"));
                    assert_eq!(std::fs::read(raw_saved_path).unwrap(), png_bytes);

                    let ok_octet_paste = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/clipboard-image")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/octet-stream")
                                .body(Body::from(png_bytes.clone()))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(ok_octet_paste.status(), StatusCode::CREATED);

                    let raw_too_big_paste = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/clipboard-image")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "image/png")
                                .body(Body::from(oversized_png))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(raw_too_big_paste.status(), StatusCode::PAYLOAD_TOO_LARGE);

                    // 12) Verify pasted clipboard-image IS previewable via /api/terminal/file-content,
                    //     while ModelCat's own data_dir secrets and project .env files return 403.
                    let pasted_enc = percent_encode_header_value(raw_saved_path);
                    let pasted_preview = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!("/api/terminal/file-content?path={pasted_enc}"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(pasted_preview.status(), StatusCode::OK);

                    let token_path = app.data_dir_path().join("control.token");
                    std::fs::write(&token_path, "secret-control-token").unwrap();
                    let token_enc =
                        percent_encode_header_value(&token_path.to_string_lossy());
                    let token_preview = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!("/api/terminal/file-content?path={token_enc}"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(token_preview.status(), StatusCode::FORBIDDEN);

                    std::fs::write(workdir.join(".env"), "API_SECRET=topsecret\n").unwrap();
                    std::fs::write(workdir.join(".env.example"), "API_SECRET=changeme\n").unwrap();
                    let env_preview = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!(
                                    "/api/terminal/file-content?path=.env&cwd={enc_dir}"
                                ))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(env_preview.status(), StatusCode::FORBIDDEN);

                    let env_example_preview = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!(
                                    "/api/terminal/file-content?path=.env.example&cwd={enc_dir}"
                                ))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(env_example_preview.status(), StatusCode::OK);

                    // 13) POST /api/terminal/files-stat verifies real regular files, allows
                    //     clipboard-images/paste-*.png, and omits missing files, directories,
                    //     .env, and ModelCat control.token.
                    let stat_unauth = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/files-stat")
                                .header("host", "127.0.0.1:19701")
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({
                                        "paths": ["notes.md"],
                                        "cwd": workdir.to_string_lossy()
                                    })
                                    .to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(stat_unauth.status(), StatusCode::UNAUTHORIZED);

                    let stat_subdir = workdir.join("some-dir");
                    std::fs::create_dir_all(&stat_subdir).unwrap();
                    let stat_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/files-stat")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({
                                        "cwd": workdir.to_string_lossy(),
                                        "paths": [
                                            "notes.md",
                                            "shot.png",
                                            "output.txt",
                                            "SKILL.md",
                                            "some-dir",
                                            ".env",
                                            ".env.example",
                                            token_path.to_string_lossy(),
                                            raw_saved_path,
                                            ""
                                        ]
                                    })
                                    .to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(stat_resp.status(), StatusCode::OK);
                    let stat_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(stat_resp.into_body(), 16_384)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    let existing = stat_val["existing"].as_array().unwrap();
                    let inputs: Vec<&str> = existing
                        .iter()
                        .map(|item| item["input"].as_str().unwrap())
                        .collect();
                    assert_eq!(
                        inputs,
                        vec!["notes.md", "shot.png", ".env.example", raw_saved_path],
                        "expected only existing non-forbidden regular files, got: {stat_val}"
                    );
                    assert_eq!(existing[0]["name"], "notes.md");
                    assert_eq!(existing[0]["is_image"], false);
                    assert!(existing[0]["size"].as_u64().unwrap() > 0);
                    assert_eq!(existing[1]["name"], "shot.png");
                    assert_eq!(existing[1]["is_image"], true);
                    assert_eq!(existing[3]["is_image"], true);
                    assert!(existing[3]["name"]
                        .as_str()
                        .unwrap()
                        .starts_with("paste-"));

                    // Verify 32-entry cap on paths array.
                    let mut capped_paths = Vec::new();
                    for idx in 0..40 {
                        let fname = format!("cap-{idx}.txt");
                        std::fs::write(workdir.join(&fname), "ok").unwrap();
                        capped_paths.push(fname);
                    }
                    let cap_resp = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .method("POST")
                                .uri("/api/terminal/files-stat")
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .header("content-type", "application/json")
                                .body(Body::from(
                                    json!({
                                        "cwd": workdir.to_string_lossy(),
                                        "paths": capped_paths
                                    })
                                    .to_string(),
                                ))
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(cap_resp.status(), StatusCode::OK);
                    let cap_val: Value = serde_json::from_slice(
                        &axum::body::to_bytes(cap_resp.into_body(), 32_768)
                            .await
                            .unwrap(),
                    )
                    .unwrap();
                    assert_eq!(cap_val["existing"].as_array().unwrap().len(), 32);

                    let _ = std::fs::remove_dir_all(&workdir);
                });
        });
    }

    #[test]
    fn prune_clipboard_images_enforces_age_count_and_size_caps() {
        let dir = std::env::temp_dir().join(format!(
            "modelcat-clipboard-prune-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let now = std::time::SystemTime::now();
        // Create 5 paste files and 1 stale tmp file + 1 unrelated file.
        for (name, size) in [
            ("paste-20261201-000001-aa0001.png", 100usize),
            ("paste-20261201-000002-aa0002.png", 100),
            ("paste-20261201-000003-aa0003.png", 100),
            ("paste-20261201-000004-aa0004.png", 100),
            ("paste-20261201-000005-aa0005.png", 100),
            (".tmp-paste-stale.png", 50),
            ("unrelated.txt", 30),
        ] {
            std::fs::write(dir.join(name), vec![b'x'; size]).unwrap();
        }

        // Enforce max 3 files & max 250 bytes -> keeps 2 newest paste files (total 200 <= 250) + unrelated.txt.
        // Using max_age = 0s with future `now` expires stale `.tmp-paste-stale.png` when keep_name is not it.
        prune_clipboard_images_dir_with_limits(
            &dir,
            Some("paste-20261201-000005-aa0005.png"),
            now + std::time::Duration::from_secs(60),
            std::time::Duration::from_secs(3600),
            3,
            250,
        );
        assert!(dir.join("paste-20261201-000005-aa0005.png").exists());
        assert!(dir.join("paste-20261201-000004-aa0004.png").exists());
        assert!(!dir.join("paste-20261201-000001-aa0001.png").exists());
        assert!(!dir.join("paste-20261201-000002-aa0002.png").exists());
        assert!(!dir.join("paste-20261201-000003-aa0003.png").exists());
        assert!(dir.join("unrelated.txt").exists());

        // Age expiry prunes old paste-* and .tmp-* older than max_age, while preserving keep_name.
        prune_clipboard_images_dir_with_limits(
            &dir,
            Some("paste-20261201-000005-aa0005.png"),
            now + std::time::Duration::from_secs(8 * 24 * 3600),
            CLIPBOARD_IMAGE_MAX_AGE,
            64,
            256 * 1024 * 1024,
        );
        assert!(dir.join("paste-20261201-000005-aa0005.png").exists());
        assert!(!dir.join("paste-20261201-000004-aa0004.png").exists());
        assert!(!dir.join(".tmp-paste-stale.png").exists());
        assert!(dir.join("unrelated.txt").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_launcher_target_preserves_explicit_scopes_and_prevents_local_nova_hijack() {
        use axum::{
            body::{to_bytes, Body},
            http::{Request, StatusCode, Uri},
            routing::post,
            Router,
        };
        use std::sync::Mutex;
        use tower::ServiceExt;

        crate::testenv::with_temp_data_dir("explicit-scope-no-nova-hijack", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let nova_hits: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
                let cat_hits: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
                let nova_srv = Arc::clone(&nova_hits);
                let cat_srv = Arc::clone(&cat_hits);

                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let addr = listener.local_addr().unwrap();
                let mock = Router::new().fallback(post(move |uri: Uri, body: axum::body::Bytes| {
                    let nova_hits = Arc::clone(&nova_srv);
                    let cat_hits = Arc::clone(&cat_srv);
                    async move {
                        let path = uri.path().to_owned();
                        if path.starts_with("/v1internal") {
                            let parsed: serde_json::Value =
                                serde_json::from_slice(&body).unwrap_or_default();
                            nova_hits.lock().unwrap().push(
                                parsed["model"].as_str().unwrap_or_default().to_owned(),
                            );
                            return (
                                StatusCode::BAD_REQUEST,
                                [("content-type", "application/json")],
                                r#"{"error":{"code":400,"message":"User location is not supported"}}"#,
                            )
                                .into_response();
                        }
                        cat_hits.lock().unwrap().push(path);
                        (
                            StatusCode::OK,
                            [("content-type", "text/event-stream")],
                            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"cat-my-neon-ok\"}]}}]}\n\n",
                        )
                            .into_response()
                    }
                }));
                let server =
                    tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });

                let app = App::open_for_mode(false).await.unwrap();
                app.set_antigravity_endpoints(Some(crate::state::AntigravityEndpoints {
                    authorize_url: format!("http://{addr}/auth"),
                    token_url: format!("http://{addr}/token"),
                    control_base: format!("http://{addr}/v1internal"),
                    inference_base: format!("http://{addr}/v1internal"),
                }))
                .await;

                let now_ts = chrono::Utc::now().timestamp();
                let nova_conn: connections::Connection = serde_json::from_value(json!({
                    "id": "acct-nova",
                    "label": "nova",
                    "base": format!("http://{addr}/v1internal"),
                    "protocol": "antigravity",
                    "models": ["gemini-4-neon-medium", "gemini-4-neon-high"],
                    "key": "nova-access",
                    "antigravity": {
                        "refresh_token": "rt-nova",
                        "expires_at": now_ts + 3600,
                        "email": "nova@example.com",
                        "project": "proj-nova",
                        "project_resolved_at": now_ts,
                        "models_cached_at": now_ts
                    },
                    "network_policy": {
                        "mode": "direct",
                        "strict_egress_lock": true
                    },
                    "enabled": true
                }))
                .unwrap();
                let cat_single: connections::Connection = serde_json::from_value(json!({
                    "id": "acct-cat-main",
                    "label": "CAT Alpha",
                    "base": format!("http://{addr}"),
                    "protocol": "cat_platform",
                    "cat_key_mode": "override",
                    "key": "",
                    "models": [],
                    "cat_models": [
                        {
                            "route_id": "self-neon",
                            "model": "gemini-4-neon",
                            "invoke_model": "my/gemini-4-neon",
                            "wire": "gemini",
                            "source": "self_free",
                            "online": true,
                            "available": true
                        },
                        {
                            "route_id": "paid-neon",
                            "model": "gemini-4-neon",
                            "invoke_model": "gemini-4-neon",
                            "wire": "gemini",
                            "source": "market_paid",
                            "online": true,
                            "available": true
                        }
                    ],
                    "enabled": true
                }))
                .unwrap();
                crate::keychain::set(
                    &connections::cat_platform_key_ref("acct-cat-main"),
                    "sk-cat-alpha",
                )
                .unwrap();
                connections::persist(&[nova_conn.clone(), cat_single.clone()]).unwrap();

                // 1) Direct unit checks on `resolve_launcher_target` with `cross_pool_auto = true`:
                let my_target = resolve_launcher_target(
                    "http://127.0.0.1:19701",
                    Some("my/gemini-4-neon"),
                    "gemini",
                    true,
                );
                assert_eq!(my_target.base_url, "http://127.0.0.1:19701/r/my");
                assert_eq!(my_target.model.as_deref(), Some("gemini-4-neon"));
                assert!(!my_target.auto_split_scope);

                let cat_target = resolve_launcher_target(
                    "http://127.0.0.1:19701",
                    Some("cat/gemini-4-neon"),
                    "gemini",
                    true,
                );
                assert_eq!(cat_target.base_url, "http://127.0.0.1:19701/r/cat");
                assert_eq!(cat_target.model.as_deref(), Some("gemini-4-neon"));

                let pin_target = resolve_launcher_target(
                    "http://127.0.0.1:19701",
                    Some("pin/nova/gemini-4-neon-medium"),
                    "gemini",
                    true,
                );
                assert_eq!(pin_target.base_url, "http://127.0.0.1:19701/r/pin/nova");
                assert_eq!(pin_target.model.as_deref(), Some("gemini-4-neon-medium"));

                // Unsaved/deleted explicit scope fails closed on its locked scope (NEVER `/r/auto`).
                let missing_my = resolve_launcher_target(
                    "http://127.0.0.1:19701",
                    Some("my/deleted-model"),
                    "gemini",
                    true,
                );
                assert_eq!(missing_my.base_url, "http://127.0.0.1:19701");
                assert_eq!(missing_my.model.as_deref(), Some("my/deleted-model"));
                assert!(missing_my.auto_split_scope);

                // Auto (`None`) and bare unscoped models STILL emit `/r/auto`.
                let auto_none = resolve_launcher_target(
                    "http://127.0.0.1:19701",
                    None,
                    "gemini",
                    true,
                );
                assert_eq!(auto_none.base_url, "http://127.0.0.1:19701/r/auto");
                assert_eq!(auto_none.model, None);

                let auto_bare = resolve_launcher_target(
                    "http://127.0.0.1:19701",
                    Some("gemini-4-neon"),
                    "gemini",
                    true,
                );
                assert_eq!(auto_bare.base_url, "http://127.0.0.1:19701/r/auto");
                assert_eq!(auto_bare.model.as_deref(), Some("gemini-4-neon"));

                // 2) End-to-end router test: launcher preview -> emitted base_url -> actual Gemini request.
                //    With BOTH local `nova` (geo-blocked HTTP 400) AND CAT `my/gemini-4-neon`,
                //    launching with `my/gemini-4-neon` MUST hit CAT `/r/my` and NEVER touch `nova`!
                let router = crate::control::router(app.clone());
                let project_dir = std::env::temp_dir().to_string_lossy().into_owned();
                let preview_resp = router
                    .clone()
                    .oneshot(
                        Request::post("/api/launcher/agy/preview")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("host", "127.0.0.1:19701")
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "project_dir": project_dir,
                                    "model": "my/gemini-4-neon",
                                    "cross_pool_auto": true
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(preview_resp.status(), StatusCode::OK);
                let preview_bytes = to_bytes(preview_resp.into_body(), 1 << 20).await.unwrap();
                let plan: crate::agy_launcher::AgyLaunchPlan =
                    serde_json::from_slice(&preview_bytes).unwrap();
                assert_eq!(plan.base_url, "http://127.0.0.1:19701/r/my");
                assert_eq!(
                    plan.env.get("GOOGLE_GEMINI_BASE_URL").map(String::as_str),
                    Some("http://127.0.0.1:19701/r/my")
                );

                let scope_path = plan
                    .base_url
                    .strip_prefix("http://127.0.0.1:19701")
                    .expect("expected loopback base_url");
                let infer_resp = router
                    .clone()
                    .oneshot(
                        Request::post(format!(
                            "{scope_path}/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse"
                        ))
                        .header("x-goog-api-key", &app.api_token)
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "contents": [{"role": "user", "parts": [{"text": "hello"}]}]
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(infer_resp.status(), StatusCode::OK);
                let infer_body = to_bytes(infer_resp.into_body(), 1 << 20).await.unwrap();
                assert!(
                    String::from_utf8_lossy(&infer_body).contains("cat-my-neon-ok"),
                    "expected CAT my/* response, got: {}",
                    String::from_utf8_lossy(&infer_body)
                );
                assert!(
                    nova_hits.lock().unwrap().is_empty(),
                    "explicit my/gemini-4-neon MUST NOT hit local nova, saw: {:?}",
                    nova_hits.lock().unwrap()
                );
                assert_eq!(cat_hits.lock().unwrap().len(), 1);

                // 3) Disambiguated multi-CAT `cat/<slug>/my/...` and `cat/<slug>/...` scopes also stay locked.
                let cat_second: connections::Connection = serde_json::from_value(json!({
                    "id": "acct-cat-beta",
                    "label": "CAT Beta",
                    "base": format!("http://{addr}"),
                    "protocol": "cat_platform",
                    "cat_key_mode": "override",
                    "key": "",
                    "models": [],
                    "cat_models": [
                        {
                            "route_id": "self-neon-b",
                            "model": "gemini-4-neon",
                            "invoke_model": "my/gemini-4-neon",
                            "wire": "gemini",
                            "source": "self_free",
                            "online": true,
                            "available": true
                        },
                        {
                            "route_id": "paid-neon-b",
                            "model": "gemini-4-neon",
                            "invoke_model": "gemini-4-neon",
                            "wire": "gemini",
                            "source": "market_paid",
                            "online": true,
                            "available": true
                        }
                    ],
                    "enabled": true
                }))
                .unwrap();
                connections::persist(&[nova_conn, cat_single, cat_second]).unwrap();

                let slug_my = resolve_launcher_target(
                    "http://127.0.0.1:19701",
                    Some("cat/alpha/my/gemini-4-neon"),
                    "gemini",
                    true,
                );
                assert_eq!(slug_my.base_url, "http://127.0.0.1:19701/r/cat/alpha/my");
                assert_eq!(slug_my.model.as_deref(), Some("gemini-4-neon"));

                let slug_paid = resolve_launcher_target(
                    "http://127.0.0.1:19701",
                    Some("cat/alpha/gemini-4-neon"),
                    "gemini",
                    true,
                );
                assert_eq!(slug_paid.base_url, "http://127.0.0.1:19701/r/cat/alpha");
                assert_eq!(slug_paid.model.as_deref(), Some("gemini-4-neon"));

                server.abort();
            });
        });
    }

    #[test]
    fn local_router_accepts_multi_image_payload_above_8mib() {
        use tower::ServiceExt;

        crate::testenv::with_temp_data_dir("local-router-64mib-limit", || {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let api_token = app.api_token.clone();
                let app_router = local_router(app);

                // Build a ~9 MiB JSON body (simulating a multi-image Gemini turn > old 8 MiB limit)
                let pad = "A".repeat(9 * 1024 * 1024);
                let payload = format!(r#"{{"contents":[{{"parts":[{{"text":"{pad}"}}]}}]}}"#);
                assert!(payload.len() > 8 << 20);

                let resp = app_router
                    .oneshot(
                        axum::http::Request::builder()
                            .method("POST")
                            .uri("/v1beta/models/nonexistent-model:generateContent")
                            .header("authorization", format!("Bearer {api_token}"))
                            .header("content-type", "application/json")
                            .body(Body::from(payload))
                            .unwrap(),
                    )
                    .await
                    .unwrap();

                assert_ne!(
                    resp.status(),
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "9 MiB multi-image payload must not be rejected with 413"
                );
            });
        });
    }
}
