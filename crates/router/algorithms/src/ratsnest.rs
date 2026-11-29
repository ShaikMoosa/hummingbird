use delaunator::{triangulate, Point as DelaunayPoint};
use humming_router_geometry::shapes_intersect;
use humming_router_types::{ConnectionId, Net, NetId, Nm, Pad, PadId, RouterError, RoutingBoard};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Connection {
    pub id: ConnectionId,
    pub net: humming_router_types::NetId,
    pub a: PadId,
    pub b: PadId,
    pub length: Nm,
}

struct UnionFind {
    parent: Vec<usize>,
    size: Vec<usize>,
}

impl UnionFind {
    fn new(count: usize) -> Self {
        Self {
            parent: (0..count).collect(),
            size: vec![1; count],
        }
    }

    fn root(&mut self, value: usize) -> usize {
        if self.parent[value] != value {
            let root = self.root(self.parent[value]);
            self.parent[value] = root;
        }
        self.parent[value]
    }

    fn union(&mut self, a: usize, b: usize) -> bool {
        let mut a = self.root(a);
        let mut b = self.root(b);
        if a == b {
            return false;
        }
        if self.size[a] < self.size[b] {
            std::mem::swap(&mut a, &mut b);
        }
        self.parent[b] = a;
        self.size[a] += self.size[b];
        true
    }
}

fn manhattan(a: &Pad, b: &Pad) -> Result<i128, RouterError> {
    let dx = a.position.x.as_i64() as i128 - b.position.x.as_i64() as i128;
    let dy = a.position.y.as_i64() as i128 - b.position.y.as_i64() as i128;
    Ok(dx.abs() + dy.abs())
}

fn candidate_edges(pads: &[Pad]) -> BTreeSet<(usize, usize)> {
    let mut edges = BTreeSet::new();
    if pads.len() <= 3 {
        for a in 0..pads.len() {
            for b in a + 1..pads.len() {
                edges.insert((a, b));
            }
        }
        return edges;
    }
    let points = pads
        .iter()
        .map(|pad| DelaunayPoint {
            x: pad.position.x.as_i64() as f64,
            y: pad.position.y.as_i64() as f64,
        })
        .collect::<Vec<_>>();
    let triangulation = triangulate(&points);
    for triangle in triangulation.triangles.as_chunks::<3>().0 {
        for (a, b) in [
            (triangle[0], triangle[1]),
            (triangle[1], triangle[2]),
            (triangle[2], triangle[0]),
        ] {
            edges.insert((a.min(b), a.max(b)));
        }
    }
    edges
}

fn join_zone_connected_pads(
    board: &RoutingBoard,
    net: NetId,
    pads: &[Pad],
    union: &mut UnionFind,
) -> Result<(), RouterError> {
    let mut copper = Vec::new();
    for zone in board.zones.iter().filter(|zone| zone.net == Some(net)) {
        if !board
            .plane_rules
            .iter()
            .any(|rule| rule.zone == zone.id && rule.connect)
        {
            continue;
        }
        for layer in &zone.layers {
            for shape in crate::zones::zone_shapes(zone)? {
                copper.push((*layer, shape));
            }
        }
    }
    let mut parent = (0..copper.len()).collect::<Vec<_>>();
    fn root(parent: &mut [usize], value: usize) -> usize {
        if parent[value] != value {
            let root = root(parent, parent[value]);
            parent[value] = root;
        }
        parent[value]
    }
    for a in 0..copper.len() {
        for b in a + 1..copper.len() {
            if copper[a].0 == copper[b].0 && shapes_intersect(&copper[a].1, &copper[b].1) {
                let a = root(&mut parent, a);
                let b = root(&mut parent, b);
                parent[b] = a;
            }
        }
    }
    let mut components = BTreeMap::<usize, Vec<usize>>::new();
    for index in 0..copper.len() {
        components
            .entry(root(&mut parent, index))
            .or_default()
            .push(index);
    }
    for component in components.into_values() {
        let mut connected_pad = None;
        for (index, pad) in pads.iter().enumerate() {
            if component.iter().any(|copper_index| {
                pad.layers.contains(&copper[*copper_index].0)
                    && shapes_intersect(
                        &crate::route_insert::pad_shape(pad),
                        &copper[*copper_index].1,
                    )
            }) {
                if let Some(first) = connected_pad {
                    union.union(first, index);
                } else {
                    connected_pad = Some(index);
                }
            }
        }
    }
    Ok(())
}

fn build_net_connections(
    board: &RoutingBoard,
    net: &Net,
    pads: &[Pad],
    next_id: &mut u64,
) -> Result<Vec<Connection>, RouterError> {
    if net.pads.len() < 2 {
        return Ok(Vec::new());
    }
    let mut net_pads = net
        .pads
        .iter()
        .map(|id| {
            pads.iter()
                .find(|pad| pad.id == *id)
                .cloned()
                .ok_or_else(|| {
                    RouterError::InvalidBoard(format!(
                        "net {} references missing pad {}",
                        net.name, id.0
                    ))
                })
        })
        .collect::<Result<Vec<_>, _>>()?;
    net_pads.sort_by_key(|pad| pad.id);

    let mut candidates = candidate_edges(&net_pads).into_iter().collect::<Vec<_>>();
    for a in 0..net_pads.len() {
        for b in a + 1..net_pads.len() {
            candidates.push((a, b));
        }
    }
    candidates.sort_by(|(a, b), (c, d)| {
        let left = manhattan(&net_pads[*a], &net_pads[*b]).unwrap_or(i128::MAX);
        let right = manhattan(&net_pads[*c], &net_pads[*d]).unwrap_or(i128::MAX);
        left.cmp(&right)
            .then_with(|| net_pads[*a].id.cmp(&net_pads[*c].id))
            .then_with(|| net_pads[*b].id.cmp(&net_pads[*d].id))
    });
    candidates.dedup();

    let mut union = UnionFind::new(net_pads.len());
    join_zone_connected_pads(board, net.id, &net_pads, &mut union)?;
    let component_count = (0..net_pads.len())
        .map(|index| union.root(index))
        .collect::<BTreeSet<_>>()
        .len();
    if component_count <= 1 {
        return Ok(Vec::new());
    }
    let mut connections = Vec::new();
    for (a, b) in candidates {
        if !union.union(a, b) {
            continue;
        }
        let length = i64::try_from(manhattan(&net_pads[a], &net_pads[b])?)
            .map_err(|_| RouterError::Geometry("ratsnest length overflow".into()))?;
        connections.push(Connection {
            id: ConnectionId(*next_id),
            net: net.id,
            a: net_pads[a].id,
            b: net_pads[b].id,
            length: Nm::from_nm(length),
        });
        *next_id += 1;
        if connections.len() == component_count - 1 {
            break;
        }
    }
    if connections.len() != component_count - 1 {
        return Err(RouterError::Geometry(format!(
            "failed to connect every pad on net {}",
            net.name
        )));
    }
    Ok(connections)
}

pub fn build_ratsnest(board: &RoutingBoard) -> Result<Vec<Connection>, RouterError> {
    let mut nets = board.nets.iter().collect::<Vec<_>>();
    nets.sort_by_key(|net| net.id);
    let mut connections = Vec::new();
    let mut next_id = 1;
    for net in nets {
        connections.extend(build_net_connections(
            board,
            net,
            &board.pads,
            &mut next_id,
        )?);
    }
    Ok(connections)
}
