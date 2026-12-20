use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;

use axum::{routing::get, Router};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{Signer, SigningKey, VerifyingKey};
use flate2::{write::GzEncoder, Compression};
use sha2::{Digest, Sha256};
use tar::{Builder, EntryType, Header};
use tokio::net::TcpListener;

use super::archive::{hex_encode, CleanupDir};
use super::*;

pub(super) fn test_keypair() -> (SigningKey, String) {
    let seed = [42u8; 32];
    let sk = SigningKey::from_bytes(&seed);
    let pk_b64 = B64.encode(sk.verifying_key().to_bytes());
    (sk, pk_b64)
}

pub(super) fn sign_for_test(
    sk: &SigningKey,
    version: &str,
    target: &str,
    kind: &str,
    sha256_hex: &str,
) -> String {
    let msg = canonical_signing_message(version, target, kind, sha256_hex);
    B64.encode(sk.sign(msg.as_bytes()).to_bytes())
}

pub(super) fn sha256_bytes(data: &[u8]) -> String {
    hex_encode(&Sha256::digest(data))
}

pub(super) fn build_targz(entries: Vec<(&str, EntryType, Vec<u8>, u32, Option<&str>)>) -> Vec<u8> {
    let enc = GzEncoder::new(Vec::new(), Compression::default());
    let mut tar = Builder::new(enc);
    for (path, kind, data, mode, link_target) in entries {
        let mut header = Header::new_gnu();
        header.set_entry_type(kind);
        header.set_mode(mode);
        header.set_size(if kind == EntryType::Regular {
            data.len() as u64
        } else {
            0
        });
        header.set_cksum();
        if let Some(target) = link_target {
            tar.append_link(&mut header, path, target).unwrap();
        } else {
            tar.append_data(&mut header, path, data.as_slice()).unwrap();
        }
    }
    let enc = tar.into_inner().unwrap();
    enc.finish().unwrap()
}

#[test]
fn version_comparison_handles_modelcat_build_counter_and_semver() {
    let ordered = [
        "0.2.0-alpha.1",
        "0.2.0-rc.1",
        "0.2.0",
        "0.2.0-build.2",
        "0.2.0-build.8",
        "0.2.0-build.10",
        "0.2.1-rc.1",
        "0.2.1",
        "0.2.1-build.1",
        "0.3.0",
        "0.3.0-build.31",
        "0.3.1-rc.1",
        "0.3.1",
        "0.3.2",
    ];
    for i in 0..ordered.len() {
        assert_eq!(
            compare_versions(ordered[i], ordered[i]).unwrap(),
            Ordering::Equal,
            "self-cmp {}",
            ordered[i]
        );
        for j in (i + 1)..ordered.len() {
            assert_eq!(
                compare_versions(ordered[i], ordered[j]).unwrap(),
                Ordering::Less,
                "expected {} < {}",
                ordered[i],
                ordered[j]
            );
            assert_eq!(
                compare_versions(ordered[j], ordered[i]).unwrap(),
                Ordering::Greater,
                "expected {} > {}",
                ordered[j],
                ordered[i]
            );
        }
    }
    assert_eq!(
        compare_versions("v0.2.0-build.8", "0.2.0-build.8").unwrap(),
        Ordering::Equal
    );
    assert_eq!(
        compare_versions("v0.2.0-build.10", "v0.2.0-build.8").unwrap(),
        Ordering::Greater
    );
    // Reject malformed versions strictly (no lexicographic fallback)
    for bad in [
        "",
        "0.2",
        "0.2.0.1",
        "0.2.0-",
        "0.2.0-.1",
        "0.2.0-rc..1",
        "0.2.0-rc.1.",
        "0.2.0+meta",
        "0.2.0-测试",
        "not-a-version",
    ] {
        assert!(
            compare_versions(bad, "0.2.0").is_err(),
            "expected invalid version {bad:?} to be rejected"
        );
    }
}

