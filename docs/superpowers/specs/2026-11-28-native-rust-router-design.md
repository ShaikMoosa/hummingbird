# Native Rust Router Design

**Date:** 2026-11-28
**Status:** Approved in chat; awaiting written-spec review
**Owner:** HummingPCB

## Goal

Build an independent, Rust-native, engine-only PCB autorouter embedded in HummingPCB with full Freerouting behavioral parity. KiCad files remain the product source of truth, while native Specctra DSN/SES support removes the external Java routing application from the product pipeline.

## Approved Decisions

- Target full routing-engine parity, not a standalone desktop GUI.
- Implement independently in Rust; do not copy or translate GPL Java source.
- Use a ground-up modular Rust workspace rather than wrapping a generic pathfinding crate.
- Preserve exact manufacturing coordinates with integer/fixed-point geometry.
- Keep routing passes single-threaded and deterministic.
- Stage and atomically publish outputs only after validation.
- Retain the current Java-backed route path only until native parity acceptance passes, then remove it.

## Scope

### In Scope

- Rigid multilayer boards with exact geometry, padstacks, through-vias and microvias where supported, SMD/THT pads, nets, net classes, board outlines, keepouts, fixed copper, and pre-existing routes.
- Ratsnest construction, net ordering, fanout/escape, batch routing, layer assignment, via strategy, rip-up/reroute, congestion resolution, route optimization, and bounded DRC repair.
- Width, clearance, board-edge, solder-mask, connectivity, and net-class constraints with explicit violation reporting.
- Native Specctra DSN/SES readers and writers plus a versioned KiCad JSON bridge for incremental editor operations.
- Incremental route and rip-up APIs, stop/resume, cancellation, progress events, deterministic job execution, and reproducibility metadata.
- Differential pairs, length tuning/meanders, plane/zone awareness, complex pad escape, and benchmark-grade performance as full-parity phases.

### Out of Scope

- A standalone Rust desktop GUI.
- Replacing KiCad DRC, schematic editing, placement, or fabrication exporters.
- Copying or translating Freerouting Java source.
- Supporting proprietary or undocumented file dialects through silent best-effort guesses.

## Success Contract

A native routing run is successful only when:

1. Every requested connection is routed.
2. No new internal geometry or rule violations are introduced.
3. KiCad re-import reports zero new DRC errors; clean inputs remain at zero total errors.
4. Output is deterministic for identical input, configuration, and engine version.
5. Results include routed percentage, pass count, rip-ups, trace length, vias, bends, violations, runtime, memory, and reproducibility metadata.
6. Output is staged and atomically published.

Benchmark reporting must include completion rate, DRC count, trace length, vias, bends, router/optimizer score, wall time, CPU time, peak memory, and allocations.

## Workspace Architecture

### `humming-router-types`

Owns exact units, stable IDs, board and rule models, configuration, progress events, results, and typed errors.

Key public types:

```rust
pub struct RoutingBoard {
    pub units: Units,
    pub layers: Vec<Layer>,
    pub outline: BoardOutline,
    pub pads: Vec<Pad>,
    pub nets: Vec<Net>,
    pub classes: Vec<NetClass>,
    pub vias: Vec<ViaStack>,
    pub keepouts: Vec<Keepout>,
    pub fixed_copper: Vec<CopperItem>,
    pub existing_routes: Vec<RouteItem>,
}

pub struct RouterConfig {
    pub passes: u32,
    pub ripup_budget: RipupBudget,
    pub optimization: OptimizerConfig,
    pub seed: u64,
    pub stop_policy: StopPolicy,
}

pub struct RoutingResult {
    pub routes: Vec<RouteItem>,
    pub unrouted: Vec<ConnectionId>,
    pub violations: Vec<Violation>,
    pub metrics: RoutingMetrics,
    pub reproducibility: Reproducibility,
}
```

### `humming-router-geometry`

Owns fixed-point coordinates, shapes, board boundaries, pad/trace/via collision, distance and clearance predicates, spatial indexes, and geometry normalization.

Invariants:

- All manufacturing coordinates are integers in nanometres or a fixed sub-nanometre scale; no routing decision uses `f64` manufacturing coordinates.
- Floating-point values may be used only for scoring or heuristic ordering after geometry decisions are made.
- Geometry operations are total and deterministic for valid board models.
- Spatial indexes return stable ordering for equal keys.

### `humming-router-io`

Owns native Specctra DSN/SES parsing and writing and the versioned KiCad JSON bridge.

Required DSN coverage:

- Parser directives, quoted strings, resolution, and units.
- Signal and non-signal layer definitions.
- Board boundaries and keepouts.
- Component placement and library images.
- Padstacks for SMD, THT, and vias.
- Networks, net classes, widths, clearances, and via rules.
- Existing wires, vias, and route types.

Required SES coverage:

- Placement, padstacks, networks, and classes.
- Existing and newly generated wires and vias.
- Stable round-trip of supported board models.

Unsupported constructs return `UnsupportedDialect` with the exact construct and source location.

### `humming-router-algorithms`

Owns ratsnest construction, fanout, search, layer/via assignment, rip-up memory, congestion resolution, and optimization.

