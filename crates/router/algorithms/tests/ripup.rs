use humming_router_algorithms::ripup::{
    apply_ripups, price_conflicts, restore_history, ripup_budget, select_ripups, BoardHistory,
    BoardSnapshot, RipupConflict, RipupMemory,
};
use humming_router_io::read_dsn;
use humming_router_types::{
    ConnectionId, CopperItemId, LayerId, NetId, Nm, Position, RipupBudget, RouteItem, RouterError,
    RoutingBoard, Track,
};
use std::collections::{BTreeMap, BTreeSet};

fn board() -> RoutingBoard {
    read_dsn(include_str!("../../../../fixtures/router/four-layer.dsn")).unwrap()
}

fn net(board: &RoutingBoard, name: &str) -> NetId {
    board.nets.iter().find(|net| net.name == name).unwrap().id
}

fn conflict(
    unrouted: ConnectionId,
    blocker: ConnectionId,
    blocker_net: NetId,
    item: CopperItemId,
) -> RipupConflict {
    RipupConflict {
        unrouted,
        blocker,
        blocker_net,
        item,
    }
}

fn track(id: u64, net: NetId) -> RouteItem {
    RouteItem::Track(Track {
        id: CopperItemId(id),
        net,
        layer: LayerId(0),
        start: Position {
            x: Nm::from_nm(1_000_000),
            y: Nm::from_nm(1_000_000),
        },
        end: Position {
            x: Nm::from_nm(2_000_000),
            y: Nm::from_nm(1_000_000),
        },
        width: Nm::from_nm(200_000),
        fixed: false,
    })
}

#[test]
fn higher_blocking_conflict_receives_higher_price() {
    let board = board();
    let sig = net(&board, "SIG");
    let other = net(&board, "OTHER");
    let decisions = price_conflicts(
        &board,
        &[
            conflict(ConnectionId(1), ConnectionId(10), sig, CopperItemId(100)),
            conflict(ConnectionId(1), ConnectionId(20), other, CopperItemId(200)),
            conflict(ConnectionId(2), ConnectionId(20), other, CopperItemId(201)),
        ],
        &RipupMemory::default(),
    )
    .unwrap();

    assert_eq!(decisions[0].blocker, ConnectionId(20));
    assert_eq!(decisions[0].blocked_connections, 2);
    assert_eq!(decisions[0].conflicting_items, 2);
    assert!(decisions[0].score > decisions[1].score);
}

#[test]
fn repeated_ripup_is_penalized_for_the_connection_and_net() {
    let board = board();
    let sig = net(&board, "SIG");
    let other = net(&board, "OTHER");
    let conflicts = [conflict(
        ConnectionId(1),
        ConnectionId(10),
        sig,
        CopperItemId(100),
    )];
    let before = price_conflicts(&board, &conflicts, &RipupMemory::default()).unwrap();
    let mut memory = RipupMemory::default();

    assert_eq!(memory.record(sig, ConnectionId(10)), 1);
    assert_eq!(memory.record(sig, ConnectionId(10)), 2);
    assert_eq!(memory.connection_count(sig, ConnectionId(10)), 2);
    assert_eq!(memory.net_count(sig), 2);
    assert_eq!(memory.connection_count(other, ConnectionId(10)), 0);
    assert!(memory.penalty(sig, ConnectionId(10)) > 0);

    let after = price_conflicts(&board, &conflicts, &memory).unwrap();
    assert!(after[0].memory_penalty > 0);
    assert!(after[0].score < before[0].score);
}

#[test]
fn ripup_selection_is_bounded_and_deterministic() {
    let board = board();
    let sig = net(&board, "SIG");
    let decisions = price_conflicts(
        &board,
        &[
            conflict(ConnectionId(1), ConnectionId(30), sig, CopperItemId(300)),
            conflict(ConnectionId(1), ConnectionId(10), sig, CopperItemId(100)),
            conflict(ConnectionId(1), ConnectionId(20), sig, CopperItemId(200)),
        ],
        &RipupMemory::default(),
    )
    .unwrap();

    let selected = select_ripups(decisions.clone(), 2);
    let reversed = select_ripups(decisions.into_iter().rev().collect(), 2);

    assert_eq!(selected.len(), 2);
    assert_eq!(selected, reversed);
    assert_eq!(selected[0].blocker, ConnectionId(10));
    assert_eq!(selected[1].blocker, ConnectionId(20));
    assert!(select_ripups(selected.clone(), 0).is_empty());
}

#[test]
fn ripup_budget_grows_per_pass_and_is_capped() {
    let budget = RipupBudget {
        initial: 4,
        per_pass: 4,
        maximum: 16,
    };

    assert_eq!(ripup_budget(&budget, 1), 4);
    assert_eq!(ripup_budget(&budget, 2), 8);
    assert_eq!(ripup_budget(&budget, 4), 16);
    assert_eq!(ripup_budget(&budget, 100), 16);
    assert_eq!(
        ripup_budget(
            &RipupBudget {
                initial: 0,
                per_pass: 0,
                maximum: 0,
            },
            2,
        ),
        0
    );
}

