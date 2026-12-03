import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from '../../engine/client.ts';
import { PartsCatalog } from '../../engine/parts.ts';
import {
  getEngineStatus,
  regenerateSchematic,
  resolveProject,
  runDrc,
  runErc,
  type ProjectWorkspace,
} from '../engine.ts';
import { startBuildJob } from '../jobs.ts';

export type PlanEdit =
  | { op: 'set_value'; ref: string; value: string }
  | { op: 'set_position'; ref: string; x: number; y: number }
  | { op: 'add_component'; ref: string; value: string }
  | { op: 'remove_component'; ref: string }
  | { op: 'add_net'; name: string }
  | { op: 'rename_net'; from: string; to: string }
  | { op: 'set_board'; width: number; height: number };

export interface ToolSpec {
  name: string;
  description: string;
  write: boolean;
}

export const TOOL_SPECS: ToolSpec[] = [
  { name: 'engine_status', description: 'Read engine/KiCad/project readiness.', write: false },
  { name: 'parts_search', description: 'Search the LCSC parts catalog.', write: false },
  { name: 'plan_read', description: 'Read the current design plan.', write: false },
  { name: 'plan_propose', description: 'Propose validated plan edits; requires approval.', write: true },
  { name: 'schematic_regenerate', description: 'Rebuild schematic and refresh preview; requires approval.', write: true },
  { name: 'run_erc', description: 'Run schematic ERC.', write: false },
  { name: 'run_drc', description: 'Run PCB DRC.', write: false },
  { name: 'build_route', description: 'Start a build/route/verify job; requires approval.', write: true },
  { name: 'export', description: 'Export manufacturing files; requires approval.', write: true },
];

const EXPORT_FORMATS = ['kicad', 'gerbers', 'bom', 'cpl', 'schematic-pdf'];
const NO_ARG_TOOLS = ['engine_status', 'plan_read', 'schematic_regenerate', 'run_erc', 'run_drc', 'build_route'];

export function isWrite(name: string): boolean {
  return TOOL_SPECS.find((t) => t.name === name)?.write ?? false;
}

interface Plan {
  name: string;
  board: { width: number; height: number; layers: number };
  nets: string[];
  components: { ref: string; value: string; [key: string]: unknown }[];
}

export function readPlan(project: ProjectWorkspace): Plan {
  return JSON.parse(readFileSync(project.planPath, 'utf8')) as Plan;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_+-]+$/.test(value);
}

function isBoundedString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 64;
}

// Board outlines are capped at 200 mm by set_board, so placements must stay inside that frame.
function isBoardCoordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 200;
}

