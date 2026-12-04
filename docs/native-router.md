# Native Rust Router

HummingPCB's product router is an independent Rust implementation embedded in `humming-engine`. It converts KiCad boards to Specctra DSN with KiCad's Python API, routes in-process, writes SES, imports the session into KiCad, and requires clean KiCad DRC before publishing the routed board. Java and Freerouting are not runtime dependencies.

## Requirements

- Rust 1.85 or newer; the release evidence uses Rust 1.100.
- Node.js 22 or newer for the TypeScript engine clients and test harness.
- KiCad 10 is the verified target. `kicad-cli` and KiCad's bundled Python with `pcbnew` are required.
- `KICAD_CLI` and `KICAD_PYTHON` can override executable discovery.
- No Java installation, `JAVA_HOME`, Freerouting JAR, or `FREEROUTING_JAR` setting is used.

Build the two command-line tools:

```bash
npm run engine:build
npm run router:build
```

## Product route command

```bash
target/release/humming-engine route \
  --pcb input.kicad_pcb \
  --out output.kicad_pcb
```

The JSON response preserves the existing fields:

```json
{
  "unconnected": 0,
  "errors": 0,
  "routedPath": "output.kicad_pcb",
  "metrics": {
    "connections": 42,
    "routed": 42,
    "unrouted": 0,
    "routedPercentage": 100,
    "passes": 1,
    "ripups": 0,
    "traceLength": 462516000,
    "vias": 16,
    "bends": 83,
    "wallMs": 1234
  },
  "reproducibility": {
    "inputHash": "...",
    "configHash": "...",
    "engineVersion": "0.1.0",
    "outputHash": "..."
  }
}
```

`wallMs` measures the native routing call. CPU time, peak heap, and allocation counts are omitted when unavailable rather than reported as placeholders. `outputHash` is computed from the emitted SES.

Publication policy:

1. Export DSN and parse it into the native board model.
2. Require zero unrouted connections and zero error-severity native violations.
3. Write SES and import it into a staged KiCad board.
4. Require zero KiCad DRC errors and zero unconnected nets.
5. Copy to a temporary file beside the destination and atomically rename it over the destination.

A failed route does not replace a previously good output.

## Native router CLI

```bash
target/release/humming-router inspect --dsn board.dsn
target/release/humming-router route-native --dsn board.dsn --out output-directory
target/release/humming-router bench --cases fixtures/router/benchmark/cases.json --out report.json
```

`route-native` writes `routed.ses` and `routing-result.json`. It is a lower-level diagnostic command: it does not run KiCad DRC and can publish partial or violating native results for inspection. Use the product `humming-engine route` command when a clean manufacturable board is required.

The CLI currently exposes default configuration and silent callbacks only. It does not expose custom configuration or cancellation flags; embedders use the Rust API for those controls.

## Supported DSN/SES surface

### DSN input

Supported constructs include:

- `parser`, `resolution`, and `unit` directives.
- Units: nanometres, micrometres, millimetres, and inches.
- Signal, power, mixed, and non-signal layer declarations.
- Orthogonal boundary paths and closed orthogonal zone contours.
- KiCad-style via names with explicit layer lists/ranges.
- Width and clearance rules.
- Front/back placements and right-angle rotations.
- Images, pins, and circle/rect padstacks.
- Centered zero-length round `path` pads, which map to circular pads.
- Networks, classes, and `use_via`.
- Existing wires and vias, including protected copper.
- Plane rules and adjacent-layer microvia rules.

Generated routes are orthogonal. Each connection is routed on one signal layer, with endpoint vias when layer changes are required.

### Explicit limitations

The parser returns `UnsupportedDialect` or `InvalidBoard` for unsupported input rather than guessing. Important limits include:

- Non-degenerate, offset, diagonal, or multi-point capsule pad paths are rejected. Only centered zero-length round path pads are accepted.
- Oval, rounded-rectangle, polygon, and other pad geometry is not supported by the DSN padstack parser.
- Zone arcs, diagonal zone segments, and non-orthogonal zone contours are rejected.
- DSN keepouts, fixed-copper objects, differential-pair rules, and tuning rules are not imported.
- Unknown root, structure, library, placement, and wiring forms are rejected.
- DSN error locations identify the dialect/construct but are not generally source-line precise.

The SES writer emits placements, padstack `library_out`, `network_out`, wires, and vias. The SES reader handles resolution, padstack names, and routes. It is a routing-session interchange format, not a lossless full-board serialization format; classes, keepouts, and fixed copper do not round-trip through SES.

## Configuration

`RouterConfig` defaults:

| Field | Default |
| --- | --- |
| `passes` | `3` |
| `ripup_budget.initial` | `4` |
| `ripup_budget.per_pass` | `4` |
| `ripup_budget.maximum` | `16` |
| `optimization.enabled` | `true` |
| `optimization.max_passes` | `2` |
| `stop_policy` | `CompleteOrBudget` |

The engine always runs at least one pass. It stops when the best result is complete and error-free, or after two consecutive non-improving passes. The rip-up budget for pass `n` is `min(maximum, initial + per_pass * (n - 1))`.

