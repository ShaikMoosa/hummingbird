import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAdapter, OfflinePlanner, type AdapterInput } from '../src/server/agent/provider.ts';

const input = (text: string): AdapterInput => ({
  system: 'You are Imaan.',
  history: [{ role: 'user', text }],
  tools: [{ name: 'plan_propose', description: 'propose plan edits', write: true }],
  mode: 'plan',
  effort: 'Low',
});

test('createAdapter falls back to the offline planner without a key', () => {
  assert.ok(createAdapter({}) instanceof OfflinePlanner);
  assert.ok(createAdapter({ IMAAN_PROVIDER: 'offline' }) instanceof OfflinePlanner);
});

test('offline planner maps a value change to a validated plan proposal', async () => {
  const planner = new OfflinePlanner();
  const proposal = await planner.proposeTurn(input('change R1 to 10k'));
  assert.equal(proposal.toolCalls.length, 1);
  assert.equal(proposal.toolCalls[0].name, 'plan_propose');
  const edits = proposal.toolCalls[0].args.edits as Array<Record<string, unknown>>;
  assert.equal(edits[0].op, 'set_value');
  assert.equal(edits[0].ref, 'R1');
  assert.equal(edits[0].value, '10k');
});

test('openai-compatible adapter parses tool calls and never leaks the key', async () => {
  const key = 'sk-test-secret';
  let seenAuth: string | undefined;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    seenAuth = (init?.headers as Record<string, string>)?.Authorization;
    return Response.json({
      choices: [{
        message: {
          content: 'Reading the plan.',
          tool_calls: [{ function: { name: 'plan_read', arguments: '{}' } }],
        },
      }],
    });
  }) as typeof fetch;
  try {
    const adapter = createAdapter({
      IMAAN_PROVIDER: 'openai',
      IMAAN_API_KEY: key,
      IMAAN_BASE_URL: 'https://example.invalid/v1',
      IMAAN_MODEL: 'test-model',
    });
    const proposal = await adapter.proposeTurn(input('read the plan'));
    assert.equal(seenAuth, `Bearer ${key}`);
    assert.equal(proposal.toolCalls[0].name, 'plan_read');
    assert.ok(!JSON.stringify(proposal).includes(key), 'proposal must not contain the API key');
  } finally {
    globalThis.fetch = previousFetch;
  }
});