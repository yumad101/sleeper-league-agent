import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkGate, perTrialPassRates, runGate, type GateBaseline, type GateResult } from "../scripts/ci-gate.js";

const IDS = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
const baseline: GateBaseline = { ciPassRate: 0.8, model: "haiku" };
const run = (over: Partial<GateResult["summary"]> = {}, ids: string[] = IDS, errors = 0, model = "haiku"): GateResult => ({
  model,
  cases: ids.map((id, i) => ({ id, trial: 0, status: i < errors ? "error" : "ok", pass: true })),
  summary: { passRate: 0.8, stoppedReason: null, ...over },
});
const gate = (r: GateResult, b: GateBaseline = baseline) => checkGate(r, b, IDS);

describe("perTrialPassRates", () => {
  it("returns one pass rate per trial, in trial order, ignoring error cases", () => {
    const cs = [
      { id: "a", trial: 0, status: "ok", pass: true },
      { id: "b", trial: 0, status: "ok", pass: false },
      { id: "a", trial: 1, status: "ok", pass: true },
      { id: "b", trial: 1, status: "ok", pass: true },
      { id: "c", trial: 1, status: "error", pass: false },
    ];
    expect(perTrialPassRates({ cases: cs } as GateResult)).toEqual([0.5, 1]);
  });
  it("is empty with no cases", () => {
    expect(perTrialPassRates({ cases: [] } as unknown as GateResult)).toEqual([]);
  });
});

describe("checkGate", () => {
  it("passes at the baseline", () => {
    const g = gate(run());
    expect(g.ok).toBe(true);
    expect(g.message).toMatch(/PASS/);
  });
  it("passes exactly at the threshold (baseline - 0.10)", () => {
    expect(gate(run({ passRate: 0.7 })).ok).toBe(true);
  });
  it("fails below the threshold", () => {
    const g = gate(run({ passRate: 0.6 }));
    expect(g.ok).toBe(false);
    expect(g.message).toMatch(/FAIL/);
    expect(g.message).toMatch(/60\.0%/);
  });
  it.each(["budget", "errors", "judge_error", "credit", "auth", "rate_limit", "interrupted"] as const)(
    "fails a partial run (%s) even with a perfect pass rate",
    (reason) => {
      const g = gate(run({ passRate: 1, stoppedReason: reason }));
      expect(g.ok).toBe(false);
      expect(g.message).toContain(reason);
    },
  );
  it("fails when fewer than 10 cases were graded", () => {
    expect(gate(run({ passRate: 1 }, IDS.slice(0, 9))).ok).toBe(false);
    const withErrors = gate(run({ passRate: 1 }, IDS, 2));
    expect(withErrors.ok).toBe(false);
    expect(withErrors.message).toMatch(/8 of 10/);
  });
  it("fails when the model differs from the baseline model, naming both", () => {
    const g = gate(run({}, IDS, 0, "sonnet"));
    expect(g.ok).toBe(false);
    expect(g.message).toContain("sonnet");
    expect(g.message).toContain("haiku");
  });
  it("fails when case ids do not match ci.txt", () => {
    const g = gate(run({}, [...IDS.slice(0, 9), "zzz"]));
    expect(g.ok).toBe(false);
    expect(g.message).toMatch(/ci\.txt/);
  });
  it("fails a multi-trial run (30 cases) even with a perfect pass rate", () => {
    const three = run({ passRate: 1 }, [...IDS, ...IDS, ...IDS]);
    expect(gate(three).ok).toBe(false);
  });
  it("fails when a trial index other than one run is present", () => {
    const r = run();
    r.cases[0]!.trial = 1;
    expect(gate(r).ok).toBe(false);
  });
  it("fails on malformed input", () => {
    expect(gate({} as GateResult).ok).toBe(false);
    expect(gate(run(), { ciPassRate: "x" } as unknown as GateBaseline).ok).toBe(false);
  });
});

describe("runGate", () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-"));
  const resultFile = join(dir, "ci.json");
  writeFileSync(resultFile, JSON.stringify(run()));
  const b = join(dir, "baseline.json");
  it("fails clearly when baseline.json is missing", () => {
    const g = runGate(resultFile, b, IDS);
    expect(g.ok).toBe(false);
    expect(g.message).toBe("no baseline yet — run Task 10 Step 1 (expected " + b + ")");
  });
  it("passes with a baseline file", () => {
    writeFileSync(b, JSON.stringify(baseline));
    expect(runGate(resultFile, b, IDS).ok).toBe(true);
  });
  it("fails when the exact result path is missing, even if another ci result exists", () => {
    writeFileSync(join(dir, "2026-01-01-ci-haiku.json"), JSON.stringify(run()));
    const g = runGate(join(dir, "nope.json"), b, IDS);
    expect(g.ok).toBe(false);
    expect(g.message).toMatch(/no result/i);
  });
  it("fails when no result path is given", () => {
    expect(runGate(undefined, b, IDS).ok).toBe(false);
  });
});
