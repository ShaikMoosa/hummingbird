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

type Run = { file: string; line: number; text: string; stepIf?: string };

/**
 * Every `run:` command in a workflow file, with the step's `if:` attached.
 *
 * A `run:` written as a block scalar (`run: |`) puts the command on the *following* lines, so a scanner that
 * reads the `run:` line alone sees the single character `|` and cannot tell a workspace test from a
 * one-package test. A step can also be switched off with `if: false`, which no amount of command scanning
 * sees. Both shapes are expanded here so the rules below can actually look at what CI executes.
 */
export function parseRunCommands(yaml: string, file = '<inline>'): Run[] {
  const lines = yaml.split(/\r?\n/);
  const runs: Run[] = [];
  let stepIf: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    // A list item begins a new step, so any condition recorded so far stops applying.
    if (/^\s*-\s/.test(line)) stepIf = undefined;
    const cond = line.match(/^\s*(?:-\s*)?if:\s*(.+?)\s*$/);
    if (cond) {
      stepIf = cond[1];
      continue;
    }
    const run = line.match(/^\s*(?:-\s*)?run:\s*(.*\S)\s*$/);
    if (!run) continue;
    const head = run[1]!;
    const indent = line.match(/^\s*/)![0].length;
    if (!/^[|>][+-]?$/.test(head)) {
      runs.push({ file, line: i + 1, text: head, stepIf });
      continue;
    }
    const body: string[] = [];
    let blockIndent = -1;
    let j = i + 1;
    for (; j < lines.length; j++) {
      const b = lines[j]!;
      if (b.trim() === '') {
        body.push('');
        continue;
      }
      const bIndent = b.match(/^\s*/)![0].length;
      if (bIndent <= indent) break;
      if (blockIndent < 0) blockIndent = bIndent;
      body.push(b.slice(blockIndent));
    }
    runs.push({ file, line: i + 1, text: body.join('\n'), stepIf });
    i = j - 1;
  }
  return runs;
}

/** Shell comments are not executed, so a flag that only appears after `#` is not set. */
function executable(text: string): string {
  return text.split(/\s#/)[0]!;
}

function runCommands(): Run[] {
  return workflowFiles().flatMap((file) => parseRunCommands(readFileSync(join(WORKFLOWS, file), 'utf8'), file));
}

function stepsMatching(pattern: RegExp): Run[] {
  return runCommands().filter(({ text }) => pattern.test(text));
}

const scripts = (): Record<string, string> => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
  assert.ok(pkg.scripts && typeof pkg.scripts.test === 'string' && pkg.scripts.test.length > 0,
    'package.json has no non-empty "test" script — the guard cannot be checking anything');
  return pkg.scripts;
};

/**
 * Options that shrink which Rust tests a command runs. `--workspace` does not neutralise any of them:
 * `cargo test --workspace --doc` runs only doc-tests, `cargo test --workspace -- name` runs only the tests whose
 * names match, and `cargo test --workspace --no-run` compiles everything and executes nothing. An independent
 * review of the first version found `--no-run`, `--name`, `--bin` and `--tests` all passing the guard, so this
 * list is the set of spellings that have been *shown* to be caught, not a closed set of cargo's options.
 */
const NARROWS = /\s(-p|--manifest-path|--exclude|--no-run\b|--tests\b|--doc\b|--lib\b|--bins\b|--bin\s+\S+|--benches\b|--examples\b|--name\s+\S+|--test\s+\S+|--bench\s+\S+|--example\s+\S+|--\s+\S)/;

/**
 * Ways a step can run the right command and still never fail. `cargo test --workspace || true` exits 0 on a red
 * suite, and `cargo test --workspace; true` does the same because the step's exit code is the last command's.
 * `&&` is not on this list: `cargo test --workspace && true` still propagates the failure.
 */
