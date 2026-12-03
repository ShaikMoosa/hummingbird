# SMO-176 Per-session model transcript — evidence

Date: 2026-12-03
Branch: `feat/imaan-session-transcript`
Linear: SMO-176 (parent SMO-175, epic SMO-110)

## What shipped

A session now carries a bounded, server-only model transcript, so turn N can reference turn N-1's
answer or tool result instead of starting from the latest user text alone.

| File | Change |
| --- | --- |
| `src/server/agent/sessions.ts` | `AgentSession.transcript: HistoryEntry[]`, `MAX_TRANSCRIPT_ENTRIES` (24), `MAX_TRANSCRIPT_CHARS` (8,000), `boundTranscript()`, `PendingProposal.callId`. |
| `src/server/agent/orchestrator.ts` | `runTurn` seeds from the transcript and commits it under the turn token; per-entry text clipped to 1,200 chars; abandoned proposals are demoted to prose; approval outcomes are written back as the tool answer. |
| `src/server/agent/provider.ts` | The adapter keeps the provider's `tool_calls[].id` as `callId` so the follow-up tool message matches the call. |
| `apps/web/README.md` | Transcript bounds and the server-only guarantee documented next to the session limits. |

Design decisions:

- The transcript is committed in a `finally` guarded by the per-session `turn` token, so a turn that was
  cancelled or replaced cannot write into the transcript its successor is reading.
- Committing keeps the assistant entry **with** its tool calls when a write suspends; the approval path
  then answers that call (`approved`, `rejected`, drifted, or failed) so the model is told what happened.
- A turn that ends with an unanswered call (the user pressed Stop instead of approving) has the call
  stripped when the next turn is seeded — OpenAI-compatible providers reject an assistant message whose
  `tool_calls` were never answered, and a `tool` message whose call was pruned, so `boundTranscript`
  never leaves an orphaned tool result at the head of the window.
- Budget is in characters and entries, not tokens; the token budget is SMO-177.

## Automated gates

Exit codes below were measured on the command itself (no pipe to `tail`), and each log is the full output.

| Command | Result | Log |
| --- | --- | --- |
| `npm run test:all` | exit 0 — 88 Node tests (86 passed, 2 opt-in skipped, 0 failed), 35 web tests across 13 files | `transcript-test-all.log` |
| `cargo test --workspace` | exit 0 — 198 Rust tests passed, 0 failed | `transcript-cargo-workspace.log` |
| `cargo clippy --workspace --all-targets -- -D warnings` | exit 0 | `transcript-clippy.log` |
| `npm run web:build` | exit 0 — Next 16.4.6, TypeScript clean | `transcript-web-build.log` |
| `npm audit --omit=dev` | exit 0 — 0 vulnerabilities | `transcript-npm-audit.log` |

The first build attempt failed type checking (`TS2677` on the `callId` type predicate in
`provider.ts`) and was fixed before the green run recorded above.

## New tests

`tests/agent-orchestrator.test.ts`:

- `a second turn in the same session sees the previous turn` — the earlier question, tool result, and
  answer are in the history the model is shown, with the new question last.
- `an approval suspension keeps the proposal in the transcript` — the remembered tail is the assistant
  message that asked for the write.
- `an approved write answers the suspended call in the transcript` / `a rejected write answers the
  suspended call in the transcript` / `the approval answer is tagged with the model call it answers`.
- `an abandoned approval is not remembered as an unanswered call`.
- `boundTranscript never leaves a tool result without its call`.
- `the transcript stays bounded as the chat grows` — 40 turns stay inside both caps and keep the newest turn.
- `an oversized turn cannot outgrow the session store` — a 20,000-character exchange is clipped in
  history while the streamed event stays complete.
- `a cancelled turn contributes nothing to the transcript`.

`tests/agent-provider.test.ts`: `the adapter keeps the provider tool call id so the transcript can answer it`.

`tests/web/imaan-routes.test.ts`: `keeps the model transcript server-side` — the events payload contains
only `events`, `nextAfter`, `status`, and never the internal transcript text.

## Guard proof (mutation runs)

Each production guard was removed on its own and the suite re-run; every one was caught by exactly one test.

| Mutation | Failing test |
| --- | --- |
| history not seeded from `session.transcript` | a second turn in the same session sees the previous turn |
| transcript committed without the turn-token check | a cancelled turn contributes nothing to the transcript |
| text not clipped | an oversized turn cannot outgrow the session store |
| approval outcome not remembered | an approved write answers the suspended call in the transcript |
| rejection outcome not remembered | a rejected write answers the suspended call in the transcript |
| abandoned call not stripped at seed | an abandoned approval is not remembered as an unanswered call |
| orphan-tool skip removed from `boundTranscript` | boundTranscript never leaves a tool result without its call |
| `callId` dropped from the pending proposal | the approval answer is tagged with the model call it answers |
| provider response `id` not captured | the adapter keeps the provider tool call id |

The `callId` row needed a new test: the first mutation run surfaced only an unrelated failure
(`plan edits reject extra path or command fields`) that could not be reproduced — 12 targeted parallel
runs of the two files and a 30,299-read concurrent-write probe of `fixtures/reference-plan.json` showed
no torn reads, and the unmutated suite passed 4 consecutive runs. Rather than leave the guard untested,
`the approval answer is tagged with the model call it answers` was added and re-mutated: the mutation now
fails that test alone (27 pass / 1 fail), and the restored tree is 27 / 0.

## Known limits carried forward

- Live-provider multi-turn validation is still the SMO-175 soak; no `IMAAN_API_KEY` was configured in
  this environment, so acceptance here is the offline planner plus mocked adapters.
