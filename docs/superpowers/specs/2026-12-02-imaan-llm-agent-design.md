# Imaan LLM Agent — Design Spec

**Goal:** Replace the local-only composer and the scripted reference plan with a real, server-only LLM agent named **Imaan** that proposes and executes plan edits and engine operations behind explicit approval gates, and rename the assistant from Inky to Imaan across product code and docs.

**Linear:** SMO-110 (epic), sub-tickets SMO-170…SMO-174.

## Global constraints

- No model names, API keys, base URLs, or provider credentials are ever sent to the browser. All provider config is read server-side from env.
- Agent tools accept only allowlisted, schema-validated arguments. No arbitrary filesystem paths, shell commands, or destructive operations.
- Write tools (plan edits, regeneration, build/route, exports) require explicit user approval before execution; Plan mode always gates writes.
- The deterministic engine and its acceptance bar (0 DRC errors, 0 unconnected) remain the source of truth; the agent never bypasses DRC/ERC gating.
- Existing acceptance tests stay green. Rename must not change behavior.
- Offline deterministic planner fallback must let tests and the browser flow run with no API key.

## Architecture

New server-only module `src/server/agent/`:

- `provider.ts` — provider-neutral `ModelAdapter` interface: `proposeTurn(context, tools) -> { messages, toolCalls }`. Two implementations:
  - `OpenAiCompatibleAdapter`: POSTs `${IMAAN_BASE_URL}/chat/completions` with `Authorization: Bearer ${IMAAN_API_KEY}`, model `${IMAAN_MODEL}`. Parses OpenAI tool-call wire format into structured proposals. Retries with backoff on 429/5xx; enforces token/cost caps.
  - `OfflinePlanner`: deterministic intent→plan-edit mapper (add/remove component, change value, rename net, resize board). Used when `IMAAN_PROVIDER=offline` or no key is configured. Never calls the network.
- `tools.ts` — tool registry/allowlist. Each tool has a name, JSON-schema args, a `write: boolean` flag, and a server handler that reuses existing engine/server functions. Unknown names or schema-invalid args are rejected before any handler runs.
- `orchestrator.ts` — per-session turn loop: builds context (project, plan summary, mode, effort), calls adapter, validates tool calls, emits events, pauses on write proposals awaiting approval, resumes on approve, honors cancellation, records audit entries.
- `sessions.ts` — HMR-safe in-process session store (mirrors `src/server/jobs.ts`), holding turn state, pending proposal, event log, cancellation flag, and token/cost counters.
- `audit.ts` — append-only server-side JSONL audit log under `artifacts/imaan-agent/audit.jsonl` (tool name, args digest, approval decision, result status, timestamps). No secrets.

New App Router routes (server-only, `runtime = 'nodejs'`):

- `POST /api/agent/session` — create session for an allowlisted project.
- `POST /api/agent/turn` — start a turn with `{ sessionId, text, mode, effort }`.
- `GET /api/agent/events?sessionId&after` — poll streamed events (message, tool_call, tool_result, proposal, approval_required, error, done).
- `POST /api/agent/approve` — `{ sessionId, proposalId, approve: boolean }`.
- `POST /api/agent/cancel` — `{ sessionId }`.

Browser talks only to these routes. Project IDs remain allowlisted (`reference`); all paths fixed server-side.

## Tool allowlist

| Tool | Write | Args (validated) | Handler |
| --- | --- | --- | --- |
| `engine_status` | no | `{}` | `getEngineStatus` |
| `parts_search` | no | `{ query, limit<=50 }` | parts catalog search |
| `plan_read` | no | `{}` | read fixed reference plan |
| `plan_propose` | yes | `{ edits: PlanEdit[] }` | validate edits, stage proposal, await approval |
| `schematic_regenerate` | yes | `{}` | `regenerateSchematic` (after approved plan write) |
| `run_erc` | no | `{}` | `runErc` |
| `run_drc` | no | `{}` | `runDrc` |
| `build_route` | yes | `{}` | `startBuildJob` |
| `export` | yes | `{ format in allowlist }` | existing export route logic |

