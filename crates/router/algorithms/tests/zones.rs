use humming_router_algorithms::expansion::build_expansion_space;
use humming_router_algorithms::layers::{choose_via_between, LayerCostModel};
use humming_router_algorithms::ratsnest::build_ratsnest;
use humming_router_algorithms::route_insert::{insert_via, validate_routes};
use humming_router_algorithms::visibility::{
    build_visibility_graph, build_visibility_graph_on_layer,
};
use humming_router_algorithms::zones::{
    choose_microvia, choose_microvia_between, point_in_zone, zone_obstacles, zone_shapes,
    ZoneObstacle,
};
use humming_router_geometry::{segment_intersects_shape, Point, Segment, Shape};
use humming_router_io::read_dsn;
use humming_router_types::{
    CopperItemId, LayerId, MicroviaRule, NetId, Nm, OutlineSegment, PlaneRule, Position, RouteItem,
    Track, Via, ViolationKind, Zone,
};

fn board() -> humming_router_types::RoutingBoard {
    read_dsn(include_str!("../../../../fixtures/router/four-layer.dsn")).unwrap()
}

fn net(board: &humming_router_types::RoutingBoard, name: &str) -> NetId {
    board.nets.iter().find(|net| net.name == name).unwrap().id
}

fn rectangular_zone(
    board: &humming_router_types::RoutingBoard,
    plane_net: &str,
    id: u64,
    x0: i64,
    y0: i64,
    x1: i64,
    y1: i64,
) -> Zone {
    let corners = [
        Position {
            x: Nm::from_nm(x0),
            y: Nm::from_nm(y0),
        },
        Position {
            x: Nm::from_nm(x1),
            y: Nm::from_nm(y0),
        },
        Position {
            x: Nm::from_nm(x1),
            y: Nm::from_nm(y1),
        },
        Position {
            x: Nm::from_nm(x0),
            y: Nm::from_nm(y1),
        },
    ];
    Zone {
        id: CopperItemId(id),
        net: Some(net(board, plane_net)),
        layers: vec![LayerId(0)],
        segments: corners
            .iter()
            .copied()
            .zip(corners.iter().copied().cycle().skip(1))
            .map(|(start, end)| OutlineSegment {
                start,
                end,
                arc_angle_millideg: None,
            })
            .collect(),
    }
}

fn zone(board: &humming_router_types::RoutingBoard, plane_net: &str) -> Zone {
    rectangular_zone(
        board,
        plane_net,
        100,
        6_000_000,
        -14_000_000,
        14_000_000,
        -6_000_000,
    )
}

#[test]
fn signal_doors_avoid_plane_keepouts() {
    let mut board = board();
    let zone = zone(&board, "OTHER");
    board.zones.push(zone.clone());
    board.plane_rules.push(PlaneRule {
        zone: zone.id,
        connect: true,
        clearance: Nm::from_nm(300_000),
    });

    let space = build_expansion_space(&board, net(&board, "SIG")).unwrap();
    let shapes = zone_shapes(&zone).unwrap();

    assert!(!shapes.is_empty());
    for door in &space.doors {
        for shape in &shapes {
            assert!(!segment_intersects_shape(&door.segment, shape));
        }
    }
}

#[test]
fn connected_plane_joins_pads_in_the_ratsnest() {
    let mut board = board();
    let zone = zone(&board, "SIG");
    board.zones.push(zone.clone());
    board.plane_rules.push(PlaneRule {
        zone: zone.id,
        connect: true,
        clearance: Nm::from_nm(300_000),
    });
    assert!(build_ratsnest(&board).unwrap().is_empty());

    board.plane_rules[0].connect = false;
    assert_eq!(build_ratsnest(&board).unwrap().len(), 1);
}

