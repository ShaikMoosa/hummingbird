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
    let binary = router_binary();
    let output = Command::new(&binary)
        .args(args)
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.."))
        .output()
        .unwrap_or_else(|error| panic!("failed to start {}: {error}", binary.display()));
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap()
}

fn temp_path(name: &str) -> PathBuf {
    std::env::temp_dir().join(format!("humming-router-cli-{}-{name}", std::process::id()))
}

#[test]
fn inspect_emits_stable_board_counts() {
    let output = run(&["inspect", "--dsn", "fixtures/router/two-layer.dsn"]);
    let value: serde_json::Value = serde_json::from_str(&output).unwrap();
    assert_eq!(value["board"]["layers"], 2);
    assert_eq!(value["board"]["pads"], 4);
    assert_eq!(value["board"]["nets"], 2);
    assert_eq!(value["board"]["existingRoutes"], 2);
    assert_eq!(value["dialect"], "specctra-dsn");
}

#[test]
fn benchmark_report_emits_complete_metrics_and_passing_gates() {
    let out = temp_path("bench.json");
    let output = run(&[
        "bench",
        "--cases",
        "fixtures/router/benchmark/cases.json",
        "--out",
        out.to_str().unwrap(),
    ]);
    assert!(
        output.is_empty(),
        "bench should write its report to the requested file"
    );
    let report: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&out).unwrap()).unwrap();
    let cases = report["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 12);
    assert!(cases.iter().all(|case| case["status"] == "passed"));
    assert!(cases.iter().all(|case| case["board"].is_object()));
    for field in [
        "connections",
        "routed",
        "unrouted",
        "routedPercentage",
        "drcErrors",
        "traceLengthNm",
        "vias",
        "bends",
        "score",
        "wallMs",
        "cpuMs",
        "peakMemoryBytes",
        "allocations",
    ] {
        assert!(cases.iter().all(|case| case[field].is_number()), "{field}");
    }
    assert!(cases.iter().all(|case| case["deterministic"] == true));
    assert_eq!(report["gates"]["all"], true);
    let _ = std::fs::remove_file(out);
}
