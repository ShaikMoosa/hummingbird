import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildBom, buildCpl, exportProject, parsePositions } from '../src/server/exports.ts';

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

// Trimmed from `kicad-cli 10.0.8 pcb export pos --format csv --units mm --side both` on the routed board,
// plus a bottom-side part with a quoted comma in its value.
const POSITIONS = [
  'Ref,Val,Package,PosX,PosY,Rot,Side',
  '"U1","ATtiny85-20SU","SOIC-8_5.3x5.3mm_P1.27mm",20.000000,-10.000000,0.000000,top',
  '"R10","4.7k","R_0603_1608Metric",12.500000,-3.250000,90.000000,top',
  '"R2","1k, 1%","R_0603_1608Metric",8.000000,-6.000000,270.000000,bottom',
].join('\n');

test('CPL comes from the board position file, sorted, with its side and rotation', () => {
  const cpl = buildCpl(parsePositions(POSITIONS));
  assert.equal(cpl, [
    'Designator,Value,Footprint,MidX,MidY,Rotation,Layer',
    'R2,"1k, 1%",R_0603_1608Metric,8.000,-6.000,270,Bottom',
    'R10,4.7k,R_0603_1608Metric,12.500,-3.250,90,Top',
    'U1,ATtiny85-20SU,SOIC-8_5.3x5.3mm_P1.27mm,20.000,-10.000,0,Top',
    '',
  ].join('\n'));
});

test('negative coordinates stay numbers while formula-like text is still neutralised', () => {
  const cpl = buildCpl(parsePositions([
    'Ref,Val,Package,PosX,PosY,Rot,Side',
    '"J9","=HYPERLINK(1)","-x",-1.5,-2,0,top',
  ].join('\n')));
  assert.match(cpl, /\nJ9,'=HYPERLINK\(1\),'-x,-1\.500,-2\.000,0,Top\n/);
});

test('an unexpected position file header is refused rather than misread', () => {
  assert.throws(() => parsePositions('Ref,Val,PosX,PosY\n"U1","x",1,2'), /Unexpected KiCad position file header/);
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