#[test]
fn nested_zone_contours_create_holes_and_do_not_join_pads() {
    let mut board = board();
    let mut zone = zone(&board, "SIG");
    let hole = rectangular_zone(
        &board,
        "SIG",
        101,
        7_000_000,
        -13_000_000,
        13_000_000,
        -7_000_000,
    );
    zone.segments.extend(hole.segments);

    assert!(!point_in_zone(
        Point::new(Nm::from_nm(10_000_000), Nm::from_nm(-10_000_000)),
        &zone
    )
    .unwrap());
    assert!(point_in_zone(
        Point::new(Nm::from_nm(6_500_000), Nm::from_nm(-10_000_000)),
        &zone
    )
    .unwrap());

    board.zones.push(zone.clone());
    board.plane_rules.push(PlaneRule {
        zone: zone.id,
        connect: true,
        clearance: Nm::from_nm(300_000),
    });
    assert_eq!(build_ratsnest(&board).unwrap().len(), 1);
}

#[test]
fn nested_zone_islands_remain_copper_inside_holes() {
    let board = board();
    let mut zone = rectangular_zone(
        &board,
        "SIG",
        100,
        2_000_000,
        -18_000_000,
        18_000_000,
        -2_000_000,
    );
    let hole = rectangular_zone(
        &board,
        "SIG",
        101,
        4_000_000,
        -16_000_000,
        16_000_000,
        -4_000_000,
    );
    let island = rectangular_zone(
        &board,
        "SIG",
        102,
        6_000_000,
        -14_000_000,
        14_000_000,
        -6_000_000,
    );
    zone.segments.extend(hole.segments);
    zone.segments.extend(island.segments);

    assert!(point_in_zone(
        Point::new(Nm::from_nm(3_000_000), Nm::from_nm(-10_000_000)),
        &zone
    )
    .unwrap());
    assert!(!point_in_zone(
        Point::new(Nm::from_nm(5_000_000), Nm::from_nm(-10_000_000)),
        &zone
    )
    .unwrap());
    assert!(point_in_zone(
        Point::new(Nm::from_nm(10_000_000), Nm::from_nm(-10_000_000)),
        &zone
    )
    .unwrap());
}

#[test]
fn disjoint_plane_contours_do_not_join_pads() {
    let mut board = board();
    let sig = net(&board, "SIG");
    let pads = board
        .nets
        .iter()
        .find(|net| net.id == sig)
        .unwrap()
        .pads
        .clone();
    for (pad_id, x) in pads.into_iter().zip([3_000_000, 17_000_000]) {
        let pad = board.pads.iter_mut().find(|pad| pad.id == pad_id).unwrap();
        pad.position = Position {
            x: Nm::from_nm(x),
            y: Nm::from_nm(-8_000_000),
        };
    }
    let mut zone = rectangular_zone(
        &board,
        "SIG",
        100,
        1_000_000,
        -10_000_000,
        5_000_000,
        -6_000_000,
    );
    let separate = rectangular_zone(
        &board,
        "SIG",
        101,
        15_000_000,
        -10_000_000,
        19_000_000,
        -6_000_000,
    );
    zone.segments.extend(separate.segments);
    board.zones.push(zone.clone());
    board.plane_rules.push(PlaneRule {
        zone: zone.id,
        connect: true,
        clearance: Nm::from_nm(300_000),
    });

    assert_eq!(build_ratsnest(&board).unwrap().len(), 1);
}

#[test]
fn connected_plane_is_transparent_to_its_own_net() {
    let mut board = board();
    let zone = zone(&board, "SIG");
    board.zones.push(zone.clone());
    board.plane_rules.push(PlaneRule {
        zone: zone.id,
        connect: true,
        clearance: Nm::from_nm(300_000),
    });

    let space = build_expansion_space(&board, net(&board, "SIG")).unwrap();
    let center = Point::new(Nm::from_nm(10_000_000), Nm::from_nm(-10_000_000));

    assert!(space.rooms.iter().any(|room| room.bounds.contains(center)));
}

#[test]
fn disconnected_plane_blocks_even_its_own_net() {
    let mut board = board();
    let zone = zone(&board, "SIG");
    board.zones.push(zone.clone());
    board.plane_rules.push(PlaneRule {
        zone: zone.id,
        connect: false,
        clearance: Nm::from_nm(300_000),
    });

    let space = build_expansion_space(&board, net(&board, "SIG")).unwrap();
    let center = Point::new(Nm::from_nm(10_000_000), Nm::from_nm(-10_000_000));

    assert!(!space.rooms.iter().any(|room| room.bounds.contains(center)));
}