- No token or wall-clock budget yet: `session.tokens` is still never accumulated (SMO-177).
- Per-session `events` grow with the conversation; the store is bounded by `MAX_SESSIONS` (200) and the
  30-minute idle prune, not by an event cap.

## Independent review outcome (PR #26)

A reviewer worked from `git diff 728035b a672949` and reported 3 Critical, 3 Important, 2 Minor. Each claim
was reproduced against the committed tree before anything was changed. The reproduction harness lived in
`%TEMP%\imaan-verify` (outside the repo); all five defect claims reproduced, so all five were fixed
test-first rather than argued about.

Accepted and fixed:

- An abandoned suspension that followed a read left the write call unanswered in the next turn's history.
  `answeredTranscript` only demoted a trailing assistant entry, so `[plan_read, plan_propose]` → read
  answered → Stop → seed carried `call-write` with no answer. It now heals the whole window: an assistant
  entry keeps only the calls that were answered, and a tool answer whose call is gone is dropped. Proven
  first by `an abandoned suspension after a read leaves no call unanswered` (RED showed
  `dangling: ["call-write"]`).
- A late approval failure wrote into the transcript its replacement had already committed. The `catch` in
  `approveProposal` rolled the plan back and then called `rememberOutcome` without checking the turn token,
  so the live transcript gained a `tool` answer for a call that no longer existed. The plan is still
  restored (the file was mutated before the failure) and the turn token is now re-checked before any write.
  Reproduced as `5 entries` where `4` was committed; covered by
  `a late approval failure does not touch the replacement transcript`.
- Call ids were guessed twice, differently. The adapter synthesized `${name}-${index}` on the assistant
  side and `toolName` on the answer side, so a provider that omits ids produced `plan_read-0` answered by
  `plan_read` — and that mismatch was persisted into the transcript. The transcript now carries a
  `TranscriptCall` whose `callId` is required, `runTurn` assigns an id when the provider did not, and
  `HistoryEntry` is a discriminated union, so an adapter cannot build an unpairable message. Covered by
  `a call without a provider id is given one the transcript can answer` and
  `the committed transcript pairs on the wire for a real provider` (the transcript is serialized through
  `OpenAiCompatibleAdapter` and every `tool_call_id` must name a carried call).
- `boundTranscript` measured `entry.text` only, so a tool-call payload the model returned survived the
  budget: 6 entries with large `args` serialized to 360,595 characters while the text total was 41. The
  budget now counts the replayed payload (`entrySize`). Reachable in production: `parts_search.query` is
  validated as a string without a length cap, so a bloated argument would have been replayed every turn.
- The pruning loops were capped at `start < last`, which let `boundTranscript` return a lone orphaned tool
  answer — invalid for a provider and over the cap at the same time. Both loops can now empty the window.
- `boundTranscript` and the transcript limits were re-exported through the orchestrator; tests now import
  them from `sessions.ts`, which owns them.

Rejected after verification:

- "The success path should still remember an applied write when the turn was superseded." That is the
  contract the issue and README state: a cancelled or replaced turn commits nothing, and the next turn sees
  the real plan through `plan_read` rather than through a stale transcript entry.
- "Transcript validity is only asserted against mocked adapters." Partly true before this pass; the wire
  pairing now goes through the real adapter. Whether a live endpoint accepts the transcript is the SMO-175
  soak, still open.

### Gates after the review fixes

Exit codes measured on the command itself, logs are the full output. The first gate run was interrupted by
a session restart and left `fixtures/reference-plan.json` holding a test's `R1 → 10k` edit; the fixture was
restored from `HEAD` and every gate below was re-run on the clean tree.

| Command | Result | Log |
| --- | --- | --- |
| `npm run test:all` | exit 0 — 94 Node tests (92 passed, 2 opt-in skipped, 0 failed), 35 web tests across 13 files | `review-test-all.log` |
| `cargo test --workspace` | exit 0 — 198 passed, 0 failed across 34 targets | `review-cargo-workspace.log` |
| `cargo clippy --workspace --all-targets -- -D warnings` | exit 0 | `review-clippy.log` |
| `npm run web:build` | exit 0 — TypeScript clean, static generation finished | `review-web-build.log` |
| `npm audit --omit=dev` | exit 0 — 0 vulnerabilities | `review-npm-audit.log` |
| `node --test tests/*.test.ts` on the restored tree | exit 0 — 94 / 92 pass / 0 fail / 2 skipped | `review-node-final.log` |
| `npm run web:test` on the restored tree | exit 0 — 13 files passed | `review-web-final.log` |

### Guard proof for the review fixes

Each fix was reverted on its own and the suite re-run:

| Mutation | Failing test |
| --- | --- |
| seed history taken from `session.transcript` without healing | an abandoned approval is not remembered as an unanswered call, an abandoned suspension after a read leaves no call unanswered |
| `if (stale()) return;` removed from the approval `catch` | a late approval failure does not touch the replacement transcript |
| `callId: call.callId ?? synthesized` replaced by a cast | a call without a provider id is given one the transcript can answer |
| `entrySize` returning text length only | boundTranscript counts the tool arguments it replays |
| head-skip capped at `entries.length - 1` | boundTranscript drops an oversized orphan instead of keeping it |

The last row needed a second attempt: the first orphan test passed under the mutation because the character
loop emptied the window before the head-skip ran. The case was reshaped (7,900-character call plus a
600-character orphan, total just over the cap) so only the head-skip can remove the orphan; it then failed
under the mutation, 37 pass / 1 fail.

