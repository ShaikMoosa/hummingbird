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
const scriptedAdapter = (turns: { text?: string; toolCalls?: { name: string; args: Record<string, unknown> }[] }[]) => ({
  index: 0,
  histories: [] as unknown[][],
  async proposeTurn(input: { history: unknown[] }) {
    this.histories.push(input.history);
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
