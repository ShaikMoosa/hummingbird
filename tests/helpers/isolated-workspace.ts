import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoRoot } from '../../src/engine/client.ts';

export interface IsolatedWorkspace {
  root: string;
  planPath: string;
  cleanup: () => void;
}

/**
 * Claims a private copy of the reference workspace for this test file and points `resolveProject` at it.
 * Plan writes truncate their target before refilling it, so a shared fixture lets another test process read
 * half-written JSON. The directories mirror the tracked layout because the engine writes its outputs into them.
 */
export function createIsolatedWorkspace(): IsolatedWorkspace {
  const root = mkdtempSync(join(tmpdir(), 'humming-test-workspace-'));
  for (const dir of [join(root, 'fixtures'), join(root, 'artifacts', 'reference'), join(root, 'apps', 'web', 'public', 'reference')]) {
    mkdirSync(dir, { recursive: true });
  }
  const planPath = join(root, 'fixtures', 'reference-plan.json');
  cpSync(join(repoRoot, 'fixtures', 'reference-plan.json'), planPath);
  process.env.HUM_TEST_WORKSPACE = root;
  return {
    root,
    planPath,
    cleanup: () => {
      delete process.env.HUM_TEST_WORKSPACE;
      rmSync(root, { recursive: true, force: true });
    },
  };
}
