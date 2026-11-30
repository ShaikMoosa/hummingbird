import { runEngine } from './client.ts';

export interface DrcResult {
  errors: number;
  unconnected: number;
  warnings: number;
  violations: DrcViolation[];
}

export interface DrcViolation {
  type: string;
  severity: string;
  description: string;
}

export interface GerberResult {
  files: string[];
  outputDir: string;
}

export interface DrillResult {
  files: string[];
  outputDir: string;
}

export class KicadEngine {
  async version(): Promise<string> {
    const result = await runEngine<{ version: string }>(['version']);
    return result.version;
  }

  async drc(pcbPath: string): Promise<DrcResult> {
    return runEngine<DrcResult>(['drc', '--pcb', pcbPath]);
  }

  async exportGerbers(pcbPath: string, outputDir: string): Promise<GerberResult> {
    return runEngine<GerberResult>(['export-gerbers', '--pcb', pcbPath, '--out', outputDir]);
  }

  async exportDrill(pcbPath: string, outputDir: string): Promise<DrillResult> {
    return runEngine<DrillResult>(['export-drill', '--pcb', pcbPath, '--out', outputDir]);
  }

  async exportPcbSvg(pcbPath: string, outPath: string, layers: string, mirror = false): Promise<{ svgPath: string }> {
    return runEngine<{ svgPath: string }>([
      'pcb-export-svg',
      '--pcb',
      pcbPath,
      '--out',
      outPath,
      '--layers',
      layers,
      ...(mirror ? ['--mirror'] : []),
    ]);
  }
}