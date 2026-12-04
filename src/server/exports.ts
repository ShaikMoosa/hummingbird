import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { repoRoot, runEngine } from '../engine/client.ts';
import { resolveProject } from './engine.ts';
import { HttpError } from './errors.ts';
import { withProjectLock } from './locks.ts';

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
  /** Problems the file cannot show for itself, such as a BOM line with no catalog part. */
  warnings: string[];
}

export interface BomExport {
  csv: string;
  warnings: string[];
}

const formats: ExportFormat[] = ['kicad', 'gerbers', 'bom', 'cpl', 'schematic-pdf'];

function csvCell(value: unknown) {
  const text = String(value ?? '');
  // A spreadsheet runs a cell starting with = + - @ as a formula, so text cells get a leading quote. A plain
  // number is left alone: CPL coordinates are negative, and '-6.000 would break the file for an assembler.
  const formula = /^[=+\-@]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text);
  const safe = formula ? `'${text}` : text;
  return /[",\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

function csvRows(rows: unknown[][]) {
  return rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n';
}

/** Designators in reading order: R2 before R10. */
function compareRefs(a: string, b: string) {
  return a.localeCompare(b, 'en', { numeric: true });
}

/**
 * The BOM, one row per distinct part with its designators joined. A component is matched to a catalog part
 * only by value and footprint together, or by its value being the part's MPN. There is no footprint-only
 * fallback: it would give every unmatched 0603 part the first 0603 part's LCSC number and order the wrong
 * component. An unmatched component keeps blank MPN and LCSC fields and adds a warning.
 */
export function buildBom(plan: Plan, catalog: CatalogPart[]): BomExport {
  const byMpn = new Map(catalog.map((part) => [part.mpn, part]));
  const byValueFootprint = new Map(catalog.map((part) => [`${part.value}\u0000${part.footprint}`, part]));
  const groups = new Map<string, { refs: string[]; value: string; mpn: string; lcscId: string; footprint: string }>();
  const warnings: string[] = [];
  for (const component of plan.components) {
    const part = byValueFootprint.get(`${component.value}\u0000${component.footprint}`)
      ?? byMpn.get(component.value);
    if (!part) {
      warnings.push(`${component.ref} (${component.value}, ${component.footprint}) has no catalog part; MPN and LCSC ID are blank`);
    }
    const row = { value: component.value, mpn: part?.mpn ?? '', lcscId: part?.lcscId ?? '', footprint: component.footprint };
    const key = [row.value, row.mpn, row.lcscId, row.footprint].join('\u0000');
    const group = groups.get(key) ?? { ...row, refs: [] };
    group.refs.push(component.ref);
    groups.set(key, group);
  }
  const rows = [...groups.values()]
    .map((group) => ({ ...group, refs: group.refs.sort(compareRefs) }))
    .sort((a, b) => compareRefs(a.refs[0]!, b.refs[0]!))
    .map((group) => [group.refs.join(' '), group.value, group.mpn, group.lcscId, group.footprint, group.refs.length]);
  return {
    csv: csvRows([['Reference', 'Value', 'MPN', 'LCSC ID', 'Footprint', 'Quantity'], ...rows]),
    warnings: warnings.sort(compareRefs),
  };
}

/** One footprint as KiCad's position file reports it: board coordinates in mm, KiCad's Y-up sign. */
export interface BoardPosition {
  ref: string;
  value: string;
  footprint: string;
  x: string;
  y: string;
  rotation: string;
  side: 'Top' | 'Bottom';
}

/** Split one CSV line, honouring double-quoted fields and their "" escapes. */
function csvFields(line: string): string[] {
  const fields: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      fields.push(field);
      field = '';
    } else {
      field += char;
    }
  }
  fields.push(field);
  return fields;
}

