# SMO-177 — token and wall-clock budgets with budget-specific turn stops

Branch `feat/imaan-token-budgets` against `main` (base `be1ef1c`, the SMO-176 merge).

## What shipped

* `src/server/agent/budgets.ts` — `TurnBudgets`, `DEFAULT_BUDGETS` (40,000 turn tokens / 200,000 session
  tokens / 300,000 ms), `readBudgets(env)` for `IMAAN_MAX_TURN_TOKENS`, `IMAAN_MAX_SESSION_TOKENS` and
  `IMAAN_MAX_TURN_MS`, `wholeSpend(value)` as the single test a number must pass to count as spend, and
  `overBudget(spend, budgets)` returning which of the three limits was hit.
* `provider.ts` — `TurnProposal.tokens` and `chargedTokens(usage)`. Until this change the adapter parsed
  `choices[0].message` and threw the whole `usage` block away, so `session.tokens` (created in SMO-172)
  had no writer and a session could spend without limit.
* `orchestrator.ts` — each step accumulates the call's tokens on both the turn and the session, records what
  the model said, then checks the budgets before its tools run and stops with a message naming the budget and
  its owner. `startTurn` refuses to ask the model when the session is already over its token budget. The step
  cap stays and its message now says *steps*.

## Why the checks sit between steps

An HTTP request to the model cannot be recalled after it is sent, so a budget cannot preempt a call in
flight; it can only refuse to buy the next one. That is also why the stop happens before the proposed
tools run: the spend is already gone and executing the calls would only queue another model round trip.

A stop still keeps everything the model already paid for. The answer and the tool calls of the stopped step
go into the transcript before the budget is consulted, and a turn the model *finished* — no calls left — ends
`done` rather than `error` even when it crossed a budget. That leaves one assistant entry whose calls were
never answered, which is exactly the case SMO-176's `answeredTranscript()` heals when the next turn is seeded,
so the history a real provider is shown stays pairable. `a budget stop seeds the next turn with a history a
provider can accept` asserts the healed seed, not the raw transcript, because the raw transcript is allowed to
carry the dangling call.

## Budget is in tokens, not currency

Per-model pricing is provider-specific and unverified here, and `IMAAN_BASE_URL` points at whatever the
operator runs. No dollar figure is computed, stored or streamed anywhere in this change.

## RED evidence (written first, observed failing before any production line changed)

| Test | Observed failure |
| --- | --- |
| `tests/agent-budgets.test.ts` (whole file) | `ERR_MODULE_NOT_FOUND … src/server/agent/budgets.ts` |
| `openai-compatible adapter reports the token usage the provider charged for the call` | `actual: undefined, expected: 150` |
| `openai-compatible adapter adds prompt and completion when the provider omits a total` | `actual: undefined, expected: 150` |
| `a usage block the provider cannot vouch for reports no spend` | `actual: undefined, expected: 0` |
| `a token budget stops the turn before the step cap and names tokens` | `tokens must bind before the step cap (used 8 calls)` |
| `a wall-clock budget stops the turn after the call in flight and names time` | `time must bind before the step cap (used 8 calls)` |
| `a session that spent its token budget ends the next turn without asking the model` | `the first turn is what exhausted the session` (`session.tokens` stayed 0) |
| `a stop that runs out of model calls names steps as its budget` | input was `turn limit reached after 8 turns; start a new chat` |

`a token budget stops the turn before the step cap and names tokens` is the first-round name for what the
review round split into two cases, one that must blame the turn and one that must blame the session.

`web:build` caught one more on the first green run: `provider.ts(193,115): error TS2345` — `data.usage`
is `UsageBlock | null | undefined`, so `chargedTokens` had to accept `null` rather than only `undefined`.

## Review round (external report on PR #27)

Six of the reported defects reproduced here and were fixed test-first; three sub-claims were not accepted.

