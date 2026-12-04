# SMO-179 — per-tool JSON schemas (evidence)

Date: 2026-12-03, round 2 (review fixes) on 2026-12-04. Branch work: `src/server/agent/tools.ts`,
`src/server/agent/provider.ts`, `tests/agent-tool-schemas.test.ts`, `tests/agent-provider.test.ts`,
`apps/web/README.md`.

**Every log this document cites is committed next to it** (round 1 as `schemas-*.log`, round 2 as
`schemas2-*.log`). Round 2 originally pointed at files under a temp directory, which cleanup deletes, so on
2026-12-04 the whole gate set was re-run on the merged tree (`820cd65`, PR #28) with the code bytes unchanged —
`src/server/agent/tools.ts` `1836467ada6ef4551e6a64bfa4acee42`, `src/server/agent/provider.ts`
`d615bf73f50df2a6b2b7e4d8872aa47e`, `fixtures/reference-plan.json` `47111824bde66d58969c9820f16611e7`. The
re-run also corrected two things the earlier text asserted from memory rather than from a retained log: the
strict-tsc error count is **8, not 9**, and `npx tsc --noEmit --strict` is not the command that produces it (see
the typecheck section).

## What changed

`OpenAiCompatibleAdapter` was sending every tool with
`parameters: { type: 'object', properties: {}, additionalProperties: true }`, so the model was invited to invent
arguments for tools whose validator rejects them. The adapter now forwards `t.parameters` verbatim, and each
`TOOL_SPECS` entry carries a closed schema. `PLAN_EDIT_KEYS` is the single table behind both the advertised
per-op edit shapes and the validator's field allowlist, so an op cannot be validated without also being
described. Numeric bounds (`MAX_PLAN_REF`, `MAX_PLAN_TEXT`, `MAX_BOARD_MM`, `MAX_PARTS_QUERY_CHARS`,
`MAX_PARTS_LIMIT`, `MAX_PROPOSAL_EDITS`) and `EXPORT_FORMATS` are named constants shared by schema and validator.

The proposal rules were split out of `validateToolCall` into `checkPlanEdit(plan, edit)`,
`checkProposalShape(edits)` and `checkProposal(plan, edits)`, which take the plan as an argument;
`validateToolCall` and `validatePlanEdits` read the plan file and pass it in. The split makes the rules testable
without the shared fixture.

**The split did not only move code.** Four rules are stricter than they were at `e51de0f`, all of them rules the
advertised schema already claimed and the validator did not enforce:

| Rule | Base behaviour | Now |
| --- | --- | --- |
| identifier length | pattern only, so a 5,000-character `ref` passed | `ref`/`name` capped at `MAX_PLAN_REF` (32) |
| per-edit fields | extra keys ignored | `hasUnexpectedField` rejects any key outside `PLAN_EDIT_KEYS[op]` |
| `parts_search` query | `''` accepted and searched | non-empty required |
| `parts_search` limit | `2.5` accepted | whole numbers only |

`set_board` non-finite dimensions (round 2) is a fifth: `typeof NaN === 'number'`, so the base range test let a
model write `NaN` into the plan. That one is a pre-existing hole rather than a rule the schema advertised, and
it is the only behavior change that could reject a call the old validator accepted.

Round 1 also introduced one regression, caught in review and reverted in round 2: folding the array and
batch-size checks into `checkProposal` meant `validateToolCall` read the plan file *before* rejecting a call
whose `edits` were malformed. Base answered shape errors from memory; round 1 threw on the read. Since
`runTurn` has no per-call `catch`, a throw ends the whole turn as `status: 'error'` instead of returning one
`tool_result` error the model could correct, so on a half-written fixture a badly-shaped model call could kill
the session. `checkProposalShape` restores base ordering and is proven in both directions by M19 below.

## RED before the change

`node --experimental-strip-types --test tests/agent-tool-schemas.test.ts tests/agent-provider.test.ts`
against HEAD's `tools.ts`/`provider.ts` (before any production edit):

```
SyntaxError: The requested module '../src/server/agent/tools.ts' does not provide an export named 'MAX_PARTS_LIMIT'
✖ tests\agent-tool-schemas.test.ts
✖ the adapter sends the advertised schema instead of a permissive placeholder
    actual: true,
    expected: false
ℹ tests 14  ℹ pass 12  ℹ fail 2
```

The `actual: true, expected: false` is the `"additionalProperties":true` placeholder reaching the wire. After
the change the same three files (`agent-tool-schemas`, `agent-provider`, `agent-tools`) run 30/30.

## Mutation proof

Each mutation is applied to the real source, the tests run, and the tree is restored. The table is the
**round-2** run (`schemas2-mutation.log`, working backups kept outside the repo, baseline 32 tests across
`agent-tool-schemas`, `agent-provider` and `agent-tools`). Round 1 ran M1–M12 against the pre-review tree
(30-test baseline, `schemas-mutation.log`, `tools.ts` md5 `da02e09aefeaba0957edebf123d71874`) and is kept in the
repo for the record. `agent-orchestrator.test.ts` is excluded from this set for the reason given at the end, not
to hide a failure.

| Mutation | Guard broken | Test failures |
| --- | --- | --- |
| M1 `additionalProperties: false` → `true` | closed schemas | 4 |
| M2 reference length cap dropped in the validator | `isIdentifier` | 2 |
| M3 empty plan text accepted (`value.length > 0` dropped) | `isBoundedString` | 1 |
| M4 fractional `parts_search` limit accepted | integer check | 1 |
| M5 empty `parts_search` query accepted | non-empty check | 1 |
| M6 `hasUnexpectedField` always false | edit field closure | 2 |
| M7 advertised query cap 200 → 500 | schema/validator agreement | 1 |
| M8 `set_board` omitted from the advertised variants | op coverage | 2 |
| M9 adapter sends the placeholder schema again | wire fidelity | 1 |
| M10 `parts_search` stops requiring `query` | required fields | 1 |
| M11 `minItems: 1` → `0` for edits | empty batch | 1 |
| M12 advertised coordinate cap 200 → 500 | bound agreement | 1 |
| M13 advertised reference cap 32 → 40 | bound agreement | 2 |
| M14 non-finite `set_board` check made inert | finite dimensions | 2 |
| M15 identifier pattern dropped | `IDENTIFIER_PATTERN` | 1 |
| M16 `parts_search` limit range unenforced | limit bounds | 2 |
| M17 advertised board size cap 200 → 500 | bound agreement | 1 |
| M18 proposal batch cap made inert | `MAX_PROPOSAL_EDITS` | 3 |
| M19 shape gate removed from `validateToolCall` | plan-read ordering | see below |

Log: `schemas2-mutation.log`. M1–M18 applied and all 18 were caught; the restored `tools.ts` and
`provider.ts` matched the pre-run md5s (`1836467ada6ef4551e6a64bfa4acee42` and
`d615bf73f50df2a6b2b7e4d8872aa47e`), and `fixtures/reference-plan.json` came back byte-identical.

An independent review found two rows that did not match that log, which is why every cell is now read from it
rather than written from notes: M8 failed **2** tests on the round-2 tree (the `1` was round 1's count), and the
M12/M17 rows carried each other's bound — M12 is the coordinate cap, M17 the board maximum.

Two lessons from running it. The first three drafts of M14 and M19 reported `MUTATION DID NOT APPLY`: the
working tree has CRLF line endings, so any pattern spanning a line break (`;\n`) silently matches nothing, and
over-escaped parens (`\\\(`) ask perl for a literal backslash. Both were rewritten as single-line substitutions
with single-backslash parens; a mutation that does not apply is worse than one that fails, because the table
would still read as a proof.

M19 is not an in-suite mutation, because no test can see it without a way to inject a plan (that seam is
SMO-180). It is a two-sided probe with `fixtures/reference-plan.json` held away from the repo. The driver script
lived in a temp directory and is not committed; it was six lines, so it is reproduced here rather than trusted
on description — one call, nothing else running:

```js
import { validateToolCall } from './src/server/agent/tools.ts';
try {
  const result = validateToolCall('plan_propose', { edits: [] });
  console.log('REJECTED', result.ok === false ? result.error : 'ACCEPTED');
} catch (error) {
  console.log('THREW', String(error).split('\n')[0]);
}
```

```
== M19 plan unreadable, shape gate present: REJECTED plan_propose edits must be a non-empty array
== M19 plan unreadable, shape gate removed: THREW Error: ENOENT: no such file or directory, open '...\fixtures\reference-plan.json'
```

The first line is the property worth having: a malformed call is answered from the schema rules alone, so a
half-written fixture cannot turn a rejection into a dead turn. The second line shows the same probe detecting
the regression, which is how the round-1 ordering bug was confirmed before being reverted.

## Test-quality fixes in round 2

Review found four ways the schema tests could have stayed green while a guard rotted; each is now closed:

- **Vacuous pattern probes.** `ref` and `from` must already exist in the plan, so a pattern violation there is
  rejected by the existence check and proves nothing. `probes()` now takes a `provable` flag, generates the
  pattern and over-length probes only for `add_component.ref`, `add_net.name` and `rename_net.to` (fields that
  only have to be *new*), and compares the advertised `maxLength` against `MAX_PLAN_REF` for every
  identifier field. A coverage assertion fails if a rename drops one of those three fields, so the proof cannot
  silently evaporate.
- **`required ?? []`.** Deleting `required` from a no-argument schema satisfied `?? []`. The assertion now
  compares `tool.parameters.required` directly, and `noArgs()` declaring `required: []` is what keeps it green.
- **Untyped schema access.** The `oneOf` variants were reached through casts that would have hidden a renamed
  field. An `EditVariant` accessor (`editVariants()`/`variantFor()`) drives every variant test, and
  `variantFor` fails loudly when an op has no advertised shape.
- **Nothing typechecked the tests.** `tests/*.test.ts` is outside every gate: `apps/web/tsconfig.json` includes
  only `apps/web`, and `node --test` strips types without checking them. The command that closes that gap is
  `npx tsc --noEmit --strict --allowImportingTsExtensions --target esnext --module esnext --moduleResolution
  bundler tests/agent-tool-schemas.test.ts tests/agent-provider.test.ts` — it passes with exit 0
  (`schemas2-tsc-strict.log`, empty apart from the recorded exit code). Re-running the round-1 test files against
  today's `tools.ts` with that same command reports **8** errors (`schemas-tsc-strict-before.log`), not the 9
  this document previously claimed from memory: a `readonly []` fixture that cannot be assigned to `ToolSchema`
  (1 × `TS2322`), four reads through schema objects typed as `unknown` (2 × `TS18046`, 2 × `TS2571`) and three
  property-access failures on the untyped `oneOf` variants (1 × `TS2339`, 2 × `TS7053`).
  `--noEmit --strict` alone is not enough here — without `--allowImportingTsExtensions` every `.ts`-suffixed
  import fails with `TS5097` before the real errors are reached. `src/server/agent/**` *is* inside a gate:
  adding a type error to `tools.ts` makes `npm run web:build` fail with `error TS2322`
  (`schemas2-typecheck-probe.log`, exit 1 recorded deliberately), and `tools.ts` was restored byte-identical to
  `1836467ada6ef4551e6a64bfa4acee42` afterwards.

## Known limits, stated plainly

- Provider `strict` mode is not requested. OpenAI-style `strict: true` requires a normalized schema and behaves
  differently across compatible providers; enabling it would make the request fail on some backends. The closed
  schemas still narrow the model's options, and the validator remains the authority.
- `oneOf` is advisory. A provider may sample a variant that fails server-side validation; the turn then reports
  the rejection rather than applying it.
- Whether a reference or net exists in the plan cannot be expressed in JSON Schema. Those checks stay in
  `checkPlanEdit`, and the schema tests probe them only for the shape the schema declares.

## Gates on the committed tree

Each command was run fresh, un-piped, and its exit code recorded as the last line of its own committed log.

| Gate | Result | Log |
| --- | --- | --- |
| `node --test --experimental-strip-types tests/*.test.ts` | exit 0 — 132 tests, 130 pass, 0 fail, 2 opt-in skipped | `schemas2-node.log` |
| `cargo test --workspace` | exit 0 — 198 passed, 0 failed | `schemas2-cargo-test.log` |
| `cargo clippy --workspace --all-targets -- -D warnings` | exit 0 — 0 warning lines | `schemas2-clippy.log` |
| `npm run web:test` | exit 0 — 35 tests across 13 files passed | `schemas2-web-test.log` |
| `npm run web:build` | exit 0 — compiled successfully | `schemas2-web-build.log` |
| `npm audit --omit=dev` | exit 0 — found 0 vulnerabilities | `schemas2-npm-audit.log` |
| strict `tsc` over the two agent schema test files | exit 0 — no diagnostics | `schemas2-tsc-strict.log` |
| same `tsc` over the round-1 test files | exit 2 — 8 errors, the gap round 2 closed | `schemas-tsc-strict-before.log` |
| `npm run web:build` with a deliberate type error in `tools.ts` | exit 1 — `error TS2322`, proves `src/server/agent` is gated | `schemas2-typecheck-probe.log` |

Round 1 recorded the same gates as `schemas-test-all.log`, `schemas-cargo-test.log`, `schemas-clippy.log` and
`schemas-web-build.log`, with 130 node tests (128 pass, 2 skipped) before the two round-2 tests were added.

Agent files alone (`agent-tool-schemas`, `agent-provider`, `agent-tools`, `agent-orchestrator`,
`agent-transcript`): 75 tests, 75 pass, 0 fail (`schemas2-agent-only.log`), and `fixtures/reference-plan.json`
byte-identical to HEAD afterwards (`47111824bde66d58969c9820f16611e7`).

## Shared-plan fixture race (found here, filed separately)

While repeating the combined runs, the agent suites failed intermittently **on an unmodified tree**:

```
SyntaxError: Unexpected end of JSON input
    at readPlan (src/server/agent/tools.ts:160)
    at validateToolCall (src/server/agent/tools.ts:268)
Error: UNKNOWN: unknown error, open '...\fixtures\reference-plan.json' (errno -4094)
    at writeFileSync (node:fs:2427)
    at restore (tests/agent-orchestrator.test.ts:21)
```

Cause: `resolveProject` pins every session to `fixtures/reference-plan.json`, and
`tests/agent-orchestrator.test.ts` truncate-writes that file to restore it after an applied write. Readers in
other test processes can hit the half-written file, and the writer can be denied by a Windows sharing
violation. Measured on the same tree: 7 of 10 default (parallel-file) runs red, 12 of 12
`--test-concurrency=1` runs green. One crashed restore also left `R1` at `10k` instead of the committed
`5.1k`; the fixture was restored from HEAD and the leaked copy kept for reference.

SMO-179 removed this ticket's own exposure by moving the proposal rules behind `checkProposal(plan, edits)`.
The suite-level fix — per-file fixture isolation or an injectable workspace root — is a separate ticket,
because it changes how every engine test runs and deserves its own gate.
