# SMO-140 — the default gates did not run or lint the router

Ticket: [SMO-140](https://linear.app/smoosa/issue/SMO-140/review-h1-npm-test-skips-the-native-router-s-tests).
Branch `fix/router-test-gate` (merged as `45bd1bf`), hardened further on `fix/gate-coverage-hardening`. Captures below were taken on this machine (Windows, Node 24, Rust 1.100) except `gate-140-ci-run.log`, `gate-140-ci-green.log` and `gate-140-r5-review-ci-green.log`, which are ubuntu-latest runner jobs transcribed from the Actions API. The transferable claims are the counts, exit codes and command strings, all of which a reviewer can re-run.
Five rounds are recorded here: the widening itself, round 2 closing two command-spelling holes an independent review found, round 3 closing the shapes that are not commands at all, [round 4](#round-4-a-review-of-the-round-3-guard-and-the-idioms-that-cannot-fail) closing the platform idioms the round-3 guard passed, and [round 5](#round-5-the-review-of-the-round-4-guard-and-the-shapes-that-are-not-lines) closing the shapes that are not *lines* — folded scalars, continuations, dead `&&` chains, environment-held commands, and a gate workflow that no pull request triggers. A [review of round 5](#review-of-round-5-yaml-values-shell-reachability-and-counters-that-could-lie) then closed the remaining YAML-value and shell-reachability holes and replaced the guard's last exact-count snapshot with a floor. Hashes from round 3 onward are **blob ids** and `git show <tree>:<path> | sha256sum`, which reproduce from the commit; the round-1 workflow md5 is a working-copy value that does not, and [why](#the-hash-method-was-wrong) is stated where it is quoted.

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

- `693b44f` — `package.json` `scripts.test` step 1 became `cargo test --workspace`, and the CI step became "Test Rust workspace" running the same command. CI also runs `tests/gate-coverage.test.ts`, so a later narrowing fails inside the gate it narrows. The guard is enforced locally too: `npm test`'s last step is `node --test tests/*.test.ts`, which picks the file up by glob — its 6 tests are part of the 147 counted in the battery below. On the round-3 tree the guard has seven tests and the Node count is 148.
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

`tests/gate-coverage.test.ts` has six tests. `gate-140-guard.log` breaks it one row at a time, verifies the mutation landed before running the guard, and restores the tree afterwards (`git checkout HEAD --` for text edits, `mv` for the directory row). Guard md5 `a1267a089bdc719b8155d878597cde4c`, workflow md5 `0647a67a0f2804c9db3861609bfccccb`, tree `4e41893`. Both hashes are working-copy hashes; the guard's happens to equal its blob hash, the workflow's does not (`0da571ee…`), and the reason is in "The hash method was wrong" below.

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

## Round 3: a second review, and the holes that were not command-shaped

PR #32 was merged as `45bd1bf` with an independent review attached. It made seven claims about the guard. Each was checked against the source, and four different things turned out to be true: the claim was right, the claim was right but overstated, the claim described a method defect rather than a gate defect, or the claim was wrong.

| Review claim | Verdict | What was measured |
| --- | --- | --- |
| `--no-run` compiles everything, runs nothing, and passed the guard | **real** | `cargo test --workspace --no-run` → `tests_run=0 exit=0`; row M1 red on the round-3 guard, green on the shipped one |
| `--name`, `--bin`, `--tests` narrow or retarget a workspace run and passed the guard | **real** | `--name pipeline` → `sections=1 passed=7`; rows M2, M3 |
| `cargo test --workspace \|\| true` cannot fail | **real** | rows M4, M5, M20 |
| a step under `if: false` never runs | **real** | row M7; control C13 proves a true-able condition stays green |
| the workflow hash in this document is not reproducible | **real, and it is a documentation defect** | `core.autocrlf=true`, no `.gitattributes` — see "The hash method was wrong" |
| a file-count floor is padding-able | **real** | fifteen empty `.rs` files added beside the untouched suites raise the count to `files=32` while `attrs` stays 175 — a files-only floor is padding-able, which is why the attribute floor exists (row C14 green, row M10 red at `suites_emptied=17`, `attrs=0`) |
| local logs are post-processed, so "a reviewer can re-run" is false | **not supported** | see "The logs are raw captures" |

The review also asserted that the `|| true` and `if: false` shapes were *critical* because a red tree would merge through them, and that a `run: |` block scalar hid a narrowing. All three are true of the guard's model, but they are not equally reachable, and the difference is measurable. `gate-140-guard3-x1.log` runs the shipped guard twice: **X1** moves the only test step into a `run: |` block and narrows it to `-p humming-router-cli`, leaving no other `cargo test` in the file — the shipped guard is already **red** there, because its non-vacuity floor ("no workflow step runs cargo test") fires when the scanner sees no command. **X2** adds one honest-looking `cargo test --workspace` step elsewhere — the shipped guard goes **green**. So the block-scalar blindness is real but needs a decoy: it cannot happen by accident, only by deliberate construction. That is why it is filed as a guard-model defect and closed, rather than as an live-CI emergency. The `|| true` and `if: false` shapes do not need a decoy at all, which is why they are the two rules the review was most right about.

### What the guard now refuses

Seven tests instead of six. The new rules, each with its own row:

- `NARROWS` gained four spellings the merged list did not have: `--no-run`, `--tests`, `--bin NAME` and `--name NAME`. `--doc`, `--lib`, `--bins`, `--benches`, `--examples`, `--test NAME`, `--bench NAME`, `--example NAME`, `-p`, `--manifest-path` and `--exclude` were already there from round 2. Rows M1, M2, M3.
- `MASKS` rejects a cargo step terminated where its exit code is thrown away: `|| true`, `|| :`, `|| exit 0`, `; true`. `&&` is deliberately absent — `cargo test --workspace && true` still propagates the failure. Rows M4, M5, M20.
- `NEVER_RUNS` rejects a step under a condition that can never be true. Rows M7, L19.
- `executable()` cuts each command at the first ` #`, so `-D warnings` written inside a comment is not a lint gate. Row M6.
- `parseRunCommands()` reads the body of `run: |` and `run: >` blocks, dedented, and attaches the owning step's `if:` to it, resetting on the next `- ` item. Row M8 caught, control C12 proves a benign block reformat is legal.
- `SELFSKIP` rejects running the guard itself under `--test-name-pattern`, `--test-skip-pattern` or `--test-only` — the cargo narrowing problem one layer up, where the step runs the file and none of its tests. Row M9.
- The coverage floor now counts `#[test]` attributes as well as files: `files >= 15` **and** `attrs >= 150`. Row M10 empties the 17 real suites and is red; row C14 adds 15 empty stub files to the 17 real ones, which raises `files` to 32 and leaves `attrs` alone, and is green. The floor is on the attribute count because that is the reach the widened gate was bought for.

`gate-140-guard3.log` (22 rows, both guards against the same tree, one mutation per row, the tree proven pristine at each row start): **12 rows green on the shipped guard and red on the round-3 guard** (M1–M10, M20, L19) — those are the holes, reproduced against the code that merged, then closed. **4 rows red on both** (A15, A16, A17, L18) — the absence and floor rules still hold, so the new rules did not replace them. **3 controls green on both** (C11 `--no-fail-fast`, C13 a condition that can be true, C14 stub padding). **1 row red on the shipped guard and green on the new one** (C12), which is the review's own overreach made visible: the shipped guard flagged a legitimate reformat because it could not read block scalars. **1 documented limit** (L20). Baseline G0 green, 7/7, with `tests=7` printed for every row so a dropped test cannot hide.

### The battery's first run was wrong, and the fix matters more than the table

The first version of the battery reset the workflow file on disk after each row but not its in-memory copy, so every row inherited the previous row's mutation. Rows M5–M7 reported `fail 2` — two rules firing where one mutation was supposed to be measured. That is the same fault SMO-180's round 4 found in a repeat loop: a harness that cannot tell its own iterations apart reports a result for a tree that never existed. The battery now asserts, at the start of every row, that the workflow and `package.json` match their originals both in memory and on disk, and that `git status` reports the gate files clean; the committed numbers come from the re-run after that fix, where each row's `fail` count is exactly one.

### The hash method was wrong

`gate-140-guard.log` quotes `workflow md5 0647a67a0f2804c9db3861609bfccccb`. That value cannot be reproduced from the repository, and the review is right to call it out. The cause is not the file, it is the checkout: `core.autocrlf=true` with no `.gitattributes` in the index, so `git show 4e41893:.github/workflows/native-router-benchmark.yml | md5sum` prints `0da571eebc0432cf0ac3d29b38ce69e4` while `md5sum` of the working copy prints `0647a67a…` — 39 of 40 lines carry CRLF in the checkout and LF in the blob. The guard hashes in the same document (`a1267a08…` at `4e41893`, `32f62a67…` at `8484ff5`) do reproduce through `git show`, because those files are LF in the index; a *working copy* of one is only LF until git next touches it, and committing the round-3 guard printed the machine's own account of that: `warning: in the working copy of 'tests/gate-coverage.test.ts', LF will be replaced by CRLF the next time Git touches it`. Round 3 therefore quotes **blob ids** and `git show <tree>:<path> | sha256sum`, which a reviewer gets from the commit without knowing anything about this machine's git config. The values in play: workflow blob `2eb2709a8ee2856a24a630669291463abd99afbb` (`cd4f870a…`), shipped guard blob `4f2440fb4ae21784b63042cea915f5e68c88da7d` (`7efe9737…`), round-3 guard blob `028fbc957b4510f3073f723a44ca9ab0da90ab93` (`d13bbc9e…`, the hash `gate-140-guard3.log` measured its 22 rows against). Adding `.gitattributes` would fix the underlying ambiguity, but it rewrites every text file in the checkout and is a decision of its own, so it is named here rather than slipped into a gate PR.

### The logs are raw captures

The review's most serious claim was that the committed logs are "derived or post-processed local logs" rather than raw captures, which would make this document's framing — "a reviewer can re-run these" — false. It does not hold up. The local batteries were driven by `execFileSync`, which takes the child's **exit status** and writes the child's own stdout to the log; the `test result:` lines, the `Running`/`Doc-tests` lines and the TAP `# tests / # pass / # fail` summaries are cargo's and Node's output, not composed prose. The `gate-140-guard.log` line the review quoted, `G11 deny_left=0 (0 = step deleted)`, is exactly what it claims — a *label* that was wrong, and the corrected label in `gate-140-guard2.log` says so explicitly ("the deny flag removed; the step itself is still present"), with the discrepancy named in this document rather than back-filled. What the review was probably reacting to is real but different: the logs are *transcriptions with counters*, not full captures, and two of them (the CI jobs) are `gh api` output with ANSI stripped, because GitHub forces colour into runner logs and a naive grep of the raw text finds no `Running` lines at all. Both facts are now stated where they apply.

### Seven doc-test sections, zero doc-tests

Counting the 34 sections as "34 targets of coverage" overstates the gate by a seventh: `gate-140-npmtest-r3.log` is the unedited `2>&1` capture of `npm test` on the round-3 tree, and all seven `Doc-tests` sections print `test result: ok. 0 passed; 0 failed` — there is not a single doc-test in the workspace. That is not a defect in the guard; it is what makes the new `--doc` and `--tests` rules worth having, because a CI step narrowed to doc-tests alone would run **nothing** while printing seven green sections. It is also the reason the pair is read from an interleaved capture: cargo writes the `Running`/`Doc-tests` headers to stderr and the test binaries write `test result:` to stdout, so a harness that captures the two streams separately and concatenates them puts every header in one block and every result in another, and the pairing returns zero — which is how the first version of `gate-140-gates-r3.log` reported `doc_sections=0 of 7 ran 0 tests` for a tree where the honest answer was `7 of 7`. Recorded here so a future reader does not mistake "doc-tests are empty" for "doc-tests are covered", and so a row that reads 0 is checked against its capture before it reads as a finding.

## Round 4: a review of the round-3 guard, and the idioms that cannot fail

The round-3 guard (`028fbc95…`, working copy `d13bbc9e…`) went up as PR #33 and got an independent review whose verdict was "ship with corrections": every hash, count and reproduction the reviewer could re-derive, reproduced — M1 and M9 matched the log's failure names exactly, and the 22-row tallies added up. Nine claims remained, and all nine were checked against the shipped code rather than argued about. Five were real holes, one was real but stated backwards, and three were documentation defects.

| # | Review claim | Verdict | What was measured |
| --- | --- | --- | --- |
| 1 | `continue-on-error: true` on a gate step passes the new guard — the idiomatic Actions way to make a step unable to fail, independent of shell | **real** | probe green on `d13bbc9e`; rows R1a (above `run:`), R1b (below it), R1c (job level) |
| 2 | `run: echo "cargo test --workspace"` satisfies the test/lint floors, so an echoed command gates nothing | **real** — the same defect the guard already closed for the guard step, left open for the other two | probe green; rows R2a, R2b, R2c |
| 3 | `if: false` written *after* the `run:` line passes the new guard, and Actions ignores YAML key order | **real** | probe green; rows R3, R3b (same order inside a block scalar) |
| 4 | the `#[test]` floor counts text, so 151 `#[cfg(any())]`-gated stubs raise `attrs` while nothing compiles | **real, and left as a limit** | reproduced from the other direction: `#[cfg(any())]` placed above every real router `#[test]` leaves `attrs` at 175 and the floor green while the compiler builds nothing (row L1, both guards) — see "What the floors still cannot see" |
| 5 | `2>&1 \| tee log`, `; exit 0`, `; echo done` pass `MASKS`, and `--bin=NAME`/`--test=NAME` pass `NARROWS`; but "Actions' default `bash -e -o pipefail`" makes those need a `shell:` override to bite | **hole real, mitigation wrong** — the runner itself shows `bash -e {0}`, no pipefail (`gate-140-ci-r4.log`) | rows R4a, R4b, R4e, R5a, R5b, R5c, R5d, R5e, R5f |
| 6 | the C14 cell in this document describes M10's numbers | **real** | corrected: C14 is `files=32, attrs=175`, M10 is `suites_emptied=17, attrs=0` |
| 7 | sections 3, 4 and 9 of the round-3 gates log are counters with no committed raw capture | **real** | round 4 commits `gate-140-r4-clippy-host.log`, `-clippy-linux.log`, `-tsc.log` beside the summary |
| 8 | README names `--skip-pattern` / `--only`; the regex is `--test-skip-pattern` / `--test-only`, and the r3 log elides the tsc file list | **real** | README line rewritten to the actual flag names; section 9 prints the command with its five arguments |
| 9 | `executable()` cuts at the first ` #`, so a `#` inside a quoted string truncates the rest of the line | **real, and left as a limit** | rows L3 (green, with a decoy) and L3b (red, without) |

### The pipe claim was wrong in the direction that matters

Claim 5's mitigation is the one place the review understated its own finding. GitHub's own syntax table gives two different commands for two different cells: a Linux/macOS step with `shell` **unspecified** runs `bash -e {0}`, and a step with `shell: bash` runs `bash --noprofile --norc -eo pipefail {0}` — the docs note the unspecified case "runs a different command to when `bash` is specified explicitly", and the fail-fast section says pipefail is applied "when `shell: bash` is specified". Our workflow specifies no shell, so `cargo test --workspace 2>&1 | tee target/test.log` makes the step report **tee's** exit code: a red suite passes. That is not a shape needing a `shell:` override to be dangerous; it is dangerous in the file as it stands, which is why the rule is a bare `|` in a gate command unless the step's own body sets `pipefail` or the step names `shell: bash`. Row R5a tests exactly that, and row C2/C3 keep the two legitimate spellings green. The same class one layer down was not in the review at all: `package.json` hands its script to a plain shell, so a piped `cargo test` there reports the pipe's status too — found while writing R5, closed in test 2 as row R6a.

### What the guard now refuses (round 4)

Nine tests instead of seven. The `#[test]`-floor rule, the `MASKS` rule and the narrowing list all stayed; what changed is *how a step is read*:

- A step is parsed as a **block**, not a line: `parseRunCommands()` returns `{run, stepIf, stepContinue, stepShell, jobIf, jobContinue, jobShell}` collected from the whole `- ` item, so key order stopped mattering. That one change retires the position half of claims 1 and 3 — `continue-on-error` and `if:` are read whether written above or below `run:` (R1b, R3), and the job's own keys are read alongside it (R1c, R1d).
- `continue-on-error` is rejected on a gate step and on its job when its value is truthy (`true`, `${{ true }}`). Test "no gate step or its job can be made non-blocking".
- A gate command must be **invoked**, not mentioned: the segment has to *begin* with `cargo test` / `cargo clippy` / `node --test`, after leading `ENV=val` assignments and the `sudo` / `command` / `time` wrappers. An echoed command stops being a gate step, so the existing non-vacuity floor ("no step runs cargo test") fires on it. R2a–R2c.
- `--flag=value` is folded to `--flag value` before `NARROWS` runs, so the equals spelling of every already-listed narrowing is caught in one line rather than one regex per flag. R4a, R4b, R4e.
- A single `|` in a gate command is a mask unless the body sets `pipefail` or the step names `shell: bash`; `||` is left to `MASKS`, which already owns conditional lists. `BARE_PIPE` is applied to workflow steps *and* npm scripts. R5a, R6a.
- A gate step may not override its shell with anything but `bash`, and a job's `defaults.run.shell` must be `bash` — `python`, `sh` and the template form `bash {0}` all drop `-e` and/or pipefail. R5b, R5c, R5d.
- `; exit 0` and `; echo done` join `|| true` in `MASKS`. `&&` stays legal: `cargo test --workspace && true` propagates the failure. R5e, R5f.

### Three harness defects surfaced before the rules did

The battery and the gates log each had to be re-cut, and the reasons belong in this document rather than in the deleted first draft:

- **Controls C3, C4 and C7 were red on the new guard.** Test 9 had been written as a *snapshot* of the committed workflow — `assert.equal(run.stepIf, undefined)` — which fails a step that legitimately carries a condition, and `stepShell !== undefined`, which fails the very `shell: bash` spelling the pipe rule exists to permit. The test now asserts the rule (`if:` may exist but must not match `NEVER_RUNS`; a shell override must be `bash`; `continue-on-error` must not be truthy) instead of the current file's shape. A guard that pins its own tree proves nothing about future trees.
- **Row R5d never applied its mutation.** The job-level `defaults.run.shell` edit anchored on a string that no longer existed after earlier insertions, so the row reported `SKIPPED` rather than a verdict. The `landed=` column exists for this: a row that did not change the file cannot be read as a pass. Re-anchored on `runs-on: ubuntu-latest`, R5d went old=GREEN → new=red like its siblings.
- **Rows L2 and L3 were filed as limits when they were proofs.** Without an honest decoy step, hiding a narrowed command behind `${{ env.X }}` trips the non-vacuity floor, which is the guard working, not a blind spot. Each case is now split: L2/L3 (narrowing hidden **plus** a live decoy → green = the documented limit) and L2b/L3b (same hiding, no decoy → red = the floor firing). Claim 9's `#`-truncation got the same treatment.

### The battery: 43 rows, both guards, one mutation each

`gate-140-battery-r4.log` runs the round-3 guard and the round-4 guard over the same mutations on the same tree, one row per shape, asserting at each row start that the workflow, `package.json` and the guard match their originals, proving the mutation landed by re-reading the file, and restoring byte-for-byte (`restore_failures=0`, `guard_unchanged_during_battery=true`, `old_guard_removed=true`).

| Class | Rows | Result |
| --- | --- | --- |
| baseline | G0 | green on both guards, `tests=9` |
| round-4 attacks | R1a–R6a (19) | **red on the round-4 guard, green on the round-3 guard** — the nine review claims plus the npm-script pipe, reproduced against the code in the PR |
| round-3 regressions | M1, M2, M4, M9 | red on both; M7 and M8 are red on both but now fire a second rule each, because the block parser sees the `if:` and the narrowing together |
| equality-form spellings already caught | R4c (`--manifest-path=`), R4d (`--exclude=`) | red on both — round 3 caught the space form and the equals form matched by accident of `\S+`; now they match by rule |
| absence | A15, A16, A17 | red on both guards, and each now reports two failures instead of one: the deleted step *and* the non-vacuity floor |
| controls | C1–C7 | **green on both** — `--no-fail-fast`, a piped step with `set -o pipefail`, a piped step under `shell: bash`, a condition that can be true, an env-prefixed invocation, a trailing comment naming a narrowing flag, `if: always()` on the guard step |
| limits | L1, L2, L3 | green on both, by design, and named in "What the floors still cannot see" |
| limits that fail safe | L2b, L3b | red on both — the same blind spots are harmless once no honest gate command exists anywhere in the file |

19 rows open green on the guard in PR #33 and close red on this one; 3 absence rows and 6 regression rows stay red; 7 controls and 3 limits stay green; 0 rows skipped. Round 3's own count of "22 rows" is not comparable row-for-row: the round-4 battery re-runs only the six M-rows and three A-rows it needs as regressions, and spends the rest of its rows on the new rules.

### What the floors still cannot see

Three of the nine claims were verified and *not* closed, because closing them means writing a YAML parser plus a GitHub Actions expression evaluator into a test. **L1**: `#[cfg(any())]` above a `#[test]` leaves both coverage counters untouched while the compiler builds nothing, so the 15-file / 150-attribute floor measures reach, not execution — the execution proof is the workspace step these rules protect, which is why the scope rules and the floors are both required. **L2**: a gate command held entirely in an `env:` value and used as `${{ env.X }}` is invisible to a text scan; with an honest `cargo test --workspace` step sitting elsewhere in the file the scanner sees a real gate and passes (row L2), without it the absence floor fires (row L2b). **L3**: a `#` inside a quoted string (`--exclude "board #7"`) truncates `executable()`, so a narrowing after it is unseen (row L3) — and, again, only while some honest gate command exists (row L3b). The pattern is worth stating plainly: each blind spot is survivable *because* the non-vacuity floor is independent of it, which is the property the round-3 X1/X2 experiment measured for block scalars and round 4 re-measured for these two shapes.

## Round 5: the review of the round-4 guard, and the shapes that are not lines

The fresh review of the round-4 rules came back **do not ship**: seven CRITICAL bypasses, two IMPORTANT defects, five documentation claims — and a list of seventeen shapes it said the round-4 guard refused. Every claim was reproduced before anything was written: 36 mutations run against the shipped guard (blob `76d19cc8`, merged as `11ca1903`) in `gate-140-battery-r5-merged.log`, then the same 36 against the round-5 guard in `gate-140-battery-r5.log`. One item in that list was wrong: `|| ( exit 0 )` was **not** refused by the round-4 or pre-review round-5 guard. The review-of-round-5 battery measures it as row R15 and closes it; the correction is recorded [below](#corrections-found-by-the-review-of-round-5) rather than left as a false confirmation.

PR #33 was merged while this review was open, on the instruction to merge on the green `benchmark` check and fix forward, so this round is a follow-up branch (`fix/gate-coverage-r5`) rather than a commit added to #33.

| # | Review claim | Verdict | Battery row (merged → round-5) |
| --- | --- | --- | --- |
| C1 | `run: >` folds `cargo test --workspace` + `--no-run` into one command the line scanner reads as two lines | **real** | R1: green → red, control R1b stays green |
| C2 | a backslash continuation inside `run: |` puts the narrowing on the next line | **real** | R2: green → red, control R2b (`--locked`) green |
| C3 | clippy's flags are never checked against `NARROWS` — the step only has to *contain* `--workspace`, `--all-targets`, `-D warnings` | **real** | R3 (`--exclude`), R3c (`-- --cap-lints=allow`) green → red; R3b (`--tests`) was already red on the presence assertion |
| C4 | `env: RUSTFLAGS: --cap-lints=allow` at job or step level turns `-D warnings` into decoration | **real** | R4, R4b: green → red; control R4c (`RUST_BACKTRACE: 1`) green |
| C5 | `run: false && cargo test --workspace` exits 0 having run nothing — `set -e` does not abort on a non-final `&&` member | **real** | R5, R5b (`true ||`): green → red; controls R5c (`&& echo ok`), R5d (`test -f Cargo.toml && …`) green |
| C6 | the pipe rule matches `PIPEFAIL` against raw text, so a *comment* `# set -o pipefail` or a `set -o pipefail` written **after** the pipe disables it | **real** | R6, R6b: green → red; control R6c (pipefail on the line before) green |
| C7 | deleting `pull_request:` from `on:` passes the guard, and the job is then only a merge-time check | **real** | R7: green → red; control R7b (extra `schedule:` trigger) green |
| I1 | the guard pins its own tree: `assert.equal(gates.length, 3)` fails a fourth *honest* gate step | **real** — the fault this document condemns at ["Three harness defects"](#three-harness-defects-surfaced-before-the-rules-did) | I1: red → green |
| I2 | `continue-on-error: True` and `if: FALSE` are YAML 1.2 booleans; `truthy()` and `NEVER_RUNS` were case-sensitive | **real** | R8, R8b, R8c (`yes`), R8d (`False`): green → red |
| doc | `head_bytes` in `gate-140-gates-r4.log` §0 (1293/12097/1158) is not `git cat-file -s` | **real** | [corrected below](#corrections-found-by-the-round-5-review) |
| doc | "new-guard `b12ddff2…` does not reproduce" | **not a wrong number, a missing label** | it is `sha256(git show HEAD:tests/gate-coverage.test.ts)`; the copy now hashes into the battery header itself (`guard_sha256=b12ddff2c1ae6bdc`) |
| doc | "the nine `Checking` lines premise is wrong, the doc is right" | **confirmed in this direction** | 7 in both round-4 logs, and 7 of 7 again in `gate-140-r5-clippy-{host,linux}.log` |
| doc | `MASKS` claims `; true` can mask a failure | **real, minor** | the comment now says what `bash -e {0}` actually guarantees instead of overstating it |
| doc | "the 43 rows cannot be re-derived: no harness is committed" | **true then, closed now** | `scripts/gate-coverage-battery.mjs` and `scripts/gate-coverage-cfg-proof.mjs` are committed this round |

### The parser read lines; YAML reads values

Three of the seven CRITICALs were the same defect wearing three hats. A GitHub Actions step is a **value**, and a value can be assembled from several source lines — by a folded block scalar (`run: >`, C1), by a shell continuation inside a literal block (C2), or by a comment that ends at a newline rather than at the end of the block (C6). `foldBlockBody()` now reproduces YAML's own folding rule (same-indent lines join with a space, deeper indent and blank lines keep their newline), and `executable()` joins `\`-continuations and cuts `#` **per line** before anything is matched:

```ts
function executable(text: string): string {
  return text
    .replace(/\\\r?\n[ \t]*/g, ' ')
    .split('\n')
    .map((line) => line.replace(/(^|\s)#.*$/, ''))
    .join('\n')
    .replace(/(--[0-9A-Za-z-]+)=/g, '$1 ');
}
```

Row R9 is the case the old whole-block cut got backwards: a comment line between an honest `cargo test --workspace` and a following `cargo test -p humming-engine` used to hide *everything after the comment*, which made the guard look stricter than it was; per-line cutting hides only the comment and reports the narrowed command (red). The round-4 `#`-inside-quotes limit survives this change as limit L2, and the probe in `gate-140-r5-l2-probe.log` shows the merged guard is green on that decoy too — so the limit is documented, not newly introduced.

### A command can be killed without touching the command

C5 is the purest form of the ticket's defect class: the string `cargo test --workspace` is present, correct, un-narrowed, and unreachable. `walkLists()` splits each `&&`/`||` list and marks, left to right, which parts bash would execute; a gate command in a dead part is a defect even though it satisfies every other rule. The same helper is what keeps the legal spellings legal — R5c and R5d are controls because `&&` after a gate propagates the failure. C4 needed the same reach in a different dimension: the guard now reads `env:` maps (job and step), rejects toolchain-weakening values, and treats an env value that *spells* a gate command as a command (`GATE_IN_VALUE`), which closes round 4's documented `${{ env.X }}` blind spot — rows L1 and R11 were green on the shipped guard and are red now. The residual is a narrowed command spelled as a cargo alias or a wrapper script (`cargo t -p …`, row R11b), which stays a limit.

### Where clippy's arguments stop being cargo's

C3 could not be closed by applying `NARROWS` to the whole line: the step's own `-D warnings` sits **right of** the bare `--`, and a trailing filter (`-- -D warnings`) is not a narrowing. `cargo` splits at `--` and hands the tail to rustc, so the guard splits the same way — `NARROWS` on the head, `LINT_WAIVERS` (`--cap-lints`, `-A`, `--allow`, `--force-warn`) on the tail (R3d adds `--color never` to prove a harmless rustc flag stays green).

### Truthiness, casing, and triggers

YAML 1.2 core reads `True/TRUE/False/FALSE` as booleans while `yes`/`on` remain strings that Actions still treats as true, so `truthy()` now matches `true|yes|on` case-insensitively and `NEVER_RUNS` gained `/i` (R8–R8d). `triggersPullRequest()` requires the gate workflow to run on `pull_request`: a guard nobody triggers on a PR cannot block a merge. I1's fix is the general one — a floor (`gates.length >= 3`) plus named membership, instead of an equality assertion against the current file.

### Two of my own rows were wrong, found by measuring

- **R3c** originally replaced `-D warnings` with `--cap-lints=allow`, so it tested the *presence* assertion and was already red on the shipped guard — it proved nothing about the new tail rule. Re-specified as `--all-targets -- --cap-lints=allow -D warnings` it keeps `-D warnings` and tests only the tail rule, which is the C3 hole.
- The **first "before" battery** (`gate-140-battery-r5-superseded.log`) reported 13 bypasses and 2 failures on the quoted-`#` row. It had run the battery against the **working copy** at 08:56Z, when that file was a half-edited round-5 tree, so "before" was neither the shipped guard nor the final one. Re-measuring against `git show HEAD:tests/gate-coverage.test.ts` gives 18 bypasses, and it is the L2 discrepancy that exposed the error. The harness now takes the guard path as an argument for exactly this reason.

### Round 5's own harness had the defect this ticket is about

`gate-140-r5-gates-attempt1.log` records it: `npm test exit=signal … raw_bytes=0` and the same for `npx tsc`. On Windows `npm`/`npx` are `.cmd` shims, so `spawnSync` failed with ENOENT and the harness printed `exit=${r.status ?? 'signal'}` while swallowing `r.error`. Two of the ten gates had run nothing, and the log looked like a result — the same trap as section 8's `unknown` counters. The rewritten harness passes `shell: true`, prints `spawn_error=` when a spawn fails, and refuses to let a gate whose output is mandatory come back with an empty capture. The same run then caught a second instance: `cargo clippy` on a warm cache returned exit 0 with **0** `Checking` lines — clean because it re-checked nothing. Both lint runs now start from `cargo clean -p` across the seven workspace packages and report `clippy_host_checking_lines=7 of 7` and `clippy_linux_checking_lines=7 of 7` (`gate-140-r5-gates.log`).

### The battery: 36 rows, both guards, one mutation each

`scripts/gate-coverage-battery.mjs` is committed, so this table is re-derivable with two commands (`node scripts/gate-coverage-battery.mjs <log> [guard-copy]`). Every row asserts the workflow matched its original, proves the mutation landed by re-reading the file, and restores byte-for-byte (`restore_failures=0`, `workflow_dirty_after_battery=0` in both logs).

| Class | Rows | Merged guard → round-5 guard |
| --- | --- | --- |
| round-5 attacks | R1, R2, R3, R3b, R3c, R4, R4b, R5, R5b, R6, R6b, R7, R8, R8b, R8c, R8d, R9, R10, R11, L1 (20) | **green → red**, except R3b and R10 which the shipped guard already caught (presence assertion and the second-narrowing rule) |
| the limit that became an attack | L1 (`cargo test -p …` parked in `env:` and run as `${{ env.GATE }}`) | green on the shipped guard → red now; round 4 documented this as blind spot L2 |
| self-pinning control | I1 (a fourth honest `cargo test --workspace` step) | **red → green** — the shipped guard failed legitimate work |
| controls | R1b, R2b, R3d, R4c, R5c, R5d, R6c, R7b (8) | green on both — folded single command, `--locked`, harmless rustc flag, `RUST_BACKTRACE`, `&& echo ok`, `test -f … &&`, pipefail before the pipe, an extra trigger |
| absence | A1, A2, A3, A4 | red on both |
| limits | L2 (quoted `#`), R11b (cargo alias) | green on both, by design, named in "What the floors still cannot see" |
| limit proved elsewhere | L3 (`#[cfg(any())]` padding) | `gate-140-r5-cfg-any.log` |

18 attacks open green on the guard that shipped and close red on this one; 2 attacks, 4 absence rows stay red; 8 controls and 2 limits stay green; `mismatch_rows=` is empty on the round-5 guard. Baseline: `# tests 10 / # pass 10 / # fail 0` (one test added — reading a folded or continued command as a single command).

### Corrections found by the round-5 review

| Claim being corrected | What was measured | The correction |
| --- | --- | --- |
| `gate-140-gates-r4.log` §0: `head_blob=2eb2709a… head_bytes=1293`, `head_blob=028fbc95… head_bytes=12097`, `head_blob=c4f474e7… head_bytes=1158` | `git cat-file -s` gives **1294 / 12112 / 1159**, and `git cat-file --batch-check --batch-all-objects` finds **no blob of size 12097, 1293 or 1158** anywhere in the repository | the label was wrong, not just the number: the round-4 harness read blobs through `spawnSync(…, {encoding:'utf8'}).stdout.trim()` (sm140r4-gates.mjs:28), so `.length` counted **UTF-16 code units of trimmed text**. 12112 − 14 = 12098 for the round-3 guard's 7 em dashes, minus 1 for the trimmed newline; 1294 − 1 and 1159 − 1 for the other two, which are pure ASCII. Round 5's log prints `working_bytes`/`blob_bytes` from Buffers and labels both. |
| the same row's `head_blob=028fbc95` (round-3 guard) described the round-4 tree | at `64d7eec` the committed guard **was** round-3 (`76d19cc8` did not exist until PR #33 merged), so the pairing was correct for `HEAD` and misleading for the tree under test | the round-5 log prints `blob_obj`, `blob_bytes`, `blob_sha256`, `working_bytes`, `working_sha256` and `crlf_lines` per file |
| "R1a–R6a (19)" in [the round-4 battery table](#the-battery-43-rows-both-guards-one-mutation-each) | the round-4 log has **21** R-prefixed rows: R1a–R1d, R2a–R2c, R3, R3b, R4a–R4e, R5a–R5f, R6a | 21 attack rows, of which **19** flipped green → red; R4c and R4d were already red on the shipped guard because their `=` spellings matched `\S+` by accident, which is why the folding rule replaced the accident |
| "round-3 regressions \| M1, M2, M4, M9" against a 43-row total | the round-4 log contains M1, M2, M4, M7, M8, M9 | the same cell names all six, split by a semicolon; the arithmetic closes as 1 baseline + 21 attacks + 6 regressions + 3 absence + 7 controls + 5 limit rows (L1, L2, L3, L2b, L3b) = 43 |
| "continue-on-error is rejected … when its value is truthy" (round 4, claim 1's fix) | true only for lowercase `true`: `True`/`TRUE`/`yes` passed (I2) | as of round 5 it is rejected for any casing of `true`/`yes`/`on`; row R8/R8c |
| the reviewer's own claim that a body containing `; true` masks a failure under `bash -e {0}` | it does not: a prior command aborts the script | the `MASKS` comment now calls those arms belt-and-braces rather than a shell guarantee |

## Review of round 5: YAML values, shell reachability, and counters that could lie

The independent review of `18fcc42` returned **7 CRITICAL, 2 IMPORTANT and 2 MINOR** findings. The confirmed holes were turned into battery rows before the guard changed. The first red run (`gate-140-battery-r5-review-red.log`) had 60 rows and 15 mismatches, including the `if true; then` false positive described below; the final battery has 64 rows and the fixed guard matches every one (`gate-140-battery-r5-review-green.log`). The same 64 rows were then run against the pre-review guard recovered from `18fcc42` and against the shipped round-4 guard recovered from `11ca1903`, so "green before, red after" is measured rather than asserted.

| Review finding | Verdict | What the battery measures |
| --- | --- | --- |
| a plain multiline `run:` scalar folds its continuation into the command | **real** | R12 narrows the folded command; R12c hides a pipe in it; both green on the pre-review guard, red now |
| `if false; then …` never runs a gate, and shell control words can hide a live invocation | **real, with one claim overstated** | R13c/R13d put a dead branch beside an honest gate and are green → red. Replacing the *only* gate with the dead branch was already caught by the absence floor. R13b is the matching `if true` control: the pre-review guard wrongly reported no gate because `then` remained prefixed to the command; it is red → green |
| `cargo test --workspace &` can finish the step before cargo | **real** | R14 green → red |
| an arbitrary `||` tail can replace a red gate's status | **real** | R15 (`\|\| (exit 0)`), R15b (`\|\| { true; }`) and R15c (`\|\| sleep 1`) green → red; R15d (`\|\| exit 1`) stays green because it preserves failure |
| `set +e` lets a later command replace the gate's failing status | **real** | R16 green → red; R16b (`set -e`) stays green |
| flow-form `env:`, `- env:`, folded env values and `CARGO_BUILD_RUSTFLAGS` evade the block-map scan | **real** | R17/R17c/R21/R21c attack flow maps, R18 attacks a folded env-held command, R19 attacks `CARGO_BUILD_RUSTFLAGS`; their harmless controls stay green |
| flow-form `defaults.run.shell` evades the shell rule | **real** | R20 green → red; R20b's `bash` default stays green |
| a provably empty PR path filter makes the workflow unable to run | **real** | A5 (`paths: []`) and A6 (`paths-ignore: ['**']`) green → red |
| an arbitrary `paths: [no-such-file-xyz.md]` filter is a deterministic never-fire shape | **not supported** | a future PR can add that path, so L4 is a named limit and stays green; only provably empty filters are refused |
| the guard asserts its own exact test count | **real, MINOR** | `assert.equal(caught.length, 10)` became a floor plus named membership, so adding an honest regression test cannot make the guard fail |

### What changed in the guard

Fifteen tests instead of ten. `parseRunCommands()` now folds a plain multiline scalar as YAML does, including deeper-indented continuation lines. `segments()` strips the shell control words `then`, `do` and `else` before the anchored invocation match, which fixes the live `if true` false positive without weakening the dead-branch rule. `commandDefects()` rejects a backgrounded gate, a non-failure-preserving `||` tail, `set +e`, and a literal `if false`/`if 0` branch; `walkLists()` still owns short-circuit reachability. `envEntries()` reads flow maps, multiline flow maps, `- env:` and folded/literal values, and `ENV_TOOLCHAIN` now includes `CARGO_BUILD_RUSTFLAGS`. `outerKeys()` reads flow-form `defaults.run.shell`. `triggersPullRequest()` refuses `paths: []` and `paths-ignore: ['**']` in flow or block form.

### The review battery: 64 rows, both guards, one mutation each

`scripts/gate-coverage-battery.mjs` is committed, and every row proves the mutation landed and restores the workflow byte-for-byte. The fixed run reports `restore_failures=0` and `workflow_dirty_after_battery=0`.

| Class | Rows | Pre-review `18fcc42` | Fixed guard |
| --- | --- | --- | --- |
| original round-5 attacks | 20 | red | red |
| review-of-round-5 attacks | 17 | 16 **green**; R13 red because replacing the only gate also trips the absence floor | all 17 **red** |
| original absence rows | 4 | red | red |
| review absence rows | 2 | **green** | **red** |
| controls | 17 | 16 green; R13b falsely red | all 17 green |
| named limits | 3 | green | green |
| **Total** | **64** | 19 mismatches | **0 mismatches** |

The pre-review log's own counters are `matched_attack=21 matched_control=16 matched_absence=4 matched_limit=3`; the fixed log's are `matched_attack=37 matched_control=17 matched_absence=6 matched_limit=3` with `mismatch_rows=` empty. Against the shipped round-4 guard the same battery has 37 mismatches, which includes the original round-5 holes as well as these review holes; that log's counters are `matched_attack=4 matched_control=15 matched_absence=4 matched_limit=3`.

### Corrections found by the review of round 5

| Claim being corrected | What was measured | The correction |
| --- | --- | --- |
| the round-4 review had confirmed `\|\| ( exit 0 )` was refused | the pre-review round-5 guard is green on R15, and the shipped round-4 guard is green on it too | it was a real hole, not a confirmed refusal; R15/R15b/R15c now refuse arbitrary success-producing `\|\|` tails while R15d preserves the failure control |
| `if false; then cargo test --workspace; fi` silently passes when it replaces the only gate | the absence floor already makes that shape red | the exploitable shape is a dead branch beside an honest gate (R13c), or the same branch split across lines (R13d); both were silent passes before the fix |
| `paths: [no-such-file-xyz.md]` is provably never triggered | a later PR can add that exact path | L4 is a documented scope limit; A5/A6 are the provably empty filters and are refused |
| the guard must contain exactly 10 caught defects | that assertion fails when an honest eleventh regression is added | the test now asserts a floor and named memberships, so it checks the rules rather than pinning its own tree |
| round 5 has 10 guard tests and 151 Node tests | the follow-up adds five guard tests | the guard is 15/15; the fresh full-gate totals are recorded in [the follow-up gates section](#gates-on-the-round-5-review-follow-up-tree) |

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

## CI on the round-5 review tip

`gate-140-r5-review-ci-green.log`, run `47311152186`, job `144966531845`, head `380c8b2`, ubuntu-latest, `conclusion=success`, `steps_skipped=0`. Same three rows, plus the benchmark contract step, re-measured on the tree that carries the review fixes:

- **Step 5 `Test Rust workspace`** — `test_result_lines=34`, `passed=198`, `failed=0`, `ignored=0`, 27 `Running` + 7 `Doc-tests`, `grep_error_lines=0`.
- **Step 6 `Lint Rust workspace`** — `warning_lines=0`, `error_lines=0`, and all seven workspace crates re-examined. `checking_lines=36` here against `7` locally: a fresh runner starts with an empty cargo cache, so the 29 extra lines are dependencies. The log labels the split (`workspace_checking_lines=7 of 7 packages`) rather than letting the bigger number imply a wider sweep.
- **Step 7 `Guard the gate coverage itself`** — `ok=15 not_ok=0`, `# tests 15 / pass 15 / fail 0 / cancelled 0 / skipped 0 / todo 0`. The 15-test guard is what CI runs, not the 10 it shipped with in the first round-5 commit.
- **Step 10 `Test benchmark contract and regressions`** — `ok=10 not_ok=0`, `# tests 10 / pass 10 / fail 0`.

The capture slices each counter between the runner's echoed-command headers, so no number is attributed to the wrong step; the run, job and head ids are printed in the file's own header.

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

## Gates on the round-3 tree

`gate-140-gates-r3.log`, run 06:29:58Z → 06:34:54Z with two appends at 06:37:48Z, on `main 45bd1bf` plus the uncommitted round-3 guard. Every row is one command and its own exit code, and the log ends with a validity section that reads its own numbers back out of the file rather than restating them — a floor quoted from memory would prove nothing about the capture it claims to check.

| Row | Result |
| --- | --- |
| `cargo test --workspace` | exit 0 — 34 sections (27 `Running` + 7 `Doc-tests`), 198 passed, 0 failed |
| clippy, host triple, all seven package caches cleared | exit 0 — `checking_lines=7`, one `checked_<crate>=1` per crate, 0 warning lines, 0 error lines |
| clippy, `x86_64-unknown-linux-gnu`, all seven package caches cleared | exit 0 — same seven `Checking` lines, 0 warnings, 0 errors |
| `npm test` | exit 0 — Rust `passed=198 failed=0`; Node **148 ran: 146 passed, 0 failed, 2 opt-in skipped** |
| `tests/gate-coverage.test.ts` alone (TAP) | exit 0 — `# tests 7 / # pass 7 / # fail 0`, all seven names printed |
| `tests/workspace-isolation.test.ts` (SMO-180 guard) | exit 0 — 9 `ok`, 0 `not ok` |
| `npm run web:test` | exit 0 — 13 files, 35 tests, 0 failed |
| strict `tsc` over the five files | exit 0 — 0 `error TS` |
| doc-test pairing from `gate-140-npmtest-r3.log` | 7 of 7 sections ran `0 passed; 0 failed` |
| `npm run web:build` | exit 0 — `Compiled successfully in 5.1s`, 14 static pages generated (`gate-140-build-audit-r3.log`) |
| `npm audit --omit=dev` | exit 0 — `found 0 vulnerabilities` (same file) |
| ticket items off the tree | `npm_test_workspace=1`, `ci_cargo_test_steps=1 narrowed=0`, `ci_clippy_step=1`, `ci_guard_step=1`, `member_lock_tracked=0`, `router_suites=17`, `guard_tests=7` |
| tree before / after | `modified_tracked=2` → `3`, `untracked=308` → `309` (the three tracked files are this document, `README.md` and the guard; the new untracked paths are the round-3 logs) |

Two rows had to be re-taken, and both failures are the same species as the one this ticket is about — a counter that reads 0 for a reason unrelated to the thing being counted:

- Section 2 reported `doc_sections=0 of 7`. The capture ran `npm test` through `spawnSync` with stdout and stderr collected separately and then concatenated, so cargo's `Running`/`Doc-tests` headers (stderr) and the test binaries' `test result:` lines (stdout) landed in two blocks and the pairing window never saw a header next to its result. Section 2b re-derives the pair from `gate-140-npmtest-r3.log`, taken in bash with `2>&1` where the order is real: **7 of 7 doc-test sections run zero tests**.
- Section 8 reported `test_files=unknown tests=unknown` at `exit=0`. vitest colourises its summary even when its output is a pipe, so the digits sit behind ANSI sequences, not behind whitespace — `Tests ESC[22m ESC[1mESC[32m35 passed`. Section 8b strips the sequences from the committed raw capture (`gate-140-web-r3.log`) and nothing else: 13 files, 35 tests. The row's own floor is what made this visible instead of leaving an `unknown` in a committed log.

The same ordering trap is why the earlier CI transcriptions count inside `##[group]` boundaries and why `gate-140-ci-run.log` had ANSI stripped before it could find any `Running` line: a count of 0 from a capture that cannot see its own subject is the most convincing wrong number there is, because it looks like a result.

## Gates on the round-4 tree

`gate-140-gates-r4.log`, run 07:25:58Z → 07:27:52Z with the 5b/11b appends at 07:30:28Z, on `fix/gate-coverage-hardening` at `64d7eec` with the round-4 guard and README uncommitted. Nine raw captures are committed beside it, and a tenth (`gate-140-build-audit-r4.log`) holds the production build and audit — so every counter in this table has a file behind it, which is claim 7 closed.

| Row | Result |
| --- | --- |
| `cargo test --workspace` | exit 0 — 27 `Running` + 7 `Doc-tests` sections, **198 passed**, 0 failed sections (`gate-140-r4-cargo-test.log`) |
| 7 doc-test pairs, from that same interleaved capture | every pair reads `0 passed`, so the 198 come from the 27 real targets |
| clippy, host triple, seven package caches cleared | exit 0 — 7 `Checking` lines (one per crate), **0** `warning:` lines, **0** `error:` lines (`gate-140-r4-clippy-host.log`) |
| clippy, `x86_64-unknown-linux-gnu`, same seven cleans | exit 0 — same seven lines, 0 warnings, 0 errors; `linux_target_std_rlibs=63` proves the target linked a real std |
| `npm test` | exit 0 — Rust `passed=198 failed_sections=0`; Node **150 ran: 148 passed, 0 failed, 2 opt-in skipped** (`gate-140-r4-npmtest.log`) |
| `tests/gate-coverage.test.ts` alone (TAP) | exit 0 — `# tests 9 / # pass 9 / # fail 0`, 0 `not ok`, all nine names printed (`gate-140-r4-guard.log`) |
| `tests/workspace-isolation.test.ts` (SMO-180 guard) | exit 0 — 9 tests, 0 failed (`gate-140-r4-isolation.log`) |
| `npm run web:test` | exit 0 — 13 files, 35 tests, with vitest's two summary lines quoted verbatim from the capture (`gate-140-r4-web.log`) |
| strict `tsc` over five files | exit 0 — 0 `error TS`; the capture is 7 bytes because tsc prints nothing on success, and the exit line is the seventh (`gate-140-r4-tsc.log`) |
| `npm run web:build` + `npm audit --omit=dev` | `build_exit=0` (`Compiled successfully in 4.9s`, 14 static pages) and `audit_exit=0` (`found 0 vulnerabilities`) — run after the log closed, captured separately (`gate-140-build-audit-r4.log`) |
| battery, re-read from the committed capture | 43 rows: 29 attack rows red, 3 absence rows red, 7 controls green, 3 limits green, 0 skipped, `old_green_new_red=19` |
| ticket items off the tree | `npm_test_runs_workspace=1`, `ci_cargo_test_steps=1`, `ci_narrowed=0`, `ci_clippy_steps=1`, guard steps `=1` (11b), `member_lock_tracked=0`, `router_suites=17`, `guard_tests=9` |
| round-4 shapes counted on the committed workflow | `continue-on-error=0`, `shell:=0`, `if: false=0`, bare pipes in `run:` lines `=0`, echo-only gate steps `=0` |
| tree before / after | `modified_tracked=1` → `3`, `untracked=305` → `314` (the nine r4 captures plus the harnesses) |

Two rows came back as defects and are corrected inside the same log rather than rewritten, for the same reason round 3's 2b and 8b exist — a counter that reads 0 or NaN for a reason unrelated to the thing being counted is the most convincing wrong number there is:

- Section 5 reported `node_tests=NaN`. `npm test` does not pass `--test-reporter`, so Node writes its summary through the **spec** reporter: the lines begin with the `ℹ` glyph (U+2139), not with the `# ` that section 6's TAP run emits. Section 5b re-derives all five numbers from the committed capture and adds a reconciliation check (`pass + fail + skipped == tests`) that a partial parse cannot satisfy. The rise from 148 to 150 is the guard file gaining two tests, which is also why the README's Node figures needed this round's numbers rather than round 3's.
- Section 11's `ci_guard_steps=2` counted every `run: node --test` line; the workflow has two Node steps — the guard (line 26) and the benchmark contract (line 32). 11b splits the label into `ci_guard_steps=1`, `ci_node_test_steps_total=2`, `ci_benchmark_contract_steps=1`. The tree was clean; the label was not.

### CI on the round-4 head, and the shell question settled by the runner itself

`gate-140-ci-r4.log` transcribes run `47290497221` / job `144897457878` (ubuntu-latest, 07:35:56Z → 07:37:16Z, `benchmark = completed/success`): every step succeeded, and the log's counters — 34 `test result:` sections summing to **198 passed / 0 failed**, seven `Checking humming` lines, seven `Doc-tests` sections, `# tests 9 / # pass 9 / # fail 0` for the guard step and `# pass 10` for the benchmark-contract step, zero cargo warning or error lines — are re-derived from the job text with the escape sequences removed.

That log also decides the one place this round disagreed with the review. The runner prints the resolved command for every step, and **all six** `run:` steps in this workflow — including `cargo test --workspace` and `cargo clippy --workspace --all-targets -- -D warnings` — executed as `/usr/bin/bash -e {0}`. The eleven steps that ran as `/usr/bin/bash --noprofile --norc -e -o pipefail {0}` belong to `dtolnay/rust-toolchain@stable`, which declares `shell: bash` on its own steps; none of them is a gate. `gate_steps_without_pipefail=6 of 6` is therefore not a reading of the documentation table but the workflow's own behaviour: a bare `|` in a gate command here reports the right-hand program's status, which is why the guard rejects it and why the two legal spellings (explicit `shell: bash`, or `set -o pipefail` in the body) stay green as controls C2 and C3.

## Gates on the round-5 tree

`gate-140-r5-gates.log`, on `fix/gate-coverage-r5` over `main@11ca1903` (the merged PR #33). Every counter names the capture it was read from, and the log records the guard as both a working file and a blob so the CRLF difference cannot be mistaken for a content difference: `tests/gate-coverage.test.ts` is 35848 bytes / `2ad49031…` on disk (LF) against 22943 bytes / `b12ddff2…` / blob `76d19cc8` in `HEAD`.

| Row | Result |
| --- | --- |
| `cargo test --workspace` | exit 0 — 34 `test result:` sections (27 `Running` + 7 `Doc-tests`), **198 passed**, 0 failed (`gate-140-r5-cargo-test.log`) |
| `npm test` | exit 0 — same Rust sum (`passed=198`, 0 failed) plus Node **151 ran: 149 passed, 0 failed, 2 opt-in skipped**, `npmtest_build_markers=2` for the two release builds (`gate-140-r5-npmtest.log`). The 151/149 against round 4's 150/148 is the tenth guard test |
| clippy, host triple, seven packages cleaned | exit 0 — **7 of 7** `Checking humming` lines, 0 `warning:`/`error:` lines (`gate-140-r5-clippy-host.log`) |
| clippy, `x86_64-unknown-linux-gnu`, same seven cleans | exit 0 — 7 of 7, 0 warnings, 0 errors (`gate-140-r5-clippy-linux.log`) |
| `tests/gate-coverage.test.ts` (TAP) | exit 0 — `# tests 10 / # pass 10 / # fail 0` (`gate-140-r5-gate-coverage.log`) |
| `tests/workspace-isolation.test.ts` (SMO-180 guard) | exit 0 — 9 / 9 / 0 |
| `tests/native-router-benchmark.test.ts` | exit 0 — 10 / 10 / 0 |
| strict `tsc` over five files | exit 0 with a 0-byte capture, which is tsc's success shape; the log prints the command with its five arguments so the claim names what it checked |
| tree state | `cfg_any_left=0`, `restore_failures=0` from the battery, and no tracked file other than the guard modified |

Two counters came back describing a run that had not happened, and both are corrected in the same way rounds 3 and 4 corrected theirs — by making the log unable to report a silent no-op:

- **§1b and §5 in `gate-140-r5-gates-attempt1.log`**: `exit=signal`, `raw_bytes=0`. `spawnSync('npm', …)` without `shell: true` on Windows is ENOENT (`npm` is `npm.cmd`), and the harness printed `exit=${r.status ?? 'signal'}` while discarding `r.error`. Fixed with `shell: true`, a `spawn_error=` field, and an `EMPTY_CAPTURE` line for any gate whose output is mandatory.
- **§2 with a warm cache**: exit 0, 0 `Checking` lines. `cargo clippy` had nothing to re-verify, so "clean" there was a statement about the cache. Fixed by cleaning the seven workspace packages before each lint run, which is also how round 4 measured it.

## Gates on the round-5 review follow-up tree

`gate-140-r5-review-gates.log` re-ran the default gates on the review-fix tree over `main@11ca1903`, with fresh captures rather than overwriting the round-5 logs. Every counter names its capture, and the guard/battery are recorded as both working files and blobs.

| Row | Result |
| --- | --- |
| `cargo test --workspace` | exit 0 — 34 `test result:` sections (27 `Running` + 7 `Doc-tests`), **198 passed**, 0 failed (`gate-140-r5-review-cargo-test.log`) |
| `npm test` | exit 0 — same Rust sum plus Node **156 ran: 154 passed, 0 failed, 2 opt-in skipped**; both release-build markers present (`gate-140-r5-review-npmtest.log`) |
| clippy, host triple, seven packages cleaned | exit 0 — **7 of 7** `Checking humming` lines, 0 warning/error lines (`gate-140-r5-review-clippy-host.log`) |
| clippy, `x86_64-unknown-linux-gnu`, same seven cleans | exit 0 — 7 of 7, 0 warnings, 0 errors (`gate-140-r5-review-clippy-linux.log`) |
| `tests/gate-coverage.test.ts` (TAP) | exit 0 — **15 / 15 / 0** (`gate-140-r5-review-gate-coverage.log`) |
| `tests/workspace-isolation.test.ts` | exit 0 — 9 / 9 / 0 |
| `tests/native-router-benchmark.test.ts` | exit 0 — 10 / 10 / 0 |
| strict `tsc` over five files | exit 0 with a 0-byte capture; the log prints the full command |
| `#[cfg(any())]` limit proof | guard stays 15/15 with 17 files and 175 attributes while the search suite goes **3 passed → 0 passed**; source restored byte-identical (`gate-140-r5-review-cfg-any.log`) |
| tree state | `cfg_any_left=0`, `untracked_outside_known_dirs=0`; the only tracked modifications are the guard, battery and evidence/READMEs being finalized |

The Node rise from 151/149 to 156/154 is the five new guard tests. The `npm test` release builds were already current, so `npmtest_fresh_builds=0` means the step re-linked the two binaries rather than recompiling them; the two `Finished …release` markers and the exit code are the build evidence.

## Limits

- The guard is a structural text scan of `.github/workflows/*.yml` — it reads `run:` values, including literal/folded block bodies and plain multiline scalars, and each step's `if:`. G7 is written to pass through it: arguments to a third-party action are outside this repository and outside the scan.
- It reads `.github/workflows/` only. A test step in another location (a `Justfile`, a script under `scripts/`) is not covered, though `scripts.test` is.
- Lint narrowing inside an npm script is not covered. `scripts.test` is checked for `cargo test` narrowing; if a `lint` script were added as `cargo clippy -p humming-engine`, only CI's own step is guarded. Not fixed here because no such script exists and CI is the merge gate.
- A gate command held in `env:` **was** a limit until round 5: the guard now scans job and step `env:` maps, rejects toolchain-weakening values (`RUSTFLAGS`, `CARGO_BUILD_RUSTFLAGS`, `CARGO_ENCODED_RUSTFLAGS`, anything matching `ENV_TOOLCHAIN`), and treats a value that spells a gate command as a command (`GATE_IN_VALUE`). The review of round 5 widened that scan to flow maps, multiline flow maps, `- env:` and folded/literal values. Round-4 row L2 (green) is round-5 row L1/R11 (red). Two env shapes are still invisible: a **cargo alias or wrapper script** (`cargo t -p humming-router-cli` parked in `env.GATE`, row R11b, green by design), and a template that composes at runtime (`run: ${{ inputs.cmd }}`), because resolving it needs GitHub's expression evaluator rather than a text scan. `${{ env.ROUTER_TEST }}` with the file's only test command hidden in it has always been caught by the non-vacuity floor (round-3 L18, round-4 L2b).
- The same is true of a `#` inside a quoted string. `executable()` cuts a command at the first ` #` **of each line** so a `-D warnings` written in a comment is not a lint gate, and that cut also means `echo "board #7" && cargo test --workspace --no-run` loses everything after the hash on that line. Round-5 limit row L2 is green on both guards (verified against the shipped guard in `gate-140-r5-l2-probe.log`), and the same hiding without an honest gate command anywhere in the file is red (round-4 row L3b).
- The `#[test]` floor counts attributes in text. `#[cfg(any())]` placed above each function leaves the counter at 175 while the compiler builds nothing, which round-4 row L1 measures as green on both guards and round 5 re-measures with a committed harness: `scripts/gate-coverage-cfg-proof.mjs` pads every `#[test]` in `crates/router/algorithms/tests/search.rs` (`padded_attrs=3`), and the guard stays green (`exit=0`, `# pass 10`, files 17, attrs 175) while `cargo test -p humming-router-algorithms --test search` goes from `passed=3` to `passed=0` — `tests_that_stopped_running=3`, `attrs_the_floor_still_counts=175`, file restored byte-identical (`gate-140-r5-cfg-any.log`). Rounding that off would need macro expansion, so the floors are stated for what they are: reach, not execution. The gates log's tail records `cfg_any_left=0`, i.e. the tree carries no padding.
- Pipes are only safe in the two spellings the guard accepts. A step with no `shell:` runs `bash -e {0}`, which does **not** set pipefail, so `cargo test --workspace 2>&1 | tee log` gates nothing; `shell: bash` and an in-body `set -o pipefail` are the two ways it does. The guard rejects a bare `|` otherwise, in workflow steps and in npm scripts alike (rows R5a, R6a; controls C2, C3).
- `if:` is matched literally. A condition that is never true in practice but is not the token `false` — `if: github.event_name == 'schedule'` on a workflow with no `schedule:` trigger — looks legitimate to `NEVER_RUNS`. Row C13 is the mirror of this: a condition that *can* be true must stay green, so the rule cannot simply reject anything but an unconditional step. Round 5 added `triggersPullRequest()`, which checks that a gate workflow runs on `pull_request` at all (row R7), not that any given `if:` is reachable. The review of round 5 added refusals for provably empty `paths: []` and `paths-ignore: ['**']` filters (A5/A6). An arbitrary path filter such as `paths: [future-file.md]` remains a named limit (L4), because a future PR can add that path; it narrows scope but is not a deterministic never-fire shape.
- Chain liveness is decided by a flat left-to-right walk of `&&`/`||`, which is what bash actually does with a simple list. A gate command nested inside a **compound** construct — `if … then cargo test --workspace; fi`, `$( … )`, a function body — is not walked by `walkLists()`. The review of round 5 added a specific refusal for the provably dead `if false`/`if 0` branch (R13c/R13d), but a general compound construct is still covered only by the invocation and narrowing rules rather than by liveness analysis.
- The file is text to the guard, not a syntax tree: no YAML parser is linked, so anchors and aliases (`x:` plus `<<:` merging), multi-document files, and generic flow-style step maps are read as written. The review of round 5 added the flow forms the guard actually needs — `env: { … }` (including multiline), `- env: { … }`, folded/literal env values and `defaults: { run: { shell: … } }` — but that is not a general YAML parser. `if:` and `continue-on-error:` values are matched as strings, which is why casing had to be added by rule (round-5 rows R8–R8d) rather than inherited from a parser.
- `if: '0'` and `if: ''` are unverified at runtime. Actions evaluates those to false, and the guard treats both as never-runs, but nobody in this ticket has executed a GitHub Actions job to prove the evaluation — the reviewer said so explicitly, and the claim is stated as text-matching rather than as runtime parity.
- `--workspace` covers the workspace as Cargo defines it. A crate added outside `members = ["crates/engine", "crates/router/*"]` would not be covered by the gate *or* noticed by the guard.
- The coverage floor is two floors, not one: 15 test files **and** 150 `#[test]` attributes outside `crates/engine` (measured: 17 files, 175 attributes). Either can be met while the other is not, which is the point — row C14 shows files alone is padding-able, row M10 shows attributes alone is strippable. They are floors on reach, not ceilings on coverage: adding suites raises nothing.
- The gate counts 34 sections but only 27 carry tests: every one of the seven `Doc-tests` sections reports `0 passed`. A guard rule that treats "doc-test targets ran" as coverage would be green on nothing, which is why `--doc` is a narrowing (row N12) rather than a scope flag.
- Fail-fast means a red target hides the targets after it. Use `--no-fail-fast` when the question is "which suites are red", not "is the tree mergeable".
- `tests/*.test.ts` is still typechecked by no repo gate (`apps/web/tsconfig.json` covers only `apps/web`; `--experimental-strip-types` strips types without checking them). The strict `tsc` command is run by hand and logged here; `gate-140-gates-final.log` prints the command with its five file arguments (`src/server/engine.ts`, `tests/helpers/isolated-workspace.ts`, `tests/workspace-isolation.test.ts`, `tests/jobs.test.ts`, `tests/gate-coverage.test.ts`) so the claim names what it checked. The round-4 set is different by one file and the command is quoted in full in `gate-140-gates-r4.log` section 9: `tests/helpers/isolated-workspace.ts` is dropped as an argument but not from coverage — `npx tsc … --listFilesOnly` on the same five roots prints it, pulled in by `tests/workspace-isolation.test.ts`, along with `src/engine/client.ts`, `parts.ts`, `autoroute.ts`, `kicad.ts`, `src/server/jobs.ts` and `src/server/agent/tools.ts` — and `src/engine/router.ts` is added as a root, so the check now covers the product-side client the guard's tests talk through rather than only the test tree. README's hand-run command is that same five-file list. That gap is tracked on [SMO-181](https://linear.app/smoosa/issue/SMO-181/no-gate-typechecks-teststestts), filed while writing this document; an earlier revision of this line cited SMO-175, which is the Imaan agent follow-ups ticket and has no typecheck item.
- CI runs two Node test files, read from the workflow rather than assumed: `tests/gate-coverage.test.ts` (line 26) and `tests/native-router-benchmark.test.ts` (line 32). It does **not** run `tests/workspace-isolation.test.ts` or the KiCad-dependent acceptance suite, so the SMO-180 isolation guard and the full Node suite are gated locally and by review, not by CI. Moving them into CI needs a Linux run with no KiCad installed, which this machine cannot represent.
- The local measurements are Windows. The Linux ones are not: run `47275201701` step 5 passed `cargo test --workspace` on ubuntu-latest with `passed=198 failed=0` (`gate-140-ci-run.log`), and run `47278357957` on the fixed tip passed the test step, the lint step and the guard step (`gate-140-ci-green.log`). The review tip has its own runner pass: run `47311152186` on `380c8b2` passed 198 Rust tests, linted all seven crates with 0 warnings, and executed the 15-test guard step (`gate-140-r5-review-ci-green.log`).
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
| `gate-140-guard3.log` | `45bd1bf` + the round-3 guard | 22 rows run against both guards on the same tree: 12 holes the shipped guard passed, 4 absence rows still red, 3 controls, 1 false alarm the shipped guard raised on a legal reformat, 1 documented limit |
| `gate-140-guard3-x1.log` | `45bd1bf` + the round-3 guard | whether a `run: \|` narrowing was exploitable alone (no: the floor catches it) or only with a decoy (yes: the shipped guard goes green) |
| `gate-140-gates-r3.log` | round-3 working tree | the battery re-run on the hardened tree, with blob ids so every hash reproduces from the commit, and per-row floors that fail the log if a capture comes back empty |
| `gate-140-npmtest-r3.log` | round-3 working tree | the unedited `2>&1` capture of `npm test`: 34 sections, 198 passed, 0 failed, the Node summary (148 ran / 146 passed / 2 skipped) and the shell's exit line |
| `gate-140-web-r3.log` | round-3 working tree | the unedited `npm run web:test` capture, ANSI intact, which is why the counters needed stripping before they could be read |
| `gate-140-build-audit-r3.log` | round-3 working tree | `npm run web:build` and `npm audit --omit=dev`, both with their shell exit lines |
| `gate-140-battery-r4.log` | `64d7eec` + the round-4 guard | 43 rows against both guards on the same tree: 19 holes the PR-#33 guard passed, 6 round-3 regressions still red, 3 absence rows, 7 controls, 3 limits, 3 fail-safe limits, plus the pristine/landed/restored proof on every row |
| `gate-140-gates-r4.log` | round-4 working tree | the battery of commands on the hardened tree, with sections 5b and 11b correcting the two counters that mis-parsed, and a validity block that re-derives every floor from the named capture |
| `gate-140-r4-cargo-test.log` | round-4 working tree | raw `cargo test --workspace`, `2>&1`, with the shell exit line: 34 sections, 198 passed |
| `gate-140-r4-clippy-host.log` | round-4 working tree | raw `cargo clean -p` ×7 then `cargo clippy --workspace --all-targets -- -D warnings` on the host triple — the capture claim 7 asked for |
| `gate-140-r4-clippy-linux.log` | round-4 working tree | the same, for `x86_64-unknown-linux-gnu` |
| `gate-140-r4-npmtest.log` | round-4 working tree | raw `npm test`: both gate layers, the Rust target list, and the Node summary in spec-reporter form (`ℹ tests 150`) |
| `gate-140-r4-guard.log` | round-4 working tree | `tests/gate-coverage.test.ts` alone under the TAP reporter: nine test names and the `# tests / # pass / # fail` block |
| `gate-140-r4-isolation.log` | round-4 working tree | the SMO-180 isolation guard alone, same reporter |
| `gate-140-r4-web.log` | round-4 working tree | raw `npm run web:test`, ANSI sequences intact, which is what 5b's strip-and-count has to work against |
| `gate-140-r4-tsc.log` | round-4 working tree | the strict `tsc` run over the five named files, with its exit line |
| `gate-140-ci-r4.log` | PR #33 head `9e5400f` | the ubuntu-latest job: fourteen step conclusions, the 198-test sum, seven `Checking` lines, the guard executing 9/9, and the shell each of our six `run:` steps actually got |
| `gate-140-build-audit-r4.log` | round-4 working tree | `npm run web:build` (`Compiled successfully in 4.9s`, 14 pages) and `npm audit --omit=dev` (`found 0 vulnerabilities`), each with its own exit line |
| `clippy-workspace.log` | `4e41893` | workspace clippy after `cargo clean -p` on all seven packages |
| `gate-140-battery-r5-merged.log` | `11ca1903` + a copy of the shipped guard (`b12ddff2…`) | the 36 round-5 mutations run against the guard that merged: 18 attacks green, the I1 control red, 2 attacks already caught |
| `gate-140-battery-r5-superseded.log` | partially edited round-5 working copy | the first "before" run, kept because its L2 discrepancy (2 failures where the shipped guard gives 0) is what proved the battery had attacked the wrong tree |
| `gate-140-battery-r5.log` | round-5 working tree | the same 36 rows against the round-5 guard: `mismatch_rows=` empty, `restore_failures=0`, `workflow_dirty_after_battery=0` |
| `gate-140-r5-l2-probe.log` | `git show HEAD:tests/gate-coverage.test.ts` | whether the shipped guard sees the quoted-`#` decoy (no), plus the two harness faults found on the way: a guard copy must sit in `tests/`, and a battery must attack a named guard rather than the working copy |
| `gate-140-r5-cfg-any.log` | round-5 working tree | the `#[cfg(any())]` padding proof re-run through `scripts/gate-coverage-cfg-proof.mjs` |
| `gate-140-r5-gates-attempt1.log` | round-5 working tree | the defective first gates run: `npm test exit=signal raw_bytes=0` and the same for `npx tsc`, kept because the ticket is about checks that silently run nothing |
| `gate-140-r5-gates.log` | round-5 working tree | the corrected battery of commands, with `spawn_error`/empty-capture floors, `cargo clean -p` ×7 before each lint, and `working_bytes`/`blob_bytes`/`blob_obj` labelled separately |
| `gate-140-r5-cargo-test.log`, `-npmtest.log`, `-clippy-host.log`, `-clippy-linux.log`, `-gate-coverage.log`, `-workspace-isolation.log`, `-native-router-benchmark.log`, `-tsc.log` | round-5 working tree | the raw captures every counter in the table above reads from |

| `gate-140-battery-r5-review-red.log` | round-5 review working tree | the first 60-row review battery: 15 mismatches, including the `if true` false positive that exposed the `then` control-word bug |
| `gate-140-battery-r5-review-green.log` | round-5 review working tree | the final 64-row battery: 37 attacks, 17 controls, 6 absence rows and 3 named limits, `mismatch_rows=` empty |
| `gate-140-battery-r5-pre-review.log` | `18fcc42` guard copy | the same 64 rows against the pre-review round-5 guard: 19 mismatches — 16 of the 17 new attacks (R13 was already red through the absence floor), 2 provably empty trigger filters and 1 false-positive control |
| `gate-140-battery-r5-review-merged.log` | `11ca1903` guard copy | the same 64 rows against the shipped round-4 guard: 37 mismatches, covering both rounds' holes |
| `gate-140-r5-review-gates.log` | round-5 review working tree | fresh default-gate summary: workspace tests, `npm test`, cleaned clippy on both triples, three guards, strict tsc, tree state and `cfg_any_left=0` |
| `gate-140-r5-review-cfg-any.log` | round-5 review working tree | the `#[cfg(any())]` limit re-measured against the 15-test guard |
| `gate-140-r5-review-ci-green.log` | PR #34 head `380c8b2`, Linux runner | run `47311152186`: workspace tests 198/0, lint 0 warnings with all seven crates re-examined, the 15-test guard step **executed** rather than skipped, benchmark contract 10/10, `steps_skipped=0` |
| `gate-140-r5-review-cargo-test.log`, `-npmtest.log`, `-clippy-host.log`, `-clippy-linux.log`, `-gate-coverage.log`, `-workspace-isolation.log`, `-native-router-benchmark.log`, `-tsc.log` | round-5 review working tree | the raw captures every counter in the follow-up table reads from |

The superseded five-row guard table (tree `693b44f`) is not committed here on purpose: it measured a guard that no longer exists, and a stale log beside a corrected table is how SMO-180's round 2 published two wrong cells.
