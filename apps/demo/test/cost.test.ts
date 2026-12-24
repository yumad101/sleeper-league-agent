import { CHARS_PER_TOKEN_ESTIMATE, RUN_LIMITS } from "agent";
import { describe, expect, it } from "vitest";
import { DEMO_MODEL, MAX_COST_PER_REQUEST_USD } from "../demo.config";
import { promptBoundTokens, worstCaseCostUsd } from "../lib/cost";

describe("worst-case cost per request", () => {
  it(`the demo model stays at or under MAX_COST_PER_REQUEST_USD with RUN_LIMITS (re-run this when DEMO_MODEL changes)`, () => {
    expect(CHARS_PER_TOKEN_ESTIMATE).toBe(3); // lib/cost.ts assumes runAgent's estimate
    const cost = worstCaseCostUsd(DEMO_MODEL);
    expect(cost).toBeLessThanOrEqual(MAX_COST_PER_REQUEST_USD);
  });

  it("the prompt bound stays under Haiku's 100K long-context tier", () => {
    expect(promptBoundTokens()).toBe(89_600);
    expect(worstCaseCostUsd("haiku")).toBeCloseTo((6 * (89_600 * 0.125 + 4000 * 0.5)) / 1e6, 10); // $0.0792
  });

  it("sonnet or opus would fail the cap under the same limits", () => {
    expect(worstCaseCostUsd("sonnet")).toBeGreaterThan(MAX_COST_PER_REQUEST_USD);
    expect(worstCaseCostUsd("opus")).toBeGreaterThan(MAX_COST_PER_REQUEST_USD);
  });

  it("a bound over 100K is priced on the long-context card", () => {
    const big = { ...RUN_LIMITS, contextBudgetTokens: 200_000 };
    expect(worstCaseCostUsd("haiku", big)).toBeCloseTo((6 * (209_600 * 0.625 + 4000 * 2.5)) / 1e6, 10);
  });
});
