# Imaan Agent Browser Acceptance

Date: 2026-12-03
Surface: authenticated Microsoft Edge via Qoder Browser Connector
URL: `http://localhost:3000/editor/reference`
Provider: deterministic offline planner (no API key configured); keys would stay server-side.

## Flow

1. Typed `change R1 to 10k` into the Imaan composer and sent.
2. Streamed events rendered: assistant message "Proposing a value change for R1.", a running `plan_propose` tool card, then an approval card ("Approval required · plan_propose", summary "R1 value → 10k") with Approve / Reject.
3. Clicked **Approve**. The server applied the plan edit and regenerated the schematic; a done tool card rendered "plan_propose: Plan applied: R1 value → 10k".
4. The schematic preview cache-busted to `/reference/schematic.svg?v=1` and visibly shows R1 = 10k.
5. Ran Tools → Run ERC: status bar shows **ERC 0** (36 warnings).

The reference plan fixture and generated schematic were restored to their committed state after evidence capture; the approved value observed live was `R1 = 10k`.

## Security observations

- No API key, model name, or base URL appears in any browser response; the offline planner was used because no key is configured.
- The write tool (`plan_propose`) did not execute until Approve was clicked; the plan file was unchanged while awaiting approval.
- Tool arguments are schema-validated server-side; no paths or commands are accepted.

## Evidence

- `editor-proposal.png` — approval card before approval
- `editor-approved.png` — approved plan applied, refreshed schematic (R1 = 10k)
- `editor-erc-clean.png` — ERC 0 after the approved change
- `audit-acceptance.jsonl` — server-side audit trail of tool calls and the approval decision
- `dev-server.log` — session/turn/events/approve request log