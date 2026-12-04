# SMO-180 — the shared-plan fixture race, removed

`tests/agent-orchestrator.test.ts` and the agent readers shared one mutable file,
`fixtures/reference-plan.json`, across separate test processes. A reader could be handed a truncated plan and a
writer could be denied by the OS. This ticket gives each plan-writing test file a private copy of the workspace,
so the tracked fixture is read-only to tests. [SMO-179](tool-schema-evidence.md)
found the race; this is the fix.

## What round 3 corrected

The review round after PR #30 merged found that several sentences in this document were not re-derived from the logs
they cite. Each is now restated from the committed evidence; the check that settles it is in the right-hand column.

| Round-2 claim | What the evidence says | Check |
| --- | --- | --- |
| "`unrouted.kicad_pcb` … is absent from the repository after the run" | true of the merged tree, but the log then cited recorded `CHANGED … before=(absent)` — the capture was taken mid-edit. Round 3 re-ran it | `plan-isolation-jobs-integration-r3.log` vs `plan-isolation-jobs-integration.log:27-29` |
| "final hash `47111824…` = the `9f305b1` blob" | the blob md5 is `e06ad9d4c5b6b09af8cd9c1cea4146f4`; the two can never match under `core.autocrlf=true` | `git cat-file -p 9f305b1:fixtures/reference-plan.json \| md5sum` vs `md5sum < fixtures/reference-plan.json` |
| "`plan-isolation-mutation-r2.log` is the table for the tree that merges" | it started 02:42:36Z, `2adb5ce` is 02:48:57Z. Same for `repeat-r2`, `tsc-strict-r2` and `web-test-r2`. Only `full-r2` is post-commit | the `start:` line in each log against `git log -1 --format=%cI` |
| "`plan-isolation-node-full.log`" cited as the guard's 8-test pass | that capture is the round-1 tree: it lists 8 guard tests and names the last one `the plan-writing test files claim an isolated workspace instead of the tracked fixture`, a test round 3 replaced | `plan-isolation-node-full.log:137-144` |
| "Round 1 touches 19 paths: 11 are the evidence logs" | 12 logs + 7 real files = 19 | `git diff-tree --no-commit-id --name-only -r 1edd86c \| grep -c artifacts/imaan-agent` |
| "Neither round edits an assertion" | `tests/agent-live.test.ts` has 4 removed and 5 added `assert` lines. Four pairs are re-indentation and one assertion is new | `git diff -w 1edd86c^ 1edd86c -- tests/agent-live.test.ts` |
| M7 "5 pass / 1 fail", M8 "8 pass / 1 fail" | the log records `tests=5 pass=4 fail=1` and `tests=8 pass=7 fail=1` | `plan-isolation-mutation-r2.log:85,94` |
| the wiring guard "forces the race question to be asked" | it listed three files by name; a fourth writer had to be added to the list. Round 3 scans `tests/*.test.ts` instead | `plan-isolation-guard-r3.log` N2 |
| the 20-run loop proved nothing was written | it counted `^ M` only, so a created file was invisible; round 3 counts `created_files` too | the `vs round 2` header in `plan-isolation-repeat-r3.log` |

### What the review of round 3 found

The first round-3 table was itself reviewed, and six things came back. Each is fixed in the tree or in this document,
and the finding is listed with the evidence that settles it rather than with a promise.

| Finding | Resolution | Evidence |
| --- | --- | --- |
| The discovery test's `writers.length > 0` could not fail: the guard file matches its own triggers | count assertion replaced by a floor naming today's three writers | guard N5 — break the scan and the guard fails with `the scan missed tests/agent-live.test.ts` |
| `withWorkspace(` was accepted as an isolation marker, but that string is the guard's own local harness and appears in no writer, so the marker half was dead | marker now requires the helper import **and** `createIsolatedWorkspace(` | guard N1 (caught) and N6 (the residual text-test limit, stated in Limits) |
| Six triggers missed `executeWriteTool(`, which dispatches to `regenerateSchematic` and `startBuildJob` | seventh trigger added | `src/server/agent/tools.ts:381-382` |
| The Gates row said `plan-isolation-repeat-r2.log` measured `2adb5ce` | it started 02:44:33Z, 4½ minutes before that commit, and reports `tracked_dirty=4` on all 20 rows | `plan-isolation-repeat-r2.log:2` vs `git log -1 --format=%cI 2adb5ce`, and `git show --name-only 2adb5ce` |
| "`ee9ff6e` is the branch tip" was stale in the commit that wrote it | the round-3 captures were re-taken on `33a5b87` and the tree labels come from the logs. Round 4 narrowed the second half: only 13 of the 28 captures carry a `tree: ` line, and the rest are placed by start time | the `start:`/`tree:` lines in the five `-r3` logs, and `grep -l 'tree: ' artifacts/imaan-agent/plan-isolation-*.log` |
| `README.md` claimed "141 Node tests passed, 0 failed" | the full suite reports 141 tests, **139 pass**, 0 fail, 2 opt-in skipped | `plan-isolation-full-r4.log`, per run |

The reviewer separately confirmed the discovery half works on a fresh probe file of its own and left the tree clean, so
N2 is not only the author's reproduction.

## What round 4 corrected

The next review read `tests/workspace-isolation.test.ts` rather than only this document, and found a defect in the
guard itself. Round 4 is that fix plus the sentences below that had outrun their logs.

