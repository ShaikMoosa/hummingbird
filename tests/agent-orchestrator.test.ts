import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createIsolatedWorkspace } from './helpers/isolated-workspace.ts';
import {
  approveProposal,
  cancelSession,
  createSession,
  getSession,
  MAX_HISTORY_TEXT,
  MAX_STEPS,
  redactPaths,
  startTurn,
} from '../src/server/agent/orchestrator.ts';
import { MAX_TRANSCRIPT_CHARS, MAX_TRANSCRIPT_ENTRIES } from '../src/server/agent/sessions.ts';
import { createAdapter, type HistoryEntry } from '../src/server/agent/provider.ts';

const workspace = createIsolatedWorkspace();
after(() => workspace.cleanup());

const planPath = workspace.planPath;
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
  const spaced = redactPaths('kicad-cli not found at C:\\Program Files\\KiCad\\10.0\\bin\\kicad-cli.exe; giving up');
  assert.doesNotMatch(spaced, /Program|Files|KiCad|kicad-cli\.exe/, 'a directory with a space must not leak its tail');
  assert.match(spaced, /^kicad-cli not found at \[path\].*giving up$/);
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
  histories: [] as HistoryEntry[][],
  async proposeTurn(input: { history: HistoryEntry[] }) {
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
    const transcript = getSession(session.id)!.transcript;
    const answer = transcript.at(-1) as { role: string; callId?: string };
    const carried = transcript
      .flatMap((entry) => (entry.role === 'assistant' ? (entry.toolCalls ?? []).map((call) => call.callId) : []))[0];
    assert.equal(answer.callId, carried, 'a provider matches a tool message to the call it follows');
    assert.ok(carried.includes('call-7'), 'the id the provider issued stays visible on the call it came from');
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
    const history = second.histories[0] as { role: string; toolName?: string; toolCalls?: { callId?: string }[]; callId?: string }[];
    const answered = new Set(history.filter((entry) => entry.role === 'tool').map((entry) => entry.callId));
    const dangling = history
      .filter((entry) => entry.role === 'assistant')
      .flatMap((entry) => (entry.toolCalls ?? []).map((call) => call.callId))
      .filter((callId) => !answered.has(callId));
    assert.deepEqual(dangling, [], 'a provider rejects a carried call it was never allowed to answer');
    assert.ok(
      history.some((entry) => entry.role === 'tool' && entry.toolName === 'plan_read'),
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
    assert.ok(
      !state.transcript.some((entry) => entry.role === 'tool' && entry.toolName === 'plan_propose'),
      'the dead call is not answered in a turn that never made it',
    );
    assert.equal(state.transcript.at(-1)?.text, 'Reading again.', 'the live turn owns the transcript');
  } finally {
    restore(before);
  }
});

test('an approval that throws before the write ends the turn instead of wedging the session', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'agent', 'Low');
    const propose = scriptedAdapter([{
      text: 'Proposing.',
      toolCalls: [{ name: 'plan_propose', args: { edits: [{ op: 'set_value', ref: 'R1', value: '10k' }] }, callId: 'call-1' }],
    }]);
    await startTurn(session.id, 'change R1 to 10k', undefined, { adapter: propose });
    const proposalId = getSession(session.id)!.pendingProposal!.id;

    // An unreadable plan makes the re-validation throw before anything is written.
    rmSync(planPath);
    await approveProposal(session.id, proposalId, true, { regenerateSchematic: stubRegenerate });
    restore(before);

    const state = getSession(session.id)!;
    assert.equal(state.status, 'error');
    assert.equal(state.events.at(-1)?.type, 'done');
    assert.ok(state.events.some((event) => event.type === 'tool_result' && event.status === 'error'));
    // The next turn is accepted, not refused as "a turn is already in flight".
    await startTurn(session.id, 'try again', undefined, { adapter: scriptedAdapter([{ text: 'Back.' }]) });
    assert.equal(getSession(session.id)!.status, 'done');
  } finally {
    restore(before);
  }
});

