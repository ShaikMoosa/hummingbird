use std::path::{Path, PathBuf};
use std::process::Command;

fn router_binary() -> PathBuf {
    let executable = std::env::current_exe().expect("test executable path");
    let name = if cfg!(windows) {
        "humming-router.exe"
    } else {
        "humming-router"
    };
    let mut directory = executable.parent();
    while let Some(current) = directory {
        let candidate = current.join(name);
        if candidate.exists() {
            return candidate;
        }
        directory = current.parent();
    }
    panic!("could not locate {name}");
}

fn run(args: &[&str]) -> String {
    let output = Command::new(router_binary())
        .args(args)
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.."))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap()
}

fn temp_dir(name: &str) -> PathBuf {
    let path =
        std::env::temp_dir().join(format!("humming-native-cli-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&path);
    path
}

#[test]
fn route_native_writes_ses_and_metrics() {
    let out = temp_dir("route");
    let output = run(&[
        "route-native",
        "--dsn",
        "fixtures/router/obstacles.dsn",
        "--out",
        out.to_str().unwrap(),
    ]);
    assert!(output.is_empty());
    assert!(out.join("routed.ses").exists());
    let metrics: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(out.join("routing-result.json")).unwrap())
            .unwrap();
    assert_eq!(metrics["unrouted"].as_array().unwrap().len(), 0);
    assert_eq!(metrics["violations"].as_array().unwrap().len(), 0);
    assert!(metrics["reproducibility"]["outputHash"].is_string());
    let _ = std::fs::remove_dir_all(out);
}

#[test]
fn route_native_is_deterministic() {
    let first = temp_dir("first");
    let second = temp_dir("second");
    run(&[
        "route-native",
        "--dsn",
        "fixtures/router/ratsnest.dsn",
        "--out",
        first.to_str().unwrap(),
    ]);
    run(&[
        "route-native",
        "--dsn",
        "fixtures/router/ratsnest.dsn",
        "--out",
        second.to_str().unwrap(),
    ]);
    assert_eq!(
        std::fs::read(first.join("routed.ses")).unwrap(),
        std::fs::read(second.join("routed.ses")).unwrap(),
    );
    let mut first_metrics: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(first.join("routing-result.json")).unwrap())
            .unwrap();
    let mut second_metrics: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(second.join("routing-result.json")).unwrap())
            .unwrap();
    for metrics in [&mut first_metrics, &mut second_metrics] {
        for field in ["wallMs", "cpuMs", "peakMemoryBytes", "allocations"] {
            metrics["metrics"][field] = serde_json::Value::Null;
        }
    }
    assert_eq!(first_metrics, second_metrics);
    let _ = std::fs::remove_dir_all(first);
    let _ = std::fs::remove_dir_all(second);
}

#[test]
fn route_native_exits_non_zero_and_keeps_the_previous_output_when_routing_is_incomplete() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let out = temp_dir("incomplete");
    run(&[
        "route-native",
        "--dsn",
        "fixtures/router/ratsnest.dsn",
        "--out",
        out.to_str().unwrap(),
    ]);
    let before = std::fs::read(out.join("routed.ses")).unwrap();

    // The same board squeezed into a 1 mm square outline, so no connection fits.
    let dsn = std::fs::read_to_string(root.join("fixtures/router/ratsnest.dsn")).unwrap();
    let squeezed = dsn.replace(
        "(boundary (path pcb 0 20000 -20000 0 -20000 0 0 20000 0 20000 -20000))",
        "(boundary (path pcb 0 1000 -1000 0 -1000 0 0 1000 0 1000 -1000))",
    );
    assert_ne!(squeezed, dsn, "the fixture's boundary line moved");
    let unroutable = temp_dir("unroutable").with_extension("dsn");
    std::fs::write(&unroutable, squeezed).unwrap();

    let output = Command::new(router_binary())
        .args([
            "route-native",
            "--dsn",
            unroutable.to_str().unwrap(),
            "--out",
            out.to_str().unwrap(),
        ])
        .current_dir(&root)
        .output()
        .unwrap();
    assert!(
        !output.status.success(),
        "an incomplete route must fail the command"
    );
    assert!(
        String::from_utf8_lossy(&output.stderr).contains("nothing was published"),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(std::fs::read(out.join("routed.ses")).unwrap(), before);
    let _ = std::fs::remove_dir_all(out);
    let _ = std::fs::remove_file(unroutable);
}
