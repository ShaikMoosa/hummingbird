import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { BoardBuilder } from '../src/engine/builder.ts';

const here = dirname(fileURLToPath(import.meta.url));

test('board builder turns a component/net plan into a KiCad board', async () => {
  const plan = join(here, '..', 'fixtures', 'reference-plan.json');
  const out = join(here, '..', 'artifacts', 'reference-unrouted.kicad_pcb');
  const builder = new BoardBuilder();
  const result = await builder.build(plan, out);
  assert.ok(existsSync(out), 'board should be written');
  assert.ok(result.components >= 8, 'reference plan should include at least 8 components');
  assert.ok(result.nets >= 10, 'reference plan should include at least 10 nets');
  assert.ok(result.unconnected > 0, 'board should start with unrouted nets');
});