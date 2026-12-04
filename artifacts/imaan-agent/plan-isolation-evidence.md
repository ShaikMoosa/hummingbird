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
| `plan-isolation-mutation.log` | the six isolation guards weakened one line at a time, with the tree hash after each |
| `plan-isolation-repeat.log` | 20 consecutive post-fix runs, exit code + fixture hash per run |
| `plan-isolation-node-full.log` | the full `tests/*.test.ts` suite, default parallel |
| `plan-isolation-cargo-test.log`, `plan-isolation-clippy.log`, `plan-isolation-web-test.log`, `plan-isolation-web-build.log`, `plan-isolation-audit.log` | the standing gates |
| `plan-isolation-tsc-strict.log` | strict typecheck over the files this change adds or rewrites |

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
of the hazard showed up in the same ticket's earlier evidence as `errno -4094` (sharing violation) from
`writeFileSync`, and once as a committed fixture left with `R1` = `10k` instead of `5.1k` after a restore was
killed mid-write.

Two mechanisms make the window unavoidable with a shared file:

- `resolveProject` pinned every session to one path, so a writer and a reader in different processes cannot avoid
  each other.
- `writeFileSync` truncates the target before refilling it. Between those two operations the file is legal JSON of
  length 0, and any reader in that window gets `Unexpected end of JSON input`.

## What changed

One chokepoint, one helper, two rewired writer files.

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
and deletes all of it in `cleanup()`. `tests/agent-orchestrator.test.ts` and `tests/agent-live.test.ts` call it at
module load, so their `snapshot`/`restore` helpers and their assertions run against the private copy. The live test
no longer needs its tracked-file restore block: nothing it touches is in the repository.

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
| the plan-writing test files claim an isolated workspace | a writer file cannot drift back to naming the tracked fixture |

## Each guard, broken on purpose

`plan-isolation-mutation.log`. Control run: 51 tests, 51 pass, exit 0. One line changed per mutation, the two files
run together, then every guarded file restored and hash-checked before the next mutation.

| # | Mutation | Result | Caught by |
| --- | --- | --- | --- |
| M1 | `workspaceRoot()` ignores the override (seam inert) | exit 1, 44 pass / **7 fail** | path-redirect, applied-edit, rollback, preview, and three orchestrator write tests |
| M2 | the `isAbsolute` check is dropped | exit 1, 50 pass / **1 fail** | a relative or empty override is ignored |
| M3 | `schematicPath` stops following the workspace | exit 1, 50 pass / **1 fail** | an absolute workspace override redirects every project path |
| M4 | regenerated preview written into the repository again | exit 1, 50 pass / **1 fail** | a redirected workspace keeps regenerated previews out of the repository |
| M5 | the writer test file points back at the tracked fixture | exit 1, 48 pass / **3 fail** | the plan-writing test files claim an isolated workspace, plus two write tests |
| M6 | the helper never exports the override | exit 1, 47 pass / **4 fail** | rollback, apply-drift, and the two approval write tests |

M5's non-guard failures vary between runs, which is the bug itself: with the shared file restored, which assertion
loses depends on where the truncation lands. The guard test fails every time.

The first mutation pass omitted `artifacts/reference/design.kicad_sch` from the restore list, and M1's run
regenerated it with fresh UUIDs — a direct demonstration of the pre-fix write reaching a tracked file. The file was
restored from `9f305b1` (`git checkout HEAD -- artifacts/reference/design.kicad_sch`), the restore list was widened
to six files, and the whole table above was re-run from that state.

## Acceptance criteria

| Ticket criterion | Evidence |
| --- | --- |
| 20 consecutive default `node --test` runs of the agent/engine files that touch the plan finish with 0 failures | `plan-isolation-repeat.log`: 20 runs, every one `exit=0 tests=77 pass=76 fail=0 skipped=1` (the skip is the opt-in live agent test), `RESULT: red=0/20` |
| `fixtures/reference-plan.json` is byte-identical to HEAD after every run | same log: `fixture_changed=no` on all 20, `dirty_fixture_writes=0/20`, final hash `47111824bde66d58969c9820f16611e7` = `9f305b1` |
| Existing acceptance tests unchanged | `git diff --name-only` is four files: `README.md`, `src/server/engine.ts`, `tests/agent-live.test.ts`, `tests/agent-orchestrator.test.ts`. No engine/acceptance test file is modified, and the orchestrator diff is 9 lines of fixture plumbing (hunks at 1, 4, 19) with every assertion intact |

## Gates

| Gate | Result | Log |
| --- | --- | --- |
| `node --test --experimental-strip-types tests/*.test.ts` | exit 0 — 140 tests, 138 pass, 0 fail, 2 opt-in skips, 35.7 s | `plan-isolation-node-full.log` |
| same, repeated 3× on the final tree | exit 0 each time — 140 tests, 138 pass, 0 fail, 2 skipped, fixture hash unchanged | `plan-isolation-full-repeat.log` |
| `cargo test --workspace` | exit 0 — 198 passed, 0 failed | `plan-isolation-cargo-test.log` |
| `cargo clippy --workspace --all-targets -- -D warnings` | exit 0 — no diagnostics | `plan-isolation-clippy.log` |
| `npm run web:test` | exit 0 — 13 files, 35 tests passed | `plan-isolation-web-test.log` |
| `npm run web:build` | exit 0 | `plan-isolation-web-build.log` |
| `npm audit --omit=dev` | exit 0 — found 0 vulnerabilities | `plan-isolation-audit.log` |
| strict `tsc` over the added/rewritten test files | exit 2 — 5 diagnostics, all on lines this change does not touch | `plan-isolation-tsc-strict.log` |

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
  copy can start half-written. The wiring guard names the two writer files today; a third writer needs adding to
  that list, which is deliberate — it forces the race question to be asked.
