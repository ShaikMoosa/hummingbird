# Native Rust Router Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver an independent Rust-native, engine-only PCB autorouter with full Freerouting behavioral parity, native DSN/SES compatibility, deterministic routing, benchmark-grade quality, and HummingPCB integration without Java.

**Architecture:** A dedicated Rust workspace separates exact board types, geometry, file compatibility, algorithms, engine orchestration, and CLI/benchmark tooling. KiCad remains the authoritative product file format; native DSN/SES handles routing exchange, and a versioned JSON bridge supports incremental editor operations.

**Tech Stack:** Rust 2021, integer nanometre geometry, Serde, thiserror, Clap, rstar, delaunator-rs, KiCad 10 Python/CLI, Node acceptance tests, GitHub CI.

**Spec:** `docs/superpowers/specs/2026-11-28-native-rust-router-design.md`

## Global Constraints

- Implement independently; do not copy or translate Freerouting Java source.
- No standalone desktop GUI.
- Manufacturing coordinates remain integer/fixed-point; no `f64` geometry decisions.
- Routing passes are single-threaded and deterministic.
- Browser inputs never contain executable arguments or arbitrary filesystem paths.
- Unsupported file constructs fail explicitly; no silent reinterpretation.
- Outputs are staged and atomically published only after validation.
- Existing engine/web acceptance tests remain green until the explicit parity cutover.
- `research/` remains local and untracked.
- Every task is test-first and ends with an independently verifiable deliverable.

---

## File Structure

### Workspace and shared types

- `Cargo.toml` — workspace members and shared dependency versions.
- `crates/router/types/Cargo.toml`
- `crates/router/types/src/lib.rs`
- `crates/router/types/src/units.rs`
- `crates/router/types/src/board.rs`
- `crates/router/types/src/config.rs`
- `crates/router/types/src/result.rs`
- `crates/router/types/src/error.rs`

### Geometry

- `crates/router/geometry/src/lib.rs`
- `crates/router/geometry/src/coord.rs`
- `crates/router/geometry/src/shape.rs`
- `crates/router/geometry/src/collision.rs`
- `crates/router/geometry/src/spatial.rs`

### File compatibility

- `crates/router/io/src/lib.rs`
- `crates/router/io/src/sexpr.rs`
- `crates/router/io/src/dsn.rs`
- `crates/router/io/src/ses.rs`
- `crates/router/io/src/kicad.rs`
- `scripts/router_bridge.py`
- `fixtures/router/`

### Algorithms

- `crates/router/algorithms/src/lib.rs`
- `crates/router/algorithms/src/ratsnest.rs`
- `crates/router/algorithms/src/visibility.rs`
- `crates/router/algorithms/src/astar.rs`
- `crates/router/algorithms/src/expansion.rs`
- `crates/router/algorithms/src/layers.rs`
- `crates/router/algorithms/src/ripup.rs`
- `crates/router/algorithms/src/optimizer.rs`
- `crates/router/algorithms/src/fanout.rs`
- `crates/router/algorithms/src/differential.rs`
- `crates/router/algorithms/src/zones.rs`

### Engine and CLI

- `crates/router/engine/src/lib.rs`
- `crates/router/engine/src/pipeline.rs`
- `crates/router/engine/src/progress.rs`
- `crates/router/engine/src/validate.rs`
- `crates/router/engine/src/publish.rs`
- `crates/router/cli/src/main.rs`
- `crates/router/cli/src/bin/bench.rs`

### Product integration and tests

- `src/engine/router.ts`
- `crates/engine/src/autoroute.rs`
- `crates/engine/src/main.rs`
- `tests/native-router.test.ts`
- `tests/native-router-multilayer.test.ts`
- `tests/native-router-benchmark.test.ts`
- `docs/native-router.md`

---

### Task 1: Router workspace and exact core types

**Files:**
- Create: `Cargo.toml`
- Create: `crates/router/types/Cargo.toml`
- Create: `crates/router/types/src/{lib,units,board,config,result,error}.rs`
- Test: `crates/router/types/tests/core.rs`

**Interfaces:**
- Produces:
  - `Nm(i64)` newtype with `From<Mm>`, millimetre conversion, ordering, and Serde support.
  - `LayerId(u16)`, `PadId(u64)`, `NetId(u32)`, `ConnectionId(u64)`.
  - `RoutingBoard`, `Layer`, `Pad`, `Net`, `NetClass`, `ViaStack`, `Keepout`, `CopperItem`, `RouteItem`.
  - `RouterConfig`, `StopPolicy`, `RipupBudget`, `OptimizerConfig`.
  - `RoutingResult`, `RoutingMetrics`, `Violation`, `Reproducibility`.
  - `RouterError` variants for parse, dialect, board, rules, geometry, stopped, cancelled, validation, and I/O failures.

- [ ] **Step 1: Write failing type tests**

```rust
use humming_router_types::*;

#[test]
fn nanometres_are_exact_and_serialize_as_integers() {
    let value = Nm::from_mm(40.0);
    assert_eq!(value.0, 40_000_000);
    assert_eq!(serde_json::to_string(&value).unwrap(), "40000000");
}

#[test]
fn board_ids_are_stable_and_distinct() {
    let a = PadId(1);
    let b = PadId(2);
    assert!(a < b);
    assert_eq!(ConnectionId(7).0, 7);
}
```

- [ ] **Step 2: Run tests and verify failure**

Run: `cargo test -p humming-router-types`
Expected: FAIL because the workspace/crate does not exist.

- [ ] **Step 3: Create workspace and types**