| Claim | Reproduced as | Fix |
| --- | --- | --- |
| A stop threw away an answer the model had already finished | `actual: 'error', expected: 'done'` | the `calls.length === 0` branch now runs before the budget check, so a finished turn ends `done` |
| The stop message blamed the turn when the session ran out | `token limit reached: this turn used 1500 of its 1000000-token budget (session 1500 of 1200)` | `BudgetCause` splits `turn-tokens` from `session-tokens` and `stopReason` names the owner and its own numbers |
| A fractional environment override switched the agent off | `actual: { turnTokens: 0, sessionTokens: 0, turnMs: 0 }` | `positiveInt` floors before it compares, so `0.5` is unusable and falls back to the default |
| A superseded turn still ate the live turn's steps | `actual: 2, expected: 1` | spend is accumulated before the `stale()` guard, `session.steps++` after it |
| Provider spend reached the running total unsanitised | `NaN in the running total makes every later comparison false forever` | `wholeSpend` is the single gate, used by the adapter and the accumulator |
| `approveProposal` accepted `adapter`/`budgets` it never reads | type-level, so the `tsc` inside `web:build` is the proof | `ApproveDeps = Pick<TurnDeps, 'regenerateSchematic'>` |

Not accepted:

* *"The budget check should run before the assistant entry is recorded."* The entry is what the user was
  charged for; dropping it makes the streamed answer disagree with the transcript the next turn reads.
* *"A session over budget must not run an already-approved write."* Approval is the user's explicit decision
  about the plan, not a model spend, and revoking it after the fact is the worse surprise. Documented in
  `apps/web/README.md` instead.
* *"Budgets are read per request."* They are read once per turn in `startTurn` and threaded through, so an
  environment change lands on the next turn; the wording in this file already said that and stands.

## Guard proof

Each guard was reverted on its own, the tests re-run, then restored from a backup kept outside the repository.
Restored files were verified byte-identical by checksum. The first round ran the file each mutation lives in;
the review round ran all three agent files together, so a guard in `budgets.ts` that a loop test also covers is
proven twice over.

| Mutation | Caught by |
| --- | --- |
| M1 adapter stops reporting usage | the three provider usage tests |
| M2 orchestrator stops accumulating on the session | session refusal + token budget |
| M3 orchestrator stops counting the turn | token budget |
| M4 clock check removed from `overBudget` | `overBudget names time when only the clock is spent` + the wall-clock loop test |
| M5 session refusal disabled | session refusal |
| M6 steps stop stops naming steps | the steps-wording test |
| M7 `readBudgets` accepts unusable numbers | the unusable-override test |
| M8 usage fields trusted verbatim | the untrusted-usage test (a negative or non-numeric block would otherwise poison the running total) |
| M9 token budget no longer outranks time | the priority test |
| M10 attribution lost (`perTurn` forced true) | session-wording test + session-refusal test |
| M11 limit floored after the check instead of before | both `readBudgets` override tests |
| M12 the finished-answer branch removed, so every step hits the budget | finished-answer test, superseded-spend test, and three pre-existing loop tests |
| M13 `session.steps++` moved ahead of the `stale()` guard | superseded-turn test |
| M14 accumulation uses `proposal.tokens` instead of `wholeSpend` | unusable-token-count test |
| M15 `session.tokens += spent` dropped | session-refusal, session-wording, turn-token and superseded-spend tests |
| M16 the session cause deleted from `overBudget` | session-wording test + `overBudget tells the turn budget and the session budget apart` |
| M17 `usage.total_tokens` trusted verbatim | untrusted-usage, no-usage-block and prompt+completion tests |
| M18 the parts ignored when a provider omits the total | prompt+completion summation test |
| M19 an approval handed a `budgets` object | `web:build` typecheck, not a runtime test |

M4 initially looked uncaught because the first mutation script only ran the budgets file against it, and
that file had no `time` assertion. The unit test was added and M4 re-run: it now fails both there and in
the loop. M6 leaves the pre-existing step-cap assertion on `/limit/i` green — the message keeps "limit" and
gains "steps", so the older test is untouched.

