use humming_router_geometry::{
    clearance_ok, segment_intersects_shape, shapes_intersect, Circle, Point, Rect, Segment, Shape,
};
use humming_router_types::{
    CopperItem, Keepout, LayerId, LayerKind, NetClass, NetId, Nm, Pad, PadShape, Position,
    RouteItem, RouterError, RoutingBoard, DEFAULT_EDGE_CLEARANCE,
};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct RoomId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct DoorId(pub u64);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Room {
    pub id: RoomId,
    pub bounds: Rect,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Door {
    pub id: DoorId,
    pub a: RoomId,
    pub b: RoomId,
    pub segment: Segment,
    pub clearance: Nm,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExpansionSpace {
    pub layer: LayerId,
    pub bounds: Rect,
    pub rooms: Vec<Room>,
    pub doors: Vec<Door>,
    obstacles: Vec<Obstacle>,
    clearance: Nm,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Obstacle {
    original: Shape,
    expanded: Shape,
    clearance: Nm,
}

impl ExpansionSpace {
    pub fn adjacency(&self) -> BTreeMap<RoomId, Vec<RoomId>> {
        let mut adjacency = self
            .rooms
            .iter()
            .map(|room| (room.id, Vec::new()))
            .collect::<BTreeMap<_, _>>();
        for door in &self.doors {
            adjacency.entry(door.a).or_default().push(door.b);
            adjacency.entry(door.b).or_default().push(door.a);
        }
        for neighbors in adjacency.values_mut() {
            neighbors.sort_unstable();
            neighbors.dedup();
        }
        adjacency
    }
}

pub fn validate_door(space: &ExpansionSpace, door: &Door) -> bool {
    space
        .doors
        .iter()
        .find(|candidate| candidate.id == door.id)
        .is_some_and(|candidate| {
            candidate.a == door.a
                && candidate.b == door.b
                && candidate.segment == door.segment
                && candidate.clearance == door.clearance
        })
        && door_segment_valid(space, door.a, door.b, door.segment, door.clearance)
}

fn shared_edge(a: &Room, b: &Room) -> Option<Segment> {
    if a.bounds.max.x == b.bounds.min.x || b.bounds.max.x == a.bounds.min.x {
        let x = if a.bounds.max.x == b.bounds.min.x {
            a.bounds.max.x
        } else {
            b.bounds.max.x
        };
        let start_y = a.bounds.min.y.max(b.bounds.min.y);
        let end_y = a.bounds.max.y.min(b.bounds.max.y);
        if start_y < end_y {
            return Some(Segment::new(Point::new(x, start_y), Point::new(x, end_y)));
        }
    }
    if a.bounds.max.y == b.bounds.min.y || b.bounds.max.y == a.bounds.min.y {
        let y = if a.bounds.max.y == b.bounds.min.y {
            a.bounds.max.y
        } else {
            b.bounds.max.y
        };
        let start_x = a.bounds.min.x.max(b.bounds.min.x);
        let end_x = a.bounds.max.x.min(b.bounds.max.x);
        if start_x < end_x {
            return Some(Segment::new(Point::new(start_x, y), Point::new(end_x, y)));
        }
    }
    None
}

fn same_segment(a: Segment, b: Segment) -> bool {
    (a.start == b.start && a.end == b.end) || (a.start == b.end && a.end == b.start)
}

fn door_segment_valid(
    space: &ExpansionSpace,
    a: RoomId,
    b: RoomId,
    segment: Segment,
    clearance: Nm,
) -> bool {
    if a == b || clearance < space.clearance {
        return false;
    }
    let Some(a) = space.rooms.iter().find(|room| room.id == a) else {
        return false;
    };
    let Some(b) = space.rooms.iter().find(|room| room.id == b) else {
        return false;
    };
    let Some(expected) = shared_edge(a, b) else {
        return false;
    };
    if !same_segment(segment, expected)
        || !space.bounds.contains(segment.start)
        || !space.bounds.contains(segment.end)
    {
        return false;
    }
    let shape = Shape::Segment(segment);
    space.obstacles.iter().all(|obstacle| {
        clearance >= obstacle.clearance
            && clearance_ok(&shape, &obstacle.original, obstacle.clearance)
    })
}

fn point(position: Position) -> Point {
    Point::new(position.x, position.y)
}

fn class_for_net(board: &RoutingBoard, net: NetId) -> Result<Option<&NetClass>, RouterError> {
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
            .map(Some)
            .ok_or_else(|| RouterError::InvalidBoard(format!("unknown net class {}", id.0))),
        None => Ok(board.classes.first()),
    }
}

fn net_clearance(board: &RoutingBoard, net: Option<NetId>) -> Result<Nm, RouterError> {
    match net {
        Some(net) => class_for_net(board, net)?
            .map(|class| class.clearance.minimum)
            .ok_or_else(|| RouterError::InvalidRules("net has no clearance rule".into())),
        None => Ok(Nm::ZERO),
    }
}

fn required_clearance(
    board: &RoutingBoard,
    half_width: Nm,
    own_clearance: Nm,
    other_net: Option<NetId>,
) -> Result<Nm, RouterError> {
    let other_clearance = net_clearance(board, other_net)?;
    half_width
        .as_i64()
        .checked_add(own_clearance.as_i64().max(other_clearance.as_i64()))
        .map(Nm::from_nm)
        .ok_or_else(|| RouterError::InvalidRules("clearance overflow".into()))
}

fn pad_shape(pad: &Pad) -> Result<Shape, RouterError> {
    if pad.size.width.as_i64() <= 0 || pad.size.height.as_i64() <= 0 {
        return Err(RouterError::InvalidBoard(format!(
            "pad {} has invalid dimensions",
            pad.id.0
        )));
    }
    match pad.shape {
        PadShape::Circle => Ok(Shape::Circle(Circle::new(
            Point::new(pad.position.x, pad.position.y),
            Nm::from_nm(pad.size.width.as_i64() / 2),
        ))),
        PadShape::Rect => {
            if pad.rotation_millideg.rem_euclid(90_000) != 0 {
                return Err(RouterError::InvalidBoard(format!(
                    "pad {} has an unsupported rotation",
                    pad.id.0
                )));
            }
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
            let half_width = Nm::from_nm(width.as_i64() / 2);
            let half_height = Nm::from_nm(height.as_i64() / 2);
            Ok(Shape::Rect(Rect::new(
                Point::new(
                    Nm::from_nm(
                        pad.position
                            .x
                            .as_i64()
                            .checked_sub(half_width.as_i64())
                            .ok_or_else(|| {
                                RouterError::InvalidBoard("pad geometry overflow".into())
                            })?,
                    ),
                    Nm::from_nm(
                        pad.position
                            .y
                            .as_i64()
                            .checked_sub(half_height.as_i64())
                            .ok_or_else(|| {
                                RouterError::InvalidBoard("pad geometry overflow".into())
                            })?,
                    ),
                ),
                Point::new(
                    Nm::from_nm(
                        pad.position
                            .x
                            .as_i64()
                            .checked_add(half_width.as_i64())
                            .ok_or_else(|| {
                                RouterError::InvalidBoard("pad geometry overflow".into())
                            })?,
                    ),
                    Nm::from_nm(
                        pad.position
                            .y
                            .as_i64()
                            .checked_add(half_height.as_i64())
                            .ok_or_else(|| {
                                RouterError::InvalidBoard("pad geometry overflow".into())
                            })?,
                    ),
                ),
            )))
        }
        _ => Err(RouterError::InvalidBoard(format!(
            "pad {} has an unsupported shape",
            pad.id.0
        ))),
    }
}

fn track_shape(track: &humming_router_types::Track) -> Result<Shape, RouterError> {
    if track.width.as_i64() <= 0 {
        return Err(RouterError::InvalidBoard(format!(
            "track {} has invalid width",
            track.id.0
        )));
    }
    if track.start == track.end {
        return Err(RouterError::InvalidBoard(format!(
            "track {} has zero length",
            track.id.0
        )));
    }
    if track.start.x != track.end.x && track.start.y != track.end.y {
        return Err(RouterError::InvalidBoard(format!(
            "track {} is diagonal",
            track.id.0
        )));
    }
    let half_width = Nm::from_nm(track.width.as_i64() / 2);
    let start = Point::new(
        Nm::from_nm(
            track
                .start
                .x
                .as_i64()
                .checked_sub(half_width.as_i64())
                .ok_or_else(|| RouterError::InvalidBoard("track geometry overflow".into()))?,
        ),
        Nm::from_nm(
            track
                .start
                .y
                .as_i64()
                .checked_sub(half_width.as_i64())
                .ok_or_else(|| RouterError::InvalidBoard("track geometry overflow".into()))?,
        ),
    );
    let end = Point::new(
        Nm::from_nm(
            track
                .end
                .x
                .as_i64()
                .checked_add(half_width.as_i64())
                .ok_or_else(|| RouterError::InvalidBoard("track geometry overflow".into()))?,
        ),
        Nm::from_nm(
            track
                .end
                .y
                .as_i64()
                .checked_add(half_width.as_i64())
                .ok_or_else(|| RouterError::InvalidBoard("track geometry overflow".into()))?,
        ),
    );
    Ok(Shape::Rect(Rect::new(start, end)))
}

fn via_shape(
    board: &RoutingBoard,
    via: &humming_router_types::Via,
) -> Result<Option<Shape>, RouterError> {
    let stack = board
        .vias
        .iter()
        .find(|stack| stack.id == via.stack)
        .ok_or_else(|| RouterError::InvalidBoard(format!("unknown via stack {}", via.stack.0)))?;
    if stack.diameter.as_i64() <= 0 {
        return Err(RouterError::InvalidBoard(format!(
            "via stack {} has invalid diameter",
            stack.id.0
        )));
    }
    Ok(Some(Shape::Circle(Circle::new(
        Point::new(via.position.x, via.position.y),
        Nm::from_nm(stack.diameter.as_i64() / 2),
    ))))
}

fn offset_shape(shape: &Shape, margin: Nm) -> Result<Shape, RouterError> {
    match shape {
        Shape::Circle(circle) => Ok(Shape::Circle(Circle::new(
            circle.center,
            Nm::from_nm(
                circle
                    .radius
                    .as_i64()
                    .checked_add(margin.as_i64())
                    .ok_or_else(|| RouterError::InvalidRules("clearance overflow".into()))?,
            ),
        ))),
        Shape::Rect(rect) => Ok(Shape::Rect(rect.expanded(margin))),
        _ => Err(RouterError::InvalidBoard(
            "unsupported expansion obstacle shape".into(),
        )),
    }
}

fn obstacle(
    board: &RoutingBoard,
    original: Shape,
    half_width: Nm,
    own_clearance: Nm,
    other_net: Option<NetId>,
) -> Result<Obstacle, RouterError> {
    let clearance = required_clearance(board, half_width, own_clearance, other_net)?;
    Ok(Obstacle {
        expanded: offset_shape(&original, clearance)?,
        original,
        clearance,
    })
}

fn orthogonal_polygon_rectangles(vertices: &[Point]) -> Result<Vec<Shape>, RouterError> {
    if vertices.len() < 3 {
        return Err(RouterError::InvalidBoard(
            "closed keepout has too few vertices".into(),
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
                "closed keepout must be orthogonal".into(),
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
                "closed keepout has invalid crossings".into(),
            ));
        }
        for pair in ys.as_chunks::<2>().0 {
            if pair[0] == pair[1] {
                continue;
            }
            rectangles.push(Shape::Rect(Rect::from_min_max(
                Point::new(Nm::from_nm(x0), Nm::from_nm(pair[0])),
                Point::new(Nm::from_nm(x1), Nm::from_nm(pair[1])),
            )));
        }
    }
    Ok(rectangles)
}

fn keepout_shapes(keepout: &Keepout) -> Result<Vec<Shape>, RouterError> {
    for segment in &keepout.segments {
        if segment.arc_angle_millideg.is_some_and(|angle| angle != 0) {
            return Err(RouterError::InvalidBoard(
                "arc keepouts are not supported by expansion geometry".into(),
            ));
        }
        if segment.start == segment.end
            || (segment.start.x != segment.end.x && segment.start.y != segment.end.y)
        {
            return Err(RouterError::InvalidBoard(
                "keepout segments must be nonzero and orthogonal".into(),
            ));
        }
    }
    for (index, first) in keepout.segments.iter().enumerate() {
        for second in keepout.segments.iter().skip(index + 1) {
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
                    "keepout segments have a non-adjacent intersection".into(),
                ));
            }
            if first.start.y == first.end.y && second.start.y == second.end.y {
                let overlap_start = a.bounds().min.x.max(b.bounds().min.x);
                let overlap_end = a.bounds().max.x.min(b.bounds().max.x);
                if overlap_start < overlap_end {
                    return Err(RouterError::InvalidBoard("keepout segments overlap".into()));
                }
            }
            if first.start.x == first.end.x && second.start.x == second.end.x {
                let overlap_start = a.bounds().min.y.max(b.bounds().min.y);
                let overlap_end = a.bounds().max.y.min(b.bounds().max.y);
                if overlap_start < overlap_end {
                    return Err(RouterError::InvalidBoard("keepout segments overlap".into()));
                }
            }
        }
    }
    let mut degrees = BTreeMap::<(i64, i64), u32>::new();
    for segment in &keepout.segments {
        *degrees
            .entry((segment.start.x.as_i64(), segment.start.y.as_i64()))
            .or_default() += 1;
        *degrees
            .entry((segment.end.x.as_i64(), segment.end.y.as_i64()))
            .or_default() += 1;
    }
    if degrees.values().any(|degree| *degree > 2) {
        return Err(RouterError::InvalidBoard(
            "keepout loops cannot branch".into(),
        ));
    }
    let mut remaining = (0..keepout.segments.len()).collect::<BTreeSet<_>>();
    let mut shapes = Vec::new();
    while let Some(first) = remaining.pop_first() {
        let start = keepout.segments[first].start;
        let mut current = start;
        let mut vertices = vec![point(start)];
        let mut used = vec![first];
        let mut closed = false;
        while let Some(index) = remaining.iter().copied().find(|index| {
            let segment = &keepout.segments[*index];
            segment.start == current || segment.end == current
        }) {
            let connected = remaining
                .iter()
                .filter(|candidate| {
                    let segment = &keepout.segments[**candidate];
                    segment.start == current || segment.end == current
                })
                .count();
            if connected > 1 {
                return Err(RouterError::InvalidBoard(
                    "keepout loops cannot branch".into(),
                ));
            }
            remaining.remove(&index);
            used.push(index);
            let segment = &keepout.segments[index];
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
                    "closed keepout self-intersects".into(),
                ));
            }
            vertices.push(point(next));
            current = next;
        }
        if !closed {
            let first_segment = &keepout.segments[first];
            closed = (first_segment.start == current && first_segment.end == start)
                || (first_segment.end == current && first_segment.start == start);
        }
        if closed {
            shapes.extend(orthogonal_polygon_rectangles(&vertices)?);
        } else {
            for index in used {
                let segment = &keepout.segments[index];
                shapes.push(Shape::Rect(
                    Segment::new(point(segment.start), point(segment.end)).bounds(),
                ));
            }
        }
    }
    Ok(shapes)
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

