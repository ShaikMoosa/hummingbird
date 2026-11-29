use humming_router_algorithms::optimizer::{
    optimize_routes, optimize_routes_with_cancel, score_routes, OptimizerConfig,
};
use humming_router_algorithms::route_insert::validate_routes;
use humming_router_io::read_dsn;
use humming_router_types::{
    CopperItemId, LayerId, Net, NetId, Nm, Pad, PadAttribute, PadShape, Position, RouteItem,
    RouterError, RoutingBoard, Track, Via,
};
use std::cell::Cell;
use std::collections::BTreeSet;

fn board() -> RoutingBoard {
    let mut board = read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
    let vcc = board.nets.iter().find(|net| net.name == "VCC").unwrap().id;
    board.existing_routes.clear();
    board.fixed_copper.clear();
    board.nets.retain(|net| net.id == vcc);
    board.pads.retain(|pad| pad.net == Some(vcc));
    let class_id = board.nets[0].class.unwrap();
    board
        .classes
        .iter_mut()
        .find(|class| class.id == class_id)
        .unwrap()
        .nets = vec![vcc];
    board
}

fn net(board: &RoutingBoard) -> NetId {
    board.nets[0].id
}

fn point(x: i64, y: i64) -> Position {
    Position {
        x: Nm::from_nm(x * 1_000_000),
        y: Nm::from_nm(y * 1_000_000),
    }
}

fn track(id: u64, net: NetId, layer: LayerId, start: Position, end: Position) -> RouteItem {
    RouteItem::Track(Track {
        id: CopperItemId(id),
        net,
        layer,
        start,
        end,
        width: Nm::from_nm(200_000),
        fixed: false,
    })
}

fn redundant_route(board: &RoutingBoard) -> Vec<RouteItem> {
    let net = net(board);
    vec![
        track(1, net, LayerId(0), point(4, -5), point(9, -5)),
        track(2, net, LayerId(0), point(9, -5), point(9, -8)),
        track(3, net, LayerId(0), point(9, -8), point(14, -8)),
        track(4, net, LayerId(0), point(14, -8), point(14, -5)),
    ]
}

#[test]
fn optimizer_removes_redundant_bend_without_regression() {
    let board = board();
    let before = redundant_route(&board);
    assert!(validate_routes(&board, &before).is_empty());

    let after = optimize_routes(&board, &before, &OptimizerConfig::default()).unwrap();

    assert_eq!(after.len(), 1);
    assert!(matches!(
        after[0],
        RouteItem::Track(Track { start, end, .. })
            if start == point(4, -5) && end == point(14, -5)
    ));
    assert!(validate_routes(&board, &after).is_empty());
}

#[test]
fn optimizer_rejects_candidate_that_disconnects_net() {
    let board = board();
    let candidate = vec![track(
        1,
        net(&board),
        LayerId(0),
        point(4, -5),
        point(9, -5),
    )];

    assert!(matches!(
        optimize_routes(&board, &candidate, &OptimizerConfig::default()),
        Err(RouterError::Validation(_))
    ));
}

#[test]
fn optimizer_rejects_routes_that_touch_no_pads() {
    let board = board();
    let candidate = vec![track(
        1,
        net(&board),
        LayerId(0),
        point(8, -5),
        point(10, -5),
    )];

    let error = optimize_routes(&board, &candidate, &OptimizerConfig::default()).unwrap_err();
    assert!(error.to_string().contains("disconnects net"), "{error:?}");
}

