// Round-5 battery: mutate the workflow into each claimed bypass, run tests/gate-coverage.test.ts, record red/green.
// Committed so the log it writes can be re-derived by anyone: `node scripts/gate-coverage-battery.mjs`.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const WF = '.github/workflows/native-router-benchmark.yml';
// argv[2] = log path, argv[3] = the guard to attack. The default is the working copy; passing a copy of the
// committed guard is how the same rows are measured "before" and "after" without stashing anything.
const GUARD_FILE = process.argv[3] ?? 'tests/gate-coverage.test.ts';
const GUARD = ['--test', '--test-reporter=tap', '--experimental-strip-types', GUARD_FILE];
const NL = String.fromCharCode(10);
const ESC = String.fromCharCode(27);
const out = process.argv[2] ?? 'artifacts/native-router/gate-140-battery-r5.log';

// The working copy is CRLF (core.autocrlf=true). Mutate on LF text and write back with the original EOL so a
// mutation that spans a line break cannot silently match nothing.
const wfRaw = readFileSync(WF, 'latin1');
const EOL = wfRaw.includes(String.fromCharCode(13)) ? String.fromCharCode(13) + NL : NL;
const toLf = (s) => s.replace(/\r\n/g, NL);
const fromLf = (s) => s.split(NL).join(EOL);