Create the root workspace with members for `crates/engine` and all router crates. Implement `Nm` as `i64`, stable ID newtypes, board/config/result structs, and `thiserror` errors. Derive `Serialize`/`Deserialize` where file or API boundaries require it.

- [ ] **Step 4: Run tests and verify green**

Run: `cargo test -p humming-router-types`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add Cargo.toml crates/router/types
git commit -m "feat(router): add exact core board types"
```

---

### Task 2: Exact geometry and spatial index

**Files:**
- Create: `crates/router/geometry/Cargo.toml`
- Create: `crates/router/geometry/src/{lib,coord,shape,collision,spatial}.rs`
- Test: `crates/router/geometry/tests/geometry.rs`

**Interfaces:**
- Consumes: `Nm`, `LayerId`, `PadId` from Task 1.
- Produces:
  - `Point`, `Segment`, `Rect`, `Circle`, `Polygon`, `Shape`.
  - `shapes_intersect`, `segment_intersects_shape`, `distance`, `clearance_ok`.
  - `SpatialIndex` with stable `query_rect` results.

- [ ] **Step 1: Write failing geometry tests**

```rust
use humming_router_geometry::*;
use humming_router_types::Nm;

#[test]
fn segment_rectangle_intersection_is_exact() {
    let segment = Segment::new(Point::new(Nm(0), Nm(0)), Point::new(Nm(10), Nm(0)));
    let rect = Rect::new(Point::new(Nm(5), Nm(-1)), Point::new(Nm(6), Nm(1)));
    assert!(segment_intersects_shape(&segment, &Shape::Rect(rect)));
}

#[test]
fn clearance_uses_integer_distances() {
    let a = Shape::Circle(Circle::new(Point::new(Nm(0), Nm(0)), Nm(100)));
    let b = Shape::Circle(Circle::new(Point::new(Nm(250), Nm(0)), Nm(100)));
    assert!(clearance_ok(&a, &b, Nm(50)));
    assert!(!clearance_ok(&a, &b, Nm(51)));
}
```

- [ ] **Step 2: Run tests and verify failure**

Run: `cargo test -p humming-router-geometry`
Expected: FAIL because the crate does not exist.

- [ ] **Step 3: Implement geometry**

Use integer coordinates for all predicates. Implement segment/shape intersection, rectangle bounds, circle/rect distance, polygon bounds, and an rstar-backed spatial index whose query results are sorted by stable item ID.

- [ ] **Step 4: Add property tests**

Add deterministic pseudo-random cases asserting symmetry of intersection/clearance and zero-distance behavior. Do not use unseeded randomness.

- [ ] **Step 5: Run tests and verify green**

Run: `cargo test -p humming-router-geometry`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add crates/router/geometry
git commit -m "feat(router): add exact geometry and spatial index"
```

---

### Task 3: S-expression tokenizer and parser

**Files:**
- Create: `crates/router/io/Cargo.toml`
- Create: `crates/router/io/src/{lib,sexpr}.rs`
- Test: `crates/router/io/tests/sexpr.rs`
- Create: `fixtures/router/quoted-tokens.dsn`

**Interfaces:**
- Produces:
  - `SExpr::{Atom(String), List(Vec<SExpr>)}`
  - `parse_sexpr(input: &str) -> Result<Vec<SExpr>>`
  - `source_location` on parse errors.

- [ ] **Step 1: Write failing parser tests**

```rust
use humming_router_io::sexpr::parse_sexpr;

#[test]
fn parses_nested_lists_and_quoted_tokens() {
    let values = parse_sexpr(r#"(pcb "board name" (resolution um 10))"#).unwrap();
    assert_eq!(values.len(), 1);
    let SExpr::List(items) = &values[0] else { panic!("expected list") };
    assert_eq!(items[1], SExpr::Atom("board name".into()));
}

#[test]
fn reports_unclosed_list_with_location() {
    let error = parse_sexpr("(pcb (net GND").unwrap_err();
    assert!(error.to_string().contains("line 1"));
}
```

- [ ] **Step 2: Run tests and verify failure**

Run: `cargo test -p humming-router-io sexpr`
Expected: FAIL because the parser does not exist.

- [ ] **Step 3: Implement parser**

Implement a byte-oriented tokenizer supporting parentheses, atoms, quoted strings, escapes, comments, and line/column tracking. Return all top-level forms and preserve token order.

- [ ] **Step 4: Run tests and verify green**

Run: `cargo test -p humming-router-io sexpr`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/router/io/src/sexpr.rs crates/router/io/tests/sexpr.rs fixtures/router/quoted-tokens.dsn
git commit -m "feat(router): add Specctra S-expression parser"
```

---

### Task 4: DSN board import and SES round-trip

**Files:**
- Create: `crates/router/io/src/dsn.rs`
- Create: `crates/router/io/src/ses.rs`
- Create: `crates/router/io/src/kicad.rs`
- Test: `crates/router/io/tests/roundtrip.rs`
- Create: `fixtures/router/two-layer.dsn`
- Create: `fixtures/router/two-layer.ses`

**Interfaces:**
- Consumes: `RoutingBoard`, `RouteItem`, geometry types.
- Produces:
  - `read_dsn(input: &str) -> Result<RoutingBoard>`
  - `write_ses(board: &RoutingBoard, routes: &[RouteItem]) -> Result<String>`
  - `read_ses(input: &str) -> Result<Vec<RouteItem>>`
  - `KicadBridge::{export_dsn, import_ses}` command construction.

- [ ] **Step 1: Write failing round-trip tests**

```rust
use humming_router_io::*;

