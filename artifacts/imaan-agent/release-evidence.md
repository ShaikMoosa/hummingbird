# Imaan Agent Release Evidence

Date: 2026-12-03
Branch: `feat/imaan-llm-agent`
Linear: SMO-110 (epic), SMO-170…SMO-174

## Automated gates

| Command | Result | Log |
| --- | --- | --- |
| `npm run test:all` | passed: 54 Node engine/agent tests, 2 opt-in skipped; 25 web tests | `test-all.log` |
| `cargo test --workspace` | passed: 198 Rust tests, 0 failed | `cargo-workspace-test.log` |
| `npm run web:build` | passed | `web-build.log` |
| `cargo clippy --workspace --all-targets -- -D warnings` | passed | `clippy.log` |
| `npm audit --omit=dev` | 0 vulnerabilities | `npm-audit.log` |
| `IMAAN_RUN_LIVE=1 node --test --experimental-strip-types tests/agent-live.test.ts` | passed: approved plan→schematic with real KiCad regeneration | `live-job.log` |

## Browser acceptance

See `browser-acceptance.md`. Authenticated Edge completed one approved plan-to-schematic change:
streamed tool calls → approval card → Approve → plan applied (R1 → 10k) → schematic preview refreshed (`?v=1`) → ERC 0.

## Security evidence

- Provider config read server-side only; offline planner used in acceptance (no key configured); no key/model/base-url in browser responses.
- Write tools suspended awaiting approval; plan unchanged until Approve (`audit-acceptance.jsonl`).
- Allowlist/schema rejection, ask-mode write rejection, cancellation, and step cap covered by `tests/agent-tools.test.ts` and `tests/agent-orchestrator.test.ts`.

## Evidence index

- `browser-acceptance.md`
- `editor-proposal.png`
- `editor-approved.png`
- `editor-erc-clean.png`
- `audit-acceptance.jsonl`
- `dev-server.log`
- `dev-server.err.log` (empty — no server stderr during acceptance)
- `test-all.log`
- `live-job.log`
- `cargo-workspace-test.log`
- `web-build.log`
- `clippy.log`
- `npm-audit.log`