use crate::progress::{RoutingCallbacks, RoutingProgress, RoutingStage};
use crate::publish::{publish_staged, write_staged_result};
use humming_router_algorithms::astar::{astar, CostModel};
use humming_router_algorithms::ratsnest::build_ratsnest;
use humming_router_algorithms::ripup::{
    apply_ripups, price_conflicts, restore_history, ripup_budget, select_ripups, BoardHistory,
    BoardSnapshot, RipupConflict, RipupMemory,
};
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

struct PassSetup {
    pass: u32,
    seed: Option<BoardSnapshot>,
    budget: u32,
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
    setup: PassSetup,
    memory: &mut RipupMemory,
    callbacks: &mut dyn RoutingCallbacks,
) -> Result<(PassResult, BoardSnapshot), RouterError> {
    let PassSetup { pass, seed, budget } = setup;
    let total = connections.len();
    memory.begin_pass();
    let seed = seed.unwrap_or_else(|| BoardSnapshot {
        board: board.clone(),
        routes: Vec::new(),
        route_owners: BTreeMap::new(),
        routed: BTreeSet::new(),
        next_id: next_route_id(board),
        ripups: 0,
    });
    let mut working = seed.board;
    let mut routes = seed.routes;
    let mut routed_ids = seed.routed;
    let mut route_owners = seed.route_owners;
    let mut ripups = seed.ripups;
    let mut next_id = seed.next_id;
    let mut remaining_budget = budget;
    let connection_indices = connections
        .iter()
        .enumerate()
        .map(|(index, connection)| (connection.id, index))
        .collect::<BTreeMap<_, _>>();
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
                let conflicts_for = |candidate: &[RouteItem],
                                     blocked: &humming_router_algorithms::ratsnest::Connection| {
                    conflicting_route_ids(&working, candidate)
                        .iter()
                        .filter_map(|item| route_owners.get(item).map(|owner| (*item, *owner)))
                        .filter_map(|(item, owner)| {
                            connection_indices
                                .get(&owner)
                                .map(|index| (item, *index))
                        })
                        .filter(|(_, owner)| connections[*owner].net != blocked.net)
                        .map(|(item, owner)| RipupConflict {
                            unrouted: blocked.id,
                            blocker: connections[owner].id,
                            blocker_net: connections[owner].net,
                            item,
                        })
                        .collect::<Vec<_>>()
                };
                let mut conflicts = conflicts_for(&candidate, connection);
                if !conflicts.is_empty() {
                    let current_blockers = conflicts
                        .iter()
                        .map(|conflict| conflict.blocker)
                        .collect::<BTreeSet<_>>();
                    let mut retry = BTreeSet::from([index]);
                    for (other_index, other) in connections.iter().enumerate() {
                        check_cancelled(callbacks)?;
                        if other_index == index || routed_ids.contains(&other.id) {
                            continue;
                        }
                        let (other_width, other_clearance) = net_rules(&relaxed, other.net);
                        let Some((other_candidate, _, _)) = find_route_plan(
                            &relaxed,
                            other,
                            layers,
                            other_width,
                            other_clearance,
                            next_id,
                        )?
                        else {
                            continue;
                        };
                        let other_conflicts = conflicts_for(&other_candidate, other);
                        if !other_conflicts.is_empty() {
                            conflicts.extend(other_conflicts);
                        }
                    }
                    let mut decisions = price_conflicts(&working, &conflicts, memory)?;
                    decisions.retain(|decision| current_blockers.contains(&decision.blocker));
                    let selected = select_ripups(decisions, remaining_budget);
                    let removed = apply_ripups(&selected, &mut routes, &mut route_owners);
                    if !removed.is_empty() {
                        for owner in &removed {
                            let owner = connection_indices[owner];
                            let removed_connection = &connections[owner];
                            memory.record(removed_connection.net, removed_connection.id);
                            routed_ids.remove(&removed_connection.id);
                            retry.insert(owner);
                        }
                        working.existing_routes = board.existing_routes.clone();
                        working.existing_routes.extend(routes.iter().cloned());
                        ripups += removed.len() as u64;
                        remaining_budget = remaining_budget.saturating_sub(removed.len() as u32);
                        queue.retain(|queued| !retry.contains(queued));
                        queue.push_front(index);
                        retry.remove(&index);
                        let ordered_retry = order
                            .iter()
                            .copied()
                            .filter(|item| retry.contains(item))
                            .collect::<Vec<_>>();
                        for queued in ordered_retry {
                            queue.push_back(queued);
                            retry.remove(&queued);
                        }
                        for queued in retry {
                            queue.push_back(queued);
                        }
                        continue;
                    }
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
            route_owners.insert(route_item_id(route), connections[index].id);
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
    let snapshot = BoardSnapshot {
        board: working,
        routes: routes.clone(),
        route_owners,
        routed: routed_ids,
        next_id,
        ripups,
    };
    Ok((
        PassResult {
            routes,
            unrouted,
            violations,
            score,
            ripups,
        },
        snapshot,
    ))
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
    let mut best_history = None;
    let mut history = BoardHistory::default();
    let mut memory = RipupMemory::default();
    let mut stagnant_passes = 0_u32;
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
        let seed = best_history
            .map(|snapshot| restore_history(&history, snapshot))
            .transpose()?;
        let (result, snapshot) = route_pass(
            board,
            &connections,
            &layers,
            &order,
            PassSetup {
                pass,
                seed,
                budget: ripup_budget(&config.ripup_budget, pass),
            },
            &mut memory,
            callbacks,
        )?;
        passes_used = pass;
        let replace = best
            .as_ref()
            .map(|current| result.score < current.score)
            .unwrap_or(true);
        if replace {
            history = BoardHistory::default();
            best_history = Some(history.push(snapshot));
            best = Some(result);
            stagnant_passes = 0;
        } else {
            stagnant_passes = stagnant_passes.saturating_add(1);
        }
        if best
            .as_ref()
            .map(|result| result.unrouted.is_empty() && result.score.1 == 0)
            .unwrap_or(false)
        {
            break;
        }
        if stagnant_passes >= 2 {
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

#[cfg(test)]
mod negotiation_tests {
    use super::{
        build_ratsnest, route, route_pass, BoardSnapshot, CopperItemId, LayerId, NetId, Nm,
        PassSetup, RipupMemory, RouteItem, RoutingBoard, RoutingCallbacks,
    };
    use humming_router_io::read_dsn;
    use humming_router_types::{
        BoardOutline, Net, OutlineSegment, Pad, PadAttribute, PadShape, Position, RouterConfig,
        RouterError, Track,
    };
    use std::cell::Cell;
    use std::collections::{BTreeMap, BTreeSet};

    struct Noop;

    impl RoutingCallbacks for Noop {
        fn on_stage(&mut self, _: crate::progress::RoutingStage) {}

        fn on_progress(&mut self, _: crate::progress::RoutingProgress) {}

        fn should_cancel(&self) -> bool {
            false
        }
    }

    struct CancelAfter {
        checks: Cell<usize>,
        limit: usize,
    }

    impl RoutingCallbacks for CancelAfter {
        fn on_stage(&mut self, _: crate::progress::RoutingStage) {}

        fn on_progress(&mut self, _: crate::progress::RoutingProgress) {}

        fn should_cancel(&self) -> bool {
            let checks = self.checks.get() + 1;
            self.checks.set(checks);
            checks >= self.limit
        }
    }

    fn negotiation_board() -> RoutingBoard {
        let mut board = read_dsn(include_str!("../../../../fixtures/router/ratsnest.dsn")).unwrap();
        board.layers.truncate(1);
        board.vias.clear();
        board.keepouts.clear();
        board.fixed_copper.clear();
        board.existing_routes.clear();
        let corners = [
            Position {
                x: Nm::ZERO,
                y: Nm::from_nm(-600_000),
            },
            Position {
                x: Nm::from_nm(2_200_000),
                y: Nm::from_nm(-600_000),
            },
            Position {
                x: Nm::from_nm(2_200_000),
                y: Nm::from_nm(600_000),
            },
            Position {
                x: Nm::ZERO,
                y: Nm::from_nm(600_000),
            },
        ];
        board.outline = BoardOutline {
            segments: corners
                .iter()
                .copied()
                .zip(corners.iter().copied().cycle().skip(1))
                .map(|(start, end)| OutlineSegment {
                    start,
                    end,
                    arc_angle_millideg: None,
                })
                .collect(),
        };
        let a = NetId(1);
        let b = NetId(2);
        let class_id = board.classes[0].id;
        board.classes[0].nets = vec![a, b];
        board.classes[0].width.minimum = Nm::from_nm(20_000);
        board.classes[0].width.preferred = Nm::from_nm(20_000);
        board.classes[0].clearance.minimum = Nm::from_nm(200_000);
        board.classes[0].clearance.preferred = Nm::from_nm(200_000);
        board.classes[0].via = None;
        board.nets = vec![
            Net {
                id: a,
                name: "A".into(),
                pads: vec![
                    humming_router_types::PadId(1),
                    humming_router_types::PadId(2),
                ],
                class: Some(class_id),
            },
            Net {
                id: b,
                name: "B".into(),
                pads: vec![
                    humming_router_types::PadId(3),
                    humming_router_types::PadId(4),
                ],
                class: Some(class_id),
            },
        ];
        board.pads = [
            (1, a, 600_000, -50_000),
            (2, a, 1_600_000, -50_000),
            (3, b, 900_000, 50_000),
            (4, b, 1_300_000, 50_000),
        ]
        .into_iter()
        .map(|(id, net, x, y)| Pad {
            id: humming_router_types::PadId(id),
            number: id.to_string(),
            net: Some(net),
            position: Position {
                x: Nm::from_nm(x),
                y: Nm::from_nm(y),
            },
            size: humming_router_types::Size {
                width: Nm::from_nm(20_000),
                height: Nm::from_nm(20_000),
            },
            shape: PadShape::Circle,
            rotation_millideg: 0,
            drill: None,
            attribute: PadAttribute::Smd,
            layers: vec![LayerId(0)],
        })
        .collect();
        board
    }

    fn crossing_board(include_c: bool) -> RoutingBoard {
        let mut board = read_dsn(include_str!("../../../../fixtures/router/ratsnest.dsn")).unwrap();
        board.layers.truncate(1);
        board.vias.clear();
        board.keepouts.clear();
        board.fixed_copper.clear();
        board.existing_routes.clear();
        let corners = [
            Position {
                x: Nm::ZERO,
                y: Nm::from_nm(-1_100_000),
            },
            Position {
                x: Nm::from_nm(2_200_000),
                y: Nm::from_nm(-1_100_000),
            },
            Position {
                x: Nm::from_nm(2_200_000),
                y: Nm::from_nm(1_100_000),
            },
            Position {
                x: Nm::ZERO,
                y: Nm::from_nm(1_100_000),
            },
        ];
        board.outline = BoardOutline {
            segments: corners
                .iter()
                .copied()
                .zip(corners.iter().copied().cycle().skip(1))
                .map(|(start, end)| OutlineSegment {
                    start,
                    end,
                    arc_angle_millideg: None,
                })
                .collect(),
        };
        let a = NetId(1);
        let b = NetId(2);
        let c = NetId(3);
        let class_id = board.classes[0].id;
        let mut nets = vec![
            Net {
                id: a,
                name: "A".into(),
                pads: vec![
                    humming_router_types::PadId(1),
                    humming_router_types::PadId(2),
                ],
                class: Some(class_id),
            },
            Net {
                id: b,
                name: "B".into(),
                pads: vec![
                    humming_router_types::PadId(3),
                    humming_router_types::PadId(4),
                ],
                class: Some(class_id),
            },
        ];
        let mut pads = vec![
            (1, a, 600_000, 0),
            (2, a, 1_600_000, 0),
            (3, b, 1_000_000, -550_000),
            (4, b, 1_000_000, 550_000),
        ];
        if include_c {
            nets.push(Net {
                id: c,
                name: "C".into(),
                pads: vec![
                    humming_router_types::PadId(5),
                    humming_router_types::PadId(6),
                ],
                class: Some(class_id),
            });
            pads.extend([(5, c, 1_300_000, -550_000), (6, c, 1_300_000, 550_000)]);
        }
        board.classes[0].nets = nets.iter().map(|net| net.id).collect();
        board.classes[0].width.minimum = Nm::from_nm(20_000);
        board.classes[0].width.preferred = Nm::from_nm(20_000);
        board.classes[0].clearance.minimum = Nm::from_nm(200_000);
        board.classes[0].clearance.preferred = Nm::from_nm(200_000);
        board.classes[0].via = None;
        board.nets = nets;
        board.pads = pads
            .into_iter()
            .map(|(id, net, x, y)| Pad {
                id: humming_router_types::PadId(id),
                number: id.to_string(),
                net: Some(net),
                position: Position {
                    x: Nm::from_nm(x),
                    y: Nm::from_nm(y),
                },
                size: humming_router_types::Size {
                    width: Nm::from_nm(20_000),
                    height: Nm::from_nm(20_000),
                },
                shape: PadShape::Circle,
                rotation_millideg: 0,
                drill: None,
                attribute: PadAttribute::Smd,
                layers: vec![LayerId(0)],
            })
            .collect();
        board
    }

    fn pricing_board() -> RoutingBoard {
        let mut board = crossing_board(true);
        for pad in &mut board.pads {
            let (x, y) = match pad.id.0 {
                1 => (800_000, -550_000),
                2 => (800_000, 550_000),
                3 => (550_000, 0),
                4 => (1_650_000, 0),
                5 => (550_000, 300_000),
                6 => (1_650_000, 300_000),
                _ => continue,
            };
            pad.position = Position {
                x: Nm::from_nm(x),
                y: Nm::from_nm(y),
            };
        }
        board.nets.push(Net {
            id: NetId(4),
            name: "D".into(),
            pads: vec![
                humming_router_types::PadId(7),
                humming_router_types::PadId(8),
            ],
            class: board.nets[0].class,
        });
        board.classes[0].nets.push(NetId(4));
        board.pads.extend([
            Pad {
                id: humming_router_types::PadId(7),
                number: "7".into(),
                net: Some(NetId(4)),
                position: Position {
                    x: Nm::from_nm(1_100_000),
                    y: Nm::from_nm(-550_000),
                },
                size: humming_router_types::Size {
                    width: Nm::from_nm(20_000),
                    height: Nm::from_nm(20_000),
                },
                shape: PadShape::Circle,
                rotation_millideg: 0,
                drill: None,
                attribute: PadAttribute::Smd,
                layers: vec![LayerId(0)],
            },
            Pad {
                id: humming_router_types::PadId(8),
                number: "8".into(),
                net: Some(NetId(4)),
                position: Position {
                    x: Nm::from_nm(1_100_000),
                    y: Nm::from_nm(550_000),
                },
                size: humming_router_types::Size {
                    width: Nm::from_nm(20_000),
                    height: Nm::from_nm(20_000),
                },
                shape: PadShape::Circle,
                rotation_millideg: 0,
                drill: None,
                attribute: PadAttribute::Smd,
                layers: vec![LayerId(0)],
            },
        ]);
        board
    }

    fn seeded_track(id: u64, net: NetId, start: (i64, i64), end: (i64, i64)) -> RouteItem {
        RouteItem::Track(Track {
            id: CopperItemId(id),
            net,
            layer: LayerId(0),
            start: Position {
                x: Nm::from_nm(start.0),
                y: Nm::from_nm(start.1),
            },
            end: Position {
                x: Nm::from_nm(end.0),
                y: Nm::from_nm(end.1),
            },
            width: Nm::from_nm(20_000),
            fixed: false,
        })
    }

    #[test]
    fn negotiated_pass_rips_up_a_blocker_within_budget() {
        let board = negotiation_board();
        let connections = build_ratsnest(&board).unwrap();
        let a = connections
            .iter()
            .find(|connection| connection.net == NetId(1))
            .unwrap();
        let b_index = connections
            .iter()
            .position(|connection| connection.net == NetId(2))
            .unwrap();
        let blocker = RouteItem::Track(Track {
            id: CopperItemId(1),
            net: a.net,
            layer: LayerId(0),
            start: Position {
                x: Nm::from_nm(600_000),
                y: Nm::from_nm(-50_000),
            },
            end: Position {
                x: Nm::from_nm(1_600_000),
                y: Nm::from_nm(-50_000),
            },
            width: Nm::from_nm(20_000),
            fixed: false,
        });
        let mut seed_board = board.clone();
        seed_board.existing_routes = vec![blocker.clone()];
        let seed = BoardSnapshot {
            board: seed_board,
            routes: vec![blocker],
            route_owners: BTreeMap::from([(CopperItemId(1), a.id)]),
            routed: BTreeSet::from([a.id]),
            next_id: 2,
            ripups: 0,
        };
        let mut memory = RipupMemory::default();

        let (result, snapshot) = route_pass(
            &board,
            &connections,
            &[LayerId(0)],
            &[b_index],
            PassSetup {
                pass: 2,
                seed: Some(seed),
                budget: 1,
            },
            &mut memory,
            &mut Noop,
        )
        .unwrap();

        assert_eq!(result.ripups, 1);
        assert_eq!(snapshot.ripups, 1);
        assert_eq!(memory.connection_count(a.net, a.id), 1);
        assert_eq!(
            result.unrouted,
            vec![a.id],
            "routes={:?} violations={:?}",
            result.routes,
            result.violations
        );
        assert!(!result.routes.is_empty());
        assert!(result
            .routes
            .iter()
            .all(|route| matches!(route, RouteItem::Track(track) if track.net == NetId(2))));
        assert!(result.violations.is_empty(), "{:?}", result.violations);
    }

    #[test]
    fn congestion_pricing_accounts_for_all_unrouted_connections() {
        let board = pricing_board();
        let connections = build_ratsnest(&board).unwrap();
        let connection = |net| {
            connections
                .iter()
                .find(|connection| connection.net == net)
                .unwrap()
                .clone()
        };
        let a = connection(NetId(1));
        let b = connection(NetId(2));
        let c = connection(NetId(3));
        let d = connection(NetId(4));
        let b_index = connections.iter().position(|item| item.id == b.id).unwrap();
        let c_index = connections.iter().position(|item| item.id == c.id).unwrap();
        let routes = vec![
            seeded_track(1, a.net, (800_000, -550_000), (800_000, 550_000)),
            seeded_track(2, d.net, (1_100_000, -50_000), (1_100_000, 50_000)),
            seeded_track(3, d.net, (1_250_000, -50_000), (1_250_000, 50_000)),
            seeded_track(4, d.net, (1_400_000, -50_000), (1_400_000, 50_000)),
        ];
        let mut seed_board = board.clone();
        seed_board.existing_routes = routes.clone();
        let seed = BoardSnapshot {
            board: seed_board,
            routes,
            route_owners: BTreeMap::from([
                (CopperItemId(1), a.id),
                (CopperItemId(2), d.id),
                (CopperItemId(3), d.id),
                (CopperItemId(4), d.id),
            ]),
            routed: BTreeSet::from([a.id, d.id]),
            next_id: 5,
            ripups: 0,
        };
        let mut memory = RipupMemory::default();

        let (result, _) = route_pass(
            &board,
            &connections,
            &[LayerId(0)],
            &[b_index, c_index],
            PassSetup {
                pass: 2,
                seed: Some(seed),
                budget: 1,
            },
            &mut memory,
            &mut Noop,
        )
        .unwrap();

        assert_eq!(result.ripups, 1);
        assert_eq!(memory.connection_count(a.net, a.id), 1);
        assert_eq!(memory.connection_count(d.net, d.id), 0);
    }

    #[test]
    fn congestion_aggregation_checks_cancellation_between_connections() {
        let board = pricing_board();
        let connections = build_ratsnest(&board).unwrap();
        let connection = |net| {
            connections
                .iter()
                .find(|connection| connection.net == net)
                .unwrap()
                .clone()
        };
        let a = connection(NetId(1));
        let b = connection(NetId(2));
        let c = connection(NetId(3));
        let d = connection(NetId(4));
        let b_index = connections.iter().position(|item| item.id == b.id).unwrap();
        let c_index = connections.iter().position(|item| item.id == c.id).unwrap();
        let routes = vec![
            seeded_track(1, a.net, (800_000, -550_000), (800_000, 550_000)),
            seeded_track(2, d.net, (1_100_000, -50_000), (1_100_000, 50_000)),
            seeded_track(3, d.net, (1_250_000, -50_000), (1_250_000, 50_000)),
            seeded_track(4, d.net, (1_400_000, -50_000), (1_400_000, 50_000)),
        ];
        let mut seed_board = board.clone();
        seed_board.existing_routes = routes.clone();
        let seed = BoardSnapshot {
            board: seed_board,
            routes,
            route_owners: BTreeMap::from([
                (CopperItemId(1), a.id),
                (CopperItemId(2), d.id),
                (CopperItemId(3), d.id),
                (CopperItemId(4), d.id),
            ]),
            routed: BTreeSet::from([a.id, d.id]),
            next_id: 5,
            ripups: 0,
        };
        let mut memory = RipupMemory::default();
        let mut callbacks = CancelAfter {
            checks: Cell::new(0),
            limit: 2,
        };

        let result = route_pass(
            &board,
            &connections,
            &[LayerId(0)],
            &[b_index, c_index],
            PassSetup {
                pass: 2,
                seed: Some(seed),
                budget: 1,
            },
            &mut memory,
            &mut callbacks,
        );

        assert!(matches!(result, Err(RouterError::Cancelled)));
        assert_eq!(memory.connection_count(a.net, a.id), 0);
    }

    #[test]
    fn repeated_ping_pong_is_bounded() {
        let board = crossing_board(false);
        let connections = build_ratsnest(&board).unwrap();
        let a = connections
            .iter()
            .find(|connection| connection.net == NetId(1))
            .unwrap();
        let b = connections
            .iter()
            .find(|connection| connection.net == NetId(2))
            .unwrap();
        let b_index = connections
            .iter()
            .position(|connection| connection.id == b.id)
            .unwrap();
        let blocker = RouteItem::Track(Track {
            id: CopperItemId(1),
            net: a.net,
            layer: LayerId(0),
            start: Position {
                x: Nm::from_nm(600_000),
                y: Nm::ZERO,
            },
            end: Position {
                x: Nm::from_nm(1_600_000),
                y: Nm::ZERO,
            },
            width: Nm::from_nm(20_000),
            fixed: false,
        });
        let mut seed_board = board.clone();
        seed_board.existing_routes = vec![blocker.clone()];
        let seed = BoardSnapshot {
            board: seed_board,
            routes: vec![blocker],
            route_owners: BTreeMap::from([(CopperItemId(1), a.id)]),
            routed: BTreeSet::from([a.id]),
            next_id: 2,
            ripups: 0,
        };
        let mut memory = RipupMemory::default();

        let (result, _) = route_pass(
            &board,
            &connections,
            &[LayerId(0)],
            &[b_index],
            PassSetup {
                pass: 2,
                seed: Some(seed),
                budget: 10,
            },
            &mut memory,
            &mut Noop,
        )
        .unwrap();

        assert_eq!(result.ripups, 6);
        assert_eq!(memory.connection_count(a.net, a.id), 3);
        assert_eq!(memory.connection_count(b.net, b.id), 3);
        assert_eq!(result.unrouted, vec![b.id]);
        assert!(!result.routes.is_empty());
        assert!(result
            .routes
            .iter()
            .all(|route| matches!(route, RouteItem::Track(track) if track.net == a.net)));
        assert!(result.violations.is_empty(), "{:?}", result.violations);
    }

    #[test]
    fn second_pass_restores_best_snapshot_and_uses_the_growing_budget() {
        let board = crossing_board(true);
        let config = RouterConfig {
            passes: 2,
            ripup_budget: humming_router_types::RipupBudget {
                initial: 0,
                per_pass: 1,
                maximum: 1,
            },
            ..RouterConfig::default()
        };

        let result = route(&board, &config, &mut Noop).unwrap();

        assert_eq!(result.metrics.passes, 2);
        assert_eq!(result.metrics.routed, 2);
        assert_eq!(result.metrics.unrouted, 1);
        assert_eq!(result.metrics.ripups, 1);
        assert!(!result.routes.is_empty());
        assert!(result
            .routes
            .iter()
            .all(|route| { matches!(route, RouteItem::Track(track) if track.net != NetId(1)) }));
        assert!(result.violations.is_empty(), "{:?}", result.violations);
    }
}
