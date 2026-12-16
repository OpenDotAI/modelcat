use std::path::Path;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

use super::*;
use crate::config::Config;

struct EnvRestore(Vec<(&'static str, Option<std::ffi::OsString>)>);

impl EnvRestore {
    fn capture(keys: &[&'static str]) -> Self {
        Self(keys.iter().map(|&k| (k, std::env::var_os(k))).collect())
    }
}

impl Drop for EnvRestore {
    fn drop(&mut self) {
        for (k, v) in &self.0 {
            match v {
                Some(val) => std::env::set_var(k, val),
                None => std::env::remove_var(k),
            }
        }
    }
}

pub(super) async fn spawn_mock_proxy(
    status: &'static str,
    body: &'static str,
) -> (
    std::net::SocketAddr,
    Arc<AtomicUsize>,
    tokio::task::JoinHandle<()>,
) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let hits = Arc::new(AtomicUsize::new(0));
    let counter = hits.clone();
    let handle = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            counter.fetch_add(1, Ordering::SeqCst);
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                let _ = socket.read(&mut buf).await;
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = socket.write_all(resp.as_bytes()).await;
                let _ = socket.shutdown().await;
            });
        }
    });
    (addr, hits, handle)
}

#[test]
fn policy_defaults_and_serde_round_trip() {
    let def = AccountNetworkPolicy::default();
    assert_eq!(def.mode, EgressMode::InheritWorkspace);
    assert!(def.strict_egress_lock);
    assert!(def.ip_probe_url.is_none());

    let dedicated = AccountNetworkPolicy {
        mode: EgressMode::DedicatedProxy {
            proxy_url: "socks5://127.0.0.1:10801".into(),
        },
        strict_egress_lock: true,
        ip_probe_url: Some("https://probe.fixture.invalid/ip".into()),
    };
    let encoded = serde_json::to_value(&dedicated).unwrap();
    assert_eq!(encoded["mode"], "dedicated_proxy");
    assert_eq!(encoded["proxy_url"], "socks5://127.0.0.1:10801");
    assert_eq!(encoded["strict_egress_lock"], true);
    let decoded: AccountNetworkPolicy = serde_json::from_value(encoded).unwrap();
    assert_eq!(decoded, dedicated);

    let direct: AccountNetworkPolicy = serde_json::from_str(r#"{"mode":"direct"}"#).unwrap();
    assert_eq!(direct.mode, EgressMode::Direct);
    assert!(direct.strict_egress_lock);

    let cat_relay = AccountNetworkPolicy {
        mode: EgressMode::CatRelay {
            gateway_url: "https://token.opendot.pro".into(),
            region: Some("sg".into()),
            account_slot: Some("slot-01".into()),
            auth_key_ref: Some("cat_relay_key.conn1".into()),
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };
    let encoded_cat = serde_json::to_value(&cat_relay).unwrap();
    assert_eq!(encoded_cat["mode"], "cat_relay");
    assert_eq!(encoded_cat["gateway_url"], "https://token.opendot.pro");
    assert_eq!(encoded_cat["region"], "sg");
    assert_eq!(encoded_cat["account_slot"], "slot-01");
    assert_eq!(encoded_cat["auth_key_ref"], "cat_relay_key.conn1");
    let decoded_cat: AccountNetworkPolicy = serde_json::from_value(encoded_cat).unwrap();
    assert_eq!(decoded_cat, cat_relay);

    // Omitted gateway_url defaults to "" (inherit global CAT gateway) and passes static validation.
    let inherited_cat: AccountNetworkPolicy =
        serde_json::from_str(r#"{"mode":"cat_relay","region":"kr"}"#).unwrap();
    assert_eq!(
        inherited_cat.mode,
        EgressMode::CatRelay {
            gateway_url: String::new(),
            region: Some("kr".into()),
            account_slot: None,
            auth_key_ref: None,
        }
    );
    assert!(matches!(
        ProxyClientCache::resolve_proxy(&inherited_cat, &Config::default()),
        Err(EgressError::CatRelayBridgeFailed(_))
    ));
}

#[test]
fn resolve_proxy_fails_closed_on_missing_or_invalid_proxy() {
    let workspace = Config {
        upstream_proxy: "http://127.0.0.1:7890".into(),
        ..Config::default()
    };

    // Empty / whitespace dedicated proxy -> ProxyRequiredButMissing
    for empty in ["", "   \t\n"] {
        let policy = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: empty.into(),
            },
            strict_egress_lock: true,
            ip_probe_url: None,
        };
        assert_eq!(
            ProxyClientCache::resolve_proxy(&policy, &workspace),
            Err(EgressError::ProxyRequiredButMissing)
        );
    }

    // Malformed dedicated proxy -> InvalidProxyUrl
    for bad in ["127.0.0.1:8080", "ftp://127.0.0.1:21", "http://", "bad url"] {
        let policy = AccountNetworkPolicy {
            mode: EgressMode::DedicatedProxy {
                proxy_url: bad.into(),
            },
            strict_egress_lock: true,
            ip_probe_url: None,
        };
        assert!(
            matches!(
                ProxyClientCache::resolve_proxy(&policy, &workspace),
                Err(EgressError::InvalidProxyUrl(_))
            ),
            "expected InvalidProxyUrl for {bad:?}"
        );
    }

    // Valid socks5 dedicated proxy normalizes to socks5h
    let socks = AccountNetworkPolicy {
        mode: EgressMode::DedicatedProxy {
            proxy_url: "socks5://127.0.0.1:10801".into(),
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };
    assert_eq!(
        ProxyClientCache::resolve_proxy(&socks, &workspace),
        Ok(Some("socks5h://127.0.0.1:10801".into()))
    );

    // Direct ignores workspace proxy
    let direct = AccountNetworkPolicy {
        mode: EgressMode::Direct,
        strict_egress_lock: true,
        ip_probe_url: None,
    };
    assert_eq!(ProxyClientCache::resolve_proxy(&direct, &workspace), Ok(None));

    // InheritWorkspace: off -> None, explicit valid -> Some, explicit invalid -> fail closed when strict
    let inherit_strict = AccountNetworkPolicy::default();
    assert_eq!(
        ProxyClientCache::resolve_proxy(
            &inherit_strict,
            &Config {
                upstream_proxy: "off".into(),
                ..Config::default()
            }
        ),
        Ok(None)
    );
    assert_eq!(
        ProxyClientCache::resolve_proxy(&inherit_strict, &workspace),
        Ok(Some("http://127.0.0.1:7890".into()))
    );
    let invalid_workspace = Config {
        upstream_proxy: "ftp://127.0.0.1:21".into(),
        ..Config::default()
    };
    assert!(matches!(
        ProxyClientCache::resolve_proxy(&inherit_strict, &invalid_workspace),
        Err(EgressError::InvalidProxyUrl(_))
    ));
    let inherit_relaxed = AccountNetworkPolicy {
        strict_egress_lock: false,
        ..AccountNetworkPolicy::default()
    };
    assert_eq!(
        ProxyClientCache::resolve_proxy(&inherit_relaxed, &invalid_workspace),
        Ok(None)
    );
}

#[test]
fn resolve_proxy_inherit_workspace_reads_vm_automatic_proxy_file() {
    crate::testenv::with_temp_data_dir("net-policy-auto", || {
        let _restore = EnvRestore::capture(&["MODELCAT_VM_WORKSPACE"]);
        std::env::set_var("MODELCAT_VM_WORKSPACE", "1");

        let data_dir = crate::state::data_dir();
        let dir = Path::new(&data_dir);
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join("automatic-proxy"), "socks5://127.0.0.1:10809\n").unwrap();

        let cfg = Config {
            upstream_proxy: "auto".into(),
            ..Config::default()
        };
        let policy = AccountNetworkPolicy::default();
        assert_eq!(
            ProxyClientCache::resolve_proxy(&policy, &cfg),
            Ok(Some("socks5h://127.0.0.1:10809".into()))
        );
    });
}

#[test]
fn cache_deduplicates_normalized_proxy_and_separates_profiles() {
    let cache = ProxyClientCache::new();
    let workspace = Config::default();

    let p_socks5 = AccountNetworkPolicy {
        mode: EgressMode::DedicatedProxy {
            proxy_url: "socks5://127.0.0.1:10801".into(),
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };
    let p_socks5h = AccountNetworkPolicy {
        mode: EgressMode::DedicatedProxy {
            proxy_url: "socks5h://127.0.0.1:10801".into(),
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };

    let _ = cache.client_for(&p_socks5, &workspace, false).unwrap();
    let _ = cache.client_for(&p_socks5h, &workspace, false).unwrap();
    assert_eq!(cache.clients.read().unwrap().len(), 1);

    let _ = cache.client_for(&p_socks5, &workspace, true).unwrap();
    assert_eq!(cache.clients.read().unwrap().len(), 2);

    let _ = cache
        .client_for_with_loopback(&p_socks5, &workspace, false, false)
        .unwrap();
    assert_eq!(cache.clients.read().unwrap().len(), 3);
}

#[tokio::test]
async fn unreachable_dedicated_proxy_fails_closed_even_when_https_proxy_env_is_set() {
    let _lock = crate::codex_catalog::HOME_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _restore = EnvRestore::capture(&[
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "https_proxy",
        "http_proxy",
        "ALL_PROXY",
        "all_proxy",
        "NO_PROXY",
        "no_proxy",
    ]);

    let (working_proxy_addr, working_hits, working_handle) =
        spawn_mock_proxy("200 OK", r#"{"ip":"198.51.100.99"}"#).await;

    let dead_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dead_addr = dead_listener.local_addr().unwrap();
    drop(dead_listener);

    let working_url = format!("http://{working_proxy_addr}");
    std::env::set_var("HTTPS_PROXY", &working_url);
    std::env::set_var("HTTP_PROXY", &working_url);
    std::env::set_var("https_proxy", &working_url);
    std::env::set_var("http_proxy", &working_url);
    std::env::set_var("ALL_PROXY", &working_url);
    std::env::set_var("NO_PROXY", "upstream.fixture.invalid");

    let cache = ProxyClientCache::new();
    let policy = AccountNetworkPolicy {
        mode: EgressMode::DedicatedProxy {
            proxy_url: format!("http://{dead_addr}"),
        },
        strict_egress_lock: true,
        ip_probe_url: None,
    };

    let client = cache.client_for(&policy, &Config::default(), false).unwrap();
    let err = ProxyClientCache::probe_egress_ip(&client, "http://upstream.fixture.invalid/ip")
        .await
        .expect_err("unreachable dedicated proxy must fail closed");
    assert!(!err.to_string().is_empty());
    assert_eq!(
        working_hits.load(Ordering::SeqCst),
        0,
        "working HTTPS_PROXY env var must receive zero hits"
    );

    working_handle.abort();
}

#[tokio::test]
async fn two_accounts_with_distinct_proxies_have_zero_cross_hits() {
    let (proxy_a_addr, hits_a, handle_a) =
        spawn_mock_proxy("200 OK", r#"{"ip":"198.51.100.1"}"#).await;
    let (proxy_b_addr, hits_b, handle_b) =
        spawn_mock_proxy("200 OK", r#"{"ip":"203.0.113.2"}"#).await;

    let cache = ProxyClientCache::new();
    let workspace = Config::default();

    let policy_a = AccountNetworkPolicy {
        mode: EgressMode::DedicatedProxy {
            proxy_url: format!("http://{proxy_a_addr}"),
        },
        strict_egress_lock: true,
        ip_probe_url: Some("http://probe.fixture.invalid/ip".into()),
    };
    let policy_b = AccountNetworkPolicy {
        mode: EgressMode::DedicatedProxy {
            proxy_url: format!("http://{proxy_b_addr}"),
        },
        strict_egress_lock: true,
        ip_probe_url: Some("http://probe.fixture.invalid/ip".into()),
    };

    let client_a = cache.client_for(&policy_a, &workspace, false).unwrap();
    let client_b = cache.client_for(&policy_b, &workspace, false).unwrap();
    let stream_a = cache.client_for(&policy_a, &workspace, true).unwrap();
    let stream_b = cache.client_for(&policy_b, &workspace, true).unwrap();

    // Account A traffic goes strictly to Proxy A.
    let (ip_a, _) =
        ProxyClientCache::probe_egress_ip(&client_a, "http://probe.fixture.invalid/ip")
            .await
            .unwrap();
    assert_eq!(ip_a, "198.51.100.1");
    assert_eq!(hits_a.load(Ordering::SeqCst), 1);
    assert_eq!(hits_b.load(Ordering::SeqCst), 0);

    let body_a = stream_a
        .get("http://api.fixture.invalid/v1beta/models")
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert_eq!(body_a, r#"{"ip":"198.51.100.1"}"#);
    assert_eq!(hits_a.load(Ordering::SeqCst), 2);
    assert_eq!(hits_b.load(Ordering::SeqCst), 0);

    // Account B traffic goes strictly to Proxy B.
    let (ip_b, _) =
        ProxyClientCache::probe_egress_ip(&client_b, "http://probe.fixture.invalid/ip")
            .await
            .unwrap();
    assert_eq!(ip_b, "203.0.113.2");
    assert_eq!(hits_a.load(Ordering::SeqCst), 2);
    assert_eq!(hits_b.load(Ordering::SeqCst), 1);

    let body_b = stream_b
        .get("http://api.fixture.invalid/v1beta/models")
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert_eq!(body_b, r#"{"ip":"203.0.113.2"}"#);
    assert_eq!(hits_a.load(Ordering::SeqCst), 2);
    assert_eq!(hits_b.load(Ordering::SeqCst), 2);

    handle_a.abort();
    handle_b.abort();
}

#[tokio::test]
async fn probe_egress_ip_supports_plain_text_and_json_and_rejects_bad_responses() {
    let (plain_addr, _, plain_handle) = spawn_mock_proxy("200 OK", "198.51.100.42\n").await;
    let (ipv6_addr, _, ipv6_handle) = spawn_mock_proxy("200 OK", "2001:db8::42").await;
    let (json_addr, _, json_handle) =
        spawn_mock_proxy("200 OK", r#"{"ip":"203.0.113.9","region":"US"}"#).await;
    let (err_addr, _, err_handle) = spawn_mock_proxy("503 Service Unavailable", "down").await;
    let (bad_addr, _, bad_handle) = spawn_mock_proxy("200 OK", "<html>not an ip</html>").await;

    let cache = ProxyClientCache::new();
    let direct = AccountNetworkPolicy {
        mode: EgressMode::Direct,
        strict_egress_lock: true,
        ip_probe_url: None,
    };
    let client = cache.client_for(&direct, &Config::default(), false).unwrap();

    let (ip, _) = ProxyClientCache::probe_egress_ip(&client, &format!("http://{plain_addr}/"))
        .await
        .unwrap();
    assert_eq!(ip, "198.51.100.42");

    let (ip6, _) = ProxyClientCache::probe_egress_ip(&client, &format!("http://{ipv6_addr}/"))
        .await
        .unwrap();
    assert_eq!(ip6, "2001:db8::42");

    let (ip_json, _) =
        ProxyClientCache::probe_egress_ip(&client, &format!("http://{json_addr}/"))
            .await
            .unwrap();
    assert_eq!(ip_json, "203.0.113.9");

    assert!(
        ProxyClientCache::probe_egress_ip(&client, &format!("http://{err_addr}/"))
            .await
            .is_err()
    );
    assert!(
        ProxyClientCache::probe_egress_ip(&client, &format!("http://{bad_addr}/"))
            .await
            .is_err()
    );

    plain_handle.abort();
    ipv6_handle.abort();
    json_handle.abort();
    err_handle.abort();
    bad_handle.abort();
}
