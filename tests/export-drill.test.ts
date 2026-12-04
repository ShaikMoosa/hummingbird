import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { unzipSync, strFromU8 } from 'fflate';
import { KicadEngine } from '../src/engine/kicad.ts';
import { exportProject } from '../src/server/exports.ts';

const here = dirname(fileURLToPath(import.meta.url));

test('drill export produces an Excellon file for the reference board', { timeout: 120_000 }, async () => {
  const pcb = join(here, '..', 'artifacts', 'reference', 'routed.kicad_pcb');
  const out = mkdtempSync(join(tmpdir(), 'humming-drill-'));
  const result = await new KicadEngine().exportDrill(pcb, out);
  assert.ok(result.files.some((file) => file.toLowerCase().endsWith('.drl')), 'drill export should include an Excellon file');
});

test('the manufacturing ZIP holds Gerbers, an Excellon drill file, BOM, CPL and a manifest', { timeout: 120_000 }, async () => {
  const result = await exportProject('gerbers', 'reference');
  assert.equal(result.filename, 'reference-manufacturing.zip');
  const entries = unzipSync(result.body);
  const names = Object.keys(entries);
  for (const layer of ['F_Cu', 'B_Cu', 'F_Mask', 'B_Mask', 'Edge_Cuts']) {
    assert.ok(names.some((name) => name.includes(layer)), `no ${layer} Gerber in ${names.join(', ')}`);
  }
  assert.ok(names.some((name) => name.toLowerCase().endsWith('.drl')), 'no Excellon drill file');
  assert.match(strFromU8(entries['bom.csv']!), /^Reference,Value,MPN,LCSC ID,Footprint,Quantity\n/);
  assert.match(strFromU8(entries['cpl.csv']!), /^Designator,Value,Footprint,MidX,MidY,Rotation,Layer\n/);
  const manifest = JSON.parse(strFromU8(entries['manufacturing-manifest.json']!)) as { files: string[]; warnings: string[] };
  assert.deepEqual(manifest.files, [...names].sort(), 'the manifest lists exactly what the ZIP holds');
  assert.deepEqual(manifest.warnings, result.warnings);
});
