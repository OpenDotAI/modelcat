use std::collections::HashMap as StdHashMap;
use std::fs;
use std::net::TcpListener as StdTcpListener;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

use axum::{
    extract::Query,
    http::{HeaderMap, StatusCode},
    routing::get,
    Router,
};
use tokio::net::TcpListener;

use super::config::DEFAULT_AI_DOMAINS;
use super::profile::{
    build_egress_profile_ipv4_client, extract_error_fields, send_egress_profile_request,
};
use super::*;

pub(super) fn sample_profile() -> EgressProfile {
    EgressProfile {
        mode: "anytls".into(),
        seat_id: "es_test_01".into(),
        node_id: "en_kr_01".into(),
        region: "kr".into(),
        ip_type: "isp".into(),
        tier: "dedicated".into(),
        node_status: "online".into(),
        quota_bytes: None,
        bonus_quota_bytes: None,
        used_bytes: None,
        bandwidth_mbps: None,
        expires_at: None,
        seat_status: None,
        provisioned: None,
        anytls: AnyTlsSpec {
            server: "kr-isp.example.net".into(),
            server_port: 8443,
            sni: "sni.example.net".into(),
            username: "seat_es_test_01".into(),
            password: "super-secret-anytls-password-9999".into(),
            insecure: false,
        },
        rules: EgressRules {
            ai_processes: vec![
                "Claude".into(),
                "claude".into(),
                "codex".into(),
                "Antigravity".into(),
                "agy".into(),
                "Cursor".into(),
            ],
            ai_domains: vec![
                "anthropic.com".into(),
                "claude.ai".into(),
                "clau.de".into(),
                "openai.com".into(),
                "googleapis.com".into(),
            ],
        },
        fallback_wss_relay: true,
    }
}

#[test]
fn debug_and_redacted_summary_never_leak_secrets() {
    let profile = sample_profile();
    let dbg_profile = format!("{profile:?}");
    assert!(!dbg_profile.contains("super-secret-anytls-password-9999"));
    assert!(dbg_profile.contains("[REDACTED]"));

    let summary_val = profile.redacted_summary();
    let summary = summary_val.to_string();
    assert!(!summary.contains("super-secret-anytls-password-9999"));
    assert!(!summary.contains("sup"));
    assert!(!summary.contains("9999"));
    assert_eq!(summary_val["anytls"]["password_masked"], "[REDACTED]");

    let auth_bearer = EgressAuth::Bearer("sk-top-secret-token-12345".into());
    assert!(!format!("{auth_bearer:?}").contains("sk-top-secret-token-12345"));

    let auth_seller = EgressAuth::SellerNode {
        node_id: "node_42".into(),
        node_secret: "seller-secret-xyz".into(),
    };
    let dbg_seller = format!("{auth_seller:?}");
    assert!(dbg_seller.contains("node_42"));
    assert!(!dbg_seller.contains("seller-secret-xyz"));
}

