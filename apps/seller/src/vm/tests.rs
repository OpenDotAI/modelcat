use super::{driver::Driver, *};
use anyhow::{ensure, Result};
use std::path::{Path, PathBuf};

#[test]
fn refuses_home_app_bundle_and_parent_traversal() {
    let home = std::env::var_os("HOME").unwrap();
    assert!(check_root(&PathBuf::from(home).join("modelcat-new-data")).is_err());
    assert!(check_root(Path::new("/Applications/Test.app/Contents/new-data")).is_err());
    assert!(check_root(Path::new("/Applications/not-created/../../Users/data")).is_err());
    assert!(check_root(Path::new("relative-data")).is_err());
    assert!(check_root(Path::new("/Applications/ModelCatVMData")).is_ok());
}

#[test]
fn codex_profile_does_not_block_first_workspace_start() -> Result<()> {
    let scratch = std::env::temp_dir().join(format!("modelcat-codex-{}", uuid::Uuid::new_v4()));
    let root = scratch.join(DATA_DIRECTORY);
    let result = (|| -> Result<()> {
        let profile = crate::codex_login::profile(&root, false)?;
        ensure!(!root.exists(), "reading login status created a workspace");

        std::fs::create_dir_all(&profile)?;
        let prior_data = profile.join("existing");
        std::fs::write(&prior_data, b"legacy profile")?;
        let other = root.join("unrelated");
        std::fs::write(&other, b"unrelated data")?;
        ensure!(prepare_root(&root).is_err(), "adopted unrelated directory");
        std::fs::remove_file(other)?;

        prepare_root(&root)?;
        ensure!(
            root.join(WORKSPACE_MARKER).is_file(),
            "missing workspace marker"
        );
        ensure!(
            std::fs::read(prior_data)? == b"legacy profile",
            "lost existing profile"
        );
        Ok(())
    })();
    let cleanup = std::fs::remove_dir_all(scratch);
    result?;
    Ok(cleanup?)
}

#[test]
fn failed_start_preserves_the_saved_workspace_directory() -> Result<()> {
    let scratch = std::env::temp_dir().join(format!("modelcat-start-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&scratch)?;
    let result = (|| -> Result<()> {
        let candidate = scratch.join("candidate");
        std::fs::create_dir(&candidate)?;
        let saved = scratch.join(WORKSPACE_DIRECTORY);
        let original = serde_json::to_vec(&scratch.join("current"))?;
        std::fs::write(&saved, &original)?;
        let driver = Driver {
            root: candidate,
            runtime: scratch.join("missing-runtime"),
        };

        ensure!(
            driver.open_workspace(&scratch, false, |_| {}).is_err(),
            "expected Lima startup to fail"
        );
        ensure!(
            std::fs::read(saved)? == original,
            "failed startup changed the saved workspace"
        );
        Ok(())
    })();
    let cleanup = std::fs::remove_dir_all(scratch);
    result?;
    Ok(cleanup?)
}

#[test]
#[ignore = "requires native macOS virtualization and an explicitly selected disposable directory"]
fn native_vm_backend_smoke() {
    let root = PathBuf::from(
        std::env::var_os("MODELCAT_VM_TEST_ROOT").expect("dedicated test directory required"),
    );
    for sub in ["host-home", "cache", "tmp"] {
        std::fs::create_dir_all(root.join(sub)).unwrap();
    }
    let driver = Driver {
        root: root.clone(),
        runtime: runtime().unwrap(),
    };
    // The test directory is task-owned. Recreate its VM configuration on the next start.
    let outcome = (|| -> Result<()> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let url = driver.start(runtime.block_on(driver.inspect_running())?, |_| {})?;
        ensure!(
            url.as_str()
                .starts_with(&format!("http://127.0.0.1:{}/#token=", workspace_host_port())),
            "invalid local endpoint"
        );
        let result = driver.call(&[
            "shell",
            "modelcat",
            "--",
            "sh",
            "-c",
            r#"set -eu
test "$(uname -s)" = Linux
test -f ~/.modelcat/control.token
if grep -Eq ' - (virtiofs|9p) ' /proc/self/mountinfo; then exit 1; fi
test "$(sudo -n docker inspect --format '{{.State.Running}}' modelcat-node)" = true"#,
        ])?;
        ensure!(
            result.status.success(),
            "unexpected guest mounts, missing guest profile, or stopped container"
        );
        let started_at = driver.node_started_at()?;
        ensure!(
            driver.start(true, |_| {})? == url && driver.node_started_at()? == started_at,
            "connecting to a running workspace restarted the node"
        );
        let verify_tools = std::env::var_os("MODELCAT_VM_VERIFY_TOOLS").is_some();
        if verify_tools {
            for tool in channel_node::tool_config::TOOLS {
                driver.tool("authorize", tool, &[])?;
                driver.launch_tool(tool, "start")?;
                let info = driver.tool("status", tool, &[])?;
                let status: serde_json::Value = serde_json::from_str(&info)?;
                ensure!(status["state"] == "running", "{tool} did not start");
                ensure!(
                    !driver.tool("logs", tool, &[])?.is_empty(),
                    "{tool} logs are empty"
                );
                driver.tool("stop", tool, &[])?;
                driver.tool(
                    "autostart",
                    tool,
                    &[if *tool == "claude" { "enable" } else { "disable" }],
                )?;
            }
            driver.start(true, |_| {})?;
            let status: serde_json::Value =
                serde_json::from_str(&driver.tool("status", "claude", &[])?)?;
            ensure!(
                status["state"] == "exited",
                "reopening the window restarted a manually stopped tool"
            );
        }
        runtime.block_on(driver.shutdown())?;
        ensure!(
            driver.start(false, |_| {})? == url,
            "workspace lost its management identity after restart"
        );
        if verify_tools {
            for (tool, expected) in [("claude", "running"), ("codex", "exited")] {
                let status: serde_json::Value =
                    serde_json::from_str(&driver.tool("status", tool, &[])?)?;
                ensure!(
                    status["state"] == expected,
                    "unexpected {tool} state after workspace restart"
                );
            }
            driver.tool("autostart", "claude", &["disable"])?;
            driver.tool("stop", "claude", &[])?;
        }
        Ok(())
    })();
    let stopped = driver.call(&["stop", "modelcat"]);
    outcome.unwrap();
    stopped.unwrap();
}
