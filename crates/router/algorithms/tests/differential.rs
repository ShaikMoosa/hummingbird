use humming_router_algorithms::differential::{
    length_delta, route_length, route_pair, tune_length, tune_length_with_rule, DiffPairRule,
    TuningRule,
};
use humming_router_algorithms::route_insert::validate_routes;
use humming_router_io::read_dsn;
use humming_router_types::{
    CopperItemId, LayerId, Net, NetId, Nm, Position, RouteItem, RouterError, RoutingBoard, Track,
};

fn board() -> RoutingBoard {
    read_dsn(include_str!("../../../../fixtures/router/differential.dsn")).unwrap()
}

fn net(board: &RoutingBoard, name: &str) -> NetId {
    board.nets.iter().find(|net| net.name == name).unwrap().id
}

fn short_route(board: &RoutingBoard) -> Vec<RouteItem> {
    vec![RouteItem::Track(Track {
        id: CopperItemId(1),
        net: net(board, "DP"),
        layer: LayerId(0),
        start: Position {
            x: Nm::from_nm(3_000_000),
            y: Nm::from_nm(-5_000_000),
        },
        end: Position {
            x: Nm::from_nm(7_000_000),
            y: Nm::from_nm(-5_000_000),
        },
        width: Nm::from_nm(200_000),
        fixed: false,
    })]
}

#[test]
fn pair_routes_preserve_gap_and_length_tolerance() {
    let board = board();
    let rule = DiffPairRule {
        positive: net(&board, "DP"),
        negative: net(&board, "DM"),
        ..DiffPairRule::default()
    };

    let routes = route_pair(&board, &rule).unwrap();

    assert!(validate_routes(&board, &routes).is_empty());
    assert!(length_delta(&routes) <= rule.max_skew);
    let dp = routes
        .iter()
        .filter(|route| matches!(route, RouteItem::Track(track) if track.net == rule.positive))
        .count();
    let dm = routes
        .iter()
        .filter(|route| matches!(route, RouteItem::Track(track) if track.net == rule.negative))
        .count();
    assert!(dp > 0);
    assert!(dm > 0);
}

#[test]
fn pair_routing_is_deterministic_under_board_reordering() {
    let board = board();
    let mut reordered = board.clone();
    reordered.pads.reverse();
    reordered.nets.reverse();
    let rule = DiffPairRule {
        positive: net(&board, "DP"),
        negative: net(&board, "DM"),
        ..DiffPairRule::default()
    };

    let first = route_pair(&board, &rule).unwrap();
    let second = route_pair(&reordered, &rule).unwrap();

    assert_eq!(first, second);
}

#[test]
fn pair_routing_rejects_impossible_gap() {
    let board = board();
    let rule = DiffPairRule {
        positive: net(&board, "DP"),
        negative: net(&board, "DM"),
        gap: Nm::from_nm(20_000_000),
        ..DiffPairRule::default()
    };

    assert!(matches!(
        route_pair(&board, &rule),
        Err(RouterError::Geometry(_))
    ));
}

#[test]
fn pair_routing_applies_stricter_rule_clearance() {
    let mut board = board();
    let other = NetId(99);
    board.nets.push(Net {
        id: other,
        name: "OTHER".into(),
        pads: Vec::new(),
        class: None,
    });
    board.existing_routes.push(RouteItem::Track(Track {
        id: CopperItemId(90),
        net: other,
        layer: LayerId(0),
        start: Position {
            x: Nm::from_nm(5_000_000),
            y: Nm::from_nm(-5_500_000),
        },
        end: Position {
            x: Nm::from_nm(5_000_000),
            y: Nm::from_nm(-4_500_000),
        },
        width: Nm::from_nm(200_000),
        fixed: true,
    }));
    let rule = DiffPairRule {
        positive: net(&board, "DP"),
        negative: net(&board, "DM"),
        clearance: Nm::from_nm(1_000_000),
        ..DiffPairRule::default()
    };
    let routes = route_pair(&board, &rule).unwrap();
    let mut strict_board = board.clone();
    for class in &mut strict_board.classes {
        class.clearance.minimum = Nm::from_nm(1_000_000);
    }

    assert!(validate_routes(&strict_board, &routes).is_empty());
}

