use humming_router_types::{
    CopperItem, CopperItemId, LayerId, NetClass, NetClassId, NetId, Nm, Pad, PadAttribute, PadId,
    Position, RouteItem, RouterError, RoutingBoard, RuleClearance, RuleWidth, Track, Via,
    ViaStackId,
};
use std::collections::BTreeMap;

pub use crate::layers::Direction;

const MIN_FANOUT_PADS: usize = 8;
const MIN_TRACK_WIDTH: i64 = 100_000;
const DEFAULT_FANOUT_CLEARANCE: i64 = 150_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FanoutConfig {
    pub escape_length: Nm,
    pub width: Nm,
    pub clearance: Nm,
    pub target_layer: Option<LayerId>,
    pub via_stack: Option<ViaStackId>,
}

impl Default for FanoutConfig {
    fn default() -> Self {
        Self {
            escape_length: Nm::from_nm(750_000),
            width: Nm::from_nm(100_000),
            clearance: Nm::from_nm(150_000),
            target_layer: None,
            via_stack: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FanoutCluster {
    pub pads: Vec<PadId>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FanoutAssignment {
    pub pad: PadId,
    pub net: NetId,
    pub direction: Direction,
    pub layer: LayerId,
    pub target_layer: LayerId,
    pub via: ViaStackId,
    pub exit: Position,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FanoutPlan {
    pub routes: Vec<RouteItem>,
    pub vias: Vec<RouteItem>,
    pub assignments: Vec<FanoutAssignment>,
}

fn direction_offset(direction: Direction, length: Nm) -> (i64, i64) {
    let length = length.as_i64();
    match direction {
        Direction::East => (length, 0),
        Direction::West => (-length, 0),
        Direction::North => (0, length),
        Direction::South => (0, -length),
    }
}

fn escape_direction(pad: &Pad, min_x: Nm, max_x: Nm, min_y: Nm, max_y: Nm) -> Direction {
    if pad.position.y == max_y {
        return Direction::North;
    }
    if pad.position.y == min_y {
        return Direction::South;
    }
    if pad.position.x == min_x {
        return Direction::West;
    }
    if pad.position.x == max_x {
        return Direction::East;
    }
    let mut directions = [
        (Direction::East, max_x.as_i64() - pad.position.x.as_i64()),
        (Direction::West, pad.position.x.as_i64() - min_x.as_i64()),
        (Direction::North, max_y.as_i64() - pad.position.y.as_i64()),
        (Direction::South, pad.position.y.as_i64() - min_y.as_i64()),
    ];
    directions.sort_by_key(|(direction, distance)| (*distance, *direction));
    directions[0].0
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

fn net_clearance(board: &RoutingBoard, net: NetId) -> Nm {
    board
        .nets
        .iter()
        .find(|candidate| candidate.id == net)
        .and_then(|net| net.class)
        .and_then(|class| board.classes.iter().find(|candidate| candidate.id == class))
        .or_else(|| board.classes.first())
        .map(|class| class.clearance.minimum)
        .unwrap_or(Nm::from_nm(DEFAULT_FANOUT_CLEARANCE))
}

fn point_on_track(point: Position, track: &Track) -> bool {
    if track.start == track.end {
        return point == track.start;
    }
    let abx = track.end.x.as_i64() as i128 - track.start.x.as_i64() as i128;
    let aby = track.end.y.as_i64() as i128 - track.start.y.as_i64() as i128;
    let apx = point.x.as_i64() as i128 - track.start.x.as_i64() as i128;
    let apy = point.y.as_i64() as i128 - track.start.y.as_i64() as i128;
    abx * apy == aby * apx
        && abx * apx + aby * apy >= 0
        && abx * apx + aby * apy <= abx * abx + aby * aby
}

fn pad_escaped(board: &RoutingBoard, pad: &Pad) -> bool {
    for route in &board.existing_routes {
        if match route {
            RouteItem::Track(track) => {
                track.net == pad.net.unwrap()
                    && pad.layers.contains(&track.layer)
                    && point_on_track(pad.position, track)
            }
            RouteItem::Via(via) => {
                via.net == pad.net.unwrap()
                    && via.position == pad.position
                    && pad.layers.iter().any(|layer| {
                        board
                            .vias
                            .iter()
                            .find(|stack| stack.id == via.stack)
                            .is_some_and(|stack| stack.span.contains(layer))
                    })
            }
        } {
            return true;
        }
    }
    for copper in &board.fixed_copper {
        let escaped = match copper {
            CopperItem::Track(track) => {
                track.net == pad.net.unwrap()
                    && pad.layers.contains(&track.layer)
                    && point_on_track(pad.position, track)
            }
            CopperItem::Via(via) => {
                via.net == pad.net.unwrap()
                    && via.position == pad.position
                    && pad.layers.iter().any(|layer| {
                        board
                            .vias
                            .iter()
                            .find(|stack| stack.id == via.stack)
                            .is_some_and(|stack| stack.span.contains(layer))
                    })
            }
        };
        if escaped {
            return true;
        }
    }
    false
}

pub fn fanout_clusters(board: &RoutingBoard) -> Vec<FanoutCluster> {
    let layers = signal_layers(board);
    let mut pads = board
        .pads
        .iter()
        .filter(|pad| {
            pad.net.is_some()
                && pad.attribute == PadAttribute::Smd
                && pad.layers.iter().any(|layer| layers.contains(layer))
        })
        .collect::<Vec<_>>();
    pads.sort_by_key(|pad| pad.id);
    let mut parent = (0..pads.len()).collect::<Vec<_>>();
    fn root(parent: &mut [usize], value: usize) -> usize {
        if parent[value] != value {
            let root = root(parent, parent[value]);
            parent[value] = root;
        }
        parent[value]
    }
    for a in 0..pads.len() {
        for b in a + 1..pads.len() {
            if !pads[a]
                .layers
                .iter()
                .any(|layer| pads[b].layers.contains(layer))
            {
                continue;
            }
            let half_a = pads[a]
                .size
                .width
                .as_i64()
                .max(pads[a].size.height.as_i64())
                / 2;
            let half_b = pads[b]
                .size
                .width
                .as_i64()
                .max(pads[b].size.height.as_i64())
                / 2;
            let clearance = net_clearance(board, pads[a].net.unwrap())
                .as_i64()
                .max(net_clearance(board, pads[b].net.unwrap()).as_i64());
            let dx = pads[a].position.x.as_i64() as i128 - pads[b].position.x.as_i64() as i128;
            let dy = pads[a].position.y.as_i64() as i128 - pads[b].position.y.as_i64() as i128;
            if dx.abs() + dy.abs() <= (half_a + half_b + clearance + MIN_TRACK_WIDTH) as i128 {
                let a = root(&mut parent, a);
                let b = root(&mut parent, b);
                parent[b] = a;
            }
        }
    }
    let mut clusters = BTreeMap::<usize, Vec<PadId>>::new();
    for (index, pad) in pads.iter().enumerate() {
        clusters
            .entry(root(&mut parent, index))
            .or_default()
            .push(pad.id);
    }
    let mut clusters = clusters
        .into_values()
        .filter(|pads| pads.len() >= MIN_FANOUT_PADS)
        .map(|mut pads| {
            pads.sort_by_key(|pad| pad.0);
            FanoutCluster { pads }
        })
        .collect::<Vec<_>>();
    clusters.sort_by_key(|cluster| cluster.pads.first().copied());
    clusters
}

pub fn fanout_required(board: &RoutingBoard) -> bool {
    fanout_clusters(board).iter().any(|cluster| {
        cluster.pads.iter().any(|id| {
            board
                .pads
                .iter()
                .find(|pad| pad.id == *id)
                .is_some_and(|pad| !pad_escaped(board, pad))
        })
    })
}

fn class_via(board: &RoutingBoard, net: NetId) -> Result<Option<ViaStackId>, RouterError> {
    let Some(class_id) = board
        .nets
        .iter()
        .find(|candidate| candidate.id == net)
        .and_then(|net| net.class)
    else {
        return Ok(None);
    };
    let class = board
        .classes
        .iter()
        .find(|class| class.id == class_id)
        .ok_or_else(|| RouterError::InvalidBoard(format!("unknown net class {}", class_id.0)))?;
    if let Some(id) = class.via {
        if !board.vias.iter().any(|stack| stack.id == id) {
            return Err(RouterError::InvalidBoard(format!(
                "unknown class via stack {}",
                id.0
            )));
        }
    }
    Ok(class.via)
}

fn compatible_stacks(
    board: &RoutingBoard,
    net: NetId,
    source: LayerId,
    target: LayerId,
    config: &FanoutConfig,
) -> Result<Vec<ViaStackId>, RouterError> {
    let compatible = |stack: &humming_router_types::ViaStack| {
        stack.span.contains(&source)
            && stack.span.contains(&target)
            && stack.diameter.as_i64() > 0
            && stack.drill.as_i64() > 0
            && stack.drill < stack.diameter
            && crate::layers::microvia_rule_allows(board, stack, &[source, target])
    };
    if let Some(id) = config.via_stack {
        let stack = board
            .vias
            .iter()
            .find(|stack| stack.id == id)
            .ok_or_else(|| RouterError::InvalidBoard(format!("unknown via stack {}", id.0)))?;
        if !compatible(stack) {
            return Ok(Vec::new());
        }
        return Ok(vec![id]);
    }
    let class_via = class_via(board, net)?;
    let mut stacks = board
        .vias
        .iter()
        .filter(|stack| compatible(stack))
        .map(|stack| (stack.id, stack.diameter, stack.drill))
        .collect::<Vec<_>>();
    stacks.sort_by(|a, b| {
        (class_via != Some(a.0))
            .cmp(&(class_via != Some(b.0)))
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.cmp(&b.2))
            .then_with(|| a.0.cmp(&b.0))
    });
    Ok(stacks.into_iter().map(|(id, _, _)| id).collect())
}

fn reachable_targets(board: &RoutingBoard, source: LayerId, config: &FanoutConfig) -> Vec<LayerId> {
    let layers = signal_layers(board);
    if let Some(target) = config.target_layer {
        return if layers.contains(&target) && target != source {
            vec![target]
        } else {
            Vec::new()
        };
    }
    let source_index = layers
        .iter()
        .position(|layer| *layer == source)
        .unwrap_or(0);
    let mut targets = layers
        .into_iter()
        .filter(|layer| *layer != source)
        .collect::<Vec<_>>();
    targets.sort_by_key(|target| {
        let index = layers_index(board, *target);
        (index.abs_diff(source_index), target.0)
    });
    targets
}

fn layers_index(board: &RoutingBoard, target: LayerId) -> usize {
    signal_layers(board)
        .iter()
        .position(|layer| *layer == target)
        .unwrap_or(0)
}

fn validation_board(board: &RoutingBoard, config: &FanoutConfig) -> RoutingBoard {
    let mut validation_board = board.clone();
    if validation_board.classes.is_empty() {
        validation_board.classes.push(NetClass {
            id: NetClassId(1),
            name: "fanout".into(),
            nets: board.nets.iter().map(|net| net.id).collect(),
            width: RuleWidth {
                minimum: config.width,
                preferred: config.width,
                maximum: None,
            },
            clearance: RuleClearance {
                minimum: config.clearance,
                preferred: config.clearance,
            },
            via: config.via_stack,
            attributes: BTreeMap::new(),
        });
    } else {
        for class in &mut validation_board.classes {
            class.clearance.minimum = Nm::from_nm(
                class
                    .clearance
                    .minimum
                    .as_i64()
                    .max(config.clearance.as_i64()),
            );
            class.clearance.preferred = Nm::from_nm(
                class
                    .clearance
                    .preferred
                    .as_i64()
                    .max(config.clearance.as_i64()),
            );
        }
    }
    validation_board
}

pub fn plan_fanout(board: &RoutingBoard, config: &FanoutConfig) -> Result<FanoutPlan, RouterError> {
    if config.escape_length.as_i64() <= 0
        || config.width.as_i64() <= 0
        || config.clearance.as_i64() < 0
    {
        return Err(RouterError::InvalidRules(
            "fanout length and width must be positive and clearance non-negative".into(),
        ));
    }
    let layers = signal_layers(board);
    let mut plan = FanoutPlan {
        routes: Vec::new(),
        vias: Vec::new(),
        assignments: Vec::new(),
    };
    let mut validation_board = validation_board(board, config);

    for cluster in fanout_clusters(board) {
        let cluster_pads = cluster
            .pads
            .iter()
            .filter_map(|id| board.pads.iter().find(|pad| pad.id == *id))
            .collect::<Vec<_>>();
        let min_x = cluster_pads.iter().map(|pad| pad.position.x).min().unwrap();
        let max_x = cluster_pads.iter().map(|pad| pad.position.x).max().unwrap();
        let min_y = cluster_pads.iter().map(|pad| pad.position.y).min().unwrap();
        let max_y = cluster_pads.iter().map(|pad| pad.position.y).max().unwrap();
        for pad in cluster_pads {
            if pad_escaped(board, pad) {
                continue;
            }
            let net = pad.net.unwrap();
            let mut pad_layers = pad.layers.clone();
            pad_layers.sort_by_key(|layer| layer.0);
            let source = pad_layers
                .iter()
                .copied()
                .find(|layer| layers.contains(layer))
                .ok_or_else(|| {
                    RouterError::InvalidBoard("fanout pad has no signal layer".into())
                })?;
            let mut selected = None;
            let mut saw_compatible_stack = false;
            for target in reachable_targets(board, source, config) {
                let stacks = compatible_stacks(board, net, source, target, config)?;
                if stacks.is_empty() {
                    continue;
                }
                saw_compatible_stack = true;
                let mut directions = [
                    Direction::East,
                    Direction::West,
                    Direction::North,
                    Direction::South,
                ];
                let preferred = escape_direction(pad, min_x, max_x, min_y, max_y);
                directions.sort_by_key(|direction| (*direction != preferred, *direction));
                for direction in directions {
                    let (dx, dy) = direction_offset(direction, config.escape_length);
                    let exit = Position {
                        x: Nm::from_nm(pad.position.x.as_i64() + dx),
                        y: Nm::from_nm(pad.position.y.as_i64() + dy),
                    };
                    let track = RouteItem::Track(Track {
                        id: CopperItemId(0),
                        net,
                        layer: source,
                        start: pad.position,
                        end: exit,
                        width: config.width,
                        fixed: true,
                    });
                    for stack in &stacks {
                        let via = RouteItem::Via(Via {
                            id: CopperItemId(0),
                            net,
                            position: exit,
                            stack: *stack,
                            fixed: true,
                        });
                        let candidate = vec![track.clone(), via.clone()];
                        if crate::route_insert::validate_routes(&validation_board, &candidate)
                            .is_empty()
                        {
                            selected = Some((target, direction, exit, track, via, *stack));
                            break;
                        }
                    }
                    if selected.is_some() {
                        break;
                    }
                }
                if selected.is_some() {
                    break;
                }
            }
            let Some((target, direction, exit, track, via, stack)) = selected else {
                if !saw_compatible_stack {
                    return Err(RouterError::InvalidRules(format!(
                        "no via stack satisfies the layer and microvia rules for pad {}",
                        pad.id.0
                    )));
                }
                return Err(RouterError::Geometry(format!(
                    "unable to escape pad {} on net {}",
                    pad.id.0, net.0
                )));
            };
            validation_board.existing_routes.push(track.clone());
            validation_board.existing_routes.push(via.clone());
            plan.routes.push(track);
            plan.vias.push(via);
            plan.assignments.push(FanoutAssignment {
                pad: pad.id,
                net,
                direction,
                layer: source,
                target_layer: target,
                via: stack,
                exit,
            });
        }
    }
    for (index, route) in plan.routes.iter_mut().enumerate() {
        let id = CopperItemId(index as u64 + 1);
        if let RouteItem::Track(track) = route {
            track.id = id;
        }
    }
    let offset = plan.routes.len() as u64;
    for (index, route) in plan.vias.iter_mut().enumerate() {
        let id = CopperItemId(offset + index as u64 + 1);
        if let RouteItem::Via(via) = route {
            via.id = id;
        }
    }
    Ok(plan)
}

pub fn insert_fanout(
    board: &RoutingBoard,
    plan: &FanoutPlan,
    next_id: &mut u64,
) -> Result<Vec<RouteItem>, RouterError> {
    let mut routes = plan
        .routes
        .iter()
        .chain(plan.vias.iter())
        .cloned()
        .collect::<Vec<_>>();
    for route in &mut routes {
        let id = CopperItemId(*next_id);
        *next_id = next_id
            .checked_add(1)
            .ok_or_else(|| RouterError::Geometry("route id overflow".into()))?;
        match route {
            RouteItem::Track(track) => {
                track.id = id;
                track.fixed = true;
            }
            RouteItem::Via(via) => {
                via.id = id;
                via.fixed = true;
            }
        }
    }
    if !crate::route_insert::validate_routes(board, &routes).is_empty() {
        return Err(RouterError::Validation(
            "fanout insertion would create DRC violations".into(),
        ));
    }
    Ok(routes)
}
