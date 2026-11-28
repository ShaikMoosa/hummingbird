import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEngineStatus, resolveProject } from '../src/server/engine.ts';

test('project registry rejects paths and unknown project ids', () => {
  assert.throws(() => resolveProject('../private'), /Unknown project/);
  assert.throws(() => resolveProject('reference/../../private'), /Unknown project/);
  assert.throws(() => resolveProject(''), /Unknown project/);
  assert.equal(resolveProject('reference').id, 'reference');
});

test('engine status reports the real binary and KiCad installation', { timeout: 30_000 }, async () => {
  const status = await getEngineStatus('reference');
  assert.equal(status.project, 'reference');
  assert.equal(status.engine.available, true);
  assert.equal(status.files.plan, true);
  assert.equal(status.files.schematic, true);
  assert.equal(status.files.pcb, true);
  assert.equal(status.kicad.available, true);
  assert.match(status.kicad.version ?? '', /^\d+\.\d+\.\d+$/);
});
