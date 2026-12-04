use crate::visibility::{NodeId, SearchGraph};
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, BinaryHeap};

/// Costs for a search on one layer, in nanometre-equivalents so they add to path length directly. The
/// search graph never changes layer, so vias are priced by `layers::LayerCostModel`, not here.
#[derive(Debug, Clone, Copy)]
pub struct CostModel {
    pub length_weight: f64,
    /// Added at each change of direction. The default matches the benchmark quality score, which charges
    /// 0.1 mm per bend, so the search prefers what the score rewards.
    pub bend_penalty: f64,
}

/// What one bend costs in the benchmark quality score (`humming-router bench`), in nm.
pub const BEND_PENALTY_NM: f64 = 100_000.0;

impl Default for CostModel {
    fn default() -> Self {
        Self {
            length_weight: 1.0,
            bend_penalty: BEND_PENALTY_NM,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
struct State {
    node: usize,
    direction: u8,
}

#[derive(Debug, Clone, Copy)]
struct QueueItem {
    f: f64,
    state: State,
}

impl PartialEq for QueueItem {
    fn eq(&self, other: &Self) -> bool {
        self.f.to_bits() == other.f.to_bits() && self.state == other.state
    }
}

impl Eq for QueueItem {}

impl PartialOrd for QueueItem {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for QueueItem {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .f
            .total_cmp(&self.f)
            .then_with(|| other.state.node.cmp(&self.state.node))
            .then_with(|| other.state.direction.cmp(&self.state.direction))
    }
}

fn direction(a: humming_router_geometry::Point, b: humming_router_geometry::Point) -> u8 {
    if b.x > a.x {
        1
    } else if b.x < a.x {
        2
    } else if b.y > a.y {
        3
    } else {
        4
    }
}

fn heuristic(a: humming_router_geometry::Point, b: humming_router_geometry::Point) -> f64 {
    a.manhattan_distance(b) as f64
}

pub fn astar(
    graph: &SearchGraph,
    start: NodeId,
    goal: NodeId,
    costs: &CostModel,
) -> Option<Vec<NodeId>> {
    let contiguous_offset = if graph
        .nodes
        .iter()
        .enumerate()
        .all(|(index, node)| node.id == NodeId(index as u64 + 1))
    {
        Some(1_u64)
    } else if graph
        .nodes
        .iter()
        .enumerate()
        .all(|(index, node)| node.id == NodeId(index as u64))
    {
        Some(0_u64)
    } else {
        None
    };
    let (node_ids, positions, node_map) = if contiguous_offset.is_some() {
        (
            graph.nodes.iter().map(|node| node.id).collect::<Vec<_>>(),
            graph
                .nodes
                .iter()
                .map(|node| node.position)
                .collect::<Vec<_>>(),
            BTreeMap::new(),
        )
    } else {
        let node_ids = graph
            .nodes
            .iter()
            .map(|node| node.id)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect::<Vec<_>>();
        let mut positions_by_id = BTreeMap::new();
        for node in &graph.nodes {
            positions_by_id.insert(node.id, node.position);
        }
        let positions = node_ids
            .iter()
            .map(|id| positions_by_id[id])
            .collect::<Vec<_>>();
        let node_map = node_ids
            .iter()
            .enumerate()
            .map(|(index, id)| (*id, index))
            .collect::<BTreeMap<_, _>>();
        (node_ids, positions, node_map)
    };
    let node_index = |id: NodeId| {
        if let Some(offset) = contiguous_offset {
            id.0.checked_sub(offset)
                .filter(|index| (*index as usize) < node_ids.len())
                .map(|index| index as usize)
        } else {
            node_map.get(&id).copied()
        }
    };
    let start_index = node_index(start)?;
    let goal_index = node_index(goal)?;
    let mut adjacency = vec![Vec::new(); node_ids.len()];
    for edge in &graph.edges {
        let (Some(from), Some(to)) = (node_index(edge.from), node_index(edge.to)) else {
            continue;
        };
        adjacency[from].push((to, edge.length));
    }
    for neighbors in &mut adjacency {
        neighbors.sort_by_key(|(node, _)| *node);
    }
    let state_count = node_ids.len().checked_mul(5)?;
    let state_index = |state: State| state.node * 5 + state.direction as usize;
    let start_state = State {
        node: start_index,
        direction: 0,
    };
    let mut open = BinaryHeap::new();
    open.push(QueueItem {
        f: 0.0,
        state: start_state,
    });
    let mut g_score = vec![f64::INFINITY; state_count];
    let mut came_from: Vec<Option<State>> = vec![None; state_count];
    g_score[state_index(start_state)] = 0.0;

    while let Some(item) = open.pop() {
        let state = item.state;
        if state.node == goal_index {
            let mut path = vec![node_ids[state.node]];
            let mut current = state;
            while let Some(previous) = came_from[state_index(current)] {
                path.push(node_ids[previous.node]);
                current = previous;
            }
            path.reverse();
            return Some(path);
        }
        let current_g = g_score[state_index(state)];
        for (next, length) in &adjacency[state.node] {
            let next_direction = direction(positions[state.node], positions[*next]);
            let bend = state.direction != 0 && state.direction != next_direction;
            let tentative = current_g
                + costs.length_weight * length.as_i64() as f64
                + if bend { costs.bend_penalty } else { 0.0 };
            let next_state = State {
                node: *next,
                direction: next_direction,
            };
            let next_index = state_index(next_state);
            if tentative < g_score[next_index] {
                g_score[next_index] = tentative;
                came_from[next_index] = Some(state);
                let h = heuristic(positions[*next], positions[goal_index]);
                open.push(QueueItem {
                    f: tentative + costs.length_weight * h,
                    state: next_state,
                });
            }
        }
    }
    None
}
