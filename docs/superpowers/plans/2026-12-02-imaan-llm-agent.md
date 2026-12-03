# Imaan LLM Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the local-only composer/scripted plan with a server-only, approval-gated LLM agent named Imaan, and rename Inky→Imaan across product code/docs.

**Architecture:** Server-only `src/server/agent/` (provider adapter + offline planner, tool allowlist, orchestrator, HMR-safe sessions, audit). New App Router routes; browser polls events and approves proposals. Engine remains deterministic and DRC/ERC-gated.

**Tech Stack:** TypeScript (Node 22+ native strip-types), Next.js App Router (server-only routes), React/Vitest/Testing Library, existing Rust engine via `runEngine`.

**Spec:** `docs/superpowers/specs/2026-12-02-imaan-llm-agent-design.md`

## Global Constraints

- No API keys/model/base-url ever returned to browser; provider config read server-side from env (`IMAAN_PROVIDER`, `IMAAN_API_KEY`, `IMAAN_BASE_URL`, `IMAAN_MODEL`).
- Tools accept only allowlisted, schema-validated args; no paths/commands/destructive ops.
- Write tools require approval; Plan mode always gates writes; `ask` rejects writes; `comment` no engine tools.
- Offline deterministic planner fallback when `IMAAN_PROVIDER=offline` or no key.
- Existing acceptance tests stay green; rename must not change behavior.
- Project IDs allowlisted (`reference`); paths fixed server-side.

---

### Task 1: Rename Inky → Imaan (SMO-170)

**Files:**
- Rename: `apps/web/src/components/editor/inky-panel.tsx` → `imaan-panel.tsx` (export `ImaanPanel`)
- Modify: `apps/web/src/components/editor/editor-shell.tsx`, `editor-provider.tsx`, `top-bar.tsx`, `command-palette.tsx`, `chat-message.tsx`, `tool-call-card.tsx`, `apps/web/src/types/editor.ts`, `apps/web/src/app/globals.css`
- Rename test: `tests/web/inky-panel.test.tsx` → `tests/web/imaan-panel.test.tsx`
- Modify: `README.md`, `apps/web/README.md`, `docs/native-router.md` (product mentions only)

**Interfaces:**
- Produces: `ImaanPanel`, `EditorState.imaanVisible`, action `TOGGLE_IMAAN`, `SET_PANELS { imaanVisible }`, `EditorMessage.role: 'user'|'imaan'|'tool'`, CSS `--imaan`/`--color-imaan`.

- [ ] **Step 1: Update the panel test to expect Imaan (red).** Rename test file; change `Tell Inky`→`Tell Imaan`, `reference-only` assertion→`/imaan/i` agent copy placeholder (keep local-stub assertion for now: `/does not execute|reference-only/i` still matches until Task 4). Run `npx vitest run tests/web/imaan-panel.test.tsx` → FAIL (labels still Inky).
- [ ] **Step 2: Rename component/state/tokens.** `git mv` panel file; rename export/imports; `inkyVisible`→`imaanVisible`, `TOGGLE_INKY`→`TOGGLE_IMAAN`, role `'inky'`→`'imaan'`; CSS `--inky`→`--imaan`, `--color-inky`→`--color-imaan`, all `text-inky`/`bg-inky`→`-imaan`; aria/placeholder/copy Inky→Imaan; `ChatMessage` sender label `Inky`→`Imaan`.
- [ ] **Step 3: Run web tests (green).** `npm run web:test` → all pass.
- [ ] **Step 4: Update product docs.** README/apps README/docs/native-router.md product mentions Inky→Imaan (leave `research/` and historical plan/spec docs).
- [ ] **Step 5: Commit.** `git commit -m "refactor(editor): rename Inky assistant to Imaan"`

---

### Task 2: Provider adapter + offline planner (SMO-171)

**Files:**
- Create: `src/server/agent/provider.ts`
- Test: `tests/agent-provider.test.ts`