test('an approval that completes after Stop still tells the browser the write happened', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'agent', 'Low');
    const propose = scriptedAdapter([{
      text: 'Proposing.',
      toolCalls: [{ name: 'plan_propose', args: { edits: [{ op: 'set_value', ref: 'R1', value: '22k' }] }, callId: 'call-1' }],
    }]);
    await startTurn(session.id, 'change R1 to 22k', undefined, { adapter: propose });
    const proposalId = getSession(session.id)!.pendingProposal!.id;
    let release: (value: unknown) => void = () => {};
    const blocked = new Promise((resolve) => { release = resolve; });
    const approval = approveProposal(session.id, proposalId, true, {
      regenerateSchematic: async () => { await blocked; return { erc: { errors: 0 } }; },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    cancelSession(session.id);
    const transcriptAtStop = getSession(session.id)!.transcript.length;

    release(undefined);
    await approval;
    const state = getSession(session.id)!;
    const late = state.events.filter((event) => event.type === 'tool_result' && event.status === 'done');
    assert.equal(late.length, 1);
    assert.match(late[0]!.text ?? '', /^Applied after the turn was stopped/);
    assert.equal(state.status, 'error', 'the cancellation still decides the session status');
    assert.equal(state.transcript.length, transcriptAtStop, 'the transcript belongs to the next turn');
    const components = (JSON.parse(readFileSync(planPath, 'utf8')) as { components: { ref: string; value: string }[] }).components;
    assert.equal(components.find((component) => component.ref === 'R1')?.value, '22k', 'the write really happened');
  } finally {
    restore(before);
  }
});

test('a call without a provider id is given one the transcript can answer', async () => {
  const session = createSession('reference', 'agent', 'Low');
  await startTurn(session.id, 'what is in the plan?');
  const transcript = getSession(session.id)!.transcript;
  const assistant = transcript.find(
    (entry): entry is Extract<HistoryEntry, { role: 'assistant' | 'user' }> => (
      entry.role === 'assistant' && Boolean(entry.toolCalls?.length)
    ),
  );
  assert.ok(assistant, 'the offline planner reads the plan first');
  const issued = (assistant!.toolCalls ?? []).map((call) => call.callId);
  assert.ok(issued.every((callId) => typeof callId === 'string' && callId.length > 0), 'every carried call is addressable');
  assert.ok(
    issued.every((callId) => transcript.some((entry) => entry.role === 'tool' && entry.callId === callId)),
    'every carried call is answered by a tool entry with the same id',
  );
});

