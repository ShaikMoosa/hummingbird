import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { repoRoot } from '../src/engine/client.ts';
import { regenerateSchematic, resolveProject } from '../src/server/engine.ts';
import { applyPlanEdits, backupPlan } from '../src/server/agent/tools.ts';

const SHARED_PLAN = join(repoRoot, 'fixtures', 'reference-plan.json');
const RUNTIME_PLAN = join(repoRoot, '.hummingpcb', 'fixtures', 'reference-plan.json');
const ENV_NAME = 'HUM_TEST_WORKSPACE';

/** The tracked files the write tests below can reach if the seam stops working: the plan, and what the engine step writes. */
const TRACKED_OUTPUTS = [
  SHARED_PLAN,
  join(repoRoot, 'artifacts', 'reference', 'design.kicad_sch'),
  join(repoRoot, 'apps', 'web', 'public', 'reference', 'schematic.svg'),
];

/**
 * A guard that catches a workspace write must not perform one. These tests call the real writers, so if the seam
 * breaks they write into the repository on the way to failing; the returned function puts every tracked path back,
 * byte for byte, whichever assertion threw.
 */
function restoreTrackedOutputs(): () => void {
  const before = TRACKED_OUTPUTS.map((path) => ({ path, bytes: existsSync(path) ? readFileSync(path) : null }));
  return () => {
    for (const { path, bytes } of before) {
      if (bytes === null) {
        if (existsSync(path)) rmSync(path);
        continue;
      }
      if (!existsSync(path) || !readFileSync(path).equals(bytes)) writeFileSync(path, bytes);
    }
  };
}

/** A private copy of the reference workspace, the way a test file is meant to claim one. */
function isolatedWorkspace() {
  const root = mkdtempSync(join(tmpdir(), 'humming-isolation-'));
  mkdirSync(join(root, 'fixtures'), { recursive: true });
  mkdirSync(join(root, 'artifacts', 'reference'), { recursive: true });
  cpSync(SHARED_PLAN, join(root, 'fixtures', 'reference-plan.json'));
  return root;
}

function withWorkspace<T>(root: string, body: () => T): T {
  const previous = process.env[ENV_NAME];
  process.env[ENV_NAME] = root;
  try {
    return body();
  } finally {
    if (previous === undefined) delete process.env[ENV_NAME];
    else process.env[ENV_NAME] = previous;
    rmSync(root, { recursive: true, force: true });
  }
}

test('without an override the project resolves into the ignored runtime workspace', () => {
  delete process.env[ENV_NAME];
  const project = resolveProject('reference');
  assert.equal(project.planPath, RUNTIME_PLAN);
  assert.ok(isAbsolute(project.schematicPath));
  assert.ok(project.schematicPath.startsWith(repoRoot));
  assert.ok(project.outputDir.startsWith(repoRoot));
});

test('an absolute workspace override redirects every project path', () => {
  const root = isolatedWorkspace();
  withWorkspace(root, () => {
    const project = resolveProject('reference');
    assert.equal(project.planPath, join(root, 'fixtures', 'reference-plan.json'));
    for (const path of [project.planPath, project.schematicPath, project.pcbPath, project.outputDir]) {
      assert.ok(path.startsWith(root), `${path} must live inside the isolated workspace`);
      assert.ok(!path.startsWith(repoRoot), `${path} must not reach the repository`);
    }
  });
});

test('a relative or empty override is ignored rather than resolved against the cwd', () => {
  const previous = process.env[ENV_NAME];
  try {
    for (const value of ['fixtures-only', '.', '']) {
      process.env[ENV_NAME] = value;
      assert.equal(resolveProject('reference').planPath, RUNTIME_PLAN, `${JSON.stringify(value)} must not redirect`);
    }
  } finally {
    if (previous === undefined) delete process.env[ENV_NAME];
    else process.env[ENV_NAME] = previous;
  }
});

test('the project allowlist still rejects unknown ids under an override', () => {
  const root = isolatedWorkspace();
  withWorkspace(root, () => {
    assert.throws(() => resolveProject('../private'), /Unknown project/);
    assert.throws(() => resolveProject('reference/../../private'), /Unknown project/);
    assert.throws(() => resolveProject(''), /Unknown project/);
  });
});

test('an applied plan edit writes the isolated copy and leaves the shared fixture untouched', () => {
  const before = readFileSync(SHARED_PLAN, 'utf8');
  const restore = restoreTrackedOutputs();
  const root = isolatedWorkspace();
  try {
    withWorkspace(root, () => {
      const project = resolveProject('reference');
      applyPlanEdits([{ op: 'set_value', ref: 'R1', value: '10k' }], project);
      const written = JSON.parse(readFileSync(project.planPath, 'utf8')) as { components: { ref: string; value: string }[] };
      assert.equal(written.components.find((c) => c.ref === 'R1')?.value, '10k', 'the isolated plan is updated');
    });
    assert.equal(readFileSync(SHARED_PLAN, 'utf8'), before, 'the shared fixture must not be written');
  } finally {
    restore();
  }
});

