import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from '../src/engine/client.ts';
import {
  approveProposal,
  cancelSession,
  createSession,
  getSession,
  MAX_STEPS,
  redactPaths,
  startTurn,
} from '../src/server/agent/orchestrator.ts';
import { MAX_TRANSCRIPT_CHARS, MAX_TRANSCRIPT_ENTRIES } from '../src/server/agent/sessions.ts';
import { createAdapter } from '../src/server/agent/provider.ts';

const planPath = join(repoRoot, 'fixtures', 'reference-plan.json');
const snapshot = () => readFileSync(planPath, 'utf8');
const restore = (content: string) => writeFileSync(planPath, content);
const planValue = (content: string, ref: string) =>
  (JSON.parse(content) as { components: { ref: string; value: string }[] }).components.find((c) => c.ref === ref)?.value;

const stubRegenerate = async () => ({
  components: 19,
  nets: 17,
  erc: { errors: 0, warnings: 0, violations: [] },
  previewUrl: '/reference/schematic.svg?v=1',
});

test('a write tool suspends for approval and does not touch the plan', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'plan', 'Low');
    await startTurn(session.id, 'change R1 to 10k');
    const state = getSession(session.id)!;
    assert.equal(state.status, 'awaiting_approval');
    assert.ok(state.events.some((e) => e.type === 'proposal'));
    assert.ok(state.events.some((e) => e.type === 'approval_required'));
    assert.equal(snapshot(), before);
  } finally {
    restore(before);
  }
});

test('rejecting a proposal ends the turn without writing', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'plan', 'Low');
    await startTurn(session.id, 'change R1 to 10k');
    const proposalId = getSession(session.id)!.pendingProposal!.id;
    await approveProposal(session.id, proposalId, false);
    const state = getSession(session.id)!;
    assert.equal(state.status, 'done');
    assert.ok(state.events.some((e) => e.type === 'tool_result' && e.status === 'error'));
    assert.equal(snapshot(), before);
  } finally {
    restore(before);
  }
});

test('approving a plan proposal applies the edit and regenerates', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'plan', 'Low');
    await startTurn(session.id, 'change R1 to 10k');
    const proposalId = getSession(session.id)!.pendingProposal!.id;
    await approveProposal(session.id, proposalId, true, { regenerateSchematic: stubRegenerate });
    const state = getSession(session.id)!;
    assert.equal(state.status, 'done');
    assert.equal(planValue(snapshot(), 'R1'), '10k');
    assert.ok(state.events.some((e) => e.type === 'tool_result' && e.status === 'done'));
  } finally {
    restore(before);
  }
});

test('ask mode rejects write tools', async () => {
  const session = createSession('reference', 'ask', 'Low');
  await startTurn(session.id, 'change R1 to 10k');
  const state = getSession(session.id)!;
  assert.equal(state.pendingProposal, null);
  assert.ok(state.events.some((e) => e.type === 'tool_result' && e.status === 'error'));
});

test('cancellation stops the turn', async () => {
  const session = createSession('reference', 'plan', 'Low');
  cancelSession(session.id);
  await startTurn(session.id, 'change R1 to 10k');
  const state = getSession(session.id)!;
  assert.ok(state.events.some((e) => e.type === 'error' && /cancel/i.test(e.error ?? '')));
});

test('an approved plan apply streams the ERC result and flags errors', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'plan', 'Low');
    await startTurn(session.id, 'change R1 to 10k');
    const proposalId = getSession(session.id)!.pendingProposal!.id;
    await approveProposal(session.id, proposalId, true, {
      regenerateSchematic: async () => ({ components: 19, nets: 17, erc: { errors: 2, warnings: 0, violations: [] } }),
    });
    const state = getSession(session.id)!;
    assert.ok(
      state.events.some((e) => e.type === 'tool_result' && /"errors":\s*2/.test(e.text ?? '')),
      'the streamed tool result carries the ERC payload',
    );
    assert.ok(
      state.events.some((e) => e.type === 'error' && /ERC/i.test(e.error ?? '')),
      'a plan edit that breaks ERC is reported, not hidden',
    );
  } finally {
    restore(before);
  }
});

