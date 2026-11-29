use crate::sexpr::{parse_sexpr, ParseError, SExpr};
use humming_router_types::*;
use std::collections::{BTreeMap, BTreeSet};

pub(crate) type List<'a> = &'a [SExpr];

pub(crate) fn list(value: &SExpr) -> Result<List<'_>, RouterError> {
    match value {
        SExpr::List(items) => Ok(items),
        SExpr::Atom(value) => Err(RouterError::InvalidBoard(format!(
            "expected list, found atom {value}"
        ))),
    }
}

pub(crate) fn head(items: List<'_>) -> Option<&str> {
    items.first().and_then(|value| match value {
        SExpr::Atom(atom) => Some(atom.as_str()),
        SExpr::List(_) => None,
    })
}

pub(crate) fn atom(items: List<'_>, index: usize) -> Result<&str, RouterError> {
    items
        .get(index)
        .and_then(|value| match value {
            SExpr::Atom(atom) => Some(atom.as_str()),
            SExpr::List(_) => None,
        })
        .ok_or_else(|| RouterError::InvalidBoard(format!("missing atom at index {index}")))
}

pub(crate) fn children<'a>(items: List<'a>, name: &str) -> Vec<List<'a>> {
    items
        .iter()
        .filter_map(|value| match value {
            SExpr::List(child) if head(child) == Some(name) => Some(child.as_slice()),
            _ => None,
        })
        .collect()
}

pub(crate) fn child<'a>(items: List<'a>, name: &str) -> Result<List<'a>, RouterError> {
    children(items, name)
        .into_iter()
        .next()
        .ok_or_else(|| RouterError::InvalidBoard(format!("missing {name} form")))
}

fn unsupported(name: &str) -> RouterError {
    RouterError::UnsupportedDialect {
        construct: name.to_string(),
        location: "DSN".into(),
    }
}

fn parse_error(error: ParseError) -> RouterError {
    RouterError::Parse {
        location: format!("line {}, column {}", error.line, error.column),
        message: error.message,
    }
}

pub(crate) fn parse_scaled(value: &str, scale: i64) -> Result<Nm, RouterError> {
    let negative = value.starts_with('-');
    let unsigned = value.strip_prefix(['-', '+']).unwrap_or(value);
    let (whole, fraction) = unsigned.split_once('.').unwrap_or((unsigned, ""));
    if whole.is_empty()
        || !whole.bytes().all(|byte| byte.is_ascii_digit())
        || !fraction.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(RouterError::InvalidBoard(format!("invalid number {value}")));
    }
    if fraction.len() > 19 {
        return Err(RouterError::InvalidBoard(format!(
            "number precision too high: {value}"
        )));
    }
    let whole = whole
        .parse::<i128>()
        .map_err(|_| RouterError::InvalidBoard(format!("invalid number {value}")))?;
    let fraction_value = fraction.parse::<i128>().unwrap_or(0);
    let scale = scale as i128;
    let mut result = whole * scale + fraction_value * scale / 10_i128.pow(fraction.len() as u32);
    if negative {
        result = -result;
    }
    Ok(Nm::from_nm(i64::try_from(result).map_err(|_| {
        RouterError::InvalidBoard("coordinate overflow".into())
    })?))
}

pub(crate) fn format_scaled(value: Nm, scale: i64) -> String {
    let raw = value.as_i64();
    if scale == 1 || raw % scale == 0 {
        return (raw / scale).to_string();
    }
    let whole = raw / scale;
    let remainder = raw % scale;
    let digits = format!("{scale}").len().saturating_sub(1);
    format!("{whole}.{:0width$}", remainder.abs(), width = digits)
}