#[test]
fn optimizer_removes_a_redundant_via_without_disconnecting_layers() {
    let board = board();
    let net = net(&board);
    let routes = vec![
        track(1, net, LayerId(0), point(4, -5), point(9, -5)),
        track(2, net, LayerId(1), point(9, -5), point(14, -5)),
        RouteItem::Via(Via {
            id: CopperItemId(3),
            net,
            position: point(9, -5),
            stack: board.vias[0].id,
            fixed: false,
        }),
        RouteItem::Via(Via {
            id: CopperItemId(4),
            net,
            position: point(9, -5),
            stack: board.vias[0].id,
            fixed: true,
        }),
    ];
    assert!(validate_routes(&board, &routes).is_empty());

    let after = optimize_routes(&board, &routes, &OptimizerConfig::default()).unwrap();

    assert_eq!(after.len(), 3);
    assert_eq!(
        after
            .iter()
            .filter(|route| matches!(route, RouteItem::Via(_)))
            .count(),
        1
    );
    assert!(matches!(
        after.iter().find(|route| matches!(route, RouteItem::Via(_))),
        Some(RouteItem::Via(via)) if via.id == CopperItemId(4) && via.fixed
    ));
    assert!(validate_routes(&board, &after).is_empty());
}

#[test]
fn optimizer_preserves_connectivity_of_immutable_branches() {
    let mut board = board();
    let net = net(&board);
    board
        .existing_routes
        .push(track(99, net, LayerId(0), point(9, -8), point(9, -9)));
    let before = redundant_route(&board);
    assert!(validate_routes(&board, &before).is_empty());

    let after = optimize_routes(&board, &before, &OptimizerConfig::default()).unwrap();

    assert_eq!(after, before);
}

