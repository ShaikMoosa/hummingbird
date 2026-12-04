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

type Run = {
  file: string;
  line: number;
  text: string;
  stepIf?: string;
  stepContinue?: string;
  stepShell?: string;
};
type Key = { key: string; value: string; line: number };

const RUN_KEY = /^(\s*)(?:-\s+)?run:\s*(.*\S)\s*$/;
const STEP_KEY = /^(\s*)(?:-\s+)?(if|continue-on-error|shell):\s*(.+?)\s*$/;

/**
 * `[start, end)` for every list item, so a step's keys can be read as one unit.
 *
 * A scanner that walks `run:` lines and remembers the last `if:` it saw only works while YAML keys happen to be
 * written in the order `if:` then `run:`. Actions reads a mapping, not a sequence, so `if: false` written *below*
 * the `run:` line still switches the step off. The block boundaries are what make key order irrelevant.
 */
function stepBlocks(lines: string[]): Array<[number, number]> {
  const blocks: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(/^(\s*)-(\s|$)/);
    if (!m) continue;
    const indent = m[1]!.length;
    let j = i + 1;
    for (; j < lines.length; j++) {
      const line = lines[j]!;
      if (line.trim() === '') continue;
      const at = line.match(/^\s*/)![0].length;
      if (at < indent) break;
      if (at === indent && /^\s*-(\s|$)/.test(line)) break;
    }
    blocks.push([i, j]);
    i = j - 1;
  }
  return blocks;
}

export function parseRunCommands(yaml: string, file = '<inline>'): Run[] {
  const lines = yaml.split(/\r?\n/);
  const runs: Run[] = [];
  for (const [start, end] of stepBlocks(lines)) {
    const heads: Array<{ at: number; bodyEnd: number; keyCol: number; text: string }> = [];
    for (let i = start; i < end; i++) {
      const m = lines[i]!.match(RUN_KEY);
      if (!m) continue;
      const dashIndent = m[1]!.length;
      const keyCol = lines[i]!.indexOf('run:');
      const head = m[2]!;
      let text = head;
      let bodyEnd = i + 1;
      if (/^[|>][+-]?$/.test(head)) {
        const body: string[] = [];
        let blockIndent = -1;
        for (let j = i + 1; j < end; j++) {
          const line = lines[j]!;
          if (line.trim() === '') {
            body.push('');
            bodyEnd = j + 1;
            continue;
          }
          const at = line.match(/^\s*/)![0].length;
          if (at <= dashIndent) break;
          if (blockIndent < 0) blockIndent = at;
          body.push(line.slice(blockIndent));
          bodyEnd = j + 1;
        }
        text = body.join('\n');
      }
      heads.push({ at: i, bodyEnd, keyCol, text });
    }
    if (heads.length === 0) continue;
    const keys: Record<string, string> = {};
    for (let i = start; i < end; i++) {
      if (heads.some((h) => i > h.at && i < h.bodyEnd)) continue;
      const m = lines[i]!.match(STEP_KEY);
      if (!m) continue;
      // Only a real step key: a nested `with: { shell: … }` child sits at a different column.
      if (lines[i]!.indexOf(`${m[2]}:`) !== heads[0]!.keyCol) continue;
      keys[m[2]!] ??= m[3]!;
    }
    for (const head of heads) {
      runs.push({
        file,
        line: head.at + 1,
        text: head.text,
        stepIf: keys.if,
        stepContinue: keys['continue-on-error'],
        stepShell: keys.shell,
      });
    }
  }
  return runs;
}

/** Keys outside every step block: `jobs.<id>.continue-on-error`, `jobs.<id>.if`, `defaults.run.shell`. */
export function outerKeys(yaml: string, file = '<inline>'): Key[] {
  const lines = yaml.split(/\r?\n/);
  const inside = stepBlocks(lines);
  const found: Key[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (inside.some(([start, end]) => i >= start && i < end)) continue;
    const m = lines[i]!.match(STEP_KEY);
    if (m) found.push({ key: m[2]!, value: m[3]!, line: i + 1 });
  }
  return found;
}

