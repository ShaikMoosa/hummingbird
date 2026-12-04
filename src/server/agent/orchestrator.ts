import { regenerateSchematic, resolveProject, type ProjectWorkspace } from '../engine.ts';
import { redactPaths } from '../errors.ts';
import { withProjectLock } from '../locks.ts';
import { appendAudit } from './audit.ts';
import { overBudget, readBudgets, wholeSpend, type BudgetCause, type Spend, type TurnBudgets } from './budgets.ts';
import {
  createAdapter,
  type HistoryEntry,
  type ModelAdapter,
  type TranscriptCall,
} from './provider.ts';
import {
  appendEvent,
  boundTranscript,
  cancelSession,
  createSession,
  getSession,
  validateTurnMode,
  type AgentSession,
  type PendingProposal,
} from './sessions.ts';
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
/** Model and user text can be long; the remembered transcript is not. */
export const MAX_HISTORY_TEXT = 1_200;
/** A replayed call must fit in the transcript budget on its own, or it would evict the turns around it. */
const MAX_CALL_ARGS_CHARS = 2_000;
const MAX_CALL_NAME_CHARS = 64;
const MAX_PROVIDER_ID_CHARS = 32;

const SYSTEM = [
  'You are Imaan, a PCB design agent for HummingPCB.',
  'Use only the provided tools. Never invent paths, commands, or destructive operations.',
  'Write tools require explicit user approval before they execute.',
].join(' ');

export interface TurnDeps {
  adapter?: ModelAdapter;
  regenerateSchematic?: (project: ProjectWorkspace) => Promise<unknown>;
  budgets?: TurnBudgets;
}

/** An approval runs a write the user already agreed to, so it is not a place to renegotiate model spend. */
export type ApproveDeps = Pick<TurnDeps, 'regenerateSchematic'>;

export { redactPaths };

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

function stopTurn(session: AgentSession, reason: string): void {
  session.status = 'error';
  appendEvent(session, { type: 'error', error: reason });
  appendEvent(session, { type: 'done' });
}

/** Names the budget that ended the turn: the user needs to know which limit to raise, and tokens are not dollars. */
function stopReason(cause: BudgetCause, spend: Spend, budgets: TurnBudgets): string {
  if (cause === 'time') {
    return `time limit reached: this turn ran ${spend.elapsedMs} ms against a ${budgets.turnMs} ms budget; start a new chat`;
  }
  const perTurn = cause === 'turn-tokens';
  const spent = perTurn ? spend.turnTokens : spend.sessionTokens;
  const limit = perTurn ? budgets.turnTokens : budgets.sessionTokens;
  return `token limit reached: ${perTurn ? 'this turn' : 'this session'} used ${spent} of its ${limit}-token budget; start a new chat`;
}

function limitError(session: AgentSession): void {
  stopTurn(session, `turn limit reached after ${MAX_STEPS} steps; start a new chat`);
}

export async function startTurn(sessionId: string, text: string, mode?: string, deps: TurnDeps = {}): Promise<void> {
  const session = getSession(sessionId);
  if (!session) throw new Error('unknown session');
  if (mode !== undefined) session.mode = validateTurnMode(mode);
  if (session.status === 'running' || session.status === 'awaiting_approval') {
    throw new Error('a turn is already in flight');
  }
  const budgets = deps.budgets ?? readBudgets();
  // Nothing the model would say next is worth paying for, so the turn ends before a request is made.
  if (session.tokens >= budgets.sessionTokens) {
    stopTurn(session, stopReason('session-tokens', { turnTokens: 0, sessionTokens: session.tokens, elapsedMs: 0 }, budgets));
    return;
  }
  session.cancelled = false;
  session.steps = 0;
  const turn = ++session.turn;
  session.status = 'running';
  try {
    await runTurn(session, turn, text, deps, budgets);
  } catch (error) {
    if (session.turn !== turn) return;
    session.status = 'error';
    session.pendingProposal = null;
    appendEvent(session, { type: 'error', error: safeMessage(error) });
    appendEvent(session, { type: 'done' });
  }
}

function clip(text: string): string {
  return text.length <= MAX_HISTORY_TEXT ? text : text.slice(0, MAX_HISTORY_TEXT);
}

