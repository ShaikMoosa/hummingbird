import { spawn } from 'node:child_process';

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

/**
 * Run `program` with `args` and resolve with its output on exit code 0. A child that outlives the timeout,
 * or whose signal aborts, is killed so a hung tool (a KiCad modal dialog, a deadlock) cannot pin a request
 * or a build job forever.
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
    const child = spawn(/* turbopackIgnore: true */ program, args, { cwd: options.cwd, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let stopReason: string | null = null;
    const stop = (reason: string) => {
      if (stopReason) return;
      stopReason = reason;
      child.kill();
    };
    const timer = setTimeout(() => stop(`timed out after ${Math.round(timeoutMs / 1000)}s and was killed`), timeoutMs);
    const onAbort = () => stop('was cancelled and killed');
    options.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (data) => { stdout += data.toString(); });
    child.stderr.on('data', (data) => { stderr += data.toString(); });
    const finish = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };
    child.on('error', (error) => {
      finish();
      reject(error);
    });
    child.on('close', (code) => {
      finish();
      const output = { stdout, stderr };
      if (stopReason) {
        reject(new ProcessError(`${label} ${stopReason}`, program, code, output));
      } else if (code !== 0) {
        reject(new ProcessError(`${label} failed (exit ${code}): ${stderr || stdout}`, program, code, output));
      } else {
        resolve(output);
      }
    });
  });
}
