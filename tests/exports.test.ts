import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildBom, buildCpl, exportProject } from '../src/server/exports.ts';

const here = new URL('../', import.meta.url);
const plan = JSON.parse(readFileSync(new URL('fixtures/reference-plan.json', here), 'utf8'));
const catalog = JSON.parse(readFileSync(new URL('fixtures/parts.json', here), 'utf8'));

test('BOM includes LCSC identifiers and groups identical parts', () => {
  const { csv, warnings } = buildBom(plan, catalog);
  assert.match(csv, /^Reference,Value,MPN,LCSC ID,Footprint,Quantity\n/);
  assert.match(csv, /\nU1,ATtiny85-20SU,ATtiny85-20SU,C31540447,[^,]+,1\n/);
  assert.match(csv, /\nD1 D2 D3 D4,WS2812B-B\/T,WS2812B-B\/T,C2761795,[^,]+,4\n/);
  assert.match(csv, /\nR1 R2,5\.1k,R_0603_5\.1k,C23186,[^,]+,2\n/);
  assert.match(csv, /\nR3 R5,10k,R_0603_10k,C25804,[^,]+,2\n/);
  assert.match(csv, /\nR4,330R,R_0603_330R,C23138,[^,]+,1\n/);
  assert.deepEqual(warnings, []);
  const quantities = csv.trim().split('\n').slice(1).map((line) => Number(line.split(',').at(-1)));
  assert.equal(quantities.reduce((sum, quantity) => sum + quantity, 0), plan.components.length);
});

test('a part with no catalog match gets blank MPN and LCSC fields and a warning, never a guess', () => {
  const resistor = plan.components.find((component: { ref: string }) => component.ref === 'R4');
  // Same 0603 footprint as catalog resistors, but no catalog part has this value.
  const unmatched = { ...resistor, ref: 'R9', value: '47k' };
  const { csv, warnings } = buildBom({ ...plan, components: [...plan.components, unmatched] }, catalog);
  assert.match(csv, /\nR9,47k,,,Resistor_SMD:R_0603_1608Metric,1\n/);
  assert.deepEqual(warnings, ['R9 (47k, Resistor_SMD:R_0603_1608Metric) has no catalog part; MPN and LCSC ID are blank']);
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
