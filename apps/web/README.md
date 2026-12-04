# HummingPCB Web

Next.js App Router editor UI built with React, TypeScript, Tailwind CSS v4, shadcn/ui, and Lucide.

## Run

From the repository root:

```bash
npm install
npm run schematic:setup
npm run web:dev
```

Open `http://localhost:3000/editor/reference`.

## Scripts

- `npm run web:dev` — start the development server.
- `npm run web:build` — create a production build.
- `npm run web:test` — run Vitest/Testing Library tests from `tests/web`.
- `npm run test:all` — run `npm test` (the whole Rust workspace, the release builds, the Node acceptance suite) and then the web tests.

## Editor scope

The first UI milestone is an interactive shell over the verified ATtiny85 reference design:

- Schematic, PCB, 3D, Mech, and Code stages.
- Real KiCad-generated schematic/PCB SVG previews and a GLB board model.
- Imaan panel with streamed agent messages and approval cards.
- Contextual tools, zoom/fit, grid, markers, and selection.
- Objects/Setup/Files/Make inspector tabs.
- Command palette, Share/Download/History/Shortcuts dialogs.
- Responsive narrow-width overlays and loading/empty/error/offline states.
- Live engine status, ERC/DRC, schematic regeneration, manufacturing downloads, and build/route job progress.

Imaan drives a server-only agent over the engine API; write actions require explicit approval. Provider keys stay server-side (OpenAI-compatible adapter or deterministic offline planner).

## Engine API