function validateEdit(edit: unknown, plan: Plan): string | null {
  if (!edit || typeof edit !== 'object') return 'edit must be an object';
  const e = edit as Record<string, unknown>;
  const refs = new Set(plan.components.map((c) => c.ref));
  const nets = new Set(plan.nets);
  switch (e.op) {
    case 'set_value':
      if (!isIdentifier(e.ref) || !refs.has(e.ref)) return 'set_value ref must exist';
      if (!isBoundedString(e.value)) return 'set_value value must be a short non-empty string';
      if (Object.keys(e).some((k) => !['op', 'ref', 'value'].includes(k))) return 'set_value has unexpected fields';
      return null;
    case 'set_position':
      if (!isIdentifier(e.ref) || !refs.has(e.ref)) return 'set_position ref must exist';
      if (!isBoardCoordinate(e.x) || !isBoardCoordinate(e.y)) return 'set_position x/y must be coordinates within the board';
      if (Object.keys(e).some((k) => !['op', 'ref', 'x', 'y'].includes(k))) return 'set_position has unexpected fields';
      return null;
    case 'add_component':
      if (!isIdentifier(e.ref) || refs.has(e.ref)) return 'add_component ref must be new';
      if (!isBoundedString(e.value)) return 'add_component value must be a short non-empty string';
      if (Object.keys(e).some((k) => !['op', 'ref', 'value'].includes(k))) return 'add_component has unexpected fields';
      return null;
    case 'remove_component':
      if (!isIdentifier(e.ref) || !refs.has(e.ref)) return 'remove_component ref must exist';
      if (Object.keys(e).some((k) => !['op', 'ref'].includes(k))) return 'remove_component has unexpected fields';
      return null;
    case 'add_net':
      if (!isIdentifier(e.name) || nets.has(e.name)) return 'add_net name must be new';
      if (Object.keys(e).some((k) => !['op', 'name'].includes(k))) return 'add_net has unexpected fields';
      return null;
    case 'rename_net':
      if (!isIdentifier(e.from) || !nets.has(e.from)) return 'rename_net from must exist';
      if (!isIdentifier(e.to) || nets.has(e.to)) return 'rename_net to must be new';
      if (Object.keys(e).some((k) => !['op', 'from', 'to'].includes(k))) return 'rename_net has unexpected fields';
      return null;
    case 'set_board':
      if (typeof e.width !== 'number' || typeof e.height !== 'number') return 'set_board width/height must be numbers';
      if (e.width <= 0 || e.height <= 0 || e.width > 200 || e.height > 200) return 'set_board dimensions out of range';
      if (Object.keys(e).some((k) => !['op', 'width', 'height'].includes(k))) return 'set_board has unexpected fields';
      return null;
    default:
      return `unsupported edit op: ${String(e.op)}`;
  }
}

export type ValidationResult = { ok: true; args: Record<string, unknown> } | { ok: false; error: string };

export const MAX_PROPOSAL_EDITS = 50;
export const MAX_PARTS_QUERY_CHARS = 200;

export function validatePlanEdits(edits: unknown[], project: ProjectWorkspace): string | null {
  const plan = readPlan(project);
  for (const edit of edits) {
    const error = validateEdit(edit, plan);
    if (error) return error;
  }
  return null;
}

// A proposal is validated when it is made and applied later, so the plan is checked again at apply time.
export function backupPlan(project: ProjectWorkspace): () => void {
  const snapshot = readFileSync(project.planPath, 'utf8');
  return () => writeFileSync(project.planPath, snapshot);
}

export function validateToolCall(name: string, args: unknown, projectId = 'reference'): ValidationResult {
  const spec = TOOL_SPECS.find((t) => t.name === name);
  if (!spec) return { ok: false, error: `unknown tool: ${name}` };
  if (!args || typeof args !== 'object') return { ok: false, error: 'args must be an object' };
  const a = args as Record<string, unknown>;
  if (NO_ARG_TOOLS.includes(name)) {
    if (Object.keys(a).length > 0) return { ok: false, error: `${name} takes no arguments` };
    return { ok: true, args: {} };
  }
  if (name === 'parts_search') {
    if (typeof a.query !== 'string') return { ok: false, error: 'parts_search query must be a string' };
    if (a.query.length > MAX_PARTS_QUERY_CHARS) return { ok: false, error: `parts_search query is at most ${MAX_PARTS_QUERY_CHARS} characters` };
    if (a.limit !== undefined && (typeof a.limit !== 'number' || a.limit > 50 || a.limit < 1)) return { ok: false, error: 'parts_search limit must be 1..50' };
    if (Object.keys(a).some((k) => !['query', 'limit'].includes(k))) return { ok: false, error: 'parts_search has unexpected fields' };
    return { ok: true, args: a };
  }
  if (name === 'export') {
    if (typeof a.format !== 'string' || !EXPORT_FORMATS.includes(a.format)) return { ok: false, error: 'export format not allowed' };
    if (Object.keys(a).some((k) => k !== 'format')) return { ok: false, error: 'export has unexpected fields' };
    return { ok: true, args: a };
  }
  if (name === 'plan_propose') {
    if (!Array.isArray(a.edits) || a.edits.length === 0) return { ok: false, error: 'plan_propose edits must be a non-empty array' };
    if (a.edits.length > MAX_PROPOSAL_EDITS) return { ok: false, error: `plan_propose accepts at most ${MAX_PROPOSAL_EDITS} edits` };
    if (Object.keys(a).some((k) => k !== 'edits')) return { ok: false, error: 'plan_propose has unexpected fields' };
    const plan = readPlan(resolveProject(projectId));
    for (const edit of a.edits) {
      const error = validateEdit(edit, plan);
      if (error) return { ok: false, error };
    }
    return { ok: true, args: a };
  }
  return { ok: false, error: `unhandled tool: ${name}` };
}

