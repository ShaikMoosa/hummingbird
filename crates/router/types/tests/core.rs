use humming_router_types::*;

#[test]
fn nanometres_are_exact_and_serialize_as_integers() {
    let value = Nm::from_mm(40.0);
    assert_eq!(value.0, 40_000_000);
    assert_eq!(serde_json::to_string(&value).unwrap(), "40000000");
}

#[test]
fn severity_serializes_for_the_engine_api() {
    assert_eq!(
        serde_json::to_string(&Severity::Error).unwrap(),
        "\"error\""
    );
}

#[test]
fn board_ids_are_stable_and_distinct() {
    let a = PadId(1);
    let b = PadId(2);
    assert!(a < b);
    assert_eq!(ConnectionId(7).0, 7);
}

#[test]
fn empty_routing_metrics_report_complete_percentage() {
    assert_eq!(RoutingMetrics::default().routed_percentage, 100);
}

#[test]
fn default_config_is_deterministic_and_bounded() {
    let config = RouterConfig::default();
    assert_eq!(config.passes, 3);
    assert_eq!(config.stop_policy, StopPolicy::CompleteOrBudget);
}

#[test]
fn unmeasured_resource_metrics_serialize_as_null_not_zero() {
    let json = serde_json::to_value(RoutingMetrics::default()).unwrap();
    for field in ["cpuMs", "peakMemoryBytes", "allocations"] {
        assert!(
            json[field].is_null(),
            "{field} should be null until measured: {json}"
        );
    }
    assert_eq!(json["wallMs"], 0);
}

#[test]
fn every_router_config_field_is_one_the_router_reads() {
    // A field the router never reads would still change configHash. seed was one; it is gone.
    let json = serde_json::to_value(RouterConfig::default()).unwrap();
    let mut fields = json
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect::<Vec<_>>();
    fields.sort();
    assert_eq!(
        fields,
        ["optimization", "passes", "ripup_budget", "stop_policy"]
    );
}