#[test]
fn build_singbox_config_local_proxy_mode() {
    let profile = sample_profile();
    let cfg = build_singbox_config(&profile, 18443, EngineMode::LocalProxy);

    assert_eq!(cfg["log"]["level"], "warn");
    assert_eq!(cfg["log"]["timestamp"], true);

    let inbounds = cfg["inbounds"].as_array().expect("inbounds array");
    assert_eq!(inbounds.len(), 1);
    assert_eq!(inbounds[0]["type"], "mixed");
    assert_eq!(inbounds[0]["tag"], "mixed-in");
    assert_eq!(inbounds[0]["listen"], "127.0.0.1");
    assert_eq!(inbounds[0]["listen_port"], 18443);

    let outbounds = cfg["outbounds"].as_array().expect("outbounds array");
    assert_eq!(outbounds.len(), 2);
    assert_eq!(outbounds[0]["type"], "anytls");
    assert_eq!(outbounds[0]["tag"], "anytls-out");
    assert_eq!(outbounds[0]["server"], "kr-isp.example.net");
    assert_eq!(outbounds[0]["server_port"], 8443);
    assert_eq!(outbounds[0]["password"], "super-secret-anytls-password-9999");
    assert_eq!(outbounds[0]["tls"]["enabled"], true);
    assert_eq!(outbounds[0]["tls"]["server_name"], "sni.example.net");
    assert_eq!(outbounds[0]["tls"]["insecure"], false);
    assert_eq!(outbounds[1]["type"], "direct");
    assert_eq!(outbounds[1]["tag"], "direct-out");

    // LocalProxy mode enforces AI-domain split routing (fail-closed AI allowlist via
    // anytls-out, non-AI traffic direct via direct-out) for BOTH dedicated and shared tiers.
    assert_eq!(cfg["route"]["final"], "direct-out");
    let rules = cfg["route"]["rules"]
        .as_array()
        .expect("LocalProxy route rules array");
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0]["outbound"], "anytls-out");
    let suffixes: Vec<&str> = rules[0]["domain_suffix"]
        .as_array()
        .expect("domain_suffix array")
        .iter()
        .map(|v| v.as_str().expect("domain string"))
        .collect();
    assert_eq!(
        suffixes,
        vec![
            "anthropic.com",
            "claude.ai",
            "clau.de",
            "openai.com",
            "googleapis.com",
            "challenges.cloudflare.com",
        ]
    );
    assert!(!suffixes.contains(&"registry.npmjs.org"));
    assert!(!suffixes.contains(&"pypi.org"));
    assert!(!suffixes.contains(&"crates.io"));
    assert!(!suffixes.contains(&"example.com"));

    // Shared tier uses the exact same split-routing policy.
    let mut shared_profile = sample_profile();
    shared_profile.tier = "shared".into();
    let shared_cfg = build_singbox_config(&shared_profile, 18445, EngineMode::LocalProxy);
    assert_eq!(shared_cfg["route"]["final"], "direct-out");
    assert_eq!(shared_cfg["route"]["rules"][0]["outbound"], "anytls-out");
    assert_eq!(
        shared_cfg["route"]["rules"][0]["domain_suffix"],
        cfg["route"]["rules"][0]["domain_suffix"]
    );
}

#[test]
fn build_singbox_config_local_proxy_empty_domains_uses_fallback_allowlist_and_normalizes() {
    // 1) Empty / whitespace-only ai_domains activates built-in fallback allowlist (never global anytls-out).
    let mut empty_profile = sample_profile();
    empty_profile.rules.ai_domains = vec!["   ".into(), "".into()];
    let cfg = build_singbox_config(&empty_profile, 18446, EngineMode::LocalProxy);
    assert_eq!(cfg["route"]["final"], "direct-out");
    let rules = cfg["route"]["rules"].as_array().expect("route rules");
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0]["outbound"], "anytls-out");
    let suffixes: Vec<&str> = rules[0]["domain_suffix"]
        .as_array()
        .expect("domain_suffix")
        .iter()
        .map(|v| v.as_str().expect("domain string"))
        .collect();
    assert_eq!(suffixes.len(), DEFAULT_AI_DOMAINS.len());
    for required in [
        "openai.com",
        "anthropic.com",
        "claude.ai",
        "antigravity.google",
        "challenges.cloudflare.com",
        "cursor.com",
        "github.com",
    ] {
        assert!(
            suffixes.contains(&required),
            "fallback allowlist must contain {required}"
        );
    }

    // 2) Normalization trims, lowercases, deduplicates, and always includes challenges.cloudflare.com.
    let mut messy = sample_profile();
    messy.rules.ai_domains = vec![
        " OpenAI.COM ".into(),
        "openai.com".into(),
        "".into(),
        "  Anthropic.Com".into(),
        "ANTIGRAVITY.GOOGLE".into(),
    ];
    assert_eq!(
        effective_ai_domains(&messy),
        vec![
            "openai.com",
            "anthropic.com",
            "antigravity.google",
            "challenges.cloudflare.com",
        ]
    );
}

