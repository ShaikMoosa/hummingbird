# SMO-180 — the shared-plan fixture race, removed

`tests/agent-orchestrator.test.ts` and the agent readers shared one mutable file,
`fixtures/reference-plan.json`, across separate test processes. A reader could be handed a truncated plan and a
writer could be denied by the OS. This ticket gives each plan-writing test file a private copy of the workspace,
so the tracked fixture is read-only to tests. [SMO-179](tool-schema-evidence.md)
found the race; this is the fix.

Companion logs, all in this directory:

| File | What it holds |
| --- | --- |
| `plan-isolation-repro.log` | 10 pre-fix runs on an unmodified tree, 2 red, with both reader-side stacks |
| `plan-isolation-mutation.log` | round 1: the six isolation guards weakened one line at a time, with the tree hash after each |
| `plan-isolation-mutation-r2.log` | review round: the same six plus the job-workspace and literal-path guards, eight mutations |
| `plan-isolation-repeat.log` | round 1: 20 consecutive post-fix runs, exit code + fixture hash per run |
| `plan-isolation-repeat-r2.log` | review round: the same 20-run loop on the final tree |
| `plan-isolation-node-full.log` | the full `tests/*.test.ts` suite, default parallel |
| `plan-isolation-full-repeat.log`, `plan-isolation-full-r2.log` | the full suite repeated 3×, with the tracked-fixture hash and dirty-file count per run |
| `plan-isolation-jobs-integration.log` | the opt-in real build/route job inside a private workspace, with tracked-file hashes before and after |
| `plan-isolation-cargo-test.log`, `plan-isolation-clippy.log`, `plan-isolation-web-test.log`, `plan-isolation-web-build.log`, `plan-isolation-audit.log` | the standing gates |
| `plan-isolation-web-test-r2.log` | `npm run web:test` re-run after the round-2 changes |
| `plan-isolation-tsc-strict.log`, `plan-isolation-tsc-strict-r2.log` | strict typecheck over the files this change adds or rewrites |

## The defect, measured

On `9f305b1`, with no source changes, the five plan-touching agent/engine files were run the way developers run
them (`node --test`, one process per file, default parallelism). Ten runs:
**iterations 2 and 7 were red** — 2 of 10, exit 1, 68 tests / 67 pass / 1 fail each time
(`plan-isolation-repro.log`).

Both failures were on the **reader** side, and both were the same one-line cause:

```
✖ plan edits reject extra path or command fields (1.8115ms)
  SyntaxError: Unexpected end of JSON input
      at JSON.parse (<anonymous>)
      at readPlan (src/server/agent/tools.ts:160:15)
      at validateToolCall (src/server/agent/tools.ts:291:33)
      at TestContext.<anonymous> (tests/agent-tools.test.ts:11:18)
```