The browser talks only to server-only App Router routes. Project IDs are allowlisted and all filesystem paths are fixed on the server.

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/engine/status` | Rust/KiCad/project readiness |
| POST | `/api/checks/erc` | Live schematic ERC |
| POST | `/api/checks/drc` | Live PCB DRC |
| POST | `/api/schematic/regenerate` | Rebuild schematic and refresh SVG |
| GET | `/api/exports/:format` | KiCad ZIP, manufacturing ZIP, BOM, CPL, PDF |
| POST | `/api/jobs/build` | Start or reuse the active build → route → verify job |
| GET | `/api/jobs/:id` | Poll job stage and result |
| POST | `/api/agent/session` | Create an allowlisted agent session (400 on unknown mode/effort, 429 when full) |
| POST | `/api/agent/turn` | Start a turn with the composer mode; 409 while a turn is in flight |
| GET | `/api/agent/events` | Poll streamed events since an offset (404 once the session is pruned) |
| POST | `/api/agent/approve` | Approve or reject the suspended write, each proposal exactly once |
| POST | `/api/agent/cancel` | Stop the active turn; the session can then start a new turn |

Agent configuration is read from server environment only and is never sent to the browser:
`IMAAN_PROVIDER` (`offline` forces the deterministic planner), `IMAAN_API_KEY`, `IMAAN_BASE_URL`,
`IMAAN_MODEL`, and `IMAAN_TIMEOUT_MS` (per model request, default 15000). With no key set, Imaan runs
on the offline planner. A turn keeps reasoning until the model stops calling tools or 8 steps are used;
read tools stream results back to the model, and the first write tool suspends the turn for approval.
Each provider call also reports the tokens it was billed for, and a turn stops early on any of
`IMAAN_MAX_TURN_TOKENS` (default 40000), `IMAAN_MAX_SESSION_TOKENS` (default 200000) or
`IMAAN_MAX_TURN_MS` (default 300000); the offline planner has no bill, so it reports no spend. Spend is
counted between steps, because a model call already in flight cannot be preempted, so a stop can overshoot
its limit by the one call that was running. The streamed error names the budget that ended the turn, and it
says whether the turn or the session ran out. A session that has already spent its token budget ends the next
turn without asking the model, and a write the user already approved still runs even if the budget is crossed
while it waits. Budgets are in tokens, not currency: per-model pricing is provider-specific, so no dollar
figure is implied. Unusable values are ignored at both ends: an environment override that is not a whole
number above zero falls back to the default, and a provider usage field that is not a positive number counts
as unknown spend rather than free spend. Sessions are capped at 200 and finished sessions are pruned after
30 minutes idle; a full store returns HTTP 429. Approved plan edits are re-validated against the current plan
and rolled back if the schematic regeneration fails.

Each session keeps a bounded server-side transcript (last 24 entries, 8,000 characters counting each
entry's tool-call payload, per-entry text clipped to 1,200 characters, one call's replayed arguments capped
at 2,000 characters) so a later turn can reference an earlier answer or tool result. Approval is answered
inside the transcript, so the model learns whether its write applied, failed, or was rejected. Every carried
call is addressable and answered: ids come from the session, not the provider (a provider that numbers calls
per request would otherwise collide across turns), a proposal abandoned by Stop is dropped from the carried
history rather than replayed unanswered, and an argument set too large to replay is clipped so it cannot
push the earlier turns out of the window. The transcript is never part of the `/api/agent/events` payload, and
a turn that is cancelled or replaced commits nothing, so a late model or approval reply cannot leak into the
next turn's context.

Each tool is advertised to the model with the same closed JSON Schema the server enforces, so a shape the
validator would reject is never offered as an option. Argument-free tools advertise no properties and reject
any argument; `parts_search` states the query length cap and the limit range; `export` states the format
allowlist as an enum; `plan_propose` declares one object per edit op, and the fields each op accepts come from
a single table that both the schema and the validator read. Numeric bounds are shared constants, so a schema
cannot advertise a limit the validator does not enforce. Board dimensions must be finite numbers: `NaN` passes
a range test because every comparison with it is false. A `plan_propose` call whose batch is malformed is
rejected from the schema rules alone, before the plan file is read, so a half-written plan cannot turn a
rejection the model can correct into a failed turn. Two limits are deliberate: provider `strict`
mode is not requested because compatible providers implement it differently, and whether a reference or net
exists in the plan cannot be stated in JSON Schema, so that stays a server-side check.

Supported export formats are `kicad`, `gerbers`, `bom`, `cpl`, and `schematic-pdf`. The manufacturing ZIP includes Gerbers, Excellon drill, BOM, CPL, and a manifest. 3D STEP is explicitly unavailable in this milestone.

## Verification

Verified on 2026-12-04 with Node.js 24, Next.js 16.4.6, Rust 1.100, KiCad 10.0.8, and the native Rust router (no Java/Freerouting runtime):

- Rust workspace tests (198 across 34 sections — 27 test targets and 7 doc-test targets, which run no doc-tests at all) and strict Clippy (`--workspace --all-targets -D warnings`, 7 crates) passed. Both commands are now gates rather than hand-runs: `npm test` runs the workspace test command as its first step and CI runs both, with `tests/gate-coverage.test.ts` failing a re-narrowed step (in either spelling, `--name core` or `--name=core`), a deleted step, a step that cannot fail (`|| true`, `; exit 0`, `continue-on-error: true`, a bare `| tee` under Actions' default `bash -e {0}`), a step that never runs (`if: false`, in any key order, on the step or its job), a step whose command is echoed instead of invoked, a step that overrides its shell away from `bash`, and a suite emptied of `#[test]` functions while its files stay in place. Round 5 extended the same idea from commands to *lines and environments*: a step whose gate command is unreachable (`false && cargo test --workspace`), a clippy step whose rustc tail caps the lints (`-- --cap-lints=allow`), a job or step `env:` that weakens the toolchain or holds the gate command and runs it as `${{ env.GATE }}`, a folded `run: >` or a backslash continuation that splits a narrowing onto the next line, mixed-case booleans (`continue-on-error: True`, `if: FALSE`), and a gate workflow that no pull request triggers are all refused; an honest fourth gate step is still accepted, because the guard counts a floor rather than the shape of the tree it shipped with. The review of round 5 closed the remaining value/reachability holes: plain multiline `run:` scalars, `then`/`do`/`else` control words, dead `if false` branches, backgrounded gates, arbitrary success-producing `||` tails, `set +e`, flow/folded `env:` maps, `CARGO_BUILD_RUSTFLAGS`, flow-form `defaults.run.shell`, and provably empty PR path filters. Its 64-row battery matches every attack, control, absence and named-limit row on the fixed guard; the pre-review guard misses 19 (`../../artifacts/native-router/gate-140-battery-r5-review-green.log`, `gate-140-battery-r5-pre-review.log`). CI runs on Linux, so the first runner pass proved the workspace test step there (198 passed, 0 failed) and its lint step caught a `clippy::manual_clamp` in `#[cfg(target_os = "linux")]` code no earlier gate compiled; the lint gate now passes locally on both the host target and `x86_64-unknown-linux-gnu` with every crate cache-cleared, and CI's own lint step passes on the review tip with the 15-test guard step executing rather than being skipped (`../../artifacts/native-router/gate-coverage-evidence.md`, `gate-140-ci-green.log`, `gate-140-r5-review-ci-green.log`).
- 156 Node engine/benchmark/agent tests ran: 154 passed, 2 opt-in tests (real job, live agent) skipped in the default suite.
- The workspace-writing test files — both agent suites and the opt-in real build/route job — claim a private copy of
  the reference workspace (`HUM_TEST_WORKSPACE`), so `fixtures/reference-plan.json` and the published board files stay
  read-only to tests. Which files those are stays current because the guard scans `tests/*.test.ts` for the
  workspace-writing calls rather than trusting a list. 20 consecutive default-parallel runs finished with 0 failures,
  0 tracked-fixture writes and 0 files created in the repository
  (`../../artifacts/imaan-agent/plan-isolation-evidence.md`).
- 35 web tests across 13 files passed.
- Production build passed.
- Production dependency audit reported 0 vulnerabilities.
- Browser flows passed for status, ERC, DRC, regeneration, all five exports, and a full build/route job.
- Imaan browser flow passed: streamed tool calls → approval card → approved plan applied → refreshed schematic preview → ERC 0, with the audit trail in `artifacts/imaan-agent/`. Re-run after the budget change, and a second turn in the same session answered from the carried transcript.
- Forced DRC failure recovered to a real `DRC 0`.
- 430px layout had no horizontal overflow and no console errors.

Evidence is saved in `artifacts/editor-integration/` at the repository root. Native-router release evidence, including the DRC 0 browser run, refreshed PCB preview, manufacturing downloads, 430px layout, and no-Java process monitor, is saved in [`artifacts/native-router/`](../../artifacts/native-router/). Operator and benchmark documentation lives in [`docs/native-router.md`](../../docs/native-router.md) and [`docs/native-router-benchmarks.md`](../../docs/native-router-benchmarks.md).

## Design system

Semantic tokens live in `src/app/globals.css`, based on the verified reference palette in `research/05-design-system.md`. Fonts are Geist Sans, Geist Mono, and Instrument Serif.