| Finding | Resolution | Evidence |
| --- | --- | --- |
| **The guard was the one module that could still write the tracked fixture.** Its tests 5–7 call the real writers, so with the seam broken they write `fixtures/reference-plan.json`, `artifacts/reference/design.kicad_sch` and `apps/web/public/reference/schematic.svg` into the repository on their way to failing — and the plan rollback in test 6 sat after the assertions, so a mid-test failure left the edit committed-ready | the three tests snapshot those paths and restore them in a `finally`; `backupPlan`'s rollback moved into the `finally` too; test 7 restores the override it was handed instead of deleting the variable | `plan-isolation-selfclean-r4.log`: one mutation (`workspaceRoot()` ignores the override), two rows. Guard as merged at `33a5b87`: exit 1, 5 pass / 4 fail, **`dirty_now=3`**, three hashes changed, cleanup needed. Guard at `ba4800d`: the same exit 1 and the same four failing tests, **`dirty_now=0`**, every watched hash equal to the baseline the log prints |
| The Gates table said `npm run web:build` was still valid because "no `apps/**` change since" | wrong: `apps/web/README.md` changed on this branch. The gate is still valid, for a different reason — the build reads no README | `git diff --name-only 9f305b1 HEAD -- apps/` → `apps/web/README.md` |
| The CI paragraph said "the committed tree was run once more after `798beaf`: exit 0, 141 tests …" | no committed log records that run — `grep -l 798beaf artifacts/imaan-agent/*.log` returns nothing. The sentence is gone, replaced by `plan-isolation-full-r4.log`, which names its own tree | the `tree:` line of `plan-isolation-full-r4.log` |
| "`52c987a` (run …) … the tree this document describes" | `52c987a` is 03:46:58Z; `33a5b87` (03:51:58Z) then changed the guard and `ba4800d` (04:21:21Z) again. No head today is `52c987a` | `git log -1 --format=%cI` per commit |
| The `-r3` captures were said to supersede "the versions of themselves committed at `ee9ff6e` and `ba334cd`" | `ee9ff6e` committed no log at all. The `-r3` files first landed at `13f6cdf` (guard, measuring `ea5e14b`) and `ba334cd` (the other four, measuring `ee9ff6e`); the `-r3` bytes in the tree today measure `33a5b87` and landed at `798beaf` | `git show --name-only ee9ff6e 13f6cdf ba334cd 798beaf` and the `tree: ` line inside `git show <c>:artifacts/imaan-agent/<file>` |
| "every tree label is taken from the capture's own `tree:` header" | true of 13 of the 28 `plan-isolation-*.log` files — every `-r3` and `-r4` capture, plus the two mutation tables. The other 15, including all of round 1 and `full-r2`/`repeat-r2`/`tsc-strict-r2`/`web-test-r2`, carry no tree line and are placed by their `start:` time against `git log` | `grep -l 'tree: ' artifacts/imaan-agent/plan-isolation-*.log` |
| Limits said nothing sets `HUM_TEST_WORKSPACE` outside `tests/helpers/isolated-workspace.ts` | the guard sets it in six places through its own `ENV_NAME` constant (lines 49, 54, 60, 84, 89, 151, 162 — assignment and restore). Production code still has one reader | `grep -n 'process.env\[ENV_NAME\] =' tests/workspace-isolation.test.ts` |
| The review's own report said the HTTP routes "contain none of the seven strings" | three of them do. `approveProposal(` is in `apps/web/src/app/api/agent/approve/route.ts:10`, `startBuildJob(` in `api/jobs/build/route.ts:8`, `regenerateSchematic(` in `api/schematic/regenerate/route.ts:9`. The real limit is that the scan reads `tests/` only, which is how Limits now states it | `grep -rn` for the seven triggers over `apps/web/src` |

Two measurement defects in my own round-4 scripts were caught the same way round 3's were — by the control row
disagreeing with the claim — and neither produced a committed log until it was fixed. `triggers_left()` matched
`^  'approveProposal',` without the parenthesis, so it reported `triggers_left=0` on the unmutated control, which is
the vacuity the floor exists to catch; with the right pattern the control reports 7. And the N7/N8 trigger deletions
used a perl program ending in `\(',\n`, which matches nothing in a CRLF checkout, so N7 exited 0 and was labelled
`NOT APPLIED` instead of proving the floor. The committed `plan-isolation-guard-r4.log` uses `\r?\n` and records N7
landing.

## Companion logs, and the tree each one ran on

Round 2's log list stated which tree a capture came from without checking. Only `plan-isolation-repro.log` records a
commit in its own text, and 15 of the 28 `plan-isolation-*.log` files carry no tree line at all, so those are placed by
their start time against every commit on this branch, all UTC:
`1edd86c` 02:19:16Z, `2adb5ce` 02:48:57Z, `eb69601` 02:53:10Z, merge `6d7faa3` 02:55:39Z, `ea5e14b` 03:23:32Z,
`13f6cdf` 03:36:02Z, `ee9ff6e` 03:38:25Z, `ba334cd` 03:44:46Z, `fe436c6` 03:45:07Z, `52c987a` 03:46:58Z,
`33a5b87` 03:51:58Z, `798beaf` 04:05:59Z, `7cae532` 04:08:56Z, `ba4800d` 04:21:21Z. `ea5e14b` is the first version of
the discovered-writer guard; the five commits after it changed documentation and logs only (`13f6cdf` also reworded the
two READMEs), until `33a5b87` strengthened the guard again and `ba4800d` made it self-cleaning.

Three sets of some filenames appear below, so the rule for reading this table is: **the bytes that merge are the last
row of each set.** The `-r3` files first landed at `13f6cdf` (`guard-r3`, measuring `ea5e14b`) and `ba334cd` (the other
four, measuring `ee9ff6e`); the `-r3` bytes in the tree today measure `33a5b87` and landed at `798beaf`. Every `-r4`
capture names `ba4800d` in its own header, and `ee9ff6e` — which the previous version of this section named as a log
commit — committed only this document.

| File | Run started | Tree it measured |
| --- | --- | --- |
| `plan-isolation-repro.log` | pre-fix | `9f305b1`, recorded in the log itself |
| `plan-isolation-mutation.log` | 02:10:38Z | round-1 working tree, before `1edd86c` |
| `plan-isolation-node-full.log` | 02:12:25Z | round-1 working tree — it names the round-1 wiring test, so it is **not** evidence for the merged tree |
| `plan-isolation-repeat.log` | 02:13:23Z | round-1 working tree, before `1edd86c` |
| `plan-isolation-full-repeat.log` | no timestamp in the file | round 1. Runs 1–2 record `tracked_dirty=4` and run 3 records 0, but the log does not name the paths, so the cause is not recorded — see the Gates row, which states it as unattributed rather than blaming it on the suite. `plan-isolation-full-r2.log` and `plan-isolation-full-r3.log` both record zero on a clean tree |
| `plan-isolation-cargo-test.log`, `plan-isolation-clippy.log`, `plan-isolation-web-test.log`, `plan-isolation-web-build.log`, `plan-isolation-audit.log`, `plan-isolation-tsc-strict.log` | round 1 | round-1 working tree |
| `plan-isolation-jobs-integration.log` | 02:30:53Z | **superseded** — captured after `1edd86c` while `tests/jobs.test.ts` still held uncommitted changes; its own `git status` footer shows `M tests/jobs.test.ts` |
| `plan-isolation-mutation-r2.log` | 02:42:36Z | round-2 working tree, before `2adb5ce` |
| `plan-isolation-repeat-r2.log` | 02:44:33Z | round-2 working tree, before `2adb5ce` |
| `plan-isolation-tsc-strict-r2.log` | 02:46:28Z | round-2 working tree, before `2adb5ce` |
| `plan-isolation-web-test-r2.log` | 02:48:29Z | round-2 working tree, 28 s before `2adb5ce` |
| `plan-isolation-full-r2.log` | 02:50:20Z | `2adb5ce`, clean tree |
| `plan-isolation-guard-r3.log` | 03:52:55Z → 03:53:45Z | `33a5b87` — the discovered-writer guard: a control, five mutations, one limit row. **superseded** by `guard-r4`, which runs the guard that merges |
| `plan-isolation-repeat-r3.log` | 03:53:45Z → 03:55:53Z | `33a5b87`, clean tree, 20 runs. **superseded** by `repeat-r4`, which adds the gitignored column |
| `plan-isolation-full-r3.log` | 03:55:53Z → 03:57:35Z | `33a5b87`, clean tree, 3 runs. **superseded** by `full-r4` |
| `plan-isolation-jobs-integration-r3.log` | 03:57:35Z → 03:57:48Z | `33a5b87` — replaces the `jobs-integration` capture above; **superseded** by `jobs-integration-r4` |
| `plan-isolation-tsc-strict-r3.log` | 03:57:48Z → 03:57:55Z | `33a5b87`; **superseded** by `tsc-strict-r4` |
| `plan-isolation-repeat-r4.log` | 04:23:33Z → 04:26:25Z | `ba4800d`, clean tree, 20 runs — the loop over the guard that merges |
| `plan-isolation-selfclean-r4.log` | 04:28:51Z → 04:29:23Z | `ba4800d` — one mutation, run against the `33a5b87` guard and the `ba4800d` guard, measuring the dirt each leaves |
| `plan-isolation-full-r4.log` | 04:31:39Z → 04:33:27Z | `ba4800d`, clean tree, 3 runs |
| `plan-isolation-jobs-integration-r4.log` | 04:33:27Z → 04:33:41Z | `ba4800d` — the real job, with the gitignored paths watched as well as the tracked ones |
| `plan-isolation-tsc-strict-r4.log` | 04:33:41Z → 04:33:48Z | `ba4800d` |
| `plan-isolation-guard-r4.log` | 04:33:48Z → 04:34:43Z | `ba4800d` — a control, six mutations, two limit rows |

