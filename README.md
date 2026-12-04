# HummingPCB

AI-native, KiCad-native PCB design platform. The Rust engine proof-of-concept is complete, and the Next.js editor UI is built with shadcn/ui and Lucide and connected to the real engine.

## Why engine-first

The product's promise is "describe a board, get a manufacturable design." The hard part is the design engine (parts → schematic → placement → routing → checks → export), not the UI. We prove that pipeline first against a hard acceptance bar, then build the editor/agent/multiplayer around a proven engine.

## Acceptance bar

The reference brief — *"USB-C powered board, ATtiny85, four WS2812B RGB LEDs, 2x3 ISP header, push button, 40×20 mm, 2 layers, green, fully routed, DRC clean"* — must yield:
- 0 DRC errors, 0 unconnected nets
- a correct schematic
- a valid Gerbers + BOM + CPL + drill package that opens in KiCad 10

## Architecture (PoC)

The engine worker is **Rust** (`crates/engine`, binary `humming-engine`). The TypeScript classes in `src/engine/` are thin JSON clients used by the unchanged acceptance tests.

```
crates/engine/src/
  kicad.rs       KiCad worker — wraps kicad-cli (version, DRC, Gerber/drill export)
  autoroute.rs   Native Rust routing via Specctra DSN/SES
  parts.rs       LCSC parts catalog
  builder.rs     Plan-driven KiCad board builder (pcbnew Python)
  schematic.rs   Plan-driven KiCad schematic + ERC + PDF/SVG export
  pipeline.rs    spec → parts → schematic → build → route → verify → export
  process.rs     subprocess + temp-dir helpers
  paths.rs       KiCad/Python discovery
src/engine/
  client.ts      spawns humming-engine and parses JSON
  *.ts           same public API as before (test adapters)
src/server/
  engine.ts      fixed reference-project registry and engine operations
  exports.ts     BOM/CPL generation and ZIP packaging
  jobs.ts        HMR-safe build/route job store
apps/web/
  app/api/       server-only status, checks, regeneration, exports, jobs
scripts/
  specctra.py    KiCad pcbnew DSN/SES bridge
  build_board.py plan → KiCad board
  build_schematic.py plan → KiCad schematic (custom symbols + net labels)
tests/           acceptance, engine API, export, job, and web tests
fixtures/        KiCad board + parts + reference plan
```

**Licence boundary:** KiCad runs as a separate process behind a CLI/file boundary; routing is implemented natively in Rust and embedded in the product engine.

## Editor engine integration

The editor calls server-only Next.js routes; browsers never provide executable arguments or filesystem paths. The only registered project is `reference`, mapped to fixed plan, schematic, PCB, and output paths.

- `GET /api/engine/status` — Rust binary, KiCad, and project-file readiness.
- `POST /api/checks/erc` and `POST /api/checks/drc` — live KiCad checks.
- `POST /api/schematic/regenerate` — rebuild schematic, run ERC, refresh SVG preview.
- `GET /api/exports/:format` — KiCad ZIP, manufacturing ZIP, BOM, CPL, schematic PDF.
- `POST /api/jobs/build` and `GET /api/jobs/:id` — tracked build → route → verify jobs.

Long-running work runs in an HMR-safe in-process job store and is polled by the editor. Repeated starts reuse the active project job; build/route outputs are staged and published only after DRC passes. PCB front/back SVG previews are regenerated from the staged routed board before publication. Manufacturing ZIPs include Gerbers, Excellon drill, BOM with LCSC identifiers, CPL, and a manifest.

Native router operations, supported DSN/SES dialects, configuration, failure codes, and publication policy are documented in [docs/native-router.md](docs/native-router.md). Benchmark quality policy and stored baselines are in [docs/native-router-benchmarks.md](docs/native-router-benchmarks.md), with release evidence under [artifacts/native-router/](artifacts/native-router/).

## Prerequisites

- Rust 1.85+ (Cargo; tested with Rust 1.100)
- Node.js ≥ 22 (native TypeScript stripping + `node --test`)
- KiCad 10 (`kicad-cli` on PATH, or set `KICAD_CLI`; verified with 10.0.8)
- KiCad's bundled Python (`KICAD_PYTHON` optional; auto-detected)
- Schematic Python environment: `npm run schematic:setup` (isolated `.venv-sch`, installs `kicad-sch-api`)

## Run the tests

```bash
npm run test:all
cargo test --workspace
npm run web:build
npm audit --omit=dev
```

`npm test` runs `cargo test --workspace` (every package in the Rust workspace), builds the worker in release mode, then runs the Node acceptance and integration tests. Routing is deterministic and runs natively, without Java or Freerouting.

`tests/gate-coverage.test.ts` fails if the npm script or a CI step narrows, deletes, or neutralises the Rust test or lint gate. CI runs that guard too. What it rejects, and its known limits, are listed in [docs/gate-coverage.md](docs/gate-coverage.md).

Run the opt-in real job test with:

