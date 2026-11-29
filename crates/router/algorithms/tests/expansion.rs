use humming_router_algorithms::expansion::{
    build_expansion_space, build_expansion_space_on_layer, validate_door, DoorId,
};
use humming_router_geometry::{Point, Segment};
use humming_router_io::read_dsn;
use humming_router_types::{
    CopperItemId, Keepout, Layer, LayerId, LayerKind, NetClassId, NetId, Nm, OutlineSegment, Pad,
    PadAttribute, PadShape, Position, RouteItem, RouterError, RoutingBoard, Track, Via, ViaKind,
    ViaStack, ViaStackId,
};

fn board() -> RoutingBoard {
    read_dsn(include_str!("../../../../fixtures/router/expansion.dsn")).unwrap()
}

fn signal_net(board: &RoutingBoard) -> NetId {
    board.nets.iter().find(|net| net.name == "SIG").unwrap().id
}

#[test]
fn obstacles_create_separated_rooms_and_valid_doors() {
    let board = board();
    let space = build_expansion_space(&board, signal_net(&board)).unwrap();

    assert!(space.rooms.len() > 1);
    assert!(!space.doors.is_empty());
    assert!(space
        .doors
        .iter()
        .all(|door| door.clearance >= Nm::from_nm(200_000)));
    assert!(space.doors.iter().all(|door| validate_door(&space, door)));
}

#[test]
fn foreign_clearance_includes_the_trace_half_width() {
    let mut board = board();
    let net = signal_net(&board);
    let other = board
        .nets
        .iter()
        .find(|net| net.name == "OTHER")
        .unwrap()
        .id;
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
    strict_class.id = NetClassId(99);
    strict_class.nets = vec![other];
    strict_class.clearance.minimum = Nm::from_nm(800_000);
    board.classes[class_index].nets.retain(|id| *id == net);
    board.classes.push(strict_class);
    board
        .nets
        .iter_mut()
        .find(|candidate| candidate.id == other)
        .unwrap()
        .class = Some(NetClassId(99));
    let space = build_expansion_space(&board, net).unwrap();
    let blocked = Point::new(Nm::from_nm(8_650_000), Nm::from_nm(-3_000_000));
    let free = Point::new(Nm::from_nm(8_550_000), Nm::from_nm(-3_000_000));

    assert!(!space.rooms.iter().any(|room| room.bounds.contains(blocked)));
    assert!(space.rooms.iter().any(|room| room.bounds.contains(free)));
}

#[test]
fn closed_keepouts_block_their_interior() {
    let mut board = board();
    let corners = [
        Position {
            x: Nm::from_nm(8_000_000),
            y: Nm::from_nm(-8_000_000),
        },
        Position {
            x: Nm::from_nm(12_000_000),
            y: Nm::from_nm(-8_000_000),
        },
        Position {
            x: Nm::from_nm(12_000_000),
            y: Nm::from_nm(-12_000_000),
        },
        Position {
            x: Nm::from_nm(8_000_000),
            y: Nm::from_nm(-12_000_000),
        },
    ];
    board.keepouts.push(Keepout {
        id: CopperItemId(99),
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
        allow_tracks: false,
        allow_vias: false,
        allow_copper_pour: false,
    });
    let space = build_expansion_space(&board, signal_net(&board)).unwrap();
    let interior = Point::new(Nm::from_nm(10_000_000), Nm::from_nm(-10_000_000));

    assert!(!space
        .rooms
        .iter()
        .any(|room| room.bounds.contains(interior)));
}

#[test]
fn concave_board_outlines_are_rejected() {
    let mut board = board();
    let points = [
        Position {
            x: Nm::ZERO,
            y: Nm::ZERO,
        },
        Position {
            x: Nm::from_nm(20_000_000),
            y: Nm::ZERO,
        },
        Position {
            x: Nm::from_nm(20_000_000),
            y: Nm::from_nm(-20_000_000),
        },
        Position {
            x: Nm::from_nm(10_000_000),
            y: Nm::from_nm(-20_000_000),
        },
        Position {
            x: Nm::from_nm(10_000_000),
            y: Nm::from_nm(-10_000_000),
        },
        Position {
            x: Nm::ZERO,
            y: Nm::from_nm(-10_000_000),
        },
    ];
    board.outline.segments = points
        .iter()
        .copied()
        .zip(points.iter().copied().cycle().skip(1))
        .map(|(start, end)| OutlineSegment {
            start,
            end,
            arc_angle_millideg: None,
        })
        .collect();

    assert!(matches!(
        build_expansion_space(&board, signal_net(&board)),
        Err(RouterError::InvalidBoard(_))
    ));
}

