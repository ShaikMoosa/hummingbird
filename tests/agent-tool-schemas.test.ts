import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_PARTS_LIMIT,
  MAX_PARTS_QUERY_CHARS,
  MAX_PROPOSAL_EDITS,
  PLAN_EDIT_KEYS,
  TOOL_SPECS,
  checkProposal,
  validateToolCall,
  type Plan,
  type ToolSchema,
} from '../src/server/agent/tools.ts';
import { createSession, startTurn } from '../src/server/agent/orchestrator.ts';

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
 * A pattern-bearing field is a reference or a net name: whether it is *valid* also depends on the plan,
 * which no schema can state, so those fields are probed only for the shape the schema does declare.
 */
function probes(property: Record<string, unknown>, name: string): { value: unknown; allowed: boolean }[] {
  if (typeof property.pattern === 'string') {
    assert.ok(new RegExp(property.pattern).test(String(okValue[name])), 'the pattern must accept its own example');
    const found: { value: unknown; allowed: boolean }[] = [{ value: 'R 1', allowed: false }];
    if (typeof property.maxLength === 'number') found.push({ value: 'x'.repeat(property.maxLength + 1), allowed: false });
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
  if (property.type === 'number') found.push({ value: 'ten', allowed: false });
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
    assert.deepEqual(tool.parameters.required ?? [], [], `${tool.name} must require nothing`);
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
  for (const probe of probes(properties.query, 'query')) {
    assert.equal(validateToolCall('parts_search', { query: probe.value }).ok, probe.allowed, `query probe`);
  }
  for (const probe of probes(properties.limit, 'limit')) {
    assert.equal(validateToolCall('parts_search', { query: 'led', limit: probe.value }).ok, probe.allowed, `limit probe`);
  }
});

test('export advertises exactly the formats the allowlist accepts', () => {
  const formats = spec('export').parameters.properties.format.enum as string[];
  assert.ok(formats.length > 0, 'an empty enum would tell the model nothing can be exported');
  for (const probe of probes(spec('export').parameters.properties.format, 'format')) {
    assert.equal(validateToolCall('export', { format: probe.value }).ok, probe.allowed, `format ${String(probe.value)}`);
  }
});

test('plan_propose advertises every edit op the validator handles', () => {
  const edits = spec('plan_propose').parameters.properties.edits;
  assert.equal(edits.type, 'array');
  assert.equal(edits.minItems, 1);
  assert.equal(edits.maxItems, MAX_PROPOSAL_EDITS);
  const variants = edits.items.oneOf as { properties: { op: { const: string } }; required: string[] }[];
  assert.deepEqual(variants.map((v) => v.properties.op.const).sort(), Object.keys(PLAN_EDIT_KEYS).sort());
  for (const variant of variants) {
    const op = variant.properties.op.const;
    assert.equal(variant.additionalProperties, false, `${op} must forbid extra fields`);
    assert.deepEqual([...variant.required].sort(), [...PLAN_EDIT_KEYS[op]].sort(), `${op} required fields must match the validator allowlist`);
    assert.deepEqual(Object.keys(variant.properties).sort(), [...PLAN_EDIT_KEYS[op]].sort());
  }
});

test('every edit variant agrees with the validator on fields and bounds', () => {
  const variants = spec('plan_propose').parameters.properties.edits.items.oneOf as {
    properties: Record<string, Record<string, unknown>>;
    required: string[];
  }[];
  const valid: Record<string, Record<string, unknown>> = {
    set_value: { op: 'set_value', ref: 'R1', value: '10k' },
    set_position: { op: 'set_position', ref: 'R1', x: 10, y: 20 },
    add_component: { op: 'add_component', ref: 'NEW9', value: '10k' },
    remove_component: { op: 'remove_component', ref: 'R1' },
    add_net: { op: 'add_net', name: 'NET_NEW' },
    rename_net: { op: 'rename_net', from: 'GND', to: 'GND_2' },
    set_board: { op: 'set_board', width: 40, height: 20 },
  };
  for (const variant of variants) {
    const op = String(variant.properties.op.const);
    const base = valid[op];
    assert.ok(base, `the test needs a valid sample for ${op}`);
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
      for (const probe of probes(property, key)) {
        const args = { ...base, [key]: probe.value };
        const error = proposal([args]);
        assert.equal(error === null, probe.allowed, `${op}.${key} probe${error ? `: ${error}` : ''}`);
      }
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
  const variants = spec('plan_propose').parameters.properties.edits.items.oneOf as { properties: { op: { const: string }; ref: { maxLength: number } } }[];
  const add = variants.find((v) => v.properties.op.const === 'add_component')!;
  const cap = add.properties.ref.maxLength;
  assert.ok(cap > 0, 'references must be capped, or a runaway model writes one into the plan');
  assert.equal(proposal([{ op: 'add_component', ref: 'N'.repeat(cap), value: '10k' }]), null);
  assert.notEqual(proposal([{ op: 'add_component', ref: 'N'.repeat(cap + 1), value: '10k' }]), null);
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
  assert.ok(proposed.properties.edits.items.oneOf.length > 0, 'the model must see the edit shapes, not an empty object');
});