`tests/agent-tools.test.ts` never writes a plan. It called `validateToolCall`, which calls `readPlan`, which read
`fixtures/reference-plan.json` at the moment the orchestrator file's process was replacing it. The writer's half
of the hazard showed up in [SMO-179's evidence](tool-schema-evidence.md) as `errno -4094` (sharing violation) from
`writeFileSync`, and once as a committed fixture left with `R1` = `10k` instead of `5.1k` after a restore was
killed mid-write.

Two mechanisms make the window unavoidable with a shared file:

- `resolveProject` pinned every session to one path, so a writer and a reader in different processes cannot avoid
  each other.
- `writeFileSync` truncates the target before refilling it. Between those two operations the file is legal JSON of
  length 0, and any reader in that window gets `Unexpected end of JSON input`.

## What changed

One chokepoint, one helper, three rewired workspace-writing test files.

`src/server/engine.ts` gained `workspaceRoot()`, and every path `resolveProject` returns — plus the two preview
targets in `regenerateSchematic` and `regeneratePcbPreview` — is built from it:

```ts
export function workspaceRoot(): string {
  const override = process.env.HUM_TEST_WORKSPACE;
  return override && isAbsolute(override) ? override : repoRoot;
}
```

`tests/helpers/isolated-workspace.ts` claims a temp root, mirrors the three directories the engine writes into
(`fixtures`, `artifacts/reference`, `apps/web/public/reference`), copies the tracked plan, exports the override,
and deletes all of it in `cleanup()`. `tests/agent-orchestrator.test.ts`, `tests/agent-live.test.ts` and
`tests/jobs.test.ts` call it at module load, so their `snapshot`/`restore` helpers and their assertions run against
the private copy. The live test no longer needs its tracked-file restore block: nothing it touches is in the
repository. `tests/jobs.test.ts` needed it for a different reason — its opt-in test runs the real build/route job,
which publishes a routed board into `artifacts/reference` and rewrites both PCB previews under
`apps/web/public/reference`; the review round moved it behind the same seam.

Why an environment variable rather than a parameter: `node --test` gives each file its own process, so a module-load
override covers every call in that file — including the ones made deep inside the orchestrator, which would
otherwise have to thread a workspace through sessions and the product runtime. Only an absolute path is honoured, so
a stray value cannot silently resolve against the process cwd; production never sets it and keeps resolving against
`repoRoot`.

The alternative the ticket listed — `--test-concurrency=1` — was rejected. It hides the race while slowing every
run, and the next shared file reintroduces it.

## Guard tests

`tests/workspace-isolation.test.ts`, 8 tests, all passing (`plan-isolation-node-full.log`):

| Test | What it pins |
| --- | --- |
| without an override the project resolves against the repository | production default unchanged |
| an absolute workspace override redirects every project path | all four paths move together, none reaches the repository |
| a relative or empty override is ignored | `fixtures-only`, `.`, `''` cannot escape via cwd |
| the project allowlist still rejects unknown ids under an override | the seam did not widen the input surface |
| an applied plan edit writes the isolated copy and leaves the shared fixture untouched | the writer cannot reach the tracked file |
| a plan rollback restores the isolated copy only | `backupPlan` snapshots before the edit, like `orchestrator.ts:304` |
| a redirected workspace keeps regenerated previews out of the repository | the real engine writes into the private tree, tracked preview untouched |
| workspace-writing test files claim an isolated copy instead of the tracked fixture | a writer file cannot name `reference-plan.json` at all, so it cannot drift back to the shared file |

## Each guard, broken on purpose

`plan-isolation-mutation-r2.log` is the table for the tree that merges. One line changed per mutation, the guard and
orchestrator files run together (51 tests), then all 13 guarded files — the six sources plus the plan, board, and
preview outputs a broken run can touch — are restored and md5-checked before the next mutation. The log ends with a
validity line (`mutations intended: 8; labelled applied: 8; labelled NOT APPLIED: 0`) because an earlier attempt at
this table had four mutations whose perl programs silently failed: a deletion or a typo produced a green run that
looked like a passing guard. `plan-isolation-mutation.log` is the round-1 six-mutation table, kept for lineage.

| # | Mutation | Result | Caught by |
| --- | --- | --- | --- |
| — | control, unmutated tree | exit 0, 51 pass / 0 fail | nothing, by construction |
| M1 | `workspaceRoot()` ignores the override (seam inert) | exit 1, 44 pass / **7 fail** | path-redirect, applied-edit, rollback, preview, and three orchestrator write tests |
| M2 | the `isAbsolute` check is dropped | exit 1, 50 pass / **1 fail** | a relative or empty override is ignored |
| M3 | `schematicPath` stops following the workspace | exit 1, 50 pass / **1 fail** | an absolute workspace override redirects every project path |
| M4 | regenerated schematic preview written into the repository | exit 1, 50 pass / **1 fail** | a redirected workspace keeps regenerated previews out of the repository |
| M5 | the orchestrator test file points back at the tracked fixture | exit 1, 47 pass / **4 fail** | the wiring guard, plus three approval write tests |
| M6 | the helper never exports the override | exit 1, 47 pass / **4 fail** | applied-edit, rollback, and the two approval write tests |
| M7 | the real job runs with the override deleted mid-test | exit 1, 5 pass / **1 fail** | the opt-in integration test, and the repo files it proves: the mutated job **rewrote** `pcb-front.svg`, `pcb-back.svg` and `routed.kicad_pcb` in the repository and **created** `artifacts/reference/unrouted.kicad_pcb` |
| M8 | a writer file names `reference-plan.json` in a form the old pattern missed | exit 1, 8 pass / **1 fail** | the wiring guard's literal check, which round 1 did not have |

M7 is the clearest picture of what the seam is for: with the override gone, the job's publish step rewrites three
tracked files and creates a fourth in the repository, and the isolation assertion is what stops it. M5's extra
failures vary between runs — that is the bug itself: with the shared file back in play, which assertion loses depends
on where the truncation lands, while the wiring guard fails every time.

The first mutation pass also omitted `artifacts/reference/design.kicad_sch` from the restore list, and its M1 run
regenerated that file with fresh UUIDs — a direct demonstration of the pre-fix write reaching a tracked file. The
file was restored from `9f305b1`, the restore list was widened, and both tables above were run from that state.

## The real job inside a private workspace

`plan-isolation-jobs-integration.log` runs the opt-in end-to-end test on the isolated tree
(`HUM_RUN_INTEGRATION=1 node --test --experimental-strip-types tests/jobs.test.ts`): exit 0, 5 tests, 5 pass, 0 fail,
the build/route/verify job finishing in 8.0 s with `drc.errors = 0` and `unconnected = 0`. The test's own assertion is
that both previews exist under its temp root with an mtime after launch, which only holds if the job wrote there. The
log records the md5 of every tracked workspace file before launch and after the run: the plan, `routed.kicad_pcb`,
`design.kicad_sch` and all three previews are byte-identical, and `unrouted.kicad_pcb` — which the job renames into
place — is absent from the repository after the run. M7 above shows the same file appearing when the override is
deleted, so that absence is the seam working, not the job failing to write.

## Acceptance criteria

| Ticket criterion | Evidence |
| --- | --- |
| 20 consecutive default `node --test` runs of every workspace-touching file finish with 0 failures | `plan-isolation-repeat-r2.log`: 20 runs over the eight files (`workspace-isolation`, `agent-orchestrator`, `agent-live`, `agent-tools`, `agent-tool-schemas`, `exports`, `engine-api`, `jobs`), every one `exit=0`, `RESULT: red=0/20`, `dirty_fixture_writes=0/20`. Round 1's `plan-isolation-repeat.log` is the same loop over seven files before the job file joined the isolated set |
| `fixtures/reference-plan.json` is byte-identical to HEAD after every run | both repeat logs: `fixture_changed=no` on all 40 iterations, final hash `47111824bde66d58969c9820f16611e7` = the `9f305b1` blob |
| Existing acceptance tests unchanged | Round 1 (`1edd86c`) touches 19 paths: 11 are the evidence logs in `artifacts/imaan-agent/`, and the 7 real files are `README.md`, `apps/web/README.md`, `src/server/engine.ts`, `tests/agent-live.test.ts`, `tests/agent-orchestrator.test.ts`, `tests/helpers/isolated-workspace.ts`, `tests/workspace-isolation.test.ts`. Round 2 adds `tests/jobs.test.ts` (9 added / 4 removed) and widens the wiring guard. Neither round edits an assertion: `git diff | grep -c` over the changed lines finds **0** lines containing `assert` in `tests/jobs.test.ts` and **0** containing `assert` or `test(` in `tests/agent-orchestrator.test.ts`; the orchestrator's numstat is `6 4` — three hunks at lines 1, 4 and 19 with `-U0` context, all import/setup, and all 18 `finally { restore(before); }` blocks intact. In `tests/jobs.test.ts` the only non-setup edit is the path the preview assertion inspects (`repoRoot` → `workspace.root`), and `src/` moves only inside the `workspaceRoot()` seam |

## Gates

| Gate | Result | Log |
| --- | --- | --- |
| `node --test --experimental-strip-types tests/*.test.ts` | exit 0 — 140 tests, 138 pass, 0 fail, 2 opt-in skips, 35.7 s | `plan-isolation-node-full.log` |
| same, repeated 3× on the round-1 tree | exit 0 each time — 140 tests, 138 pass, 0 fail, 2 skipped, fixture hash unchanged | `plan-isolation-full-repeat.log` |
| same, repeated 3× on the round-2 commit (`2adb5ce`) | exit 0 each time — 140 tests, 138 pass, 0 fail, 2 skipped; `fixture_changed=no` and `tracked_dirty=0` on all three runs, fixture still `47111824bde66d58969c9820f16611e7` at the end | `plan-isolation-full-r2.log` |
| the eight workspace-touching files, 20× on the round-2 tree | exit 0 every iteration — 82 tests, 80 pass, 0 fail, 2 skipped; `RESULT: red=0/20 dirty_fixture_writes=0/20` | `plan-isolation-repeat-r2.log` |
| the same files as one run, opt-in integration enabled | exit 0 — 5 tests, 5 pass, 0 fail; four tracked workspace files byte-identical afterwards | `plan-isolation-jobs-integration.log` |
| `cargo test --workspace` | exit 0 — 198 passed, 0 failed | `plan-isolation-cargo-test.log` |
| `cargo clippy --workspace --all-targets -- -D warnings` | exit 0 — no diagnostics | `plan-isolation-clippy.log` |
| `npm run web:test` | exit 0 — 13 files, 35 tests passed | round 1 `plan-isolation-web-test.log`, re-run green in round 2: `plan-isolation-web-test-r2.log` |
| `npm run web:build` | exit 0 | `plan-isolation-web-build.log` |
| `npm audit --omit=dev` | exit 0 — found 0 vulnerabilities | `plan-isolation-audit.log` |
| strict `tsc`, seam + helper + guard + job file | exit 0 — no diagnostics; the `ProjectWorkspace` type now comes from `engine.ts`, where it is declared, so the TS2459 that `tests/jobs.test.ts` carried before this change is gone | `plan-isolation-tsc-strict-r2.log` (pass 1) |
| strict `tsc`, adding the two rewired agent files | exit 2 — the same 5 pre-existing `tests/agent-orchestrator.test.ts` diagnostics as round 1, same lines and codes, none introduced here | `plan-isolation-tsc-strict-r2.log` (pass 2), `plan-isolation-tsc-strict.log` |

The Rust, `web:build` and audit gates are the round-1 logs: round 2 changes no `crates/**`, `src/**`, or `apps/**`
file — only `tests/` and documentation — and the `benchmark` CI check re-runs the Rust build, tests, and quality gate
on the merged tree. `npm run web:test` was re-run anyway and is green again. The `benchmark` check itself completed
with conclusion `success` for both branch commits, `1edd86c` and `2adb5ce` (run 47254662718, 02:50:26Z→02:51:25Z).

Every exit code was written by the command itself, not inferred from a pipeline.

## Limits, stated plainly

- The `benchmark` CI check runs `cargo build/test -p humming-router-cli`, the benchmark gate, and
  `tests/native-router-benchmark.test.ts`. It does not run the agent suite, so this race — like the earlier agent
  work — is verified locally and gated by review, not by CI.
- `tests/agent-orchestrator.test.ts` carries 5 strict-mode diagnostics that predate this change (a `{ ...entry }`
  spread over `unknown` at line 190 and `HistoryEntry` union narrowing at 489-492). They are unchanged here and the
  file is not typechecked by any gate; fixing them is separate work.
- Isolation is per test file, not per test. Top-level tests inside one file still share that file's plan, which is
  correct: they run serially inside one process, and each restores its own copy in a `finally`.
- The helper copies the tracked fixture at module load. If some future test writes the tracked file again, that
  copy can start half-written. The wiring guard now names the three workspace-writing files
  (`agent-orchestrator`, `agent-live`, `jobs`) and forbids them from containing the string `reference-plan.json` at
  all, so a fourth writer has to be added to that list deliberately — which forces the race question to be asked.
- The preview guard (`a redirected workspace keeps regenerated previews out of the repository`) calls the real
  engine, so it needs the Rust binary and KiCad that the README already lists as prerequisites. It is not wrapped in
  a `skip`: an environment without them fails the file loudly instead of reporting a guard as green while never
  running it, which is the same choice `tests/engine-api.test.ts` made before this change.
- `artifacts/imaan-agent/audit.jsonl` is still written against `repoRoot` and is not workspace-redirected. That is
  deliberate: `src/server/agent/audit.ts` only ever `appendFileSync`s one complete JSON line at a time, so it has no
  truncate-then-refill window, the path is the product's own audit trail, and the file is gitignored.
- Isolation covers the reference workspace only. A future second project id would need its own fixture copy; the
  seam takes the id, so that is a helper change rather than a re-plumbing.
