import { readFileSync } from 'node:fs';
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
import { withProjectLock, writeFileAtomic } from '../locks.ts';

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
  parameters: ToolSchema;
}

/** The subset of JSON Schema the adapters pass through verbatim, so the model sees what the validator enforces. */
export interface ToolSchema {
  type: 'object';
  properties: Record<string, Record<string, unknown>>;
  required?: string[];
  additionalProperties: false;
}

const IDENTIFIER_PATTERN = /^[A-Za-z0-9_+-]+$/;
export const MAX_PLAN_REF = 32;
const MAX_PLAN_TEXT = 64;
const MAX_BOARD_MM = 200;

/** Declared before the specs that advertise them, so a schema can never quote a bound the validator has not set. */
export const MAX_PROPOSAL_EDITS = 50;
export const MAX_PARTS_QUERY_CHARS = 200;
export const MAX_PARTS_LIMIT = 50;
const EXPORT_FORMATS = ['kicad', 'gerbers', 'bom', 'cpl', 'schematic-pdf'];
const NO_ARG_TOOLS = ['engine_status', 'plan_read', 'schematic_regenerate', 'run_erc', 'run_drc', 'build_route'];

function noArgs(): ToolSchema {
  return { type: 'object', properties: {}, required: [], additionalProperties: false };
}

const refField = (description: string): Record<string, unknown> => ({
  type: 'string',
  pattern: IDENTIFIER_PATTERN.source,
  maxLength: MAX_PLAN_REF,
  description,
});
const textField: Record<string, unknown> = { type: 'string', minLength: 1, maxLength: MAX_PLAN_TEXT };
const coordField: Record<string, unknown> = { type: 'number', minimum: 0, maximum: MAX_BOARD_MM };
const sizeField: Record<string, unknown> = { type: 'number', exclusiveMinimum: 0, maximum: MAX_BOARD_MM };

/**
 * One table owns the fields each plan edit accepts. `checkPlanEdit` rejects anything outside it and the
 * advertised schema lists exactly it, so a new op cannot be validated without also being described.
 */
export const PLAN_EDIT_KEYS: Record<PlanEdit['op'], string[]> = {
  set_value: ['op', 'ref', 'value'],
  set_position: ['op', 'ref', 'x', 'y'],
  add_component: ['op', 'ref', 'value'],
  remove_component: ['op', 'ref'],
  add_net: ['op', 'name'],
  rename_net: ['op', 'from', 'to'],
  set_board: ['op', 'width', 'height'],
};

const PLAN_EDIT_FIELDS: Record<PlanEdit['op'], Record<string, Record<string, unknown>>> = {
  set_value: { op: { type: 'string', const: 'set_value' }, ref: refField('reference of a component already in the plan'), value: textField },
  set_position: { op: { type: 'string', const: 'set_position' }, ref: refField('reference of a component already in the plan'), x: coordField, y: coordField },
  add_component: { op: { type: 'string', const: 'add_component' }, ref: refField('reference that is not used yet'), value: textField },
  remove_component: { op: { type: 'string', const: 'remove_component' }, ref: refField('reference of a component already in the plan') },
  add_net: { op: { type: 'string', const: 'add_net' }, name: refField('net name that is not used yet') },
  rename_net: { op: { type: 'string', const: 'rename_net' }, from: refField('net name already in the plan'), to: refField('net name that is not used yet') },
  set_board: { op: { type: 'string', const: 'set_board' }, width: sizeField, height: sizeField },
};

const EDIT_VARIANTS = (Object.keys(PLAN_EDIT_KEYS) as PlanEdit['op'][]).map((op) => ({
  type: 'object',
  properties: PLAN_EDIT_FIELDS[op],
  required: PLAN_EDIT_KEYS[op],
  additionalProperties: false,
}));