fn collect_obstacles(
    board: &RoutingBoard,
    net: NetId,
    layer: LayerId,
    half_width: Nm,
    own_clearance: Nm,
) -> Result<Vec<Obstacle>, RouterError> {
    let mut obstacles = Vec::new();
    for pad in &board.pads {
        let shape = pad_shape(pad)?;
        if pad.net != Some(net) && pad.layers.contains(&layer) {
            obstacles.push(obstacle(board, shape, half_width, own_clearance, pad.net)?);
        }
    }
    for item in &board.fixed_copper {
        match item {
            CopperItem::Track(track) if track.layer == layer && track.net != net => {
                obstacles.push(obstacle(
                    board,
                    track_shape(track)?,
                    half_width,
                    own_clearance,
                    Some(track.net),
                )?);
            }
            CopperItem::Via(via) if via.net != net => {
                if let Some(stack) = board.vias.iter().find(|stack| stack.id == via.stack) {
                    if stack.span.contains(&layer) {
                        if let Some(shape) = via_shape(board, via)? {
                            obstacles.push(obstacle(
                                board,
                                shape,
                                half_width,
                                own_clearance,
                                Some(via.net),
                            )?);
                        }
                    }
                } else {
                    return Err(RouterError::InvalidBoard(format!(
                        "unknown via stack {}",
                        via.stack.0
                    )));
                }
            }
            _ => {}
        }
    }
    for route in &board.existing_routes {
        match route {
            RouteItem::Track(track) if track.layer == layer && track.net != net => {
                obstacles.push(obstacle(
                    board,
                    track_shape(track)?,
                    half_width,
                    own_clearance,
                    Some(track.net),
                )?);
            }
            RouteItem::Via(via) if via.net != net => {
                if let Some(stack) = board.vias.iter().find(|stack| stack.id == via.stack) {
                    if stack.span.contains(&layer) {
                        if let Some(shape) = via_shape(board, via)? {
                            obstacles.push(obstacle(
                                board,
                                shape,
                                half_width,
                                own_clearance,
                                Some(via.net),
                            )?);
                        }
                    }
                } else {
                    return Err(RouterError::InvalidBoard(format!(
                        "unknown via stack {}",
                        via.stack.0
                    )));
                }
            }
            _ => {}
        }
    }
    for keepout in &board.keepouts {
        if keepout.layers.contains(&layer) && !keepout.allow_tracks {
            for shape in keepout_shapes(keepout)? {
                obstacles.push(Obstacle {
                    expanded: offset_shape(
                        &shape,
                        half_width
                            .as_i64()
                            .checked_add(own_clearance.as_i64())
                            .map(Nm::from_nm)
                            .ok_or_else(|| {
                                RouterError::InvalidRules("clearance overflow".into())
                            })?,
                    )?,
                    original: shape,
                    clearance: half_width
                        .as_i64()
                        .checked_add(own_clearance.as_i64())
                        .map(Nm::from_nm)
                        .ok_or_else(|| RouterError::InvalidRules("clearance overflow".into()))?,
                });
            }
        }
    }
    for zone in crate::zones::zone_obstacles(board, net, layer, half_width, own_clearance)? {
        obstacles.push(Obstacle {
            expanded: offset_shape(&zone.original, zone.clearance)?,
            original: zone.original,
            clearance: zone.clearance,
        });
    }
    obstacles.sort_by(|a, b| {
        shape_key(&a.original)
            .cmp(&shape_key(&b.original))
            .then_with(|| shape_key(&a.expanded).cmp(&shape_key(&b.expanded)))
            .then_with(|| a.clearance.cmp(&b.clearance))
    });
    Ok(obstacles)
}

