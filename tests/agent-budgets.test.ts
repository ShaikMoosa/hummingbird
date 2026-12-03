import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BUDGETS, overBudget, readBudgets } from '../src/server/agent/budgets.ts';

test('readBudgets keeps the documented defaults when the environment is unset', () => {
  assert.deepEqual(readBudgets({}), DEFAULT_BUDGETS);
});

test('readBudgets ignores overrides that would stop every turn on the first call', () => {
  const unusable = { IMAAN_MAX_TURN_TOKENS: '0', IMAAN_MAX_SESSION_TOKENS: '-5', IMAAN_MAX_TURN_MS: 'soon' };
  assert.deepEqual(readBudgets(unusable), DEFAULT_BUDGETS);
});

test('readBudgets takes positive overrides and floors them to whole units', () => {
  assert.deepEqual(
    readBudgets({ IMAAN_MAX_TURN_TOKENS: '1500', IMAAN_MAX_SESSION_TOKENS: '9000', IMAAN_MAX_TURN_MS: '45000.9' }),
    { turnTokens: 1_500, sessionTokens: 9_000, turnMs: 45_000 },
  );
});

test('readBudgets floors an override before it checks it, so a fraction cannot switch the agent off', () => {
  const fractional = { IMAAN_MAX_TURN_TOKENS: '0.9', IMAAN_MAX_SESSION_TOKENS: '0.5', IMAAN_MAX_TURN_MS: '1e-7' };
  assert.deepEqual(readBudgets(fractional), DEFAULT_BUDGETS, 'a floored zero would refuse every turn before any model call');
});

test('overBudget names tokens ahead of time when both are spent', () => {
  const spent = { turnTokens: 5_000, sessionTokens: 5_000, elapsedMs: 9_000 };
  const budgets = { turnTokens: 4_000, sessionTokens: 8_000, turnMs: 1_000 };
  assert.equal(overBudget(spent, budgets), 'turn-tokens', 'a stop has to report the spend, not the softer clock');
});

test('overBudget tells the turn budget and the session budget apart', () => {
  const budgets = { turnTokens: 4_000, sessionTokens: 8_000, turnMs: 60_000 };
  assert.equal(overBudget({ turnTokens: 1_000, sessionTokens: 8_000, elapsedMs: 1 }, budgets), 'session-tokens');
});

test('overBudget names time when only the clock is spent', () => {
  const spent = { turnTokens: 10, sessionTokens: 20, elapsedMs: 1_200 };
  const budgets = { turnTokens: 4_000, sessionTokens: 8_000, turnMs: 1_000 };
  assert.equal(overBudget(spent, budgets), 'time');
});

test('overBudget reports nothing while every budget still has room', () => {
  assert.equal(overBudget({ turnTokens: 1, sessionTokens: 2, elapsedMs: 3 }, DEFAULT_BUDGETS), null);
});
