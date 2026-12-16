use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::PathBuf;

use axum::{routing::get, Router};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::SigningKey;
use flate2::{write::GzEncoder, Compression};
use tar::{Builder, EntryType, Header};
use tokio::net::TcpListener;

use super::archive::{safe_extract_targz_from_reader_with_limit, CleanupDir};
use super::network::{
    build_http_client, get_following_allowed_redirects, resolve_update_proxy_with,
};
use super::tests_core::{build_targz, sha256_bytes, sign_for_test, test_keypair};
use super::*;

#[tokio::test]
async fn tampered_download_bytes_fail_before_extraction_and_keep_original_binary() {
    let (sk, pk_b64) = test_keypair();
    let root = std::env::temp_dir().join(format!("modelcat-tamper-upd-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    let _cleanup = CleanupDir(root.clone());

    let expected_sha = sha256_bytes(b"legitimate archive");
    let sig = sign_for_test(
        &sk,
        "0.2.0-build.9",
        "x86_64-unknown-linux-gnu",
        "unix-binary",
        &expected_sha,
    );

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base = format!("http://{addr}");

    let mut platforms = BTreeMap::new();
    platforms.insert(
        "x86_64-unknown-linux-gnu".to_owned(),
        PlatformAsset {
            url: format!("{base}/tampered.tar.gz"),
            sha256: expected_sha,
            signature: sig,
            kind: "unix-binary".to_owned(),
        },
    );
    let manifest_json = serde_json::to_string(&UpdateManifest {
        version: "0.2.0-build.9".to_owned(),
        notes: "test".to_owned(),
        pub_date: "2026-12-08T00:00:00Z".to_owned(),
        platforms,
    })
    .unwrap();

    let app = Router::new()
        .route("/latest.json", get(move || async move { manifest_json }))
        .route(
            "/tampered.tar.gz",
            get(|| async move { b"TAMPERED BYTES".to_vec() }),
        );
    let srv = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let bin = root.join("modelcat");
    fs::write(&bin, b"untouched-original").unwrap();
    let target = detect_install_target_from_exe(&bin);

    let err = apply_update_with_options(
        &format!("{base}/latest.json"),
        "0.2.0-build.8",
        "x86_64-unknown-linux-gnu",
        &target,
        &pk_b64,
        true,
        &ApplyOptions {
            verify_codesign: false,
            ..Default::default()
        },
    )
    .await
    .unwrap_err();
    assert!(err.to_string().contains("SHA-256"), "unexpected error: {err}");
    assert_eq!(fs::read(&bin).unwrap(), b"untouched-original");

    srv.abort();
}

#[test]
fn updater_state_apply_lock_prevents_concurrent_updates() {
    let state = UpdaterState::new();
    {
        let guard = state.try_begin_apply().expect("first lock should succeed");
        assert!(state.try_begin_apply().is_none(), "concurrent lock must fail");
        drop(guard);
    }
    let mut restart_guard = state.try_begin_apply().expect("lock should release on drop");
    restart_guard.keep_locked_for_restart();
    drop(restart_guard);
    assert!(
        state.try_begin_apply().is_none(),
        "restart lock must remain held"
    );
}

#[test]
fn ts_sign_release_roundtrip_verifies_in_rust() {
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/sign-release.ts");
    if !script.is_file() {
        panic!("missing scripts/sign-release.ts at {}", script.display());
    }
    let node_bin = std::env::var_os("PATH")
        .and_then(|paths| {
            std::env::split_paths(&paths)
                .map(|dir| dir.join("node"))
                .find(|candidate| candidate.is_file())
        })
        .unwrap_or_else(|| PathBuf::from("node"));

    let seed = [99u8; 32];
    let sk = SigningKey::from_bytes(&seed);
    let seed_b64 = B64.encode(seed);
    let pk_b64 = B64.encode(sk.verifying_key().to_bytes());

    let root = std::env::temp_dir().join(format!("modelcat-ts-sign-{}", uuid::Uuid::new_v4()));
    let rel = root.join("release");
    fs::create_dir_all(&rel).unwrap();
    let _cleanup = CleanupDir(root.clone());

    fs::write(rel.join("modelcat-aarch64-apple-darwin-app.tar.gz"), b"fake mac app tarball").unwrap();
    fs::write(rel.join("modelcat-x86_64-unknown-linux-gnu.tar.gz"), b"fake linux tarball").unwrap();
    let notes_file = root.join("notes.md");
    fs::write(&notes_file, "# ModelCat 0.2.0-build.9\n\n- 新增统一自动更新功能\n").unwrap();

    let output = std::process::Command::new(&node_bin)
        .arg(&script)
        .args([
            "--release-dir",
            rel.to_str().unwrap(),
            "--version",
            "0.2.0-build.9",
            "--notes-file",
            notes_file.to_str().unwrap(),
            "--verify-pubkey",
            &pk_b64,
        ])
        .env("MODELCAT_UPDATE_SIGNING_KEY", &seed_b64)
        .output()
        .expect("failed to execute sign-release.ts");
    assert!(
        output.status.success(),
        "sign-release.ts failed: stdout={} stderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );

    let manifest_text = fs::read_to_string(rel.join("latest.json")).unwrap();
    let manifest: UpdateManifest = serde_json::from_str(&manifest_text).unwrap();
    assert_eq!(manifest.version, "0.2.0-build.9");
    assert!(manifest.notes.contains("新增统一自动更新功能"));
    assert_eq!(manifest.platforms.len(), 2);

    for (target, asset) in &manifest.platforms {
        verify_artifact_signature(
            &manifest.version,
            target,
            &asset.kind,
            &asset.sha256,
            &asset.signature,
            &pk_b64,
        )
        .unwrap_or_else(|e| panic!("rust verification failed for {target}: {e}"));
        validate_update_url(&asset.url, false).unwrap();
    }

    // Verify --require-targets fails closed when a required platform archive is missing
    let missing_req = std::process::Command::new(&node_bin)
        .arg(&script)
        .args([
            "--release-dir",
            rel.to_str().unwrap(),
            "--version",
            "0.2.0-build.9",
            "--verify-pubkey",
            &pk_b64,
            "--require-targets",
            "aarch64-apple-darwin,x86_64-apple-darwin",
        ])
        .env("MODELCAT_UPDATE_SIGNING_KEY", &seed_b64)
        .output()
        .expect("failed to execute sign-release.ts");
    assert!(
        !missing_req.status.success(),
        "sign-release.ts must fail when --require-targets has missing archive"
    );

    // Verify signing works via built-in node:crypto with /usr/bin-only PATH (no external OpenSSL CLI needed)
    let path_order_test = std::process::Command::new(&node_bin)
        .arg(&script)
        .args([
            "--release-dir",
            rel.to_str().unwrap(),
            "--version",
            "0.2.0-build.9",
            "--verify-pubkey",
            &pk_b64,
            "--require-targets",
            "aarch64-apple-darwin,x86_64-unknown-linux-gnu",
        ])
        .env("MODELCAT_UPDATE_SIGNING_KEY", &seed_b64)
        .env("PATH", "/usr/bin:/bin")
        .output()
        .expect("failed to execute sign-release.ts with /usr/bin-only PATH");
    assert!(
        path_order_test.status.success(),
        "sign-release.ts should sign natively with /usr/bin-only PATH: stderr={}",
        String::from_utf8_lossy(&path_order_test.stderr)
    );
}

#[test]
fn cross_process_flock_blocks_concurrent_acquire_and_releases_on_drop() {
    let root = std::env::temp_dir().join(format!("modelcat-flock-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    let _cleanup = CleanupDir(root.clone());

    // Released on drop even if a duplicated fd (e.g. concurrent fork() before exec())
    // momentarily still references the same open file description.
    let dup_fd;
    {
        let lock1 = acquire_cross_process_lock(&root).expect("first flock should succeed");
        dup_fd = lock1._file.try_clone().expect("try_clone lock file");
        let err = acquire_cross_process_lock(&root)
            .err()
            .expect("second concurrent flock must fail");
        assert!(
            is_update_in_progress_error(&err),
            "expected UpdateInProgressError, got {err:?}"
        );
    }

    // Released on drop while `dup_fd` is still alive
    let _lock2 = acquire_cross_process_lock(&root)
        .expect("flock should re-acquire immediately after drop even with dup_fd alive");
    drop(dup_fd);
}

#[test]
fn safe_extract_rejects_gzip_stream_bomb_and_chained_or_cyclic_symlinks() {
    let root = std::env::temp_dir().join(format!("modelcat-hardened-tar-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    let _cleanup = CleanupDir(root.clone());

    // 1. Decompressed stream bomb (single gzip stream with huge trailing zero blocks beyond stream limit)
    let bomb_raw = {
        let enc = GzEncoder::new(Vec::new(), Compression::best());
        let mut tar = Builder::new(enc);
        let mut header = Header::new_gnu();
        header.set_entry_type(EntryType::Regular);
        header.set_mode(0o755);
        header.set_size(5);
        header.set_cksum();
        tar.append_data(&mut header, "modelcat", &b"small"[..])
            .unwrap();
        let mut enc = tar.into_inner().unwrap();
        enc.write_all(&vec![0u8; 128 * 1024]).unwrap();
        enc.finish().unwrap()
    };
    let bomb_err = safe_extract_targz_from_reader_with_limit(
        std::io::Cursor::new(&bomb_raw),
        &root.join("bomb-out"),
        64 * 1024,
    );
    assert!(bomb_err.is_err(), "oversized decompressed stream must be rejected");

    // 2. Multi-hop chained symlink escape (passes naive per-entry depth check, caught by chain resolver)
    let chain_tar = build_targz(vec![
        ("a/b/link1", EntryType::Symlink, vec![], 0o777, Some("..")),
        (
            "a/b/link2",
            EntryType::Symlink,
            vec![],
            0o777,
            Some("link1/../../etc/passwd"),
        ),
    ]);
    let chain_err =
        safe_extract_targz_from_reader(std::io::Cursor::new(&chain_tar), &root.join("chain-out"));
    assert!(
        chain_err.is_err(),
        "multi-hop chained symlink escape must be rejected"
    );

    // 3. Symlink cycle must be rejected
    let cycle_tar = build_targz(vec![
        ("a/l1", EntryType::Symlink, vec![], 0o777, Some("l2")),
        ("a/l2", EntryType::Symlink, vec![], 0o777, Some("l1")),
    ]);
    let cycle_err =
        safe_extract_targz_from_reader(std::io::Cursor::new(&cycle_tar), &root.join("cycle-out"));
    assert!(cycle_err.is_err(), "symlink cycle must be rejected");
}

#[test]
fn validate_macos_app_bundle_rejects_bad_plist_and_bundle_escaping_symlinks() {
    let root = std::env::temp_dir().join(format!("modelcat-bundle-val-{}", uuid::Uuid::new_v4()));
    let app = root.join("ModelCat.app");
    fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
    let _cleanup = CleanupDir(root.clone());

    fs::write(app.join("Contents/MacOS/modelcat"), b"fake-macho").unwrap();
    // Missing Info.plist fails
    assert!(validate_macos_app_bundle(&app, false).is_err());

    // Bad CFBundleExecutable fails
    fs::write(
        app.join("Contents/Info.plist"),
        "<plist><dict><key>CFBundleExecutable</key><string>evil</string><key>CFBundleIdentifier</key><string>ai.opendot.modelcat</string></dict></plist>",
    )
    .unwrap();
    assert!(validate_macos_app_bundle(&app, false).is_err());

    // Valid plist passes (with verify_codesign=false for synthetic mock bundle)
    fs::write(
        app.join("Contents/Info.plist"),
        "<plist><dict><key>CFBundleExecutable</key><string>modelcat</string><key>CFBundleIdentifier</key><string>ai.opendot.modelcat</string></dict></plist>",
    )
    .unwrap();
    assert!(validate_macos_app_bundle(&app, false).is_ok());

    // Symlink inside ModelCat.app escaping ModelCat.app fails
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("../../outside", app.join("Contents/escape")).unwrap();
        assert!(validate_macos_app_bundle(&app, false).is_err());
    }
}

#[test]
fn sanitize_terminal_text_strips_ansi_and_control_chars_keeping_newlines() {
    let dirty = "\x1b[31mRed\x1b[0m\x1b]0;pwned title\x07\r\n\t修复\u{009b}2J更新\x07成功";
    let clean = sanitize_terminal_text(dirty);
    assert_eq!(clean, "Red\n\t修复更新成功");
}

#[test]
fn parse_scutil_proxy_output_prefers_https_and_handles_fallbacks_and_edge_cases() {
    // HTTPS preferred over SOCKS and HTTP
    let all_enabled = r#"
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 8080
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 7898
  SOCKSProxy : 127.0.0.1
}
"#;
    assert_eq!(
        parse_scutil_proxy_output(all_enabled),
        Some("http://127.0.0.1:7897".to_owned())
    );

    // Fallback to SOCKS when HTTPS disabled
    let socks_only = r#"
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 8080
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 0
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 1080
  SOCKSProxy : ::1
}
"#;
    assert_eq!(
        parse_scutil_proxy_output(socks_only),
        Some("socks5h://[::1]:1080".to_owned())
    );

    // Fallback to HTTP when HTTPS & SOCKS disabled
    let http_only = r#"
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 8888
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 0
  SOCKSEnable : 0
}
"#;
    assert_eq!(
        parse_scutil_proxy_output(http_only),
        Some("http://127.0.0.1:8888".to_owned())
    );

    // All disabled returns None
    let disabled = r#"
<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
  SOCKSEnable : 0
}
"#;
    assert_eq!(parse_scutil_proxy_output(disabled), None);

    // Malformed / zero ports ignored; falls back to next valid proxy or None
    let bad_ports = r#"
<dictionary> {
  HTTPSEnable : 1
  HTTPSPort : notaport
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 0
  SOCKSProxy : 127.0.0.1
  HTTPEnable : 1
  HTTPPort : 99999
  HTTPProxy : 127.0.0.1
}
"#;
    assert_eq!(parse_scutil_proxy_output(bad_ports), None);
}

#[tokio::test]
async fn fetch_manifest_404_returns_friendly_unreleased_message() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base = format!("http://{addr}");

    let app = Router::new().route(
        "/latest.json",
        get(|| async { axum::http::StatusCode::NOT_FOUND }),
    );
    let srv = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let err = fetch_manifest(&format!("{base}/latest.json"), true, None)
        .await
        .unwrap_err();
    assert_eq!(
        err.to_string(),
        "当前版本渠道暂未发布自动更新清单，待下次正式发版后即可在线更新"
    );

    // Archive download 404 still returns HTTP 404
    let archive_err = get_following_allowed_redirects(
        &format!("{base}/latest.json"),
        true,
        MANIFEST_TIMEOUT,
        None,
        None,
    )
    .await
    .unwrap_err();
    assert_eq!(archive_err.to_string(), "更新服务器返回 HTTP 404");

    srv.abort();
}

#[test]
fn resolve_update_proxy_respects_priority_and_validates_schemes() {
    // 1. Standard proxy env var always wins over configured upstream_proxy and system proxy
    let mut system_called = false;
    assert_eq!(
        resolve_update_proxy_with(true, Some("http://127.0.0.1:7890"), || {
            system_called = true;
            Some("http://127.0.0.1:7897".to_owned())
        }),
        UpdateProxyDecision::EnvDefault
    );
    assert_eq!(
        resolve_update_proxy_with(true, Some("off"), || {
            system_called = true;
            Some("http://127.0.0.1:7897".to_owned())
        }),
        UpdateProxyDecision::EnvDefault
    );
    assert!(
        !system_called,
        "system proxy detection should not run when env proxy is set"
    );

    // 2. Explicit configured upstream_proxy (http, https, socks5, socks5h) takes priority over system proxy
    for valid in [
        "http://127.0.0.1:7890",
        "https://proxy.example.com:8443",
        "socks5://127.0.0.1:1080",
        "socks5h://127.0.0.1:1080",
    ] {
        let mut called = false;
        let padded = format!("  {valid}  ");
        assert_eq!(
            resolve_update_proxy_with(false, Some(&padded), || {
                called = true;
                Some("http://127.0.0.1:7897".to_owned())
            }),
            UpdateProxyDecision::Explicit(valid.to_owned()),
            "expected valid explicit proxy {valid}"
        );
        assert!(
            !called,
            "system proxy detection should not run when explicit upstream_proxy is configured"
        );
        assert!(
            build_http_client(MANIFEST_TIMEOUT, false, Some(valid)).is_ok(),
            "build_http_client should accept valid proxy {valid}"
        );
    }

    // 3. "off" (case-insensitive) explicitly bypasses macOS system proxy
    for off_val in ["off", "OFF", " Off "] {
        let mut called = false;
        assert_eq!(
            resolve_update_proxy_with(false, Some(off_val), || {
                called = true;
                Some("http://127.0.0.1:7897".to_owned())
            }),
            UpdateProxyDecision::Direct
        );
        assert!(
            !called,
            "upstream_proxy='off' must NOT fall back to system proxy"
        );
    }

    // 4. "auto" / empty / None falls back to macOS system proxy (or Direct if none)
    for auto_val in [Some("auto"), Some("AUTO"), Some("  auto  "), Some(""), Some("   "), None] {
        assert_eq!(
            resolve_update_proxy_with(false, auto_val, || Some("http://127.0.0.1:7897".to_owned())),
            UpdateProxyDecision::Explicit("http://127.0.0.1:7897".to_owned()),
            "expected {auto_val:?} to fall back to system proxy"
        );
        assert_eq!(
            resolve_update_proxy_with(false, auto_val, || None),
            UpdateProxyDecision::Direct,
            "expected {auto_val:?} without system proxy to return Direct"
        );
    }

    // 5. Invalid proxy strings are ignored cleanly (no panic, no error, Direct fallback)
    for invalid in [
        "ftp://127.0.0.1:21",
        "socks4://127.0.0.1:1080",
        "not-a-proxy-url",
        "http://",
        "http://127.0.0.1:7890\n",
        "file:///etc/passwd",
    ] {
        let mut called = false;
        assert_eq!(
            resolve_update_proxy_with(false, Some(invalid), || {
                called = true;
                Some("http://127.0.0.1:7897".to_owned())
            }),
            UpdateProxyDecision::Direct,
            "expected invalid proxy {invalid:?} to be ignored cleanly"
        );
        assert!(!called);
        assert!(
            build_http_client(MANIFEST_TIMEOUT, false, Some(invalid)).is_ok(),
            "build_http_client should ignore invalid proxy {invalid:?} cleanly"
        );
    }
}