test('the transcript a real provider is shown is pairable on the wire', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'agent', 'Low');
    // Two turns that both hand back the provider id "call_1": a read that answers, a write that is abandoned.
    const first = scriptedAdapter([
      { text: 'Reading.', toolCalls: [{ name: 'plan_read', args: {}, callId: 'call_1' }] },
      { text: 'Nineteen components.' },
    ]);
    await startTurn(session.id, 'what is in the plan?', undefined, { adapter: first });
    const second = scriptedAdapter([
      {
        text: 'Proposing.',
        toolCalls: [{ name: 'plan_propose', args: { edits: [{ op: 'set_value', ref: 'R1', value: '10k' }] }, callId: 'call_1' }],
      },
    ]);
    await startTurn(session.id, 'change R1 to 10k', undefined, { adapter: second });
    cancelSession(session.id);

    // The healed seed now goes through the real adapter, so the assertions are about the request body.
    const adapter = createAdapter({ IMAAN_API_KEY: 'sk-test', IMAAN_BASE_URL: 'https://example.invalid/v1' });
    const previousFetch = globalThis.fetch;
    let sent: Record<string, unknown>[] = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      sent = (JSON.parse(String(init?.body)) as { messages: Record<string, unknown>[] }).messages;
      return Response.json({ choices: [{ message: { content: 'Noted.', tool_calls: [] } }] });
    }) as typeof fetch;
    let faults: string[] = [];
    try {
      await startTurn(session.id, 'what did the plan say?', undefined, { adapter });
    } finally {
      globalThis.fetch = previousFetch;
    }
    const seen: string[] = [];
    sent.forEach((message, index) => {
      if (message.role === 'assistant') {
        const calls = (message.tool_calls as { id: string }[] | undefined) ?? [];
        for (const call of calls) {
          if (seen.includes(call.id)) faults.push(`duplicate tool_call id ${call.id}`);
          seen.push(call.id);
        }
        if (!calls.length) return;
        const following: string[] = [];
        for (let i = index + 1; i < sent.length && sent[i].role === 'tool'; i++) {
          following.push(sent[i].tool_call_id as string);
        }
        const unanswered = calls.map((call) => call.id).filter((id) => !following.includes(id));
        if (unanswered.length) faults.push(`calls ${JSON.stringify(unanswered)} have no tool message after them`);
        return;
      }
      if (message.role !== 'tool') return;
      const owner = index > 0 && sent[index - 1].role === 'assistant'
        && ((sent[index - 1].tool_calls as { id: string }[] | undefined) ?? []).some((call) => call.id === message.tool_call_id);
      if (!owner) faults.push(`tool message ${String(message.tool_call_id)} does not follow its call`);
    });
    assert.ok(seen.length > 0, 'the read that completed is replayed');
    assert.ok(sent.some((message) => message.role === 'tool'), 'the read result is replayed');
    assert.equal(faults.length, 0, `provider-invalid transcript: ${JSON.stringify({ faults, ids: seen })}`);
    assert.equal(snapshot(), before, 'the abandoned write never reached the plan');
  } finally {
    restore(before);
  }
});

type Carried = { role: string; text?: string; callId?: string; toolCalls?: { callId: string }[] };

/** The pairing a provider can actually accept: every call answered after its own message, and no id used twice. */
const pairingFaults = (history: Carried[]) => {
  const faults: string[] = [];
  const seen = new Set<string>();
  history.forEach((entry, index) => {
    for (const call of entry.toolCalls ?? []) {
      if (seen.has(call.callId)) faults.push(`duplicate call id ${call.callId}`);
      seen.add(call.callId);
      const answered = history
        .slice(index + 1)
        .some((later) => later.role === 'tool' && later.callId === call.callId);
      if (!answered) faults.push(`unanswered call ${call.callId}`);
    }
  });
  for (const [index, entry] of history.entries()) {
    if (entry.role !== 'tool') continue;
    const owner = history.slice(0, index).some((earlier) => (earlier.toolCalls ?? []).some((call) => call.callId === entry.callId));
    if (!owner) faults.push(`orphaned answer ${entry.callId}`);
  }
  return faults;
};

test('a provider that reuses a call id still answers each call of its own', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'agent', 'Low');
    // Local-serving providers number calls per request, so "call_1" arrives in every turn.
    const first = scriptedAdapter([
      { text: 'Reading.', toolCalls: [{ name: 'plan_read', args: {}, callId: 'call_1' }] },
      { text: 'Nineteen components.' },
    ]);
    await startTurn(session.id, 'what is in the plan?', undefined, { adapter: first });
    const second = scriptedAdapter([
      {
        text: 'Proposing.',
        toolCalls: [{ name: 'plan_propose', args: { edits: [{ op: 'set_value', ref: 'R1', value: '10k' }] }, callId: 'call_1' }],
      },
    ]);
    await startTurn(session.id, 'change R1 to 10k', undefined, { adapter: second });
    cancelSession(session.id);

    const third = scriptedAdapter([{ text: 'Nothing pending.' }]);
    await startTurn(session.id, 'what did the plan say?', undefined, { adapter: third });
    const history = third.histories[0] as Carried[];
    assert.deepEqual(pairingFaults(history), [], 'a carried call must be identifiable on its own');
    assert.equal(snapshot(), before, 'the cancelled write never reached the plan');
  } finally {
    restore(before);
  }
});

