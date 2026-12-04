use humming_router_geometry::{
    clearance_ok, shapes_intersect, Circle, Point, Rect, Segment, Shape, SpatialIndex,
};
use humming_router_types::{
    CopperItem, CopperItemId, LayerId, NetId, Nm, Pad, PadShape, Position, RouteItem, RouterError,
    RoutingBoard, Severity, Track, Via, ViaKind, ViaStack, Violation, ViolationKind,
    DEFAULT_EDGE_CLEARANCE,
};
use std::collections::BTreeSet;

const SPATIAL_VALIDATION_THRESHOLD: usize = 32;

fn point(position: Position) -> Point {
    Point::new(position.x, position.y)
}

pub(crate) fn pad_shape(pad: &Pad) -> Shape {
    match pad.shape {
        PadShape::Circle => Shape::Circle(Circle::new(
            point(pad.position),
            Nm::from_nm(pad.size.width.as_i64() / 2),
        )),
        _ => {
            let rotated = (pad.rotation_millideg / 1000).rem_euclid(180) == 90;
            let width = if rotated {
                pad.size.height
            } else {
                pad.size.width
            };
            let height = if rotated {
                pad.size.width
            } else {
                pad.size.height
            };
            Shape::Rect(Rect::new(
                Point::new(
                    Nm::from_nm(pad.position.x.as_i64() - width.as_i64() / 2),
                    Nm::from_nm(pad.position.y.as_i64() - height.as_i64() / 2),
                ),
                Point::new(
                    Nm::from_nm(pad.position.x.as_i64() + width.as_i64() / 2),
                    Nm::from_nm(pad.position.y.as_i64() + height.as_i64() / 2),
                ),
            ))
        }
    }
}

fn track_shape(track: &Track) -> Shape {
    Shape::Rect(
        Segment::new(point(track.start), point(track.end))
            .bounds()
            .expanded(Nm::from_nm(track.width.as_i64() / 2)),
    )
}

fn route_shape(route: &RouteItem, board: &RoutingBoard) -> Option<Shape> {
    match route {
        RouteItem::Track(track) => Some(track_shape(track)),
        RouteItem::Via(via) => board
            .vias
            .iter()
            .find(|stack| stack.id == via.stack)
            .map(|stack| {
                Shape::Circle(Circle::new(
                    point(via.position),
                    Nm::from_nm(stack.diameter.as_i64() / 2),
                ))
            }),
    }
}

fn route_layers(route: &RouteItem, board: &RoutingBoard) -> Option<Vec<LayerId>> {
    match route {
        RouteItem::Track(track) => Some(vec![track.layer]),
        RouteItem::Via(via) => board
            .vias
            .iter()
            .find(|stack| stack.id == via.stack)
            .map(|stack| stack.span.to_vec()),
    }
}

fn layers_overlap(a: &[LayerId], b: &[LayerId]) -> bool {
    a.iter().any(|layer| b.contains(layer))
}

fn route_net(route: &RouteItem) -> NetId {
    match route {
        RouteItem::Track(track) => track.net,
        RouteItem::Via(via) => via.net,
    }
}

fn route_id(route: &RouteItem) -> CopperItemId {
    match route {
        RouteItem::Track(track) => track.id,
        RouteItem::Via(via) => via.id,
    }
}

fn net_class(board: &RoutingBoard, net_id: NetId) -> Option<&humming_router_types::NetClass> {
    let net = board.nets.iter().find(|net| net.id == net_id)?;
    net.class
        .and_then(|id| board.classes.iter().find(|class| class.id == id))
        .or_else(|| board.classes.first())
}

fn net_clearance(board: &RoutingBoard, net: NetId) -> Nm {
    net_class(board, net)
        .map(|class| class.clearance.minimum)
        .unwrap_or(Nm::ZERO)
}

