# HummingPCB Web

Next.js App Router editor UI built with React, TypeScript, Tailwind CSS v4, shadcn/ui, and Lucide.

## Run

From the repository root:

```bash
npm install
npm run schematic:setup
npm run web:dev
```

Open `http://localhost:3000/editor/reference`.

## Scripts

- `npm run web:dev` — start the development server.
- `npm run web:build` — create a production build.
- `npm run web:test` — run Vitest/Testing Library tests from `tests/web`.
- `npm run test:all` — run the Rust engine acceptance tests and web tests.

## Editor scope

The first UI milestone is an interactive shell over the verified ATtiny85 reference design:

- Schematic, PCB, 3D, Mech, and Code stages.
- Real KiCad-generated schematic/PCB SVG previews and a GLB board model.
- Imaan panel with streamed agent messages and approval cards.
- Contextual tools, zoom/fit, grid, markers, and selection.
- Objects/Setup/Files/Make inspector tabs.
- Command palette, Share/Download/History/Shortcuts dialogs.
- Responsive narrow-width overlays and loading/empty/error/offline states.
- Live engine status, ERC/DRC, schematic regeneration, manufacturing downloads, and build/route job progress.

Imaan drives a server-only agent over the engine API; write actions require explicit approval. Provider keys stay server-side (OpenAI-compatible adapter or deterministic offline planner).

## Engine API

The browser talks only to server-only App Router routes. Project IDs are allowlisted and all filesystem paths are fixed on the server.

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/engine/status` | Rust/KiCad/project readiness |
| POST | `/api/checks/erc` | Live schematic ERC |
| POST | `/api/checks/drc` | Live PCB DRC |
| POST | `/api/schematic/regenerate` | Rebuild schematic and refresh SVG |
| GET | `/api/exports/:format` | KiCad ZIP, manufacturing ZIP, BOM, CPL, PDF |
| POST | `/api/jobs/build` | Start or reuse the active build → route → verify job |
| GET | `/api/jobs/:id` | Poll job stage and result |

Supported export formats are `kicad`, `gerbers`, `bom`, `cpl`, and `schematic-pdf`. The manufacturing ZIP includes Gerbers, Excellon drill, BOM, CPL, and a manifest. 3D STEP is explicitly unavailable in this milestone.

## Verification

Verified on 2026-11-30 with Node.js 24, Next.js 16.4.6, Rust 1.100, KiCad 10.0.8, and the native Rust router (no Java/Freerouting runtime):

- Rust workspace tests and strict Clippy passed.
- 39 Node engine/benchmark tests passed; 1 opt-in real-job test skipped in the default suite.
- 24 web tests passed.
- Production build passed.
- Production dependency audit reported 0 vulnerabilities.
- Browser flows passed for status, ERC, DRC, regeneration, all five exports, and a full build/route job.
- Forced DRC failure recovered to a real `DRC 0`.
- 430px layout had no horizontal overflow and no console errors.

Evidence is saved in `artifacts/editor-integration/` at the repository root. Native-router release evidence, including the DRC 0 browser run, refreshed PCB preview, manufacturing downloads, 430px layout, and no-Java process monitor, is saved in [`artifacts/native-router/`](../../artifacts/native-router/). Operator and benchmark documentation lives in [`docs/native-router.md`](../../docs/native-router.md) and [`docs/native-router-benchmarks.md`](../../docs/native-router-benchmarks.md).

## Design system

Semantic tokens live in `src/app/globals.css`, based on the verified reference palette in `research/05-design-system.md`. Fonts are Geist Sans, Geist Mono, and Instrument Serif.