const MASKS = /\|\|\s*(?:true|:|exit\s+0\b|echo\b|\[)|;\s*(?:true|:)\s*(?:$|[;&|])/;

/** A step whose condition can never be true executes nothing, whatever its command says. */
const NEVER_RUNS = /(^|[^0-9A-Za-z_.])false([^0-9A-Za-z_.]|$)/;

/**
 * `node --test --test-name-pattern=^$` names the guard and runs none of it, which is the cargo narrowing
 * problem again one layer up. Only applied to the step that runs this file.
 */
const SELFSKIP = /--test-(?:name-pattern|skip-pattern|only)\b/;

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

const where = (run: Run): string => `${run.file}:${run.line}`;

/** The two ways a correctly-written command can still gate nothing. */
function assertRunsAndCanFail(run: Run, what: string): string {
  const code = executable(run.text);
  assert.doesNotMatch(code, MASKS, `${where(run)} ${what} masks its own exit code, so a red result still passes: ${run.text}`);
  if (run.stepIf !== undefined) {
    assert.doesNotMatch(run.stepIf, NEVER_RUNS, `${where(run)} ${what} sits under \`if: ${run.stepIf}\`, which never runs: ${run.text}`);
  }
  return code;
}

test('npm test runs the whole Rust workspace, not one manifest', () => {
  assert.match(scripts().test!, /cargo\s+test\s+--workspace/,
    `the default gate must run cargo test --workspace; it runs: ${scripts().test}`);
});

test('no npm script narrows a cargo test run to one package or manifest', () => {
  const cargoRuns = Object.entries(scripts())
    .map(([name, body]) => [name, body, cargoTestCommands(executable(body))] as const)
    .filter(([, , commands]) => commands.length > 0);
  assert.ok(cargoRuns.length > 0, 'no npm script runs cargo test at all — the guard cannot be checking anything');
  for (const [name, body, commands] of cargoRuns) {
    assert.doesNotMatch(executable(body), MASKS, `scripts.${name} masks its own exit code: ${body}`);
    for (const command of commands) {
      assert.doesNotMatch(command, NARROWS, `scripts.${name} restricts which Rust tests run: ${command}`);
    }
  }
});

test('every cargo test step in CI runs the whole workspace and is allowed to fail', () => {
  const gateSteps = runCommands()
    .map((run) => [run, cargoTestCommands(executable(run.text))] as const)
    .filter(([, commands]) => commands.length > 0);
  assert.ok(gateSteps.length > 0, 'no workflow step runs cargo test — CI gates nothing on Rust tests');
  for (const [run, commands] of gateSteps) {
    const code = assertRunsAndCanFail(run, 'a cargo test step');
    for (const command of cargoTestCommands(code)) {
      assert.match(command, /cargo\s+test\s+--workspace/, `${where(run)} runs a narrowed cargo test: ${command}`);
      assert.doesNotMatch(command, NARROWS, `${where(run)} restricts which Rust tests run: ${command}`);
    }
  }
});

test('every cargo clippy step in CI lints the whole workspace with -D warnings', () => {
  const runs = stepsMatching(/\bcargo\s+clippy\b/);
  assert.ok(runs.length > 0, 'no workflow step runs cargo clippy — CI gates nothing on lints');
  for (const run of runs) {
    const code = assertRunsAndCanFail(run, 'a cargo clippy step');
    assert.match(code, /--workspace/, `${where(run)} lints less than the workspace: ${code}`);
    assert.match(code, /--all-targets/, `${where(run)} skips test targets, so an unused import in a test ships: ${code}`);
    assert.match(code, /(-D warnings|--deny warnings)/, `${where(run)} lets warnings through: ${code}`);
  }
});

test('CI runs this guard, so a re-narrowed gate fails in the gate it guards', () => {
  const runs = stepsMatching(/\bgate-coverage\.test\.ts\b/);
  assert.ok(runs.length > 0, 'no workflow step runs tests/gate-coverage.test.ts');
  for (const run of runs) {
    const code = assertRunsAndCanFail(run, 'the guard step');
    // Naming the file is not running it: `echo tests/gate-coverage.test.ts` satisfied the first draft.
    assert.match(code, /node\s+--test\b.*gate-coverage\.test\.ts/, `${where(run)} names the guard without running it: ${code}`);
    // Running the file is not running its tests either.
    assert.doesNotMatch(code, SELFSKIP, `${where(run)} runs the guard under a filter that selects no tests: ${code}`);
  }
});

test('the workspace still holds Rust tests outside the engine crate', () => {
  const members = readFileSync(join(root, 'Cargo.toml'), 'utf8').match(/members\s*=\s*\[([^\]]*)\]/);
  assert.ok(members, 'Cargo.toml declares no workspace members');
  const patterns = members![1]!.split(',').map((entry) => entry.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  let files = 0;
  let attrs = 0;
  for (const pattern of patterns) {
    const globbed = pattern.endsWith('/*');
    const base = join(root, globbed ? pattern.slice(0, -2) : pattern);
    const crateDirs = globbed
      ? readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(base, e.name))
      : [base];
    for (const crate of crateDirs) {
      if (crate.endsWith(join('crates', 'engine'))) continue;
      const testsDir = join(crate, 'tests');
      let names: string[];
      try {
        names = readdirSync(testsDir).filter((name) => name.endsWith('.rs'));
      } catch {
        continue;
      }
      files += names.length;
      for (const name of names) {
        attrs += (readFileSync(join(testsDir, name), 'utf8').match(/#\[test\]/g) ?? []).length;
      }
    }
  }
  // Floors on today's discovered counts, not ceilings: deleting suites would otherwise leave the gate command
  // correct while it runs nothing new. Files alone are padding-able — fifteen empty .rs files clear a file count,
  // so the attribute count is the reach the widened gate was bought for.
  assert.ok(files >= 15,
    `only ${files} integration-test files found outside crates/engine (floor 15) — ` +
    'the workspace gate has stopped covering the suites it was widened for');
  assert.ok(attrs >= 150,
    `only ${attrs} #[test] functions found outside crates/engine (floor 150) — ` +
    'the router suites the gate was widened for have been emptied or stubbed out');
});

test('the workflow scanner reads block scalars, step conditions and shell comments', () => {
  const sample = [
    'jobs:',
    '  gate:',
    '    steps:',
    '      - name: inline',
    '        run: cargo test --workspace',
    '      - name: block',
    '        if: false',
    '        run: |',
    '          cargo test -p one',
    '          cargo clippy --all-targets # --workspace',
    '      - name: after',
    '        run: echo done',
  ].join('\n');
  const runs = parseRunCommands(sample, 'sample.yml');
  assert.equal(runs.length, 3, `expected the three run: commands, saw ${runs.map((r) => r.text).join(' / ')}`);
  assert.equal(runs[0]!.text, 'cargo test --workspace');
  // The command lives in the block body, not in the `|` that introduces it.
  assert.match(runs[1]!.text, /cargo test -p one/);
  assert.match(runs[1]!.text, /cargo clippy --all-targets/);
  // The condition belongs to its own step and stops with it.
  assert.equal(runs[1]!.stepIf, 'false');
  assert.equal(runs[2]!.stepIf, undefined);
  // A flag that only appears after `#` is not set, and the narrowing rules see the block body.
  assert.doesNotMatch(executable(runs[1]!.text.split('\n')[1]!), /--workspace/);
  assert.equal(cargoTestCommands(executable(runs[1]!.text)).length, 1);
  assert.match(cargoTestCommands(executable(runs[1]!.text))[0]!, NARROWS);
});