fn pairwise_clearance(board: &RoutingBoard, a: NetId, b: NetId) -> Nm {
    Nm::from_nm(
        net_clearance(board, a)
            .as_i64()
            .max(net_clearance(board, b).as_i64()),
    )
}

fn outline_bounds(board: &RoutingBoard) -> Option<Rect> {
    let mut segments = board.outline.segments.iter();
    let first = segments.next()?;
    let mut min = first.start;
    let mut max = first.start;
    for segment in std::iter::once(first).chain(segments) {
        for position in [segment.start, segment.end] {
            min.x = Nm::from_nm(min.x.as_i64().min(position.x.as_i64()));
            min.y = Nm::from_nm(min.y.as_i64().min(position.y.as_i64()));
            max.x = Nm::from_nm(max.x.as_i64().max(position.x.as_i64()));
            max.y = Nm::from_nm(max.y.as_i64().max(position.y.as_i64()));
        }
    }
    Some(Rect::from_min_max(
        Point::new(min.x, min.y),
        Point::new(max.x, max.y),
    ))
}

fn keepout_shape(segment: &humming_router_types::OutlineSegment) -> Shape {
    Shape::Rect(Segment::new(point(segment.start), point(segment.end)).bounds())
}

fn violation(
    kind: ViolationKind,
    item: CopperItemId,
    net: NetId,
    description: String,
) -> Violation {
    Violation {
        kind,
        severity: Severity::Error,
        item: Some(item),
        net: Some(net),
        description,
    }
}

fn simplify_path(path: &[Point]) -> Vec<Point> {
    let mut result = vec![path[0]];
    for point in path.iter().copied().skip(1) {
        if point == *result.last().unwrap() {
            continue;
        }
        if result.len() >= 2 {
            let a = result[result.len() - 2];
            let b = result[result.len() - 1];
            let abx = b.x.as_i64() as i128 - a.x.as_i64() as i128;
            let aby = b.y.as_i64() as i128 - a.y.as_i64() as i128;
            let bcx = point.x.as_i64() as i128 - b.x.as_i64() as i128;
            let bcy = point.y.as_i64() as i128 - b.y.as_i64() as i128;
            if abx * bcy == aby * bcx && abx * bcx + aby * bcy > 0 {
                *result.last_mut().unwrap() = point;
                continue;
            }
            if point == a {
                result.pop();
                continue;
            }
        }
        result.push(point);
    }
    result
}

pub fn insert_route(
    board: &RoutingBoard,
    path: &[Point],
    net: NetId,
    layer: LayerId,
    width: Nm,
    next_id: &mut u64,
) -> Result<Vec<RouteItem>, RouterError> {
    if !board.nets.iter().any(|candidate| candidate.id == net) {
        return Err(RouterError::InvalidBoard(format!("unknown net {}", net.0)));
    }
    if !board.layers.iter().any(|candidate| candidate.id == layer) {
        return Err(RouterError::InvalidBoard(format!(
            "unknown layer {}",
            layer.0
        )));
    }
    if width.as_i64() <= 0 {
        return Err(RouterError::InvalidRules(
            "track width must be positive".into(),
        ));
    }
    if path.is_empty() {
        return Err(RouterError::Geometry(
            "route path needs at least two distinct points".into(),
        ));
    }
    let path = simplify_path(path);
    if path.len() < 2 {
        return Err(RouterError::Geometry(
            "route path needs at least two distinct points".into(),
        ));
    }
    let mut routes = Vec::new();
    for pair in path.windows(2) {
        let start = pair[0];
        let end = pair[1];
        if start == end {
            return Err(RouterError::Geometry(
                "route path contains a zero-length segment".into(),
            ));
        }
        if start.x != end.x && start.y != end.y {
            return Err(RouterError::Geometry(
                "MVP routes must be orthogonal".into(),
            ));
        }
        routes.push(RouteItem::Track(Track {
            id: CopperItemId(*next_id),
            net,
            layer,
            start: Position {
                x: start.x,
                y: start.y,
            },
            end: Position { x: end.x, y: end.y },
            width,
            fixed: false,
        }));
        *next_id += 1;
    }
    Ok(routes)
}

