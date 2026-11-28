import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { KicadEngine } from '../src/engine/kicad.ts';

const here = dirname(fileURLToPath(import.meta.url));

test('drill export produces an Excellon file for the reference board', { timeout: 120_000 }, async () => {
  const pcb = join(here, '..', 'artifacts', 'reference', 'routed.kicad_pcb');
  const out = mkdtempSync(join(tmpdir(), 'humming-drill-'));
  const result = await new KicadEngine().exportDrill(pcb, out);
  assert.ok(result.files.some((file) => file.toLowerCase().endsWith('.drl')), 'drill export should include an Excellon file');
});
