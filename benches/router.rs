use humming_router_engine::pipeline::route;
use humming_router_engine::progress::{RoutingCallbacks, RoutingProgress, RoutingStage};
use humming_router_io::read_dsn;
use humming_router_types::{RouterConfig, RoutingBoard, Severity};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::error::Error;
use std::fs;
use std::hint::black_box;
use std::path::{Path, PathBuf};
use std::time::Instant;

struct Noop;

impl RoutingCallbacks for Noop {
    fn on_stage(&mut self, _stage: RoutingStage) {}
    fn on_progress(&mut self, _progress: RoutingProgress) {}
    fn should_cancel(&self) -> bool {
        false
    }
}

#[derive(Debug, Deserialize)]
struct Manifest {
    cases: Vec<Case>,
}

#[derive(Debug, Deserialize)]
struct Case {
    name: String,
    dsn: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BenchCase {
    name: String,
    iterations: usize,
    min_us: u128,
    median_us: u128,
    max_us: u128,
    connections: u64,
    routed: u64,
    unrouted: u64,
    drc_errors: u64,
    trace_length_nm: i64,
    vias: u64,
    bends: u64,
    quality_hash: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    schema_version: u32,
    cases: Vec<BenchCase>,
}

fn resolve(base: &Path, value: &str) -> PathBuf {
    let path = Path::new(value);
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        base.join(path)
    }
}

fn quality_hash(
    board: &RoutingBoard,
    routes: &[humming_router_types::RouteItem],
    unrouted: &[humming_router_types::ConnectionId],
    violations: &[humming_router_types::Violation],
) -> Result<String, Box<dyn Error>> {
    let bytes = serde_json::to_vec(&(board, routes, unrouted, violations))?;
    let mut hash = 0xcbf29ce484222325_u64;
    for byte in bytes {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    Ok(format!("{hash:016x}"))
}

fn run_case(
    root: &Path,
    manifest_path: &Path,
    case: &Case,
    iterations: usize,
) -> Result<BenchCase, Box<dyn Error>> {
    let board = read_dsn(&fs::read_to_string(resolve(
        manifest_path.parent().unwrap_or(root),
        &case.dsn,
    ))?)?;
    let config = RouterConfig::default();
    let warmup = route(black_box(&board), black_box(&config), black_box(&mut Noop))?;
    let expected_hash = quality_hash(&board, &warmup.routes, &warmup.unrouted, &warmup.violations)?;
    let mut timings = Vec::with_capacity(iterations);
    for _ in 0..iterations {
        let started = Instant::now();
        let result = route(black_box(&board), black_box(&config), black_box(&mut Noop))?;
        timings.push(started.elapsed().as_micros());
        let hash = quality_hash(&board, &result.routes, &result.unrouted, &result.violations)?;
        if hash != expected_hash {
            return Err(format!("{} produced nondeterministic benchmark output", case.name).into());
        }
        black_box(result);
    }
    timings.sort_unstable();
    let drc_errors = warmup
        .violations
        .iter()
        .filter(|violation| violation.severity == Severity::Error)
        .count() as u64;
    Ok(BenchCase {
        name: case.name.clone(),
        iterations,
        min_us: timings[0],
        median_us: timings[timings.len() / 2],
        max_us: timings[timings.len() - 1],
        connections: warmup.metrics.connections,
        routed: warmup.metrics.routed,
        unrouted: warmup.metrics.unrouted,
        drc_errors,
        trace_length_nm: warmup.metrics.trace_length.as_i64(),
        vias: warmup.metrics.vias,
        bends: warmup.metrics.bends,
        quality_hash: expected_hash,
    })
}

fn main() -> Result<(), Box<dyn Error>> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()?;
    let manifest_path = root.join("fixtures/router/benchmark/cases.json");
    let manifest: Manifest = serde_json::from_str(&fs::read_to_string(&manifest_path)?)?;
    let iterations = std::env::var("ROUTER_BENCH_ITERS")
        .ok()
        .and_then(|value| value.parse::<usize>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(5);
    let mut cases = Vec::new();
    let mut names = BTreeMap::new();
    for case in &manifest.cases {
        if names
            .insert(case.name.as_str(), case.dsn.as_str())
            .is_some()
        {
            return Err(format!("duplicate benchmark case {}", case.name).into());
        }
        let result = run_case(&root, &manifest_path, case, iterations)?;
        println!(
            "{}: median {} us ({} routed, {} violations)",
            result.name, result.median_us, result.routed, result.drc_errors
        );
        cases.push(result);
    }
    let report = Report {
        schema_version: 1,
        cases,
    };
    if let Ok(path) = std::env::var("ROUTER_BENCH_OUT") {
        let path = Path::new(&path);
        let path = if path.is_absolute() {
            path.to_path_buf()
        } else {
            root.join(path)
        };
        fs::write(path, serde_json::to_string_pretty(&report)?)?;
    }
    Ok(())
}
