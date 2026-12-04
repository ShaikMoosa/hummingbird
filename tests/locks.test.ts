import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detachFromProjectLocks, withProjectLock, writeFileAtomic } from '../src/server/locks.ts';

const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

test('work on one project runs one at a time, in arrival order', async () => {
  const log: string[] = [];
  const step = (name: string) => withProjectLock('lock-order', async () => {
    log.push(`${name}:start`);
    await tick();
    log.push(`${name}:end`);
  });
  await Promise.all([step('a'), step('b'), step('c')]);
  assert.deepEqual(log, ['a:start', 'a:end', 'b:start', 'b:end', 'c:start', 'c:end']);
});

test('different projects do not wait on each other', async () => {
  let release!: () => void;
  const blocker = withProjectLock('lock-a', () => new Promise<void>((resolve) => { release = resolve; }));
  const other = await withProjectLock('lock-b', async () => 'ran');
  assert.equal(other, 'ran');
  release();
  await blocker;
});

test('the lock is re-entrant within one call chain', async () => {
  const result = await withProjectLock('lock-reentrant', () => (
    withProjectLock('lock-reentrant', async () => 'nested')
  ));
  assert.equal(result, 'nested');
});

test('a detached task started inside a hold queues behind it instead of inheriting it', async () => {
  const log: string[] = [];
  let background!: Promise<void>;
  await withProjectLock('lock-background', async () => {
    background = detachFromProjectLocks(() => (
      withProjectLock('lock-background', async () => { log.push('background'); })
    ));
    await tick();
    log.push('holder');
  });
  await background;
  assert.deepEqual(log, ['holder', 'background']);
});

test('a failed hold releases the lock', async () => {
  await assert.rejects(withProjectLock('lock-fail', async () => { throw new Error('boom'); }), /boom/);
  assert.equal(await withProjectLock('lock-fail', async () => 'next'), 'next');
});

test('writeFileAtomic replaces the file and leaves no staging file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'humming-atomic-'));
  try {
    const target = join(dir, 'plan.json');
    writeFileSync(target, 'old');
    writeFileAtomic(target, 'new');
    assert.equal(readFileSync(target, 'utf8'), 'new');
    assert.deepEqual(readdirSync(dir), ['plan.json']);
    assert.throws(() => writeFileAtomic(join(dir, 'missing', 'plan.json'), 'x'));
    assert.deepEqual(readdirSync(dir), ['plan.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