/** Parse `kicad-cli pcb export pos --format csv --units mm` output (Ref,Val,Package,PosX,PosY,Rot,Side). */
export function parsePositions(csv: string): BoardPosition[] {
  const [header, ...lines] = csv.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const columns = csvFields(header ?? '');
  const expected = ['Ref', 'Val', 'Package', 'PosX', 'PosY', 'Rot', 'Side'];
  if (expected.some((name, index) => columns[index] !== name)) {
    throw new Error(`Unexpected KiCad position file header: ${header}`);
  }
  return lines.map((line) => {
    const [ref, value, footprint, x, y, rotation, side] = csvFields(line);
    return {
      ref: ref ?? '',
      value: value ?? '',
      footprint: footprint ?? '',
      x: Number(x).toFixed(3),
      y: Number(y).toFixed(3),
      rotation: String(Number(rotation)),
      side: side?.toLowerCase() === 'bottom' ? 'Bottom' : 'Top',
    };
  });
}

/**
 * The pick-and-place file, from the footprint positions of the routed board (KiCad's own position export),
 * so it matches the Gerbers even when the builder moved or rotated a part. Coordinates keep KiCad's
 * position-file convention: mm from the board origin, Y up, rotation in degrees.
 */
export function buildCpl(positions: BoardPosition[]) {
  const rows: unknown[][] = [['Designator', 'Value', 'Footprint', 'MidX', 'MidY', 'Rotation', 'Layer']];
  for (const position of [...positions].sort((a, b) => a.ref.localeCompare(b.ref, 'en', { numeric: true }))) {
    rows.push([position.ref, position.value, position.footprint, position.x, position.y, position.rotation, position.side]);
  }
  return csvRows(rows);
}

async function boardCpl(pcbPath: string, directory: string) {
  const posPath = join(directory, 'positions.csv');
  await runEngine(['export-pos', '--pcb', pcbPath, '--out', posPath]);
  return buildCpl(parsePositions(readFileSync(/* turbopackIgnore: true */ posPath, 'utf8')));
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
  const project = resolveProject(projectId);
  return withProjectLock(project.id, () => exportProjectUnlocked(format as ExportFormat, project.id));
}

async function exportProjectUnlocked(format: ExportFormat, projectId: string): Promise<ExportResult> {
  const { project, plan, catalog } = readPlan(projectId);

  if (format === 'bom') {
    const bom = buildBom(plan, catalog);
    return {
      body: strToU8(bom.csv),
      filename: 'reference-bom.csv',
      contentType: 'text/csv; charset=utf-8',
      warnings: bom.warnings,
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
      warnings: [],
    };
  }

  const temp = mkdtempSync(join(tmpdir(), 'humming-export-'));
  try {
    if (format === 'cpl') {
      return {
        body: strToU8(await boardCpl(project.pcbPath, temp)),
        filename: 'reference-cpl.csv',
        contentType: 'text/csv; charset=utf-8',
        warnings: [],
      };
    }

    if (format === 'schematic-pdf') {
      const pdfPath = join(temp, 'reference.pdf');
      await runEngine(['schematic-export-pdf', '--schematic', project.schematicPath, '--out', pdfPath]);
      return {
        body: readFileSync(/* turbopackIgnore: true */ pdfPath),
        filename: 'reference-schematic.pdf',
        contentType: 'application/pdf',
        warnings: [],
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
    const bom = buildBom(plan, catalog);
    files['bom.csv'] = strToU8(bom.csv);
    files['cpl.csv'] = strToU8(await boardCpl(project.pcbPath, temp));
    if (bom.warnings.length > 0) {
      files['WARNINGS.txt'] = strToU8(`${bom.warnings.join('\n')}\n`);
    }
    files['manufacturing-manifest.json'] = strToU8(JSON.stringify({
      project: project.id,
      name: plan.name,
      board: plan.board,
      components: plan.components.length,
      nets: plan.nets.length,
      generatedAt: new Date().toISOString(),
      warnings: bom.warnings,
      files: [...Object.keys(files), 'manufacturing-manifest.json'].sort(),
    }, null, 2));
    return {
      body: zipSync(files),
      filename: 'reference-manufacturing.zip',
      contentType: 'application/zip',
      warnings: bom.warnings,
    };
  } finally {
    rmSync(/* turbopackIgnore: true */ temp, { recursive: true, force: true });
  }
}
