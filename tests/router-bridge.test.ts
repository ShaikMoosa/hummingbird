import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const python = process.env.KICAD_PYTHON ?? 'C:/Program Files/KiCad/10.0/bin/python.exe';
const bridge = join(root, 'scripts', 'router_bridge.py');

function runBridge(args: string[]) {
  const result = spawnSync(python, [bridge, ...args], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

test('router bridge exports DSN and imports SES through KiCad', { timeout: 120_000 }, () => {
  const out = mkdtempSync(join(tmpdir(), 'humming-router-bridge-'));
  const board = join(root, 'fixtures', 'two-pad-board.kicad_pcb');
  const ses = join(root, 'fixtures', 'router', 'two-pad.ses');
  const dsn = join(out, 'board.dsn');
  const routed = join(out, 'routed.kicad_pcb');

  runBridge(['export-dsn', board, dsn]);
  assert.ok(existsSync(dsn), 'bridge should write DSN');
  assert.match(readFileSync(dsn, 'utf8'), /\(pcb\b/);

  runBridge(['import-ses', board, ses, routed]);
  assert.ok(existsSync(routed), 'bridge should write routed KiCad board');
});