pub(crate) fn validate_via_stack(
    board: &RoutingBoard,
    stack: &ViaStack,
) -> Result<(), RouterError> {
    let mut span = BTreeSet::new();
    if stack.span.len() < 2
        || !stack.span.iter().all(|layer| {
            board.layers.iter().any(|candidate| candidate.id == *layer) && span.insert(*layer)
        })
        || stack.diameter.as_i64() <= 0
        || stack.drill.as_i64() <= 0
        || stack.drill >= stack.diameter
    {
        return Err(RouterError::InvalidRules(format!(
            "via stack {} has an invalid span, drill, or diameter",
            stack.id.0
        )));
    }
    if stack.kind == ViaKind::Microvia {
        if stack.span.len() != 2 {
            return Err(RouterError::InvalidRules(format!(
                "microvia stack {} must span exactly two layers",
                stack.id.0
            )));
        }
        let mut layers = board
            .layers
            .iter()
            .map(|layer| (layer.index, layer.id))
            .collect::<Vec<_>>();
        layers.sort_by_key(|(index, _)| *index);
        let first = layers.iter().position(|(_, layer)| *layer == stack.span[0]);
        let second = layers.iter().position(|(_, layer)| *layer == stack.span[1]);
        if !first.is_some_and(|first| second.is_some_and(|second| first.abs_diff(second) == 1)) {
            return Err(RouterError::InvalidRules(format!(
                "microvia stack {} must span adjacent layers",
                stack.id.0
            )));
        }
        if !board.microvia_rules.iter().any(|rule| {
            rule.stack == stack.id
                && rule.from != rule.to
                && stack.span.contains(&rule.from)
                && stack.span.contains(&rule.to)
        }) {
            return Err(RouterError::InvalidRules(format!(
                "microvia stack {} requires a matching microvia rule",
                stack.id.0
            )));
        }
    }
    Ok(())
}

pub fn insert_via(
    board: &RoutingBoard,
    position: Position,
    net: NetId,
    stack: humming_router_types::ViaStackId,
    next_id: &mut u64,
) -> Result<RouteItem, RouterError> {
    let candidate = board
        .vias
        .iter()
        .find(|candidate| candidate.id == stack)
        .ok_or_else(|| RouterError::InvalidBoard(format!("unknown via stack {}", stack.0)))?;
    validate_via_stack(board, candidate)?;
    let route = RouteItem::Via(Via {
        id: CopperItemId(*next_id),
        net,
        position,
        stack,
        fixed: false,
    });
    *next_id += 1;
    Ok(route)
}

pub fn conflicting_route_ids(board: &RoutingBoard, routes: &[RouteItem]) -> BTreeSet<CopperItemId> {
    let mut conflicts = BTreeSet::new();
    for route in routes {
        let net = route_net(route);
        let Some(shape) = route_shape(route, board) else {
            continue;
        };
        let Some(layers) = route_layers(route, board) else {
            continue;
        };
        for existing in &board.existing_routes {
            let existing_net = route_net(existing);
            if existing_net == net {
                continue;
            }
            let Some(existing_layers) = route_layers(existing, board) else {
                continue;
            };
            if !layers_overlap(&layers, &existing_layers) {
                continue;
            }
            let Some(existing_shape) = route_shape(existing, board) else {
                continue;
            };
            let clearance = pairwise_clearance(board, net, existing_net);
            if shapes_intersect(&shape, &existing_shape)
                || !clearance_ok(&shape, &existing_shape, clearance)
            {
                conflicts.insert(route_id(existing));
            }
        }
    }
    conflicts
}

