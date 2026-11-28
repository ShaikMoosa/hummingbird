import { runEngine } from './client.ts';

export interface RouteResult {
  unconnected: number;
  errors: number;
  routedPath: string;
}

export class Autorouter {
  async route(pcbPath: string, routedPath: string): Promise<RouteResult> {
    return runEngine<RouteResult>(['route', '--pcb', pcbPath, '--out', routedPath]);
  }
}