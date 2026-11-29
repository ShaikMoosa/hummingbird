use humming_router_engine::pipeline::route_and_publish;
use humming_router_engine::progress::{RoutingCallbacks, RoutingProgress, RoutingStage};
use humming_router_io::read_dsn;
use humming_router_types::{RouterConfig, RoutingBoard, RoutingResult};
use serde::Serialize;
use serde_json::Value;
use std::error::Error;
use std::fs;
use std::path::Path;

mod benchmark;
pub use benchmark::run_bench;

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
