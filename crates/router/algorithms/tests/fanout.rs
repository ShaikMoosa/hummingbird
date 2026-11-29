use humming_router_algorithms::fanout::{
    fanout_required, insert_fanout, plan_fanout, Direction, FanoutConfig,
};
use humming_router_algorithms::route_insert::validate_routes;
use humming_router_io::read_dsn;
use humming_router_types::{LayerId, Nm, RouterError, RoutingBoard, ViaKind, ViaStackId};
use std::collections::BTreeSet;

fn bga_board() -> RoutingBoard {
    read_dsn(include_str!("../../../../fixtures/router/bga-escape.dsn")).unwrap()
}

fn all_routes(
    plan: &humming_router_algorithms::fanout::FanoutPlan,
) -> Vec<humming_router_types::RouteItem> {
    plan.routes
        .iter()
        .chain(plan.vias.iter())
        .cloned()
        .collect()
}

#[test]
fn bga_escape_assigns_stable_layers_and_vias() {
    let board = bga_board();
    let plan = plan_fanout(&board, &FanoutConfig::default()).unwrap();

    assert_eq!(plan.routes.len(), board.pads.len());
    assert_eq!(plan.vias.len(), board.pads.len());
    assert_eq!(plan.assignments.len(), board.pads.len());
    assert!(validate_routes(&board, &plan.routes).is_empty());
    assert!(validate_routes(&board, &all_routes(&plan)).is_empty());
    assert!(plan
        .assignments
        .iter()
        .all(|assignment| assignment.layer == LayerId(0)));
    assert!(plan
        .assignments
        .iter()
        .all(|assignment| assignment.target_layer == LayerId(1)));
    assert!(plan
        .vias
        .iter()
        .all(|route| matches!(route, humming_router_types::RouteItem::Via(via) if via.stack == ViaStackId(1))));
    for (direction, expected) in [
        (Direction::East, 2),
        (Direction::West, 2),
        (Direction::North, 4),
        (Direction::South, 4),
    ] {
        assert_eq!(
            plan.assignments
                .iter()
                .filter(|assignment| assignment.direction == direction)
                .count(),
            expected
        );
    }
}

#[test]
fn bga_fanout_is_deterministic_under_pad_reordering() {
    let board = bga_board();
    let mut reordered = board.clone();
    reordered.pads.reverse();

    let first = plan_fanout(&board, &FanoutConfig::default()).unwrap();
    let second = plan_fanout(&reordered, &FanoutConfig::default()).unwrap();

    assert_eq!(first, second);
}

#[test]
fn insert_fanout_remaps_ids_and_preserves_fixed_escape_routes() {
    let board = bga_board();
    let plan = plan_fanout(&board, &FanoutConfig::default()).unwrap();
    let mut next_id = 100;

    let routes = insert_fanout(&board, &plan, &mut next_id).unwrap();
    let ids = routes
        .iter()
        .map(|route| match route {
            humming_router_types::RouteItem::Track(track) => track.id,
            humming_router_types::RouteItem::Via(via) => via.id,
        })
        .collect::<BTreeSet<_>>();

    assert_eq!(routes.len(), board.pads.len() * 2);
    assert_eq!(ids.len(), routes.len());
    assert_eq!(ids.first(), Some(&humming_router_types::CopperItemId(100)));
    assert_eq!(
        ids.last(),
        Some(&humming_router_types::CopperItemId(
            100 + board.pads.len() as u64 * 2 - 1
        ))
    );
    assert_eq!(next_id, 100 + board.pads.len() as u64 * 2);
    assert!(routes.iter().all(|route| match route {
        humming_router_types::RouteItem::Track(track) => track.fixed,
        humming_router_types::RouteItem::Via(via) => via.fixed,
    }));
    assert!(validate_routes(&board, &routes).is_empty());
}

