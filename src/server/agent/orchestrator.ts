import { regenerateSchematic, resolveProject, type ProjectWorkspace } from '../engine.ts';
import { appendAudit } from './audit.ts';
import { createAdapter } from './provider.ts';
import { appendEvent, cancelSession, createSession, getSession } from './sessions.ts';
import {
  applyPlanEdits,
  buildPlanProposal,
  executeReadTool,
  executeWriteTool,
  isWrite,
  TOOL_SPECS,
  validateToolCall,
  type PlanEdit,
} from './tools.ts';

export const MAX_STEPS = 8;

const SYSTEM = [
  'You are Imaan, a PCB design agent for HummingPCB.',
  'Use only the provided tools. Never invent paths, commands, or destructive operations.',
  'Write tools require explicit user approval before they execute.',
].join(' ');

export interface ApproveDeps {
  regenerateSchematic?: (project: ProjectWorkspace) => Promise<unknown>;
}

function safeMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}

function summarize(result: unknown): string {
  return JSON.stringify(result).slice(0, 400);
}

export async function startTurn(sessionId: string, text: string): Promise<void> {
  const session = getSession(sessionId);
  if (!session) throw new Error(`unknown session: ${sessionId}`);
  if (session.cancelled) return;
  if (session.steps >= MAX_STEPS) {
    session.status = 'error';
    appendEvent(session, { type: 'error', error: 'step limit reached' });
    appendEvent(session, { type: 'done' });
    return;
  }
  session.status = 'running';
  const project = resolveProject(session.project);
  let proposal;
  try {
    proposal = await createAdapter().proposeTurn({
      system: SYSTEM,
      history: [{ role: 'user', text }],
      tools: TOOL_SPECS,
      mode: session.mode,
      effort: session.effort,
    });
  } catch (error) {
    session.status = 'error';
    appendEvent(session, { type: 'error', error: safeMessage(error) });
    appendEvent(session, { type: 'done' });
    return;
  }
  session.steps++;
  if (session.cancelled) {
    session.status = 'error';
    appendEvent(session, { type: 'error', error: 'cancelled' });
    appendEvent(session, { type: 'done' });
    return;
  }
  if (proposal.text) appendEvent(session, { type: 'message', text: proposal.text });
  if (proposal.toolCalls.length === 0) {
    session.status = 'done';
    appendEvent(session, { type: 'done' });
    return;
  }
  for (const call of proposal.toolCalls) {
    appendEvent(session, { type: 'tool_call', tool: call.name, status: 'running' });
    const validated = validateToolCall(call.name, call.args);
    if (!validated.ok) {
      appendAudit({ session: session.id, tool: call.name, ok: false, error: validated.error });
      appendEvent(session, { type: 'tool_result', tool: call.name, status: 'error', text: validated.error });
      continue;
    }
    appendAudit({ session: session.id, tool: call.name, ok: true });
    if (isWrite(call.name)) {
      if (session.mode === 'ask' || session.mode === 'comment') {
        appendEvent(session, { type: 'tool_result', tool: call.name, status: 'error', text: 'write tools are disabled in this mode' });
        continue;
      }
      const pending = call.name === 'plan_propose'
        ? buildPlanProposal(validated.args.edits as PlanEdit[], project)
        : {
          id: `prop-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          tool: call.name,
          args: validated.args,
          summary: `${call.name} requires approval`,
        };
      session.pendingProposal = pending;
      session.status = 'awaiting_approval';
      appendEvent(session, { type: 'proposal', proposalId: pending.id, tool: pending.tool, summary: pending.summary });
      appendEvent(session, { type: 'approval_required', proposalId: pending.id });
      return;
    }
    try {
      const result = await executeReadTool(call.name, validated.args, project);
      appendEvent(session, { type: 'tool_result', tool: call.name, status: 'done', text: summarize(result) });
    } catch (error) {
      appendEvent(session, { type: 'tool_result', tool: call.name, status: 'error', text: safeMessage(error) });
    }
  }
  session.status = 'done';
  appendEvent(session, { type: 'done' });
}

export async function approveProposal(
  sessionId: string,
  proposalId: string,
  approve: boolean,
  deps: ApproveDeps = {},
): Promise<void> {
  const session = getSession(sessionId);
  if (!session) throw new Error(`unknown session: ${sessionId}`);
  const pending = session.pendingProposal;
  if (session.status !== 'awaiting_approval' || !pending || pending.id !== proposalId) {
    appendEvent(session, { type: 'error', error: 'no matching pending proposal' });
    return;
  }
  const project = resolveProject(session.project);
  session.pendingProposal = null;
  appendAudit({ session: session.id, tool: pending.tool, approved: approve });
  if (!approve) {
    appendEvent(session, { type: 'tool_result', tool: pending.tool, status: 'error', text: 'proposal rejected' });
    session.status = 'done';
    appendEvent(session, { type: 'done' });
    return;
  }
  try {
    if (pending.tool === 'plan_propose') {
      applyPlanEdits(pending.edits ?? [], project);
      const regenerate = deps.regenerateSchematic ?? regenerateSchematic;
      await regenerate(project);
      appendEvent(session, { type: 'tool_result', tool: 'plan_propose', status: 'done', text: `Plan applied: ${pending.summary}` });
    } else {
      const result = await executeWriteTool(pending.tool, pending.args ?? {}, project);
      appendEvent(session, { type: 'tool_result', tool: pending.tool, status: 'done', text: summarize(result) });
    }
  } catch (error) {
    appendEvent(session, { type: 'tool_result', tool: pending.tool, status: 'error', text: safeMessage(error) });
  }
  session.status = 'done';
  appendEvent(session, { type: 'done' });
}

export { cancelSession, createSession, getSession };