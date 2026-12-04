import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProcessError, runProcess } from '../src/engine/process.ts';

const node = process.execPath;

test('runProcess resolves with captured output on exit 0', async () => {
  const output = await runProcess(node, ['-e', 'process.stdout.write("out"); process.stderr.write("err")']);
  assert.equal(output.stdout, 'out');
  assert.equal(output.stderr, 'err');
});

test('runProcess rejects a failing command with its exit code and stderr', async () => {
  await assert.rejects(
    runProcess(node, ['-e', 'process.stderr.write("boom"); process.exit(3)']),
    (error: unknown) => error instanceof ProcessError && error.code === 3 && /failed \(exit 3\): boom/.test(error.message),
  );
});

test('runProcess kills a hung child at the timeout', async () => {
  const started = Date.now();
  await assert.rejects(
    runProcess(node, ['-e', 'setTimeout(() => {}, 60_000)'], { timeoutMs: 300 }),
    /timed out/,
  );
  assert.ok(Date.now() - started < 10_000);
});

test('runProcess kills the child when its signal aborts', async () => {
  const controller = new AbortController();
  const running = runProcess(node, ['-e', 'setTimeout(() => {}, 60_000)'], { signal: controller.signal });
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(running, /cancelled/);
});