#[test]
fn pair_gap_is_exact_for_odd_widths() {
    let mut board = board();
    let dm = net(&board, "DM");
    for pad in &mut board.pads {
        pad.size.width = Nm::from_nm(100_000);
        pad.size.height = Nm::from_nm(100_000);
        if pad.net == Some(dm) {
            pad.position.y = Nm::from_nm(-5_400_000);
        }
    }
    let rule = DiffPairRule {
        positive: net(&board, "DP"),
        negative: net(&board, "DM"),
        width: Nm::from_nm(201_000),
        gap: Nm::from_nm(200_000),
        ..DiffPairRule::default()
    };

    assert!(matches!(
        route_pair(&board, &rule),
        Err(RouterError::Geometry(_))
    ));
}

#[test]
fn pair_routing_uses_obstacle_derived_paths_and_tunes_skew() {
    let mut board = board();
    let other = NetId(99);
    board.nets.push(Net {
        id: other,
        name: "OTHER".into(),
        pads: Vec::new(),
        class: None,
    });
    board.existing_routes.push(RouteItem::Track(Track {
        id: CopperItemId(90),
        net: other,
        layer: LayerId(0),
        start: Position {
            x: Nm::from_nm(5_000_000),
            y: Nm::from_nm(-6_500_000),
        },
        end: Position {
            x: Nm::from_nm(5_000_000),
            y: Nm::from_nm(-3_500_000),
        },
        width: Nm::from_nm(200_000),
        fixed: true,
    }));
    let rule = DiffPairRule {
        positive: net(&board, "DP"),
        negative: net(&board, "DM"),
        ..DiffPairRule::default()
    };

    let routes = route_pair(&board, &rule).unwrap();

    assert!(validate_routes(&board, &routes).is_empty());
    assert!(length_delta(&routes) <= rule.max_skew);
}

#[test]
fn pair_routing_rejects_skew_when_meandering_is_impossible() {
    let mut board = board();
    let dp = net(&board, "DP");
    let dm = net(&board, "DM");
    let mut dm_pads = board
        .pads
        .iter_mut()
        .filter(|pad| pad.net == Some(dm))
        .collect::<Vec<_>>();
    dm_pads.sort_by_key(|pad| pad.id);
    dm_pads[0].position = Position {
        x: Nm::from_nm(3_000_000),
        y: Nm::from_nm(-8_000_000),
    };
    dm_pads[1].position = Position {
        x: Nm::from_nm(3_400_000),
        y: Nm::from_nm(-6_800_000),
    };
    for pad in &mut board.pads {
        pad.size.width = Nm::from_nm(100_000);
        pad.size.height = Nm::from_nm(100_000);
    }
    let other = NetId(99);
    board.nets.push(Net {
        id: other,
        name: "OTHER".into(),
        pads: Vec::new(),
        class: None,
    });
    board.existing_routes.push(RouteItem::Track(Track {
        id: CopperItemId(90),
        net: other,
        layer: LayerId(0),
        start: Position {
            x: Nm::from_nm(5_000_000),
            y: Nm::from_nm(-5_500_000),
        },
        end: Position {
            x: Nm::from_nm(5_000_000),
            y: Nm::from_nm(-4_500_000),
        },
        width: Nm::from_nm(200_000),
        fixed: true,
    }));
    let rule = DiffPairRule {
        positive: dp,
        negative: dm,
        tuning: TuningRule {
            max_meanders: 0,
            ..TuningRule::default()
        },
        ..DiffPairRule::default()
    };

    assert!(matches!(
        route_pair(&board, &rule),
        Err(RouterError::Geometry(_))
    ));
}

