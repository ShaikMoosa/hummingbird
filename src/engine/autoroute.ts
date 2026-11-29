import { runEngine } from './client.ts';

export interface NativeRoutingMetrics {
  connections: number;
  routed: number;
  unrouted: number;
  routedPercentage: number;
  passes: number;
  ripups: number;
  traceLength: number;
  vias: number;
  bends: number;
  wallMs?: number;
  cpuMs?: number;
  peakMemoryBytes?: number;
  allocations?: number;
}

export interface NativeReproducibility {
  inputHash: string;
  configHash: string;
  engineVersion: string;
  seed: number;
  outputHash: string | null;
}

export interface RouteResult {
  unconnected: number;
  errors: number;
  routedPath: string;
  metrics?: NativeRoutingMetrics;
  reproducibility?: NativeReproducibility;
}

export class Autorouter {
  async route(pcbPath: string, routedPath: string): Promise<RouteResult> {
    return runEngine<RouteResult>(['route', '--pcb', pcbPath, '--out', routedPath]);
  }
}