#[test]
fn dsn_to_ses_preserves_nets_pads_and_routes() {
    let board = read_dsn(include_str!("../../../fixtures/router/two-layer.dsn")).unwrap();
    assert_eq!(board.nets.len(), 2);
    assert_eq!(board.pads.len(), 4);
    let routes = read_ses(include_str!("../../../fixtures/router/two-layer.ses")).unwrap();
    let ses = write_ses(&board, &routes).unwrap();
    let reparsed = read_ses(&ses).unwrap();
    assert_eq!(routes, reparsed);
}
```

- [ ] **Step 2: Run tests and verify failure**

Run: `cargo test -p humming-router-io roundtrip`
Expected: FAIL because DSN/SES mapping does not exist.

- [ ] **Step 3: Implement DSN import**

Map resolution, layers, boundary, placement, images, padstacks, networks, classes, rules, and wiring into `RoutingBoard`. Return `UnsupportedDialect` for unknown constructs with source context.

- [ ] **Step 4: Implement SES import/export**

Write stable placement, padstack, network, class, wire, and via forms. Read existing SES routes for preservation and rip-up.

- [ ] **Step 5: Run tests and verify green**

Run: `cargo test -p humming-router-io`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add crates/router/io fixtures/router
git commit -m "feat(router): add DSN import and SES round-trip"
```

---

### Task 5: KiCad bridge and benchmark harness

**Files:**
- Create: `scripts/router_bridge.py`
- Create: `crates/router/cli/Cargo.toml`
- Create: `crates/router/cli/src/main.rs`
- Create: `crates/router/cli/src/bin/bench.rs`
- Test: `tests/router-bridge.test.ts`
- Create: `fixtures/router/bench-cases.json`

**Interfaces:**
- Consumes: DSN/SES functions from Task 4.
- Produces:
  - Python `export-dsn` and `import-ses` bridge modes using `pcbnew`.
  - CLI `humming-router inspect --dsn <path>`.
  - CLI `humming-router bench --cases <path> --out <path>`.

- [ ] **Step 1: Write failing bridge tests**

```ts
test('router bridge exports DSN and imports SES through KiCad', { timeout: 120_000 }, async () => {
  const out = mkdtempSync(join(tmpdir(), 'humming-router-bridge-'));
  const dsn = join(out, 'board.dsn');
  const routed = join(out, 'routed.kicad_pcb');
  await run('scripts/router_bridge.py', ['export-dsn', fixture, dsn]);
  assert.ok(existsSync(dsn));
  await run('scripts/router_bridge.py', ['import-ses', fixture, sesFixture, routed]);
  assert.ok(existsSync(routed));
});
```

- [ ] **Step 2: Run test and verify failure**

Run: `node --test --experimental-strip-types tests/router-bridge.test.ts`
Expected: FAIL because the bridge does not exist.

- [ ] **Step 3: Implement bridge and inspect command**

Reuse KiCad's bundled Python `pcbnew.ExportSpecctraDSN` and `ImportSpecctraSES`. Add an `inspect` CLI that prints board counts and supported dialect coverage as JSON.

- [ ] **Step 4: Implement benchmark runner skeleton**

Read a JSON case list, invoke a routing callback, and emit per-case metrics using a stable schema. The initial callback returns an explicit `NotImplemented` routing error so the harness itself can be tested without pretending routing works.

- [ ] **Step 5: Run tests and verify green**

Run: `node --test --experimental-strip-types tests/router-bridge.test.ts && cargo test -p humming-router-cli`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add scripts/router_bridge.py crates/router/cli tests/router-bridge.test.ts fixtures/router/bench-cases.json
git commit -m "feat(router): add KiCad bridge and benchmark harness"
```

---

### Task 6: Ratsnest and minimum spanning forest

**Files:**
- Create: `crates/router/algorithms/Cargo.toml`
- Create: `crates/router/algorithms/src/{lib,ratsnest}.rs`
- Test: `crates/router/algorithms/tests/ratsnest.rs`
- Create: `fixtures/router/ratsnest.dsn`

**Interfaces:**
- Produces:
  - `Connection { id, net, a: PadId, b: PadId, length: Nm }`
  - `build_ratsnest(board: &RoutingBoard) -> Result<Vec<Connection>>`

- [ ] **Step 1: Write failing ratsnest tests**

```rust
#[test]
fn two_pad_net_produces_one_connection() {
    let board = read_dsn(include_str!("../../../fixtures/router/ratsnest.dsn")).unwrap();
    let connections = build_ratsnest(&board).unwrap();
    assert_eq!(connections.len(), 1);
    assert_eq!(connections[0].net, board.nets[0].id);
}

#[test]
fn multi_pad_net_forms_a_spanning_forest_without_cycles() {
    let board = read_dsn(include_str!("../../../fixtures/router/ratsnest.dsn")).unwrap();
    let connections = build_ratsnest(&board).unwrap();
    let pads = board.nets.iter().flat_map(|net| net.pads.iter().copied()).collect::<Vec<_>>();
    assert_eq!(connections.len(), pads.len().saturating_sub(board.nets.len()));
}
```

- [ ] **Step 2: Run test and verify failure**

Run: `cargo test -p humming-router-algorithms ratsnest`
Expected: FAIL because the algorithm does not exist.

- [ ] **Step 3: Implement candidate graph and union-find**

Use Delaunay candidates per net, stable length ordering, and union-find to produce a minimum spanning forest. Assign deterministic connection IDs from sorted pad IDs.

- [ ] **Step 4: Run tests and verify green**

Run: `cargo test -p humming-router-algorithms ratsnest`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/router/algorithms/src/ratsnest.rs crates/router/algorithms/tests/ratsnest.rs
git commit -m "feat(router): build deterministic ratsnest forests"
```

