use humming_router_algorithms::layers::{
    choose_via, choose_via_between, direction_between, layer_change_cost, layer_cost, via_cost,
    Direction, LayerCostModel, ViaCandidate,
};
use humming_router_algorithms::route_insert::validate_routes;
use humming_router_geometry::Point;
use humming_router_io::read_dsn;
use humming_router_types::{
    LayerId, Net, NetId, Nm, Pad, PadAttribute, PadId, PadShape, Position, RouteItem, RouterError,
    RoutingBoard, Size, ViaStackId,
};
use std::collections::BTreeMap;

fn board() -> RoutingBoard {
    read_dsn(include_str!("../../../../fixtures/router/four-layer.dsn")).unwrap()
}

fn signal_net(board: &RoutingBoard) -> NetId {
    board.nets.iter().find(|net| net.name == "SIG").unwrap().id
}

fn signal_position(board: &RoutingBoard) -> Point {
    let net = board.nets.iter().find(|net| net.name == "SIG").unwrap();
    let pad = board.pads.iter().find(|pad| pad.id == net.pads[0]).unwrap();
    Point::new(pad.position.x, pad.position.y)
}

fn assert_valid(board: &RoutingBoard, candidate: &ViaCandidate) {
    assert!(validate_routes(board, &[RouteItem::Via(candidate.via.clone())]).is_empty());
}

#[test]
fn direction_detection_rejects_diagonal_and_zero_length_segments() {
    let start = Point::new(Nm::ZERO, Nm::ZERO);
    assert_eq!(
        direction_between(start, Point::new(Nm::from_nm(1), Nm::ZERO)),
        Some(Direction::East)
    );
    assert_eq!(
        direction_between(start, Point::new(Nm::from_nm(1), Nm::from_nm(1))),
        None
    );
    assert_eq!(direction_between(start, start), None);
}

#[test]
fn same_layer_path_is_cheaper_than_unnecessary_via() {
    let model = LayerCostModel {
        layer_penalties: BTreeMap::from([(LayerId(1), 1_000_000)]),
        ..LayerCostModel::default()
    };
    let length = Nm::from_nm(100);

    assert!(
        layer_cost(&model, LayerId(0), length, Direction::East).unwrap()
            < layer_cost(&model, LayerId(1), length, Direction::East).unwrap()
                + via_cost(&model).unwrap()
    );
}

#[test]
fn direction_and_layer_change_preferences_are_applied() {
    let model = LayerCostModel {
        direction_penalties: BTreeMap::from([
            ((LayerId(0), Direction::East), 0),
            ((LayerId(0), Direction::North), 500),
        ]),
        layer_change_penalty: 700,
        ..LayerCostModel::default()
    };
    let length = Nm::from_nm(100);

    assert!(
        layer_cost(&model, LayerId(0), length, Direction::East).unwrap()
            < layer_cost(&model, LayerId(0), length, Direction::North).unwrap()
    );
    assert_eq!(
        layer_change_cost(&model, LayerId(0), LayerId(0)).unwrap(),
        0
    );
    assert_eq!(
        layer_change_cost(&model, LayerId(0), LayerId(1)).unwrap(),
        700
    );
}

#[test]
fn via_choice_respects_padstack_span_and_validates() {
    let board = board();
    let candidate = choose_via(&board, signal_position(&board), signal_net(&board), 10)
        .unwrap()
        .unwrap();

    assert_eq!(candidate.stack, ViaStackId(1));
    assert_eq!(
        candidate.span,
        vec![LayerId(0), LayerId(1), LayerId(2), LayerId(3)]
    );
    assert_eq!(candidate.diameter, Nm::from_nm(600_000));
    assert_eq!(candidate.drill, Nm::from_nm(300_000));
    assert_eq!(candidate.via.id, humming_router_types::CopperItemId(10));
    assert_valid(&board, &candidate);
}

#[test]
fn via_choice_between_layers_rejects_incompatible_class_via() {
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
        .via = Some(ViaStackId(2));
    let candidate = choose_via_between(
        &board,
        signal_position(&board),
        net,
        LayerId(2),
        LayerId(3),
        20,
        &LayerCostModel::default(),
    )
    .unwrap()
    .unwrap();

    assert_eq!(candidate.stack, ViaStackId(1));
    assert_valid(&board, &candidate);
}

#[test]
fn via_cost_includes_diameter_and_drill_penalties() {
    let board = board();
    let model = LayerCostModel {
        diameter_weight: 2,
        drill_weight: 3,
        ..LayerCostModel::default()
    };
    let candidate = choose_via_between(
        &board,
        signal_position(&board),
        signal_net(&board),
        LayerId(0),
        LayerId(3),
        30,
        &model,
    )
    .unwrap()
    .unwrap();

    assert_eq!(
        candidate.cost,
        via_cost(&model).unwrap() + 600_000 * 2 + 300_000 * 3
    );
}

