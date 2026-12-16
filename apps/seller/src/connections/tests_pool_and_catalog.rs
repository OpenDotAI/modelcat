use super::*;

#[test]
fn codex_quota_guard_enforces_market_watermark_auto_resumes_and_never_blocks_local() {
    crate::testenv::with_temp_data_dir("codex-quota-guard", || {
        crate::testenv::with_oauth_market_env(Some("1"), || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_for_mode(false).await.unwrap();
            let make_codex = |id: &str, label: &str| {
                let (key, cred) = codex::Credential::from_tokens(
                    &json!({
                        "access_token": format!("tok-{id}"),
                        "refresh_token": format!("ref-{id}"),
                        "expires_in": 3600
                    }),
                    None,
                )
                .unwrap();
                Connection {
                    id: id.into(),
                    label: label.into(),
                    base: "https://chatgpt.com/backend-api/codex/".into(),
                    protocol: Protocol::Responses,
                    models: vec!["gpt-5.4".into()],
                    key,
                    oauth: Some(cred),
                    antigravity: None,
                    claude_oauth: None,
                    network_policy: Default::default(),
                    enabled: true,
                    private_bridge_enabled: false,
                    cat_models: vec![],
                    cat_key_mode: CatKeyMode::Global,
                }
            };
            let conn_a = make_codex("codex-a", "Codex A");
            let model_id = conn_a.model_id(0);
            persist(&[conn_a.clone()]).unwrap();

            {
                let mut cfg = app.config.write().await;
                cfg.paused = false;
                cfg.quota_guard = crate::config::QuotaGuardConfig {
                    enabled: true,
                    max_5h_used_percent: 70,
                    max_7d_used_percent: 85,
                    monthly_subscription_usd: 20.0,
                    daily_max_tokens: 0,
                };
                cfg.offers.push(crate::config::Offer {
                    model: "gpt-5.4".into(),
                    provider: "codex".into(),
                    upstream_model: model_id.clone(),
                    input_price_per_m: "1.80".into(),
                    output_price_per_m: "10.50".into(),
                    enabled: true,
                    wire: "responses".into(),
                    use_platform_bid: false,
                    source_kind: "oauth_codex".into(),
                });
            }

            let guard = app.config.read().await.quota_guard.clone();
            let now_ts = crate::state::now();

            // Below watermark (42% < 70%): sellable on market.
            app.connection_pool.update_codex_quota(
                "codex-a",
                crate::connection_pool::CodexQuotaSnapshot {
                    primary_used_percent: Some(42.0),
                    primary_reset_at: Some(now_ts + 3600),
                    secondary_used_percent: Some(18.0),
                    secondary_reset_at: Some(now_ts + 86_400),
                    observed_at: now_ts,
                },
            );
            assert!(!app.connection_pool.is_market_quota_reserved("codex-a", &guard, now_ts));
            assert_eq!(app.available_models().await, vec!["gpt-5.4"]);
            assert!(select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, None).is_ok());

            // At/above watermark (72% >= 70%): hidden from market `available_models` and
            // rejected with `LaneUnusable` for market dispatch, while local catalog stays open!
            app.connection_pool.update_codex_quota(
                "codex-a",
                crate::connection_pool::CodexQuotaSnapshot {
                    primary_used_percent: Some(72.0),
                    primary_reset_at: Some(now_ts + 3600),
                    secondary_used_percent: Some(18.0),
                    secondary_reset_at: Some(now_ts + 86_400),
                    observed_at: now_ts,
                },
            );
            assert!(app.connection_pool.is_market_quota_reserved("codex-a", &guard, now_ts));
            assert!(
                app.available_models().await.is_empty(),
                "reserved Codex account must be withheld from market heartbeat"
            );
            let market_err = select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, None)
                .err()
                .expect("market sale must be refused when all Codex accounts are reserved");
            assert!(
                market_err.downcast_ref::<LaneUnusable>().is_some(),
                "watermark refusal must surface as LaneUnusable"
            );
            let (local_models, _) = app.local_catalog().await;
            assert!(
                local_models.contains(&"gpt-5.4".to_string()),
                "local personal calls must NEVER be blocked by market quota watermark"
            );

            // Adding a healthy sibling Codex account below watermark lets market sales fail over to it.
            let conn_b = make_codex("codex-b", "Codex B");
            persist(&[conn_a.clone(), conn_b.clone()]).unwrap();
            app.connection_pool.update_codex_quota(
                "codex-b",
                crate::connection_pool::CodexQuotaSnapshot {
                    primary_used_percent: Some(25.0),
                    primary_reset_at: Some(now_ts + 3600),
                    secondary_used_percent: Some(10.0),
                    secondary_reset_at: Some(now_ts + 86_400),
                    observed_at: now_ts,
                },
            );
            assert_eq!(app.available_models().await, vec!["gpt-5.4"]);
            let (picked, _lease) =
                select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, None)
                    .expect("should route market order to healthy non-reserved sibling");
            assert_eq!(picked.id, "codex-b");

            // Back to single account: once `now >= primary_reset_at`, account auto-resumes selling.
            persist(&[conn_a.clone()]).unwrap();
            app.connection_pool.update_codex_quota(
                "codex-a",
                crate::connection_pool::CodexQuotaSnapshot {
                    primary_used_percent: Some(72.0),
                    primary_reset_at: Some(now_ts - 5),
                    secondary_used_percent: Some(18.0),
                    secondary_reset_at: Some(now_ts + 86_400),
                    observed_at: now_ts - 60,
                },
            );
            assert!(
                !app.connection_pool.is_market_quota_reserved("codex-a", &guard, now_ts),
                "expired 5h window must reset to 0% and resume selling automatically"
            );
            assert_eq!(app.available_models().await, vec!["gpt-5.4"]);
            let (resumed, _lease2) =
                select_pool_connection(&app, conn_a, "gpt-5.4", &guard, None)
                    .expect("resumed account must accept market sales");
            assert_eq!(resumed.id, "codex-a");
        });
        });
    });
}

