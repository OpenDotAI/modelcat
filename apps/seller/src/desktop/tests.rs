use super::platform_ui::validate_external_http_url;

#[test]
fn validate_external_http_url_allows_only_http_and_https() {
    assert_eq!(
        validate_external_http_url("  https://github.com/OpenDotAI/modelcat  ")
            .unwrap()
            .as_str(),
        "https://github.com/OpenDotAI/modelcat"
    );
    assert_eq!(
        validate_external_http_url("http://127.0.0.1:3000/test")
            .unwrap()
            .as_str(),
        "http://127.0.0.1:3000/test"
    );

    for rejected in [
        "",
        "   ",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "ssh://root@example.com",
        "ftp://example.com/file",
        "not a url",
    ] {
        assert!(
            validate_external_http_url(rejected).is_err(),
            "expected rejection for {rejected:?}"
        );
    }
}
