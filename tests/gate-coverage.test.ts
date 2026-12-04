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

/**
 * YAML folds a `>` block: lines at the block's own indentation become one line joined by a space, and only a
 * blank line or a deeper indentation keeps a newline. Joining the body with `\n` for every block indicator —
 * what the round-4 scanner did — hands `run: >` plus `cargo test --workspace` plus `--no-run` to `segments()` as
 * two commands, and the flag lands in a segment that nothing checks.
 */
function foldBlockBody(body: string[]): string {
  const lines: string[] = [];
  let pending = '';
  for (const line of body) {
    if (line.trim() === '') {
      if (pending) { lines.push(pending); pending = ''; }
      lines.push('');
      continue;
    }
    if (/^\s/.test(line)) {
      if (pending) { lines.push(pending); pending = ''; }
      lines.push(line);
      continue;
    }
    pending = pending ? `${pending} ${line}` : line;
  }
  if (pending) lines.push(pending);
  return lines.join('\n');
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
      if (/^[|>][+-]?\d*$/.test(head)) {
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
        text = head.startsWith('>') ? foldBlockBody(body) : body.join('\n');
      } else {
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
        if (body.length > 0) text = foldBlockBody([head, ...body]);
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
  const flowDefaults = /\bdefaults\s*:\s*\{[^}]*\bshell\s*:\s*([^,}]+)/.exec(yaml);
  if (flowDefaults) {
    found.push({
      key: 'shell',
      value: unquote(flowDefaults[1]!),
      line: yaml.slice(0, flowDefaults.index).split(/\r?\n/).length,
    });
  }
  return found;
}

function unquote(value: string): string {
  const text = value.trim();
  return text.length >= 2
    && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))
    ? text.slice(1, -1)
    : text;
}

function flowEnvEntries(text: string, line: number): Array<{ key: string; value: string; line: number }> {
  const found: Array<{ key: string; value: string; line: number }> = [];
  for (const match of text.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([^,}]+)/g)) {
    found.push({ key: match[1]!, value: unquote(match[2]!), line });
  }
  return found;
}

/** Every `KEY: value` pair under any `env:` mapping, at job level or step level. */
function envEntries(yaml: string): Array<{ key: string; value: string; line: number }> {
  const lines = yaml.split(/\r?\n/);
  const found: Array<{ key: string; value: string; line: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i]!.match(/^(\s*)(?:-\s+)?env:\s*(.*?)\s*$/);
    if (!head) continue;
    const inline = head[2]!;
    if (inline.startsWith('{')) {
      let flow = inline;
      let j = i + 1;
      while (!flow.includes('}') && j < lines.length) flow += ` ${lines[j++]!.trim()}`;
      found.push(...flowEnvEntries(flow, i + 1));
      continue;
    }
    const indent = lines[i]!.indexOf('env:');
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j]!;
      if (line.trim() === '') continue;
      const at = (line.match(/^\s*/) as [string, string])[0].length;
      if (at <= indent) break;
      const pair = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*):\s*(.*?)\s*$/);
      if (!pair) continue;
      const raw = pair[2]!;
      if (/^[|>][+-]?\d*$/.test(raw)) {
        const body: string[] = [];
        let blockIndent = -1;
        let k = j + 1;
        for (; k < lines.length; k++) {
          const bodyLine = lines[k]!;
          if (bodyLine.trim() === '') {
            body.push('');
            continue;
          }
          const bodyAt = bodyLine.match(/^\s*/)![0].length;
          if (bodyAt <= at) break;
          if (blockIndent < 0) blockIndent = bodyAt;
          body.push(bodyLine.slice(blockIndent));
        }
        found.push({ key: pair[1]!, value: raw.startsWith('>') ? foldBlockBody(body) : body.join('\n'), line: j + 1 });
        j = k - 1;
      } else if (raw !== '') {
        found.push({ key: pair[1]!, value: unquote(raw), line: j + 1 });
      }
    }
  }
  return found;
}

/**
 * Whether the file runs on a pull request. A gate that only runs on push cannot block the merge it is supposed
 * to police, and deleting `pull_request:` from `on:` is invisible to every command rule in this file.
 */
