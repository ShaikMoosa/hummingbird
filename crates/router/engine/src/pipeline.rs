use crate::progress::{RoutingCallbacks, RoutingProgress, RoutingStage};
use crate::publish::{publish_staged, write_staged_result};
use humming_router_algorithms::astar::{astar, CostModel};
use humming_router_algorithms::ratsnest::build_ratsnest;
use humming_router_algorithms::route_insert::{
    conflicting_route_ids, insert_route, insert_via, validate_routes,
};
use humming_router_algorithms::visibility::build_visibility_graph_on_layer;
use humming_router_geometry::Point;
use humming_router_types::{
    ConnectionId, CopperItemId, LayerId, NetId, Nm, Reproducibility, RouteItem, RouterConfig,
    RouterError, RoutingBoard, RoutingMetrics, RoutingResult, Severity, ViaStackId,
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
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

fn signal_layers(board: &RoutingBoard) -> Vec<LayerId> {
    let mut layers = board
        .layers
        .iter()
        .filter(|layer| layer.kind == humming_router_types::LayerKind::Signal)
        .map(|layer| layer.id)
        .collect::<Vec<_>>();
    layers.sort_by_key(|layer| layer.0);
    layers
}

fn via_stack_for(
    board: &RoutingBoard,
    net: NetId,
    pad_id: humming_router_types::PadId,
    target: LayerId,
) -> Option<ViaStackId> {
    let pad = board.pads.iter().find(|pad| pad.id == pad_id)?;
    let class_via = board
        .nets
        .iter()
        .find(|candidate| candidate.id == net)
        .and_then(|net| net.class)
        .and_then(|class| board.classes.iter().find(|candidate| candidate.id == class))
        .and_then(|class| class.via);
    class_via
        .filter(|id| {
            board.vias.iter().any(|stack| {
                stack.id == *id
                    && stack.span.contains(&target)
                    && stack.span.iter().any(|layer| pad.layers.contains(layer))
            })
        })
        .or_else(|| {
            board
                .vias
                .iter()
                .find(|stack| {
                    stack.span.contains(&target)
                        && stack.span.iter().any(|layer| pad.layers.contains(layer))
                })
                .map(|stack| stack.id)
        })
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

fn route_item_id(route: &RouteItem) -> CopperItemId {
    match route {
        RouteItem::Track(track) => track.id,
        RouteItem::Via(via) => via.id,
    }
}

struct PassResult {
    routes: Vec<RouteItem>,
    unrouted: Vec<ConnectionId>,
    violations: Vec<humming_router_types::Violation>,
    score: (usize, usize, i128),
    ripups: u64,
}

fn find_route_plan(
    board: &RoutingBoard,
    connection: &humming_router_algorithms::ratsnest::Connection,
    layers: &[LayerId],
    width: Nm,
    clearance: Nm,
    next_id: u64,
) -> Result<Option<(Vec<RouteItem>, i128, u64)>, RouterError> {
    let mut best = None;
    for layer in layers {
        let graph = match build_visibility_graph_on_layer(
            board,
            connection.a,
            connection.b,
            *layer,
            width,
            clearance,
            Some(connection.net),
        ) {
            Ok(graph) => graph,
            Err(error @ (RouterError::InvalidRules(_) | RouterError::InvalidBoard(_))) => {
                return Err(error);
            }
            Err(_) => continue,
        };
        let Some(path) = astar(&graph, graph.start, graph.goal, &CostModel::default()) else {
            continue;
        };
        let points = path
            .iter()
            .map(|id| {
                graph
                    .nodes
                    .get(id.0 as usize - 1)
                    .map(|node| node.position)
                    .ok_or_else(|| RouterError::Geometry("A* returned an unknown node".into()))
            })
            .collect::<Result<Vec<Point>, _>>()?;
        let mut candidate_next = next_id;
        let Ok(mut candidate) = insert_route(
            board,
            &points,
            connection.net,
            *layer,
            width,
            &mut candidate_next,
        ) else {
            continue;
        };
        let mut valid = true;
        for pad_id in [connection.a, connection.b] {
            let pad = board
                .pads
                .iter()
                .find(|pad| pad.id == pad_id)
                .ok_or_else(|| {
                    RouterError::InvalidBoard("connection references a missing pad".into())
                })?;
            if pad.layers.contains(layer) {
                continue;
            }
            let Some(stack) = via_stack_for(board, connection.net, pad_id, *layer) else {
                valid = false;
                break;
            };
            candidate.push(insert_via(
                board,
                pad.position,
                connection.net,
                stack,
                &mut candidate_next,
            )?);
        }
        if !valid {
            continue;
        }
        let violations = validate_routes(board, &candidate);
        if violations
            .iter()
            .any(|violation| violation.severity == Severity::Error)
        {
            continue;
        }
        let vias = candidate
            .iter()
            .filter(|route| matches!(route, RouteItem::Via(_)))
            .count() as i128;
        let score = trace_length(&candidate).as_i64() as i128 + vias * 5_000_000;
        if best
            .as_ref()
            .map(|(_, best_score, _)| score < *best_score)
            .unwrap_or(true)
        {
            best = Some((candidate, score, candidate_next));
        }
    }
    Ok(best)
}

fn route_pass(
    board: &RoutingBoard,
    connections: &[humming_router_algorithms::ratsnest::Connection],
    layers: &[LayerId],
    order: &[usize],
    pass: u32,
    callbacks: &mut dyn RoutingCallbacks,
) -> Result<PassResult, RouterError> {
    let total = connections.len();
    let mut working = board.clone();
    let mut routes = Vec::new();
    let mut routed_ids = BTreeSet::<ConnectionId>::new();
    let mut route_owners: BTreeMap<CopperItemId, usize> = BTreeMap::new();
    let mut ripups = 0_u64;
    let mut next_id = next_route_id(board);
    let mut queue = VecDeque::from(order.to_vec());
    let mut steps = 0_usize;
    callbacks.on_stage(RoutingStage::Routing);

    while let Some(index) = queue.pop_front() {
        steps += 1;
        if steps > total.saturating_mul(6) {
            break;
        }
        check_cancelled(callbacks)?;
        let connection = &connections[index];
        if routed_ids.contains(&connection.id) {
            continue;
        }
        let (width, clearance) = net_rules(&working, connection.net);
        let Some((candidate, _, accepted_next)) =
            find_route_plan(&working, connection, layers, width, clearance, next_id)?
        else {
            let mut relaxed = working.clone();
            relaxed.existing_routes = board.existing_routes.clone();
            if let Some((candidate, _, _)) =
                find_route_plan(&relaxed, connection, layers, width, clearance, next_id)?
            {
                let conflict_ids = conflicting_route_ids(&working, &candidate);
                let mut removed_owners = conflict_ids
                    .iter()
                    .filter_map(|item| route_owners.get(item).copied())
                    .filter(|owner| connections[*owner].net != connection.net)
                    .collect::<BTreeSet<_>>();
                if !removed_owners.is_empty() {
                    let mut removed = removed_owners.iter().next().copied().unwrap();
                    let mut selected_score = i128::MAX;
                    for owner in removed_owners.iter().copied() {
                        let score = connections[owner].length.as_i64() as i128;
                        if score < selected_score {
                            selected_score = score;
                            removed = owner;
                        }
                    }
                    removed_owners = BTreeSet::from([removed]);
                    let removed_items = route_owners
                        .iter()
                        .filter(|(_, owner)| removed_owners.contains(owner))
                        .map(|(item, _)| *item)
                        .collect::<BTreeSet<_>>();
                    route_owners.retain(|_, owner| !removed_owners.contains(owner));
                    routes.retain(|route| !removed_items.contains(&route_item_id(route)));
                    for owner in &removed_owners {
                        routed_ids.remove(&connections[*owner].id);
                        queue.push_back(*owner);
                    }
                    working.existing_routes = board.existing_routes.clone();
                    working.existing_routes.extend(routes.iter().cloned());
                    ripups += removed_owners.len() as u64;
                    queue.push_front(index);
                    continue;
                }
            }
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
        next_id = accepted_next;
        for route in &candidate {
            route_owners.insert(route_item_id(route), index);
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

    let violations = validate_routes(&working, &routes);
    let unrouted = connections
        .iter()
        .filter(|connection| !routed_ids.contains(&connection.id))
        .map(|connection| connection.id)
        .collect::<Vec<_>>();
    let error_count = violations
        .iter()
        .filter(|violation| violation.severity == Severity::Error)
        .count();
    let score = (
        unrouted.len(),
        error_count,
        trace_length(&routes).as_i64() as i128,
    );
    Ok(PassResult {
        routes,
        unrouted,
        violations,
        score,
        ripups,
    })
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
    let layers = signal_layers(board);
    if layers.is_empty() {
        return Err(RouterError::InvalidBoard(
            "board has no signal layer".into(),
        ));
    }

    callbacks.on_stage(RoutingStage::Ratsnest);
    let connections = build_ratsnest(board)?;
    let total = connections.len();
    let mut best: Option<PassResult> = None;
    let mut passes_used = 0;

    for pass in 1..=config.passes.max(1) {
        let mut order = (0..connections.len()).collect::<Vec<_>>();
        order.sort_by(|a, b| {
            let left = &connections[*a];
            let right = &connections[*b];
            match (pass - 1) % 3 {
                0 => left.id.cmp(&right.id),
                1 => left
                    .length
                    .cmp(&right.length)
                    .then_with(|| left.id.cmp(&right.id)),
                _ => right
                    .length
                    .cmp(&left.length)
                    .then_with(|| left.id.cmp(&right.id)),
            }
        });
        let result = route_pass(board, &connections, &layers, &order, pass, callbacks)?;
        passes_used = pass;
        let replace = best
            .as_ref()
            .map(|current| result.score < current.score)
            .unwrap_or(true);
        if replace {
            best = Some(result);
        }
        if best
            .as_ref()
            .map(|result| result.unrouted.is_empty() && result.score.1 == 0)
            .unwrap_or(false)
        {
            break;
        }
    }

    let best =
        best.ok_or_else(|| RouterError::Stopped("no routing pass produced a result".into()))?;
    callbacks.on_stage(RoutingStage::Validating);
    check_cancelled(callbacks)?;
    let PassResult {
        routes,
        unrouted,
        violations,
        ripups,
        ..
    } = best;
    let vias = routes
        .iter()
        .filter(|route| matches!(route, RouteItem::Via(_)))
        .count() as u64;
    let metrics = RoutingMetrics {
        connections: total as u64,
        routed: (total - unrouted.len()) as u64,
        unrouted: unrouted.len() as u64,
        passes: passes_used,
        ripups,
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

#[cfg(test)]
mod tests {
    use super::{
        build_ratsnest, find_route_plan, net_rules, via_stack_for, LayerId, Nm, RouteItem,
    };
    use humming_router_io::read_dsn;

    #[test]
    fn net_rules_reads_the_assigned_class() {
        let mut board = read_dsn(include_str!("../../../../fixtures/router/ratsnest.dsn")).unwrap();
        let net = board.nets[0].id;
        let class_id = board.nets[0].class.unwrap();
        board
            .classes
            .iter_mut()
            .find(|class| class.id == class_id)
            .unwrap()
            .width
            .preferred = Nm::ZERO;
        assert_eq!(net_rules(&board, net).0, Nm::ZERO);
    }

    #[test]
    fn route_plan_chooses_the_shortest_valid_layer() {
        let mut board =
            read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
        let gnd = board.nets.iter().find(|net| net.name == "GND").unwrap().id;
        let vcc = board.nets.iter().find(|net| net.name == "VCC").unwrap().id;
        board.existing_routes.clear();
        for pad in &mut board.pads {
            if pad.net == Some(vcc) {
                pad.layers = vec![LayerId(0)];
            }
        }
        board
            .existing_routes
            .push(RouteItem::Track(humming_router_types::Track {
                id: humming_router_types::CopperItemId(1),
                net: vcc,
                layer: LayerId(0),
                start: humming_router_types::Position {
                    x: Nm::from_nm(9_500_000),
                    y: Nm::from_nm(-5_000_000),
                },
                end: humming_router_types::Position {
                    x: Nm::from_nm(10_500_000),
                    y: Nm::from_nm(-5_000_000),
                },
                width: Nm::from_nm(200_000),
                fixed: false,
            }));
        let connection = build_ratsnest(&board)
            .unwrap()
            .into_iter()
            .find(|connection| connection.net == gnd)
            .unwrap();
        let (routes, _, _) = find_route_plan(
            &board,
            &connection,
            &[LayerId(0), LayerId(1)],
            Nm::from_nm(200_000),
            Nm::from_nm(200_000),
            3,
        )
        .unwrap()
        .unwrap();
        assert!(routes.iter().all(|route| matches!(
            route,
            RouteItem::Track(track) if track.layer == LayerId(1)
        )));
    }

    #[test]
    fn class_via_must_connect_the_pad_and_target_layers() {
        let mut board =
            read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
        let net = board.nets.iter().find(|net| net.name == "VCC").unwrap().id;
        let pad_id = board
            .nets
            .iter()
            .find(|candidate| candidate.id == net)
            .unwrap()
            .pads[0];
        let class_id = board
            .nets
            .iter()
            .find(|candidate| candidate.id == net)
            .unwrap()
            .class
            .unwrap();
        let stack_id = board
            .classes
            .iter()
            .find(|class| class.id == class_id)
            .unwrap()
            .via
            .unwrap();
        board.vias.retain(|stack| stack.id == stack_id);
        board
            .pads
            .iter_mut()
            .find(|pad| pad.id == pad_id)
            .unwrap()
            .layers = vec![LayerId(1)];
        board.vias[0].span = vec![LayerId(0)];
        assert!(via_stack_for(&board, net, pad_id, LayerId(0)).is_none());
    }

    #[test]
    fn via_only_keepouts_allow_endpoint_vias_on_other_layers() {
        let mut board =
            read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
        let net = board.nets.iter().find(|net| net.name == "VCC").unwrap().id;
        board.existing_routes.clear();
        let positions = board
            .pads
            .iter()
            .filter(|pad| pad.net == Some(net))
            .map(|pad| pad.position)
            .collect::<Vec<_>>();
        for pad in &mut board.pads {
            if pad.net == Some(net) {
                pad.layers = vec![LayerId(0)];
            }
        }
        board.keepouts.push(humming_router_types::Keepout {
            id: humming_router_types::CopperItemId(99),
            layers: vec![LayerId(0)],
            segments: positions
                .into_iter()
                .map(|position| humming_router_types::OutlineSegment {
                    start: position,
                    end: position,
                    arc_angle_millideg: None,
                })
                .collect(),
            allow_tracks: false,
            allow_vias: true,
            allow_copper_pour: false,
        });
        let connection = build_ratsnest(&board)
            .unwrap()
            .into_iter()
            .find(|connection| connection.net == net)
            .unwrap();
        let plan = find_route_plan(
            &board,
            &connection,
            &[LayerId(1)],
            Nm::from_nm(200_000),
            Nm::from_nm(200_000),
            3,
        )
        .unwrap();
        assert!(plan.is_some());
    }
}
