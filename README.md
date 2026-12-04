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

`npm test` runs `cargo test --workspace` — every package in the Rust workspace, not one crate — then builds the worker in release mode and runs the Node acceptance/integration tests. `tests/gate-coverage.test.ts` fails if either the npm script or a CI step narrows the Rust gate, and CI runs that guard too. The narrowing spellings it rejects are `-p`, `--manifest-path`, `--exclude`, `--no-run`, `--tests`, `--doc`, `--lib`, `--bins`, `--bin NAME`, `--benches`, `--examples`, `--name NAME`, `--test NAME`, `--bench NAME`, `--example NAME` and a trailing `-- filter`, each read in the `--flag=value` spelling as well because `--name=core` sets `--name` — the set that has been *shown* to be caught by mutation, not a closed list of cargo's options. Because a correctly-spelled command can still gate nothing, the same rules reject these shapes: a step or script that cannot fail (`cargo test --workspace || true`, `|| :`, `; true`, `; exit 0`, `; echo done`); a step whose gate command is mentioned instead of invoked, so `echo "cargo test --workspace"` runs nothing and counts as nothing; a step or job behind a condition that can never be true (`if: false`) — a step is parsed as a block, so `if:` written *below* its `run:` line belongs to the same step, which is the only reason the position of the key stopped mattering; `continue-on-error: true` on a gate step or on its job; a gate step that overrides its shell, or a job whose `defaults.run.shell` is anything but `bash`; a gate command piped into another program (`cargo test --workspace 2>&1 | tee log`), because Actions runs a Linux step as `bash -e {0}` — no `-o pipefail` unless `shell: bash` is written, which this workflow's own runner log confirms for all six of its `run:` steps (`artifacts/native-router/gate-140-ci-r4.log`) — so the step reports `tee`'s exit code and passes on a red suite; the same pipe in an npm script, which is handed to a plain shell; a flag that exists only after a `#` comment; and a guard step run under `--test-name-pattern`, `--test-skip-pattern` or `--test-only`, which names the guard while running none of its tests; a gate command the shell never reaches because an earlier member of its `&&`/`||` list short-circuits (`false && cargo test --workspace`, `true || cargo test --workspace`), which exits 0 having run nothing; a clippy step whose rustc tail — the arguments right of the bare `--` — caps the lints the step claims to deny (`--cap-lints=allow`, `-A warnings`, `--force-warn`); a job or step `env:` that weakens the toolchain (`RUSTFLAGS: --cap-lints=allow`) or holds the gate command itself and runs it as `${{ env.GATE }}`; a gate workflow no pull request triggers (`on: { push: …, workflow_dispatch: }` with `pull_request:` deleted); the mixed-case YAML booleans `continue-on-error: True` or `if: FALSE`, which are booleans to a YAML 1.2 reader and truthy strings to Actions; a plain multiline `run:` scalar that folds a narrowing or mask into the command; a backgrounded gate (`cargo test --workspace &`); an arbitrary success-producing `||` tail such as `|| (exit 0)` or `|| sleep 1`; `set +e`; a provably dead `if false; then …` branch; flow-form or folded `env:` values (including `- env:` and `CARGO_BUILD_RUSTFLAGS`); flow-form `defaults.run.shell`; and provably empty PR path filters (`paths: []`, `paths-ignore: ['**']`). A `shell: bash` step or a `set -o pipefail` line stays legal, because those are the two ways a pipeline does propagate the failure. The scanner reads the body of `run: |` blocks so a command cannot hide on the lines after the `|`, folds `run: >` blocks the way YAML folds them (so `cargo test --workspace` on one line and `--no-run` on the next is one command, not two), joins backslash continuations, cuts `#` comments per line rather than per block, and normalises `--flag=value` before matching. A `set -o pipefail` line rescues a pipeline only if it is reached *before* the pipe and is not itself a comment. A deleted gate step fails too, and the workspace must still hold at least 15 test files carrying at least 150 `#[test]` functions outside `crates/engine` — fifteen empty `.rs` files would clear a file count, so the attribute count is the reach the widened gate was bought for. Four limits are measured rather than assumed, each with its own battery row: `#[cfg(any())]` above a `#[test]` leaves both counters untouched while the compiler builds nothing, so the execution proof remains the workspace step these rules protect (`scripts/gate-coverage-cfg-proof.mjs`); a gate command spelled as a cargo alias or a wrapper script (`cargo t -p …` in an `env:` value) is still invisible to a text scan, though the same trick spelled as a real cargo command is now caught; and a `#` inside a quoted string (`echo "closes #123" && cargo test --workspace --no-run`) truncates the rest of that line. An arbitrary PR path filter such as `paths: [future-file.md]` is a fourth limit: it narrows scope, but a future PR can add that path, so it is not a deterministic never-fire shape; only `paths: []` and `paths-ignore: ['**']` are provably empty and refused. The quoted-`#` limit fails safe only because an honest gate command is required to exist at all: remove it and the absence floor fires, which is the row that keeps each blind spot from becoming a hole. Routing is deterministic and runs natively without Java or Freerouting. The opt-in real job test can be run with:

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
  src/server/engine.ts tests/workspace-isolation.test.ts tests/jobs.test.ts tests/gate-coverage.test.ts src/engine/router.ts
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
- [x] Verification on 2026-12-04 (this line superseded the 2026-12-03 counts, which a widened suite had already outgrown): Rust workspace tests **198 passed / 0 failed** across 34 sections — 27 test targets plus 7 doc-test targets, every one of which runs 0 doc-tests — and strict Clippy passed with all seven package caches cleared on both the host triple and `x86_64-unknown-linux-gnu`, **156 Node tests ran: 154 passed, 0 failed, 2 opt-in skipped**, **35 web tests passed across 13 files**, strict `tsc` clean over the five hand-checked files, production build passed (14 pages generated), **0 dependency vulnerabilities** (`artifacts/native-router/gate-140-r5-review-gates.log`, eight raw captures committed beside it, plus `gate-140-build-audit-r4.log`)
- [x] Autorouter stress verification: 6 consecutive full pipelines at **0 DRC errors / 0 unconnected**
- [x] Browser verification: desktop + 430px narrow, forced-failure recovery, no console errors
- [x] Imaan LLM agent replacing the scripted plan: server-only provider adapter, approval-gated engine tools, streamed editor (SMO-110)
- [x] Default gates widened to the whole Rust workspace (SMO-140): `npm test` and CI both run `cargo test --workspace` (34 sections, 27 of them carrying tests, 198 tests) where they previously reached 2 and 5 test binaries, CI now runs the workspace clippy gate with `-D warnings`, the never-read `crates/engine/Cargo.lock` is gone, and `tests/gate-coverage.test.ts` fails a re-narrowed gate **or** a deleted one — 15 mutation rows (14 caught, 1 documented limit) plus a control that a legitimate flag stays green. A second review of the merged guard found four more ways to pass a gate that runs nothing, all reproduced against the shipped code and closed: `--no-run`/`--name`/`--bin`/`--tests` in `NARROWS`, exit-code masking (`|| true`, `; true`), a step under `if: false`, a flag written only inside a `#` comment, `run: |` block bodies and their step conditions read by the scanner, a guard step run under `--test-name-pattern`, and a coverage floor on `#[test]` attributes (150) rather than file names, because fifteen empty `.rs` files clear a file count. 22 rows on the hardened guard: 12 green-then-red, 4 red on absence both times, 3 controls green, 1 legal reformat the old guard wrongly flagged, 1 limit still open (`${{ env.X }}` hiding a narrowed command behind a live decoy). The widened gates paid for themselves on their first CI pass: the Linux workspace test step ran all 198, and the new Linux lint step caught a `clippy::manual_clamp` in `#[cfg(target_os = "linux")]` code no earlier gate ever compiled. A third review of that hardened guard found nine more claims, five of them real and reproduced against the tree in the PR: `continue-on-error: true` on a step or its job, a step whose gate command is only *mentioned* (`echo "cargo test --workspace"`), a key-order blind spot that let `if: false` through when written below `run:`, the `--flag=value` spelling of narrowings already listed in their space form, and masks the `MASKS` set did not have (`2>&1 | tee log`, `; exit 0`, `; echo done`) — with the correction that Actions' default shell is `bash -e {0}` and **not** pipefail, so the bare pipe is live in this workflow rather than theoretical. The step is now parsed as a block, so key order no longer decides what a step means; 43 rows on the round-4 guard: 19 holes that were green, 6 round-3 regressions still red, 3 absence rows, 7 controls green, 3 limits green and 3 more that fail safe. PR #33 merged on the green check at `11ca1903`, and a fifth review of the shipped guard produced seven more bypasses plus two self-defects, all reproduced against `git show HEAD:tests/gate-coverage.test.ts` before being fixed on `fix/gate-coverage-r5`: a step is now read as a YAML *value* rather than a set of lines (`run: >` folding, backslash continuations, per-line `#` cuts), a gate command the shell can never reach is a defect (`false &&` / `true ||`), clippy's rustc tail is checked for lint waivers, `env:` is scanned for toolchain weakening and for the gate command itself, mixed-case YAML booleans match, and a gate workflow must trigger on `pull_request`. The guard no longer asserts the exact number of gate steps, so adding an honest fourth step is green instead of red, and the battery is committed with it: 36 rows measured against both guards, 18 attacks green-then-red, 2 already caught, 4 absence rows and 2 attacks still red, 8 controls and 2 limits green, `mismatch_rows=` empty (`scripts/gate-coverage-battery.mjs`, `gate-140-battery-r5-merged.log`, `gate-140-battery-r5.log`). A fresh review of that round-5 guard then found seven CRITICAL bypasses, two IMPORTANT defects and two MINOR issues; the confirmed holes were reproduced before the fix and closed on the same branch: plain multiline `run:` scalars are folded, shell control words no longer hide a live gate, dead `if false` branches are refused, backgrounded gates and arbitrary success-producing `||` tails cannot pass, `set +e` is rejected, flow/folded `env:` and flow-form `defaults.run.shell` are scanned, `CARGO_BUILD_RUSTFLAGS` is covered, and provably empty PR path filters are refused. The expanded battery has 64 rows (37 attacks, 17 controls, 6 absence, 3 limits); the pre-review guard misses 19 and the fixed guard misses none (`gate-140-battery-r5-pre-review.log`, `gate-140-battery-r5-review-green.log`). The capture harness was caught reporting runs that had not happened — `npm test` and `npx tsc` as ENOENT with 0-byte captures, and `cargo clippy` on a warm cache as a clean 0 `Checking` lines — which is the same defect this ticket exists to close, now floored by `spawn_error`/empty-capture lines and a `cargo clean -p` before each lint run ; CI's run on the review tip executed that 15-test guard step instead of skipping it (`gate-140-r5-review-ci-green.log`) (`artifacts/native-router/gate-coverage-evidence.md`, `gate-140-r5-gates.log`, 2026-12-04)
- [x] Shared-plan fixture race removed (SMO-180): every workspace-writing test file claims a private copy of the reference workspace, and the guard that enforces it discovers the writers by scanning `tests/` instead of listing them, so `fixtures/reference-plan.json` and the published board files stay read-only to tests — 20 consecutive default-parallel runs at **0 failures / 0 tracked-fixture writes / 0 files created in the repository**, the real build/route job passing inside its own workspace with **all tracked files byte-identical**, and **141 Node tests ran: 139 passed, 0 failed, 2 opt-in tests skipped** (2026-12-04)

Browser evidence is saved in `artifacts/editor-integration/`.