# SMO-140 — the default gates did not run or lint the router

Ticket: [SMO-140](https://linear.app/smoosa/issue/SMO-140/review-h1-npm-test-skips-the-native-router-s-tests).
Branch `fix/router-test-gate`. Captures below were taken on this machine (Windows, Node 24, Rust 1.100) except `gate-140-ci-run.log` and `gate-140-ci-green.log`, which are ubuntu-latest runner jobs transcribed from the Actions API. The transferable claims are the counts, exit codes and command strings, all of which a reviewer can re-run.

## The defect, in numbers

`cargo metadata --no-deps` reports 7 workspace packages. Two commands were the Rust gate:

| Command | Where it is the gate | Test binaries it runs | Tests it runs |
| --- | --- | --- | --- |
| `cargo test --manifest-path crates/engine/Cargo.toml` | `package.json` `scripts.test`, step 1 | 2 of 27 | 2 of 198 |
| `cargo test -p humming-router-cli` | `.github/workflows/native-router-benchmark.yml`, "Test router CLI" | 5 of 27 | 5 of 198 |

The binary column counts `Running` lines, which is the basis `gate-140-repro.log` measures (`A_npm_test_rust_step targets=2`, `B_ci_rust_step targets=5`, `W_workspace_not_a_gate targets=27`). The 34 used elsewhere in this document is that 27 plus the 7 `Doc-tests` binaries, so the two old commands each also printed one doc-test result line — 3 and 6 `test result:` lines respectively, against 34 for the workspace. The test counts are the same either way.

The two sets are disjoint, so between the local default gate and CI, **7 of 198 Rust tests ever ran**. Everything in `crates/router/algorithms/tests/` (9 files, 117 `#[test]` functions — the package has 121 including its 4 lib tests), `crates/router/engine/tests/` (18), `crates/router/io/tests/` (25), `crates/router/geometry/tests/` (6) and `crates/router/types/tests/` (5) ran only when a person typed `cargo test --workspace` — which is why the release documents could quote "198 Rust tests" while neither gate could observe any of them failing.

The arithmetic a reviewer can redo from the files: 198 = 2 (`crates/engine/src`) + 175 (`crates/router/*/tests/*.rs`: 117 + 25 + 18 + 6 + 5 + 4) + 21 (`#[test]` in `crates/router/*/src`). The CLI's 4 integration tests were the only router tests CI reached, which is why they are absent from the invisible list above.

`artifacts/native-router/cargo-workspace-test.log` is the proof that the number was real and the gate was not: that committed log — added by `bc8e43c`, "feat(router): refresh PCB previews and verify native release", the SMO-139 release-evidence commit — contains a genuine workspace run: 34 test/doc-test targets, 198 passed. It was recorded by hand while no gate could reproduce it.

## Reproduction: five red tests, both gates green

`gate-140-repro.log`. One `assert!(false)` probe was appended to one integration file in each previously-unreachable package (`algorithms/tests/expansion.rs`, `io/tests/roundtrip.rs`, `engine/tests/validate.rs`, `geometry/tests/geometry.rs`, `types/tests/core.rs`), so `git status` showed `modified_tracked=5`:

| Command | Control (clean tree) | With 5 failing tests |
| --- | --- | --- |
| `npm test`'s Rust step | exit 0, 2 targets, 2 passed | **exit 0**, 2 targets, 2 passed |
| CI's Rust step | exit 0, 5 targets, 5 passed | **exit 0**, 5 targets, 5 passed |
| `cargo test --workspace` | exit 0, 27 test targets, 198 passed | exit 101, first red target, aborted |

A reviewer who broke the router could not learn about it from either gate. That is the whole ticket.

## Fix

Three commits, one per defect the ticket names:

- `693b44f` — `package.json` `scripts.test` step 1 became `cargo test --workspace`, and the CI step became "Test Rust workspace" running the same command. CI also runs `tests/gate-coverage.test.ts`, so a later narrowing fails inside the gate it narrows. The guard is enforced locally too: `npm test`'s last step is `node --test tests/*.test.ts`, which picks the file up by glob — its 6 tests are part of the 147 counted in the battery below.
- `58f99ff` — the guard's coverage floor (see G6 below). The first draft asserted `outsideEngine > 0`, which moving nine of the seventeen discovered files aside left green at 8: the same vacuity that made round 2 of SMO-180's writer guard dead.
- `4e41893` — CI runs `cargo clippy --workspace --all-targets -- -D warnings` as its own step, `crates/engine/Cargo.lock` is deleted, and the guard gained the matching lint rule. The member lock was dead weight: `cargo metadata --manifest-path crates/engine/Cargo.toml` reports `workspace_root: C:\Users\Admin\Documents\hummingpcb`, so Cargo reads the root lock and never that file. Deleting it left `Cargo.lock` byte-identical and `cargo test --workspace` green.
- `979459e` — the `clippy::manual_clamp` that CI's new lint step found in Linux-only code (see "CI ran the widened gate, and it failed").
- `8484ff5` — the two guard holes an independent review found (see "Round 2").

## Proof the widened gate reaches every package that was invisible

`gate-140-probe.log`, same five probes:

| Command | Result |
| --- | --- |
| `cargo test --workspace` | exit 101, 1 red target — fail-fast aborts at the first, so this row alone does not prove reachability of the other four |
| `cargo test --workspace --no-fail-fast` | exit 101, 27 test targets run, **5 red targets, 5 failed tests** — each probe site individually caught |

`--no-fail-fast` is used only for the enumeration; the gate itself is the plain command, and its non-zero exit is what blocks a merge.

## The guard, broken on purpose

`tests/gate-coverage.test.ts` has six tests. `gate-140-guard.log` breaks it one row at a time, verifies the mutation landed before running the guard, and restores the tree afterwards (`git checkout HEAD --` for text edits, `mv` for the directory row). Guard md5 `a1267a089bdc719b8155d878597cde4c`, workflow md5 `0647a67a0f2804c9db3861609bfccccb`, tree `4e41893`.

| Row | Mutation | Expected | Result |
| --- | --- | --- | --- |
| G0 | none | green | exit 0, 6/6 pass |
| G1 | `scripts.test` back to `--manifest-path crates/engine/Cargo.toml` | caught | exit 1, 2 failures (tests 1 and 2) |
| G2 | CI Rust step back to `-p humming-router-cli` | caught | exit 1, 1 failure (test 3) |
| G3 | CI's `cargo test` step deleted | caught by floor | exit 1, 1 failure — "no workflow step runs cargo test" |
| G4 | CI stops running `gate-coverage.test.ts` | caught | exit 1, 1 failure (test 5) |
| G5 | CI writes `cargo test --workspace --exclude humming-router-algorithms` | caught | exit 1, 1 failure — the magic word plus a carve-out is still a narrowing |
| G6 | `crates/router/algorithms/tests` moved aside | caught by floor | exit 1, 1 failure — "only 8 integration-test files found outside crates/engine (floor 15)" |
| G7 | **limit**: a second workflow runs Rust tests only through a third-party action | stays green by design | exit 0, 6/6 |
| G8 | CI's clippy step deleted | caught by floor | exit 1, 1 failure — "no workflow step runs cargo clippy" |
| G9 | CI clippy narrowed to `-p humming-router-cli` | caught | exit 1, 1 failure (test 4) |
| G10 | CI clippy loses `--all-targets` | caught | exit 1, 1 failure (test 4) |
| G11 | CI clippy keeps the flags, drops `-- -D warnings` | caught | exit 1, 1 failure (test 4) |
| — | after cleanup | tree restored | `final modified_tracked=0`, `created=3`, both steps still present |

G3, G4, G6 and G8 are the rows that matter most: they fail on an absence, not on a string, so the guard cannot be satisfied by deleting the thing it checks. G8 specifically is what makes test 4 non-vacuous — "every clippy step is workspace-wide" is true of a workflow that has no clippy step at all, which is exactly what this repository's CI looked like before `4e41893`.

One label in the first guard log is wrong and worth naming rather than leaving: `gate-140-guard.log` prints `G11 deny_left=0 (0 = step deleted)`, but the G11 mutation removes `-- -D warnings` from a clippy step that is still present — the parenthetical should read "flag removed", and G8 is the step-deletion row. The measured value (`deny_left=0`) is what the mutation was meant to produce. `gate-140-guard2.log` prints the same row as `deny_left=0 (0 = the deny flag removed; the step itself is still present)`, which is why the wording was corrected there rather than back-filled into a committed log.

`created=3` in the before and after lines is the three untracked local directories (`research/`, `.qoder/`, `docs/reviews/`), not files the run made; the number is quoted so a change in it is visible.

## Round 2: two holes an independent review found

An independent review read `tests/gate-coverage.test.ts` rather than the tables above it, and found two assertions a re-narrowed gate could satisfy. Both were checked against the source before anything changed, and both were real:

1. `NARROWS` (line 44) listed only `-p`, `--manifest-path` and `--exclude`. `cargo test --workspace --doc` runs only doc-tests and `cargo test --workspace -- expansion` runs one named test; both keep the word `--workspace`, both passed the guard, and neither runs a single router integration suite. `--lib`, `--bins`, `--benches`, `--examples`, `--test NAME`, `--bench NAME` and `--example NAME` are the same defect in other spellings.
2. Test 5 asserted only that a step's text mentioned `gate-coverage.test.ts`. `echo tests/gate-coverage.test.ts` satisfies that — a step that prints the guard's file name and runs nothing would have passed.

`8484ff5` widens `NARROWS` to the twelve spellings the flag list can hold (`-p`, `--manifest-path`, `--exclude`, `--doc`, `--lib`, `--bins`, `--benches`, `--examples`, `--test NAME`, `--bench NAME`, `--example NAME`, a trailing `-- filter`), and requires `node --test` to appear in the step that names the guard. Scanning a whole script body for those spellings would have false-positived on `npm test`'s own last step — `node --test --experimental-strip-types tests/*.test.ts` uses `--test` for a different runner — so the guard now splits each command on `&&`, `||`, `;` and newlines and inspects only the segments containing `cargo test`.

`gate-140-guard2.log` (tree `8484ff5`, guard md5 `32f62a6712cff2f5a76546cb44507cfd`) re-runs G0–G11 against the new guard with the same outcome row for row — G0 green 6/6, G1 two failures (tests 1–2), G2/G3/G5 test 3, G4 test 5, G6 floor, G7 limit green, G8–G11 test 4 — and adds five rows. N12–N15 are each measured twice: once against the pre-review guard recovered from `c503446` (md5 `a1267a089bdc719b8155d878597cde4c`, the hash quoted above) and once against the committed guard. Green before, red after is the proof that the hole was real and is closed; a row red only on the new guard would say nothing about the review's claim.

| Row | Mutation | Pre-review guard | Committed guard |
| --- | --- | --- | --- |
| N12 | CI runs `cargo test --workspace --doc` | exit 0, 6/6 — the hole | exit 1 — test 3 |
| N13 | CI runs `cargo test --workspace -- expansion` | exit 0, 6/6 — the hole | exit 1 — test 3 |
| N14 | `scripts.test` runs `cargo test --workspace --lib` | exit 0, 6/6 — the hole | exit 1 — test 2 |
| N15 | CI's guard step becomes `echo tests/gate-coverage.test.ts` | exit 0, 6/6 — the hole | exit 1 — test 5 |
| N16 | overreach control: `cargo test --workspace --no-fail-fast` | — | exit 0, 6/6 |

N16 is the row that keeps the fix honest: `--no-fail-fast` runs every target and reports every red one, so a guard that flagged it would be a guard people route around rather than obey. The log ends with `old_guard_copy_left=0`, `final modified_tracked=0`, `created=3`, and `clippy_step_left=1 test_step_left=1 guard_step_left=1` — the three steps the guard depends on were still in the workflow after eleven mutations and five more.

## CI ran the widened gate, and it failed

PR #32's first run is the best argument in this ticket. `gate-140-ci-run.log` transcribes runner job `144847158737` (run `47275201701`, head `c503446`, ubuntu-latest) — the commands the runner echoed, every step conclusion, and the error — pulled with `gh api` and stripped of ANSI, because GitHub forces colour into job logs and cargo emits the binary names inside escape sequences, so a naive grep of the raw log finds no `Running` lines at all.

- **Step 5 `Test Rust workspace` → success.** The runner echoed `cargo test --workspace`; the log holds 34 `test result:` lines (27 `Running` + 7 `Doc-tests`), `passed=198`, `failed=0`, `result_FAILED_lines=0`. That is the workspace gate running green on Linux — the claim this document previously had to leave open.
- **Step 6 `Lint Rust workspace` → failure, exit 101.** The runner echoed `cargo clippy --workspace --all-targets -- -D warnings` and printed a `Checking` line for all seven crates before stopping on `clippy::manual_clamp` at `crates/router/cli/src/benchmark.rs:172`.
- **Step 7 `Guard the gate coverage itself` → skipped**, because step 6 failed. The guard was green locally (G0 in both guard logs) but never reached in CI on that commit, so "CI runs the guard" rested on the workflow text and the G4/N15 mutations rather than on that run — until the fixed tip, below, where step 7 executes and passes.

The lint finding is inside `#[cfg(target_os = "linux")] mod cpu_clock`, which Windows clippy has never compiled. It predates this ticket: no gate in this repository's history could have seen it, because nothing ran clippy over the workspace on Linux. It is the first defect the widened gate caught, and it was caught by the step added in `4e41893`.

Fixed in `979459e` with `value.nanoseconds.clamp(0, 999_999_999)`. `gate-140-clippy-linux.log` proves the pair on this machine instead of spending a CI round-trip: section A runs the pre-fix line after `cargo clean -p humming-router-cli --target x86_64-unknown-linux-gnu` and reproduces exit 101 with the same `manual_clamp` message at the same `benchmark.rs:172:13` CI reported; section B runs the fixed line the same way → exit 0, `error_lines=0`. Sections C and D sweep the whole workspace cache-cleared, once on the Linux triple and once on the host triple, each printing seven `Checking` lines with `warning_lines=0`, `error_lines=0`, exit 0 — so nothing else in the tree is hiding behind a `cfg`. Reproducing it locally takes `rustup target add x86_64-unknown-linux-gnu`; `cargo clippy --target` type-checks without a linker, so no cross toolchain is needed.

## CI on the fixed tip: the step that failed is the step that now passes

`gate-140-ci-green.log`, run `47278357957`, job `144857549793`, head `85c79e9`, ubuntu-latest. Steps 1–11 all `success`. Three rows are the ones the previous section had to leave open:

- **Step 5 `Test Rust workspace`** — 34 `test result:` lines, `passed=198`, `failed=0`, `ignored=0`, `result_FAILED_lines=0`, 27 `Running` + 7 `Doc-tests`.
- **Step 6 `Lint Rust workspace`** — seven `Checking` lines, one per crate, `warning_lines=0`, `error_lines=0`, finished in 3.79 s. The lint gate that failed on `c503446` is green on the tree carrying `979459e`, so the workspace-wide Linux lint is now a passing gate rather than a claim.
- **Step 7 `Guard the gate coverage itself`** — `ok=6 not_ok=0`, `# tests 6 / pass 6 / fail 0`. On the failing head this step was *skipped*, so "CI runs the guard" previously rested on the workflow text plus the G4/N15 mutations. It now rests on a runner having executed it.

Counters here are read inside the lines between each command's `##[group]Run …` header and the next one, which the first transcription did not do — that one counted across the whole job and then checked the markers by hand to attribute `Checking` to step 6 and `Compiling` to step 5. A four-second lint step is also not the scope evidence the local battery is: the runner's cache means most units were already built by step 5, and what makes the scope visible is the seven `Checking` lines, not the wall clock. Locally the same gate is measured with every package cache-cleared on both triples (`gate-140-gates-final.log`, sections 2–3).

## The lint claim in the release evidence could not be checked

`artifacts/native-router/release-evidence.md` row: ``| cargo clippy --workspace --all-targets -- -D warnings | passed | clippy.log |``. `clippy.log` is two lines — `Checking humming-engine v0.1.0 (…\crates\engine)` and `Finished dev profile …`. Cargo prints `Checking` only for units it actually re-examines, so from that file you cannot tell whether the other six crates were cached or never linted; the row cites a log that does not establish its own scope.

`clippy-workspace.log` fixes that by making the scope observable: it records the command, `cargo clean -p` over all seven packages (dependencies stay cached), and a run that prints one `Checking` line per crate — `checking_lines=7`, `checked_* =1` for each of the seven, exit 0, 0 warning and 0 error lines, finished in 5.63 s. The row now cites that file; the old `clippy.log` stays committed as the record of what was run at the time, with its limitation named here instead of quietly replaced.

## Gates on the committed tree

`gate-140-gates.log`, tree `4e41893`, run 05:18:21Z → 05:20:45Z. Every row is one command and its own exit code; nothing here is inferred from a neighbouring row.

| Command | Result |
| --- | --- |
| `cargo test --workspace` | exit 0 — 34 targets (27 `Running` + 7 `Doc-tests`), 198 passed, 0 failed |
| `cargo clippy --workspace --all-targets -- -D warnings` | exit 0, 0 lines beginning `warning` |
| `npm test` | exit 0 in 60 s — Rust 198 passed / 0 failed; Node **147 ran: 145 passed, 0 failed, 2 opt-in skipped** |
| `npm run web:test` | exit 0 — 35 tests across 13 files |
| strict `tsc` over `src/server/engine.ts`, the isolation helper and both guards | exit 0, 0 `error TS` |
| `node --test tests/workspace-isolation.test.ts` (SMO-180 guard, with the new file present) | exit 0 — 9 `ok`, 0 `not ok` |
| `git diff --quiet 9f305b1 -- fixtures/reference-plan.json` | clean |
| tree before / after | `modified_tracked=0 created=3` both times |

Ticket items read back from the committed tree, not from the diff: `npm_test_workspace=1`, `ci_cargo_test_steps=1 narrowed=0`, `ci_clippy_step=1`, `member_lock_tracked=0`, `router_suites=17` integration files across 6 crates, and the workspace still reporting 198 passed. The Done-when line — "`npm test` output shows all router crate test suites running" — is the `npm test rust: passed=198 failed=0` row: the 196 tests outside `crates/engine` now arrive through the default gate.

## Re-run on the tree being merged

A green run only proves the tree it ran on, and two documentation commits (`c846fb1`, `fe943fc`) followed `4e41893`. `gate-140-gates-merging.log` re-runs the same seven sections on `fe943fc`, 05:33:00Z → 05:35:09Z, and every number comes back the same: workspace `exit=0 targets=34 passed=198 failed=0`, clippy `exit=0 warnings=0`, `npm test` `exit=0` in 59 s with **147 Node tests: 145 passed, 0 failed, 2 opt-in skipped** and `npm test rust: passed=198 failed=0`, web `13 passed (13)` / `Tests 35 passed (35)`, strict `tsc` `errors=0`, isolation guard `ok=9 not_ok=0`, Done-when items `npm_test_workspace=1 / ci_cargo_test_steps=1 narrowed=0 / ci_clippy_step=1 / member_lock_tracked=0 / router_suites=17`, and `modified_tracked=0 created=3` with `fixture_diff=clean` at both ends. Neither file the guard reads changed: `tests/gate-coverage.test.ts` and the workflow still hash to the md5s quoted above, which is why the mutation table needed no re-run.

One row does differ, and it is a diagnostic rather than a gate. The first battery printed an empty `writers_discovered=` because it grepped the isolation guard's TAP output for file names the guard never prints on a passing run. The re-run asks the question directly by running the guard's own scan (`WRITE_TRIGGERS`, `tests/workspace-isolation.test.ts:169`) against `tests/`, which finds `tests/agent-live.test.ts`, `tests/agent-orchestrator.test.ts`, `tests/jobs.test.ts` and the guard itself. That is the non-vacuity half of what SMO-180 established: the scan finds the three writers it must find, so the guard is not green because it looked at nothing.

`gate-140-npmtest.log` is the Done-when line read off `npm test` itself rather than counted afterwards. The run names 34 targets, 25 of them router targets (`types` 2, `geometry` 2, `algorithms` 10, `io` 3, `engine` 3, `cli` 5), and lists 17 integration suite files — `cli.rs core.rs differential.rs expansion.rs fanout.rs geometry.rs layers.rs native-route.rs optimizer.rs pipeline.rs ratsnest.rs ripup.rs roundtrip.rs search.rs sexpr.rs validate.rs zones.rs` — at `npm_test_exit=0` with `counters: ignored=0 passed=198 failed=0` and the tree clean before and after. The 27 `Running` lines split 2 + 25, and the 7 `Doc-tests` lines name all seven crates.

## Gates on the final tree

`gate-140-gates-final.log`, tree `4fd9e5e`, 05:53:47Z → 05:56:13Z. Nine sections, each row its own command. Two of them are new since the earlier batteries: the lint gate is now measured with the package caches cleared, and the gate guard runs as its own row.

| Section | Result |
| --- | --- |
| `cargo test --workspace` | exit 0 — 34 targets (27 `Running` + 7 `Doc-tests`), 198 passed, 0 failed |
| clippy, host triple, every package cache-cleared | exit 0 — `checking_lines=7`, one `checked_* =1` per crate, 0 warning lines, 0 error lines |
| clippy, `x86_64-unknown-linux-gnu`, every package cache-cleared | exit 0 — same seven `Checking` lines, 0 warnings, 0 errors |
| `npm test` | exit 0 in 74 s — Rust `passed=198 failed=0` over 34 targets; Node **147 ran: 145 passed, 0 failed, 2 opt-in skipped** |
| `npm run web:test` | exit 0 — 13 files, 35 tests |
| strict `tsc` (command and its five file arguments printed in the log) | exit 0, 0 `error TS` |
| `tests/workspace-isolation.test.ts` | exit 0 — 9 `ok`, 0 `not ok`; the guard's own scan names 4 writer files |
| `tests/gate-coverage.test.ts` | exit 0 — 6 `ok`, 0 `not ok` |
| ticket items off the committed tree | `npm_test_workspace=1`, `ci_cargo_test_steps=1 narrowed=0`, `ci_clippy_step=1`, `member_lock_tracked=0`, `router_suites=17` across 6 crates |

The cache-clearing row is a measurement defect worth stating: `cargo clean -p <pkg>` on its own leaves whatever is under `target/<triple>/` in place, so the first pass of this battery reported `checking_lines=0` for the Linux triple — a green row that proved nothing about scope, which is the exact fault this ticket found in `clippy.log`. Passing `--target` to `cargo clean -p` makes the seven `Checking` lines appear; the log prints each clean as `cleaned_<crate>/x86_64-unknown-linux-gnu=0` so the row can be audited. `npm test`'s 74 s is 15 s slower than the previous battery for the same reason: the clears immediately before it remove the release artifacts it rebuilds.

`modified_tracked=0 created=3` at the start, `modified_tracked=1 created=3` at the end. The one is this document, edited while the battery was running; no command in the battery reads `artifacts/`, and the tracked files it does read — `package.json`, the workflow, `Cargo.toml`, `tests/`, `crates/` — were untouched, as the unchanged `guard_md5` and `workflow_md5` lines show. `fixture_diff=clean` against `9f305b1` at both ends.

## Limits

- The guard is a text scan of `run:` lines in `.github/workflows/*.yml`. G7 is written to pass through it: arguments to a third-party action are outside this repository and outside the scan.
- It reads `.github/workflows/` only. A test step in another location (a `Justfile`, a script under `scripts/`) is not covered, though `scripts.test` is.
- Lint narrowing inside an npm script is not covered. `scripts.test` is checked for `cargo test` narrowing; if a `lint` script were added as `cargo clippy -p humming-engine`, only CI's own step is guarded. Not fixed here because no such script exists and CI is the merge gate.
- `--workspace` covers the workspace as Cargo defines it. A crate added outside `members = ["crates/engine", "crates/router/*"]` would not be covered by the gate *or* noticed by the guard.
- The coverage floor (15 files outside `crates/engine`) is a floor on reach, not a ceiling on coverage: adding suites raises nothing, and a whole suite disappearing trips it only if the loss takes the count below 15.
- Fail-fast means a red target hides the targets after it. Use `--no-fail-fast` when the question is "which suites are red", not "is the tree mergeable".
- `tests/*.test.ts` is still typechecked by no repo gate (`apps/web/tsconfig.json` covers only `apps/web`; `--experimental-strip-types` strips types without checking them). The strict `tsc` command is run by hand and logged here; `gate-140-gates-final.log` prints the command with its five file arguments (`src/server/engine.ts`, `tests/helpers/isolated-workspace.ts`, `tests/workspace-isolation.test.ts`, `tests/jobs.test.ts`, `tests/gate-coverage.test.ts`) so the claim names what it checked. That gap is tracked on [SMO-181](https://linear.app/smoosa/issue/SMO-181/no-gate-typechecks-teststestts), filed while writing this document; an earlier revision of this line cited SMO-175, which is the Imaan agent follow-ups ticket and has no typecheck item.
- CI runs two Node test files, read from the workflow rather than assumed: `tests/gate-coverage.test.ts` (line 26) and `tests/native-router-benchmark.test.ts` (line 32). It does **not** run `tests/workspace-isolation.test.ts` or the KiCad-dependent acceptance suite, so the SMO-180 isolation guard and the full Node suite are gated locally and by review, not by CI. Moving them into CI needs a Linux run with no KiCad installed, which this machine cannot represent.
- The local measurements are Windows. The Linux ones are not: run `47275201701` step 5 passed `cargo test --workspace` on ubuntu-latest with `passed=198 failed=0` (`gate-140-ci-run.log`), and run `47278357957` on the fixed tip passed the test step, the lint step and the guard step (`gate-140-ci-green.log`).
- The guard checks the scope of commands, not which `cfg` branches a machine compiles. `clippy::manual_clamp` existed only under `#[cfg(target_os = "linux")]` and survived every gate until CI ran the workspace lint on Linux. The battery now runs the same lint gate against the `x86_64-unknown-linux-gnu` triple, which catches that class without a Linux box; a Windows- or macOS-only module would still need that host in CI. There is exactly one target-gated module in the workspace today (`crates/router/cli/src/benchmark.rs`), so nothing else is currently behind a triple this machine cannot check.

## Logs

| File | Tree | What it holds |
| --- | --- | --- |
| `gate-140-repro.log` | `ff64475` | control plus the five-probe run against both old gate commands |
| `gate-140-probe.log` | `693b44f` | the fixed gate catching the same five probes, fail-fast and `--no-fail-fast` |
| `gate-140-guard.log` | `4e41893` | G0–G11 with the mutation-landed lines and before/after dirtiness |
| `gate-140-gates.log` | `4e41893` | the full battery: workspace test, clippy, `npm test`, web tests, strict tsc, isolation guard, ticket items |
| `gate-140-gates-merging.log` | `fe943fc` | the same battery re-run on the tree being merged, with the writer-discovery row replaced by a scan that can actually answer it |
| `gate-140-npmtest.log` | `fe943fc` | `npm test`'s own target list: 34 targets, 17 router suite files named, 198 passed, 0 failed |
| `gate-140-guard2.log` | `8484ff5` | G0–G11 re-run against the strengthened guard, then N12–N15 measured twice (pre-review and committed guard) and the N16 overreach control |
| `gate-140-clippy-linux.log` | `c503446` | the `manual_clamp` finding red on the committed line and green on the fixed line, plus the whole workspace cache-cleared on the Linux and host triples |
| `gate-140-ci-run.log` | PR #32, head `c503446` | the ubuntu-latest job: step 5 `cargo test --workspace` passed with 198 tests, step 6 clippy failed on the Linux-only lint, step 7 skipped |
| `gate-140-ci-green.log` | PR #32, head `85c79e9` | the same job after the lint fix: steps 5–7 all success, seven `Checking` lines on Linux, and the guard step executing 6/6 rather than being skipped |
| `gate-140-gates-final.log` | `4fd9e5e` | the battery on the final tree, with the lint gate's scope visible on both target triples |
| `clippy-workspace.log` | `4e41893` | workspace clippy after `cargo clean -p` on all seven packages |

The superseded five-row guard table (tree `693b44f`) is not committed here on purpose: it measured a guard that no longer exists, and a stale log beside a corrected table is how SMO-180's round 2 published two wrong cells.
