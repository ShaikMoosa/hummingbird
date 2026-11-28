import { runEngine } from './client.ts';

export interface BuildResult {
  components: number;
  nets: number;
  unconnected: number;
  boardPath: string;
}

export class BoardBuilder {
  async build(planPath: string, outPath: string): Promise<BuildResult> {
    return runEngine<BuildResult>(['build', '--plan', planPath, '--out', outPath]);
  }
}