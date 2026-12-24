import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkGate, runGate, type GateBaseline, type GateResult } from "../scripts/ci-gate.js";

const baseline: GateBaseline = { ciPassRate: 0.8, model: "haiku" };
const cases = (n: number, errors = 0) =>
  Array.from({ length: n }, (_, i) => ({ status: i < errors ? "error" : "ok" }));
const run = (over: Partial<GateResult["summary"]> = {}, n = 10, errors = 0): GateResult => ({
  cases: cases(n, errors),
  summary: { passRate: 0.8, stoppedReason: null, ...over },
});

describe("checkGate", () => {
  it("passes at the baseline", () => {
    const g = checkGate(run(), baseline);
    expect(g.ok).toBe(true);
    expect(g.message).toMatch(/PASS/);
  });
  it("passes exactly at the threshold (baseline - 0.10)", () => {
    expect(checkGate(run({ passRate: 0.7 }), baseline).ok).toBe(true);
  });
  it("fails below the threshold", () => {
    const g = checkGate(run({ passRate: 0.6 }), baseline);
    expect(g.ok).toBe(false);
    expect(g.message).toMatch(/FAIL/);
    expect(g.message).toMatch(/60\.0%/);
  });
  it.each(["budget", "errors", "judge_error", "error", "credit", "auth", "rate_limit", "interrupted"] as const)(
    "fails a partial run (%s) even with a perfect pass rate",
    (reason) => {
      const g = checkGate(run({ passRate: 1, stoppedReason: reason }), baseline);
      expect(g.ok).toBe(false);
      expect(g.message).toContain(reason);
    },
  );
  it("fails when fewer than 10 cases were graded", () => {
    expect(checkGate(run({ passRate: 1 }, 9), baseline).ok).toBe(false);
    const withErrors = checkGate(run({ passRate: 1 }, 10, 2), baseline);
    expect(withErrors.ok).toBe(false);
    expect(withErrors.message).toMatch(/8 of 10/);
  });
  it("fails on malformed input", () => {
    expect(checkGate({} as GateResult, baseline).ok).toBe(false);
    expect(checkGate(run(), { ciPassRate: "x" } as unknown as GateBaseline).ok).toBe(false);
  });
});

describe("runGate", () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-"));
  const resultFile = join(dir, "2026-12-23-ci-haiku.json");
  writeFileSync(resultFile, JSON.stringify(run()));
  it("fails clearly when baseline.json is missing", () => {
    const g = runGate(resultFile, join(dir, "baseline.json"));
    expect(g.ok).toBe(false);
    expect(g.message).toBe("no baseline yet — run Task 10 Step 1 (expected " + join(dir, "baseline.json") + ")");
  });
  it("passes with a baseline file", () => {
    const b = join(dir, "baseline.json");
    writeFileSync(b, JSON.stringify(baseline));
    expect(runGate(resultFile, b).ok).toBe(true);
  });
  it("fails when the result file is missing", () => {
    const g = runGate(join(dir, "nope.json"), join(dir, "baseline.json"));
    expect(g.ok).toBe(false);
    expect(g.message).toMatch(/no result/i);
  });
});
