use crate::{BoardCounts, SilentCallbacks};
use humming_router_engine::pipeline::route;
use humming_router_io::read_dsn;
use humming_router_types::{RouterConfig, RoutingResult, Severity};
use serde::{Deserialize, Serialize};
use std::alloc::{GlobalAlloc, Layout, System};
use std::collections::{BTreeMap, BTreeSet};
use std::error::Error;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

static ALLOCATIONS: AtomicU64 = AtomicU64::new(0);
static CURRENT_BYTES: AtomicU64 = AtomicU64::new(0);
static PEAK_BYTES: AtomicU64 = AtomicU64::new(0);
static BASELINE_BYTES: AtomicU64 = AtomicU64::new(0);

struct CountingAllocator;

fn update_peak(current: u64) {
    let mut peak = PEAK_BYTES.load(Ordering::Relaxed);
    while current > peak {
        match PEAK_BYTES.compare_exchange_weak(peak, current, Ordering::SeqCst, Ordering::Relaxed) {
            Ok(_) => break,
            Err(observed) => peak = observed,
        }
    }
}

fn adjust_current(delta: i128) {
    while CURRENT_BYTES
        .try_update(Ordering::SeqCst, Ordering::SeqCst, |current| {
            Some((current as i128 + delta).clamp(0, u64::MAX as i128) as u64)
        })
        .is_err()
    {}
    update_peak(CURRENT_BYTES.load(Ordering::Relaxed));
}

unsafe impl GlobalAlloc for CountingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let pointer = unsafe { System.alloc(layout) };
        if !pointer.is_null() {
            ALLOCATIONS.fetch_add(1, Ordering::Relaxed);
            adjust_current(layout.size() as i128);
        }
        pointer
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        let pointer = unsafe { System.alloc_zeroed(layout) };
        if !pointer.is_null() {
            ALLOCATIONS.fetch_add(1, Ordering::Relaxed);
            adjust_current(layout.size() as i128);
        }
        pointer
    }

    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        unsafe { System.dealloc(pointer, layout) };
        adjust_current(-(layout.size() as i128));
    }

    unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let new_pointer = unsafe { System.realloc(pointer, layout, new_size) };
        if !new_pointer.is_null() {
            ALLOCATIONS.fetch_add(1, Ordering::Relaxed);
            adjust_current(new_size as i128 - layout.size() as i128);
        }
        new_pointer
    }
}

#[global_allocator]
static BENCH_ALLOCATOR: CountingAllocator = CountingAllocator;

fn reset_allocation_metrics() {
    ALLOCATIONS.store(0, Ordering::SeqCst);
    let current = CURRENT_BYTES.load(Ordering::SeqCst);
    BASELINE_BYTES.store(current, Ordering::SeqCst);
    PEAK_BYTES.store(current, Ordering::SeqCst);
}

fn allocation_metrics() -> (u64, u64) {
    (
        PEAK_BYTES
            .load(Ordering::SeqCst)
            .saturating_sub(BASELINE_BYTES.load(Ordering::SeqCst)),
        ALLOCATIONS.load(Ordering::SeqCst),
    )
}

#[cfg(windows)]
mod cpu_clock {
    use super::Duration;
    use std::ffi::c_void;

    #[repr(C)]
    #[derive(Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn GetProcessTimes(
            process: *mut c_void,
            created: *mut FileTime,
            exited: *mut FileTime,
            kernel: *mut FileTime,
            user: *mut FileTime,
        ) -> i32;
    }

    fn ticks(time: FileTime) -> u64 {
        (time.high as u64) << 32 | time.low as u64
    }

    pub fn process_cpu_time() -> Option<Duration> {
        let mut created = FileTime::default();
        let mut exited = FileTime::default();
        let mut kernel = FileTime::default();
        let mut user = FileTime::default();
        let success = unsafe {
            GetProcessTimes(
                GetCurrentProcess(),
                &mut created,
                &mut exited,
                &mut kernel,
                &mut user,
            )
        };
        if success == 0 {
            return None;
        }
        Some(Duration::from_nanos(
            ticks(kernel)
                .saturating_add(ticks(user))
                .saturating_mul(100),
        ))
    }
}

