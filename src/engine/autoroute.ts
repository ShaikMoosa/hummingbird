import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KicadEngine } from './kicad.ts';

export interface RouteResult {
  unconnected: number;
  errors: number;
  routedPath: string;
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..');

const KICAD_PYTHON_CANDIDATES = [
  process.env.KICAD_PYTHON,
  'C:\\Program Files\\KiCad\\10.0\\bin\\python.exe',
  'C:\\Program Files\\KiCad\\9.0\\bin\\python.exe',
  '/usr/bin/python3',
].filter(Boolean) as string[];

function run(cmd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 0, stdout, stderr }));
  });
}

export class Autorouter {
  private kicad = new KicadEngine();

  private resolvePython(): string {
    for (const c of KICAD_PYTHON_CANDIDATES) {
      if (c.includes('\\') ? existsSync(c) : true) return c;
    }
    throw new Error('KiCad python not found; set KICAD_PYTHON.');
  }

  private resolveJar(): string {
    const jar = process.env.FREEROUTING_JAR ?? join(repoRoot, 'tools', 'freerouting-1.9.0.jar');
    if (!existsSync(jar)) throw new Error(`Freerouting jar not found at ${jar}`);
    return jar;
  }

  async route(pcbPath: string, routedPath: string): Promise<RouteResult> {
    const python = this.resolvePython();
    const jar = this.resolveJar();
    const specctra = join(repoRoot, 'scripts', 'specctra.py');
    const work = mkdtempSync(join(tmpdir(), 'humming-route-'));
    const dsn = join(work, 'board.dsn');
    const ses = join(work, 'board.ses');

    const exp = await run(python, [specctra, 'export-dsn', pcbPath, dsn]);
    if (exp.code !== 0 || !existsSync(dsn)) {
      throw new Error(`DSN export failed: ${exp.stderr || exp.stdout}`);
    }

    const route = await run('java', ['-jar', jar, '-de', dsn, '-do', ses, '-mp', '3']);
    if (!existsSync(ses)) {
      throw new Error(`Freerouting produced no session (exit ${route.code}): ${route.stderr || route.stdout}`);
    }

    const imp = await run(python, [specctra, 'import-ses', pcbPath, ses, routedPath]);
    if (imp.code !== 0 || !existsSync(routedPath)) {
      throw new Error(`SES import failed: ${imp.stderr || imp.stdout}`);
    }

    const drc = await this.kicad.drc(routedPath);
    return { unconnected: drc.unconnected, errors: drc.errors, routedPath };
  }
}