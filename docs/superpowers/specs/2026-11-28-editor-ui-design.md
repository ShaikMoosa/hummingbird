# Editor UI Design — First Frontend Milestone

Date: 2026-11-28  
Status: Approved direction; pending user review of this written spec  
Scope: Interactive editor shell using the verified ATtiny85 reference design

## 1. Goal

Build the first runnable editor interface for HummingPCB: a dark, technical workspace that reproduces the verified reference product's information architecture and core interactions using shadcn/ui components and Lucide icons.

The first milestone uses real local reference data and real KiCad-generated previews. It does not call the Rust engine, mutate design files, or pretend that an AI turn ran.

## 2. Non-goals

- LLM agent execution or model-provider integration.
- Live ERC/DRC/autoroute/export from browser buttons.
- Full schematic/PCB geometric editing.
- Authentication, billing, Circuit World, multiplayer, or publishing.
- Mobile-native applications.
- Replacing or changing the Rust engine acceptance tests.

## 3. Architecture

### 3.1 Application shape

- Next.js App Router application in `apps/web`.
- React + TypeScript client components for interactive editor state.
- Tailwind CSS v4 with shadcn/ui semantic tokens.
- Lucide React named icon imports.
- Server route `/editor/[projectId]` loads the reference project and renders the client editor.
- `/` redirects to `/editor/reference`.
- Unknown project IDs render a designed not-found state with a link back to the reference board.

### 3.2 State management

A typed `EditorProvider` uses `useReducer` for shared editor state:

- active tab
- active tool
- selected object
- zoom and grid/marker visibility
- panel visibility
- chat messages and composer state
- dialog state
- appearance and units
- saved/unsaved indicator

State is local to the browser. Panel layout, active tab, units, and appearance persist in `localStorage`; design content remains read-only reference data.

### 3.3 Future engine seam

The UI exposes command handlers through a typed `EditorCommands` interface. In this milestone handlers update local state or open dialogs. Later, the same handlers can call `/api/engine/*` route handlers that invoke the Rust worker.

## 4. Repository structure

```
apps/web/
  package.json
  next.config.ts
  tsconfig.json
  components.json
  postcss.config.mjs
  public/reference/
    schematic.svg
    pcb-front.svg
    pcb-back.svg
    board.glb
  src/
    app/
      layout.tsx
      page.tsx
      globals.css
      editor/[projectId]/page.tsx
    components/
      editor/
        editor-shell.tsx
        top-bar.tsx
        workspace-tabs.tsx
        inky-panel.tsx
        canvas-stage.tsx
        inspector-panel.tsx
        status-bar.tsx
        command-palette.tsx
        dialogs/
        tools/
      ui/                 shadcn primitives
    data/
      reference-project.ts
      reference-plan.ts
    hooks/
      use-editor.ts
      use-persistent-state.ts
    lib/
      utils.ts
      cn.ts
    types/
      editor.ts
      plan.ts
tests/web/
  editor-shell.test.tsx
  command-palette.test.tsx
  inky-panel.test.tsx
  inspector-panel.test.tsx
```

Root scripts add `web:dev`, `web:build`, `web:test`, and `test:all`. Existing `npm test` continues to run the engine suite.

## 5. Design system

### 5.1 Token mapping

The extracted reference tokens become shadcn/Tailwind semantic tokens:

- background: `#0a0a0c`
- raised/panel/elevated surfaces: `#131317`, `#0d0d10`, `#1a1a1f`
- hover/composer: `#212127`, `#202025`
- borders: `#27272d`, `#3f3f47`
- text: `#f4f4f5`, `#a1a1aa`, `#71717a`
- primary: `#fafafa` with `#09090b` ink
- success: `#4ade80`
- warning: `#facc15`
- destructive: `#f87171`
- Inky/Agent mode: `#a78bfa`
- Ask mode: `#4ade80`
- Comment mode: `#7ea6ff`
- Plan mode: `#facc15`
- Debug mode: `#f87171`
- schematic stage: `#ffffe8`
- PCB stage: `#000000`
- 3D stage: `#23262c` / `#111317`

Net-class colours are separate semantic tokens: power `#fb923c`, ground `#d4d4d8`, switch `#f472b6`, sense `#2dd4bf`, differential `#a78bfa`, clock `#22d3ee`, analog `#a3e635`, signal `#94a3b8`.

### 5.2 Typography

- UI/body: Geist Sans.
- Code/data: Geist Mono.
- Display headings: Instrument Serif.
- Editor chrome uses compact 12–14px UI type; marketing-scale headings are not used inside the workspace.

### 5.3 Geometry and motion

- Top bar: 64px.
- Inky panel: 360px default, resizable.
- Inspector: 280px default, resizable.
- Radius: 10px standard, 16px cards, pill for chips.
- Easings: `cubic-bezier(.16,1,.3,1)` and `cubic-bezier(.22,1,.36,1)`.
- Transitions are short (120–180ms) and respect reduced-motion preferences.

## 6. Component contracts

### 6.1 EditorShell

Owns the grid layout and responsive panel behavior. Renders TopBar, InkyPanel, CanvasStage, InspectorPanel, and StatusBar.

### 6.2 TopBar

- Breadcrumb: HummingPCB / Reference / ATtiny85 USB-C RGB LED Bar.
- Menus: File, Edit, View, Place, Tools, Help.
- Command palette trigger with keyboard shortcut.
- Tabs: Schematic, PCB, 3D, Mech, Code.
- Undo/redo, History, Refresh, Download, Share, account avatar.
- Narrow widths collapse menus into the command palette.