test('a per-turn mode overrides the session mode for write gating', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'plan', 'Low');
    await startTurn(session.id, 'change R1 to 10k', 'ask');
    const state = getSession(session.id)!;
    assert.equal(state.pendingProposal, null, 'ask mode must not queue a write');
    assert.ok(state.events.some((e) => e.type === 'tool_result' && e.status === 'error'));
    assert.equal(snapshot(), before);
  } finally {
    restore(before);
  }
});

test('a second turn cannot run while one is in flight', async () => {
  const session = createSession('reference', 'plan', 'Low');
  const first = startTurn(session.id, 'change R1 to 10k');
  await assert.rejects(() => startTurn(session.id, 'change R2 to 1k'), /in flight/);
  await first;
});

test('redactPaths strips filesystem locations from streamed errors', () => {
  const raw = 'humming-engine erc failed: C:\\Users\\someone\\hummingbird\\target\\release\\humming-engine.exe /home/dev/hummingbird/fixtures/parts.json';
  const safe = redactPaths(raw);
  assert.ok(!safe.includes('C:\\Users'), 'windows paths must not reach the browser');
  assert.ok(!safe.includes('/home/dev'), 'posix paths must not reach the browser');
  assert.match(safe, /humming-engine erc failed/);
});

test('a runaway model loop is cut off at the per-turn step cap', async () => {
  const session = createSession('reference', 'agent', 'Low');
  let calls = 0;
  const adapter = {
    async proposeTurn() {
      calls++;
      return { text: '', toolCalls: [{ name: 'plan_read', args: {} }] };
    },
  };
  await startTurn(session.id, 'keep reading', undefined, { adapter });
  const state = getSession(session.id)!;
  assert.equal(calls, MAX_STEPS, 'the model is asked at most MAX_STEPS times per turn');
  assert.equal(state.status, 'error');
  assert.ok(state.events.some((e) => e.type === 'error' && /limit/i.test(e.error ?? '')));
});

test('the step budget resets for each turn in the same session', async () => {
  const session = createSession('reference', 'agent', 'Low');
  const runaway = {
    calls: 0,
    async proposeTurn() {
      this.calls++;
      return { text: '', toolCalls: [{ name: 'plan_read', args: {} }] };
    },
  };
  await startTurn(session.id, 'keep reading', undefined, { adapter: runaway });
  assert.equal(getSession(session.id)!.status, 'error', 'the runaway turn is capped');
  const adapter = scriptedAdapter([
    { text: 'Reading.', toolCalls: [{ name: 'plan_read', args: {} }] },
    { text: 'Noted.' },
  ]);
  await startTurn(session.id, 'what is the plan now?', undefined, { adapter });
  const state = getSession(session.id)!;
  assert.equal(state.status, 'done', 'an exhausted turn does not lock the rest of the chat');
  assert.equal(state.steps, 2);
});
const scriptedAdapter = (turns: { text?: string; toolCalls?: { name: string; args: Record<string, unknown>; callId?: string }[] }[]) => ({
  index: 0,
  histories: [] as unknown[][],
  async proposeTurn(input: { history: unknown[] }) {
    // Snapshot what the model was shown, not the live array it keeps appending to.
    this.histories.push(input.history.map((entry) => ({ ...entry })));
    const turn = turns[Math.min(this.index, turns.length - 1)];
    this.index++;
    return { text: turn.text ?? '', toolCalls: (turn.toolCalls ?? []).map((call) => ({ ...call })) };
  },
});

test('agent mode keeps reasoning after a read result instead of stopping at one call', async () => {
  const session = createSession('reference', 'agent', 'Low');
  const adapter = scriptedAdapter([
    { text: 'Reading the plan first.', toolCalls: [{ name: 'plan_read', args: {} }] },
    { text: 'The plan has 19 components and no blockers.' },
  ]);
  await startTurn(session.id, 'what is in the plan?', undefined, { adapter });
  const state = getSession(session.id)!;
  assert.equal(adapter.index, 2, 'the model is asked again with the tool result');
  const lastHistory = adapter.histories[1] as { role: string }[];
  assert.ok(lastHistory.some((entry) => entry.role === 'tool'), 'the tool result is fed back to the model');
  assert.ok(state.events.some((e) => e.type === 'tool_result' && e.tool === 'plan_read' && e.status === 'done'));
  assert.ok(state.events.some((e) => e.type === 'message' && /19 components/.test(e.text ?? '')));
  assert.equal(state.status, 'done');
});

