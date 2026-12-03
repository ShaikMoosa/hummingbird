import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_PARTS_LIMIT,
  MAX_PARTS_QUERY_CHARS,
  MAX_PLAN_REF,
  MAX_PROPOSAL_EDITS,
  PLAN_EDIT_KEYS,
  TOOL_SPECS,
  checkProposal,
  checkProposalShape,
  validateToolCall,
  type Plan,
  type PlanEdit,
  type ToolSchema,
} from '../src/server/agent/tools.ts';
import { createSession, startTurn } from '../src/server/agent/orchestrator.ts';

/** One advertised `plan_propose` variant: the shape of a single edit. */
interface EditVariant {
  type: string;
  properties: Record<string, Record<string, unknown>>;
  required: string[];
  additionalProperties: boolean;
}

const editVariants = (): EditVariant[] => {
  const edits = spec('plan_propose').parameters.properties.edits as { items: { oneOf: EditVariant[] } };
  return edits.items.oneOf;
};

/** The ops the validator handles, which is the same list the advertised `oneOf` must cover. */
const EDIT_OPS = Object.keys(PLAN_EDIT_KEYS) as PlanEdit['op'][];

const variantFor = (op: PlanEdit['op']): EditVariant => {
  const found = editVariants().find((v) => String(v.properties.op.const) === op);
  assert.ok(found, `${op} must be advertised as an edit shape`);
  return found!;
};

/** `ref`/`from` must already exist in the plan, so a shape violation there is rejected for the wrong reason. */
const PROVABLE_PATTERN_FIELDS = new Set(['add_component.ref', 'add_net.name', 'rename_net.to']);

/**
 * The rules are judged against this plan instead of `fixtures/reference-plan.json`, which the agent
 * suites rewrite between tests: a proposal check that read the shared file could fail on another
 * process's half-written JSON rather than on the rule being tested.
 */
const plan: Plan = {
  name: 'schema-probe',
  board: { width: 40, height: 20, layers: 2 },
  nets: ['GND', 'VCC'],
  components: [{ ref: 'R1', value: '10k' }, { ref: 'U1', value: 'ATtiny85' }],
};

/** Accept/reject through the same entry point `validateToolCall` uses, keeping the assertion on the rule. */
const proposal = (edits: unknown[]): string | null => checkProposal(plan, edits);

const spec = (name: string) => {
  const found = TOOL_SPECS.find((t) => t.name === name);
  assert.ok(found, `${name} must be advertised`);
  return found!;
};

/** A value that satisfies every keyword `properties` declares for that field. */
const okValue: Record<string, unknown> = {
  ref: 'R1',
  value: '10k',
  name: 'NET_NEW',
  from: 'GND',
  to: 'GND_2',
  x: 10,
  y: 20,
  width: 40,
  height: 20,
  query: 'led',
  limit: 10,
  format: 'gerbers',
};

/**
 * One probe per schema keyword, so a bound the schema states but the validator ignores is caught here.
 * `provable` is false for an identifier that must already exist in the plan: `R 1` and an over-long
 * reference are rejected there by the existence check too, so a rejection proves nothing about the
 * pattern or the cap. Those fields get their bounds compared against the shared constant instead, and
 * the pattern guard itself is proven through the identifier fields that only have to be *new*.
 */
function probes(property: Record<string, unknown>, name: string, provable: boolean): { value: unknown; allowed: boolean }[] {
  if (typeof property.pattern === 'string') {
    assert.ok(new RegExp(property.pattern).test(String(okValue[name])), 'the pattern must accept its own example');
    assert.equal(property.maxLength, MAX_PLAN_REF, `${name} must advertise the cap the validator uses`);
    if (!provable) return [];
    const found: { value: unknown; allowed: boolean }[] = [{ value: 'R 1', allowed: false }];
    found.push({ value: 'x'.repeat(property.maxLength as number + 1), allowed: false });
    return found;
  }
  const found: { value: unknown; allowed: boolean }[] = [];
  if (typeof property.maxLength === 'number') {
    found.push({ value: 'x'.repeat(property.maxLength), allowed: true });
    found.push({ value: 'x'.repeat(property.maxLength + 1), allowed: false });
  }
  if (typeof property.minLength === 'number' && property.minLength > 0) {
    found.push({ value: '', allowed: false });
  }
  if (typeof property.maximum === 'number') {
    found.push({ value: property.maximum, allowed: true });
    found.push({ value: property.maximum + 1, allowed: false });
  }
  if (typeof property.minimum === 'number') {
    found.push({ value: property.minimum, allowed: true });
    found.push({ value: property.minimum - 1, allowed: false });
  }
  if (property.exclusiveMinimum === 0) {
    found.push({ value: 0, allowed: false });
  }
  if (Array.isArray(property.enum)) {
    for (const value of property.enum) found.push({ value, allowed: true });
    found.push({ value: 'not-allowed', allowed: false });
  }
  if (property.type === 'integer') found.push({ value: 2.5, allowed: false });
  if (property.type === 'number') {
    // JSON.parse yields Infinity for 1e999 and a model can send NaN, so a range check alone is not enough.
    found.push({ value: 'ten', allowed: false });
    found.push({ value: NaN, allowed: false });
    found.push({ value: Infinity, allowed: false });
  }
  if (property.type === 'string') found.push({ value: 7, allowed: false });
  return found;
}

