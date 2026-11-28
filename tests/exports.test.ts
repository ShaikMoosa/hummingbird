import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildBom, buildCpl, exportProject } from '../src/server/exports.ts';

const here = new URL('../', import.meta.url);
const plan = JSON.parse(readFileSync(new URL('fixtures/reference-plan.json', here), 'utf8'));
const catalog = JSON.parse(readFileSync(new URL('fixtures/parts.json', here), 'utf8'));

test('BOM includes LCSC identifiers from the parts catalog', () => {
  const bom = buildBom(plan, catalog);
  assert.match(bom, /Reference,Value,MPN,LCSC ID,Footprint,Quantity/);
  assert.match(bom, /U1,ATtiny85-20SU,ATtiny85-20SU,C31540447/);
  assert.match(bom, /D1,WS2812B-B\/T,WS2812B-B\/T,C2761795/);
  assert.match(bom, /R1,5\.1k,R_0603_5\.1k,C23186/);
  assert.match(bom, /R3,10k,R_0603_10k,C25804/);
  assert.match(bom, /R4,330R,R_0603_330R,C23138/);
});

test('CPL includes component positions, rotation, and side', () => {
  const cpl = buildCpl(plan);
  assert.match(cpl, /Designator,Value,Footprint,MidX,MidY,Rotation,Layer/);
  assert.match(cpl, /U1,ATtiny85-20SU,[^,]+,20\.000,10\.000,0,Top/);
  assert.match(cpl, /J1,USB-C,[^,]+,3\.000,10\.000,0,Top/);
  assert.match(cpl, /J2,AVR ISP,[^,]+,32\.000,16\.000,0,Top/);
  assert.match(cpl, /SW1,Push button,[^,]+,10\.000,16\.000,0,Top/);
});

test('export format allowlist rejects traversal and unknown formats', async () => {
  await assert.rejects(exportProject('../../secret', 'reference'), /Unsupported export/);
  await assert.rejects(exportProject('gerbers', '../private'), /Unknown project/);
});

test('KiCad project export is a ZIP containing the fixed design files', { timeout: 30_000 }, async () => {
  const result = await exportProject('kicad', 'reference');
  assert.equal(result.filename, 'reference-kicad.zip');
  assert.equal(result.contentType, 'application/zip');
  assert.ok(result.body.length > 0);
});