#[test]
fn fanout_rejects_invalid_config_and_missing_via_stacks() {
    let board = bga_board();
    for config in [
        FanoutConfig {
            escape_length: Nm::ZERO,
            ..FanoutConfig::default()
        },
        FanoutConfig {
            width: Nm::ZERO,
            ..FanoutConfig::default()
        },
        FanoutConfig {
            target_layer: Some(LayerId(99)),
            ..FanoutConfig::default()
        },
    ] {
        assert!(plan_fanout(&board, &config).is_err());
    }
    let mut no_vias = board.clone();
    no_vias.vias.clear();
    assert!(matches!(
        plan_fanout(&no_vias, &FanoutConfig::default()),
        Err(RouterError::InvalidBoard(_))
    ));
}

#[test]
fn fanout_ignores_unrelated_non_smd_pads() {
    let mut board = bga_board();
    let original_pads = board.pads.len();
    let foreign = humming_router_types::NetId(99);
    board.nets.push(humming_router_types::Net {
        id: foreign,
        name: "FOREIGN".into(),
        pads: vec![humming_router_types::PadId(99)],
        class: None,
    });
    board.pads.push(humming_router_types::Pad {
        id: humming_router_types::PadId(99),
        number: "99".into(),
        net: Some(foreign),
        position: humming_router_types::Position {
            x: Nm::from_nm(1_000_000),
            y: Nm::from_nm(-1_000_000),
        },
        size: humming_router_types::Size {
            width: Nm::from_nm(1_000_000),
            height: Nm::from_nm(1_000_000),
        },
        shape: humming_router_types::PadShape::Circle,
        rotation_millideg: 0,
        drill: Some(Nm::from_nm(500_000)),
        attribute: humming_router_types::PadAttribute::ThroughHole,
        layers: vec![LayerId(0), LayerId(1), LayerId(2), LayerId(3)],
    });

    let plan = plan_fanout(&board, &FanoutConfig::default()).unwrap();

    assert_eq!(plan.routes.len(), original_pads);
    assert!(plan
        .assignments
        .iter()
        .all(|assignment| assignment.pad.0 != 99));
}

#[test]
fn fanout_stack_choice_is_deterministic_under_via_reordering() {
    let mut board = bga_board();
    let class_id = board.nets[0].class.unwrap();
    board
        .classes
        .iter_mut()
        .find(|class| class.id == class_id)
        .unwrap()
        .via = None;
    let mut duplicate = board.vias[0].clone();
    duplicate.id = ViaStackId(2);
    duplicate.name = "duplicate".into();
    board.vias.push(duplicate);
    let first = plan_fanout(&board, &FanoutConfig::default()).unwrap();
    board.vias.reverse();
    let second = plan_fanout(&board, &FanoutConfig::default()).unwrap();

    assert_eq!(first, second);
}

#[test]
fn fanout_chooses_a_reachable_target_for_bottom_side_pads() {
    let mut board = bga_board();
    for pad in &mut board.pads {
        pad.layers = vec![LayerId(3)];
    }
    board.vias[0].span = vec![LayerId(2), LayerId(3)];

    let plan = plan_fanout(&board, &FanoutConfig::default()).unwrap();

    assert!(plan
        .assignments
        .iter()
        .all(|assignment| assignment.layer == LayerId(3)));
    assert!(plan
        .assignments
        .iter()
        .all(|assignment| assignment.target_layer == LayerId(2)));
}

#[test]
fn fanout_tries_a_farther_target_when_the_nearest_layer_has_no_stack() {
    let mut board = bga_board();
    board.vias[0].span = vec![LayerId(0), LayerId(2)];

    let plan = plan_fanout(&board, &FanoutConfig::default()).unwrap();

    assert!(plan
        .assignments
        .iter()
        .all(|assignment| assignment.target_layer == LayerId(2)));
}

#[test]
fn explicit_fanout_stack_still_tries_farther_compatible_targets() {
    let mut board = bga_board();
    board.vias[0].span = vec![LayerId(0), LayerId(2)];
    let config = FanoutConfig {
        via_stack: Some(board.vias[0].id),
        ..FanoutConfig::default()
    };

    let plan = plan_fanout(&board, &config).unwrap();

    assert!(plan
        .assignments
        .iter()
        .all(|assignment| assignment.target_layer == LayerId(2)));
}

