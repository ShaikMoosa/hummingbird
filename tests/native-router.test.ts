import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { BoardBuilder } from '../src/engine/builder.ts';
import { KicadEngine } from '../src/engine/kicad.ts';
import { NativeRouter } from '../src/engine/router.ts';

const here = dirname(fileURLToPath(import.meta.url));

test('native Rust router completes the ATtiny85 reference board with zero DRC errors', { timeout: 300_000 }, async () => {
  const plan = join(here, '..', 'fixtures', 'reference-plan.json');
  const out = mkdtempSync(join(tmpdir(), 'humming-native-router-'));
  const unrouted = join(out, 'unrouted.kicad_pcb');
  const routed = join(out, 'routed.kicad_pcb');
  const routedAgain = join(out, 'routed-again.kicad_pcb');

  await new BoardBuilder().build(plan, unrouted);
  const result = await new NativeRouter().route(unrouted, routed);
  const repeated = await new NativeRouter().route(unrouted, routedAgain);

  assert.ok(existsSync(routed), 'native router should write a KiCad board');
  assert.ok(existsSync(routedAgain), 'repeated native routing should write a KiCad board');
  assert.equal(result.unrouted, 0, 'every reference connection should be routed');
  assert.equal(result.violations.filter((violation) => violation.severity === 'error').length, 0);
  assert.equal(repeated.unrouted, 0, 'repeated routing should complete every connection');
  assert.equal(repeated.violations.filter((violation) => violation.severity === 'error').length, 0);
  assert.equal(result.reproducibility.outputHash, repeated.reproducibility.outputHash);
  for (const field of ['connections', 'routed', 'unrouted', 'passes', 'ripups', 'traceLength', 'vias', 'bends'] as const) {
    assert.equal(result.metrics[field], repeated.metrics[field], `repeated metric ${field}`);
  }
  const drc = await new KicadEngine().drc(routed);
  assert.equal(drc.unconnected, 0, 'KiCad should see every net connected');
  assert.equal(drc.errors, 0, 'native routing should be DRC-clean');
  assert.equal(repeated.drc.unconnected, 0);
  assert.equal(repeated.drc.errors, 0);
});
