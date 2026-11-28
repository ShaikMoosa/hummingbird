use humming_router_geometry::{
    clearance_ok, shapes_intersect, Circle, Point, Rect, Segment, Shape,
};
use humming_router_types::{
    CopperItem, CopperItemId, LayerId, NetId, Nm, Pad, PadShape, Position, RouteItem, RouterError,
    RoutingBoard, Severity, Track, Via, Violation, ViolationKind,
};

fn point(position: Position) -> Point {
    Point::new(position.x, position.y)
}

fn pad_shape(pad: &Pad) -> Shape {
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
    if path.len() < 2 {
        return Err(RouterError::Geometry(
            "route path needs at least two points".into(),
        ));
    }
    let mut routes = Vec::new();
    for (start, end) in path.iter().copied().zip(path.iter().copied().skip(1)) {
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

pub fn insert_via(
    board: &RoutingBoard,
    position: Position,
    net: NetId,
    stack: humming_router_types::ViaStackId,
    next_id: &mut u64,
) -> Result<RouteItem, RouterError> {
    if !board.vias.iter().any(|candidate| candidate.id == stack) {
        return Err(RouterError::InvalidBoard(format!(
            "unknown via stack {}",
            stack.0
        )));
    }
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

pub fn validate_routes(board: &RoutingBoard, routes: &[RouteItem]) -> Vec<Violation> {
    let mut violations = Vec::new();
    let bounds = outline_bounds(board);
    let mut existing = Vec::new();
    for item in &board.fixed_copper {
        match item {
            CopperItem::Track(track) => existing.push((track.net, track_shape(track))),
            CopperItem::Via(via) => {
                if let Some(stack) = board.vias.iter().find(|stack| stack.id == via.stack) {
                    existing.push((
                        via.net,
                        Shape::Circle(Circle::new(
                            point(via.position),
                            Nm::from_nm(stack.diameter.as_i64() / 2),
                        )),
                    ));
                }
            }
        }
    }
    for route in &board.existing_routes {
        if let Some(shape) = route_shape(route, board) {
            existing.push((route_net(route), shape));
        }
    }

    let mut accepted: Vec<(NetId, Shape)> = Vec::new();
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
            let inset = bounds.expanded(Nm::from_nm(-clearance.as_i64()));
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
            let route_layer = match route {
                RouteItem::Track(track) => Some(track.layer),
                RouteItem::Via(via) => board
                    .vias
                    .iter()
                    .find(|stack| stack.id == via.stack)
                    .and_then(|stack| stack.span.first().copied()),
            };
            if route_layer.is_some_and(|layer| keepout.layers.contains(&layer))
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

        let mut check = |other_net: NetId, other_shape: &Shape, source: &str| {
            if other_net == net {
                return;
            }
            if shapes_intersect(&shape, other_shape) {
                violations.push(violation(
                    ViolationKind::Short,
                    item,
                    net,
                    format!("route shorts another net at {source}"),
                ));
            } else if !clearance_ok(&shape, other_shape, clearance) {
                violations.push(violation(
                    ViolationKind::Clearance,
                    item,
                    net,
                    format!("route violates clearance at {source}"),
                ));
            }
        };
        for pad in &board.pads {
            if let Some(pad_net) = pad.net {
                check(pad_net, &pad_shape(pad), "pad");
            }
        }
        for (other_net, other_shape) in &existing {
            check(*other_net, other_shape, "existing copper");
        }
        for (other_net, other_shape) in &accepted {
            check(*other_net, other_shape, "another inserted route");
        }
        accepted.push((net, shape));
    }
    violations.sort_by(|a, b| {
        a.item
            .cmp(&b.item)
            .then_with(|| a.net.cmp(&b.net))
            .then_with(|| a.description.cmp(&b.description))
    });
    violations
}