function triggersPullRequest(yaml: string): boolean {
  const lines = yaml.split(/\r?\n/);
  const at = lines.findIndex((line) => /^(?:on|true):(\s.*)?$/.test(line));
  if (at < 0) return false;
  const head = lines[at]!;
  if (/pull_request/.test(head)) {
    return !/paths\s*:\s*\[\s*\]/.test(head) && !/paths-ignore\s*:\s*\[[^\]]*(?:\*\*|\*)[^\]]*\]/.test(head);
  }
  let pullRequest = -1;
  for (let i = at + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === '') continue;
    if (!/^\s/.test(line)) break;
    if (/^\s*-?\s*pull_request\s*:?\s*$/.test(line)) { pullRequest = i; break; }
  }
  if (pullRequest < 0) return false;
  const indent = lines[pullRequest]!.match(/^\s*/)![0].length;
  for (let i = pullRequest + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === '') continue;
    if (line.match(/^\s*/)![0].length <= indent) break;
    if (/^\s*paths\s*:\s*\[\s*\]/.test(line)) return false;
    if (/^\s*paths-ignore\s*:\s*\[[^\]]*(?:\*\*|\*)[^\]]*\]/.test(line)) return false;
    if (/^\s*paths-ignore\s*:\s*$/.test(line)) {
      for (let j = i + 1; j < lines.length; j++) {
        const item = lines[j]!;
        if (item.trim() === '') continue;
        if (item.match(/^\s*/)![0].length <= line.match(/^\s*/)![0].length) break;
        if (/^\s*-\s*['"]?(?:\*\*|\*)['"]?\s*$/.test(item)) return false;
      }
    }
  }
  return true;
}

/**
 * The part of a `run:` body that reaches the shell: a backslash-newline continuation joined into one command,
 * shell comments removed line by line, and the `--flag=value` spelling folded into the space spelling.
 *
 * Cutting the whole body at the first `#`, which is what round 4 did, let a lone comment line hide every command
 * written after it — the same defect the rule existed to close. Cutting each line at its own `#` still cannot see
 * inside a quoted string, so `echo "closes #123" && cargo test --workspace --no-run` truncates that line; that
 * stays a named limit, and the absence floor behind it is what stops it becoming a hole.
 */