export const TOOL_SPECS: ToolSpec[] = [
  { name: 'engine_status', description: 'Read engine/KiCad/project readiness.', write: false, parameters: noArgs() },
  {
    name: 'parts_search',
    description: 'Search the LCSC parts catalog.',
    write: false,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: MAX_PARTS_QUERY_CHARS, description: 'text to search the catalog for' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_PARTS_LIMIT, description: 'maximum results to return' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  { name: 'plan_read', description: 'Read the current design plan.', write: false, parameters: noArgs() },
  {
    name: 'plan_propose',
    description: 'Propose validated plan edits; requires approval.',
    write: true,
    parameters: {
      type: 'object',
      properties: {
        edits: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_PROPOSAL_EDITS,
          items: { oneOf: EDIT_VARIANTS },
        },
      },
      required: ['edits'],
      additionalProperties: false,
    },
  },
  { name: 'schematic_regenerate', description: 'Rebuild schematic and refresh preview; requires approval.', write: true, parameters: noArgs() },
  { name: 'run_erc', description: 'Run schematic ERC.', write: false, parameters: noArgs() },
  { name: 'run_drc', description: 'Run PCB DRC.', write: false, parameters: noArgs() },
  { name: 'build_route', description: 'Start a build/route/verify job; requires approval.', write: true, parameters: noArgs() },
  {
    name: 'export',
    description: 'Export manufacturing files; requires approval.',
    write: true,
    parameters: {
      type: 'object',
      properties: { format: { type: 'string', enum: EXPORT_FORMATS, description: 'manufacturing artifact to produce' } },
      required: ['format'],
      additionalProperties: false,
    },
  },
];

export function isWrite(name: string): boolean {
  return TOOL_SPECS.find((t) => t.name === name)?.write ?? false;
}

export interface Plan {
  name: string;
  board: { width: number; height: number; layers: number };
  nets: string[];
  components: { ref: string; value: string; [key: string]: unknown }[];
}

export function readPlan(project: ProjectWorkspace): Plan {
  return JSON.parse(readFileSync(project.planPath, 'utf8')) as Plan;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_PLAN_REF && IDENTIFIER_PATTERN.test(value);
}

function isBoundedString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_PLAN_TEXT;
}

// Board outlines are capped at 200 mm by set_board, so placements must stay inside that frame.
function isBoardCoordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_BOARD_MM;
}

function hasUnexpectedField(edit: Record<string, unknown>, op: PlanEdit['op']): boolean {
  return Object.keys(edit).some((key) => !PLAN_EDIT_KEYS[op].includes(key));
}

/** The rules a single plan edit must satisfy, judged against the plan it would be applied to. */
export function checkPlanEdit(plan: Plan, edit: unknown): string | null {
  if (!edit || typeof edit !== 'object') return 'edit must be an object';
  const e = edit as Record<string, unknown>;
  const refs = new Set(plan.components.map((c) => c.ref));
  const nets = new Set(plan.nets);
  switch (e.op) {
    case 'set_value':
      if (!isIdentifier(e.ref) || !refs.has(e.ref)) return 'set_value ref must exist';
      if (!isBoundedString(e.value)) return 'set_value value must be a short non-empty string';
      if (hasUnexpectedField(e, 'set_value')) return 'set_value has unexpected fields';
      return null;
    case 'set_position':
      if (!isIdentifier(e.ref) || !refs.has(e.ref)) return 'set_position ref must exist';
      if (!isBoardCoordinate(e.x) || !isBoardCoordinate(e.y)) return 'set_position x/y must be coordinates within the board';
      if (hasUnexpectedField(e, 'set_position')) return 'set_position has unexpected fields';
      return null;
    case 'add_component':
      if (!isIdentifier(e.ref) || refs.has(e.ref)) return 'add_component ref must be new';
      if (!isBoundedString(e.value)) return 'add_component value must be a short non-empty string';
      if (hasUnexpectedField(e, 'add_component')) return 'add_component has unexpected fields';
      return null;
    case 'remove_component':
      if (!isIdentifier(e.ref) || !refs.has(e.ref)) return 'remove_component ref must exist';
      if (hasUnexpectedField(e, 'remove_component')) return 'remove_component has unexpected fields';
      return null;
    case 'add_net':
      if (!isIdentifier(e.name) || nets.has(e.name)) return 'add_net name must be new';
      if (hasUnexpectedField(e, 'add_net')) return 'add_net has unexpected fields';
      return null;
    case 'rename_net':
      if (!isIdentifier(e.from) || !nets.has(e.from)) return 'rename_net from must exist';
      if (!isIdentifier(e.to) || nets.has(e.to)) return 'rename_net to must be new';
      if (hasUnexpectedField(e, 'rename_net')) return 'rename_net has unexpected fields';
      return null;
    case 'set_board':
      // `NaN <= MAX_BOARD_MM` is false and `NaN > 0` is false, so the range check below cannot see it.
      if (typeof e.width !== 'number' || typeof e.height !== 'number') return 'set_board width/height must be finite numbers';
      if (!Number.isFinite(e.width) || !Number.isFinite(e.height)) return 'set_board width/height must be finite numbers';
      if (e.width <= 0 || e.height <= 0 || e.width > MAX_BOARD_MM || e.height > MAX_BOARD_MM) return 'set_board dimensions out of range';
      if (hasUnexpectedField(e, 'set_board')) return 'set_board has unexpected fields';
      return null;
    default:
      return `unsupported edit op: ${String(e.op)}`;
  }
}

