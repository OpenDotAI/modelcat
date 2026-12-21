use super::compression::{accepts_gzip, gzip_bytes};
use axum::{
    body::{Body, Bytes},
    http::{header, HeaderMap, StatusCode},
    response::Response,
    routing::get,
    Json, Router,
};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::sync::{Arc, OnceLock};

use crate::state::App;

struct StaticAsset {
    body: &'static [u8],
    content_type: &'static str,
    compressible: bool,
    etag: OnceLock<String>,
    gzipped: OnceLock<Option<Bytes>>,
}

impl StaticAsset {
    const fn new(body: &'static [u8], content_type: &'static str, compressible: bool) -> Self {
        Self {
            body,
            content_type,
            compressible,
            etag: OnceLock::new(),
            gzipped: OnceLock::new(),
        }
    }

    fn etag(&self) -> &str {
        self.etag.get_or_init(|| {
            let digest = Sha256::digest(self.body);
            let mut hex = String::with_capacity(16);
            for b in &digest[..8] {
                use std::fmt::Write as _;
                let _ = write!(&mut hex, "{b:02x}");
            }
            format!("W/\"{hex}\"")
        })
    }

    fn gzipped(&self) -> Option<&Bytes> {
        if !self.compressible {
            return None;
        }
        self.gzipped
            .get_or_init(|| {
                gzip_bytes(self.body)
                    .filter(|gz| gz.len() < self.body.len())
                    .map(Bytes::from)
            })
            .as_ref()
    }

    fn respond(&self, headers: &HeaderMap) -> Response {
        let etag = self.etag();
        if if_none_match_matches(headers, etag) {
            let mut builder = Response::builder()
                .status(StatusCode::NOT_MODIFIED)
                .header(header::ETAG, etag)
                .header(header::CACHE_CONTROL, "no-cache");
            if self.compressible {
                builder = builder.header(header::VARY, "Accept-Encoding");
            }
            return builder.body(Body::empty()).unwrap();
        }

        if self.compressible && accepts_gzip(headers) {
            if let Some(gz) = self.gzipped() {
                return Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_TYPE, self.content_type)
                    .header(header::CONTENT_ENCODING, "gzip")
                    .header(header::CONTENT_LENGTH, gz.len())
                    .header(header::VARY, "Accept-Encoding")
                    .header(header::ETAG, etag)
                    .header(header::CACHE_CONTROL, "no-cache")
                    .body(Body::from(gz.clone()))
                    .unwrap();
            }
        }

        let mut builder = Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, self.content_type)
            .header(header::CONTENT_LENGTH, self.body.len())
            .header(header::ETAG, etag)
            .header(header::CACHE_CONTROL, "no-cache");
        if self.compressible {
            builder = builder.header(header::VARY, "Accept-Encoding");
        }
        builder
            .body(Body::from(Bytes::from_static(self.body)))
            .unwrap()
    }
}

fn strip_weak_prefix(tag: &str) -> &str {
    tag.strip_prefix("W/").unwrap_or(tag)
}

fn if_none_match_matches(headers: &HeaderMap, current_etag: &str) -> bool {
    let current_opaque = strip_weak_prefix(current_etag);
    headers.get_all(header::IF_NONE_MATCH).iter().any(|raw| {
        raw.to_str().is_ok_and(|val| {
            val.split(',').any(|candidate| {
                let c = candidate.trim();
                c == "*" || strip_weak_prefix(c) == current_opaque
            })
        })
    })
}

fn static_route(asset: &'static StaticAsset) -> axum::routing::MethodRouter<Arc<App>> {
    get(move |headers: HeaderMap| async move { asset.respond(&headers) })
}

