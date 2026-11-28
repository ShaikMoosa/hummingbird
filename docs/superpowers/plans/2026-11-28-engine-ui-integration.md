# Editor ↔ Rust Engine Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Connect the existing Next.js editor to the real Rust/KiCad engine so ERC, DRC, schematic regeneration, manufacturing downloads, and build/route jobs work from the UI.

**Architecture:** Expose the Rust CLI through server-only Next.js route handlers. A fixed project registry maps the allowlisted `reference` project to repository-owned files; browsers never supply filesystem paths or executable arguments. Short checks use request/response routes, while build/route work uses a job resource with polling.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript, Node.js 24, Rust CLI, KiCad 10, Freerouting 1.9.0, Vitest, node:test, Playwright/browser verification.

**Spec:** `docs/superpowers/specs/2026-11-28-editor-ui-design.md`

## Global Constraints

- Preserve every existing passing test; add tests for new behavior.
- Keep `research/` local and untracked.
- Do not accept arbitrary project IDs, paths, commands, or CLI arguments from the browser.
- Use fixed repository-owned inputs and outputs for the `reference` project.
- Do not add an LLM integration in this plan; it is a separate follow-up ticket.
- Do not claim completion until engine tests, web tests, production build, and live browser verification pass.
- Use shadcn/ui primitives and Lucide icons for new UI.
- Never run checkout, payment, or ordering actions.

---

## File Structure

### Shared server gateway

- `src/engine/client.ts` — existing Rust CLI runner; export its resolved repository root and binary path for the server gateway.
- `src/server/engine.ts` — project registry, status aggregation, fixed-path operation wrappers, and safe error types.
- `tests/engine-api.test.ts` — node:test coverage for project allowlisting, status, ERC/DRC, schematic regeneration, and export argument construction.

### Next.js API

- `apps/web/src/app/api/engine/status/route.ts` — engine/KiCad/project readiness.
- `apps/web/src/app/api/checks/erc/route.ts` — live schematic ERC.
- `apps/web/src/app/api/checks/drc/route.ts` — live PCB DRC.
- `apps/web/src/app/api/schematic/regenerate/route.ts` — regenerate schematic, ERC, and SVG preview.
- `apps/web/src/app/api/exports/[format]/route.ts` — download Gerbers, KiCad project, BOM, CPL, or schematic PDF.
- `apps/web/src/app/api/jobs/build/route.ts` — start build/route job.
- `apps/web/src/app/api/jobs/[id]/route.ts` — poll job state.
- `apps/web/src/lib/engine-client.ts` — typed browser fetch helpers.
- `apps/web/src/lib/jobs.ts` — in-process job store and build/route execution.

### Editor state and UI

- `apps/web/src/types/editor.ts` — engine status, check state, operation state, and job types.
- `apps/web/src/components/editor/editor-provider.tsx` — engine state and actions.
- `apps/web/src/components/editor/top-bar.tsx` — enable Tools commands.
- `apps/web/src/components/editor/command-palette.tsx` — add engine commands.
- `apps/web/src/components/editor/status-bar.tsx` — live ERC/DRC/operation/job state.
- `apps/web/src/components/editor/dialogs/download-dialog.tsx` — real downloads.
- `apps/web/src/components/editor/stages/schematic-stage.tsx` — cache-busted preview after regeneration.
- `apps/web/tsconfig.json` — `@engine/*` path alias to the shared server gateway.
- `apps/web/package.json` — `fflate` for deterministic ZIP creation.

### Rust schematic preview support

- `crates/engine/src/schematic.rs` — add SVG export beside PDF export.
- `crates/engine/src/main.rs` — add `schematic-export-svg` command.

---

### Task 1: Engine API foundation and project registry

**Files:**
- Modify: `src/engine/client.ts`
- Create: `src/server/engine.ts`
- Create: `tests/engine-api.test.ts`
- Modify: `apps/web/tsconfig.json`
- Create: `apps/web/src/app/api/engine/status/route.ts`

