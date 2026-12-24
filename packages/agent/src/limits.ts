/**
 * Run limits shared by the evals and the public demo, so the measured numbers describe what visitors get.
 * runAgent takes its defaults from here; neither caller overrides them.
 *
 * - maxTurns: model requests per run (6 for both, ruled before any eval results existed).
 * - maxTokens: per response. Adaptive thinking counts toward it.
 * - maxToolCallsPerTurn: tool_use blocks executed per turn; extra blocks get an is_error tool_result.
 * - maxToolResultChars: cap on one serialized tool result sent to the model. 24,000, not 16,000: the
 *   sample league's get_rosters result is 21,869 chars, and a 16,000 cap would cut off a third of the
 *   league's rosters (and with them golden cases such as "who owns X").
 * - contextBudgetTokens: stop (stop reason "context_budget") rather than send a request whose prompt is
 *   estimated above this. Estimate = last prompt (input + cache read + cache write, as reported) + last
 *   output + new tool-result chars / CHARS_PER_TOKEN_ESTIMATE. It keeps requests below the 100K-token
 *   long-context price tier.
 */
export const RUN_LIMITS = {
  maxTurns: 6,
  maxTokens: 4000,
  effort: "medium",
  maxToolCallsPerTurn: 6,
  maxToolResultChars: 24_000,
  contextBudgetTokens: 80_000,
} as const;

/**
 * Chars per token for the context-budget estimate of tool results not yet sent. 3, not the usual 4:
 * tool results are dense JSON (ids, numbers, punctuation) and Haiku 5.5's tokenizer counts the same text
 * as about 30% more tokens (bundled docs, models.md), so 4 would underestimate the next prompt.
 */
export const CHARS_PER_TOKEN_ESTIMATE = 3;