static INDEX_HTML: StaticAsset = StaticAsset::new(
    include_bytes!("../../web/index.html"),
    "text/html; charset=utf-8",
    true,
);
static MODELCAT_SVG: StaticAsset = StaticAsset::new(
    include_bytes!("../../web/modelcat.svg"),
    "image/svg+xml",
    true,
);
static GRAIN_PNG: StaticAsset = StaticAsset::new(
    include_bytes!("../../web/grain.png"),
    "image/png",
    false,
);
static WORKSPACE_CSS: StaticAsset = StaticAsset::new(
    include_bytes!("../../web/workspace.css"),
    "text/css; charset=utf-8",
    true,
);
static NAVIGATION_JS: StaticAsset = StaticAsset::new(
    include_bytes!("../../web/navigation.js"),
    "text/javascript; charset=utf-8",
    true,
);
static VISUALS_JS: StaticAsset = StaticAsset::new(
    include_bytes!("../../web/visuals.js"),
    "text/javascript; charset=utf-8",
    true,
);
static DRAWER_JS: StaticAsset = StaticAsset::new(
    include_bytes!("../../web/drawer.js"),
    "text/javascript; charset=utf-8",
    true,
);
static REQUEST_HISTORY_JS: StaticAsset = StaticAsset::new(
    include_bytes!("../../web/request-history.js"),
    "text/javascript; charset=utf-8",
    true,
);
static CONNECTIONS_JS: StaticAsset = StaticAsset::new(
    include_bytes!("../../web/connections.js"),
    "text/javascript; charset=utf-8",
    true,
);
static LAUNCHER_JS: StaticAsset = StaticAsset::new(
    include_bytes!("../../web/launcher.js"),
    "text/javascript; charset=utf-8",
    true,
);
static TERMINAL_JS: StaticAsset = StaticAsset::new(
    include_bytes!("../../web/terminal.js"),
    "text/javascript; charset=utf-8",
    true,
);
static WORKSPACE_JS: StaticAsset = StaticAsset::new(
    include_bytes!("../../web/workspace.js"),
    "text/javascript; charset=utf-8",
    true,
);
static XTERM_JS: StaticAsset = StaticAsset::new(
    include_bytes!("../../web/vendor/xterm/xterm.js"),
    "text/javascript; charset=utf-8",
    true,
);
static XTERM_CSS: StaticAsset = StaticAsset::new(
    include_bytes!("../../web/vendor/xterm/xterm.css"),
    "text/css; charset=utf-8",
    true,
);
static XTERM_ADDON_FIT_JS: StaticAsset = StaticAsset::new(
    include_bytes!("../../web/vendor/xterm/addon-fit.js"),
    "text/javascript; charset=utf-8",
    true,
);
static XTERM_ADDON_WEB_LINKS_JS: StaticAsset = StaticAsset::new(
    include_bytes!("../../web/vendor/xterm/addon-web-links.js"),
    "text/javascript; charset=utf-8",
    true,
);

static WEB_ASSETS_ETAG: OnceLock<String> = OnceLock::new();

pub fn web_assets_etag() -> &'static str {
    WEB_ASSETS_ETAG.get_or_init(|| {
        let assets: [(&str, &StaticAsset); 16] = [
            ("index.html", &INDEX_HTML),
            ("modelcat.svg", &MODELCAT_SVG),
            ("grain.png", &GRAIN_PNG),
            ("workspace.css", &WORKSPACE_CSS),
            ("navigation.js", &NAVIGATION_JS),
            ("visuals.js", &VISUALS_JS),
            ("drawer.js", &DRAWER_JS),
            ("request-history.js", &REQUEST_HISTORY_JS),
            ("connections.js", &CONNECTIONS_JS),
            ("launcher.js", &LAUNCHER_JS),
            ("terminal.js", &TERMINAL_JS),
            ("workspace.js", &WORKSPACE_JS),
            ("vendor/xterm/xterm.js", &XTERM_JS),
            ("vendor/xterm/xterm.css", &XTERM_CSS),
            ("vendor/xterm/addon-fit.js", &XTERM_ADDON_FIT_JS),
            ("vendor/xterm/addon-web-links.js", &XTERM_ADDON_WEB_LINKS_JS),
        ];
        let mut hasher = Sha256::new();
        for (name, asset) in assets {
            hasher.update(name.as_bytes());
            hasher.update([0u8]);
            hasher.update((asset.body.len() as u64).to_le_bytes());
            hasher.update(asset.body);
        }
        let digest = hasher.finalize();
        let mut hex = String::with_capacity(16);
        for b in &digest[..8] {
            use std::fmt::Write as _;
            let _ = write!(&mut hex, "{b:02x}");
        }
        hex
    })
}

pub(super) fn public_routes() -> Router<Arc<App>> {
    Router::new()
        .route("/", static_route(&INDEX_HTML))
        .route("/modelcat.svg", static_route(&MODELCAT_SVG))
        .route("/grain.png", static_route(&GRAIN_PNG))
        .route("/workspace.css", static_route(&WORKSPACE_CSS))
        .route("/navigation.js", static_route(&NAVIGATION_JS))
        .route("/visuals.js", static_route(&VISUALS_JS))
        .route("/drawer.js", static_route(&DRAWER_JS))
        .route("/request-history.js", static_route(&REQUEST_HISTORY_JS))
        .route("/connections.js", static_route(&CONNECTIONS_JS))
        .route("/launcher.js", static_route(&LAUNCHER_JS))
        .route("/terminal.js", static_route(&TERMINAL_JS))
        .route("/workspace.js", static_route(&WORKSPACE_JS))
        .route("/vendor/xterm/xterm.js", static_route(&XTERM_JS))
        .route("/vendor/xterm/xterm.css", static_route(&XTERM_CSS))
        .route("/vendor/xterm/addon-fit.js", static_route(&XTERM_ADDON_FIT_JS))
        .route(
            "/vendor/xterm/addon-web-links.js",
            static_route(&XTERM_ADDON_WEB_LINKS_JS),
        )
        .route(
            "/api/terminal/sessions/:id/ws",
            get(super::terminal_ws::terminal_sessions_ws),
        )
        .route(
            "/api/ssh-proxy/:host_id/api/terminal/sessions/:id/ws",
            get(super::ssh_proxy::ssh_proxy_terminal_ws),
        )
        .route(
            "/healthz",
            get(|| async {
                Json(json!({
                    "ok": true,
                    "name": "channel-node",
                    "web_assets_etag": web_assets_etag(),
                }))
            }),
        )
}
