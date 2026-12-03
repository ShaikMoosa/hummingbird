import { randomUUID } from 'node:crypto';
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
  steps: number;
  tokens: number;
  status: 'idle' | 'running' | 'awaiting_approval' | 'done' | 'error';
}

const globalForSessions = globalThis as typeof globalThis & {
  __imaanAgentSessions?: Map<string, AgentSession>;
};
const sessions = globalForSessions.__imaanAgentSessions ??= new Map<string, AgentSession>();

export function createSession(project: string, mode: string, effort: string): AgentSession {
  const session: AgentSession = {
    id: randomUUID(),
    project,
    mode,
    effort,
    events: [],
    nextSeq: 0,
    pendingProposal: null,
    cancelled: false,
    steps: 0,
    tokens: 0,
    status: 'idle',
  };
  sessions.set(session.id, session);
  return session;
}

export function getSession(id: string): AgentSession | null {
  return sessions.get(id) ?? null;
}

export function appendEvent(session: AgentSession, event: Omit<AgentEvent, 'seq'>): AgentEvent {
  const withSeq: AgentEvent = { ...event, seq: session.nextSeq++ };
  session.events.push(withSeq);
  return withSeq;
}

export function cancelSession(id: string): void {
  const session = sessions.get(id);
  if (!session) return;
  session.cancelled = true;
  if (session.status === 'running' || session.status === 'awaiting_approval' || session.status === 'idle') {
    session.status = 'error';
    session.pendingProposal = null;
    appendEvent(session, { type: 'error', error: 'cancelled' });
    appendEvent(session, { type: 'done' });
  }
}