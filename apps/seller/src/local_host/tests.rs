use super::mode::{has_limactl_in_runtime, origin_for_mode};
use super::probe::{loopback_http_client, verify_remote_target};
use super::*;
use std::path::Path;

#[test]
fn default_mode_is_local_host_19701() {
    let mode = TargetMode::default();
    assert_eq!(
        mode,
        TargetMode::LocalHost {
            bind: "127.0.0.1:19701".into()
        }
    );
    assert!(validate_target_mode(&mode).is_ok());

    let json = serde_json::to_value(&mode).unwrap();
    assert_eq!(json["mode"], "local_host");
    assert_eq!(json["bind"], "127.0.0.1:19701");
}

#[test]
fn validation_rejects_non_loopback_local_bind_and_unsafe_remote_urls() {
    // Non-loopback LocalHost bind must be rejected.
    assert!(validate_target_mode(&TargetMode::LocalHost {
        bind: "0.0.0.0:19701".into(),
    })
    .is_err());
    assert!(validate_target_mode(&TargetMode::LocalHost {
        bind: "192.168.1.10:19701".into(),
    })
    .is_err());
    assert!(validate_target_mode(&TargetMode::LocalHost {
        bind: "not-an-addr".into(),
    })
    .is_err());

    // Loopback LocalHost binds succeed (IPv4 and IPv6, including ephemeral port 0).
    assert!(validate_target_mode(&TargetMode::LocalHost {
        bind: "127.0.0.1:0".into(),
    })
    .is_ok());
    assert!(validate_target_mode(&TargetMode::LocalHost {
        bind: "[::1]:19701".into(),
    })
    .is_ok());

    // RemoteVps: non-HTTPS remote URL must be rejected.
    assert!(validate_target_mode(&TargetMode::RemoteVps {
        base_url: "http://vps.example.com:19700".into(),
        label: None,
    })
    .is_err());
    // RemoteVps: credentials / query / fragment must be rejected.
    assert!(validate_target_mode(&TargetMode::RemoteVps {
        base_url: "https://user:pass@vps.example.com".into(),
        label: None,
    })
    .is_err());
    assert!(validate_target_mode(&TargetMode::RemoteVps {
        base_url: "https://vps.example.com?token=abc".into(),
        label: None,
    })
    .is_err());
    assert!(validate_target_mode(&TargetMode::RemoteVps {
        base_url: "https://vps.example.com#frag".into(),
        label: None,
    })
    .is_err());
    assert!(validate_target_mode(&TargetMode::RemoteVps {
        base_url: "ftp://vps.example.com".into(),
        label: None,
    })
    .is_err());

    // RemoteVps: https:// and loopback http:// are allowed.
    assert!(validate_target_mode(&TargetMode::RemoteVps {
        base_url: "https://vps.example.com/".into(),
        label: Some("Tokyo".into()),
    })
    .is_ok());
    assert!(validate_target_mode(&TargetMode::RemoteVps {
        base_url: "http://127.0.0.1:19700".into(),
        label: Some("SSH Tunnel".into()),
    })
    .is_ok());
    assert!(validate_target_mode(&TargetMode::RemoteVps {
        base_url: "http://localhost:19700".into(),
        label: None,
    })
    .is_ok());
}

