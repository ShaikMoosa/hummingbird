use humming_router_algorithms::astar::{astar, CostModel};
use humming_router_algorithms::route_insert::{insert_route, insert_via};
use humming_router_algorithms::visibility::build_visibility_graph;
use humming_router_engine::validate::validate_routes;
use humming_router_geometry::Point;
use humming_router_io::read_dsn;
use humming_router_types::{LayerId, NetId, Nm, RouteItem, ViolationKind};

fn board() -> humming_router_types::RoutingBoard {
    read_dsn(include_str!("../../../../fixtures/router/obstacles.dsn")).unwrap()
}

fn signal_net(board: &humming_router_types::RoutingBoard) -> NetId {
    board.nets.iter().find(|net| net.name == "SIG").unwrap().id
}

#[test]
fn clean_route_has_no_violations() {
    let board = board();
    let net = signal_net(&board);
    let graph = build_visibility_graph(
        &board,
        board
            .nets
            .iter()
            .find(|candidate| candidate.id == net)
            .unwrap()
            .pads[0],
        board
            .nets
            .iter()
            .find(|candidate| candidate.id == net)
            .unwrap()
            .pads[1],
        Nm::from_nm(200_000),
        Nm::from_nm(200_000),
    )
    .unwrap();
    let path = astar(&graph, graph.start, graph.goal, &CostModel::default()).unwrap();
    let points = path
        .iter()
        .map(|id| {
            graph
                .nodes
                .iter()
                .find(|node| node.id == *id)
                .unwrap()
                .position
        })
        .collect::<Vec<_>>();
    let mut next_id = 1;
    let routes = insert_route(
        &board,
        &points,
        net,
        LayerId(0),
        Nm::from_nm(200_000),
        &mut next_id,
    )
    .unwrap();
    assert!(validate_routes(&board, &routes).is_empty());
}

#[test]
fn shorting_another_net_is_reported() {
    let board = board();
    let net = signal_net(&board);
    let start = board
        .pads
        .iter()
        .find(|pad| {
            pad.id
                == board
                    .nets
                    .iter()
                    .find(|candidate| candidate.id == net)
                    .unwrap()
                    .pads[0]
        })
        .unwrap();
    let obstacle = board
        .pads
        .iter()
        .find(|pad| {
            pad.net
                == board
                    .nets
                    .iter()
                    .find(|net| net.name == "OTHER")
                    .map(|net| net.id)
        })
        .unwrap();
    let path = vec![
        Point::new(start.position.x, start.position.y),
        Point::new(obstacle.position.x, obstacle.position.y),
    ];
    let mut next_id = 1;
    let routes = insert_route(
        &board,
        &path,
        net,
        LayerId(0),
        Nm::from_nm(200_000),
        &mut next_id,
    )
    .unwrap();
    let violations = validate_routes(&board, &routes);
    assert!(violations
        .iter()
        .any(|violation| violation.kind == ViolationKind::Short));
    assert!(violations
        .iter()
        .any(|violation| violation.item.is_some() && violation.net == Some(net)));
}

#[test]
fn violations_are_stable_and_width_rules_are_enforced() {
    let board = board();
    let net = signal_net(&board);
    let start = board
        .pads
        .iter()
        .find(|pad| {
            pad.id
                == board
                    .nets
                    .iter()
                    .find(|candidate| candidate.id == net)
                    .unwrap()
                    .pads[0]
        })
        .unwrap();
    let path = vec![
        Point::new(start.position.x, start.position.y),
        Point::new(Nm::from_nm(8_000_000), start.position.y),
    ];
    let mut next_id = 1;
    let routes = insert_route(
        &board,
        &path,
        net,
        LayerId(0),
        Nm::from_nm(100_000),
        &mut next_id,
    )
    .unwrap();
    let first = validate_routes(&board, &routes);
    let second = validate_routes(&board, &routes);
    assert_eq!(first, second);
    assert!(first
        .iter()
        .any(|violation| violation.kind == ViolationKind::RuleViolation));
}

#[test]
fn via_insertion_uses_the_declared_stack_and_validates_cleanly() {
    let board = read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
    let net = board
        .nets
        .iter()
        .find(|candidate| candidate.name == "VCC")
        .unwrap()
        .id;
    let mut next_id = 1;
    let via = insert_via(
        &board,
        humming_router_types::Position {
            x: Nm::from_nm(10_000_000),
            y: Nm::from_nm(-8_000_000),
        },
        net,
        board.vias[0].id,
        &mut next_id,
    )
    .unwrap();
    assert!(validate_routes(&board, &[via]).is_empty());
    assert_eq!(next_id, 2);
}

#[test]
fn route_items_keep_their_identity() {
    let board = board();
    let net = signal_net(&board);
    let start = board
        .pads
        .iter()
        .find(|pad| {
            pad.id
                == board
                    .nets
                    .iter()
                    .find(|candidate| candidate.id == net)
                    .unwrap()
                    .pads[0]
        })
        .unwrap();
    let mut next_id = 7;
    let routes = insert_route(
        &board,
        &[
            Point::new(start.position.x, start.position.y),
            Point::new(Nm::from_nm(5_000_000), start.position.y),
        ],
        net,
        LayerId(0),
        Nm::from_nm(200_000),
        &mut next_id,
    )
    .unwrap();
    assert!(matches!(routes[0], RouteItem::Track(_)));
    assert_eq!(next_id, 8);
}
