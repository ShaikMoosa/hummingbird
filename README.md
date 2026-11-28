# HummingPCB

AI-native, KiCad-native PCB design platform. This repository currently holds the **engine proof-of-concept**: the riskiest core, proven before any UI.

## Why engine-first

The product's promise is "describe a board, get a manufacturable design." The hard part is the design engine (parts → schematic → placement → routing → checks → export), not the UI. We prove that pipeline first against a hard acceptance bar, then build the editor/agent/multiplayer around a proven engine.

## Acceptance bar

The reference brief — *"USB-C powered board, ATtiny85, four WS2812B RGB LEDs, 2x3 ISP header, push button, 40×20 mm, 2 layers, green, fully routed, DRC clean"* — must yield:
- 0 DRC errors, 0 unconnected nets
- a correct schematic
- a valid Gerbers + BOM + CPL + drill package that opens in KiCad 10

## Architecture (PoC)

```
src/engine/
  kicad.ts      KiCad engine worker — wraps kicad-cli (version, DRC, Gerber export)
  autoroute.ts  (next) Freerouting integration via Specctra DSN/SES
  parts.ts      (next) LCSC/JLCPCB parts sourcing
tests/
  engine.test.ts  acceptance tests (TDD)
fixtures/
  empty-board.kicad_pcb  minimal KiCad 10 board for DRC/export tests
```

**Licence boundary:** GPL tools (KiCad, Freerouting) run as separate processes behind a CLI/file boundary; the application talks to them over that boundary.

## Prerequisites

- Node.js ≥ 22 (uses native TypeScript stripping + `node --test`)
- KiCad 8+ (`kicad-cli` on PATH, or set `KICAD_CLI` to the executable)
- Java 17 (for Freerouting, next stage)

## Run the tests

```bash
npm test
```

## Method

Test-driven: acceptance tests are written first and watched fail, then the minimal engine is built to pass. See `research/` for the full product teardown, gap analysis, open-source building-block research, and success requirements (docs 01–17).

## Status

- [x] Scaffold + acceptance tests (red)
- [x] KiCad engine wrapper (version / DRC / Gerber export)
- [x] KiCad installed → tests green
- [x] Freerouting autoroute integration (KiCad Python Specctra bridge, 0 unconnected)
- [x] Parts catalog (LCSC ATtiny85 / WS2812B / USB-C / ISP / passives)
- [x] Plan-driven KiCad board builder (19 components / 17 nets)
- [x] Full reference pipeline (build → route → DRC → export): **0 unconnected, 0 DRC errors**
- [ ] Schematic generation from the plan
- [ ] LLM agent replacing the scripted plan