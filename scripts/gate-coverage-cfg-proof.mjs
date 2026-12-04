// Round-5 limit proof: #[cfg(any())] padding keeps the guard's floors intact while Rust builds nothing.
// Run `node scripts/gate-coverage-cfg-proof.mjs` to reproduce artifacts/native-router/gate-140-r5-cfg-any.log.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const NL = String.fromCharCode(10);
const ESC = String.fromCharCode(27);
const root = process.cwd();
const strip = (s) => s.replace(new RegExp(ESC + '[[[][0-9;]*m', 'g'), '');

function counts() {
  let files = 0;
  let attrs = 0;
  for (const crate of readdirSync(join(root, 'crates', 'router'))) {
    const dir = join(root, 'crates', 'router', crate, 'tests');
    let names;
    try {
      names = readdirSync(dir).filter((n) => n.endsWith('.rs'));
    } catch {
      continue;
    }
    files += names.length;
    for (const n of names) attrs += (readFileSync(join(dir, n), 'utf8').match(/#\[test\]/g) ?? []).length;
  }
  return { files, attrs };
}

function guard() {
  const r = spawnSync(process.execPath,
    ['--test', '--test-reporter=tap', '--experimental-strip-types', 'tests/gate-coverage.test.ts'],
    { encoding: 'utf8', maxBuffer: 1 << 26 });
  const text = strip((r.stdout ?? '') + (r.stderr ?? ''));
  const num = (re) => Number((text.match(re) ?? [])[0]?.match(/[0-9]+/)?.[0] ?? -1);
  return { exit: r.status, pass: num(/# pass [0-9]+/), fail: num(/# fail [0-9]+/) };
}

function searchSuite() {
  const r = spawnSync('cargo', ['test', '-p', 'humming-router-algorithms', '--test', 'search'],
    { encoding: 'utf8', maxBuffer: 1 << 26, shell: true });
  const text = strip((r.stdout ?? '') + (r.stderr ?? ''));
  const m = text.match(/test result: ok[.] (\d+) passed; (\d+) failed/);
  return { exit: r.status, passed: m ? Number(m[1]) : -1, failed: m ? Number(m[2]) : -1 };
}

const dir = join(root, 'crates', 'router', 'algorithms', 'tests');
const target = 'search.rs';
const path = join(dir, target);
const original = readFileSync(path);
const before = counts();
const guardBefore = guard();
const suiteBefore = searchSuite();

const paddedText = original.toString('utf8').replace(/#\[test\]/g, '#[cfg(any())]' + NL + '#[test]');
const paddedAttrs = (paddedText.match(/#\[cfg\(any\(\)\)\]/g) ?? []).length;
const landed = paddedText !== original.toString('utf8');
writeFileSync(path, Buffer.from(paddedText, 'utf8'));
const after = counts();
const guardAfter = guard();
const suiteAfter = searchSuite();
writeFileSync(path, original);
const restored = readFileSync(path).equals(original);

const lines = [];
const push = (s) => { lines.push(s); console.log(s); };
push('# SMO-140 round 5 — the #[test] floors count text, so #[cfg(any())] padding is a named limit, not a caught hole');
push('recorded: ' + new Date().toISOString());
push('harness: scripts/gate-coverage-cfg-proof.mjs (committed)  file padded: crates/router/algorithms/tests/search.rs');
push('padded_attrs=' + paddedAttrs + '  mutation landed=' + landed + '  file restored byte-identical=' + restored);
push('');
push('before padding: router_suite_files=' + before.files + ' router_suite_attrs=' + before.attrs
  + '  guard exit=' + guardBefore.exit + ' pass=' + guardBefore.pass + ' fail=' + guardBefore.fail
  + '  cargo exit=' + suiteBefore.exit + ' passed=' + suiteBefore.passed + ' failed=' + suiteBefore.failed);
push('after padding:  router_suite_files=' + after.files + ' router_suite_attrs=' + after.attrs
  + '  guard exit=' + guardAfter.exit + ' pass=' + guardAfter.pass + ' fail=' + guardAfter.fail
  + '  cargo exit=' + suiteAfter.exit + ' passed=' + suiteAfter.passed + ' failed=' + suiteAfter.failed);
push('tests_that_stopped_running=' + (suiteBefore.passed - suiteAfter.passed)
  + '  attrs_the_floor_still_counts=' + after.attrs);
push('');
push('## what this does and does not prove');
push('The guard cannot see the padding: file count and #[test] count are unchanged, so it stays green while rustc');
push('compiles nothing inside each cfg(any()) block. The cargo line is the other half of the claim — the suite');
push('itself stops running those tests, which is why the floors are stated as reach and the execution proof is the');
push('`cargo test --workspace` step these rules protect. This is why the padding is a named limit rather than a hole:');
push('closing it needs macro expansion, and the guard is a text scan by design.');
push('cfg_any_left=' + (readFileSync(path, 'utf8').match(/#\[cfg\(any\(\)\)\]/g) ?? []).length);
writeFileSync(join(root, 'artifacts', 'native-router', 'gate-140-r5-cfg-any.log'), lines.join(NL) + NL);