The crate depends on geometry and types, not on file formats or product APIs.

### `humming-router-engine`

Owns the routing pipeline, pass budgets, history, DRC repair, cancellation, progress, deterministic transitions, and atomic artifact publication.

Public API:

```rust
pub fn route(
    board: &RoutingBoard,
    config: &RouterConfig,
    callbacks: &mut dyn RoutingCallbacks,
) -> Result<RoutingResult>;
```

```rust
pub trait RoutingCallbacks {
    fn on_stage(&mut self, stage: RoutingStage);
    fn on_progress(&mut self, progress: &RoutingProgress);
    fn should_cancel(&self) -> bool;
}
```

### `humming-router-cli`

Owns the stable CLI, JSON output, benchmark runner, and future service integration.

Development command:

```bash
humming-router route-native --pcb board.kicad_pcb --out routed.kicad_pcb --format json
```

At parity cutover, HummingPCB's existing engine route command invokes the native router and the Java/Freerouting path is removed.

## Data Flow

### Batch Routing

1. KiCad Python exports DSN from the authoritative `.kicad_pcb`.
2. Rust parses DSN into `RoutingBoard`.
3. Rust runs the routing pipeline.
4. Rust writes SES plus metrics and reproducibility JSON.
5. KiCad Python imports SES into a staged `.kicad_pcb`.
6. KiCad DRC validates the staged board.
7. HummingPCB atomically publishes the staged board or enters a bounded repair pass.

### Incremental Editor Routing

1. KiCad bridge exports a versioned JSON delta containing pads, nets, rules, fixed copper, and existing routes.
2. Rust routes only the requested connections.
3. Rust returns route and rip-up operations.
4. KiCad bridge applies operations to a staged board.
5. KiCad DRC validates before the editor receives a committed change.

The JSON bridge is an adapter, not a second source of truth.

## Routing Pipeline

### 1. Preflight and Normalization

- Validate units, layer stack, padstacks, net references, class rules, outline closure, and via definitions.
- Normalize pad and copper shapes into exact geometry.
- Build immutable spatial indexes.
- Snapshot input hash and configuration.

### 2. Ratsnest Construction

- Generate Delaunay candidate edges between pads on each net.
- Rank candidates by Manhattan length and constraint pressure.
- Union connected components with a Kruskal-style minimum spanning forest.
- Emit stable connection IDs and candidate ordering.

### 3. Net Ordering and Fanout

- Score nets by pin count, escape difficulty, length, class priority, and boundary proximity.
- Route constrained and high-fanout nets first.
- Perform SMD/BGA escape and layer selection before general routing.

### 4. Gridless Maze Search

- Expand free-space rooms and doors around obstacles.
- Use best-first/A* search with directional, bend, via, congestion, and rip-up costs.
- Use a layer-aware destination lower bound.
- Backtrack successful paths and insert traces/vias only after exact clearance validation.

A rectilinear visibility/Hanan-style search may be used in the two-layer MVP, but it is not the full-parity end state.

### 5. Negotiated Congestion and Rip-up

- Price copper that blocks unrouted connections.
- Increase rip-up budgets across passes.
- Retain board history for rollback.
- Track rip-up memory to prevent repeated net oscillation.
- Stop on completion, configured budget exhaustion, stagnation, or cancellation.

### 6. Optimization

- Pull traces tight.
- Remove unnecessary bends and vias.
- Shove or locally reroute connections where safe.
- Accept a candidate only if connectivity is preserved, DRC count does not regress, and optimizer score improves.

### 7. Validation and Repair

- Run exact internal connectivity and geometry checks.
- Export SES and re-import through KiCad.
- Run KiCad DRC.
- Perform bounded repair passes when violations are repairable.
- Return explicit unrouted connections and violations when the stop policy ends without completion.

### 8. Atomic Publication

- Write all artifacts to a job-specific staging directory.
- Verify expected files and hashes.
- Rename staged outputs into place only after validation.

## Determinism and Concurrency

- Routing passes are single-threaded.
- Candidate ordering uses stable IDs and a configured seed.
- Equal-cost search nodes use a deterministic tie-breaker.
- Optimizer parallelism, if introduced, uses private candidate boards and deterministic result selection.
- Reproducibility metadata includes input hash, configuration hash, engine version, seed, and output hash.
- Cancellation checks occur at stage, pass, net, and search-expansion boundaries.

## Error Model

Typed error categories:

- `ParseError`
- `UnsupportedDialect`
- `InvalidBoard`
- `InvalidRules`
- `GeometryError`
- `RoutingStopped`
- `Cancelled`
- `ValidationFailed`
- `IoError`

Rules:

- No silent fallback for unsupported constructs.
- No partial board publication.
- Errors include stable codes and human-readable context.
- A best-effort result is explicitly marked and never reported as completed.

## KiCad and Editor Integration

- Existing editor job stages remain `building`, `routing`, `verifying`, and terminal states.
- Native metrics extend job results without changing browser-supplied inputs.
- The browser never provides filesystem paths or router-specific executable arguments.
- The server resolves fixed project paths and staged output directories.
- The native router is invoked through the Rust engine binary, not directly from the browser.

