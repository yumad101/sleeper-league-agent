import { CHARS_PER_TOKEN_ESTIMATE, RUN_LIMITS, ratesFor, type ModelKey } from "agent";

/**
 * Lowest chars-per-token we assume for tool results when bounding a prompt. runAgent estimates new tool
 * results at CHARS_PER_TOKEN_ESTIMATE (3); if real JSON tokenizes as densely as 2.5 chars per token, a
 * prompt can overshoot the context budget by the difference, for at most one turn's results.
 */
export const WORST_CHARS_PER_TOKEN = 2.5;

type Limits = { maxTurns: number; maxTokens: number; maxToolCallsPerTurn: number; maxToolResultChars: number; contextBudgetTokens: number };

/** The largest prompt (tokens) any single request can carry under these limits. */
export function promptBoundTokens(limits: Limits = RUN_LIMITS): number {
  const newChars = limits.maxToolCallsPerTurn * limits.maxToolResultChars;
  const overshoot = newChars / WORST_CHARS_PER_TOKEN - newChars / CHARS_PER_TOKEN_ESTIMATE;
  return Math.ceil(limits.contextBudgetTokens + overshoot);
}

/**
 * Worst-case USD for one visitor request: every turn sends a prompt at the bound, priced at the dearer
 * of the input and cache-write rates from PRICES (on the long-context card if the bound is above its threshold),
 * and returns maxTokens of output. Sonnet and opus requests may also run a server-side fallback attempt,
 * so they count twice.
 */
export function worstCaseCostUsd(model: ModelKey, limits: Limits = RUN_LIMITS): number {
  const prompt = promptBoundTokens(limits);
  const rates = ratesFor(model, { input: prompt, output: 0, cacheRead: 0, cacheWrite: 0 });
  const perRequest = (prompt * Math.max(rates.input, rates.cacheWrite) + limits.maxTokens * rates.output) / 1_000_000;
  const attempts = model === "haiku" ? 1 : 2;
  return limits.maxTurns * perRequest * attempts;
}
