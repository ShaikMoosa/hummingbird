# Native Router Browser Acceptance

Date: 2026-11-29
Surface: authenticated Microsoft Edge via Qoder Browser Connector
URL: `http://localhost:3000/editor/reference`
Server: Next.js 16.4.6 development server (detached; request log in `dev-server.log`)

## Native build/route job

Two real product jobs were started from the editor command palette.

| Job | Started (UTC) | Finished (UTC) | Result |
| --- | --- | --- | --- |
| `c9b93f78-a8a8-465a-b46f-cff080f62f54` | 2026-11-29T15:01:56.982Z | 2026-11-29T15:02:04.046Z | completed |
| `75aa009c-758e-4762-b2d7-e10017d7776b` | 2026-11-29T15:06:16.899Z | 2026-11-29T15:06:24.297Z | completed |

Final refreshed job result (`browser-job-result-refresh.json`):

- Build: 19 components, 17 nets.
- Native route: 42/42 connections routed, 0 unrouted, 0 native errors, 100% routed.
- Native metrics: 2 passes, 5 rip-ups, 462,516,000 nm trace length, 16 vias, 83 bends, 411 ms routing wall time.
- KiCad DRC: 0 errors, 0 unconnected nets, 69 warnings.
- Reproducibility output hash: `6174efc691675f46`.

The status bar showed `Build queued…` immediately after command selection and `DRC 0` after completion. No Java process was observed by the concurrent Windows process monitor (`process-monitor.log`).

The two acceptance runs rebuilt the board from the plan, so KiCad build/export metadata changed `inputHash` and `outputHash` even though routing quality was identical. Native determinism is scoped to identical DSN input, not to repeated plan rebuilds.

## PCB preview refresh

Acceptance initially exposed a stale-preview gap: an already-open PCB view used a static SVG URL and did not refresh after routing. A regression test was added and watched fail, then PCB front/back URLs were cache-busted with the editor preview revision and the revision was advanced once on build completion. The build job now also regenerates `pcb-front.svg` and `pcb-back.svg` from the staged routed board before publishing; the opt-in real-job test asserts both preview mtimes advance.

Live verification after the fix:

- Before: `/reference/pcb-front.svg?v=0`
- After: `/reference/pcb-front.svg?v=1`
- Status: `DRC 0`, 69 warnings, 19 parts, 17 nets.

A final editor-API job (`f0478315-4973-4c56-a56b-55bc217f7646`, `browser-job-result-final.json`) confirmed the SVG assets themselves are regenerated, not only cache-busted:

| Asset | mtime before | mtime after | SHA-256 before | SHA-256 after |
| --- | ---: | ---: | --- | --- |
| `pcb-front.svg` | 1796051064 | 1796051925 | `a5ab7b172a7db80871a9ede59b526f2afb2b6460213c74bab95de2fd104faad0` | `46597161730a48cdf356555aa9a2b3a48002d6869e949ea4ed2b5c8d89498a5a` |
| `pcb-back.svg` | 1796051065 | 1796051926 | `66c5bbd82475c4f12e9c7b739322f5ce4265dc8b49feac7442a69d2c3dd98041` | `a413fca8d9dba946438371316357fac8bc0a6b335c1c758e7c4b60cd66a06c2e` |

The final job routed 42/42 connections with 0 DRC errors and 0 unconnected nets. No Java process was observed during this run either.

Evidence: `editor-native-progress.png`, `editor-pcb-refreshed.png`, `editor-native-complete.png`, `editor-pcb-native-complete.png`.

## Manufacturing downloads

All five available editor exports were downloaded through the authenticated browser and saved locally:

| File | Verified content |
| --- | --- |
| `browser-reference-kicad.zip` | schematic, routed board, project, plan |
| `browser-reference-manufacturing.zip` | 25 files including Gerbers, Excellon drill, BOM, CPL, manifest |
| `browser-reference-bom.csv` | 19 components with LCSC identifiers |
| `browser-reference-cpl.csv` | 19 component coordinates, all Top layer |
| `browser-reference-schematic.pdf` | generated schematic PDF |

SHA-256 hashes are recorded in `SHA256SUMS`.

## Narrow layout and console

At a 430×932 emulated viewport:

- `window.innerWidth = 430`
- `document.documentElement.scrollWidth = 430`
- No horizontal overflow.
- Command palette opened without overflow.
- Browser console/error logs contained no error or warning entries.

Evidence: `editor-narrow-430.png`, `editor-narrow-commands-430.jpg`.

The 3D STEP export remains intentionally unavailable in this milestone.