#[test]
fn door_validation_requires_the_registered_full_shared_edge() {
    let board = board();
    let space = build_expansion_space(&board, signal_net(&board)).unwrap();
    let mut partial = space.doors[0].clone();
    if partial.segment.start.x == partial.segment.end.x {
        partial.segment.end.y = Nm::from_nm(partial.segment.end.y.as_i64() - 1);
    } else {
        partial.segment.end.x = Nm::from_nm(partial.segment.end.x.as_i64() - 1);
    }
    assert!(!validate_door(&space, &partial));

    let mut unregistered = space.doors[0].clone();
    unregistered.id = DoorId(999);
    assert!(!validate_door(&space, &unregistered));
}

#[test]
fn expansion_space_ids_do_not_depend_on_obstacle_input_order() {
    let mut board = board();
    let net = signal_net(&board);
    let first = build_expansion_space(&board, net).unwrap();
    board.pads.reverse();
    board.existing_routes.reverse();

    assert_eq!(first, build_expansion_space(&board, net).unwrap());
}

#[test]
fn malformed_copper_dimensions_and_unknown_vias_are_rejected() {
    let mut zero_width_board = board();
    let RouteItem::Track(track) = &mut zero_width_board.existing_routes[0] else {
        panic!("fixture route should be a track");
    };
    track.width = Nm::ZERO;
    assert!(matches!(
        build_expansion_space(&zero_width_board, signal_net(&zero_width_board)),
        Err(RouterError::InvalidBoard(_) | RouterError::InvalidRules(_))
    ));

    let mut via_board = board();
    let other = via_board
        .nets
        .iter()
        .find(|net| net.name == "OTHER")
        .unwrap()
        .id;
    via_board.existing_routes.push(RouteItem::Via(Via {
        id: CopperItemId(99),
        net: other,
        position: Position {
            x: Nm::from_nm(10_000_000),
            y: Nm::from_nm(-10_000_000),
        },
        stack: humming_router_types::ViaStackId(99),
        fixed: false,
    }));
    assert!(matches!(
        build_expansion_space(&via_board, signal_net(&via_board)),
        Err(RouterError::InvalidBoard(_))
    ));
}

#[test]
fn door_validation_binds_the_registered_geometry() {
    let board = board();
    let space = build_expansion_space(&board, signal_net(&board)).unwrap();
    let mut forged = space.doors[0].clone();
    let other = &space.doors[1];
    forged.a = other.a;
    forged.b = other.b;
    forged.segment = other.segment;

    assert!(!validate_door(&space, &forged));
}

#[test]
fn arc_keepouts_are_rejected() {
    let mut board = board();
    board.keepouts.push(Keepout {
        id: CopperItemId(99),
        layers: vec![LayerId(0)],
        segments: vec![OutlineSegment {
            start: Position {
                x: Nm::from_nm(8_000_000),
                y: Nm::from_nm(-8_000_000),
            },
            end: Position {
                x: Nm::from_nm(12_000_000),
                y: Nm::from_nm(-8_000_000),
            },
            arc_angle_millideg: Some(90_000),
        }],
        allow_tracks: false,
        allow_vias: false,
        allow_copper_pour: false,
    });

    assert!(matches!(
        build_expansion_space(&board, signal_net(&board)),
        Err(RouterError::InvalidBoard(_))
    ));
}