pub(crate) fn quote(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

#[derive(Debug, Clone)]
struct PinDef {
    stack: String,
    number: String,
    x: Nm,
    y: Nm,
}

#[derive(Debug, Clone)]
struct ImageDef {
    name: String,
    pins: Vec<PinDef>,
}

#[derive(Debug, Clone)]
struct PadstackDef {
    name: String,
    shape: PadShape,
    size: Size,
    drill: Option<Nm>,
    attribute: PadAttribute,
    layers: Vec<LayerId>,
}

type PadLookup = BTreeMap<(String, String), PadId>;
type BuiltPads = (Vec<Pad>, PadLookup);
type StructureData = (
    Vec<Layer>,
    BoardOutline,
    Vec<ViaStack>,
    RuleWidth,
    RuleClearance,
);

fn unit_scale(unit: &str) -> Result<i64, RouterError> {
    match unit {
        "nm" => Ok(1),
        "um" => Ok(1000),
        "mm" => Ok(1_000_000),
        "inch" => Ok(25_400_000),
        _ => Err(unsupported(&format!("unit {unit}"))),
    }
}

fn parse_layer(items: List<'_>) -> Result<Layer, RouterError> {
    let name = atom(items, 1)?.to_string();
    let kind = match child(items, "type")
        .ok()
        .and_then(|form| atom(form, 1).ok())
    {
        Some("signal") => LayerKind::Signal,
        Some("power") => LayerKind::Power,
        Some("mixed") => LayerKind::Mixed,
        Some("non_signal") => LayerKind::NonSignal,
        Some(other) => return Err(unsupported(&format!("layer type {other}"))),
        None => LayerKind::Signal,
    };
    let index = child(items, "property")
        .ok()
        .and_then(|form| child(form, "index").ok())
        .and_then(|form| atom(form, 1).ok())
        .and_then(|value| value.parse::<u16>().ok())
        .ok_or_else(|| RouterError::InvalidBoard(format!("layer {name} has no index")))?;
    Ok(Layer {
        id: LayerId(index),
        name,
        kind,
        index,
    })
}

fn parse_path(items: List<'_>, scale: i64) -> Result<Vec<Position>, RouterError> {
    if head(items) != Some("path") {
        return Err(RouterError::InvalidBoard("expected path".into()));
    }
    let start = 3;
    if items.len() < start {
        return Err(RouterError::InvalidBoard("path has no coordinates".into()));
    }
    if !(items.len() - start).is_multiple_of(2) {
        return Err(RouterError::InvalidBoard(
            "path has an odd coordinate count".into(),
        ));
    }
    let mut points = Vec::new();
    for pair in items[start..].as_chunks::<2>().0 {
        points.push(Position {
            x: parse_scaled(atom(pair, 0)?, scale)?,
            y: parse_scaled(atom(pair, 1)?, scale)?,
        });
    }
    if points.len() < 2 {
        return Err(RouterError::InvalidBoard(
            "path has fewer than two points".into(),
        ));
    }
    Ok(points)
}

fn closed_segments(points: Vec<Position>) -> Vec<OutlineSegment> {
    points
        .iter()
        .copied()
        .zip(points.iter().copied().cycle().skip(1))
        .map(|(start, end)| OutlineSegment {
            start,
            end,
            arc_angle_millideg: None,
        })
        .collect()
}

fn position_key(position: Position) -> (i64, i64) {
    (position.x.as_i64(), position.y.as_i64())
}

fn canonical_contour(mut points: Vec<Position>) -> Result<Vec<Position>, RouterError> {
    if points.len() < 3 {
        return Err(RouterError::InvalidBoard(
            "zone contour has too few vertices".into(),
        ));
    }
    let start = points
        .iter()
        .copied()
        .enumerate()
        .min_by_key(|(_, position)| position_key(*position))
        .map(|(index, _)| index)
        .unwrap();
    points.rotate_left(start);
    if position_key(points[points.len() - 1]) > position_key(points[1]) {
        points[1..].reverse();
    }
    Ok(points)
}

fn parse_rule(items: List<'_>, scale: i64) -> Result<(RuleWidth, RuleClearance), RouterError> {
    let width = child(items, "width")?;
    let clearance = child(items, "clearance")?;
    let value = parse_scaled(atom(width, 1)?, scale)?;
    let clear = parse_scaled(atom(clearance, 1)?, scale)?;
    Ok((
        RuleWidth {
            minimum: value,
            preferred: value,
            maximum: None,
        },
        RuleClearance {
            minimum: clear,
            preferred: clear,
        },
    ))
}

fn parse_via_name(name: &str) -> Result<(Vec<u16>, Nm, Nm), RouterError> {
    let open = name
        .find('[')
        .ok_or_else(|| RouterError::InvalidBoard(format!("invalid via name {name}")))?;
    let close = name[open + 1..]
        .find(']')
        .map(|offset| open + 1 + offset)
        .ok_or_else(|| RouterError::InvalidBoard(format!("invalid via name {name}")))?;
    let span = &name[open + 1..close];
    let mut layers = Vec::new();
    for part in span.split(',') {
        if let Some((start, end)) = part.split_once('-') {
            let start = start
                .parse::<u16>()
                .map_err(|_| RouterError::InvalidBoard(format!("invalid via span {name}")))?;
            let end = end
                .parse::<u16>()
                .map_err(|_| RouterError::InvalidBoard(format!("invalid via span {name}")))?;
            if start > end {
                return Err(RouterError::InvalidBoard(format!(
                    "invalid via span {name}"
                )));
            }
            layers.extend(start..=end);
        } else {
            layers.push(
                part.parse::<u16>()
                    .map_err(|_| RouterError::InvalidBoard(format!("invalid via span {name}")))?,
            );
        }
    }
    let mut seen = BTreeSet::new();
    for layer in &layers {
        if !seen.insert(*layer) {
            return Err(RouterError::InvalidBoard(format!(
                "duplicate layer in via span {name}"
            )));
        }
    }
    if name.as_bytes().get(close + 1) != Some(&b'_') {
        return Err(RouterError::InvalidBoard(format!(
            "invalid via size suffix {name}"
        )));
    }
    let sizes = name
        .get(close + 2..)
        .ok_or_else(|| RouterError::InvalidBoard(format!("invalid via size suffix {name}")))?;
    let sizes = sizes.split('_').next().unwrap_or(sizes);
    let mut values = sizes.split(':');
    let diameter = parse_scaled(values.next().unwrap_or("0"), 1000)?;
    let drill = parse_scaled(values.next().unwrap_or("0"), 1000)?;
    Ok((layers, diameter, drill))
}

fn parse_structure(items: List<'_>, scale: i64) -> Result<StructureData, RouterError> {
    let mut layers = Vec::new();
    let mut outline = None;
    let mut vias = Vec::new();
    let mut rule = None;
    for form in items.iter().skip(1) {
        let form = list(form)?;
        match head(form) {
            Some("layer") => layers.push(parse_layer(form)?),
            Some("boundary") => {
                let path = child(form, "path")?;
                outline = Some(BoardOutline {
                    segments: closed_segments(parse_path(path, scale)?),
                });
            }
            Some("via") => {
                let name = atom(form, 1)?.to_string();
                let (span, diameter, drill) = parse_via_name(&name)?;
                vias.push(ViaStack {
                    id: ViaStackId(vias.len() as u32 + 1),
                    name,
                    diameter,
                    drill,
                    span: span.into_iter().map(LayerId).collect(),
                    kind: humming_router_types::ViaKind::BlindBuried,
                });
            }
            Some("rule") => rule = Some(parse_rule(form, scale)?),
            Some(other) => return Err(unsupported(other)),
            None => {
                return Err(RouterError::InvalidBoard(
                    "structure form has no head".into(),
                ))
            }
        }
    }
    layers.sort_by_key(|layer| layer.index);
    for via in &mut vias {
        via.kind = if via.span.len() == layers.len() {
            humming_router_types::ViaKind::Through
        } else {
            humming_router_types::ViaKind::BlindBuried
        };
    }
    vias.sort_by(|a, b| {
        b.diameter
            .cmp(&a.diameter)
            .then_with(|| b.drill.cmp(&a.drill))
            .then_with(|| a.name.cmp(&b.name))
    });
    for (index, via) in vias.iter_mut().enumerate() {
        via.id = ViaStackId(index as u32 + 1);
    }
    for via in &vias {
        if via.span.len() < 2 {
            return Err(RouterError::InvalidBoard(format!(
                "via {} must span at least two layers",
                via.name
            )));
        }
        if via
            .span
            .iter()
            .any(|layer| !layers.iter().any(|candidate| candidate.id == *layer))
        {
            return Err(RouterError::InvalidBoard(format!(
                "via {} references an unknown layer",
                via.name
            )));
        }
        if via.diameter.as_i64() <= 0 || via.drill.as_i64() <= 0 || via.drill >= via.diameter {
            return Err(RouterError::InvalidBoard(format!(
                "via {} has invalid drill or diameter",
                via.name
            )));
        }
    }
    let fallback = Nm::from_nm(200 * scale);
    let (width, clearance) = rule.unwrap_or((
        RuleWidth {
            minimum: fallback,
            preferred: fallback,
            maximum: None,
        },
        RuleClearance {
            minimum: fallback,
            preferred: fallback,
        },
    ));
    Ok((
        layers,
        outline.unwrap_or(BoardOutline {
            segments: Vec::new(),
        }),
        vias,
        width,
        clearance,
    ))
}

fn parse_place(
    items: List<'_>,
    image: &str,
    scale: i64,
) -> Result<ComponentPlacement, RouterError> {
    let reference = atom(items, 1)?.to_string();
    let position = Position {
        x: parse_scaled(atom(items, 2)?, scale)?,
        y: parse_scaled(atom(items, 3)?, scale)?,
    };
    let side = match atom(items, 4)? {
        "front" => BoardSide::Front,
        "back" => BoardSide::Back,
        other => return Err(unsupported(&format!("placement side {other}"))),
    };
    let angle = atom(items, 5)?
        .parse::<i64>()
        .map_err(|_| RouterError::InvalidBoard("invalid placement angle".into()))?;
    if angle % 90 != 0 {
        return Err(unsupported("non-right-angle placement"));
    }
    Ok(ComponentPlacement {
        image: image.to_string(),
        reference,
        position,
        rotation_millideg: i32::try_from(angle * 1000)
            .map_err(|_| RouterError::InvalidBoard("angle overflow".into()))?,
        side,
    })
}

fn parse_placements(items: List<'_>, scale: i64) -> Result<Vec<ComponentPlacement>, RouterError> {
    let mut placements = Vec::new();
    for form in items.iter().skip(1) {
        let form = list(form)?;
        if head(form) != Some("component") {
            return Err(unsupported(head(form).unwrap_or("placement form")));
        }
        let image = atom(form, 1)?.to_string();
        for place in children(form, "place") {
            placements.push(parse_place(place, &image, scale)?);
        }
    }
    placements.sort_by(|a, b| {
        a.reference
            .cmp(&b.reference)
            .then_with(|| a.image.cmp(&b.image))
    });
    Ok(placements)
}

fn parse_padstack_shape(
    form: List<'_>,
    layers: &[Layer],
    scale: i64,
) -> Result<(PadShape, Size, Vec<LayerId>), RouterError> {
    let shape_form = list(
        form.get(1)
            .ok_or_else(|| RouterError::InvalidBoard("missing pad shape".into()))?,
    )?;
    let layer_name = atom(shape_form, 1)?;
    let layer = layers
        .iter()
        .find(|layer| layer.name == layer_name)
        .ok_or_else(|| RouterError::InvalidBoard(format!("unknown layer {layer_name}")))?;
    match head(shape_form) {
        Some("circle") => {
            let diameter = parse_scaled(atom(shape_form, 2)?, scale)?;
            Ok((
                PadShape::Circle,
                Size {
                    width: diameter,
                    height: diameter,
                },
                vec![layer.id],
            ))
        }
        Some("path") => {
            let diameter = parse_scaled(atom(shape_form, 2)?, scale)?;
            if diameter.as_i64() <= 0 {
                return Err(RouterError::InvalidBoard(
                    "pad path width must be positive".into(),
                ));
            }
            let coordinates = &shape_form[3..];
            if coordinates.is_empty() || !coordinates.len().is_multiple_of(2) {
                return Err(RouterError::InvalidBoard(
                    "pad path has an invalid coordinate count".into(),
                ));
            }
            let mut points = Vec::new();
            for pair in coordinates.as_chunks::<2>().0 {
                points.push(Position {
                    x: parse_scaled(atom(pair, 0)?, scale)?,
                    y: parse_scaled(atom(pair, 1)?, scale)?,
                });
            }
            let min_x = points.iter().map(|point| point.x).min().unwrap();
            let max_x = points.iter().map(|point| point.x).max().unwrap();
            let min_y = points.iter().map(|point| point.y).min().unwrap();
            let max_y = points.iter().map(|point| point.y).max().unwrap();
            if min_x.as_i64() == 0
                && min_y.as_i64() == 0
                && max_x.as_i64() == 0
                && max_y.as_i64() == 0
            {
                return Ok((
                    PadShape::Circle,
                    Size {
                        width: diameter,
                        height: diameter,
                    },
                    vec![layer.id],
                ));
            }
            Err(RouterError::UnsupportedDialect {
                construct: "pad shape path".into(),
                location: "DSN: non-degenerate or offset capsule paths are not supported".into(),
            })
        }
        Some("rect") => {
            let x1 = parse_scaled(atom(shape_form, 2)?, scale)?;
            let y1 = parse_scaled(atom(shape_form, 3)?, scale)?;
            let x2 = parse_scaled(atom(shape_form, 4)?, scale)?;
            let y2 = parse_scaled(atom(shape_form, 5)?, scale)?;
            Ok((
                PadShape::Rect,
                Size {
                    width: Nm::from_nm((x2.as_i64() - x1.as_i64()).abs()),
                    height: Nm::from_nm((y2.as_i64() - y1.as_i64()).abs()),
                },
                vec![layer.id],
            ))
        }
        Some(other) => Err(unsupported(&format!("pad shape {other}"))),
        None => Err(RouterError::InvalidBoard("pad shape has no head".into())),
    }
}

fn parse_padstack(
    form: List<'_>,
    layers: &[Layer],
    scale: i64,
) -> Result<PadstackDef, RouterError> {
    let name = atom(form, 1)?.to_string();
    let mut shape = None;
    let mut size = None;
    let mut layer_set = BTreeSet::new();
    for child_form in form.iter().skip(2) {
        let child_form = list(child_form)?;
        if head(child_form) != Some("shape") {
            continue;
        }
        let (child_shape, child_size, child_layers) =
            parse_padstack_shape(child_form, layers, scale)?;
        shape.get_or_insert(child_shape);
        size.get_or_insert(child_size);
        layer_set.extend(child_layers);
    }
    let drill = name
        .split_once(':')
        .map(|(_, value)| value.split('_').next().unwrap_or(value))
        .and_then(|value| parse_scaled(value, 1000).ok());
    Ok(PadstackDef {
        attribute: if name.contains("[T]") || name.contains("[A]") {
            PadAttribute::ThroughHole
        } else {
            PadAttribute::Smd
        },
        name,
        shape: shape.ok_or_else(|| RouterError::InvalidBoard("padstack has no shape".into()))?,
        size: size.ok_or_else(|| RouterError::InvalidBoard("padstack has no size".into()))?,
        drill,
        layers: layer_set.into_iter().collect(),
    })
}

fn parse_library(
    items: List<'_>,
    layers: &[Layer],
    scale: i64,
) -> Result<(Vec<ImageDef>, Vec<PadstackDef>), RouterError> {
    let mut images = Vec::new();
    let mut padstacks = Vec::new();
    for form in items.iter().skip(1) {
        let form = list(form)?;
        match head(form) {
            Some("image") => {
                let name = atom(form, 1)?.to_string();
                let mut pins = Vec::new();
                for pin in children(form, "pin") {
                    pins.push(PinDef {
                        stack: atom(pin, 1)?.to_string(),
                        number: atom(pin, 2)?.to_string(),
                        x: parse_scaled(atom(pin, 3)?, scale)?,
                        y: parse_scaled(atom(pin, 4)?, scale)?,
                    });
                }
                images.push(ImageDef { name, pins });
            }
            Some("padstack") => padstacks.push(parse_padstack(form, layers, scale)?),
            Some(other) => return Err(unsupported(other)),
            None => return Err(RouterError::InvalidBoard("library form has no head".into())),
        }
    }
    images.sort_by(|a, b| a.name.cmp(&b.name));
    for image in &mut images {
        image.pins.sort_by(|a, b| {
            a.number
                .cmp(&b.number)
                .then_with(|| a.stack.cmp(&b.stack))
                .then_with(|| a.x.as_i64().cmp(&b.x.as_i64()))
                .then_with(|| a.y.as_i64().cmp(&b.y.as_i64()))
        });
    }
    padstacks.sort_by(|a, b| a.name.cmp(&b.name));
    Ok((images, padstacks))
}

fn rotate_offset(x: Nm, y: Nm, rotation_millideg: i32) -> Result<Position, RouterError> {
    let degrees = rotation_millideg / 1000;
    let (rx, ry) = match degrees.rem_euclid(360) {
        0 => (x.as_i64(), y.as_i64()),
        90 => (-y.as_i64(), x.as_i64()),
        180 => (-x.as_i64(), -y.as_i64()),
        270 => (y.as_i64(), -x.as_i64()),
        _ => return Err(unsupported("non-right-angle pad rotation")),
    };
    Ok(Position {
        x: Nm::from_nm(rx),
        y: Nm::from_nm(ry),
    })
}

fn build_pads(
    placements: &[ComponentPlacement],
    images: &[ImageDef],
    padstacks: &[PadstackDef],
) -> Result<BuiltPads, RouterError> {
    let mut pads = Vec::new();
    let mut lookup = BTreeMap::new();
    for instance in placements {
        let image = images
            .iter()
            .find(|image| image.name == instance.image)
            .ok_or_else(|| {
                RouterError::InvalidBoard(format!("unknown image {}", instance.image))
            })?;
        for pin in &image.pins {
            let stack = padstacks
                .iter()
                .find(|stack| stack.name == pin.stack)
                .ok_or_else(|| {
                    RouterError::InvalidBoard(format!("unknown padstack {}", pin.stack))
                })?;
            let offset = rotate_offset(pin.x, pin.y, instance.rotation_millideg)?;
            let id = PadId(pads.len() as u64 + 1);
            lookup.insert((instance.reference.clone(), pin.number.clone()), id);
            pads.push(Pad {
                id,
                number: pin.number.clone(),
                net: None,
                position: Position {
                    x: Nm::from_nm(instance.position.x.as_i64() + offset.x.as_i64()),
                    y: Nm::from_nm(instance.position.y.as_i64() + offset.y.as_i64()),
                },
                size: stack.size,
                shape: stack.shape,
                rotation_millideg: instance.rotation_millideg,
                drill: stack.drill,
                attribute: stack.attribute,
                layers: stack.layers.clone(),
            });
        }
    }
    Ok((pads, lookup))
}

fn parse_network(
    items: List<'_>,
    board: &mut RoutingBoard,
    pad_lookup: &BTreeMap<(String, String), PadId>,
    scale: i64,
) -> Result<(), RouterError> {
    let mut net_forms = children(items, "net")
        .into_iter()
        .map(|form| Ok((atom(form, 1)?.to_string(), form)))
        .collect::<Result<Vec<_>, RouterError>>()?;
    net_forms.sort_by(|a, b| a.0.cmp(&b.0));
    for (name, form) in net_forms {
        let id = NetId(board.nets.len() as u32 + 1);
        let mut net = Net {
            id,
            name,
            pads: Vec::new(),
            class: None,
        };
        let mut pin_values = Vec::new();
        for pin in children(form, "pins") {
            for pin_value in pin.iter().skip(1) {
                let pin_value = match pin_value {
                    SExpr::Atom(value) => value,
                    _ => return Err(RouterError::InvalidBoard("pin is not an atom".into())),
                };
                pin_values.push(pin_value.as_str());
            }
        }
        pin_values.sort_unstable();
        for pin_value in pin_values {
            let (reference, number) = pin_value
                .rsplit_once('-')
                .ok_or_else(|| RouterError::InvalidBoard(format!("invalid pin {pin_value}")))?;
            let pad_id = pad_lookup
                .get(&(reference.to_string(), number.to_string()))
                .copied()
                .ok_or_else(|| RouterError::InvalidBoard(format!("unknown pin {pin_value}")))?;
            if let Some(pad) = board.pads.iter_mut().find(|pad| pad.id == pad_id) {
                pad.net = Some(id);
            }
            net.pads.push(pad_id);
        }
        board.nets.push(net);
    }

    let default_rule = board
        .classes
        .first()
        .map(|class| (class.width, class.clearance));
    let mut class_forms = children(items, "class")
        .into_iter()
        .map(|form| Ok((atom(form, 1)?.to_string(), form)))
        .collect::<Result<Vec<_>, RouterError>>()?;
    class_forms.sort_by(|a, b| a.0.cmp(&b.0));
    for (name, form) in class_forms {
        let id = NetClassId(board.classes.len() as u32 + 1);
        let mut net_names = form
            .iter()
            .skip(2)
            .filter_map(|value| match value {
                SExpr::Atom(value) => Some(value.as_str()),
                SExpr::List(_) => None,
            })
            .collect::<Vec<_>>();
        net_names.sort_unstable();
        let mut nets = Vec::new();
        for value in net_names {
            let net = board
                .nets
                .iter()
                .find(|net| net.name == *value)
                .ok_or_else(|| RouterError::InvalidBoard(format!("unknown net {value}")))?;
            nets.push(net.id);
        }
        let (width, clearance) = child(form, "rule")
            .ok()
            .and_then(|rule| parse_rule(rule, scale).ok())
            .or(default_rule)
            .unwrap_or((
                RuleWidth {
                    minimum: Nm::ZERO,
                    preferred: Nm::ZERO,
                    maximum: None,
                },
                RuleClearance {
                    minimum: Nm::ZERO,
                    preferred: Nm::ZERO,
                },
            ));
        let via = child(form, "circuit")
            .ok()
            .and_then(|circuit| child(circuit, "use_via").ok())
            .and_then(|via| atom(via, 1).ok())
            .and_then(|name| {
                board
                    .vias
                    .iter()
                    .find(|stack| stack.name == name)
                    .map(|stack| stack.id)
            });
        board.classes.push(NetClass {
            id,
            name,
            nets: nets.clone(),
            width,
            clearance,
            via,
            attributes: BTreeMap::new(),
        });
        for net_id in nets {
            if let Some(net) = board.nets.iter_mut().find(|net| net.id == net_id) {
                net.class = Some(id);
            }
        }
    }
    Ok(())
}

fn layer_id(board: &RoutingBoard, name: &str) -> Result<LayerId, RouterError> {
    board
        .layers
        .iter()
        .find(|layer| layer.name == name)
        .map(|layer| layer.id)
        .ok_or_else(|| RouterError::InvalidBoard(format!("unknown layer {name}")))
}

fn net_id(board: &RoutingBoard, name: &str) -> Result<NetId, RouterError> {
    board
        .nets
        .iter()
        .find(|net| net.name == name)
        .map(|net| net.id)
        .ok_or_else(|| RouterError::InvalidBoard(format!("unknown net {name}")))
}

fn parse_wiring(items: List<'_>, board: &mut RoutingBoard, scale: i64) -> Result<(), RouterError> {
    for form in items.iter().skip(1) {
        let form = list(form)?;
        match head(form) {
            Some("wire") => {
                let path = child(form, "path")?;
                let layer = layer_id(board, atom(path, 1)?)?;
                let width = parse_scaled(atom(path, 2)?, scale)?;
                let points = parse_path(path, scale)?;
                let net = net_id(board, atom(child(form, "net")?, 1)?)?;
                let fixed =
                    child(form, "type").ok().and_then(|form| atom(form, 1).ok()) == Some("protect");
                for (start, end) in points.iter().copied().zip(points.iter().copied().skip(1)) {
                    board.existing_routes.push(RouteItem::Track(Track {
                        id: CopperItemId(0),
                        net,
                        layer,
                        start,
                        end,
                        width,
                        fixed,
                    }));
                }
            }
            Some("via") => {
                let stack_name = atom(form, 1)?;
                let stack = board
                    .vias
                    .iter()
                    .find(|stack| stack.name == stack_name)
                    .ok_or_else(|| {
                        RouterError::InvalidBoard(format!("unknown via stack {stack_name}"))
                    })?;
                let net = net_id(board, atom(child(form, "net")?, 1)?)?;
                let fixed =
                    child(form, "type").ok().and_then(|form| atom(form, 1).ok()) == Some("protect");
                board.existing_routes.push(RouteItem::Via(Via {
                    id: CopperItemId(0),
                    net,
                    position: Position {
                        x: parse_scaled(atom(form, 2)?, scale)?,
                        y: parse_scaled(atom(form, 3)?, scale)?,
                    },
                    stack: stack.id,
                    fixed,
                }));
            }
            Some(other) => return Err(unsupported(other)),
            None => return Err(RouterError::InvalidBoard("wiring form has no head".into())),
        }
    }
    let wiring_key = |route: &RouteItem| match route {
        RouteItem::Track(track) => (
            0_u8,
            track.layer.0 as u32,
            track.net.0,
            track.start.x.as_i64(),
            track.start.y.as_i64(),
            track.end.x.as_i64(),
            track.end.y.as_i64(),
            track.width.as_i64(),
            track.fixed,
        ),
        RouteItem::Via(via) => (
            1_u8,
            via.stack.0,
            via.net.0,
            via.position.x.as_i64(),
            via.position.y.as_i64(),
            0,
            0,
            0,
            via.fixed,
        ),
    };
    board.existing_routes.sort_by_key(wiring_key);
    for (index, route) in board.existing_routes.iter_mut().enumerate() {
        let id = CopperItemId(index as u64 + 1);
        match route {
            RouteItem::Track(track) => track.id = id,
            RouteItem::Via(via) => via.id = id,
        }
    }
    Ok(())
}

fn parse_connect(value: &str) -> Result<bool, RouterError> {
    match value {
        "yes" | "true" | "on" => Ok(true),
        "no" | "false" | "off" => Ok(false),
        _ => Err(RouterError::InvalidBoard(format!(
            "invalid plane connection value {value}"
        ))),
    }
}

fn parse_zones(
    board: &mut RoutingBoard,
    zone_forms: &[List<'_>],
    plane_forms: &[List<'_>],
    microvia_forms: &[List<'_>],
    scale: i64,
) -> Result<(), RouterError> {
    let mut zones = zone_forms
        .iter()
        .map(|form| Ok((atom(form, 1)?.to_string(), *form)))
        .collect::<Result<Vec<_>, RouterError>>()?;
    zones.sort_by(|a, b| a.0.cmp(&b.0));
    let mut zone_names = BTreeMap::new();
    for (name, form) in zones {
        if zone_names.contains_key(&name) {
            return Err(RouterError::InvalidBoard(format!("duplicate zone {name}")));
        }
        let net = child(form, "net")
            .ok()
            .map(|net| net_id(board, atom(net, 1)?))
            .transpose()?;
        let mut layers = children(form, "layers")
            .into_iter()
            .flat_map(|layers| layers.iter().skip(1))
            .map(|layer| match layer {
                SExpr::Atom(layer) => layer_id(board, layer),
                _ => Err(RouterError::InvalidBoard(
                    "zone layer is not an atom".into(),
                )),
            })
            .collect::<Result<Vec<_>, RouterError>>()?;
        layers.sort_by_key(|layer| layer.0);
        layers.dedup();
        if layers.is_empty() {
            return Err(RouterError::InvalidBoard(format!(
                "zone {name} has no layers"
            )));
        }
        let mut contours = Vec::new();
        for path in children(form, "path") {
            let mut points = parse_path(path, scale)?;
            if points.first() != points.last() {
                return Err(RouterError::InvalidBoard(format!(
                    "zone {name} path is not closed"
                )));
            }
            points.pop();
            contours.push(canonical_contour(points)?);
        }
        if contours.is_empty() {
            return Err(RouterError::InvalidBoard(format!(
                "zone {name} has no path"
            )));
        }
        contours.sort_by(|a, b| {
            a.iter()
                .map(|position| position_key(*position))
                .cmp(b.iter().map(|position| position_key(*position)))
        });
        let mut segments = Vec::new();
        for contour in contours {
            segments.extend(closed_segments(contour));
        }
        let id = CopperItemId(board.zones.len() as u64 + 1);
        zone_names.insert(name.clone(), id);
        board.zones.push(Zone {
            id,
            net,
            layers,
            segments,
        });
    }

    let mut planes = plane_forms
        .iter()
        .map(|form| Ok((atom(form, 1)?.to_string(), *form)))
        .collect::<Result<Vec<_>, RouterError>>()?;
    planes.sort_by(|a, b| a.0.cmp(&b.0));
    let mut plane_zones = BTreeSet::new();
    for (name, form) in planes {
        let zone = zone_names
            .get(&name)
            .copied()
            .ok_or_else(|| RouterError::InvalidBoard(format!("unknown zone {name}")))?;
        if !plane_zones.insert(zone) {
            return Err(RouterError::InvalidBoard(format!(
                "duplicate plane rule for zone {name}"
            )));
        }
        let connect = parse_connect(atom(child(form, "connect")?, 1)?)?;
        let clearance = parse_scaled(atom(child(form, "clearance")?, 1)?, scale)?;
        if clearance.as_i64() < 0 {
            return Err(RouterError::InvalidRules(
                "plane clearance must be non-negative".into(),
            ));
        }
        board.plane_rules.push(PlaneRule {
            zone,
            connect,
            clearance,
        });
    }

    let mut microvias = microvia_forms
        .iter()
        .map(|form| Ok((atom(form, 1)?.to_string(), *form)))
        .collect::<Result<Vec<_>, RouterError>>()?;
    microvias.sort_by(|a, b| a.0.cmp(&b.0));
    let mut microvia_keys = BTreeSet::new();
    for (name, form) in microvias {
        let stack = board
            .vias
            .iter()
            .find(|stack| stack.name == name)
            .ok_or_else(|| RouterError::InvalidBoard(format!("unknown via stack {name}")))?
            .id;
        let from = layer_id(board, atom(child(form, "from")?, 1)?)?;
        let to = layer_id(board, atom(child(form, "to")?, 1)?)?;
        let mut layers = board.layers.iter().collect::<Vec<_>>();
        layers.sort_by_key(|layer| layer.index);
        let adjacent = layers
            .iter()
            .position(|layer| layer.id == from)
            .zip(layers.iter().position(|layer| layer.id == to))
            .is_some_and(|(from, to)| from.abs_diff(to) == 1);
        if from == to
            || !adjacent
            || board
                .vias
                .iter()
                .find(|candidate| candidate.id == stack)
                .is_none_or(|stack| {
                    stack.span.len() != 2
                        || !stack.span.contains(&from)
                        || !stack.span.contains(&to)
                })
        {
            return Err(RouterError::InvalidRules(format!(
                "microvia stack {name} must span adjacent layers {from:?} and {to:?}"
            )));
        }
        if let Some(stack) = board
            .vias
            .iter_mut()
            .find(|candidate| candidate.id == stack)
        {
            stack.kind = humming_router_types::ViaKind::Microvia;
        }
        if !microvia_keys.insert((stack, from, to)) {
            return Err(RouterError::InvalidRules(format!(
                "duplicate microvia rule for stack {name}"
            )));
        }
        board.microvia_rules.push(MicroviaRule { stack, from, to });
    }
    board
        .microvia_rules
        .sort_by_key(|rule| (rule.from, rule.to, rule.stack));
    Ok(())
}

pub fn read_dsn(input: &str) -> Result<RoutingBoard, RouterError> {
    let normalized = input.replace("(string_quote \")", "(string_quote \"\\\"\")");
    let forms = parse_sexpr(&normalized).map_err(parse_error)?;
    let pcb = list(
        forms
            .first()
            .ok_or_else(|| RouterError::InvalidBoard("empty DSN".into()))?,
    )?;
    if head(pcb) != Some("pcb") {
        return Err(RouterError::InvalidBoard("DSN root is not pcb".into()));
    }
    let unit = child(pcb, "unit")
        .ok()
        .and_then(|form| atom(form, 1).ok())
        .unwrap_or("um");
    let scale = unit_scale(unit)?;
    let mut board = RoutingBoard {
        units: match unit {
            "nm" => Units::Nanometre,
            "mm" => Units::Millimetre,
            "inch" => Units::Inch,
            _ => Units::Micrometre,
        },
        layers: Vec::new(),
        outline: BoardOutline {
            segments: Vec::new(),
        },
        placements: Vec::new(),
        pads: Vec::new(),
        nets: Vec::new(),
        classes: Vec::new(),
        vias: Vec::new(),
        keepouts: Vec::new(),
        zones: Vec::new(),
        plane_rules: Vec::new(),
        microvia_rules: Vec::new(),
        fixed_copper: Vec::new(),
        existing_routes: Vec::new(),
    };
    let mut pad_lookup = BTreeMap::new();
    let mut zone_forms = Vec::new();
    let mut plane_forms = Vec::new();
    let mut microvia_forms = Vec::new();
    let form_start = if matches!(pcb.get(1), Some(SExpr::Atom(_))) {
        2
    } else {
        1
    };
    for form in pcb.iter().skip(form_start) {
        let form = list(form)?;
        match head(form) {
            Some("parser" | "resolution" | "unit") => {}
            Some("structure") => {
                let (layers, outline, vias, width, clearance) = parse_structure(form, scale)?;
                board.layers = layers;
                board.outline = outline;
                board.vias = vias;
                board.classes.push(NetClass {
                    id: NetClassId(1),
                    name: "default".into(),
                    nets: Vec::new(),
                    width,
                    clearance,
                    via: None,
                    attributes: BTreeMap::new(),
                });
            }
            Some("placement") => board.placements = parse_placements(form, scale)?,
            Some("library") => {
                let (images, padstacks) = parse_library(form, &board.layers, scale)?;
                (board.pads, pad_lookup) = build_pads(&board.placements, &images, &padstacks)?;
            }
            Some("network") => parse_network(form, &mut board, &pad_lookup, scale)?,
            Some("wiring") => parse_wiring(form, &mut board, scale)?,
            Some("zone") => zone_forms.push(form),
            Some("plane") => plane_forms.push(form),
            Some("microvia") => microvia_forms.push(form),
            Some(other) => return Err(unsupported(other)),
            None => return Err(RouterError::InvalidBoard("DSN form has no head".into())),
        }
    }
    parse_zones(
        &mut board,
        &zone_forms,
        &plane_forms,
        &microvia_forms,
        scale,
    )?;
    Ok(board)
}
