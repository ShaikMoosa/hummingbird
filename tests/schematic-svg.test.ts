import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { SchematicBuilder } from '../src/engine/schematic.ts';

const here = dirname(fileURLToPath(import.meta.url));

test('schematic SVG export produces a valid standalone preview', { timeout: 120_000 }, async () => {
  const plan = join(here, '..', 'fixtures', 'reference-plan.json');
  const out = mkdtempSync(join(tmpdir(), 'humming-schematic-svg-'));
  const schematicPath = join(out, 'reference.kicad_sch');
  const svgPath = join(out, 'reference.svg');
  const builder = new SchematicBuilder();

  await builder.build(plan, schematicPath);
  await builder.exportSvg(schematicPath, svgPath);

  assert.ok(existsSync(svgPath), 'SVG export should be written');
  const svg = readFileSync(svgPath, 'utf8');
  assert.match(svg, /<svg\b/, 'SVG export should contain an SVG root');
  assert.match(svg, /ATtiny85/i, 'SVG export should contain the reference design');
});