test('a turn suspended at an await cannot stream into a later turn', async () => {
  const session = createSession('reference', 'agent', 'Low');
  let release: (value: unknown) => void = () => {};
  const blocked = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  const adapter = {
    async proposeTurn() {
      calls++;
      if (calls === 1) {
        await blocked;
        return { text: 'late', toolCalls: [{ name: 'plan_read', args: {} }] };
      }
      return { text: 'second turn', toolCalls: [] };
    },
  };
  const first = startTurn(session.id, 'start', undefined, { adapter });
  await new Promise((resolve) => setTimeout(resolve, 0));
  cancelSession(session.id);
  await startTurn(session.id, 'new question', undefined, { adapter });
  release(undefined);
  await first;
  const state = getSession(session.id)!;
  assert.ok(!state.events.some((e) => e.text === 'late'), 'the cancelled turn appends nothing');
  assert.ok(state.events.some((e) => e.text === 'second turn'), 'the replacement turn streams normally');
  assert.equal(state.status, 'done');
});

test('a stopped session runs the next turn instead of dead-ending', async () => {
  const session = createSession('reference', 'plan', 'Low');
  await startTurn(session.id, 'change R1 to 10k');
  cancelSession(session.id);
  const adapter = scriptedAdapter([{ text: 'Reading the plan.', toolCalls: [{ name: 'plan_read', args: {} }] }, { text: 'done reading' }]);
  await startTurn(session.id, 'change R1 to 10k', undefined, { adapter });
  const state = getSession(session.id)!;
  assert.equal(state.cancelled, false, 'a new turn clears the stop flag');
  assert.ok(state.events.some((e) => e.text === 'Reading the plan.'), 'the turn after stop still runs');
});

test('an approval whose plan drifted is rejected without writing', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'plan', 'Low');
    await startTurn(session.id, 'rename net GND to GROUND');
    const proposalId = getSession(session.id)!.pendingProposal!.id;
    // Another tool removes the net the proposal renames.
    const plan = JSON.parse(before) as { nets: string[] };
    plan.nets = plan.nets.filter((n) => n !== 'GND');
    writeFileSync(planPath, JSON.stringify(plan, null, 2));
    await approveProposal(session.id, proposalId, true, { regenerateSchematic: stubRegenerate });
    const state = getSession(session.id)!;
    assert.equal(state.status, 'error');
    assert.ok(state.events.some((e) => e.type === 'error' && /no longer valid/.test(e.error ?? '')));
    assert.equal((JSON.parse(readFileSync(planPath, 'utf8')) as { nets: string[] }).nets.includes('GND'), false, 'the drifted plan is not rewritten');
  } finally {
    restore(before);
  }
});

test('a plan apply is rolled back when the schematic regeneration fails', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'plan', 'Low');
    await startTurn(session.id, 'change R1 to 10k');
    const proposalId = getSession(session.id)!.pendingProposal!.id;
    await approveProposal(session.id, proposalId, true, {
      regenerateSchematic: async () => { throw new Error('kicad-cli failed'); },
    });
    const state = getSession(session.id)!;
    assert.equal(state.status, 'error');
    assert.equal(snapshot(), before, 'the plan returns to its pre-approval contents');
    assert.equal(planValue(snapshot(), 'R1'), planValue(before, 'R1'));
  } finally {
    restore(before);
  }
});

test('a proposal can only be consumed once', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'plan', 'Low');
    await startTurn(session.id, 'add a capacitor C99');
    const proposalId = getSession(session.id)!.pendingProposal!.id;
    await approveProposal(session.id, proposalId, true, { regenerateSchematic: stubRegenerate });
    await approveProposal(session.id, proposalId, true, { regenerateSchematic: stubRegenerate });
    const state = getSession(session.id)!;
    const components = (JSON.parse(readFileSync(planPath, 'utf8')) as { components: { ref: string }[] }).components;
    assert.equal(components.filter((c) => c.ref === 'C99').length, 1, 'a replayed approval must not apply the edit twice');
    assert.equal(state.events.filter((e) => (e.text ?? '').startsWith('Plan applied')).length, 1);
    assert.ok(state.events.some((e) => e.type === 'error' && /no matching pending proposal/.test(e.error ?? '')));
  } finally {
    restore(before);
  }
});

