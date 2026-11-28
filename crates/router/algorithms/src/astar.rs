use crate::visibility::{NodeId, SearchGraph};
use humming_router_types::Nm;
use std::cmp::Ordering;
use std::collections::{BTreeMap, BinaryHeap};

#[derive(Debug, Clone, Copy)]
pub struct CostModel {
    pub length_weight: f64,
    pub bend_penalty: f64,
    pub via_penalty: f64,
}

impl Default for CostModel {
    fn default() -> Self {
        Self {
            length_weight: 1.0,
            bend_penalty: 0.5,
            via_penalty: 1.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
struct State {
    node: NodeId,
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
    if !graph.nodes.iter().any(|node| node.id == goal) {
        return None;
    }
    let mut adjacency: BTreeMap<NodeId, Vec<(NodeId, Nm)>> = BTreeMap::new();
    for edge in &graph.edges {
        adjacency
            .entry(edge.from)
            .or_default()
            .push((edge.to, edge.length));
    }
    for neighbors in adjacency.values_mut() {
        neighbors.sort_by_key(|(node, _)| *node);
    }
    let position = |id: NodeId| {
        graph
            .nodes
            .iter()
            .find(|node| node.id == id)
            .map(|node| node.position)
    };
    let start_state = State {
        node: start,
        direction: 0,
    };
    let mut open = BinaryHeap::new();
    open.push(QueueItem {
        f: 0.0,
        state: start_state,
    });
    let mut g_score: BTreeMap<State, f64> = BTreeMap::from([(start_state, 0.0)]);
    let mut came_from: BTreeMap<State, State> = BTreeMap::new();

    while let Some(item) = open.pop() {
        let state = item.state;
        if state.node == goal {
            let mut path = vec![state.node];
            let mut current = state;
            while let Some(previous) = came_from.get(&current).copied() {
                path.push(previous.node);
                current = previous;
            }
            path.reverse();
            return Some(path);
        }
        let current_g = *g_score.get(&state).unwrap_or(&f64::INFINITY);
        for (next, length) in adjacency.get(&state.node).into_iter().flatten() {
            let next_direction = direction(position(state.node).unwrap(), position(*next).unwrap());
            let bend = state.direction != 0 && state.direction != next_direction;
            let tentative = current_g
                + costs.length_weight * length.as_i64() as f64
                + if bend { costs.bend_penalty } else { 0.0 };
            let next_state = State {
                node: *next,
                direction: next_direction,
            };
            if tentative < *g_score.get(&next_state).unwrap_or(&f64::INFINITY) {
                g_score.insert(next_state, tentative);
                came_from.insert(next_state, state);
                let h = heuristic(position(*next).unwrap(), position(goal).unwrap());
                open.push(QueueItem {
                    f: tentative + costs.length_weight * h,
                    state: next_state,
                });
            }
        }
    }
    None
}
