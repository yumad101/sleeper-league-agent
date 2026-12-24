import type { ModelKey } from "agent";

/**
 * The model the public demo runs.
 * Chosen by the Step 4 rule in evals/results/latest.md ("Demo model"): the cheapest model whose pass rate is
 * within 5 points of the best. On the 2026-12-24 runs that is haiku (95.3% after the prompt change, the best
 * measured rate).
 *
 * Changing it means re-running the cost numbers: test/cost.test.ts asserts that the worst-case cost of
 * one request (lib/cost.ts, from RUN_LIMITS and PRICES) is at most MAX_COST_PER_REQUEST_USD. A switch to
 * sonnet or opus fails that test until the run limits or this cap change on purpose.
 *
 * Turn, token, fan-out, result-size and context limits are not set here: they are RUN_LIMITS in
 * packages/agent, shared with the evals.
 */
export const DEMO_MODEL: ModelKey = "haiku";

/** Ceiling for the worst-case cost of one visitor request (checked by test/cost.test.ts). */
export const MAX_COST_PER_REQUEST_USD = 0.1;

/** SDK retries per request (SDK default is 2) and per-request timeout. */
export const DEMO_SDK_MAX_RETRIES = 1;
export const DEMO_SDK_TIMEOUT_MS = 50_000;

/** Whole-request deadline, measured from handler entry, under the route's maxDuration (120 s). */
export const DEMO_REQUEST_DEADLINE_MS = 110_000;
/** Budget for all league checks (Sleeper calls) before the model runs. */
export const LEAGUE_RESOLVE_BUDGET_MS = 20_000;

/** Per-instance cap on model runs, all visitors together. Best-effort, like the per-IP limit. */
export const GLOBAL_RUNS_PER_HOUR = 60;
