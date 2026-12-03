import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from '../../engine/client.ts';

export function appendAudit(entry: Record<string, unknown>): void {
  const dir = join(repoRoot, 'artifacts', 'imaan-agent');
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'audit.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}