#[test]
fn branched_keepout_loops_are_rejected() {
    let mut board = board();
    let segments = [
        (
            Position {
                x: Nm::from_nm(8_000_000),
                y: Nm::from_nm(-8_000_000),
            },
            Position {
                x: Nm::from_nm(12_000_000),
                y: Nm::from_nm(-8_000_000),
            },
        ),
        (
            Position {
                x: Nm::from_nm(12_000_000),
                y: Nm::from_nm(-8_000_000),
            },
            Position {
                x: Nm::from_nm(14_000_000),
                y: Nm::from_nm(-6_000_000),
            },
        ),
        (
            Position {
                x: Nm::from_nm(12_000_000),
                y: Nm::from_nm(-8_000_000),
            },
            Position {
                x: Nm::from_nm(12_000_000),
                y: Nm::from_nm(-12_000_000),
            },
        ),
        (
            Position {
                x: Nm::from_nm(12_000_000),
                y: Nm::from_nm(-12_000_000),
            },
            Position {
                x: Nm::from_nm(8_000_000),
                y: Nm::from_nm(-12_000_000),
            },
        ),
        (
            Position {
                x: Nm::from_nm(8_000_000),
                y: Nm::from_nm(-12_000_000),
            },
            Position {
                x: Nm::from_nm(8_000_000),
                y: Nm::from_nm(-8_000_000),
            },
        ),
    ];
    board.keepouts.push(Keepout {
        id: CopperItemId(99),
        layers: vec![LayerId(0)],
        segments: segments
            .into_iter()
            .map(|(start, end)| OutlineSegment {
                start,
                end,
                arc_angle_millideg: None,
            })
            .collect(),
        allow_tracks: false,
        allow_vias: false,
        allow_copper_pour: false,
    });

    assert!(matches!(
        build_expansion_space(&board, signal_net(&board)),
        Err(RouterError::InvalidBoard(_))
    ));
}

#[test]
fn mid_edge_keepout_attachments_are_rejected() {
    let mut board = board();
    let segments = [
        (
            Position {
                x: Nm::from_nm(8_000_000),
                y: Nm::from_nm(-8_000_000),
            },
            Position {
                x: Nm::from_nm(12_000_000),
                y: Nm::from_nm(-8_000_000),
            },
        ),
        (
            Position {
                x: Nm::from_nm(12_000_000),
                y: Nm::from_nm(-8_000_000),
            },
            Position {
                x: Nm::from_nm(12_000_000),
                y: Nm::from_nm(-12_000_000),
            },
        ),
        (
            Position {
                x: Nm::from_nm(12_000_000),
                y: Nm::from_nm(-12_000_000),
            },
            Position {
                x: Nm::from_nm(8_000_000),
                y: Nm::from_nm(-12_000_000),
            },
        ),
        (
            Position {
                x: Nm::from_nm(8_000_000),
                y: Nm::from_nm(-12_000_000),
            },
            Position {
                x: Nm::from_nm(8_000_000),
                y: Nm::from_nm(-8_000_000),
            },
        ),
        (
            Position {
                x: Nm::from_nm(9_000_000),
                y: Nm::from_nm(-8_000_000),
            },
            Position {
                x: Nm::from_nm(9_000_000),
                y: Nm::from_nm(-6_000_000),
            },
        ),
        (
            Position {
                x: Nm::from_nm(9_000_000),
                y: Nm::from_nm(-6_000_000),
            },
            Position {
                x: Nm::from_nm(11_000_000),
                y: Nm::from_nm(-6_000_000),
            },
        ),
        (
            Position {
                x: Nm::from_nm(11_000_000),
                y: Nm::from_nm(-6_000_000),
            },
            Position {
                x: Nm::from_nm(11_000_000),
                y: Nm::from_nm(-8_000_000),
            },
        ),
    ];
    board.keepouts.push(Keepout {
        id: CopperItemId(99),
        layers: vec![LayerId(0)],
        segments: segments
            .into_iter()
            .map(|(start, end)| OutlineSegment {
                start,
                end,
                arc_angle_millideg: None,
            })
            .collect(),
        allow_tracks: false,
        allow_vias: false,
        allow_copper_pour: false,
    });

    assert!(matches!(
        build_expansion_space(&board, signal_net(&board)),
        Err(RouterError::InvalidBoard(_))
    ));
}

