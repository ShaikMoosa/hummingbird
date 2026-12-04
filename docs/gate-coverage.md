# Gate coverage guard

`npm test` and CI both run the whole Rust workspace (`cargo test --workspace`) and the strict workspace lint
(`cargo clippy --workspace --all-targets -- -D warnings`). `tests/gate-coverage.test.ts` fails if either gate is
narrowed, deleted, or written so that it can pass without running anything. CI runs that guard too, so a change that
weakens a gate fails inside the gate it weakens.

This page lists what the guard rejects and what it cannot see. The history of how each rule was found, with the
mutation batteries and runner logs behind it, is in
[artifacts/native-router/gate-coverage-evidence.md](../artifacts/native-router/gate-coverage-evidence.md) (SMO-140).

## Narrowed commands

The guard rejects these cargo flags on a gate command, in both the `--flag value` and `--flag=value` spellings:

`-p`, `--manifest-path`, `--exclude`, `--no-run`, `--tests`, `--doc`, `--lib`, `--bins`, `--bin NAME`, `--benches`,
`--examples`, `--name NAME`, `--test NAME`, `--bench NAME`, `--example NAME`, and a trailing `-- filter`.

This is the set that mutation testing has *shown* to be caught, not a closed list of cargo's options.

For the clippy step, the guard also checks the rustc arguments after the bare `--` and rejects anything that caps the
lints the step claims to deny (`--cap-lints=allow`, `-A warnings`, `--force-warn`). A workflow that drops the clippy
step, points it at one package, stops linting test targets or stops denying warnings fails too.

## Gates that cannot fail

- An exit-code mask: `|| true`, `|| :`, `; true`, `; exit 0`, `; echo done`, or any `||` tail that produces success,
  such as `|| (exit 0)` or `|| sleep 1`.
- `continue-on-error: true` on a gate step or its job.
- `set +e`.
- A backgrounded gate: `cargo test --workspace &`.
- A gate piped into another program, such as `cargo test --workspace 2>&1 | tee log`. Actions runs a Linux step as
  `bash -e {0}`, without `-o pipefail` unless `shell: bash` is written, so the step reports `tee`'s exit code and
  passes on a red suite. The workflow's own runner log confirms this for all of its `run:` steps
  (`artifacts/native-router/gate-140-ci-r4.log`). The same pipe in an npm script is rejected too, because npm hands
  it to a plain shell.
- A gate step that overrides its shell, or a job whose `defaults.run.shell` is anything but `bash` (block or flow
  form).

A `shell: bash` step, or a `set -o pipefail` line reached *before* the pipe, stays legal: those are the two ways a
pipeline does propagate the failure.

## Gates that never run

- A step or job behind a condition that can never be true, such as `if: false`. A step is parsed as a block, so the
  position of the `if:` key does not matter.
- Mixed-case YAML booleans: `continue-on-error: True` and `if: FALSE` are booleans to a YAML 1.2 reader and truthy
  strings to Actions, so both are matched.
- A gate command the shell never reaches because an earlier member of an `&&`/`||` list short-circuits:
  `false && cargo test --workspace`, `true || cargo test --workspace`.
- A provably dead `if false; then …` branch.
- A gate workflow that no pull request triggers, for example `on: { push: …, workflow_dispatch: }` with
  `pull_request:` deleted.
- A provably empty pull-request path filter: `paths: []` or `paths-ignore: ['**']`.
- A guard step run under `--test-name-pattern`, `--test-skip-pattern` or `--test-only`, which names the guard while
  running none of its tests.

## Commands that are only mentioned

- A gate command that is echoed instead of invoked: `echo "cargo test --workspace"` runs nothing and counts as
  nothing.
- A flag that exists only after a `#` comment.
- A job or step `env:` value that weakens the toolchain (`RUSTFLAGS: --cap-lints=allow`, `CARGO_BUILD_RUSTFLAGS`), or
  that holds the gate command and runs it as `${{ env.GATE }}`. Block, flow and folded `env:` maps are all read,
  including `- env:`.

## How the scanner reads a step

The guard reads a step as a YAML value, not as a set of lines:

- It reads the body of `run: |` blocks, so a command cannot hide on the lines after the `|`.
- It folds `run: >` blocks and plain multiline `run:` scalars the way YAML does, so `cargo test --workspace` on one
  line and `--no-run` on the next is one command.
- It joins backslash continuations.
- It cuts `#` comments per line, not per block.
- It normalises `--flag=value` before matching.
- Shell control words (`then`, `do`, `else`) do not hide a live gate.

## The typecheck gate

`npm run typecheck` is the only check of the TypeScript types in `tests/` and `src/` (SMO-181). The guard requires
the `typecheck` script to be exactly `tsc -p tsconfig.json`, the root config to be strict with `noEmit` and no
`noCheck`, to include `src/**/*.ts`, `tests/**/*.ts` and `tests/**/*.tsx` without an `exclude` or `files` list, and
at least one workflow step to run `npm run typecheck`. That step gets the same blocking checks as the Rust gates:
masked exit codes, `continue-on-error`, a never-true `if:`, a non-bash shell and an unprotected pipe all fail.

## Deleted or emptied gates

A deleted gate step fails. The workspace must also still hold at least 15 test files carrying at least 150 `#[test]`
functions outside `crates/engine`. Fifteen empty `.rs` files would pass a file count, so the attribute count is the
real floor.

The guard checks a floor, not the exact number of gate steps, so adding an honest extra gate step stays green.

## Known limits

Each of these has its own row in the mutation battery (`scripts/gate-coverage-battery.mjs`):

- `#[cfg(any())]` above a `#[test]` leaves both counters untouched while the compiler builds nothing
  (`scripts/gate-coverage-cfg-proof.mjs`). The real proof of execution is the workspace test step these rules
  protect.
- A gate command spelled as a cargo alias or a wrapper script (`cargo t -p …` in an `env:` value) is invisible to a
  text scan. The same trick spelled as a real cargo command is caught.
- A `#` inside a quoted string (`echo "closes #123" && cargo test --workspace --no-run`) truncates the rest of that
  line. This fails safe only because an honest gate command must exist at all: remove it and the absence check fires.
- An arbitrary path filter such as `paths: [future-file.md]` narrows scope, but a future PR can add that path, so it
  is not provably empty and is not rejected.