#[test]
fn zone_obstacles_use_the_strictest_plane_clearance() {
    let mut board = board();
    let zone = zone(&board, "OTHER");
    board.zones.push(zone.clone());
    board.plane_rules.push(PlaneRule {
        zone: zone.id,
        connect: true,
        clearance: Nm::from_nm(400_000),
    });

    let obstacles: Vec<ZoneObstacle> = zone_obstacles(
        &board,
        net(&board, "SIG"),
        LayerId(0),
        Nm::from_nm(100_000),
        Nm::from_nm(200_000),
    )
    .unwrap();

    assert!(!obstacles.is_empty());
    assert!(obstacles
        .iter()
        .all(|obstacle| obstacle.clearance == Nm::from_nm(500_000)));
}

#[test]
fn visibility_graphs_respect_plane_clearance_with_or_without_net() {
    let mut board = board();
    let zone = zone(&board, "OTHER");
    board.zones.push(zone.clone());
    board.plane_rules.push(PlaneRule {
        zone: zone.id,
        connect: true,
        clearance: Nm::from_nm(400_000),
    });
    let sig = net(&board, "SIG");
    let pads = board
        .nets
        .iter()
        .find(|net| net.id == sig)
        .unwrap()
        .pads
        .clone();
    for (pad_id, y) in pads.into_iter().zip([-5_400_000, -15_000_000]) {
        let pad = board.pads.iter_mut().find(|pad| pad.id == pad_id).unwrap();
        pad.position = Position {
            x: Nm::from_nm(5_900_000),
            y: Nm::from_nm(y),
        };
    }
    let start = board.nets.iter().find(|net| net.id == sig).unwrap().pads[0];
    let goal = board.nets.iter().find(|net| net.id == sig).unwrap().pads[1];

    let graph = build_visibility_graph_on_layer(
        &board,
        start,
        goal,
        LayerId(0),
        Nm::from_nm(200_000),
        Nm::from_nm(200_000),
        Some(sig),
    )
    .unwrap();
    let netless_graph = build_visibility_graph(
        &board,
        start,
        goal,
        Nm::from_nm(200_000),
        Nm::from_nm(200_000),
    )
    .unwrap();

    let expanded_zone = zone_shapes(&zone)
        .unwrap()
        .into_iter()
        .map(|shape| match shape {
            Shape::Rect(rect) => Shape::Rect(rect.expanded(Nm::from_nm(500_000))),
            other => other,
        })
        .collect::<Vec<_>>();
    for graph in [&graph, &netless_graph] {
        for edge in &graph.edges {
            let from = graph
                .nodes
                .iter()
                .find(|node| node.id == edge.from)
                .unwrap()
                .position;
            let to = graph
                .nodes
                .iter()
                .find(|node| node.id == edge.to)
                .unwrap()
                .position;
            let segment = Segment::new(from, to);
            assert!(!expanded_zone
                .iter()
                .any(|shape| segment_intersects_shape(&segment, shape)));
        }
    }
}

#[test]
fn normal_via_selection_requires_a_rule_for_microvia_stacks() {
    let mut board = read_dsn(include_str!(
        "../../../../fixtures/router/zone-microvia.dsn"
    ))
    .unwrap();
    board.vias.retain(|via| via.name.starts_with("MicroVia"));
    for class in &mut board.classes {
        class.via = None;
    }
    let point = Point::new(Nm::from_nm(18_000_000), Nm::from_nm(-18_000_000));
    let sig = net(&board, "SIG");

    assert!(choose_via_between(
        &board,
        point,
        sig,
        LayerId(0),
        LayerId(1),
        1,
        &LayerCostModel::default(),
    )
    .unwrap()
    .is_some());
    board.microvia_rules.clear();
    assert!(choose_via_between(
        &board,
        point,
        sig,
        LayerId(0),
        LayerId(1),
        1,
        &LayerCostModel::default(),
    )
    .unwrap()
    .is_none());
}