#[test]
fn codex_market_affinity_pins_same_account_distributes_different_keys_and_fails_over() {
    crate::testenv::with_temp_data_dir("codex-market-affinity", || {
        crate::testenv::with_oauth_market_env(Some("1"), || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::open_for_mode(false).await.unwrap();
            let make_codex = |id: &str, label: &str| {
                let (key, cred) = codex::Credential::from_tokens(
                    &json!({
                        "access_token": format!("tok-{id}"),
                        "refresh_token": format!("ref-{id}"),
                        "expires_in": 3600
                    }),
                    None,
                )
                .unwrap();
                Connection {
                    id: id.into(),
                    label: label.into(),
                    base: "https://chatgpt.com/backend-api/codex/".into(),
                    protocol: Protocol::Responses,
                    models: vec!["gpt-5.4".into()],
                    key,
                    oauth: Some(cred),
                    antigravity: None,
                    claude_oauth: None,
                    network_policy: Default::default(),
                    enabled: true,
                    private_bridge_enabled: false,
                    cat_models: vec![],
                    cat_key_mode: CatKeyMode::Global,
                }
            };
            let conn_a = make_codex("codex-a", "Codex A");
            let conn_b = make_codex("codex-b", "Codex B");
            persist(&[conn_a.clone(), conn_b.clone()]).unwrap();
            let guard = crate::config::QuotaGuardConfig::default();

            // 1. Two consecutive market jobs with the same affinity_key hit the exact same account.
            let (c1, lease1) =
                select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, Some("conv-1"))
                    .expect("first affinity lease");
            assert_eq!(c1.id, "codex-a");
            let mut l1 = lease1.unwrap();
            app.connection_pool.record_success_with_ttl(
                &mut l1,
                Some("market:conv-1"),
                crate::connection_pool::MARKET_STICKY_TTL_SECS,
                crate::state::now(),
            );

            let (c2, lease2) =
                select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, Some("conv-1"))
                    .expect("second affinity lease");
            assert_eq!(c2.id, "codex-a", "same affinity_key must deterministically reuse codex-a");
            let mut l2 = lease2.unwrap();
            app.connection_pool.record_success_with_ttl(
                &mut l2,
                Some("market:conv-1"),
                crate::connection_pool::MARKET_STICKY_TTL_SECS,
                crate::state::now(),
            );

            // 2. A different affinity_key distributes across the pool via LRU (codex-b).
            let (c_other, lease_other) =
                select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, Some("conv-2"))
                    .expect("different affinity key distributes");
            assert_eq!(c_other.id, "codex-b", "different affinity_key should pick LRU sibling codex-b");
            drop(lease_other);

            // 3. When codex-a hits 429 cooldown, conv-1 cleanly fails over to codex-b and rebinds.
            let (c3, lease3) =
                select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, Some("conv-1"))
                    .expect("third lease before 429");
            assert_eq!(c3.id, "codex-a");
            let mut l3 = lease3.unwrap();
            let now_ts = crate::state::now();
            app.connection_pool.record_error(
                &mut l3,
                asale_client_core::pool::UpstreamErrorKind::RateLimited {
                    reset_at: Some(now_ts + 600),
                },
                "429 rate limited",
                false,
                now_ts,
            );

            let (c4, lease4) =
                select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, Some("conv-1"))
                    .expect("failover to codex-b after 429");
            assert_eq!(c4.id, "codex-b");
            let mut l4 = lease4.unwrap();
            app.connection_pool.record_success_with_ttl(
                &mut l4,
                Some("market:conv-1"),
                crate::connection_pool::MARKET_STICKY_TTL_SECS,
                now_ts + 1,
            );

            // 4. Now put codex-b above quota watermark while clearing codex-a's cooldown via watermark test:
            //    conv-1 fails over cleanly when its pinned account reaches reserve watermark.
            let conn_c = make_codex("codex-c", "Codex C");
            persist(&[conn_a.clone(), conn_b.clone(), conn_c.clone()]).unwrap();
            app.connection_pool.update_codex_quota(
                "codex-b",
                crate::connection_pool::CodexQuotaSnapshot {
                    primary_used_percent: Some(75.0),
                    primary_reset_at: Some(now_ts + 3600),
                    secondary_used_percent: Some(20.0),
                    secondary_reset_at: Some(now_ts + 86_400),
                    observed_at: now_ts,
                },
            );
            let (c5, lease5) =
                select_pool_connection(&app, conn_a.clone(), "gpt-5.4", &guard, Some("conv-1"))
                    .expect("failover to codex-c when codex-b hits reserve watermark");
            assert_eq!(c5.id, "codex-c");
            drop(lease5);

            // Next turn for conv-1 stays pinned to codex-c.
            let (c6, lease6) =
                select_pool_connection(&app, conn_a, "gpt-5.4", &guard, Some("conv-1"))
                    .expect("conv-1 now sticky on codex-c");
            assert_eq!(c6.id, "codex-c");
            drop(lease6);
        });
        });
    });
}

