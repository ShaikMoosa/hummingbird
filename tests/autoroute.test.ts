import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir, platform } from 'node:os';
import { Autorouter } from '../src/engine/autoroute.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '..', 'fixtures', 'two-pad-board.kicad_pcb');

test('autorouter routes a two-pad net to zero unconnected', async () => {
  assert.ok(existsSync(fixture), 'routable fixture must exist');
  const out = mkdtempSync(join(tmpdir(), 'humming-route-'));
  const routedPath = join(out, 'routed.kicad_pcb');
  const router = new Autorouter();
  const result = await router.route(fixture, routedPath);
  assert.ok(existsSync(routedPath), 'routed board should be written');
  assert.equal(result.unconnected, 0, 'the single net should be fully routed');
});

test('autorouter uses native Rust without invoking Java', async () => {
  const out = mkdtempSync(join(tmpdir(), 'humming-route-native-'));
  const bin = join(out, 'bin');
  const marker = join(out, 'java-invoked');
  const routedPath = join(out, 'routed.kicad_pcb');
  const previousPath = process.env.PATH;
  const previousJar = process.env.FREEROUTING_JAR;
  const previousMarker = process.env.HUM_JAVA_MARKER;
  const previousKicadCli = process.env.KICAD_CLI;
  try {
    mkdirSync(bin);
    const kicadCli = [
      previousKicadCli,
      'C:/Program Files/KiCad/10.0/bin/kicad-cli.exe',
      '/usr/bin/kicad-cli',
      '/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli',
    ].find((candidate) => candidate && existsSync(candidate));
    assert.ok(kicadCli, 'KiCad CLI must be available for the clean-environment route test');
    if (platform() === 'win32') {
      writeFileSync(join(bin, 'java.cmd'), '@echo off\r\necho invoked > "%HUM_JAVA_MARKER%"\r\nexit /b 1\r\n');
    } else {
      const java = join(bin, 'java');
      writeFileSync(java, '#!/bin/sh\necho invoked > "$HUM_JAVA_MARKER"\nexit 1\n');
      chmodSync(java, 0o755);
    }
    process.env.PATH = bin;
    process.env.KICAD_CLI = kicadCli;
    delete process.env.FREEROUTING_JAR;
    process.env.HUM_JAVA_MARKER = marker;

    assert.equal(existsSync(join(here, '..', 'tools', 'freerouting-1.9.0.jar')), false);
    const routeSource = readFileSync(join(here, '..', 'crates', 'engine', 'src', 'autoroute.rs'), 'utf8');
    assert.doesNotMatch(routeSource, /freerouting|Command::new\("java"\)/i);

    const result = await new Autorouter().route(fixture, routedPath);

    assert.ok(existsSync(routedPath));
    assert.equal(result.unconnected, 0);
    assert.equal(result.metrics?.routedPercentage, 100);
    assert.match(result.reproducibility?.outputHash ?? '', /^[0-9a-f]{16}$/);
    assert.equal(existsSync(marker), false, 'native routing must not invoke Java');
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    if (previousJar === undefined) delete process.env.FREEROUTING_JAR;
    else process.env.FREEROUTING_JAR = previousJar;
    if (previousMarker === undefined) delete process.env.HUM_JAVA_MARKER;
    else process.env.HUM_JAVA_MARKER = previousMarker;
    if (previousKicadCli === undefined) delete process.env.KICAD_CLI;
    else process.env.KICAD_CLI = previousKicadCli;
    rmSync(out, { recursive: true, force: true });
  }
});