#[test]
fn direct_via_insertion_and_validation_enforce_microvia_rules() {
    let mut board = read_dsn(include_str!(
        "../../../../fixtures/router/zone-microvia.dsn"
    ))
    .unwrap();
    let stack = board
        .vias
        .iter()
        .find(|via| via.name.starts_with("MicroVia"))
        .unwrap()
        .id;
    let position = Position {
        x: Nm::from_nm(18_000_000),
        y: Nm::from_nm(-18_000_000),
    };
    let sig = net(&board, "SIG");
    board.microvia_rules.clear();
    let mut next_id = 1;

    assert!(matches!(
        insert_via(&board, position, sig, stack, &mut next_id),
        Err(humming_router_types::RouterError::InvalidRules(_))
    ));
    assert_eq!(next_id, 1);
    let violations = validate_routes(
        &board,
        &[RouteItem::Via(Via {
            id: CopperItemId(1),
            net: sig,
            position,
            stack,
            fixed: false,
        })],
    );
    assert!(violations.iter().any(|violation| {
        violation.description.contains("microvia") && violation.description.contains("rule")
    }));
}

#[test]
fn microvia_adjacency_uses_board_stack_order_not_numeric_ids() {
    let mut board = read_dsn(include_str!(
        "../../../../fixtures/router/zone-microvia.dsn"
    ))
    .unwrap();
    board.vias.retain(|via| via.name.starts_with("MicroVia"));
    for class in &mut board.classes {
        class.via = None;
    }
    for (layer, id) in board.layers.iter_mut().zip([9, 3, 7, 5]) {
        layer.id = LayerId(id);
    }
    let stack = board.vias[0].id;
    board.vias[0].span = vec![LayerId(9), LayerId(3)];
    board.microvia_rules[0].from = LayerId(9);
    board.microvia_rules[0].to = LayerId(3);

    assert_eq!(
        choose_microvia(
            &board,
            Point::new(Nm::from_nm(18_000_000), Nm::from_nm(-18_000_000)),
            net(&board, "SIG"),
        )
        .unwrap(),
        Some(stack)
    );
}

#[test]
fn degenerate_microvia_rule_does_not_authorize_insertion() {
    let mut board = read_dsn(include_str!(
        "../../../../fixtures/router/zone-microvia.dsn"
    ))
    .unwrap();
    let stack = board
        .vias
        .iter()
        .find(|via| via.name.starts_with("MicroVia"))
        .unwrap()
        .id;
    let position = Position {
        x: Nm::from_nm(18_000_000),
        y: Nm::from_nm(-18_000_000),
    };
    let sig = net(&board, "SIG");
    board.microvia_rules[0].to = board.microvia_rules[0].from;
    let mut next_id = 1;

    assert!(matches!(
        insert_via(&board, position, sig, stack, &mut next_id),
        Err(humming_router_types::RouterError::InvalidRules(_))
    ));
    assert_eq!(next_id, 1);
    let violations = validate_routes(
        &board,
        &[RouteItem::Via(Via {
            id: CopperItemId(1),
            net: sig,
            position,
            stack,
            fixed: false,
        })],
    );
    assert!(violations.iter().any(|violation| {
        violation.description.contains("microvia") && violation.description.contains("rule")
    }));
}

#[test]
fn microvia_requires_a_rule_and_adjacent_layers() {
    let mut board = board();
    board.vias.truncate(1);
    board.vias[0].span = vec![LayerId(0), LayerId(1)];
    board.vias[0].diameter = Nm::from_nm(300_000);
    board.vias[0].drill = Nm::from_nm(150_000);
    let point = Point::new(Nm::from_nm(10_000_000), Nm::from_nm(-10_000_000));
    let sig = net(&board, "SIG");

    assert!(choose_microvia(&board, point, sig).unwrap().is_none());
    board.microvia_rules.push(MicroviaRule {
        stack: board.vias[0].id,
        from: LayerId(0),
        to: LayerId(1),
    });
    assert_eq!(
        choose_microvia(&board, point, sig).unwrap(),
        Some(board.vias[0].id)
    );
    assert!(
        choose_microvia_between(&board, point, sig, LayerId(0), LayerId(2),)
            .unwrap()
            .is_none()
    );
}

fn signal_track(board: &humming_router_types::RoutingBoard, y: i64) -> RouteItem {
    RouteItem::Track(Track {
        id: CopperItemId(90),
        net: net(board, "SIG"),
        layer: LayerId(0),
        start: Position {
            x: Nm::from_nm(5_000_000),
            y: Nm::from_nm(y),
        },
        end: Position {
            x: Nm::from_nm(15_000_000),
            y: Nm::from_nm(y),
        },
        width: Nm::from_nm(200_000),
        fixed: false,
    })
}

