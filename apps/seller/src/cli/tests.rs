use super::egress::verify_egress_canary_policy;
use super::update::require_cli_update_confirmation;

#[test]
fn egress_canary_policy_rejects_restricted_and_mismatched_regions() {
    assert!(verify_egress_canary_policy("1.2.3.4", "KR", Some("kr")).is_ok());
    assert!(verify_egress_canary_policy("1.2.3.4", "DE", Some("eu")).is_ok());
    assert!(verify_egress_canary_policy("1.2.3.4", "US", None).is_ok());
    assert!(verify_egress_canary_policy("1.2.3.4", "CN", None).is_err());
    assert!(verify_egress_canary_policy("1.2.3.4", "CN", Some("cn")).is_err());
    assert!(verify_egress_canary_policy("1.2.3.4", "HK", Some("hk")).is_err());
    assert!(verify_egress_canary_policy("1.2.3.4", "JP", Some("kr")).is_err());
}

#[test]
fn cli_update_confirmation_requires_yes_flag_on_non_tty() {
    let err = require_cli_update_confirmation(false, false).unwrap_err();
    assert!(err.to_string().contains("--yes"));
    assert!(!require_cli_update_confirmation(true, false).unwrap());
    assert!(require_cli_update_confirmation(false, true).unwrap());
    assert!(!require_cli_update_confirmation(true, true).unwrap());
}