#[test]
fn pair_routing_rejects_already_routed_nets() {
    let mut board = board();
    let existing = short_route(&board);
    board.existing_routes.extend(existing);
    let rule = DiffPairRule {
        positive: net(&board, "DP"),
        negative: net(&board, "DM"),
        ..DiffPairRule::default()
    };

    assert!(matches!(
        route_pair(&board, &rule),
        Err(RouterError::Validation(_))
    ));
}

#[test]
fn tuning_rejects_route_id_exhaustion_without_panicking() {
    let mut board = board();
    let other = NetId(99);
    board.nets.push(Net {
        id: other,
        name: "OTHER".into(),
        pads: Vec::new(),
        class: None,
    });
    board.existing_routes.push(RouteItem::Track(Track {
        id: CopperItemId(u64::MAX),
        net: other,
        layer: LayerId(1),
        start: Position {
            x: Nm::from_nm(1_000_000),
            y: Nm::from_nm(-1_000_000),
        },
        end: Position {
            x: Nm::from_nm(2_000_000),
            y: Nm::from_nm(-1_000_000),
        },
        width: Nm::from_nm(200_000),
        fixed: true,
    }));

    assert!(matches!(
        tune_length(&board, &short_route(&board), Nm::from_nm(500_000)),
        Err(RouterError::Geometry(_))
    ));
}

#[test]
fn meander_adds_length_without_new_violations() {
    let board = board();
    let short = short_route(&board);
    let before = route_length(&short);

    let tuned = tune_length(&board, &short, Nm::from_nm(500_000)).unwrap();

    let target = Nm::from_nm(before.as_i64() + 500_000);
    assert!(route_length(&tuned) >= target);
    assert_eq!(route_length(&tuned), target);
    assert!(validate_routes(&board, &tuned).is_empty());
    assert!(tuned.len() > short.len());
}

#[test]
fn zero_length_tuning_leaves_routes_unchanged() {
    let board = board();
    let routes = short_route(&board);

    assert_eq!(tune_length(&board, &routes, Nm::ZERO).unwrap(), routes);
}

#[test]
fn meander_is_rejected_when_both_directions_are_blocked() {
    let mut board = board();
    let other = NetId(99);
    board.nets.push(Net {
        id: other,
        name: "OTHER".into(),
        pads: Vec::new(),
        class: None,
    });
    for (id, y) in [(90, -4_500_000), (91, -5_500_000)] {
        board.existing_routes.push(RouteItem::Track(Track {
            id: CopperItemId(id),
            net: other,
            layer: LayerId(0),
            start: Position {
                x: Nm::from_nm(3_500_000),
                y: Nm::from_nm(y),
            },
            end: Position {
                x: Nm::from_nm(6_500_000),
                y: Nm::from_nm(y),
            },
            width: Nm::from_nm(20_000),
            fixed: true,
        }));
    }
    let short = short_route(&board);
    assert!(validate_routes(&board, &short).is_empty());

    assert!(matches!(
        tune_length(&board, &short, Nm::from_nm(1_000_000)),
        Err(RouterError::Geometry(_))
    ));
}

#[test]
fn tuning_rule_bounds_amplitude_and_meander_count() {
    let board = board();
    let short = short_route(&board);
    let rule = TuningRule {
        max_amplitude: Nm::from_nm(250_000),
        max_meanders: 1,
        min_segment_length: Nm::from_nm(500_000),
    };

    assert!(matches!(
        tune_length_with_rule(&board, &short, Nm::from_nm(1_000_000), &rule),
        Err(RouterError::Geometry(_))
    ));
}

#[test]
fn route_length_and_delta_use_exact_integer_geometry() {
    let board = board();
    let routes = short_route(&board);

    assert_eq!(route_length(&routes), Nm::from_nm(4_000_000));
    assert_eq!(length_delta(&routes), Nm::ZERO);
}