/** A provider rejects an assistant call it never let the model answer, and a tool answer with no call to answer. */
function answeredTranscript(entries: HistoryEntry[]): HistoryEntry[] {
  const issued = new Set(
    entries.flatMap((entry) => (entry.role === 'assistant' ? (entry.toolCalls ?? []).map((call) => call.callId) : [])),
  );
  const answered = new Set(
    entries.flatMap((entry) => (entry.role === 'tool' && issued.has(entry.callId) ? [entry.callId] : [])),
  );
  return entries
    .filter((entry) => entry.role !== 'tool' || answered.has(entry.callId))
    .map((entry) => {
      if (entry.role !== 'assistant' || !entry.toolCalls?.length) return entry;
      const kept = entry.toolCalls.filter((call) => answered.has(call.callId));
      return { ...entry, toolCalls: kept.length ? kept : undefined };
    })
    .filter((entry) => entry.role !== 'assistant' || entry.text || entry.toolCalls?.length);
}

function rememberOutcome(session: AgentSession, pending: PendingProposal, text: string): void {
  session.transcript = boundTranscript(session.transcript.concat({
    role: 'tool',
    callId: pending.callId,
    toolName: pending.tool,
    text: clip(text),
  }));
}

/** Providers number calls per request, so their ids collide across turns; the transcript owns the id and keeps theirs as a suffix. */
function mintCallId(turn: number, seq: number, providerId: string | undefined): string {
  return providerId
    ? `call-${turn}-${seq}:${providerId.slice(0, MAX_PROVIDER_ID_CHARS)}`
    : `call-${turn}-${seq}`;
}

/** The replayed copy of a call. The arguments the tool runs on are never rewritten, only the ones the model is shown again. */
function transcriptCall(call: TranscriptCall): TranscriptCall {
  const json = JSON.stringify(call.args);
  if (json !== undefined && json.length <= MAX_CALL_ARGS_CHARS) return call;
  return { ...call, args: { clipped: (json ?? String(call.args)).slice(0, MAX_CALL_ARGS_CHARS) } };
}

