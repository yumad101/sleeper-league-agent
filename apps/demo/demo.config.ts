import type { ModelKey } from "agent";

/**
 * The model the public demo runs.
 * PROVISIONAL: "haiku" until Task 10 Step 4 picks the demo model from the eval results.
 */
export const DEMO_MODEL: ModelKey = "haiku";

/**
 * Per-request cost guards passed to runAgent.
 * - maxTurns: the evals run the agent default (8); the demo stops at 6 model calls. The longest golden
 *   cases (trade comparisons) need about 3 tool rounds plus the answer.
 * - maxTokens: per response. Kept at the agent default (4000) because adaptive thinking counts toward it
 *   and a cut-off response is wasted spend (the visitor only sees the resting message).
 * Revisit both once Task 10 has turn and token distributions.
 */
export const DEMO_MAX_TURNS = 6;
export const DEMO_MAX_TOKENS = 4000;

/** SDK retries per request (SDK default is 2) and per-request timeout. */
export const DEMO_SDK_MAX_RETRIES = 1;
export const DEMO_SDK_TIMEOUT_MS = 50_000;

/** Whole-run deadline, under the route's maxDuration (120 s). */
export const DEMO_RUN_DEADLINE_MS = 110_000;