#[test]
fn build_singbox_config_process_tun_mode() {
    let profile = sample_profile();
    let cfg = build_singbox_config(&profile, 18444, EngineMode::ProcessTun);

    let inbounds = cfg["inbounds"].as_array().expect("inbounds array");
    assert_eq!(inbounds.len(), 2);
    assert_eq!(inbounds[0]["type"], "mixed");
    assert_eq!(inbounds[0]["tag"], "mixed-in");
    assert_eq!(inbounds[0]["listen_port"], 18444);

    assert_eq!(inbounds[1]["type"], "tun");
    assert_eq!(inbounds[1]["tag"], "tun-in");
    assert_eq!(
        inbounds[1]["address"],
        serde_json::json!(["172.19.0.1/30", "fdfe:dcba:9876::1/126"])
    );
    assert_eq!(inbounds[1]["auto_route"], true);
    assert_eq!(inbounds[1]["strict_route"], false);
    assert_eq!(inbounds[1]["stack"], "system");

    // DNS section routes protected AI domains/processes via remote DoH over anytls-out.
    let dns_servers = cfg["dns"]["servers"].as_array().expect("dns servers");
    assert_eq!(dns_servers.len(), 2);
    assert_eq!(dns_servers[0]["type"], "https");
    assert_eq!(dns_servers[0]["tag"], "dns-remote");
    assert_eq!(dns_servers[0]["server"], "1.1.1.1");
    assert_eq!(dns_servers[0]["detour"], "anytls-out");
    assert_eq!(dns_servers[1]["type"], "local");
    assert_eq!(dns_servers[1]["tag"], "dns-local");
    assert_eq!(cfg["dns"]["final"], "dns-local");
    let dns_rules = cfg["dns"]["rules"].as_array().expect("dns rules");
    assert_eq!(dns_rules.len(), 2);
    assert_eq!(dns_rules[0]["server"], "dns-remote");
    assert_eq!(dns_rules[1]["server"], "dns-remote");

    // Route section prevents routing loops, sniffs & hijacks DNS, and routes AI traffic via anytls-out.
    assert_eq!(cfg["route"]["auto_detect_interface"], true);
    assert_eq!(cfg["route"]["default_domain_resolver"], "dns-local");
    assert_eq!(cfg["route"]["final"], "direct-out");
    let rules = cfg["route"]["rules"].as_array().expect("route rules");
    assert_eq!(rules.len(), 5);
    assert_eq!(rules[0], serde_json::json!({"action": "sniff"}));
    assert_eq!(
        rules[1],
        serde_json::json!({"protocol": "dns", "action": "hijack-dns"})
    );
    assert_eq!(rules[2]["inbound"], serde_json::json!(["mixed-in"]));
    assert_eq!(rules[2]["outbound"], "anytls-out");
    assert_eq!(
        rules[3]["process_name"],
        serde_json::json!(["Claude", "claude", "codex", "Antigravity", "agy", "Cursor"])
    );
    assert_eq!(rules[3]["outbound"], "anytls-out");
    assert_eq!(
        rules[4]["domain_suffix"],
        serde_json::json!([
            "anthropic.com",
            "claude.ai",
            "clau.de",
            "openai.com",
            "googleapis.com"
        ])
    );
    assert_eq!(rules[4]["outbound"], "anytls-out");

    // Empirically verify both LocalProxy and ProcessTun configs against real sing-box-trimmed when present.
    let bin = PathBuf::from("/Volumes/Lexar SSD/Dev/modelcat/builds/sing-box-trimmed");
    if bin.is_file() {
        let tmp = std::env::temp_dir().join(format!("mc-sb-check-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        for (name, mode, port) in [
            ("local", EngineMode::LocalProxy, 18443),
            ("tun", EngineMode::ProcessTun, 18444),
        ] {
            let path = tmp.join(format!("{name}.json"));
            let generated = build_singbox_config(&profile, port, mode);
            fs::write(&path, serde_json::to_vec_pretty(&generated).unwrap()).unwrap();
            let out = Command::new(&bin)
                .args(["check", "-c"])
                .arg(&path)
                .output()
                .expect("run sing-box-trimmed check");
            let stdout = String::from_utf8_lossy(&out.stdout);
            let stderr = String::from_utf8_lossy(&out.stderr);
            assert!(
                out.status.success(),
                "sing-box check failed for {name}: stdout={stdout:?} stderr={stderr:?}"
            );
            assert!(
                stdout.trim().is_empty() && stderr.trim().is_empty(),
                "sing-box check emitted warnings/deprecations for {name}: stdout={stdout:?} stderr={stderr:?}"
            );
        }
        let _ = fs::remove_dir_all(&tmp);
    }
}

#[test]
fn parse_netstat_tun_conflict_detects_global_tun_and_ignores_scoped_or_self() {
    // Real macOS netstat sample with Clash/sing-box TUN on utun1024 + Tailscale scoped utun6.
    let with_clash = r#"
Routing tables

Internet:
Destination        Gateway            Flags               Netif Expire
default            192.168.110.1      UGScg                 en1
default            link#40            UCSIg               utun6
128.0/1            198.18.0.1         UGSc             utun1024
"#;
    let conflict = parse_netstat_tun_conflict(with_clash).expect("should detect utun1024");
    assert!(conflict.contains("utun1024"));
    assert!(!conflict.contains("utun6"));

    // Third-party sing-box/Clash/Hiddify using 172.19.0.1 MUST be detected as a conflict!
    let third_party_172 = r#"
Routing tables

Internet:
Destination        Gateway            Flags               Netif Expire
default            192.168.110.1      UGScg                 en1
default            link#40            UCSIg               utun6
0/1                172.19.0.1         UGSc                utun9
128.0/1            172.19.0.1         UGSc                utun9
"#;
    let conflict_172 =
        parse_netstat_tun_conflict(third_party_172).expect("should detect 172.19.0.1 utun9");
    assert!(conflict_172.contains("utun9"));
    assert!(!conflict_172.contains("utun6"));

    // Interface-scoped (`I` flag) default AND split default routes do NOT hijack global traffic.
    let scoped_only = r#"
Routing tables

Internet:
Destination        Gateway            Flags               Netif Expire
default            192.168.110.1      UGScg                 en1
default            link#40            UCSIg               utun6
0/1                172.19.0.1         UGScI               utun7
128.0/1            172.19.0.1         UGScI               utun7
"#;
    assert_eq!(parse_netstat_tun_conflict(scoped_only), None);

    // Non-scoped global default via utun4 -> conflict.
    let vpn_default = r#"
Destination        Gateway            Flags               Netif Expire
default            10.8.0.1           UGScg               utun4
"#;
    let vpn_conflict = parse_netstat_tun_conflict(vpn_default).expect("should detect utun4");
    assert!(vpn_conflict.contains("utun4"));
}

#[tokio::test]
async fn fetch_egress_profile_classifies_status_before_truncated_body_read() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    for (status_line, expected_kind) in [
        ("HTTP/1.1 503 Service Unavailable", 503u16),
        ("HTTP/1.1 401 Unauthorized", 401u16),
        ("HTTP/1.1 403 Forbidden", 403u16),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = [0u8; 2048];
                let _ = sock.read(&mut buf).await;
                // Send headers claiming 512 bytes, write truncated partial JSON, then abruptly close.
                let raw = format!(
                    "{status_line}\r\nContent-Type: application/json\r\nContent-Length: 512\r\nConnection: close\r\n\r\n{{\"error\":{{\"code\":\"trunc"
                );
                let _ = sock.write_all(raw.as_bytes()).await;
                let _ = sock.shutdown().await;
            }
        });

        let base = format!("http://{addr}");
        let err =
            fetch_egress_profile(&base, &EgressAuth::Bearer("sk-test".into()), None, None)
                .await
                .expect_err("truncated 503/401/403 must fail closed");
        match expected_kind {
            503 => {
                assert!(
                    matches!(err, EgressProfileError::NodeUnavailable { .. }),
                    "truncated 503 must map to NodeUnavailable, got {err:?}"
                );
            }
            401 => {
                assert!(
                    matches!(err, EgressProfileError::AuthFailed { status: 401, .. }),
                    "truncated 401 must map to AuthFailed(401), got {err:?}"
                );
            }
            403 => match err {
                EgressProfileError::SeatForbidden {
                    status: 403,
                    message,
                    ..
                } => {
                    assert!(
                        !message.contains('{'),
                        "truncated 403 must never dump raw JSON, got {message:?}"
                    );
                }
                other => panic!("truncated 403 must map to SeatForbidden(403), got {other:?}"),
            },
            _ => unreachable!(),
        }
        let _ = srv.await;
    }
}