```bash
HUM_RUN_INTEGRATION=1 node --test --experimental-strip-types tests/jobs.test.ts
```

### Tests that write the reference workspace

A test file that writes the plan, the board, or the previews must claim a private copy of the reference workspace first. `writeFileSync` truncates the plan before refilling it, and `node --test` runs each file in its own process, so a reader in another file can be handed half-written JSON.

- Call `createIsolatedWorkspace()` from `tests/helpers/isolated-workspace.ts` at module load. It copies `fixtures/reference-plan.json` into a temp directory, sets `HUM_TEST_WORKSPACE`, and removes the copy on cleanup.
- `HUM_TEST_WORKSPACE` is test-only; a relative value is ignored. Production uses the ignored `.hummingpcb/` runtime workspace, or the absolute directory set in `HUM_WORKSPACE_DIR`. Reference files are copied once on first use; subsequent requests and restarts preserve workspace edits.
- `tests/workspace-isolation.test.ts` enforces this. It scans `tests/*.test.ts` for workspace-writing calls and fails any file that makes one without claiming a private copy, or that names the tracked fixture.

### Lint

```bash
cargo clippy --workspace --all-targets -- -D warnings
```

CI runs that exact command as a step, and the gate-coverage guard fails a workflow that drops it or narrows it.

### Typecheck

```bash
npm run typecheck
```

`tsconfig.json` at the root type-checks `src/**`, every test under `tests/` (including the web tests), and the web
sources they import, in strict mode. `node --test --experimental-strip-types` and vitest strip types without checking
them, so this is the only gate that does (SMO-181). `apps/web` keeps its own Next-owned config, which CI checks too.
CI runs `npm run typecheck`, and the gate-coverage guard fails a workflow that drops the step or a config that stops
being strict or stops including the tests.

### What CI runs

- Rust job: `cargo test --workspace`, the strict workspace Clippy gate, the gate-coverage guard, and the router
  benchmark gates.
- Node job: `npm ci`, `npm run typecheck`, the `apps/web` typecheck, `npm run test:unit`, `npm run web:test` and
  `npm run web:build`.

The runner has no KiCad, so the root Node tests are split in `scripts/node-test-suites.mjs`: `npm run test:unit` runs
the ones that need neither KiCad nor the release binaries, and `npm run test:kicad` runs the rest locally.
`tests/test-suites.test.ts` fails when a new test file is in neither list, so no test can silently fall out of CI.
`npm test` still runs every file.

## Method

Test-driven: acceptance tests are written first and watched fail, then the minimal engine is built to pass.

## Status

- [x] Engine worker rewritten in **Rust** — acceptance tests green, clippy clean
- [x] Scaffold + acceptance tests (red)
- [x] KiCad engine wrapper (version / DRC / Gerber + drill export)
- [x] KiCad installed → tests green
- [x] Native Rust autoroute integration (KiCad Python Specctra bridge, 0 unconnected, no Java)
- [x] Parts catalog (LCSC ATtiny85 / WS2812B / USB-C / ISP / passives)
- [x] Plan-driven KiCad board builder (19 components / 17 nets)
- [x] Full reference pipeline (build → route → DRC → export): **0 unconnected, 0 DRC errors**
- [x] KiCad schematic generation from plan: **0 ERC errors**, PDF/SVG export
- [x] Next.js editor UI with shadcn/ui + Lucide: 5 stages, Imaan panel, inspector, dialogs, command palette
- [x] Editor connected to Rust engine: status, live ERC/DRC, regeneration, downloads, build/route jobs
- [x] Verification on 2026-12-04: Rust workspace **198 passed / 0 failed**, strict Clippy clean on the host and `x86_64-unknown-linux-gnu`, **154 of 156 Node tests passed** (2 opt-in skipped), **35 web tests passed**, production build passed, **0 dependency vulnerabilities** (`artifacts/native-router/gate-140-r5-review-gates.log`, `gate-140-build-audit-r4.log`)
- [x] Autorouter stress verification: 6 consecutive full pipelines at **0 DRC errors / 0 unconnected**
- [x] Browser verification: desktop + 430px narrow, forced-failure recovery, no console errors
- [x] Imaan LLM agent replacing the scripted plan: server-only provider adapter, approval-gated engine tools, streamed editor (SMO-110)
- [x] Default gates widened to the whole Rust workspace (SMO-140): `npm test` and CI run `cargo test --workspace` (198 tests, previously 7 of 198 reachable) and the strict workspace Clippy gate, guarded by `tests/gate-coverage.test.ts` and a 64-row mutation battery ([docs/gate-coverage.md](docs/gate-coverage.md), [evidence](artifacts/native-router/gate-coverage-evidence.md))
- [x] Shared-plan fixture race removed (SMO-180): tests write only private copies of the reference workspace; 20 consecutive parallel runs at **0 failures / 0 tracked-fixture writes**

Browser evidence is saved in `artifacts/editor-integration/`.
