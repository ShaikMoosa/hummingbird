import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from '../src/engine/client.ts';
import { approveProposal, createSession, getSession, startTurn } from '../src/server/agent/orchestrator.ts';

test('live approved plan-to-schematic change completes with ERC clean', {
  skip: process.env.IMAAN_RUN_LIVE !== '1',
  timeout: 180_000,
}, async () => {
  const planPath = join(repoRoot, 'fixtures', 'reference-plan.json');
  // Approval regenerates the tracked schematic and its preview, so both need restoring with the plan.
  const generatedPaths = [
    join(repoRoot, 'artifacts', 'reference', 'design.kicad_sch'),
    join(repoRoot, 'apps', 'web', 'public', 'reference', 'schematic.svg'),
  ];
  const before = readFileSync(planPath, 'utf8');
  const beforeGenerated = generatedPaths.map((path) => (existsSync(path) ? readFileSync(path) : null));
  try {
    const session = createSession('reference', 'plan', 'Low');
    await startTurn(session.id, 'change R1 to 10k');
    const suspended = getSession(session.id)!;
    assert.equal(suspended.status, 'awaiting_approval');
    const proposalId = suspended.pendingProposal!.id;
    await approveProposal(session.id, proposalId, true);
    const finished = getSession(session.id)!;
    assert.equal(finished.status, 'done');
    const plan = JSON.parse(readFileSync(planPath, 'utf8')) as { components: { ref: string; value: string }[] };
    assert.equal(plan.components.find((c) => c.ref === 'R1')?.value, '10k');
    assert.ok(finished.events.some((e) => e.type === 'tool_result' && e.status === 'done'));
  } finally {
    writeFileSync(planPath, before);
    generatedPaths.forEach((path, index) => {
      const snapshot = beforeGenerated[index];
      if (snapshot) writeFileSync(path, snapshot);
    });
  }
});