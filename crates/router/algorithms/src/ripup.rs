use humming_router_types::{
    ConnectionId, CopperItemId, NetId, RipupBudget, RouteItem, RouterError, RoutingBoard,
};
use std::collections::{BTreeMap, BTreeSet};

const BLOCKED_CONNECTION_WEIGHT: i128 = 10_000_000;
const CONFLICTING_ITEM_WEIGHT: i128 = 1_000_000;
const CONNECTION_RIPUP_WEIGHT: i128 = 1_000_000;
const NET_RIPUP_WEIGHT: i128 = 100_000;
const MAX_CONNECTION_RIPUPS: u64 = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RipupConflict {
    pub unrouted: ConnectionId,
    pub blocker: ConnectionId,
    pub blocker_net: NetId,
    pub item: CopperItemId,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RipupDecision {
    pub blocker: ConnectionId,
    pub net: NetId,
    pub blocked_connections: usize,
    pub conflicting_items: usize,
    pub memory_penalty: i128,
    pub score: i128,
    pub eligible: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RipupMemory {
    connections: BTreeMap<(NetId, ConnectionId), u64>,
    nets: BTreeMap<NetId, u64>,
    pass_connections: BTreeMap<(NetId, ConnectionId), u64>,
}

impl RipupMemory {
    pub fn record(&mut self, net: NetId, connection: ConnectionId) -> u64 {
        let count = self.connections.entry((net, connection)).or_default();
        *count = count.saturating_add(1);
        let net_count = self.nets.entry(net).or_default();
        *net_count = net_count.saturating_add(1);
        let pass_count = self.pass_connections.entry((net, connection)).or_default();
        *pass_count = pass_count.saturating_add(1);
        *count
    }

    pub fn begin_pass(&mut self) {
        self.pass_connections.clear();
    }

    pub fn connection_count(&self, net: NetId, connection: ConnectionId) -> u64 {
        self.connections
            .get(&(net, connection))
            .copied()
            .unwrap_or(0)
    }

    pub fn net_count(&self, net: NetId) -> u64 {
        self.nets.get(&net).copied().unwrap_or(0)
    }

    pub fn penalty(&self, net: NetId, connection: ConnectionId) -> i128 {
        (self.connection_count(net, connection) as i128)
            .saturating_mul(CONNECTION_RIPUP_WEIGHT)
            .saturating_add((self.net_count(net) as i128).saturating_mul(NET_RIPUP_WEIGHT))
    }
}

#[derive(Default)]
struct ConflictPrice {
    net: Option<NetId>,
    blocked_connections: BTreeSet<ConnectionId>,
    conflicting_items: BTreeSet<CopperItemId>,
}

pub fn price_conflicts(
    board: &RoutingBoard,
    conflicts: &[RipupConflict],
    memory: &RipupMemory,
) -> Result<Vec<RipupDecision>, RouterError> {
    let mut prices = BTreeMap::<ConnectionId, ConflictPrice>::new();
    let valid_nets = board.nets.iter().map(|net| net.id).collect::<BTreeSet<_>>();
    for conflict in conflicts {
        if !valid_nets.contains(&conflict.blocker_net) {
            return Err(RouterError::InvalidBoard(format!(
                "unknown blocker net {}",
                conflict.blocker_net.0
            )));
        }
        let price = prices.entry(conflict.blocker).or_default();
        if let Some(net) = price.net {
            if net != conflict.blocker_net {
                return Err(RouterError::InvalidBoard(format!(
                    "blocker {} has conflicting net identities",
                    conflict.blocker.0
                )));
            }
        } else {
            price.net = Some(conflict.blocker_net);
        }
        price.blocked_connections.insert(conflict.unrouted);
        price.conflicting_items.insert(conflict.item);
    }

    let mut decisions = prices
        .into_iter()
        .map(|(blocker, price)| {
            let net = price.net.ok_or_else(|| {
                RouterError::InvalidBoard(format!("blocker {} has no net", blocker.0))
            })?;
            let memory_penalty = memory.penalty(net, blocker);
            let base_score = (price.blocked_connections.len() as i128)
                .saturating_mul(BLOCKED_CONNECTION_WEIGHT)
                .saturating_add(
                    (price.conflicting_items.len() as i128).saturating_mul(CONFLICTING_ITEM_WEIGHT),
                );
            Ok(RipupDecision {
                blocker,
                net,
                blocked_connections: price.blocked_connections.len(),
                conflicting_items: price.conflicting_items.len(),
                memory_penalty,
                score: base_score.saturating_sub(memory_penalty),
                eligible: memory
                    .pass_connections
                    .get(&(net, blocker))
                    .copied()
                    .unwrap_or(0)
                    < MAX_CONNECTION_RIPUPS,
            })
        })
        .collect::<Result<Vec<_>, RouterError>>()?;
    decisions.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.blocker.cmp(&b.blocker))
            .then_with(|| a.net.cmp(&b.net))
    });
    Ok(decisions)
}

