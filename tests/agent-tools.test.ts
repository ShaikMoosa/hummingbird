import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isWrite, validateToolCall } from '../src/server/agent/tools.ts';

test('unknown tools are rejected', () => {
  assert.equal(validateToolCall('rm_rf', {}).ok, false);
  assert.equal(validateToolCall('shell', { command: 'ls' }).ok, false);
});

test('plan edits reject extra path or command fields', () => {
  const result = validateToolCall('plan_propose', {
    edits: [{ op: 'set_value', ref: 'R1', value: '10k', path: '/etc/passwd' }],
  });
  assert.equal(result.ok, false);
});

test('export format is restricted to the allowlist', () => {
  assert.equal(validateToolCall('export', { format: 'step' }).ok, false);
  assert.equal(validateToolCall('export', { format: 'gerbers' }).ok, true);
});

test('parts search limit is capped', () => {
  assert.equal(validateToolCall('parts_search', { query: 'led', limit: 51 }).ok, false);
  assert.equal(validateToolCall('parts_search', { query: 'led', limit: 10 }).ok, true);
});

test('parts search query has a length cap', () => {
  assert.equal(validateToolCall('parts_search', { query: 'led' }).ok, true);
  assert.equal(validateToolCall('parts_search', { query: 'x'.repeat(201) }).ok, false);
});

test('valid plan edits pass and invalid references fail', () => {
  assert.equal(validateToolCall('plan_propose', { edits: [{ op: 'set_value', ref: 'R1', value: '10k' }] }).ok, true);
  assert.equal(validateToolCall('plan_propose', { edits: [{ op: 'set_value', ref: 'NOPE', value: '1' }] }).ok, false);
  assert.equal(validateToolCall('plan_propose', { edits: [{ op: 'rename_net', from: 'GND', to: 'VCC' }] }).ok, false);
  assert.equal(validateToolCall('plan_propose', { edits: [{ op: 'rename_net', from: 'GND', to: 'GROUND' }] }).ok, true);
});

test('plan edits reject non-finite positions, oversized batches, and runaway values', () => {
  const parsed = JSON.parse('{"edits":[{"op":"set_position","ref":"R1","x":1e999,"y":0}]}') as { edits: unknown[] };
  assert.equal(validateToolCall('plan_propose', parsed.edits.length ? { edits: parsed.edits } : {}).ok, false);
  assert.equal(validateToolCall('plan_propose', { edits: [{ op: 'set_position', ref: 'R1', x: NaN, y: 10 }] }).ok, false);
  assert.equal(validateToolCall('plan_propose', { edits: [{ op: 'set_position', ref: 'R1', x: 50, y: 40 }] }).ok, true);
  assert.equal(validateToolCall('plan_propose', { edits: [{ op: 'set_position', ref: 'R1', x: 50, y: 9999 }] }).ok, false);
  assert.equal(
    validateToolCall('plan_propose', { edits: Array.from({ length: 51 }, () => ({ op: 'set_value', ref: 'R1', value: '10k' })) }).ok,
    false,
    'a proposal batch is capped',
  );
  assert.equal(validateToolCall('plan_propose', { edits: [{ op: 'set_value', ref: 'R1', value: 'x'.repeat(65) }] }).ok, false);
});

test('write flags match the allowlist', () => {
  assert.equal(isWrite('plan_propose'), true);
  assert.equal(isWrite('build_route'), true);
  assert.equal(isWrite('run_erc'), false);
  assert.equal(isWrite('plan_read'), false);
});