`ba4800d` is the last commit that changes code, and every round-4 capture names it in its own header. Each was taken on
a clean tree: the repeat and full loops report `created_files=0` and `modified_tracked=0` on every iteration, and
`plan-isolation-guard-r4.log` ends with `untracked (non-local) paths: 0` and `modified tracked (non-local) paths: 0`
after restoring every file it mutated. `plan-isolation-jobs-integration-r4.log` is the capture that records the state
*before* launching: `untracked repo paths before launch: 0 ; after: 0`. So no row could be counting somebody else's
uncommitted edit — the mistake `plan-isolation-repeat-r2.log` made. Commits after `ba4800d` touch only this document and
its logs.

One row in `plan-isolation-selfclean-r4.log` is the exception, deliberately: its first row runs the mutation against
`33a5b87`'s guard, and that guard left three tracked files modified, so the script restored them with
`git checkout HEAD -- <path>` before the next row. That dirt is the round-4 finding, recorded rather than cleaned up
silently; the second row shows the same command leaving `dirty_now=0`.

## The defect, measured

On `9f305b1`, with no source changes, the five plan-touching agent/engine files were run the way developers run
them (`node --test`, one process per file, default parallelism). Ten runs:
**iterations 2 and 7 were red** — 2 of 10, exit 1, 68 tests / 67 pass / 1 fail each time
(`plan-isolation-repro.log`).

Both failures were on the **reader** side, in `tests/agent-tools.test.ts`, and both were the same one-line cause —
though not the same test: iteration 2 lost `plan edits reject extra path or command fields` (line 11 of that file) and
iteration 7 lost `plan edits reject non-finite positions, oversized batches, and runaway values` (line 43). Which
reader loses is the timing; that two different assertions lose to the same `SyntaxError` is the mechanism. The first
of the two, as the log records it:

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

One chokepoint, one helper, three rewired workspace-writing test files, and — in round 3 — a wiring guard that finds
those files itself instead of trusting a list. Round 4 changed one thing: that guard, which was the last code in the
repository able to write the tracked fixture, now puts the files back before it reports a failure.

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

`tests/workspace-isolation.test.ts`, 9 tests, all passing on the tree that merges: row N0 of
`plan-isolation-guard-r4.log` runs the file alone (exit 0, 9 tests, 9 pass, 0 fail) and `plan-isolation-repeat-r4.log`
runs it with the seven other workspace-touching files (83 tests, 81 pass, 0 fail, 2 skipped) twenty times. Round 2's
capture of this file, `plan-isolation-node-full.log`, is a round-1 run: it lists 8 tests and names the wiring guard
`the plan-writing test files claim an isolated workspace instead of the tracked fixture`, a test that no longer
exists. It is kept for lineage, not cited as a merged-tree gate.

| Test | What it pins |
| --- | --- |
| without an override the project resolves against the repository | production default unchanged |
| an absolute workspace override redirects every project path | all four paths move together, none reaches the repository |
| a relative or empty override is ignored | `fixtures-only`, `.`, `''` cannot escape via cwd |
| the project allowlist still rejects unknown ids under an override | the seam did not widen the input surface |
| an applied plan edit writes the isolated copy and leaves the shared fixture untouched | the writer cannot reach the tracked file |
| a plan rollback restores the isolated copy only | `backupPlan` snapshots before the edit, like `orchestrator.ts:304` |
| a redirected workspace keeps regenerated previews out of the repository | the real engine writes into the private tree, tracked preview untouched |
| a test file that writes the workspace claims a private copy of it | every file under `tests/` that calls one of the seven workspace writers imports the isolation helper and calls it, and the scan itself is proven to reach them |
| no writer but the guard itself names the tracked fixture | a writer file cannot name `reference-plan.json` at all, so it cannot drift back to the shared file |

Tests 5–7 call the real writers, so a broken seam turns the guard into the thing this ticket removes: on the way to
failing, it writes the plan, `artifacts/reference/design.kicad_sch` and `apps/web/public/reference/schematic.svg` into
the repository. They now snapshot those three paths, restore them byte for byte in a `finally`, run the plan rollback
of test 6 inside that `finally` too, and put back the override test 7 was handed instead of deleting the variable.
`plan-isolation-selfclean-r4.log` measures the change rather than asserting it: one seam-inert mutation, the same
command, the `33a5b87` guard in row S1 and the `ba4800d` guard in row S2. Both rows exit 1 with the same four failing
test names, so restoration does not soften the signal; S1 ends with three changed hashes and `dirty_now=3`, S2 with
`dirty_now=0` and every watched path matching the baseline the log prints at its top.

The last two are the round-3 change. Round 2's wiring guard listed the writer files by name —
`agent-orchestrator`, `agent-live`, `jobs` — so a fourth writer only failed the guard if whoever added it remembered
to extend the list, which is the same class of mistake that produced the race. Round 3 scans `tests/*.test.ts` for
the seven workspace-writing entry points (`approveProposal(`, `applyPlanEdits(`, `backupPlan(`, `executeWriteTool(`,
`startBuildJob(`, `regenerateSchematic(`, `regeneratePcbPreview(`) and requires each file that matches to carry an
isolation marker: the file must import `helpers/isolated-workspace.ts` **and** call `createIsolatedWorkspace(`.
`executeWriteTool(` belongs on the list because `src/server/agent/tools.ts:381-382` dispatches `schematic_regenerate`
to `regenerateSchematic` and `build_route` to `startBuildJob` through it, so a test that reaches the workspace through
the tool dispatcher writes the same files. No test does so today, which is why the trigger is unproven by a passing
assertion and only proven by the scan that reads it.