---

### Task 7: Visibility graph and A* search

**Files:**
- Create: `crates/router/algorithms/src/visibility.rs`
- Create: `crates/router/algorithms/src/astar.rs`
- Test: `crates/router/algorithms/tests/search.rs`
- Create: `fixtures/router/obstacles.dsn`

**Interfaces:**
- Produces:
  - `SearchNode`, `SearchEdge`, `SearchGraph`.
  - `build_visibility_graph(board, net, connections) -> SearchGraph`
  - `astar(graph, start, goal, costs) -> Option<Vec<SearchNode>>`

- [ ] **Step 1: Write failing search tests**

```rust
#[test]
fn routes_around_rectangular_obstacle() {
    let graph = build_visibility_graph(&board(), NetId(1), &[ConnectionId(1)]);
    let path = astar(&graph, PadId(1), PadId(2), &CostModel::default()).unwrap();
    assert!(path.len() >= 3);
    assert!(path.iter().all(|node| node.position != Point::new(Nm(5), Nm(0))));
}

#[test]
fn equal_cost_paths_use_stable_tie_breaking() {
    let first = astar(&square_graph(), NodeId(1), NodeId(4), &CostModel::default()).unwrap();
    let second = astar(&square_graph(), NodeId(1), NodeId(4), &CostModel::default()).unwrap();
    assert_eq!(first, second);
}
```

- [ ] **Step 2: Run test and verify failure**

Run: `cargo test -p humming-router-algorithms search`
Expected: FAIL because graph/search modules do not exist.

- [ ] **Step 3: Implement Hanan/visibility graph**

Generate obstacle-aligned candidate coordinates, connect mutually visible nodes with exact clearance checks, and assign stable node IDs.

- [ ] **Step 4: Implement deterministic A***

Use a binary heap ordered by `f64.total_cmp`, then stable node ID. Costs include length, bend penalty, and via penalty. No manufacturing geometry uses floating point.

- [ ] **Step 5: Run tests and verify green**

Run: `cargo test -p humming-router-algorithms search`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add crates/router/algorithms/src/visibility.rs crates/router/algorithms/src/astar.rs crates/router/algorithms/tests/search.rs
git commit -m "feat(router): add deterministic visibility A* search"
```

---

### Task 8: Route insertion and exact validation

**Files:**
- Create: `crates/router/algorithms/src/route_insert.rs`
- Create: `crates/router/engine/src/validate.rs`
- Test: `crates/router/engine/tests/validate.rs`

**Interfaces:**
- Produces:
  - `insert_route(board, path, net, width) -> Result<Vec<RouteItem>>`
  - `validate_routes(board, routes) -> Vec<Violation>`

- [ ] **Step 1: Write failing validation tests**

```rust
#[test]
fn valid_route_has_no_violations() {
    let routes = insert_route(&board(), &clean_path(), NetId(1), Nm(200)).unwrap();
    assert!(validate_routes(&board(), &routes).is_empty());
}

#[test]
fn shorting_another_net_is_reported() {
    let routes = insert_route(&board(), &short_path(), NetId(1), Nm(200)).unwrap();
    assert!(validate_routes(&board(), &routes).iter().any(|v| v.kind == ViolationKind::Short));
}
```

- [ ] **Step 2: Run test and verify failure**

Run: `cargo test -p humming-router-engine validate`
Expected: FAIL because insertion/validation does not exist.

- [ ] **Step 3: Implement route insertion**

Convert path nodes into orthogonal segments and optional vias. Check every inserted item against fixed copper, pads, board edge, and net-class clearance before commit.

- [ ] **Step 4: Implement validation**

Return stable violations with item IDs, net IDs, severity, and descriptions. Do not mutate the board during validation.

- [ ] **Step 5: Run tests and verify green**

Run: `cargo test -p humming-router-engine validate`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add crates/router/algorithms/src/route_insert.rs crates/router/engine/src/validate.rs crates/router/engine/tests/validate.rs
git commit -m "feat(router): validate inserted routes exactly"
```

---

### Task 9: Deterministic engine pipeline

**Files:**
- Create: `crates/router/engine/Cargo.toml`
- Create: `crates/router/engine/src/{lib,pipeline,progress,publish}.rs`
- Test: `crates/router/engine/tests/pipeline.rs`

**Interfaces:**
- Produces:
  - `RoutingStage`, `RoutingProgress`, `RoutingCallbacks`.
  - `route(board, config, callbacks) -> Result<RoutingResult>`.
  - `write_staged_result(result, out_dir) -> Result<StagedArtifacts>`.
  - `publish_staged(staged, final_path) -> Result<()>`.

- [ ] **Step 1: Write failing pipeline tests**

```rust
#[test]
fn routes_all_connections_and_reports_metrics() {
    let mut callbacks = RecordingCallbacks::default();
    let result = route(&two_net_board(), &RouterConfig::default(), &mut callbacks).unwrap();
    assert!(result.unrouted.is_empty());
    assert_eq!(result.metrics.connections, 2);
    assert!(callbacks.stages.contains(&RoutingStage::Completed));
}

#[test]
fn cancellation_leaves_no_published_file() {
    let mut callbacks = CancelImmediately;
    let result = route(&board(), &RouterConfig::default(), &mut callbacks);
    assert!(matches!(result, Err(RouterError::Cancelled)));
    assert!(!out_dir().join("routed.kicad_pcb").exists());
}
```

- [ ] **Step 2: Run test and verify failure**

Run: `cargo test -p humming-router-engine pipeline`
Expected: FAIL because the pipeline does not exist.

- [ ] **Step 3: Implement pipeline**

