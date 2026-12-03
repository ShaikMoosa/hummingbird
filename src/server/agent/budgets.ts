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

export type BudgetCause = 'tokens' | 'time';

export const DEFAULT_BUDGETS: TurnBudgets = {
  turnTokens: 40_000,
  sessionTokens: 200_000,
  turnMs: 300_000,
};

/** A zero or unusable override would end every turn before the model is asked, so the default stands. */
function positiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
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
  if (spend.turnTokens >= budgets.turnTokens || spend.sessionTokens >= budgets.sessionTokens) return 'tokens';
  if (spend.elapsedMs >= budgets.turnMs) return 'time';
  return null;
}
