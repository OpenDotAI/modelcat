//! Wave 3-C: Offline Mock Integration Test Suite (`T1`–`T12`) for ModelCat V0.1 AGY Slice.
//!
//! All 12 tests run 100% offline against local `127.0.0.1:0` Axum mock upstream servers
//! and local `127.0.0.1:0` HTTP forward/CONNECT mock proxy servers (`*.fixture.invalid`),
//! Offline end-to-end tests for ModelCat local connections, egress proxy, and launcher.
//! Zero real Google/external endpoints are ever contacted; all tests pass under
//! `HTTPS_PROXY="http://127.0.0.1:1"`.

mod cat_relay_tests;
mod egress_and_refresh_tests;
mod failover_and_wire_tests;
mod helpers;
mod launcher_and_local_host_tests;
mod mock_cat_relay;
