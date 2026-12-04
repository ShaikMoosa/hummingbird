use humming_router_geometry::{
    point_in_shape, segment_intersects_shape, Circle, Point, Rect, Segment, Shape,
};
use humming_router_types::{
    CopperItem, LayerId, NetId, Nm, Pad, PadId, Position, RouteItem, RouterError, RoutingBoard,
    DEFAULT_EDGE_CLEARANCE,
};
use std::collections::{BTreeMap, BTreeSet};

const CLEARANCE_GRID_NM: i64 = 1000;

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

impl SearchGraph {
    /// The position of node `id`, or `None` if the graph has no such node. Builders here number nodes
    /// 1, 2, 3... in order, so that slot is tried first; any other numbering falls back to a scan rather
    /// than reading the wrong node or underflowing on id 0.
    pub fn position(&self, id: NodeId) -> Option<Point> {
        let slot = usize::try_from(id.0).ok()?.checked_sub(1);
        slot.and_then(|slot| self.nodes.get(slot))
            .filter(|node| node.id == id)
            .or_else(|| self.nodes.iter().find(|node| node.id == id))
            .map(|node| node.position)
    }
}

fn point(position: Position) -> Point {
    Point::new(position.x, position.y)
}

fn pad_obstacle(pad: &Pad, margin: Nm) -> Shape {
    crate::route_insert::pad_shape_grown(pad, margin)
}

fn net_clearance(board: &RoutingBoard, net: Option<NetId>) -> Nm {
    net.and_then(|id| board.nets.iter().find(|net| net.id == id))
        .and_then(|net| net.class)
        .and_then(|id| board.classes.iter().find(|class| class.id == id))
        .or_else(|| board.classes.first())
        .map(|class| class.clearance.minimum)
        .unwrap_or(Nm::ZERO)
}

fn obstacle_margin(board: &RoutingBoard, margin: Nm, other_net: Option<NetId>) -> Nm {
    Nm::from_nm(
        margin
            .as_i64()
            .max(net_clearance(board, other_net).as_i64()),
    )
}

