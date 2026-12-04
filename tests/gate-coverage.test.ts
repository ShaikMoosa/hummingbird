import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Every `run:` command in a workflow file that invokes cargo test, with its file name for messages. */
function cargoTestRuns() {
  const dir = join(root, '.github', 'workflows');
  const files = readdirSync(dir).filter((name) => /\.(yml|yaml)$/.test(name));
  assert.ok(files.length > 0, `no workflow files found in ${dir}`);
  const found: { file: string; run: string }[] = [];
  for (const file of files) {
    const text = readFileSync(join(dir, file), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^\s*(?:-\s*)?run:\s*(.+?)\s*$/);
      if (match && /\bcargo\s+test\b/.test(match[1]!)) found.push({ file, run: match[1]! });
    }
  }
  return found;
}

const scripts = (): Record<string, string> => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
  assert.ok(pkg.scripts && typeof pkg.scripts.test === 'string' && pkg.scripts.test.length > 0,
    'package.json has no non-empty "test" script — the guard cannot be checking anything');
  return pkg.scripts;
};

test('npm test runs the whole Rust workspace, not one manifest', () => {
  const test_script = scripts().test!;
  assert.match(test_script, /cargo\s+test\s+--workspace/,
    `the default gate must run cargo test --workspace; it runs: ${test_script}`);
});

test('no npm script narrows a cargo test run to one package or manifest', () => {
  const all = Object.entries(scripts());
  const cargoRuns = all.filter(([, body]) => /\bcargo\s+test\b/.test(body));
  assert.ok(cargoRuns.length > 0, 'no npm script runs cargo test at all — the guard cannot be checking anything');
  for (const [name, body] of cargoRuns) {
    assert.doesNotMatch(body, /cargo\s+test[^\n]*\s(-p|--manifest-path|--exclude)\b/,
      `scripts.${name} restricts which Rust tests run: ${body}`);
  }
});

test('every cargo test step in CI runs the whole workspace', () => {
  const runs = cargoTestRuns();
  assert.ok(runs.length > 0, 'no workflow step runs cargo test — CI gates nothing on Rust tests');
  for (const { file, run } of runs) {
    assert.match(run, /cargo\s+test\s+--workspace/, `${file} runs a narrowed cargo test: ${run}`);
    assert.doesNotMatch(run, /\s(-p|--manifest-path|--exclude)\b/, `${file} restricts which Rust tests run: ${run}`);
  }
});

test('CI runs this guard, so a re-narrowed gate fails in the gate it guards', () => {
  const runs = cargoTestRuns().length;
  assert.ok(runs > 0, 'no workflow step runs cargo test — nothing to anchor this guard to');
  const guardRuns = readdirSync(join(root, '.github', 'workflows'))
    .filter((name) => /\.(yml|yaml)$/.test(name))
    .flatMap((file) => readFileSync(join(root, '.github', 'workflows', file), 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.includes('gate-coverage.test.ts')));
  assert.ok(guardRuns.length > 0, 'no workflow step runs tests/gate-coverage.test.ts');
});

test('the workspace still holds Rust test targets outside the engine crate', () => {
  const members = readFileSync(join(root, 'Cargo.toml'), 'utf8').match(/members\s*=\s*\[([^\]]*)\]/);
  assert.ok(members, 'Cargo.toml declares no workspace members');
  const patterns = members![1]!.split(',').map((entry) => entry.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  let outsideEngine = 0;
  for (const pattern of patterns) {
    const globbed = pattern.endsWith('/*');
    const base = join(root, globbed ? pattern.slice(0, -2) : pattern);
    const crateDirs = globbed
      ? readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(base, e.name))
      : [base];
    for (const crate of crateDirs) {
      if (crate.endsWith(join('crates', 'engine'))) continue;
      const testsDir = join(crate, 'tests');
      try {
        outsideEngine += readdirSync(testsDir).filter((name) => name.endsWith('.rs')).length;
      } catch {
        continue;
      }
    }
  }
  // A floor on today's discovered count, not a ceiling: deleting a router test suite
  // would otherwise leave the gate command correct while it runs nothing new.
  assert.ok(outsideEngine >= 15,
    `only ${outsideEngine} integration-test files found outside crates/engine (floor 15) — ` +
    'the workspace gate has stopped covering the suites it was widened for');
});
