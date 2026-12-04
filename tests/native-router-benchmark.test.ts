import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const executable = process.platform === 'win32' ? 'humming-router.exe' : 'humming-router';
const binary = [
  join(root, 'target', 'release', executable),
  join(root, 'target', 'debug', executable),
].find((candidate) => existsSync(candidate));

assert.ok(binary, 'build the native router before running benchmark tests');

function invokeBenchmark(manifest: string, out: string, extraArgs: string[] = []) {
  const result = spawnSync(binary!, ['bench', '--cases', manifest, '--out', out, ...extraArgs], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  const report = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null;
  return { status: result.status, stderr: result.stderr, stdout: result.stdout, report };
}

function runBenchmark(manifest: string, out: string) {
  const result = invokeBenchmark(manifest, out);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.ok(result.report);
  return result.report;
}

const metricFields = [
  'connections',
  'routed',
  'unrouted',
  'routedPercentage',
  'drcErrors',
  'traceLengthNm',
  'vias',
  'bends',
  'score',
  'passes',
  'ripups',
  'wallMs',
  'cpuMs',
  'peakMemoryBytes',
  'allocations',
] as const;

test('Tier-A quality regression fails the benchmark command and remains inspectable', { timeout: 120_000 }, () => {
  const outDir = mkdtempSync(join(tmpdir(), 'humming-router-benchmark-gate-'));
  try {
    const corpusPath = join(root, 'fixtures', 'router', 'benchmark', 'cases.json');
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8'));
    const baselinePath = join(root, 'fixtures', 'router', 'benchmark', 'baseline.json');
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
    const original = corpus.cases.find((item: { name: string }) => item.name === 'ratsnest');
    const manifest = {
      ...corpus,
      thresholds: {
        maxTraceLengthRegressionPercent: 0,
        maxViasRegressionPercent: 0,
        maxBendsRegressionPercent: 0,
        maxScoreRegressionPercent: 0,
      },
      sets: { productAcceptance: ['ratsnest'], tierA: ['ratsnest'] },
      cases: [{
        ...original,
        dsn: join(root, 'fixtures', 'router', 'ratsnest.dsn'),
        sets: ['productAcceptance', 'tierA'],
      }],
    };
    // A case that routes real copper, so a zeroed baseline is a regression the gate must catch.
    baseline.cases['ratsnest'].traceLengthNm = 0;
    baseline.cases['ratsnest'].score = 0;
    const manifestPath = join(outDir, 'cases.json');
    const localBaselinePath = join(outDir, 'baseline.json');
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, baseline: 'baseline.json' }));
    writeFileSync(localBaselinePath, JSON.stringify(baseline));

    const result = invokeBenchmark(manifestPath, join(outDir, 'report.json'));

    assert.notEqual(result.status, 0);
    assert.ok(result.report);
    assert.equal(result.report.gates.tierA, false);
    assert.equal(result.report.gates.all, false);
    assert.equal(result.report.cases[0].status, 'failed');
    assert.ok(result.report.cases[0].baseline);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('benchmark errors still emit the complete numeric schema', { timeout: 120_000 }, () => {
  const outDir = mkdtempSync(join(tmpdir(), 'humming-router-benchmark-error-'));
  try {
    const manifest = {
      schemaVersion: 1,
      baseline: 'baseline.json',
      thresholds: {
        maxTraceLengthRegressionPercent: 5,
        maxViasRegressionPercent: 10,
        maxBendsRegressionPercent: 10,
        maxScoreRegressionPercent: 5,
      },
      sets: { productAcceptance: ['missing'], tierA: ['missing'] },
      cases: [{
        name: 'missing',
        dsn: 'missing.dsn',
        sets: ['productAcceptance', 'tierA'],
        source: { kind: 'synthetic', license: 'project-original' },
      }],
    };
    const baseline = {
      schemaVersion: 1,
      cases: {
        missing: { unrouted: 0, drcErrors: 0, traceLengthNm: 0, vias: 0, bends: 0, score: 0 },
      },
    };
    const manifestPath = join(outDir, 'cases.json');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(outDir, 'baseline.json'), JSON.stringify(baseline));

    const result = invokeBenchmark(manifestPath, join(outDir, 'report.json'));

    assert.notEqual(result.status, 0);
    assert.ok(result.report);
    assert.equal(result.report.gates.completeMetrics, false);
    assert.equal(result.report.cases[0].status, 'error');
    assert.equal(result.report.cases[0].qualityHash, '');
    assert.equal(result.report.cases[0].outputHash, '');
    assert.equal(result.report.cases[0].baseline, null);
    for (const field of metricFields) {
      assert.equal(typeof result.report.cases[0][field], 'number', field);
    }
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('routing errors fail complete-metrics and baseline-update safety gates', { timeout: 120_000 }, () => {
  const outDir = mkdtempSync(join(tmpdir(), 'humming-router-benchmark-route-error-'));
  try {
    const invalidDsn = readFileSync(join(root, 'fixtures', 'router', 'four-layer.dsn'), 'utf8')
      .replaceAll('(width 200)', '(width 0)');
    const dsnPath = join(outDir, 'invalid.dsn');
    writeFileSync(dsnPath, invalidDsn);
    const manifest = {
      schemaVersion: 1,
      baseline: 'baseline.json',
      thresholds: {
        maxTraceLengthRegressionPercent: 5,
        maxViasRegressionPercent: 10,
        maxBendsRegressionPercent: 10,
        maxScoreRegressionPercent: 5,
      },
      sets: { productAcceptance: ['invalid'], tierA: ['invalid'] },
      cases: [{
        name: 'invalid',
        dsn: dsnPath,
        sets: ['productAcceptance', 'tierA'],
        source: { kind: 'synthetic', license: 'project-original' },
      }],
    };
    const baseline = {
      schemaVersion: 1,
      cases: {
        invalid: { unrouted: 0, drcErrors: 0, traceLengthNm: 0, vias: 0, bends: 0, score: 0 },
      },
    };
    const manifestPath = join(outDir, 'cases.json');
    const baselinePath = join(outDir, 'baseline.json');
    const reportPath = join(outDir, 'report.json');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(baselinePath, JSON.stringify(baseline));

    const normal = invokeBenchmark(manifestPath, reportPath);
    assert.notEqual(normal.status, 0);
    assert.ok(normal.report);
    assert.equal(normal.report.cases[0].status, 'error');
    assert.equal(normal.report.gates.completeMetrics, false);

    rmSync(reportPath, { force: true });
    rmSync(baselinePath, { force: true });
    const update = invokeBenchmark(manifestPath, reportPath, ['--update-baseline']);
    assert.notEqual(update.status, 0);
    assert.equal(existsSync(baselinePath), false, 'invalid runs must not overwrite the Tier-A baseline');
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('baseline updates fail when a Tier-A-only case cannot complete', { timeout: 120_000 }, () => {
  const outDir = mkdtempSync(join(tmpdir(), 'humming-router-benchmark-mixed-gate-'));
  try {
    const blockedDsn = readFileSync(join(root, 'fixtures', 'router', 'zone-microvia.dsn'), 'utf8')
      .replace('(layers In1.Cu)', '(layers F.Cu In1.Cu In2.Cu B.Cu)');
    const blockedPath = join(outDir, 'blocked.dsn');
    writeFileSync(blockedPath, blockedDsn);
    const manifest = {
      schemaVersion: 1,
      baseline: 'baseline.json',
      thresholds: {
        maxTraceLengthRegressionPercent: 5,
        maxViasRegressionPercent: 10,
        maxBendsRegressionPercent: 10,
        maxScoreRegressionPercent: 5,
      },
      sets: { productAcceptance: ['two-layer'], tierA: ['blocked'] },
      cases: [
        {
          name: 'two-layer',
          dsn: join(root, 'fixtures', 'router', 'two-layer.dsn'),
          sets: ['productAcceptance'],
          source: { kind: 'project-original', license: 'project-original' },
        },
        {
          name: 'blocked',
          dsn: blockedPath,
          sets: ['tierA'],
          source: { kind: 'project-original', license: 'project-original' },
        },
      ],
    };
    const manifestPath = join(outDir, 'cases.json');
    const baselinePath = join(outDir, 'baseline.json');
    writeFileSync(manifestPath, JSON.stringify(manifest));

    const result = invokeBenchmark(manifestPath, join(outDir, 'report.json'), ['--update-baseline']);

    assert.notEqual(result.status, 0);
    assert.ok(result.report);
    assert.equal(result.report.gates.all, false);
    assert.equal(result.report.gates.tierA, false);
    assert.equal(existsSync(baselinePath), false);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('benchmark output cannot overwrite its baseline input', { timeout: 120_000 }, () => {
  const outDir = mkdtempSync(join(tmpdir(), 'humming-router-benchmark-alias-'));
  try {
    const corpus = JSON.parse(readFileSync(join(root, 'fixtures', 'router', 'benchmark', 'cases.json'), 'utf8'));
    const baseline = JSON.parse(readFileSync(join(root, 'fixtures', 'router', 'benchmark', 'baseline.json'), 'utf8'));
    const manifest = {
      ...corpus,
      sets: { productAcceptance: ['two-layer'], tierA: ['two-layer'] },
      cases: [{
        name: 'two-layer',
        dsn: join(root, 'fixtures', 'router', 'two-layer.dsn'),
        sets: ['productAcceptance', 'tierA'],
        source: { kind: 'project-original', license: 'project-original' },
      }],
    };
    const manifestPath = join(outDir, 'cases.json');
    const baselinePath = join(outDir, 'baseline.json');
    const baselineText = JSON.stringify(baseline);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(baselinePath, baselineText);

    const result = invokeBenchmark(manifestPath, baselinePath);

    assert.notEqual(result.status, 0);
    assert.equal(readFileSync(baselinePath, 'utf8'), baselineText);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('corpus hash includes case provenance', { timeout: 120_000 }, () => {
  const outDir = mkdtempSync(join(tmpdir(), 'humming-router-benchmark-provenance-'));
  try {
    const corpus = JSON.parse(readFileSync(join(root, 'fixtures', 'router', 'benchmark', 'cases.json'), 'utf8'));
    const baseline = JSON.parse(readFileSync(join(root, 'fixtures', 'router', 'benchmark', 'baseline.json'), 'utf8'));
    const makeManifest = (attribution: string) => ({
      ...corpus,
      sets: { productAcceptance: ['two-layer'], tierA: ['two-layer'] },
      cases: [{
        name: 'two-layer',
        dsn: join(root, 'fixtures', 'router', 'two-layer.dsn'),
        sets: ['productAcceptance', 'tierA'],
        source: { kind: 'project-original', license: 'project-original', attribution },
      }],
    });
    const firstManifest = join(outDir, 'first.json');
    const secondManifest = join(outDir, 'second.json');
    writeFileSync(firstManifest, JSON.stringify(makeManifest('first provenance')));
    writeFileSync(secondManifest, JSON.stringify(makeManifest('second provenance')));
    writeFileSync(join(outDir, 'baseline.json'), JSON.stringify(baseline));

    const first = runBenchmark(firstManifest, join(outDir, 'first-report.json'));
    const second = runBenchmark(secondManifest, join(outDir, 'second-report.json'));

    assert.notEqual(first.corpusHash, second.corpusHash);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('baseline updates cannot overwrite the manifest or a DSN input', { timeout: 120_000 }, () => {
  for (const alias of ['cases.json', 'board.dsn']) {
    const outDir = mkdtempSync(join(tmpdir(), 'humming-router-benchmark-baseline-alias-'));
    try {
      const dsnText = readFileSync(join(root, 'fixtures', 'router', 'two-layer.dsn'), 'utf8');
      writeFileSync(join(outDir, 'board.dsn'), dsnText);
      const manifest = {
        schemaVersion: 1,
        baseline: alias,
        thresholds: {
          maxTraceLengthRegressionPercent: 5,
          maxViasRegressionPercent: 10,
          maxBendsRegressionPercent: 10,
          maxScoreRegressionPercent: 5,
        },
        sets: { productAcceptance: ['two-layer'], tierA: ['two-layer'] },
        cases: [{
          name: 'two-layer',
          dsn: 'board.dsn',
          sets: ['productAcceptance', 'tierA'],
          source: { kind: 'project-original', license: 'project-original' },
        }],
      };
      const manifestPath = join(outDir, 'cases.json');
      const manifestText = JSON.stringify(manifest);
      writeFileSync(manifestPath, manifestText);

      const result = invokeBenchmark(manifestPath, join(outDir, 'report.json'), ['--update-baseline']);

      assert.notEqual(result.status, 0, alias);
      assert.equal(readFileSync(manifestPath, 'utf8'), manifestText, alias);
      assert.equal(readFileSync(join(outDir, 'board.dsn'), 'utf8'), dsnText, alias);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }
});

test('configured and per-case Tier-A membership must agree', { timeout: 120_000 }, () => {
  const outDir = mkdtempSync(join(tmpdir(), 'humming-router-benchmark-membership-'));
  try {
    const corpus = JSON.parse(readFileSync(join(root, 'fixtures', 'router', 'benchmark', 'cases.json'), 'utf8'));
    const baseline = JSON.parse(readFileSync(join(root, 'fixtures', 'router', 'benchmark', 'baseline.json'), 'utf8'));
    baseline.cases['two-layer'].traceLengthNm = 0;
    baseline.cases['two-layer'].score = 0;
    const manifest = {
      ...corpus,
      sets: { productAcceptance: ['two-layer'], tierA: ['two-layer'] },
      cases: [{
        name: 'two-layer',
        dsn: join(root, 'fixtures', 'router', 'two-layer.dsn'),
        sets: ['productAcceptance'],
        source: { kind: 'project-original', license: 'project-original' },
      }],
    };
    const manifestPath = join(outDir, 'cases.json');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(outDir, 'baseline.json'), JSON.stringify(baseline));

    const result = invokeBenchmark(manifestPath, join(outDir, 'report.json'));

    assert.notEqual(result.status, 0);
    assert.equal(result.report, null);
    assert.match(result.stderr || result.stdout, /Tier-A membership/);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('per-case acceptance membership must exist in configuration', { timeout: 120_000 }, () => {
  const outDir = mkdtempSync(join(tmpdir(), 'humming-router-benchmark-reverse-membership-'));
  try {
    const corpus = JSON.parse(readFileSync(join(root, 'fixtures', 'router', 'benchmark', 'cases.json'), 'utf8'));
    const baseline = JSON.parse(readFileSync(join(root, 'fixtures', 'router', 'benchmark', 'baseline.json'), 'utf8'));
    const manifest = {
      ...corpus,
      sets: { productAcceptance: ['two-layer'], tierA: ['two-layer'] },
      cases: [
        {
          name: 'two-layer',
          dsn: join(root, 'fixtures', 'router', 'two-layer.dsn'),
          sets: ['productAcceptance', 'tierA'],
          source: { kind: 'project-original', license: 'project-original' },
        },
        {
          name: 'four-layer',
          dsn: join(root, 'fixtures', 'router', 'four-layer.dsn'),
          sets: ['productAcceptance'],
          source: { kind: 'project-original', license: 'project-original' },
        },
      ],
    };
    const manifestPath = join(outDir, 'cases.json');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(outDir, 'baseline.json'), JSON.stringify(baseline));

    const result = invokeBenchmark(manifestPath, join(outDir, 'report.json'));

    assert.notEqual(result.status, 0);
    assert.equal(result.report, null);
    assert.match(result.stderr || result.stdout, /membership/);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('native router benchmark emits complete metrics and passing quality gates', { timeout: 600_000 }, () => {
  const outDir = mkdtempSync(join(tmpdir(), 'humming-router-benchmark-'));
  try {
    const report = runBenchmark(
      join(root, 'fixtures', 'router', 'benchmark', 'cases.json'),
      join(outDir, 'report.json'),
    );

    assert.equal(report.schemaVersion, 1);
    assert.match(report.corpusHash, /^[0-9a-f]{16}$/);
    assert.ok(report.cases.length > 0);
    for (const item of report.cases) {
      assert.equal(item.status, 'passed', `${item.name}: ${item.error}`);
      for (const field of metricFields) {
        assert.equal(typeof item[field], 'number', `${item.name}.${field}`);
        assert.ok(Number.isFinite(item[field]), `${item.name}.${field}`);
      }
      assert.equal(typeof item.deterministic, 'boolean');
      assert.equal(item.deterministic, true, item.name);
      assert.ok(item.allocations > 0, `${item.name}.allocations`);
      assert.ok(item.peakMemoryBytes > 0, `${item.name}.peakMemoryBytes`);
      assert.match(item.qualityHash, /^[0-9a-f]{16}$/);
      assert.ok(Array.isArray(item.sets));
      if (item.sets.includes('tierA')) {
        assert.ok(item.baseline, `${item.name} should have a stored Tier-A baseline`);
        assert.equal(item.gates.tierA, true, item.name);
      }
    }
    assert.equal(report.gates.completeMetrics, true);
    assert.equal(report.gates.productAcceptance, true);
    assert.equal(report.gates.tierA, true);
    assert.equal(report.gates.deterministic, true);
    assert.equal(report.gates.all, true);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