Order nets deterministically, route connections with Task 7, insert with Task 8, update spatial indexes incrementally, and emit progress after each net/pass. Stop on completion, budget exhaustion, stagnation, or cancellation.

- [ ] **Step 4: Implement staging and atomic publish**

Write SES/JSON into a job-specific directory, verify expected artifacts, and rename into place. On failure, remove only the job staging directory.

- [ ] **Step 5: Run tests and verify green**

Run: `cargo test -p humming-router-engine`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add crates/router/engine
git commit -m "feat(router): add deterministic routing pipeline"
```

---

### Task 10: Native CLI and KiCad reference acceptance

**Files:**
- Modify: `crates/router/cli/src/main.rs`
- Create: `src/engine/router.ts`
- Test: `tests/native-router.test.ts`

**Interfaces:**
- Produces:
  - `humming-router route-native --dsn <path> --ses <path> --metrics <path>`.
  - `NativeRouter.route(pcbPath, outPath)` TypeScript adapter using the KiCad DSN/SES bridge.

- [ ] **Step 1: Write failing acceptance test**

```ts
test('native Rust router completes the reference board with zero DRC errors', { timeout: 180_000 }, async () => {
  const out = mkdtempSync(join(tmpdir(), 'humming-native-router-'));
  const routedPath = join(out, 'routed.kicad_pcb');
  const result = await new NativeRouter().route(referencePcb, routedPath);
  assert.equal(result.unrouted, 0);
  const drc = await new KicadEngine().drc(routedPath);
  assert.equal(drc.unconnected, 0);
  assert.equal(drc.errors, 0);
});
```

- [ ] **Step 2: Run test and verify failure**

Run: `node --test --experimental-strip-types tests/native-router.test.ts`
Expected: FAIL because `NativeRouter` and `route-native` do not exist.

- [ ] **Step 3: Implement CLI and TypeScript adapter**

Parse DSN, run the engine, write SES/metrics JSON, invoke the KiCad bridge, run DRC, and return structured results. Keep all paths server-owned.

- [ ] **Step 4: Verify determinism**

Run the reference route twice and compare SES/metrics hashes after normalizing timestamps.

- [ ] **Step 5: Run tests and verify green**

Run: `node --test --experimental-strip-types tests/native-router.test.ts`
Expected: PASS with 0 unconnected and 0 DRC errors.

- [ ] **Step 6: Commit**

```bash
git add crates/router/cli/src/main.rs src/engine/router.ts tests/native-router.test.ts
git commit -m "feat(router): complete native KiCad reference route"
```

---

### Task 11: Gridless expansion-room geometry

**Files:**
- Create: `crates/router/algorithms/src/expansion.rs`
- Test: `crates/router/algorithms/tests/expansion.rs`
- Create: `fixtures/router/expansion.dsn`

**Interfaces:**
- Produces:
  - `Room`, `Door`, `ExpansionSpace`.
  - `build_expansion_space(board, net) -> ExpansionSpace`.

- [ ] **Step 1: Write failing expansion tests**

```rust
#[test]
fn obstacles_create_separated_rooms_and_valid_doors() {
    let space = build_expansion_space(&board(), NetId(1));
    assert!(space.rooms.len() > 1);
    assert!(space.doors.iter().all(|door| door.clearance >= Nm(200)));
}

#[test]
fn door_graph_is_deterministic() {
    let first = build_expansion_space(&board(), NetId(1));
    let second = build_expansion_space(&board(), NetId(1));
    assert_eq!(first, second);
}
```

- [ ] **Step 2: Run test and verify failure**

Run: `cargo test -p humming-router-algorithms expansion`
Expected: FAIL because expansion geometry does not exist.

- [ ] **Step 3: Implement free-space decomposition**

Offset obstacles by required clearance, decompose free space into rooms, derive doors between adjacent rooms, and assign stable IDs. Reuse exact geometry predicates from Task 2.

- [ ] **Step 4: Run tests and verify green**

Run: `cargo test -p humming-router-algorithms expansion`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/router/algorithms/src/expansion.rs crates/router/algorithms/tests/expansion.rs
git commit -m "feat(router): add gridless expansion-space geometry"
```

---

### Task 12: Layer-aware costs and via assignment

**Files:**
- Create: `crates/router/algorithms/src/layers.rs`
- Test: `crates/router/algorithms/tests/layers.rs`
- Create: `fixtures/router/four-layer.dsn`

**Interfaces:**
- Produces:
  - `LayerCostModel`, `ViaCandidate`.
  - `layer_cost`, `via_cost`, `choose_via`.

- [ ] **Step 1: Write failing layer tests**

```rust
#[test]
fn same_layer_path_is_cheaper_than_unnecessary_via() {
    assert!(layer_cost(LayerId(0), 100, &model()) < layer_cost(LayerId(1), 100, &model()) + via_cost(&model()));
}

#[test]
fn via_choice_respects_padstack_and_clearance() {
    let via = choose_via(&board(), Point::new(Nm(0), Nm(0)), NetId(1)).unwrap();
    assert!(validate_routes(&board(), &[RouteItem::Via(via)]).is_empty());
}
```

- [ ] **Step 2: Run test and verify failure**

Run: `cargo test -p humming-router-algorithms layers`
Expected: FAIL because layer/via costing does not exist.

- [ ] **Step 3: Implement layer and via policy**

Add direction preference, layer change penalty, via count/drill/size constraints, and exact candidate validation. Keep tie-breaking deterministic.

- [ ] **Step 4: Run tests and verify green**

