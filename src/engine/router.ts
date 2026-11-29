import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KicadEngine, type DrcResult } from './kicad.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..');
const routerBinary = process.env.HUM_ROUTER_BIN ?? join(
  repoRoot,
  'target',
  'release',
  process.platform === 'win32' ? 'humming-router.exe' : 'humming-router'
);
const python = process.env.KICAD_PYTHON ?? 'C:/Program Files/KiCad/10.0/bin/python.exe';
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
    cpuMs: number;
  };
  reproducibility: {
    inputHash: string;
    configHash: string;
    engineVersion: string;
    seed: number;
    outputHash: string | null;
  };
  drc: DrcResult;
}

function run(program: string, args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(program, args, { cwd: repoRoot, windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (data) => { stderr += data.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${program} ${args.join(' ')} failed (exit ${code}): ${stderr}`));
    });
  });
}

export class NativeRouter {
  async route(pcbPath: string, outPath: string): Promise<NativeRoutingResult> {
    if (!existsSync(routerBinary)) {
      throw new Error(`Native router binary not found at ${routerBinary}. Run: npm run router:build`);
    }
    mkdirSync(dirname(outPath), { recursive: true });
    const work = mkdtempSync(join(tmpdir(), 'humming-native-router-'));
    try {
      const dsn = join(work, 'board.dsn');
      const routeDir = join(work, 'route');
      await run(python, [bridge, 'export-dsn', pcbPath, dsn]);
      await run(routerBinary, ['route-native', '--dsn', dsn, '--out', routeDir]);
      const metrics = JSON.parse(readFileSync(join(routeDir, 'routing-result.json'), 'utf8'));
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
