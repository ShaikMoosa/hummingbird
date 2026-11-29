use humming_router_geometry::{shapes_intersect, Circle, Point, Rect, Segment, Shape};
use humming_router_types::{
    CopperItem, CopperItemId, LayerId, NetId, Nm, Pad, PadId, PadShape, Position, RouteItem,
    RouterError, RoutingBoard, Severity, Track, Via,
};
use std::collections::{BTreeMap, BTreeSet};

pub use humming_router_types::OptimizerConfig;

const MAX_CANDIDATES_PER_PASS: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct OptimizerScore {
    pub length: i128,
    pub vias: u64,
    pub bends: u64,
    pub conflict_pressure: i128,
}

struct UnionFind {
    parent: Vec<usize>,
}

impl UnionFind {
    fn new(count: usize) -> Self {
        Self {
            parent: (0..count).collect(),
        }
    }

    fn root(&mut self, value: usize) -> usize {
        if self.parent[value] != value {
            let root = self.root(self.parent[value]);
            self.parent[value] = root;
        }
        self.parent[value]
    }

    fn union(&mut self, a: usize, b: usize) {
        let a = self.root(a);
        let b = self.root(b);
        if a != b {
            self.parent[b] = a;
        }
    }
}

struct Connectable {
    net: NetId,
    layers: Vec<LayerId>,
    shape: Shape,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum ConnectivityNode {
    Pad(PadId),
    Copper(CopperItemId),
}

fn point(position: Position) -> Point {
    Point::new(position.x, position.y)
}

fn point_on_track(point: Point, track: &Track) -> bool {
    let start = track.start;
    let end = track.end;
    if start.x == end.x && start.y == end.y {
        return point.x == start.x && point.y == start.y;
    }
    let abx = end.x.as_i64() as i128 - start.x.as_i64() as i128;
    let aby = end.y.as_i64() as i128 - start.y.as_i64() as i128;
    let apx = point.x.as_i64() as i128 - start.x.as_i64() as i128;
    let apy = point.y.as_i64() as i128 - start.y.as_i64() as i128;
    abx * apy == aby * apx
        && abx * apx + aby * apy >= 0
        && abx * apx + aby * apy <= abx * abx + aby * aby
}

fn pad_shape(pad: &Pad) -> Shape {
    match pad.shape {
        PadShape::Circle => Shape::Circle(Circle::new(
            point(pad.position),
            Nm::from_nm(pad.size.width.as_i64() / 2),
        )),
        _ => {
            let rotated = (pad.rotation_millideg / 1000).rem_euclid(180) == 90;
            let width = if rotated {
                pad.size.height
            } else {
                pad.size.width
            };
            let height = if rotated {
                pad.size.width
            } else {
                pad.size.height
            };
            Shape::Rect(Rect::new(
                Point::new(
                    Nm::from_nm(pad.position.x.as_i64() - width.as_i64() / 2),
                    Nm::from_nm(pad.position.y.as_i64() - height.as_i64() / 2),
                ),
                Point::new(
                    Nm::from_nm(pad.position.x.as_i64() + width.as_i64() / 2),
                    Nm::from_nm(pad.position.y.as_i64() + height.as_i64() / 2),
                ),
            ))
        }
    }
}

fn track_shape(track: &Track) -> Shape {
    Shape::Rect(
        Segment::new(point(track.start), point(track.end))
            .bounds()
            .expanded(Nm::from_nm(track.width.as_i64() / 2)),
    )
}

fn route_net(route: &RouteItem) -> NetId {
    match route {
        RouteItem::Track(track) => track.net,
        RouteItem::Via(via) => via.net,
    }
}

fn route_id(route: &RouteItem) -> CopperItemId {
    match route {
        RouteItem::Track(track) => track.id,
        RouteItem::Via(via) => via.id,
    }
}

fn via_shape(board: &RoutingBoard, via: &Via) -> Result<Shape, RouterError> {
    let stack = board
        .vias
        .iter()
        .find(|stack| stack.id == via.stack)
        .ok_or_else(|| RouterError::InvalidBoard(format!("unknown via stack {}", via.stack.0)))?;
    Ok(Shape::Circle(Circle::new(
        point(via.position),
        Nm::from_nm(stack.diameter.as_i64() / 2),
    )))
}

fn route_layers(board: &RoutingBoard, route: &RouteItem) -> Result<Vec<LayerId>, RouterError> {
    match route {
        RouteItem::Track(track) => Ok(vec![track.layer]),
        RouteItem::Via(via) => board
            .vias
            .iter()
            .find(|stack| stack.id == via.stack)
            .map(|stack| stack.span.clone())
            .ok_or_else(|| RouterError::InvalidBoard(format!("unknown via stack {}", via.stack.0))),
    }
}

fn route_shape(board: &RoutingBoard, route: &RouteItem) -> Result<Shape, RouterError> {
    match route {
        RouteItem::Track(track) => Ok(track_shape(track)),
        RouteItem::Via(via) => via_shape(board, via),
    }
}

fn layers_overlap(a: &[LayerId], b: &[LayerId]) -> bool {
    a.iter().any(|layer| b.contains(layer))
}

fn connectivity_signature(
    board: &RoutingBoard,
    routes: &[RouteItem],
) -> Result<BTreeMap<NetId, Vec<(ConnectivityNode, usize)>>, RouterError> {
    let mut items = Vec::new();
    let mut immutable_nodes = Vec::new();
    let mut pad_nodes = Vec::new();
    for copper in &board.fixed_copper {
        let (net, id, layers, shape) = match copper {
            CopperItem::Track(track) => {
                (track.net, track.id, vec![track.layer], track_shape(track))
            }
            CopperItem::Via(via) => (
                via.net,
                via.id,
                route_layers(board, &RouteItem::Via(via.clone()))?,
                via_shape(board, via)?,
            ),
        };
        immutable_nodes.push((net, ConnectivityNode::Copper(id), items.len()));
        items.push(Connectable { net, layers, shape });
    }
    for route in &board.existing_routes {
        immutable_nodes.push((
            route_net(route),
            ConnectivityNode::Copper(route_id(route)),
            items.len(),
        ));
        items.push(Connectable {
            net: route_net(route),
            layers: route_layers(board, route)?,
            shape: route_shape(board, route)?,
        });
    }
    for route in routes {
        items.push(Connectable {
            net: route_net(route),
            layers: route_layers(board, route)?,
            shape: route_shape(board, route)?,
        });
    }
    for pad in &board.pads {
        if let Some(net) = pad.net {
            pad_nodes.push((net, ConnectivityNode::Pad(pad.id), items.len()));
            items.push(Connectable {
                net,
                layers: pad.layers.clone(),
                shape: pad_shape(pad),
            });
        }
    }

    let mut union = UnionFind::new(items.len());
    let mut order = (0..items.len()).collect::<Vec<_>>();
    order.sort_by(|a, b| {
        items[*a]
            .shape
            .bounds()
            .min
            .x
            .cmp(&items[*b].shape.bounds().min.x)
            .then_with(|| {
                items[*a]
                    .shape
                    .bounds()
                    .min
                    .y
                    .cmp(&items[*b].shape.bounds().min.y)
            })
            .then_with(|| a.cmp(b))
    });
    for (position, &a) in order.iter().enumerate() {
        let a_bounds = items[a].shape.bounds();
        for &b in order.iter().skip(position + 1) {
            let b_bounds = items[b].shape.bounds();
            if b_bounds.min.x > a_bounds.max.x {
                break;
            }
            if b_bounds.min.y > a_bounds.max.y || a_bounds.min.y > b_bounds.max.y {
                continue;
            }
            if items[a].net == items[b].net
                && layers_overlap(&items[a].layers, &items[b].layers)
                && shapes_intersect(&items[a].shape, &items[b].shape)
            {
                union.union(a, b);
            }
        }
    }

    let mut signatures = BTreeMap::new();
    for net in &board.nets {
        let mut nodes = pad_nodes
            .iter()
            .filter(|(item_net, _, _)| *item_net == net.id)
            .map(|(_, node, index)| (*node, *index))
            .chain(
                immutable_nodes
                    .iter()
                    .filter(|(item_net, _, _)| *item_net == net.id)
                    .map(|(_, node, index)| (*node, *index)),
            )
            .collect::<Vec<_>>();
        nodes.sort_by_key(|(node, _)| *node);
        let mut components = BTreeMap::new();
        let mut signature = Vec::new();
        for (node, item) in nodes {
            let root = union.root(item);
            let component = if let Some(component) = components.get(&root) {
                *component
            } else {
                let component = components.len();
                components.insert(root, component);
                component
            };
            signature.push((node, component));
        }
        signatures.insert(net.id, signature);
    }
    Ok(signatures)
}

fn validate_input(board: &RoutingBoard, routes: &[RouteItem]) -> Result<(), RouterError> {
    let mut ids = BTreeSet::new();
    for route in routes {
        if !board.nets.iter().any(|net| net.id == route_net(route)) {
            return Err(RouterError::InvalidBoard(format!(
                "route references unknown net {}",
                route_net(route).0
            )));
        }
        if !ids.insert(route_id(route)) {
            return Err(RouterError::Validation(format!(
                "duplicate route item {}",
                route_id(route).0
            )));
        }
        route_layers(board, route)?;
        route_shape(board, route)?;
    }
    let active_nets = routes.iter().map(route_net).collect::<BTreeSet<_>>();
    for pad in &board.pads {
        if pad.net.is_some_and(|net| active_nets.contains(&net))
            && (!matches!(pad.shape, PadShape::Circle | PadShape::Rect)
                || pad.rotation_millideg % 90_000 != 0)
        {
            return Err(RouterError::UnsupportedDialect {
                construct: "optimizer pad geometry".into(),
                location: format!("pad {}", pad.id.0),
            });
        }
    }
    let violations = crate::route_insert::validate_routes(board, routes);
    if violations
        .iter()
        .any(|violation| violation.severity == Severity::Error)
    {
        return Err(RouterError::Validation(
            "optimizer input has DRC violations".into(),
        ));
    }
    let signature = connectivity_signature(board, routes)?;
    for net in active_nets {
        let connected = signature
            .get(&net)
            .map(|nodes| {
                let mut pads = nodes
                    .iter()
                    .filter(|(node, _)| matches!(node, ConnectivityNode::Pad(_)));
                let first = pads.next().map(|(_, component)| *component);
                first.is_some_and(|first| pads.all(|(_, component)| *component == first))
            })
            .unwrap_or(false);
        if !connected {
            return Err(RouterError::Validation(format!(
                "optimizer input disconnects net {}",
                net.0
            )));
        }
    }
    Ok(())
}

pub fn count_bends(routes: &[RouteItem]) -> u64 {
    let mut groups = BTreeMap::<(NetId, LayerId), Vec<&Track>>::new();
    for route in routes {
        if let RouteItem::Track(track) = route {
            groups
                .entry((track.net, track.layer))
                .or_default()
                .push(track);
        }
    }
    let mut bends = 0_u64;
    for ((net, layer), tracks) in groups {
        let mut contacts = BTreeSet::new();
        for track in &tracks {
            contacts.insert(point(track.start));
            contacts.insert(point(track.end));
        }
        for contact in contacts {
            let mut incident = 0_usize;
            let mut horizontal = false;
            let mut vertical = false;
            for track in &tracks {
                if track.net == net && track.layer == layer && point_on_track(contact, track) {
                    incident += 1;
                    vertical |= track.start.x == track.end.x;
                    horizontal |= track.start.y == track.end.y;
                }
            }
            if incident >= 2 && horizontal && vertical {
                bends += 1;
            }
        }
    }
    bends
}

pub fn score_routes(
    board: &RoutingBoard,
    routes: &[RouteItem],
) -> Result<OptimizerScore, RouterError> {
    let mut length = 0_i128;
    let mut vias = 0_u64;
    for route in routes {
        match route {
            RouteItem::Track(track) => {
                let dx = track.start.x.as_i64() as i128 - track.end.x.as_i64() as i128;
                let dy = track.start.y.as_i64() as i128 - track.end.y.as_i64() as i128;
                length = length
                    .checked_add(dx.abs() + dy.abs())
                    .ok_or_else(|| RouterError::Geometry("route length overflow".into()))?;
            }
            RouteItem::Via(_) => vias = vias.saturating_add(1),
        }
    }
    let conflict_pressure = crate::route_insert::validate_routes(board, routes)
        .iter()
        .map(|violation| match violation.severity {
            Severity::Error => 10,
            Severity::Warning => 1,
            Severity::Info => 0,
        })
        .sum();
    Ok(OptimizerScore {
        length,
        vias,
        bends: count_bends(routes),
        conflict_pressure,
    })
}

fn simplify_path(path: &[Point]) -> Vec<Point> {
    let mut result = Vec::new();
    for point in path.iter().copied() {
        if result.last() == Some(&point) {
            continue;
        }
        if result.len() >= 2 {
            let a = result[result.len() - 2];
            let b = result[result.len() - 1];
            let abx = b.x.as_i64() as i128 - a.x.as_i64() as i128;
            let aby = b.y.as_i64() as i128 - a.y.as_i64() as i128;
            let bcx = point.x.as_i64() as i128 - b.x.as_i64() as i128;
            let bcy = point.y.as_i64() as i128 - b.y.as_i64() as i128;
            if abx * bcy == aby * bcx && abx * bcx + aby * bcy > 0 {
                *result.last_mut().unwrap() = point;
                continue;
            }
        }
        result.push(point);
    }
    result
}

fn replacement_routes(
    routes: &[RouteItem],
    chain: &[usize],
    path: &[Point],
) -> Option<Vec<RouteItem>> {
    if path.len() < 2 || path.windows(2).count() > chain.len() {
        return None;
    }
    let RouteItem::Track(first) = &routes[chain[0]] else {
        return None;
    };
    let net = first.net;
    let layer = first.layer;
    let width = first.width;
    let mut replacement = Vec::new();
    for (segment, item) in path.windows(2).zip(chain.iter().copied()) {
        let start = segment[0];
        let end = segment[1];
        if start == end || (start.x != end.x && start.y != end.y) {
            return None;
        }
        let RouteItem::Track(original) = &routes[item] else {
            return None;
        };
        if original.net != net || original.layer != layer || original.width != width {
            return None;
        }
        replacement.push(RouteItem::Track(Track {
            id: original.id,
            net,
            layer,
            start: Position {
                x: start.x,
                y: start.y,
            },
            end: Position { x: end.x, y: end.y },
            width,
            fixed: false,
        }));
    }
    let skipped = chain.iter().copied().collect::<BTreeSet<_>>();
    let first_index = *chain.iter().min().unwrap();
    let mut candidate = Vec::new();
    for (index, route) in routes.iter().enumerate() {
        if index == first_index {
            candidate.extend(replacement.iter().cloned());
        }
        if !skipped.contains(&index) {
            candidate.push(route.clone());
        }
    }
    Some(candidate)
}

fn visit_candidates<A, V>(
    routes: &[RouteItem],
    mut before: A,
    mut visit: V,
) -> Result<(), RouterError>
where
    A: FnMut() -> Result<bool, RouterError>,
    V: FnMut(Vec<RouteItem>) -> Result<bool, RouterError>,
{
    let mut groups = BTreeMap::<(NetId, LayerId), Vec<usize>>::new();
    for (index, route) in routes.iter().enumerate() {
        if let RouteItem::Track(track) = route {
            if !track.fixed {
                groups
                    .entry((track.net, track.layer))
                    .or_default()
                    .push(index);
            }
        }
    }
    for indices in groups.values() {
        let mut adjacency = BTreeMap::<Point, Vec<usize>>::new();
        for &index in indices {
            let RouteItem::Track(track) = &routes[index] else {
                continue;
            };
            adjacency.entry(point(track.start)).or_default().push(index);
            adjacency.entry(point(track.end)).or_default().push(index);
        }
        let mut visited = BTreeSet::new();
        let mut starts = indices
            .iter()
            .copied()
            .filter(|index| {
                let RouteItem::Track(track) = &routes[*index] else {
                    return false;
                };
                adjacency[&point(track.start)].len() == 1 || adjacency[&point(track.end)].len() == 1
            })
            .collect::<Vec<_>>();
        starts.sort_unstable();
        for start in starts {
            if visited.contains(&start) {
                continue;
            }
            let RouteItem::Track(first) = &routes[start] else {
                continue;
            };
            let mut current = if adjacency[&point(first.start)].len() == 1 {
                point(first.start)
            } else {
                point(first.end)
            };
            let mut chain = Vec::new();
            let mut path = vec![current];
            loop {
                let next = adjacency
                    .get(&current)
                    .and_then(|items| items.iter().copied().find(|item| !visited.contains(item)));
                let Some(next) = next else {
                    break;
                };
                visited.insert(next);
                chain.push(next);
                let RouteItem::Track(track) = &routes[next] else {
                    break;
                };
                current = if point(track.start) == current {
                    point(track.end)
                } else {
                    point(track.start)
                };
                path.push(current);
                if adjacency.get(&current).map(Vec::len).unwrap_or(0) != 2 {
                    break;
                }
            }
            if chain.len() < 2 {
                continue;
            }
            let simplified = simplify_path(&path);
            let mut paths = vec![simplified];
            let start_point = path[0];
            let end_point = *path.last().unwrap();
            if start_point.x == end_point.x || start_point.y == end_point.y {
                paths.push(vec![start_point, end_point]);
            } else {
                paths.push(vec![
                    start_point,
                    Point::new(end_point.x, start_point.y),
                    end_point,
                ]);
                paths.push(vec![
                    start_point,
                    Point::new(start_point.x, end_point.y),
                    end_point,
                ]);
            }
            for path in paths {
                if !before()? {
                    return Ok(());
                }
                if let Some(candidate) = replacement_routes(routes, &chain, &path) {
                    if !visit(candidate)? {
                        return Ok(());
                    }
                }
            }
        }
    }
    for (index, route) in routes.iter().enumerate() {
        if matches!(route, RouteItem::Via(via) if !via.fixed) {
            if !before()? {
                return Ok(());
            }
            let candidate = routes
                .iter()
                .enumerate()
                .filter(|(item, _)| *item != index)
                .map(|(_, route)| route.clone())
                .collect();
            if !visit(candidate)? {
                return Ok(());
            }
        }
    }
    Ok(())
}

pub fn optimize_routes(
    board: &RoutingBoard,
    routes: &[RouteItem],
    config: &OptimizerConfig,
) -> Result<Vec<RouteItem>, RouterError> {
    optimize_routes_with_cancel(board, routes, config, || false)
}

pub fn optimize_routes_with_cancel<F>(
    board: &RoutingBoard,
    routes: &[RouteItem],
    config: &OptimizerConfig,
    mut should_cancel: F,
) -> Result<Vec<RouteItem>, RouterError>
where
    F: FnMut() -> bool,
{
    if !config.enabled || config.max_passes == 0 {
        return Ok(routes.to_vec());
    }
    if should_cancel() {
        return Err(RouterError::Cancelled);
    }
    validate_input(board, routes)?;
    let signature = connectivity_signature(board, routes)?;
    let mut current = routes.to_vec();
    for _ in 0..config.max_passes {
        if should_cancel() {
            return Err(RouterError::Cancelled);
        }
        let current_score = score_routes(board, &current)?;
        let mut best = None;
        let mut best_score = current_score;
        let mut evaluated = 0_usize;
        visit_candidates(
            &current,
            || {
                if evaluated >= MAX_CANDIDATES_PER_PASS {
                    return Ok(false);
                }
                evaluated += 1;
                if should_cancel() {
                    Err(RouterError::Cancelled)
                } else {
                    Ok(true)
                }
            },
            |candidate| {
                let Ok(score) = score_routes(board, &candidate) else {
                    return Ok(true);
                };
                if score >= best_score || score.conflict_pressure > current_score.conflict_pressure
                {
                    return Ok(true);
                }
                if connectivity_signature(board, &candidate)? != signature {
                    return Ok(true);
                }
                best_score = score;
                best = Some(candidate);
                Ok(true)
            },
        )?;
        let Some(next) = best else {
            break;
        };
        current = next;
    }
    Ok(current)
}
