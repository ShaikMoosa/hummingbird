import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, watch } from 'node:fs';
import { tmpdir } from 'node:os';
import { BoardBuilder } from '../src/engine/builder.ts';

const here = dirname(fileURLToPath(import.meta.url));

test('board builder turns a component/net plan into a KiCad board', async () => {
  const plan = join(here, '..', 'fixtures', 'reference-plan.json');
  const out = join(here, '..', 'artifacts', 'reference-unrouted.kicad_pcb');
  const builder = new BoardBuilder();
  const result = await builder.build(plan, out);
  assert.ok(existsSync(out), 'board should be written');
  assert.ok(result.components >= 8, 'reference plan should include at least 8 components');
  assert.ok(result.nets >= 10, 'reference plan should include at least 10 nets');
  assert.ok(result.unconnected > 0, 'board should start with unrouted nets');
});

test('a real build leaves its source template directory byte-for-byte unchanged, including sidecars', async () => {
  const root = mkdtempSync(join(tmpdir(), 'humming-build-template-'));
  const previous = process.env.HUM_ROOT;
  try {
    mkdirSync(join(root, 'fixtures'));
    mkdirSync(join(root, 'scripts'));
    const template = join(root, 'fixtures', 'empty-board.kicad_pcb');
    copyFileSync(join(here, '..', 'fixtures', 'empty-board.kicad_pcb'), template);
    copyFileSync(join(here, '..', 'scripts', 'build_board.py'), join(root, 'scripts', 'build_board.py'));
    const before = readFileSync(template);
    process.env.HUM_ROOT = root;
    const out = join(root, 'runtime', 'board.kicad_pcb');
    const changes: string[] = [];
    const watcher = watch(join(root, 'fixtures'), (event, name) => changes.push(`${event}:${name}`));
    try {
      await new BoardBuilder().build(join(here, '..', 'fixtures', 'reference-plan.json'), out);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(changes, [], 'even temporary KiCad sidecars must stay out of the source directory');
    } finally {
      watcher.close();
    }
    assert.ok(existsSync(out));
    assert.deepEqual(readFileSync(template), before);
    assert.deepEqual(readdirSync(join(root, 'fixtures')), ['empty-board.kicad_pcb']);
  } finally {
    if (previous === undefined) delete process.env.HUM_ROOT;
    else process.env.HUM_ROOT = previous;
    rmSync(root, { recursive: true, force: true });
  }
});