Today the scan finds exactly the three writers plus the guard file itself, and `plan-isolation-guard-r4.log` shows it
finding a file that does not exist yet. The guard file is exempt from the marker requirement and from the fixture-name
check because it is the instrument: it is the only place the shared path is allowed to be written down.

Discovery alone is not enough, and the review round showed why. An earlier draft of this test ended with
`assert.ok(writers.length > 0)`, which can never fail — the guard file's own source contains every trigger string, so
the scan returns at least itself whatever else it misses. A broken scan would have passed green while guarding
nothing. The count assertion is therefore replaced by a floor: the test names the three writers that exist today
(`tests/agent-live.test.ts`, `tests/agent-orchestrator.test.ts`, `tests/jobs.test.ts`) and requires the scan to have
found each one, so a scan that silently matches nothing fails with `the scan missed tests/agent-live.test.ts`. The list
is a floor on what the scan must reach, not a ceiling on what it guards: the per-file marker loop still runs over
everything the scan discovers, which is how a new writer gets caught. Row N5 of the mutation table breaks the scan and
shows the floor failing.

## Each guard, broken on purpose

`plan-isolation-mutation-r2.log` is the round-2 table. It ran at 02:42:36Z on the round-2 **working tree**, fifteen
minutes before `2adb5ce` recorded it; the only round-2 capture taken after the commit is `plan-isolation-full-r2.log`.
One line changed per mutation, the guard and orchestrator files run together (51 tests) for the control and M1–M6,
then all 13 guarded files — the six sources plus the plan, board, and preview outputs a broken run can touch — are
restored and md5-checked before the next mutation. The log ends with a validity line
(`mutations intended: 8; labelled applied: 8; labelled NOT APPLIED: 0`) because an earlier attempt at this table had
four mutations whose perl programs silently failed: a deletion or a typo produced a green run that looked like a
passing guard. `plan-isolation-mutation.log` is the round-1 six-mutation table, kept for lineage.

| # | Mutation | Result | Caught by |
| --- | --- | --- | --- |
| — | control, unmutated tree | exit 0, 51 pass / 0 fail | nothing, by construction |
| M1 | `workspaceRoot()` ignores the override (seam inert) | exit 1, 44 pass / **7 fail** | path-redirect, applied-edit, rollback, preview, and three orchestrator write tests |
| M2 | the `isAbsolute` check is dropped | exit 1, 50 pass / **1 fail** | a relative or empty override is ignored |
| M3 | `schematicPath` stops following the workspace | exit 1, 50 pass / **1 fail** | an absolute workspace override redirects every project path |
| M4 | regenerated schematic preview written into the repository | exit 1, 50 pass / **1 fail** | a redirected workspace keeps regenerated previews out of the repository |
| M5 | the orchestrator test file points back at the tracked fixture | exit 1, 47 pass / **4 fail** | the wiring guard, plus three approval write tests |
| M6 | the helper never exports the override | exit 1, 47 pass / **4 fail** | applied-edit, rollback, and the two approval write tests |
| M7 | the real job runs with the override deleted mid-test | exit 1, 5 tests: 4 pass / **1 fail** | the opt-in integration test, and the repo files it proves: the mutated job **rewrote** `pcb-front.svg`, `pcb-back.svg` and `routed.kicad_pcb` in the repository and **created** `artifacts/reference/unrouted.kicad_pcb` |
| M8 | a writer file names `reference-plan.json` in a form the old pattern missed | exit 1, 8 tests: 7 pass / **1 fail** | the wiring guard's literal check, which round 1 did not have |

M7 and M8 were run over one file each (the job file, the guard file), which is why their totals are 5 and 8 rather
than 51; the log's own per-row `tests=` line is the source for every count in this table.

M7 is the clearest picture of what the seam is for: with the override gone, the job's publish step rewrites three
tracked files and creates a fourth in the repository, and the isolation assertion is what stops it. M5's extra
failures vary between runs — that is the bug itself: with the shared file back in play, which assertion loses depends
on where the truncation lands, while the wiring guard fails every time.

The first mutation pass also omitted `artifacts/reference/design.kicad_sch` from the restore list, and its M1 run
regenerated that file with fresh UUIDs — a direct demonstration of the pre-fix write reaching a tracked file. The
file was restored from `9f305b1`, the restore list was widened, and both tables above were run from that state.

### Rounds 3 and 4: the discovered-writer guard, broken on purpose