#[test]
fn history_restore_returns_immutable_deterministic_snapshots() {
    let board = board();
    let snapshot = BoardSnapshot {
        board: board.clone(),
        routes: vec![track(1, net(&board, "SIG"))],
        route_owners: BTreeMap::from([(CopperItemId(1), ConnectionId(1))]),
        routed: BTreeSet::from([ConnectionId(1)]),
        next_id: 2,
        ripups: 1,
    };
    let mut history = BoardHistory::default();
    let id = history.push(snapshot.clone());
    let mut changed = snapshot;
    changed.board.nets.clear();
    changed.routes.clear();

    let mut restored = restore_history(&history, id).unwrap();
    assert_eq!(restored, history.restore(id).unwrap());
    assert_eq!(restored.board.nets.len(), 2);
    assert_eq!(restored.routes.len(), 1);
    restored.board.nets.clear();
    assert_eq!(restore_history(&history, id).unwrap().board.nets.len(), 2);
    assert!(matches!(
        restore_history(&history, 99),
        Err(RouterError::Validation(_))
    ));
}

#[test]
fn bounded_history_evicts_oldest_snapshots_with_stable_ids() {
    let board = board();
    let snapshot = |id| BoardSnapshot {
        board: board.clone(),
        routes: vec![track(id, net(&board, "SIG"))],
        route_owners: BTreeMap::from([(CopperItemId(id), ConnectionId(id))]),
        routed: BTreeSet::from([ConnectionId(id)]),
        next_id: id + 1,
        ripups: id,
    };
    let mut history = BoardHistory::bounded(2);

    assert_eq!(history.push(snapshot(1)), 0);
    assert_eq!(history.push(snapshot(2)), 1);
    assert_eq!(history.push(snapshot(3)), 2);
    assert_eq!(history.len(), 2);
    assert!(matches!(
        restore_history(&history, 0),
        Err(RouterError::Validation(_))
    ));
    assert_eq!(
        restore_history(&history, 1).unwrap().routes,
        snapshot(2).routes
    );
    assert_eq!(
        restore_history(&history, 2).unwrap().routes,
        snapshot(3).routes
    );
}

#[test]
fn over_ripup_blockers_are_not_selected() {
    let board = board();
    let sig = net(&board, "SIG");
    let mut memory = RipupMemory::default();
    memory.record(sig, ConnectionId(10));
    memory.record(sig, ConnectionId(10));
    memory.record(sig, ConnectionId(10));
    memory.record(sig, ConnectionId(10));
    let decisions = price_conflicts(
        &board,
        &[conflict(
            ConnectionId(1),
            ConnectionId(10),
            sig,
            CopperItemId(100),
        )],
        &memory,
    )
    .unwrap();

    assert!(select_ripups(decisions, 10).is_empty());
}

#[test]
fn ripup_eligibility_resets_each_pass_without_erasing_history() {
    let board = board();
    let sig = net(&board, "SIG");
    let mut memory = RipupMemory::default();
    memory.record(sig, ConnectionId(10));
    memory.record(sig, ConnectionId(10));
    memory.record(sig, ConnectionId(10));
    memory.record(sig, ConnectionId(10));
    let conflicts = [conflict(
        ConnectionId(1),
        ConnectionId(10),
        sig,
        CopperItemId(100),
    )];

    memory.begin_pass();
    let decisions = price_conflicts(&board, &conflicts, &memory).unwrap();

    assert_eq!(select_ripups(decisions.clone(), 1).len(), 1);
    assert!(decisions[0].memory_penalty > 0);
    assert_eq!(memory.connection_count(sig, ConnectionId(10)), 4);
}

#[test]
fn applying_ripups_removes_only_selected_owners() {
    let board = board();
    let sig = net(&board, "SIG");
    let other = net(&board, "OTHER");
    let decisions = price_conflicts(
        &board,
        &[
            conflict(ConnectionId(1), ConnectionId(10), sig, CopperItemId(100)),
            conflict(ConnectionId(1), ConnectionId(20), other, CopperItemId(200)),
        ],
        &RipupMemory::default(),
    )
    .unwrap();
    let selected = select_ripups(decisions, 1);
    let mut routes = vec![track(100, sig), track(200, other)];
    let mut owners = BTreeMap::from([
        (CopperItemId(100), ConnectionId(10)),
        (CopperItemId(200), ConnectionId(20)),
    ]);

    let removed = apply_ripups(&selected, &mut routes, &mut owners);

    assert_eq!(removed, BTreeSet::from([ConnectionId(10)]));
    assert_eq!(routes, vec![track(200, other)]);
    assert_eq!(
        owners,
        BTreeMap::from([(CopperItemId(200), ConnectionId(20))])
    );
}
