import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  appendEvent,
  boundTranscript,
  createSession,
  getSession,
  MAX_SESSIONS,
  MAX_TRANSCRIPT_CHARS,
  pruneSessions,
  SESSION_TTL_MS,
  sessionCount,
} from '../src/server/agent/sessions.ts';
import type { HistoryEntry } from '../src/server/agent/provider.ts';

const created: string[] = [];

function track(id: string) {
  created.push(id);
  return id;
}

function finishedSession(ageMs: number) {
  const session = createSession('reference', 'plan', 'Low');
  session.status = 'done';
  appendEvent(session, { type: 'done' });
  session.updatedAt = Date.now() - ageMs;
  return track(session.id);
}

function clearStore() {
  for (const id of created) {
    const session = getSession(id);
    if (session) session.status = 'done';
  }
  pruneSessions(Date.now() + SESSION_TTL_MS + 1);
  created.length = 0;
}

test('pruneSessions drops finished sessions past the idle ttl', () => {
  try {
    const stale = finishedSession(SESSION_TTL_MS + 1);
    const fresh = finishedSession(1);
    pruneSessions(Date.now());
    assert.ok(getSession(fresh), 'a recently finished session stays available for polling');
    assert.equal(getSession(stale), null, 'an idle finished session is evicted');
  } finally {
    clearStore();
  }
});

test('pruneSessions never evicts a session that is still working', () => {
  try {
    const session = createSession('reference', 'plan', 'Low');
    track(session.id);
    session.status = 'running';
    session.updatedAt = Date.now() - SESSION_TTL_MS - 1000;
    pruneSessions(Date.now());
    assert.ok(getSession(session.id), 'an in-flight session cannot be silently dropped');
  } finally {
    clearStore();
  }
});

test('createSession evicts the oldest finished session at the cap', () => {
  try {
    const ids: string[] = [];
    for (let i = 0; i < MAX_SESSIONS; i++) {
      ids.push(finishedSession(MAX_SESSIONS - i));
    }
    assert.equal(sessionCount(), MAX_SESSIONS);
    const next = track(createSession('reference', 'plan', 'Low').id);
    assert.equal(sessionCount(), MAX_SESSIONS, 'the store stays bounded');
    assert.equal(getSession(ids[0]), null, 'the oldest finished session is the one that goes');
    assert.ok(getSession(next));
  } finally {
    clearStore();
  }
});

test('createSession accepts only the allowlisted modes and efforts', () => {
  try {
    assert.throws(() => createSession('reference', 'Ask', 'Low'), /mode/);
    assert.throws(() => createSession('reference', 'plan', 'Ultra'), /effort/);
    assert.ok(track(createSession('reference', 'ask', 'High').id));
  } finally {
    clearStore();
  }
});

test('createSession refuses new sessions while every slot is live', () => {
  try {
    for (let i = 0; i < MAX_SESSIONS; i++) {
      const live = createSession('reference', 'plan', 'Low');
      track(live.id);
      live.status = 'running';
    }
    assert.throws(() => createSession('reference', 'plan', 'Low'), /session limit reached/);
  } finally {
    clearStore();
  }
});

test('boundTranscript never leaves a tool result without its call', () => {
  const long = 'y'.repeat(1_500);
  const entries: HistoryEntry[] = [];
  for (let i = 0; i < 8; i++) {
    entries.push({ role: 'assistant', text: long, toolCalls: [{ name: 'plan_read', args: {}, callId: `call-${i}` }] });
    entries.push({ role: 'tool', text: long, callId: `call-${i}`, toolName: 'plan_read' });
  }
  const bounded = boundTranscript(entries);
  assert.ok(bounded.length < entries.length, 'the sample is long enough to be pruned');
  const orphaned = bounded.some(
    (entry, index) =>
      entry.role === 'tool' &&
      !bounded.slice(0, index).some((earlier) => (
        earlier.role !== 'tool' && earlier.toolCalls?.some((call) => call.callId === entry.callId)
      )),
  );
  assert.equal(orphaned, false, 'a tool result cannot outlive the assistant call it answers');
});

test('boundTranscript counts the tool arguments it replays', () => {
  const bloated: HistoryEntry[] = Array.from({ length: 6 }, (_, index) => ({
    role: 'assistant',
    text: 'ok',
    toolCalls: [{ name: 'parts_search', args: { query: 'x'.repeat(60_000), tag: index }, callId: `call-${index}` }],
  }));
  bloated.push({ role: 'user', text: 'and the board size?' });
  const bounded = boundTranscript(bloated);
  const kept = JSON.stringify(bounded).length;
  assert.ok(kept <= MAX_TRANSCRIPT_CHARS, `the budget covers the payload, not just prose; kept ${kept} characters`);
  assert.ok(bounded.length > 0, 'the budget is spent on the newest turns, not on an empty window');
  assert.equal(bounded.at(-1)!.text, 'and the board size?', 'the newest entry is the one that survives');
});

test('boundTranscript drops an oversized orphan instead of keeping it', () => {
  const bounded = boundTranscript([
    { role: 'assistant', text: 'x'.repeat(7_900), toolCalls: [{ name: 'plan_read', args: {}, callId: 'call-0' }] },
    { role: 'tool', text: 'y'.repeat(600), callId: 'call-9', toolName: 'plan_read' },
  ]);
  assert.equal(
    bounded.filter((entry) => entry.role === 'tool').length,
    0,
    'a tool answer whose assistant call was pruned cannot be replayed to a provider',
  );
});
