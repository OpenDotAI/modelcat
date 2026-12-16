use super::*;

#[test]
fn terminal_file_preview_and_clipboard_image_endpoints_enforce_auth_and_security() {
    use axum::http::Request;
    use tower::ServiceExt;
    crate::testenv::with_temp_data_dir("terminal-file-preview-security", || {
        tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(async {
                let app = App::open_for_mode(false).await.unwrap();
                let r = router(Arc::clone(&app));
                let workdir = std::env::temp_dir().join(format!(
                    "modelcat-preview-fixture-{}",
                    uuid::Uuid::new_v4()
                ));
                std::fs::create_dir_all(workdir.join("subdir")).unwrap();
                std::fs::write(workdir.join(".hidden.txt"), "secret dotfile").unwrap();
                std::fs::write(
                    workdir.join("notes.md"),
                    "# Title\n\nHello **ModelCat**!\n",
                )
                .unwrap();
                std::fs::write(workdir.join("blob.bin"), [0u8, 1, 2, 3, 255]).unwrap();

                // Minimal valid 1x1 PNG bytes
                let png_bytes: Vec<u8> = vec![
                    0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D,
                    b'I', b'H', b'D', b'R', 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
                    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xDE, 0x00, 0x00, 0x00,
                    0x0C, b'I', b'D', b'A', b'T', 0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00,
                    0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D, 0xB0, 0x00, 0x00, 0x00,
                    0x00, b'I', b'E', b'N', b'D', 0xAE, 0x42, 0x60, 0x82,
                ];
                std::fs::write(workdir.join("shot.png"), &png_bytes).unwrap();
                std::fs::write(
                    workdir.join("vector.svg"),
                    r#"<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>"#,
                )
                .unwrap();

                // Large UTF-8 text file (> 512 KiB) with multi-byte Chinese characters across boundary
                let big_text = "中".repeat(200_000); // 600,000 bytes > 512 KiB
                std::fs::write(workdir.join("big.log"), &big_text).unwrap();

                // Symlink escaping into forbidden path (/etc/sudoers or ~/.ssh)
                #[cfg(unix)]
                let escape_target = {
                    let ssh = preview_home_dir().map(|h| h.join(".ssh"));
                    if let Some(ref s) = ssh {
                        if s.exists() {
                            Some(s.clone())
                        } else if std::path::Path::new("/etc/sudoers").exists() {
                            Some(std::path::PathBuf::from("/etc/sudoers"))
                        } else {
                            None
                        }
                    } else if std::path::Path::new("/etc/sudoers").exists() {
                        Some(std::path::PathBuf::from("/etc/sudoers"))
                    } else {
                        None
                    }
                };
                #[cfg(unix)]
                if let Some(ref target) = escape_target {
                    let _ = std::os::unix::fs::symlink(target, workdir.join("escape-link"));
                }

                let enc_dir = percent_encode_header_value(&workdir.to_string_lossy());

                // 1) Unauthenticated requests return 401
                let unauth_files = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!("/api/terminal/files?dir={enc_dir}"))
                            .header("host", "127.0.0.1:19701")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(unauth_files.status(), StatusCode::UNAUTHORIZED);

                let unauth_content = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!(
                                "/api/terminal/file-content?path=shot.png&cwd={enc_dir}"
                            ))
                            .header("host", "127.0.0.1:19701")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(unauth_content.status(), StatusCode::UNAUTHORIZED);

                let unauth_paste = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/clipboard-image")
                            .header("host", "127.0.0.1:19701")
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({ "data_base64": B64.encode(&png_bytes) }).to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(unauth_paste.status(), StatusCode::UNAUTHORIZED);

                // 2) Authenticated GET /api/terminal/files lists directory cleanly
                let list_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!("/api/terminal/files?dir={enc_dir}"))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(list_resp.status(), StatusCode::OK);
                let list_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(list_resp.into_body(), 65_536)
                        .await
                        .unwrap(),
                )
                .unwrap();
                let entries = list_val["entries"].as_array().unwrap();
                // Directories sorted first
                assert_eq!(entries[0]["name"], "subdir");
                assert_eq!(entries[0]["kind"], "dir");
                // Hidden dotfiles excluded by default & forbidden symlink omitted
                let names: Vec<&str> = entries
                    .iter()
                    .filter_map(|e| e["name"].as_str())
                    .collect();
                assert!(!names.contains(&".hidden.txt"));
                assert!(!names.contains(&"escape-link"));
                assert!(names.contains(&"shot.png"));
                assert!(names.contains(&"notes.md"));
                assert!(names.contains(&"blob.bin"));

                let shot_entry = entries.iter().find(|e| e["name"] == "shot.png").unwrap();
                assert_eq!(shot_entry["kind"], "image");
                assert_eq!(shot_entry["ext"], "png");

                // 3) Forbidden sensitive path guard (unit + HTTP)
                let data_dir = app.data_dir_path();
                assert!(is_forbidden_preview_path(&data_dir, &data_dir));
                assert!(is_forbidden_preview_path(
                    &data_dir.join("control.token"),
                    &data_dir
                ));
                assert!(is_forbidden_preview_path(
                    &data_dir.join("connections.json"),
                    &data_dir
                ));
                // Carve-out: pasted screenshots in clipboard-images/ MUST remain previewable!
                assert!(!is_forbidden_preview_path(
                    &data_dir.join("clipboard-images"),
                    &data_dir
                ));
                assert!(!is_forbidden_preview_path(
                    &data_dir.join("clipboard-images/paste-20261213-120000-abcdef.png"),
                    &data_dir
                ));
                // `.env` and `.env.*` blocked except explicit example templates.
                assert!(is_forbidden_preview_path(&workdir.join(".env"), &data_dir));
                assert!(is_forbidden_preview_path(
                    &workdir.join(".env.local"),
                    &data_dir
                ));
                assert!(is_forbidden_preview_path(
                    &workdir.join(".env.production"),
                    &data_dir
                ));
                assert!(!is_forbidden_preview_path(
                    &workdir.join(".env.example"),
                    &data_dir
                ));
                assert!(!is_forbidden_preview_path(
                    &workdir.join(".env.sample"),
                    &data_dir
                ));
                assert!(!is_forbidden_preview_path(
                    &workdir.join(".env.template"),
                    &data_dir
                ));
                if let Some(home) = preview_home_dir() {
                    assert!(is_forbidden_preview_path(&home.join(".ssh"), &data_dir));
                    assert!(is_forbidden_preview_path(
                        &home.join(".ssh/id_ed25519"),
                        &data_dir
                    ));
                    assert!(is_forbidden_preview_path(
                        &home.join(".gnupg/secring.gpg"),
                        &data_dir
                    ));
                    assert!(is_forbidden_preview_path(
                        &home.join(".aws/credentials"),
                        &data_dir
                    ));
                    assert!(is_forbidden_preview_path(
                        &home.join("Library/Keychains/login.keychain-db"),
                        &data_dir
                    ));
                    assert!(is_forbidden_preview_path(&home.join(".kube/config"), &data_dir));
                    assert!(is_forbidden_preview_path(
                        &home.join(".codex/auth.json"),
                        &data_dir
                    ));
                    assert!(is_forbidden_preview_path(
                        &home.join(".claude/.credentials.json"),
                        &data_dir
                    ));
                    assert!(is_forbidden_preview_path(&home.join(".claude.json"), &data_dir));
                    assert!(is_forbidden_preview_path(&home.join(".netrc"), &data_dir));
                    assert!(is_forbidden_preview_path(
                        &home.join(".git-credentials"),
                        &data_dir
                    ));
                    assert!(is_forbidden_preview_path(
                        &home.join(".docker/config.json"),
                        &data_dir
                    ));
                    assert!(is_forbidden_preview_path(&home.join(".config/gh/hosts.yml"), &data_dir));
                    assert!(is_forbidden_preview_path(&home.join(".npmrc"), &data_dir));
                    assert!(is_forbidden_preview_path(
                        &home.join(".cargo/credentials.toml"),
                        &data_dir
                    ));
                    assert!(is_forbidden_preview_path(
                        &home.join("Library/Application Support/Google/Chrome/Default/Cookies"),
                        &data_dir
                    ));
                    assert!(is_forbidden_preview_path(
                        &home.join("Library/Application Support/ai.opendot.modelcat.experiment/control.token"),
                        &data_dir
                    ));
                }
                assert!(is_forbidden_preview_path(
                    std::path::Path::new("/etc/sudoers"),
                    &data_dir
                ));
                assert!(is_forbidden_preview_path(
                    std::path::Path::new("/private/etc/sudoers"),
                    &data_dir
                ));

                // Verify O_NOFOLLOW helper rejects symlinks directly to prevent TOCTOU swaps.
                #[cfg(unix)]
                {
                    let sym_path = workdir.join("nofollow-check-link.md");
                    let _ = std::fs::remove_file(&sym_path);
                    std::os::unix::fs::symlink(workdir.join("notes.md"), &sym_path).unwrap();
                    let err = open_regular_preview_file_nofollow(&sym_path)
                        .expect_err("O_NOFOLLOW must reject symlink");
                    assert_eq!(err.0, StatusCode::FORBIDDEN);
                    let _ = std::fs::remove_file(&sym_path);
                }

                // Verify missing Host and non-loopback ConnectInfo are rejected with 403.
                let missing_host_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri("/api/terminal/sessions")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(missing_host_resp.status(), StatusCode::FORBIDDEN);

                let non_loopback_peer: std::net::SocketAddr =
                    "192.168.1.50:54321".parse().unwrap();
                for (method, uri, body_bytes) in [
                    ("GET", "/api/terminal/sessions", Vec::new()),
                    (
                        "POST",
                        "/api/terminal/sessions/nonexistent/input",
                        br#"{"data":"hi"}"#.to_vec(),
                    ),
                    ("POST", "/api/terminal/sessions/nonexistent/ack", Vec::new()),
                    ("GET", "/api/terminal/sessions/nonexistent/ws", Vec::new()),
                    (
                        "GET",
                        "/api/terminal/file-content?path=notes.md",
                        Vec::new(),
                    ),
                    (
                        "POST",
                        "/api/terminal/files-stat",
                        br#"{"paths":["notes.md"]}"#.to_vec(),
                    ),
                ] {
                    let mut req = Request::builder()
                        .method(method)
                        .uri(uri)
                        .header("host", "127.0.0.1:19701")
                        .header("authorization", format!("Bearer {}", app.token))
                        .header("content-type", "application/json")
                        .body(Body::from(body_bytes))
                        .unwrap();
                    req.extensions_mut()
                        .insert(axum::extract::ConnectInfo(non_loopback_peer));
                    let resp = r.clone().oneshot(req).await.unwrap();
                    assert_eq!(
                        resp.status(),
                        StatusCode::FORBIDDEN,
                        "non-loopback ConnectInfo must be rejected on {method} {uri}"
                    );
                }

                #[cfg(unix)]
                if escape_target.is_some() {
                    let esc_path = percent_encode_header_value(
                        &workdir.join("escape-link").to_string_lossy(),
                    );
                    let esc_files = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!("/api/terminal/files?dir={esc_path}"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(esc_files.status(), StatusCode::FORBIDDEN);

                    let esc_content = r
                        .clone()
                        .oneshot(
                            Request::builder()
                                .uri(format!("/api/terminal/file-content?path={esc_path}"))
                                .header("host", "127.0.0.1:19701")
                                .header("authorization", format!("Bearer {}", app.token))
                                .body(Body::empty())
                                .unwrap(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(esc_content.status(), StatusCode::FORBIDDEN);
                }

                // 4) GET /api/terminal/file-content for PNG image
                let png_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!(
                                "/api/terminal/file-content?path=shot.png&cwd={enc_dir}"
                            ))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(png_resp.status(), StatusCode::OK);
                assert_eq!(
                    png_resp.headers().get("content-type").unwrap(),
                    "image/png"
                );
                assert_eq!(
                    png_resp.headers().get("x-content-type-options").unwrap(),
                    "nosniff"
                );
                assert_eq!(
                    png_resp.headers().get("cache-control").unwrap(),
                    "no-store"
                );
                assert!(png_resp.headers().get("x-modelcat-file-path").is_some());
                assert_eq!(
                    png_resp.headers().get("x-modelcat-file-size").unwrap(),
                    &png_bytes.len().to_string()
                );
                let got_png = axum::body::to_bytes(png_resp.into_body(), 16_384)
                    .await
                    .unwrap();
                assert_eq!(got_png.as_ref(), png_bytes.as_slice());

                // 5) GET /api/terminal/file-content for SVG adds strict sandbox CSP
                let svg_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!(
                                "/api/terminal/file-content?path=vector.svg&cwd={enc_dir}"
                            ))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(svg_resp.status(), StatusCode::OK);
                assert_eq!(
                    svg_resp.headers().get("content-type").unwrap(),
                    "image/svg+xml"
                );
                assert_eq!(
                    svg_resp.headers().get("content-security-policy").unwrap(),
                    "default-src 'none'; style-src 'unsafe-inline'; sandbox"
                );

                // 6) GET /api/terminal/file-content for Markdown, truncated >512KiB UTF-8 log, and binary
                let md_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!(
                                "/api/terminal/file-content?path=notes.md&cwd={enc_dir}"
                            ))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(md_resp.status(), StatusCode::OK);
                let md_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(md_resp.into_body(), 16_384)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(md_val["kind"], "markdown");
                assert_eq!(md_val["truncated"], false);
                assert!(md_val["content"].as_str().unwrap().contains("ModelCat"));

                let big_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!(
                                "/api/terminal/file-content?path=big.log&cwd={enc_dir}"
                            ))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(big_resp.status(), StatusCode::OK);
                let big_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(big_resp.into_body(), 1024 * 1024)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(big_val["kind"], "text");
                assert_eq!(big_val["truncated"], true);
                let content_str = big_val["content"].as_str().unwrap();
                assert!(content_str.len() <= TERMINAL_TEXT_MAX_BYTES);
                assert!(content_str.chars().all(|c| c == '中'));

                let bin_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!(
                                "/api/terminal/file-content?path=blob.bin&cwd={enc_dir}"
                            ))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(bin_resp.status(), StatusCode::OK);
                let bin_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(bin_resp.into_body(), 16_384)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(bin_val["kind"], "binary");
                assert!(bin_val["content"].is_null());

                // 7) POST /api/terminal/clipboard-image rejects spoofed payload & invalid base64
                let fake_png = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/clipboard-image")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "data_base64": B64.encode(b"<html>not a png</html>"),
                                    "mime": "image/png"
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(fake_png.status(), StatusCode::BAD_REQUEST);

                let bad_b64 = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/clipboard-image")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({ "data_base64": "%%%not-base64%%%" }).to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(bad_b64.status(), StatusCode::BAD_REQUEST);

                // 8) POST /api/terminal/clipboard-image accepts valid PNG and saves atomically
                let ok_paste = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/clipboard-image")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "data_base64": B64.encode(&png_bytes),
                                    "mime": "image/png",
                                    "filename": "screenshot.png"
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(ok_paste.status(), StatusCode::CREATED);
                let paste_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(ok_paste.into_body(), 16_384)
                        .await
                        .unwrap(),
                )
                .unwrap();
                let saved_path = paste_val["path"].as_str().unwrap();
                let saved_name = paste_val["name"].as_str().unwrap();
                assert!(saved_name.starts_with("paste-"));
                assert!(saved_name.ends_with(".png"));
                assert_eq!(paste_val["mime"], "image/png");
                assert_eq!(paste_val["size"], png_bytes.len());
                assert!(saved_path.contains("clipboard-images"));
                assert_eq!(std::fs::read(saved_path).unwrap(), png_bytes);

                // 9) Verify route-level 24 MiB body limit override accepts > 8 MiB valid PNG
                let mut large_png = png_bytes.clone();
                large_png.resize(9 * 1024 * 1024, 0x00);
                let big_paste = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/clipboard-image")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({ "data_base64": B64.encode(&large_png) }).to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(big_paste.status(), StatusCode::CREATED);

                // 10) Oversized > 15 MiB decoded payload returns 413 Payload Too Large
                let mut oversized_png = png_bytes.clone();
                oversized_png.resize(15 * 1024 * 1024 + 64, 0x00);
                let too_big_paste = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/clipboard-image")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({ "data_base64": B64.encode(&oversized_png) }).to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(too_big_paste.status(), StatusCode::PAYLOAD_TOO_LARGE);

                // 11) Raw binary POST /api/terminal/clipboard-image enforces auth, magic bytes, and size limit
                let unauth_raw_paste = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/clipboard-image")
                            .header("host", "127.0.0.1:19701")
                            .header("content-type", "image/png")
                            .body(Body::from(png_bytes.clone()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(unauth_raw_paste.status(), StatusCode::UNAUTHORIZED);

                let spoofed_raw_paste = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/clipboard-image")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "image/png")
                            .body(Body::from(b"<html>spoofed binary</html>".to_vec()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(spoofed_raw_paste.status(), StatusCode::BAD_REQUEST);

                let empty_raw_paste = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/clipboard-image")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "image/png")
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(empty_raw_paste.status(), StatusCode::BAD_REQUEST);

                let ok_raw_paste = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/clipboard-image")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "image/png")
                            .body(Body::from(png_bytes.clone()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(ok_raw_paste.status(), StatusCode::CREATED);
                let raw_paste_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(ok_raw_paste.into_body(), 16_384)
                        .await
                        .unwrap(),
                )
                .unwrap();
                let raw_saved_path = raw_paste_val["path"].as_str().unwrap();
                let raw_saved_name = raw_paste_val["name"].as_str().unwrap();
                assert!(raw_saved_name.starts_with("paste-"));
                assert!(raw_saved_name.ends_with(".png"));
                assert_eq!(raw_paste_val["mime"], "image/png");
                assert_eq!(raw_paste_val["size"], png_bytes.len());
                assert!(raw_saved_path.contains("clipboard-images"));
                assert_eq!(std::fs::read(raw_saved_path).unwrap(), png_bytes);

                let ok_octet_paste = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/clipboard-image")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/octet-stream")
                            .body(Body::from(png_bytes.clone()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(ok_octet_paste.status(), StatusCode::CREATED);

                let raw_too_big_paste = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/clipboard-image")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "image/png")
                            .body(Body::from(oversized_png))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(raw_too_big_paste.status(), StatusCode::PAYLOAD_TOO_LARGE);

                // 12) Verify pasted clipboard-image IS previewable via /api/terminal/file-content,
                //     while ModelCat's own data_dir secrets and project .env files return 403.
                let pasted_enc = percent_encode_header_value(raw_saved_path);
                let pasted_preview = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!("/api/terminal/file-content?path={pasted_enc}"))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(pasted_preview.status(), StatusCode::OK);

                let token_path = app.data_dir_path().join("control.token");
                std::fs::write(&token_path, "secret-control-token").unwrap();
                let token_enc =
                    percent_encode_header_value(&token_path.to_string_lossy());
                let token_preview = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!("/api/terminal/file-content?path={token_enc}"))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(token_preview.status(), StatusCode::FORBIDDEN);

                std::fs::write(workdir.join(".env"), "API_SECRET=topsecret\n").unwrap();
                std::fs::write(workdir.join(".env.example"), "API_SECRET=changeme\n").unwrap();
                let env_preview = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!(
                                "/api/terminal/file-content?path=.env&cwd={enc_dir}"
                            ))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(env_preview.status(), StatusCode::FORBIDDEN);

                let env_example_preview = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .uri(format!(
                                "/api/terminal/file-content?path=.env.example&cwd={enc_dir}"
                            ))
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(env_example_preview.status(), StatusCode::OK);

                // 13) POST /api/terminal/files-stat verifies real regular files, allows
                //     clipboard-images/paste-*.png, and omits missing files, directories,
                //     .env, and ModelCat control.token.
                let stat_unauth = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/files-stat")
                            .header("host", "127.0.0.1:19701")
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "paths": ["notes.md"],
                                    "cwd": workdir.to_string_lossy()
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(stat_unauth.status(), StatusCode::UNAUTHORIZED);

                let stat_subdir = workdir.join("some-dir");
                std::fs::create_dir_all(&stat_subdir).unwrap();
                let stat_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/files-stat")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "cwd": workdir.to_string_lossy(),
                                    "paths": [
                                        "notes.md",
                                        "shot.png",
                                        "output.txt",
                                        "SKILL.md",
                                        "some-dir",
                                        ".env",
                                        ".env.example",
                                        token_path.to_string_lossy(),
                                        raw_saved_path,
                                        ""
                                    ]
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(stat_resp.status(), StatusCode::OK);
                let stat_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(stat_resp.into_body(), 16_384)
                        .await
                        .unwrap(),
                )
                .unwrap();
                let existing = stat_val["existing"].as_array().unwrap();
                let inputs: Vec<&str> = existing
                    .iter()
                    .map(|item| item["input"].as_str().unwrap())
                    .collect();
                assert_eq!(
                    inputs,
                    vec!["notes.md", "shot.png", ".env.example", raw_saved_path],
                    "expected only existing non-forbidden regular files, got: {stat_val}"
                );
                assert_eq!(existing[0]["name"], "notes.md");
                assert_eq!(existing[0]["is_image"], false);
                assert!(existing[0]["size"].as_u64().unwrap() > 0);
                assert_eq!(existing[1]["name"], "shot.png");
                assert_eq!(existing[1]["is_image"], true);
                assert_eq!(existing[3]["is_image"], true);
                assert!(existing[3]["name"]
                    .as_str()
                    .unwrap()
                    .starts_with("paste-"));

                // Verify 32-entry cap on paths array.
                let mut capped_paths = Vec::new();
                for idx in 0..40 {
                    let fname = format!("cap-{idx}.txt");
                    std::fs::write(workdir.join(&fname), "ok").unwrap();
                    capped_paths.push(fname);
                }
                let cap_resp = r
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/terminal/files-stat")
                            .header("host", "127.0.0.1:19701")
                            .header("authorization", format!("Bearer {}", app.token))
                            .header("content-type", "application/json")
                            .body(Body::from(
                                json!({
                                    "cwd": workdir.to_string_lossy(),
                                    "paths": capped_paths
                                })
                                .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(cap_resp.status(), StatusCode::OK);
                let cap_val: Value = serde_json::from_slice(
                    &axum::body::to_bytes(cap_resp.into_body(), 32_768)
                        .await
                        .unwrap(),
                )
                .unwrap();
                assert_eq!(cap_val["existing"].as_array().unwrap().len(), 32);

                let _ = std::fs::remove_dir_all(&workdir);
            });
    });
}