fn side_covered(mut intervals: Vec<(i64, i64)>, min: i64, max: i64) -> bool {
    intervals.sort_unstable();
    let Some((first, rest)) = intervals.split_first() else {
        return false;
    };
    let (mut start, mut end) = *first;
    if start != min {
        return false;
    }
    for &(next_start, next_end) in rest {
        if next_start > end {
            return false;
        }
        start = start.min(next_start);
        end = end.max(next_end);
    }
    end == max
}

fn rectangular_outline(board: &RoutingBoard) -> Result<Rect, RouterError> {
    let mut segments = board.outline.segments.iter();
    let first = segments
        .next()
        .ok_or_else(|| RouterError::InvalidBoard("board outline is empty".into()))?;
    let mut min = first.start;
    let mut max = first.start;
    for segment in std::iter::once(first).chain(segments) {
        if segment.arc_angle_millideg.is_some_and(|angle| angle != 0) {
            return Err(RouterError::InvalidBoard(
                "arc board outlines are not supported by expansion geometry".into(),
            ));
        }
        if segment.start == segment.end {
            continue;
        }
        if segment.start.x != segment.end.x && segment.start.y != segment.end.y {
            return Err(RouterError::InvalidBoard(
                "board outline must be orthogonal".into(),
            ));
        }
        for position in [segment.start, segment.end] {
            min.x = Nm::from_nm(min.x.as_i64().min(position.x.as_i64()));
            min.y = Nm::from_nm(min.y.as_i64().min(position.y.as_i64()));
            max.x = Nm::from_nm(max.x.as_i64().max(position.x.as_i64()));
            max.y = Nm::from_nm(max.y.as_i64().max(position.y.as_i64()));
        }
    }
    if min.x == max.x || min.y == max.y {
        return Err(RouterError::InvalidBoard(
            "board outline has zero area".into(),
        ));
    }
    let mut bottom = Vec::new();
    let mut top = Vec::new();
    let mut left = Vec::new();
    let mut right = Vec::new();
    for segment in &board.outline.segments {
        if segment.start.y == segment.end.y {
            let interval = (
                segment.start.x.as_i64().min(segment.end.x.as_i64()),
                segment.start.x.as_i64().max(segment.end.x.as_i64()),
            );
            if segment.start.y == min.y {
                bottom.push(interval);
            } else if segment.start.y == max.y {
                top.push(interval);
            } else {
                return Err(RouterError::InvalidBoard(
                    "board outline is not rectangular".into(),
                ));
            }
        } else {
            let interval = (
                segment.start.y.as_i64().min(segment.end.y.as_i64()),
                segment.start.y.as_i64().max(segment.end.y.as_i64()),
            );
            if segment.start.x == min.x {
                left.push(interval);
            } else if segment.start.x == max.x {
                right.push(interval);
            } else {
                return Err(RouterError::InvalidBoard(
                    "board outline is not rectangular".into(),
                ));
            }
        }
    }
    if !side_covered(bottom, min.x.as_i64(), max.x.as_i64())
        || !side_covered(top, min.x.as_i64(), max.x.as_i64())
        || !side_covered(left, min.y.as_i64(), max.y.as_i64())
        || !side_covered(right, min.y.as_i64(), max.y.as_i64())
    {
        return Err(RouterError::InvalidBoard(
            "board outline is not closed and rectangular".into(),
        ));
    }
    Ok(Rect::from_min_max(
        Point::new(min.x, min.y),
        Point::new(max.x, max.y),
    ))
}

