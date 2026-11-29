use humming_router_geometry::Point;
use humming_router_types::{
    CopperItem, CopperItemId, LayerId, NetClass, NetClassId, NetId, Nm, PadId, Position, RouteItem,
    RouterError, RoutingBoard, RuleClearance, RuleWidth, Track,
};
use std::collections::{BTreeMap, BTreeSet};

use crate::astar::{astar, CostModel};
use crate::route_insert::{insert_route, validate_routes};
use crate::visibility::build_visibility_graph_on_layer;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiffPairRule {
    pub positive: NetId,
    pub negative: NetId,
    pub width: Nm,
    pub clearance: Nm,
    pub gap: Nm,
    pub max_skew: Nm,
    pub tuning: TuningRule,
}

impl Default for DiffPairRule {
    fn default() -> Self {
        Self {
            positive: NetId(1),
            negative: NetId(2),
            width: Nm::from_nm(200_000),
            clearance: Nm::from_nm(200_000),
            gap: Nm::from_nm(200_000),
            max_skew: Nm::from_nm(100),
            tuning: TuningRule::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TuningRule {
    pub max_amplitude: Nm,
    pub max_meanders: usize,
    pub min_segment_length: Nm,
}

impl Default for TuningRule {
    fn default() -> Self {
        Self {
            max_amplitude: Nm::from_nm(5_000_000),
            max_meanders: 4,
            min_segment_length: Nm::from_nm(1_000_000),
        }
    }
}

fn point(position: Position) -> Point {
    Point::new(position.x, position.y)
}

fn route_length_checked(routes: &[RouteItem]) -> Result<i128, RouterError> {
    let mut length = 0_i128;
    for route in routes {
        if let RouteItem::Track(track) = route {
            let dx = track.start.x.as_i64() as i128 - track.end.x.as_i64() as i128;
            let dy = track.start.y.as_i64() as i128 - track.end.y.as_i64() as i128;
            length = length
                .checked_add(dx.abs() + dy.abs())
                .ok_or_else(|| RouterError::Geometry("route length overflow".into()))?;
        }
    }
    if length > i64::MAX as i128 {
        return Err(RouterError::Geometry(
            "route length exceeds nanometre representation".into(),
        ));
    }
    Ok(length)
}

pub fn route_length(routes: &[RouteItem]) -> Nm {
    Nm::from_nm(route_length_checked(routes).unwrap_or(i64::MAX as i128) as i64)
}

pub fn length_delta(routes: &[RouteItem]) -> Nm {
    let mut lengths = BTreeMap::<NetId, i128>::new();
    for route in routes {
        if let RouteItem::Track(track) = route {
            let dx = track.start.x.as_i64() as i128 - track.end.x.as_i64() as i128;
            let dy = track.start.y.as_i64() as i128 - track.end.y.as_i64() as i128;
            let length = lengths.entry(track.net).or_default();
            *length = length.saturating_add(dx.abs() + dy.abs());
        }
    }
    if lengths.len() != 2 {
        return Nm::ZERO;
    }
    let mut values = lengths.into_values();
    let a = values.next().unwrap_or(0);
    let b = values.next().unwrap_or(0);
    Nm::from_nm(a.abs_diff(b).min(i64::MAX as u128) as i64)
}

fn net_pads(board: &RoutingBoard, net: NetId) -> Result<(PadId, PadId), RouterError> {
    let net = board
        .nets
        .iter()
        .find(|candidate| candidate.id == net)
        .ok_or_else(|| RouterError::InvalidBoard(format!("unknown net {}", net.0)))?;
    if net.pads.len() != 2 || net.pads[0] == net.pads[1] {
        return Err(RouterError::InvalidRules(format!(
            "differential net {} must have exactly two distinct pads",
            net.id.0
        )));
    }
    for pad in &net.pads {
        if !board.pads.iter().any(|candidate| candidate.id == *pad) {
            return Err(RouterError::InvalidBoard(format!(
                "unknown differential pad {}",
                pad.0
            )));
        }
    }
    Ok((net.pads[0], net.pads[1]))
}

fn candidate_paths(start: Point, end: Point, spacing: Nm) -> Vec<Vec<Point>> {
    let mut paths = BTreeSet::new();
    if start.x == end.x || start.y == end.y {
        paths.insert(vec![start, end]);
        let offsets = [
            spacing.as_i64(),
            spacing.as_i64().saturating_mul(2),
            spacing.as_i64().saturating_mul(4),
        ];
        for offset in offsets {
            for sign in [1_i64, -1_i64] {
                let offset = offset.saturating_mul(sign);
                if start.y == end.y {
                    let y = start.y.as_i64().saturating_add(offset);
                    paths.insert(vec![
                        start,
                        Point::new(start.x, Nm::from_nm(y)),
                        Point::new(end.x, Nm::from_nm(y)),
                        end,
                    ]);
                } else {
                    let x = start.x.as_i64().saturating_add(offset);
                    paths.insert(vec![
                        start,
                        Point::new(Nm::from_nm(x), start.y),
                        Point::new(Nm::from_nm(x), end.y),
                        end,
                    ]);
                }
            }
        }
    } else {
        paths.insert(vec![start, Point::new(end.x, start.y), end]);
        paths.insert(vec![start, Point::new(start.x, end.y), end]);
    }
    paths
        .into_iter()
        .filter(|path| {
            path.len() >= 2
                && path.windows(2).all(|pair| {
                    pair[0] != pair[1] && (pair[0].x == pair[1].x || pair[0].y == pair[1].y)
                })
        })
        .collect()
}

fn astar_candidate(
    board: &RoutingBoard,
    net: NetId,
    start: PadId,
    goal: PadId,
    layer: LayerId,
    width: Nm,
    clearance: Nm,
) -> Result<Option<Vec<Point>>, RouterError> {
    let graph = match build_visibility_graph_on_layer(
        board,
        start,
        goal,
        layer,
        width,
        clearance,
        Some(net),
    ) {
        Ok(graph) => graph,
        Err(error @ (RouterError::InvalidRules(_) | RouterError::InvalidBoard(_))) => {
            return Err(error);
        }
        Err(_) => return Ok(None),
    };
    let Some(path) = astar(&graph, graph.start, graph.goal, &CostModel::default()) else {
        return Ok(None);
    };
    let points = path
        .iter()
        .map(|id| {
            graph
                .nodes
                .get(id.0 as usize - 1)
                .map(|node| node.position)
                .ok_or_else(|| RouterError::Geometry("A* returned an unknown node".into()))
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Some(points))
}

fn net_clearance(board: &RoutingBoard, net: NetId) -> Nm {
    board
        .nets
        .iter()
        .find(|candidate| candidate.id == net)
        .and_then(|net| net.class)
        .and_then(|class| board.classes.iter().find(|candidate| candidate.id == class))
        .or_else(|| board.classes.first())
        .map(|class| class.clearance.minimum)
        .unwrap_or(Nm::ZERO)
}

fn validation_board(board: &RoutingBoard, rule: &DiffPairRule) -> RoutingBoard {
    let mut validation_board = board.clone();
    if validation_board.classes.is_empty() {
        validation_board.classes.push(NetClass {
            id: NetClassId(1),
            name: "differential".into(),
            nets: board.nets.iter().map(|net| net.id).collect(),
            width: RuleWidth {
                minimum: rule.width,
                preferred: rule.width,
                maximum: None,
            },
            clearance: RuleClearance {
                minimum: rule.clearance,
                preferred: rule.clearance,
            },
            via: None,
            attributes: BTreeMap::new(),
        });
    } else {
        for class in &mut validation_board.classes {
            class.clearance.minimum = Nm::from_nm(
                class
                    .clearance
                    .minimum
                    .as_i64()
                    .max(rule.clearance.as_i64()),
            );
            class.clearance.preferred = Nm::from_nm(
                class
                    .clearance
                    .preferred
                    .as_i64()
                    .max(rule.clearance.as_i64()),
            );
        }
    }
    validation_board
}

fn build_path(
    board: &RoutingBoard,
    net: NetId,
    layer: LayerId,
    path: &[Point],
    width: Nm,
    next_id: &mut u64,
) -> Result<Vec<RouteItem>, RouterError> {
    insert_route(board, path, net, layer, width, next_id)
}

fn track_bounds_doubled(track: &Track) -> Option<(i128, i128, i128, i128)> {
    if track.start.x != track.end.x && track.start.y != track.end.y {
        return None;
    }
    let width = track.width.as_i64() as i128;
    let min_x = track.start.x.as_i64().min(track.end.x.as_i64()) as i128;
    let max_x = track.start.x.as_i64().max(track.end.x.as_i64()) as i128;
    let min_y = track.start.y.as_i64().min(track.end.y.as_i64()) as i128;
    let max_y = track.start.y.as_i64().max(track.end.y.as_i64()) as i128;
    Some((
        min_x.saturating_mul(2).saturating_sub(width),
        min_y.saturating_mul(2).saturating_sub(width),
        max_x.saturating_mul(2).saturating_add(width),
        max_y.saturating_mul(2).saturating_add(width),
    ))
}

fn pair_gap_ok(a: &[RouteItem], b: &[RouteItem], gap: Nm) -> bool {
    for left in a {
        let RouteItem::Track(left) = left else {
            continue;
        };
        let Some(left_bounds) = track_bounds_doubled(left) else {
            return false;
        };
        for right in b {
            let RouteItem::Track(right) = right else {
                continue;
            };
            let Some(right_bounds) = track_bounds_doubled(right) else {
                return false;
            };
            let dx = (left_bounds.0 - right_bounds.2)
                .max(right_bounds.0 - left_bounds.2)
                .max(0);
            let dy = (left_bounds.1 - right_bounds.3)
                .max(right_bounds.1 - left_bounds.3)
                .max(0);
            if dx == 0 && dy == 0 {
                return false;
            }
            let required = (gap.as_i64() as i128).saturating_mul(2);
            let Some(distance_squared) = dx.checked_mul(dx).and_then(|value| {
                dy.checked_mul(dy)
                    .and_then(|dy_squared| value.checked_add(dy_squared))
            }) else {
                return false;
            };
            let Some(required_squared) = required.checked_mul(required) else {
                return false;
            };
            if distance_squared < required_squared {
                return false;
            }
        }
    }
    true
}

fn corridor_cost(a: &[RouteItem], b: &[RouteItem], spacing: Nm) -> i128 {
    let mut cost = 0_i128;
    let mut overlap = 0_i128;
    for left in a {
        let RouteItem::Track(left) = left else {
            continue;
        };
        for right in b {
            let RouteItem::Track(right) = right else {
                continue;
            };
            let left_horizontal = left.start.y == left.end.y;
            let right_horizontal = right.start.y == right.end.y;
            if left_horizontal != right_horizontal {
                continue;
            }
            let (left_start, left_end, right_start, right_end, distance) = if left_horizontal {
                (
                    left.start.x.as_i64(),
                    left.end.x.as_i64(),
                    right.start.x.as_i64(),
                    right.end.x.as_i64(),
                    left.start.y.as_i64().abs_diff(right.start.y.as_i64()) as i128,
                )
            } else {
                (
                    left.start.y.as_i64(),
                    left.end.y.as_i64(),
                    right.start.y.as_i64(),
                    right.end.y.as_i64(),
                    left.start.x.as_i64().abs_diff(right.start.x.as_i64()) as i128,
                )
            };
            let left_min = left_start.min(left_end) as i128;
            let left_max = left_start.max(left_end) as i128;
            let right_min = right_start.min(right_end) as i128;
            let right_max = right_start.max(right_end) as i128;
            let shared = left_max
                .min(right_max)
                .saturating_sub(left_min.max(right_min))
                .max(0);
            if shared == 0 {
                continue;
            }
            overlap = overlap.saturating_add(shared);
            let excess = distance.saturating_sub(spacing.as_i64() as i128).max(0);
            cost = cost.saturating_add(excess.saturating_mul(excess).saturating_mul(shared));
        }
    }
    let total =
        route_length_checked(a).unwrap_or(i128::MAX) + route_length_checked(b).unwrap_or(i128::MAX);
    cost.saturating_add((total - 2 * overlap).max(0).saturating_mul(10))
}

fn max_route_id(board: &RoutingBoard, routes: &[RouteItem]) -> u64 {
    board
        .existing_routes
        .iter()
        .map(|route| match route {
            RouteItem::Track(track) => track.id.0,
            RouteItem::Via(via) => via.id.0,
        })
        .chain(routes.iter().map(|route| match route {
            RouteItem::Track(track) => track.id.0,
            RouteItem::Via(via) => via.id.0,
        }))
        .chain(board.fixed_copper.iter().map(|item| match item {
            CopperItem::Track(track) => track.id.0,
            CopperItem::Via(via) => via.id.0,
        }))
        .max()
        .unwrap_or(0)
}

fn checked_next_id(board: &RoutingBoard, routes: &[RouteItem]) -> Result<u64, RouterError> {
    max_route_id(board, routes)
        .checked_add(1)
        .ok_or_else(|| RouterError::Geometry("route id space exhausted".into()))
}

fn ensure_id_capacity(next_id: u64, count: u64) -> Result<(), RouterError> {
    next_id
        .checked_add(count)
        .ok_or_else(|| RouterError::Geometry("route id space exhausted".into()))?;
    Ok(())
}

fn remap_ids(routes: &mut [RouteItem], start: u64) -> Result<(), RouterError> {
    ensure_id_capacity(start, routes.len() as u64)?;
    let mut next = start;
    for route in routes {
        let id = CopperItemId(next);
        next = next
            .checked_add(1)
            .ok_or_else(|| RouterError::Geometry("route id overflow".into()))?;
        match route {
            RouteItem::Track(track) => track.id = id,
            RouteItem::Via(via) => via.id = id,
        }
    }
    Ok(())
}

fn reject_existing_routes(board: &RoutingBoard, rule: &DiffPairRule) -> Result<(), RouterError> {
    for route in &board.existing_routes {
        let net = match route {
            RouteItem::Track(track) => track.net,
            RouteItem::Via(via) => via.net,
        };
        if net == rule.positive || net == rule.negative {
            return Err(RouterError::Validation(format!(
                "differential net {} is already routed",
                net.0
            )));
        }
    }
    for copper in &board.fixed_copper {
        let net = match copper {
            CopperItem::Track(track) => track.net,
            CopperItem::Via(via) => via.net,
        };
        if net == rule.positive || net == rule.negative {
            return Err(RouterError::Validation(format!(
                "differential net {} is already routed",
                net.0
            )));
        }
    }
    Ok(())
}

pub fn route_pair(
    board: &RoutingBoard,
    rule: &DiffPairRule,
) -> Result<Vec<RouteItem>, RouterError> {
    if rule.width.as_i64() <= 0
        || rule.clearance.as_i64() < 0
        || rule.gap.as_i64() < 0
        || rule.max_skew.as_i64() < 0
    {
        return Err(RouterError::InvalidRules(
            "differential width must be positive and gap, clearance, and skew non-negative".into(),
        ));
    }
    if rule.positive == rule.negative {
        return Err(RouterError::InvalidRules(
            "differential nets must be distinct".into(),
        ));
    }
    reject_existing_routes(board, rule)?;
    let (positive_a, positive_b) = net_pads(board, rule.positive)?;
    let (negative_a, negative_b) = net_pads(board, rule.negative)?;
    let positive_start = board.pads.iter().find(|pad| pad.id == positive_a).unwrap();
    let positive_goal = board.pads.iter().find(|pad| pad.id == positive_b).unwrap();
    let negative_start = board.pads.iter().find(|pad| pad.id == negative_a).unwrap();
    let negative_goal = board.pads.iter().find(|pad| pad.id == negative_b).unwrap();
    let common_layers = positive_start
        .layers
        .iter()
        .copied()
        .filter(|layer| {
            positive_goal.layers.contains(layer)
                && negative_start.layers.contains(layer)
                && negative_goal.layers.contains(layer)
        })
        .collect::<BTreeSet<_>>();
    let layer = common_layers.into_iter().next().ok_or_else(|| {
        RouterError::InvalidBoard("differential pads share no signal layer".into())
    })?;
    let spacing = Nm::from_nm(rule.width.as_i64().saturating_add(rule.gap.as_i64()));
    let mut positive_paths = candidate_paths(
        point(positive_start.position),
        point(positive_goal.position),
        spacing,
    )
    .into_iter()
    .collect::<BTreeSet<_>>();
    let mut negative_paths = candidate_paths(
        point(negative_start.position),
        point(negative_goal.position),
        spacing,
    )
    .into_iter()
    .collect::<BTreeSet<_>>();
    if let Some(path) = astar_candidate(
        board,
        rule.positive,
        positive_a,
        positive_b,
        layer,
        rule.width,
        rule.clearance.max(net_clearance(board, rule.positive)),
    )? {
        positive_paths.insert(path);
    }
    if let Some(path) = astar_candidate(
        board,
        rule.negative,
        negative_a,
        negative_b,
        layer,
        rule.width,
        rule.clearance.max(net_clearance(board, rule.negative)),
    )? {
        negative_paths.insert(path);
    }
    let validation_board = validation_board(board, rule);
    let mut best = None;
    let mut best_score = None;
    for positive_path in &positive_paths {
        for negative_path in &negative_paths {
            let mut next_id = 1;
            let Ok(mut positive) = build_path(
                &validation_board,
                rule.positive,
                layer,
                positive_path,
                rule.width,
                &mut next_id,
            ) else {
                continue;
            };
            let Ok(mut negative) = build_path(
                &validation_board,
                rule.negative,
                layer,
                negative_path,
                rule.width,
                &mut next_id,
            ) else {
                continue;
            };
            let mut combined = positive.clone();
            combined.extend(negative.clone());
            if !validate_routes(&validation_board, &positive).is_empty()
                || !validate_routes(&validation_board, &negative).is_empty()
                || !validate_routes(&validation_board, &combined).is_empty()
                || !pair_gap_ok(&positive, &negative, rule.gap)
            {
                continue;
            }
            let mut positive_length = route_length_checked(&positive)?;
            let mut negative_length = route_length_checked(&negative)?;
            let mut skew = positive_length
                .abs_diff(negative_length)
                .min(i64::MAX as u128) as i128;
            if skew > rule.max_skew.as_i64() as i128 {
                let additional = Nm::from_nm((skew - rule.max_skew.as_i64() as i128) as i64);
                let positive_is_shorter = positive_length < negative_length;
                let (shorter, longer) = if positive_is_shorter {
                    (&positive, &negative)
                } else {
                    (&negative, &positive)
                };
                let mut tuning_board = validation_board.clone();
                tuning_board.existing_routes.extend(longer.clone());
                let Ok(tuned) =
                    tune_length_with_rule(&tuning_board, shorter, additional, &rule.tuning)
                else {
                    continue;
                };
                if positive_is_shorter {
                    positive = tuned;
                } else {
                    negative = tuned;
                }
                combined = positive.clone();
                combined.extend(negative.clone());
                if !validate_routes(&validation_board, &combined).is_empty()
                    || !pair_gap_ok(&positive, &negative, rule.gap)
                {
                    continue;
                }
                positive_length = route_length_checked(&positive)?;
                negative_length = route_length_checked(&negative)?;
                skew = positive_length
                    .abs_diff(negative_length)
                    .min(i64::MAX as u128) as i128;
            }
            if skew > rule.max_skew.as_i64() as i128 {
                continue;
            }
            let total = positive_length
                .checked_add(negative_length)
                .ok_or_else(|| RouterError::Geometry("pair length overflow".into()))?;
            let score = (
                skew,
                corridor_cost(&positive, &negative, spacing),
                crate::optimizer::count_bends(&combined),
                total,
            );
            if best_score
                .as_ref()
                .map(|current| score < *current)
                .unwrap_or(true)
            {
                best_score = Some(score);
                best = Some(combined);
            }
        }
    }
    let mut routes = best.ok_or_else(|| {
        RouterError::Geometry("no differential route pair satisfies gap and skew".into())
    })?;
    remap_ids(&mut routes, checked_next_id(board, &[])?)?;
    Ok(routes)
}

fn meander_path(track: &Track, amplitude: Nm, sign: i64) -> Option<Vec<Point>> {
    let start = point(track.start);
    let end = point(track.end);
    let length = start.manhattan_distance(end);
    let width = track.width.as_i64() as i128;
    if length < width.saturating_mul(4) || amplitude.as_i64() <= 0 {
        return None;
    }
    let distance = length / 4;
    if distance > i64::MAX as i128 {
        return None;
    }
    let distance = distance as i64;
    let offset = amplitude.as_i64().saturating_mul(sign);
    if start.y == end.y {
        let direction = if end.x > start.x { 1 } else { -1 };
        let first_x = start.x.as_i64().saturating_add(direction * distance);
        let second_x = end.x.as_i64().saturating_sub(direction * distance);
        let y = start.y.as_i64().saturating_add(offset);
        Some(vec![
            start,
            Point::new(Nm::from_nm(first_x), start.y),
            Point::new(Nm::from_nm(first_x), Nm::from_nm(y)),
            Point::new(Nm::from_nm(second_x), Nm::from_nm(y)),
            Point::new(Nm::from_nm(second_x), end.y),
            end,
        ])
    } else if start.x == end.x {
        let direction = if end.y > start.y { 1 } else { -1 };
        let first_y = start.y.as_i64().saturating_add(direction * distance);
        let second_y = end.y.as_i64().saturating_sub(direction * distance);
        let x = start.x.as_i64().saturating_add(offset);
        Some(vec![
            start,
            Point::new(start.x, Nm::from_nm(first_y)),
            Point::new(Nm::from_nm(x), Nm::from_nm(first_y)),
            Point::new(Nm::from_nm(x), Nm::from_nm(second_y)),
            Point::new(end.x, Nm::from_nm(second_y)),
            end,
        ])
    } else {
        None
    }
}

fn insert_one_meander(
    board: &RoutingBoard,
    routes: &[RouteItem],
    amplitude: Nm,
    minimum_length: Nm,
) -> Result<Option<Vec<RouteItem>>, RouterError> {
    let mut tracks = routes
        .iter()
        .enumerate()
        .filter_map(|(index, route)| match route {
            RouteItem::Track(track) if !track.fixed => Some((index, track)),
            _ => None,
        })
        .collect::<Vec<_>>();
    tracks.sort_by_key(|(_, track)| track.id);
    for (index, track) in tracks {
        if point(track.start).manhattan_distance(point(track.end)) < minimum_length.as_i64() as i128
        {
            continue;
        }
        for sign in [1_i64, -1_i64] {
            let Some(path) = meander_path(track, amplitude, sign) else {
                continue;
            };
            let mut next_id = checked_next_id(board, routes)?;
            ensure_id_capacity(next_id, path.windows(2).count() as u64)?;
            let Ok(replacement) = build_path(
                board,
                track.net,
                track.layer,
                &path,
                track.width,
                &mut next_id,
            ) else {
                continue;
            };
            let mut candidate = routes.to_vec();
            candidate.splice(index..=index, replacement);
            if validate_routes(board, &candidate).is_empty() {
                return Ok(Some(candidate));
            }
        }
    }
    Ok(None)
}

pub fn tune_length(
    board: &RoutingBoard,
    routes: &[RouteItem],
    additional_length: Nm,
) -> Result<Vec<RouteItem>, RouterError> {
    tune_length_with_rule(board, routes, additional_length, &TuningRule::default())
}

pub fn tune_length_with_rule(
    board: &RoutingBoard,
    routes: &[RouteItem],
    additional_length: Nm,
    rule: &TuningRule,
) -> Result<Vec<RouteItem>, RouterError> {
    if additional_length.as_i64() < 0
        || rule.max_amplitude.as_i64() <= 0
        || rule.max_meanders == 0
        || rule.min_segment_length.as_i64() <= 0
    {
        return Err(RouterError::InvalidRules(
            "tuning length and amplitude must be positive and meander count nonzero".into(),
        ));
    }
    if additional_length == Nm::ZERO {
        return Ok(routes.to_vec());
    }
    if !validate_routes(board, routes).is_empty() {
        return Err(RouterError::Validation(
            "cannot tune routes with existing DRC violations".into(),
        ));
    }
    let current_length = route_length_checked(routes)?;
    let target = current_length
        .checked_add(additional_length.as_i64() as i128)
        .ok_or_else(|| RouterError::Geometry("tuning length overflow".into()))?;
    if target > i64::MAX as i128 {
        return Err(RouterError::Geometry(
            "tuning target exceeds nanometre representation".into(),
        ));
    }
    let mut current = routes.to_vec();
    for _ in 0..rule.max_meanders {
        let current_length = route_length_checked(&current)?;
        if current_length >= target {
            return Ok(current);
        }
        let remaining = target - current_length;
        let amplitude = Nm::from_nm(
            (remaining as u128)
                .div_ceil(2)
                .min(rule.max_amplitude.as_i64() as u128) as i64,
        );
        let Some(next) = insert_one_meander(board, &current, amplitude, rule.min_segment_length)?
        else {
            break;
        };
        current = next;
    }
    if route_length_checked(&current)? >= target {
        Ok(current)
    } else {
        Err(RouterError::Geometry(
            "unable to add requested length within tuning limits and clearance".into(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(start: (i64, i64), end: (i64, i64)) -> RouteItem {
        RouteItem::Track(Track {
            id: CopperItemId(1),
            net: NetId(1),
            layer: LayerId(0),
            start: Position {
                x: Nm::from_nm(start.0),
                y: Nm::from_nm(start.1),
            },
            end: Position {
                x: Nm::from_nm(end.0),
                y: Nm::from_nm(end.1),
            },
            width: Nm::from_nm(10),
            fixed: false,
        })
    }

    #[test]
    fn perpendicular_gap_uses_exact_copper_rectangle_separation() {
        let horizontal = [track((-10, 0), (0, 0))];
        let vertical = [track((11, 11), (11, 21))];

        assert!(!pair_gap_ok(&horizontal, &vertical, Nm::from_nm(4)));
        assert!(pair_gap_ok(&horizontal, &vertical, Nm::from_nm(1)));
    }
}
