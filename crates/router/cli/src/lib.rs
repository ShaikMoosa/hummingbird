use humming_router_engine::pipeline::route_and_publish;
use humming_router_engine::progress::{RoutingCallbacks, RoutingProgress, RoutingStage};
use humming_router_io::read_dsn;
use humming_router_types::{RouterConfig, RoutingBoard, RoutingResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::error::Error;
use std::fs;
use std::path::Path;

#[derive(Debug, Serialize)]
struct BoardCounts {
    layers: usize,
    pads: usize,
    nets: usize,
    #[serde(rename = "existingRoutes")]
    existing_routes: usize,
}

#[derive(Debug, Serialize)]
struct InspectOutput {
    dialect: &'static str,
    board: BoardCounts,
}

pub fn run_inspect(path: &Path) -> Result<Value, Box<dyn Error>> {
    let board = read_dsn(&fs::read_to_string(path)?)?;
    Ok(serde_json::to_value(InspectOutput {
        dialect: "specctra-dsn",
        board: BoardCounts {
            layers: board.layers.len(),
            pads: board.pads.len(),
            nets: board.nets.len(),
            existing_routes: board.existing_routes.len(),
        },
    })?)
}

#[derive(Debug, Deserialize)]
struct BenchManifest {
    cases: Vec<BenchCase>,
}

#[derive(Debug, Deserialize)]
struct BenchCase {
    name: String,
    dsn: String,
}

#[derive(Debug, Serialize)]
struct BenchCaseResult {
    name: String,
    status: &'static str,
    error: String,
    board: Option<BoardCounts>,
    metrics: Option<Value>,
}

#[derive(Debug, Serialize)]
struct BenchReport {
    cases: Vec<BenchCaseResult>,
}

pub fn run_bench(cases_path: &Path, out_path: &Path) -> Result<(), Box<dyn Error>> {
    let manifest: BenchManifest = serde_json::from_str(&fs::read_to_string(cases_path)?)?;
    let mut cases = Vec::new();
    for case in manifest.cases {
        let dsn = Path::new(&case.dsn);
        let dsn = if dsn.is_absolute() {
            dsn.to_path_buf()
        } else {
            Path::new(".").join(dsn)
        };
        let parsed = fs::read_to_string(&dsn)
            .map_err(|error| error.to_string())
            .and_then(|text| read_dsn(&text).map_err(|error| error.to_string()));
        match parsed {
            Ok(board) => cases.push(BenchCaseResult {
                name: case.name,
                status: "not_implemented",
                error: "native routing pipeline not implemented".into(),
                board: Some(BoardCounts {
                    layers: board.layers.len(),
                    pads: board.pads.len(),
                    nets: board.nets.len(),
                    existing_routes: board.existing_routes.len(),
                }),
                metrics: None,
            }),
            Err(error) => cases.push(BenchCaseResult {
                name: case.name,
                status: "parse_error",
                error: error.to_string(),
                board: None,
                metrics: None,
            }),
        }
    }
    if let Some(parent) = out_path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(
        out_path,
        serde_json::to_string_pretty(&BenchReport { cases })?,
    )?;
    Ok(())
}

struct SilentCallbacks;

impl RoutingCallbacks for SilentCallbacks {
    fn on_stage(&mut self, _stage: RoutingStage) {}
    fn on_progress(&mut self, _progress: RoutingProgress) {}
    fn should_cancel(&self) -> bool {
        false
    }
}

pub fn run_route_native(dsn_path: &Path, out_dir: &Path) -> Result<RoutingResult, Box<dyn Error>> {
    let board: RoutingBoard = read_dsn(&fs::read_to_string(dsn_path)?)?;
    route_and_publish(
        &board,
        &RouterConfig::default(),
        &mut SilentCallbacks,
        out_dir,
    )
    .map_err(Into::into)
}
