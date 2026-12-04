import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { KicadEngine } from '../src/engine/kicad.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');
const routerBinary = process.env.HUM_ROUTER_BIN ?? join(
  repoRoot,
  'target',
  'release',
  process.platform === 'win32' ? 'humming-router.exe' : 'humming-router',
);
const pythonCandidates = [
  process.env.KICAD_PYTHON,
  'python',
  'python3',
  'C:/Program Files/KiCad/10.0/bin/python.exe',
].filter((value): value is string => Boolean(value));
const python = pythonCandidates.find((candidate) => {
  try {
    execFileSync(candidate, ['-c', 'import pcbnew'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
});
const runMultilayerTest = python ? test : test.skip;
const bridge = join(repoRoot, 'scripts', 'router_bridge.py');

interface RouteResult {
  routes: Array<{ Track?: { layer: number }; Via?: object }>;
  unrouted: number[];
  violations: Array<{ severity: string }>;
  metrics: {
    connections: number;
    routed: number;
    unrouted: number;
    passes: number;
    ripups: number;
    traceLength: number;
    vias: number;
    bends: number;
    routedPercentage: number;
  };
  reproducibility: { outputHash: string };
}

interface KiCadBoardInspection {
  layers: number;
  edges: number[][];
  tracks: number[][];
}

function runRouter(dsn: string, out: string): { result: RouteResult; ses: Buffer } {
  execFileSync(routerBinary, ['route-native', '--dsn', dsn, '--out', out], {
    cwd: repoRoot,
    stdio: 'pipe',
  });
  const result = JSON.parse(readFileSync(join(out, 'routing-result.json'), 'utf8')) as RouteResult;
  return { result, ses: readFileSync(join(out, 'routed.ses')) };
}

function inspectKiCadBoard(kicadPython: string, boardPath: string): KiCadBoardInspection {
  const script = String.raw`
import json
import sys
import pcbnew

board = pcbnew.LoadBoard(sys.argv[1])
edges = []
for drawing in board.GetDrawings():
    if drawing.GetLayer() == pcbnew.Edge_Cuts:
        start = drawing.GetStart()
        end = drawing.GetEnd()
        edges.append([pcbnew.ToMM(start.x), pcbnew.ToMM(start.y), pcbnew.ToMM(end.x), pcbnew.ToMM(end.y)])
tracks = []
for track in board.GetTracks():
    if track.IsLocked():
        start = track.GetStart()
        end = track.GetEnd()
        tracks.append([track.GetLayer(), pcbnew.ToMM(start.x), pcbnew.ToMM(start.y), pcbnew.ToMM(end.x), pcbnew.ToMM(end.y), pcbnew.ToMM(track.GetWidth())])
print(json.dumps({"layers": board.GetCopperLayerCount(), "edges": sorted(edges), "tracks": sorted(tracks)}))
`;
  return JSON.parse(execFileSync(kicadPython, ['-c', script, boardPath], {
    cwd: repoRoot,
    encoding: 'utf8',
  })) as KiCadBoardInspection;
}

for (const layers of [2, 4, 6]) {
  runMultilayerTest(`native router completes ${layers}-layer board`, { timeout: 180_000 }, async () => {
    if (!python) return;
    const out = mkdtempSync(join(tmpdir(), `humming-multilayer-${layers}-`));
    const fixture = (extension: string) => join(
      repoRoot,
      'fixtures',
      'router',
      'multilayer',
      `multilayer-${layers}.${extension}`,
    );
    const dsn = fixture('dsn');
    const inspected = JSON.parse(execFileSync(routerBinary, ['inspect', '--dsn', dsn], {
      cwd: repoRoot,
      encoding: 'utf8',
    })) as { board: { layers: number; existingRoutes: number } };
    assert.equal(inspected.board.layers, layers);
    assert.equal(inspected.board.existingRoutes, 2);
    const first = runRouter(dsn, join(out, 'first'));
    const second = runRouter(dsn, join(out, 'second'));

    assert.equal(first.result.unrouted.length, 0);
    assert.equal(first.result.violations.filter((violation) => violation.severity === 'error').length, 0);
    assert.ok(first.result.metrics.vias > 0);
    assert.equal(first.result.metrics.routedPercentage, 100);
    assert.ok(first.result.routes.some((route) => route.Via));
    assert.ok(first.result.routes.some((route) => {
      if (!route.Track) return false;
      return layers === 2 ? route.Track.layer === 1 : route.Track.layer > 0 && route.Track.layer < layers - 1;
    }));
    assert.deepEqual(first.result.unrouted, second.result.unrouted);
    assert.deepEqual(first.result.violations, second.result.violations);
    assert.deepEqual(first.ses, second.ses);
    assert.equal(first.result.reproducibility.outputHash, second.result.reproducibility.outputHash);
    for (const field of [
      'connections', 'routed', 'unrouted', 'passes', 'ripups', 'traceLength', 'vias', 'bends', 'routedPercentage',
    ] as const) {
      assert.equal(first.result.metrics[field], second.result.metrics[field], `repeated metric ${field}`);
    }

    const baseBoard = fixture('kicad_pcb');
    assert.ok(existsSync(baseBoard));
    const baseInspection = inspectKiCadBoard(python, baseBoard);
    assert.equal(baseInspection.layers, layers);
    assert.deepEqual(baseInspection.edges, [[0, 0, 20, 20]]);
    assert.equal(baseInspection.tracks.length, 2);
    const routedBoard = join(out, `routed-${layers}.kicad_pcb`);
    execFileSync(python, [bridge, 'import-ses', baseBoard, join(out, 'first', 'routed.ses'), routedBoard], {
      cwd: repoRoot,
      stdio: 'pipe',
    });
    assert.deepEqual(inspectKiCadBoard(python, routedBoard).tracks, baseInspection.tracks);
    // The fixture's two locked OTHER tracks are obstacles that do not touch each other, so KiCad reports
    // them as one missing connection on the base board too. Routing must close every connection it was
    // given and open none: the routed board keeps exactly the base board's unconnected items minus those.
    const baseDrc = await new KicadEngine().drc(baseBoard);
    const drc = await new KicadEngine().drc(routedBoard);
    assert.ok(first.result.metrics.connections > 0);
    assert.equal(
      drc.unconnected,
      baseDrc.unconnected - first.result.metrics.connections,
      'KiCad should see every routed connection closed and no new gap',
    );
    assert.equal(drc.errors, 0, 'KiCad re-import should be DRC-clean');
  });
}
