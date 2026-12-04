import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUITES } from '../scripts/node-test-suites.mjs';

const testsDir = dirname(fileURLToPath(import.meta.url));

test('every root test file belongs to exactly one suite', () => {
  const onDisk = readdirSync(testsDir)
    .filter((name) => name.endsWith('.test.ts'))
    .map((name) => name.replace(/\.test\.ts$/, ''));
  const listed = Object.values(SUITES).flat();
  const duplicates = listed.filter((name, index) => listed.indexOf(name) !== index);
  assert.deepEqual(duplicates, [], 'a test listed twice would run twice or hide a move');
  assert.deepEqual(
    onDisk.filter((name) => !listed.includes(name)),
    [],
    'add new test files to scripts/node-test-suites.mjs, or CI will never run them',
  );
  assert.deepEqual(listed.filter((name) => !onDisk.includes(name)), [], 'every listed suite file exists');
});

test('the CI unit suite needs no KiCad toolchain', () => {
  for (const name of ['engine', 'autoroute', 'native-router', 'pipeline', 'schematic']) {
    assert.ok(!SUITES.unit.includes(name), `${name} drives KiCad and cannot run on the CI runner`);
  }
});
