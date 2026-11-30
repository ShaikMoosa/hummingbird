import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { KicadEngine } from '../src/engine/kicad.ts';

const here = dirname(fileURLToPath(import.meta.url));

test('PCB SVG export produces front and back previews', { timeout: 120_000 }, async () => {
  const pcb = join(here, '..', 'fixtures', 'two-pad-board.kicad_pcb');
  const out = mkdtempSync(join(tmpdir(), 'humming-pcb-svg-'));
  const front = join(out, 'pcb-front.svg');
  const back = join(out, 'pcb-back.svg');
  const kicad = new KicadEngine();

  await kicad.exportPcbSvg(pcb, front, 'F.Cu,F.SilkS,F.Mask', false);
  await kicad.exportPcbSvg(pcb, back, 'B.Cu,B.SilkS,B.Mask', true);

  assert.ok(existsSync(front), 'front SVG should be written');
  assert.ok(existsSync(back), 'back SVG should be written');
  assert.match(readFileSync(front, 'utf8'), /<svg\b/, 'front export should contain an SVG root');
  assert.match(readFileSync(back, 'utf8'), /<svg\b/, 'back export should contain an SVG root');
});