#[test]
fn save_connection_does_not_mutate_cat_platform_key_on_same_settings_conflict() {
    crate::testenv::with_temp_data_dir("save-conn-cat-key-conflict", || {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let (hit_tx, hit_rx) = tokio::sync::oneshot::channel::<()>();
            let (release_tx, release_rx) = tokio::sync::oneshot::channel::<()>();
            let hit_tx = Arc::new(tokio::sync::Mutex::new(Some(hit_tx)));
            let release_rx = Arc::new(tokio::sync::Mutex::new(Some(release_rx)));

            let router = Router::new().route(
                "/market/api/buyer/models",
                get(move || {
                    let hit_tx = Arc::clone(&hit_tx);
                    let release_rx = Arc::clone(&release_rx);
                    async move {
                        if let Some(tx) = hit_tx.lock().await.take() {
                            let _ = tx.send(());
                        }
                        if let Some(rx) = release_rx.lock().await.take() {
                            let _ = rx.await;
                        }
                        Json(json!({
                            "currency": "USD",
                            "market_paid": [{"id": "gpt-5.4", "canonical_model": "gpt-5.4", "wires": ["responses"]}]
                        }))
                    }
                }),
            );
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let srv = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

            let app = App::open_for_mode(false).await.unwrap();
            let conn_id = "cat-conflict-1".to_owned();
            keychain::set(&cat_platform_key_ref(&conn_id), "sk-original-cat-key").unwrap();
            persist(&[Connection {
                id: conn_id.clone(),
                label: "CAT Initial".into(),
                base: origin.clone(),
                protocol: Protocol::CatPlatform,
                models: vec!["gpt-5.4".into()],
                key: String::new(),
                oauth: None,
                antigravity: None,
                claude_oauth: None,
                network_policy: AccountNetworkPolicy {
                    mode: EgressMode::Direct,
                    strict_egress_lock: false,
                    ip_probe_url: None,
                },
                enabled: true,
                private_bridge_enabled: false,
                cat_models: vec![],
                cat_key_mode: CatKeyMode::Override,
            }])
            .unwrap();

            // Launch save_connection trying to overwrite cat_platform_key with a new secret
            let app_clone = Arc::clone(&app);
            let cid = conn_id.clone();
            let orig_url = origin.clone();
            let save_handle = tokio::spawn(async move {
                save_connection(
                    &app_clone,
                    Some(cid),
                    ConnectionInput {
                        label: "CAT Edited".into(),
                        base: orig_url,
                        protocol: Protocol::CatPlatform,
                        key: "sk-new-should-not-stick".into(),
                        network_policy: None,
                        cat_relay_key: None,
                        enabled: Some(true),
                        cat_key_mode: Some(CatKeyMode::Override),
                    },
                )
                .await
            });

            // Wait until tested_connection is mid-flight, then concurrently mutate label on disk!
            let _ = hit_rx.await;
            {
                let mut list = saved().unwrap();
                list[0].label = "CAT Concurrently Renamed".into();
                persist(&list).unwrap();
            }
            let _ = release_tx.send(());

            let err = save_handle
                .await
                .unwrap()
                .err()
                .expect("concurrent edit must fail same_settings check");
            assert!(err.to_string().contains("来源配置已更改"), "got: {err}");
            assert_eq!(
                keychain::get(&cat_platform_key_ref(&conn_id)).unwrap().as_deref(),
                Some("sk-original-cat-key"),
                "failed same_settings save_connection must NOT mutate or delete cat_platform_key"
            );
            srv.abort();
        });
    });
}

