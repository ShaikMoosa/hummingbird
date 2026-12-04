import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

/** Default ceiling for one engine or bridge process. Override with `HUM_ENGINE_TIMEOUT_MS`. */
export const DEFAULT_PROCESS_TIMEOUT_MS = 15 * 60 * 1000;

export function processTimeoutMs(): number {
  const value = Number(process.env.HUM_ENGINE_TIMEOUT_MS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_PROCESS_TIMEOUT_MS;
}

export interface ProcessOptions {
  cwd?: string;
  /** Kill the child and reject once it has run this long. */
  timeoutMs?: number;
  /** Kill the child and reject when aborted, e.g. because the job that started it timed out. */
  signal?: AbortSignal;
}

export interface ProcessOutput {
  stdout: string;
  stderr: string;
}

export class ProcessError extends Error {
  readonly program: string;
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;

  constructor(message: string, program: string, code: number | null, output: ProcessOutput) {
    super(message);
    this.name = 'ProcessError';
    this.program = program;
    this.code = code;
    this.stdout = output.stdout;
    this.stderr = output.stderr;
  }
}

/** How long to wait for a killed child's pipes to close before giving up on the rest of its output. */
const DRAIN_GRACE_MS = 5_000;

/**
 * Kill `child` and everything it started. `child.kill()` alone ends only the direct child: when the engine
 * is killed, the `kicad-cli` or KiCad Python it launched would keep running. On Windows `taskkill /T` walks
 * the tree; elsewhere the child leads its own process group, so the group is signalled.
 */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    const result = spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    if (result.status !== 0) child.kill();
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

/**
 * Run `program` with `args` and resolve with its output on exit code 0. A child that outlives the timeout,
 * or whose signal aborts, is killed with everything it started, so a hung tool (a KiCad modal dialog, a
 * deadlock) cannot pin a request or a build job forever.
 */
export function runProcess(program: string, args: string[], options: ProcessOptions = {}): Promise<ProcessOutput> {
  const timeoutMs = options.timeoutMs ?? processTimeoutMs();
  const name = (program.split(/[\\/]/).pop() ?? program).replace(/\.exe$/i, '');
  const label = `${name} ${args[0] ?? ''}`.trim();
  return new Promise<ProcessOutput>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new ProcessError(`${label} was cancelled before it started`, program, null, { stdout: '', stderr: '' }));
      return;
    }
    const child = spawn(/* turbopackIgnore: true */ program, args, {
      cwd: options.cwd,
      windowsHide: true,
      // Its own process group on POSIX, so killTree can reach the grandchildren.
      detached: process.platform !== 'win32',
    });
    let stdout = '';
    let stderr = '';
    let stopReason: string | null = null;
    let settled = false;
    let drainTimer: NodeJS.Timeout | undefined;
    const settle = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(drainTimer);
      options.signal?.removeEventListener('abort', onAbort);
      outcome();
    };
    const stopped = (code: number | null) => settle(() => reject(
      new ProcessError(`${label} ${stopReason}`, program, code, { stdout, stderr }),
    ));
    const stop = (reason: string) => {
      if (stopReason) return;
      stopReason = reason;
      killTree(child);
      // 'close' waits for the pipes; anything that still holds them must not hold the caller too.
      drainTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        stopped(null);
      }, DRAIN_GRACE_MS);
    };
    const timer = setTimeout(() => stop(`timed out after ${Math.round(timeoutMs / 1000)}s and was killed`), timeoutMs);
    const onAbort = () => stop('was cancelled and killed');
    options.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (data) => { stdout += data.toString(); });
    child.stderr.on('data', (data) => { stderr += data.toString(); });
    child.on('error', (error) => settle(() => reject(error)));
    child.on('close', (code) => {
      if (stopReason) {
        stopped(code);
      } else if (code !== 0) {
        settle(() => reject(new ProcessError(`${label} failed (exit ${code}): ${stderr || stdout}`, program, code, { stdout, stderr })));
      } else {
        settle(() => resolve({ stdout, stderr }));
      }
    });
  });
}
