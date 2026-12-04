import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { KicadEngine } from '../src/engine/kicad.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '..', 'fixtures', 'empty-board.kicad_pcb');

test('engine reports a kicad-cli version', async () => {
  const engine = new KicadEngine();
  const version = await engine.version();
  assert.match(version, /\d+\.\d+/, 'version should look like 10.0.x');
});

test('drc returns a structured result with numeric counts', async () => {
  const engine = new KicadEngine();
  const result = await engine.drc(fixture);
  assert.equal(typeof result.errors, 'number');
  assert.equal(typeof result.unconnected, 'number');
  assert.equal(typeof result.warnings, 'number');
  assert.ok(Array.isArray(result.violations));
  // An empty board has no violations.
  assert.equal(result.errors, 0);
  assert.equal(result.unconnected, 0);
});

test('drc counts the missing connection on an unrouted board', async () => {
  // two-pad-board has one net between two pads and no copper, so KiCad reports one unconnected item.
  // A DRC result of 0 here would make every "routed board has 0 unconnected" assertion vacuous.
  const result = await new KicadEngine().drc(join(here, '..', 'fixtures', 'two-pad-board.kicad_pcb'));
  assert.equal(result.unconnected, 1);
});

test('exportGerbers writes a fabrication package to disk', async () => {
  const engine = new KicadEngine();
  const out = mkdtempSync(join(tmpdir(), 'humming-gerbers-'));
  const result = await engine.exportGerbers(fixture, out);
  assert.ok(result.files.length > 0, 'should produce gerber files');
  assert.ok(
    result.files.some((f) => /Edge_Cuts|\.gm1/i.test(f)),
    'package should include the board outline (Edge.Cuts)'
  );
});