#[test]
fn parse_buyer_models_payload_preserves_market_paid_online_status() {
    let payload = json!({
        "currency": "USD",
        "market_paid": [
            {
                "id": "gpt-5.4",
                "canonical_model": "gpt-5.4",
                "lane": "market_paid",
                "wires": ["responses"],
                "online": true,
                "input_price_per_m": 2.5,
                "output_price_per_m": 10.0
            },
            {
                "id": "claude-sonnet-4",
                "canonical_model": "claude-sonnet-4",
                "lane": "market_paid",
                "wires": ["messages"],
                "online": false,
                "input_price_per_m": 3.0,
                "output_price_per_m": 15.0
            }
        ]
    });
    let raw = serde_json::to_vec(&payload).unwrap();
    let parsed = parse_buyer_models_payload(&raw).unwrap();
    assert_eq!(parsed.len(), 2);

    let online_item = parsed
        .iter()
        .find(|m| m.model == "gpt-5.4")
        .expect("gpt-5.4 parsed");
    assert_eq!(online_item.source, CatModelSource::MarketPaid);
    assert!(online_item.online);
    assert!(online_item.available);

    let offline_item = parsed
        .iter()
        .find(|m| m.model == "claude-sonnet-4")
        .expect("claude-sonnet-4 parsed");
    assert_eq!(offline_item.source, CatModelSource::MarketPaid);
    assert!(!offline_item.online, "market_paid with online:false must propagate online == false");
    assert!(!offline_item.available, "market_paid with online:false must propagate available == false");

    // Verify view serialization preserves exact online/available flags onto API JSON models.
    let conn = Connection {
        id: "cat-online-test".into(),
        label: "CAT 平台".into(),
        base: "https://token.opendot.pro".into(),
        protocol: Protocol::CatPlatform,
        models: parsed.iter().map(|m| m.model.clone()).collect(),
        key: String::new(),
        oauth: None,
        antigravity: None,
        claude_oauth: None,
        network_policy: AccountNetworkPolicy {
            mode: EgressMode::Direct,
            strict_egress_lock: false,
            ip_probe_url: None,
        },
        enabled: true,
        private_bridge_enabled: false,
        cat_models: parsed,
        cat_key_mode: CatKeyMode::Global,
    };
    let view = conn.view_with_pool(None, 1_700_000_000);
    let view_models = view["models"].as_array().expect("view models array");
    let view_online = view_models.iter().find(|m| m["name"] == "gpt-5.4").unwrap();
    let view_offline = view_models.iter().find(|m| m["name"] == "claude-sonnet-4").unwrap();
    assert_eq!(view_online["online"], json!(true));
    assert_eq!(view_online["available"], json!(true));
    assert_eq!(view_offline["online"], json!(false));
    assert_eq!(view_offline["available"], json!(false));
}

