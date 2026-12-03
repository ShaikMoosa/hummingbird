export interface ToolCallProposal {
  name: string;
  args: Record<string, unknown>;
}

export interface TurnProposal {
  text: string;
  toolCalls: ToolCallProposal[];
}

export interface AdapterInput {
  system: string;
  history: { role: 'user' | 'assistant'; text: string }[];
  tools: { name: string; description: string; write: boolean }[];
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

class OpenAiCompatibleAdapter implements ModelAdapter {
  private readonly config: OpenAiConfig;

  constructor(config: OpenAiConfig) {
    this.config = config;
  }

  async proposeTurn(input: AdapterInput): Promise<TurnProposal> {
    const body = {
      model: this.config.model,
      messages: [
        { role: 'system', content: input.system },
        ...input.history.map((m) => ({ role: m.role, content: m.text })),
      ],
      tools: input.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: { type: 'object', properties: {}, additionalProperties: true } },
      })),
      tool_choice: 'auto',
      max_tokens: input.effort === 'High' ? 2048 : 1024,
      temperature: 0,
    };
    let lastStatus = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await fetch(`${this.config.base}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.config.key}` },
        body: JSON.stringify(body),
      });
      lastStatus = response.status;
      if (response.status === 429 || response.status >= 500) {
        await new Promise((resolve) => setTimeout(resolve, 200 * 2 ** attempt));
        continue;
      }
      if (!response.ok) throw new Error(`Model request failed (${response.status})`);
      const data = (await response.json()) as {
        choices?: { message?: { content?: unknown; tool_calls?: { function?: { name?: unknown; arguments?: unknown } }[] } }[];
      };
      const message = data.choices?.[0]?.message ?? {};
      const toolCalls = (message.tool_calls ?? [])
        .map((call) => ({ name: call.function?.name, args: parseArgs(call.function?.arguments) }))
        .filter((call): call is ToolCallProposal => typeof call.name === 'string');
      return { text: typeof message.content === 'string' ? message.content : '', toolCalls };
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
  });
}