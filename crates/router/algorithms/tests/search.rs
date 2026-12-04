use humming_router_algorithms::astar::{astar, CostModel};
use humming_router_algorithms::visibility::{
    build_visibility_graph, NodeId, SearchEdge, SearchGraph, SearchNode,
};
use humming_router_geometry::{segment_intersects_shape, Point, Rect, Segment, Shape};
use humming_router_io::read_dsn;
use humming_router_types::Nm;

fn square_graph() -> SearchGraph {
    SearchGraph {
        nodes: vec![
            SearchNode {
                id: NodeId(1),
                position: Point::new(Nm::from_nm(0), Nm::from_nm(0)),
            },
            SearchNode {
                id: NodeId(2),
                position: Point::new(Nm::from_nm(10), Nm::from_nm(0)),
            },
            SearchNode {
                id: NodeId(3),
                position: Point::new(Nm::from_nm(10), Nm::from_nm(10)),
            },
            SearchNode {
                id: NodeId(4),
                position: Point::new(Nm::from_nm(0), Nm::from_nm(10)),
            },
        ],
        edges: vec![
            SearchEdge {
                from: NodeId(1),
                to: NodeId(2),
                length: Nm::from_nm(10),
            },
            SearchEdge {
                from: NodeId(2),
                to: NodeId(3),
                length: Nm::from_nm(10),
            },
            SearchEdge {
                from: NodeId(3),
                to: NodeId(4),
                length: Nm::from_nm(10),
            },
            SearchEdge {
                from: NodeId(4),
                to: NodeId(1),
                length: Nm::from_nm(10),
            },
        ],
        start: NodeId(1),
        goal: NodeId(3),
    }
}

#[test]
fn routes_around_rectangular_obstacle() {
    let board = read_dsn(include_str!("../../../../fixtures/router/obstacles.dsn")).unwrap();
    let signal = board.nets.iter().find(|net| net.name == "SIG").unwrap();
    let graph = build_visibility_graph(
        &board,
        signal.pads[0],
        signal.pads[1],
        Nm::from_nm(200_000),
        Nm::from_nm(200_000),
    )
    .unwrap();
    assert!(graph.edges.iter().all(|edge| {
        let a = graph
            .nodes
            .iter()
            .find(|node| node.id == edge.from)
            .unwrap()
            .position;
        let b = graph
            .nodes
            .iter()
            .find(|node| node.id == edge.to)
            .unwrap()
            .position;
        a.x == b.x || a.y == b.y
    }));

    let path = astar(&graph, graph.start, graph.goal, &CostModel::default()).unwrap();
    let obstacle_pad = board
        .pads
        .iter()
        .find(|pad| {
            pad.number == "1"
                && pad.net
                    == board
                        .nets
                        .iter()
                        .find(|net| net.name == "OTHER")
                        .map(|net| net.id)
        })
        .unwrap();
    let obstacle = Shape::Rect(Rect::new(
        Point::new(
            Nm::from_nm(obstacle_pad.position.x.as_i64() - obstacle_pad.size.width.as_i64() / 2),
            Nm::from_nm(obstacle_pad.position.y.as_i64() - obstacle_pad.size.height.as_i64() / 2),
        ),
        Point::new(
            Nm::from_nm(obstacle_pad.position.x.as_i64() + obstacle_pad.size.width.as_i64() / 2),
            Nm::from_nm(obstacle_pad.position.y.as_i64() + obstacle_pad.size.height.as_i64() / 2),
        ),
    ));
    for pair in path.windows(2) {
        let a = graph
            .nodes
            .iter()
            .find(|node| node.id == pair[0])
            .unwrap()
            .position;
        let b = graph
            .nodes
            .iter()
            .find(|node| node.id == pair[1])
            .unwrap()
            .position;
        assert!(!segment_intersects_shape(&Segment::new(a, b), &obstacle));
    }
}

#[test]
fn equal_cost_paths_use_stable_tie_breaking() {
    let graph = square_graph();
    let first = astar(&graph, NodeId(1), NodeId(3), &CostModel::default()).unwrap();
    let second = astar(&graph, NodeId(1), NodeId(3), &CostModel::default()).unwrap();
    assert_eq!(first, second);
    assert_eq!(first, vec![NodeId(1), NodeId(2), NodeId(3)]);
}

#[test]
fn missing_goal_returns_no_path() {
    let graph = square_graph();
    assert!(astar(&graph, NodeId(1), NodeId(99), &CostModel::default()).is_none());
}

/// From (0, 0) to (2, 2) mm: a 4.00 mm staircase with three bends, or a 4.04 mm detour with two.
fn staircase_or_detour() -> SearchGraph {
    let um = |x: i64, y: i64| Point::new(Nm::from_nm(x * 1_000), Nm::from_nm(y * 1_000));
    let nodes = [
        um(0, 0),     // 1 start
        um(1_000, 0), // 2 staircase
        um(1_000, 1_000),
        um(2_000, 1_000),
        um(2_000, 2_000), // 5 goal
        um(0, 2_020),     // 6 detour
        um(2_000, 2_020),
    ];
    let links = [(1, 2), (2, 3), (3, 4), (4, 5), (1, 6), (6, 7), (7, 5)];
    SearchGraph {
        nodes: nodes
            .iter()
            .enumerate()
            .map(|(index, position)| SearchNode {
                id: NodeId(index as u64 + 1),
                position: *position,
            })
            .collect(),
        edges: links
            .iter()
            .map(|(from, to)| {
                let (a, b) = (nodes[*from - 1], nodes[*to - 1]);
                SearchEdge {
                    from: NodeId(*from as u64),
                    to: NodeId(*to as u64),
                    length: Nm::from_nm(
                        (a.x.as_i64() - b.x.as_i64()).abs() + (a.y.as_i64() - b.y.as_i64()).abs(),
                    ),
                }
            })
            .collect(),
        start: NodeId(1),
        goal: NodeId(5),
    }
}

#[test]
fn the_bend_penalty_is_large_enough_to_trade_length_for_fewer_bends() {
    let graph = staircase_or_detour();
    // 4.04 mm + 2 x 0.1 mm beats 4.00 mm + 3 x 0.1 mm.
    let path = astar(&graph, graph.start, graph.goal, &CostModel::default()).unwrap();
    assert_eq!(path, vec![NodeId(1), NodeId(6), NodeId(7), NodeId(5)]);
    // The old 0.5 nm penalty made bends free, so the shorter staircase always won.
    let free_bends = CostModel {
        bend_penalty: 0.5,
        ..CostModel::default()
    };
    let path = astar(&graph, graph.start, graph.goal, &free_bends).unwrap();
    assert_eq!(
        path,
        vec![NodeId(1), NodeId(2), NodeId(3), NodeId(4), NodeId(5)]
    );
}
