# Imaan Agent Release Evidence

Date: 2026-12-03
Branch: `feat/imaan-llm-agent`
Linear: SMO-110 (epic), SMO-170…SMO-174

## Automated gates

| Command | Result | Log |
| --- | --- | --- |
| `npm run test:all` | passed: 75 Node engine/agent tests (2 opt-in skipped), 34 web tests across 13 files | `test-all.log` |
| `cargo test --workspace` | passed: 198 Rust tests, 0 failed | `cargo-workspace-test.log` |
| `npm run web:build` | passed (Next 16.4.6, TypeScript clean, 5 agent routes) | `web-build.log` |
| `cargo clippy --workspace --all-targets -- -D warnings` | passed | `clippy.log` |
| `npm audit --omit=dev` | 0 vulnerabilities | `npm-audit.log` |
| `IMAAN_RUN_LIVE=1 node --test --experimental-strip-types tests/agent-live.test.ts` | passed: approved plan→schematic with real KiCad regeneration, ERC clean | `live-agent.log` |

## Browser acceptance

See `browser-acceptance.md`. Authenticated Edge completed one approved plan-to-schematic change:
streamed tool calls → approval card → Approve → plan applied (R1 → 10k) → schematic preview refreshed (`?v=1`) → ERC 0.

## Security evidence

- Provider config read server-side only; offline planner used in acceptance (no key configured); no key/model/base-url in browser responses.
- Write tools suspended awaiting approval; plan unchanged until Approve (`audit-acceptance.jsonl`).
- Allowlist/schema rejection, ask-mode write rejection, cancellation, and the per-turn step cap
  covered by `tests/agent-tools.test.ts` and `tests/agent-orchestrator.test.ts`.
- Approval-time re-validation: an edit that drifted after the proposal was made is refused before any
  write, and a failed KiCad regeneration rolls the plan back from the pre-apply snapshot
  (`validatePlanEdits`/`backupPlan` in `src/server/agent/tools.ts`).

## Independent review outcome

A reviewer pass over `fef22c5..adb0b19` was checked line by line against the committed code before
acting on it.

Accepted and fixed:

- The session store grew without bound. `src/server/agent/sessions.ts` now stamps `updatedAt`,
  prunes finished sessions after `SESSION_TTL_MS` (30 min), keeps the store at `MAX_SESSIONS` (200)
  by evicting the oldest finished session, and refuses a new session when every slot is live; the
  session route maps that to HTTP 429. Covered by `tests/agent-sessions.test.ts`.
- Event polling kept an in-flight request after unmount. `imaan-panel.tsx` now owns an
  `AbortController` per poll run, aborts it on unmount and on stop, and `fetchAgentEvents` accepts
  the signal. Covered by the abort test in `tests/web/imaan-agent.test.tsx`.
- An unparseable provider body surfaced a raw JSON error. `provider.ts` converts it to
  `Model response could not be parsed` and no longer sleeps after the final retry. Covered in
  `tests/agent-provider.test.ts`.
- The `after` offset was trusted: `Number('abc')` made the events route filter against `NaN` and
  silently return nothing. Now clamped to a non-negative integer.
- Documentation drift: both READMEs still reported the pre-agent suite counts; `apps/web/README.md`
  now lists the five agent routes and the server-only `IMAAN_*` configuration.

Rejected after verification (the quoted code is not in this checkout):

- Concurrent double approval: `approveProposal` clears `session.pendingProposal` synchronously
  before any await and validates the proposal id, so a second call takes the "no matching pending
  proposal" branch. Now covered by the `a proposal can only be consumed once` test in
  `tests/agent-orchestrator.test.ts`.
- A `canvas-stage.tsx` polling timer leak: that file contains no timer or fetch (it renders stage
  components and tool overlays only).
- Arbitrary export path writes: the `export` tool accepts only a `format` from `EXPORT_FORMATS` and
  returns a download URL (`src/server/agent/tools.ts`); unexpected fields are rejected.
- Session ids reaching the filesystem: every agent route resolves the session through
  `getSession()` and returns 404 before any engine or file call.

## Second independent review outcome

A second reviewer worked from `git diff main...feat/imaan-llm-agent` and reported 3 Critical,
6 Important, 3 Minor. Each claim was re-checked against the tree before acting.

