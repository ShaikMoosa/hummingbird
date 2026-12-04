# Native Router Benchmarks

The native benchmark corpus measures routing quality, determinism, and resource use without invoking Java or Freerouting. CI fails when the product acceptance set drops below 100% completion, gains a DRC error, produces nondeterministic output, or regresses beyond the stored Tier-A thresholds.

## Run

```bash
npm run router:build
target/release/humming-router bench \
  --cases fixtures/router/benchmark/cases.json \
  --out target/benchmark-report.json
node --test --experimental-strip-types tests/native-router-benchmark.test.ts
```

On Windows the binary is `target/release/humming-router.exe`.

Regenerate Tier-A quality baselines only after an intentional, reviewed routing-quality change:

```bash
target/release/humming-router bench \
  --cases fixtures/router/benchmark/cases.json \
  --out target/benchmark-report.json \
  --update-baseline
```

Baseline updates are refused when any case fails to parse/route, has unrouted connections, has DRC errors, or is nondeterministic. The command writes the report even when a gate fails, then exits nonzero so CI can expose the regression.

## Corpus

| Case | Set | Source | License |
| --- | --- | --- | --- |
| `attiny85` | Product | Generated from `fixtures/reference-plan.json` | Project-original |
| `multilayer-2` | Product, Tier-A | `fixtures/router/multilayer/multilayer-2.dsn` | Project-original |
| `multilayer-4` | Product | `fixtures/router/multilayer/multilayer-4.dsn` | Project-original |
| `multilayer-6` | Product | `fixtures/router/multilayer/multilayer-6.dsn` | Project-original |
| `bga-escape` | Product | `fixtures/router/bga-escape.dsn` | Project-original |
| `differential` | Product | `fixtures/router/differential.dsn` | Project-original |
| `zone-microvia` | Product | `fixtures/router/zone-microvia.dsn` | Project-original |
| `two-layer` | Tier-A | `fixtures/router/two-layer.dsn` | Project-original |
| `four-layer` | Tier-A | `fixtures/router/four-layer.dsn` | Project-original |
| `obstacles` | Tier-A | `fixtures/router/obstacles.dsn` | Project-original |
| `ratsnest` | Tier-A | `fixtures/router/ratsnest.dsn` | Project-original |
| `tier-a-crossing` | Tier-A | `fixtures/router/benchmark/tier-a-crossing.dsn` | Project-original |

The corpus contains project-original synthetic boards only. No third-party board files or license notices are published. Public PCBench candidates were evaluated but excluded from the checked-in corpus.

No Java/Freerouting output baseline is stored, and the product no longer ships or invokes that runtime. The available catalog reference metrics are not a license-cleared, semantics-matched routed-output baseline. Native quality baselines are therefore the gate source of truth.

## Stored Tier-A quality baseline

| Case | Unrouted | DRC errors | Length (nm) | Vias | Bends | Score |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `four-layer` | 0 | 0 | 4,000,000 | 0 | 0 | 4,000,000 |
| `multilayer-2` | 0 | 0 | 4,802,000 | 2 | 2 | 7,002,000 |
| `obstacles` | 0 | 0 | 2,000,000 | 0 | 0 | 2,000,000 |
| `tier-a-crossing` | 0 | 0 | 19,602,000 | 0 | 2 | 19,802,000 |
| `ratsnest` | 0 | 0 | 18,000,000 | 0 | 2 | 18,200,000 |
| `two-layer` | 0 | 0 | 0 | 0 | 0 | 0 |

`two-layer`'s wiring already joins both of its nets, so the ratsnest asks for no connection and the router
adds no copper; its baseline of zero checks exactly that. Before SMO-148 the ratsnest ignored existing copper
and the case re-routed both nets over their own tracks (23.2 mm, 4 bends). `tier-a-crossing`'s baseline moved
from 18.0 mm to 19.6 mm in SMO-142: the old straight route shorted through a pad on no net.

## Metrics

Every case emits the following numeric fields, including error cases. Error records use zero sentinels for unavailable quality metrics, preserve resource measurements when routing started, and leave quality/output hashes empty; `status: "error"` marks those metrics invalid:

- `connections`, `routed`, `unrouted`, `routedPercentage`
- `drcErrors`, `traceLengthNm`, `vias`, `bends`, `score`
- `passes`, `ripups`
- `wallMs`, `cpuMs`, `peakMemoryBytes`, `allocations`

The deterministic quality score is:

```text
score = unrouted * 1,000,000,000,000
      + drcErrors * 100,000,000,000
      + traceLengthNm
      + vias * 1,000,000
      + bends * 100,000
```

Lower is better. Completion and DRC weights dominate normal board-scale length, via, and bend differences.

Resource fields are measured around the first routing pass:

- `wallMs`: monotonic elapsed time.
- `cpuMs`: process CPU time on Windows and Linux; wall time is the documented fallback on other platforms.
- `allocations`: allocator calls during routing, including reallocations.
- `peakMemoryBytes`: incremental allocator-tracked heap high-water mark above the pre-routing live heap.

Each successful case is routed a second time. `deterministic` requires identical quality metrics and an identical hash of routes, unrouted IDs, and violations. Timing and memory fields are intentionally excluded from determinism comparisons.

## Quality gates

`fixtures/router/benchmark/cases.json` stores the approved thresholds:

| Metric | Maximum Tier-A regression |
| --- | ---: |
| Trace length | 5% |
| Vias | 10% |
| Bends | 10% |
| Quality score | 5% |

Tier-A unrouted and DRC counts may never increase. Product acceptance cases must always have zero unrouted connections and zero DRC errors. Threshold comparisons use exact integer percentages and are inclusive at `baseline + floor(baseline × percent / 100)`.

The report contains `schemaVersion`, a deterministic `corpusHash`, per-case `qualityHash`/`outputHash`, stored baselines, gate details, and aggregate `gates.all`. The corpus hash covers length-prefixed manifest policy, case membership, source/license provenance, and DSN inputs. Baseline and report writes use same-directory temporary files plus atomic replacement, and output paths that alias any input are rejected.

## CI

`.github/workflows/native-router-benchmark.yml` builds the release router, runs the benchmark command, executes the positive/negative Node contract tests, and uploads `target/benchmark-report.json` as an artifact.