function executable(text: string): string {
  return text
    .replace(/\\\r?\n[ \t]*/g, ' ')
    .split('\n')
    .map((line) => line.replace(/(^|\s)#.*$/, ''))
    .join('\n')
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
 * Ways a step can run the right command and still never fail. Any `||` tail masks a red suite unless it is the
 * exceptional `false`/non-zero `exit`/`return` spelling that preserves the failure; enumerating `true`, `:`,
 * `echo` and `sleep` individually only catches the examples somebody happened to write down. The `;` arms are
 * belt-and-braces rather than a shell guarantee: under Actions' `bash -e {0}` a failing gate aborts before
 * `; true` is reached, so `; true` masks only if `-e` is switched off, the step moves to another shell, or the
 * gate sits inside a compound command. A gate step has no reason to end in one, so the shape stays refused.
 * `&&` is not on this list: `cargo test --workspace && true` still propagates the failure.
 */
const MASKS = /\|\|(?!\s*(?:false\b|exit\s+[1-9]\d*\b|return\s+[1-9]\d*\b))|;\s*(?:true|:|exit\s+0\b|echo\b|printf\b)(?:\s|$|[;&|])/;
const BACKGROUND = /(^|[\s;])&(?!>)(?=\s|$)/m;
const ERREXIT_OFF = /\bset\s+(?:\+e\b|\+o\s+errexit\b)/;
const DEAD_BRANCH = /\bif\s+(?:false|0)\s*(?:;|\n)\s*then\b/i;

/**
 * A step whose condition can never be true executes nothing, whatever its command says. Case-insensitive
 * because YAML 1.2 reads `False` and `FALSE` as the boolean, not as the string.
 */
const NEVER_RUNS = /(^|[^0-9A-Za-z_.])false([^0-9A-Za-z_.]|$)/i;

/**
 * `node --test --test-name-pattern=^$` names the guard and runs none of it, which is the cargo narrowing
 * problem again one layer up. Only applied to the step that runs this file.
 */
const SELFSKIP = /--test-(?:name-pattern|skip-pattern|only)\b/;

/** A single `|` is a pipeline; `||` is a conditional list, which the MASKS rule already owns. */
const BARE_PIPE = /(^|[^|])\|(?!\|)/;

/**
 * The only thing that makes a pipeline propagate the left-hand failure, and it has to be reached before the
 * pipe: an `shopt -s pipefail` on the line after `cargo test --workspace | tee log` rescues nothing.
 */
const PIPEFAIL = /set\s+-\w*o\s+pipefail/;

/** True when a gate command is piped and no `set -o pipefail` was executed ahead of that pipe. */
function pipedWithoutPipefail(code: string): boolean {
  const pipe = code.search(BARE_PIPE);
  return pipe >= 0 && !PIPEFAIL.test(code.slice(0, pipe));
}

/**
 * Flags that make a lint non-blocking no matter what the gate command says. `-D warnings` is decoration behind
 * `--cap-lints=allow`, and the same waiver can arrive through `RUSTFLAGS` in an `env:` block instead.
 */
const LINT_WAIVERS = /(--cap-lints|-A\s+\S|--allow\s+\S|--force-warn)/;
const ENV_TOOLCHAIN = /^(?:RUSTFLAGS|CARGO_BUILD_RUSTFLAGS|CARGO_ENCODED_RUSTFLAGS)$/i;
/** An `env:` value that spells a gate command is a gate command wearing a different key name. */
const GATE_IN_VALUE = /\b(?:cargo\s+(?:test|clippy)|node\s+--test)\b/;

const truthy = (value: string): boolean => /(^|[^0-9A-Za-z_.])(?:true|yes|on)([^0-9A-Za-z_.]|$)/i.test(value);

/**
 * A gate command has to be *invoked*. `echo "cargo test --workspace"` contains the string a scanner looks for
 * and runs nothing, which is how the first version of this guard was satisfied for the guard step itself
 * (row N15) and — found by the round-3 review — still was for the test and lint steps.
 *
 * Each command in a chain is analysed on its own: `cargo test --workspace && cargo test -p one` runs one crate,
 * and a rule that read the whole line would apply cargo's narrowing list to the flags of whatever followed.
 */
function segments(text: string): string[] {
  return text.split(/&&|\|\||[;\n]/)
    .map((segment) => segment.trim().replace(/^(?:then|do|else)\s+/, ''))
    .filter(Boolean);
}

/**
 * Bash runs a list left to right and short-circuits it: `A && B` reaches B only when A succeeds, `A || B` only
 * when A fails. So `false && cargo test --workspace` never runs cargo and still exits 0, because `set -e` does
 * not abort on a failing member of an `&&`/`||` list, and `true || cargo test --workspace` is the same hole
 * mirrored. This walks a list the way the shell does and marks each command reachable or not.
 */
const ALWAYS_FALSE = /^(?:false\b|exit\s+[1-9]\d*|return\s+[1-9]\d*)/;
const ALWAYS_TRUE = /^(?:true\b|:|exit\s+0|return\s+0)(?:\s|$)/;

function listParts(list: string): Array<{ body: string; then: string }> {
  const tokens = list.split(/\s*(&&|\|\|)\s*/).map((token) => token.trim()).filter(Boolean);
  const parts: Array<{ body: string; then: string }> = [];
  for (let i = 0; i < tokens.length; i += 2) parts.push({ body: tokens[i] ?? '', then: tokens[i + 1] ?? '' });
  return parts;
}

function walkLists(text: string): Array<{ body: string; live: boolean }> {
  const walked: Array<{ body: string; live: boolean }> = [];
  for (const list of text.split(/[;\n]/)) {
    let status: 'true' | 'false' | 'unknown' = 'unknown';
    let live = true;
    for (const { body, then } of listParts(list)) {
      if (!body) continue;
      walked.push({ body, live });
      if (live) status = ALWAYS_FALSE.test(body) ? 'false' : ALWAYS_TRUE.test(body) ? 'true' : 'unknown';
      live = then === '&&' ? status !== 'false' : then === '||' ? status !== 'true' : true;
    }
  }
  return walked;
}

const INVOCATION = '(?:[A-Za-z_][A-Za-z0-9_]*=\\S*\\s+)*(?:sudo\\s+|command\\s+|time\\s+)?';
const invoked = (command: string): RegExp => new RegExp(`^${INVOCATION}${command}\\b`);
const CARGO_TEST = invoked('cargo\\s+test');
const CARGO_CLIPPY = invoked('cargo\\s+clippy');
const NODE_TEST = invoked('node\\s+--test');
/** SMO-181: the only gate that type-checks the tests; node --test and vitest strip types unchecked. */
const NPM_TYPECHECK = invoked('npm\\s+run\\s+typecheck');

function gateCommands(text: string, pattern: RegExp): string[] {
  return segments(executable(text)).filter((segment) => pattern.test(segment));
}

const cargoTestCommands = (text: string): string[] => gateCommands(text, CARGO_TEST);
const cargoClippyCommands = (text: string): string[] => gateCommands(text, CARGO_CLIPPY);
const isGuardStep = (run: Run): boolean =>
  gateCommands(run.text, NODE_TEST).some((segment) => segment.includes('gate-coverage.test.ts'))
  || run.text.includes('gate-coverage.test.ts');

const where = (run: Run): string => `${run.file}:${run.line}`;

function commandDefects(run: Run): string[] {
  const code = executable(run.text);
  const defects: string[] = [];
  if (MASKS.test(code)) {
    defects.push(`${where(run)} masks its own exit code, so a red result still passes: ${run.text}`);
  }
  if (BACKGROUND.test(code)) {
    defects.push(`${where(run)} backgrounds the gate, so the step can exit 0 before cargo finishes: ${run.text}`);
  }
  if (ERREXIT_OFF.test(code)) {
    defects.push(`${where(run)} disables errexit, so a later command can replace the gate's failing status: ${run.text}`);
  }
  if (DEAD_BRANCH.test(code)) {
    defects.push(`${where(run)} puts the gate in an \`if false; then\` branch that never runs: ${run.text}`);
  }
  for (const part of walkLists(code)) {
    if (!part.live && GATE_IN_VALUE.test(part.body)) {
      defects.push(`${where(run)} is short-circuited by the command in front of it, so it never runs and the step exits 0: ${run.text}`);
    }
  }
  return defects;
}

/** The ways a correctly-written command can still gate nothing. */
function assertRunsAndCanFail(run: Run, what: string): string {
  const defects = commandDefects(run);
  assert.deepEqual(defects, [], defects.join('\n'));
  if (run.stepIf !== undefined) {
    assert.doesNotMatch(run.stepIf, NEVER_RUNS, `${where(run)} ${what} sits under \`if: ${run.stepIf}\`, which never runs: ${run.text}`);
  }
  return executable(run.text);
}

/**
 * The step-level and job-level ways a workflow makes a correct gate command non-blocking, which no amount of
 * command scanning sees.
 *
 * Actions runs a Linux `run:` step as `bash -e {0}`: `-e` aborts on a failing command, but `-o pipefail` is only
 * added when `shell: bash` is written explicitly, and it has to be reached before the pipe. So
 * `cargo test --workspace | tee log` reports the exit code of `tee` and passes on a red suite, and
 * `shell: bash {0}` / `shell: python` drops `-e` as well.
 * `continue-on-error` is the same class at a higher level: the command runs, fails, and the check goes green.
 * Round 5 added the two layers the command text cannot show: an `env:` block that caps the lints or holds the
 * narrowed command itself, and a workflow whose triggers never fire on a pull request.
 */
export function blockingDefects(yaml: string, file: string): string[] {
  const runs = parseRunCommands(yaml, file);
  const defects: string[] = [];
  const at = (run: Run) => `${file}:${run.line}`;
  const mentions = (run: Run, pattern: RegExp) =>
    gateCommands(run.text, pattern).length > 0 || pattern.source.includes('gate-coverage') && run.text.includes('gate-coverage.test.ts');
  const gateSteps = runs.filter((run) =>
    mentions(run, CARGO_TEST) || mentions(run, CARGO_CLIPPY) || mentions(run, NPM_TYPECHECK) || isGuardStep(run));
  for (const run of gateSteps) {
    defects.push(...commandDefects(run));
    if (run.stepContinue !== undefined && truthy(run.stepContinue)) {
      defects.push(`${at(run)} runs a gate with \`continue-on-error: ${run.stepContinue}\`, so a red result cannot fail the check`);
    }
    if (run.stepShell !== undefined && run.stepShell !== 'bash') {
      defects.push(`${at(run)} runs a gate under \`shell: ${run.stepShell}\`, which does not guarantee the fail-fast default shell`);
    }
    const code = executable(run.text);
    if (run.stepShell !== 'bash' && pipedWithoutPipefail(code)) {
      defects.push(`${at(run)} pipes a gate command without reaching \`set -o pipefail\` first, so the step reports the last command's exit code instead of cargo's: ${run.text}`);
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
  // An environment value reaches the same gate from outside the command text: RUSTFLAGS can cap the lints that
  // `-D warnings` is there to enforce, and a whole narrowed command can be parked in a key and run as
  // `${{ env.X }}`, which is why a value spelling a gate command is scanned as one.
  for (const entry of envEntries(yaml)) {
    if (ENV_TOOLCHAIN.test(entry.key) && LINT_WAIVERS.test(executable(entry.value))) {
      defects.push(`${file}:${entry.line} sets \`${entry.key}\` to a value that caps or allows lints, so the gate step's \`-D warnings\` cannot fail anything`);
    }
    if (GATE_IN_VALUE.test(entry.value)) {
      for (const command of cargoTestCommands(executable(entry.value)).concat(cargoClippyCommands(executable(entry.value)))) {
        if (!/cargo\s+(?:test|clippy)\s+--workspace/.test(command) || NARROWS.test(command)) {
          defects.push(`${file}:${entry.line} holds a narrowed gate command in \`${entry.key}\`, so the step runs it through \${{ env.* }} without the scanner ever reading it`);
        }
      }
    }
  }
  if (gateSteps.length > 0 && !triggersPullRequest(yaml)) {
    defects.push(`${file} gates the Rust workspace but is not triggered by \`pull_request\`, so no check can fail on a pull request`);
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
    if (pipedWithoutPipefail(executable(body))) {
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
    for (const command of cargoClippyCommands(code)) {
      // cargo hands everything after a bare `--` to rustc, so the narrowing list belongs to the left half and
      // the lint-waiver list to the right one. Reading the whole line would flag `-- -D warnings` as a filter.
      const cut = command.indexOf(' -- ');
      const head = cut < 0 ? command : command.slice(0, cut);
      const tail = cut < 0 ? '' : command.slice(cut + 4);
      assert.match(head, /--workspace/, `${where(run)} lints less than the workspace: ${command}`);
      assert.match(head, /--all-targets/, `${where(run)} skips test targets, so an unused import in a test ships: ${command}`);
      assert.doesNotMatch(head, NARROWS, `${where(run)} restricts which crates clippy lints: ${command}`);
      assert.match(command, /(-D warnings|--deny warnings)/, `${where(run)} lets warnings through: ${command}`);
      assert.doesNotMatch(tail, LINT_WAIVERS, `${where(run)} asks rustc to cap or allow the lints this step denies: ${command}`);
    }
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

test('CI type-checks the tests and server code with the strict root tsconfig', () => {
  // The script is the gate's definition, so it is pinned: `tsc -p tsconfig.json --noCheck` or a second config
  // narrower than this one would keep the step and drop the check.
  assert.equal(scripts().typecheck, 'tsc -p tsconfig.json', 'package.json "typecheck" must run tsc on the root tsconfig');
  const config = JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8')) as {
    compilerOptions?: Record<string, unknown>;
    include?: string[];
    exclude?: string[];
    files?: string[];
  };
  const options = config.compilerOptions ?? {};
  assert.equal(options.strict, true, 'the root tsconfig must be strict');
  assert.equal(options.noEmit, true, 'the root tsconfig must not emit');
  assert.ok(!('noCheck' in options), 'the root tsconfig turns type checking off with noCheck');
  for (const glob of ['src/**/*.ts', 'tests/**/*.ts', 'tests/**/*.tsx']) {
    assert.ok(config.include?.includes(glob), `the root tsconfig no longer includes ${glob}`);
  }
  assert.equal(config.exclude, undefined, 'the root tsconfig excludes files from the typecheck');
  assert.equal(config.files, undefined, 'a files list would replace the include globs');

  const runs = runCommands().filter((run) => gateCommands(run.text, NPM_TYPECHECK).length > 0);
  assert.ok(runs.length > 0, 'no workflow step runs npm run typecheck, so a type error in a test merges green');
  for (const run of runs) assertRunsAndCanFail(run, 'the typecheck step');

  const sample = [
    'on: [pull_request]',
    'jobs:',
    '  node:',
    '    steps:',
    '      - name: typecheck',
    '        run: npm run typecheck',
    '        continue-on-error: true',
  ].join('\n');
  assert.equal(blockingDefects(sample, 'sample.yml').length, 1, 'a non-blocking typecheck step must be refused');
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
    'on:',
    '  push:',
    '    branches: [main]',
    'jobs:',
    '  gate:',
    '    if: false',
    '    continue-on-error: true',
    '    env:',
    '      RUSTFLAGS: --cap-lints=allow',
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
    '      - name: rescued too late',
    '        run: |',
    '          cargo test --workspace 2>&1 | tee log',
    '          set -o pipefail',
    '      - name: gate in an env value',
    '        env:',
    '          GATE: cargo test -p humming-router-cli',
    '        run: ${{ env.GATE }}',
  ].join('\n');
  const caught = blockingDefects(sample, 'sample.yml');
  assert.ok(caught.length >= 10, `expected at least ten non-blocking shapes, saw:\n${caught.join('\n')}`);
  for (const [name, pattern] of [
    ['job continue-on-error', /job-level `continue-on-error: true`/],
    ['job if false', /puts the job behind `if: false`/],
    ['job default shell', /defaults gate steps to `shell: bash \{0\}`/],
    ['step continue-on-error', /runs a gate with `continue-on-error: true`/],
    ['step shell', /runs a gate under `shell: python`/],
    ['env lint waiver', /sets `RUSTFLAGS` to a value that caps or allows lints/],
    ['env-held command', /holds a narrowed gate command in `GATE`/],
    ['trigger scope', /not triggered by `pull_request`/],
  ] as Array<[string, RegExp]>) {
    assert.ok(caught.some((defect) => pattern.test(defect)), `missing ${name} in:\n${caught.join('\n')}`);
  }
  assert.ok(caught.filter((defect) => /pipes a gate command/.test(defect)).length >= 2,
    `expected both the bare pipe and the too-late pipefail, saw:\n${caught.join('\n')}`);
});

test('a step is read as a block, so its keys are found in any order', () => {
  const sample = [
    'on:',
    '  pull_request:',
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
  // The committed workflow is clean, and the scanner sees its gate steps with the keys belonging to each step, so
  // a condition or override written below the `run:` line is read here rather than skipped. A floor with named
  // members, not a snapshot of today's count: adding a fourth honest gate step is legitimate, and an assertion
  // that fails because the tree grew is the defect this document condemns in its own controls.
  const real = workflowFiles().flatMap((file) =>
    parseRunCommands(readFileSync(join(WORKFLOWS, file), 'utf8'), file));
  const gates = real.filter((run) =>
    cargoTestCommands(executable(run.text)).length > 0
    || cargoClippyCommands(executable(run.text)).length > 0
    || isGuardStep(run));
  assert.ok(gates.length >= 3, `expected at least the test, lint and guard steps, saw ${gates.map(where).join(', ') || 'none'}`);
  for (const [name, has] of [
    ['a cargo test step', (run: Run) => cargoTestCommands(executable(run.text)).length > 0],
    ['a cargo clippy step', (run: Run) => cargoClippyCommands(executable(run.text)).length > 0],
    ['the guard step', (run: Run) => isGuardStep(run)],
  ] as Array<[string, (run: Run) => boolean]>) {
    assert.ok(gates.some(has), `the scanner found no ${name} in the committed workflows`);
  }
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

test('a gate command that continues onto the next line is still read as one command', () => {
  const folded = parseRunCommands([
    'on:',
    '  pull_request:',
    'jobs:',
    '  gate:',
    '    steps:',
    '      - name: folded',
    '        run: >',
    '          cargo test --workspace',
    '          --no-run',
  ].join('\n'), 'folded.yml');
  assert.equal(folded.length, 1, `expected the folded step, saw ${folded.length}`);
  // YAML folds lines written at the block's own indentation into one line, which is what the runner executes.
  assert.equal(folded[0]!.text, 'cargo test --workspace --no-run');
  const foldedCommands = cargoTestCommands(executable(folded[0]!.text));
  assert.equal(foldedCommands.length, 1, foldedCommands.join(' / '));
  assert.match(foldedCommands[0]!, NARROWS, 'the continuation flag landed in a segment nothing checks');
  assert.ok(triggersPullRequest([
    'on:',
    '  pull_request:',
  ].join('\n')), 'a list-less trigger was not read');
  // Deeper indentation inside a folded block keeps its newline, so two commands stay two commands.
  const deeper = parseRunCommands([
    'jobs:',
    '  gate:',
    '    steps:',
    '      - run: >',
    '          cargo test --workspace',
    '            echo kept apart',
  ].join('\n'), 'deeper.yml');
  assert.equal(deeper[0]!.text.split('\n').length, 2, JSON.stringify(deeper[0]!.text));
  // A shell backslash continues the command, so the flag is part of it here too.
  const escaped = parseRunCommands([
    'jobs:',
    '  gate:',
    '    steps:',
    '      - run: |',
    '          cargo test --workspace \\',
    '            --no-run',
  ].join('\n'), 'escaped.yml');
  const escapedCommands = cargoTestCommands(executable(escaped[0]!.text));
  assert.equal(escapedCommands.length, 1, escapedCommands.join(' / '));
  assert.match(escapedCommands[0]!, NARROWS, 'a continued flag was checked as its own command');
  // Bash runs a list left to right and short-circuits it, so a gate behind a command that cannot succeed never
  // runs — and the tail of that same list does run, because the list keeps the last executed status.
  const dead = walkLists('false && cargo test --workspace');
  assert.deepEqual(dead.map((part) => [part.body, part.live]), [
    ['false', true],
    ['cargo test --workspace', false],
  ], dead.map((part) => `${part.body}=${part.live}`).join(' / '));
  const chained = walkLists('true || cargo test --workspace && echo ok');
  assert.deepEqual(chained.map((part) => [part.body, part.live]), [
    ['true', true],
    ['cargo test --workspace', false],
    ['echo ok', true],
  ], chained.map((part) => `${part.body}=${part.live}`).join(' / '));
  assert.ok(walkLists('test -f Cargo.toml && cargo test --workspace').every((part) => part.live),
    'a condition that can be false must not make a gate command look dead');
  // YAML 1.2 reads `False` as the boolean and Actions treats `yes`/`on` as truthy, so casing is not a defence.
  assert.match('FALSE', NEVER_RUNS);
  assert.ok(truthy('True') && truthy('yes') && truthy('On'), 'a truthy spelling the guard still accepts');
  assert.ok(!truthy('false'), 'a false value reads as truthy, so honest steps would be flagged too');
});

test('a plain multiline run scalar is folded before the gate rules read it', () => {
  const folded = parseRunCommands([
    'on:',
    '  pull_request:',
    'jobs:',
    '  gate:',
    '    steps:',
    '      - name: plain multiline',
    '        run: cargo test --workspace',
    '          --no-run',
  ].join('\n'), 'plain.yml');
  assert.equal(folded.length, 1, `expected the plain multiline step, saw ${folded.length}`);
  assert.equal(folded[0]!.text, 'cargo test --workspace --no-run');
  const commands = cargoTestCommands(executable(folded[0]!.text));
  assert.equal(commands.length, 1, commands.join(' / '));
  assert.match(commands[0]!, NARROWS, 'the folded continuation flag landed in a segment nothing checks');
});

test('shell control words do not hide a live gate, but a false branch never runs it', () => {
  const live = parseRunCommands([
    'on:',
    '  pull_request:',
    'jobs:',
    '  gate:',
    '    steps:',
    '      - run: if true; then cargo test --workspace; fi',
  ].join('\n'), 'live-branch.yml');
  assert.equal(cargoTestCommands(executable(live[0]!.text)).length, 1,
    'the `then` keyword hid a gate command that does run');
  const dead = blockingDefects([
    'on:',
    '  pull_request:',
    'jobs:',
    '  gate:',
    '    steps:',
    '      - run: if false; then cargo test --workspace; fi',
  ].join('\n'), 'dead-branch.yml');
  assert.ok(dead.some((defect) => /if false|never runs/.test(defect)),
    `a false branch ran no gate but was not refused:\n${dead.join('\n')}`);
});

test('a gate cannot be backgrounded, masked by an arbitrary || tail, or run after set +e', () => {
  const sample = [
    'on:',
    '  pull_request:',
    'jobs:',
    '  gate:',
    '    steps:',
    '      - run: cargo test --workspace &',
    '      - run: cargo test --workspace || (exit 0)',
    '      - run: cargo test --workspace || { true; }',
    '      - run: cargo test --workspace || sleep 1',
    '      - run: |',
    '          set +e',
    '          cargo test --workspace',
    '          pwd',
  ].join('\n');
  const caught = blockingDefects(sample, 'masks.yml');
  assert.ok(caught.some((defect) => /background/.test(defect)), caught.join('\n'));
  assert.ok(caught.filter((defect) => /masks its own exit code/.test(defect)).length >= 3, caught.join('\n'));
  assert.ok(caught.some((defect) => /set \+e|errexit/.test(defect)), caught.join('\n'));
  const preserved = blockingDefects([
    'on:',
    '  pull_request:',
    'jobs:',
    '  gate:',
    '    steps:',
    '      - run: cargo test --workspace || exit 1',
  ].join('\n'), 'preserved.yml');
  assert.deepEqual(preserved, [], `a non-zero exit tail preserves the failure:\n${preserved.join('\n')}`);
});

test('flow and folded env maps and flow defaults are scanned like their block forms', () => {
  const sample = [
    'on:',
    '  pull_request:',
    'jobs:',
    '  gate:',
    '    runs-on: ubuntu-latest',
    '    defaults: { run: { shell: pwsh } }',
    '    env: { RUSTFLAGS: --cap-lints=allow }',
    '    steps:',
    '      - run: cargo clippy --workspace --all-targets -- -D warnings',
    '      - env:',
    '          GATE: >-',
    '            cargo test -p humming-router-cli',
    '        run: ${{ env.GATE }}',
    '      - env: { CARGO_BUILD_RUSTFLAGS: --cap-lints=allow }',
    '        run: cargo test --workspace',
    '      - env: { GATE: cargo test -p humming-router-cli }',
    '        run: ${{ env.GATE }}',
  ].join('\n');
  const caught = blockingDefects(sample, 'flow.yml');
  for (const [name, pattern] of [
    ['flow default shell', /defaults gate steps to `shell: pwsh`/],
    ['flow RUSTFLAGS', /sets `RUSTFLAGS` to a value that caps or allows lints/],
    ['folded env command', /holds a narrowed gate command in `GATE`/],
    ['build rustflags', /sets `CARGO_BUILD_RUSTFLAGS` to a value that caps or allows lints/],
  ] as Array<[string, RegExp]>) {
    assert.ok(caught.some((defect) => pattern.test(defect)), `missing ${name} in:\n${caught.join('\n')}`);
  }
  assert.ok(caught.filter((defect) => /holds a narrowed gate command in `GATE`/.test(defect)).length >= 2,
    `both folded and flow env commands must be caught:\n${caught.join('\n')}`);
});

test('only provably empty pull_request path filters are refused', () => {
  const workflow = (filter: string) => [
    'on:',
    '  pull_request:',
    ...filter.split('\n'),
    'jobs:',
    '  gate:',
    '    steps:',
    '      - run: cargo test --workspace',
  ].join('\n');
  assert.ok(triggersPullRequest(workflow('    paths: [no-such-file-xyz.md]')),
    'a future PR can add that path; the scanner must not claim it can never fire');
  assert.ok(!triggersPullRequest(workflow('    paths: []')), 'an empty paths list matches no PR');
  assert.ok(!triggersPullRequest(workflow("    paths-ignore: ['**']")), 'paths-ignore ** excludes every PR');
});
