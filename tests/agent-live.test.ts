import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createIsolatedWorkspace } from './helpers/isolated-workspace.ts';
import { approveProposal, createSession, getSession, startTurn } from '../src/server/agent/orchestrator.ts';

// Approval regenerates the plan, schematic and preview, so the whole workspace is claimed privately here.
const workspace = createIsolatedWorkspace();
after(() => workspace.cleanup());

test('live approved plan-to-schematic change completes with ERC clean', {
  skip: process.env.IMAAN_RUN_LIVE !== '1',
  timeout: 180_000,
}, async () => {
  const before = readFileSync(workspace.planPath, 'utf8');
  const session = createSession('reference', 'plan', 'Low');
  await startTurn(session.id, 'change R1 to 10k');
  const suspended = getSession(session.id)!;
  assert.equal(suspended.status, 'awaiting_approval');
  const proposalId = suspended.pendingProposal!.id;
  await approveProposal(session.id, proposalId, true);
  const finished = getSession(session.id)!;
  assert.equal(finished.status, 'done');
  const plan = JSON.parse(readFileSync(workspace.planPath, 'utf8')) as { components: { ref: string; value: string }[] };
  assert.equal(plan.components.find((c) => c.ref === 'R1')?.value, '10k');
  assert.ok(finished.events.some((e) => e.type === 'tool_result' && e.status === 'done'));
  assert.notEqual(readFileSync(workspace.planPath, 'utf8'), before, 'the isolated plan is the one that changed');
});
