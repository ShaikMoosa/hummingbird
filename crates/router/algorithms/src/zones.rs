use humming_router_geometry::{
    point_in_shape, segment_intersects_shape, Point, Rect, Segment, Shape,
};
use humming_router_types::{
    CopperItemId, LayerId, NetId, Nm, OutlineSegment, Position, RouteItem, RouterError,
    RoutingBoard, Via,
};
use std::collections::{BTreeMap, BTreeSet};

pub use humming_router_types::{MicroviaRule, PlaneRule, Zone};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ZoneObstacle {
    pub original: Shape,
    pub clearance: Nm,
}

fn point(position: Position) -> Point {
    Point::new(position.x, position.y)
}

fn orthogonal_polygon_rectangles(vertices: &[Point]) -> Result<Vec<Rect>, RouterError> {
    if vertices.len() < 3 {
        return Err(RouterError::InvalidBoard(
            "closed zone has too few vertices".into(),
        ));
    }
    let mut xs = BTreeSet::new();
    for edge in vertices
        .iter()
        .copied()
        .zip(vertices.iter().copied().cycle().skip(1))
    {
        if edge.0.x != edge.1.x && edge.0.y != edge.1.y {
            return Err(RouterError::InvalidBoard(
                "closed zone must be orthogonal".into(),
            ));
        }
        xs.insert(edge.0.x.as_i64());
    }
    let xs = xs.into_iter().collect::<Vec<_>>();
    let mut rectangles = Vec::new();
    for pair in xs.windows(2) {
        let x0 = pair[0];
        let x1 = pair[1];
        if x0 == x1 {
            continue;
        }
        let midpoint = (x0 as i128 + x1 as i128) / 2;
        let mut ys = BTreeSet::new();
        for edge in vertices
            .iter()
            .copied()
            .zip(vertices.iter().copied().cycle().skip(1))
        {
            if edge.0.y == edge.1.y
                && midpoint >= edge.0.x.as_i64().min(edge.1.x.as_i64()) as i128
                && midpoint <= edge.0.x.as_i64().max(edge.1.x.as_i64()) as i128
            {
                ys.insert(edge.0.y.as_i64());
            }
        }
        let ys = ys.into_iter().collect::<Vec<_>>();
        if ys.len() % 2 != 0 {
            return Err(RouterError::InvalidBoard(
                "closed zone has invalid crossings".into(),
            ));
        }
        for pair in ys.as_chunks::<2>().0 {
            if pair[0] == pair[1] {
                continue;
            }
            rectangles.push(Rect::from_min_max(
                Point::new(Nm::from_nm(x0), Nm::from_nm(pair[0])),
                Point::new(Nm::from_nm(x1), Nm::from_nm(pair[1])),
            ));
        }
    }
    Ok(rectangles)
}

fn subtract_rectangle(rect: Rect, cut: Rect) -> Vec<Rect> {
    if !rect.intersects(cut) {
        return vec![rect];
    }
    let overlap = Rect::from_min_max(
        Point::new(rect.min.x.max(cut.min.x), rect.min.y.max(cut.min.y)),
        Point::new(rect.max.x.min(cut.max.x), rect.max.y.min(cut.max.y)),
    );
    if overlap.min.x >= overlap.max.x || overlap.min.y >= overlap.max.y {
        return vec![rect];
    }
    [
        Rect::from_min_max(rect.min, Point::new(overlap.min.x, rect.max.y)),
        Rect::from_min_max(Point::new(overlap.max.x, rect.min.y), rect.max),
        Rect::from_min_max(
            Point::new(overlap.min.x, rect.min.y),
            Point::new(overlap.max.x, overlap.min.y),
        ),
        Rect::from_min_max(
            Point::new(overlap.min.x, overlap.max.y),
            Point::new(overlap.max.x, rect.max.y),
        ),
    ]
    .into_iter()
    .filter(|candidate| candidate.min.x < candidate.max.x && candidate.min.y < candidate.max.y)
    .collect()
}

