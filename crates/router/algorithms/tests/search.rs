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
