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

test('step cap ends the turn with a limit error', async () => {
  const session = createSession('reference', 'plan', 'Low');
  getSession(session.id)!.steps = MAX_STEPS;
  await startTurn(session.id, 'change R1 to 10k');
  const state = getSession(session.id)!;
  assert.ok(state.events.some((e) => e.type === 'error' && /limit/i.test(e.error ?? '')));
});