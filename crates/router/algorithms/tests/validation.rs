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

/// A 4 x 1 mm rectangular pad on no net at (10, -10), rotated by `degrees`.
fn long_pad(board: &RoutingBoard, degrees: i32) -> Pad {
    let mut pad = copper_pad(board, None, pos(10.0, -10.0));
    pad.size = Size {
        width: mm(4.0),
        height: mm(1.0),
    };
    pad.rotation_millideg = degrees * 1000;
    pad
}

fn shorts(board: &RoutingBoard, route: RouteItem) -> bool {
    validate_routes(board, &[route])
        .iter()
        .any(|violation| violation.kind == ViolationKind::Short)
}

#[test]
fn a_pad_rotated_45_degrees_is_not_its_unrotated_rectangle() {
    let mut board = board();
    // A short vertical track 1.3 mm right of the pad's centre: inside the unrotated 4 mm pad, but well
    // clear of the same pad turned 45 degrees.
    let beside = short_track(&board, (11.3, -10.3), (11.3, -9.7));
    // Along the rotated pad's length, which is still copper.
    let along = short_track(&board, (11.0, -9.0), (11.2, -8.8));

    board.pads.push(long_pad(&board, 0));
    assert!(shorts(&board, beside.clone()));

    board.pads.pop();
    board.pads.push(long_pad(&board, 45));
    assert!(!shorts(&board, beside));
    assert!(shorts(&board, along));
}

fn keepout(board: &RoutingBoard, corners: &[(f64, f64)]) -> humming_router_types::Keepout {
    humming_router_types::Keepout {
        id: CopperItemId(8_000),
        layers: vec![board.pads[0].layers[0]],
        segments: corners
            .iter()
            .zip(corners.iter().cycle().skip(1))
            .map(|(start, end)| humming_router_types::OutlineSegment {
                start: pos(start.0, start.1),
                end: pos(end.0, end.1),
                arc_angle_millideg: None,
            })
            .collect(),
        allow_tracks: false,
        allow_vias: false,
        allow_copper_pour: false,
    }
}

fn short_track(board: &RoutingBoard, from: (f64, f64), to: (f64, f64)) -> RouteItem {
    RouteItem::Track(Track {
        id: CopperItemId(9_001),
        net: board.nets[0].id,
        layer: board.pads[0].layers[0],
        start: pos(from.0, from.1),
        end: pos(to.0, to.1),
        width: mm(0.25),
        fixed: false,
    })
}

fn enters_keepout(violations: &[humming_router_types::Violation]) -> bool {
    violations
        .iter()
        .any(|violation| violation.description.contains("keepout"))
}

#[test]
fn a_route_entirely_inside_a_keepout_is_flagged() {
    let mut board = board();
    let square = keepout(
        &board,
        &[(6.0, -14.0), (14.0, -14.0), (14.0, -6.0), (6.0, -6.0)],
    );
    board.keepouts.push(square);
    // Starts and ends inside without ever crossing an edge.
    let route = short_track(&board, (9.0, -10.0), (11.0, -10.0));
    assert!(enters_keepout(&validate_routes(&board, &[route])));
}

#[test]
fn a_route_beside_a_diagonal_keepout_edge_is_allowed() {
    let mut board = board();
    // A right triangle whose hypotenuse runs from (6, -6) to (14, -14).
    let triangle = keepout(&board, &[(6.0, -6.0), (14.0, -14.0), (6.0, -14.0)]);
    board.keepouts.push(triangle);
    // Inside the triangle's bounding box, but on the far side of the hypotenuse.
    let beside = short_track(&board, (11.0, -7.0), (13.0, -9.0));
    assert!(!enters_keepout(&validate_routes(&board, &[beside])));
    // A track across the hypotenuse still enters it.
    let crossing = short_track(&board, (9.0, -12.0), (11.0, -8.0));
    assert!(enters_keepout(&validate_routes(&board, &[crossing])));
}

#[test]
fn keepout_segments_listed_out_of_order_still_close_into_one_loop() {
    let mut board = board();
    let mut square = keepout(
        &board,
        &[(6.0, -14.0), (14.0, -14.0), (14.0, -6.0), (6.0, -6.0)],
    );
    square.segments.swap(0, 2);
    let reversed = &mut square.segments[1];
    std::mem::swap(&mut reversed.start, &mut reversed.end);
    board.keepouts.push(square);
    let route = short_track(&board, (9.0, -10.0), (11.0, -10.0));
    assert!(enters_keepout(&validate_routes(&board, &[route])));
}

/// The 20 mm board with a 5 x 5 mm notch cut from its bottom-right corner: an L whose bounding box is
/// still the full square. The four pads stay inside.
fn l_shaped_board() -> RoutingBoard {
    let mut board = board();
    let corners = [
        (0.0, 0.0),
        (20.0, 0.0),
        (20.0, -15.0),
        (15.0, -15.0),
        (15.0, -20.0),
        (0.0, -20.0),
    ];
    board.outline.segments = corners
        .iter()
        .zip(corners.iter().cycle().skip(1))
        .map(|(start, end)| humming_router_types::OutlineSegment {
            start: pos(start.0, start.1),
            end: pos(end.0, end.1),
            arc_angle_millideg: None,
        })
        .collect();
    board
}

fn breaks_edge_clearance(board: &RoutingBoard, route: RouteItem) -> bool {
    validate_routes(board, &[route])
        .iter()
        .any(|violation| violation.kind == ViolationKind::EdgeClearance)
}

#[test]
fn a_route_in_the_notch_of_a_shaped_board_is_off_the_board() {
    let board = l_shaped_board();
    // Inside the bounding box, which is all the old check looked at, but outside the L.
    let in_notch = short_track(&board, (17.0, -18.0), (19.0, -18.0));
    assert!(breaks_edge_clearance(&board, in_notch));
}

#[test]
fn a_route_hugging_an_inner_edge_breaks_edge_clearance() {
    let board = l_shaped_board();
    // On the board, 0.05 mm from the notch's top edge at y = -15.
    let hugging = short_track(&board, (16.0, -14.95), (18.0, -14.95));
    assert!(breaks_edge_clearance(&board, hugging));
    // Well inside the L.
    let inside = short_track(&board, (12.0, -12.0), (14.0, -12.0));
    assert!(!breaks_edge_clearance(&board, inside));
}

#[test]
fn the_search_graph_has_no_node_in_the_notch() {
    let board = l_shaped_board();
    let net = &board.nets[0];
    let graph = humming_router_algorithms::visibility::build_visibility_graph(
        &board,
        net.pads[0],
        net.pads[1],
        mm(0.2),
        mm(0.2),
    )
    .unwrap();
    let in_notch = |node: &humming_router_algorithms::visibility::SearchNode| {
        node.position.x.as_i64() > 15_000_000 && node.position.y.as_i64() < -15_000_000
    };
    assert!(!graph.nodes.is_empty());
    assert!(!graph.nodes.iter().any(in_notch));
}