**Interfaces:**
- Consumes: `runEngine<T>(args: string[])` from `src/engine/client.ts`.
- Produces:
  - `type ProjectId = 'reference'`
  - `interface ProjectWorkspace { id: ProjectId; planPath: string; schematicPath: string; pcbPath: string; outputDir: string }`
  - `resolveProject(id: string): ProjectWorkspace`
  - `getEngineStatus(id: string): Promise<EngineStatus>`
  - `runErc(project: ProjectWorkspace): Promise<ErcResult>`
  - `runDrc(project: ProjectWorkspace): Promise<DrcResult>`

- [ ] **Step 1: Write failing tests**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEngineStatus, resolveProject } from '../src/server/engine.ts';

test('project registry rejects paths and unknown project ids', () => {
  assert.throws(() => resolveProject('../private'), /Unknown project/);
  assert.throws(() => resolveProject('reference/../../private'), /Unknown project/);
  assert.equal(resolveProject('reference').id, 'reference');
});

test('engine status reports the real binary and KiCad installation', { timeout: 30_000 }, async () => {
  const status = await getEngineStatus('reference');
  assert.equal(status.project, 'reference');
  assert.equal(status.engine.available, true);
  assert.equal(status.files.plan, true);
  assert.equal(status.files.schematic, true);
  assert.equal(status.files.pcb, true);
  assert.equal(status.kicad.available, true);
  assert.match(status.kicad.version ?? '', /KiCad/i);
});
```

- [ ] **Step 2: Run tests and verify failure**

Run: `node --test --experimental-strip-types tests/engine-api.test.ts`
Expected: FAIL because `src/server/engine.ts` does not exist.

- [ ] **Step 3: Export runner paths**

In `src/engine/client.ts`, change the constants to exports:

```ts
export const repoRoot = join(here, '..', '..');
export const engineBinary = process.env.HUM_ENGINE_BIN ?? join(
  repoRoot,
  'crates',
  'engine',
  'target',
  'release',
  process.platform === 'win32' ? 'humming-engine.exe' : 'humming-engine'
);
```

Replace uses of `binary` in `runEngine` with `engineBinary`.

- [ ] **Step 4: Implement the fixed project registry and status**

Create `src/server/engine.ts`:

```ts
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { engineBinary, repoRoot, runEngine } from '../engine/client.ts';

export type ProjectId = 'reference';

export interface ProjectWorkspace {
  id: ProjectId;
  planPath: string;
  schematicPath: string;
  pcbPath: string;
  outputDir: string;
}

export interface ErcResult {
  errors: number;
  warnings: number;
  violations: Array<{ type: string; severity: string; description: string }>;
}

export interface DrcResult extends ErcResult {
  unconnected: number;
}

export interface EngineStatus {
  project: ProjectId;
  engine: { available: boolean };
  kicad: { available: boolean; version: string | null };
  files: { plan: boolean; schematic: boolean; pcb: boolean };
}

export function resolveProject(id: string): ProjectWorkspace {
  if (id !== 'reference') throw new Error(`Unknown project: ${id}`);
  return {
    id,
    planPath: join(repoRoot, 'fixtures', 'reference-plan.json'),
    schematicPath: join(repoRoot, 'artifacts', 'reference', 'design.kicad_sch'),
    pcbPath: join(repoRoot, 'artifacts', 'reference', 'routed.kicad_pcb'),
    outputDir: join(repoRoot, 'artifacts', 'reference'),
  };
}

export async function getEngineStatus(id: string): Promise<EngineStatus> {
  const project = resolveProject(id);
  const engine = { available: existsSync(engineBinary) };
  let kicad = { available: false, version: null as string | null };
  if (engine.available) {
    try {
      const result = await runEngine<{ version: string }>(['version']);
      kicad = { available: true, version: result.version };
    } catch {
      kicad = { available: false, version: null };
    }
  }
  return {
    project: project.id,
    engine,
    kicad,
    files: {
      plan: existsSync(project.planPath),
      schematic: existsSync(project.schematicPath),
      pcb: existsSync(project.pcbPath),
    },
  };
}

export function runErc(project: ProjectWorkspace) {
  return runEngine<ErcResult>(['schematic-erc', '--schematic', project.schematicPath]);
}

