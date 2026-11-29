import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getJob, startBuildJob, type JobStage, type ProjectWorkspace } from '../src/server/jobs.ts';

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

test('unknown projects cannot start build jobs', () => {
  assert.throws(() => startBuildJob('../private', async () => result), /Unknown project/);
});

test('real build and route job completes with zero DRC errors', {
  skip: process.env.HUM_RUN_INTEGRATION !== '1',
  timeout: 180_000,
}, async () => {
  const job = startBuildJob('reference');
  const completed = await waitForStage(job.id, ['completed', 'failed'], 180_000);
  assert.equal(completed.stage, 'completed', completed.error);
  assert.equal(completed.result?.drc.errors, 0);
  assert.equal(completed.result?.drc.unconnected, 0);
});
