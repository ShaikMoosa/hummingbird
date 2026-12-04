import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { workspaceRoot } from '../engine.ts';

export function appendAudit(entry: Record<string, unknown>): void {
  const dir = join(workspaceRoot(), 'artifacts', 'imaan-agent');
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'audit.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}