import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DesignPipeline } from '../src/engine/pipeline.ts';

const here = dirname(fileURLToPath(import.meta.url));

test('reference brief builds, routes, verifies and exports a fab package', { timeout: 600_000 }, async () => {
  const plan = join(here, '..', 'fixtures', 'reference-plan.json');
  const parts = join(here, '..', 'fixtures', 'parts.json');
  const out = mkdtempSync(join(tmpdir(), 'humming-reference-'));
  const pipeline = new DesignPipeline(plan, parts);
  const result = await pipeline.run(out);

  assert.equal(result.build.components, 19, 'all reference components should be built');
  assert.equal(result.build.nets, 17, 'all reference nets should be created');
  assert.equal(result.drc.unconnected, 0, 'every net should be routed');
  assert.equal(result.drc.errors, 0, 'board should be DRC-clean');
  assert.ok(result.export.files.length > 0, 'fab package should contain files');
  assert.ok(
    result.export.files.some((f) => /Edge_Cuts|\.gm1/i.test(f)),
    'fab package should include board outline'
  );
});