use crate::dsn::{atom, child, children, format_scaled, head, list, parse_scaled, quote};
use crate::sexpr::{parse_sexpr, SExpr};
use humming_router_types::*;
use std::collections::BTreeMap;

fn ses_scale(form: &[SExpr]) -> Result<i64, RouterError> {
    let resolution = child(form, "resolution")?;
    let unit = atom(resolution, 1)?;
    let value = atom(resolution, 2)?
        .parse::<i64>()
        .map_err(|_| RouterError::InvalidBoard("invalid SES resolution".into()))?;
    if value <= 0 {
        return Err(RouterError::InvalidBoard(
            "SES resolution must be positive".into(),
        ));
    }
    let unit_scale = match unit {
        "nm" => 1,
        "um" => 1000,
        "mm" => 1_000_000,
        "inch" => 25_400_000,
        _ => {
            return Err(RouterError::UnsupportedDialect {
                construct: format!("SES unit {unit}"),
                location: "SES resolution".into(),
            })
        }
    };
    Ok(unit_scale / value)
}

fn layer_id(name: &str) -> Result<LayerId, RouterError> {
    match name {
        "F.Cu" => Ok(LayerId(0)),
        "B.Cu" => Ok(LayerId(1)),
        _ if name.starts_with("In") && name.ends_with(".Cu") => {
            let index = name
                .trim_start_matches("In")
                .trim_end_matches(".Cu")
                .parse::<u16>()
                .map_err(|_| RouterError::InvalidBoard(format!("invalid inner layer {name}")))?;
            Ok(LayerId(index + 1))
        }
        _ => Err(RouterError::InvalidBoard(format!(
            "unknown SES layer {name}"
        ))),
    }
}

fn parse_wire(
    form: &[SExpr],
    net: NetId,
    scale: i64,
    next_id: &mut u64,
) -> Result<Vec<RouteItem>, RouterError> {
    let path = child(form, "path")?;
    let layer = layer_id(atom(path, 1)?)?;
    let width = parse_scaled(atom(path, 2)?, scale)?;
    let start = 3;
    if (path.len() - start) % 2 != 0 {
        return Err(RouterError::InvalidBoard(
            "SES wire path has an odd coordinate count".into(),
        ));
    }
    let mut points = Vec::new();
    for pair in path[start..].as_chunks::<2>().0 {
        points.push(Position {
            x: parse_scaled(atom(pair, 0)?, scale)?,
            y: parse_scaled(atom(pair, 1)?, scale)?,
        });
    }
    let fixed = child(form, "type").ok().and_then(|form| atom(form, 1).ok()) == Some("protect");
    let mut routes = Vec::new();
    for (start, end) in points.iter().copied().zip(points.iter().copied().skip(1)) {
        routes.push(RouteItem::Track(Track {
            id: CopperItemId(*next_id),
            net,
            layer,
            start,
            end,
            width,
            fixed,
        }));
        *next_id += 1;
    }
    Ok(routes)
}

fn parse_via(
    form: &[SExpr],
    net: NetId,
    scale: i64,
    stack: ViaStackId,
    next_id: &mut u64,
) -> Result<RouteItem, RouterError> {
    let fixed = child(form, "type").ok().and_then(|form| atom(form, 1).ok()) == Some("protect");
    Ok(RouteItem::Via(Via {
        id: CopperItemId(*next_id),
        net,
        position: Position {
            x: parse_scaled(atom(form, 2)?, scale)?,
            y: parse_scaled(atom(form, 3)?, scale)?,
        },
        stack,
        fixed,
    }))
}

pub fn read_ses(input: &str) -> Result<Vec<RouteItem>, RouterError> {
    let forms = parse_sexpr(input).map_err(|error| RouterError::Parse {
        location: format!("line {}, column {}", error.line, error.column),
        message: error.message,
    })?;
    let session = list(
        forms
            .first()
            .ok_or_else(|| RouterError::InvalidBoard("empty SES".into()))?,
    )?;
    if head(session) != Some("session") {
        return Err(RouterError::InvalidBoard("SES root is not session".into()));
    }
    let routes = child(session, "routes")?;
    let scale = ses_scale(routes)?;
    let mut stacks = Vec::new();
    if let Ok(library) = child(routes, "library_out") {
        for padstack in children(library, "padstack") {
            stacks.push(atom(padstack, 1)?.to_string());
        }
    }
    let networks = child(routes, "network_out")?;
    let mut result = Vec::new();
    let mut next_id = 1;
    for (net_index, net_form) in children(networks, "net").into_iter().enumerate() {
        let net = NetId(net_index as u32 + 1);
        for route_form in net_form.iter().skip(2) {
            let route_form = list(route_form)?;
            match head(route_form) {
                Some("wire") => result.extend(parse_wire(route_form, net, scale, &mut next_id)?),
                Some("via") => {
                    let stack_name = atom(route_form, 1)?;
                    let stack_index = stacks
                        .iter()
                        .position(|name| name == stack_name)
                        .ok_or_else(|| {
                            RouterError::InvalidBoard(format!("unknown SES via stack {stack_name}"))
                        })?;
                    result.push(parse_via(
                        route_form,
                        net,
                        scale,
                        ViaStackId(stack_index as u32 + 1),
                        &mut next_id,
                    )?);
                }
                Some(other) => {
                    return Err(RouterError::UnsupportedDialect {
                        construct: format!("SES route {other}"),
                        location: "network_out".into(),
                    })
                }
                None => return Err(RouterError::InvalidBoard("SES route has no head".into())),
            }
        }
    }
    Ok(result)
}

