import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), 'compare.mjs');

function caseReport(name, medianUs, extra = {}) {
  return {
    schemaVersion: 1,
    cases: [{
      name,
      iterations: 3,
      minUs: medianUs,
      medianUs: medianUs,
      maxUs: medianUs,
      connections: 1,
      routed: 1,
      unrouted: 0,
      drcErrors: 0,
      traceLengthNm: 100,
      vias: 0,
      bends: 0,
      qualityHash: 'quality',
      outputHash: 'output',
      allocations: 10,
      score: 100,
      ...extra,
    }],
  };
}

function run(directory, baseline, current, resourceBaseline, resourceCurrent) {
  const paths = ['baseline.json', 'current.json', 'resource-baseline.json', 'resource-current.json']
    .map((name) => join(directory, name));
  writeFileSync(paths[0], JSON.stringify(baseline));
  writeFileSync(paths[1], JSON.stringify(current));
  if (resourceBaseline) writeFileSync(paths[2], JSON.stringify(resourceBaseline));
  if (resourceCurrent) writeFileSync(paths[3], JSON.stringify(resourceCurrent));
  const args = paths.slice(0, 2);
  if (resourceBaseline && resourceCurrent) args.push(paths[2], paths[3]);
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

test('benchmark comparison rejects an incomplete current corpus', () => {
  const directory = mkdtempSync(join(tmpdir(), 'humming-bench-compare-'));
  try {
    const baseline = caseReport('attiny85', 100);
    baseline.cases.push(caseReport('removed-slow-case', 1000).cases[0]);
    const current = caseReport('attiny85', 10);
    const result = run(directory, baseline, current);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /case|corpus/i);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('benchmark comparison rejects duplicate current case names', () => {
  const directory = mkdtempSync(join(tmpdir(), 'humming-bench-compare-'));
  try {
    const baseline = caseReport('first', 100);
    baseline.cases.push(caseReport('second', 100).cases[0]);
    const current = caseReport('first', 10);
    current.cases.push(caseReport('first', 10).cases[0]);
    const result = run(directory, baseline, current);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /unique|case|corpus/i);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('benchmark comparison uses a noise-aware per-case timing gate', () => {
  const directory = mkdtempSync(join(tmpdir(), 'humming-bench-compare-'));
  try {
    const baseline = caseReport('attiny85', 10_000);
    baseline.cases.push(caseReport('small', 10_000).cases[0]);
    const noisy = caseReport('attiny85', 10_500);
    noisy.cases.push(caseReport('small', 10).cases[0]);
    assert.equal(run(directory, baseline, noisy).status, 0);
    const regressed = caseReport('attiny85', 11_500);
    regressed.cases.push(caseReport('small', 10).cases[0]);
    const result = run(directory, baseline, regressed);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /timing regressed/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('benchmark comparison includes CLI output and quality hashes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'humming-bench-compare-'));
  try {
    const cargo = caseReport('attiny85', 100);
    const optimized = caseReport('attiny85', 10);
    const resourceBaseline = caseReport('attiny85', 100);
    const resourceCurrent = caseReport('attiny85', 10, { outputHash: 'changed-output', allocations: 5 });
    const result = run(directory, cargo, optimized, resourceBaseline, resourceCurrent);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /outputHash/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