#[test]
fn embedded_public_key_decodes_as_valid_ed25519_key() {
    let raw = B64.decode(DEFAULT_UPDATE_PUBLIC_KEY_B64).unwrap();
    assert_eq!(raw.len(), 32);
    let arr: [u8; 32] = raw.try_into().unwrap();
    assert!(VerifyingKey::from_bytes(&arr).is_ok());
}

#[test]
fn url_allowlist_accepts_official_hosts_and_rejects_untrusted_or_http() {
    assert!(validate_update_url(DEFAULT_UPDATE_MANIFEST_URL, false).is_ok());
    assert!(validate_update_url(
        "https://github.com/OpenDotAI/modelcat/releases/download/v0.2.0-build.9/modelcat-aarch64-apple-darwin-app.tar.gz",
        false
    ).is_ok());
    assert!(validate_update_url(
        "https://objects.githubusercontent.com/github-production-release-asset/123",
        false
    ).is_ok());
    assert!(validate_update_url(
        "https://release-assets.githubusercontent.com/github-production-release-asset/123",
        false
    ).is_ok());
    assert!(validate_update_url(
        "https://token.opendot.pro/updates/latest.json",
        false
    ).is_ok());

    // Reject HTTP, foreign repos, non-release GitHub paths, percent-encoded dotdot, arbitrary hosts, credentials, loopback in prod
    for bad in [
        "http://github.com/OpenDotAI/modelcat/releases/latest/download/latest.json",
        "https://github.com/evil/modelcat/releases/latest/download/latest.json",
        "https://github.com/OpenDotAI/modelcat/raw/main/latest.json",
        "https://github.com/OpenDotAI/modelcat/../../evil/repo/latest.json",
        "https://github.com/OpenDotAI/modelcat/releases/.%2e/evil/latest.json",
        "https://github.com/OpenDotAI/modelcat/releases/%2e./evil/latest.json",
        "https://github.com/OpenDotAI/modelcat/releases/%2e%2e/evil/latest.json",
        "https://github.com/OpenDotAI/modelcat/releases/%2E%2E/evil/latest.json",
        "https://token.opendot.pro/updates/%2f..%2fsecret",
        "https://evil.example.com/latest.json",
        "http://127.0.0.1:8080/latest.json",
        "https://user:pass@token.opendot.pro/latest.json",
        "https://token.opendot.pro:8443/latest.json",
    ] {
        assert!(
            validate_update_url(bad, false).is_err(),
            "expected production allowlist to reject {bad}"
        );
    }

    // Loopback allowed ONLY when explicitly enabled in tests
    assert!(validate_update_url("http://127.0.0.1:18080/latest.json", true).is_ok());
    assert!(validate_update_url("https://evil.example.com/latest.json", true).is_err());
}

#[test]
fn signature_verification_passes_valid_and_rejects_tampering() {
    let (sk, pk_b64) = test_keypair();
    let sha = sha256_bytes(b"real archive bytes");
    let sig = sign_for_test(
        &sk,
        "0.2.0-build.9",
        "aarch64-apple-darwin",
        "macos-app",
        &sha,
    );

    assert!(verify_artifact_signature(
        "0.2.0-build.9",
        "aarch64-apple-darwin",
        "macos-app",
        &sha,
        &sig,
        &pk_b64
    )
    .is_ok());

    // Tampered archive SHA-256
    let bad_sha = sha256_bytes(b"tampered bytes");
    assert!(verify_artifact_signature(
        "0.2.0-build.9",
        "aarch64-apple-darwin",
        "macos-app",
        &bad_sha,
        &sig,
        &pk_b64
    )
    .is_err());

    // Wrong version (rollback / version swap)
    assert!(verify_artifact_signature(
        "0.2.0-build.8",
        "aarch64-apple-darwin",
        "macos-app",
        &sha,
        &sig,
        &pk_b64
    )
    .is_err());

    // Wrong target (cross-platform swap)
    assert!(verify_artifact_signature(
        "0.2.0-build.9",
        "x86_64-apple-darwin",
        "macos-app",
        &sha,
        &sig,
        &pk_b64
    )
    .is_err());

    // Wrong kind
    assert!(verify_artifact_signature(
        "0.2.0-build.9",
        "aarch64-apple-darwin",
        "unix-binary",
        &sha,
        &sig,
        &pk_b64
    )
    .is_err());

    // Wrong public key
    let wrong_pk = B64.encode(SigningKey::from_bytes(&[7u8; 32]).verifying_key().to_bytes());
    assert!(verify_artifact_signature(
        "0.2.0-build.9",
        "aarch64-apple-darwin",
        "macos-app",
        &sha,
        &sig,
        &wrong_pk
    )
    .is_err());
}