#[test]
fn expansion_space_is_deterministic() {
    let board = board();
    let net = signal_net(&board);
    let first = build_expansion_space(&board, net).unwrap();
    let second = build_expansion_space(&board, net).unwrap();

    assert_eq!(first, second);
}

#[test]
fn room_and_door_ids_and_adjacency_are_stable() {
    let board = board();
    let space = build_expansion_space(&board, signal_net(&board)).unwrap();
    let room_ids = space.rooms.iter().map(|room| room.id.0).collect::<Vec<_>>();
    let door_ids = space.doors.iter().map(|door| door.id.0).collect::<Vec<_>>();

    assert_eq!(room_ids, (1..=space.rooms.len() as u64).collect::<Vec<_>>());
    assert_eq!(door_ids, (1..=space.doors.len() as u64).collect::<Vec<_>>());
    let adjacency = space.adjacency();
    for (room, neighbors) in &adjacency {
        for neighbor in neighbors {
            assert!(adjacency[neighbor].contains(room));
        }
    }
    for door in &space.doors {
        assert!(adjacency[&door.a].contains(&door.b));
        assert!(adjacency[&door.b].contains(&door.a));
    }
}

#[test]
fn same_net_pads_remain_inside_free_space() {
    let board = board();
    let net = signal_net(&board);
    let space = build_expansion_space(&board, net).unwrap();

    for pad in board.pads.iter().filter(|pad| pad.net == Some(net)) {
        let point = Point::new(pad.position.x, pad.position.y);
        assert!(space.rooms.iter().any(|room| room.bounds.contains(point)));
    }
}

#[test]
fn doors_reject_insufficient_clearance() {
    let board = board();
    let space = build_expansion_space(&board, signal_net(&board)).unwrap();
    let mut door = space.doors[0].clone();
    door.clearance = Nm::from_nm(199_999);

    assert!(!validate_door(&space, &door));
}

#[test]
fn doors_reject_obstacle_overlap() {
    let board = board();
    let space = build_expansion_space(&board, signal_net(&board)).unwrap();
    let mut door = space.doors[0].clone();
    door.segment = Segment::new(
        Point::new(Nm::from_nm(10_000_000), Nm::from_nm(-1_000_000)),
        Point::new(Nm::from_nm(10_000_000), Nm::from_nm(-6_000_000)),
    );

    assert!(!validate_door(&space, &door));
}

#[test]
fn required_clearance_offsets_obstacles() {
    let board = board();
    let space = build_expansion_space(&board, signal_net(&board)).unwrap();
    let blocked = Point::new(Nm::from_nm(9_300_000), Nm::from_nm(-3_000_000));
    let free = Point::new(Nm::from_nm(9_100_000), Nm::from_nm(-3_000_000));

    assert!(!space.rooms.iter().any(|room| room.bounds.contains(blocked)));
    assert!(space.rooms.iter().any(|room| room.bounds.contains(free)));
}

#[test]
fn exact_clearance_boundary_contact_is_allowed() {
    let board = board();
    let space = build_expansion_space(&board, signal_net(&board)).unwrap();
    let boundary = Point::new(Nm::from_nm(9_200_000), Nm::from_nm(-3_000_000));
    let inside = Point::new(Nm::from_nm(9_200_001), Nm::from_nm(-3_000_000));

    assert!(space
        .rooms
        .iter()
        .any(|room| room.bounds.contains(boundary)));
    assert!(!space.rooms.iter().any(|room| room.bounds.contains(inside)));
}

