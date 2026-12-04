import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getJob, JOB_RETENTION_MS, MAX_FINISHED_JOBS, pruneJobs, startBuildJob, type JobStage } from '../src/server/jobs.ts';
import { publishPcbPreviews, type ProjectWorkspace } from '../src/server/engine.ts';
import { withProjectLock } from '../src/server/locks.ts';
import { createIsolatedWorkspace } from './helpers/isolated-workspace.ts';

// The real job publishes a routed board and refreshes the PCB previews, so it needs a private workspace too.
const workspace = createIsolatedWorkspace();
after(() => workspace.cleanup());

const result = {
  build: { components: 19, nets: 17, unconnected: 0, boardPath: 'unrouted.kicad_pcb' },
  route: { unconnected: 0, errors: 0, routedPath: 'routed.kicad_pcb' },
  drc: { errors: 0, unconnected: 0, warnings: 66, violations: [] },
};

async function waitForStage(id: string, stages: JobStage[], timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = getJob(id);
    if (job && stages.includes(job.stage)) return job;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Job ${id} did not reach ${stages.join(' or ')}`);
}

test('build jobs move through fixed stages and retain results', async () => {
  const stages: JobStage[] = [];
  const job = startBuildJob('reference', async (_project: ProjectWorkspace, setStage) => {
    setStage('building');
    stages.push('building');
    await Promise.resolve();
    setStage('routing');
    stages.push('routing');
    await Promise.resolve();
    setStage('verifying');
    stages.push('verifying');
    return result;
  });

  assert.equal(job.stage, 'queued');
  const completed = await waitForStage(job.id, ['completed', 'failed']);
  assert.equal(completed.stage, 'completed');
  assert.deepEqual(stages, ['building', 'routing', 'verifying']);
  assert.equal(completed.result?.drc.errors, 0);
  assert.ok(completed.finishedAt);
});

test('concurrent starts reuse the active job and completed jobs release the project', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const execute = async () => {
    await gate;
    return result;
  };
  const first = startBuildJob('reference', execute);
  const second = startBuildJob('reference', execute);
  assert.equal(second.id, first.id, 'an active project job should be idempotent');
  release();
  await waitForStage(first.id, ['completed']);

  const third = startBuildJob('reference', async () => result);
  assert.notEqual(first.id, third.id, 'a new job should start after the previous one completes');
  await waitForStage(third.id, ['completed']);
});

test('build job failures retain a bounded useful error', async () => {
  const job = startBuildJob('reference', async (_project: ProjectWorkspace, setStage) => {
    setStage('building');
    throw new Error(`Native routing failed: ${'detail '.repeat(500)}`);
  });
  const failed = await waitForStage(job.id, ['failed']);
  assert.equal(failed.stage, 'failed');
  assert.match(failed.error ?? '', /Native routing failed/);
  assert.ok((failed.error?.length ?? 0) <= 2000);
});

test('a hung build job times out as failed, is aborted, and releases the project', async () => {
  let aborted = false;
  const hung = startBuildJob('reference', (_project, setStage, signal) => {
    setStage('routing');
    signal.addEventListener('abort', () => { aborted = true; });
    return new Promise(() => {});
  }, { timeoutMs: 200 });
  const failed = await waitForStage(hung.id, ['failed', 'completed']);
  assert.equal(failed.stage, 'failed');
  assert.match(failed.error ?? '', /timed out/);
  assert.ok(failed.finishedAt);
  assert.ok(aborted, 'the executor should be told to stop');

  const next = startBuildJob('reference', async () => result);
  assert.notEqual(next.id, hung.id, 'a timed-out job must not block the next build');
  assert.equal((await waitForStage(next.id, ['completed', 'failed'])).stage, 'completed');
});

test('a late result from a timed-out job does not overwrite its failure', async () => {
  let finishLate!: () => void;
  const late = new Promise<void>((resolve) => { finishLate = resolve; });
  const job = startBuildJob('reference', async () => {
    await late;
    return result;
  }, { timeoutMs: 100 });
  await waitForStage(job.id, ['failed']);
  finishLate();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(getJob(job.id)?.stage, 'failed');
  assert.equal(getJob(job.id)?.result, undefined);
});

test('finished jobs are pruned after the retention window and beyond the cap', async () => {
  const job = startBuildJob('reference', async () => result);
  await waitForStage(job.id, ['completed']);
  pruneJobs(Date.now());
  assert.ok(getJob(job.id), 'a fresh result stays readable');
  pruneJobs(Date.now() + JOB_RETENTION_MS + 1);
  assert.equal(getJob(job.id), null, 'an expired result is dropped');

  const ids: string[] = [];
  for (let i = 0; i < MAX_FINISHED_JOBS + 5; i += 1) {
    const each = startBuildJob('reference', async () => result);
    await waitForStage(each.id, ['completed']);
    ids.push(each.id);
  }
  pruneJobs();
  assert.equal(ids.filter((id) => getJob(id)).length, MAX_FINISHED_JOBS);
  assert.ok(getJob(ids.at(-1)!), 'the newest result is kept');
});

test('a build job started inside a project-lock hold waits for that hold to end', async () => {
  const log: string[] = [];
  let jobId = '';
  await withProjectLock('reference', async () => {
    const job = startBuildJob('reference', (project) => withProjectLock(project.id, async () => {
      log.push('build');
      return result;
    }));
    jobId = job.id;
    await new Promise((resolve) => setTimeout(resolve, 50));
    log.push('holder');
  });
  assert.equal((await waitForStage(jobId, ['completed', 'failed'])).stage, 'completed');
  assert.deepEqual(log, ['holder', 'build']);
});

test('unknown projects cannot start build jobs', () => {
  assert.throws(() => startBuildJob('../private', async () => result), /Unknown project/);
});

test('publishing previews creates the preview folder when it is missing', () => {
  const previewDir = join(workspace.root, 'apps', 'web', 'public', 'reference');
  const staging = mkdtempSync(join(workspace.root, 'staging-'));
  writeFileSync(join(staging, 'pcb-front.svg'), '<svg id="front"/>');
  writeFileSync(join(staging, 'pcb-back.svg'), '<svg id="back"/>');
  rmSync(previewDir, { recursive: true, force: true });
  publishPcbPreviews(staging);
  assert.equal(readFileSync(join(previewDir, 'pcb-front.svg'), 'utf8'), '<svg id="front"/>');
  assert.equal(readFileSync(join(previewDir, 'pcb-back.svg'), 'utf8'), '<svg id="back"/>');
  rmSync(staging, { recursive: true, force: true });
});

test('real build and route job completes with zero DRC errors', {
  skip: process.env.HUM_RUN_INTEGRATION !== '1',
  timeout: 180_000,
}, async () => {
  const startedAt = Date.now();
  const job = startBuildJob('reference');
  const completed = await waitForStage(job.id, ['completed', 'failed'], 180_000);
  assert.equal(completed.stage, 'completed', completed.error);
  assert.equal(completed.result?.drc.errors, 0);
  assert.equal(completed.result?.drc.unconnected, 0);
  for (const name of ['pcb-front.svg', 'pcb-back.svg']) {
    const preview = join(workspace.root, 'apps', 'web', 'public', 'reference', name);
    assert.ok(statSync(preview).mtimeMs >= startedAt, `${name} should be regenerated by the job`);
  }
});

test('a real job that times out publishes no board and no preview', {
  skip: process.env.HUM_RUN_INTEGRATION !== '1',
  timeout: 180_000,
}, async () => {
  const published = [
    join(workspace.root, 'artifacts', 'reference', 'routed.kicad_pcb'),
    join(workspace.root, 'apps', 'web', 'public', 'reference', 'pcb-front.svg'),
    join(workspace.root, 'apps', 'web', 'public', 'reference', 'pcb-back.svg'),
  ];
  // The isolated workspace starts with only the plan, so a file may not have been published yet.
  const snapshot = () => published.map((path) => (existsSync(path) ? readFileSync(path).toString('base64') : null));
  const before = snapshot();
  // Long enough to start the engine, far too short to build, route, verify and render.
  const job = startBuildJob('reference', undefined, { timeoutMs: 1_500 });
  const failed = await waitForStage(job.id, ['failed', 'completed'], 10_000);
  assert.equal(failed.stage, 'failed');
  assert.match(failed.error ?? '', /timed out/);
  // The executor is aborted and its engine processes killed; the next job can only start once it lets go.
  const next = startBuildJob('reference', async () => result);
  assert.equal((await waitForStage(next.id, ['completed', 'failed'], 60_000)).stage, 'completed');
  assert.deepEqual(snapshot(), before, 'a timed-out job changed a published board or preview');
});