test('a second turn in the same session sees the previous turn', async () => {
  const session = createSession('reference', 'agent', 'Low');
  const first = scriptedAdapter([
    { text: 'Reading the plan.', toolCalls: [{ name: 'plan_read', args: {} }] },
    { text: 'The plan has 19 components.' },
  ]);
  await startTurn(session.id, 'what is in the plan?', undefined, { adapter: first });
  const second = scriptedAdapter([{ text: 'Answering from the earlier read.' }]);
  await startTurn(session.id, 'how many components?', undefined, { adapter: second });
  const history = second.histories[0] as { role: string; text?: string; toolName?: string }[];
  assert.ok(history.some((e) => e.role === 'user' && e.text === 'what is in the plan?'), 'the earlier question is carried');
  assert.ok(history.some((e) => e.role === 'tool' && e.toolName === 'plan_read'), 'the earlier tool result is carried');
  assert.ok(history.some((e) => e.role === 'assistant' && /19 components/.test(e.text ?? '')), 'the earlier answer is carried');
  assert.equal(history[history.length - 1].text, 'how many components?', 'the new question is last');
});

test('an approval suspension keeps the proposal in the transcript', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'plan', 'Low');
    await startTurn(session.id, 'change R1 to 10k');
    const state = getSession(session.id)!;
    const last = state.transcript[state.transcript.length - 1];
    assert.equal(last.role, 'assistant', 'the turn stops after the assistant asked for the write');
    assert.ok(last.toolCalls?.some((call) => call.name === 'plan_propose'), 'the pending write is what the model last proposed');
  } finally {
    restore(before);
  }
});

test('an approved write answers the suspended call in the transcript', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'plan', 'Low');
    await startTurn(session.id, 'change R1 to 10k');
    const proposalId = getSession(session.id)!.pendingProposal!.id;
    await approveProposal(session.id, proposalId, true, { regenerateSchematic: stubRegenerate });
    const last = getSession(session.id)!.transcript.at(-1)!;
    assert.equal(last.role, 'tool', 'the model sees the outcome of the call it made');
    assert.equal(last.toolName, 'plan_propose');
    assert.match(last.text, /Plan applied/);
  } finally {
    restore(before);
  }
});

test('the approval answer is tagged with the model call it answers', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'plan', 'Low');
    const adapter = scriptedAdapter([
      {
        text: 'Proposing the change.',
        toolCalls: [{ name: 'plan_propose', args: { edits: [{ op: 'set_value', ref: 'R1', value: '10k' }] }, callId: 'call-7' }],
      },
    ]);
    await startTurn(session.id, 'change R1 to 10k', undefined, { adapter });
    const proposalId = getSession(session.id)!.pendingProposal!.id;
    await approveProposal(session.id, proposalId, true, { regenerateSchematic: stubRegenerate });
    const answer = getSession(session.id)!.transcript.at(-1)!;
    assert.equal(answer.callId, 'call-7', 'a provider matches a tool message to the call id it issued');
  } finally {
    restore(before);
  }
});

test('a rejected write answers the suspended call in the transcript', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'plan', 'Low');
    await startTurn(session.id, 'change R1 to 10k');
    const proposalId = getSession(session.id)!.pendingProposal!.id;
    await approveProposal(session.id, proposalId, false);
    const last = getSession(session.id)!.transcript.at(-1)!;
    assert.equal(last.role, 'tool', 'the refusal is what the next turn is built on');
    assert.equal(last.text, 'proposal rejected');
  } finally {
    restore(before);
  }
});

test('an abandoned approval is not remembered as an unanswered call', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'plan', 'Low');
    await startTurn(session.id, 'change R1 to 10k');
    cancelSession(session.id);
    const adapter = scriptedAdapter([{ text: 'Nothing pending.' }]);
    await startTurn(session.id, 'never mind', undefined, { adapter });
    const history = adapter.histories[0] as { role: string; toolCalls?: unknown[] }[];
    assert.ok(
      !history.some((entry) => entry.role === 'assistant' && entry.toolCalls?.length),
      'a provider rejects an assistant tool call that was never answered',
    );
  } finally {
    restore(before);
  }
});