#[test]
fn official_catalog_filtering_applies_only_to_official_cloud_apis_and_emits_release_dates() {
    let pricing_bytes = serde_json::to_vec(&json!({
        "currency": "USD",
        "models": [
            {
                "model": "gemini-4-neon",
                "release_date": "2026-11-18",
                "official": {
                    "provider": "google",
                    "input_micros_per_m": 3000000,
                    "output_micros_per_m": 15000000,
                    "release_date": "2026-11-18"
                }
            },
            {
                "model": "gemini-3.1-pro-preview",
                "release_date": "2026-02-19",
                "official": {
                    "provider": "google",
                    "input_micros_per_m": 2000000,
                    "output_micros_per_m": 12000000,
                    "release_date": "2026-02-19"
                }
            },
            {
                "model": "gpt-6.2-astra",
                "release_date": "2026-11-17",
                "official": {
                    "provider": "openai",
                    "input_micros_per_m": 2500000,
                    "output_micros_per_m": 10000000,
                    "release_date": "2026-11-17"
                }
            }
        ]
    }))
    .unwrap();
    let catalog = crate::pricing::Catalog::parse_cat_pricing(&pricing_bytes).unwrap();

    let make_conn = |id: &str, base: &str, protocol: Protocol, models: Vec<&str>| Connection {
        id: id.into(),
        label: id.into(),
        base: base.into(),
        protocol,
        models: models.into_iter().map(str::to_owned).collect(),
        key: "sk-test".into(),
        oauth: None,
        antigravity: None,
        claude_oauth: None,
        network_policy: AccountNetworkPolicy {
            mode: EgressMode::Direct,
            strict_egress_lock: false,
            ip_probe_url: None,
        },
        enabled: true,
        private_bridge_enabled: false,
        cat_models: vec![],
        cat_key_mode: CatKeyMode::Global,
    };

    // 1. Official Gemini API connection filters out non-text noise & sorts newest release_date first
    let official_gemini = make_conn(
        "gem-official",
        "https://generativelanguage.googleapis.com",
        Protocol::GeminiApiKey,
        vec![
            "gemini-3.1-pro-preview",
            "lyria-3-clip-preview",
            "gemini-3.1-flash-image",
            "gemini-4-neon",
        ],
    );
    assert_eq!(official_gemini.official_catalog_provider(), Some("google"));
    let expected_neon_id = official_gemini.model_id(3);
    let gem_view = official_gemini.view_with_context_origin_and_aliases(
        None,
        None,
        None,
        None,
        None,
        Some(&catalog),
        1_700_000_000,
    );
    let gem_models = gem_view["models"].as_array().unwrap();
    let gem_names: Vec<&str> = gem_models
        .iter()
        .filter_map(|m| m["name"].as_str())
        .collect();
    assert_eq!(gem_names, vec!["gemini-4-neon", "gemini-3.1-pro-preview"]);
    assert_eq!(gem_models[0]["id"], json!(expected_neon_id));
    assert_eq!(gem_models[0]["release_date"], json!("2026-11-18"));
    assert_eq!(gem_models[1]["release_date"], json!("2026-02-19"));

    // 2. Local Ollama and custom third-party endpoints are NEVER filtered
    let ollama = make_conn(
        "ollama-local",
        "http://127.0.0.1:11434",
        Protocol::Ollama,
        vec!["qwen3:32b", "deepseek-r1:14b"],
    );
    assert_eq!(ollama.official_catalog_provider(), None);
    let ollama_view = ollama.view_with_context_origin_and_aliases(
        None,
        None,
        None,
        None,
        None,
        Some(&catalog),
        1_700_000_000,
    );
    let ollama_names: Vec<&str> = ollama_view["models"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|m| m["name"].as_str())
        .collect();
    assert_eq!(ollama_names, vec!["qwen3:32b", "deepseek-r1:14b"]);

    let custom_compat = make_conn(
        "custom-vllm",
        "https://llm.internal.example.com/v1",
        Protocol::ChatCompletions,
        vec!["internal-finetune-v3", "gpt-6.2-astra"],
    );
    assert_eq!(custom_compat.official_catalog_provider(), None);
    let custom_view = custom_compat.view_with_context_origin_and_aliases(
        None,
        None,
        None,
        None,
        None,
        Some(&catalog),
        1_700_000_000,
    );
    let custom_names: Vec<&str> = custom_view["models"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|m| m["name"].as_str())
        .collect();
    assert_eq!(custom_names, vec!["internal-finetune-v3", "gpt-6.2-astra"]);

    // 3. Official OpenAI & Anthropic API endpoints resolve to openai / anthropic
    let official_openai = make_conn(
        "openai-official",
        "https://api.openai.com/v1",
        Protocol::Responses,
        vec!["gpt-6.2-astra", "whisper-1"],
    );
    assert_eq!(official_openai.official_catalog_provider(), Some("openai"));

    let official_anthropic = make_conn(
        "anthropic-official",
        "https://api.anthropic.com/v1",
        Protocol::Messages,
        vec!["claude-fable-5-2"],
    );
    assert_eq!(
        official_anthropic.official_catalog_provider(),
        Some("anthropic")
    );
}