pub(crate) fn outline_shapes(segments: &[OutlineSegment]) -> Result<Vec<Shape>, RouterError> {
    for segment in segments {
        if segment.arc_angle_millideg.is_some_and(|angle| angle != 0) {
            return Err(RouterError::InvalidBoard(
                "arc zones are not supported".into(),
            ));
        }
        if segment.start == segment.end
            || (segment.start.x != segment.end.x && segment.start.y != segment.end.y)
        {
            return Err(RouterError::InvalidBoard(
                "zone segments must be nonzero and orthogonal".into(),
            ));
        }
    }
    for (index, first) in segments.iter().enumerate() {
        for second in segments.iter().skip(index + 1) {
            let a = Segment::new(point(first.start), point(first.end));
            let b = Segment::new(point(second.start), point(second.end));
            if !segment_intersects_shape(&a, &Shape::Segment(b)) {
                continue;
            }
            let shared_endpoint = first.start == second.start
                || first.start == second.end
                || first.end == second.start
                || first.end == second.end;
            if !shared_endpoint {
                return Err(RouterError::InvalidBoard(
                    "zone segments have a non-adjacent intersection".into(),
                ));
            }
            if first.start.y == first.end.y && second.start.y == second.end.y {
                let overlap_start = a.bounds().min.x.max(b.bounds().min.x);
                let overlap_end = a.bounds().max.x.min(b.bounds().max.x);
                if overlap_start < overlap_end {
                    return Err(RouterError::InvalidBoard("zone segments overlap".into()));
                }
            }
            if first.start.x == first.end.x && second.start.x == second.end.x {
                let overlap_start = a.bounds().min.y.max(b.bounds().min.y);
                let overlap_end = a.bounds().max.y.min(b.bounds().max.y);
                if overlap_start < overlap_end {
                    return Err(RouterError::InvalidBoard("zone segments overlap".into()));
                }
            }
        }
    }
    let mut degrees = BTreeMap::<(i64, i64), u32>::new();
    for segment in segments {
        *degrees
            .entry((segment.start.x.as_i64(), segment.start.y.as_i64()))
            .or_default() += 1;
        *degrees
            .entry((segment.end.x.as_i64(), segment.end.y.as_i64()))
            .or_default() += 1;
    }
    if degrees.values().any(|degree| *degree > 2) {
        return Err(RouterError::InvalidBoard("zone loops cannot branch".into()));
    }
    let mut remaining = (0..segments.len()).collect::<BTreeSet<_>>();
    let mut contours = Vec::new();
    let mut open_shapes = Vec::new();
    while let Some(first) = remaining.pop_first() {
        let start = segments[first].start;
        let mut current = start;
        let mut vertices = vec![point(start)];
        let mut used = vec![first];
        let mut closed = false;
        while let Some(index) = remaining.iter().copied().find(|index| {
            let segment = &segments[*index];
            segment.start == current || segment.end == current
        }) {
            let connected = remaining
                .iter()
                .filter(|candidate| {
                    let segment = &segments[**candidate];
                    segment.start == current || segment.end == current
                })
                .count();
            if connected > 1 {
                return Err(RouterError::InvalidBoard("zone loops cannot branch".into()));
            }
            remaining.remove(&index);
            used.push(index);
            let segment = &segments[index];
            let next = if segment.start == current {
                segment.end
            } else {
                segment.start
            };
            if next == start {
                closed = true;
                break;
            }
            if vertices.contains(&point(next)) {
                return Err(RouterError::InvalidBoard(
                    "closed zone self-intersects".into(),
                ));
            }
            vertices.push(point(next));
            current = next;
        }
        if !closed {
            let first_segment = &segments[first];
            closed = (first_segment.start == current && first_segment.end == start)
                || (first_segment.end == current && first_segment.start == start);
        }
        if closed {
            let rectangles = orthogonal_polygon_rectangles(&vertices)?;
            contours.push((rectangles, vertices[0]));
        } else {
            for index in used {
                let segment = &segments[index];
                open_shapes.push(Segment::new(point(segment.start), point(segment.end)).bounds());
            }
        }
    }
    let depths = contours
        .iter()
        .enumerate()
        .map(|(index, (_, sample))| {
            contours
                .iter()
                .enumerate()
                .filter(|(other_index, (other_rectangles, _))| {
                    *other_index != index
                        && other_rectangles.iter().any(|rect| rect.contains(*sample))
                })
                .count()
        })
        .collect::<Vec<_>>();
    let mut filled = contours
        .iter()
        .enumerate()
        .filter(|(index, _)| depths[*index] % 2 == 0)
        .map(|(index, (rectangles, _))| (index, rectangles.clone()))
        .collect::<Vec<_>>();
    for (hole_index, (hole_rectangles, hole_probe)) in contours.iter().enumerate() {
        if depths[hole_index] % 2 == 0 {
            continue;
        }
        for (fill_index, rectangles) in &mut filled {
            if depths[*fill_index] + 1 != depths[hole_index]
                || !contours[*fill_index]
                    .0
                    .iter()
                    .any(|rect| rect.contains(*hole_probe))
            {
                continue;
            }
            for hole in hole_rectangles {
                *rectangles = rectangles
                    .iter()
                    .copied()
                    .flat_map(|rect| subtract_rectangle(rect, *hole))
                    .collect();
            }
        }
    }
    let mut rectangles = filled
        .into_iter()
        .flat_map(|(_, rectangles)| rectangles)
        .collect::<Vec<_>>();
    rectangles.extend(open_shapes);
    let mut shapes = rectangles.into_iter().map(Shape::Rect).collect::<Vec<_>>();
    shapes.sort_by_key(shape_key);
    Ok(shapes)
}

