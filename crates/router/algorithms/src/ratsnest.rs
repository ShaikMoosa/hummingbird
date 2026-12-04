use delaunator::{triangulate, Point as DelaunayPoint};
use humming_router_geometry::{shapes_intersect, SpatialIndex};
use humming_router_types::{
    ConnectionId, CopperItem, Net, NetId, Nm, Pad, PadId, RouteItem, RouterError, RoutingBoard,
};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Connection {
    pub id: ConnectionId,
    pub net: humming_router_types::NetId,
    pub a: PadId,
    pub b: PadId,
    pub length: Nm,
}

#[derive(Clone)]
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

/// Union the pads that copper already on the board joins: connected plane zones, fixed copper and existing
/// routes of `net`. Pads joined this way need no ratsnest connection between them.
fn join_copper_connected_pads(
    board: &RoutingBoard,
    net: NetId,
    pads: &[Pad],
    union: &mut UnionFind,
) -> Result<(), RouterError> {
    let mut copper = Vec::new();
    let existing = board
        .fixed_copper
        .iter()
        .map(|item| match item {
            CopperItem::Track(track) => RouteItem::Track(track.clone()),
            CopperItem::Via(via) => RouteItem::Via(via.clone()),
        })
        .chain(board.existing_routes.iter().cloned());
    for route in existing {
        let on_net = match &route {
            RouteItem::Track(track) => track.net == net,
            RouteItem::Via(via) => via.net == net,
        };
        if !on_net {
            continue;
        }
        let shape = crate::route_insert::route_shape(&route, board);
        let layers = crate::route_insert::route_layers(&route, board);
        if let (Some(shape), Some(layers)) = (shape, layers) {
            for layer in layers {
                copper.push((layer, shape.clone()));
            }
        }
    }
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
    // Only items whose bounds overlap can touch, so an R-tree replaces the all-pairs comparison: a board
    // imported with thousands of pre-routed segments on one net would otherwise cost O(n^2) here.
    let mut index = SpatialIndex::new();
    for (id, (_, shape)) in copper.iter().enumerate() {
        index.insert(id as u64, shape.bounds());
    }
    let mut nearby = Vec::new();
    for a in 0..copper.len() {
        index.query_rect_into(copper[a].1.bounds(), &mut nearby);
        for &b in &nearby {
            let b = b as usize;
            if b > a && copper[a].0 == copper[b].0 && shapes_intersect(&copper[a].1, &copper[b].1) {
                let a = root(&mut parent, a);
                let b = root(&mut parent, b);
                parent[b] = a;
            }
        }
    }
    // Each pad joins the first pad already found on every copper component it touches.
    let mut first_pad = BTreeMap::<usize, usize>::new();
    for (pad_index, pad) in pads.iter().enumerate() {
        let shape = crate::route_insert::pad_shape(pad);
        index.query_rect_into(shape.bounds(), &mut nearby);
        let mut touched = BTreeSet::new();
        for &id in &nearby {
            let (layer, copper_shape) = &copper[id as usize];
            if pad.layers.contains(layer) && shapes_intersect(&shape, copper_shape) {
                touched.insert(root(&mut parent, id as usize));
            }
        }
        for component in touched {
            match first_pad.get(&component) {
                Some(first) => {
                    union.union(*first, pad_index);
                }
                None => {
                    first_pad.insert(component, pad_index);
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

    let mut union = UnionFind::new(net_pads.len());
    join_copper_connected_pads(board, net.id, &net_pads, &mut union)?;
    let component_count = (0..net_pads.len())
        .map(|index| union.root(index))
        .collect::<BTreeSet<_>>()
        .len();
    if component_count <= 1 {
        return Ok(Vec::new());
    }
    // Delaunay edges contain the Euclidean MST, so for nets of more than three pads the MST is built from
    // them alone instead of from every pair. The ratsnest weighs edges by Manhattan length, which the
    // triangulation does not guarantee to contain, and collinear pads (a pin-header row) triangulate to
    // nothing; if the Delaunay edges cannot connect every pad, every pair is used instead.
    let delaunay = candidate_edges(&net_pads).into_iter().collect::<Vec<_>>();
    let pairs = if spanning_edges(&net_pads, &delaunay, union.clone(), component_count).is_some() {
        delaunay
    } else {
        (0..net_pads.len())
            .flat_map(|a| (a + 1..net_pads.len()).map(move |b| (a, b)))
            .collect()
    };
    let edges = spanning_edges(&net_pads, &pairs, union, component_count).ok_or_else(|| {
        RouterError::Geometry(format!("failed to connect every pad on net {}", net.name))
    })?;
    let mut connections = Vec::with_capacity(edges.len());
    for (a, b) in edges {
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
    }
    Ok(connections)
}

/// Kruskal over `candidates` by Manhattan length (ties by pad id), starting from the components `union`
/// already holds. Returns the edges that join all `component_count` components, or `None` if they can't.
fn spanning_edges(
    pads: &[Pad],
    candidates: &[(usize, usize)],
    mut union: UnionFind,
    component_count: usize,
) -> Option<Vec<(usize, usize)>> {
    let mut sorted = candidates.to_vec();
    sorted.sort_by(|(a, b), (c, d)| {
        let left = manhattan(&pads[*a], &pads[*b]).unwrap_or(i128::MAX);
        let right = manhattan(&pads[*c], &pads[*d]).unwrap_or(i128::MAX);
        left.cmp(&right)
            .then_with(|| pads[*a].id.cmp(&pads[*c].id))
            .then_with(|| pads[*b].id.cmp(&pads[*d].id))
    });
    sorted.dedup();
    let mut edges = Vec::new();
    for (a, b) in sorted {
        if edges.len() == component_count - 1 {
            break;
        }
        if union.union(a, b) {
            edges.push((a, b));
        }
    }
    (edges.len() == component_count - 1).then_some(edges)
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