fn board_bounds(board: &RoutingBoard, margin: Nm) -> Result<Rect, RouterError> {
    let outline = rectangular_outline(board)?;
    let bounds = Rect::from_min_max(
        Point::new(
            Nm::from_nm(outline.min.x.as_i64().saturating_add(margin.as_i64())),
            Nm::from_nm(outline.min.y.as_i64().saturating_add(margin.as_i64())),
        ),
        Point::new(
            Nm::from_nm(outline.max.x.as_i64().saturating_sub(margin.as_i64())),
            Nm::from_nm(outline.max.y.as_i64().saturating_sub(margin.as_i64())),
        ),
    );
    if bounds.min.x > bounds.max.x || bounds.min.y > bounds.max.y {
        return Err(RouterError::InvalidBoard(
            "board outline leaves no routing area".into(),
        ));
    }
    Ok(bounds)
}

fn rect_interior_intersects_shape(rect: Rect, shape: &Shape) -> bool {
    match shape {
        Shape::Rect(other) => {
            rect.min.x < other.max.x
                && rect.max.x > other.min.x
                && rect.min.y < other.max.y
                && rect.max.y > other.min.y
        }
        Shape::Circle(circle) => {
            let nearest_x = circle
                .center
                .x
                .as_i64()
                .max(rect.min.x.as_i64())
                .min(rect.max.x.as_i64());
            let nearest_y = circle
                .center
                .y
                .as_i64()
                .max(rect.min.y.as_i64())
                .min(rect.max.y.as_i64());
            let dx = nearest_x as i128 - circle.center.x.as_i64() as i128;
            let dy = nearest_y as i128 - circle.center.y.as_i64() as i128;
            dx * dx + dy * dy < square(circle.radius.as_i64() as i128)
        }
        _ => shapes_intersect(&Shape::Rect(rect), shape),
    }
}

