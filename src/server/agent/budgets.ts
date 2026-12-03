export interface TurnBudgets {
  turnTokens: number;
  sessionTokens: number;
  turnMs: number;
}

export interface Spend {
  turnTokens: number;
  sessionTokens: number;
  elapsedMs: number;
}

export type BudgetCause = 'turn-tokens' | 'session-tokens' | 'time';

export const DEFAULT_BUDGETS: TurnBudgets = {
  turnTokens: 40_000,
  sessionTokens: 200_000,
  turnMs: 300_000,
};

/**
 * A usable limit is a whole number above zero. Flooring happens before the comparison so `0.5` cannot
 * become `0`, which would end every turn of every session before the model is asked.
 */
function positiveInt(raw: string | undefined, fallback: number): number {
  const value = Math.floor(Number(raw));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Spend arrives from a provider, so only a positive whole number counts; anything else is unknown, not free. */
export function wholeSpend(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}

export function readBudgets(env: NodeJS.ProcessEnv = process.env): TurnBudgets {
  return {
    turnTokens: positiveInt(env.IMAAN_MAX_TURN_TOKENS, DEFAULT_BUDGETS.turnTokens),
    sessionTokens: positiveInt(env.IMAAN_MAX_SESSION_TOKENS, DEFAULT_BUDGETS.sessionTokens),
    turnMs: positiveInt(env.IMAAN_MAX_TURN_MS, DEFAULT_BUDGETS.turnMs),
  };
}

/** Spend is counted between steps; a model call already in flight cannot be preempted. */
export function overBudget(spend: Spend, budgets: TurnBudgets): BudgetCause | null {
  if (spend.turnTokens >= budgets.turnTokens) return 'turn-tokens';
  if (spend.sessionTokens >= budgets.sessionTokens) return 'session-tokens';
  if (spend.elapsedMs >= budgets.turnMs) return 'time';
  return null;
}
