import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { SchematicBuilder } from '../src/engine/schematic.ts';

const here = dirname(fileURLToPath(import.meta.url));

test('schematic generation from plan passes KiCad ERC and exports PDF', { timeout: 120_000 }, async () => {
  const plan = join(here, '..', 'fixtures', 'reference-plan.json');
  const out = mkdtempSync(join(tmpdir(), 'humming-schematic-'));
  const schematicPath = join(out, 'reference.kicad_sch');
  const builder = new SchematicBuilder();

  const built = await builder.build(plan, schematicPath);
  assert.ok(existsSync(schematicPath), 'schematic should be written');
  assert.equal(built.components, 19, 'all reference components should be on the schematic');
  assert.equal(built.nets, 17, 'all reference nets should be represented');
  assert.ok(readFileSync(schematicPath, 'utf8').includes('(wire'), 'two-pin nets should be drawn with wires');

  const erc = await builder.erc(schematicPath);
  assert.equal(erc.errors, 0, 'generated schematic should pass ERC');

  const pdfPath = join(out, 'reference.pdf');
  await builder.exportPdf(schematicPath, pdfPath);
  assert.ok(existsSync(pdfPath), 'KiCad should export the schematic to PDF');
});