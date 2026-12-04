import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProcess, type ProcessOptions } from './process.ts';

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = join(here, '..', '..');
export const engineBinary = process.env.HUM_ENGINE_BIN ?? join(
  repoRoot,
  'target',
  'release',
  process.platform === 'win32' ? 'humming-engine.exe' : 'humming-engine'
);

export async function runEngine<T>(args: string[], options: Omit<ProcessOptions, 'cwd'> = {}): Promise<T> {
  if (!existsSync(/* turbopackIgnore: true */ engineBinary)) {
    throw new Error(`Rust engine binary not found at ${engineBinary}. Run: cargo build --release --manifest-path crates/engine/Cargo.toml`);
  }
  const { stdout, stderr } = await runProcess(engineBinary, args, options);
  try {
    return JSON.parse(stdout.trim()) as T;
  } catch {
    throw new Error(`humming-engine returned invalid JSON: ${stdout}\n${stderr}`);
  }
}