export function runDrc(project: ProjectWorkspace) {
  return runEngine<DrcResult>(['drc', '--pcb', project.pcbPath]);
}
```

- [ ] **Step 5: Add the `@engine/*` alias**

In `apps/web/tsconfig.json`, add:

```json
"paths": {
  "@/*": ["./src/*"],
  "@engine/*": ["../../src/*"]
}
```

- [ ] **Step 6: Create the status route**

Create `apps/web/src/app/api/engine/status/route.ts`:

```ts
import { getEngineStatus } from '@engine/server/engine';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const project = new URL(request.url).searchParams.get('project') ?? 'reference';
  try {
    return Response.json(await getEngineStatus(project));
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'Engine status failed' },
      { status: 400 },
    );
  }
}
```

- [ ] **Step 7: Run tests and build**

Run: `node --test --experimental-strip-types tests/engine-api.test.ts`
Expected: PASS.

Run: `npm run web:build`
Expected: PASS and `/api/engine/status` appears in the route manifest.

- [ ] **Step 8: Verify the endpoint**

Run: `npm run web:dev`, then open `http://localhost:3000/api/engine/status?project=reference`.
Expected: HTTP 200 with `engine.available: true`, `kicad.available: true`, and all three file flags `true`.

---

### Task 2: Live ERC/DRC checks and editor operation state

**Files:**
- Create: `apps/web/src/app/api/checks/erc/route.ts`
- Create: `apps/web/src/app/api/checks/drc/route.ts`
- Create: `apps/web/src/lib/engine-client.ts`
- Modify: `apps/web/src/types/editor.ts`
- Modify: `apps/web/src/components/editor/editor-provider.tsx`
- Modify: `apps/web/src/components/editor/top-bar.tsx`
- Modify: `apps/web/src/components/editor/command-palette.tsx`
- Modify: `apps/web/src/components/editor/status-bar.tsx`
- Test: `apps/web/src/components/editor/__tests__/engine-state.test.tsx`

**Interfaces:**
- Consumes: `resolveProject`, `runErc`, `runDrc`, `EngineStatus` from Task 1.
- Produces:
  - `fetchEngineStatus(projectId: string): Promise<EngineStatus>`
  - `runCheck(kind: 'erc' | 'drc', projectId: string): Promise<CheckResult>`
  - `EditorState.engineStatus`, `EditorState.checks`, `EditorState.operation`
  - `EditorContextValue.runErc()`, `EditorContextValue.runDrc()`

- [ ] **Step 1: Write failing provider/UI tests**

```tsx
test('ERC action stores live results and clears the running state', async () => {
  globalThis.fetch = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ errors: 0, warnings: 2, violations: [] }), { status: 200 }),
  );
  render(<EditorProvider projectId="reference"><Probe /></EditorProvider>);
  await act(async () => result.current.runErc());
  expect(result.current.state.checks.erc.status).toBe('success');
  expect(result.current.state.checks.erc.result?.errors).toBe(0);
  expect(result.current.state.operation).toBeNull();
});

test('DRC failure is visible and does not look like a clean board', async () => {
  globalThis.fetch = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ error: 'KiCad DRC failed' }), { status: 500 }),
  );
  render(<EditorProvider projectId="reference"><Probe /></EditorProvider>);
  await act(async () => result.current.runDrc());
  expect(result.current.state.checks.drc.status).toBe('error');
  expect(result.current.state.checks.drc.error).toContain('KiCad DRC failed');
});
```

- [ ] **Step 2: Run tests and verify failure**

Run: `npm run web:test -- engine-state`
Expected: FAIL because the engine actions/state do not exist.

- [ ] **Step 3: Add typed browser fetch helpers**

Create `apps/web/src/lib/engine-client.ts` with a shared `requestJson<T>(url, init?)` that throws `Error(body.error ?? response.statusText)` for non-2xx responses, then export:

```ts
export function fetchEngineStatus(projectId: string) {
  return requestJson<EngineStatus>(`/api/engine/status?project=${encodeURIComponent(projectId)}`);
}

export function runCheck(kind: 'erc' | 'drc', projectId: string) {
  return requestJson<CheckResult>(`/api/checks/${kind}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: projectId }),
  });
}
```

- [ ] **Step 4: Add ERC and DRC routes**

Each route validates that `body.project` resolves through `resolveProject`, runs the fixed-path operation, and returns its JSON. Use this ERC implementation and mirror it for DRC:

```ts
import { resolveProject, runErc } from '@engine/server/engine';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = await request.json() as { project?: string };
    const project = resolveProject(body.project ?? 'reference');
    return Response.json(await runErc(project));
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : 'ERC failed' },
      { status: 500 },
    );
  }
}
```

- [ ] **Step 5: Add editor state and actions**

Extend `EditorState` with:

```ts
engineStatus: AsyncState<EngineStatus>;
checks: { erc: AsyncState<CheckResult>; drc: AsyncState<CheckResult> };
operation: 'erc' | 'drc' | 'schematic' | 'build' | null;
```

Add reducer actions `ENGINE_STATUS`, `CHECK_STARTED`, `CHECK_SUCCEEDED`, `CHECK_FAILED`, and `OPERATION_FINISHED`. In `EditorProvider`, load status on mount and expose `runErc`/`runDrc` functions that set running state, call `runCheck`, and store either the result or message.

- [ ] **Step 6: Wire UI**

Enable `Run ERC` and `Run DRC` in `top-bar.tsx`; add both commands to `command-palette.tsx`. In `status-bar.tsx`, replace static counts with live values. Show `Checking ERC…`/`Checking DRC…` while running, red text for errors, and warning counts when present.

- [ ] **Step 7: Verify**

Run: `npm run web:test -- engine-state`
Expected: PASS.

Run: `npm test && npm run web:test && npm run web:build`
Expected: all existing and new tests pass.

Browser: click `Tools → Run ERC`, then `Tools → Run DRC`; confirm status changes from running to `ERC 0` and `DRC 0`.

---

### Task 3: Regenerate the schematic and refresh its preview

**Files:**
- Modify: `crates/engine/src/schematic.rs`
- Modify: `crates/engine/src/main.rs`
- Create: `apps/web/src/app/api/schematic/regenerate/route.ts`
- Modify: `apps/web/src/types/editor.ts`
- Modify: `apps/web/src/components/editor/editor-provider.tsx`
- Modify: `apps/web/src/components/editor/top-bar.tsx`
- Modify: `apps/web/src/components/editor/stages/schematic-stage.tsx`
- Test: `tests/schematic.test.ts`

**Interfaces:**
- Consumes: `resolveProject`, `runErc`.
- Produces:
  - Rust CLI: `schematic-export-svg --schematic <path> --out <path>`
  - Browser action: `EditorContextValue.regenerateSchematic()`
  - Route response: `{ components, nets, erc, previewUrl }`

- [ ] **Step 1: Add a failing schematic SVG assertion**

Extend `tests/schematic.test.ts` without removing existing assertions:

```ts
const svgPath = join(out, 'reference.svg');
await builder.exportSvg(schematicPath, svgPath);
assert.ok(existsSync(svgPath), 'KiCad should export the schematic to SVG');
assert.ok(readFileSync(svgPath, 'utf8').includes('<svg'), 'SVG export should contain an SVG root');
```

Add `SchematicBuilder.exportSvg` to `src/engine/schematic.ts` using the existing client pattern.

- [ ] **Step 2: Run the schematic test and verify failure**

Run: `npm run engine:build && node --test --experimental-strip-types tests/schematic.test.ts`
Expected: FAIL because `exportSvg`/`schematic-export-svg` does not exist.

- [ ] **Step 3: Implement SVG export in Rust**

Add `SvgResult { svg_path: PathBuf }` and `export_svg` to `crates/engine/src/schematic.rs`, using `kicad-cli sch export svg -o <out> <schematic>` and verifying the output exists. Add the `SchematicExportSvg` command to `crates/engine/src/main.rs`.

- [ ] **Step 4: Implement the regeneration route**

The route runs `schematic`, then `schematic-erc`, then `schematic-export-svg` to `apps/web/public/reference/schematic.svg`. Crop the SVG page whitespace with the same viewBox replacement used by `scripts/generate-web-assets.mjs`. Return the build summary, ERC result, and `previewUrl: /reference/schematic.svg`.

- [ ] **Step 5: Wire the UI**

Enable `Update PCB from schematic` only after this task is complete; label it `Regenerate schematic` if PCB update remains separate. Add a `Regenerate schematic` command to the palette. On success, update schematic checks and increment a `previewRevision` in editor state. In `schematic-stage.tsx`, render:

```tsx
<img src={`/reference/schematic.svg?v=${previewRevision}`} alt="ATtiny85 schematic" />
```

- [ ] **Step 6: Verify**

Run: `npm test && npm run web:test && npm run web:build`
Expected: PASS.

Browser: click `Tools → Regenerate schematic`; confirm the operation completes, ERC remains zero, and the preview reloads.

---

### Task 4: Real manufacturing downloads

**Files:**
- Modify: `apps/web/package.json`
- Create: `apps/web/src/app/api/exports/[format]/route.ts`
- Create: `apps/web/src/lib/download.ts`
- Modify: `apps/web/src/components/editor/dialogs/download-dialog.tsx`
- Test: `apps/web/src/lib/__tests__/download.test.ts`

**Interfaces:**
- Consumes: `resolveProject`, `runEngine`.
- Produces:
  - `type ExportFormat = 'kicad' | 'gerbers' | 'bom' | 'cpl' | 'schematic-pdf'`
  - `downloadFile(url: string, filename: string): Promise<void>`
  - `GET /api/exports/:format?project=reference`

- [ ] **Step 1: Write failing download tests**

```ts
test('unsupported export formats are rejected', async () => {
  await expect(exportProject('../../secret', 'reference')).rejects.toThrow('Unsupported export');
});

test('browser download helper uses an object URL and revokes it', async () => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:test');
  globalThis.URL.revokeObjectURL = vi.fn();
  await downloadFile('/api/exports/gerbers', 'gerbers.zip');
  expect(click).toHaveBeenCalledOnce();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test');
});
```

- [ ] **Step 2: Run tests and verify failure**

Run: `npm run web:test -- download`
Expected: FAIL because the helper/export module does not exist.

- [ ] **Step 3: Add ZIP support**

Add `fflate` to `apps/web/package.json` and install it. Use `zipSync` from `fflate` in the export route.

- [ ] **Step 4: Implement fixed-format exports**

Implement `exportProject(format: string, projectId: string)` in a server-only module. Allow only the five formats above. Gerbers run `export-gerbers` into a fresh temporary directory and ZIP every returned file. KiCad project ZIPs the fixed schematic, PCB, project, and rule files. BOM/CPL return the existing generated CSV files. Schematic PDF runs `schematic-export-pdf` into a temporary directory. Delete temporary directories after the response body is built.

The route returns the file with `Content-Disposition: attachment; filename="<name>"` and the correct MIME type. Reject traversal/unknown formats with HTTP 400.

- [ ] **Step 5: Wire the download dialog**

Replace disabled buttons with per-format pending state. Each row calls `downloadFile`, shows `Preparing…`, and displays a red inline error on failure. Keep 3D STEP explicitly disabled with `Not available in this milestone`; do not present it as a working download.

- [ ] **Step 6: Verify**

Run: `npm run web:test -- download && npm test && npm run web:build`
Expected: PASS.

Browser: download Gerbers, KiCad project, BOM, CPL, and schematic PDF. Confirm each file opens and the Gerber ZIP contains the expected manufacturing files.

---

### Task 5: Build/route jobs with progress polling

**Files:**
- Create: `apps/web/src/lib/jobs.ts`
- Create: `apps/web/src/app/api/jobs/build/route.ts`
- Create: `apps/web/src/app/api/jobs/[id]/route.ts`
- Modify: `apps/web/src/types/editor.ts`
- Modify: `apps/web/src/components/editor/editor-provider.tsx`
- Modify: `apps/web/src/components/editor/top-bar.tsx`
- Modify: `apps/web/src/components/editor/command-palette.tsx`
- Modify: `apps/web/src/components/editor/status-bar.tsx`
- Test: `apps/web/src/lib/__tests__/jobs.test.ts`

**Interfaces:**
- Consumes: `resolveProject`, `runEngine`.
- Produces:
  - `type JobStage = 'queued' | 'building' | 'routing' | 'verifying' | 'completed' | 'failed'`
  - `interface EngineJob { id; project; stage; startedAt; finishedAt?; result?; error? }`
  - `startBuildJob(projectId: string): Promise<EngineJob>`
  - `getJob(id: string): EngineJob | null`
  - `EditorContextValue.startBuild()`

- [ ] **Step 1: Write failing job tests**

```ts
test('job ids are unique and completed jobs retain their result', async () => {
  const first = await startBuildJob('reference');
  const second = await startBuildJob('reference');
  expect(first.id).not.toBe(second.id);
  await waitForJob(first.id);
  expect(getJob(first.id)?.stage).toBe('completed');
  expect(getJob(first.id)?.result?.drc.errors).toBe(0);
});

test('unknown project ids cannot start jobs', async () => {
  await expect(startBuildJob('../private')).rejects.toThrow('Unknown project');
});
```

Use a test-only injected runner so the state-machine test does not invoke KiCad; add one real engine integration test guarded by `HUM_RUN_INTEGRATION=1`.

- [ ] **Step 2: Run tests and verify failure**

Run: `npm run web:test -- jobs`
Expected: FAIL because the job module does not exist.

- [ ] **Step 3: Implement the job store**

Store jobs in a module-level `Map` attached to `globalThis` so Next.js hot reload does not discard them. `startBuildJob` resolves the fixed project, creates an ID with `randomUUID`, sets `queued`, and starts an async task. The task updates `building` while running `build` to `artifacts/reference/unrouted.kicad_pcb`, `routing` while running `route` to `artifacts/reference/routed.kicad_pcb`, and `verifying` while running final DRC. Store the result or a bounded error message and set `finishedAt`.

- [ ] **Step 4: Add job routes**

`POST /api/jobs/build` accepts only `{ project }`, returns HTTP 202 with the job, and rejects unknown projects with 400. `GET /api/jobs/[id]` returns the job or 404. Set `export const runtime = 'nodejs'` on both.

- [ ] **Step 5: Add UI polling**

`startBuild()` creates the job and polls `GET /api/jobs/[id]` every 1000ms until `completed` or `failed`. Show the current stage in the status bar, disable duplicate starts while active, refresh DRC on success, and show a persistent red message on failure. Enable `Auto-route remaining` in Tools and add `Build and route board` to the command palette.

- [ ] **Step 6: Verify**

Run: `npm run web:test -- jobs && npm test && npm run web:build`
Expected: PASS.

Browser: start `Build and route board`, observe `building → routing → verifying → completed`, and confirm final `DRC 0`.

---

### Task 6: End-to-end verification and release evidence

**Files:**
- Modify: `README.md`
- Modify: `apps/web/README.md`
- Create: `artifacts/editor-integration/desktop.png`
- Create: `artifacts/editor-integration/downloads.png`
- Create: `artifacts/editor-integration/build-job.png`

**Interfaces:**
- Consumes: all routes and UI actions from Tasks 1–5.
- Produces: documented verification evidence and a release-ready integration milestone.

- [ ] **Step 1: Run the complete automated suite**

Run:

```bash
npm test
npm run web:test
npm run web:build
npm audit --omit=dev
```

Expected: all tests pass, build succeeds, and no known vulnerabilities are reported.

- [ ] **Step 2: Verify the live editor**

Start `npm run web:dev`, open `/editor/reference` in the authenticated browser, and exercise:

1. Initial engine status loads without console errors.
2. Tools → Run ERC returns zero errors.
3. Tools → Run DRC returns zero errors and zero unconnected.
4. Regenerate schematic completes and refreshes the preview.
5. All five supported downloads produce valid files.
6. Build and route progresses through every stage and ends at DRC zero.
7. A forced API failure shows a visible error and recovers on the next action.
8. The 430px layout remains usable with no horizontal overflow.

- [ ] **Step 3: Capture evidence**

Save screenshots under `artifacts/editor-integration/` and record the tested KiCad/engine versions, date, and results in both READMEs.

- [ ] **Step 4: Update Linear**

Mark Tasks 1–6 Done only after their verification evidence exists. Add a comment to the parent issue with test/build/browser results and any remaining follow-ups.

---

## Self-Review

- The plan preserves existing tests and adds explicit new coverage for the server gateway, checks, downloads, and jobs.
- Browser input is limited to an allowlisted project ID and fixed operation names.
- Long-running work is isolated behind jobs; short checks remain request/response.
- Every previously disabled engine action in this milestone is either implemented or explicitly labeled unavailable.
- LLM/Inky model execution remains a separate follow-up and is not partially stubbed here.
