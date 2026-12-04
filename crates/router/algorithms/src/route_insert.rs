use humming_router_geometry::{
    clearance_ok, point_in_shape, shapes_intersect, Circle, Point, Polygon, Rect, Segment, Shape,
    SpatialIndex,
};
use humming_router_types::{
    CopperItem, CopperItemId, Keepout, LayerId, NetId, Nm, OutlineSegment, Pad, PadShape, Position,
    RouteItem, RouterError, RoutingBoard, Severity, Track, Via, ViaKind, ViaStack, Violation,
    ViolationKind, DEFAULT_EDGE_CLEARANCE,
};
use std::collections::BTreeSet;

const SPATIAL_VALIDATION_THRESHOLD: usize = 32;

fn point(position: Position) -> Point {
    Point::new(position.x, position.y)
}

pub(crate) fn pad_shape(pad: &Pad) -> Shape {
    pad_shape_grown(pad, Nm::ZERO)
}

/// A pad's copper grown by `margin` on every side; the one pad geometry search and validation share.
/// Circles are exact. Any other shape is treated as its rectangle (oval and rounded-rect corners are
/// covered, so this is conservative): exact axis-aligned for multiples of 90 degrees, and a rotated
/// rectangle, rounded outward, for any other angle.
pub(crate) fn pad_shape_grown(pad: &Pad, margin: Nm) -> Shape {
    let margin = margin.as_i64();
    if pad.shape == PadShape::Circle {
        return Shape::Circle(Circle::new(
            point(pad.position),
            Nm::from_nm(pad.size.width.as_i64() / 2 + margin),
        ));
    }
    let rotation = pad.rotation_millideg.rem_euclid(360_000);
    let (cx, cy) = (pad.position.x.as_i64(), pad.position.y.as_i64());
    if rotation % 90_000 == 0 {
        let quarter_turn = rotation % 180_000 == 90_000;
        let (width, height) = if quarter_turn {
            (pad.size.height, pad.size.width)
        } else {
            (pad.size.width, pad.size.height)
        };
        return Shape::Rect(
            Rect::new(
                Point::new(
                    Nm::from_nm(cx - width.as_i64() / 2),
                    Nm::from_nm(cy - height.as_i64() / 2),
                ),
                Point::new(
                    Nm::from_nm(cx + width.as_i64() / 2),
                    Nm::from_nm(cy + height.as_i64() / 2),
                ),
            )
            .expanded(Nm::from_nm(margin)),
        );
    }
    let angle = (rotation as f64 / 1000.0).to_radians();
    let (sin, cos) = angle.sin_cos();
    let half_width = (pad.size.width.as_i64() / 2 + margin) as f64;
    let half_height = (pad.size.height.as_i64() / 2 + margin) as f64;
    let outward = |value: f64| {
        (if value < 0.0 {
            value.floor()
        } else {
            value.ceil()
        }) as i64
    };
    let corner = |x: f64, y: f64| {
        Point::new(
            Nm::from_nm(cx + outward(x * cos - y * sin)),
            Nm::from_nm(cy + outward(x * sin + y * cos)),
        )
    };
    Shape::Polygon(Polygon::new(vec![
        corner(-half_width, -half_height),
        corner(half_width, -half_height),
        corner(half_width, half_height),
        corner(-half_width, half_height),
    ]))
}