#[test]
fn invalid_cost_models_are_rejected() {
    let model = LayerCostModel {
        via_penalty: 0,
        ..LayerCostModel::default()
    };
    assert!(via_cost(&model).is_err());
    assert!(model.validate().is_err());

    let board = board();
    assert!(choose_via_between(
        &board,
        signal_position(&board),
        signal_net(&board),
        LayerId(0),
        LayerId(3),
        31,
        &model,
    )
    .is_err());

    let negative = LayerCostModel {
        layer_penalties: BTreeMap::from([(LayerId(0), -1)]),
        ..LayerCostModel::default()
    };
    assert!(layer_cost(&negative, LayerId(0), Nm::from_nm(1), Direction::East).is_err());
}

#[test]
fn cost_overflow_is_rejected() {
    let model = LayerCostModel {
        layer_penalties: BTreeMap::from([(LayerId(0), i128::MAX)]),
        ..LayerCostModel::default()
    };
    assert!(layer_cost(&model, LayerId(0), Nm::from_nm(i64::MAX), Direction::East,).is_err());

    let board = board();
    let model = LayerCostModel {
        diameter_weight: i128::MAX,
        ..LayerCostModel::default()
    };
    assert!(choose_via_between(
        &board,
        signal_position(&board),
        signal_net(&board),
        LayerId(0),
        LayerId(3),
        32,
        &model,
    )
    .is_err());
}

#[test]
fn single_duplicate_and_unknown_span_layers_are_rejected() {
    let mut invalid_span_board = board();
    invalid_span_board.vias[0].span = vec![LayerId(0)];
    invalid_span_board.vias[1].span = vec![LayerId(0), LayerId(0)];
    assert!(choose_via(
        &invalid_span_board,
        signal_position(&invalid_span_board),
        signal_net(&invalid_span_board),
        33,
    )
    .unwrap()
    .is_none());

    let mut unknown_span_board = board();
    unknown_span_board.vias[0].span.push(LayerId(9));
    assert!(choose_via(
        &unknown_span_board,
        signal_position(&unknown_span_board),
        signal_net(&unknown_span_board),
        34,
    )
    .unwrap()
    .is_none());
}

#[test]
fn invalid_drill_size_candidates_are_skipped() {
    let mut board = board();
    for stack in &mut board.vias {
        stack.drill = stack.diameter;
    }

    assert!(
        choose_via(&board, signal_position(&board), signal_net(&board), 40)
            .unwrap()
            .is_none()
    );
}

#[test]
fn via_candidates_require_exact_clearance_validation() {
    let mut board = board();
    let net = signal_net(&board);
    let other = board
        .nets
        .iter()
        .find(|net| net.name == "OTHER")
        .unwrap()
        .id;
    let position = signal_position(&board);
    board.pads.push(Pad {
        id: PadId(99),
        number: "99".into(),
        net: Some(other),
        position: Position {
            x: position.x,
            y: position.y,
        },
        size: Size {
            width: Nm::from_nm(1_000_000),
            height: Nm::from_nm(1_000_000),
        },
        shape: PadShape::Circle,
        rotation_millideg: 0,
        drill: None,
        attribute: PadAttribute::Smd,
        layers: vec![LayerId(0), LayerId(1), LayerId(2), LayerId(3)],
    });
    board.nets.push(Net {
        id: NetId(99),
        name: "FOREIGN".into(),
        pads: vec![PadId(99)],
        class: None,
    });
    let foreign_pad = board
        .pads
        .iter_mut()
        .find(|pad| pad.id == PadId(99))
        .unwrap();
    foreign_pad.net = Some(NetId(99));

    assert!(choose_via(&board, position, net, 50).unwrap().is_none());
}

#[test]
fn via_selection_is_deterministic_under_stack_reordering() {
    let mut board = board();
    let net = signal_net(&board);
    let position = signal_position(&board);
    let first = choose_via(&board, position, net, 60).unwrap().unwrap();
    board.vias.reverse();
    let second = choose_via(&board, position, net, 60).unwrap().unwrap();

    assert_eq!(first.stack, second.stack);
    assert_eq!(first.cost, second.cost);
    assert_eq!(first.via, second.via);
}

#[test]
fn class_via_wins_equal_cost_ties() {
    let mut board = board();
    let net = signal_net(&board);
    let mut duplicate = board.vias[0].clone();
    duplicate.id = ViaStackId(3);
    duplicate.name = "Via[0-3]_600:300_um_duplicate".into();
    board.vias.push(duplicate);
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
        .via = Some(ViaStackId(3));
    let candidate = choose_via(&board, signal_position(&board), net, 70)
        .unwrap()
        .unwrap();

    assert_eq!(candidate.stack, ViaStackId(3));
}

#[test]
fn via_selection_rejects_unknown_nets_and_layers() {
    let board = board();
    assert!(matches!(
        choose_via(&board, signal_position(&board), NetId(99), 80),
        Err(RouterError::InvalidBoard(_))
    ));
    assert!(matches!(
        choose_via_between(
            &board,
            signal_position(&board),
            signal_net(&board),
            LayerId(0),
            LayerId(9),
            80,
            &LayerCostModel::default(),
        ),
        Err(RouterError::InvalidBoard(_))
    ));
}