Run: `cargo test -p humming-router-algorithms layers`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/router/algorithms/src/layers.rs crates/router/algorithms/tests/layers.rs
git commit -m "feat(router): add layer-aware routing costs"
```

---

### Task 13: Rip-up, history, and anti-oscillation

**Files:**
- Create: `crates/router/algorithms/src/ripup.rs`
- Test: `crates/router/algorithms/tests/ripup.rs`

**Interfaces:**
- Produces:
  - `BoardHistory`, `RipupMemory`, `RipupDecision`.
  - `price_conflicts`, `select_ripups`, `apply_ripups`, `restore_history`.

- [ ] **Step 1: Write failing rip-up tests**

```rust
#[test]
fn conflict_prices_prioritize_blocking_unrouted_connections() {
    let decisions = price_conflicts(&board(), &[ConnectionId(1), ConnectionId(2)]);
    assert!(decisions[0].score >= decisions[1].score);
}

#[test]
fn repeated_ripup_is_penalized() {
    let mut memory = RipupMemory::default();
    memory.record(NetId(1), ConnectionId(1));
    assert!(memory.penalty(NetId(1), ConnectionId(1)) > 0);
}
```

- [ ] **Step 2: Run test and verify failure**

Run: `cargo test -p humming-router-algorithms ripup`
Expected: FAIL because rip-up state does not exist.

- [ ] **Step 3: Implement rip-up state**

Track per-net/per-connection rip-up counts, conflict prices, pass budgets, and immutable board snapshots. Restore history deterministically on rejected passes.

- [ ] **Step 4: Integrate a second routing pass**

When a connection fails, price blockers, select bounded rip-ups, restore history, and retry with an increased budget. Stop on stagnation.

- [ ] **Step 5: Run tests and verify green**

Run: `cargo test -p humming-router-algorithms ripup && cargo test -p humming-router-engine`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add crates/router/algorithms/src/ripup.rs crates/router/algorithms/tests/ripup.rs crates/router/engine/src/pipeline.rs
git commit -m "feat(router): add negotiated rip-up and history"
```

---

### Task 14: Route optimizer

**Files:**
- Create: `crates/router/algorithms/src/optimizer.rs`
- Test: `crates/router/algorithms/tests/optimizer.rs`

**Interfaces:**
- Produces:
  - `OptimizerConfig`, `OptimizerScore`, `optimize_routes`.

- [ ] **Step 1: Write failing optimizer tests**

```rust
#[test]
fn optimizer_removes_redundant_bend_without_regression() {
    let before = redundant_route();
    let after = optimize_routes(&board(), &before, &OptimizerConfig::default()).unwrap();
    assert!(after.len() <= before.len());
    assert!(validate_routes(&board(), &after).is_empty());
}

#[test]
fn optimizer_rejects_candidate_that_disconnects_net() {
    let candidate = disconnecting_candidate();
    assert!(optimize_routes(&board(), &[candidate], &OptimizerConfig::default()).is_err());
}
```

- [ ] **Step 2: Run test and verify failure**

Run: `cargo test -p humming-router-algorithms optimizer`
Expected: FAIL because optimizer does not exist.

- [ ] **Step 3: Implement local optimization**

Apply pull-tight, bend removal, via removal, and bounded local reroute. Score length, vias, bends, and conflict pressure. Accept only candidates that preserve connectivity and do not increase DRC violations.

- [ ] **Step 4: Run tests and verify green**

Run: `cargo test -p humming-router-algorithms optimizer`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/router/algorithms/src/optimizer.rs crates/router/algorithms/tests/optimizer.rs
git commit -m "feat(router): add non-regressing route optimization"
```

---

### Task 15: Multilayer acceptance suite

**Files:**
- Create: `tests/native-router-multilayer.test.ts`
- Create: `fixtures/router/multilayer/`
- Modify: `crates/router/cli/src/main.rs`

**Interfaces:**
- Consumes: Tasks 11–14.
- Produces: native route results for 2/4/6-layer synthetic boards with vias and fixed copper.

- [ ] **Step 1: Write failing multilayer tests**

```ts
for (const layers of [2, 4, 6]) {
  test(`native router completes ${layers}-layer board`, { timeout: 180_000 }, async () => {
    const result = await routeFixture(`multilayer-${layers}.dsn`);
    assert.equal(result.unrouted, 0);
    assert.equal(result.violations.filter(v => v.severity === 'error').length, 0);
    assert.ok(result.metrics.vias > 0);
  });
}
```

- [ ] **Step 2: Run test and verify failure**

Run: `node --test --experimental-strip-types tests/native-router-multilayer.test.ts`
Expected: FAIL until gridless/layer/rip-up/optimizer behavior is integrated.

- [ ] **Step 3: Implement missing integration behavior**

Use failures to connect expansion search, layer costs, rip-up, and optimizer into the pipeline. Do not weaken assertions.

- [ ] **Step 4: Run tests and verify green**

Run: `node --test --experimental-strip-types tests/native-router-multilayer.test.ts`
Expected: PASS for all layer counts.

- [ ] **Step 5: Commit**

```bash
git add tests/native-router-multilayer.test.ts fixtures/router/multilayer crates/router/cli/src/main.rs
git commit -m "test(router): accept multilayer native routing"
```

---

### Task 16: Complex fanout and escape

**Files:**
- Create: `crates/router/algorithms/src/fanout.rs`
- Test: `crates/router/algorithms/tests/fanout.rs`
- Create: `fixtures/router/bga-escape.dsn`

**Interfaces:**
- Produces:
  - `FanoutConfig`, `plan_fanout`, `insert_fanout`.

- [ ] **Step 1: Write failing fanout tests**

```rust
#[test]
fn bga_escape_assigns_stable_layers_and_vias() {
    let plan = plan_fanout(&bga_board(), &FanoutConfig::default()).unwrap();
    assert_eq!(plan.routes.len(), bga_board().pads.len());
    assert!(validate_routes(&bga_board(), &plan.routes).is_empty());
}
```

- [ ] **Step 2: Run test and verify failure**

Run: `cargo test -p humming-router-algorithms fanout`
Expected: FAIL because fanout does not exist.

- [ ] **Step 3: Implement escape routing**

Add deterministic pad ordering, orthogonal escape directions, layer selection, via placement, and clearance validation for fine-pitch SMD/BGA patterns.

- [ ] **Step 4: Run tests and verify green**

Run: `cargo test -p humming-router-algorithms fanout`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/router/algorithms/src/fanout.rs crates/router/algorithms/tests/fanout.rs fixtures/router/bga-escape.dsn
git commit -m "feat(router): add complex pad fanout and escape"
```