`plan-isolation-guard-r4.log`, on `ba4800d` (recorded in the log's own header). Each row runs only
`tests/workspace-isolation.test.ts` (9 tests), so a failure is the guard failing rather than a mutated writer
crashing on its own. Six mutations were prepared, six landed, and every one of them failed the guard; the log ends
with `mutations intended: 6; labelled applied: 6; labelled NOT APPLIED: 0; control rows: 1; limit rows: 2`, and restores
and md5-checks the mutated file after each row (the guard file's md5 at start and end is the same,
`52b3593dfba11efc38cde7c0682e3f17`, and the trigger count ends where it began, at 7):

| # | Mutation | Result | Failing test |
| --- | --- | --- | --- |
| N0 | control, unmutated tree | exit 0, 9 pass / 0 fail, `triggers_left=7` | — |
| N1 | every `createIsolatedWorkspace` mention in `tests/agent-live.test.ts` renamed, so the file no longer calls the helper | exit 1, 8 pass / **1 fail** | a test file that writes the workspace claims a private copy of it |
| N2 | a new file `tests/zz-synthetic-writer.test.ts` calls `applyPlanEdits(` with no helper | exit 1, 8 pass / **1 fail** | the same, naming the new file |
| N3 | the new writer takes the helper but names `reference-plan.json` in a comment | exit 1, 8 pass / **1 fail** | no writer but the guard itself names the tracked fixture |
| N4 | the new writer calls `regenerateSchematic(` instead | exit 1, 8 pass / **1 fail** | the same discovery test, on a different trigger |
| N5 | all seven trigger strings in the guard renamed to `zzDisabled…`, so the scan matches no real writer | exit 1, 8 pass / **1 fail**, `triggers_left=0` | the floor: `the scan missed tests/agent-live.test.ts, so a broken scan would pass this guard green` |
| N6 | the new writer's only isolation evidence is a **comment** naming the helper module and the call | exit 0, 9 pass / 0 fail — not caught | nothing: this row demonstrates the documented limit, it is not a passing guard |
| N7 | one trigger, `approveProposal(`, deleted from the array — the two live agent writers lose a match | exit 1, 8 pass / **1 fail**, `triggers_left=6` | the floor again, on a single deletion: `the scan missed tests/agent-live.test.ts, so a broken scan would pass this guard green` |
| N8 | one trigger, `executeWriteTool(`, deleted — a string no test calls today | exit 0, 9 pass / 0 fail — not caught | nothing: the floor names today's writers, and that trigger is not one of them |

N1 renames the import binding as well as the call, which would break that file if it ran; it does not run, because
each row executes only the guard, and the guard reads the file as text. That is deliberate: a mutation whose file
crashes on a syntax error would prove nothing about the guard.

N5 is the row that replaces the dead `writers.length > 0` assertion. Without the floor, renaming the triggers makes
the scan find only the guard file, the marker loop is satisfied by its own exemption, and every row above would have
passed green. With it, the broken scan fails.

N2 is the finding round 2 could not make: the guard has no list to forget. The row is bracketed by evidence that the
failure came from the new file and not from tree drift — immediately before it, the same command on the same tree
without the synthetic file reports exit 0, 9 pass / 0 fail. The synthetic file also gives a second piece of evidence:
while it exists, `git status --porcelain` reports `created_files=1`, which is the count the round-2 loops did not take.

N7 and N8 were added in round 4 because N5 proves less than it looks: it deletes all seven triggers at once. A single
deletion is the realistic mistake, so N7 deletes one. It happens to be the load-bearing one — over the three writer
files today, `approveProposal(` is the *only* trigger either agent file matches (`grep -c` over each file: 1 hit in
`tests/agent-live.test.ts`, 11 in `tests/agent-orchestrator.test.ts`, none of the other six), so removing it makes both
writers invisible while six triggers still work. The floor fails anyway. N8 deletes `executeWriteTool(`, which no test
calls, and the guard stays green. The two rows together are the honest shape of the mechanism: the list is falsifiable
where today's writers touch it and silent where they do not. `executeWriteTool(` stays on it because
`src/server/agent/tools.ts:381-382` dispatches `schematic_regenerate` and `build_route` through that call — an argument
from source, which this table cannot make for itself.

N6 is the honest counterpart. The marker is a text test, so a writer that merely comments about the helper satisfies
it and the guard stays green. The row is written to fail to be caught, and it is labelled `limit` in the log rather
than counted as a mutation, so the table's caught count cannot be read as "the guard proves isolation". What the
guard buys is that a writer must *say* it is isolated in the exact form the helper produces; what actually keeps the
fixture clean is the write-side tests and the repeat loops. See Limits.

## The real job inside a private workspace

`plan-isolation-jobs-integration-r4.log` runs the opt-in end-to-end test inside a private workspace
(`HUM_RUN_INTEGRATION=1 node --test --experimental-strip-types tests/jobs.test.ts`, on `ba4800d`): exit 0, 5 tests,
5 pass, 0 fail, the real build/route job test itself taking 9.55 s of a 10.15 s file. The test's own assertion is that
both previews exist under its temp root with an mtime after launch, which only holds if the job wrote there. The log
pairs the md5 of every tracked workspace path before launch with the same hash after the run: the plan,
`routed.kicad_pcb`, `design.kicad_sch` and all three previews are `UNCHANGED`, `unrouted.kicad_pcb` is `absent` on
both sides, the untracked-path count goes 0 → 0, and the `git status --porcelain` footer is empty. Round 4 adds a
second comparison block for the seven **gitignored** paths the workspace can reach — `artifacts/reference-unrouted.*`,
the schematic outputs, `routed.kicad_prl`, `fixtures/two-pad-board.kicad_prl` — because `git status` cannot see those
at all; here all seven are `UNCHANGED`. M7 above shows `unrouted.kicad_pcb` appearing in the repository once the
override is deleted, so its absence here is the seam working, not the job failing to write.

The earlier capture, `plan-isolation-jobs-integration.log`, said something different and is kept only to explain
why: it ran at 02:30:53Z, after `1edd86c` but while `tests/jobs.test.ts` still carried uncommitted changes — its own
`git status` footer lists `M tests/jobs.test.ts` — and its comparison line reads
`CHANGED artifacts/reference/unrouted.kicad_pcb before=(absent)`. That was a mid-edit state, not the merged one, and
this document previously asserted the opposite of it in prose. Round 3 replaced both the log and the sentence, and
round 4 re-took the capture on the tree that merges.

## Acceptance criteria

| Ticket criterion | Evidence |
| --- | --- |
| 20 consecutive default `node --test` runs of every workspace-touching file finish with 0 failures | `plan-isolation-repeat-r4.log`: 20 runs over the eight files (`workspace-isolation`, `agent-orchestrator`, `agent-live`, `agent-tools`, `agent-tool-schemas`, `exports`, `engine-api`, `jobs`), every one `exit=0`, 83 tests / 81 pass / 0 fail / 2 skipped, `RESULT: red=0/20 dirty_runs=0/20` with `created_files=0`, `modified_tracked=0` and `ignored_rewritten=0` per run. `plan-isolation-repeat-r3.log` is the same loop one guard version earlier, and `plan-isolation-repeat-r2.log` ran the round-2 working tree four minutes before `2adb5ce` (82 tests) with a dirtiness counter that could not see a created file and could not tell the pending edits from the run's own; round 1's `plan-isolation-repeat.log` ran seven files before the job file joined the isolated set |
| `fixtures/reference-plan.json` is byte-identical to HEAD after every run | the repeat logs report `fixture_changed=no` on every iteration, with the worktree md5 `47111824bde66d58969c9820f16611e7` stable. Round 2 called that value "the `9f305b1` blob", which it is not: the blob md5 is `e06ad9d4c5b6b09af8cd9c1cea4146f4`, and the two can never match on this machine because `core.autocrlf=true` checks the file out with CRLF. The invariant that means something is `git diff --quiet <ref> -- fixtures/reference-plan.json`, which `plan-isolation-full-r4.log` records as clean at the end of the 3× full-suite loop, along with `git diff --quiet HEAD` for the whole tree |
| Existing acceptance tests unchanged | Round 1 (`1edd86c`) touches 19 paths: **12** are the evidence logs in `artifacts/imaan-agent/`, and the 7 real files are `README.md`, `apps/web/README.md`, `src/server/engine.ts`, `tests/agent-live.test.ts`, `tests/agent-orchestrator.test.ts`, `tests/helpers/isolated-workspace.ts`, `tests/workspace-isolation.test.ts`. Round 2 (`2adb5ce`, 10 paths) adds `tests/jobs.test.ts` (9 added / 4 removed) and widens the wiring guard; `eb69601` adds only this document and `plan-isolation-full-r2.log`. On assertions: `tests/agent-orchestrator.test.ts` and `tests/jobs.test.ts` have **0** changed lines containing `assert` (`git show <c> -- <file> | grep -cE '^[-+].*assert'`), and all 18 orchestrator `finally { restore(before); }` blocks are intact (`grep -A1 'finally {' … | grep -c 'restore(before);'` = 18; the file's 19th `finally` is a different cleanup). Round 2 claimed "neither round edits an assertion", which is wrong for `tests/agent-live.test.ts`: it shows 4 removed and 5 added `assert` lines. Four of those pairs are the same assertions re-indented when the body left the restore block — under `git diff -w 1edd86c^ 1edd86c -- tests/agent-live.test.ts` the only assert-bearing change is the one genuinely new line, `assert.notEqual(readFileSync(workspace.planPath, 'utf8'), before, …)`. Rounds 3 and 4 each change one file, `tests/workspace-isolation.test.ts` — the guard, not an acceptance test — and round 4 adds no assertion and removes none: `git show -w ba4800d` contains one assertion-shaped change, an `assert.deepEqual` moved inside the `try` so it fails before the restore runs, with the same predicate and the same message. So: no existing assertion's predicate changed, one was added in round 1, and `src/` moves only inside the `workspaceRoot()` seam |

## Gates

Rounds 3 and 4 change `tests/` and documentation only, so the gates that matter are the Node ones. Rows say which tree
each capture measured, from the `tree: ` line in the log where it has one and from the timestamps in the log table
above otherwise.

| Gate | Result | Log |
| --- | --- | --- |
| the eight workspace-touching files, 20× on `ba4800d` (guarded tree, clean) | exit 0 every iteration — 83 tests, 81 pass, 0 fail, 2 skipped; `RESULT: red=0/20 dirty_runs=0/20`, `created_files=0`, `modified_tracked=0` and `ignored_rewritten=0` on all 20 runs | `plan-isolation-repeat-r4.log` |
| the same guard with the seam broken, must fail **without** writing the repository | same mutation in both rows. `33a5b87`'s guard: exit 1, 5 pass / 4 fail, `dirty_now=3`, plan + `design.kicad_sch` + `schematic.svg` all rewritten, cleanup required. `ba4800d`'s guard: exit 1, the same 5 pass / 4 fail and the same four test names, `dirty_now=0`, every watched hash equal to the baseline printed at the head of the log | `plan-isolation-selfclean-r4.log` |
| same loop, 20× on the round-2 working tree | exit 0 every iteration — 82 tests, 80 pass, 0 fail, 2 skipped, `RESULT: red=0/20 dirty_fixture_writes=0/20`. It ran 02:44:33Z→02:47:22Z, before `2adb5ce` (02:48:57Z), so it is **not** a post-commit capture. Its `tracked_dirty=4` on all 20 rows is not the suite writing files: those four are exactly the non-log paths `2adb5ce` then committed (`README.md`, `apps/web/README.md`, `tests/jobs.test.ts`, `tests/workspace-isolation.test.ts`), which is the weakness of a dirtiness counter taken on an uncommitted tree | `plan-isolation-repeat-r2.log:2`, `git show --name-only 2adb5ce` |
| full suite `node --test --experimental-strip-types tests/*.test.ts`, 3× on `ba4800d` | exit 0 each time — 141 tests, 139 pass, 0 fail, 2 opt-in skips, 31.6/33.6/31.5 s; `created_files=0` and `modified_tracked=0` every run, `git diff --quiet 9f305b1 -- fixtures/reference-plan.json` and `git diff --quiet HEAD` both clean at the end, and one gitignored rewrite named below | `plan-isolation-full-r4.log` |
| same, 3× on `33a5b87` | exit 0 each time — 141 tests, 139 pass, 0 fail, 2 opt-in skips, 32.0/32.3/33.2 s, before the ignored-path column existed | `plan-isolation-full-r3.log` |
| same, 3× on `2adb5ce` | exit 0 each time — 140 tests, 138 pass, 0 fail, 2 skipped; `fixture_changed=no`, `tracked_dirty=0` | `plan-isolation-full-r2.log` |
| same, 3× on the round-1 tree | exit 0 each time — 140 tests, 138 pass, 0 fail, 2 skipped, but runs 1–2 report `tracked_dirty=4` and run 3 reports 0. The log does not name the paths, so the cause is not recorded; a run taken on an uncommitted tree cannot distinguish the suite's writes from the edits pending in it, which is why the round-3 and round-4 loops run only on a clean tree | `plan-isolation-full-repeat.log` |
| the full suite as one run on the round-1 tree | exit 0 — 140 tests, 138 pass, 0 fail, 2 opt-in skips, 35.7 s | `plan-isolation-node-full.log` (round-1 tree: it names the round-1 wiring test) |
| the guard, broken on purpose (control + 6 mutations + 2 limit rows, `ba4800d`) | six mutations landed and all six failed the guard; the two limit rows (N6, N8) pass by design; `mutations intended: 6; labelled applied: 6; labelled NOT APPLIED: 0`, `untracked (non-local) paths: 0`, `modified tracked (non-local) paths: 0` | `plan-isolation-guard-r4.log` |
| the isolation guards, broken on purpose (8 mutations, round-2 tree) | M1–M8 each failed, `mutations intended: 8; labelled applied: 8; labelled NOT APPLIED: 0` | `plan-isolation-mutation-r2.log` |
| the real build/route job inside a private workspace, `ba4800d` | exit 0 — 5 tests, 5 pass, 0 fail; seven tracked paths `UNCHANGED`, seven gitignored paths `UNCHANGED`, `unrouted.kicad_pcb` absent before and after, untracked paths 0 → 0 | `plan-isolation-jobs-integration-r4.log` |
| `cargo test --workspace` | exit 0 — 198 passed, 0 failed | `plan-isolation-cargo-test.log` (round 1; no `crates/**` change since) |
| `cargo clippy --workspace --all-targets -- -D warnings` | exit 0 — no diagnostics | `plan-isolation-clippy.log` (round 1) |
| `npm run web:test` | exit 0 — 13 files, 35 tests passed | `plan-isolation-web-test.log` (round 1), `plan-isolation-web-test-r2.log` (round 2) |
| `npm run web:build` | exit 0 | `plan-isolation-web-build.log` (round 1). The previous version of this row said "no `apps/**` change since", which is false: `apps/web/README.md` changed in `1edd86c` and `13f6cdf`. No app source, config or public asset changed after the capture, and a README is not a build input, so the gate stands on that narrower reason |
| `npm audit --omit=dev` | exit 0 — found 0 vulnerabilities | `plan-isolation-audit.log` (round 1; no dependency change since) |
| strict `tsc`, seam + helper + guard + job file | exit 0 — no diagnostics, on `ba4800d`; the `ProjectWorkspace` type comes from `engine.ts`, where it is declared, so the TS2459 that `tests/jobs.test.ts` carried before this change stays gone | `plan-isolation-tsc-strict-r4.log`, `plan-isolation-tsc-strict-r3.log`, `plan-isolation-tsc-strict-r2.log` (pass 1) |
| strict `tsc`, adding the two rewired agent files | exit 2 — the same 5 pre-existing `tests/agent-orchestrator.test.ts` diagnostics as round 1, same lines and codes, none introduced here | `plan-isolation-tsc-strict-r2.log` (pass 2), `plan-isolation-tsc-strict.log` |

Rounds 2–4 change no `crates/**` or `src/**` file, so the Rust and audit captures stay the round-1 logs, and the
`benchmark` CI check re-runs the Rust build, tests and quality gate on the merged tree. For PR #30 that check completed
with conclusion `success` for `1edd86c` and `2adb5ce` (run 47254662718, 02:50:26Z→02:51:25Z). For PR #31 it ran on
every push and passed each time, including `52c987a` (run 47261755977, 03:47:15Z→03:48:20Z) and `798beaf` (run
47264148395, 04:07:06Z→04:08:05Z). The check does not run the Node agent suite, so the Node evidence for the merging
head is local: `plan-isolation-full-r4.log` ran the whole suite three times on `ba4800d` — the tree this document
describes, apart from the documentation and log commit on top of it.

Every exit code was written by the command itself, not inferred from a pipeline.

### Counting what a run leaves behind

Round 2's loops counted only `^ M` lines from `git status --porcelain`, so a run that *created* a file was invisible to
them — and `plan-isolation-jobs-integration.log`, plus M7 above, show that a run really can. The same column carried a
second trap: on an uncommitted tree it cannot tell a run's writes from the edits already pending, which is why
`plan-isolation-repeat-r2.log` reads `tracked_dirty=4` twenty times (the four files that commit later recorded) while
`plan-isolation-full-r2.log`, taken on a clean tree after the commit, reads 0. Round 3 counts both kinds of dirt —
`created_files` (`^??`) and `modified_tracked` (`^ M`) — excluding only the local directories `.qoder/`,
`docs/reviews/` and `research/`, prints the offending `git status` lines for any run that trips either counter, and
runs only on a clean tree so that a non-zero count means the run. The counter earned its keep while it was being
written: an earlier 20-run pass flagged `dirty_runs=1/20`, and the flagged path was this document, edited while the
run was in flight.

Round 4 added a third column, because `git status` has a ceiling this ticket should not lean on: **it cannot see a
gitignored path being rewritten.** `artifacts/reference-unrouted.*`, `artifacts/reference-schematic.*`,
`artifacts/reference/routed.kicad_prl` and `fixtures/two-pad-board.kicad_prl` are ignored by design (they are
generated), so a test that tramples them leaves a perfectly clean `git status`. The round-4 loops md5 that set before
and after each run and report `ignored_rewritten`, and the column immediately produced a fact the earlier loops could
not have: **the full suite rewrites `artifacts/reference-unrouted.kicad_pcb` every time**
(`b37d4e6a3453637fb6f4e54c5f54e6ac` → `222006d915aa7566290e2b468c54cc2b`, `plan-isolation-full-r4.log`), while the
eight-file guarded loop never does (`ignored_rewritten=0` on all 20 runs of `plan-isolation-repeat-r4.log`) and the job
integration run leaves all seven unchanged. The writer is `tests/builder.test.ts:12`, which passes that path to the
board builder from its own module URL rather than through `workspaceRoot()`. It is not a failure of this ticket —
that path is gitignored output the reference workspace does not protect, the file is not an input to anything, and the
round-4 logs list it by name rather than leaving it to a reader who later wonders what a run touched. What it does
show is the boundary of the seam: `workspaceRoot()` covers the plan and the reference outputs, and a test that builds
its own path from `import.meta.url` still lands in the repository.

### Measurement defects found by the measurement scripts

Five of these captures were wrong in the script before the committed version was right — the defective outputs were
never committed, which is why they are described here instead of shipped as logs. Each fix is in the script, not the
tree:

- **The integration comparison read the wrong column.** The first version built its before/after table with
  `paste … | cut -d' ' -f3`, which selected the path from the `AFTER` line rather than its hash. Every row came out
  `CHANGED` and `unrouted.kicad_pcb` came out `CREATED-IN-REPO`: a clean run reported as a leak. The committed log
  derives the table from the `BEFORE`/`AFTER` lines by field position, which is why its rows read `UNCHANGED`.
- **The `tsc` capture appended to its own previous output.** Its header lines lacked a redirect, so the file began
  with the tail of an earlier run. The committed capture is a single fresh run carrying the command, the tree and the
  exit code.
- **The 20-run loop flagged its own author.** The `dirty_runs=1/20` pass above was this document being edited while
  the loop ran; the committed numbers come from the re-run.
- **Round 4's trigger counter matched a string the guard does not contain.** `triggers_left()` looked for
  `^  'approveProposal',`, but the array entries are `'approveProposal(',` — with the parenthesis. The count was 0 on
  every row including the control, which is the vacuity the writer floor exists to catch, in the instrument that
  measures it. Fixed pattern, control reports 7.
- **Round 4's N7 and N8 mutations deleted nothing.** The perl programs ended in `\(',\n`; this checkout is CRLF
  (`core.autocrlf=true`), so `\n` was preceded by `\r` in the file and both patterns matched zero lines. N7 came back
  `exit=0` and was labelled `NOT APPLIED` — a passing row that looked like a guard that had missed a deletion, when
  the deletion had never happened. With `\r?\n` the trigger count drops 7 → 6 and the floor fails, as the committed log
  records.

The pattern behind all five is the defect this ticket is about: a derived claim that was not re-read from the output it
summarizes. Two of the five were only visible because a control row existed that *should* have produced a non-zero
number.

## Limits, stated plainly

- The `benchmark` CI check runs `cargo build/test -p humming-router-cli`, the benchmark gate, and
  `tests/native-router-benchmark.test.ts`. It does not run the agent suite, so this race — like the earlier agent
  work — is verified locally and gated by review, not by CI.
- `tests/agent-orchestrator.test.ts` carries 5 strict-mode diagnostics that predate this change (a `{ ...entry }`
  spread over `unknown` at line 190 and `HistoryEntry` union narrowing at 489-492). They are unchanged here and the
  file is not typechecked by any gate; fixing them is separate work.
- Isolation is per test file, not per test. Top-level tests inside one file still share that file's private copy, and
  that is safe for a reason no guard here enforces: `node:test` runs the top-level tests of a file serially unless a
  test asks out of that order (`{concurrent: true}`) or a body forgets to `await`. The guarded invariant is therefore
  "one writer set per file, and one writer at a time inside the file" — the first half is mutation-proven, the second
  half is a runner default this suite relies on but never asserts.
- Discovery is bounded by the trigger list. The guard scans for seven call sites (`approveProposal(`,
  `applyPlanEdits(`, `backupPlan(`, `executeWriteTool(`, `startBuildJob(`, `regenerateSchematic(`,
  `regeneratePcbPreview(`). An eighth workspace API, or a test that writes `project.planPath` with `writeFileSync`
  directly, is invisible to it. `plan-isolation-guard-r4.log` N4 shows a different trigger being picked up; nothing
  shows an unnamed one being picked up, because that is what this limit says.
- The list is falsifiable unevenly. Of the three writers today, `tests/agent-live.test.ts` matches exactly one trigger
  (1 hit), `tests/agent-orchestrator.test.ts` one (11 hits) and `tests/jobs.test.ts` one (7 hits); the other five
  triggers match no test file. So deleting `approveProposal(` — guard row N7 — blinds the scan to two writers and the
  floor fails, but deleting `executeWriteTool(` — row N8 — changes nothing measurable and the guard stays green. An
  entry that exists for tomorrow's writer cannot be proven by today's run, and N8 is where the table says so.
- The scan reads test sources as text, so a writer reached over HTTP is invisible to it. Three app routes contain
  triggers — `apps/web/src/app/api/agent/approve/route.ts:10`, `apps/web/src/app/api/jobs/build/route.ts:8`,
  `apps/web/src/app/api/schematic/regenerate/route.ts:9` — and a Node test that POSTed to a live server would write the
  shared workspace while its own file matched none of the seven strings. No test does that today: the only files naming
  those routes live under `tests/web/`, and each one `vi.stubGlobal('fetch', …)`, so the handler never runs in the
  suite. A future server-booting integration test needs the scan widened to `apps/` or its writer marked by hand.
- The isolation marker is a text test, not a call graph. It asks whether a file contains the helper's module path and
  `createIsolatedWorkspace(`, so a comment carrying both satisfies it — guard row N6 demonstrates that passing
  through the scan on purpose. Making the marker behavioural would mean executing the candidate file and observing
  where it writes, which is the loop and mutation tables rather than a guard that runs in every suite.
- The guard's restore covers the paths its own tests can reach, not every path a broken seam can dirty.
  `TRACKED_OUTPUTS` names the plan, `artifacts/reference/design.kicad_sch` and
  `apps/web/public/reference/schematic.svg`, because tests 5–7 call `applyPlanEdits`, `backupPlan` and
  `regenerateSchematic`. `regeneratePcbPreview` writes `pcb-front.svg` and `pcb-back.svg`
  (`src/server/engine.ts:100-120`) and the job publishes `routed.kicad_pcb`; the guard never calls those, and a future
  test that added such a call to this file would have to widen `TRACKED_OUTPUTS` or dirty the tree again.
- The restore is a byte snapshot, not a lock. It writes back what it read when the test started, so if some other
  process legitimately changed one of those paths mid-test, the restore reverts it. Nothing else writes the plan while
  a suite runs — which is the property the rest of the ticket measures — so this is a safety net, not a substitute for
  the isolation.
- The scan reads one directory, not a tree: `readdirSync(join(repoRoot, 'tests'))` filtered to `.endsWith('.test.ts')`.
  That matches the files the Node suite actually runs (`npm test` is `node --test … tests/*.test.ts`), and `tests/web`
  belongs to the separate Vitest/JSDOM suite, so no writer is currently outside it — `grep` for the seven triggers
  over `tests/web/` and `tests/helpers/` finds none. A future writer in a subdirectory would be missed by the guard,
  the repeat loops and `npm test` alike.
- The floor list is a list. `KNOWN_WRITERS` names today's three writers so a silently broken scan cannot pass; it does
  not make the guard complete, and it must be extended if one of those files stops writing the workspace, or the
  assertion becomes the thing that is wrong. That second half is deliberate friction: a writer that stops writing
  fails this guard until someone deletes it from the floor, so the list has to be re-read whenever the suite changes.
- Round 2's claim that the guard "forces the race question to be asked" by naming the three writer files was
  overstated: a list only catches what it lists. It is now a scan; the residual risks are the three bullets above.
- Reader-side files are protected transitively, not by the seam. `tests/builder.test.ts:11`,
  `tests/exports.test.ts:8`, `tests/native-router.test.ts:14`, `tests/pipeline.test.ts:38`,
  `tests/schematic.test.ts:12` and `tests/schematic-svg.test.ts:12` build the tracked plan path from their own
  module URL, and `tests/agent-tools.test.ts` reads it through `validateToolCall` — which is how the original
  failure surfaced. They still open `fixtures/reference-plan.json`. They are safe because no writer writes it any
  more, which is what the write-side guards and the repeat loops demonstrate, not because they were redirected.
  The same module-URL habit makes `tests/builder.test.ts:12` write `artifacts/reference-unrouted.kicad_pcb` into the
  repository on every full suite — a gitignored output, invisible to `git status`, named in the round-4 logs.
- `src/server/engine.ts` reads a test-only environment variable in production code. A server started with
  `HUM_TEST_WORKSPACE` set to an absolute path resolves the whole reference workspace somewhere else. The seam is one
  function and only an absolute value is honoured. No production or app code sets the variable:
  `grep -rn HUM_TEST_WORKSPACE src apps/web/src crates tests` finds exactly one reader, `src/server/engine.ts:52`, and
  the setters are the helper (`tests/helpers/isolated-workspace.ts:24` and `:29`) plus the guard's own harness, which
  sets it six times through its `ENV_NAME` constant and restores the previous value. The earlier sentence here claimed
  nothing outside the helper sets it, which was wrong in exactly the way that matters least but reads worst.
- Child processes inherit that variable. `src/engine/client.ts:20` and `src/engine/router.ts:48` spawn without an
  `env` option, so the Rust engine and any server a test starts see `HUM_TEST_WORKSPACE` too. `grep` over `crates/`,
  `src/` and `apps/` finds exactly one reader — `src/server/engine.ts:52` — plus copies of that same source inside
  the gitignored `apps/web/.next/` build output, which is compiled rather than executed. So the inherited value is
  inert: the engine takes its paths as arguments, and the redirect it can see is the same one its caller already
  applied.
- These captures are from one Windows machine. The logs record `/c/Users/Admin/Documents/hummingpcb` and `%TEMP%`
  paths, and the worktree md5s (`47111824…` for the plan) hold only under this checkout's `core.autocrlf=true`. The
  claims that transfer are the counts, the exit codes and `git diff --quiet`, which is why the document leads with
  those and treats a raw hash comparison against a blob as meaningless.
- The guard compares strings, not inodes. `path.startsWith(root)` in
  `tests/workspace-isolation.test.ts` and the helper's temp root are not canonicalized, so a junction or symlink
  inside the temp tree, or a different drive-letter spelling on Windows, would satisfy or defeat the assertion
  without changing where bytes land. `mkdtempSync(join(tmpdir(), …))` produces the plain path both sides compare.
- The helper can leak a temp directory. `tests/helpers/isolated-workspace.ts` has no `try`/`finally` between
  `mkdtempSync` and the plan copy, and `cleanup()` runs from `after()`, which a crashed process never reaches. The
  result is an orphan under `%TEMP%`, never a repository write. It is left as is because no test can prove a
  cleanup guard: asserting on a temp directory that a killed process failed to remove is not observable from inside
  the run that follows it.
- The preview guard (`a redirected workspace keeps regenerated previews out of the repository`) calls the real
  engine, so it needs the Rust binary and KiCad that the README already lists as prerequisites. It is not wrapped in
  a `skip`: an environment without them fails the file loudly instead of reporting a guard as green while never
  running it, which is the same choice `tests/engine-api.test.ts` made before this change.
- `artifacts/imaan-agent/audit.jsonl` is still written against `repoRoot` and is not workspace-redirected. That is
  deliberate: `src/server/agent/audit.ts` only ever `appendFileSync`s one complete JSON line at a time, so it has no
  truncate-then-refill window, the path is the product's own audit trail, and the file is gitignored.
- Isolation covers the reference workspace only. A future second project id would need its own fixture copy; the
  seam takes the id, so that is a helper change rather than a re-plumbing.