fn square(value: i128) -> i128 {
    value * value
}

pub fn build_expansion_space(
    board: &RoutingBoard,
    net: NetId,
) -> Result<ExpansionSpace, RouterError> {
    let layer = board
        .layers
        .iter()
        .filter(|layer| layer.kind == LayerKind::Signal)
        .min_by_key(|layer| layer.id)
        .map(|layer| layer.id)
        .ok_or_else(|| RouterError::InvalidBoard("board has no signal layer".into()))?;
    build_expansion_space_on_layer(board, net, layer)
}

pub fn build_expansion_space_on_layer(
    board: &RoutingBoard,
    net: NetId,
    layer: LayerId,
) -> Result<ExpansionSpace, RouterError> {
    if !board.layers.iter().any(|candidate| candidate.id == layer) {
        return Err(RouterError::InvalidBoard(format!(
            "unknown layer {}",
            layer.0
        )));
    }
    let class = class_for_net(board, net)?;
    let width = class
        .map(|class| class.width.preferred)
        .unwrap_or(Nm::from_nm(200_000));
    let own_clearance = class
        .map(|class| class.clearance.minimum)
        .unwrap_or(Nm::ZERO);
    if width.as_i64() <= 0 || own_clearance.as_i64() < 0 {
        return Err(RouterError::InvalidRules(
            "trace width must be positive and clearance non-negative".into(),
        ));
    }
    let half_width = Nm::from_nm(width.as_i64() / 2);
    let clearance = half_width
        .as_i64()
        .checked_add(own_clearance.as_i64())
        .map(Nm::from_nm)
        .ok_or_else(|| RouterError::InvalidRules("clearance overflow".into()))?;
    let edge_clearance = half_width
        .as_i64()
        .checked_add(DEFAULT_EDGE_CLEARANCE.as_i64())
        .map(Nm::from_nm)
        .ok_or_else(|| RouterError::InvalidRules("edge clearance overflow".into()))?;
    let bounds = board_bounds(
        board,
        Nm::from_nm(clearance.as_i64().max(edge_clearance.as_i64())),
    )?;
    let obstacles = collect_obstacles(board, net, layer, half_width, own_clearance)?;
    let door_clearance = obstacles
        .iter()
        .map(|obstacle| obstacle.clearance)
        .max()
        .unwrap_or(clearance);
    let mut xs = BTreeSet::from([bounds.min.x.as_i64(), bounds.max.x.as_i64()]);
    let mut ys = BTreeSet::from([bounds.min.y.as_i64(), bounds.max.y.as_i64()]);
    for obstacle in &obstacles {
        let obstacle_bounds = obstacle.expanded.bounds();
        for value in [
            obstacle_bounds.min.x.as_i64(),
            obstacle_bounds.max.x.as_i64(),
        ] {
            if value > bounds.min.x.as_i64() && value < bounds.max.x.as_i64() {
                xs.insert(value);
            }
        }
        for value in [
            obstacle_bounds.min.y.as_i64(),
            obstacle_bounds.max.y.as_i64(),
        ] {
            if value > bounds.min.y.as_i64() && value < bounds.max.y.as_i64() {
                ys.insert(value);
            }
        }
    }
    let xs = xs.into_iter().collect::<Vec<_>>();
    let ys = ys.into_iter().collect::<Vec<_>>();
    let x_count = xs.len() - 1;
    let y_count = ys.len() - 1;
    let mut grid = vec![None; x_count * y_count];
    let mut cells = Vec::new();
    for y in 0..y_count {
        for x in 0..x_count {
            let cell = Rect::from_min_max(
                Point::new(Nm::from_nm(xs[x]), Nm::from_nm(ys[y])),
                Point::new(Nm::from_nm(xs[x + 1]), Nm::from_nm(ys[y + 1])),
            );
            if obstacles
                .iter()
                .any(|obstacle| rect_interior_intersects_shape(cell, &obstacle.expanded))
            {
                continue;
            }
            let grid_index = y * x_count + x;
            cells.push((cell, grid_index));
        }
    }
    cells.sort_by(|a, b| {
        a.0.min
            .x
            .cmp(&b.0.min.x)
            .then_with(|| a.0.min.y.cmp(&b.0.min.y))
            .then_with(|| a.0.max.x.cmp(&b.0.max.x))
            .then_with(|| a.0.max.y.cmp(&b.0.max.y))
    });
    let mut rooms = Vec::new();
    for (index, (bounds, grid_index)) in cells.into_iter().enumerate() {
        let id = RoomId(index as u64 + 1);
        rooms.push(Room { id, bounds });
        grid[grid_index] = Some(id);
    }
    let room_at = |x: usize, y: usize| grid.get(y * x_count + x).copied().flatten();
    let mut candidates = Vec::new();
    for y in 0..y_count {
        for x in 0..x_count.saturating_sub(1) {
            if let (Some(a), Some(b)) = (room_at(x, y), room_at(x + 1, y)) {
                candidates.push((
                    a,
                    b,
                    Segment::new(
                        Point::new(Nm::from_nm(xs[x + 1]), Nm::from_nm(ys[y])),
                        Point::new(Nm::from_nm(xs[x + 1]), Nm::from_nm(ys[y + 1])),
                    ),
                ));
            }
        }
    }
    for y in 0..y_count.saturating_sub(1) {
        for x in 0..x_count {
            if let (Some(a), Some(b)) = (room_at(x, y), room_at(x, y + 1)) {
                candidates.push((
                    a,
                    b,
                    Segment::new(
                        Point::new(Nm::from_nm(xs[x]), Nm::from_nm(ys[y + 1])),
                        Point::new(Nm::from_nm(xs[x + 1]), Nm::from_nm(ys[y + 1])),
                    ),
                ));
            }
        }
    }
    candidates.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.start.cmp(&b.2.start))
            .then_with(|| a.2.end.cmp(&b.2.end))
    });
    let mut space = ExpansionSpace {
        layer,
        bounds,
        rooms,
        doors: Vec::new(),
        obstacles,
        clearance,
    };
    for (a, b, segment) in candidates {
        if door_segment_valid(&space, a, b, segment, door_clearance) {
            space.doors.push(Door {
                id: DoorId(space.doors.len() as u64 + 1),
                a,
                b,
                segment,
                clearance: door_clearance,
            });
        }
    }
    Ok(space)
}