#[test]
fn optimizer_keeps_detour_when_straightening_would_violate_drc() {
    let mut board = board();
    let foreign = NetId(99);
    board.nets.push(Net {
        id: foreign,
        name: "FOREIGN".into(),
        pads: vec![humming_router_types::PadId(99)],
        class: None,
    });
    board.pads.push(Pad {
        id: humming_router_types::PadId(99),
        number: "99".into(),
        net: Some(foreign),
        position: point(10, -5),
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
    let before = redundant_route(&board);
    let straight = vec![track(
        1,
        net(&board),
        LayerId(0),
        point(4, -5),
        point(14, -5),
    )];
    assert!(validate_routes(&board, &before).is_empty());
    assert!(score_routes(&board, &straight).unwrap().conflict_pressure > 0);

    let after = optimize_routes(&board, &before, &OptimizerConfig::default()).unwrap();

    assert_eq!(after, before);
    assert!(validate_routes(&board, &after).is_empty());
}

#[test]
fn optimizer_score_is_deterministic_and_includes_length_vias_bends_and_conflicts() {
    let board = board();
    let before = redundant_route(&board);
    let straight = vec![track(
        1,
        net(&board),
        LayerId(0),
        point(4, -5),
        point(14, -5),
    )];

    let before_score = score_routes(&board, &before).unwrap();
    let straight_score = score_routes(&board, &straight).unwrap();

    assert_eq!(before_score, score_routes(&board, &before).unwrap());
    assert_eq!(before_score.length, 16_000_000);
    assert_eq!(before_score.vias, 0);
    assert_eq!(before_score.bends, 3);
    assert_eq!(before_score.conflict_pressure, 0);
    assert_eq!(straight_score.length, 10_000_000);
    assert_eq!(straight_score.bends, 0);
    assert!(straight_score < before_score);
}

#[test]
fn optimizer_score_counts_branched_orientation_changes() {
    let board = board();
    let net = net(&board);
    let routes = vec![
        track(1, net, LayerId(0), point(4, -5), point(9, -5)),
        track(2, net, LayerId(0), point(9, -5), point(9, -8)),
        track(3, net, LayerId(0), point(9, -5), point(12, -5)),
    ];

    assert_eq!(score_routes(&board, &routes).unwrap().bends, 1);
}

#[test]
fn optimizer_score_counts_unsplit_trunk_junctions() {
    let board = board();
    let net = net(&board);
    let routes = vec![
        track(1, net, LayerId(0), point(4, -5), point(14, -5)),
        track(2, net, LayerId(0), point(9, -5), point(9, -8)),
    ];

    assert_eq!(score_routes(&board, &routes).unwrap().bends, 1);
}

#[test]
fn optimizer_honors_cancellation_before_evaluating_candidates() {
    let board = board();
    let routes = redundant_route(&board);

    let error = optimize_routes_with_cancel(&board, &routes, &OptimizerConfig::default(), || true)
        .unwrap_err();

    assert!(matches!(error, RouterError::Cancelled));
}

#[test]
fn optimizer_honors_midstream_cancellation_before_candidate_construction() {
    let board = board();
    let routes = redundant_route(&board);
    let checks = Cell::new(0);

    let error = optimize_routes_with_cancel(&board, &routes, &OptimizerConfig::default(), || {
        checks.set(checks.get() + 1);
        checks.get() >= 3
    })
    .unwrap_err();

    assert!(matches!(error, RouterError::Cancelled));
    assert_eq!(checks.get(), 3);
}

#[test]
fn optimizer_rejects_unsupported_pad_geometry() {
    let mut board = board();
    board.pads[0].shape = PadShape::Oval;

    let error = optimize_routes(
        &board,
        &redundant_route(&board),
        &OptimizerConfig::default(),
    )
    .unwrap_err();

    assert!(matches!(error, RouterError::UnsupportedDialect { .. }));
}

#[test]
fn disabled_or_zero_pass_optimizer_returns_routes_unchanged() {
    let board = board();
    let routes = redundant_route(&board);

    let disabled = optimize_routes(
        &board,
        &routes,
        &OptimizerConfig {
            enabled: false,
            max_passes: 2,
        },
    )
    .unwrap();
    let zero = optimize_routes(
        &board,
        &routes,
        &OptimizerConfig {
            enabled: true,
            max_passes: 0,
        },
    )
    .unwrap();

    assert_eq!(disabled, routes);
    assert_eq!(zero, routes);
}

#[test]
fn optimizer_never_changes_fixed_routes() {
    let board = board();
    let mut routes = redundant_route(&board);
    for route in &mut routes {
        if let RouteItem::Track(track) = route {
            track.fixed = true;
        }
    }

    let after = optimize_routes(&board, &routes, &OptimizerConfig::default()).unwrap();

    assert_eq!(after, routes);
}

#[test]
fn optimizer_respects_the_configured_pass_bound() {
    let board = board();
    let net = net(&board);
    let routes = vec![
        track(1, net, LayerId(0), point(4, -5), point(9, -5)),
        track(2, net, LayerId(1), point(9, -5), point(14, -5)),
        RouteItem::Via(Via {
            id: CopperItemId(3),
            net,
            position: point(9, -5),
            stack: board.vias[0].id,
            fixed: false,
        }),
        RouteItem::Via(Via {
            id: CopperItemId(4),
            net,
            position: point(9, -5),
            stack: board.vias[0].id,
            fixed: false,
        }),
        RouteItem::Via(Via {
            id: CopperItemId(5),
            net,
            position: point(9, -5),
            stack: board.vias[0].id,
            fixed: false,
        }),
    ];

    let one = optimize_routes(
        &board,
        &routes,
        &OptimizerConfig {
            enabled: true,
            max_passes: 1,
        },
    )
    .unwrap();
    let two = optimize_routes(
        &board,
        &routes,
        &OptimizerConfig {
            enabled: true,
            max_passes: 2,
        },
    )
    .unwrap();

    assert_eq!(one.len(), 4);
    assert_eq!(two.len(), 3);
    assert!(validate_routes(&board, &one).is_empty());
    assert!(validate_routes(&board, &two).is_empty());
}

#[test]
fn optimizer_output_is_deterministic() {
    let board = board();
    let routes = redundant_route(&board);

    let first = optimize_routes(&board, &routes, &OptimizerConfig::default()).unwrap();
    let second = optimize_routes(&board, &routes, &OptimizerConfig::default()).unwrap();

    assert_eq!(first, second);
    assert_eq!(
        first
            .iter()
            .map(|route| match route {
                RouteItem::Track(track) => track.id,
                RouteItem::Via(via) => via.id,
            })
            .collect::<BTreeSet<_>>()
            .len(),
        first.len()
    );
}
