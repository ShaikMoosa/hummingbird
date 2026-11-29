import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DesignPipeline } from '../src/engine/pipeline.ts';

const here = dirname(fileURLToPath(import.meta.url));

async function withoutJava<T>(run: () => Promise<T>): Promise<T> {
  const previousPath = process.env.PATH;
  const previousJar = process.env.FREEROUTING_JAR;
  const previousKicadCli = process.env.KICAD_CLI;
  const kicadCli = [
    previousKicadCli,
    'C:/Program Files/KiCad/10.0/bin/kicad-cli.exe',
    '/usr/bin/kicad-cli',
    '/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli',
  ].find((candidate) => candidate && existsSync(candidate));
  assert.ok(kicadCli, 'KiCad CLI must be available for the clean-environment pipeline test');
  try {
    process.env.PATH = '';
    process.env.KICAD_CLI = kicadCli;
    delete process.env.FREEROUTING_JAR;
    return await run();
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    if (previousJar === undefined) delete process.env.FREEROUTING_JAR;
    else process.env.FREEROUTING_JAR = previousJar;
    if (previousKicadCli === undefined) delete process.env.KICAD_CLI;
    else process.env.KICAD_CLI = previousKicadCli;
  }
}

test('reference brief builds, routes, verifies and exports a fab package', { timeout: 600_000 }, async () => {
  const plan = join(here, '..', 'fixtures', 'reference-plan.json');
  const parts = join(here, '..', 'fixtures', 'parts.json');
  const out = mkdtempSync(join(tmpdir(), 'humming-reference-'));
  const pipeline = new DesignPipeline(plan, parts);
  const result = await withoutJava(() => pipeline.run(out));

  assert.equal(result.build.components, 19, 'all reference components should be built');
  assert.equal(result.build.nets, 17, 'all reference nets should be created');
  assert.equal(result.drc.unconnected, 0, 'every net should be routed');
  assert.equal(result.drc.errors, 0, 'board should be DRC-clean');
  assert.equal(result.route?.metrics?.routedPercentage, 100, 'pipeline should expose native routing metrics');
  assert.match(result.route?.reproducibility?.outputHash ?? '', /^[0-9a-f]{16}$/);
  assert.ok(result.export.files.length > 0, 'fab package should contain files');
  assert.ok(
    result.export.files.some((f) => /Edge_Cuts|\.gm1/i.test(f)),
    'fab package should include board outline'
  );
});