async function runTurn(session: AgentSession, turn: number, text: string, deps: TurnDeps, budgets: TurnBudgets): Promise<void> {
  const stale = () => session.turn !== turn;
  const startedAt = Date.now();
  let turnTokens = 0;
  const project = resolveProject(session.project);
  const adapter = deps.adapter ?? createAdapter();
  const history: HistoryEntry[] = answeredTranscript(session.transcript).concat({ role: 'user', text: clip(text) });
  try {
    while (session.steps < MAX_STEPS) {
      const proposal = await adapter.proposeTurn({
        system: SYSTEM,
        history,
        tools: TOOL_SPECS,
        mode: session.mode,
        effort: session.effort,
      });
      const spent = wholeSpend(proposal.tokens) ?? 0;
      turnTokens += spent;
      // A superseded call was charged all the same, or Stop would be the way around the session budget.
      session.tokens += spent;
      if (stale()) return;
      session.steps++;
      if (proposal.text) appendEvent(session, { type: 'message', text: proposal.text });
      // Every carried call needs an id the answer can name, and it has to be unique inside this session.
      const calls: TranscriptCall[] = proposal.toolCalls.map((call, index) => ({
        ...call,
        name: call.name.slice(0, MAX_CALL_NAME_CHARS),
        callId: mintCallId(turn, index + 1, call.callId),
      }));
      history.push({ role: 'assistant', text: clip(proposal.text), toolCalls: calls.map(transcriptCall) });
      if (calls.length === 0) {
        session.status = 'done';
        appendEvent(session, { type: 'done' });
        return;
      }
      const spend: Spend = { turnTokens, sessionTokens: session.tokens, elapsedMs: Date.now() - startedAt };
      const cause = overBudget(spend, budgets);
      // What the model already said is paid for and stays; running these calls would only buy another turn.
      if (cause) {
        stopTurn(session, stopReason(cause, spend, budgets));
        return;
      }
      for (const call of calls) {
        appendEvent(session, { type: 'tool_call', tool: call.name, status: 'running' });
        const validated = validateToolCall(call.name, call.args, session.project);
        if (!validated.ok) {
          appendAudit({ session: session.id, tool: call.name, ok: false, error: validated.error });
          appendEvent(session, { type: 'tool_result', tool: call.name, status: 'error', text: validated.error });
          history.push({ role: 'tool', callId: call.callId, toolName: call.name, text: clip(validated.error) });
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
          const pending: PendingProposal = call.name === 'plan_propose'
            ? { ...buildPlanProposal(validated.args.edits as PlanEdit[]), callId: call.callId }
            : {
              id: newProposalId(),
              tool: call.name,
              callId: call.callId,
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
  } finally {
    // A superseded turn must not rewrite the transcript the replacement turn is reading.
    if (!stale()) session.transcript = boundTranscript(history);
  }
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
  session.pendingProposal = null;
  session.status = 'running';
  const turn = ++session.turn;
  const stale = () => session.turn !== turn;
  try {
    const project = resolveProject(session.project);
    appendAudit({ session: session.id, tool: pending.tool, approved: approve });
    if (!approve) {
      appendEvent(session, { type: 'tool_result', tool: pending.tool, status: 'error', text: 'proposal rejected' });
      rememberOutcome(session, pending, 'proposal rejected');
      session.status = 'done';
      appendEvent(session, { type: 'done' });
      return;
    }
    // Re-validate, apply, regenerate and roll back as one step, so no other approval, regeneration or
    // build can write the plan or its artifacts in between (and a rollback cannot erase their work).
    await withProjectLock(project.id, () => applyApproved(session, pending, project, deps, stale));
  } catch (error) {
    // Whatever throws on the way (an unreadable plan, a failed audit write) must end the turn with an error
    // rather than leave the session 'running', where every later turn would be refused as in flight.
    const message = safeMessage(error);
    appendEvent(session, { type: 'tool_result', tool: pending.tool, status: 'error', text: message });
    if (stale()) return;
    rememberOutcome(session, pending, message);
    session.status = 'error';
    appendEvent(session, { type: 'error', error: message });
    appendEvent(session, { type: 'done' });
  }
}

/**
 * Runs an approved write. If the user pressed Stop while it ran (`stale()`), the write has still happened,
 * so its outcome is still streamed to the browser as a `tool_result`. It is not added to the transcript: a
 * newer turn owns that, and a tool result for a call that turn never made is one providers reject. The
 * model's next turn sees the change by reading the plan. The session status stays as the cancellation set
 * it. A plan change that fails is restored either way.
 */
async function applyApproved(
  session: AgentSession,
  pending: PendingProposal,
  project: ProjectWorkspace,
  deps: ApproveDeps,
  stale: () => boolean,
): Promise<void> {
  const edits = pending.edits ?? [];
  if (pending.tool === 'plan_propose') {
    const drift = validatePlanEdits(edits, project);
    if (drift) {
      session.status = 'error';
      appendEvent(session, { type: 'tool_result', tool: pending.tool, status: 'error', text: drift });
      rememberOutcome(session, pending, drift);
      appendEvent(session, { type: 'error', error: `proposal no longer valid: ${drift}` });
      appendEvent(session, { type: 'done' });
      return;
    }
  }
  const restore = pending.tool === 'plan_propose' ? backupPlan(project) : null;
  let failure = '';
  let outcome = '';
  try {
    if (pending.tool === 'plan_propose') {
      applyPlanEdits(edits, project);
      const regenerate = deps.regenerateSchematic ?? regenerateSchematic;
      const result = (await regenerate(project)) as { erc?: { errors?: number } };
      outcome = `Plan applied: ${pending.summary} ${summarize(result)}`;
      const ercErrors = result?.erc?.errors ?? 0;
      if (ercErrors > 0) {
        failure = `ERC reported ${ercErrors} errors after the plan change`;
        outcome = `${outcome} ${failure}`;
      }
    } else {
      const result = await executeWriteTool(pending.tool, pending.args ?? {}, project);
      outcome = summarize(result);
    }
  } catch (error) {
    // The plan was already mutated by this approval, so it is restored even if nobody is listening any more.
    restore?.();
    throw error;
  }
  if (stale()) {
    appendEvent(session, {
      type: 'tool_result',
      tool: pending.tool,
      status: 'done',
      text: `Applied after the turn was stopped: ${outcome}`,
    });
    return;
  }
  appendEvent(session, { type: 'tool_result', tool: pending.tool, status: 'done', text: outcome });
  rememberOutcome(session, pending, outcome);
  if (failure) {
    session.status = 'error';
    appendEvent(session, { type: 'error', error: failure });
  } else {
    session.status = 'done';
  }
  appendEvent(session, { type: 'done' });
}

export {
  cancelSession,
  createSession,
  getSession,
  MAX_SESSIONS,
  SESSION_TTL_MS,
  validateTurnMode,
} from './sessions.ts';