fn collect_obstacles(
    board: &RoutingBoard,
    start: PadId,
    goal: PadId,
    margin: Nm,
    half_width: Nm,
    layer: LayerId,
    net: Option<NetId>,
) -> Result<Vec<Shape>, RouterError> {
    let mut obstacles = Vec::new();
    for pad in &board.pads {
        if pad.id != start && pad.id != goal && pad.net != net && pad.layers.contains(&layer) {
            obstacles.push(pad_obstacle(pad, obstacle_margin(board, margin, pad.net)));
        }
    }
    for item in &board.fixed_copper {
        match item {
            CopperItem::Track(track) if track.layer == layer && Some(track.net) != net => {
                obstacles.push(Shape::Rect(
                    Segment::new(point(track.start), point(track.end))
                        .bounds()
                        .expanded(Nm::from_nm(
                            track.width.as_i64() / 2
                                + obstacle_margin(board, margin, Some(track.net)).as_i64(),
                        )),
                ));
            }
            CopperItem::Via(via) if Some(via.net) != net => {
                if let Some(stack) = board
                    .vias
                    .iter()
                    .find(|stack| stack.id == via.stack && stack.span.contains(&layer))
                {
                    obstacles.push(Shape::Circle(Circle::new(
                        Point::new(via.position.x, via.position.y),
                        Nm::from_nm(
                            stack.diameter.as_i64() / 2
                                + obstacle_margin(board, margin, Some(via.net)).as_i64(),
                        ),
                    )));
                }
            }
            _ => {}
        }
    }
    for route in &board.existing_routes {
        match route {
            RouteItem::Track(track) if track.layer == layer && Some(track.net) != net => {
                obstacles.push(Shape::Rect(
                    Segment::new(point(track.start), point(track.end))
                        .bounds()
                        .expanded(Nm::from_nm(
                            track.width.as_i64() / 2
                                + obstacle_margin(board, margin, Some(track.net)).as_i64(),
                        )),
                ));
            }
            RouteItem::Via(via) if Some(via.net) != net => {
                if let Some(stack) = board
                    .vias
                    .iter()
                    .find(|stack| stack.id == via.stack && stack.span.contains(&layer))
                {
                    obstacles.push(Shape::Circle(Circle::new(
                        Point::new(via.position.x, via.position.y),
                        Nm::from_nm(
                            stack.diameter.as_i64() / 2
                                + obstacle_margin(board, margin, Some(via.net)).as_i64(),
                        ),
                    )));
                }
            }
            _ => {}
        }
    }
    for keepout in &board.keepouts {
        if keepout.layers.contains(&layer) && !keepout.allow_tracks {
            // The interior of a closed keepout blocks as well as the band within `margin` of its edges.
            if let Some(polygon) = crate::route_insert::keepout_polygon(keepout) {
                obstacles.push(Shape::Polygon(polygon));
            }
            for segment in &keepout.segments {
                obstacles.push(crate::route_insert::keepout_edge_band(segment, margin));
            }
        }
    }
    let own_clearance = margin
        .as_i64()
        .checked_sub(half_width.as_i64())
        .map(Nm::from_nm)
        .ok_or_else(|| RouterError::InvalidRules("clearance overflow".into()))?;
    let zone_obstacles = match net {
        Some(net) => crate::zones::zone_obstacles(board, net, layer, half_width, own_clearance)?,
        None => crate::zones::zone_obstacles_all(board, layer, half_width, own_clearance)?,
    };
    obstacles.extend(
        zone_obstacles
            .into_iter()
            .map(|obstacle| match obstacle.original {
                Shape::Rect(rect) => Shape::Rect(rect.expanded(obstacle.clearance)),
                original => original,
            }),
    );
    Ok(obstacles)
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

pub fn build_visibility_graph_on_layer(
    board: &RoutingBoard,
    start: PadId,
    goal: PadId,
    layer: LayerId,
    width: Nm,
    clearance: Nm,
    net: Option<NetId>,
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
    let mut obstacles = collect_obstacles(
        board,
        start,
        goal,
        margin,
        Nm::from_nm(width.as_i64() / 2),
        layer,
        net,
    )?;
    let edge_margin = Nm::from_nm(
        margin
            .as_i64()
            .max(width.as_i64() / 2 + DEFAULT_EDGE_CLEARANCE.as_i64()),
    );
    let bounds = board_bounds(board, edge_margin);
    // A shaped outline (L, notch, chamfer) is more than its bounding box: nodes outside it are dropped
    // below, and a band within the edge margin of every edge blocks paths that would cut a corner.
    let outline = crate::route_insert::shaped_outline(board).map(Shape::Polygon);
    if outline.is_some() {
        obstacles.extend(
            board
                .outline
                .segments
                .iter()
                .map(|segment| crate::route_insert::keepout_edge_band(segment, edge_margin)),
        );
    }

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
        for value in [
            bounds.min.x.as_i64() - CLEARANCE_GRID_NM,
            bounds.max.x.as_i64() + CLEARANCE_GRID_NM,
        ] {
            xs.insert(value);
        }
        for value in [
            bounds.min.y.as_i64() - CLEARANCE_GRID_NM,
            bounds.max.y.as_i64() + CLEARANCE_GRID_NM,
        ] {
            ys.insert(value);
        }
    }

    let indexed_obstacles = obstacles
        .iter()
        .map(|obstacle| (obstacle, obstacle.bounds()))
        .collect::<Vec<_>>();

    let mut nodes = Vec::new();
    for x in &xs {
        for y in &ys {
            let point = Point::new(Nm::from_nm(*x), Nm::from_nm(*y));
            if let Some(bounds) = bounds {
                if !bounds.contains(point) {
                    continue;
                }
            }
            if outline
                .as_ref()
                .is_some_and(|outline| !point_in_shape(point, outline))
            {
                continue;
            }
            if indexed_obstacles
                .iter()
                .any(|(obstacle, bounds)| bounds.contains(point) && point_in_shape(point, obstacle))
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
    let positions = nodes
        .iter()
        .map(|node| (node.id, node.position))
        .collect::<std::collections::BTreeMap<_, _>>();
    let position = |id: NodeId| positions[&id];
    let mut edges = Vec::new();
    for line in rows.values_mut().chain(columns.values_mut()) {
        line.sort_by_key(|id| position(*id));
        for pair in line.windows(2) {
            let a = position(pair[0]);
            let b = position(pair[1]);
            let segment = Segment::new(a, b);
            let segment_bounds = segment.bounds();
            if indexed_obstacles.iter().any(|(obstacle, bounds)| {
                bounds.intersects(segment_bounds) && segment_intersects_shape(&segment, obstacle)
            }) {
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

pub fn build_visibility_graph(
    board: &RoutingBoard,
    start: PadId,
    goal: PadId,
    width: Nm,
    clearance: Nm,
) -> Result<SearchGraph, RouterError> {
    build_visibility_graph_on_layer(board, start, goal, LayerId(0), width, clearance, None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use humming_router_io::read_dsn;
    use humming_router_types::{Keepout, OutlineSegment, Position, Via};

    fn board() -> RoutingBoard {
        read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap()
    }

    fn gnd_pads(board: &RoutingBoard) -> (NetId, PadId, PadId) {
        let net = board.nets.iter().find(|net| net.name == "GND").unwrap();
        (net.id, net.pads[0], net.pads[1])
    }

    #[test]
    fn obstacle_margin_uses_the_stricter_net_clearance() {
        let mut board = board();
        let (net, start, goal) = gnd_pads(&board);
        let vcc = board.nets.iter().find(|net| net.name == "VCC").unwrap().id;
        let default_class = board
            .nets
            .iter()
            .find(|candidate| candidate.id == net)
            .unwrap()
            .class
            .unwrap();
        let class_index = board
            .classes
            .iter()
            .position(|class| class.id == default_class)
            .unwrap();
        let mut strict_class = board.classes[class_index].clone();
        strict_class.id = humming_router_types::NetClassId(99);
        strict_class.nets = vec![vcc];
        strict_class.clearance.minimum = Nm::from_nm(800_000);
        board.classes[class_index].nets.retain(|id| *id == net);
        board.classes.push(strict_class);
        board
            .nets
            .iter_mut()
            .find(|candidate| candidate.id == vcc)
            .unwrap()
            .class = Some(humming_router_types::NetClassId(99));
        board
            .nets
            .iter_mut()
            .find(|candidate| candidate.id == net)
            .unwrap()
            .class = Some(default_class);
        let obstacles = collect_obstacles(
            &board,
            start,
            goal,
            Nm::from_nm(300_000),
            Nm::ZERO,
            LayerId(0),
            Some(net),
        )
        .unwrap();
        let point = Point::new(Nm::from_nm(10_000_000), Nm::from_nm(-5_800_000));
        assert!(obstacles
            .iter()
            .any(|obstacle| point_in_shape(point, obstacle)));
    }

    #[test]
    fn foreign_vias_only_block_layers_in_their_span() {
        let mut board = board();
        let (net, start, goal) = gnd_pads(&board);
        let vcc = board.nets.iter().find(|net| net.name == "VCC").unwrap().id;
        let position = Position {
            x: Nm::from_nm(10_000_000),
            y: Nm::from_nm(-5_000_000),
        };
        board.vias[0].span = vec![LayerId(1)];
        board.existing_routes.push(RouteItem::Via(Via {
            id: humming_router_types::CopperItemId(99),
            net: vcc,
            position,
            stack: board.vias[0].id,
            fixed: false,
        }));
        let front = collect_obstacles(
            &board,
            start,
            goal,
            Nm::ZERO,
            Nm::ZERO,
            LayerId(0),
            Some(net),
        )
        .unwrap();
        assert!(!front.iter().any(|obstacle| matches!(
            obstacle,
            Shape::Circle(circle) if circle.center == Point::new(position.x, position.y)
        )));
        let back = collect_obstacles(
            &board,
            start,
            goal,
            Nm::ZERO,
            Nm::ZERO,
            LayerId(1),
            Some(net),
        )
        .unwrap();
        assert!(back.iter().any(|obstacle| matches!(
            obstacle,
            Shape::Circle(circle) if circle.center == Point::new(position.x, position.y)
        )));
    }

    #[test]
    fn track_forbidden_keepouts_are_obstacles_even_when_vias_are_allowed() {
        let mut board = board();
        let (net, start, goal) = gnd_pads(&board);
        board.keepouts.push(Keepout {
            id: humming_router_types::CopperItemId(99),
            layers: vec![LayerId(0)],
            segments: vec![OutlineSegment {
                start: Position {
                    x: Nm::from_nm(9_000_000),
                    y: Nm::from_nm(-6_000_000),
                },
                end: Position {
                    x: Nm::from_nm(11_000_000),
                    y: Nm::from_nm(-6_000_000),
                },
                arc_angle_millideg: None,
            }],
            allow_tracks: false,
            allow_vias: true,
            allow_copper_pour: false,
        });
        let obstacles = collect_obstacles(
            &board,
            start,
            goal,
            Nm::ZERO,
            Nm::ZERO,
            LayerId(0),
            Some(net),
        )
        .unwrap();
        let point = Point::new(Nm::from_nm(10_000_000), Nm::from_nm(-6_000_000));
        assert!(obstacles
            .iter()
            .any(|obstacle| point_in_shape(point, obstacle)));
    }

    #[test]
    fn node_positions_are_looked_up_by_id_not_by_slot() {
        let at = |x: i64| Point::new(Nm::from_nm(x), Nm::ZERO);
        let graph = SearchGraph {
            nodes: vec![
                SearchNode {
                    id: NodeId(7),
                    position: at(70),
                },
                SearchNode {
                    id: NodeId(2),
                    position: at(20),
                },
            ],
            edges: Vec::new(),
            start: NodeId(7),
            goal: NodeId(2),
        };
        // Id 7 has no slot 6, and slot 1 holds id 2: both need the lookup by id.
        assert_eq!(graph.position(NodeId(7)), Some(at(70)));
        assert_eq!(graph.position(NodeId(2)), Some(at(20)));
        // Id 0 used to underflow `id - 1`.
        assert_eq!(graph.position(NodeId(0)), None);
        assert_eq!(graph.position(NodeId(3)), None);
    }

    #[test]
    fn a_diagonal_edge_with_no_margin_blocks_only_the_edge() {
        let edge = OutlineSegment {
            start: Position {
                x: Nm::from_nm(0),
                y: Nm::from_nm(0),
            },
            end: Position {
                x: Nm::from_nm(10_000_000),
                y: Nm::from_nm(10_000_000),
            },
            arc_angle_millideg: None,
        };
        let band = crate::route_insert::keepout_edge_band(&edge, Nm::ZERO);
        let at = |x: i64, y: i64| Point::new(Nm::from_nm(x), Nm::from_nm(y));
        assert!(
            point_in_shape(at(5_000_000, 5_000_000), &band),
            "on the edge"
        );
        // Inside the edge's bounding box, 3.5 mm off the line: the old bounding box blocked it.
        assert!(!point_in_shape(at(7_500_000, 2_500_000), &band));
    }

    #[test]
    fn a_diagonal_keepout_blocks_its_interior_and_edge_band_but_not_the_space_beside_it() {
        let mut board = board();
        let (net, start, goal) = gnd_pads(&board);
        let margin = Nm::from_nm(200_000);
        let before =
            collect_obstacles(&board, start, goal, margin, Nm::ZERO, LayerId(0), Some(net))
                .unwrap()
                .len();
        let mm = |x: i64, y: i64| Position {
            x: Nm::from_nm(x * 1_000_000),
            y: Nm::from_nm(y * 1_000_000),
        };
        // A right triangle whose hypotenuse runs from (6, -6) to (14, -14).
        let corners = [mm(6, -6), mm(14, -14), mm(6, -14)];
        board.keepouts.push(Keepout {
            id: humming_router_types::CopperItemId(99),
            layers: vec![LayerId(0)],
            segments: corners
                .iter()
                .zip(corners.iter().cycle().skip(1))
                .map(|(start, end)| OutlineSegment {
                    start: *start,
                    end: *end,
                    arc_angle_millideg: None,
                })
                .collect(),
            allow_tracks: false,
            allow_vias: false,
            allow_copper_pour: false,
        });
        let obstacles =
            collect_obstacles(&board, start, goal, margin, Nm::ZERO, LayerId(0), Some(net))
                .unwrap();
        let keepout = &obstacles[before..];
        let blocked = |x: i64, y: i64| {
            let point = Point::new(Nm::from_nm(x), Nm::from_nm(y));
            keepout
                .iter()
                .any(|obstacle| point_in_shape(point, obstacle))
        };
        // Deep inside the triangle, never near an edge.
        assert!(blocked(8_000_000, -12_000_000));
        // 0.1 mm outside the hypotenuse, inside the margin band.
        assert!(blocked(10_070_711, -9_929_289));
        // Inside the triangle's bounding box, 1.4 mm beyond the hypotenuse: free.
        assert!(!blocked(12_000_000, -8_000_000));
    }
}