---

### Task 17: Differential pairs and meanders

**Files:**
- Create: `crates/router/algorithms/src/differential.rs`
- Test: `crates/router/algorithms/tests/differential.rs`
- Create: `fixtures/router/differential.dsn`

**Interfaces:**
- Produces:
  - `DiffPairRule`, `TuningRule`, `route_pair`, `tune_length`.

- [ ] **Step 1: Write failing differential tests**

```rust
#[test]
fn pair_routes_preserve_gap_and_length_tolerance() {
    let routes = route_pair(&board(), &DiffPairRule::default()).unwrap();
    assert!(validate_routes(&board(), &routes).is_empty());
    assert!(length_delta(&routes) <= Nm(100));
}

#[test]
fn meander_adds_length_without_new_violations() {
    let tuned = tune_length(&board(), &short_route(), Nm(500)).unwrap();
    assert!(route_length(&tuned) >= route_length(&short_route()) + Nm(500));
    assert!(validate_routes(&board(), &tuned).is_empty());
}
```

- [ ] **Step 2: Run test and verify failure**

Run: `cargo test -p humming-router-algorithms differential`
Expected: FAIL because pair/tuning logic does not exist.

- [ ] **Step 3: Implement coupled pair routing and tuning**

Route paired nets with shared corridor costs, enforce gap/skew rules, and add deterministic meanders only where clearance permits.

- [ ] **Step 4: Run tests and verify green**

Run: `cargo test -p humming-router-algorithms differential`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/router/algorithms/src/differential.rs crates/router/algorithms/tests/differential.rs fixtures/router/differential.dsn
git commit -m "feat(router): add differential pairs and meanders"
```

---

### Task 18: Zones, planes, and microvias

**Files:**
- Create: `crates/router/algorithms/src/zones.rs`
- Test: `crates/router/algorithms/tests/zones.rs`
- Create: `fixtures/router/zone-microvia.dsn`

**Interfaces:**
- Produces:
  - `Zone`, `PlaneRule`, `MicroviaRule`, `zone_obstacles`, `choose_microvia`.

- [ ] **Step 1: Write failing zone tests**

```rust
#[test]
fn signal_route_avoids_plane_keepout() {
    let space = build_expansion_space(&board_with_zone(), NetId(1));
    assert!(space.doors.iter().all(|door| !point_in_zone(door.position, &zone())));
}

#[test]
fn microvia_is_used_only_when_rule_allows_it() {
    assert!(choose_microvia(&board_without_microvia_rule(), Point::zero(), NetId(1)).is_none());
    assert!(choose_microvia(&board_with_microvia_rule(), Point::zero(), NetId(1)).is_some());
}
```

- [ ] **Step 2: Run test and verify failure**

Run: `cargo test -p humming-router-algorithms zones`
Expected: FAIL because zone/microvia logic does not exist.

- [ ] **Step 3: Implement zone and microvia policy**

Convert zones/planes into exact obstacles or connection targets, respect plane rules, and gate microvias on stackup/rule support.

- [ ] **Step 4: Run tests and verify green**

Run: `cargo test -p humming-router-algorithms zones`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add crates/router/algorithms/src/zones.rs crates/router/algorithms/tests/zones.rs fixtures/router/zone-microvia.dsn
git commit -m "feat(router): add zone and microvia support"
```

---

### Task 19: Benchmark corpus and quality gates

**Files:**
- Modify: `crates/router/cli/src/bin/bench.rs`
- Create: `tests/native-router-benchmark.test.ts`
- Create: `fixtures/router/benchmark/`
- Create: `docs/native-router-benchmarks.md`

**Interfaces:**
- Consumes: Native CLI and metrics from all prior tasks.
- Produces: stable benchmark JSON/Markdown reports and CI quality thresholds.

- [ ] **Step 1: Write failing benchmark tests**

```ts
test('native router benchmark emits complete metrics for every case', { timeout: 600_000 }, async () => {
  const report = await runBenchmark('fixtures/router/benchmark/cases.json');
  for (const item of report.cases) {
    assert.equal(typeof item.unrouted, 'number');
    assert.equal(typeof item.drcErrors, 'number');
    assert.equal(typeof item.traceLengthNm, 'number');
    assert.equal(typeof item.vias, 'number');
    assert.equal(typeof item.bends, 'number');
    assert.equal(typeof item.wallMs, 'number');
  }
});
```

- [ ] **Step 2: Run test and verify failure**

Run: `node --test --experimental-strip-types tests/native-router-benchmark.test.ts`
Expected: FAIL because the benchmark corpus/report schema is incomplete.

- [ ] **Step 3: Implement corpus and report**