#[test]
fn final_validation_enforces_plane_rule_clearance() {
    let mut board = board();
    let zone = zone(&board, "OTHER");
    board.zones.push(zone.clone());
    board.plane_rules.push(PlaneRule {
        zone: zone.id,
        connect: true,
        clearance: Nm::from_nm(400_000),
    });

    let violations = validate_routes(&board, &[signal_track(&board, -5_600_000)]);

    assert!(violations.iter().any(|violation| {
        violation.kind == ViolationKind::Clearance
            && violation.description.contains("plane clearance")
    }));
}

#[test]
fn final_validation_allows_exact_plane_clearance_boundary() {
    let mut board = board();
    let zone = zone(&board, "OTHER");
    board.zones.push(zone.clone());
    board.plane_rules.push(PlaneRule {
        zone: zone.id,
        connect: true,
        clearance: Nm::from_nm(400_000),
    });

    assert!(validate_routes(&board, &[signal_track(&board, -5_500_000)]).is_empty());
}

#[test]
fn final_validation_allows_connected_own_plane_but_blocks_disconnected_plane() {
    let mut board = board();
    let zone = zone(&board, "SIG");
    board.zones.push(zone.clone());
    board.plane_rules.push(PlaneRule {
        zone: zone.id,
        connect: true,
        clearance: Nm::from_nm(400_000),
    });
    let route = signal_track(&board, -10_000_000);
    assert!(validate_routes(&board, std::slice::from_ref(&route)).is_empty());

    board.plane_rules[0].connect = false;
    assert!(validate_routes(&board, &[route]).iter().any(|violation| {
        violation.kind == ViolationKind::RuleViolation
            && violation.description.contains("blocking zone")
    }));
}

#[test]
fn final_validation_checks_vias_against_every_zone_layer() {
    let mut board = board();
    let mut zone = zone(&board, "OTHER");
    zone.layers = vec![LayerId(1)];
    board.zones.push(zone.clone());
    board.plane_rules.push(PlaneRule {
        zone: zone.id,
        connect: true,
        clearance: Nm::from_nm(200_000),
    });
    let via = RouteItem::Via(Via {
        id: CopperItemId(91),
        net: net(&board, "SIG"),
        position: Position {
            x: Nm::from_nm(10_000_000),
            y: Nm::from_nm(-10_000_000),
        },
        stack: board.vias[0].id,
        fixed: false,
    });

    assert!(validate_routes(&board, &[via]).iter().any(|violation| {
        violation.kind == ViolationKind::RuleViolation
            && violation.description.contains("blocking zone")
    }));
}

#[test]
fn microvia_candidates_require_exact_clearance_validation() {
    let mut board = board();
    board.vias.truncate(1);
    board.vias[0].span = vec![LayerId(0), LayerId(1)];
    board.vias[0].diameter = Nm::from_nm(600_000);
    board.vias[0].drill = Nm::from_nm(300_000);
    board.microvia_rules.push(MicroviaRule {
        stack: board.vias[0].id,
        from: LayerId(0),
        to: LayerId(1),
    });
    let other = board.pads[0].position;
    board
        .nets
        .iter_mut()
        .find(|net| net.name == "OTHER")
        .unwrap()
        .pads = vec![humming_router_types::PadId(99)];
    board.pads.push(humming_router_types::Pad {
        id: humming_router_types::PadId(99),
        number: "99".into(),
        net: Some(net(&board, "OTHER")),
        position: other,
        size: humming_router_types::Size {
            width: Nm::from_nm(1_000_000),
            height: Nm::from_nm(1_000_000),
        },
        shape: humming_router_types::PadShape::Circle,
        rotation_millideg: 0,
        drill: None,
        attribute: humming_router_types::PadAttribute::Smd,
        layers: vec![LayerId(0), LayerId(1)],
    });
    let point = Point::new(other.x, other.y);

    assert!(choose_microvia(&board, point, net(&board, "SIG"))
        .unwrap()
        .is_none());
}
