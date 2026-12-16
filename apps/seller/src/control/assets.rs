use axum::{
    response::Html,
    routing::get,
    Json, Router,
};
use serde_json::json;
use std::sync::Arc;

use crate::state::App;

pub(super) fn public_routes() -> Router<Arc<App>> {
    Router::new()
        .route(
            "/",
            get(|| async { Html(include_str!("../../web/index.html")) }),
        )
        .route(
            "/modelcat.svg",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "image/svg+xml")],
                    include_str!("../../web/modelcat.svg"),
                )
            }),
        )
        .route(
            "/grain.png",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "image/png")],
                    include_bytes!("../../web/grain.png").as_slice(),
                )
            }),
        )
        .route(
            "/workspace.css",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("../../web/workspace.css"),
                )
            }),
        )
        .route(
            "/navigation.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../web/navigation.js"),
                )
            }),
        )
        .route(
            "/visuals.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../web/visuals.js"),
                )
            }),
        )
        .route(
            "/drawer.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../web/drawer.js"),
                )
            }),
        )
        .route(
            "/request-history.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../web/request-history.js"),
                )
            }),
        )
        .route(
            "/connections.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../web/connections.js"),
                )
            }),
        )
        .route(
            "/launcher.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../web/launcher.js"),
                )
            }),
        )
        .route(
            "/terminal.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../web/terminal.js"),
                )
            }),
        )
        .route(
            "/workspace.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../web/workspace.js"),
                )
            }),
        )
        .route(
            "/vendor/xterm/xterm.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../web/vendor/xterm/xterm.js"),
                )
            }),
        )
        .route(
            "/vendor/xterm/xterm.css",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("../../web/vendor/xterm/xterm.css"),
                )
            }),
        )
        .route(
            "/vendor/xterm/addon-fit.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../web/vendor/xterm/addon-fit.js"),
                )
            }),
        )
        .route(
            "/vendor/xterm/addon-web-links.js",
            get(|| async {
                (
                    [(axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../../web/vendor/xterm/addon-web-links.js"),
                )
            }),
        )
        .route("/api/terminal/sessions/:id/ws", get(super::terminal_ws::terminal_sessions_ws))
        .route(
            "/healthz",
            get(|| async { Json(json!({"ok":true,"name":"channel-node"})) }),
        )
}
