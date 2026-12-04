import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOWS = join(root, '.github', 'workflows');

function workflowFiles(): string[] {
  const files = readdirSync(WORKFLOWS).filter((name) => /\.(yml|yaml)$/.test(name));
  assert.ok(files.length > 0, `no workflow files found in ${WORKFLOWS}`);
  return files;
}

/** Every `run:` command in every workflow file, tagged with the file it came from. */
function runCommands(): { file: string; run: string }[] {
  return workflowFiles().flatMap((file) =>
    readFileSync(join(WORKFLOWS, file), 'utf8')
      .split(/\r?\n/)
      .map((line) => line.match(/^\s*(?:-\s*)?run:\s*(.+?)\s*$/)?.[1])
      .filter((run): run is string => typeof run === 'string')
      .map((run) => ({ file, run })),
  );
}

function stepsMatching(pattern: RegExp): { file: string; run: string }[] {
  return runCommands().filter(({ run }) => pattern.test(run));
}

const scripts = (): Record<string, string> => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
  assert.ok(pkg.scripts && typeof pkg.scripts.test === 'string' && pkg.scripts.test.length > 0,
    'package.json has no non-empty "test" script — the guard cannot be checking anything');
  return pkg.scripts;
};

/**
 * Options that shrink which Rust tests a command runs. `--workspace` does not neutralise them:
 * `cargo test --workspace --doc` runs only doc-tests, and `cargo test --workspace -- name` runs only the
 * tests whose names match. A review of the first draft showed both passing the guard while it only listed
 * `-p`, `--manifest-path` and `--exclude`.
 */
const NARROWS = /\s(-p|--manifest-path|--exclude|--doc\b|--lib\b|--bins\b|--benches\b|--examples\b|--test\s+\S+|--bench\s+\S+|--example\s+\S+|--\s+\S)/;

/**
 * Only the cargo-test commands in a chain. `node --test --experimental-strip-types tests/*.test.ts` uses the
 * same flag spellings for a different runner, so scanning a whole script body would call it a narrowing.
 */
function cargoTestCommands(text: string): string[] {
  return text
    .split(/&&|\|\||[;\n]/)
    .map((segment) => segment.trim())
    .filter((segment) => /\bcargo\s+test\b/.test(segment));
}

test('npm test runs the whole Rust workspace, not one manifest', () => {
  assert.match(scripts().test!, /cargo\s+test\s+--workspace/,
    `the default gate must run cargo test --workspace; it runs: ${scripts().test}`);
});

test('no npm script narrows a cargo test run to one package or manifest', () => {
  const cargoRuns = Object.entries(scripts())
    .map(([name, body]) => [name, cargoTestCommands(body)] as const)
    .filter(([, commands]) => commands.length > 0);
  assert.ok(cargoRuns.length > 0, 'no npm script runs cargo test at all — the guard cannot be checking anything');
  for (const [name, commands] of cargoRuns) {
    for (const command of commands) {
      assert.doesNotMatch(command, NARROWS, `scripts.${name} restricts which Rust tests run: ${command}`);
    }
  }
});

test('every cargo test step in CI runs the whole workspace', () => {
  const runs = runCommands().flatMap(({ file, run }) => cargoTestCommands(run).map((command) => ({ file, command })));
  assert.ok(runs.length > 0, 'no workflow step runs cargo test — CI gates nothing on Rust tests');
  for (const { file, command } of runs) {
    assert.match(command, /cargo\s+test\s+--workspace/, `${file} runs a narrowed cargo test: ${command}`);
    assert.doesNotMatch(command, NARROWS, `${file} restricts which Rust tests run: ${command}`);
  }
});

test('every cargo clippy step in CI lints the whole workspace with -D warnings', () => {
  const runs = stepsMatching(/\bcargo\s+clippy\b/);
  assert.ok(runs.length > 0, 'no workflow step runs cargo clippy — CI gates nothing on lints');
  for (const { file, run } of runs) {
    assert.match(run, /--workspace/, `${file} lints less than the workspace: ${run}`);
    assert.match(run, /--all-targets/, `${file} skips test targets, so an unused import in a test ships: ${run}`);
    assert.match(run, /(-D warnings|--deny warnings)/, `${file} lets warnings through: ${run}`);
  }
});

test('CI runs this guard, so a re-narrowed gate fails in the gate it guards', () => {
  const runs = stepsMatching(/\bgate-coverage\.test\.ts\b/);
  assert.ok(runs.length > 0, 'no workflow step runs tests/gate-coverage.test.ts');
  for (const { file, run } of runs) {
    // Naming the file is not running it: `echo tests/gate-coverage.test.ts` satisfied the first draft.
    assert.match(run, /node\s+--test\b.*gate-coverage\.test\.ts/, `${file} names the guard without running it: ${run}`);
  }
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
