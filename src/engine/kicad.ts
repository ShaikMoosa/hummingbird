import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

const CANDIDATE_PATHS = [
  process.env.KICAD_CLI,
  'kicad-cli',
  'C:\\Program Files\\KiCad\\10.0\\bin\\kicad-cli.exe',
  'C:\\Program Files\\KiCad\\9.0\\bin\\kicad-cli.exe',
  'C:\\Program Files\\KiCad\\8.0\\bin\\kicad-cli.exe',
  '/usr/bin/kicad-cli',
  '/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli',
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

export class KicadEngine {
  private cli: string | null = null;

  private async resolveCli(): Promise<string> {
    if (this.cli) return this.cli;
    for (const candidate of CANDIDATE_PATHS) {
      try {
        const { code } = await run(candidate, ['--version']);
        if (code === 0) {
          this.cli = candidate;
          return candidate;
        }
      } catch {
        // try next candidate
      }
    }
    throw new Error(
      'kicad-cli not found. Install KiCad 8+ or set KICAD_CLI to the kicad-cli executable path.'
    );
  }

  async version(): Promise<string> {
    const cli = await this.resolveCli();
    const { stdout } = await run(cli, ['--version']);
    return stdout.trim();
  }

  async drc(pcbPath: string): Promise<DrcResult> {
    const cli = await this.resolveCli();
    const reportDir = mkdtempSync(join(tmpdir(), 'humming-drc-'));
    const reportPath = join(reportDir, 'drc.json');
    const { code, stderr } = await run(cli, [
      'pcb',
      'drc',
      '--format',
      'json',
      '--severity-all',
      '-o',
      reportPath,
      pcbPath,
    ]);
    if (!existsSync(reportPath)) {
      throw new Error(`DRC produced no report (exit ${code}): ${stderr}`);
    }
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    const violations: DrcViolation[] = (report.violations ?? []).map((v: any) => ({
      type: v.type ?? 'unknown',
      severity: v.severity ?? 'error',
      description: v.description ?? '',
    }));
    const unconnectedItems = report.unconnected ?? [];
    const errors = violations.filter((v) => v.severity === 'error').length;
    const warnings = violations.filter((v) => v.severity === 'warning').length;
    return {
      errors,
      warnings,
      unconnected: Array.isArray(unconnectedItems) ? unconnectedItems.length : 0,
      violations,
    };
  }

  async exportGerbers(pcbPath: string, outputDir: string): Promise<GerberResult> {
    const cli = await this.resolveCli();
    const { code, stderr } = await run(cli, [
      'pcb',
      'export',
      'gerbers',
      '-o',
      outputDir.endsWith('\\') || outputDir.endsWith('/') ? outputDir : outputDir + '/',
      pcbPath,
    ]);
    if (code !== 0) {
      throw new Error(`Gerber export failed (exit ${code}): ${stderr}`);
    }
    const files = readdirSync(outputDir);
    return { files, outputDir };
  }
}