The optimizer runs only for complete, error-free routes. It accepts a candidate only when the lexicographic length/via/bend/conflict score improves without increasing conflict pressure, and it preserves fixed copper and connectivity.

`stop_policy` decides publication: under `CompleteOrBudget` (the default) a result with unrouted connections or error violations is refused and nothing is published, and `humming-router route-native` exits non-zero; `BestEffort` publishes whatever the router reached. There is no `seed`: routing uses no randomness and is deterministic for identical board input and engine version.

A pass spends at most six search steps per connection. Rip-up requeues connections, so a pass that keeps trading the same conflicts stops at that cap; the connections still queued stay unrouted and the result carries a `Warning` violation naming the pass and how many were left.

## Progress and cancellation

Embedders implement `RoutingCallbacks`:

- `on_stage(stage)`
- `on_progress(progress)`
- `should_cancel()`

Stages are `Preflight`, `Ratsnest`, `Routing`, `Validating`, and `Completed`. Progress includes the stage, pass, optional net, routed/total counts, and violation count.

Cancellation is checked before routing, at queued-connection boundaries, during congestion aggregation, and during optimizer candidate/pass evaluation. A cancelled run returns `RouterError::Cancelled`. Cancellation is not checked inside the inner A* loop, so a single search completes before the next checkpoint.

## Metrics and reproducibility

Core metrics include:

- `connections`, `routed`, `unrouted`, `routedPercentage`
- `passes`, `ripups`
- `traceLength`, `vias`, `bends`
- `wallMs`, `cpuMs`, `peakMemoryBytes`, `allocations`

Core `cpuMs` currently mirrors wall time and core memory/allocation fields are zero. Use the benchmark harness for measured process CPU time, allocator counts, and heap high-water data; the product wrapper omits unavailable resource fields.

Reproducibility metadata contains input/config hashes, engine version, and output hash. Hashes use deterministic FNV-1a. The benchmark harness separately compares complete quality and route hashes across repeated runs.

## Failure codes

`RouterError` variants:

- `Parse`: malformed S-expression input.
- `UnsupportedDialect`: unsupported construct or pad/route shape.
- `InvalidBoard`: inconsistent IDs, references, layers, or board structure.
- `InvalidRules`: invalid widths, clearances, stackups, via spans, or rule values.
- `Geometry`: invalid or overflowing geometry.
- `Stopped`: no usable routing pass.
- `Cancelled`: cooperative cancellation.
- `Validation`: failed input/output validation.
- `NotImplemented`: reserved unsupported behavior.
- `Io`: filesystem or process I/O failure.

Product routing converts native failures, SES import failures, and DRC failures into command errors. No failed candidate is published as a successful routed board.

## Benchmarks and quality gates

The benchmark corpus is project-original and contains no third-party board binaries or MIT notices.

```bash
ROUTER_BENCH_OUT=target/benchmark-cargo.json \
  cargo bench -p humming-router-engine --bench router

target/release/humming-router bench \
  --cases fixtures/router/benchmark/cases.json \
  --out target/benchmark-cli.json

node benches/compare.mjs \
  benches/baseline-cargo.json target/benchmark-cargo.json \
  benches/baseline-cli.json target/benchmark-cli.json
```

The Cargo harness defaults to five measured iterations after a warm-up and records microseconds. `ROUTER_BENCH_ITERS` overrides the iteration count.

Benchmark quality score, lower is better:

```text
unrouted * 1,000,000,000,000
+ drcErrors * 100,000,000,000
+ traceLengthNm
+ vias * 1,000,000
+ bends * 100,000
```

Here `drcErrors` means native error-severity violations, not KiCad DRC. Product acceptance requires 100% completion and zero native errors. Tier-A permits at most 5% trace-length/score regression and 10% via/bend regression, with no worsening completion or DRC. Determinism comparisons exclude timing and memory fields.

See `docs/native-router-benchmarks.md` for the stored quality baseline and threshold policy.

## Release verification

Run the complete gate:

```bash
npm run test:all
cargo test --workspace
npm run web:build
cargo clippy --workspace --all-targets -- -D warnings
npm audit --omit=dev
```

Then run the benchmark quality gate:

```bash
ROUTER_BENCH_OUT=target/benchmark-cargo.json \
  cargo bench -p humming-router-engine --bench router
target/release/humming-router bench \
  --cases fixtures/router/benchmark/cases.json \
  --out target/benchmark-cli.json
node benches/compare.mjs \
  benches/baseline-cargo.json target/benchmark-cargo.json \
  benches/baseline-cli.json target/benchmark-cli.json
```

Live editor acceptance uses `http://localhost:3000/editor/reference`. Verify native build/route progress, DRC 0, PCB preview refresh, manufacturing downloads, and narrow-viewport layout. Release screenshots, benchmark reports, and process evidence are stored under [`artifacts/native-router/`](../artifacts/native-router/); see [`release-evidence.md`](../artifacts/native-router/release-evidence.md) for the gate summary.
