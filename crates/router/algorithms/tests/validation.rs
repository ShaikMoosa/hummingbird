use humming_router_algorithms::route_insert::validate_routes;
use humming_router_io::read_dsn;
use humming_router_types::{
    CopperItemId, LayerId, Nm, Pad, PadAttribute, PadId, PadShape, Position, RouteItem,
    RoutingBoard, Size, Track, ViolationKind,
};

fn board() -> RoutingBoard {
    read_dsn(include_str!("../../../../fixtures/router/ratsnest.dsn")).unwrap()
}

fn mm(value: f64) -> Nm {
    Nm::from_nm((value * 1_000_000.0) as i64)
}

fn pos(x: f64, y: f64) -> Position {
    Position { x: mm(x), y: mm(y) }
}

/// A horizontal 0.25 mm track of the board's first net across the middle of the 20 mm board.
fn track_across(board: &RoutingBoard, layer: LayerId) -> RouteItem {
    RouteItem::Track(Track {
        id: CopperItemId(9_000),
        net: board.nets[0].id,
        layer,
        start: pos(4.0, -10.0),
        end: pos(16.0, -10.0),
        width: mm(0.25),
        fixed: false,
    })
}

fn copper_pad(board: &RoutingBoard, net: Option<humming_router_types::NetId>, at: Position) -> Pad {
    let layer = board.pads[0].layers[0];
    Pad {
        id: PadId(board.pads.iter().map(|pad| pad.id.0).max().unwrap() + 1),
        number: "MH".into(),
        net,
        position: at,
        size: Size {
            width: mm(1.0),
            height: mm(1.0),
        },
        shape: PadShape::Rect,
        rotation_millideg: 0,
        drill: None,
        attribute: PadAttribute::Smd,
        layers: vec![layer],
    }
}

#[test]
fn a_track_through_a_pad_on_no_net_is_a_short() {
    let mut board = board();
    let layer = board.pads[0].layers[0];
    board.pads.push(copper_pad(&board, None, pos(10.0, -10.0)));

    let violations = validate_routes(&board, &[track_across(&board, layer)]);

    assert!(
        violations
            .iter()
            .any(|violation| violation.kind == ViolationKind::Short
                && violation.description.contains("no net")),
        "{violations:?}"
    );
}

#[test]
fn a_track_too_close_to_a_pad_on_no_net_violates_clearance() {
    let mut board = board();
    let layer = board.pads[0].layers[0];
    // Pad edge 0.05 mm from the track edge: inside any positive clearance, not touching.
    board.pads.push(copper_pad(
        &board,
        None,
        pos(10.0, -10.0 + 0.125 + 0.5 + 0.05),
    ));

    let violations = validate_routes(&board, &[track_across(&board, layer)]);

    assert!(
        violations
            .iter()
            .any(|violation| violation.kind == ViolationKind::Clearance
                && violation.description.contains("no net")),
        "{violations:?}"
    );
}

#[test]
fn a_track_well_clear_of_a_pad_on_no_net_is_valid() {
    let mut board = board();
    let layer = board.pads[0].layers[0];
    board.pads.push(copper_pad(&board, None, pos(10.0, -14.0)));

    let violations = validate_routes(&board, &[track_across(&board, layer)]);

    assert!(
        violations
            .iter()
            .all(|violation| !violation.description.contains("no net")),
        "{violations:?}"
    );
}