#[test]
fn fanout_requires_microvia_rules() {
    let mut board = bga_board();
    board.vias[0].kind = ViaKind::Microvia;
    board.vias[0].span = vec![LayerId(0), LayerId(1)];
    board
        .microvia_rules
        .push(humming_router_types::MicroviaRule {
            stack: board.vias[0].id,
            from: LayerId(0),
            to: LayerId(1),
        });
    assert!(plan_fanout(&board, &FanoutConfig::default()).is_ok());

    board.microvia_rules.clear();
    assert!(matches!(
        plan_fanout(&board, &FanoutConfig::default()),
        Err(RouterError::InvalidRules(_))
    ));
}

#[test]
fn fanout_rejects_unknown_class_via_stacks() {
    let mut board = bga_board();
    let class_id = board.nets[0].class.unwrap();
    board
        .classes
        .iter_mut()
        .find(|class| class.id == class_id)
        .unwrap()
        .via = Some(ViaStackId(99));

    assert!(matches!(
        plan_fanout(&board, &FanoutConfig::default()),
        Err(RouterError::InvalidBoard(_))
    ));
}

#[test]
fn fanout_skips_pads_with_existing_escape_copper() {
    let mut board = bga_board();
    let initial = plan_fanout(&board, &FanoutConfig::default()).unwrap();
    board.existing_routes.push(initial.routes[0].clone());

    let replanned = plan_fanout(&board, &FanoutConfig::default()).unwrap();

    assert_eq!(replanned.routes.len(), board.pads.len() - 1);
    assert!(replanned
        .assignments
        .iter()
        .all(|assignment| assignment.pad != initial.assignments[0].pad));
}

#[test]
fn fixed_via_only_counts_as_escape_when_it_touches_the_pad_layer() {
    let mut board = bga_board();
    let pad = board.pads[0].clone();
    let mut non_touching = board.vias[0].clone();
    non_touching.id = ViaStackId(2);
    non_touching.span = vec![LayerId(1), LayerId(2), LayerId(3)];
    board.vias.push(non_touching);
    board
        .fixed_copper
        .push(humming_router_types::CopperItem::Via(
            humming_router_types::Via {
                id: humming_router_types::CopperItemId(99),
                net: pad.net.unwrap(),
                position: pad.position,
                stack: ViaStackId(2),
                fixed: true,
            },
        ));

    let plan = plan_fanout(&board, &FanoutConfig::default()).unwrap();

    assert_eq!(plan.routes.len(), board.pads.len());
    assert!(plan
        .assignments
        .iter()
        .any(|assignment| assignment.pad == pad.id));
}

#[test]
fn fanout_honors_configured_clearance_without_classes() {
    let mut board = bga_board();
    board.classes.clear();
    for net in &mut board.nets {
        net.class = None;
    }
    let foreign = humming_router_types::NetId(99);
    board.nets.push(humming_router_types::Net {
        id: foreign,
        name: "FOREIGN".into(),
        pads: vec![humming_router_types::PadId(99)],
        class: None,
    });
    board.pads.push(humming_router_types::Pad {
        id: humming_router_types::PadId(99),
        number: "99".into(),
        net: Some(foreign),
        position: humming_router_types::Position {
            x: Nm::from_nm(9_250_000),
            y: Nm::from_nm(-11_800_000),
        },
        size: humming_router_types::Size {
            width: Nm::from_nm(100_000),
            height: Nm::from_nm(100_000),
        },
        shape: humming_router_types::PadShape::Circle,
        rotation_millideg: 0,
        drill: Some(Nm::from_nm(50_000)),
        attribute: humming_router_types::PadAttribute::ThroughHole,
        layers: vec![LayerId(0), LayerId(1), LayerId(2), LayerId(3)],
    });

    let plan = plan_fanout(&board, &FanoutConfig::default()).unwrap();
    let assignment = plan
        .assignments
        .iter()
        .find(|assignment| assignment.pad == humming_router_types::PadId(1))
        .unwrap();

    assert_ne!(assignment.direction, Direction::South);
    assert!(validate_routes(&board, &all_routes(&plan)).is_empty());
}

#[test]
fn fanout_detection_accepts_dense_bga_and_rejects_sparse_boards() {
    assert!(fanout_required(&bga_board()));
    let sparse = read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
    assert!(!fanout_required(&sparse));
}
