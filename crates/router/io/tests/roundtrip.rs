use humming_router_io::{read_dsn, read_ses, write_ses, KicadBridge};
use humming_router_types::{PadAttribute, RouteItem, RouterError, Units};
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
