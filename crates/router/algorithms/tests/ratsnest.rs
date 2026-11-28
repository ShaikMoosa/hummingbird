use humming_router_algorithms::ratsnest::build_ratsnest;
use humming_router_io::read_dsn;
use std::collections::BTreeSet;

#[test]
fn two_pad_net_produces_one_connection() {
    let board = read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
    let connections = build_ratsnest(&board).unwrap();
    let net = board.nets.iter().find(|net| net.name == "VCC").unwrap();
    assert_eq!(
        connections
            .iter()
            .filter(|connection| connection.net == net.id)
            .count(),
        1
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