#[test]
fn target_mode_atomic_persistence_round_trip() {
    let dir = std::env::temp_dir().join(format!("local-host-persist-{}", uuid::Uuid::new_v4()));
    let path = dir.join(TARGET_MODE_FILE);

    // Missing file defaults to LocalHost.
    assert_eq!(load_target_mode(&path), TargetMode::default());

    let remote = TargetMode::RemoteVps {
        base_url: "https://node.example.com/".into(),
        label: Some("  SG VPS  ".into()),
    };
    save_target_mode(&path, &remote).unwrap();
    let loaded = load_target_mode(&path);
    assert_eq!(
        loaded,
        TargetMode::RemoteVps {
            base_url: "https://node.example.com".into(),
            label: Some("SG VPS".into()),
        }
    );

    // Ensure remote token is never written into target-mode.json.
    let raw = std::fs::read_to_string(&path).unwrap();
    assert!(!raw.contains("token"));

    // Corrupt JSON safely falls back to LocalHost default.
    std::fs::write(&path, b"{not json").unwrap();
    assert_eq!(load_target_mode(&path), TargetMode::default());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn in_process_local_host_serves_healthz_and_status_without_vm_or_platform() {
    crate::testenv::with_temp_data_dir("local-host-serve", || {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let cfg_path = PathBuf::from(crate::state::data_dir()).join(TARGET_MODE_FILE);
            save_target_mode(
                &cfg_path,
                &TargetMode::LocalHost {
                    bind: "127.0.0.1:0".into(),
                },
            )
            .unwrap();

            let state = LocalHostState::from_config_path(cfg_path.clone());
            let view = state.start_local_host().await.unwrap();
            assert_eq!(view.mode, "local_host");
            assert!(view.healthy);
            let active_url = view.active_url.clone().expect("active_url");
            let token = view.token.clone().expect("control token");
            assert!(active_url.starts_with("http://127.0.0.1:"));
            assert!(state.is_origin_allowed(&active_url));

            let http = loopback_http_client(Duration::from_secs(3)).unwrap();
            let health = http
                .get(format!("{active_url}/healthz"))
                .send()
                .await
                .unwrap();
            assert_eq!(health.status(), reqwest::StatusCode::OK);
            let health_json: serde_json::Value = health.json().await.unwrap();
            assert_eq!(health_json["ok"], true);
            assert_eq!(health_json["name"], "channel-node");

            let status = http
                .get(format!("{active_url}/api/status"))
                .bearer_auth(&token)
                .send()
                .await
                .unwrap();
            assert_eq!(status.status(), reqwest::StatusCode::OK);
            let status_json: serde_json::Value = status.json().await.unwrap();
            assert_eq!(status_json["vm_workspace"], false);
            assert_eq!(status_json["runtime"]["connection"], "unbound");

            // 1. Unreachable RemoteVps must fail BEFORE committing and preserve running LocalHost.
            let unreachable = state
                .set_target_mode(
                    TargetMode::RemoteVps {
                        base_url: "http://127.0.0.1:1".into(),
                        label: Some("Offline Test".into()),
                    },
                    Some("secret-vps-token-xyz".into()),
                )
                .await;
            assert!(unreachable.is_err());
            assert!(matches!(state.current_mode(), TargetMode::LocalHost { .. }));
            assert!(state.running_app().await.is_some());

            // 2. Reachable RemoteVps with wrong control.token must return auth error and keep LocalHost intact.
            let mock_remote_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let mock_remote_url = format!("http://{}", mock_remote_listener.local_addr().unwrap());
            let mock_remote = tokio::spawn(async move {
                use axum::{
                    http::{HeaderMap, StatusCode},
                    routing::get,
                    Json, Router,
                };
                let router = Router::new().route(
                    "/api/status",
                    get(|headers: HeaderMap| async move {
                        match headers.get("authorization").and_then(|v| v.to_str().ok()) {
                            Some("Bearer secret-vps-token-xyz") => (
                                StatusCode::OK,
                                Json(serde_json::json!({
                                    "version": "0.1.0",
                                    "runtime": {"connection": "unbound"}
                                })),
                            ),
                            _ => (
                                StatusCode::UNAUTHORIZED,
                                Json(serde_json::json!({"error": "unauthorized"})),
                            ),
                        }
                    }),
                );
                axum::serve(mock_remote_listener, router).await.unwrap();
            });

            let bad_auth = state
                .set_target_mode(
                    TargetMode::RemoteVps {
                        base_url: mock_remote_url.clone(),
                        label: Some("Wrong Token".into()),
                    },
                    Some("wrong-token".into()),
                )
                .await
                .unwrap_err();
            assert!(
                bad_auth.to_string().contains("远程节点认证失败"),
                "unexpected error: {bad_auth}"
            );
            assert!(matches!(state.current_mode(), TargetMode::LocalHost { .. }));
            assert!(state.running_app().await.is_some());
            assert_eq!(get_remote_vps_token().ok().flatten(), None);

            // 3. Valid RemoteVps token succeeds, stores token in keychain only (never in target-mode.json),
            //    and cleanly shuts down the in-process LocalHost server.
            let switched = state
                .set_target_mode(
                    TargetMode::RemoteVps {
                        base_url: mock_remote_url.clone(),
                        label: Some("Live Remote".into()),
                    },
                    Some("secret-vps-token-xyz".into()),
                )
                .await
                .unwrap();
            assert_eq!(switched.mode, "remote_vps");
            assert!(switched.healthy);
            assert!(switched.has_remote_token);
            assert_eq!(switched.token.as_deref(), Some("secret-vps-token-xyz"));
            assert!(state.is_origin_allowed(&mock_remote_url));
            let persisted = std::fs::read_to_string(&cfg_path).unwrap();
            assert!(!persisted.contains("secret-vps-token-xyz"));

            // Old in-process server must now be shut down cleanly.
            assert!(state.running_app().await.is_none());
            assert!(
                http.get(format!("{active_url}/healthz"))
                    .send()
                    .await
                    .is_err(),
                "in-process local host should have shut down"
            );
            mock_remote.abort();
        });
    });
}

