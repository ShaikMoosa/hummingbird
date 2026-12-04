import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';

interface Hold {
  project: string;
  released: boolean;
}

const globalForLocks = globalThis as typeof globalThis & {
  __hummingProjectLocks?: Map<string, Promise<void>>;
  __hummingProjectLockHolds?: AsyncLocalStorage<Hold[]>;
};
// Kept on globalThis so Next's dev-mode module reloads share one lock table with in-flight work.
const tails = globalForLocks.__hummingProjectLocks ??= new Map<string, Promise<void>>();
const holds = globalForLocks.__hummingProjectLockHolds ??= new AsyncLocalStorage<Hold[]>();

/**
 * Run `work` while holding the project's write lock, so plan edits, schematic regeneration and build
 * publication never interleave on the same files. Calls are served in arrival order. The lock is
 * re-entrant within one async call chain: work that already holds it (an approval that regenerates the
 * schematic) runs straight through instead of waiting on itself. Background work that outlives the call
 * (a build job) must be started through `detachFromProjectLocks`, or it would inherit the hold.
 */
export async function withProjectLock<T>(project: string, work: () => Promise<T>): Promise<T> {
  const held = holds.getStore() ?? [];
  if (held.some((hold) => hold.project === project && !hold.released)) return work();

  const previous = tails.get(project) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => current);
  tails.set(project, tail);
  await previous;
  const hold: Hold = { project, released: false };
  try {
    return await holds.run([...held, hold], work);
  } finally {
    hold.released = true;
    release();
    if (tails.get(project) === tail) tails.delete(project);
  }
}

/**
 * Run `work` outside any project-lock hold of the caller, so locks it takes queue behind that hold instead
 * of re-entering it. Use it to start background work from inside a hold.
 */
export function detachFromProjectLocks<T>(work: () => T): T {
  return holds.exit(work);
}

/**
 * Replace `path` with `data` by writing a sibling temp file and renaming it over the target, so a reader
 * sees either the old file or the new one, never a truncated half-write.
 */
export function writeFileAtomic(path: string, data: string | Uint8Array): void {
  const staged = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(/* turbopackIgnore: true */ staged, data);
    renameSync(/* turbopackIgnore: true */ staged, path);
  } catch (error) {
    rmSync(/* turbopackIgnore: true */ staged, { force: true });
    throw error;
  }
}
