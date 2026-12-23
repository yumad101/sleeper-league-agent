export const MODELS = {
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-5",
  opus: "claude-opus-5-5",
} as const;

export type ModelKey = keyof typeof MODELS;

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * Prices in USD per million tokens.
 *
 * Source: the claude-api skill's bundled docs, shared/models.md and
 * shared/prompt-caching.md (bundled docs dated 2026-11-03; checked 2026-12-23).
 * The live pricing page was not consulted; update from it before quoting numbers publicly.
 *
 * - input/output: haiku 0.10/0.50 (prompts of 100K tokens or fewer), sonnet 2/10, opus 4/20.
 * - cacheRead: sonnet 0.10 and opus 0.20 are listed explicitly (0.05x input).
 *   Haiku 5.5 is documented in shared/model-migration.md (Haiku 5.5 section): "cache reads are 0.1x the
 *   input rate, 5-minute cache writes 1.25x", so 0.01 read and 0.125 write.
 * - cacheWrite: 5-minute TTL is 1.25x input (prompt-caching.md "Economics"): 0.125 / 2.50 / 5.00.
 */
export const PRICES: Record<ModelKey, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  haiku: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  sonnet: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  opus: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
};

/** Maps a served model id back to our key, or undefined when it is not one of ours. */
export function modelKeyFor(id: string | null | undefined): ModelKey | undefined {
  return (Object.keys(MODELS) as ModelKey[]).find((k) => MODELS[k] === id);
}

export function costUsd(model: ModelKey, u: Usage): number {
  const p = PRICES[model];
  return (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1_000_000;
}