#[tokio::test]
async fn fetch_egress_profile_handles_all_contract_responses() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let app = Router::new().route(
        "/market/api/egress/profile",
        get(
            |headers: HeaderMap, Query(params): Query<StdHashMap<String, String>>| async move {
                let ua = headers
                    .get("user-agent")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                if ua != SINGBOX_PROFILE_USER_AGENT {
                    return (
                        StatusCode::BAD_REQUEST,
                        r#"{"error":{"code":"bad_ua","message":"wrong user-agent"}}"#.to_owned(),
                    );
                }

                let auth = headers
                    .get("authorization")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                let node_id = headers
                    .get("x-node-id")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");

                if auth == "Bearer sk-anytls"
                    || (auth == "Bearer node-sec-1" && node_id == "node-1")
                {
                    let region = params
                        .get("region")
                        .cloned()
                        .unwrap_or_else(|| "kr".to_owned());
                    let seat_id = params
                        .get("seat_id")
                        .cloned()
                        .unwrap_or_else(|| "es_live_1".to_owned());
                    let payload = serde_json::json!({
                        "mode": "anytls",
                        "seat_id": seat_id,
                        "node_id": "en_kr_1",
                        "region": region,
                        "ip_type": "isp",
                        "tier": "dedicated",
                        "node_status": "online",
                        "anytls": {
                            "server": "kr.cat.example",
                            "server_port": 8443,
                            "sni": "kr.cat.example",
                            "username": "seat_es_live_1",
                            "password": "pw_secret_value",
                            "insecure": false
                        },
                        "rules": {
                            "ai_processes": ["Claude", "codex"],
                            "ai_domains": ["claude.ai", "clau.de"]
                        },
                        "fallback_wss_relay": true
                    });
                    (StatusCode::OK, payload.to_string())
                } else if auth == "Bearer sk-telemetry" {
                    let payload = serde_json::json!({
                        "mode": "anytls",
                        "seat_id": "es_paid_9",
                        "node_id": "en_jp_2",
                        "region": "jp",
                        "ip_type": "residential",
                        "tier": "shared",
                        "node_status": "online",
                        "quota_bytes": 107_374_182_400_i64,
                        "bonus_quota_bytes": 21_474_836_480_i64,
                        "used_bytes": 13_314_398_618_i64,
                        "bandwidth_mbps": 100,
                        "expires_at": "2027-01-08T00:00:00Z",
                        "seat_status": "active",
                        "provisioned": true,
                        "anytls": {
                            "server": "jp.cat.example",
                            "server_port": 8443,
                            "sni": "jp.cat.example",
                            "username": "seat_es_paid_9",
                            "password": "pw_secret_telemetry",
                            "insecure": false
                        },
                        "fallback_wss_relay": false
                    });
                    (StatusCode::OK, payload.to_string())
                } else if auth == "Bearer sk-wss" {
                    (
                        StatusCode::OK,
                        r#"{"mode":"wss_relay","fallback_wss_relay":true}"#.to_owned(),
                    )
                } else if auth == "Bearer sk-offline" {
                    (
                        StatusCode::SERVICE_UNAVAILABLE,
                        r#"{"error":{"code":"egress_node_unavailable","message":"assigned kr node is offline"}}"#.to_owned(),
                    )
                } else if auth == "Bearer sk-quota-exhausted" {
                    (
                        StatusCode::FORBIDDEN,
                        r#"{"error":"流量已用尽，请购买加油包或等待续期","code":"suspended_quota"}"#.to_owned(),
                    )
                } else if auth == "Bearer sk-old-cat" {
                    (StatusCode::NOT_FOUND, r#"{"error":"not found"}"#.to_owned())
                } else {
                    (
                        StatusCode::UNAUTHORIZED,
                        r#"{"error":{"code":"unauthorized","message":"invalid key"}}"#.to_owned(),
                    )
                }
            },
        ),
    );

    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let base = format!("http://{addr}");

    // 1) 200 anytls (Buyer Bearer + region + optional seat_id query param)
    let ok = fetch_egress_profile(
        &base,
        &EgressAuth::Bearer("sk-anytls".into()),
        Some("JP"),
        Some("es_custom_42"),
    )
    .await
    .expect("200 anytls");
    match ok {
        EgressProfileOutcome::AnyTls(p) => {
            assert_eq!(p.seat_id, "es_custom_42");
            assert_eq!(p.region, "jp");
            assert_eq!(p.anytls.server, "kr.cat.example");
            assert_eq!(p.anytls.server_port, 8443);
            assert_eq!(p.rules.ai_domains, vec!["claude.ai", "clau.de"]);
            // Backward compat: older CAT responses omit telemetry fields cleanly.
            assert_eq!(p.quota_bytes, None);
            assert_eq!(p.bonus_quota_bytes, None);
            assert_eq!(p.used_bytes, None);
            assert_eq!(p.bandwidth_mbps, None);
            assert_eq!(p.expires_at, None);
            assert_eq!(p.seat_status, None);
            assert_eq!(p.provisioned, None);
        }
        other => panic!("expected AnyTls, got {other:?}"),
    }

    // 1b) 200 anytls with Phase 1+2 optional telemetry fields populated
    let paid = fetch_egress_profile(&base, &EgressAuth::Bearer("sk-telemetry".into()), None, None)
        .await
        .expect("200 anytls with telemetry");
    match paid {
        EgressProfileOutcome::AnyTls(p) => {
            assert_eq!(p.seat_id, "es_paid_9");
            assert_eq!(p.tier, "shared");
            assert_eq!(p.quota_bytes, Some(107_374_182_400));
            assert_eq!(p.bonus_quota_bytes, Some(21_474_836_480));
            assert_eq!(p.used_bytes, Some(13_314_398_618));
            assert_eq!(p.bandwidth_mbps, Some(100));
            assert_eq!(p.expires_at.as_deref(), Some("2027-01-08T00:00:00Z"));
            assert_eq!(p.seat_status.as_deref(), Some("active"));
            assert_eq!(p.provisioned, Some(true));
            let summary = p.redacted_summary();
            assert_eq!(summary["quota_bytes"], 107_374_182_400_i64);
            assert_eq!(summary["bandwidth_mbps"], 100);
            assert_eq!(summary["anytls"]["password_masked"], "[REDACTED]");
            assert!(!summary.to_string().contains("pw_secret_telemetry"));
        }
        other => panic!("expected AnyTls with telemetry, got {other:?}"),
    }

    // 2) 200 anytls (SellerNode X-Node-ID + Bearer node_secret)
    let seller_ok = fetch_egress_profile(
        &base,
        &EgressAuth::SellerNode {
            node_id: "node-1".into(),
            node_secret: "node-sec-1".into(),
        },
        None,
        None,
    )
    .await
    .expect("seller 200 anytls");
    assert!(matches!(seller_ok, EgressProfileOutcome::AnyTls(_)));

    // 3) 200 wss_relay -> WssRelayFallback
    let wss = fetch_egress_profile(&base, &EgressAuth::Bearer("sk-wss".into()), None, None)
        .await
        .expect("200 wss_relay");
    assert_eq!(wss, EgressProfileOutcome::WssRelayFallback);

    // 4) 404 (older CAT server) -> WssRelayFallback
    let legacy =
        fetch_egress_profile(&base, &EgressAuth::Bearer("sk-old-cat".into()), None, None)
            .await
            .expect("404 fallback");
    assert_eq!(legacy, EgressProfileOutcome::WssRelayFallback);

    // 5) 503 egress_node_unavailable -> STRICT FAIL-CLOSED Err
    let err_503 =
        fetch_egress_profile(&base, &EgressAuth::Bearer("sk-offline".into()), None, None)
            .await
            .expect_err("503 must fail closed");
    match err_503 {
        EgressProfileError::NodeUnavailable { code, message } => {
            assert_eq!(code, "egress_node_unavailable");
            assert!(message.contains("offline"));
        }
        other => panic!("expected NodeUnavailable, got {other:?}"),
    }

    // 6) 401 -> AuthFailed Err
    let err_401 = fetch_egress_profile(&base, &EgressAuth::Bearer("sk-bad".into()), None, None)
        .await
        .expect_err("401 must error");
    assert!(matches!(
        err_401,
        EgressProfileError::AuthFailed { status: 401, .. }
    ));

    // 7) 403 -> SeatForbidden Err (distinct from 401 AuthFailed, preserves exact Chinese message!)
    let err_403 = fetch_egress_profile(
        &base,
        &EgressAuth::Bearer("sk-quota-exhausted".into()),
        None,
        None,
    )
    .await
    .expect_err("403 must fail closed as SeatForbidden");
    match err_403 {
        EgressProfileError::SeatForbidden {
            status,
            code,
            message,
        } => {
            assert_eq!(status, 403);
            assert_eq!(code.as_deref(), Some("suspended_quota"));
            assert_eq!(message, "流量已用尽，请购买加油包或等待续期");
        }
        other => panic!("expected SeatForbidden, got {other:?}"),
    }

    server.abort();
}