`ApproveDeps` is a type-level guard, so no test can see it. It was proven with a throwaway file inside
`apps/web` calling `approveProposal(id, id, true, { budgets: … })`: `npm run web:build` exited 1 with
`error TS2353: Object literal may only specify known properties, and 'budgets' does not exist in type
'ApproveDeps'`. The probe was deleted and the build re-run clean.

## Gates on the review-round tree

Exit codes measured on the command itself (no pipe), full output in the linked logs.

| Command | Result | Log |
| --- | --- | --- |
| `npm run test:all` | exit 0 — 120 Node tests (118 passed, 2 opt-in skipped, 0 failed), 35 web tests across 13 files | `budget-test-all.log` |
| `cargo test --workspace` | exit 0 — 198 passed, 0 failed | `budget-cargo-workspace.log` |
| `cargo clippy --workspace --all-targets -- -D warnings` | exit 0 | `budget-clippy.log` |
| `npm run web:build` | exit 0 — Next 16.4.6 compiled, TypeScript clean, 14 static pages | `budget-web-build.log` |
| `npm audit --omit=dev` | exit 0 — 0 vulnerabilities | `budget-npm-audit.log` |

`fixtures/` was unchanged after every run (`git status --porcelain fixtures/` empty). This round touched no
`.rs` file and no `Cargo.toml`, so the two Rust gates re-confirm the SMO-176 baseline rather than test new
code; they were still run and their exit codes recorded.

## Browser re-check on the review-round tree

The turn loop changed, so the live flow was run again against the production build (`next start`, Next 16.4.6,
no provider key, so the offline planner):

1. `/editor/reference` → composer → "change R1 to 10k" → streamed `Proposing a value change for R1.` and the
   `plan_propose: awaiting approval` card with `R1 value → 10k`.
2. Approve → the card resolved to `Plan applied: R1 value → 10k {"components":19,"nets":17,"erc":{"errors":0,…}}`.
3. A second turn, "what did the last change do?", answered from the carried transcript rather than starting
   over, which is the SMO-176 continuation running through the SMO-177 loop.
4. Console: 0 errors and 0 warnings for the whole session.
5. `artifacts/imaan-agent/audit.jsonl` recorded the validated proposal, the approval and the later read under
   one session id.

The applied edit and the regenerated preview were then reverted (`git checkout --` on the plan, the schematic
SVG and `design.kicad_sch`) so the committed reference design stays at its verified `R1 = 5.1k`.

No budget stop was exercised in the browser: the offline planner reports no spend, so the token paths cannot be
tripped without a real provider. That is the SMO-175 live soak, not this ticket.

## Known limits

* A turn can overshoot a token limit by the whole of one model call: the call in flight when the budget is
  next consulted is already billed and cannot be recalled. The budget bounds the decision to keep spending,
  not the price of the request already made, so a limit is a ceiling plus one call rather than a hard ceiling.
* Adapters that return no `usage` block report 0 tokens, so a provider that omits usage is unbudgeted on
  tokens and is bounded only by the step cap and the wall clock. The wall-clock budget exists for that
  case, and the live soak on SMO-175 should confirm which providers actually fill `usage`.
* The offline planner reports no spend at all, so an unbudgeted-key deployment is bounded by steps and time
  only. That is the honest reading of a planner with no model behind it, not a leak.
* Default budgets are operational numbers, not measured ones: 40k/200k/300s are roomy enough that a
  normal 8-step plan turn cannot trip them, and the ticket's caps are for runaway loops. The live soak
  should retune them against a real model.
* Budgets are snapshotted once per turn in `startTurn` and passed down, so changing the environment affects
  the next turn, not one in flight.
* Approving a proposal is not model spend: it runs a tool and the deterministic schematic regeneration. A
  write the user approved while the session was under budget still runs if the budget is crossed while it
  waits, because revoking a decision the user already made would be the worse surprise.