## Verification Strategy

### Unit and Property Tests

- Fixed-point geometry and clearance predicates.
- Parser round-trips for every supported DSN/SES construct.
- Stable spatial-index ordering.
- Connectivity and minimum-spanning-forest correctness.
- Search cost and tie-break determinism.
- Rip-up history and anti-oscillation behavior.
- Cancellation at each supported boundary.
- Atomic publication and failure cleanup.

### Golden Fixtures

- Synthetic two-layer board with multiple nets and mixed pad types.
- Four-layer board with vias and fixed copper.
- Keepout and board-edge cases.
- Existing route import and rip-up.
- Net-class width and clearance variations.
- Quoted DSN tokens and unsupported-dialect errors.

### KiCad Round-Trip Tests

- Native SES imports successfully.
- All nets are connected.
- KiCad DRC reports zero new errors.
- Gerber and SVG exports open successfully.
- The ATtiny85 reference board remains DRC-clean.

### Benchmark Harness

- Use public Freerouting benchmark boards only when fixture licensing permits.
- Record completion, DRC, length, vias, bends, score, wall/CPU time, memory, and allocations.
- Compare native and Java-backed baselines on identical inputs.
- Publish per-board and aggregate results.

## Delivery Phases

### Phase 1: Foundation

Deliver:

- Workspace and public types.
- Exact geometry and spatial indexes.
- DSN/SES parser and writer for the supported subset.
- Synthetic fixtures and benchmark harness.

Exit criteria:

- Round-trip tests pass.
- Geometry property tests pass.
- Benchmark runner emits stable JSON.

### Phase 2: Native Two-Layer MVP

Deliver:

- Ratsnest and deterministic net ordering.
- Rectilinear/visibility search.
- SES output and KiCad re-import.
- Internal validation and atomic publication.

Exit criteria:

- Two-pad fixture and ATtiny85 reference route completely.
- KiCad DRC reports zero errors and zero unconnected nets.
- Repeated runs produce identical output hashes.

### Phase 3: Gridless and Multilayer Parity

Deliver:

- Expansion-room/door search.
- Layer-aware costs and via assignment.
- Rip-up/reroute and congestion memory.
- Pull-tight, via reduction, and local reroute optimization.

Exit criteria:

- Four-layer synthetic suite routes completely.
- Public Tier-A subset meets agreed completion and DRC gates.
- No deterministic regressions.

### Phase 4: Advanced Routing Parity

Deliver:

- Complex SMD/BGA escape.
- Differential and constrained routing.
- Length tuning/meanders.
- Plane/zone awareness and microvias where supported by the board model.

Exit criteria:

- Feature-specific fixtures pass.
- KiCad round-trip remains clean.
- Metrics are reported for every advanced feature.

### Phase 5: Benchmark Parity and Cutover

Deliver:

- Benchmark-quality tuning.
- Product pipeline cutover to native routing.
- Removal of Java/Freerouting runtime dependency.
- Documentation and operational runbooks.

Exit criteria:

- Agreed benchmark gates pass.
- Product acceptance boards remain DRC-clean.
- Clean-environment build no longer requires Java or Freerouting.
- Existing editor/engine tests remain green.

## Risks and Mitigations

- **Full parity is larger than a typical router MVP.** Mitigate with phase gates and benchmark-driven scope tracking; do not label early phases as parity.
- **Gridless geometry is complex.** Keep exact geometry and spatial indexing independently testable before implementing search.
- **DRC-clean does not guarantee manufacturability.** Use KiCad DRC plus fab-export validation and public benchmark boards.
- **Optimization can regress routing.** Accept only candidates that preserve connectivity and improve the configured score.
- **File dialects vary.** Fail explicitly on unsupported constructs and expand coverage through golden fixtures.
- **Performance may lag Java.** Measure every phase and optimize spatial indexes, incremental collision checks, and search expansion before adding parallelism.

## Research References

- Freerouting architecture: https://github.com/freerouting/freerouting/blob/master/docs/architecture.md
- Headless engine: https://github.com/freerouting/freerouting/blob/master/src/main/java/app/freerouting/core/facade/FreeroutingHeadlessEngine.java
- Maze search: https://github.com/freerouting/freerouting/blob/master/src/main/java/app/freerouting/autoroute/maze/MazeSearchEngine.java
- Rip-up memory: https://github.com/freerouting/freerouting/blob/master/src/main/java/app/freerouting/autoroute/pipeline/RipupMemory.java
- Batch optimizer: https://github.com/freerouting/freerouting/blob/master/src/main/java/app/freerouting/autoroute/pipeline/BatchOptimizer.java
- DSN reader: https://github.com/freerouting/freerouting/blob/master/src/main/java/app/freerouting/io/specctra/DsnReader.java
- SES writer: https://github.com/freerouting/freerouting/blob/master/src/main/java/app/freerouting/io/specctra/SesWriter.java
- Benchmark corpus: https://github.com/freerouting/freerouting/blob/master/scripts/benchmark/fixtures/PCBench/catalog.json
- Published benchmarks: https://github.com/freerouting/freerouting/blob/master/website/benchmarks.html