export type ValidationResult = { ok: true; args: Record<string, unknown> } | { ok: false; error: string };

/**
 * The rules a proposal must satisfy before its edits are judged against a plan: no filesystem read is
 * needed, so a call the model shaped wrongly is answered with an error the model can act on.
 */
export function checkProposalShape(edits: unknown): string | null {
  if (!Array.isArray(edits) || edits.length === 0) return 'plan_propose edits must be a non-empty array';
  if (edits.length > MAX_PROPOSAL_EDITS) return `plan_propose accepts at most ${MAX_PROPOSAL_EDITS} edits`;
  return null;
}

/**
 * Every rule a `plan_propose` call must satisfy, with the plan passed in rather than read here.
 * Reading the shared plan file inside these checks would make the rules depend on which test process
 * happens to be rewriting it, so the caller decides which plan a proposal is judged against.
 */
export function checkProposal(plan: Plan, edits: unknown): string | null {
  const shape = checkProposalShape(edits);
  if (shape) return shape;
  for (const edit of edits as unknown[]) {
    const error = checkPlanEdit(plan, edit);
    if (error) return error;
  }
  return null;
}

export function validatePlanEdits(edits: unknown[], project: ProjectWorkspace): string | null {
  return checkProposal(readPlan(project), edits);
}

// A proposal is validated when it is made and applied later, so the plan is checked again at apply time.
export function backupPlan(project: ProjectWorkspace): () => void {
  const snapshot = readFileSync(project.planPath, 'utf8');
  return () => writeFileAtomic(project.planPath, snapshot);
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
    if (typeof a.query !== 'string' || a.query.length === 0) return { ok: false, error: 'parts_search query must be a non-empty string' };
    if (a.query.length > MAX_PARTS_QUERY_CHARS) return { ok: false, error: `parts_search query is at most ${MAX_PARTS_QUERY_CHARS} characters` };
    if (a.limit !== undefined && (typeof a.limit !== 'number' || !Number.isInteger(a.limit) || a.limit > MAX_PARTS_LIMIT || a.limit < 1)) {
      return { ok: false, error: `parts_search limit must be a whole number from 1 to ${MAX_PARTS_LIMIT}` };
    }
    if (Object.keys(a).some((k) => !['query', 'limit'].includes(k))) return { ok: false, error: 'parts_search has unexpected fields' };
    return { ok: true, args: a };
  }
  if (name === 'export') {
    if (typeof a.format !== 'string' || !EXPORT_FORMATS.includes(a.format)) return { ok: false, error: 'export format not allowed' };
    if (Object.keys(a).some((k) => k !== 'format')) return { ok: false, error: 'export has unexpected fields' };
    return { ok: true, args: a };
  }
  if (name === 'plan_propose') {
    if (Object.keys(a).some((k) => k !== 'edits')) return { ok: false, error: 'plan_propose has unexpected fields' };
    const shape = checkProposalShape(a.edits);
    if (shape) return { ok: false, error: shape };
    const error = checkProposal(readPlan(resolveProject(projectId)), a.edits);
    if (error) return { ok: false, error };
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
  writeFileAtomic(project.planPath, `${JSON.stringify(plan, null, 2)}\n`);
}

export async function executeReadTool(name: string, args: Record<string, unknown>, project: ProjectWorkspace): Promise<unknown> {
  switch (name) {
    case 'engine_status': return getEngineStatus(project.id);
    case 'parts_search': {
      const catalog = await PartsCatalog.fromFile(join(repoRoot, 'fixtures', 'parts.json'));
      return catalog.search(String(args.query), typeof args.limit === 'number' ? args.limit : 20);
    }
    case 'plan_read': return withProjectLock(project.id, async () => readPlan(project));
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