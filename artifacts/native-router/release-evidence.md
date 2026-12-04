# Native Router Release Evidence

Date: 2026-11-30 (final rerun; initial browser acceptance 2026-11-29)
Branch: `feat/router-release-verification`
Base: `195503db9db1c3c8bf6556b7edabead38f0ba349`

## Environment

- Node.js: v24.13.0
- Rust: 1.100.0
- KiCad: 10.0.8
- Next.js: 16.4.6

## Automated gates

| Command | Result | Log |
| --- | --- | --- |
| `npm run test:all` | passed: 39 Node engine/benchmark tests, 1 opt-in skipped; 24 web tests | `test-all.log` |
| `HUM_RUN_INTEGRATION=1 node --test --experimental-strip-types tests/jobs.test.ts` | passed: 5 tests including real build/route job and preview regeneration | `integration-job.log` |
| `cargo test --workspace` | passed: 198 Rust tests, 0 failed | `cargo-workspace-test.log` |
| `npm run web:build` | passed | `web-build.log` |
| `cargo clippy --workspace --all-targets -- -D warnings` | passed: exit 0, 7 crates checked, 0 warning lines | `clippy-workspace.log` |
| `npm audit --omit=dev` | 0 vulnerabilities | `npm-audit.log` |

`clippy.log` is retained but no longer cited for that row: it contains a single `Checking humming-engine` line, and Cargo prints `Checking` only for crates it re-examines, so the file cannot show whether the other six workspace crates were linted. `clippy-workspace.log` re-runs the same command after `cargo clean -p` on all seven packages so each one is named. The gap was found while widening the gates for SMO-140; see `gate-coverage-evidence.md`.

## Benchmarks

| Command | Result | Evidence |
| --- | --- | --- |
| `ROUTER_BENCH_OUT=target/benchmark-cargo.json cargo bench -p humming-router-engine --bench router` | 12 cases, quality hashes stable | `cargo-bench.log`, `benchmark-cargo.json` |
| `target/release/humming-router.exe bench --cases fixtures/router/benchmark/cases.json --out artifacts/native-router/benchmark-cli.json` | 12 cases, `gates.all = true`, all deterministic | `benchmark-cli.json` |
| `node benches/compare.mjs benches/baseline-cargo.json artifacts/native-router/benchmark-cargo.json benches/baseline-cli.json artifacts/native-router/benchmark-cli.json` | quality identical; total median 1,904,902 → 363,097 µs; allocations 14,227,688 → 866,570 | `benchmark-compare.log` |

CLI benchmark gates:

- `completeMetrics`: true
- `productAcceptance`: true
- `tierA`: true
- `deterministic`: true
- `all`: true

## Browser acceptance

See `browser-acceptance.md`.

- Authenticated Edge, `/editor/reference`.
- Native build/route job completed with 42/42 connections routed, 0 unconnected, 0 DRC errors.
- PCB preview refreshed from `?v=0` to `?v=1` after the stale-preview regression fix.
- Final editor-API job regenerated `pcb-front.svg` and `pcb-back.svg` (mtimes and SHA-256 hashes advanced).
- All five available manufacturing exports downloaded and validated.
- 430px layout had no horizontal overflow and no console errors.
- No Java process was observed during routing (`process-monitor.log`).

## Evidence index

- `browser-acceptance.md`
- `browser-job-result.json`
- `browser-job-result-refresh.json`
- `browser-job-result-final-start.json`
- `browser-job-result-final.json`
- `editor-native-progress.png`
- `editor-native-complete.png`
- `editor-pcb-native-complete.png`
- `editor-pcb-refreshed.png`
- `editor-narrow-430.png`
- `editor-narrow-commands-430.jpg`
- `browser-reference-kicad.zip`
- `browser-reference-manufacturing.zip`
- `browser-reference-bom.csv`
- `browser-reference-cpl.csv`
- `browser-reference-schematic.pdf`
- `SHA256SUMS`
- `process-monitor.log`
- `dev-server.log`
- `dev-server.err.log`
- `test-all.log`
- `integration-job.log`
- `cargo-workspace-test.log`
- `web-build.log`
- `clippy.log`
- `clippy-workspace.log`
- `gate-coverage-evidence.md`
- `gate-140-repro.log`
- `gate-140-probe.log`
- `gate-140-guard.log`
- `gate-140-gates.log`
- `npm-audit.log`
- `cargo-bench.log`
- `benchmark-cargo.json`
- `benchmark-cli.json`
- `benchmark-compare.log`