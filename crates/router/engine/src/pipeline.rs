use crate::progress::{RoutingCallbacks, RoutingProgress, RoutingStage};
use crate::publish::{publish_staged, write_staged_result};
use humming_router_algorithms::astar::{astar, CostModel};
use humming_router_algorithms::ratsnest::build_ratsnest;
use humming_router_algorithms::route_insert::{insert_route, validate_routes};
use humming_router_algorithms::visibility::build_visibility_graph;
use humming_router_geometry::Point;
use humming_router_types::{
    ConnectionId, NetId, Nm, Reproducibility, RouteItem, RouterConfig, RouterError, RoutingBoard,
    RoutingMetrics, RoutingResult, Severity,
};
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::Path;
use std::time::Instant;

fn hash_json<T: Serialize>(value: &T) -> Result<String, RouterError> {
    let bytes =
        serde_json::to_vec(value).map_err(|error| RouterError::Validation(error.to_string()))?;
    let mut hash = 0xcbf29ce484222325_u64;
    for byte in bytes {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    Ok(format!("{hash:016x}"))
}

fn check_cancelled(callbacks: &dyn RoutingCallbacks) -> Result<(), RouterError> {
    if callbacks.should_cancel() {
        Err(RouterError::Cancelled)
    } else {
        Ok(())
    }
}

fn net_rules(board: &RoutingBoard, net: NetId) -> (Nm, Nm) {
    let class_id = board
        .nets
        .iter()
        .find(|candidate| candidate.id == net)
        .and_then(|net| net.class);
    let class = class_id
        .and_then(|id| board.classes.iter().find(|class| class.id == id))
        .or_else(|| board.classes.first());
    class
        .map(|class| (class.width.preferred, class.clearance.minimum))
        .unwrap_or((Nm::from_nm(200_000), Nm::ZERO))
}

fn next_route_id(board: &RoutingBoard) -> u64 {
    board
        .existing_routes
        .iter()
        .map(|route| match route {
            RouteItem::Track(track) => track.id.0,
            RouteItem::Via(via) => via.id.0,
        })
        .chain(board.fixed_copper.iter().map(|item| match item {
            humming_router_types::CopperItem::Track(track) => track.id.0,
            humming_router_types::CopperItem::Via(via) => via.id.0,
        }))
        .max()
        .unwrap_or(0)
        + 1
}

fn trace_length(routes: &[RouteItem]) -> Nm {
    let mut total = 0_i128;
    for route in routes {
        if let RouteItem::Track(track) = route {
            let dx = track.start.x.as_i64() as i128 - track.end.x.as_i64() as i128;
            let dy = track.start.y.as_i64() as i128 - track.end.y.as_i64() as i128;
            total += dx.abs() + dy.abs();
        }
    }
    Nm::from_nm(total.min(i64::MAX as i128) as i64)
}

fn bend_count(routes: &[RouteItem]) -> u64 {
    let mut by_net: std::collections::BTreeMap<NetId, Vec<&humming_router_types::Track>> =
        std::collections::BTreeMap::new();
    for route in routes {
        if let RouteItem::Track(track) = route {
            by_net.entry(track.net).or_default().push(track);
        }
    }
    by_net
        .values()
        .map(|tracks| {
            let mut bends = 0_u64;
            for pair in tracks.windows(2) {
                let a = &pair[0];
                let b = &pair[1];
                if a.end != b.start {
                    continue;
                }
                let a_vertical = a.start.x == a.end.x;
                let b_vertical = b.start.x == b.end.x;
                if a_vertical != b_vertical {
                    bends += 1;
                }
            }
            bends
        })
        .sum()
}

pub fn route(
    board: &RoutingBoard,
    config: &RouterConfig,
    callbacks: &mut dyn RoutingCallbacks,
) -> Result<RoutingResult, RouterError> {
    let started = Instant::now();
    callbacks.on_stage(RoutingStage::Preflight);
    check_cancelled(callbacks)?;
    let input_hash = hash_json(board)?;
    let config_hash = hash_json(config)?;
    let layer = board
        .layers
        .iter()
        .find(|layer| layer.kind == humming_router_types::LayerKind::Signal)
        .map(|layer| layer.id)
        .ok_or_else(|| RouterError::InvalidBoard("board has no signal layer".into()))?;

    callbacks.on_stage(RoutingStage::Ratsnest);
    let connections = build_ratsnest(board)?;
    let total = connections.len();
    let mut working = board.clone();
    let mut routes = Vec::new();
    let mut routed_ids = BTreeSet::<ConnectionId>::new();
    let mut next_id = next_route_id(board);
    let mut passes_used = 0;

    for pass in 1..=config.passes.max(1) {
        passes_used = pass;
        callbacks.on_stage(RoutingStage::Routing);
        for connection in &connections {
            check_cancelled(callbacks)?;
            if routed_ids.contains(&connection.id) {
                continue;
            }
            let (width, clearance) = net_rules(&working, connection.net);
            let graph =
                build_visibility_graph(&working, connection.a, connection.b, width, clearance)?;
            let Some(path) = astar(&graph, graph.start, graph.goal, &CostModel::default()) else {
                callbacks.on_progress(RoutingProgress {
                    stage: RoutingStage::Routing,
                    pass,
                    net: Some(connection.net),
                    routed: routed_ids.len(),
                    total,
                    violations: 0,
                });
                continue;
            };
            let points = path
                .iter()
                .map(|id| {
                    graph
                        .nodes
                        .iter()
                        .find(|node| node.id == *id)
                        .map(|node| node.position)
                        .ok_or_else(|| RouterError::Geometry("A* returned an unknown node".into()))
                })
                .collect::<Result<Vec<Point>, _>>()?;
            let candidate = insert_route(
                &working,
                &points,
                connection.net,
                layer,
                width,
                &mut next_id,
            )?;
            let violations = validate_routes(&working, &candidate);
            if violations
                .iter()
                .any(|violation| violation.severity == Severity::Error)
            {
                callbacks.on_progress(RoutingProgress {
                    stage: RoutingStage::Routing,
                    pass,
                    net: Some(connection.net),
                    routed: routed_ids.len(),
                    total,
                    violations: violations.len(),
                });
                continue;
            }
            working.existing_routes.extend(candidate.iter().cloned());
            routes.extend(candidate);
            routed_ids.insert(connection.id);
            callbacks.on_progress(RoutingProgress {
                stage: RoutingStage::Routing,
                pass,
                net: Some(connection.net),
                routed: routed_ids.len(),
                total,
                violations: 0,
            });
        }
        if routed_ids.len() == total {
            break;
        }
    }

    callbacks.on_stage(RoutingStage::Validating);
    check_cancelled(callbacks)?;
    let violations = validate_routes(&working, &routes);
    let unrouted: Vec<ConnectionId> = connections
        .into_iter()
        .filter(|connection| !routed_ids.contains(&connection.id))
        .map(|connection| connection.id)
        .collect();
    let vias = routes
        .iter()
        .filter(|route| matches!(route, RouteItem::Via(_)))
        .count() as u64;
    let metrics = RoutingMetrics {
        connections: total as u64,
        routed: routed_ids.len() as u64,
        unrouted: unrouted.len() as u64,
        passes: passes_used,
        ripups: 0,
        trace_length: trace_length(&routes),
        vias,
        bends: bend_count(&routes),
        wall_ms: started.elapsed().as_millis() as u64,
        cpu_ms: started.elapsed().as_millis() as u64,
        peak_memory_bytes: 0,
        allocations: 0,
    };
    let reproducibility = Reproducibility {
        input_hash,
        config_hash,
        engine_version: env!("CARGO_PKG_VERSION").into(),
        seed: config.seed,
        output_hash: None,
    };
    callbacks.on_stage(RoutingStage::Completed);
    Ok(RoutingResult {
        routes,
        unrouted,
        violations,
        metrics,
        reproducibility,
    })
}

pub fn route_and_publish(
    board: &RoutingBoard,
    config: &RouterConfig,
    callbacks: &mut dyn RoutingCallbacks,
    final_dir: &Path,
) -> Result<RoutingResult, RouterError> {
    let mut result = route(board, config, callbacks)?;
    let parent = final_dir.parent().unwrap_or_else(|| Path::new("."));
    let staged = write_staged_result(board, &mut result, parent)
        .map_err(|error| RouterError::Validation(error.to_string()))?;
    publish_staged(&staged, final_dir)
        .map_err(|error| RouterError::Validation(error.to_string()))?;
    Ok(result)
}