#[tokio::test]
async fn fetch_egress_profile_falls_back_to_ipv4_on_connect_error_and_skips_ipv6_literals() {
    use axum::{http::HeaderMap, routing::get, Json, Router};
    use std::net::{IpAddr, Ipv4Addr};

    assert_eq!(PROFILE_CONNECT_TIMEOUT, Duration::from_secs(6));

    // Helper builds IPv4 fallback client for domain hosts only, skipping IPv4 & IPv6 literals.
    let domain_url = reqwest::Url::parse("https://token.opendot.pro/market/api/egress/profile")
        .unwrap();
    let ipv4_url =
        reqwest::Url::parse("http://127.0.0.1:8080/market/api/egress/profile").unwrap();
    let ipv6_url =
        reqwest::Url::parse("http://[::1]:8080/market/api/egress/profile").unwrap();
    assert!(build_egress_profile_ipv4_client(&domain_url).is_some());
    assert!(build_egress_profile_ipv4_client(&ipv4_url).is_none());
    assert!(build_egress_profile_ipv4_client(&ipv6_url).is_none());

    // Bind a closed port (simulating unreachable/blackholed primary path) and a live mock server.
    let closed_listener = StdTcpListener::bind("127.0.0.1:0").unwrap();
    let closed_addr = closed_listener.local_addr().unwrap();
    drop(closed_listener);

    let app = Router::new().route(
        "/market/api/egress/profile",
        get(|headers: HeaderMap| async move {
            assert_eq!(
                headers.get("authorization").and_then(|v| v.to_str().ok()),
                Some("Bearer sk-ipv4-fallback")
            );
            assert_eq!(
                headers.get("cache-control").and_then(|v| v.to_str().ok()),
                Some("no-cache")
            );
            Json(serde_json::json!({
                "mode": "wss_relay"
            }))
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let live_addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    let primary = reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(5))
        .resolve("egress-ipv4-fallback.test", closed_addr)
        .build()
        .unwrap();
    let ipv4_fallback = reqwest::Client::builder()
        .no_proxy()
        .local_address(Some(IpAddr::V4(Ipv4Addr::UNSPECIFIED)))
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(5))
        .resolve("egress-ipv4-fallback.test", live_addr)
        .build()
        .unwrap();

    let target_url =
        reqwest::Url::parse("http://egress-ipv4-fallback.test/market/api/egress/profile")
            .unwrap();
    let resp = send_egress_profile_request(
        &target_url,
        &EgressAuth::Bearer("sk-ipv4-fallback".into()),
        true,
        &primary,
        Some(&ipv4_fallback),
    )
    .await
    .expect("connect failure on primary client must recover via IPv4 fallback");
    assert_eq!(resp.status().as_u16(), 200);
    let body: serde_json::Value = resp.json().await.unwrap();
    assert_eq!(body["mode"], "wss_relay");

    // Without IPv4 fallback (or for IPv6 literals), transport failure surfaces directly.
    let err = send_egress_profile_request(
        &target_url,
        &EgressAuth::Bearer("sk-ipv4-fallback".into()),
        false,
        &primary,
        None,
    )
    .await
    .expect_err("without IPv4 fallback, connect failure must error");
    assert!(matches!(err, EgressProfileError::Transport(_)));

    server.abort();
}

#[test]
fn extract_error_fields_handles_flat_nested_top_level_and_never_dumps_raw_json() {
    // 1) Flat string error + top-level code (CAT Phase 1+2 403 payload)
    assert_eq!(
        extract_error_fields(r#"{"error":"流量已用尽","code":"suspended_quota"}"#),
        (Some("suspended_quota".into()), Some("流量已用尽".into()))
    );

    // 2) Nested error object
    assert_eq!(
        extract_error_fields(
            r#"{"error":{"code":"egress_node_unavailable","message":"assigned kr node is offline"}}"#
        ),
        (
            Some("egress_node_unavailable".into()),
            Some("assigned kr node is offline".into())
        )
    );

    // 3) Top-level code + message without error wrapper
    assert_eq!(
        extract_error_fields(r#"{"code":"seat_expired","message":"固定出口已到期，请续费"}"#),
        (Some("seat_expired".into()), Some("固定出口已到期，请续费".into()))
    );

    // 4) Unrecognized valid JSON or truncated JSON NEVER dumps raw JSON to user
    assert_eq!(extract_error_fields(r#"{"ok":false,"detail":123}"#), (None, None));
    assert_eq!(extract_error_fields(r#"{"error":{"code":"trunc"#), (None, None));
    assert_eq!(extract_error_fields(r#""truncated json string"#), (None, None));
    assert_eq!(extract_error_fields("   "), (None, None));

    // 5) Plain-text gateway error preserved cleanly
    assert_eq!(
        extract_error_fields("502 Bad Gateway"),
        (None, Some("502 Bad Gateway".into()))
    );
}

#[test]
fn build_egress_profile_url_supports_region_and_optional_seat_id() {
    let bare = build_egress_profile_url("https://token.opendot.pro", None, None).unwrap();
    assert_eq!(bare.as_str(), "https://token.opendot.pro/market/api/egress/profile");

    let region_only =
        build_egress_profile_url("https://token.opendot.pro", Some("KR"), None).unwrap();
    assert_eq!(
        region_only.as_str(),
        "https://token.opendot.pro/market/api/egress/profile?region=kr"
    );

    let seat_only =
        build_egress_profile_url("https://token.opendot.pro", None, Some("es_seat_99"))
            .unwrap();
    assert_eq!(
        seat_only.as_str(),
        "https://token.opendot.pro/market/api/egress/profile?seat_id=es_seat_99"
    );

    let both = build_egress_profile_url(
        "https://token.opendot.pro",
        Some("jp"),
        Some("es_seat_99"),
    )
    .unwrap();
    assert_eq!(
        both.as_str(),
        "https://token.opendot.pro/market/api/egress/profile?region=jp&seat_id=es_seat_99"
    );

    // Whitespace-only seat_id is treated as absent.
    let blank_seat =
        build_egress_profile_url("https://token.opendot.pro", Some("sg"), Some("   ")).unwrap();
    assert_eq!(
        blank_seat.as_str(),
        "https://token.opendot.pro/market/api/egress/profile?region=sg"
    );

    // Invalid seat_id is rejected cleanly.
    let bad_seat = build_egress_profile_url(
        "https://token.opendot.pro",
        None,
        Some("bad/seat?id=1"),
    );
    assert!(matches!(bad_seat, Err(EgressProfileError::InvalidSeatId(_))));
}
