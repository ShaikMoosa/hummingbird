import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '../src/engine/client.ts';
import { unzipSync, strFromU8 } from 'fflate';
import * as engine from '../src/server/engine.ts';
import { exportProject } from '../src/server/exports.ts';
import { executeReadTool } from '../src/server/agent/tools.ts';
import { appendAudit } from '../src/server/agent/audit.ts';
import { withProjectLock } from '../src/server/locks.ts';
import { createIsolatedWorkspace } from './helpers/isolated-workspace.ts';

const workspace = createIsolatedWorkspace();
after(() => workspace.cleanup());

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

async function whileWriterHolds<T>(read: () => Promise<T>, publish: () => void = () => {}): Promise<T> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const writer = withProjectLock('reference', async () => { await gate; publish(); });
  await nextTurn();
  let settled = false;
  const reader = read().then(
    (value) => { settled = true; return { value }; },
    (error: unknown) => { settled = true; return { error }; },
  );
  try {
    await nextTurn();
    assert.equal(settled, false, 'the reader must wait until the writer releases its project lock');
  } finally {
    release();
    await writer;
  }
  const result = await reader;
  if ('error' in result) throw result.error;
  return result.value;
}

test('a production workspace override seeds writable copies without changing the shipped files', () => {
  const root = mkdtempSync(join(tmpdir(), 'humming-runtime-'));
  const previous = process.env.HUM_WORKSPACE_DIR;
  delete process.env.HUM_TEST_WORKSPACE;
  process.env.HUM_WORKSPACE_DIR = root;
  try {
    const project = engine.resolveProject('reference');
    assert.ok(project.planPath.startsWith(root), 'production output must honor the writable workspace override');
    for (const path of [project.planPath, project.schematicPath, project.pcbPath, join(project.outputDir, 'routed.kicad_pro')]) {
      assert.ok(existsSync(path), `the first request must seed ${path}`);
    }
    const original = readFileSync(project.planPath, 'utf8');
    const changed = original.replace('5.1k', 'SMO145-persisted');
    assert.notEqual(changed, original);
    writeFileSync(project.planPath, changed);
    assert.equal(readFileSync(engine.resolveProject('reference').planPath, 'utf8'), changed, 'later requests must not overwrite edits with seed data');
    assert.equal(readFileSync(workspace.planPath, 'utf8'), original, 'the independent seed copy must not change');
    rmSync(project.pcbPath);
    engine.resolveProject('reference');
    assert.equal(existsSync(project.pcbPath), false, 'an initialized workspace must not silently restore removed outputs from stale seeds');
  } finally {
    process.env.HUM_TEST_WORKSPACE = workspace.root;
    if (previous === undefined) delete process.env.HUM_WORKSPACE_DIR;
    else process.env.HUM_WORKSPACE_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('read-only shipped seeds produce writable runtime copies without changing source permissions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'humming-readonly-seeds-'));
  const sourceRoot = join(root, 'source');
  const runtimeRoot = join(root, 'runtime');
  const previous = process.env.HUM_WORKSPACE_DIR;
  try {
    for (const path of ['src/server/engine.ts', 'src/server/errors.ts', 'src/server/locks.ts', 'src/server/svg.ts', 'src/engine/client.ts', 'src/engine/process.ts']) {
      mkdirSync(dirname(join(sourceRoot, path)), { recursive: true });
      copyFileSync(join(repoRoot, path), join(sourceRoot, path));
    }
    writeFileSync(join(sourceRoot, 'package.json'), '{"type":"module"}');
    const seeds = [
      'fixtures/reference-plan.json',
      'artifacts/reference/design.kicad_sch',
      'artifacts/reference/routed.kicad_pcb',
      'artifacts/reference/routed.kicad_pro',
      'apps/web/public/reference/schematic.svg',
      'apps/web/public/reference/pcb-front.svg',
      'apps/web/public/reference/pcb-back.svg',
      'apps/web/public/reference/board.glb',
    ];
    for (const path of seeds) {
      mkdirSync(dirname(join(sourceRoot, path)), { recursive: true });
      writeFileSync(join(sourceRoot, path), readFileSync(join(repoRoot, path)), { mode: 0o444 });
    }
    delete process.env.HUM_TEST_WORKSPACE;
    process.env.HUM_WORKSPACE_DIR = runtimeRoot;
    const isolatedEngine = await import(pathToFileURL(join(sourceRoot, 'src/server/engine.ts')).href) as typeof engine;
    isolatedEngine.resolveProject('reference');
    for (const path of seeds) {
      assert.equal(statSync(join(sourceRoot, path)).mode & 0o200, 0, 'the source seed must remain read-only');
      assert.notEqual(statSync(join(runtimeRoot, path)).mode & 0o200, 0, 'runtime copies must be owner-writable');
      const source = readFileSync(join(sourceRoot, path));
      writeFileSync(join(runtimeRoot, path), 'runtime edit');
      assert.deepEqual(readFileSync(join(sourceRoot, path)), source);
    }
  } finally {
    process.env.HUM_TEST_WORKSPACE = workspace.root;
    if (previous === undefined) delete process.env.HUM_WORKSPACE_DIR;
    else process.env.HUM_WORKSPACE_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a relative production workspace override is rejected instead of writing relative to the server cwd', () => {
  delete process.env.HUM_TEST_WORKSPACE;
  process.env.HUM_WORKSPACE_DIR = '../unsafe';
  try {
    assert.throws(() => engine.resolveProject('reference'), /HUM_WORKSPACE_DIR.*absolute/);
  } finally {
    delete process.env.HUM_WORKSPACE_DIR;
    process.env.HUM_TEST_WORKSPACE = workspace.root;
  }
});

test('agent audit writes stay inside the writable runtime workspace', () => {
  appendAudit({ session: 'smo145', tool: 'plan_read', ok: true });
  const path = join(workspace.root, 'artifacts', 'imaan-agent', 'audit.jsonl');
  assert.ok(existsSync(path), 'audit writes must not require a writable application directory');
  const entry = JSON.parse(readFileSync(path, 'utf8').trim().split('\n').at(-1)!);
  assert.equal(entry.session, 'smo145');
});

test('engine status waits for a project writer before reporting workspace readiness', async () => {
  const result = await whileWriterHolds(() => engine.getEngineStatus('reference'));
  assert.equal(result.files.plan, true);
});

test('agent plan reads wait for a project writer', async () => {
  const result = await whileWriterHolds(() => executeReadTool('plan_read', {}, engine.resolveProject('reference')));
  assert.ok(result && typeof result === 'object' && 'components' in result);
});

test('BOM export waits for a project writer and reads the committed plan', async () => {
  const project = engine.resolveProject('reference');
  const original = readFileSync(project.planPath, 'utf8');
  const plan = JSON.parse(original);
  plan.components.find((component: { ref: string }) => component.ref === 'R1').value = 'SMO145-after';
  try {
    const result = await whileWriterHolds(
      () => exportProject('bom', 'reference'),
      () => writeFileSync(project.planPath, JSON.stringify(plan)),
    );
    assert.match(strFromU8(result.body), /R1,SMO145-after,/);
  } finally {
    writeFileSync(project.planPath, original);
  }
});

test('KiCad export waits for a project writer before reading its group of files', async () => {
  const project = engine.resolveProject('reference');
  const paths = ['design.kicad_sch', 'routed.kicad_pcb', 'routed.kicad_pro'];
  for (const name of paths) writeFileSync(join(project.outputDir, name), `previous-${name}`);
  const result = await whileWriterHolds(
    () => exportProject('kicad', 'reference'),
    () => { for (const name of paths) writeFileSync(join(project.outputDir, name), `published-${name}`); },
  );
  const files = unzipSync(result.body);
  for (const name of paths) assert.equal(strFromU8(files[name]!), `published-${name}`);
});

for (const [name, read] of [['ERC', engine.runErc], ['DRC', engine.runDrc]] as const) {
  test(`${name} waits for a project writer before invoking the engine`, async () => {
    const project = engine.resolveProject('reference');
    const missing = { ...project, schematicPath: join(workspace.root, 'missing.kicad_sch'), pcbPath: join(workspace.root, 'missing.kicad_pcb') };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const writer = withProjectLock('reference', () => gate);
    await nextTurn();
    let engineStarted = false;
    const descriptor = Object.getOwnPropertyDescriptor(missing, name === 'ERC' ? 'schematicPath' : 'pcbPath')!;
    Object.defineProperty(missing, name === 'ERC' ? 'schematicPath' : 'pcbPath', {
      get() { engineStarted = true; return descriptor.value as string; },
    });
    const reader = read(missing).catch(() => undefined);
    try {
      await nextTurn();
      assert.equal(engineStarted, false, 'engine arguments must not be read while a writer owns the project');
    } finally {
      release();
      await writer;
      await reader;
    }
    assert.equal(engineStarted, true, 'the queued check must actually run after release');
  });
}

test('preview reads wait for writers and return the current workspace bytes', async () => {
  assert.equal(typeof engine.readPreview, 'function', 'previews need a locked workspace reader');
  const path = join(workspace.root, 'apps', 'web', 'public', 'reference', 'schematic.svg');
  writeFileSync(path, '<svg>previous workspace</svg>');
  const result = await whileWriterHolds(
    () => engine.readPreview('reference', 'schematic.svg'),
    () => writeFileSync(path, '<svg>current workspace</svg>'),
  );
  assert.equal(strFromU8(result.body), '<svg>current workspace</svg>');
  assert.equal(result.contentType, 'image/svg+xml');
});

test('preview names and projects are allowlisted before any file is read', async () => {
  assert.equal(typeof engine.readPreview, 'function', 'previews need an allowlisted workspace reader');
  for (const name of ['../secret', 'reference-plan.json', 'toString', 'constructor']) {
    await assert.rejects(engine.readPreview('reference', name), /Unknown preview/);
  }
  await assert.rejects(engine.readPreview('../private', 'schematic.svg'), /Unknown project/);
});
