import { randomUUID } from 'node:crypto';
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runEngine } from '../engine/client.ts';
import type { RouteResult } from '../engine/autoroute.ts';
import { resolveProject, regeneratePcbPreview, type DrcResult, type ProjectWorkspace } from './engine.ts';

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

export type JobExecutor = (
  project: ProjectWorkspace,
  setStage: (stage: JobStage) => void,
) => Promise<BuildJobResult>;

const globalForJobs = globalThis as typeof globalThis & {
  __hummingEngineJobs?: Map<string, EngineJob>;
};
const jobs = globalForJobs.__hummingEngineJobs ??= new Map<string, EngineJob>();

async function executeBuildRoute(project: ProjectWorkspace, setStage: (stage: JobStage) => void) {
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
    ]);
    setStage('routing');
    const route = await runEngine<BuildJobResult['route']>([
      'route',
      '--pcb',
      stagedUnroutedPath,
      '--out',
      stagedRoutedPath,
    ]);
    setStage('verifying');
    const drc = await runEngine<DrcResult>(['drc', '--pcb', stagedRoutedPath]);
    if (drc.errors > 0 || drc.unconnected > 0) {
      throw new Error(`Routed board failed DRC with ${drc.errors} errors and ${drc.unconnected} unconnected nets`);
    }
    await regeneratePcbPreview(project, stagedRoutedPath);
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

export function startBuildJob(projectId: string, execute: JobExecutor = executeBuildRoute): EngineJob {
  const project = resolveProject(projectId);
  const active = [...jobs.values()].find((job) => (
    job.project === project.id && job.stage !== 'completed' && job.stage !== 'failed'
  ));
  if (active) return active;
  const job: EngineJob = {
    id: randomUUID(),
    project: project.id,
    stage: 'queued',
    startedAt: new Date().toISOString(),
  };
  jobs.set(job.id, job);
  const setStage = (stage: JobStage) => {
    if (job.stage !== 'completed' && job.stage !== 'failed') job.stage = stage;
  };
  void Promise.resolve()
    .then(() => execute(project, setStage))
    .then((result) => {
      job.result = result;
      job.stage = 'completed';
      job.finishedAt = new Date().toISOString();
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'Build job failed';
      job.error = message.slice(0, 2000);
      job.stage = 'failed';
      job.finishedAt = new Date().toISOString();
    });
  return job;
}

export function getJob(id: string) {
  return jobs.get(id) ?? null;
}