### 6.3 WorkspaceTabs

Keyboard-accessible tablist. Each tab renders its stage and contextual toolbar. Tab state persists locally.

### 6.4 InkyPanel

- New chat and full-screen controls.
- Empty state explaining reference-only behavior.
- Message list with user/Inky bubbles and simulated tool-call cards.
- Composer with attachment, mode selector, effort selector, Mech toggle, send button.
- Empty/whitespace-only input disables Send.
- Sending adds a local user message and a local informational Inky response; it clearly does not execute engine work.

### 6.5 CanvasStage

- Renders real reference SVG/GLB assets by active tab.
- Zoom out/in, fit, grid toggle, marker toggle, crosshair toggle.
- Contextual tool palette with Lucide icons.
- Selection state is driven by reference-plan objects.
- Schematic and PCB previews support pan/zoom via CSS transforms; 3D supports drag-orbit through a lightweight viewer.
- If an asset fails to load, show a designed error card with retry and file path, not a blank canvas.

### 6.6 InspectorPanel

Tabs: Objects, Setup, Files, Make.

- Objects: searchable design tree, component/net counts, selected object properties.
- Setup: assembly mode, chip-maker preference, layer count, thickness, net classes.
- Files: reference project tree and generated/export artifacts.
- Make: part-maker entry form with part-number/link input and explanatory disabled action.

### 6.7 StatusBar

Shows read-only cursor coordinates, units, grid pitch, zoom, selection, saved state, and ERC/DRC summary from the reference artifacts.

### 6.8 Dialogs

- Command palette with searchable commands.
- Share dialog with invite email, role select, invite-link toggle, and publish entry.
- Download dialog with KiCad, Gerbers, BOM, CPL, STEP, and PDF actions.
- History dialog with reference version rows.
- Keyboard shortcuts dialog.

All dialogs use shadcn Dialog/Command primitives, focus trapping, Escape handling, and accessible labels.

## 7. Reference data

`fixtures/reference-plan.json` remains the source for components, nets, values, footprints, and positions. The web app reads a typed copy through a local data module.

Reference metadata:

- 19 components
- 17 nets
- 40 × 20 mm board
- 2 copper layers
- 0 ERC errors
- 0 DRC errors
- 0 unconnected nets

Generated preview assets are produced from the real KiCad artifacts, not mock drawings.

## 8. Interaction specification

1. Opening `/editor/reference` loads the reference board and defaults to Schematic.
2. Tab switching changes the central stage and contextual tools.
3. Selecting a component in the design tree or canvas updates inspector properties.
4. Zoom controls update the displayed scale; Fit restores the reference framing.
5. Grid, markers, crosshair, and layer controls update local view state.
6. Composer mode and effort controls update local UI state.
7. Sending a message validates non-empty input, appends local messages, and shows a reference-only notice.
8. Command palette supports fuzzy search and keyboard execution.
9. Share/Download/History dialogs open and close without backend calls.
10. Panel collapse/expand updates layout and persists across reloads.

## 9. States and error handling

- Loading: skeleton shell while reference data hydrates.
- Empty: no chat messages, no search results, no filtered components.
- Disabled: empty composer, unavailable redo, missing selection actions.
- Error: unknown project route, missing preview asset, malformed local persisted state.
- Offline: application shell remains usable; previews show cached/static assets or a clear offline message.
- Reduced motion: animations disabled.
- Narrow viewport: side panels become overlays; menus collapse into command palette.

## 10. Testing strategy

### 10.1 Component tests

- Editor shell renders all primary regions.
- Tab switching updates active stage.
- Composer disables Send for empty input and appends messages for valid input.
- Command palette filters and executes a command.
- Inspector selection reflects chosen component.
- Dialog open/close and Escape behavior.
- Zoom controls update displayed scale.
- Unknown project route shows not-found state.

### 10.2 Existing engine tests

All current Node/Rust tests remain unchanged and must stay green.

### 10.3 Browser verification

- Start the Next.js development server.
- Check console and network for runtime errors.
- Exercise the complete local user story.
- Capture desktop and narrow-viewport screenshots.
- Verify keyboard navigation, focus visibility, contrast, and reduced-motion behavior.

## 11. Acceptance criteria

- The editor is reachable at `/editor/reference`.
- All five tabs render real reference content.
- shadcn components and Lucide icons are used throughout.
- The extracted dark tokens and typography are applied through semantic design tokens.
- Top bar, side panels, inspector tabs, status bar, command palette, and dialogs are functional locally.
- Composer validation, tab state, selection, zoom, and panel persistence work.
- Unknown routes and missing assets produce designed states.
- Existing engine tests remain green.
- Browser verification shows no console errors and no broken layouts at desktop and narrow widths.

## 12. References

- Verified UI/UX specification: `research/04-ui-ux-specification.md`
- Extracted design tokens: `research/05-design-system.md`
- Inspector and command inventory: `research/14-inspector-and-menus-reference.md`
- Reference screenshots: `research/screenshots/47-editor-schematic.png`, `48-editor-pcb.png`, `50-editor-mech.png`, `51-editor-code.png`
- Next.js App Router documentation: https://nextjs.org/docs
- shadcn/ui documentation: https://ui.shadcn.com/
- Lucide documentation: https://lucide.dev/