pub fn zone_shapes(zone: &Zone) -> Result<Vec<Shape>, RouterError> {
    outline_shapes(&zone.segments)
}

pub fn point_in_zone(point: Point, zone: &Zone) -> Result<bool, RouterError> {
    Ok(zone_shapes(zone)?
        .iter()
        .any(|shape| point_in_shape(point, shape)))
}

fn net_clearance(board: &RoutingBoard, net: NetId) -> Result<Nm, RouterError> {
    let net = board
        .nets
        .iter()
        .find(|candidate| candidate.id == net)
        .ok_or_else(|| RouterError::InvalidBoard(format!("unknown net {}", net.0)))?;
    match net.class {
        Some(id) => board
            .classes
            .iter()
            .find(|class| class.id == id)
            .map(|class| class.clearance.minimum)
            .ok_or_else(|| RouterError::InvalidBoard(format!("unknown net class {}", id.0))),
        None => Ok(board
            .classes
            .first()
            .map(|class| class.clearance.minimum)
            .unwrap_or(Nm::ZERO)),
    }
}

fn shape_key(shape: &Shape) -> (u8, [i64; 6]) {
    match shape {
        Shape::Circle(circle) => (
            0,
            [
                circle.center.x.as_i64(),
                circle.center.y.as_i64(),
                circle.radius.as_i64(),
                0,
                0,
                0,
            ],
        ),
        Shape::Rect(rect) => (
            1,
            [
                rect.min.x.as_i64(),
                rect.min.y.as_i64(),
                rect.max.x.as_i64(),
                rect.max.y.as_i64(),
                0,
                0,
            ],
        ),
        Shape::Polygon(polygon) => {
            let mut coordinates = polygon
                .vertices
                .iter()
                .flat_map(|point| [point.x.as_i64(), point.y.as_i64()])
                .collect::<Vec<_>>();
            coordinates.sort_unstable();
            let mut key = [0; 6];
            for (index, value) in coordinates.into_iter().take(6).enumerate() {
                key[index] = value;
            }
            (2, key)
        }
        Shape::Segment(segment) => (
            3,
            [
                segment.start.x.as_i64(),
                segment.start.y.as_i64(),
                segment.end.x.as_i64(),
                segment.end.y.as_i64(),
                0,
                0,
            ],
        ),
    }
}

pub fn zone_obstacles(
    board: &RoutingBoard,
    net: NetId,
    layer: LayerId,
    half_width: Nm,
    own_clearance: Nm,
) -> Result<Vec<ZoneObstacle>, RouterError> {
    zone_obstacles_for_optional_net(board, Some(net), layer, half_width, own_clearance)
}

pub fn zone_obstacles_all(
    board: &RoutingBoard,
    layer: LayerId,
    half_width: Nm,
    own_clearance: Nm,
) -> Result<Vec<ZoneObstacle>, RouterError> {
    zone_obstacles_for_optional_net(board, None, layer, half_width, own_clearance)
}

