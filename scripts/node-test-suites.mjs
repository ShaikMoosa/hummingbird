#!/usr/bin/env node
// Runs one named group of the root `tests/*.test.ts` files with Node's test runner.
//
//   node scripts/node-test-suites.mjs unit    # no KiCad, no engine or router binary: runs in CI
//   node scripts/node-test-suites.mjs kicad   # needs KiCad and `npm run engine:build` / `router:build`
//
// Every root test file belongs to exactly one group; tests/test-suites.test.ts fails when a new file is in
// neither, so a test cannot silently drop out of CI. `npm test` still runs every file.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const SUITES = {
  unit: [
    'agent-budgets',
    'agent-live',
    'agent-orchestrator',
    'agent-provider',
    'agent-sessions',
    'agent-tool-schemas',
    'agent-tools',
    'exports',
    'jobs',
    'locks',
    'parts',
    'process',
    'runtime-workspace',
    'svg',
    'test-suites',
  ],
  kicad: [
    'autoroute',
    'builder',
    'engine',
    'engine-api',
    'export-drill',
    'native-router',
    'native-router-multilayer',
    'pcb-svg',
    'pipeline',
    'router-bridge',
    'schematic',
    'schematic-svg',
    'workspace-isolation',
  ],
  // Run as their own CI steps: the gate-coverage guard and the benchmark contract.
  ci: ['gate-coverage', 'native-router-benchmark'],
};

export function suiteFiles(name) {
  const names = SUITES[name];
  if (!names) throw new Error(`unknown suite "${name}"; expected one of ${Object.keys(SUITES).join(', ')}`);
  return names.map((test) => `tests/${test}.test.ts`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const name = process.argv[2];
  let files;
  try {
    files = suiteFiles(name);
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  const result = spawnSync(process.execPath, ['--test', '--experimental-strip-types', ...files], { stdio: 'inherit' });
  process.exit(result.status ?? 1);
}
