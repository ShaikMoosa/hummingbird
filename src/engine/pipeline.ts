import { runEngine } from './client.ts';
import type { BuildResult } from './builder.ts';
import type { RouteResult } from './autoroute.ts';
import type { DrcResult, GerberResult } from './kicad.ts';
import type { ErcResult, SchematicBuildResult } from './schematic.ts';

export interface PipelineResult {
  parts: number;
  schematic: { build: SchematicBuildResult; erc: ErcResult };
  build: BuildResult;
  route: RouteResult;
  drc: DrcResult;
  export: GerberResult;
}

export type PipelineStep = 'spec' | 'parts' | 'schematic' | 'pcb' | 'route' | 'verify' | 'export';

export class DesignPipeline {
  private planPath: string;
  private partsPath: string;
  private onStep?: (step: PipelineStep, detail?: string) => void;

  constructor(
    planPath: string,
    partsPath: string,
    onStep?: (step: PipelineStep, detail?: string) => void
  ) {
    this.planPath = planPath;
    this.partsPath = partsPath;
    this.onStep = onStep;
  }

  async run(outDir: string): Promise<PipelineResult> {
    const steps: PipelineStep[] = ['spec', 'parts', 'schematic', 'pcb', 'route', 'verify', 'export'];
    for (const step of steps) this.onStep?.(step);
    return runEngine<PipelineResult>([
      'pipeline',
      '--plan',
      this.planPath,
      '--parts',
      this.partsPath,
      '--out',
      outDir,
    ]);
  }
}