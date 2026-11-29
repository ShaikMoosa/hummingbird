use humming_router_io::{read_dsn, read_ses, write_ses, KicadBridge};
use humming_router_types::{LayerId, PadAttribute, RouteItem, RouterError, Units};
use std::path::Path;

#[test]
fn dsn_imports_layers_pads_nets_and_existing_routes() {
    let board = read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
    assert_eq!(board.units, Units::Micrometre);
    assert_eq!(board.layers.len(), 2);
    assert_eq!(board.nets.len(), 2);
    assert_eq!(board.pads.len(), 4);
    assert_eq!(board.placements.len(), 2);
    assert_eq!(board.existing_routes.len(), 2);
    assert!(board
        .pads
        .iter()
        .all(|pad| pad.attribute == PadAttribute::ThroughHole));
    assert!(board.pads.iter().all(|pad| pad.net.is_some()));
    assert_eq!(board.pads[0].size.width.as_i64(), 1_000_000);
}

#[test]
fn dsn_expands_via_layer_ranges() {
    let board = read_dsn(include_str!("../../../../fixtures/router/four-layer.dsn")).unwrap();
    assert_eq!(
        board.vias[0].span,
        vec![LayerId(0), LayerId(1), LayerId(2), LayerId(3)]
    );
    assert_eq!(board.vias[1].span, vec![LayerId(0), LayerId(1)]);
}

#[test]
fn dsn_via_ranges_validate_mixed_and_invalid_spans() {
    let source = include_str!("../../../../fixtures/router/four-layer.dsn");
    for (name, expected) in [
        (
            "Via[0,2-3]_600:300_um",
            vec![LayerId(0), LayerId(2), LayerId(3)],
        ),
        (
            "Via[0-1,3]_400:200_um",
            vec![LayerId(0), LayerId(1), LayerId(3)],
        ),
    ] {
        let board = read_dsn(&source.replace("Via[0-3]_600:300_um", name)).unwrap();
        assert_eq!(board.vias[0].span, expected);
    }
    for name in [
        "Via[3-0]_600:300_um",
        "Via[0--3]_600:300_um",
        "Via[0]_600:300_um",
        "Via[0-4]_600:300_um",
        "Via[0-2,1-3]_600:300_um",
    ] {
        assert!(matches!(
            read_dsn(&source.replace("Via[0-3]_600:300_um", name)),
            Err(RouterError::InvalidBoard(_))
        ));
    }
}

#[test]
fn malformed_via_names_return_errors_without_panicking() {
    let source = include_str!("../../../../fixtures/router/four-layer.dsn");
    for name in ["Via[0-3]", "Via[0-3]600:300_um", "Via[0-3]é_600:300_um"] {
        let parsed =
            std::panic::catch_unwind(|| read_dsn(&source.replace("Via[0-3]_600:300_um", name)));
        assert!(
            matches!(parsed, Ok(Err(RouterError::InvalidBoard(_)))),
            "via name {name:?} should return InvalidBoard"
        );
    }
}

#[test]
fn dsn_entity_order_does_not_change_the_canonical_board() {
    let source = include_str!("../../../../fixtures/router/two-layer.dsn");
    let u1 = "(component humming:TwoPin
      (place U1 5000 -5000 front 0 (PN \"U1\"))
    )";
    let j1 = "(component humming:TwoPin
      (place J1 15000 -5000 front 0 (PN \"J1\"))
    )";
    let vcc = "(net VCC
      (pins U1-1 J1-1)
    )";
    let gnd = "(net GND
      (pins U1-2 J1-2)
    )";
    let vcc_wire = "(wire (path F.Cu 200 4000 -5000 14000 -5000) (net VCC) (type route))";
    let gnd_wire = "(wire (path B.Cu 200 6000 -5000 16000 -5000) (net GND) (type route))";
    let reordered = source
        .replace(&format!("{u1}\n    {j1}"), &format!("{j1}\n    {u1}"))
        .replace(&format!("{vcc}\n    {gnd}"), &format!("{gnd}\n    {vcc}"))
        .replace("(pins U1-1 J1-1)", "(pins J1-1 U1-1)")
        .replace("(class default VCC GND", "(class default GND VCC")
        .replace(
            &format!("{vcc_wire}\n    {gnd_wire}"),
            &format!("{gnd_wire}\n    {vcc_wire}"),
        );

    assert_ne!(reordered, source);
    assert_eq!(read_dsn(source).unwrap(), read_dsn(&reordered).unwrap());
}

