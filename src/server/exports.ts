import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { repoRoot, runEngine } from '../engine/client.ts';
import { resolveProject } from './engine.ts';
import { HttpError } from './errors.ts';

export type ExportFormat = 'kicad' | 'gerbers' | 'bom' | 'cpl' | 'schematic-pdf';

interface PlanPad {
  number: string;
  net: string;
}

interface PlanComponent {
  ref: string;
  value: string;
  footprint: string;
  x: number;
  y: number;
  rotation: number;
  type: string;
  side?: 'Top' | 'Bottom';
  pads: PlanPad[];
}

interface Plan {
  name: string;
  board: { width: number; height: number; layers: number };
  nets: string[];
  components: PlanComponent[];
}

interface CatalogPart {
  mpn: string;
  lcscId: string;
  footprint: string;
  value: string;
}

export interface ExportResult {
  body: Uint8Array;
  filename: string;
  contentType: string;
}

const formats: ExportFormat[] = ['kicad', 'gerbers', 'bom', 'cpl', 'schematic-pdf'];

function csvCell(value: unknown) {
  const text = String(value ?? '');
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return /[",\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

function csvRows(rows: unknown[][]) {
  return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}

export function buildBom(plan: Plan, catalog: CatalogPart[]) {
  const byMpn = new Map(catalog.map((part) => [part.mpn, part]));
  const byValueFootprint = new Map(catalog.map((part) => [`${part.value}\u0000${part.footprint}`, part]));
  const byFootprint = new Map(catalog.map((part) => [part.footprint, part]));
  const rows: unknown[][] = [['Reference', 'Value', 'MPN', 'LCSC ID', 'Footprint', 'Quantity']];
  for (const component of plan.components) {
    const part = byValueFootprint.get(`${component.value}\u0000${component.footprint}`)
      ?? byMpn.get(component.value)
      ?? byFootprint.get(component.footprint);
    rows.push([
      component.ref,
      component.value,
      part?.mpn ?? '',
      part?.lcscId ?? '',
      component.footprint,
      1,
    ]);
  }
  return csvRows(rows);
}

export function buildCpl(plan: Plan) {
  const rows: unknown[][] = [['Designator', 'Value', 'Footprint', 'MidX', 'MidY', 'Rotation', 'Layer']];
  for (const component of plan.components) {
    rows.push([
      component.ref,
      component.value,
      component.footprint,
      component.x.toFixed(3),
      component.y.toFixed(3),
      component.rotation,
      component.side ?? 'Top',
    ]);
  }
  return csvRows(rows);
}

function readPlan(projectId: string) {
  const project = resolveProject(projectId);
  return {
    project,
    plan: JSON.parse(readFileSync(/* turbopackIgnore: true */ project.planPath, 'utf8')) as Plan,
    catalog: JSON.parse(readFileSync(/* turbopackIgnore: true */ join(repoRoot, 'fixtures', 'parts.json'), 'utf8')) as CatalogPart[],
  };
}

function filesFromDirectory(directory: string) {
  return Object.fromEntries(
    readdirSync(/* turbopackIgnore: true */ directory, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => [entry.name, readFileSync(/* turbopackIgnore: true */ join(directory, entry.name))]),
  );
}

export async function exportProject(format: string, projectId: string): Promise<ExportResult> {
  if (!formats.includes(format as ExportFormat)) throw new HttpError(400, `Unsupported export: ${format.slice(0, 32)}`);
  const { project, plan, catalog } = readPlan(projectId);

  if (format === 'bom') {
    return {
      body: strToU8(buildBom(plan, catalog)),
      filename: 'reference-bom.csv',
      contentType: 'text/csv; charset=utf-8',
    };
  }

  if (format === 'cpl') {
    return {
      body: strToU8(buildCpl(plan)),
      filename: 'reference-cpl.csv',
      contentType: 'text/csv; charset=utf-8',
    };
  }

  if (format === 'kicad') {
    const files = Object.fromEntries(
      ['design.kicad_sch', 'routed.kicad_pcb', 'routed.kicad_pro']
        .map((name) => [name, readFileSync(/* turbopackIgnore: true */ join(/* turbopackIgnore: true */ project.outputDir, name))]),
    );
    files['reference-plan.json'] = readFileSync(/* turbopackIgnore: true */ project.planPath);
    return {
      body: zipSync(files),
      filename: 'reference-kicad.zip',
      contentType: 'application/zip',
    };
  }

  const temp = mkdtempSync(join(tmpdir(), 'humming-export-'));
  try {
    if (format === 'schematic-pdf') {
      const pdfPath = join(temp, 'reference.pdf');
      await runEngine(['schematic-export-pdf', '--schematic', project.schematicPath, '--out', pdfPath]);
      return {
        body: readFileSync(/* turbopackIgnore: true */ pdfPath),
        filename: 'reference-schematic.pdf',
        contentType: 'application/pdf',
      };
    }

    const gerberDir = join(temp, 'gerbers');
    const drillDir = join(temp, 'drill');
    await runEngine(['export-gerbers', '--pcb', project.pcbPath, '--out', gerberDir]);
    await runEngine(['export-drill', '--pcb', project.pcbPath, '--out', drillDir]);
    const files = { ...filesFromDirectory(gerberDir), ...filesFromDirectory(drillDir) } as Record<string, Uint8Array>;
    if (!Object.keys(files).some((name) => name.toLowerCase().endsWith('.drl'))) {
      throw new Error('Drill export produced no Excellon file');
    }
    files['bom.csv'] = strToU8(buildBom(plan, catalog));
    files['cpl.csv'] = strToU8(buildCpl(plan));
    files['manufacturing-manifest.json'] = strToU8(JSON.stringify({
      project: project.id,
      name: plan.name,
      board: plan.board,
      components: plan.components.length,
      nets: plan.nets.length,
      generatedAt: new Date().toISOString(),
      files: Object.keys(files).sort(),
    }, null, 2));
    return {
      body: zipSync(files),
      filename: 'reference-manufacturing.zip',
      contentType: 'application/zip',
    };
  } finally {
    rmSync(/* turbopackIgnore: true */ temp, { recursive: true, force: true });
  }
}
