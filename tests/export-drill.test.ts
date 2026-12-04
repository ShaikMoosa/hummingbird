import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, readFileSync } from 'node:fs';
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

test('CPL positions are the footprint positions in the routed board', { timeout: 120_000 }, async () => {
  // Each footprint's own `(at x y [rot])` is the first one after its header; its Reference follows it.
  const board = readFileSync(join(here, '..', 'artifacts', 'reference', 'routed.kicad_pcb'), 'utf8');
  const placed = new Map<string, { x: number; y: number; rotation: number }>();
  for (const block of board.split(/\n\t\(footprint /).slice(1)) {
    const at = /\n\t\t\(at (-?[\d.]+) (-?[\d.]+)(?: (-?[\d.]+))?\)/.exec(block);
    const ref = /\(property "Reference" "([^"]+)"/.exec(block);
    if (at && ref) placed.set(ref[1]!, { x: Number(at[1]), y: Number(at[2]), rotation: Number(at[3] ?? 0) });
  }
  assert.ok(placed.size > 10, `found only ${placed.size} footprints`);

  const result = await exportProject('cpl', 'reference');
  const rows = strFromU8(result.body).trim().split('\n').slice(1).map((line) => line.split(','));
  assert.equal(rows.length, placed.size);
  for (const [ref, , , x, y, rotation] of rows) {
    const footprint = placed.get(ref!);
    assert.ok(footprint, `${ref} is not on the board`);
    // The position file is Y-up; the board file is Y-down.
    assert.equal(Number(x), footprint.x, `${ref} x`);
    assert.equal(Number(y), -footprint.y, `${ref} y`);
    assert.equal(Number(rotation), footprint.rotation, `${ref} rotation`);
  }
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
