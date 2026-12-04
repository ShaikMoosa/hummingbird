import { randomUUID } from 'node:crypto';
import { HttpError } from '../errors.ts';
import type { HistoryEntry } from './provider.ts';
import type { PlanEdit } from './tools.ts';

export type AgentEventType =
  | 'message'
  | 'tool_call'
  | 'tool_result'
  | 'proposal'
  | 'approval_required'
  | 'error'
  | 'done';

export interface AgentEvent {
  seq: number;
  type: AgentEventType;
  text?: string;
  tool?: string;
  status?: 'running' | 'done' | 'error' | 'awaiting_approval';
  proposalId?: string;
  summary?: string;
  error?: string;
}

export interface PendingProposal {
  id: string;
  tool: string;
  /** Model call id, so the approval outcome can answer the suspended call in the transcript. */
  callId: string;
  edits?: PlanEdit[];
  args?: Record<string, unknown>;
  summary: string;
}

export interface AgentSession {
  id: string;
  project: string;
  mode: string;
  effort: string;
  events: AgentEvent[];
  nextSeq: number;
  pendingProposal: PendingProposal | null;
  cancelled: boolean;
  /**
   * Identifies the live turn. Cancellation and a new turn both advance it so a
   * suspended await cannot stream events into a turn the user already replaced.
   */
  turn: number;
  steps: number;
  tokens: number;
  /** Model transcript sent on later turns; never serialised to the browser. */
  transcript: HistoryEntry[];
  updatedAt: number;
  status: 'idle' | 'running' | 'awaiting_approval' | 'done' | 'error';
}

export const SESSION_TTL_MS = 30 * 60 * 1000;
export const MAX_SESSIONS = 200;
export const MAX_TRANSCRIPT_ENTRIES = 24;
export const MAX_TRANSCRIPT_CHARS = 8000;
const MODES = ['agent', 'plan', 'ask', 'comment'];
const EFFORTS = ['Low', 'High'];

/** The replayed cost of an entry is its whole payload: a tool call carries its arguments too. */
function entrySize(entry: HistoryEntry): number {
  const payload = entry.role === 'assistant' && entry.toolCalls ? JSON.stringify(entry.toolCalls).length : 0;
  return entry.text.length + payload;
}

export function boundTranscript(entries: HistoryEntry[]): HistoryEntry[] {
  let chars = entries.reduce((total, entry) => total + entrySize(entry), 0);
  let start = Math.max(0, entries.length - MAX_TRANSCRIPT_ENTRIES);
  while (start < entries.length && chars > MAX_TRANSCRIPT_CHARS) {
    chars -= entrySize(entries[start]);
    start++;
  }
  // Pruning is contiguous from the head, so a tool answer whose call was dropped can only sit here.
  while (start < entries.length && entries[start].role === 'tool') start++;
  return entries.slice(start);
}

const globalForSessions = globalThis as typeof globalThis & {
  __imaanAgentSessions?: Map<string, AgentSession>;
};
const sessions = globalForSessions.__imaanAgentSessions ??= new Map<string, AgentSession>();

export function validateTurnMode(mode: string): string {
  if (!MODES.includes(mode)) throw new HttpError(400, `unsupported agent mode: ${mode.slice(0, 32)}`);
  return mode;
}

export function createSession(project: string, mode: string, effort: string): AgentSession {
  if (!MODES.includes(mode)) throw new HttpError(400, `unsupported agent mode: ${mode.slice(0, 32)}`);
  if (!EFFORTS.includes(effort)) throw new HttpError(400, `unsupported agent effort: ${effort.slice(0, 32)}`);
  pruneSessions(Date.now());
  if (sessions.size >= MAX_SESSIONS) throw new HttpError(429, 'agent session limit reached', { retryAfterMs: SESSION_TTL_MS, maxSessions: MAX_SESSIONS });
  const session: AgentSession = {
    id: randomUUID(),
    project,
    mode,
    effort,
    events: [],
    nextSeq: 0,
    pendingProposal: null,
    cancelled: false,
    turn: 0,
    steps: 0,
    tokens: 0,
    transcript: [],
    updatedAt: Date.now(),
    status: 'idle',
  };
  sessions.set(session.id, session);
  return session;
}

export function sessionCount(): number {
  return sessions.size;
}

export function pruneSessions(now: number): void {
  const finished: AgentSession[] = [];
  for (const session of sessions.values()) {
    if (!isFinished(session)) continue;
    if (now - session.updatedAt > SESSION_TTL_MS) sessions.delete(session.id);
    else finished.push(session);
  }
  if (sessions.size < MAX_SESSIONS) return;
  finished.sort((a, b) => a.updatedAt - b.updatedAt);
  for (const session of finished) {
    if (sessions.size < MAX_SESSIONS) return;
    sessions.delete(session.id);
  }
}

function isFinished(session: AgentSession): boolean {
  return session.status === 'done' || session.status === 'error';
}

export function getSession(id: string): AgentSession | null {
  return sessions.get(id) ?? null;
}

export function appendEvent(session: AgentSession, event: Omit<AgentEvent, 'seq'>): AgentEvent {
  const withSeq: AgentEvent = { ...event, seq: session.nextSeq++ };
  session.events.push(withSeq);
  session.updatedAt = Date.now();
  return withSeq;
}

export function cancelSession(id: string): void {
  const session = sessions.get(id);
  if (!session) return;
  session.cancelled = true;
  session.turn++;
  if (session.status === 'running' || session.status === 'awaiting_approval' || session.status === 'idle') {
    session.status = 'error';
    session.pendingProposal = null;
    appendEvent(session, { type: 'error', error: 'cancelled' });
    appendEvent(session, { type: 'done' });
  }
}