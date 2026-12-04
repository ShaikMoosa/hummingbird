import { randomUUID } from 'node:crypto';
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runEngine } from '../engine/client.ts';
import type { RouteResult } from '../engine/autoroute.ts';
import {
  publishPcbPreviews,
  renderPcbPreviews,
  resolveProject,
  type DrcResult,
  type ProjectWorkspace,
} from './engine.ts';
import { detachFromProjectLocks, withProjectLock } from './locks.ts';

export type JobStage = 'queued' | 'building' | 'routing' | 'verifying' | 'completed' | 'failed';

export interface BuildJobResult {
  build: { components: number; nets: number; unconnected: number; boardPath: string };
  route: RouteResult;
  drc: DrcResult;
}

export interface EngineJob {
  id: string;
  project: ProjectWorkspace['id'];
  stage: JobStage;
  startedAt: string;
  finishedAt?: string;
  result?: BuildJobResult;
  error?: string;
}

/**
 * Runs one build. `signal` aborts when the job times out: the executor must stop publishing then, and
 * engine processes started with it are killed.
 */
export type JobExecutor = (
  project: ProjectWorkspace,
  setStage: (stage: JobStage) => void,
  signal: AbortSignal,
) => Promise<BuildJobResult>;

export interface BuildJobOptions {
  /** Fail the job once it has run this long. Defaults to `HUM_JOB_TIMEOUT_MS` or 30 minutes. */
  timeoutMs?: number;
}

const DEFAULT_JOB_TIMEOUT_MS = 30 * 60 * 1000;
/** Finished jobs stay readable this long so the editor can fetch their result, then they are pruned. */
export const JOB_RETENTION_MS = 60 * 60 * 1000;
/** Upper bound on finished jobs kept, however recent. */
export const MAX_FINISHED_JOBS = 50;

function jobTimeoutMs(): number {
  const value = Number(process.env.HUM_JOB_TIMEOUT_MS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_JOB_TIMEOUT_MS;
}

function isFinished(job: EngineJob): boolean {
  return job.stage === 'completed' || job.stage === 'failed';
}

/** Drop finished jobs past the retention window, then the oldest beyond the cap. */
export function pruneJobs(now = Date.now()): void {
  const finished = [...jobs.values()].filter(isFinished);
  for (const job of finished) {
    if (now - Date.parse(job.finishedAt ?? job.startedAt) > JOB_RETENTION_MS) jobs.delete(job.id);
  }
  const kept = finished
    .filter((job) => jobs.has(job.id))
    .sort((a, b) => Date.parse(b.finishedAt ?? b.startedAt) - Date.parse(a.finishedAt ?? a.startedAt));
  for (const job of kept.slice(MAX_FINISHED_JOBS)) jobs.delete(job.id);
}

const globalForJobs = globalThis as typeof globalThis & {
  __hummingEngineJobs?: Map<string, EngineJob>;
};
const jobs = globalForJobs.__hummingEngineJobs ??= new Map<string, EngineJob>();

async function executeBuildRoute(project: ProjectWorkspace, setStage: (stage: JobStage) => void, signal: AbortSignal) {
  const workDir = mkdtempSync(join(project.outputDir, '.job-'));
  const stagedUnroutedPath = join(workDir, 'unrouted.kicad_pcb');
  const stagedRoutedPath = join(workDir, 'routed.kicad_pcb');
  const unroutedPath = join(project.outputDir, 'unrouted.kicad_pcb');
  try {
    setStage('building');
    const build = await runEngine<BuildJobResult['build']>([
      'build',
      '--plan',
      project.planPath,
      '--out',
      stagedUnroutedPath,
    ], { signal });
    setStage('routing');
    const route = await runEngine<BuildJobResult['route']>([
      'route',
      '--pcb',
      stagedUnroutedPath,
      '--out',
      stagedRoutedPath,
    ], { signal });
    setStage('verifying');
    const drc = await runEngine<DrcResult>(['drc', '--pcb', stagedRoutedPath], { signal });
    if (drc.errors > 0 || drc.unconnected > 0) {
      throw new Error(`Routed board failed DRC with ${drc.errors} errors and ${drc.unconnected} unconnected nets`);
    }
    await renderPcbPreviews(stagedRoutedPath, workDir, signal);
    // Everything is rendered into workDir first and published only here: a job that timed out has already
    // been reported failed, so it must not change the previews or the boards after that.
    signal.throwIfAborted();
    publishPcbPreviews(workDir);
    renameSync(stagedUnroutedPath, unroutedPath);
    renameSync(stagedRoutedPath, project.pcbPath);
    return {
      build: { ...build, boardPath: unroutedPath },
      route: { ...route, routedPath: project.pcbPath },
      drc,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

/** The real executor: the whole build holds the project lock, so it never publishes over a plan edit. */
const buildAndPublish: JobExecutor = (project, setStage, signal) => (
  withProjectLock(project.id, () => executeBuildRoute(project, setStage, signal))
);

export function startBuildJob(
  projectId: string,
  execute: JobExecutor = buildAndPublish,
  options: BuildJobOptions = {},
): EngineJob {
  const project = resolveProject(projectId);
  pruneJobs();
  const active = [...jobs.values()].find((job) => job.project === project.id && !isFinished(job));
  if (active) return active;
  const job: EngineJob = {
    id: randomUUID(),
    project: project.id,
    stage: 'queued',
    startedAt: new Date().toISOString(),
  };
  jobs.set(job.id, job);
  const setStage = (stage: JobStage) => {
    if (!isFinished(job)) job.stage = stage;
  };
  const finish = (stage: 'completed' | 'failed', update: Partial<EngineJob>) => {
    if (isFinished(job)) return;
    Object.assign(job, update);
    job.stage = stage;
    job.finishedAt = new Date().toISOString();
  };
  const timeoutMs = options.timeoutMs ?? jobTimeoutMs();
  const controller = new AbortController();
  const timer = setTimeout(() => {
    // Fail the job first so the project is released even if the executor ignores the signal.
    finish('failed', { error: `Build job timed out after ${Math.round(timeoutMs / 1000)}s` });
    controller.abort(new Error('build job timed out'));
  }, timeoutMs);
  timer.unref?.();
  // Detached: a job started from inside a project-lock hold (an agent approval) must wait for that hold
  // to end rather than run inside it.
  void detachFromProjectLocks(() => Promise.resolve().then(() => execute(project, setStage, controller.signal)))
    .then((result) => finish('completed', { result }))
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'Build job failed';
      finish('failed', { error: message.slice(0, 2000) });
    })
    .finally(() => clearTimeout(timer));
  return job;
}

export function getJob(id: string) {
  return jobs.get(id) ?? null;
}