**Interfaces:**
- Produces:
  - `interface ToolCallProposal { name: string; args: Record<string, unknown> }`
  - `interface TurnProposal { text: string; toolCalls: ToolCallProposal[] }`
  - `interface AdapterInput { system: string; history: { role: 'user'|'assistant'; text: string }[]; tools: { name: string; description: string; write: boolean }[]; mode: string; effort: string }`
  - `interface ModelAdapter { proposeTurn(input: AdapterInput): Promise<TurnProposal> }`
  - `function createAdapter(env?: NodeJS.ProcessEnv): ModelAdapter`
  - `class OfflinePlanner implements ModelAdapter` (deterministic intent→toolCalls: `set_value`, `add_component`, `rename_net`, `set_board`; else `plan_read`).

- [ ] **Step 1: Write failing tests.** `tests/agent-provider.test.ts`: (a) `createAdapter({})` returns OfflinePlanner (no network); (b) `createAdapter({IMAAN_PROVIDER:'offline'})` offline; (c) OfflinePlanner maps "change R1 to 10k" → `toolCalls[0].name==='plan_propose'` with `edits[0].op==='set_value'`, ref R1, value 10k; (d) OpenAI adapter parses a stubbed fetch response with `choices[0].message.tool_calls` into proposals (stub global fetch); (e) adapter never includes `IMAAN_API_KEY` in returned proposal/text. Run `node --test --experimental-strip-types tests/agent-provider.test.ts` → FAIL (module missing).
- [ ] **Step 2: Implement provider.ts.** OfflinePlanner deterministic regex intents; OpenAiCompatibleAdapter POST `${base}/chat/completions` with Bearer key, `tools` mapped to OpenAI function schema, parse `tool_calls[].function.{name,arguments}` (JSON.parse guarded), retry 429/5xx ≤3 backoff; on missing key/offline return OfflinePlanner. Never echo key.
- [ ] **Step 3: Run tests (green).** Same command → PASS.
- [ ] **Step 4: Commit.** `git commit -m "feat(agent): provider-neutral adapter with offline planner"`

---

### Task 3: Tool allowlist, approval, sessions, limits, audit (SMO-172)

**Files:**
- Create: `src/server/agent/tools.ts`, `sessions.ts`, `orchestrator.ts`, `audit.ts`
- Test: `tests/agent-tools.test.ts`, `tests/agent-orchestrator.test.ts`

**Interfaces:**
- Consumes: Task 2 `ModelAdapter`, `createAdapter`; existing `getEngineStatus/runErc/runDrc/regenerateSchematic/resolveProject` (`src/server/engine.ts`), `startBuildJob` (`src/server/jobs.ts`), `PartsCatalog` (`src/engine/parts.ts`).
- Produces:
  - `tools.ts`: `TOOL_SPECS` (9 tools per spec), `validateToolCall(name,args): {ok:true;args}|{ok:false;error}`, `isWrite(name): boolean`, `executeReadTool(name,args,project)`, `buildPlanProposal(edits,project): {proposalId, edits, summary}` (validates closed PlanEdit union against current plan; no execution).
  - `sessions.ts`: `AgentEvent {seq,type:'message'|'tool_call'|'tool_result'|'proposal'|'approval_required'|'error'|'done', ...}`, `AgentSession`, `createSession(project,mode,effort)`, `getSession(id)`, `appendEvent(session,event)`, `cancelSession(id)`.
  - `orchestrator.ts`: `startTurn(sessionId,text): Promise<void>`, `approveProposal(sessionId,proposalId,approve): Promise<void>`.
  - `audit.ts`: `appendAudit(entry)` → `artifacts/imaan-agent/audit.jsonl`.

- [ ] **Step 1: Write failing allowlist tests.** `tests/agent-tools.test.ts`: unknown tool rejected; `plan_propose` with `path`/`command` arg rejected; `export` format outside allowlist rejected; `parts_search` limit>50 rejected; valid `set_value` edit accepted; `rename_net` to existing net rejected. Run → FAIL.
- [ ] **Step 2: Implement tools.ts + validation.** Closed PlanEdit union; schema checks; read handlers reuse engine fns; `plan_propose` only builds proposal.
- [ ] **Step 3: Run allowlist tests (green).**
- [ ] **Step 4: Write failing orchestrator tests.** `tests/agent-orchestrator.test.ts` with injected offline adapter: write tool emits `proposal`+`approval_required` and does NOT execute until `approveProposal(...,true)`; `approve=false` ends turn with rejected result; `cancelSession` stops loop with `error:cancelled`; `ask` mode write rejected; step cap emits `error:limit`. Run → FAIL.
- [ ] **Step 5: Implement sessions.ts + orchestrator.ts + audit.ts.** HMR-safe global map; turn loop validates calls, read executes immediately, write suspends awaiting approval; cancellation checked between steps; token/step caps; audit append per call/decision.
- [ ] **Step 6: Run orchestrator tests (green).**
- [ ] **Step 7: Commit.** `git commit -m "feat(agent): allowlisted tools, approval gates, sessions, audit"`