test('a bloated tool-call payload cannot evict the earlier turns', async () => {
  const first = scriptedAdapter([{ text: 'Noted.' }]);
  const session = createSession('reference', 'agent', 'Low');
  await startTurn(session.id, 'the board is 50x40mm, remember that', undefined, { adapter: first });

  const bloated = scriptedAdapter([
    { text: 'Searching.', toolCalls: [{ name: 'parts_search', args: { query: 'x'.repeat(9_000) } }] },
    { text: 'Nothing matched.' },
  ]);
  await startTurn(session.id, 'find a part', undefined, { adapter: bloated });

  const third = scriptedAdapter([{ text: 'Right.' }]);
  await startTurn(session.id, 'what is the board size?', undefined, { adapter: third });
  const history = third.histories[0] as Carried[];
  assert.ok(
    history.some((entry) => entry.role === 'user' && /50x40mm/.test(entry.text ?? '')),
    'one oversized argument must not erase the turns before it',
  );
  assert.deepEqual(pairingFaults(history), [], 'the trimmed payload still pairs with its answer');
  for (const entry of history) {
    assert.ok(
      JSON.stringify(entry).length <= MAX_TRANSCRIPT_CHARS,
      `no single entry can outgrow the whole budget: ${JSON.stringify(entry).length}`,
    );
  }
});

test('a tool error is clipped before it is replayed', async () => {
  const session = createSession('reference', 'agent', 'Low');
  const noisy = scriptedAdapter([
    { text: 'Trying.', toolCalls: [{ name: 'plan_propose', args: { edits: [{ op: 'x'.repeat(3_000) }] } }] },
    { text: 'Understood.' },
  ]);
  await startTurn(session.id, 'make this change', undefined, { adapter: noisy });
  const rejected = getSession(session.id)!.events.filter((e) => e.type === 'tool_result' && e.status === 'error');
  assert.ok(rejected.length > 0, 'the bad edit is reported to the model');
  assert.ok(
    rejected[0].text!.length > MAX_HISTORY_TEXT,
    'the validation error itself is long, so the stream still shows it in full',
  );

  const next = scriptedAdapter([{ text: 'Right.' }]);
  await startTurn(session.id, 'try again later', undefined, { adapter: next });
  const history = next.histories[0] as Carried[];
  const tool = history.find((entry) => entry.role === 'tool');
  assert.ok(tool, 'the rejection is carried into the next turn');
  assert.ok(
    (tool!.text ?? '').length <= MAX_HISTORY_TEXT,
    `a provider-controlled error is clipped like any other text: ${tool!.text?.length}`,
  );
});

