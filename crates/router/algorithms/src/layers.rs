use humming_router_geometry::Point;
use humming_router_types::{
    LayerId, NetClass, NetId, Nm, Position, RouteItem, RouterError, RoutingBoard, Via, ViaKind,
    ViaStack, ViaStackId,
};
use std::collections::{BTreeMap, BTreeSet};

use crate::route_insert::validate_routes;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Direction {
    East,
    West,
    North,
    South,
}

pub fn direction_between(start: Point, end: Point) -> Option<Direction> {
    if start == end || (start.x != end.x && start.y != end.y) {
        return None;
    }
    if end.x > start.x {
        Some(Direction::East)
    } else if end.x < start.x {
        Some(Direction::West)
    } else if end.y > start.y {
        Some(Direction::North)
    } else if end.y < start.y {
        Some(Direction::South)
    } else {
        None
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LayerCostModel {
    pub layer_penalties: BTreeMap<LayerId, i128>,
    pub direction_penalties: BTreeMap<(LayerId, Direction), i128>,
    pub layer_change_penalty: i128,
    pub via_penalty: i128,
    pub diameter_weight: i128,
    pub drill_weight: i128,
}

impl Default for LayerCostModel {
    fn default() -> Self {
        Self {
            layer_penalties: BTreeMap::new(),
            direction_penalties: BTreeMap::new(),
            layer_change_penalty: 0,
            via_penalty: 5_000_000,
            diameter_weight: 0,
            drill_weight: 0,
        }
    }
}

impl LayerCostModel {
    pub fn validate(&self) -> Result<(), RouterError> {
        if self.layer_penalties.values().any(|value| *value < 0)
            || self.direction_penalties.values().any(|value| *value < 0)
            || self.layer_change_penalty < 0
            || self.via_penalty <= 0
            || self.diameter_weight < 0
            || self.drill_weight < 0
        {
            return Err(RouterError::InvalidRules(
                "layer and via costs must be non-negative, with a positive via penalty".into(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ViaCandidate {
    pub stack: ViaStackId,
    pub span: Vec<LayerId>,
    pub diameter: Nm,
    pub drill: Nm,
    pub cost: i128,
    pub via: Via,
}

pub fn layer_cost(
    model: &LayerCostModel,
    layer: LayerId,
    length: Nm,
    direction: Direction,
) -> Result<i128, RouterError> {
    model.validate()?;
    if length.as_i64() < 0 {
        return Err(RouterError::InvalidRules(
            "layer cost length must be non-negative".into(),
        ));
    }
    (length.as_i64() as i128)
        .checked_add(model.layer_penalties.get(&layer).copied().unwrap_or(0))
        .and_then(|cost| {
            cost.checked_add(
                model
                    .direction_penalties
                    .get(&(layer, direction))
                    .copied()
                    .unwrap_or(0),
            )
        })
        .ok_or_else(|| RouterError::InvalidRules("layer cost overflow".into()))
}

pub fn layer_change_cost(
    model: &LayerCostModel,
    from: LayerId,
    to: LayerId,
) -> Result<i128, RouterError> {
    model.validate()?;
    Ok(if from == to {
        0
    } else {
        model.layer_change_penalty
    })
}

pub fn via_cost(model: &LayerCostModel) -> Result<i128, RouterError> {
    model.validate()?;
    Ok(model.via_penalty)
}

fn candidate_cost(model: &LayerCostModel, stack: &ViaStack) -> Result<i128, RouterError> {
    let diameter_cost = (stack.diameter.as_i64() as i128)
        .checked_mul(model.diameter_weight)
        .ok_or_else(|| RouterError::InvalidRules("via cost overflow".into()))?;
    let drill_cost = (stack.drill.as_i64() as i128)
        .checked_mul(model.drill_weight)
        .ok_or_else(|| RouterError::InvalidRules("via cost overflow".into()))?;
    via_cost(model)?
        .checked_add(diameter_cost)
        .and_then(|cost| cost.checked_add(drill_cost))
        .ok_or_else(|| RouterError::InvalidRules("via cost overflow".into()))
}

fn class_for_net(board: &RoutingBoard, net: NetId) -> Result<Option<&NetClass>, RouterError> {
    let net = board
        .nets
        .iter()
        .find(|candidate| candidate.id == net)
        .ok_or_else(|| RouterError::InvalidBoard(format!("unknown net {}", net.0)))?;
    match net.class {
        Some(id) => board
            .classes
            .iter()
            .find(|class| class.id == id)
            .map(Some)
            .ok_or_else(|| RouterError::InvalidBoard(format!("unknown net class {}", id.0))),
        None => Ok(board.classes.first()),
    }
}

fn pads_at_position(
    board: &RoutingBoard,
    net: NetId,
    position: Point,
) -> Vec<&humming_router_types::Pad> {
    board
        .pads
        .iter()
        .filter(|pad| {
            pad.net == Some(net) && pad.position.x == position.x && pad.position.y == position.y
        })
        .collect()
}

fn stack_is_valid(board: &RoutingBoard, stack: &ViaStack, required_layers: &[LayerId]) -> bool {
    let mut span = BTreeSet::new();
    let valid_span = stack.span.iter().all(|layer| {
        board.layers.iter().any(|candidate| candidate.id == *layer) && span.insert(*layer)
    }) && span.len() >= 2;
    valid_span
        && stack.diameter.as_i64() > 0
        && stack.drill.as_i64() > 0
        && stack.drill < stack.diameter
        && required_layers
            .iter()
            .all(|layer| stack.span.contains(layer))
}

pub fn microvia_rule_allows(
    board: &RoutingBoard,
    stack: &ViaStack,
    required_layers: &[LayerId],
) -> bool {
    if stack.kind != ViaKind::Microvia {
        return true;
    }
    if stack.span.len() != 2 || required_layers.len() != 2 {
        return false;
    }
    let mut layers = board
        .layers
        .iter()
        .map(|layer| (layer.index, layer.id))
        .collect::<Vec<_>>();
    layers.sort_by_key(|(index, _)| *index);
    let Some(first) = layers
        .iter()
        .position(|(_, layer)| *layer == required_layers[0])
    else {
        return false;
    };
    let Some(second) = layers
        .iter()
        .position(|(_, layer)| *layer == required_layers[1])
    else {
        return false;
    };
    if first.abs_diff(second) != 1 {
        return false;
    }
    board.microvia_rules.iter().any(|rule| {
        rule.stack == stack.id
            && rule.from != rule.to
            && required_layers.contains(&rule.from)
            && required_layers.contains(&rule.to)
    })
}

fn choose_via_with_layers(
    board: &RoutingBoard,
    position: Point,
    net: NetId,
    required_layers: &[LayerId],
    next_id: u64,
    model: &LayerCostModel,
) -> Result<Option<ViaCandidate>, RouterError> {
    model.validate()?;
    for layer in required_layers {
        if !board.layers.iter().any(|candidate| candidate.id == *layer) {
            return Err(RouterError::InvalidBoard(format!(
                "unknown layer {}",
                layer.0
            )));
        }
    }
    let class = class_for_net(board, net)?;
    let class_via = class.and_then(|class| class.via);
    if let Some(id) = class_via {
        if !board.vias.iter().any(|stack| stack.id == id) {
            return Err(RouterError::InvalidBoard(format!(
                "unknown class via stack {}",
                id.0
            )));
        }
    }
    let pads = pads_at_position(board, net, position);
    let mut seen = BTreeSet::new();
    let mut best: Option<((bool, i128, ViaStackId), ViaCandidate)> = None;
    for stack in &board.vias {
        if !seen.insert(stack.id) {
            return Err(RouterError::InvalidBoard(format!(
                "duplicate via stack {}",
                stack.id.0
            )));
        }
        if !stack_is_valid(board, stack, required_layers)
            || !microvia_rule_allows(board, stack, required_layers)
        {
            continue;
        }
        if !pads.is_empty()
            && !stack
                .span
                .iter()
                .any(|layer| pads.iter().any(|pad| pad.layers.contains(layer)))
        {
            continue;
        }
        let via = Via {
            id: humming_router_types::CopperItemId(next_id),
            net,
            position: Position {
                x: position.x,
                y: position.y,
            },
            stack: stack.id,
            fixed: false,
        };
        let violations = validate_routes(board, &[RouteItem::Via(via.clone())]);
        if !violations.is_empty() {
            continue;
        }
        let cost = candidate_cost(model, stack)?;
        let key = (class_via != Some(stack.id), cost, stack.id);
        let candidate = ViaCandidate {
            stack: stack.id,
            span: {
                let mut span = stack.span.clone();
                span.sort_unstable();
                span.dedup();
                span
            },
            diameter: stack.diameter,
            drill: stack.drill,
            cost,
            via,
        };
        if best
            .as_ref()
            .map(|(best_key, _)| key < *best_key)
            .unwrap_or(true)
        {
            best = Some((key, candidate));
        }
    }
    Ok(best.map(|(_, candidate)| candidate))
}

pub fn choose_via(
    board: &RoutingBoard,
    position: Point,
    net: NetId,
    next_id: u64,
) -> Result<Option<ViaCandidate>, RouterError> {
    let class = class_for_net(board, net)?;
    let pads = pads_at_position(board, net, position);
    let required_layers = pads
        .iter()
        .flat_map(|pad| pad.layers.iter().copied())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    if required_layers.is_empty() && class.and_then(|class| class.via).is_none() {
        return Err(RouterError::InvalidBoard(
            "via position has no net pad or class via".into(),
        ));
    }
    choose_via_with_layers(
        board,
        position,
        net,
        &required_layers,
        next_id,
        &LayerCostModel::default(),
    )
}

pub fn choose_via_between(
    board: &RoutingBoard,
    position: Point,
    net: NetId,
    from: LayerId,
    to: LayerId,
    next_id: u64,
    model: &LayerCostModel,
) -> Result<Option<ViaCandidate>, RouterError> {
    if from == to {
        return Err(RouterError::InvalidRules(
            "a via requires distinct source and target layers".into(),
        ));
    }
    choose_via_with_layers(board, position, net, &[from, to], next_id, model)
}