#[cfg(target_os = "linux")]
mod cpu_clock {
    use std::time::Duration;

    #[repr(C)]
    struct Timespec {
        seconds: i64,
        nanoseconds: i64,
    }

    extern "C" {
        fn clock_gettime(clock: i32, value: *mut Timespec) -> i32;
    }

    pub fn process_cpu_time() -> Option<Duration> {
        const CLOCK_PROCESS_CPUTIME_ID: i32 = 2;
        let mut value = Timespec {
            seconds: 0,
            nanoseconds: 0,
        };
        if unsafe { clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &mut value) } != 0 {
            return None;
        }
        Some(Duration::new(
            value.seconds.max(0) as u64,
            value.nanoseconds.max(0).min(999_999_999) as u32,
        ))
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod cpu_clock {
    use std::time::Duration;

    pub fn process_cpu_time() -> Option<Duration> {
        None
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BenchManifest {
    schema_version: u32,
    baseline: String,
    thresholds: Thresholds,
    sets: BenchmarkSets,
    cases: Vec<BenchCase>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Thresholds {
    max_trace_length_regression_percent: u32,
    max_vias_regression_percent: u32,
    max_bends_regression_percent: u32,
    max_score_regression_percent: u32,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct BenchmarkSets {
    product_acceptance: Vec<String>,
    tier_a: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct BenchSource {
    kind: String,
    license: String,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    attribution: Option<String>,
}

#[derive(Debug, Deserialize)]
struct BenchCase {
    name: String,
    dsn: String,
    sets: Vec<String>,
    source: BenchSource,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct QualityMetrics {
    unrouted: u64,
    drc_errors: u64,
    trace_length_nm: i64,
    vias: u64,
    bends: u64,
    score: i128,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BaselineFile {
    schema_version: u32,
    cases: BTreeMap<String, QualityMetrics>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CaseGates {
    completion: bool,
    drc: bool,
    tier_a: bool,
    deterministic: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BenchCaseResult {
    name: String,
    dsn: String,
    sets: Vec<String>,
    source: BenchSource,
    status: &'static str,
    error: String,
    board: Option<BoardCounts>,
    #[serde(flatten)]
    quality: QualityMetrics,
    connections: u64,
    routed: u64,
    routed_percentage: u64,
    passes: u32,
    ripups: u64,
    wall_ms: u64,
    cpu_ms: u64,
    peak_memory_bytes: u64,
    allocations: u64,
    output_hash: String,
    quality_hash: String,
    deterministic: bool,
    baseline: Option<QualityMetrics>,
    gates: CaseGates,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReportGates {
    complete_metrics: bool,
    product_acceptance: bool,
    tier_a: bool,
    deterministic: bool,
    all: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReportSummary {
    cases: usize,
    passed: usize,
    failed: usize,
    product_acceptance_cases: usize,
    tier_a_cases: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BenchReport {
    schema_version: u32,
    corpus_hash: String,
    engine_version: &'static str,
    baseline_updated: bool,
    summary: ReportSummary,
    gates: ReportGates,
    cases: Vec<BenchCaseResult>,
}

fn validate_manifest(manifest: &BenchManifest) -> Result<(), Box<dyn Error>> {
    if manifest.schema_version != 1 {
        return Err(format!("unsupported benchmark schema {}", manifest.schema_version).into());
    }
    if manifest.cases.is_empty()
        || manifest.sets.product_acceptance.is_empty()
        || manifest.sets.tier_a.is_empty()
    {
        return Err("benchmark corpus and acceptance sets must not be empty".into());
    }
    let names = manifest
        .cases
        .iter()
        .map(|case| case.name.as_str())
        .collect::<BTreeSet<_>>();
    if names.len() != manifest.cases.len() {
        return Err("benchmark case names must be unique".into());
    }
    for case in &manifest.cases {
        if case.sets.is_empty()
            || case
                .sets
                .iter()
                .any(|set| set != "productAcceptance" && set != "tierA")
        {
            return Err(format!(
                "benchmark case {} has invalid acceptance-set membership",
                case.name
            )
            .into());
        }
        if case.sets.iter().any(|set| set == "productAcceptance")
            && !manifest.sets.product_acceptance.contains(&case.name)
        {
            return Err(format!(
                "product acceptance membership for case {} is missing from configuration",
                case.name
            )
            .into());
        }
        if case.sets.iter().any(|set| set == "tierA") && !manifest.sets.tier_a.contains(&case.name)
        {
            return Err(format!(
                "Tier-A membership for case {} is missing from configuration",
                case.name
            )
            .into());
        }
    }
    for name in manifest
        .sets
        .product_acceptance
        .iter()
        .chain(manifest.sets.tier_a.iter())
    {
        if !names.contains(name.as_str()) {
            return Err(format!("benchmark set references unknown case {name}").into());
        }
    }
    for name in &manifest.sets.product_acceptance {
        let case = manifest
            .cases
            .iter()
            .find(|case| &case.name == name)
            .unwrap();
        if !case.sets.iter().any(|set| set == "productAcceptance") {
            return Err(
                format!("product acceptance membership is missing from case {name}").into(),
            );
        }
    }
    for name in &manifest.sets.tier_a {
        let case = manifest
            .cases
            .iter()
            .find(|case| &case.name == name)
            .unwrap();
        if !case.sets.iter().any(|set| set == "tierA") {
            return Err(format!("Tier-A membership is missing from case {name}").into());
        }
    }
    let thresholds = &manifest.thresholds;
    if thresholds.max_trace_length_regression_percent > 100
        || thresholds.max_vias_regression_percent > 100
        || thresholds.max_bends_regression_percent > 100
        || thresholds.max_score_regression_percent > 100
    {
        return Err("benchmark regression thresholds must be between 0 and 100 percent".into());
    }
    Ok(())
}

fn resolve_path(cases_path: &Path, value: &str) -> PathBuf {
    let path = Path::new(value);
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        cases_path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join(path)
    }
}

fn path_identity(path: &Path) -> Result<PathBuf, Box<dyn Error>> {
    if let Ok(canonical) = fs::canonicalize(path) {
        return Ok(canonical);
    }
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()?.join(path)
    };
    let mut normalized = PathBuf::new();
    for component in absolute.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            _ => normalized.push(component.as_os_str()),
        }
    }
    Ok(normalized)
}

fn paths_alias(a: &Path, b: &Path) -> Result<bool, Box<dyn Error>> {
    let a = path_identity(a)?;
    let b = path_identity(b)?;
    #[cfg(windows)]
    {
        Ok(a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase())
    }
    #[cfg(not(windows))]
    {
        Ok(a == b)
    }
}

fn validate_output_paths(
    cases_path: &Path,
    out_path: &Path,
    baseline_path: &Path,
    manifest: &BenchManifest,
) -> Result<(), Box<dyn Error>> {
    let inputs = std::iter::once(cases_path.to_path_buf())
        .chain(std::iter::once(baseline_path.to_path_buf()))
        .chain(
            manifest
                .cases
                .iter()
                .map(|case| resolve_path(cases_path, &case.dsn)),
        );
    for input in inputs {
        if paths_alias(&input, out_path)? {
            return Err(
                format!("benchmark output would overwrite input {}", input.display()).into(),
            );
        }
    }
    if paths_alias(baseline_path, cases_path)? {
        return Err("benchmark baseline cannot overwrite the case manifest".into());
    }
    for case in &manifest.cases {
        let dsn = resolve_path(cases_path, &case.dsn);
        if paths_alias(baseline_path, &dsn)? {
            return Err(format!(
                "benchmark baseline cannot overwrite DSN input {}",
                dsn.display()
            )
            .into());
        }
    }
    Ok(())
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), Box<dyn Error>> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("benchmark output path has no file name")?;
    let temporary = parent.join(format!(".{name}.{}.tmp", std::process::id()));
    fs::write(&temporary, bytes)?;
    if let Err(error) = fs::rename(&temporary, path) {
        let _ = fs::remove_file(&temporary);
        return Err(error.into());
    }
    Ok(())
}

fn hash_bytes(bytes: &[u8]) -> String {
    let mut hash = 0xcbf29ce484222325_u64;
    for byte in bytes {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

fn push_hash_frame(bytes: &mut Vec<u8>, frame: &[u8]) {
    bytes.extend_from_slice(&(frame.len() as u64).to_le_bytes());
    bytes.extend_from_slice(frame);
}

fn hash_json<T: Serialize>(value: &T) -> Result<String, Box<dyn Error>> {
    Ok(hash_bytes(&serde_json::to_vec(value)?))
}

fn duration_ms(duration: Duration) -> u64 {
    duration.as_millis().min(u64::MAX as u128) as u64
}

fn quality_metrics(result: &RoutingResult) -> Result<QualityMetrics, Box<dyn Error>> {
    let trace_length_nm = result.metrics.trace_length.as_i64();
    if trace_length_nm < 0 {
        return Err("router returned a negative trace length".into());
    }
    let unrouted = result.metrics.unrouted;
    let drc_errors = result
        .violations
        .iter()
        .filter(|violation| violation.severity == Severity::Error)
        .count() as u64;
    let vias = result.metrics.vias;
    let bends = result.metrics.bends;
    let score = (unrouted as i128)
        .checked_mul(1_000_000_000_000)
        .and_then(|score| {
            (drc_errors as i128)
                .checked_mul(100_000_000_000)
                .and_then(|drc| score.checked_add(drc))
        })
        .and_then(|score| score.checked_add(trace_length_nm as i128))
        .and_then(|score| {
            (vias as i128)
                .checked_mul(1_000_000)
                .and_then(|vias| score.checked_add(vias))
        })
        .and_then(|score| {
            (bends as i128)
                .checked_mul(100_000)
                .and_then(|bends| score.checked_add(bends))
        })
        .ok_or("benchmark score overflow")?;
    Ok(QualityMetrics {
        unrouted,
        drc_errors,
        trace_length_nm,
        vias,
        bends,
        score,
    })
}

fn output_hash(result: &RoutingResult) -> Result<String, Box<dyn Error>> {
    hash_json(&(&result.routes, &result.unrouted, &result.violations))
}

fn percentage_allowance(baseline: u128, percent: u32) -> u128 {
    let percent = percent as u128;
    (baseline / 100) * percent + (baseline % 100) * percent / 100
}

fn allowed_regression(baseline: u64, current: u64, percent: u32) -> bool {
    let baseline = baseline as u128;
    (current as u128) <= baseline.saturating_add(percentage_allowance(baseline, percent))
}

fn allowed_score_regression(baseline: i128, current: i128, percent: u32) -> bool {
    if baseline < 0 || current < 0 {
        return false;
    }
    let baseline = baseline as u128;
    (current as u128) <= baseline.saturating_add(percentage_allowance(baseline, percent))
}

fn within_tier_a(
    current: &QualityMetrics,
    baseline: &QualityMetrics,
    thresholds: &Thresholds,
) -> bool {
    current.unrouted <= baseline.unrouted
        && current.drc_errors <= baseline.drc_errors
        && allowed_regression(
            baseline.trace_length_nm.max(0) as u64,
            current.trace_length_nm.max(0) as u64,
            thresholds.max_trace_length_regression_percent,
        )
        && allowed_regression(
            baseline.vias,
            current.vias,
            thresholds.max_vias_regression_percent,
        )
        && allowed_regression(
            baseline.bends,
            current.bends,
            thresholds.max_bends_regression_percent,
        )
        && allowed_score_regression(
            baseline.score,
            current.score,
            thresholds.max_score_regression_percent,
        )
}

fn board_counts(board: &humming_router_types::RoutingBoard) -> BoardCounts {
    BoardCounts {
        layers: board.layers.len(),
        pads: board.pads.len(),
        nets: board.nets.len(),
        existing_routes: board.existing_routes.len(),
    }
}

fn failed_result(case: &BenchCase, board: Option<BoardCounts>, error: String) -> BenchCaseResult {
    let quality = QualityMetrics {
        unrouted: 0,
        drc_errors: 0,
        trace_length_nm: 0,
        vias: 0,
        bends: 0,
        score: 0,
    };
    let quality_hash = String::new();
    BenchCaseResult {
        name: case.name.clone(),
        dsn: case.dsn.clone(),
        sets: case.sets.clone(),
        source: case.source.clone(),
        status: "error",
        error,
        board,
        quality,
        connections: 0,
        routed: 0,
        routed_percentage: 0,
        passes: 0,
        ripups: 0,
        wall_ms: 0,
        cpu_ms: 0,
        peak_memory_bytes: 0,
        allocations: 0,
        output_hash: String::new(),
        quality_hash,
        deterministic: false,
        baseline: None,
        gates: CaseGates {
            completion: false,
            drc: false,
            tier_a: false,
            deterministic: false,
        },
    }
}

fn measured_failure(
    case: &BenchCase,
    board: Option<BoardCounts>,
    error: String,
    wall_ms: u64,
    cpu_ms: u64,
    peak_memory_bytes: u64,
    allocations: u64,
) -> BenchCaseResult {
    let mut result = failed_result(case, board, error);
    result.wall_ms = wall_ms;
    result.cpu_ms = cpu_ms;
    result.peak_memory_bytes = peak_memory_bytes;
    result.allocations = allocations;
    result
}

fn run_case(
    case: &BenchCase,
    text: &str,
    thresholds: &Thresholds,
    baseline: Option<&QualityMetrics>,
) -> BenchCaseResult {
    let board = match read_dsn(text) {
        Ok(board) => board,
        Err(error) => return failed_result(case, None, error.to_string()),
    };
    let counts = board_counts(&board);
    reset_allocation_metrics();
    let cpu_start = cpu_clock::process_cpu_time();
    let wall_start = Instant::now();
    let routed = route(&board, &RouterConfig::default(), &mut SilentCallbacks);
    let wall_ms = duration_ms(wall_start.elapsed());
    let cpu_ms = cpu_start
        .zip(cpu_clock::process_cpu_time())
        .map(|(start, end)| duration_ms(end.saturating_sub(start)))
        .unwrap_or(wall_ms);
    let (peak_memory_bytes, allocations) = allocation_metrics();
    let result = match routed {
        Ok(result) => result,
        Err(error) => {
            return measured_failure(
                case,
                Some(counts),
                error.to_string(),
                wall_ms,
                cpu_ms,
                peak_memory_bytes,
                allocations,
            );
        }
    };
    let quality = match quality_metrics(&result) {
        Ok(quality) => quality,
        Err(error) => {
            return measured_failure(
                case,
                Some(counts),
                error.to_string(),
                wall_ms,
                cpu_ms,
                peak_memory_bytes,
                allocations,
            );
        }
    };
    let result_hash = match output_hash(&result) {
        Ok(hash) => hash,
        Err(error) => {
            return measured_failure(
                case,
                Some(counts),
                error.to_string(),
                wall_ms,
                cpu_ms,
                peak_memory_bytes,
                allocations,
            );
        }
    };
    let quality_hash = hash_json(&quality).unwrap_or_default();
    let deterministic = route(&board, &RouterConfig::default(), &mut SilentCallbacks)
        .ok()
        .and_then(|repeated| {
            quality_metrics(&repeated)
                .ok()
                .zip(output_hash(&repeated).ok())
        })
        .is_some_and(|(repeated_quality, repeated_hash)| {
            repeated_quality == quality && repeated_hash == result_hash
        });
    let completion = quality.unrouted == 0;
    let drc = quality.drc_errors == 0;
    let tier_a = if case.sets.iter().any(|set| set == "tierA") {
        baseline.is_some_and(|baseline| within_tier_a(&quality, baseline, thresholds))
    } else {
        true
    };
    let gates = CaseGates {
        completion,
        drc,
        tier_a,
        deterministic,
    };
    let status = if completion && drc && tier_a && deterministic {
        "passed"
    } else {
        "failed"
    };
    BenchCaseResult {
        name: case.name.clone(),
        dsn: case.dsn.clone(),
        sets: case.sets.clone(),
        source: case.source.clone(),
        status,
        error: String::new(),
        board: Some(counts),
        quality,
        connections: result.metrics.connections,
        routed: result.metrics.routed,
        routed_percentage: result.metrics.routed_percentage,
        passes: result.metrics.passes,
        ripups: result.metrics.ripups,
        wall_ms,
        cpu_ms,
        peak_memory_bytes,
        allocations,
        output_hash: result_hash,
        quality_hash,
        deterministic,
        baseline: baseline.cloned(),
        gates,
    }
}

fn load_baseline(
    path: &Path,
    tier_a: &[String],
) -> Result<BTreeMap<String, QualityMetrics>, Box<dyn Error>> {
    let baseline: BaselineFile = serde_json::from_str(&fs::read_to_string(path)?)?;
    if baseline.schema_version != 1 {
        return Err(format!("unsupported baseline schema {}", baseline.schema_version).into());
    }
    for name in tier_a {
        let metrics = baseline
            .cases
            .get(name)
            .ok_or_else(|| format!("Tier-A baseline is missing case {name}"))?;
        if metrics.trace_length_nm < 0 || metrics.score < 0 {
            return Err(format!("Tier-A baseline for {name} has negative quality metrics").into());
        }
    }
    Ok(baseline.cases)
}

fn write_baseline(
    path: &Path,
    cases: &[BenchCaseResult],
    tier_a: &[String],
) -> Result<(), Box<dyn Error>> {
    let tier_a = tier_a.iter().collect::<BTreeSet<_>>();
    let baseline = BaselineFile {
        schema_version: 1,
        cases: cases
            .iter()
            .filter(|case| tier_a.contains(&case.name))
            .map(|case| (case.name.clone(), case.quality.clone()))
            .collect(),
    };
    write_atomic(path, &serde_json::to_vec_pretty(&baseline)?)
}

fn report_gates(manifest: &BenchManifest, cases: &[BenchCaseResult]) -> ReportGates {
    let product = manifest
        .sets
        .product_acceptance
        .iter()
        .collect::<BTreeSet<_>>();
    let tier_a = manifest.sets.tier_a.iter().collect::<BTreeSet<_>>();
    let complete_metrics = cases
        .iter()
        .all(|case| case.board.is_some() && case.status != "error");
    let product_acceptance = cases
        .iter()
        .filter(|case| product.contains(&case.name))
        .all(|case| case.gates.completion && case.gates.drc);
    let tier_a_passed = cases
        .iter()
        .filter(|case| tier_a.contains(&case.name))
        .all(|case| case.gates.tier_a);
    let deterministic = cases.iter().all(|case| case.gates.deterministic);
    ReportGates {
        complete_metrics,
        product_acceptance,
        tier_a: tier_a_passed,
        deterministic,
        all: complete_metrics
            && product_acceptance
            && tier_a_passed
            && deterministic
            && cases.iter().all(|case| case.status == "passed"),
    }
}

pub fn run_bench(
    cases_path: &Path,
    out_path: &Path,
    update_baseline: bool,
) -> Result<(), Box<dyn Error>> {
    let manifest: BenchManifest = serde_json::from_str(&fs::read_to_string(cases_path)?)?;
    validate_manifest(&manifest)?;
    let baseline_path = resolve_path(cases_path, &manifest.baseline);
    validate_output_paths(cases_path, out_path, &baseline_path, &manifest)?;
    let baselines = if update_baseline {
        BTreeMap::new()
    } else {
        load_baseline(&baseline_path, &manifest.sets.tier_a)?
    };
    let mut corpus = Vec::new();
    push_hash_frame(&mut corpus, &serde_json::to_vec(&manifest.schema_version)?);
    push_hash_frame(&mut corpus, &serde_json::to_vec(&manifest.sets)?);
    push_hash_frame(&mut corpus, &serde_json::to_vec(&manifest.thresholds)?);
    let mut cases = Vec::new();
    for case in &manifest.cases {
        let dsn_path = resolve_path(cases_path, &case.dsn);
        push_hash_frame(&mut corpus, case.name.as_bytes());
        push_hash_frame(&mut corpus, case.dsn.as_bytes());
        push_hash_frame(&mut corpus, &serde_json::to_vec(&case.sets)?);
        push_hash_frame(&mut corpus, &serde_json::to_vec(&case.source)?);
        let text = match fs::read_to_string(&dsn_path) {
            Ok(text) => text,
            Err(error) => {
                cases.push(failed_result(case, None, error.to_string()));
                continue;
            }
        };
        push_hash_frame(&mut corpus, text.as_bytes());
        let baseline = baselines.get(&case.name);
        cases.push(run_case(case, &text, &manifest.thresholds, baseline));
    }
    let mut baseline_updated = false;
    if update_baseline {
        let product = manifest
            .sets
            .product_acceptance
            .iter()
            .collect::<BTreeSet<_>>();
        let ready = cases.iter().all(|case| {
            case.status != "error"
                && case.gates.completion
                && case.gates.drc
                && case.gates.deterministic
        }) && cases
            .iter()
            .filter(|case| product.contains(&case.name))
            .all(|case| case.gates.completion && case.gates.drc);
        if ready {
            write_baseline(&baseline_path, &cases, &manifest.sets.tier_a)?;
            baseline_updated = true;
            for case in &mut cases {
                if manifest.sets.tier_a.contains(&case.name) {
                    case.baseline = Some(case.quality.clone());
                    case.gates.tier_a = true;
                    if case.gates.completion && case.gates.drc && case.gates.deterministic {
                        case.status = "passed";
                    }
                }
            }
        }
    }
    let gates = report_gates(&manifest, &cases);
    let report = BenchReport {
        schema_version: 1,
        corpus_hash: hash_bytes(&corpus),
        engine_version: env!("CARGO_PKG_VERSION"),
        baseline_updated,
        summary: ReportSummary {
            cases: cases.len(),
            passed: cases.iter().filter(|case| case.status == "passed").count(),
            failed: cases.iter().filter(|case| case.status != "passed").count(),
            product_acceptance_cases: manifest.sets.product_acceptance.len(),
            tier_a_cases: manifest.sets.tier_a.len(),
        },
        gates,
        cases,
    };
    write_atomic(out_path, &serde_json::to_vec_pretty(&report)?)?;
    if report.gates.all {
        Ok(())
    } else {
        Err("benchmark quality gates failed; see the generated report".into())
    }
}

#[cfg(test)]
mod tests {
    use super::{allowed_regression, allowed_score_regression};

    #[test]
    fn regression_thresholds_use_exact_inclusive_bounds() {
        assert!(allowed_regression(2, 2, 10));
        assert!(!allowed_regression(2, 3, 10));
        assert!(allowed_regression(10, 11, 10));
        assert!(!allowed_regression(10, 12, 10));
        assert!(allowed_regression(0, 0, 10));
        assert!(!allowed_regression(0, 1, 10));
        assert!(allowed_score_regression(2, 2, 10));
        assert!(!allowed_score_regression(2, 3, 10));
        assert!(allowed_score_regression(10, 11, 10));
        assert!(!allowed_score_regression(10, 12, 10));
    }
}
