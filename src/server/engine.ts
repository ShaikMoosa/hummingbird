import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { engineBinary, repoRoot, runEngine } from '../engine/client.ts';
import { HttpError, UnknownProjectError } from './errors.ts';
import { withProjectLock, writeFileAtomic } from './locks.ts';
import { cropSvgToDrawing } from './svg.ts';

export type ProjectId = 'reference';

export interface ProjectWorkspace {
  id: ProjectId;
  planPath: string;
  schematicPath: string;
  pcbPath: string;
  outputDir: string;
}

export interface EngineViolation {
  type: string;
  severity: string;
  description: string;
}

export interface ErcResult {
  errors: number;
  warnings: number;
  violations: EngineViolation[];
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

export interface SchematicRegenerationResult {
  components: number;
  nets: number;
  erc: ErcResult;
  previewUrl: string;
}

const PREVIEW_TYPES = new Map([
  ['schematic.svg', 'image/svg+xml'],
  ['pcb-front.svg', 'image/svg+xml'],
  ['pcb-back.svg', 'image/svg+xml'],
  ['board.glb', 'model/gltf-binary'],
]);

export function workspaceRoot(): string {
  const testRoot = process.env.HUM_TEST_WORKSPACE;
  if (testRoot && isAbsolute(testRoot)) return testRoot;
  const root = process.env.HUM_WORKSPACE_DIR;
  if (root && !isAbsolute(root)) throw new Error('HUM_WORKSPACE_DIR must be an absolute path');
  return root || join(repoRoot, '.hummingpcb');
}

export function resolveProject(id: string): ProjectWorkspace {
  if (id !== 'reference') throw new UnknownProjectError(id);
  const root = workspaceRoot();
  const initialized = join(root, '.reference-ready');
  if (!existsSync(/* turbopackIgnore: true */ initialized)) {
    const seeds = [
      join('fixtures', 'reference-plan.json'),
      ...['design.kicad_sch', 'routed.kicad_pcb', 'routed.kicad_pro'].map((name) => join('artifacts', id, name)),
      ...[...PREVIEW_TYPES.keys()].map((name) => join('apps', 'web', 'public', id, name)),
    ];
    // Seeding finishes before any async operation uses the workspace; missing outputs are never reseeded later.
    for (const path of seeds) {
      const target = join(root, path);
      if (existsSync(/* turbopackIgnore: true */ target)) continue;
      mkdirSync(/* turbopackIgnore: true */ dirname(target), { recursive: true });
      writeFileSync(/* turbopackIgnore: true */ target, readFileSync(/* turbopackIgnore: true */ join(repoRoot, path)), { flag: 'wx', mode: 0o600 });
    }
    writeFileAtomic(initialized, 'ready\n');
  }
  return {
    id,
    planPath: join(root, 'fixtures', 'reference-plan.json'),
    schematicPath: join(root, 'artifacts', 'reference', 'design.kicad_sch'),
    pcbPath: join(root, 'artifacts', 'reference', 'routed.kicad_pcb'),
    outputDir: join(root, 'artifacts', 'reference'),
  };
}

export async function getEngineStatus(id: string): Promise<EngineStatus> {
  const project = resolveProject(id);
  return withProjectLock(project.id, () => getEngineStatusUnlocked(project));
}

async function getEngineStatusUnlocked(project: ProjectWorkspace): Promise<EngineStatus> {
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
      plan: existsSync(/* turbopackIgnore: true */ project.planPath),
      schematic: existsSync(/* turbopackIgnore: true */ project.schematicPath),
      pcb: existsSync(/* turbopackIgnore: true */ project.pcbPath),
    },
  };
}

export function runErc(project: ProjectWorkspace) {
  return withProjectLock(project.id, () => runEngine<ErcResult>(['schematic-erc', '--schematic', project.schematicPath]));
}

export function runDrc(project: ProjectWorkspace) {
  return withProjectLock(project.id, () => runEngine<DrcResult>(['drc', '--pcb', project.pcbPath]));
}

export async function readPreview(projectId: string, name: string) {
  const contentType = PREVIEW_TYPES.get(name);
  if (!contentType) throw new HttpError(404, 'Unknown preview');
  const project = resolveProject(projectId);
  const path = join(workspaceRoot(), 'apps', 'web', 'public', project.id, name);
  return withProjectLock(project.id, async () => ({
    body: readFileSync(/* turbopackIgnore: true */ path),
    contentType,
  }));
}

const PCB_PREVIEWS = [
  { name: 'pcb-front.svg', layers: 'F.Cu,F.SilkS,F.Mask', mirror: false },
  { name: 'pcb-back.svg', layers: 'B.Cu,B.SilkS,B.Mask', mirror: true },
] as const;

/**
 * Render the front and back previews of `pcbPath` into `stagingDir`, without touching the published ones.
 * `signal` kills the export when the job that asked for it is cancelled.
 */
export async function renderPcbPreviews(pcbPath: string, stagingDir: string, signal?: AbortSignal): Promise<void> {
  for (const preview of PCB_PREVIEWS) {
    await runEngine<{ svgPath: string }>([
      'pcb-export-svg',
      '--pcb',
      pcbPath,
      '--out',
      join(/* turbopackIgnore: true */ stagingDir, preview.name),
      '--layers',
      preview.layers,
      ...(preview.mirror ? ['--mirror'] : []),
    ], { signal });
  }
}

/** Move previews rendered by `renderPcbPreviews` over the published ones. Each rename replaces one file whole. */
export function publishPcbPreviews(stagingDir: string): void {
  const previewDir = join(workspaceRoot(), 'apps', 'web', 'public', 'reference');
  // The exporter used to write here directly and created the folder; a rename needs it to exist already.
  mkdirSync(/* turbopackIgnore: true */ previewDir, { recursive: true });
  for (const preview of PCB_PREVIEWS) {
    renameSync(/* turbopackIgnore: true */ join(/* turbopackIgnore: true */ stagingDir, preview.name), join(previewDir, preview.name));
  }
}

export function regenerateSchematic(project: ProjectWorkspace): Promise<SchematicRegenerationResult> {
  return withProjectLock(project.id, () => regenerateSchematicUnlocked(project));
}

async function regenerateSchematicUnlocked(project: ProjectWorkspace): Promise<SchematicRegenerationResult> {
  const build = await runEngine<{ components: number; nets: number }>([
    'schematic',
    '--plan',
    project.planPath,
    '--out',
    project.schematicPath,
  ]);
  const erc = await runErc(project);
  const previewPath = join(workspaceRoot(), 'apps', 'web', 'public', 'reference', 'schematic.svg');
  await runEngine<{ svgPath: string }>([
    'schematic-export-svg',
    '--schematic',
    project.schematicPath,
    '--out',
    previewPath,
  ]);
  const svg = readFileSync(/* turbopackIgnore: true */ previewPath, 'utf8');
  writeFileAtomic(previewPath, cropSvgToDrawing(svg));
  return {
    components: build.components,
    nets: build.nets,
    erc,
    previewUrl: `/api/previews/schematic.svg?project=${project.id}&v=${Date.now()}`,
  };
}