Accepted and fixed:

- Stop dead-ended the panel. `startTurn` no longer early-returns on a cancelled session: a new turn
  clears the flag, and `cancelSession` advances a per-session `turn` token so a suspended await can
  never stream into a later turn. Covered by `a turn suspended at an await cannot stream into a
  later turn` and `a stopped session runs the next turn instead of dead-ending`.
- Agent mode was single-shot: one model call, then the turn ended without feeding tool results back.
  `runTurn` now loops (bounded by `MAX_STEPS`, per turn) and passes the assistant tool calls plus
  `role: 'tool'` results back to the adapter, which serialises them with their `call_id`s. The
  offline planner narrates a tool result instead of re-issuing the same call, so a turn still
  terminates without a live model. Covered by `agent mode keeps reasoning after a read result`,
  `offline planner narrates a tool result…`, and `openai-compatible adapter sends the tool
  transcript with call ids and a timeout`.
- The per-turn mode never reached the server. `startAgentTurn` sends `mode`, the turn route
  validates it (400) and rejects a concurrent turn (409) instead of dropping the turn into an
  unhandled rejection. Covered in `tests/web/imaan-routes.test.ts` and
  `tests/web/imaan-agent.test.tsx`.
- Tool cards never resolved: `tool_result` appended a second card and left the first spinning. The
  editor store gained `RESOLVE_TOOL_CALL`, and `approval_required` flips the card to
  `awaiting_approval`. Asserted by `resolves the running tool card instead of leaving a spinner
  behind`.
- A pruned session made the client poll a 404 forever. `fetchAgentEvents` throws
  `AgentSessionGoneError`, and the panel stops, informs the user, and starts a fresh session.
- New chat kept the old session and offset. It now aborts the poll and resets `sessionId`/`afterRef`.
- Model requests had no timeout. `AbortSignal.timeout(IMAAN_TIMEOUT_MS ?? 15000)` is passed per
  attempt, so a hung provider cannot pin a session.
- A failed schematic regeneration left the plan mutated. `backupPlan` snapshots the plan before the
  approved edits are applied and restores it when the regeneration throws; ERC failures keep the
  plan (schematic and plan stay consistent) and are reported as an error turn.
- A proposal validated at propose time could drift before approval. `validatePlanEdits` re-checks
  every edit against the current plan at apply time and refuses the write.
- `artifacts/imaan-agent/audit.jsonl` was tracked, so every test run dirtied the tree. It is now
  ignored and untracked; `audit-acceptance.jsonl` stays as evidence.
- Route behaviour had no automated test. `tests/web/imaan-routes.test.ts` exercises the real
  handlers: 400/404/409 paths, offset clamping, and cancel.

Rejected after verification:

- "Proposal ids collide within the same millisecond": `newProposalId()` already appends a random
  suffix, and the single-consumption test shows a replayed approval cannot re-apply the edits.
- "Roll the plan back when ERC reports errors": the plan and the regenerated schematic are a matched
  pair at that point; reverting only the plan would leave the KiCad files ahead of it. The turn ends
  in `error` with the ERC count instead.
- "Conversation history should persist across turns": the session keeps events, not a model
  transcript, and each turn is independent. Carried as a follow-up on SMO-110 rather than widened
  into this change.

## Deferred scope (follow-up issues on SMO-110)

- Comment mode pins a question to a board coordinate in the UI, but the orchestrator still treats it
  as a non-write mode; the anchor is not sent to the model.
- `session.tokens` is initialised and never accumulated — no per-turn cost budget yet.
- `TOOL_SPECS` carries a name, description and write flag; per-tool JSON schemas are enforced in
  `validateToolCall` rather than advertised to the model.
- One live-model provider soak (real key) beyond the offline-planner and mock-adapter suites.

## Evidence index

- `browser-acceptance.md`
- `editor-proposal.png`
- `editor-approved.png`
- `editor-erc-clean.png`
- `audit-acceptance.jsonl`
- `dev-server.log`
- `dev-server.err.log` (empty — no server stderr during acceptance)
- `test-all.log`
- `live-agent.log` (post-review live run)
- `live-job.log` (live run captured during browser acceptance)
- `cargo-workspace-test.log`
- `web-build.log`
- `clippy.log`
- `npm-audit.log`