#[test]
fn dsn_via_and_class_order_does_not_change_the_canonical_board() {
    let source = include_str!("../../../../fixtures/router/four-layer.dsn");
    let through = "(via \"Via[0-3]_600:300_um\")";
    let blind = "(via \"Via[0-1]_400:200_um\")";
    let reordered = source
        .replace(
            &format!("{through}\n    {blind}"),
            &format!("{blind}\n    {through}"),
        )
        .replace("(class default SIG OTHER", "(class default OTHER SIG");

    assert_ne!(reordered, source);
    assert_eq!(read_dsn(source).unwrap(), read_dsn(&reordered).unwrap());
}

#[test]
fn ses_write_read_round_trip_preserves_routes_exactly() {
    let board = read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
    let routes = read_ses(include_str!("../../../../fixtures/router/two-layer.ses")).unwrap();
    let ses = write_ses(&board, &routes).unwrap();
    assert!(ses.contains("(place U1 "));
    assert!(ses.contains("(place J1 "));
    let reparsed = read_ses(&ses).unwrap();
    assert_eq!(routes, reparsed);
}

#[test]
fn ses_round_trip_preserves_vias() {
    let board = read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
    let routes = vec![RouteItem::Via(humming_router_types::Via {
        id: humming_router_types::CopperItemId(1),
        net: humming_router_types::NetId(1),
        position: humming_router_types::Position {
            x: humming_router_types::Nm::from_nm(10_000_000),
            y: humming_router_types::Nm::from_nm(-5_000_000),
        },
        stack: board.vias[0].id,
        fixed: false,
    })];
    let ses = write_ses(&board, &routes).unwrap();
    assert_eq!(read_ses(&ses).unwrap(), routes);
}

#[test]
fn kicad_string_quote_directive_is_normalized() {
    let dsn = r#"(pcb "actual-kicad" (parser (string_quote ")) (resolution um 10) (unit um))"#;
    let board = read_dsn(dsn).unwrap();
    assert_eq!(board.units, Units::Micrometre);
}

#[test]
fn unknown_dsn_construct_is_reported_explicitly() {
    let error = read_dsn("(pcb (mystery_feature on))").unwrap_err();
    assert!(matches!(error, RouterError::UnsupportedDialect { .. }));
    assert!(error.to_string().contains("mystery_feature"));
}

#[test]
fn kicad_bridge_builds_argument_arrays_without_shell_interpolation() {
    let bridge = KicadBridge::new("python", "specctra.py");
    let export = bridge.export_dsn(Path::new("board.kicad_pcb"), Path::new("board.dsn"));
    assert_eq!(export.program, "python");
    assert_eq!(
        export.args,
        vec!["specctra.py", "export-dsn", "board.kicad_pcb", "board.dsn"]
    );

    let import = bridge.import_ses(
        Path::new("board.kicad_pcb"),
        Path::new("board.ses"),
        Path::new("routed.kicad_pcb"),
    );
    assert_eq!(
        import.args,
        vec![
            "specctra.py",
            "import-ses",
            "board.kicad_pcb",
            "board.ses",
            "routed.kicad_pcb"
        ]
    );
}

#[test]
fn track_route_items_keep_their_identity() {
    let board = read_dsn(include_str!("../../../../fixtures/router/two-layer.dsn")).unwrap();
    assert!(board
        .existing_routes
        .iter()
        .all(|route| matches!(route, RouteItem::Track(_))));
}
