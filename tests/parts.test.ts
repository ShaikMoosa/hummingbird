import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { PartsCatalog } from '../src/engine/parts.ts';

const here = dirname(fileURLToPath(import.meta.url));
const catalogPath = join(here, '..', 'fixtures', 'parts.json');

test('parts catalog finds ATtiny85 by part number', async () => {
  const catalog = await PartsCatalog.fromFile(catalogPath);
  const matches = catalog.search('ATtiny85');
  assert.ok(matches.length > 0, 'should find the ATtiny85');
  const part = matches[0];
  assert.equal(part.lcscId, 'C31540447');
  assert.match(part.footprint, /SOIC-8/i);
});

test('parts catalog finds WS2812B by part number', async () => {
  const catalog = await PartsCatalog.fromFile(catalogPath);
  const matches = catalog.search('WS2812B');
  assert.ok(matches.length > 0, 'should find the WS2812B');
  assert.equal(matches[0].lcscId, 'C2761795');
  assert.match(matches[0].footprint, /PLCC5050/i);
});

test('parts catalog returns exact part by MPN', async () => {
  const catalog = await PartsCatalog.fromFile(catalogPath);
  const part = catalog.getByMpn('USB_C_Receptacle_HRO_TYPE-C-31-M-12');
  assert.ok(part);
  assert.equal(part.lcscId, 'C165948');
});