test('every advertised tool carries a closed object schema', () => {
  assert.ok(TOOL_SPECS.length > 0);
  for (const tool of TOOL_SPECS) {
    const parameters = tool.parameters as ToolSchema | undefined;
    assert.ok(parameters, `${tool.name} must advertise a parameter schema`);
    assert.equal(parameters!.type, 'object', `${tool.name} schema must be an object schema`);
    assert.equal(parameters!.additionalProperties, false, `${tool.name} must not invite invented fields`);
    assert.ok(parameters!.properties && typeof parameters!.properties === 'object', `${tool.name} properties must be a map`);
  }
});

test('a tool that takes no arguments advertises and accepts none', () => {
  const noArgs = TOOL_SPECS.filter((t) => Object.keys(t.parameters.properties).length === 0);
  assert.equal(noArgs.length, 6, 'six tools are argument-free; a drift here means a schema was left open');
  for (const tool of noArgs) {
    assert.deepEqual(tool.parameters.required, [], `${tool.name} must require nothing`);
    assert.equal(validateToolCall(tool.name, {}).ok, true);
    assert.equal(validateToolCall(tool.name, { surprise: 1 }).ok, false, `${tool.name} must reject any argument`);
  }
});

test('parts_search bounds are the bounds the validator enforces', () => {
  const properties = spec('parts_search').parameters.properties;
  assert.equal(properties.query.maxLength, MAX_PARTS_QUERY_CHARS);
  assert.equal(properties.limit.maximum, MAX_PARTS_LIMIT);
  assert.equal(properties.limit.minimum, 1);
  assert.deepEqual(spec('parts_search').parameters.required, ['query']);
  for (const probe of probes(properties.query, 'query', true)) {
    assert.equal(validateToolCall('parts_search', { query: probe.value }).ok, probe.allowed, `query probe`);
  }
  for (const probe of probes(properties.limit, 'limit', true)) {
    assert.equal(validateToolCall('parts_search', { query: 'led', limit: probe.value }).ok, probe.allowed, `limit probe`);
  }
});

test('export advertises exactly the formats the allowlist accepts', () => {
  const formats = spec('export').parameters.properties.format.enum as string[];
  assert.ok(formats.length > 0, 'an empty enum would tell the model nothing can be exported');
  for (const probe of probes(spec('export').parameters.properties.format, 'format', true)) {
    assert.equal(validateToolCall('export', { format: probe.value }).ok, probe.allowed, `format ${String(probe.value)}`);
  }
});

test('plan_propose advertises every edit op the validator handles', () => {
  const edits = spec('plan_propose').parameters.properties.edits;
  assert.equal(edits.type, 'array');
  assert.equal(edits.minItems, 1);
  assert.equal(edits.maxItems, MAX_PROPOSAL_EDITS);
  assert.deepEqual(editVariants().map((v) => String(v.properties.op.const)).sort(), [...EDIT_OPS].sort());
  for (const op of EDIT_OPS) {
    const variant = variantFor(op);
    assert.equal(variant.additionalProperties, false, `${op} must forbid extra fields`);
    assert.deepEqual([...variant.required].sort(), [...PLAN_EDIT_KEYS[op]].sort(), `${op} required fields must match the validator allowlist`);
    assert.deepEqual(Object.keys(variant.properties).sort(), [...PLAN_EDIT_KEYS[op]].sort());
  }
});

test('every edit variant agrees with the validator on fields and bounds', () => {
  const valid: Record<PlanEdit['op'], Record<string, unknown>> = {
    set_value: { op: 'set_value', ref: 'R1', value: '10k' },
    set_position: { op: 'set_position', ref: 'R1', x: 10, y: 20 },
    add_component: { op: 'add_component', ref: 'NEW9', value: '10k' },
    remove_component: { op: 'remove_component', ref: 'R1' },
    add_net: { op: 'add_net', name: 'NET_NEW' },
    rename_net: { op: 'rename_net', from: 'GND', to: 'GND_2' },
    set_board: { op: 'set_board', width: 40, height: 20 },
  };
  const patternFields = new Set<string>();
  for (const op of EDIT_OPS) {
    const variant = variantFor(op);
    const base = valid[op];
    assert.equal(proposal([base]), null, `${op} must be accepted as advertised`);
    assert.notEqual(
      proposal([{ ...base, path: '/etc/passwd' }]),
      null,
      `${op} must reject a field the schema does not list`,
    );
    for (const key of Object.keys(base).filter((k) => k !== 'op')) {
      const missing = { ...base } as Record<string, unknown>;
      delete missing[key];
      assert.notEqual(proposal([missing]), null, `${op} must require ${key}`);
    }
    for (const [key, property] of Object.entries(variant.properties)) {
      if (key === 'op') continue;
      const field = `${op}.${key}`;
      if (typeof property.pattern === 'string') patternFields.add(field);
      for (const probe of probes(property, key, PROVABLE_PATTERN_FIELDS.has(field))) {
        const args = { ...base, [key]: probe.value };
        const error = proposal([args]);
        assert.equal(error === null, probe.allowed, `${field} probe${error ? `: ${error}` : ''}`);
      }
    }
  }
  // A renamed or removed field would silently drop the pattern proof while the test stayed green.
  for (const field of PROVABLE_PATTERN_FIELDS) {
    assert.ok(patternFields.has(field), `${field} must still be an advertised pattern field for the proof to run`);
  }
});

