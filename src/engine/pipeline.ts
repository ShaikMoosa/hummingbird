import { join } from 'node:path';
import { BoardBuilder } from './builder.ts';
import { Autorouter } from './autoroute.ts';
import { KicadEngine, type DrcResult } from './kicad.ts';
import { PartsCatalog } from './parts.ts';

export interface PipelineResult {
  parts: number;
  build: { components: number; nets: number; unconnected: number };
  drc: DrcResult;
  export: { files: string[]; outputDir: string };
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
    this.onStep?.('spec', 'Read the reference board plan');
    this.onStep?.('parts', 'Load verified LCSC parts');
    const catalog = await PartsCatalog.fromFile(this.partsPath);

    this.onStep?.('schematic', 'Create components and nets');
    const unrouted = join(outDir, 'unrouted.kicad_pcb');
    const build = await new BoardBuilder().build(this.planPath, unrouted);

    this.onStep?.('pcb', 'Place footprints on the 40x20mm board');
    this.onStep?.('route', 'Autoroute every net');
    const routed = join(outDir, 'routed.kicad_pcb');
    await new Autorouter().route(unrouted, routed);

    this.onStep?.('verify', 'Run DRC');
    const engine = new KicadEngine();
    const drc = await engine.drc(routed);

    this.onStep?.('export', 'Generate Gerbers');
    const exportDir = join(outDir, 'gerbers');
    const exported = await engine.exportGerbers(routed, exportDir);

    return {
      parts: catalog.size,
      build: { components: build.components, nets: build.nets, unconnected: build.unconnected },
      drc,
      export: exported,
    };
  }
}