fn layer_name(board: &RoutingBoard, id: LayerId) -> Result<&str, RouterError> {
    board
        .layers
        .iter()
        .find(|layer| layer.id == id)
        .map(|layer| layer.name.as_str())
        .ok_or_else(|| RouterError::InvalidBoard(format!("unknown layer id {}", id.0)))
}

fn via_name(board: &RoutingBoard, id: ViaStackId) -> Result<&str, RouterError> {
    board
        .vias
        .iter()
        .find(|stack| stack.id == id)
        .map(|stack| stack.name.as_str())
        .ok_or_else(|| RouterError::InvalidBoard(format!("unknown via stack id {}", id.0)))
}

fn token(value: &str) -> String {
    if value.is_empty()
        || value.chars().any(|character| {
            character.is_whitespace() || matches!(character, '(' | ')' | '"' | ';' | '#')
        })
    {
        quote(value)
    } else {
        value.to_string()
    }
}

fn side_name(side: BoardSide) -> &'static str {
    match side {
        BoardSide::Front => "front",
        BoardSide::Back => "back",
    }
}

pub fn write_ses(board: &RoutingBoard, routes: &[RouteItem]) -> Result<String, RouterError> {
    const SCALE: i64 = 100;
    let mut output = String::from(
        "(session \"humming\"\n  (base_design \"humming\")\n  (placement\n    (resolution um 10)\n",
    );
    let mut grouped: BTreeMap<&str, Vec<&ComponentPlacement>> = BTreeMap::new();
    for placement in &board.placements {
        grouped.entry(&placement.image).or_default().push(placement);
    }
    for (image, placements) in grouped {
        output.push_str(&format!("    (component {}\n", token(image)));
        for placement in placements {
            output.push_str(&format!(
                "      (place {} {} {} {} {})\n",
                token(&placement.reference),
                format_scaled(placement.position.x, SCALE),
                format_scaled(placement.position.y, SCALE),
                side_name(placement.side),
                placement.rotation_millideg / 1000,
            ));
        }
        output.push_str("    )\n");
    }
    output.push_str(
        "  )\n  (was_is)\n  (routes\n    (resolution um 10)\n    (parser\n      (host_cad \"KiCad's Pcbnew\")\n      (host_version 10.0.8)\n    )\n    (library_out\n",
    );
    for stack in &board.vias {
        output.push_str(&format!("      (padstack {}\n", quote(&stack.name)));
        for layer in &stack.span {
            output.push_str(&format!(
                "        (shape (circle {} {} 0 0))\n",
                layer_name(board, *layer)?,
                format_scaled(stack.diameter, SCALE),
            ));
        }
        output.push_str("        (attach off)\n      )\n");
    }
    output.push_str("    )\n    (network_out\n");
    for net in &board.nets {
        output.push_str(&format!("      (net {}\n", token(&net.name)));
        for route in routes {
            match route {
                RouteItem::Track(track) if track.net == net.id => {
                    let layer = layer_name(board, track.layer)?;
                    let route_type = if track.fixed { " (type protect)" } else { "" };
                    output.push_str(&format!(
                        "        (wire (path {} {} {} {} {} {}){})\n",
                        layer,
                        format_scaled(track.width, SCALE),
                        format_scaled(track.start.x, SCALE),
                        format_scaled(track.start.y, SCALE),
                        format_scaled(track.end.x, SCALE),
                        format_scaled(track.end.y, SCALE),
                        route_type,
                    ));
                }
                RouteItem::Via(via) if via.net == net.id => {
                    let stack = via_name(board, via.stack)?;
                    let route_type = if via.fixed { " (type protect)" } else { "" };
                    output.push_str(&format!(
                        "        (via {} {} {}{})\n",
                        quote(stack),
                        format_scaled(via.position.x, SCALE),
                        format_scaled(via.position.y, SCALE),
                        route_type,
                    ));
                }
                _ => {}
            }
        }
        output.push_str("      )\n");
    }
    output.push_str("    )\n  )\n)\n");
    Ok(output)
}