---

### Task 4: Agent API routes + streamed Imaan editor (SMO-173)

**Files:**
- Create: `apps/web/src/app/api/agent/session/route.ts`, `turn/route.ts`, `events/route.ts`, `approve/route.ts`, `cancel/route.ts`; `apps/web/src/lib/agent-client.ts`; `apps/web/src/components/editor/imaan-proposal-card.tsx`
- Modify: `imaan-panel.tsx`, `editor-provider.tsx`, `types/editor.ts`, `tool-call-card.tsx`
- Test: `tests/web/imaan-agent.test.tsx`

**Interfaces:**
- Consumes: Task 3 orchestrator/sessions.
- Produces: routes returning JSON only (no secrets); `agent-client.ts` `createAgentSession(project)`, `startAgentTurn(sessionId,text,mode,effort)`, `fetchAgentEvents(sessionId,after)`, `approveAgentProposal(sessionId,proposalId,approve)`, `cancelAgentTurn(sessionId)`; editor actions `AGENT_EVENT`, `AGENT_PROPOSAL`, `AGENT_STATUS`; `ToolCallCard` status extended `'error'|'awaiting_approval'`.

- [ ] **Step 1: Write failing web test.** `tests/web/imaan-agent.test.tsx`: stub fetch for agent routes; typing + send streams an assistant message and a tool_call card; a `proposal` event renders Approve/Reject; clicking Approve POSTs `/api/agent/approve` with approve:true; error event renders error text. Run `npx vitest run tests/web/imaan-agent.test.tsx` → FAIL.
- [ ] **Step 2: Implement routes + agent-client.** Server-only; validate project/session ids; events poll returns `{events, nextAfter, status}`; approve/cancel delegate to orchestrator.
- [ ] **Step 3: Wire ImaanPanel + provider.** `send()` creates session (once), startTurn, polls events into messages; proposal card with Approve/Reject; cancel button while running; remove local-only stub copy.
- [ ] **Step 4: Run web tests (green)** incl. renamed Task 1 test updated to real agent copy.
- [ ] **Step 5: Commit.** `git commit -m "feat(agent): server-only agent routes and streamed Imaan editor"`

---

### Task 5: Verification + release evidence (SMO-174)

**Files:**
- Create: `artifacts/imaan-agent/` evidence; `tests/agent-live.test.ts` (opt-in `IMAAN_RUN_LIVE=1`)
- Modify: `README.md`, `apps/web/README.md`, `docs/native-router.md` status/links

- [ ] **Step 1: Opt-in live test.** `tests/agent-live.test.ts` skipped unless `IMAAN_RUN_LIVE=1`; when set, runs one offline-or-live approved plan→schematic turn against real server fns.
- [ ] **Step 2: Full gate.** `npm run test:all`, `cargo test --workspace`, `npm run web:build`, `cargo clippy --workspace --all-targets -- -D warnings`, `npm audit --omit=dev`; log to `artifacts/imaan-agent/`.
- [ ] **Step 3: Browser acceptance.** Authenticated Edge `/editor/reference`: send "change R1 to 10k", observe streamed tool calls, approve proposal, regenerated schematic + ERC; capture screenshots + events JSON + audit log; assert no API key in any browser response.
- [ ] **Step 4: Independent review** (requesting-code-review), fix Critical/Important.
- [ ] **Step 5: Commit, push, PR, merge, Linear Done** for SMO-170…174 and SMO-110.

---

## Self-Review

- Spec coverage: adapter (T2), allowlist/approval/sessions/limits/audit (T3), routes/UI/streaming (T4), rename (T1), verification/evidence (T5). All spec sections mapped.
- No placeholders: each step names files, commands, and expected red/green.
- Type consistency: `ToolCallProposal`, `TurnProposal`, `AgentEvent`, `AgentSession`, `validateToolCall`, `startTurn`, `approveProposal` used consistently across T2→T4.