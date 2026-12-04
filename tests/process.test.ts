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

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * A child that starts a hung grandchild (as the engine starts kicad-cli), prints its pid, and hangs itself.
 * The middle process is a shell, not Node: a Node parent puts its children in a kill-on-close job object on
 * Windows, which would end the grandchild by itself and hide whether runProcess kills the tree. The Rust
 * engine does no such thing.
 */
function parentOfHungChild(grandchildHoldsPipes: boolean): [string, string[]] {
  if (process.platform === 'win32') {
    const redirect = grandchildHoldsPipes ? '-NoNewWindow' : '-WindowStyle Hidden';
    return ['powershell', ['-NoProfile', '-Command',
      `$p = Start-Process -FilePath '${node}' -ArgumentList '-e','setTimeout(()=>{},60000)' ${redirect} -PassThru;`
      + ' Write-Output "grandchild=$($p.Id)"; Start-Sleep -Seconds 60']];
  }
  const redirect = grandchildHoldsPipes ? '' : ' >/dev/null 2>&1';
  return ['sh', ['-c', `sleep 60${redirect} & echo grandchild=$!; sleep 60`]];
}

async function grandchildPidAfterTimeout(grandchildHoldsPipes: boolean): Promise<number> {
  const [program, args] = parentOfHungChild(grandchildHoldsPipes);
  const error = await runProcess(program, args, { timeoutMs: 3_000 }).then(
    () => assert.fail('the hung parent should time out'),
    (failure: unknown) => failure,
  );
  assert.ok(error instanceof ProcessError, String(error));
  assert.match(error.message, /timed out/);
  const pid = Number(/grandchild=(\d+)/.exec(error.stdout)?.[1]);
  assert.ok(pid > 0, `no grandchild pid in ${JSON.stringify(error.stdout)}`);
  return pid;
}

async function waitUntilDead(pid: number) {
  for (let i = 0; i < 50 && isAlive(pid); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(isAlive(pid), false, `grandchild ${pid} outlived the killed child`);
}

test('a timeout kills the whole process tree, not just the direct child', async () => {
  await waitUntilDead(await grandchildPidAfterTimeout(false));
});

test('a grandchild holding the pipes cannot stall a timed-out call', async () => {
  const started = Date.now();
  const pid = await grandchildPidAfterTimeout(true);
  assert.ok(Date.now() - started < 15_000, 'the call should settle within the timeout plus the drain grace');
  await waitUntilDead(pid);
});

test('runProcess kills the child when its signal aborts', async () => {
  const controller = new AbortController();
  const running = runProcess(node, ['-e', 'setTimeout(() => {}, 60_000)'], { signal: controller.signal });
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(running, /cancelled/);
});
