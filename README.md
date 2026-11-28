# HummingPCB

AI-native, KiCad-native PCB design platform. The Rust engine proof-of-concept is complete, and the first Next.js editor UI is built with shadcn/ui and Lucide.

## Why engine-first

The product's promise is "describe a board, get a manufacturable design." The hard part is the design engine (parts → schematic → placement → routing → checks → export), not the UI. We prove that pipeline first against a hard acceptance bar, then build the editor/agent/multiplayer around a proven engine.

## Acceptance bar

The reference brief — *"USB-C powered board, ATtiny85, four WS2812B RGB LEDs, 2x3 ISP header, push button, 40×20 mm, 2 layers, green, fully routed, DRC clean"* — must yield:
- 0 DRC errors, 0 unconnected nets
- a correct schematic
- a valid Gerbers + BOM + CPL + drill package that opens in KiCad 10

## Architecture (PoC)

The engine worker is **Rust** (`crates/engine`, binary `humming-engine`). The TypeScript classes in `src/engine/` are thin JSON clients used by the unchanged acceptance tests.

```
crates/engine/src/
  kicad.rs       KiCad worker — wraps kicad-cli (version, DRC, Gerber export)
  autoroute.rs   Freerouting integration via Specctra DSN/SES
  parts.rs       LCSC parts catalog
  builder.rs     Plan-driven KiCad board builder (pcbnew Python)
  schematic.rs   Plan-driven KiCad schematic + ERC + PDF export
  pipeline.rs    spec → parts → schematic → build → route → verify → export
  process.rs     subprocess + temp-dir helpers
  paths.rs       KiCad/Python/Java/Freerouting discovery
src/engine/
  client.ts      spawns humming-engine and parses JSON
  *.ts           same public API as before (test adapters)
scripts/
  specctra.py    KiCad pcbnew DSN/SES bridge
  build_board.py plan → KiCad board
  build_schematic.py plan → KiCad schematic (custom symbols + net labels)
tests/           unchanged acceptance tests
fixtures/        KiCad board + parts + reference plan
```

**Licence boundary:** GPL tools (KiCad, Freerouting) run as separate processes behind a CLI/file boundary; the application talks to them over that boundary.

## Prerequisites

- Rust 1.85+ (Cargo; tested with Rust 1.100)
- Node.js ≥ 22 (native TypeScript stripping + `node --test`)
- KiCad 8+ (`kicad-cli` on PATH, or set `KICAD_CLI`)
- Java 17 (Freerouting 1.9.0)
- KiCad's bundled Python (`KICAD_PYTHON` optional; auto-detected)
- Schematic Python environment: `npm run schematic:setup` (isolated `.venv-sch`, installs `kicad-sch-api`)

## Run the tests

```bash
npm test
```

This builds the Rust worker in release mode, then runs the **unchanged** Node acceptance tests. Lint the worker with:

```bash
cargo clippy --manifest-path crates/engine/Cargo.toml --all-targets -- -D warnings
```

## Method

Test-driven: acceptance tests are written first and watched fail, then the minimal engine is built to pass. See `research/` for the full product teardown, gap analysis, open-source building-block research, and success requirements (docs 01–17).

## Status

- [x] Engine worker rewritten in **Rust** — 10/10 unchanged tests green, clippy clean
- [x] Scaffold + acceptance tests (red)
- [x] KiCad engine wrapper (version / DRC / Gerber export)
- [x] KiCad installed → tests green
- [x] Freerouting autoroute integration (KiCad Python Specctra bridge, 0 unconnected)
- [x] Parts catalog (LCSC ATtiny85 / WS2812B / USB-C / ISP / passives)
- [x] Plan-driven KiCad board builder (19 components / 17 nets)
- [x] Full reference pipeline (build → route → DRC → export): **0 unconnected, 0 DRC errors**
- [x] KiCad schematic generation from plan: **0 ERC errors**, PDF export
- [x] Next.js editor UI with shadcn/ui + Lucide: 5 stages, Inky panel, inspector, dialogs, command palette
- [x] Browser verification: desktop + narrow screenshots, no console errors, no dependency vulnerabilities
- [ ] LLM agent replacing the scripted plan