pub fn validate_routes(board: &RoutingBoard, routes: &[RouteItem]) -> Vec<Violation> {
    let mut violations = Vec::new();
    let bounds = outline_bounds(board);
    struct IndexedObstacle {
        /// `None` for copper on no net (an NC pin, a mounting pad): every route conflicts with it.
        net: Option<NetId>,
        shape: Shape,
        layers: Vec<LayerId>,
        source: &'static str,
    }
    let negative_clearance = board
        .classes
        .iter()
        .any(|class| class.clearance.minimum.as_i64() < 0);
    let use_spatial = !negative_clearance
        && board.pads.len() + board.fixed_copper.len() + board.existing_routes.len()
            >= SPATIAL_VALIDATION_THRESHOLD;
    let mut spatial = SpatialIndex::new();
    let mut obstacles = Vec::new();
    let mut insert_obstacle =
        |net: Option<NetId>, shape: Shape, layers: Vec<LayerId>, source: &'static str| {
            let id = obstacles.len() as u64;
            if use_spatial {
                spatial.insert(id, shape.bounds());
            }
            obstacles.push(IndexedObstacle {
                net,
                shape,
                layers,
                source,
            });
        };
    for pad in &board.pads {
        let source = if pad.net.is_some() {
            "pad"
        } else {
            "a pad on no net"
        };
        insert_obstacle(pad.net, pad_shape(pad), pad.layers.clone(), source);
    }
    for item in &board.fixed_copper {
        match item {
            CopperItem::Track(track) => {
                insert_obstacle(
                    Some(track.net),
                    track_shape(track),
                    vec![track.layer],
                    "existing copper",
                );
            }
            CopperItem::Via(via) => {
                if let Some(stack) = board.vias.iter().find(|stack| stack.id == via.stack) {
                    insert_obstacle(
                        Some(via.net),
                        Shape::Circle(Circle::new(
                            point(via.position),
                            Nm::from_nm(stack.diameter.as_i64() / 2),
                        )),
                        stack.span.to_vec(),
                        "existing copper",
                    );
                }
            }
        }
    }
    for route in &board.existing_routes {
        if let Some(shape) = route_shape(route, board) {
            if let Some(layers) = route_layers(route, board) {
                insert_obstacle(Some(route_net(route)), shape, layers, "existing copper");
            }
        }
    }
    drop(insert_obstacle);
    let max_clearance = if negative_clearance {
        Nm::from_nm(i64::MAX)
    } else {
        board
            .classes
            .iter()
            .map(|class| class.clearance.minimum)
            .fold(Nm::ZERO, Nm::max)
    };
    let mut candidate_ids = Vec::new();
    for route in routes {
        let net = route_net(route);
        let item = route_id(route);
        let Some(shape) = route_shape(route, board) else {
            violations.push(violation(
                ViolationKind::RuleViolation,
                item,
                net,
                "route references an unknown via stack".into(),
            ));
            continue;
        };
        let Some(layers) = route_layers(route, board) else {
            violations.push(violation(
                ViolationKind::RuleViolation,
                item,
                net,
                "route references an unknown via stack".into(),
            ));
            continue;
        };
        if let RouteItem::Via(via) = route {
            if let Some(stack) = board.vias.iter().find(|stack| stack.id == via.stack) {
                if let Err(error) = validate_via_stack(board, stack) {
                    violations.push(violation(
                        ViolationKind::RuleViolation,
                        item,
                        net,
                        error.to_string(),
                    ));
                    continue;
                }
            }
        }
        let class = net_class(board, net);
        let clearance = class
            .map(|class| class.clearance.minimum)
            .unwrap_or(Nm::ZERO);
        if let RouteItem::Track(track) = route {
            if let Some(class) = class {
                if track.width < class.width.minimum {
                    violations.push(violation(
                        ViolationKind::RuleViolation,
                        item,
                        net,
                        format!(
                            "track width {} is below minimum {}",
                            track.width.as_i64(),
                            class.width.minimum.as_i64()
                        ),
                    ));
                }
            }
        }
        if let Some(bounds) = bounds {
            let inset = bounds.expanded(Nm::from_nm(
                -clearance.as_i64().max(DEFAULT_EDGE_CLEARANCE.as_i64()),
            ));
            let route_bounds = shape.bounds();
            if route_bounds.min.x < inset.min.x
                || route_bounds.min.y < inset.min.y
                || route_bounds.max.x > inset.max.x
                || route_bounds.max.y > inset.max.y
            {
                violations.push(violation(
                    ViolationKind::EdgeClearance,
                    item,
                    net,
                    "route violates board edge clearance".into(),
                ));
            }
        }
        for keepout in &board.keepouts {
            let allows = match route {
                RouteItem::Track(_) => keepout.allow_tracks,
                RouteItem::Via(_) => keepout.allow_vias,
            };
            if allows {
                continue;
            }
            if layers_overlap(&layers, &keepout.layers)
                && keepout
                    .segments
                    .iter()
                    .any(|segment| shapes_intersect(&shape, &keepout_shape(segment)))
            {
                violations.push(violation(
                    ViolationKind::RuleViolation,
                    item,
                    net,
                    "route enters a keepout".into(),
                ));
            }
        }

        for layer in &layers {
            let zone_obstacles =
                crate::zones::zone_obstacles(board, net, *layer, Nm::ZERO, clearance);
            let zone_obstacles = match zone_obstacles {
                Ok(obstacles) => obstacles,
                Err(error) => {
                    violations.push(violation(
                        ViolationKind::RuleViolation,
                        item,
                        net,
                        format!("invalid zone configuration: {error}"),
                    ));
                    continue;
                }
            };
            for obstacle in zone_obstacles {
                if shapes_intersect(&shape, &obstacle.original) {
                    violations.push(violation(
                        ViolationKind::RuleViolation,
                        item,
                        net,
                        format!("route enters a blocking zone on layer {layer:?}"),
                    ));
                } else if !clearance_ok(&shape, &obstacle.original, obstacle.clearance) {
                    violations.push(violation(
                        ViolationKind::Clearance,
                        item,
                        net,
                        format!("route violates plane clearance on layer {layer:?}"),
                    ));
                }
            }
        }

        let mut check_obstacle = |obstacle: &IndexedObstacle| {
            if obstacle.net == Some(net) || !layers_overlap(&layers, &obstacle.layers) {
                return;
            }
            // Copper on no net has no class of its own, so the route's own clearance applies.
            let clearance = match obstacle.net {
                Some(other) => pairwise_clearance(board, net, other),
                None => clearance,
            };
            if shapes_intersect(&shape, &obstacle.shape) {
                violations.push(violation(
                    ViolationKind::Short,
                    item,
                    net,
                    format!("route shorts another net at {}", obstacle.source),
                ));
            } else if !clearance_ok(&shape, &obstacle.shape, clearance) {
                violations.push(violation(
                    ViolationKind::Clearance,
                    item,
                    net,
                    format!("route violates clearance at {}", obstacle.source),
                ));
            }
        };
        if use_spatial {
            spatial.query_rect_into(shape.bounds().expanded(max_clearance), &mut candidate_ids);
            for id in &candidate_ids {
                if let Some(obstacle) = obstacles.get(*id as usize) {
                    check_obstacle(obstacle);
                }
            }
        } else {
            for obstacle in &obstacles {
                check_obstacle(obstacle);
            }
        }
        drop(check_obstacle);
        let id = obstacles.len() as u64;
        if use_spatial {
            spatial.insert(id, shape.bounds());
        }
        obstacles.push(IndexedObstacle {
            net: Some(net),
            shape,
            layers,
            source: "another inserted route",
        });
    }
    violations.sort_by(|a, b| {
        a.item
            .cmp(&b.item)
            .then_with(|| a.net.cmp(&b.net))
            .then_with(|| a.description.cmp(&b.description))
    });
    violations
}
