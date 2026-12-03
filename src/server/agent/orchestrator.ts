import { regenerateSchematic, resolveProject, type ProjectWorkspace } from '../engine.ts';
import { appendAudit } from './audit.ts';
import { createAdapter, type HistoryEntry, type ModelAdapter } from './provider.ts';
import { appendEvent, cancelSession, createSession, getSession, validateTurnMode, type AgentSession } from './sessions.ts';
import {
  applyPlanEdits,
  backupPlan,
  buildPlanProposal,
  executeReadTool,
  executeWriteTool,
  isWrite,
  newProposalId,
  TOOL_SPECS,
  validatePlanEdits,
  validateToolCall,
  type PlanEdit,
} from './tools.ts';

export const MAX_STEPS = 8;

const SYSTEM = [
  'You are Imaan, a PCB design agent for HummingPCB.',
  'Use only the provided tools. Never invent paths, commands, or destructive operations.',
  'Write tools require explicit user approval before they execute.',
].join(' ');

export interface TurnDeps {
  adapter?: ModelAdapter;
  regenerateSchematic?: (project: ProjectWorkspace) => Promise<unknown>;
}

export type ApproveDeps = TurnDeps;

export function redactPaths(message: string): string {
  return message
    .replace(/[A-Za-z]:[\\/][^\s'"]+/g, '[path]')
    .replace(/(?:[\\/][\w.-]+){2,}[\\/]*/g, '[path]');
}

function safeMessage(error: unknown): string {
  return redactPaths(error instanceof Error ? error.message : String(error)).slice(0, 200);
}

function summarize(result: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(result) ?? String(result);
  } catch {
    text = String(result);
  }
  return text.slice(0, 400);
}

function limitError(session: AgentSession): void {
  session.status = 'error';
  appendEvent(session, { type: 'error', error: `turn limit reached after ${MAX_STEPS} turns; start a new chat` });
  appendEvent(session, { type: 'done' });
}

export async function startTurn(sessionId: string, text: string, mode?: string, deps: TurnDeps = {}): Promise<void> {
  const session = getSession(sessionId);
  if (!session) throw new Error('unknown session');
  if (mode !== undefined) session.mode = validateTurnMode(mode);
  if (session.status === 'running' || session.status === 'awaiting_approval') {
    throw new Error('a turn is already in flight');
  }
  session.cancelled = false;
  session.steps = 0;
  const turn = ++session.turn;
  session.status = 'running';
  try {
    await runTurn(session, turn, text, deps);
  } catch (error) {
    if (session.turn !== turn) return;
    session.status = 'error';
    session.pendingProposal = null;
    appendEvent(session, { type: 'error', error: safeMessage(error) });
    appendEvent(session, { type: 'done' });
  }
}

async function runTurn(session: AgentSession, turn: number, text: string, deps: TurnDeps): Promise<void> {
  const stale = () => session.turn !== turn;
  const project = resolveProject(session.project);
  const adapter = deps.adapter ?? createAdapter();
  const history: HistoryEntry[] = [{ role: 'user', text }];
  while (session.steps < MAX_STEPS) {
    const proposal = await adapter.proposeTurn({
      system: SYSTEM,
      history,
      tools: TOOL_SPECS,
      mode: session.mode,
      effort: session.effort,
    });
    session.steps++;
    if (stale()) return;
    if (proposal.text) appendEvent(session, { type: 'message', text: proposal.text });
    if (proposal.toolCalls.length === 0) {
      session.status = 'done';
      appendEvent(session, { type: 'done' });
      return;
    }
    history.push({ role: 'assistant', text: proposal.text, toolCalls: proposal.toolCalls });
    for (const call of proposal.toolCalls) {
      appendEvent(session, { type: 'tool_call', tool: call.name, status: 'running' });
      const validated = validateToolCall(call.name, call.args, session.project);
      if (!validated.ok) {
        appendAudit({ session: session.id, tool: call.name, ok: false, error: validated.error });
        appendEvent(session, { type: 'tool_result', tool: call.name, status: 'error', text: validated.error });
        history.push({ role: 'tool', callId: call.callId, toolName: call.name, text: validated.error });
        continue;
      }
      appendAudit({ session: session.id, tool: call.name, ok: true });
      if (isWrite(call.name)) {
        if (session.mode === 'ask' || session.mode === 'comment') {
          const error = 'write tools are disabled in this mode';
          appendEvent(session, { type: 'tool_result', tool: call.name, status: 'error', text: error });
          history.push({ role: 'tool', callId: call.callId, toolName: call.name, text: error });
          continue;
        }
        const pending = call.name === 'plan_propose'
          ? buildPlanProposal(validated.args.edits as PlanEdit[])
          : {
            id: newProposalId(),
            tool: call.name,
            args: validated.args,
            summary: `${call.name} requires approval`,
          };
        session.pendingProposal = pending;
        session.status = 'awaiting_approval';
        appendEvent(session, { type: 'proposal', proposalId: pending.id, tool: pending.tool, summary: pending.summary });
        appendEvent(session, { type: 'approval_required', proposalId: pending.id, tool: pending.tool });
        return;
      }
      try {
        const result = await executeReadTool(call.name, validated.args, project);
        if (stale()) return;
        const text = summarize(result);
        appendEvent(session, { type: 'tool_result', tool: call.name, status: 'done', text });
        history.push({ role: 'tool', callId: call.callId, toolName: call.name, text });
      } catch (error) {
        if (stale()) return;
        const message = safeMessage(error);
        appendEvent(session, { type: 'tool_result', tool: call.name, status: 'error', text: message });
        history.push({ role: 'tool', callId: call.callId, toolName: call.name, text: message });
      }
    }
  }
  limitError(session);
}

export async function approveProposal(
  sessionId: string,
  proposalId: string,
  approve: boolean,
  deps: ApproveDeps = {},
): Promise<void> {
  const session = getSession(sessionId);
  if (!session) throw new Error('unknown session');
  const pending = session.pendingProposal;
  if (session.status !== 'awaiting_approval' || !pending || pending.id !== proposalId) {
    appendEvent(session, { type: 'error', error: 'no matching pending proposal' });
    return;
  }
  const project = resolveProject(session.project);
  session.pendingProposal = null;
  session.status = 'running';
  appendAudit({ session: session.id, tool: pending.tool, approved: approve });
  if (!approve) {
    appendEvent(session, { type: 'tool_result', tool: pending.tool, status: 'error', text: 'proposal rejected' });
    session.status = 'done';
    appendEvent(session, { type: 'done' });
    return;
  }
  const turn = ++session.turn;
  const stale = () => session.turn !== turn;
  const edits = pending.edits ?? [];
  if (pending.tool === 'plan_propose') {
    const drift = validatePlanEdits(edits, project);
    if (drift) {
      session.status = 'error';
      appendEvent(session, { type: 'tool_result', tool: pending.tool, status: 'error', text: drift });
      appendEvent(session, { type: 'error', error: `proposal no longer valid: ${drift}` });
      appendEvent(session, { type: 'done' });
      return;
    }
  }
  const rollback = pending.tool === 'plan_propose' ? backupPlan(project) : null;
  let failure = '';
  try {
    if (pending.tool === 'plan_propose') {
      applyPlanEdits(edits, project);
      const regenerate = deps.regenerateSchematic ?? regenerateSchematic;
      const result = (await regenerate(project)) as { erc?: { errors?: number } };
      if (stale()) return;
      appendEvent(session, {
        type: 'tool_result',
        tool: 'plan_propose',
        status: 'done',
        text: `Plan applied: ${pending.summary} ${summarize(result)}`,
      });
      const ercErrors = result?.erc?.errors ?? 0;
      if (ercErrors > 0) failure = `ERC reported ${ercErrors} errors after the plan change`;
    } else {
      const result = await executeWriteTool(pending.tool, pending.args ?? {}, project);
      if (stale()) return;
      appendEvent(session, { type: 'tool_result', tool: pending.tool, status: 'done', text: summarize(result) });
    }
  } catch (error) {
    rollback?.();
    failure = safeMessage(error);
    appendEvent(session, { type: 'tool_result', tool: pending.tool, status: 'error', text: failure });
  }
  if (failure) {
    session.status = 'error';
    appendEvent(session, { type: 'error', error: failure });
  } else {
    session.status = 'done';
  }
  appendEvent(session, { type: 'done' });
}

export { cancelSession, createSession, getSession, MAX_SESSIONS, SESSION_TTL_MS, validateTurnMode } from './sessions.ts';
