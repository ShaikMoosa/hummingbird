use humming_router_io::sexpr::{parse_sexpr, SExpr};

#[test]
fn parses_nested_lists_and_quoted_tokens() {
    let values = parse_sexpr(r#"(pcb "board name" (resolution um 10))"#).unwrap();
    assert_eq!(values.len(), 1);
    let SExpr::List(items) = &values[0] else {
        panic!("expected list")
    };
    assert_eq!(items[1], SExpr::Atom("board name".into()));
    assert_eq!(
        items[2],
        SExpr::List(vec![
            SExpr::Atom("resolution".into()),
            SExpr::Atom("um".into()),
            SExpr::Atom("10".into()),
        ])
    );
}

#[test]
fn preserves_multiple_top_level_forms_and_atom_order() {
    let values = parse_sexpr("(net GND (pins U1-4))\n(net VCC (pins U1-5))").unwrap();
    assert_eq!(values.len(), 2);
    assert_eq!(
        values[0],
        SExpr::List(vec![
            SExpr::Atom("net".into()),
            SExpr::Atom("GND".into()),
            SExpr::List(vec![SExpr::Atom("pins".into()), SExpr::Atom("U1-4".into())]),
        ])
    );
}

#[test]
fn supports_escapes_and_line_comments() {
    let values = parse_sexpr(
        "; header\n(property \"Value\" \"say \\\"hello\\\"\\\\path\" # inline\n (at 0 0))",
    )
    .unwrap();
    let SExpr::List(items) = &values[0] else {
        panic!("expected list")
    };
    assert_eq!(items[2], SExpr::Atom("say \"hello\"\\path".into()));
}

#[test]
fn parses_the_specctra_quoted_token_fixture() {
    let fixture = include_str!("../../../../fixtures/router/quoted-tokens.dsn");
    let values = parse_sexpr(fixture).unwrap();
    assert_eq!(values.len(), 1);
    let SExpr::List(items) = &values[0] else {
        panic!("expected pcb form")
    };
    assert_eq!(items[0], SExpr::Atom("pcb".into()));
    assert_eq!(items[1], SExpr::Atom("quoted board name".into()));
}

#[test]
fn reports_unclosed_list_with_location() {
    let error = parse_sexpr("(pcb (net GND").unwrap_err();
    assert_eq!(error.line, 1);
    assert_eq!(error.column, 14);
    assert!(error.to_string().contains("line 1, column 14"));
}

#[test]
fn reports_unexpected_close_and_unterminated_string() {
    let close = parse_sexpr(")").unwrap_err();
    assert_eq!(close.line, 1);
    assert_eq!(close.column, 1);

    let string = parse_sexpr("(pcb \"unterminated").unwrap_err();
    assert_eq!(string.line, 1);
    assert_eq!(string.column, 6);
}
