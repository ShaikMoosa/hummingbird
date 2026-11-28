import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface BuildResult {
  components: number;
  nets: number;
  unconnected: number;
  boardPath: string;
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
  const debug = Boolean(process.env.HUM_DEBUG);
  if (debug) console.error('[builder] spawn', cmd, args);
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      if (debug) console.error('[builder] close', code, 'stdout=', stdout.length, 'stderr=', stderr.length);
      resolve({ code: code ?? 0, stdout, stderr });
    });
  });
}

export class BoardBuilder {
  private python(): string {
    for (const c of KICAD_PYTHON_CANDIDATES) {
      if (c.includes('\\') ? existsSync(c) : true) return c;
    }
    throw new Error('KiCad python not found; set KICAD_PYTHON.');
  }

  async build(planPath: string, outPath: string): Promise<BuildResult> {
    mkdirSync(dirname(outPath), { recursive: true });
    const script = join(repoRoot, 'scripts', 'build_board.py');
    const template = join(repoRoot, 'fixtures', 'empty-board.kicad_pcb');
    const result = await run(this.python(), [script, planPath, template, outPath]);
    if (result.code !== 0) {
      throw new Error(`Board build failed: ${result.stderr || result.stdout}`);
    }
    const summary = JSON.parse(result.stdout.trim().split('\n').at(-1)!);
    return { ...summary, boardPath: outPath };
  }
}