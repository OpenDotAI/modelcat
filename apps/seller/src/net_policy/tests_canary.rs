use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};
use std::time::Duration;

use super::tests_cache::spawn_mock_proxy;
use super::*;
use crate::config::Config;

#[test]
fn parse_cdn_cgi_trace_and_region_policy() {
    let trace = "fl=114f12\nh=challenges.cloudflare.com\nip=203.0.113.45\nts=1733136000.123\nvisit_scheme=https\nuag=ModelCat\ncolo=ICN\nsliver=none\nhttp=http/2\nloc=kr\ntls=TLSv1.3\n";
    let (ip, loc) = parse_cdn_cgi_trace(trace).unwrap();
    assert_eq!(ip, "203.0.113.45");
    assert_eq!(loc, "KR");

    assert!(is_restricted_region("codex", "CN"));
    assert!(is_restricted_region("codex", "hk"));
    assert!(is_restricted_region("antigravity", "RU"));
    assert!(is_restricted_region("antigravity", "IR"));
    assert!(!is_restricted_region("codex", "KR"));
    assert!(!is_restricted_region("antigravity", "US"));
    assert!(!is_restricted_region("codex", "SG"));

    assert!(parse_cdn_cgi_trace("loc=KR\n").is_err());
    assert!(parse_cdn_cgi_trace("ip=203.0.113.45\n").is_err());
    assert!(parse_cdn_cgi_trace("ip=not-an-ip\nloc=KR\n").is_err());

    assert!(is_loopback_target("http://127.0.0.1:8080/v1/responses"));
    assert!(is_loopback_target("http://localhost:19701/v1"));
    assert!(is_loopback_target("http://[::1]:8080/"));
    assert!(!is_loopback_target("https://chatgpt.com/backend-api/codex/responses"));
}