#[test]
fn legacy_vm_availability_detects_bundled_limactl_in_resources() {
    let dir = std::env::temp_dir().join(format!("legacy-vm-res-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let state = LocalHostState::from_config_path(dir.join(TARGET_MODE_FILE));
    state.set_resource_dir(Some(dir.clone()));

    let env_configured = std::env::var_os("MODELCAT_VM_DEV_DATA")
        .is_some_and(|v| !v.is_empty())
        || std::env::var_os("MODELCAT_VM_RUNTIME")
            .is_some_and(|v| has_limactl_in_runtime(Path::new(&v)));
    if !env_configured {
        assert!(!state.is_legacy_vm_available());
    }

    let limactl = dir.join("vm-runtime/lima/bin/limactl");
    std::fs::create_dir_all(limactl.parent().unwrap()).unwrap();
    std::fs::write(&limactl, b"#!/bin/sh\n").unwrap();
    assert!(state.is_legacy_vm_available());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn stale_legacy_vm_target_mode_falls_back_to_local_host_when_unavailable() {
    let env_configured = std::env::var_os("MODELCAT_VM_DEV_DATA")
        .is_some_and(|v| !v.is_empty())
        || std::env::var_os("MODELCAT_VM_RUNTIME")
            .is_some_and(|v| has_limactl_in_runtime(Path::new(&v)));
    let dir = std::env::temp_dir().join(format!("legacy-vm-fallback-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let cfg_path = dir.join(TARGET_MODE_FILE);
    save_target_mode(&cfg_path, &TargetMode::LegacyVm).unwrap();

    let state = LocalHostState::new();
    state.set_resource_dir(Some(dir.clone()));
    let loaded = state.configure_path(cfg_path.clone());
    if !env_configured {
        assert_eq!(loaded, TargetMode::default());
        assert_eq!(state.current_mode(), TargetMode::default());
        assert!(!state.is_legacy_vm());
    }

    // Once the legacy VM runtime binary is present, persisted legacy_vm is respected.
    let limactl = dir.join("vm-runtime/lima/bin/limactl");
    std::fs::create_dir_all(limactl.parent().unwrap()).unwrap();
    std::fs::write(&limactl, b"#!/bin/sh\n").unwrap();
    let reloaded = state.configure_path(cfg_path);
    assert_eq!(reloaded, TargetMode::LegacyVm);
    assert!(state.is_legacy_vm());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn remote_vps_preserves_subpath_while_authorizing_origin() {
    let mode = TargetMode::RemoteVps {
        base_url: "https://token.opendot.pro/node-kr/".into(),
        label: Some("Seoul".into()),
    }
    .normalized()
    .unwrap();
    assert_eq!(
        mode,
        TargetMode::RemoteVps {
            base_url: "https://token.opendot.pro/node-kr".into(),
            label: Some("Seoul".into()),
        }
    );
    assert_eq!(
        origin_for_mode(&mode).as_deref(),
        Some("https://token.opendot.pro")
    );

    tokio::runtime::Runtime::new().unwrap().block_on(async {
        let router = axum::Router::new().route(
            "/node-kr/api/status",
            axum::routing::get(|headers: axum::http::HeaderMap| async move {
                if headers
                    .get(axum::http::header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    == Some("Bearer tok-subpath")
                {
                    (
                        axum::http::StatusCode::OK,
                        axum::Json(serde_json::json!({"version": "0.1.0", "runtime": {}})),
                    )
                } else {
                    (
                        axum::http::StatusCode::UNAUTHORIZED,
                        axum::Json(serde_json::json!({"error": "unauthorized"})),
                    )
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

        let base = format!("http://{addr}/node-kr");
        verify_remote_target(&base, Some("tok-subpath"))
            .await
            .expect("subpath remote verify should succeed");
        assert!(verify_remote_target(&base, Some("wrong")).await.is_err());

        srv.abort();
    });
}

#[test]
fn local_host_enforces_personal_market_pause_and_keeps_private_bridge_enabled() {
    crate::testenv::with_temp_data_dir("local-host-personal-guard", || {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            // Seed persisted config with legacy paused=false (market selling active)
            // and private_bridge_paused=false.
            let seeded = crate::state::App::open_for_mode(false).await.unwrap();
            let mut cfg = seeded.config.read().await.clone();
            assert!(cfg.paused, "Config::default() must default paused=true");
            assert!(
                !cfg.private_bridge_paused,
                "Config::default() must default private_bridge_paused=false"
            );
            cfg.paused = false;
            cfg.private_bridge_paused = false;
            seeded.save_config(cfg).await.unwrap();
            drop(seeded);

            // Starting desktop LocalHostState must force paused=true while keeping
            // private_bridge_paused=false intact for personal self-use.
            let cfg_path = PathBuf::from(crate::state::data_dir()).join(TARGET_MODE_FILE);
            save_target_mode(
                &cfg_path,
                &TargetMode::LocalHost {
                    bind: "127.0.0.1:0".into(),
                },
            )
            .unwrap();
            let state = LocalHostState::from_config_path(cfg_path);
            let view = state.start_local_host().await.unwrap();
            assert!(view.healthy);

            let running_app = state.running_app().await.expect("running app");
            assert!(
                running_app.personal_only,
                "Desktop LocalHost App must run with personal_only=true"
            );
            let guard_cfg = running_app.config.read().await.clone();
            assert!(
                guard_cfg.paused,
                "Desktop LocalHost must enforce paused=true (no public market selling)"
            );
            assert!(
                !guard_cfg.private_bridge_paused,
                "Desktop LocalHost must keep private_bridge_paused=false for personal cross-device self-use"
            );
            state.shutdown_local_host().await;
        });
    });
}

#[test]
fn local_host_preserves_private_bridge_paused_true_and_refuses_attaching_unpaused_external_node() {
    crate::testenv::with_temp_data_dir("local-host-personal-preserve", || {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            // 1. Seed persisted config with paused=false and private_bridge_paused=true.
            let seeded = crate::state::App::open_for_mode(false).await.unwrap();
            let mut cfg = seeded.config.read().await.clone();
            cfg.paused = false;
            cfg.private_bridge_paused = true;
            seeded.save_config(cfg).await.unwrap();
            let control_token = seeded.token.clone();
            drop(seeded);

            // Starting LocalHost must force paused=true AND preserve private_bridge_paused=true!
            let cfg_path = PathBuf::from(crate::state::data_dir()).join(TARGET_MODE_FILE);
            save_target_mode(
                &cfg_path,
                &TargetMode::LocalHost {
                    bind: "127.0.0.1:0".into(),
                },
            )
            .unwrap();
            let state = LocalHostState::from_config_path(cfg_path.clone());
            let view = state.start_local_host().await.unwrap();
            assert!(view.healthy);
            let running_app = state.running_app().await.expect("running app");
            assert!(running_app.personal_only);
            {
                let c = running_app.config.read().await;
                assert!(c.paused);
                assert!(
                    c.private_bridge_paused,
                    "personal_only startup must preserve user's private_bridge_paused=true"
                );
            }
            // Simulate an active gateway connection state: shutdown_local_host() must not
            // spin for 5s in App::drain() after aborting gateway_handle.
            running_app.runtime.write().await.connection = "connected".into();
            let t0 = std::time::Instant::now();
            state.shutdown_local_host().await;
            assert!(
                t0.elapsed() < Duration::from_secs(2),
                "shutdown_local_host stalled for {:?}",
                t0.elapsed()
            );
            assert!(!state.is_exiting());
            assert!(state.begin_exit());
            assert!(state.is_exiting());
            assert!(!state.begin_exit());

            // 2. Mock an external unpaused channel-node on loopback with matching control.token.
            //    LocalHostState must refuse to adopt it in BOTH start_local_host and active_workspace_api!
            let ext_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let ext_addr = ext_listener.local_addr().unwrap();
            let ext_token = control_token.clone();
            let ext_paused = Arc::new(AtomicBool::new(false));
            let ext_paused_srv = Arc::clone(&ext_paused);
            let ext_srv = tokio::spawn(async move {
                use axum::{
                    http::{HeaderMap, StatusCode},
                    routing::get,
                    Json, Router,
                };
                let router = Router::new()
                    .route(
                        "/healthz",
                        get(|| async {
                            Json(serde_json::json!({"ok": true, "name": "channel-node"}))
                        }),
                    )
                    .route(
                        "/api/status",
                        get(move |headers: HeaderMap| {
                            let ext_token = ext_token.clone();
                            let ext_paused_srv = Arc::clone(&ext_paused_srv);
                            async move {
                                let expected = format!("Bearer {ext_token}");
                                if headers.get("authorization").and_then(|v| v.to_str().ok())
                                    == Some(expected.as_str())
                                {
                                    (
                                        StatusCode::OK,
                                        Json(serde_json::json!({
                                            "version": "0.1.0",
                                            "config": { "paused": ext_paused_srv.load(Ordering::SeqCst) },
                                            "runtime": { "connection": "online" }
                                        })),
                                    )
                                } else {
                                    (
                                        StatusCode::UNAUTHORIZED,
                                        Json(serde_json::json!({"error": "unauthorized"})),
                                    )
                                }
                            }
                        }),
                    );
                axum::serve(ext_listener, router).await.unwrap();
            });

            save_target_mode(
                &cfg_path,
                &TargetMode::LocalHost {
                    bind: ext_addr.to_string(),
                },
            )
            .unwrap();
            let attach_state = LocalHostState::from_config_path(cfg_path);
            let err_start = attach_state.start_local_host().await.unwrap_err();
            assert!(
                err_start.to_string().contains("拒绝接管"),
                "must refuse unpaused external node on start: {err_start}"
            );
            let err_api = attach_state.active_workspace_api().await.unwrap_err();
            assert!(
                err_api.to_string().contains("拒绝接管"),
                "must refuse unpaused external node in active_workspace_api: {err_api}"
            );
            assert!(
                !attach_state.current_view().await.healthy,
                "current_view must not report unpaused external node as healthy"
            );

            // Once the external node reports config.paused=true, attaching succeeds cleanly.
            ext_paused.store(true, Ordering::SeqCst);
            let ok_view = attach_state.start_local_host().await.unwrap();
            assert!(ok_view.healthy);
            assert!(attach_state.active_workspace_api().await.is_ok());

            ext_srv.abort();
        });
    });
}
