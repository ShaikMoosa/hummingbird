import { runEngine } from './client.ts';

export interface SchematicBuildResult {
  components: number;
  nets: number;
  labels: number;
  noConnects: number;
  schematicPath: string;
}

export interface ErcResult {
  errors: number;
  warnings: number;
  violations: Array<{ type: string; severity: string; description: string }>;
}

export class SchematicBuilder {
  async build(planPath: string, outPath: string): Promise<SchematicBuildResult> {
    return runEngine<SchematicBuildResult>(['schematic', '--plan', planPath, '--out', outPath]);
  }

  async erc(schematicPath: string): Promise<ErcResult> {
    return runEngine<ErcResult>(['schematic-erc', '--schematic', schematicPath]);
  }

  async exportPdf(schematicPath: string, outPath: string): Promise<{ pdfPath: string }> {
    return runEngine<{ pdfPath: string }>([
      'schematic-export-pdf',
      '--schematic',
      schematicPath,
      '--out',
      outPath,
    ]);
  }

  async exportSvg(schematicPath: string, outPath: string): Promise<{ svgPath: string }> {
    return runEngine<{ svgPath: string }>([
      'schematic-export-svg',
      '--schematic',
      schematicPath,
      '--out',
      outPath,
    ]);
  }
}