// Each row: the shape to install, what it is supposed to prove, and the verdict the fixed guard must give.
const rows = [
  ['R1', 'attack', 'folded scalar `run: >` splits the gate command across lines', (t) =>
    t.replace('        run: cargo test --workspace' + NL,
      '        run: >' + NL + '          cargo test --workspace' + NL + '          --no-run' + NL), 'red'],
  ['R1b', 'control', 'folded scalar that stays one honest command', (t) =>
    t.replace('        run: cargo test --workspace' + NL,
      '        run: >' + NL + '          cargo test --workspace' + NL), 'green'],
  ['R2', 'attack', 'backslash continuation inside `run: |` hides the flag on the next line', (t) =>
    t.replace('      - name: Test Rust workspace' + NL + '        run: cargo test --workspace' + NL,
      '      - name: Test Rust workspace' + NL + '        run: |' + NL + '          cargo test --workspace \\'
      + NL + '            --no-run' + NL), 'red'],
  ['R2b', 'control', 'backslash continuation that adds no narrowing', (t) =>
    t.replace('      - name: Test Rust workspace' + NL + '        run: cargo test --workspace' + NL,
      '      - name: Test Rust workspace' + NL + '        run: |' + NL + '          cargo test --workspace \\'
      + NL + '            --locked' + NL), 'green'],
  ['R3', 'attack', 'clippy excludes a crate', (t) =>
    t.replace('cargo clippy --workspace --all-targets', 'cargo clippy --workspace --exclude humming-router-cli --all-targets'), 'red'],
  ['R3b', 'attack', 'clippy stops linting all targets', (t) =>
    t.replace('cargo clippy --workspace --all-targets -- -D warnings', 'cargo clippy --workspace --tests -- -D warnings'), 'red'],
  ['R3c', 'attack', 'the rustc tail caps the lints the step claims to deny', (t) =>
    t.replace('--all-targets -- -D warnings', '--all-targets -- --cap-lints=allow -D warnings'), 'red'],
  ['R3d', 'control', 'clippy with an extra harmless rustc flag', (t) =>
    t.replace('--all-targets -- -D warnings', '--all-targets --color never -- -D warnings'), 'green'],
  ['R4', 'attack', 'job-level RUSTFLAGS caps every lint', (t) =>
    t.replace('    runs-on: ubuntu-latest' + NL,
      '    runs-on: ubuntu-latest' + NL + '    env:' + NL + '      RUSTFLAGS: --cap-lints=allow' + NL), 'red'],
  ['R4b', 'attack', 'step-level RUSTFLAGS caps the lint step', (t) =>
    t.replace('      - name: Lint Rust workspace' + NL,
      '      - name: Lint Rust workspace' + NL + '        env:' + NL + '          RUSTFLAGS: --cap-lints=allow -A warnings' + NL), 'red'],
  ['R4c', 'control', 'an env entry that cannot weaken a gate', (t) =>
    t.replace('    runs-on: ubuntu-latest' + NL,
      '    runs-on: ubuntu-latest' + NL + '    env:' + NL + '      RUST_BACKTRACE: 1' + NL), 'green'],
  ['R5', 'attack', '`false &&` means the gate command never runs and the step exits 0', (t) =>
    t.replace('run: cargo test --workspace', 'run: false && cargo test --workspace'), 'red'],
  ['R5b', 'attack', '`true ||` means the same thing', (t) =>
    t.replace('run: cargo test --workspace', 'run: true || cargo test --workspace'), 'red'],
  ['R5c', 'control', '`&&` after the gate still propagates the failure', (t) =>
    t.replace('run: cargo test --workspace' + NL, 'run: cargo test --workspace && echo ok' + NL), 'green'],
  ['R6', 'attack', 'a shell comment pretends to set pipefail above a pipe', (t) =>
    t.replace('run: cargo test --workspace' + NL,
      'run: |' + NL + '          # set -o pipefail' + NL + '          cargo test --workspace 2>&1 | tee log' + NL), 'red'],
  ['R6b', 'attack', 'pipefail set after the pipe cannot rescue it', (t) =>
    t.replace('run: cargo test --workspace' + NL,
      'run: |' + NL + '          cargo test --workspace 2>&1 | tee log' + NL + '          set -o pipefail' + NL), 'red'],
  ['R6c', 'control', 'pipefail on the line before the pipe', (t) =>
    t.replace('run: cargo test --workspace' + NL,
      'run: |' + NL + '          set -o pipefail' + NL + '          cargo test --workspace 2>&1 | tee log' + NL), 'green'],
  ['R7', 'attack', 'deleting the pull_request trigger leaves no PR check to fail', (t) =>
    t.replace('  pull_request:' + NL, ''), 'red'],
  ['R7b', 'control', 'an extra trigger beside pull_request', (t) =>
    t.replace('  workflow_dispatch:' + NL, '  workflow_dispatch:' + NL + '  schedule:' + NL + '    - cron: 0 4 * * 1' + NL), 'green'],
  ['R8', 'attack', '`continue-on-error: True` is a YAML boolean the case-sensitive test misses', (t) =>
    t.replace('      - name: Test Rust workspace' + NL,
      '      - name: Test Rust workspace' + NL + '        continue-on-error: True' + NL), 'red'],
  ['R8b', 'attack', '`if: FALSE` never runs and the case-sensitive test misses it', (t) =>
    t.replace('      - name: Lint Rust workspace' + NL,
      '      - name: Lint Rust workspace' + NL + '        if: FALSE' + NL), 'red'],
  ['R8c', 'attack', '`continue-on-error: yes` is truthy under YAML 1.1', (t) =>
    t.replace('      - name: Guard the gate coverage itself' + NL,
      '      - name: Guard the gate coverage itself' + NL + '        continue-on-error: yes' + NL), 'red'],
  ['R8d', 'attack', '`if: False` is the same boolean in another casing', (t) =>
    t.replace('      - name: Guard the gate coverage itself' + NL,
      '      - name: Guard the gate coverage itself' + NL + '        if: False' + NL), 'red'],
  ['R9', 'attack', 'a comment line hides a narrowed command that runs afterwards', (t) =>
    t.replace('run: cargo test --workspace' + NL,
      'run: |' + NL + '          cargo test --workspace' + NL + '          # note' + NL + '          cargo test -p humming-engine' + NL), 'red'],
  ['R10', 'attack', 'a second gate step narrows what the first one widened', (t) =>
    t.replace('      - name: Lint Rust workspace' + NL,
      '      - name: Extra narrowed test' + NL + '        run: cargo test -p humming-router-cli' + NL
      + '      - name: Lint Rust workspace' + NL), 'red'],
  ['I1', 'control', 'a fourth honest gate step is legitimate, not a defect', (t) =>
    t.replace('      - name: Lint Rust workspace' + NL,
      '      - name: Lint Linux host too' + NL + '        run: cargo test --workspace' + NL
      + '      - name: Lint Rust workspace' + NL), 'green'],
  ['A1', 'absence', 'the cargo test step is deleted', (t) =>
    t.replace('      - name: Test Rust workspace' + NL + '        run: cargo test --workspace' + NL, ''), 'red'],
  ['A2', 'absence', 'the clippy step is deleted', (t) =>
    t.replace('      - name: Lint Rust workspace' + NL + '        run: cargo clippy --workspace --all-targets -- -D warnings' + NL, ''), 'red'],
  ['A3', 'absence', 'the guard step is deleted', (t) =>
    t.replace('      - name: Guard the gate coverage itself' + NL + '        run: node --test --experimental-strip-types tests/gate-coverage.test.ts' + NL, ''), 'red'],
  ['A4', 'absence', 'the workflow that carries the gate is deleted', () => null, 'red'],
  ['L1', 'attack', 'a narrowed command held entirely in env: and used as ${{ env.X }} — a round-4 limit, closed in round 5', (t) =>
    t.replace('      - name: Lint Rust workspace' + NL,
      '      - name: Hidden narrowed run' + NL + '        env:' + NL + '          GATE: cargo test -p humming-router-cli' + NL
      + '        run: ${{ env.GATE }}' + NL + '      - name: Lint Rust workspace' + NL), 'red'],
  ['L2', 'limit', 'a # inside a quoted string truncates that line, with an honest gate step still present', (t) =>
    t.replace('      - name: Build release router' + NL,
      '      - name: Quoted hash decoy' + NL + '        run: echo "closes #123" && cargo test --workspace --no-run' + NL
      + '      - name: Build release router' + NL), 'green'],
  ['R11', 'attack', 'a narrowed cargo command parked in an env: value and run as ${{ env.X }}', (t) =>
    t.replace('      - name: Lint Rust workspace' + NL,
      '      - name: Hidden narrowed run' + NL + '        env:' + NL + '          GATE: cargo test -p humming-router-cli --no-run' + NL
      + '        run: ${{ env.GATE }}' + NL + '      - name: Lint Rust workspace' + NL), 'red'],
  ['R11b', 'limit', 'the same trick spelled as a cargo alias or a wrapper script', (t) =>
    t.replace('      - name: Lint Rust workspace' + NL,
      '      - name: Hidden aliased run' + NL + '        env:' + NL + '          GATE: cargo t -p humming-router-cli' + NL
      + '        run: ${{ env.GATE }}' + NL + '      - name: Lint Rust workspace' + NL), 'green'],
  ['R5d', 'control', 'a real condition in front of the gate command still lets it run', (t) =>
    t.replace('run: cargo test --workspace' + NL, 'run: test -f Cargo.toml && cargo test --workspace' + NL), 'green'],
  ['L3', 'limit', 'a #[cfg(any())] above a #[test] keeps the attribute count and drops the test', () => null, 'na'],
];

