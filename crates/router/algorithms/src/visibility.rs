use humming_router_geometry::{
    point_in_shape, segment_intersects_shape, Circle, Point, Rect, Segment, Shape,
};
use humming_router_types::{
    CopperItem, Nm, Pad, PadId, PadShape, Position, RouteItem, RouterError, RoutingBoard,
};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct NodeId(pub u64);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchNode {
    pub id: NodeId,
    pub position: Point,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchEdge {
    pub from: NodeId,
    pub to: NodeId,
    pub length: Nm,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchGraph {
    pub nodes: Vec<SearchNode>,
    pub edges: Vec<SearchEdge>,
    pub start: NodeId,
    pub goal: NodeId,
}

fn point(position: Position) -> Point {
    Point::new(position.x, position.y)
}

fn pad_obstacle(pad: &Pad, margin: Nm) -> Shape {
    match pad.shape {
        PadShape::Circle => Shape::Circle(Circle::new(
            Point::new(pad.position.x, pad.position.y),
            Nm::from_nm(pad.size.width.as_i64() / 2 + margin.as_i64()),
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
            Shape::Rect(
                Rect::new(
                    Point::new(
                        Nm::from_nm(pad.position.x.as_i64() - width.as_i64() / 2),
                        Nm::from_nm(pad.position.y.as_i64() - height.as_i64() / 2),
                    ),
                    Point::new(
                        Nm::from_nm(pad.position.x.as_i64() + width.as_i64() / 2),
                        Nm::from_nm(pad.position.y.as_i64() + height.as_i64() / 2),
                    ),
                )
                .expanded(margin),
            )
        }
    }
}

fn collect_obstacles(board: &RoutingBoard, start: PadId, goal: PadId, margin: Nm) -> Vec<Shape> {
    let mut obstacles = Vec::new();
    for pad in &board.pads {
        if pad.id != start && pad.id != goal {
            obstacles.push(pad_obstacle(pad, margin));
        }
    }
    for item in &board.fixed_copper {
        match item {
            CopperItem::Track(track) => obstacles.push(Shape::Rect(
                Segment::new(point(track.start), point(track.end))
                    .bounds()
                    .expanded(Nm::from_nm(track.width.as_i64() / 2 + margin.as_i64())),
            )),
            CopperItem::Via(via) => {
                if let Some(stack) = board.vias.iter().find(|stack| stack.id == via.stack) {
                    obstacles.push(Shape::Circle(Circle::new(
                        Point::new(via.position.x, via.position.y),
                        Nm::from_nm(stack.diameter.as_i64() / 2 + margin.as_i64()),
                    )));
                }
            }
        }
    }
    for route in &board.existing_routes {
        if let RouteItem::Track(track) = route {
            if track.fixed {
                obstacles.push(Shape::Rect(
                    Segment::new(point(track.start), point(track.end))
                        .bounds()
                        .expanded(Nm::from_nm(track.width.as_i64() / 2 + margin.as_i64())),
                ));
            }
        }
    }
    for keepout in &board.keepouts {
        for segment in &keepout.segments {
            obstacles.push(Shape::Rect(
                Segment::new(point(segment.start), point(segment.end))
                    .bounds()
                    .expanded(margin),
            ));
        }
    }
    obstacles
}

fn board_bounds(board: &RoutingBoard, margin: Nm) -> Option<Rect> {
    let mut segments = board.outline.segments.iter();
    let first = segments.next()?;
    let mut min = first.start;
    let mut max = first.start;
    for segment in std::iter::once(first).chain(segments) {
        for point in [segment.start, segment.end] {
            min.x = Nm::from_nm(min.x.as_i64().min(point.x.as_i64()));
            min.y = Nm::from_nm(min.y.as_i64().min(point.y.as_i64()));
            max.x = Nm::from_nm(max.x.as_i64().max(point.x.as_i64()));
            max.y = Nm::from_nm(max.y.as_i64().max(point.y.as_i64()));
        }
    }
    Some(Rect::from_min_max(
        Point::new(
            Nm::from_nm(min.x.as_i64() + margin.as_i64()),
            Nm::from_nm(min.y.as_i64() + margin.as_i64()),
        ),
        Point::new(
            Nm::from_nm(max.x.as_i64() - margin.as_i64()),
            Nm::from_nm(max.y.as_i64() - margin.as_i64()),
        ),
    ))
}

fn edge_length(a: Point, b: Point) -> Nm {
    Nm::from_nm(
        (a.x.as_i64() as i128 - b.x.as_i64() as i128).abs() as i64
            + (a.y.as_i64() as i128 - b.y.as_i64() as i128).abs() as i64,
    )
}

pub fn build_visibility_graph(
    board: &RoutingBoard,
    start: PadId,
    goal: PadId,
    width: Nm,
    clearance: Nm,
) -> Result<SearchGraph, RouterError> {
    if width.as_i64() <= 0 || clearance.as_i64() < 0 {
        return Err(RouterError::InvalidRules(
            "trace width must be positive and clearance non-negative".into(),
        ));
    }
    let start_pad = board
        .pads
        .iter()
        .find(|pad| pad.id == start)
        .ok_or_else(|| RouterError::InvalidBoard("start pad not found".into()))?;
    let goal_pad = board
        .pads
        .iter()
        .find(|pad| pad.id == goal)
        .ok_or_else(|| RouterError::InvalidBoard("goal pad not found".into()))?;
    let start_point = Point::new(start_pad.position.x, start_pad.position.y);
    let goal_point = Point::new(goal_pad.position.x, goal_pad.position.y);
    let margin = Nm::from_nm(width.as_i64() / 2 + clearance.as_i64());
    let obstacles = collect_obstacles(board, start, goal, margin);
    let bounds = board_bounds(board, margin);

    let mut xs = BTreeSet::from([start_point.x.as_i64(), goal_point.x.as_i64()]);
    let mut ys = BTreeSet::from([start_point.y.as_i64(), goal_point.y.as_i64()]);
    if let Some(bounds) = bounds {
        xs.insert(bounds.min.x.as_i64());
        xs.insert(bounds.max.x.as_i64());
        ys.insert(bounds.min.y.as_i64());
        ys.insert(bounds.max.y.as_i64());
    }
    for obstacle in &obstacles {
        let bounds = obstacle.bounds();
        for value in [bounds.min.x.as_i64() - 1, bounds.max.x.as_i64() + 1] {
            xs.insert(value);
        }
        for value in [bounds.min.y.as_i64() - 1, bounds.max.y.as_i64() + 1] {
            ys.insert(value);
        }
    }

    let mut nodes = Vec::new();
    for x in &xs {
        for y in &ys {
            let point = Point::new(Nm::from_nm(*x), Nm::from_nm(*y));
            if let Some(bounds) = bounds {
                if !bounds.contains(point) {
                    continue;
                }
            }
            if obstacles
                .iter()
                .any(|obstacle| point_in_shape(point, obstacle))
            {
                continue;
            }
            nodes.push(SearchNode {
                id: NodeId(nodes.len() as u64 + 1),
                position: point,
            });
        }
    }
    nodes.sort_by(|a, b| {
        a.position
            .x
            .cmp(&b.position.x)
            .then_with(|| a.position.y.cmp(&b.position.y))
    });
    for (index, node) in nodes.iter_mut().enumerate() {
        node.id = NodeId(index as u64 + 1);
    }
    let find_node = |point: Point| {
        nodes
            .iter()
            .find(|node| node.position == point)
            .map(|node| node.id)
            .ok_or_else(|| RouterError::Geometry("endpoint is blocked by board constraints".into()))
    };
    let start = find_node(start_point)?;
    let goal = find_node(goal_point)?;

    let mut rows: BTreeMap<i64, Vec<NodeId>> = BTreeMap::new();
    let mut columns: BTreeMap<i64, Vec<NodeId>> = BTreeMap::new();
    for node in &nodes {
        rows.entry(node.position.y.as_i64())
            .or_default()
            .push(node.id);
        columns
            .entry(node.position.x.as_i64())
            .or_default()
            .push(node.id);
    }
    let position = |id: NodeId| nodes.iter().find(|node| node.id == id).unwrap().position;
    let mut edges = Vec::new();
    for line in rows.values_mut().chain(columns.values_mut()) {
        line.sort_by_key(|id| position(*id));
        for pair in line.windows(2) {
            let a = position(pair[0]);
            let b = position(pair[1]);
            let segment = Segment::new(a, b);
            if obstacles
                .iter()
                .any(|obstacle| segment_intersects_shape(&segment, obstacle))
            {
                continue;
            }
            let length = edge_length(a, b);
            edges.push(SearchEdge {
                from: pair[0],
                to: pair[1],
                length,
            });
            edges.push(SearchEdge {
                from: pair[1],
                to: pair[0],
                length,
            });
        }
    }
    edges.sort_by(|a, b| a.from.cmp(&b.from).then_with(|| a.to.cmp(&b.to)));
    Ok(SearchGraph {
        nodes,
        edges,
        start,
        goal,
    })
}