export interface PlanProposal {
  id: string;
  tool: string;
  edits: PlanEdit[];
  summary: string;
}

export function newProposalId(): string {
  return `prop-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function buildPlanProposal(edits: PlanEdit[]): PlanProposal {
  const summary = edits
    .map((e) => {
      switch (e.op) {
        case 'set_value': return `${e.ref} value → ${e.value}`;
        case 'set_position': return `${e.ref} position → (${e.x}, ${e.y})`;
        case 'add_component': return `add ${e.ref} (${e.value})`;
        case 'remove_component': return `remove ${e.ref}`;
        case 'add_net': return `add net ${e.name}`;
        case 'rename_net': return `net ${e.from} → ${e.to}`;
        case 'set_board': return `board → ${e.width}×${e.height} mm`;
      }
    })
    .join('; ');
  return { id: newProposalId(), tool: 'plan_propose', edits, summary };
}

export function applyPlanEdits(edits: PlanEdit[], project: ProjectWorkspace): void {
  const plan = readPlan(project);
  for (const edit of edits) {
    switch (edit.op) {
      case 'set_value': {
        const component = plan.components.find((c) => c.ref === edit.ref);
        if (component) component.value = edit.value;
        break;
      }
      case 'set_position': {
        const component = plan.components.find((c) => c.ref === edit.ref);
        if (component) { component.x = edit.x; component.y = edit.y; }
        break;
      }
      case 'add_component':
        plan.components.push({ ref: edit.ref, value: edit.value, footprint: 'Resistor_SMD:R_0603_1608Metric', x: 5, y: 5, rotation: 0, type: 'smd', pads: [] });
        break;
      case 'remove_component':
        plan.components = plan.components.filter((c) => c.ref !== edit.ref);
        break;
      case 'add_net':
        plan.nets.push(edit.name);
        break;
      case 'rename_net':
        plan.nets = plan.nets.map((n) => (n === edit.from ? edit.to : n));
        for (const component of plan.components) {
          const pads = component.pads as { net?: string }[] | undefined;
          if (pads) for (const pad of pads) if (pad.net === edit.from) pad.net = edit.to;
        }
        break;
      case 'set_board':
        plan.board.width = edit.width;
        plan.board.height = edit.height;
        break;
    }
  }
  writeFileSync(project.planPath, `${JSON.stringify(plan, null, 2)}\n`);
}

export async function executeReadTool(name: string, args: Record<string, unknown>, project: ProjectWorkspace): Promise<unknown> {
  switch (name) {
    case 'engine_status': return getEngineStatus(project.id);
    case 'parts_search': {
      const catalog = await PartsCatalog.fromFile(join(repoRoot, 'fixtures', 'parts.json'));
      return catalog.search(String(args.query), typeof args.limit === 'number' ? args.limit : 20);
    }
    case 'plan_read': return readPlan(project);
    case 'run_erc': return runErc(project);
    case 'run_drc': return runDrc(project);
    default: throw new Error(`not a read tool: ${name}`);
  }
}

export async function executeWriteTool(name: string, args: Record<string, unknown>, project: ProjectWorkspace): Promise<unknown> {
  switch (name) {
    case 'schematic_regenerate': return regenerateSchematic(project);
    case 'build_route': return startBuildJob(project.id);
    case 'export': return { format: args.format, url: `/api/exports/${args.format}?project=${project.id}` };
    default: throw new Error(`not a write tool: ${name}`);
  }
}