test('an abandoned suspension after a read leaves no call unanswered', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'agent', 'Low');
    const first = scriptedAdapter([
      {
        text: 'Reading, then proposing.',
        toolCalls: [
          { name: 'plan_read', args: {}, callId: 'call-read' },
          { name: 'plan_propose', args: { edits: [{ op: 'set_value', ref: 'R1', value: '10k' }] }, callId: 'call-write' },
        ],
      },
    ]);
    await startTurn(session.id, 'read the plan and change R1 to 10k', undefined, { adapter: first });
    assert.equal(getSession(session.id)!.status, 'awaiting_approval');
    assert.equal(snapshot(), before, 'the suspended write never reached the plan');
    cancelSession(session.id);

    const second = scriptedAdapter([{ text: 'Nothing pending.' }]);
    await startTurn(session.id, 'what did you read?', undefined, { adapter: second });
    const history = second.histories[0] as { role: string; toolCalls?: { callId?: string }[]; callId?: string }[];
    const answered = new Set(history.filter((entry) => entry.role === 'tool').map((entry) => entry.callId));
    const dangling = history
      .filter((entry) => entry.role === 'assistant')
      .flatMap((entry) => (entry.toolCalls ?? []).map((call) => call.callId))
      .filter((callId) => !answered.has(callId));
    assert.deepEqual(dangling, [], 'a provider rejects a carried call it was never allowed to answer');
    assert.ok(
      history.some((entry) => entry.role === 'tool' && entry.callId === 'call-read'),
      'the read that did complete stays available',
    );
  } finally {
    restore(before);
  }
});

test('a late approval failure does not touch the replacement transcript', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'agent', 'Low');
    const first = scriptedAdapter([
      {
        text: 'Proposing.',
        toolCalls: [{ name: 'plan_propose', args: { edits: [{ op: 'set_value', ref: 'R1', value: '10k' }] }, callId: 'call-1' }],
      },
    ]);
    await startTurn(session.id, 'change R1 to 10k', undefined, { adapter: first });
    const proposalId = getSession(session.id)!.pendingProposal!.id;
    let release: (value: unknown) => void = () => {};
    const blocked = new Promise((resolve) => { release = resolve; });
    const approval = approveProposal(session.id, proposalId, true, {
      regenerateSchematic: async () => { await blocked; throw new Error('kicad-cli failed'); },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    cancelSession(session.id);
    const replacement = scriptedAdapter([{ text: 'Reading again.' }]);
    await startTurn(session.id, 'start over', undefined, { adapter: replacement });
    const carried = getSession(session.id)!.transcript.length;

    release(undefined);
    await approval;
    const state = getSession(session.id)!;
    assert.equal(state.transcript.length, carried, 'a superseded approval appends nothing to the live transcript');
    assert.ok(!state.transcript.some((entry) => entry.role === 'tool' && entry.callId === 'call-1'), 'the dead call is not answered in a turn that never made it');
    assert.equal(state.transcript.at(-1)?.text, 'Reading again.', 'the live turn owns the transcript');
  } finally {
    restore(before);
  }
});

test('a call without a provider id is given one the transcript can answer', async () => {
  const session = createSession('reference', 'agent', 'Low');
  await startTurn(session.id, 'what is in the plan?');
  const transcript = getSession(session.id)!.transcript;
  const assistant = transcript.find((entry) => entry.role === 'assistant' && entry.toolCalls?.length);
  assert.ok(assistant, 'the offline planner reads the plan first');
  const issued = (assistant!.toolCalls ?? []).map((call) => call.callId);
  assert.ok(issued.every((callId) => typeof callId === 'string' && callId.length > 0), 'every carried call is addressable');
  assert.ok(
    issued.every((callId) => transcript.some((entry) => entry.role === 'tool' && entry.callId === callId)),
    'every carried call is answered by a tool entry with the same id',
  );
});

