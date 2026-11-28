import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const venvPython = process.platform === 'win32'
  ? join(root, '.venv-sch', 'Scripts', 'python.exe')
  : join(root, '.venv-sch', 'bin', 'python');

function run(cmd, args) {
  const result = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (!existsSync(venvPython)) run(python, ['-m', 'venv', join(root, '.venv-sch')]);
run(venvPython, ['-m', 'pip', 'install', '--quiet', 'kicad-sch-api==0.5.5']);
console.log('Schematic Python environment ready.');