/** Shell comments are not executed, so a flag that only appears after `#` is not set. */
function executable(text: string): string {
  return text
    .split(/\s#/)[0]!
    .replace(/(--[0-9A-Za-z-]+)=/g, '$1 ');
}

function runCommands(): Run[] {
  return workflowFiles().flatMap((file) => parseRunCommands(readFileSync(join(WORKFLOWS, file), 'utf8'), file));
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
 * review of the first version found `--no-run`, `--name`, `--bin` and `--tests` all passing the guard, and a
 * second round found the `--flag=value` spelling passing it too, so `executable()` folds the equals form into
 * the space form before this list is applied. This is the set of spellings that have been *shown* to be caught,
 * not a closed set of cargo's options.
 */
const NARROWS = /\s(-p|--manifest-path|--exclude|--no-run\b|--tests\b|--doc\b|--lib\b|--bins\b|--bin\s+\S+|--benches\b|--examples\b|--name\s+\S+|--test\s+\S+|--bench\s+\S+|--example\s+\S+|--\s+\S)/;

/**
 * Ways a step can run the right command and still never fail. `cargo test --workspace || true` exits 0 on a red
 * suite, and `cargo test --workspace; true` does the same because the step's exit code is the last command's.
 * `&&` is not on this list: `cargo test --workspace && true` still propagates the failure.
 */
const MASKS = /\|\|\s*(?:true|:|exit\s+0\b|echo\b|printf\b|\[)|;\s*(?:true|:|exit\s+0\b|echo\b|printf\b)(?:\s|$|[;&|])/;

/** A step whose condition can never be true executes nothing, whatever its command says. */
const NEVER_RUNS = /(^|[^0-9A-Za-z_.])false([^0-9A-Za-z_.]|$)/;

/**
 * `node --test --test-name-pattern=^$` names the guard and runs none of it, which is the cargo narrowing
 * problem again one layer up. Only applied to the step that runs this file.
 */
const SELFSKIP = /--test-(?:name-pattern|skip-pattern|only)\b/;

/** A single `|` is a pipeline; `||` is a conditional list, which the MASKS rule already owns. */
const BARE_PIPE = /(^|[^|])\|(?!\|)/;

/** The only thing that makes a pipeline propagate the left-hand failure. */
const PIPEFAIL = /set\s+-\w*o\s+pipefail/;

const truthy = (value: string): boolean => /(^|[^0-9A-Za-z_.])true([^0-9A-Za-z_.]|$)/.test(value);

/**
 * A gate command has to be *invoked*. `echo "cargo test --workspace"` contains the string a scanner looks for
 * and runs nothing, which is how the first version of this guard was satisfied for the guard step itself
 * (row N15) and — found by the round-3 review — still was for the test and lint steps.
 *
 * Each command in a chain is analysed on its own: `cargo test --workspace && cargo test -p one` runs one crate,
 * and a rule that read the whole line would apply cargo's narrowing list to the flags of whatever followed.
 */
function segments(text: string): string[] {
  return text.split(/&&|\|\||[;\n]/).map((segment) => segment.trim()).filter(Boolean);
}

const INVOCATION = '(?:[A-Za-z_][A-Za-z0-9_]*=\\S*\\s+)*(?:sudo\\s+|command\\s+|time\\s+)?';
const invoked = (command: string): RegExp => new RegExp(`^${INVOCATION}${command}\\b`);
const CARGO_TEST = invoked('cargo\\s+test');
const CARGO_CLIPPY = invoked('cargo\\s+clippy');
const NODE_TEST = invoked('node\\s+--test');

function gateCommands(text: string, pattern: RegExp): string[] {
  return segments(executable(text)).filter((segment) => pattern.test(segment));
}

const cargoTestCommands = (text: string): string[] => gateCommands(text, CARGO_TEST);
const cargoClippyCommands = (text: string): string[] => gateCommands(text, CARGO_CLIPPY);
const isGuardStep = (run: Run): boolean =>
  gateCommands(run.text, NODE_TEST).some((segment) => segment.includes('gate-coverage.test.ts'))
  || run.text.includes('gate-coverage.test.ts');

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

/**
 * The step-level and job-level ways a workflow makes a correct gate command non-blocking, which no amount of
 * command scanning sees.
 *
 * Actions runs a Linux `run:` step as `bash -e {0}`: `-e` aborts on a failing command, but `-o pipefail` is only
 * added when `shell: bash` is written explicitly. So `cargo test --workspace | tee log` reports the exit code of
 * `tee` and passes on a red suite, and `shell: bash {0}` / `shell: python` drops `-e` as well.
 * `continue-on-error` is the same class at a higher level: the command runs, fails, and the check goes green.
 */
export function blockingDefects(yaml: string, file: string): string[] {
  const runs = parseRunCommands(yaml, file);
  const defects: string[] = [];
  const at = (run: Run) => `${file}:${run.line}`;
  const mentions = (run: Run, pattern: RegExp) =>
    gateCommands(run.text, pattern).length > 0 || pattern.source.includes('gate-coverage') && run.text.includes('gate-coverage.test.ts');
  const gateSteps = runs.filter((run) =>
    mentions(run, CARGO_TEST) || mentions(run, CARGO_CLIPPY) || isGuardStep(run));
  for (const run of gateSteps) {
    if (run.stepContinue !== undefined && truthy(run.stepContinue)) {
      defects.push(`${at(run)} runs a gate with \`continue-on-error: ${run.stepContinue}\`, so a red result cannot fail the check`);
    }
    if (run.stepShell !== undefined && run.stepShell !== 'bash') {
      defects.push(`${at(run)} runs a gate under \`shell: ${run.stepShell}\`, which does not guarantee the fail-fast default shell`);
    }
    const code = executable(run.text);
    if (BARE_PIPE.test(code) && !PIPEFAIL.test(run.text) && run.stepShell !== 'bash') {
      defects.push(`${at(run)} pipes a gate command, so the step reports the last command's exit code instead of cargo's: ${run.text}`);
    }
  }
  for (const key of outerKeys(yaml, file)) {
    if (key.value === undefined) continue;
    if (key.key === 'continue-on-error' && truthy(key.value)) {
      defects.push(`${file}:${key.line} sets job-level \`continue-on-error: ${key.value}\` in a workflow that gates Rust tests`);
    }
    if (key.key === 'if' && NEVER_RUNS.test(key.value)) {
      defects.push(`${file}:${key.line} puts the job behind \`if: ${key.value}\`, so its Rust gate never runs`);
    }
    if (key.key === 'shell' && key.value !== 'bash') {
      defects.push(`${file}:${key.line} defaults gate steps to \`shell: ${key.value}\`, which drops the fail-fast default`);
    }
  }
  return defects;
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
    // npm hands the script to a plain shell, so `cargo test --workspace | tee log` makes npm report tee's
    // status. Same defect class as a piped workflow step, one layer down.
    if (BARE_PIPE.test(executable(body)) && !PIPEFAIL.test(body)) {
      assert.fail(`scripts.${name} pipes a cargo test run, so npm reports the pipe's exit code instead of cargo's: ${body}`);
    }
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
  const runs = runCommands().filter((run) => cargoClippyCommands(executable(run.text)).length > 0);
  assert.ok(runs.length > 0, 'no workflow step runs cargo clippy — CI gates nothing on lints');
  for (const run of runs) {
    const code = assertRunsAndCanFail(run, 'a cargo clippy step');
    assert.match(code, /--workspace/, `${where(run)} lints less than the workspace: ${code}`);
    assert.match(code, /--all-targets/, `${where(run)} skips test targets, so an unused import in a test ships: ${code}`);
    assert.match(code, /(-D warnings|--deny warnings)/, `${where(run)} lets warnings through: ${code}`);
  }
});

test('CI runs this guard, so a re-narrowed gate fails in the gate it guards', () => {
  const runs = runCommands().filter(isGuardStep);
  assert.ok(runs.length > 0, 'no workflow step runs tests/gate-coverage.test.ts');
  for (const run of runs) {
    const code = assertRunsAndCanFail(run, 'the guard step');
    // Naming the file is not running it: `echo tests/gate-coverage.test.ts` satisfied the first draft, and so
    // would `echo "node --test tests/gate-coverage.test.ts"` while it only matched the substring.
    assert.ok(gateCommands(code, NODE_TEST).some((segment) => segment.includes('gate-coverage.test.ts')),
      `${where(run)} names the guard without running it: ${code}`);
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
  // so the attribute count is the reach the widened gate was bought for. Both floors count text, so a
  // `#[cfg(any())]` block keeps an attribute counted while the compiler never builds it: that is a limit, named
  // in the evidence document, and the execution proof remains the workspace step these rules protect.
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

test('no gate step or its job can be made non-blocking', () => {
  for (const file of workflowFiles()) {
    const defects = blockingDefects(readFileSync(join(WORKFLOWS, file), 'utf8'), file);
    assert.deepEqual(defects, [], `these steps run the Rust gate but cannot fail it:\n${defects.join('\n')}`);
  }
  const sample = [
    'jobs:',
    '  gate:',
    '    if: false',
    '    continue-on-error: true',
    '    defaults:',
    '      run:',
    '        shell: bash {0}',
    '    steps:',
    '      - name: test',
    '        run: cargo test --workspace',
    '        continue-on-error: true',
    '      - name: lint',
    '        shell: python',
    '        run: |',
    '          cargo clippy --workspace --all-targets -- -D warnings',
    '      - name: guard',
    '        run: node --test --experimental-strip-types tests/gate-coverage.test.ts | tee log',
  ].join('\n');
  const caught = blockingDefects(sample, 'sample.yml');
  assert.equal(caught.length, 6, `expected six non-blocking shapes, saw:\n${caught.join('\n')}`);
  assert.ok(caught.every((defect) => /continue-on-error|shell|pipes|if: false/.test(defect)), caught.join('\n'));
});

test('a step is read as a block, so its keys are found in any order', () => {
  const sample = [
    'jobs:',
    '  gate:',
    '    steps:',
    '      - name: condition after the command',
    '        run: cargo test --workspace',
    '        if: false',
    '      - continue-on-error: true',
    '        name: mask before the command',
    '        run: cargo test --workspace',
    '      - name: nested child key is not a step key',
    '        run: cargo test --workspace',
    '        with:',
    '          shell: perl',
    '      - name: comment body is not a step key',
    '        run: |',
    '          cargo test --workspace',
    '          # shell: python',
    '          if [ -f target/x ]; then echo yes; fi',
  ].join('\n');
  const runs = parseRunCommands(sample, 'sample.yml');
  assert.equal(runs.length, 4, `expected four steps, saw ${runs.length}`);
  // `if:` below the `run:` line belongs to the same step, and Actions honours it.
  assert.equal(runs[0]!.stepIf, 'false');
  assert.equal(runs[1]!.stepContinue, 'true');
  // A `with:` child and a comment inside the run body are not step keys.
  assert.equal(runs[2]!.stepShell, undefined);
  assert.equal(runs[3]!.stepShell, undefined);
  assert.equal(runs[3]!.stepIf, undefined);
  const caught = blockingDefects(sample, 'sample.yml');
  // One, not two: the `if: false` step belongs to the never-runs rule, which the cargo/clippy/guard tests own.
  assert.equal(caught.length, 1, `expected only the continue-on-error step, saw:\n${caught.join('\n')}`);
  assert.match(caught[0]!, /continue-on-error: true/);
  // The committed workflow is clean, and the scanner sees its three gate steps with the keys belonging to each
  // step, so a condition or override written below the `run:` line is read here rather than skipped. A gate step
  // may carry a condition that can be true and may name bash explicitly; it may not opt out of failing.
  const real = workflowFiles().flatMap((file) =>
    parseRunCommands(readFileSync(join(WORKFLOWS, file), 'utf8'), file));
  const gates = real.filter((run) =>
    cargoTestCommands(executable(run.text)).length > 0
    || cargoClippyCommands(executable(run.text)).length > 0
    || isGuardStep(run));
  assert.equal(gates.length, 3, `expected the test, lint and guard steps, saw ${gates.map(where).join(', ')}`);
  for (const run of gates) {
    if (run.stepContinue !== undefined) {
      assert.ok(!truthy(run.stepContinue), `${where(run)} sets \`continue-on-error: ${run.stepContinue}\`, so it cannot gate`);
    }
    if (run.stepShell !== undefined) {
      assert.equal(run.stepShell, 'bash', `${where(run)} overrides the shell with "${run.stepShell}", which is not the fail-fast default`);
    }
    if (run.stepIf !== undefined) {
      assert.doesNotMatch(run.stepIf, NEVER_RUNS, `${where(run)} sits under \`if: ${run.stepIf}\`, which never runs`);
    }
  }
});
