import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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
      plan: existsSync(/* turbopackIgnore: true */ project.planPath),
      schematic: existsSync(/* turbopackIgnore: true */ project.schematicPath),
      pcb: existsSync(/* turbopackIgnore: true */ project.pcbPath),
    },
  };
}

export function runErc(project: ProjectWorkspace) {
  return runEngine<ErcResult>(['schematic-erc', '--schematic', project.schematicPath]);
}

export function runDrc(project: ProjectWorkspace) {
  return runEngine<DrcResult>(['drc', '--pcb', project.pcbPath]);
}

export async function regeneratePcbPreview(project: ProjectWorkspace, pcbPath = project.pcbPath): Promise<void> {
  const previewDir = join(repoRoot, 'apps', 'web', 'public', 'reference');
  await runEngine<{ svgPath: string }>([
    'pcb-export-svg',
    '--pcb',
    pcbPath,
    '--out',
    join(previewDir, 'pcb-front.svg'),
    '--layers',
    'F.Cu,F.SilkS,F.Mask',
  ]);
  await runEngine<{ svgPath: string }>([
    'pcb-export-svg',
    '--pcb',
    pcbPath,
    '--out',
    join(previewDir, 'pcb-back.svg'),
    '--layers',
    'B.Cu,B.SilkS,B.Mask',
    '--mirror',
  ]);
}

export async function regenerateSchematic(project: ProjectWorkspace): Promise<SchematicRegenerationResult> {
  const build = await runEngine<{ components: number; nets: number }>([
    'schematic',
    '--plan',
    project.planPath,
    '--out',
    project.schematicPath,
  ]);
  const erc = await runErc(project);
  const previewPath = join(repoRoot, 'apps', 'web', 'public', 'reference', 'schematic.svg');
  await runEngine<{ svgPath: string }>([
    'schematic-export-svg',
    '--schematic',
    project.schematicPath,
    '--out',
    previewPath,
  ]);
  const svg = readFileSync(/* turbopackIgnore: true */ previewPath, 'utf8');
  const cropped = svg.replace(
    /width="[^"]+" height="[^"]+" viewBox="[^"]+"/,
    'width="160mm" height="110mm" viewBox="20 15 160 110"',
  );
  writeFileSync(/* turbopackIgnore: true */ previewPath, cropped);
  return {
    components: build.components,
    nets: build.nets,
    erc,
    previewUrl: `/reference/schematic.svg?v=${Date.now()}`,
  };
}