test('a healed assistant entry with nothing left is not replayed', async () => {
  const before = snapshot();
  try {
    const session = createSession('reference', 'agent', 'Low');
    // A tool-call-only reply is the common shape: no prose, just the call that suspends.
    const first = scriptedAdapter([
      { toolCalls: [{ name: 'plan_propose', args: { edits: [{ op: 'set_value', ref: 'R1', value: '10k' }] }, callId: 'call-1' }] },
    ]);
    await startTurn(session.id, 'change R1 to 10k', undefined, { adapter: first });
    assert.equal(getSession(session.id)!.status, 'awaiting_approval');
    cancelSession(session.id);

    const second = scriptedAdapter([{ text: 'Nothing pending.' }]);
    await startTurn(session.id, 'forget it', undefined, { adapter: second });
    const history = second.histories[0] as Carried[];
    assert.ok(
      !history.some((entry) => entry.role === 'assistant' && !entry.text && !entry.toolCalls?.length),
      'a blank assistant message is not something a provider can continue from',
    );
  } finally {
    restore(before);
  }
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

/** A chatty model that never finishes: every call spends tokens and, optionally, wall clock. */
const meteredAdapter = (tokensPerCall: number, msPerCall = 0) => ({
  calls: 0,
  async proposeTurn() {
    this.calls++;
    if (msPerCall) await new Promise((resolve) => setTimeout(resolve, msPerCall));
    return { text: '', toolCalls: [{ name: 'plan_read', args: {} }], tokens: tokensPerCall };
  },
});

const lastError = (sessionId: string) =>
  getSession(sessionId)!.events.filter((event) => event.type === 'error').at(-1)?.error ?? '';

test('a turn token budget stops the turn before the step cap and names the turn', async () => {
  const session = createSession('reference', 'agent', 'Low');
  const adapter = meteredAdapter(500);
  await startTurn(session.id, 'keep reading', undefined, {
    adapter,
    budgets: { turnTokens: 1_200, sessionTokens: 100_000, turnMs: 600_000 },
  });
  const state = getSession(session.id)!;
  assert.ok(adapter.calls < MAX_STEPS, `tokens must bind before the step cap (used ${adapter.calls} calls)`);
  assert.equal(state.status, 'error');
  assert.match(lastError(session.id), /token limit reached/);
  assert.match(lastError(session.id), /this turn used 1500 of its 1200-token budget/);
  assert.equal(state.tokens, 1_500, 'the spend that tripped the budget is still recorded on the session');
});

test('a session token budget names the session rather than blaming the turn', async () => {
  const session = createSession('reference', 'agent', 'Low');
  const adapter = meteredAdapter(500);
  await startTurn(session.id, 'keep reading', undefined, {
    adapter,
    budgets: { turnTokens: 1_000_000, sessionTokens: 1_200, turnMs: 600_000 },
  });
  const stop = lastError(session.id);
  assert.match(stop, /token limit reached/);
  assert.match(stop, /this session used 1500 of its 1200-token budget/);
  assert.ok(!/this turn used/.test(stop), 'the turn is nowhere near its own budget, so saying so is a lie');
});

test('a wall-clock budget stops the turn after the call in flight and names time', async () => {
  const session = createSession('reference', 'agent', 'Low');
  // One call takes longer than the whole budget, so a correct stop happens exactly after it.
  const adapter = meteredAdapter(0, 40);
  await startTurn(session.id, 'keep reading', undefined, {
    adapter,
    budgets: { turnTokens: 1_000_000, sessionTokens: 1_000_000, turnMs: 20 },
  });
  const state = getSession(session.id)!;
  assert.equal(adapter.calls, 1, 'the in-flight call finishes and the loop does not buy another');
  assert.equal(state.steps, 1);
  assert.equal(state.status, 'error');
  assert.match(lastError(session.id), /time limit reached/);
  assert.match(lastError(session.id), /against a 20 ms budget/);
});

test('a session that spent its token budget ends the next turn without asking the model', async () => {
  const session = createSession('reference', 'agent', 'Low');
  const budgets = { turnTokens: 100_000, sessionTokens: 1_200, turnMs: 600_000 };
  const first = meteredAdapter(500);
  await startTurn(session.id, 'keep reading', undefined, { adapter: first, budgets });
  assert.ok(getSession(session.id)!.tokens >= budgets.sessionTokens, 'the first turn is what exhausted the session');
  const second = meteredAdapter(500);
  await startTurn(session.id, 'and now?', undefined, { adapter: second, budgets });
  const state = getSession(session.id)!;
  assert.equal(second.calls, 0, 'an exhausted session cannot spend on a new turn');
  assert.equal(state.status, 'error');
  assert.match(lastError(session.id), /this session used/);
  assert.ok(state.events.some((event) => event.type === 'done'), 'the refusal still closes the stream');
});

test('a stop that runs out of model calls names steps as its budget', async () => {
  const session = createSession('reference', 'agent', 'Low');
  const adapter = { async proposeTurn() { return { text: '', toolCalls: [{ name: 'plan_read', args: {} }] }; } };
  // Generous budgets, so the only thing that can end this turn is the step cap.
  await startTurn(session.id, 'keep reading', undefined, {
    adapter,
    budgets: { turnTokens: 10_000_000, sessionTokens: 10_000_000, turnMs: 600_000 },
  });
  assert.match(lastError(session.id), /turn limit reached after 8 steps/);
});

test('a budget stop keeps the answer a finished model already gave', async () => {
  const session = createSession('reference', 'agent', 'Low');
  const adapter = {
    async proposeTurn() {
      return { text: 'Done. R1 is now 10k and ERC is clean.', toolCalls: [], tokens: 5_000 };
    },
  };
  await startTurn(session.id, 'change R1 to 10k', undefined, {
    adapter,
    budgets: { turnTokens: 1_200, sessionTokens: 100_000, turnMs: 600_000 },
  });
  const state = getSession(session.id)!;
  assert.equal(state.status, 'done', 'a turn the model finished is not an error just because it cost something');
  assert.ok(
    state.events.some((event) => event.type === 'message' && event.text === 'Done. R1 is now 10k and ERC is clean.'),
    'the streamed answer must survive the stop',
  );
  assert.ok(
    state.transcript.some((entry) => entry.text === 'Done. R1 is now 10k and ERC is clean.'),
    'the next turn has to remember the answer',
  );
});

test('a budget stop seeds the next turn with a history a provider can accept', async () => {
  const session = createSession('reference', 'agent', 'Low');
  const stopper = {
    async proposeTurn() {
      return { text: 'Let me read the plan.', toolCalls: [{ name: 'plan_read', args: {} }], tokens: 5_000 };
    },
  };
  await startTurn(session.id, 'keep reading', undefined, {
    adapter: stopper,
    budgets: { turnTokens: 1_200, sessionTokens: 100_000, turnMs: 600_000 },
  });
  const stopped = getSession(session.id)!;
  assert.ok(
    !stopped.events.some((event) => event.type === 'tool_call'),
    'a step already over budget is stopped before its tools run',
  );
  const next = scriptedAdapter([{ text: 'Noted.' }]);
  await startTurn(session.id, 'and now?', undefined, {
    adapter: next,
    budgets: { turnTokens: 100_000, sessionTokens: 100_000, turnMs: 600_000 },
  });
  const seeded = next.histories[0] as Carried[];
  assert.deepEqual(pairingFaults(seeded), [], 'the healed seed must be pairable, not just bounded');
  assert.ok(
    seeded.some((entry) => entry.text === 'Let me read the plan.'),
    'the next turn still remembers what the stopped turn decided',
  );
});

test('a superseded turn cannot spend the live turn steps but is still paid for', async () => {
  const session = createSession('reference', 'agent', 'Low');
  let release: () => void = () => {};
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const slow = {
    calls: 0,
    async proposeTurn() {
      this.calls++;
      if (this.calls === 1) await blocked;
      return { text: 'late answer', toolCalls: [], tokens: 900 };
    },
  };
  const budgets = { turnTokens: 10_000_000, sessionTokens: 10_000_000, turnMs: 600_000 };
  const first = startTurn(session.id, 'start', undefined, { adapter: slow, budgets });
  await new Promise((resolve) => setTimeout(resolve, 0));
  cancelSession(session.id);
  const next = { calls: 0, async proposeTurn() { this.calls++; return { text: 'kept answer', toolCalls: [], tokens: 10 }; } };
  await startTurn(session.id, 'again', undefined, { adapter: next, budgets });
  release();
  await first;
  const state = getSession(session.id)!;
  assert.equal(state.steps, 1, 'the turn the user replaced must not eat the live turn steps');
  assert.equal(state.tokens, 910, 'a cancelled model call was charged all the same, or cancelling evades the budget');
});

test('an unusable token count cannot switch the budget off', async () => {
  const session = createSession('reference', 'agent', 'Low');
  const broken = {
    calls: 0,
    async proposeTurn() {
      this.calls++;
      return { text: '', toolCalls: [{ name: 'plan_read', args: {} }], tokens: NaN };
    },
  };
  await startTurn(session.id, 'keep reading', undefined, {
    adapter: broken,
    budgets: { turnTokens: 1_200, sessionTokens: 1_200, turnMs: 600_000 },
  });
  const state = getSession(session.id)!;
  assert.ok(Number.isFinite(state.tokens), 'NaN in the running total makes every later comparison false forever');
  assert.equal(state.status, 'error', 'the turn still has to end on some budget');
  assert.match(lastError(session.id), /steps/);
});
