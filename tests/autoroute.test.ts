import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Autorouter } from '../src/engine/autoroute.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '..', 'fixtures', 'two-pad-board.kicad_pcb');

test('autorouter routes a two-pad net to zero unconnected', async () => {
  assert.ok(existsSync(fixture), 'routable fixture must exist');
  const out = mkdtempSync(join(tmpdir(), 'humming-route-'));
  const routedPath = join(out, 'routed.kicad_pcb');
  const router = new Autorouter();
  const result = await router.route(fixture, routedPath);
  assert.ok(existsSync(routedPath), 'routed board should be written');
  assert.equal(result.unconnected, 0, 'the single net should be fully routed');
});