#[tokio::test]
async fn verify_egress_canary_caches_30s_and_fails_closed_on_restricted_or_dead_proxy() {
    let _lock = crate::codex_catalog::HOME_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    struct RestoreCanaryEnv(Option<std::ffi::OsString>);
    impl Drop for RestoreCanaryEnv {
        fn drop(&mut self) {
            match &self.0 {
                Some(v) => std::env::set_var("MODELCAT_CANARY_URL", v),
                None => std::env::remove_var("MODELCAT_CANARY_URL"),
            }
        }
    }
    let _canary_env = RestoreCanaryEnv(std::env::var_os("MODELCAT_CANARY_URL"));
    std::env::remove_var("MODELCAT_CANARY_URL");

    let kr_trace = "fl=10f1\nip=198.51.100.77\nloc=KR\n";
    let cn_trace = "fl=10f2\nip=198.51.100.88\nloc=CN\n";

    let (kr_proxy, kr_hits, kr_handle) = spawn_mock_proxy("200 OK", kr_trace).await;
    let (cn_proxy, cn_hits, cn_handle) = spawn_mock_proxy("200 OK", cn_trace).await;

    let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dead_addr = dead_listener.local_addr().unwrap();
    drop(dead_listener);

    let cache = ProxyClientCache::new();
    let workspace = Config::default();

    // 1. KR proxy passes and caches for 30s (second call hits cache, zero extra proxy requests).
    let kr_proxy_url = format!("http://{kr_proxy}");
    let kr_policy = AccountNetworkPolicy {
        mode: EgressMode::DedicatedProxy {
            proxy_url: kr_proxy_url.clone(),
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };
    let kr_client = cache.client_for(&kr_policy, &workspace, false).unwrap();
    let first = cache
        .verify_egress_canary(
            &kr_policy,
            &kr_client,
            "codex",
            "https://chatgpt.com/backend-api/codex/responses",
            Some(kr_proxy_url.as_str()),
            None,
            Some("http://canary.fixture.invalid/cdn-cgi/trace"),
        )
        .await
        .unwrap()
        .expect("KR canary should return Some");
    assert_eq!(first.ip, "198.51.100.77");
    assert_eq!(first.loc, "KR");
    assert_eq!(kr_hits.load(Ordering::SeqCst), 1);

    let second = cache
        .verify_egress_canary(
            &kr_policy,
            &kr_client,
            "codex",
            "https://chatgpt.com/backend-api/codex/responses",
            Some(kr_proxy_url.as_str()),
            None,
            Some("http://canary.fixture.invalid/cdn-cgi/trace"),
        )
        .await
        .unwrap()
        .expect("cached KR canary");
    assert_eq!(second.ip, "198.51.100.77");
    assert_eq!(kr_hits.load(Ordering::SeqCst), 1, "30s cache must coalesce repeated probes");

    // Pinned region mismatch (expected US, actual KR) fails closed.
    let mismatch = cache
        .verify_egress_canary(
            &kr_policy,
            &kr_client,
            "codex",
            "https://chatgpt.com/backend-api/codex/responses",
            Some(kr_proxy_url.as_str()),
            Some("US"),
            Some("http://canary.fixture.invalid/cdn-cgi/trace"),
        )
        .await
        .expect_err("region mismatch must fail closed");
    assert!(mismatch.contains("KR"));

    // clear_canaries() invalidates cache and forces a fresh probe.
    cache.clear_canaries();
    let third = cache
        .verify_egress_canary(
            &kr_policy,
            &kr_client,
            "codex",
            "https://chatgpt.com/backend-api/codex/responses",
            Some(kr_proxy_url.as_str()),
            None,
            Some("http://canary.fixture.invalid/cdn-cgi/trace"),
        )
        .await
        .unwrap()
        .expect("re-probed KR canary");
    assert_eq!(third.loc, "KR");
    assert_eq!(kr_hits.load(Ordering::SeqCst), 2, "clear_canaries must force fresh probe");

    // 2. CN restricted region fails closed.
    let cn_proxy_url = format!("http://{cn_proxy}");
    let cn_policy = AccountNetworkPolicy {
        mode: EgressMode::DedicatedProxy {
            proxy_url: cn_proxy_url.clone(),
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };
    let cn_client = cache.client_for(&cn_policy, &workspace, false).unwrap();
    let cn_err = cache
        .verify_egress_canary(
            &cn_policy,
            &cn_client,
            "codex",
            "https://chatgpt.com/backend-api/codex/responses",
            Some(cn_proxy_url.as_str()),
            None,
            Some("http://canary.fixture.invalid/cdn-cgi/trace"),
        )
        .await
        .expect_err("CN must be rejected fail-closed");
    assert!(cn_err.contains("出口区域验证失败：当前区域 CN"));
    assert_eq!(cn_hits.load(Ordering::SeqCst), 1);

    // 2b. InheritWorkspace resolving to a non-direct proxy MUST run canary and key by resolved proxy.
    let inherit_policy = AccountNetworkPolicy::default();
    let inherit_cn_err = cache
        .verify_egress_canary(
            &inherit_policy,
            &cn_client,
            "codex",
            "https://chatgpt.com/backend-api/codex/responses",
            Some(cn_proxy_url.as_str()),
            None,
            Some("http://canary.fixture.invalid/cdn-cgi/trace"),
        )
        .await
        .expect_err("InheritWorkspace with CN proxy must fail closed");
    assert!(inherit_cn_err.contains("CN"));
    assert_eq!(cn_hits.load(Ordering::SeqCst), 2);

    // Different resolved proxy under the same policy (e.g. new CAT bridge port) must not hit stale cache.
    let cat_policy = AccountNetworkPolicy {
        mode: EgressMode::CatRelay {
            gateway_url: String::new(),
            region: Some("kr".into()),
            account_slot: None,
            auth_key_ref: None,
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };
    let cat_kr = cache
        .verify_egress_canary(
            &cat_policy,
            &kr_client,
            "codex",
            "https://chatgpt.com/backend-api/codex/responses",
            Some(kr_proxy_url.as_str()),
            None,
            Some("http://canary.fixture.invalid/cdn-cgi/trace"),
        )
        .await
        .unwrap()
        .expect("CAT KR bridge");
    assert_eq!(cat_kr.loc, "KR");
    let cat_cn_err = cache
        .verify_egress_canary(
            &cat_policy,
            &cn_client,
            "codex",
            "https://chatgpt.com/backend-api/codex/responses",
            Some(cn_proxy_url.as_str()),
            None,
            Some("http://canary.fixture.invalid/cdn-cgi/trace"),
        )
        .await
        .expect_err("changed resolved bridge URL must not reuse stale KR canary");
    assert!(cat_cn_err.contains("CN"));

    // 3. Unreachable proxy fails closed.
    let dead_proxy_url = format!("http://{dead_addr}");
    let dead_policy = AccountNetworkPolicy {
        mode: EgressMode::DedicatedProxy {
            proxy_url: dead_proxy_url.clone(),
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };
    let dead_client = cache.client_for(&dead_policy, &workspace, false).unwrap();
    let dead_err = cache
        .verify_egress_canary(
            &dead_policy,
            &dead_client,
            "antigravity",
            "https://cloudcode-pa.googleapis.com",
            Some(dead_proxy_url.as_str()),
            None,
            Some("http://canary.fixture.invalid/cdn-cgi/trace"),
        )
        .await
        .expect_err("dead proxy must fail closed");
    assert!(dead_err.contains("出口 IP 检测失败"));

    // 4. Loopback target cleanly skips canary when no override URL is given.
    let skipped = cache
        .verify_egress_canary(
            &dead_policy,
            &dead_client,
            "codex",
            "http://127.0.0.1:9999/v1/responses",
            Some(dead_proxy_url.as_str()),
            None,
            None,
        )
        .await
        .unwrap();
    assert!(skipped.is_none());

    kr_handle.abort();
    cn_handle.abort();
}

#[tokio::test]
async fn verify_egress_canary_retries_once_on_transient_drop_and_evicts_stale_client() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let attempts = Arc::new(AtomicUsize::new(0));
    let counter = attempts.clone();
    let trace_body = "fl=10f1\nip=198.51.100.77\nloc=KR\n";
    let server_handle = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let n = counter.fetch_add(1, Ordering::SeqCst) + 1;
            tokio::spawn(async move {
                if n == 1 {
                    // Drop the first connection immediately without writing a response
                    // to simulate a stale pooled connection / restarted proxy EOF.
                    drop(socket);
                    return;
                }
                let mut buf = [0u8; 4096];
                let _ = socket.read(&mut buf).await;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{trace_body}",
                    trace_body.len()
                );
                let _ = socket.write_all(resp.as_bytes()).await;
                let _ = socket.shutdown().await;
            });
        }
    });

    let cache = ProxyClientCache::new();
    let workspace = Config::default();
    let proxy_url = format!("http://{addr}");
    let policy = AccountNetworkPolicy {
        mode: EgressMode::DedicatedProxy {
            proxy_url: proxy_url.clone(),
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };
    let other_policy = AccountNetworkPolicy {
        mode: EgressMode::DedicatedProxy {
            proxy_url: "http://127.0.0.1:19999".into(),
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };

    let client = cache.client_for(&policy, &workspace, false).unwrap();
    let _other = cache.client_for(&other_policy, &workspace, false).unwrap();
    assert_eq!(cache.clients.read().unwrap().len(), 2);

    let canary = cache
        .verify_egress_canary_fresh(
            &policy,
            &client,
            "cat-relay-check",
            "https://www.cloudflare.com/cdn-cgi/trace",
            Some(proxy_url.as_str()),
            Some("KR"),
            Some("http://canary.fixture.invalid/cdn-cgi/trace"),
        )
        .await
        .expect("single retry with fresh strict client should recover from transient drop")
        .expect("canary should return Some");

    assert_eq!(canary.ip, "198.51.100.77");
    assert_eq!(canary.loc, "KR");
    assert_eq!(
        attempts.load(Ordering::SeqCst),
        2,
        "should fail once and succeed on the single retry"
    );
    let remaining_keys: Vec<Option<String>> = cache
        .clients
        .read()
        .unwrap()
        .keys()
        .map(|k| k.proxy_url.clone())
        .collect();
    assert_eq!(
        remaining_keys,
        vec![Some("http://127.0.0.1:19999".to_owned())],
        "stale client for failed proxy must be evicted while unrelated clients stay cached"
    );

    server_handle.abort();
}

#[tokio::test]
async fn format_canary_transport_error_maps_timeout_and_reset_to_chinese() {
    // 1. Timeout -> concise Chinese timeout diagnostic.
    let slow_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let slow_addr = slow_listener.local_addr().unwrap();
    let slow_handle = tokio::spawn(async move {
        if let Ok((_socket, _)) = slow_listener.accept().await {
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });
    let timeout_client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(80))
        .build()
        .unwrap();
    let timeout_err = timeout_client
        .get(format!("http://{slow_addr}/cdn-cgi/trace"))
        .send()
        .await
        .expect_err("slow server must time out");
    let timeout_msg = format_canary_transport_error(&timeout_err);
    assert_eq!(timeout_msg, "出口探测超时，请检查网络连接后重试");
    assert!(!timeout_msg.contains("error sending request for url"));
    slow_handle.abort();

    // 2. Immediate connection drop (EOF/reset) -> concise Chinese disconnect diagnostic.
    let drop_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let drop_addr = drop_listener.local_addr().unwrap();
    let drop_attempts = Arc::new(AtomicUsize::new(0));
    let drop_counter = drop_attempts.clone();
    let drop_handle = tokio::spawn(async move {
        loop {
            let Ok((socket, _)) = drop_listener.accept().await else {
                break;
            };
            drop_counter.fetch_add(1, Ordering::SeqCst);
            drop(socket);
        }
    });

    let cache = ProxyClientCache::new();
    let workspace = Config::default();
    let drop_proxy_url = format!("http://{drop_addr}");
    let drop_policy = AccountNetworkPolicy {
        mode: EgressMode::DedicatedProxy {
            proxy_url: drop_proxy_url.clone(),
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };
    let drop_client = cache.client_for(&drop_policy, &workspace, false).unwrap();
    let drop_err = cache
        .verify_egress_canary_fresh(
            &drop_policy,
            &drop_client,
            "cat-relay-check",
            "https://www.cloudflare.com/cdn-cgi/trace",
            Some(drop_proxy_url.as_str()),
            None,
            Some("http://canary.fixture.invalid/cdn-cgi/trace"),
        )
        .await
        .expect_err("persistent drop must fail closed after single retry");
    assert_eq!(drop_attempts.load(Ordering::SeqCst), 2);
    assert_eq!(drop_err, "出口 IP 检测失败：出口连接中途断开，请稍后重试");
    assert!(!drop_err.contains("error sending request for url"));
    drop_handle.abort();

    // 3. Connection refused on dead local proxy port -> concise Chinese proxy port diagnostic.
    let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dead_addr = dead_listener.local_addr().unwrap();
    drop(dead_listener);
    let dead_proxy_url = format!("http://{dead_addr}");
    let dead_policy = AccountNetworkPolicy {
        mode: EgressMode::DedicatedProxy {
            proxy_url: dead_proxy_url.clone(),
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };
    let dead_client = cache.client_for(&dead_policy, &workspace, false).unwrap();
    let refused_err = cache
        .verify_egress_canary_fresh(
            &dead_policy,
            &dead_client,
            "cat-relay-check",
            "https://www.cloudflare.com/cdn-cgi/trace",
            Some(dead_proxy_url.as_str()),
            None,
            Some("http://canary.fixture.invalid/cdn-cgi/trace"),
        )
        .await
        .expect_err("dead local proxy must fail closed");
    assert_eq!(refused_err, "出口 IP 检测失败：无法连接本机代理端口，请稍后重试");
    assert!(!refused_err.contains("error sending request for url"));
    assert!(!refused_err.contains(&dead_addr.to_string()));
}