#[test]
fn safe_extract_rejects_traversal_absolute_and_escaping_symlinks() {
    let root = std::env::temp_dir().join(format!("modelcat-tar-sec-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    let _cleanup = CleanupDir(root.clone());

    // 1. Path traversal `../escape` — build raw tar header manually since tar::Builder rejects `..`
    let traversal_tar = {
        let mut raw_header = [0u8; 512];
        let name = b"../escape.txt";
        raw_header[..name.len()].copy_from_slice(name);
        raw_header[100..108].copy_from_slice(b"0000644\0");
        raw_header[108..116].copy_from_slice(b"0000000\0");
        raw_header[116..124].copy_from_slice(b"0000000\0");
        raw_header[124..136].copy_from_slice(b"00000000004\0");
        raw_header[136..148].copy_from_slice(b"00000000000\0");
        raw_header[148..156].copy_from_slice(b"        ");
        raw_header[156] = b'0';
        raw_header[257..263].copy_from_slice(b"ustar\0");
        raw_header[263..265].copy_from_slice(b"00");
        let cksum: u32 = raw_header.iter().map(|&b| b as u32).sum();
        let cksum_str = format!("{cksum:06o}\0 ");
        raw_header[148..156].copy_from_slice(cksum_str.as_bytes());
        let mut body = [0u8; 512];
        body[..4].copy_from_slice(b"evil");
        let mut enc = GzEncoder::new(Vec::new(), Compression::default());
        enc.write_all(&raw_header).unwrap();
        enc.write_all(&body).unwrap();
        enc.write_all(&[0u8; 1024]).unwrap();
        enc.finish().unwrap()
    };
    let p1 = root.join("traversal.tar.gz");
    fs::write(&p1, traversal_tar).unwrap();
    assert!(safe_extract_targz(&p1, &root.join("out1")).is_err());
    assert!(!root.join("escape.txt").exists());

    // 2. Absolute path `/tmp/evil`
    let abs_tar = {
        let mut raw_header = [0u8; 512];
        let name = b"/tmp/modelcat-evil.txt";
        raw_header[..name.len()].copy_from_slice(name);
        raw_header[100..108].copy_from_slice(b"0000644\0");
        raw_header[108..116].copy_from_slice(b"0000000\0");
        raw_header[116..124].copy_from_slice(b"0000000\0");
        raw_header[124..136].copy_from_slice(b"00000000004\0");
        raw_header[136..148].copy_from_slice(b"00000000000\0");
        raw_header[148..156].copy_from_slice(b"        ");
        raw_header[156] = b'0';
        raw_header[257..263].copy_from_slice(b"ustar\0");
        raw_header[263..265].copy_from_slice(b"00");
        let cksum: u32 = raw_header.iter().map(|&b| b as u32).sum();
        let cksum_str = format!("{cksum:06o}\0 ");
        raw_header[148..156].copy_from_slice(cksum_str.as_bytes());
        let mut body = [0u8; 512];
        body[..4].copy_from_slice(b"evil");
        let mut enc = GzEncoder::new(Vec::new(), Compression::default());
        enc.write_all(&raw_header).unwrap();
        enc.write_all(&body).unwrap();
        enc.write_all(&[0u8; 1024]).unwrap();
        enc.finish().unwrap()
    };
    let p2 = root.join("abs.tar.gz");
    fs::write(&p2, abs_tar).unwrap();
    assert!(safe_extract_targz(&p2, &root.join("out2")).is_err());

    // 3. Escaping relative symlink
    let escape_sym_tar = build_targz(vec![(
        "a/link",
        EntryType::Symlink,
        vec![],
        0o777,
        Some("../../etc/passwd"),
    )]);
    let p3 = root.join("sym-escape.tar.gz");
    fs::write(&p3, escape_sym_tar).unwrap();
    assert!(safe_extract_targz(&p3, &root.join("out3")).is_err());

    // 4. Internal safe symlink succeeds
    let safe_sym_tar = build_targz(vec![
        ("ModelCat.app/Contents/MacOS/modelcat", EntryType::Regular, b"bin".to_vec(), 0o755, None),
        ("ModelCat.app/Contents/MacOS/current", EntryType::Symlink, vec![], 0o777, Some("modelcat")),
    ]);
    let p4 = root.join("sym-safe.tar.gz");
    fs::write(&p4, safe_sym_tar).unwrap();
    let out4 = root.join("out4");
    safe_extract_targz(&p4, &out4).unwrap();
    assert!(out4.join("ModelCat.app/Contents/MacOS/current").symlink_metadata().unwrap().file_type().is_symlink());
}

#[test]
fn atomic_swap_rolls_back_cleanly_on_failure_and_detects_readonly_dir() {
    let root = std::env::temp_dir().join(format!("modelcat-swap-test-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    let _cleanup = CleanupDir(root.clone());

    // Rollback when staged source is missing
    let bin = root.join("modelcat");
    fs::write(&bin, b"old-binary").unwrap();
    let missing_staged = root.join("does-not-exist");
    assert!(atomic_swap_with_rollback(&bin, &missing_staged, false).is_err());
    assert_eq!(fs::read(&bin).unwrap(), b"old-binary");

    // AppTranslocation detection
    let translocated = InstallTarget::MacApp {
        app_path: PathBuf::from("/private/var/folders/xx/AppTranslocation/ABC/d/ModelCat.app"),
        exe_path: PathBuf::from(
            "/private/var/folders/xx/AppTranslocation/ABC/d/ModelCat.app/Contents/MacOS/modelcat",
        ),
    };
    let err = check_install_writability(&translocated).unwrap_err();
    assert!(err.contains("应用程序"));

    // Read-only directory detection (skip if running as root)
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let ro_dir = root.join("ro-mount");
        let ro_app = ro_dir.join("ModelCat.app");
        fs::create_dir_all(ro_app.join("Contents/MacOS")).unwrap();
        fs::set_permissions(&ro_dir, fs::Permissions::from_mode(0o555)).unwrap();
        let ro_target = InstallTarget::MacApp {
            app_path: ro_app.clone(),
            exe_path: ro_app.join("Contents/MacOS/modelcat"),
        };
        let res = check_install_writability(&ro_target);
        // Restore permissions before cleanup!
        fs::set_permissions(&ro_dir, fs::Permissions::from_mode(0o755)).unwrap();
        // Non-root users get the clean DMG guidance message.
        if unsafe { libc_geteuid_is_nonzero() } {
            assert!(res.unwrap_err().contains("应用程序"));
        }
    }
}

#[cfg(unix)]
unsafe fn libc_geteuid_is_nonzero() -> bool {
    // Avoid adding libc dependency: check `id -u`
    std::process::Command::new("id")
        .arg("-u")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim() != "0")
        .unwrap_or(true)
}

#[tokio::test]
async fn end_to_end_mock_server_updates_unix_binary_and_macos_app_and_rejects_bad_redirect() {
    let (sk, pk_b64) = test_keypair();
    let root = std::env::temp_dir().join(format!("modelcat-e2e-upd-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    let _cleanup = CleanupDir(root.clone());

    // Prepare both mock archives
    let unix_tar = Arc::new(build_targz(vec![(
        "modelcat",
        EntryType::Regular,
        b"#!/bin/sh\necho new-unix-v0.2.0-build.9\n".to_vec(),
        0o755,
        None,
    )]));
    let valid_plist = b"<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<plist version=\"1.0\"><dict><key>CFBundleExecutable</key><string>modelcat</string><key>CFBundleIdentifier</key><string>ai.opendot.modelcat</string></dict></plist>";
    let mac_tar = Arc::new(build_targz(vec![
        (
            "ModelCat.app/Contents/Info.plist",
            EntryType::Regular,
            valid_plist.to_vec(),
            0o644,
            None,
        ),
        (
            "ModelCat.app/Contents/MacOS/modelcat",
            EntryType::Regular,
            b"new-macos-app-binary-v0.2.0-build.9".to_vec(),
            0o755,
            None,
        ),
    ]));

    let unix_sha = sha256_bytes(&unix_tar);
    let mac_sha = sha256_bytes(&mac_tar);

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let base = format!("http://{addr}");

    let mut platforms = BTreeMap::new();
    platforms.insert(
        "x86_64-unknown-linux-gnu".to_owned(),
        PlatformAsset {
            url: format!("{base}/download/unix.tar.gz"),
            sha256: unix_sha.clone(),
            signature: sign_for_test(
                &sk,
                "0.2.0-build.9",
                "x86_64-unknown-linux-gnu",
                "unix-binary",
                &unix_sha,
            ),
            kind: "unix-binary".to_owned(),
        },
    );
    platforms.insert(
        "aarch64-apple-darwin".to_owned(),
        PlatformAsset {
            url: format!("{base}/redirect-ok"),
            sha256: mac_sha.clone(),
            signature: sign_for_test(
                &sk,
                "0.2.0-build.9",
                "aarch64-apple-darwin",
                "macos-app",
                &mac_sha,
            ),
            kind: "macos-app".to_owned(),
        },
    );
    let manifest_json = Arc::new(
        serde_json::to_string(&UpdateManifest {
            version: "0.2.0-build.9".to_owned(),
            notes: "修复自动更新并优化体验".to_owned(),
            pub_date: "2026-12-08T00:00:00Z".to_owned(),
            platforms,
        })
        .unwrap(),
    );

    let m_clone = Arc::clone(&manifest_json);
    let u_clone = Arc::clone(&unix_tar);
    let a_clone = Arc::clone(&mac_tar);
    let app = Router::new()
        .route(
            "/latest.json",
            get(move || {
                let body = (*m_clone).clone();
                async move { body }
            }),
        )
        .route(
            "/download/unix.tar.gz",
            get(move || {
                let body = (*u_clone).clone();
                async move { body }
            }),
        )
        .route(
            "/redirect-ok",
            get(|| async move {
                (
                    axum::http::StatusCode::FOUND,
                    [(axum::http::header::LOCATION, "/download/mac-app.tar.gz")],
                )
            }),
        )
        .route(
            "/redirect-evil",
            get(|| async move {
                (
                    axum::http::StatusCode::FOUND,
                    [(axum::http::header::LOCATION, "https://evil.example.com/pwn.tar.gz")],
                )
            }),
        )
        .route(
            "/download/mac-app.tar.gz",
            get(move || {
                let body = (*a_clone).clone();
                async move { body }
            }),
        );
    let srv = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    // 1. Untrusted redirect hop must be rejected!
    assert!(fetch_manifest(&format!("{base}/redirect-evil"), true, None).await.is_err());

    // 2. Unix binary end-to-end check + atomic swap
    let unix_bin = root.join("bin/modelcat");
    fs::create_dir_all(unix_bin.parent().unwrap()).unwrap();
    fs::write(&unix_bin, b"old-unix-v0.2.0-build.8").unwrap();
    let unix_target = detect_install_target_from_exe(&unix_bin);
    assert!(matches!(unix_target, InstallTarget::UnixBinary { .. }));

    let check_unix = check_for_update_with_options(
        &format!("{base}/latest.json"),
        "0.2.0-build.8",
        "x86_64-unknown-linux-gnu",
        Some(&unix_target),
        &pk_b64,
        true,
        &CheckOptions::default(),
    )
    .await
    .unwrap();
    assert!(check_unix.update_available);
    assert!(check_unix.platform_supported);
    assert!(check_unix.can_apply);
    assert_eq!(check_unix.latest_version.as_deref(), Some("0.2.0-build.9"));
    assert_eq!(check_unix.asset_sha256.as_deref(), Some(unix_sha.as_str()));

    // Missing platform is explicitly reported (platform_supported == false)
    let check_missing_platform = check_for_update_with_options(
        &format!("{base}/latest.json"),
        "0.2.0-build.8",
        "aarch64-unknown-linux-gnu",
        Some(&unix_target),
        &pk_b64,
        true,
        &CheckOptions::default(),
    )
    .await
    .unwrap();
    assert!(!check_missing_platform.platform_supported);
    assert!(!check_missing_platform.update_available);
    assert!(!check_missing_platform.can_apply);
    assert!(check_missing_platform
        .cannot_apply_reason
        .as_deref()
        .unwrap_or("")
        .contains("当前平台暂未发布更新包"));

    // Pinned expected_version / expected_sha256 mismatch is rejected before download
    let pin_ver_err = apply_update_with_options(
        &format!("{base}/latest.json"),
        "0.2.0-build.8",
        "x86_64-unknown-linux-gnu",
        &unix_target,
        &pk_b64,
        true,
        &ApplyOptions {
            expected_version: Some("0.2.0-build.10".into()),
            expected_sha256: None,
            verify_codesign: false,
            upstream_proxy: None,
        },
    )
    .await
    .unwrap_err();
    assert!(pin_ver_err.to_string().contains("最新版本已变更"));

    let pin_sha_err = apply_update_with_options(
        &format!("{base}/latest.json"),
        "0.2.0-build.8",
        "x86_64-unknown-linux-gnu",
        &unix_target,
        &pk_b64,
        true,
        &ApplyOptions {
            expected_version: Some("0.2.0-build.9".into()),
            expected_sha256: Some("0".repeat(64)),
            verify_codesign: false,
            upstream_proxy: None,
        },
    )
    .await
    .unwrap_err();
    assert!(pin_sha_err.to_string().contains("校验摘要已变更"));

    let outcome_unix = apply_update_with_options(
        &format!("{base}/latest.json"),
        "0.2.0-build.8",
        "x86_64-unknown-linux-gnu",
        &unix_target,
        &pk_b64,
        true,
        &ApplyOptions {
            expected_version: check_unix.latest_version.clone(),
            expected_sha256: check_unix.asset_sha256.clone(),
            verify_codesign: false,
            upstream_proxy: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(outcome_unix.updated_to, "0.2.0-build.9");
    assert!(matches!(outcome_unix.restart_target, RestartTarget::Binary(_)));
    assert_eq!(
        fs::read(&unix_bin).unwrap(),
        b"#!/bin/sh\necho new-unix-v0.2.0-build.9\n"
    );

    // 3. macOS .app bundle end-to-end check + redirect + atomic swap
    let mac_app = root.join("Apps/ModelCat.app");
    let mac_exe = mac_app.join("Contents/MacOS/modelcat");
    fs::create_dir_all(mac_exe.parent().unwrap()).unwrap();
    fs::write(&mac_exe, b"old-mac-v0.2.0-build.8").unwrap();
    let mac_target = detect_install_target_from_exe(&mac_exe);
    assert!(matches!(mac_target, InstallTarget::MacApp { .. }));

    let outcome_mac = apply_update_with_options(
        &format!("{base}/latest.json"),
        "0.2.0-build.8",
        "aarch64-apple-darwin",
        &mac_target,
        &pk_b64,
        true,
        &ApplyOptions {
            expected_version: Some("0.2.0-build.9".into()),
            expected_sha256: Some(mac_sha.clone()),
            verify_codesign: false,
            upstream_proxy: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(outcome_mac.updated_to, "0.2.0-build.9");
    assert!(matches!(outcome_mac.restart_target, RestartTarget::MacApp(_)));
    assert_eq!(
        fs::read(&mac_exe).unwrap(),
        b"new-macos-app-binary-v0.2.0-build.9"
    );
    assert_eq!(
        fs::read(mac_app.join("Contents/Info.plist")).unwrap(),
        valid_plist
    );

    srv.abort();
}
