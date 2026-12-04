import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAdapter, OfflinePlanner, type AdapterInput } from '../src/server/agent/provider.ts';
import { TOOL_SPECS, type ToolSchema } from '../src/server/agent/tools.ts';

const noArgs: ToolSchema = { type: 'object', properties: {}, required: [], additionalProperties: false };

const input = (text: string): AdapterInput => ({
  system: 'You are Imaan.',
  history: [{ role: 'user', text }],
  tools: [{ name: 'plan_propose', description: 'propose plan edits', write: true, parameters: noArgs }],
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

test('openai-compatible adapter retries rate limits and gives up with a generic error', async () => {
  let calls = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls++;
    return new Response('rate limited', { status: 429 });
  }) as typeof fetch;
  try {
    const adapter = createAdapter({ IMAAN_API_KEY: 'sk-test-secret', IMAAN_BASE_URL: 'https://example.invalid/v1' });
    await assert.rejects(() => adapter.proposeTurn(input('read the plan')), (error: Error) => {
      assert.match(error.message, /after retries \(429\)/);
      assert.ok(!error.message.includes('sk-test-secret'));
      return true;
    });
    assert.equal(calls, 3);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('openai-compatible adapter turns an unparseable body into a safe error', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('<html>gateway</html>', {
    status: 200,
    headers: { 'Content-Type': 'text/html' },
  })) as typeof fetch;
  try {
    const adapter = createAdapter({ IMAAN_API_KEY: 'sk-test-secret', IMAAN_BASE_URL: 'https://example.invalid/v1' });
    await assert.rejects(() => adapter.proposeTurn(input('read the plan')), (error: Error) => {
      assert.match(error.message, /could not be parsed/);
      assert.ok(!error.message.includes('gateway'), 'the response body must not reach the caller');
      return true;
    });
  } finally {
    globalThis.fetch = previousFetch;
  }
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
test('the adapter keeps the provider tool call id so the transcript can answer it', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({
    choices: [{
      message: {
        content: 'Reading the plan.',
        tool_calls: [{ id: 'call-42', function: { name: 'plan_read', arguments: '{}' } }],
      },
    }],
  })) as typeof fetch;
  try {
    const adapter = createAdapter({ IMAAN_API_KEY: 'sk-test', IMAAN_BASE_URL: 'https://example.invalid/v1' });
    const proposal = await adapter.proposeTurn(input('read the plan'));
    assert.equal(proposal.toolCalls[0].callId, 'call-42', 'the follow-up tool message must carry the same id');
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('offline planner narrates a tool result instead of calling the same tool again', async () => {
  const planner = new OfflinePlanner();
  const followUp = await planner.proposeTurn({
    ...input('what is in the plan?'),
    history: [
      { role: 'user', text: 'what is in the plan?' },
      { role: 'assistant', text: 'Reading the plan.', toolCalls: [{ name: 'plan_read', args: {}, callId: 'call-read' }] },
      { role: 'tool', text: '{"components":19}', callId: 'call-read', toolName: 'plan_read' },
    ],
  });
  assert.deepEqual(followUp.toolCalls, [], 'an agent turn must terminate without a live model');
  assert.match(followUp.text, /19/);
});

test('openai-compatible adapter sends the tool transcript with call ids and a timeout', async () => {
  const previousFetch = globalThis.fetch;
  let body: Record<string, unknown> | undefined;
  let sawSignal: AbortSignal | undefined;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sawSignal = init?.signal ?? undefined;
    return Response.json({ choices: [{ message: { content: 'All clear.', tool_calls: [] } }] });
  }) as typeof fetch;
  try {
    const adapter = createAdapter({ IMAAN_API_KEY: 'sk-test-secret', IMAAN_BASE_URL: 'https://example.invalid/v1' });
    await adapter.proposeTurn({
      ...input('check the plan'),
      history: [
        { role: 'user', text: 'check the plan' },
        { role: 'assistant', text: '', toolCalls: [{ name: 'run_erc', args: {}, callId: 'call-1' }] },
        { role: 'tool', text: '{"errors":0}', callId: 'call-1', toolName: 'run_erc' },
      ],
    });
    const messages = body!.messages as Record<string, unknown>[];
    assert.equal(messages[2].role, 'assistant');
    assert.deepEqual((messages[2].tool_calls as { id: string }[])[0].id, 'call-1', 'the call id must survive the round trip');
    assert.equal(messages[3].role, 'tool');
    assert.equal(messages[3].tool_call_id, 'call-1');
    assert.ok(sawSignal instanceof AbortSignal, 'a hung model request cannot pin a session forever');
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('openai-compatible adapter reports the token usage the provider charged for the call', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({
    choices: [{ message: { content: 'Reading the plan.' } }],
    usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
  })) as typeof fetch;
  try {
    const adapter = createAdapter({ IMAAN_API_KEY: 'sk-test-secret', IMAAN_BASE_URL: 'https://example.invalid/v1' });
    const proposal = await adapter.proposeTurn(input('read the plan'));
    assert.equal(proposal.tokens, 150, 'a budget cannot bind on usage the adapter throws away');
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('openai-compatible adapter adds prompt and completion when the provider omits a total', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({
    choices: [{ message: { content: 'Reading the plan.' } }],
    usage: { prompt_tokens: 120, completion_tokens: 30 },
  })) as typeof fetch;
  try {
    const adapter = createAdapter({ IMAAN_API_KEY: 'sk-test-secret', IMAAN_BASE_URL: 'https://example.invalid/v1' });
    assert.equal((await adapter.proposeTurn(input('read the plan'))).tokens, 150);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('a usage block the provider cannot vouch for reports no spend', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({
    choices: [{ message: { content: 'Reading the plan.' } }],
    usage: { prompt_tokens: 'many', completion_tokens: -5 },
  })) as typeof fetch;
  try {
    const adapter = createAdapter({ IMAAN_API_KEY: 'sk-test-secret', IMAAN_BASE_URL: 'https://example.invalid/v1' });
    const proposal = await adapter.proposeTurn(input('read the plan'));
    assert.equal(proposal.tokens, 0, 'invented spend is as bad as a NaN that defeats every later check');
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('a response with no usage block reports no spend', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ choices: [{ message: { content: 'All clear.' } }] })) as typeof fetch;
  try {
    const adapter = createAdapter({ IMAAN_API_KEY: 'sk-test-secret', IMAAN_BASE_URL: 'https://example.invalid/v1' });
    assert.equal((await adapter.proposeTurn(input('check the plan'))).tokens, 0);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('the adapter sends the advertised schema instead of a permissive placeholder', async () => {
  const previousFetch = globalThis.fetch;
  let tools: { function: { name: string; parameters: Record<string, unknown> } }[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { tools: typeof tools };
    tools = body.tools;
    return Response.json({ choices: [{ message: { content: 'All clear.', tool_calls: [] } }] });
  }) as typeof fetch;
  try {
    const adapter = createAdapter({ IMAAN_API_KEY: 'sk-test-secret', IMAAN_BASE_URL: 'https://example.invalid/v1' });
    await adapter.proposeTurn({ ...input('read the plan'), tools: TOOL_SPECS });
    assert.equal(tools.length, TOOL_SPECS.length, 'every advertised tool must reach the model');
    const byName = Object.fromEntries(tools.map((tool) => [tool.function.name, tool.function.parameters]));
    assert.equal(byName.engine_status.additionalProperties, false, 'a tool with no arguments must not accept any');
    assert.ok((byName.parts_search.properties as Record<string, Record<string, unknown>>).query.maxLength, 'the model must be told the query cap');
    assert.ok(Array.isArray((byName.export.properties as Record<string, Record<string, unknown>>).format.enum), 'the format allowlist must be on the wire');
    const edits = (byName.plan_propose.properties as Record<string, Record<string, unknown>>).edits as { items: { oneOf: unknown[] } };
    assert.ok(edits.items.oneOf.length > 0, 'the model must see the edit shapes, not an empty object');
    assert.ok(!JSON.stringify(tools).includes('"additionalProperties":true'), 'no tool may invite invented fields');
  } finally {
    globalThis.fetch = previousFetch;
  }
});