test('the committed transcript pairs on the wire for a real provider', async () => {
  const session = createSession('reference', 'agent', 'Low');
  await startTurn(session.id, 'what is in the plan?');
  const transcript = getSession(session.id)!.transcript;
  const previousFetch = globalThis.fetch;
  let sent: Record<string, unknown>[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    sent = (JSON.parse(String(init?.body)) as { messages: Record<string, unknown>[] }).messages;
    return Response.json({ choices: [{ message: { content: 'Noted.', tool_calls: [] } }] });
  }) as typeof fetch;
  try {
    const adapter = createAdapter({ IMAAN_API_KEY: 'sk-test', IMAAN_BASE_URL: 'https://example.invalid/v1' });
    await adapter.proposeTurn({
      system: 'You are Imaan.',
      history: transcript,
      tools: [{ name: 'plan_read', description: 'read the plan', write: false }],
      mode: 'agent',
      effort: 'Low',
    });
  } finally {
    globalThis.fetch = previousFetch;
  }
  const issued = new Set(
    sent.flatMap((message) => ((message.tool_calls as { id: string }[] | undefined) ?? []).map((call) => call.id)),
  );
  const answers = sent.filter((message) => message.role === 'tool').map((message) => message.tool_call_id as string);
  assert.ok(answers.length > 0, 'the read result is replayed');
  assert.ok(
    answers.every((id) => issued.has(id)),
    `every tool answer names a call the assistant made: ${JSON.stringify({ issued: [...issued], answers })}`,
  );
});

test('the transcript stays bounded as the chat grows', async () => {
  const session = createSession('reference', 'agent', 'Low');
  for (let i = 0; i < 40; i++) {
    const adapter = scriptedAdapter([
      { text: `Reading the plan for question ${i}.`, toolCalls: [{ name: 'plan_read', args: {} }] },
      { text: `Noted ${i}.` },
    ]);
    await startTurn(session.id, `question ${i}`, undefined, { adapter });
  }
  const state = getSession(session.id)!;
  assert.ok(state.transcript.length <= MAX_TRANSCRIPT_ENTRIES, `entries stay under ${MAX_TRANSCRIPT_ENTRIES}`);
  const chars = state.transcript.reduce((total, entry) => total + entry.text.length, 0);
  assert.ok(chars <= MAX_TRANSCRIPT_CHARS, `characters stay under ${MAX_TRANSCRIPT_CHARS}`);
  assert.equal(state.transcript[state.transcript.length - 1].text, 'Noted 39.', 'the newest turn survives pruning');
});

test('an oversized turn cannot outgrow the session store', async () => {
  const session = createSession('reference', 'agent', 'Low');
  const rambling = 'x'.repeat(20_000);
  const adapter = scriptedAdapter([{ text: rambling }]);
  await startTurn(session.id, rambling, undefined, { adapter });
  const state = getSession(session.id)!;
  assert.ok(state.transcript.length > 0, 'the exchange is remembered for the next turn');
  const chars = state.transcript.reduce((total, entry) => total + entry.text.length, 0);
  assert.ok(chars <= MAX_TRANSCRIPT_CHARS, 'a long exchange is clipped to the transcript budget');
  assert.ok(state.events.some((e) => e.text === rambling), 'the streamed answer stays complete for the user');
});

test('a cancelled turn contributes nothing to the transcript', async () => {
  const session = createSession('reference', 'agent', 'Low');
  let release: (value: unknown) => void = () => {};
  const blocked = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  const adapter = {
    async proposeTurn() {
      calls++;
      if (calls === 1) {
        await blocked;
        return { text: 'late answer', toolCalls: [] };
      }
      return { text: 'kept answer', toolCalls: [] };
    },
  };
  const first = startTurn(session.id, 'start', undefined, { adapter });
  await new Promise((resolve) => setTimeout(resolve, 0));
  cancelSession(session.id);
  await startTurn(session.id, 'next question', undefined, { adapter });
  release(undefined);
  await first;
  const state = getSession(session.id)!;
  assert.ok(!state.transcript.some((e) => e.text === 'late answer'), 'a superseded turn is not remembered');
  assert.ok(state.transcript.some((e) => e.text === 'kept answer'), 'the live turn is remembered');
});