pub fn select_ripups(mut decisions: Vec<RipupDecision>, budget: u32) -> Vec<RipupDecision> {
    decisions.retain(|decision| decision.eligible);
    decisions.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.blocker.cmp(&b.blocker))
            .then_with(|| a.net.cmp(&b.net))
    });
    decisions.truncate(budget as usize);
    decisions
}

pub fn apply_ripups(
    decisions: &[RipupDecision],
    routes: &mut Vec<RouteItem>,
    route_owners: &mut BTreeMap<CopperItemId, ConnectionId>,
) -> BTreeSet<ConnectionId> {
    let selected = decisions
        .iter()
        .map(|decision| decision.blocker)
        .collect::<BTreeSet<_>>();
    let removed = route_owners
        .values()
        .filter(|owner| selected.contains(owner))
        .copied()
        .collect::<BTreeSet<_>>();
    let removed_items = route_owners
        .iter()
        .filter(|(_, owner)| selected.contains(owner))
        .map(|(item, _)| *item)
        .collect::<BTreeSet<_>>();
    routes.retain(|route| {
        let item = match route {
            RouteItem::Track(track) => track.id,
            RouteItem::Via(via) => via.id,
        };
        !removed_items.contains(&item)
    });
    route_owners.retain(|_, owner| !selected.contains(owner));
    removed
}

pub fn ripup_budget(budget: &RipupBudget, pass: u32) -> u32 {
    let increases = pass.saturating_sub(1);
    budget.maximum.min(
        budget
            .initial
            .saturating_add(budget.per_pass.saturating_mul(increases)),
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoardSnapshot {
    pub board: RoutingBoard,
    pub routes: Vec<RouteItem>,
    pub route_owners: BTreeMap<CopperItemId, ConnectionId>,
    pub routed: BTreeSet<ConnectionId>,
    pub next_id: u64,
    pub ripups: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoardHistory {
    snapshots: BTreeMap<usize, BoardSnapshot>,
    next_snapshot: usize,
    limit: usize,
}

impl Default for BoardHistory {
    fn default() -> Self {
        Self {
            snapshots: BTreeMap::new(),
            next_snapshot: 0,
            limit: usize::MAX,
        }
    }
}

impl BoardHistory {
    pub fn bounded(limit: usize) -> Self {
        Self {
            snapshots: BTreeMap::new(),
            next_snapshot: 0,
            limit: limit.max(1),
        }
    }

    pub fn push(&mut self, snapshot: BoardSnapshot) -> usize {
        let id = self.next_snapshot;
        self.next_snapshot = self.next_snapshot.saturating_add(1);
        self.snapshots.insert(id, snapshot);
        if self.snapshots.len() > self.limit {
            self.snapshots.pop_first();
        }
        id
    }

    pub fn len(&self) -> usize {
        self.snapshots.len()
    }

    pub fn is_empty(&self) -> bool {
        self.snapshots.is_empty()
    }

    pub fn restore(&self, snapshot: usize) -> Result<BoardSnapshot, RouterError> {
        restore_history(self, snapshot)
    }
}

pub fn restore_history(
    history: &BoardHistory,
    snapshot: usize,
) -> Result<BoardSnapshot, RouterError> {
    history.snapshots.get(&snapshot).cloned().ok_or_else(|| {
        RouterError::Validation(format!("unknown board history snapshot {snapshot}"))
    })
}
