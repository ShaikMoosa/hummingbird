# SMO-177 — token and wall-clock budgets with budget-specific turn stops

Branch `feat/imaan-token-budgets` against `main` (base `be1ef1c`, the SMO-176 merge).

## What shipped

* `src/server/agent/budgets.ts` — `TurnBudgets`, `DEFAULT_BUDGETS` (40,000 turn tokens / 200,000 session
  tokens / 300,000 ms), `readBudgets(env)` for `IMAAN_MAX_TURN_TOKENS`, `IMAAN_MAX_SESSION_TOKENS` and
  `IMAAN_MAX_TURN_MS`, and `overBudget(spend, budgets)` which returns the cause of a stop.
* `provider.ts` — `TurnProposal.tokens` and `chargedTokens(usage)`. Until this change the adapter parsed
  `choices[0].message` and threw the whole `usage` block away, so `session.tokens` (created in SMO-172)
  had no writer and a session could spend without limit.
* `orchestrator.ts` — each step accumulates the call's tokens on both the turn and the session, checks the
  budgets between steps, and stops with a message naming the budget. `startTurn` refuses to ask the model
  when the session is already over its token budget. The step cap stays and its message now says *steps*.

## Why the checks sit between steps

An HTTP request to the model cannot be recalled after it is sent, so a budget cannot preempt a call in
flight; it can only refuse to buy the next one. That is also why the stop happens before the proposed
tools run: the spend is already gone and executing the calls would only queue another model round trip.
The transcript stays valid because the assistant entry of a stopped step is never appended, so no
unanswered call is left for the next turn to heal.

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

`web:build` caught one more on the first green run: `provider.ts(193,115): error TS2345` — `data.usage`
is `UsageBlock | null | undefined`, so `chargedTokens` had to accept `null` rather than only `undefined`.

## Guard proof

Each guard was reverted on its own, the relevant file re-run, then restored from a backup kept outside the
repository. Restored files were verified byte-identical by checksum.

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

M4 initially looked uncaught because the first mutation script only ran the budgets file against it, and
that file had no `time` assertion. The unit test was added and M4 re-run: it now fails both there and in
the loop. M6 leaves the pre-existing step-cap assertion on `/limit/i` green — the message keeps "limit" and
gains "steps", so the older test is untouched.

## Gates on the committed tree

Exit codes measured on the command itself (no pipe), full output in the linked logs.

| Command | Result | Log |
| --- | --- | --- |
| `npm run test:all` | exit 0 — 112 Node tests (110 passed, 2 opt-in skipped, 0 failed), 35 web tests across 13 files | `budget-test-all.log` |
| `cargo test --workspace` | exit 0 — 198 passed, 0 failed | `budget-cargo-workspace.log` |
| `cargo clippy --workspace --all-targets -- -D warnings` | exit 0 | `budget-clippy.log` |
| `npm run web:build` | exit 0 — Next compiled successfully, TypeScript clean | `budget-web-build.log` |
| `npm audit --omit=dev` | exit 0 — 0 vulnerabilities | `budget-npm-audit.log` |

`fixtures/` was unchanged after every run (`git status --porcelain fixtures/` empty).

## Known limits

* An in-flight model call cannot be cancelled, so a turn can overshoot a token budget by one call. The
  budget bounds the *decision to keep spending*, not the cost of the call already made.
* Adapters that return no `usage` block report 0 tokens, so a provider that omits usage is unbudgeted on
  tokens and is bounded only by the step cap and the wall clock. The wall-clock budget exists for that
  case, and the live soak on SMO-175 should confirm which providers actually fill `usage`.
* Default budgets are operational numbers, not measured ones: 40k/200k/300s are roomy enough that a
  normal 8-step plan turn cannot trip them, and the ticket's caps are for runaway loops. The live soak
  should retune them against a real model.
* Budgets are read per turn, so changing the environment affects the next turn, not one in flight.
* No approval-path spend: approving a proposal runs a tool and the deterministic schematic regeneration,
  not the model, so it adds no tokens.