Add a license-cleared subset of public boards plus synthetic cases. Record completion, DRC, length, vias, bends, score, wall/CPU time, memory, and allocations. Compare against a stored Java baseline where licensing permits.

- [ ] **Step 4: Define CI gates**

Require 100% completion on the product acceptance set, zero new DRC errors, deterministic output, and no regression beyond approved thresholds on the Tier-A subset.

- [ ] **Step 5: Run tests and verify green**

Run: `node --test --experimental-strip-types tests/native-router-benchmark.test.ts`
Expected: PASS and a generated report.

- [ ] **Step 6: Commit**

```bash
git add crates/router/cli/src/bin/bench.rs tests/native-router-benchmark.test.ts fixtures/router/benchmark docs/native-router-benchmarks.md
git commit -m "test(router): add benchmark corpus and quality gates"
```

---

### Task 20: Performance tuning

**Files:**
- Modify: `crates/router/geometry/src/spatial.rs`
- Modify: `crates/router/algorithms/src/{astar,expansion,ripup,optimizer}.rs`
- Modify: `crates/router/engine/src/pipeline.rs`
- Create: `benches/router.rs`

**Interfaces:**
- Produces: benchmarked improvements without semantic or determinism regressions.

- [ ] **Step 1: Capture baseline**

Run: `cargo bench -p humming-router-engine --bench router`
Save wall time, CPU time, peak memory, allocations, completion, and DRC metrics.

- [ ] **Step 2: Write regression tests**

Add tests for stable spatial query order, deterministic A* tie-breaking, bounded history memory, and optimizer candidate equivalence.

- [ ] **Step 3: Optimize hot paths**

Prioritize incremental spatial updates, reduced allocation in search expansion, compact room/door storage, bounded rip-up history, and avoiding full-board copies.

- [ ] **Step 4: Verify no quality regression**

Run the full benchmark corpus and compare completion/DRC/length/via/bend metrics to baseline. Reject changes that improve speed by worsening agreed quality gates.

- [ ] **Step 5: Commit**

```bash
git add crates/router benches/router.rs
git commit -m "perf(router): tune search and spatial indexes"
```

---

### Task 21: Product cutover and Java removal

**Files:**
- Modify: `crates/engine/src/autoroute.rs`
- Modify: `crates/engine/src/main.rs`
- Modify: `src/engine/autoroute.ts`
- Modify: `src/server/jobs.ts`
- Modify: `crates/engine/src/paths.rs`
- Remove: `tools/freerouting-1.9.0.jar`
- Remove: Freerouting-specific tests/configuration after native parity passes.
- Test: existing `tests/autoroute.test.ts`, `tests/pipeline.test.ts`, `tests/native-router*.test.ts`

**Interfaces:**
- Produces: the existing `route` command backed by the native Rust router with no Java process.

- [ ] **Step 1: Add cutover acceptance test**

Extend the existing pipeline acceptance suite to require native engine metrics and assert that no Java executable is invoked. Keep existing assertions unchanged.

- [ ] **Step 2: Run test and verify failure**

Run: `npm test`
Expected: FAIL because `route` still invokes Java.

- [ ] **Step 3: Switch engine route implementation**

Invoke the native DSN→Rust→SES pipeline from `autoroute.rs`. Preserve the existing `RouteResult` shape and add native metrics as optional additive fields.

- [ ] **Step 4: Remove Java dependency**

Delete the Freerouting jar, Java path discovery, deterministic Java argument helper, and related documentation after all native tests pass.

- [ ] **Step 5: Verify clean environment**

Run `npm run test:all`, `npm run web:build`, clippy, and audit with `FREEROUTING_JAR` unset and Java unavailable to the engine.

- [ ] **Step 6: Commit**

```bash
git add crates/engine src/engine src/server/jobs.ts tests
git commit -m "feat(router): cut product routing to native Rust"
```

---

### Task 22: Documentation and release verification

**Files:**
- Create: `docs/native-router.md`
- Modify: `README.md`
- Modify: `apps/web/README.md`
- Create: `artifacts/native-router/`
- Test: full automated and browser verification commands.

**Interfaces:**
- Produces: operator documentation, benchmark evidence, browser proof, and release-ready native router.

- [ ] **Step 1: Document architecture and operations**

Document supported DSN/SES constructs, configuration, progress/cancellation, metrics, benchmark interpretation, failure codes, staging/atomic publish, and KiCad requirements.

- [ ] **Step 2: Run final automated gate**

```bash
npm run test:all
npm run web:build
cargo clippy --workspace --all-targets -- -D warnings
npm audit --omit=dev
```

Expected: all pass.

- [ ] **Step 3: Run browser acceptance**

Open `/editor/reference`, run native build/route, verify progress stages, DRC 0, preview refresh, and manufacturing downloads. Confirm no Java process is started.

- [ ] **Step 4: Capture evidence**

Save benchmark reports, desktop/narrow screenshots, and process logs under `artifacts/native-router/`.

- [ ] **Step 5: Commit**

```bash
git add docs README.md apps/web/README.md artifacts/native-router
git commit -m "docs(router): verify native routing release"
```

---

## Self-Review

- The plan covers every approved spec section: exact types, geometry, DSN/SES, KiCad bridge, ratsnest, gridless search, rip-up, optimizer, advanced routing, benchmarks, cutover, and documentation.
- Every phase ends with a working, testable deliverable.
- The Java dependency remains only until the explicit parity cutover task.
- No task relies on copying GPL Java source.
- Determinism, exact geometry, atomic publication, and explicit failures are enforced throughout.
- Existing product acceptance tests remain unchanged until cutover, then continue to guard the native path.
