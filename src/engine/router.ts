import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KicadEngine, type DrcResult } from './kicad.ts';
import { runEngine } from './client.ts';
import { runProcess } from './process.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..');
const routerBinary = process.env.HUM_ROUTER_BIN ?? join(
  repoRoot,
  'target',
  'release',
  process.platform === 'win32' ? 'humming-router.exe' : 'humming-router'
);
/**
 * KiCad's Python, as the Rust engine finds it (`humming-engine paths`): `KICAD_PYTHON` first, then the
 * Python shipped beside whichever `kicad-cli` the engine found, then the stock install locations. One
 * discovery routine for both sides, so a custom install that works for the engine works here too.
 */
export async function kicadPython(): Promise<string> {
  if (process.env.KICAD_PYTHON) return process.env.KICAD_PYTHON;
  const { kicadPython: found } = await runEngine<{ kicadPython: string | null }>(['paths']);
  if (!found) throw new Error('KiCad python not found; set KICAD_PYTHON.');
  return found;
}
const bridge = join(repoRoot, 'scripts', 'router_bridge.py');

export interface NativeRoutingResult {
  routedPath: string;
  unrouted: number;
  violations: Array<{ kind: string; severity: 'info' | 'warning' | 'error'; description: string }>;
  metrics: {
    connections: number;
    routed: number;
    unrouted: number;
    routedPercentage: number;
    passes: number;
    ripups: number;
    traceLength: number;
    vias: number;
    bends: number;
    wallMs: number;
    /** `null` until measured; the router does not measure CPU time, memory or allocations itself. */
    cpuMs: number | null;
    peakMemoryBytes: number | null;
    allocations: number | null;
  };
  reproducibility: {
    inputHash: string;
    configHash: string;
    engineVersion: string;
    outputHash: string | null;
  };
  drc: DrcResult;
}

async function run(program: string, args: string[]): Promise<void> {
  await runProcess(program, args, { cwd: repoRoot });
}

export class NativeRouter {
  async route(pcbPath: string, outPath: string): Promise<NativeRoutingResult> {
    if (!existsSync(routerBinary)) {
      throw new Error(`Native router binary not found at ${routerBinary}. Run: npm run router:build`);
    }
    const python = await kicadPython();
    mkdirSync(dirname(outPath), { recursive: true });
    const work = mkdtempSync(join(tmpdir(), 'humming-native-router-'));
    try {
      const dsn = join(work, 'board.dsn');
      const routeDir = join(work, 'route');
      await run(python, [bridge, 'export-dsn', pcbPath, dsn]);
      await run(routerBinary, ['route-native', '--dsn', dsn, '--out', routeDir]);
      const metrics = JSON.parse(readFileSync(join(routeDir, 'routing-result.json'), 'utf8'));
      // The CLI already refuses to publish these under its default stop policy; never import one regardless.
      const errors = (metrics.violations as Array<{ severity: string }>).filter((v) => v.severity === 'error').length;
      if (metrics.unrouted.length > 0 || errors > 0) {
        throw new Error(`Native routing left ${metrics.unrouted.length} connections unrouted and ${errors} error violations`);
      }
      await run(python, [bridge, 'import-ses', pcbPath, join(routeDir, 'routed.ses'), outPath]);
      const drc = await new KicadEngine().drc(outPath);
      return {
        routedPath: outPath,
        unrouted: metrics.unrouted.length,
        violations: metrics.violations,
        metrics: metrics.metrics,
        reproducibility: metrics.reproducibility,
        drc,
      };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
}