test('a non-finite board dimension is rejected, not clamped into the plan', () => {
  // `NaN <= 200` and `NaN > 0` are both false, so a range test alone lets a model write NaN geometry.
  for (const value of [NaN, Infinity, -Infinity]) {
    for (const key of ['width', 'height']) {
      const error = proposal([{ op: 'set_board', width: 40, height: 20, [key]: value }]);
      assert.notEqual(error, null, `set_board ${key} must reject ${String(value)}`);
    }
  }
});

test('the edits array bound is the number of edits the validator takes', () => {
  const at = Array.from({ length: MAX_PROPOSAL_EDITS }, (_, i) => ({ op: 'add_component', ref: `NW${i}`, value: '10k' }));
  assert.equal(proposal(at), null);
  assert.notEqual(proposal(at.concat({ op: 'add_component', ref: 'NWX', value: '10k' })), null);
  assert.notEqual(proposal([]), null);
});

test('a reference longer than the advertised cap cannot be proposed', () => {
  const cap = variantFor('add_component').properties.ref.maxLength as number;
  assert.equal(cap, MAX_PLAN_REF, 'the advertised cap must be the one the validator uses');
  assert.ok(cap > 0, 'references must be capped, or a runaway model writes one into the plan');
  assert.equal(proposal([{ op: 'add_component', ref: 'N'.repeat(cap), value: '10k' }]), null);
  assert.notEqual(proposal([{ op: 'add_component', ref: 'N'.repeat(cap + 1), value: '10k' }]), null);
});

test('a proposal is rejected on shape before its edits are judged against the plan', () => {
  // validateToolCall used to read the shared plan file first, so a half-written plan turned a bad model
  // call into a thrown error that killed the whole turn instead of returning one tool error.
  assert.equal(checkProposalShape('not-an-array'), 'plan_propose edits must be a non-empty array');
  assert.equal(checkProposalShape([]), 'plan_propose edits must be a non-empty array');
  assert.equal(checkProposalShape(Array.from({ length: MAX_PROPOSAL_EDITS }, () => ({ op: 'add_net', name: 'N1' }))), null);
  assert.match(String(checkProposalShape(Array.from({ length: MAX_PROPOSAL_EDITS + 1 }, () => ({ op: 'add_net', name: 'N1' })))), /at most/);
  const shapeErrors: Record<string, string> = {
    '{"edits":[]}': 'plan_propose edits must be a non-empty array',
    '{"edits":"x"}': 'plan_propose edits must be a non-empty array',
    '{}': 'plan_propose edits must be a non-empty array',
    '{"noEdits":1}': 'plan_propose has unexpected fields',
  };
  for (const [json, error] of Object.entries(shapeErrors)) {
    const result = validateToolCall('plan_propose', JSON.parse(json));
    assert.equal(result.ok, false, `${json} must not be accepted`);
    assert.equal(!result.ok && result.error, error, `${json} must be answered at the shape stage`);
  }
});

test('the orchestrator advertises the real schemas to the adapter', async () => {
  const seen: ToolSchema[][] = [];
  const adapter = {
    async proposeTurn(input: { tools: { parameters: ToolSchema }[] }) {
      seen.push(input.tools.map((t) => t.parameters));
      return { text: 'Nothing to do.', toolCalls: [] };
    },
  };
  const session = createSession('reference', 'plan', 'Low');
  await startTurn(session.id, 'all clear', undefined, { adapter: adapter as never });
  assert.equal(seen.length, 1);
  for (const parameters of seen[0]) {
    assert.equal(parameters.additionalProperties, false, 'a permissive schema on the wire is the bug this ticket exists for');
  }
  const proposed = seen[0][TOOL_SPECS.findIndex((t) => t.name === 'plan_propose')];
  const wireEdits = proposed.properties.edits as { items: { oneOf: unknown[] } };
  assert.ok(wireEdits.items.oneOf.length > 0, 'the model must see the edit shapes, not an empty object');
});
