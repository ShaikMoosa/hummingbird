# SMO-179 — per-tool JSON schemas (evidence)

Date: 2026-12-03. Branch work: `src/server/agent/tools.ts`, `src/server/agent/provider.ts`,
`tests/agent-tool-schemas.test.ts`, `tests/agent-provider.test.ts`, `apps/web/README.md`.

## What changed

`OpenAiCompatibleAdapter` was sending every tool with
`parameters: { type: 'object', properties: {}, additionalProperties: true }`, so the model was invited to invent
arguments for tools whose validator rejects them. The adapter now forwards `t.parameters` verbatim, and each
`TOOL_SPECS` entry carries a closed schema. `PLAN_EDIT_KEYS` is the single table behind both the advertised
per-op edit shapes and the validator's field allowlist, so an op cannot be validated without also being
described. Numeric bounds (`MAX_PLAN_REF`, `MAX_PLAN_TEXT`, `MAX_BOARD_MM`, `MAX_PARTS_QUERY_CHARS`,
`MAX_PARTS_LIMIT`, `MAX_PROPOSAL_EDITS`) and `EXPORT_FORMATS` are named constants shared by schema and validator.

The proposal rules were split out of `validateToolCall` into `checkPlanEdit(plan, edit)` and
`checkProposal(plan, edits)`, which take the plan as an argument; `validateToolCall` and `validatePlanEdits`
read the plan file and pass it in. Same rules, but now testable without the shared fixture.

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

Each mutation is applied to the real source, the tests run, and the tree is restored
(`/tmp/bak-smo179`, md5 `da02e09aefeaba0957edebf123d71874` tools.ts / `d615bf73f50df2a6b2b7e4d8872aa47e`
provider.ts; verified identical after the run). The writer file `agent-orchestrator.test.ts` is excluded from
this set for the reason given at the end, not to hide a failure. Baseline for the set: 30 tests.

| Mutation | Guard broken | Test failures |
| --- | --- | --- |
| M1 `additionalProperties: false` → `true` | closed schemas | 4 |
| M2 reference length cap dropped in the validator | `isIdentifier` | 2 |
| M3 empty plan text accepted (`value.length > 0` dropped) | `isBoundedString` | 1 |
| M4 fractional `parts_search` limit accepted | integer check | 1 |
| M5 empty `parts_search` query accepted | non-empty check | 1 |
| M6 `hasUnexpectedField` always false | edit field closure | 2 |
| M7 advertised query cap 200 → 500 | schema/validator agreement | 1 |
| M8 `set_board` omitted from the advertised variants | op coverage | 1 |
| M9 adapter sends the placeholder schema again | wire fidelity | 1 |
| M10 `parts_search` stops requiring `query` | required fields | 1 |
| M11 `minItems: 1` → `0` for edits | empty batch | 1 |
| M12 advertised board size cap 200 → 500 | bound agreement | 1 |

Log: `/tmp/smo179-mutation.log`. 12 of 12 applied and 12 of 12 caught.

## Known limits, stated plainly

- Provider `strict` mode is not requested. OpenAI-style `strict: true` requires a normalized schema and behaves
  differently across compatible providers; enabling it would make the request fail on some backends. The closed
  schemas still narrow the model's options, and the validator remains the authority.
- `oneOf` is advisory. A provider may sample a variant that fails server-side validation; the turn then reports
  the rejection rather than applying it.
- Whether a reference or net exists in the plan cannot be expressed in JSON Schema. Those checks stay in
  `checkPlanEdit`, and the schema tests probe them only for the shape the schema declares.

## Gates on the committed tree

Each command was run fresh, un-piped, and its exit code recorded in the log next to it.

| Gate | Result | Log |
| --- | --- | --- |
| `npm run test:all` | exit 0 — 130 tests, 128 pass, 0 fail, 2 opt-in skipped | `schemas-test-all.log` |
| `cargo test --workspace` | exit 0 — 198 passed, 0 failed | `schemas-cargo-test.log` |
| `cargo clippy --workspace --all-targets -- -D warnings` | exit 0 — no warnings | `schemas-clippy.log` |
| `npm run web:build` | exit 0 — compiled successfully (typechecks `src/server/agent` through the route imports) | `schemas-web-build.log` |
| `npm audit --omit=dev` | 0 vulnerabilities | reported inline |

Agent files alone (`agent-tool-schemas`, `agent-provider`, `agent-tools`, `agent-orchestrator`, `agent-live`):
74 tests, 73 pass, 0 fail, 1 skipped, and `fixtures/reference-plan.json` byte-identical to HEAD afterwards.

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