test('a plan rollback restores the isolated copy only', () => {
  const before = readFileSync(SHARED_PLAN, 'utf8');
  const restore = restoreTrackedOutputs();
  const root = isolatedWorkspace();
  try {
    withWorkspace(root, () => {
      const project = resolveProject('reference');
      const original = readFileSync(project.planPath, 'utf8');
      // Mirrors the orchestrator: the backup is taken before the edit, so it holds the pre-approval contents.
      const rollback = backupPlan(project);
      try {
        applyPlanEdits([{ op: 'add_net', name: 'TESTNET' }], project);
        assert.notEqual(readFileSync(project.planPath, 'utf8'), original, 'the edit reached the isolated plan');
        assert.equal(readFileSync(SHARED_PLAN, 'utf8'), before, 'the shared fixture never sees the edit, even mid-apply');
      } finally {
        rollback();
      }
      assert.equal(readFileSync(project.planPath, 'utf8'), original, 'rollback restores the isolated plan');
    });
    assert.equal(readFileSync(SHARED_PLAN, 'utf8'), before);
  } finally {
    restore();
  }
});

test('a redirected workspace keeps regenerated previews out of the repository', async () => {
  const trackedPreview = join(repoRoot, 'apps', 'web', 'public', 'reference', 'schematic.svg');
  const before = existsSync(trackedPreview) ? readFileSync(trackedPreview) : null;
  const restore = restoreTrackedOutputs();
  const root = isolatedWorkspace();
  mkdirSync(join(root, 'apps', 'web', 'public', 'reference'), { recursive: true });
  const previous = process.env[ENV_NAME];
  process.env[ENV_NAME] = root;
  try {
    await regenerateSchematic(resolveProject('reference'));
    assert.ok(
      existsSync(join(root, 'apps', 'web', 'public', 'reference', 'schematic.svg')),
      'the regenerated preview belongs to the isolated workspace',
    );
    const after = existsSync(trackedPreview) ? readFileSync(trackedPreview) : null;
    assert.deepEqual(after, before, 'the tracked preview is not rewritten by an isolated regeneration');
  } finally {
    if (previous === undefined) delete process.env[ENV_NAME];
    else process.env[ENV_NAME] = previous;
    rmSync(root, { recursive: true, force: true });
    restore();
  }
});

/** Calls that write inside the reference workspace, so a file containing one needs a private copy of it. */
const WRITE_TRIGGERS = [
  'approveProposal(',
  'applyPlanEdits(',
  'backupPlan(',
  'executeWriteTool(',
  'startBuildJob(',
  'regenerateSchematic(',
  'publishPcbPreviews(',
];

/**
 * The files that write the workspace today. This is not a list of what must be guarded — discovery does that — it is
 * the floor the scan has to reach. Left to its own device the scan can find only this file, whose text contains
 * every trigger string, and then pass green while covering nothing.
 */
const KNOWN_WRITERS = ['tests/agent-live.test.ts', 'tests/agent-orchestrator.test.ts', 'tests/jobs.test.ts'];

/**
 * The writer set is discovered, not listed: scanning every test file for a workspace-writing call means a new
 * writer is caught by the guard rather than having to be added to it. This file is the guard's own instrument,
 * so it is allowed to name the shared path — every other writer has to go through the isolation helper.
 */
function workspaceWriters(): string[] {
  return readdirSync(join(repoRoot, 'tests'))
    .filter((name) => name.endsWith('.test.ts'))
    .filter((name) => {
      const source = readFileSync(join(repoRoot, 'tests', name), 'utf8');
      return WRITE_TRIGGERS.some((trigger) => source.includes(trigger));
    })
    .map((name) => `tests/${name}`);
}

/** A writer is isolated only if it imports the helper and calls it; a passing mention of the name is not a copy. */
function claimsPrivateCopy(file: string, source: string): boolean {
  if (source.includes('helpers/isolated-workspace.ts') && source.includes('createIsolatedWorkspace(')) return true;
  return file === 'tests/workspace-isolation.test.ts';
}

test('a test file that writes the workspace claims a private copy of it', () => {
  const writers = workspaceWriters();
  for (const known of KNOWN_WRITERS) {
    assert.ok(writers.includes(known), `the scan missed ${known}, so a broken scan would pass this guard green`);
  }
  for (const file of writers) {
    assert.ok(
      claimsPrivateCopy(file, readFileSync(join(repoRoot, file), 'utf8')),
      `${file} calls a workspace writer without claiming an isolated copy`,
    );
  }
});

test('no writer but the guard itself names the tracked fixture', () => {
  for (const file of workspaceWriters()) {
    if (file === 'tests/workspace-isolation.test.ts') continue;
    assert.doesNotMatch(
      readFileSync(join(repoRoot, file), 'utf8'),
      /reference-plan\.json/,
      `${file} must not name the tracked fixture; the isolation helper owns that path`,
    );
  }
});