#[test]
fn foreign_circular_pads_are_safe_obstacles() {
    let mut board = board();
    let other = board
        .nets
        .iter()
        .find(|net| net.name == "OTHER")
        .unwrap()
        .id;
    board.pads.push(Pad {
        id: humming_router_types::PadId(99),
        number: "99".into(),
        net: Some(other),
        position: Position {
            x: Nm::from_nm(10_000_000),
            y: Nm::from_nm(-10_000_000),
        },
        size: humming_router_types::Size {
            width: Nm::from_nm(1_000_000),
            height: Nm::from_nm(1_000_000),
        },
        shape: PadShape::Circle,
        rotation_millideg: 0,
        drill: None,
        attribute: PadAttribute::Smd,
        layers: vec![LayerId(0)],
    });
    let space = build_expansion_space(&board, signal_net(&board)).unwrap();
    let center = Point::new(Nm::from_nm(10_000_000), Nm::from_nm(-10_000_000));

    assert!(!space.rooms.iter().any(|room| room.bounds.contains(center)));
    assert!(space.doors.iter().all(|door| validate_door(&space, door)));
}

#[test]
fn foreign_vias_only_block_layers_in_their_span() {
    let mut board = board();
    let other = board
        .nets
        .iter()
        .find(|net| net.name == "OTHER")
        .unwrap()
        .id;
    board.layers.push(Layer {
        id: LayerId(1),
        name: "B.Cu".into(),
        kind: LayerKind::Signal,
        index: 1,
    });
    board.vias.push(ViaStack {
        id: ViaStackId(1),
        name: "Via[0-1]".into(),
        diameter: Nm::from_nm(600_000),
        drill: Nm::from_nm(300_000),
        span: vec![LayerId(1)],
        kind: ViaKind::BlindBuried,
    });
    board.existing_routes.push(RouteItem::Via(Via {
        id: CopperItemId(99),
        net: other,
        position: Position {
            x: Nm::from_nm(10_000_000),
            y: Nm::from_nm(-10_000_000),
        },
        stack: ViaStackId(1),
        fixed: false,
    }));
    let net = signal_net(&board);
    let center = Point::new(Nm::from_nm(10_000_000), Nm::from_nm(-10_000_000));
    let front = build_expansion_space_on_layer(&board, net, LayerId(0)).unwrap();
    let back = build_expansion_space_on_layer(&board, net, LayerId(1)).unwrap();

    assert!(front.rooms.iter().any(|room| room.bounds.contains(center)));
    assert!(!back.rooms.iter().any(|room| room.bounds.contains(center)));
}

#[test]
fn a_full_obstacle_wall_separates_the_room_graph() {
    let mut board = board();
    board.existing_routes.clear();
    board.existing_routes.push(RouteItem::Track(Track {
        id: CopperItemId(1),
        net: board
            .nets
            .iter()
            .find(|net| net.name == "OTHER")
            .unwrap()
            .id,
        layer: LayerId(0),
        start: Position {
            x: Nm::from_nm(10_000_000),
            y: Nm::ZERO,
        },
        end: Position {
            x: Nm::from_nm(10_000_000),
            y: Nm::from_nm(-20_000_000),
        },
        width: Nm::from_nm(1_000_000),
        fixed: false,
    }));
    let space = build_expansion_space(&board, signal_net(&board)).unwrap();

    assert_eq!(space.rooms.len(), 2);
    assert!(space.doors.is_empty());
}

#[test]
fn expansion_rejects_invalid_track_rules() {
    let mut board = board();
    let net = signal_net(&board);
    let class_id = board
        .nets
        .iter()
        .find(|candidate| candidate.id == net)
        .unwrap()
        .class
        .unwrap();
    board
        .classes
        .iter_mut()
        .find(|class| class.id == class_id)
        .unwrap()
        .width
        .preferred = Nm::ZERO;

    assert!(matches!(
        build_expansion_space(&board, net),
        Err(RouterError::InvalidRules(_))
    ));
}

#[test]
fn expansion_rejects_unknown_nets_and_missing_outlines() {
    let mut board = board();
    assert!(matches!(
        build_expansion_space(&board, NetId(99)),
        Err(RouterError::InvalidBoard(_))
    ));

    board.outline.segments.clear();
    assert!(matches!(
        build_expansion_space(&board, signal_net(&board)),
        Err(RouterError::InvalidBoard(_))
    ));
}

#[test]
fn expansion_uses_the_first_signal_layer() {
    let board = board();
    let space = build_expansion_space(&board, signal_net(&board)).unwrap();

    assert_eq!(space.layer, LayerId(0));
}
