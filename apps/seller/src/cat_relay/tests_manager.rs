use std::collections::HashMap as StdHashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::net::TcpListener;

use super::tests_bridge::EnvRestore;
use super::*;

#[cfg(unix)]
#[tokio::test]
async fn ensure_proxy_integrates_egress_profile_anytls_wss_fallback_and_strict_503_fail_closed() {
    use axum::{http::HeaderMap, routing::get, Router};
    use std::os::unix::fs::PermissionsExt;

    let _lock = crate::codex_catalog::HOME_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _restore = EnvRestore::capture(&["MODELCAT_SINGBOX_BIN", "MODELCAT_DISABLE_ANYTLS"]);
    std::env::remove_var("MODELCAT_DISABLE_ANYTLS");

    let tmp = std::env::temp_dir().join(format!("mc-cat-sb-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    let mock_bin = tmp.join("mock-sing-box");
    let script = r#"#!/usr/bin/env python3
import json, socket, sys, time
cfg_path = sys.argv[sys.argv.index("-c") + 1]
with open(cfg_path, "r") as f:
    cfg = json.load(f)
port = cfg["inbounds"][0]["listen_port"]
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", port))
s.listen(8)
while True:
    try:
        conn, _ = s.accept()
        conn.close()
    except Exception:
        time.sleep(0.05)
"#;
    std::fs::write(&mock_bin, script).unwrap();
    std::fs::set_permissions(&mock_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::env::set_var("MODELCAT_SINGBOX_BIN", &mock_bin);

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let app = Router::new().route(
            "/market/api/egress/profile",
            get(|headers: HeaderMap| async move {
                match headers.get("authorization").and_then(|v| v.to_str().ok()) {
                    Some("Bearer sk-anytls") => (
                        axum::http::StatusCode::OK,
                        r#"{"mode":"anytls","seat_id":"es_1","node_id":"en_1","region":"kr","ip_type":"isp","tier":"dedicated","node_status":"online","anytls":{"server":"kr.example.net","server_port":8443,"sni":"kr.example.net","username":"seat_1","password":"secret-pw","insecure":false},"rules":{"ai_processes":["Claude"],"ai_domains":["claude.ai"]},"fallback_wss_relay":true}"#,
                    ),
                    Some("Bearer sk-wss") => (
                        axum::http::StatusCode::OK,
                        r#"{"mode":"wss_relay","fallback_wss_relay":true}"#,
                    ),
                    Some("Bearer sk-offline") => (
                        axum::http::StatusCode::SERVICE_UNAVAILABLE,
                        r#"{"error":{"code":"egress_node_unavailable","message":"node offline"}}"#,
                    ),
                    _ => (
                        axum::http::StatusCode::UNAUTHORIZED,
                        r#"{"error":{"code":"unauthorized","message":"bad key"}}"#,
                    ),
                }
            }),
        );
        axum::serve(listener, app).await.unwrap();
    });

    let sb = Arc::new(crate::singbox_engine::SingBoxManager::with_runtime_dir(
        tmp.join("sb-runtime"),
    ));
    let manager = CatRelayManager::with_singbox(Arc::clone(&sb));
    let base = format!("http://{addr}");

    // 1) 503 egress_node_unavailable -> STRICT FAIL-CLOSED (0 bridges, 0 sing-box)
    let err_503 = manager
        .ensure_proxy(&base, "sk-offline", Some("kr"), None)
        .await
        .expect_err("503 must fail closed");
    assert!(err_503.contains("egress_node_unavailable"), "got: {err_503}");
    assert_eq!(manager.active_bridge_count(), 0);
    assert_eq!(sb.active_count(), 0);

    // 2) 200 anytls -> spawns sing-box LocalProxy and caches it
    let p1 = manager
        .ensure_proxy(&base, "sk-anytls", Some("kr"), None)
        .await
        .expect("anytls should start mock sing-box");
    assert!(p1.starts_with("http://127.0.0.1:"));
    assert_eq!(sb.active_count(), 1);
    assert_eq!(manager.active_bridge_count(), 1);
    let p2 = manager
        .ensure_proxy(&base, "sk-anytls", Some("kr"), None)
        .await
        .expect("cached anytls proxy");
    assert_eq!(p1, p2);

    // 3) 200 wss_relay -> seamlessly starts WSS relay bridge
    let wss = manager
        .ensure_proxy(&base, "sk-wss", Some("kr"), None)
        .await
        .expect("wss fallback should start bridge");
    assert!(wss.starts_with("http://127.0.0.1:"));
    assert_ne!(wss, p1);
    assert_eq!(manager.active_bridge_count(), 2);

    // Shutdown cleans up both WSS bridge and sing-box subprocess + config files
    manager.shutdown();
    assert_eq!(manager.active_bridge_count(), 0);
    assert_eq!(sb.active_count(), 0);

    server.abort();
    let _ = std::fs::remove_dir_all(&tmp);
}

#[cfg(unix)]
#[tokio::test]
async fn profile_cache_ttl_revalidates_rotates_revokes_and_fails_closed_stopping_old_child() {
    use axum::{routing::get, Router};
    use std::os::unix::fs::PermissionsExt;

    let _lock = crate::codex_catalog::HOME_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _restore = EnvRestore::capture(&["MODELCAT_SINGBOX_BIN", "MODELCAT_DISABLE_ANYTLS"]);
    std::env::remove_var("MODELCAT_DISABLE_ANYTLS");

    let tmp = std::env::temp_dir().join(format!("mc-cat-ttl-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    let mock_bin = tmp.join("mock-sing-box");
    let script = r#"#!/usr/bin/env python3
import json, signal, socket, sys, time
signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
cfg_path = sys.argv[sys.argv.index("-c") + 1]
with open(cfg_path, "r") as f:
    cfg = json.load(f)
port = cfg["inbounds"][0]["listen_port"]
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", port))
s.listen(8)
while True:
    try:
        conn, _ = s.accept()
        conn.close()
    except Exception:
        time.sleep(0.05)
"#;
    std::fs::write(&mock_bin, script).unwrap();
    std::fs::set_permissions(&mock_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::env::set_var("MODELCAT_SINGBOX_BIN", &mock_bin);

    // Dynamic mock response controlled by test stages:
    // 0 = seat A, 1 = seat B (rotated), 2 = 503 offline, 3 = seat C, 4 = wss_relay revoked
    let stage = Arc::new(AtomicUsize::new(0));
    let hits = Arc::new(AtomicUsize::new(0));
    let stage_srv = Arc::clone(&stage);
    let hits_srv = Arc::clone(&hits);

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let app = Router::new().route(
            "/market/api/egress/profile",
            get(move || {
                let stage_srv = Arc::clone(&stage_srv);
                let hits_srv = Arc::clone(&hits_srv);
                async move {
                    hits_srv.fetch_add(1, Ordering::SeqCst);
                    match stage_srv.load(Ordering::SeqCst) {
                        0 => (
                            axum::http::StatusCode::OK,
                            r#"{"mode":"anytls","seat_id":"es_a","node_id":"en_1","region":"kr","ip_type":"isp","tier":"dedicated","node_status":"online","anytls":{"server":"a.example.net","server_port":8443,"sni":"a.example.net","username":"u1","password":"pw-a","insecure":false},"rules":{"ai_processes":["Claude"],"ai_domains":["claude.ai"]},"fallback_wss_relay":true}"#,
                        ),
                        1 => (
                            axum::http::StatusCode::OK,
                            r#"{"mode":"anytls","seat_id":"es_b","node_id":"en_2","region":"kr","ip_type":"isp","tier":"dedicated","node_status":"online","anytls":{"server":"b.example.net","server_port":8443,"sni":"b.example.net","username":"u2","password":"pw-b","insecure":false},"rules":{"ai_processes":["Claude"],"ai_domains":["claude.ai"]},"fallback_wss_relay":true}"#,
                        ),
                        2 => (
                            axum::http::StatusCode::SERVICE_UNAVAILABLE,
                            r#"{"error":{"code":"egress_node_unavailable","message":"node offline"}}"#,
                        ),
                        3 => (
                            axum::http::StatusCode::OK,
                            r#"{"mode":"anytls","seat_id":"es_c","node_id":"en_3","region":"kr","ip_type":"isp","tier":"dedicated","node_status":"online","anytls":{"server":"c.example.net","server_port":8443,"sni":"c.example.net","username":"u3","password":"pw-c","insecure":false},"rules":{"ai_processes":["Claude"],"ai_domains":["claude.ai"]},"fallback_wss_relay":true}"#,
                        ),
                        _ => (
                            axum::http::StatusCode::OK,
                            r#"{"mode":"wss_relay","fallback_wss_relay":true}"#,
                        ),
                    }
                }
            }),
        );
        axum::serve(listener, app).await.unwrap();
    });

    let sb = Arc::new(crate::singbox_engine::SingBoxManager::with_runtime_dir(
        tmp.join("sb-runtime"),
    ));
    let ttl = Duration::from_millis(80);
    let manager = CatRelayManager::with_singbox_and_ttl(Arc::clone(&sb), ttl);
    let base = format!("http://{addr}");

    // 1) Initial fetch -> spawns seat A sing-box.
    let p_a1 = manager
        .ensure_proxy(&base, "sk-ttl", Some("kr"), None)
        .await
        .expect("seat A");
    assert_eq!(hits.load(Ordering::SeqCst), 1);
    assert_eq!(sb.active_count(), 1);

    // Within TTL -> cached with zero extra profile queries.
    let p_a2 = manager
        .ensure_proxy(&base, "sk-ttl", Some("kr"), None)
        .await
        .expect("cached seat A");
    assert_eq!(p_a1, p_a2);
    assert_eq!(hits.load(Ordering::SeqCst), 1);

    // 2) After TTL with unchanged seat -> revalidates and reuses live sing-box seamlessly.
    tokio::time::sleep(ttl + Duration::from_millis(25)).await;
    let p_a3 = manager
        .ensure_proxy(&base, "sk-ttl", Some("kr"), None)
        .await
        .expect("revalidated seat A");
    assert_eq!(p_a3, p_a1);
    assert_eq!(hits.load(Ordering::SeqCst), 2);
    assert_eq!(sb.active_count(), 1);

    // 3) Seat rotation after TTL -> spawns seat B and stops superseded seat A.
    stage.store(1, Ordering::SeqCst);
    tokio::time::sleep(ttl + Duration::from_millis(25)).await;
    let p_b = manager
        .ensure_proxy(&base, "sk-ttl", Some("kr"), None)
        .await
        .expect("rotated seat B");
    assert_ne!(p_b, p_a1);
    assert_eq!(sb.active_count(), 1);
    assert!(!sb.is_proxy_url_alive(&p_a1), "old seat A child must be stopped");
    assert!(sb.is_proxy_url_alive(&p_b));

    // 4) 503 after TTL -> stops old seat B immediately and fails closed!
    stage.store(2, Ordering::SeqCst);
    tokio::time::sleep(ttl + Duration::from_millis(25)).await;
    let err = manager
        .ensure_proxy(&base, "sk-ttl", Some("kr"), None)
        .await
        .expect_err("503 after TTL must fail closed");
    assert!(err.contains("egress_node_unavailable"), "got: {err}");
    assert_eq!(sb.active_count(), 0, "old sing-box must stop on 503");
    assert_eq!(manager.active_bridge_count(), 0);

    // 5) Seat C -> revoked to wss_relay after TTL -> stops sing-box and switches to WSS bridge.
    stage.store(3, Ordering::SeqCst);
    let p_c = manager
        .ensure_proxy(&base, "sk-ttl", Some("kr"), None)
        .await
        .expect("seat C");
    assert_eq!(sb.active_count(), 1);

    stage.store(4, Ordering::SeqCst);
    tokio::time::sleep(ttl + Duration::from_millis(25)).await;
    let p_wss = manager
        .ensure_proxy(&base, "sk-ttl", Some("kr"), None)
        .await
        .expect("revoked to wss_relay");
    assert_ne!(p_wss, p_c);
    assert_eq!(sb.active_count(), 0, "revoked seat child must stop");
    assert_eq!(manager.active_bridge_count(), 1);

    // 6) Cached WSS fallback also revalidates after TTL and fails closed on 503.
    stage.store(2, Ordering::SeqCst);
    tokio::time::sleep(ttl + Duration::from_millis(25)).await;
    let err_wss = manager
        .ensure_proxy(&base, "sk-ttl", Some("kr"), None)
        .await
        .expect_err("503 after WSS TTL must fail closed");
    assert!(err_wss.contains("egress_node_unavailable"), "got: {err_wss}");
    assert_eq!(manager.active_bridge_count(), 0);

    manager.shutdown();
    server.abort();
    let _ = std::fs::remove_dir_all(&tmp);
}

#[cfg(unix)]
#[tokio::test]
async fn seat_forbidden_403_fails_closed_evicts_singbox_and_preserves_exact_chinese_message() {
    use axum::{extract::Query, routing::get, Router};
    use std::os::unix::fs::PermissionsExt;

    let _lock = crate::codex_catalog::HOME_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _restore = EnvRestore::capture(&["MODELCAT_SINGBOX_BIN", "MODELCAT_DISABLE_ANYTLS"]);
    std::env::remove_var("MODELCAT_DISABLE_ANYTLS");

    let tmp = std::env::temp_dir().join(format!("mc-cat-403-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&tmp).unwrap();
    let mock_bin = tmp.join("mock-sing-box");
    let script = r#"#!/usr/bin/env python3
import json, signal, socket, sys, time
signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
cfg_path = sys.argv[sys.argv.index("-c") + 1]
with open(cfg_path, "r") as f:
    cfg = json.load(f)
port = cfg["inbounds"][0]["listen_port"]
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", port))
s.listen(8)
while True:
    try:
        conn, _ = s.accept()
        conn.close()
    except Exception:
        time.sleep(0.05)
"#;
    std::fs::write(&mock_bin, script).unwrap();
    std::fs::set_permissions(&mock_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::env::set_var("MODELCAT_SINGBOX_BIN", &mock_bin);

    // 0 = active anytls seat, 1 = 403 quota exhausted, 2 = 401 unauthorized
    let stage = Arc::new(AtomicUsize::new(0));
    let seen_seat_ids: Arc<Mutex<Vec<Option<String>>>> = Arc::new(Mutex::new(Vec::new()));
    let stage_srv = Arc::clone(&stage);
    let seen_srv = Arc::clone(&seen_seat_ids);

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let app = Router::new().route(
            "/market/api/egress/profile",
            get(move |Query(params): Query<StdHashMap<String, String>>| {
                let stage_srv = Arc::clone(&stage_srv);
                let seen_srv = Arc::clone(&seen_srv);
                async move {
                    seen_srv
                        .lock()
                        .unwrap()
                        .push(params.get("seat_id").cloned());
                    match stage_srv.load(Ordering::SeqCst) {
                        0 => (
                            axum::http::StatusCode::OK,
                            r#"{"mode":"anytls","seat_id":"es_paid_1","node_id":"en_1","region":"kr","ip_type":"isp","tier":"shared","node_status":"online","quota_bytes":107374182400,"used_bytes":1073741824,"bandwidth_mbps":100,"expires_at":"2027-01-08T00:00:00Z","anytls":{"server":"kr.example.net","server_port":8443,"sni":"kr.example.net","username":"u1","password":"pw-1","insecure":false},"rules":{"ai_processes":["Claude"],"ai_domains":["claude.ai"]},"fallback_wss_relay":true}"#,
                        ),
                        1 => (
                            axum::http::StatusCode::FORBIDDEN,
                            r#"{"error":"流量已用尽，请购买加油包或等待续期","code":"suspended_quota"}"#,
                        ),
                        _ => (
                            axum::http::StatusCode::UNAUTHORIZED,
                            r#"{"error":{"code":"unauthorized","message":"invalid api key"}}"#,
                        ),
                    }
                }
            }),
        );
        axum::serve(listener, app).await.unwrap();
    });

    let sb = Arc::new(crate::singbox_engine::SingBoxManager::with_runtime_dir(
        tmp.join("sb-runtime"),
    ));
    let manager = CatRelayManager::with_singbox(Arc::clone(&sb));
    let base = format!("http://{addr}");

    // 1) Warm live anytls seat
    let proxy = manager
        .ensure_proxy(&base, "sk-seat-test", Some("kr"), None)
        .await
        .expect("initial anytls seat");
    assert!(sb.is_proxy_url_alive(&proxy));
    assert_eq!(sb.active_count(), 1);
    assert_eq!(manager.active_bridge_count(), 1);

    // 2) Switch to 403 seat-policy rejection -> strict fail-closed eviction, exact Chinese msg preserved!
    stage.store(1, Ordering::SeqCst);
    let err_403 = manager
        .ensure_proxy_with_node_fresh(&base, "sk-seat-test", Some("kr"), None, None)
        .await
        .expect_err("403 must fail closed");
    assert_eq!(err_403, "流量已用尽，请购买加油包或等待续期");
    assert!(!err_403.contains("鉴权失败"));
    assert_eq!(
        sanitize_egress_user_error(&err_403),
        "流量已用尽，请购买加油包或等待续期"
    );
    assert_eq!(sb.active_count(), 0, "sing-box must stop immediately on 403");
    assert_eq!(
        manager.active_bridge_count(),
        0,
        "must never fall back to wss_relay on 403"
    );

    // 3) Detailed API with explicit seat_id preserves structured code & forwards ?seat_id=
    let detailed_403 = manager
        .ensure_proxy_with_node_and_seat_fresh_detailed(
            &base,
            "sk-seat-test",
            Some("kr"),
            Some("es_paid_1"),
            None,
            None,
        )
        .await
        .expect_err("detailed 403 must return SeatForbidden");
    assert_eq!(
        detailed_403,
        EnsureProxyError::SeatForbidden {
            code: Some("suspended_quota".into()),
            message: "流量已用尽，请购买加油包或等待续期".into(),
        }
    );
    assert_eq!(
        seen_seat_ids.lock().unwrap().last().cloned().flatten().as_deref(),
        Some("es_paid_1")
    );

    // 4) 401 remains AuthFailed (distinct from 403 SeatForbidden)
    stage.store(2, Ordering::SeqCst);
    let err_401 = manager
        .ensure_proxy_with_node_fresh(&base, "sk-seat-test", Some("kr"), None, None)
        .await
        .expect_err("401 must fail closed");
    assert!(
        err_401.contains("CAT 出口配置鉴权失败（HTTP 401）"),
        "401 should still report auth failure, got: {err_401}"
    );
    let detailed_401 = manager
        .ensure_proxy_with_node_and_seat_fresh_detailed(
            &base,
            "sk-seat-test",
            Some("kr"),
            None,
            None,
            None,
        )
        .await
        .expect_err("detailed 401 must return AuthFailed");
    assert!(matches!(
        detailed_401,
        EnsureProxyError::AuthFailed { status: 401, .. }
    ));

    manager.shutdown();
    server.abort();
    let _ = std::fs::remove_dir_all(&tmp);
}
