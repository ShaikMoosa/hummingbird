import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const [baselinePath, currentPath, resourceBaselinePath, resourceCurrentPath] = process.argv.slice(2);
assert.ok(baselinePath && currentPath, 'usage: node benches/compare.mjs <baseline-cargo> <current-cargo> [baseline-cli] [current-cli]');

function caseMap(report, label) {
  assert.ok(Array.isArray(report.cases), `${label} cases must be an array`);
  const map = new Map();
  for (const item of report.cases) {
    assert.ok(item.name, `${label} case name is missing`);
    assert.ok(!map.has(item.name), `${label} case names must be unique: ${item.name}`);
    map.set(item.name, item);
  }
  return map;
}

function assertSameCases(before, current, label) {
  assert.equal(current.size, before.size, `${label} corpus size changed`);
  for (const name of before.keys()) {
    assert.ok(current.has(name), `${label} corpus is missing case ${name}`);
  }
}

const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
const current = JSON.parse(readFileSync(currentPath, 'utf8'));
const before = caseMap(baseline, 'baseline');
const after = caseMap(current, 'current');
assertSameCases(before, after, 'benchmark');
const qualityFields = ['connections', 'routed', 'unrouted', 'drcErrors', 'traceLengthNm', 'vias', 'bends', 'qualityHash'];
let beforeTotal = 0;
let afterTotal = 0;

for (const item of current.cases) {
  const previous = before.get(item.name);
  assert.ok(previous, `missing baseline case ${item.name}`);
  for (const field of qualityFields) {
    assert.equal(item[field], previous[field], `${item.name}.${field}`);
  }
  assert.ok(
    item.medianUs <= previous.medianUs + Math.max(1_000, previous.medianUs * 0.1),
    `${item.name} timing regressed from ${previous.medianUs} to ${item.medianUs} us`,
  );
  beforeTotal += previous.medianUs;
  afterTotal += item.medianUs;
  console.log(`${item.name}: ${previous.medianUs} -> ${item.medianUs} us; quality identical`);
}

assert.ok(afterTotal <= beforeTotal * 0.8, `total median time did not improve by at least 20%: ${beforeTotal} -> ${afterTotal}`);
console.log(`total median: ${beforeTotal} -> ${afterTotal} us`);

if (resourceBaselinePath || resourceCurrentPath) {
  assert.ok(resourceBaselinePath && resourceCurrentPath, 'both CLI resource reports are required');
  const resourceBaseline = JSON.parse(readFileSync(resourceBaselinePath, 'utf8'));
  const resourceCurrent = JSON.parse(readFileSync(resourceCurrentPath, 'utf8'));
  const resourceBefore = caseMap(resourceBaseline, 'resource baseline');
  const resourceAfter = caseMap(resourceCurrent, 'resource current');
  assertSameCases(resourceBefore, resourceAfter, 'resource benchmark');
  let allocationsBefore = 0;
  let allocationsAfter = 0;
  for (const item of resourceAfter.values()) {
    const previous = resourceBefore.get(item.name);
    for (const field of ['unrouted', 'drcErrors', 'traceLengthNm', 'vias', 'bends', 'score', 'outputHash', 'qualityHash']) {
      assert.equal(item[field], previous[field], `${item.name}.${field}`);
    }
    allocationsBefore += previous.allocations;
    allocationsAfter += item.allocations;
  }
  assert.ok(allocationsAfter < allocationsBefore, `allocations did not improve: ${allocationsBefore} -> ${allocationsAfter}`);
  console.log(`allocations: ${allocationsBefore} -> ${allocationsAfter}`);
}
