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
- Inky panel with local composer state.
- Contextual tools, zoom/fit, grid, markers, and selection.
- Objects/Setup/Files/Make inspector tabs.
- Command palette, Share/Download/History/Shortcuts dialogs.
- Responsive narrow-width overlays and loading/empty/error/offline states.

Engine-backed actions are intentionally not connected yet. The UI marks reference-only behavior clearly.

## Design system

Semantic tokens live in `src/app/globals.css`, based on the verified reference palette in `research/05-design-system.md`. Fonts are Geist Sans, Geist Mono, and Instrument Serif.