#[test]
fn gemini_probe_model_uses_curated_ssot_model_and_parses_google_400_safely() {
    let pricing_bytes = serde_json::to_vec(&json!({
        "currency": "USD",
        "models": [
            {
                "model": "gemini-4-neon",
                "release_date": "2026-11-18",
                "official": {
                    "provider": "google",
                    "input_micros_per_m": 3000000,
                    "output_micros_per_m": 15000000,
                    "release_date": "2026-11-18"
                }
            },
            {
                "model": "gemini-2.5-flash",
                "release_date": "2025-06-17",
                "official": {
                    "provider": "google",
                    "input_micros_per_m": 300000,
                    "output_micros_per_m": 1200000,
                    "release_date": "2025-06-17"
                }
            }
        ]
    }))
    .unwrap();
    let catalog = crate::pricing::Catalog::parse_cat_pricing(&pricing_bytes).unwrap();

    let conn = Connection {
        id: "gem-legacy".into(),
        label: "Gemini 官方 API".into(),
        base: "https://generativelanguage.googleapis.com".into(),
        protocol: Protocol::GeminiApiKey,
        models: vec![
            "antigravity-preview-05-2026".into(),
            "lyria-3-clip-preview".into(),
            "gemini-2.5-flash".into(),
            "gemini-4-neon".into(),
        ],
        key: "AIzaSySecretTestKey123".into(),
        oauth: None,
        antigravity: None,
        claude_oauth: None,
        network_policy: AccountNetworkPolicy::default(),
        enabled: true,
        private_bridge_enabled: false,
        cat_models: vec![],
        cat_key_mode: CatKeyMode::Global,
    };

    // Must skip stale antigravity-preview-05-2026 and pick newest curated chat model
    assert_eq!(
        pick_probe_model(&conn, None, Some(&catalog)).as_deref(),
        Some("gemini-4-neon")
    );
    // Explicit override still takes precedence
    assert_eq!(
        pick_probe_model(&conn, Some("models/gemini-2.5-flash"), Some(&catalog)).as_deref(),
        Some("gemini-2.5-flash")
    );

    // Safe bounded Google HTTP 400 parsing & API key redaction
    let invalid_key_body = br#"{"error":{"code":400,"message":"API key not valid.","details":[{"reason":"API_KEY_INVALID"}]}}"#;
    let parsed_invalid =
        gemini::format_gemini_probe_error(StatusCode::BAD_REQUEST, invalid_key_body, &conn.key);
    assert!(parsed_invalid.is_invalid_key);
    assert!(parsed_invalid.message.contains("Gemini API Key 无效"));

    let region_body = br#"{"error":{"code":400,"message":"User location is not supported for the API use."}}"#;
    let parsed_region =
        gemini::format_gemini_probe_error(StatusCode::BAD_REQUEST, region_body, &conn.key);
    assert!(!parsed_region.is_invalid_key);
    assert!(parsed_region.message.contains("地域限制"));

    let detail_body = format!(
        r#"{{"error":{{"code":400,"message":"Model antigravity-preview-05-2026 not supported for key {}"}}}}"#,
        conn.key
    );
    let parsed_detail = gemini::format_gemini_probe_error(
        StatusCode::BAD_REQUEST,
        detail_body.as_bytes(),
        &conn.key,
    );
    assert!(!parsed_detail.is_invalid_key);
    assert!(parsed_detail.message.starts_with("Gemini API 返回 HTTP 400："));
    assert!(!parsed_detail.message.contains(&conn.key));
    assert!(parsed_detail.message.contains("[REDACTED]"));
}

