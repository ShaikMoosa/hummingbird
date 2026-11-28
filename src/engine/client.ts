import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = join(here, '..', '..');
export const engineBinary = process.env.HUM_ENGINE_BIN ?? join(
  repoRoot,
  'crates',
  'engine',
  'target',
  'release',
  process.platform === 'win32' ? 'humming-engine.exe' : 'humming-engine'
);

export async function runEngine<T>(args: string[]): Promise<T> {
  if (!existsSync(/* turbopackIgnore: true */ engineBinary)) {
    throw new Error(`Rust engine binary not found at ${engineBinary}. Run: cargo build --release --manifest-path crates/engine/Cargo.toml`);
  }
  return new Promise<T>((resolve, reject) => {
    const child = spawn(/* turbopackIgnore: true */ engineBinary, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`humming-engine ${args[0]} failed (exit ${code}): ${stderr || stdout}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim()) as T);
      } catch (error) {
        reject(new Error(`humming-engine returned invalid JSON: ${stdout}\n${stderr}`));
      }
    });
  });
}