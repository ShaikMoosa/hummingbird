use humming_router_engine::pipeline::{route, route_and_publish};
use humming_router_engine::progress::{RoutingCallbacks, RoutingProgress, RoutingStage};
use humming_router_io::read_dsn;
use humming_router_types::StopPolicy;
use humming_router_types::{Nm, RouterConfig, RouterError, RoutingBoard};
use std::path::{Path, PathBuf};

#[derive(Default)]
struct Recorder {
    stages: Vec<RoutingStage>,
    progress: Vec<RoutingProgress>,
    cancel: bool,
}

impl RoutingCallbacks for Recorder {
    fn on_stage(&mut self, stage: RoutingStage) {
        self.stages.push(stage);
    }

    fn on_progress(&mut self, progress: RoutingProgress) {
        self.progress.push(progress);
    }

    fn should_cancel(&self) -> bool {
        self.cancel
    }
}

fn fixture(name: &str) -> RoutingBoard {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/router")
        .join(format!("{name}.dsn"));
    read_dsn(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// A not-yet-existing output path inside a fresh directory of its own. Tests run in parallel, and
/// publication stages beside its output, so each needs a parent no other test writes to: otherwise one
/// test's in-flight `.humming-stage-*` dir shows up in another's leftover check.
fn temp_dir(name: &str) -> PathBuf {
    let parent = std::env::temp_dir().join(format!("humming-engine-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&parent);
    std::fs::create_dir_all(&parent).unwrap();
    parent.join("out")
}

fn remove_test_dir(path: &Path) {
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn routes_all_fixture_connections_and_reports_metrics() {
    for name in ["obstacles", "ratsnest"] {
        let board = fixture(name);
        let mut callbacks = Recorder::default();
        let result = route(&board, &RouterConfig::default(), &mut callbacks).unwrap();
        assert!(result.metrics.connections > 0, "{name}");
        assert_eq!(result.metrics.routed, result.metrics.connections, "{name}");
        assert!(result.unrouted.is_empty(), "{name}");
        assert!(!result.routes.is_empty(), "{name}");
        assert!(
            result.violations.is_empty(),
            "{name}: {:?}",
            result.violations
        );
        assert_eq!(
            callbacks.stages.last(),
            Some(&RoutingStage::Completed),
            "{name}"
        );
        assert!(!callbacks.progress.is_empty(), "{name}");
    }
}

#[test]
fn dense_bga_runs_fanout_before_general_routing() {
    let board = fixture("bga-escape");
    let mut callbacks = Recorder::default();

    let result = route(&board, &RouterConfig::default(), &mut callbacks).unwrap();

    assert_eq!(result.metrics.connections, 6);
    assert!(result.metrics.vias >= board.pads.len() as u64);
    assert!(result.routes.len() > board.pads.len() * 2);
    let fixed = result
        .routes
        .iter()
        .filter(|route| match route {
            humming_router_types::RouteItem::Track(track) => track.fixed,
            humming_router_types::RouteItem::Via(via) => via.fixed,
        })
        .count();
    assert_eq!(fixed, board.pads.len() * 2);
    assert!(result.routes.iter().any(|route| match route {
        humming_router_types::RouteItem::Track(track) => !track.fixed,
        humming_router_types::RouteItem::Via(via) => !via.fixed,
    }));
    assert!(result.violations.is_empty(), "{:?}", result.violations);
}

#[test]
fn invalid_rules_are_not_published_as_unrouted_results() {
    let mut board = fixture("ratsnest");
    let class_id = board.nets[0].class.unwrap();
    board
        .classes
        .iter_mut()
        .find(|class| class.id == class_id)
        .unwrap()
        .width
        .preferred = Nm::ZERO;
    let result = route(&board, &RouterConfig::default(), &mut Recorder::default());
    let is_invalid = matches!(&result, Err(RouterError::InvalidRules(_)));
    assert!(is_invalid, "{result:?}");
}

#[test]
fn routing_is_deterministic() {
    let board = fixture("ratsnest");
    let mut first_callbacks = Recorder::default();
    let mut second_callbacks = Recorder::default();
    let first = route(&board, &RouterConfig::default(), &mut first_callbacks).unwrap();
    let second = route(&board, &RouterConfig::default(), &mut second_callbacks).unwrap();
    assert_eq!(first.routes, second.routes);
    assert_eq!(first.unrouted, second.unrouted);
    assert_eq!(first.violations, second.violations);
    assert_eq!(
        first.reproducibility.input_hash,
        second.reproducibility.input_hash
    );
    assert_eq!(
        first.reproducibility.config_hash,
        second.reproducibility.config_hash
    );
    assert_eq!(first_callbacks.progress, second_callbacks.progress);
}

/// The ratsnest fixture squeezed into a 1 mm square outline, so no connection can be routed.
fn unroutable_board() -> RoutingBoard {
    let mut board = fixture("ratsnest");
    let corners = [
        humming_router_types::Position {
            x: Nm::ZERO,
            y: Nm::ZERO,
        },
        humming_router_types::Position {
            x: Nm::from_nm(1_000_000),
            y: Nm::ZERO,
        },
        humming_router_types::Position {
            x: Nm::from_nm(1_000_000),
            y: Nm::from_nm(1_000_000),
        },
        humming_router_types::Position {
            x: Nm::ZERO,
            y: Nm::from_nm(1_000_000),
        },
    ];
    board.outline.segments = corners
        .iter()
        .copied()
        .zip(corners.iter().copied().cycle().skip(1))
        .map(|(start, end)| humming_router_types::OutlineSegment {
            start,
            end,
            arc_angle_millideg: None,
        })
        .collect();
    board
}

#[test]
fn routing_runs_a_second_pass_then_stops_on_stagnation() {
    let board = unroutable_board();
    let config = RouterConfig {
        passes: 5,
        ..RouterConfig::default()
    };
    let mut callbacks = Recorder::default();

    let result = route(&board, &config, &mut callbacks).unwrap();

    assert_eq!(result.metrics.routed, 0);
    assert_eq!(result.metrics.passes, 3);
    assert!(callbacks.progress.iter().any(|progress| progress.pass == 2));
}

#[test]
fn immediate_cancellation_leaves_no_published_directory() {
    let board = fixture("obstacles");
    let final_dir = temp_dir("cancelled");
    let mut callbacks = Recorder {
        cancel: true,
        ..Recorder::default()
    };
    let result = route_and_publish(&board, &RouterConfig::default(), &mut callbacks, &final_dir);
    assert!(matches!(result, Err(RouterError::Cancelled)));
    assert!(!final_dir.exists());
}

#[test]
fn staged_results_are_atomically_published() {
    let board = fixture("obstacles");
    let final_dir = temp_dir("published");
    let mut callbacks = Recorder::default();
    let result =
        route_and_publish(&board, &RouterConfig::default(), &mut callbacks, &final_dir).unwrap();
    assert!(final_dir.join("routing-result.json").exists());
    assert!(final_dir.join("routed.ses").exists());
    assert!(result.reproducibility.output_hash.is_some());
    let staging = final_dir
        .parent()
        .unwrap()
        .read_dir()
        .unwrap()
        .filter_map(Result::ok)
        .any(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with(".humming-stage-")
        });
    assert!(!staging);
    remove_test_dir(&final_dir);
}

#[test]
fn an_incomplete_result_is_refused_and_the_previous_output_survives() {
    let final_dir = temp_dir("incomplete");
    route_and_publish(
        &fixture("ratsnest"),
        &RouterConfig::default(),
        &mut Recorder::default(),
        &final_dir,
    )
    .unwrap();
    let before = std::fs::read(final_dir.join("routed.ses")).unwrap();

    let result = route_and_publish(
        &unroutable_board(),
        &RouterConfig::default(),
        &mut Recorder::default(),
        &final_dir,
    );
    let error = result.unwrap_err();
    assert!(matches!(error, RouterError::Stopped(_)), "{error}");
    assert!(
        error.to_string().contains("nothing was published"),
        "{error}"
    );
    assert_eq!(std::fs::read(final_dir.join("routed.ses")).unwrap(), before);
    let leftovers = final_dir
        .parent()
        .unwrap()
        .read_dir()
        .unwrap()
        .filter_map(Result::ok)
        .filter(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with(".humming-stage-")
        })
        .count();
    assert_eq!(leftovers, 0);
    remove_test_dir(&final_dir);
}

#[test]
fn a_failed_staging_write_leaves_no_staging_dir() {
    let board = fixture("obstacles");
    let mut result = route(&board, &RouterConfig::default(), &mut Recorder::default()).unwrap();
    // A route on a layer the board does not have makes the SES writer fail after the dir exists.
    let mut bad = result
        .routes
        .iter()
        .find_map(|route| match route {
            humming_router_types::RouteItem::Track(track) => Some(track.clone()),
            humming_router_types::RouteItem::Via(_) => None,
        })
        .unwrap();
    bad.layer = humming_router_types::LayerId(99);
    result
        .routes
        .push(humming_router_types::RouteItem::Track(bad));
    let parent = temp_dir("failed-staging");
    std::fs::create_dir_all(&parent).unwrap();

    let staged = humming_router_engine::publish::write_staged_result(&board, &mut result, &parent);

    assert!(staged.is_err());
    assert_eq!(std::fs::read_dir(&parent).unwrap().count(), 0);
    remove_test_dir(&parent);
}

#[test]
fn best_effort_publishes_an_incomplete_result() {
    let final_dir = temp_dir("best-effort");
    let config = RouterConfig {
        stop_policy: StopPolicy::BestEffort,
        ..RouterConfig::default()
    };
    let result = route_and_publish(
        &unroutable_board(),
        &config,
        &mut Recorder::default(),
        &final_dir,
    )
    .unwrap();
    assert!(!result.unrouted.is_empty());
    assert!(final_dir.join("routed.ses").exists());
    remove_test_dir(&final_dir);
}