fn zone_obstacles_for_optional_net(
    board: &RoutingBoard,
    net: Option<NetId>,
    layer: LayerId,
    half_width: Nm,
    own_clearance: Nm,
) -> Result<Vec<ZoneObstacle>, RouterError> {
    if half_width.as_i64() < 0 || own_clearance.as_i64() < 0 {
        return Err(RouterError::InvalidRules(
            "zone clearance must be non-negative".into(),
        ));
    }
    for rule in &board.plane_rules {
        if !board.zones.iter().any(|zone| zone.id == rule.zone) {
            return Err(RouterError::InvalidBoard(format!(
                "plane rule references unknown zone {}",
                rule.zone.0
            )));
        }
    }
    let mut obstacles = Vec::new();
    for zone in &board.zones {
        if !zone.layers.contains(&layer) {
            continue;
        }
        if let Some(zone_net) = zone.net {
            if !board.nets.iter().any(|candidate| candidate.id == zone_net) {
                return Err(RouterError::InvalidBoard(format!(
                    "zone {} references unknown net {}",
                    zone.id.0, zone_net.0
                )));
            }
        }
        let rule = board.plane_rules.iter().find(|rule| rule.zone == zone.id);
        if net.is_some() && rule.is_some_and(|rule| rule.connect) && zone.net == net {
            continue;
        }
        let plane_clearance = zone
            .net
            .map(|zone_net| net_clearance(board, zone_net))
            .transpose()?
            .unwrap_or(Nm::ZERO);
        let clearance = Nm::from_nm(
            half_width
                .as_i64()
                .checked_add(
                    own_clearance
                        .as_i64()
                        .max(plane_clearance.as_i64())
                        .max(rule.map(|rule| rule.clearance.as_i64()).unwrap_or(0)),
                )
                .ok_or_else(|| RouterError::InvalidRules("zone clearance overflow".into()))?,
        );
        for shape in zone_shapes(zone)? {
            obstacles.push(ZoneObstacle {
                original: shape,
                clearance,
            });
        }
    }
    obstacles.sort_by(|a, b| {
        shape_key(&a.original)
            .cmp(&shape_key(&b.original))
            .then_with(|| a.clearance.cmp(&b.clearance))
    });
    Ok(obstacles)
}

fn layers_are_adjacent(board: &RoutingBoard, from: LayerId, to: LayerId) -> bool {
    let mut layers = board
        .layers
        .iter()
        .map(|layer| (layer.index, layer.id))
        .collect::<Vec<_>>();
    layers.sort_by_key(|(index, _)| *index);
    let Some(from_index) = layers.iter().position(|(_, layer)| *layer == from) else {
        return false;
    };
    layers
        .get(from_index + 1)
        .is_some_and(|(_, layer)| *layer == to)
        || from_index
            .checked_sub(1)
            .and_then(|index| layers.get(index))
            .is_some_and(|(_, layer)| *layer == to)
}

pub fn choose_microvia_between(
    board: &RoutingBoard,
    position: Point,
    net: NetId,
    from: LayerId,
    to: LayerId,
) -> Result<Option<humming_router_types::ViaStackId>, RouterError> {
    if from == to || !layers_are_adjacent(board, from, to) {
        return Ok(None);
    }
    let mut rules = board
        .microvia_rules
        .iter()
        .filter(|rule| rule.from == from && rule.to == to)
        .collect::<Vec<_>>();
    rules.sort_by_key(|rule| rule.stack);
    for rule in rules {
        let stack = board
            .vias
            .iter()
            .find(|stack| stack.id == rule.stack)
            .ok_or_else(|| {
                RouterError::InvalidBoard(format!(
                    "microvia rule references unknown stack {}",
                    rule.stack.0
                ))
            })?;
        if stack.span.len() != 2
            || !stack.span.contains(&from)
            || !stack.span.contains(&to)
            || stack.diameter.as_i64() <= 0
            || stack.drill.as_i64() <= 0
            || stack.drill >= stack.diameter
        {
            return Err(RouterError::InvalidRules(format!(
                "microvia stack {} has invalid span or dimensions",
                stack.id.0
            )));
        }
        let via = RouteItem::Via(Via {
            id: CopperItemId(0),
            net,
            position: Position {
                x: position.x,
                y: position.y,
            },
            stack: stack.id,
            fixed: false,
        });
        if crate::route_insert::validate_routes(board, &[via]).is_empty() {
            return Ok(Some(stack.id));
        }
    }
    Ok(None)
}

pub fn choose_microvia(
    board: &RoutingBoard,
    position: Point,
    net: NetId,
) -> Result<Option<humming_router_types::ViaStackId>, RouterError> {
    let mut rules = board
        .microvia_rules
        .iter()
        .map(|rule| (rule.from, rule.to, rule.stack))
        .collect::<Vec<_>>();
    rules.sort_by_key(|(from, to, stack)| (*from, *to, *stack));
    for (from, to, _) in rules {
        if let Some(stack) = choose_microvia_between(board, position, net, from, to)? {
            return Ok(Some(stack));
        }
    }
    Ok(None)
}
