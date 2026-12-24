export const MODELS = {
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-6",
  opus: "claude-opus-5-6",
} as const;

export type ModelKey = keyof typeof MODELS;

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface Rates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * Prices in USD per million tokens.
 *
 * Source: the Sonnet 5.6 and Opus 5.6 overview pages (platform.claude.com/docs/en/models/sonnet-5-6/overview and
 * .../opus-5-6/overview), checked 2026-12-24: prices are unchanged from 5.5 and neither lists a long-context tier.
 * Haiku 5.5 and the cache multipliers come from the claude-api skill's bundled docs, shared/models.md,
 * shared/model-migration.md and shared/prompt-caching.md (dated 2026-11-03; checked 2026-12-23).
 * The live pricing page was not consulted; update from it before quoting numbers publicly.
 *
 * - input/output: haiku 0.10/0.50 (prompts of 100K tokens or fewer), sonnet 2/10, opus 4/20.
 * - cacheRead: sonnet 0.10 and opus 0.20 are listed explicitly (0.05x input).
 *   Haiku 5.5 is documented in shared/model-migration.md (Haiku 5.5 section): "cache reads are 0.1x the
 *   input rate, 5-minute cache writes 1.25x", so 0.01 read and 0.125 write.
 * - cacheWrite: 5-minute TTL is 1.25x input (prompt-caching.md "Economics"): 0.125 / 2.50 / 5.00.
 * - longContext: Haiku 5.5 has a second rate card for prompts above 100K tokens: 0.50 in / 2.50 out
 *   (models.md, model-migration.md), with the same cache multipliers: 0.05 read, 0.625 write.
 *   Sonnet 5.6 and Opus 5.6 document no long-context tier (1M context at their listed prices), so they
 *   stay flat. None is invented here.
 */
export const PRICES: Record<ModelKey, Rates & { longContext?: Rates & { above: number } }> = {
  haiku: {
    input: 0.1,
    output: 0.5,
    cacheRead: 0.01,
    cacheWrite: 0.125,
    longContext: { above: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 },
  },
  sonnet: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  opus: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
};

/** Maps a served model id back to our key, or undefined when it is not one of ours. */
export function modelKeyFor(id: string | null | undefined): ModelKey | undefined {
  return (Object.keys(MODELS) as ModelKey[]).find((k) => MODELS[k] === id);
}

/** The rates for one request's usage: the long-context card when its prompt (input + cache) is above the threshold. */
export function ratesFor(model: ModelKey, u: Usage): Rates {
  const p = PRICES[model];
  const prompt = u.input + u.cacheRead + u.cacheWrite;
  return p.longContext && prompt > p.longContext.above ? p.longContext : p;
}

/** Cost of ONE request's usage (the tier depends on that request's prompt, so don't pass summed usage). */
export function costUsd(model: ModelKey, u: Usage): number {
  const p = ratesFor(model, u);
  return (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1_000_000;
}
