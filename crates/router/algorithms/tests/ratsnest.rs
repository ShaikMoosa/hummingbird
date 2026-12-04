use humming_router_algorithms::ratsnest::build_ratsnest;
use humming_router_io::read_dsn;
use std::collections::BTreeSet;

fn connections_on(board: &humming_router_types::RoutingBoard, name: &str) -> usize {
    let net = board.nets.iter().find(|net| net.name == name).unwrap();
    build_ratsnest(board)
        .unwrap()
        .iter()
        .filter(|connection| connection.net == net.id)
        .count()
}

#[test]
fn two_pad_net_produces_one_connection() {
    let mut board = read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
    board.existing_routes.clear();
    assert_eq!(connections_on(&board, "VCC"), 1);
}

#[test]
fn pads_already_joined_by_existing_copper_need_no_connection() {
    // The fixture's wiring already runs a VCC track from one VCC pad to the other.
    let board = read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
    assert!(!board.existing_routes.is_empty());
    assert_eq!(connections_on(&board, "VCC"), 0);

    let mut unrouted = board.clone();
    unrouted.existing_routes.clear();
    assert_eq!(connections_on(&unrouted, "VCC"), 1);
}

#[test]
fn existing_copper_of_another_net_does_not_join_pads() {
    let mut board = read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
    let vcc = board.nets.iter().find(|net| net.name == "VCC").unwrap().id;
    let gnd = board.nets.iter().find(|net| net.name == "GND").unwrap().id;
    for route in &mut board.existing_routes {
        if let humming_router_types::RouteItem::Track(track) = route {
            if track.net == vcc {
                track.net = gnd;
            }
        }
    }
    assert_eq!(connections_on(&board, "VCC"), 1);
}

#[test]
fn collinear_pads_still_get_a_spanning_tree() {
    // Five pads in a row triangulate to nothing, so the Delaunay-only MST must fall back to all pairs.
    let mut board = read_dsn(include_str!("../../../../fixtures/router/ratsnest.dsn")).unwrap();
    let net = board.nets[0].clone();
    for (index, id) in net.pads.iter().enumerate() {
        let pad = board.pads.iter_mut().find(|pad| pad.id == *id).unwrap();
        pad.position.x = humming_router_types::Nm::from_nm(2_000_000 + index as i64 * 2_540_000);
        pad.position.y = humming_router_types::Nm::from_nm(-10_000_000);
    }
    assert!(net.pads.len() > 3);
    let connections = build_ratsnest(&board).unwrap();
    assert_eq!(
        connections
            .iter()
            .filter(|connection| connection.net == net.id)
            .count(),
        net.pads.len() - 1
    );
}

#[test]
fn multi_pad_net_forms_a_spanning_forest_without_cycles() {
    let board = read_dsn(include_str!("../../../../fixtures/router/ratsnest.dsn")).unwrap();
    let connections = build_ratsnest(&board).unwrap();
    assert_eq!(connections.len(), board.pads.len() - board.nets.len());

    let mut parent = std::collections::BTreeMap::new();
    fn root(parent: &mut std::collections::BTreeMap<u64, u64>, value: u64) -> u64 {
        let next = *parent.get(&value).unwrap_or(&value);
        if next == value {
            parent.insert(value, value);
            value
        } else {
            let found = root(parent, next);
            parent.insert(value, found);
            found
        }
    }
    for connection in &connections {
        let a = root(&mut parent, connection.a.0);
        let b = root(&mut parent, connection.b.0);
        assert_ne!(a, b, "spanning forest must not contain a cycle");
        parent.insert(a, b);
    }
    let roots = board
        .pads
        .iter()
        .map(|pad| root(&mut parent, pad.id.0))
        .collect::<BTreeSet<_>>();
    assert_eq!(
        roots.len(),
        1,
        "all pads on the single net must be connected"
    );
}

#[test]
fn ratsnest_is_deterministic_and_ids_are_stable() {
    let board = read_dsn(include_str!("../../../../fixtures/router/ratsnest.dsn")).unwrap();
    let first = build_ratsnest(&board).unwrap();
    let second = build_ratsnest(&board).unwrap();
    assert_eq!(first, second);
    assert_eq!(
        first
            .iter()
            .map(|connection| connection.id.0)
            .collect::<Vec<_>>(),
        vec![1, 2, 3]
    );
}