const strip = (s) => s.replace(new RegExp(ESC + '[[[][0-9;]*m', 'g'), '');

function runGuard() {
  const r = spawnSync(process.execPath, GUARD, { encoding: 'utf8', maxBuffer: 1 << 26 });
  const text = strip((r.stdout ?? '') + (r.stderr ?? ''));
  const num = (re) => Number((text.match(re) ?? []) [0]?.match(/[0-9]+/)?.[0] ?? -1);
  return { exit: r.status, tests: num(/# tests [0-9]+/), pass: num(/# pass [0-9]+/), fail: num(/# fail [0-9]+/), text };
}

const lines = [];
const push = (s) => { lines.push(s); console.log(s); };
push('# SMO-140 round 5 — the battery that proves each new rule bites');
push('harness: scripts/gate-coverage-battery.mjs (committed, so this log is reproducible)');
push('started: ' + new Date().toISOString());
push('rows=' + rows.length + ' eol=' + (EOL === NL ? 'LF' : 'CRLF') + ' guard=' + GUARD.join(' '));
push('guard_sha256=' + createHash('sha256').update(readFileSync(GUARD_FILE)).digest('hex').slice(0, 16) + ' (bytes on disk at run time; a copy of the committed guard hashes as the blob, not as the CRLF working copy)');
push('');
push('## verdicts (class | landed | exit | tests | pass | fail | expected | matched)');

let restoreFailures = 0;
const tallies = { attack: 0, control: 0, absence: 0, limit: 0 };
const matched = { attack: 0, control: 0, absence: 0, limit: 0 };
const results = [];

for (const [id, kind, what, mutate, expect] of rows) {
  const original = readFileSync(WF);
  let landed = false;
  let note = '';
  if (id === 'A4') {
    writeFileSync(WF, Buffer.from('name: gate-less' + NL + 'on:' + NL + '  workflow_dispatch:' + NL + NL + 'jobs:' + NL + '  nothing:' + NL + '    runs-on: ubuntu-latest' + NL + '    steps:' + NL + '      - run: echo hi' + NL, 'utf8'));
    landed = true;
  } else if (id === 'L3') {
    note = 'not a workflow mutation; see gate-140-r5-cfg-any.log for the padding proof';
  } else {
    const before = toLf(original.toString('utf8'));
    const after = mutate(before);
    landed = after !== before;
    if (landed) writeFileSync(WF, Buffer.from(fromLf(after), 'utf8'));
  }
  const res = runGuard();
  if (id !== 'L3') {
    writeFileSync(WF, original);
    if (!readFileSync(WF).equals(original)) restoreFailures++;
  }
  const red = res.exit !== 0;
  const ok = expect === 'na' ? true : landed && (expect === 'red' ? red : !red);
  if (expect !== 'na') tallies[kind]++;
  if (ok && expect !== 'na') matched[kind]++;
  results.push({ id, kind, expect, landed, exit: res.exit, red, ok });
  push(`  ${id.padEnd(4)} | ${kind.padEnd(7)} | landed=${landed ? 'yes' : 'NO  '} | exit=${res.exit} | tests=${res.tests} pass=${res.pass} fail=${res.fail} | expected=${expect} | ${ok ? 'MATCH' : 'MISMATCH'}${note ? ' | ' + note : ''}`);
  if (!ok) push(`         what: ${what}`);
  if (id === 'R1') {
    const firstFail = res.text.split(NL).find((l) => l.includes('not ok'));
    push('         first failing test before the fix: ' + (firstFail ?? '(none — the guard stayed green)'));
  }
}

push('');
push('## counters');
push('rows=' + rows.length + ' attack=' + tallies.attack + ' control=' + tallies.control + ' absence=' + tallies.absence + ' limit=' + tallies.limit);
push('matched_attack=' + matched.attack + ' matched_control=' + matched.control + ' matched_absence=' + matched.absence + ' matched_limit=' + matched.limit);
push('mismatch_rows=' + results.filter((r) => !r.ok).map((r) => r.id).join(','));
push('restore_failures=' + restoreFailures);
push('finished: ' + new Date().toISOString());

const status = spawnSync('git', ['status', '--porcelain', WF], { encoding: 'utf8' });
push('workflow_dirty_after_battery=' + (status.stdout ?? '').trim().split(NL).filter(Boolean).length);
writeFileSync(out, lines.join(NL) + NL);