`PlanEdit` is a closed union: `add_component`, `remove_component`, `set_value`, `set_position`, `add_net`, `rename_net`, `set_board`. Each is schema-validated against the plan model; refs/nets must exist or be newly introduced consistently. No free-form JSON patch, no path fields.

## Modes and effort

- `agent`: may call read tools freely; write tools still produce a proposal and require approval (UI shows "Approve & run").
- `plan`: read tools + `plan_propose`; always pauses for approval before any write executes.
- `ask`: read-only tools; write tools rejected with a streamed explanation.
- `comment`: no engine tools; produces a pinned comment message only.
- Effort `Low|High` maps to adapter max_tokens/temperature and orchestrator max tool-steps; `Max|Ultra` remain disabled in UI this milestone.

## Approval, cancellation, limits, audit

- A write tool call creates a `proposal` event and sets session state `awaiting_approval`; the turn loop suspends. `approve=true` resumes and executes; `approve=false` emits a rejected result and ends the turn.
- Cancellation sets a session flag checked between tool steps and before/after adapter calls; a cancelled turn emits `error: cancelled` and stops.
- Retries: adapter retries 429/5xx up to 3 times with exponential backoff; orchestrator does not retry write tools.
- Limits: per-session token cap and tool-step cap from env defaults; exceeding emits `error: limit` and ends the turn.
- Audit: every tool call, approval decision, and terminal status appended server-side; never returned to browser verbatim with secrets.

## Editor integration and rename

- `EditorMessage.role`: `'inky'` → `'imaan'`; add optional `proposalId`, and tool `status` extended to `'running'|'done'|'error'|'awaiting_approval'`.
- `InkyPanel` → `ImaanPanel` (`inky-panel.tsx` → `imaan-panel.tsx`); composer `send()` calls the agent API and renders streamed events instead of the local-only stub. Empty-state and placeholder copy reference Imaan and real agent behavior.
- Approval UI: when a `proposal`/`approval_required` event arrives, render an inline card with Approve / Reject buttons wired to `/api/agent/approve`.
- `EditorState.inkyVisible` → `imaanVisible`; CSS `--inky`/`--color-inky` → `--imaan`/`--color-imaan`; all `text-inky`/`bg-inky` usages updated.
- Rename touches product code, tests, README, apps/web/README, docs/. Historical `research/` and old Linear titles are left unchanged.

## Error handling

- Adapter/network failures → streamed `error` event with a safe message; session ends; UI shows retry affordance.
- Schema-invalid or unknown tool calls → rejected before handler; streamed `tool_result status=error`; turn continues or ends per policy.
- Write without approval → never executes; streamed explanation.
- Engine failures (DRC/ERC/build) surface as tool results with the engine's bounded error message; no partial publication (existing job guarantees).

## Testing

- Unit (Node): adapter wire parsing + offline fallback selection + secret non-exposure; tool allowlist rejection (unknown name, bad args, path injection); approval gate (write blocked until approve, reject ends turn); cancellation; token/step limits; audit append.
- Web (Vitest): rename renders Imaan labels; composer send streams messages; proposal approval flow; error and cancel states; existing editor tests updated for rename and stay green.
- Opt-in live-LLM test (`IMAAN_RUN_LIVE=1`) against a configured provider; skipped by default.
- Browser acceptance: authenticated session completes one approved plan-to-schematic change (e.g. change a resistor value), observes streamed tool calls, approval card, regenerated schematic, and ERC result; evidence under `artifacts/imaan-agent/`.

## Acceptance criteria

- No keys/model config reach the browser (assert via network/response inspection in tests).
- Unknown/destructive/path-bearing tool args rejected.
- Plan mode write requires approval; approved plan edit regenerates schematic and passes ERC.
- Cancellation and streamed errors covered by tests.
- Full automated gate green; rename leaves behavior unchanged.
- One live approved plan-to-schematic change captured as browser evidence.

## Out of scope

- Multiplayer/presence, order/checkout, Make-parts library, Canvas/free-checker/Wear surfaces.
- Real placement/routing optimization by the LLM (engine remains deterministic).
- `Max`/`Ultra` effort tiers, voice, and file-upload ingestion beyond naming an attachment.