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

`npm test` runs `cargo test --workspace` — every package in the Rust workspace, not one crate — then builds the worker in release mode and runs the Node acceptance/integration tests. `tests/gate-coverage.test.ts` fails if either the npm script or a CI step narrows the Rust gate in any of twelve ways (one package, one path, an excluded package, any one of the five target kinds `--doc`/`--lib`/`--bins`/`--benches`/`--examples`, a `--test`/`--bench`/`--example` filter, or a trailing `--` test-name filter) or deletes it, and CI runs that guard too. Routing is deterministic and runs natively without Java or Freerouting. The opt-in real job test can be run with:

```bash
HUM_RUN_INTEGRATION=1 node --test --experimental-strip-types tests/jobs.test.ts
```

A test file that writes inside the reference workspace — the plan, the board, or the previews — must claim a private
copy of it first, because `writeFileSync` truncates the plan before refilling it and `node --test` runs each file in
its own process — a reader in another file can be handed half-written JSON. Call `createIsolatedWorkspace()` from
`tests/helpers/isolated-workspace.ts` at module load; it copies `fixtures/reference-plan.json` into a temp directory,
sets `HUM_TEST_WORKSPACE`, and removes the copy on cleanup, so `resolveProject` points at the private plan and the
tracked fixture stays read-only. The override is test-only: production leaves it unset and resolves against the
repository root, and a relative value is ignored rather than resolved against the process cwd.
`tests/workspace-isolation.test.ts` guards all of it. Its wiring test scans `tests/*.test.ts` for the
workspace-writing entry points and fails any file that calls one without claiming a private copy, so a new writer is
caught by the suite rather than by review; it also forbids a writer from naming the tracked fixture at all. Three of
its tests call the real writers, so the guard snapshots the plan and the two tracked outputs they can reach and puts
them back in a `finally`: the check that "tests never write the repository" must not write the repository when it
fails.

Lint the workspace with:

```bash
cargo clippy --workspace --all-targets -- -D warnings
```

CI runs that exact command as a step. The same guard checks it, so a workflow that drops the step, points clippy at one package, stops linting test targets, or stops denying warnings fails the gate it would otherwise narrow.

No gate in this repository typechecks `tests/*.test.ts` (tracked as SMO-181): `apps/web/tsconfig.json` covers only `apps/web`, and `node --test --experimental-strip-types` strips types without checking them. Run the strict check by hand until that gap closes:

```bash
npx tsc --noEmit --strict --allowImportingTsExtensions --target esnext --module esnext --moduleResolution bundler \
  src/server/engine.ts tests/helpers/isolated-workspace.ts tests/workspace-isolation.test.ts tests/jobs.test.ts tests/gate-coverage.test.ts
```

## Method

Test-driven: acceptance tests are written first and watched fail, then the minimal engine is built to pass. See `research/` for the full product teardown, gap analysis, open-source building-block research, and success requirements (docs 01–17).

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
- [x] Verification on 2026-12-03: Rust workspace tests (198) and strict Clippy passed, **75 Node engine/benchmark/agent tests passed** (2 opt-in tests skipped), **34 web tests passed**, production build passed, **0 dependency vulnerabilities**
- [x] Autorouter stress verification: 6 consecutive full pipelines at **0 DRC errors / 0 unconnected**
- [x] Browser verification: desktop + 430px narrow, forced-failure recovery, no console errors
- [x] Imaan LLM agent replacing the scripted plan: server-only provider adapter, approval-gated engine tools, streamed editor (SMO-110)
- [x] Default gates widened to the whole Rust workspace (SMO-140): `npm test` and CI both run `cargo test --workspace` (34 targets, 198 tests) where they previously reached 2 and 5 test binaries, CI now runs the workspace clippy gate with `-D warnings`, the never-read `crates/engine/Cargo.lock` is gone, and `tests/gate-coverage.test.ts` fails a re-narrowed gate **or** a deleted one — 15 mutation rows (14 caught, 1 documented limit) plus a control that a legitimate flag stays green. The widened gates paid for themselves on their first CI pass: the Linux workspace test step ran all 198, and the new Linux lint step caught a `clippy::manual_clamp` in `#[cfg(target_os = "linux")]` code no earlier gate ever compiled (`artifacts/native-router/gate-coverage-evidence.md`, 2026-12-04)
- [x] Shared-plan fixture race removed (SMO-180): every workspace-writing test file claims a private copy of the reference workspace, and the guard that enforces it discovers the writers by scanning `tests/` instead of listing them, so `fixtures/reference-plan.json` and the published board files stay read-only to tests — 20 consecutive default-parallel runs at **0 failures / 0 tracked-fixture writes / 0 files created in the repository**, the real build/route job passing inside its own workspace with **all tracked files byte-identical**, and **141 Node tests ran: 139 passed, 0 failed, 2 opt-in tests skipped** (2026-12-04)

Browser evidence is saved in `artifacts/editor-integration/`.