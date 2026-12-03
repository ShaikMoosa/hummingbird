import { wholeSpend } from './budgets.ts';
import type { ToolSchema } from './tools.ts';

export interface ToolCallProposal {
  name: string;
  args: Record<string, unknown>;
  callId?: string;
}

/** A call kept in the transcript already carries the id its answer must name. */
export interface TranscriptCall {
  name: string;
  args: Record<string, unknown>;
  callId: string;
}

export interface TurnProposal {
  text: string;
  toolCalls: ToolCallProposal[];
  /** Tokens the provider charged for this call; absent when there is no model to bill. */
  tokens?: number;
}

export type HistoryEntry =
  | { role: 'user' | 'assistant'; text: string; toolCalls?: TranscriptCall[] }
  | { role: 'tool'; text: string; callId: string; toolName?: string };

export interface AdapterInput {
  system: string;
  history: HistoryEntry[];
  /** `parameters` is the schema the tool validator enforces; an adapter must not swap in a permissive one. */
  tools: { name: string; description: string; write: boolean; parameters: ToolSchema }[];
  mode: string;
  effort: string;
}

export interface ModelAdapter {
  proposeTurn(input: AdapterInput): Promise<TurnProposal>;
}

function lastUserText(input: AdapterInput): string {
  for (let i = input.history.length - 1; i >= 0; i--) {
    if (input.history[i].role === 'user') return input.history[i].text;
  }
  return '';
}

export class OfflinePlanner implements ModelAdapter {
  async proposeTurn(input: AdapterInput): Promise<TurnProposal> {
    const last = input.history[input.history.length - 1];
    // Read results are narrated once so an agent turn cannot loop on the same call.
    if (last?.role === 'tool') {
      return { text: `Here is what I found: ${last.text.slice(0, 300)}`, toolCalls: [] };
    }
    const text = lastUserText(input);
    const value = text.match(/change\s+([A-Za-z0-9_]+)\s+to\s+([A-Za-z0-9_.+-]+)/i);
    if (value) {
      return {
        text: `Proposing a value change for ${value[1]}.`,
        toolCalls: [{ name: 'plan_propose', args: { edits: [{ op: 'set_value', ref: value[1], value: value[2] }] } }],
      };
    }
    const rename = text.match(/rename\s+net\s+([A-Za-z0-9_]+)\s+to\s+([A-Za-z0-9_]+)/i);
    if (rename) {
      return {
        text: `Proposing a net rename from ${rename[1]} to ${rename[2]}.`,
        toolCalls: [{ name: 'plan_propose', args: { edits: [{ op: 'rename_net', from: rename[1], to: rename[2] }] } }],
      };
    }
    const board = text.match(/(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*mm/i);
    if (board) {
      return {
        text: 'Proposing a board resize.',
        toolCalls: [{ name: 'plan_propose', args: { edits: [{ op: 'set_board', width: Number(board[1]), height: Number(board[2]) }] } }],
      };
    }
    const add = text.match(/add\s+(?:a\s+)?(resistor|capacitor|led|button)\s+(?:named\s+)?([A-Za-z0-9_]+)/i);
    if (add) {
      const values: Record<string, string> = { resistor: '10k', capacitor: '100nF', led: 'WS2812B-B/T', button: 'SW_Push' };
      return {
        text: `Proposing a new ${add[1]} ${add[2]}.`,
        toolCalls: [{ name: 'plan_propose', args: { edits: [{ op: 'add_component', ref: add[2], value: values[add[1].toLowerCase()] }] } }],
      };
    }
    return { text: 'Reading the current plan.', toolCalls: [{ name: 'plan_read', args: {} }] };
  }
}

interface OpenAiConfig {
  key: string;
  base: string;
  model: string;
  timeoutMs: number;
}

function parseArgs(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string') return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

interface UsageBlock {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  total_tokens?: unknown;
}

/** Providers disagree on which usage fields they fill, so trust the total and otherwise add the parts. */
function chargedTokens(usage: UsageBlock | null | undefined): number {
  const total = wholeSpend(usage?.total_tokens);
  if (total !== null) return total;
  return (wholeSpend(usage?.prompt_tokens) ?? 0) + (wholeSpend(usage?.completion_tokens) ?? 0);
}

class OpenAiCompatibleAdapter implements ModelAdapter {
  private readonly config: OpenAiConfig;

  constructor(config: OpenAiConfig) {
    this.config = config;
  }

  async proposeTurn(input: AdapterInput): Promise<TurnProposal> {
    const messages: Record<string, unknown>[] = [{ role: 'system', content: input.system }];
    for (const entry of input.history) {
      if (entry.role === 'tool') {
        messages.push({ role: 'tool', tool_call_id: entry.callId, content: entry.text });
        continue;
      }
      const message: Record<string, unknown> = { role: entry.role, content: entry.text };
      if (entry.role === 'assistant' && entry.toolCalls?.length) {
        message.tool_calls = entry.toolCalls.map((call) => ({
          id: call.callId,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
        }));
      }
      messages.push(message);
    }
    const body = {
      model: this.config.model,
      messages,
      tools: input.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      })),
      tool_choice: 'auto',
      max_tokens: input.effort === 'High' ? 2048 : 1024,
      temperature: 0,
    };
    let lastStatus = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      let response: Response;
      try {
        response = await fetch(`${this.config.base}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.config.key}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.config.timeoutMs),
        });
      } catch {
        throw new Error('Model request timed out');
      }
      lastStatus = response.status;
      if (response.status === 429 || response.status >= 500) {
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 200 * 2 ** attempt));
        continue;
      }
      if (!response.ok) throw new Error(`Model request failed (${response.status})`);
      let data: {
        choices?: { message?: { content?: unknown; tool_calls?: { id?: unknown; function?: { name?: unknown; arguments?: unknown } }[] } }[];
        usage?: UsageBlock | null;
      };
      try {
        data = (await response.json()) as typeof data;
      } catch {
        throw new Error('Model response could not be parsed');
      }
      const message = data.choices?.[0]?.message ?? {};
      const toolCalls: ToolCallProposal[] = [];
      for (const call of message.tool_calls ?? []) {
        const name = call.function?.name;
        if (typeof name !== 'string') continue;
        toolCalls.push({
          name,
          args: parseArgs(call.function?.arguments),
          callId: typeof call.id === 'string' ? call.id : undefined,
        });
      }
      return { text: typeof message.content === 'string' ? message.content : '', toolCalls, tokens: chargedTokens(data.usage) };
    }
    throw new Error(`Model request failed after retries (${lastStatus})`);
  }
}

export function createAdapter(env: NodeJS.ProcessEnv = process.env): ModelAdapter {
  const provider = (env.IMAAN_PROVIDER ?? '').toLowerCase();
  const key = env.IMAAN_API_KEY;
  if (provider === 'offline' || !key) return new OfflinePlanner();
  return new OpenAiCompatibleAdapter({
    key,
    base: env.IMAAN_BASE_URL ?? 'https://api.openai.com/v1',
    model: env.IMAAN_MODEL ?? 'gpt-4o-mini',
    timeoutMs: Number(env.IMAAN_TIMEOUT_MS) > 0 ? Number(env.IMAAN_TIMEOUT_MS) : 15_000,
  });
}