/// Points a shape must keep inside the board: its vertices, or a circle's bounding-box corners.
fn shape_corners(shape: &Shape) -> Vec<Point> {
    match shape {
        Shape::Polygon(polygon) => polygon.vertices.clone(),
        Shape::Segment(segment) => vec![segment.start, segment.end],
        other => {
            let bounds = other.bounds();
            vec![
                bounds.min,
                Point::new(bounds.max.x, bounds.min.y),
                bounds.max,
                Point::new(bounds.min.x, bounds.max.y),
            ]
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

pub(crate) fn route_shape(route: &RouteItem, board: &RoutingBoard) -> Option<Shape> {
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

pub(crate) fn route_layers(route: &RouteItem, board: &RoutingBoard) -> Option<Vec<LayerId>> {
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

/// The closed loop a keepout's segments form, as a polygon, or `None` when they do not close into one
/// loop.
pub(crate) fn keepout_polygon(keepout: &Keepout) -> Option<Polygon> {
    closed_loop(&keepout.segments)
}

/// The board outline as a polygon when it is anything but its own bounding rectangle: an L shape, a notch,
/// a chamfer. `None` for a plain rectangle, where the bounding-box checks are already exact, and for an
/// outline that does not close.
pub(crate) fn shaped_outline(board: &RoutingBoard) -> Option<Polygon> {
    let polygon = closed_loop(&board.outline.segments)?;
    let bounds = outline_bounds(board)?;
    let is_box = polygon.vertices.len() == 4
        && polygon.vertices.iter().all(|vertex| {
            (vertex.x == bounds.min.x || vertex.x == bounds.max.x)
                && (vertex.y == bounds.min.y || vertex.y == bounds.max.y)
        });
    (!is_box).then_some(polygon)
}

/// The polygon a set of segments closes into, in order, or `None` when they do not form exactly one closed
/// loop. Segments may be listed in any order and direction. An arc contributes its chord.
pub(crate) fn closed_loop(segments: &[OutlineSegment]) -> Option<Polygon> {
    if segments.len() < 3 {
        return None;
    }
    let first = segments.first()?;
    let origin = point(first.start);
    let mut vertices = vec![origin];
    let mut cursor = point(first.end);
    let mut used = vec![false; segments.len()];
    used[0] = true;
    while cursor != origin {
        let next = segments.iter().enumerate().find_map(|(index, segment)| {
            if used[index] {
                None
            } else if point(segment.start) == cursor {
                Some((index, point(segment.end)))
            } else if point(segment.end) == cursor {
                Some((index, point(segment.start)))
            } else {
                None
            }
        });
        let (index, end) = next?;
        used[index] = true;
        vertices.push(cursor);
        cursor = end;
    }
    (used.iter().all(|used| *used) && vertices.len() >= 3).then(|| Polygon::new(vertices))
}

/// The area within `margin` of a keepout edge: a rectangle aligned with the edge and grown by `margin`
/// on every side, rounded outward. For an axis-aligned edge this is the edge's bounding box grown by
/// `margin`; a diagonal edge no longer becomes the much larger box around its two ends.
pub(crate) fn keepout_edge_band(segment: &OutlineSegment, margin: Nm) -> Shape {
    let start = point(segment.start);
    let end = point(segment.end);
    let margin = margin.as_i64().max(0) as f64;
    if start == end {
        // A zero-length edge: a square around the point (just the point when there is no margin).
        return Shape::Rect(
            Segment::new(start, end)
                .bounds()
                .expanded(Nm::from_nm(margin as i64)),
        );
    }
    if margin == 0.0 {
        // No band, so the edge itself: its bounding box would block the whole box around a diagonal.
        return Shape::Segment(Segment::new(start, end));
    }
    let dx = (end.x.as_i64() - start.x.as_i64()) as f64;
    let dy = (end.y.as_i64() - start.y.as_i64()) as f64;
    let length = dx.hypot(dy);
    let (ux, uy) = (dx / length * margin, dy / length * margin);
    let outward = |value: f64| {
        (if value < 0.0 {
            value.floor()
        } else {
            value.ceil()
        }) as i64
    };
    let at = |base: Point, along: f64, across: f64| {
        Point::new(
            Nm::from_nm(base.x.as_i64() + outward(along * ux - across * uy)),
            Nm::from_nm(base.y.as_i64() + outward(along * uy + across * ux)),
        )
    };
    Shape::Polygon(Polygon::new(vec![
        at(start, -1.0, 1.0),
        at(end, 1.0, 1.0),
        at(end, 1.0, -1.0),
        at(start, -1.0, -1.0),
    ]))
}

/// Whether `shape` reaches into `keepout`: its interior when the outline closes, otherwise any edge.
fn enters_keepout(shape: &Shape, keepout: &Keepout) -> bool {
    match keepout_polygon(keepout) {
        Some(polygon) => shapes_intersect(shape, &Shape::Polygon(polygon)),
        None => keepout.segments.iter().any(|segment| {
            shapes_intersect(
                shape,
                &Shape::Segment(Segment::new(point(segment.start), point(segment.end))),
            )
        }),
    }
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
    let shaped_outline = shaped_outline(board).map(Shape::Polygon);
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
        let edge_clearance = Nm::from_nm(clearance.as_i64().max(DEFAULT_EDGE_CLEARANCE.as_i64()));
        if let Some(outline) = &shaped_outline {
            // Every corner of the route inside the outline, and the route clear of every edge.
            let inside = shape_corners(&shape)
                .into_iter()
                .all(|corner| point_in_shape(corner, outline));
            let clear = board.outline.segments.iter().all(|segment| {
                let edge = Shape::Segment(Segment::new(point(segment.start), point(segment.end)));
                clearance_ok(&shape, &edge, edge_clearance)
            });
            if !inside || !clear {
                violations.push(violation(
                    ViolationKind::EdgeClearance,
                    item,
                    net,
                    "route violates board edge clearance".into(),
                ));
            }
        } else if let Some(bounds) = bounds {
            let inset = bounds.expanded(Nm::from_nm(-edge_clearance.as_i64()));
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
            if layers_overlap(&layers, &keepout.layers) && enters_keepout(&shape, keepout) {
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
