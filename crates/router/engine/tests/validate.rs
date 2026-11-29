use humming_router_algorithms::astar::{astar, CostModel};
use humming_router_algorithms::route_insert::{conflicting_route_ids, insert_route, insert_via};
use humming_router_algorithms::visibility::build_visibility_graph;
use humming_router_engine::validate::validate_routes;
use humming_router_geometry::Point;
use humming_router_io::read_dsn;
use humming_router_types::{
    LayerId, NetId, Nm, PadId, RouteItem, RouterError, Track, ViolationKind,
};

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
fn conflicting_route_ids_identify_foreign_copper() {
    let board = read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
    let gnd = board
        .nets
        .iter()
        .find(|candidate| candidate.name == "GND")
        .unwrap()
        .id;
    let start = board
        .pads
        .iter()
        .find(|pad| pad.id == board.nets.iter().find(|net| net.id == gnd).unwrap().pads[0])
        .unwrap();
    let goal = board
        .pads
        .iter()
        .find(|pad| pad.id == board.nets.iter().find(|net| net.id == gnd).unwrap().pads[1])
        .unwrap();
    let mut next_id = 3;
    let candidate = insert_route(
        &board,
        &[
            Point::new(start.position.x, start.position.y),
            Point::new(goal.position.x, goal.position.y),
        ],
        gnd,
        LayerId(0),
        Nm::from_nm(200_000),
        &mut next_id,
    )
    .unwrap();
    let conflicts = conflicting_route_ids(&board, &candidate);
    assert!(conflicts.contains(&humming_router_types::CopperItemId(1)));
}

#[test]
fn route_near_board_edge_uses_kicad_default_clearance() {
    let board = read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
    let net = board
        .nets
        .iter()
        .find(|candidate| candidate.name == "VCC")
        .unwrap()
        .id;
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
    let mut next_id = 3;
    let routes = insert_route(
        &board,
        &[
            Point::new(start.position.x, start.position.y),
            Point::new(start.position.x, Nm::from_nm(-400_000)),
        ],
        net,
        LayerId(0),
        Nm::from_nm(200_000),
        &mut next_id,
    )
    .unwrap();
    assert!(validate_routes(&board, &routes)
        .iter()
        .any(|violation| violation.kind == ViolationKind::EdgeClearance));
}

#[test]
fn copper_on_opposite_layers_does_not_conflict() {
    let board = read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
    let gnd = board
        .nets
        .iter()
        .find(|candidate| candidate.name == "GND")
        .unwrap()
        .id;
    let start = board
        .pads
        .iter()
        .find(|pad| pad.id == board.nets.iter().find(|net| net.id == gnd).unwrap().pads[0])
        .unwrap();
    let goal = board
        .pads
        .iter()
        .find(|pad| pad.id == board.nets.iter().find(|net| net.id == gnd).unwrap().pads[1])
        .unwrap();
    let mut next_id = 3;
    let candidate = insert_route(
        &board,
        &[
            Point::new(start.position.x, start.position.y),
            Point::new(goal.position.x, goal.position.y),
        ],
        gnd,
        LayerId(1),
        Nm::from_nm(200_000),
        &mut next_id,
    )
    .unwrap();
    assert!(
        !conflicting_route_ids(&board, &candidate).contains(&humming_router_types::CopperItemId(1))
    );
    let violations = validate_routes(&board, &candidate);
    assert!(violations
        .iter()
        .all(|violation| !violation.description.contains("existing copper")));
}

#[test]
fn empty_route_paths_are_rejected_without_panicking() {
    let board = board();
    let net = signal_net(&board);
    let mut next_id = 1;
    assert!(matches!(
        insert_route(
            &board,
            &[],
            net,
            LayerId(0),
            Nm::from_nm(200_000),
            &mut next_id,
        ),
        Err(RouterError::Geometry(_))
    ));
}

#[test]
fn pairwise_clearance_uses_the_stricter_net_rule() {
    let mut board = read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
    let gnd = board
        .nets
        .iter()
        .find(|candidate| candidate.name == "GND")
        .unwrap()
        .id;
    let vcc = board
        .nets
        .iter()
        .find(|candidate| candidate.name == "VCC")
        .unwrap()
        .id;
    let default_class = board
        .nets
        .iter()
        .find(|net| net.id == gnd)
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
    board.classes[class_index].nets.retain(|id| *id == gnd);
    board.classes.push(strict_class);
    board
        .nets
        .iter_mut()
        .find(|net| net.id == vcc)
        .unwrap()
        .class = Some(humming_router_types::NetClassId(99));
    board
        .nets
        .iter_mut()
        .find(|net| net.id == gnd)
        .unwrap()
        .class = Some(default_class);
    let mut next_id = 3;
    let candidate = insert_route(
        &board,
        &[
            Point::new(Nm::from_nm(6_000_000), Nm::from_nm(-5_800_000)),
            Point::new(Nm::from_nm(16_000_000), Nm::from_nm(-5_800_000)),
        ],
        gnd,
        LayerId(0),
        Nm::from_nm(200_000),
        &mut next_id,
    )
    .unwrap();
    assert!(
        conflicting_route_ids(&board, &candidate).contains(&humming_router_types::CopperItemId(1))
    );
    assert!(validate_routes(&board, &candidate)
        .iter()
        .any(|violation| violation.kind == ViolationKind::Clearance));
}

#[test]
fn negative_clearance_uses_a_full_obstacle_scan() {
    let mut board = read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
    board.existing_routes.clear();
    board.fixed_copper.clear();
    let vcc = board.nets.iter().find(|net| net.name == "VCC").unwrap().id;
    let gnd = board.nets.iter().find(|net| net.name == "GND").unwrap().id;
    for class in &mut board.classes {
        class.clearance.minimum = Nm::from_nm(-1);
    }
    for pad in &mut board.pads {
        pad.net = Some(vcc);
    }
    let template = board.pads[0].clone();
    for id in 100..130 {
        let mut pad = template.clone();
        pad.id = PadId(id);
        pad.net = Some(vcc);
        pad.layers = vec![LayerId(0)];
        board.pads.push(pad);
    }
    let mut remote = template.clone();
    remote.id = PadId(200);
    remote.net = Some(gnd);
    remote.position = humming_router_types::Position {
        x: Nm::from_nm(0),
        y: Nm::from_nm(i64::MAX - 1_000),
    };
    remote.layers = vec![LayerId(0)];
    board.pads.push(remote);
    let candidate = RouteItem::Track(Track {
        id: humming_router_types::CopperItemId(1),
        net: vcc,
        layer: LayerId(0),
        start: humming_router_types::Position {
            x: Nm::from_nm(10_000_000),
            y: Nm::from_nm(-5_000_000),
        },
        end: humming_router_types::Position {
            x: Nm::from_nm(11_000_000),
            y: Nm::from_nm(-5_000_000),
        },
        width: Nm::from_nm(200_000),
        fixed: false,
    });

    let violations = humming_router_engine::validate::validate_routes(&board, &[candidate]);
    assert!(violations.iter().any(|violation| {
        violation.kind == ViolationKind::Clearance
            && violation.description == "route violates clearance at pad"
    }));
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
