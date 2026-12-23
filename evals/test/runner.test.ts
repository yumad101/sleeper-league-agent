import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentEvent, ModelKey, RunOpts, RunResult } from "agent";
import type { GoldenCase } from "../src/schema.js";
import type { JudgeClient } from "../src/graders.js";
import { percentile, renderLatest, summarize, type EvalReport } from "../src/report.js";
import { runEvals } from "../src/run-evals.js";
import { caseOf, resultOf } from "./helpers.js";

const judge: JudgeClient = {
  beta: {
    messages: {
      async create() {
        return {
          content: [{ type: "text", text: JSON.stringify({ perRubric: [true, true], declined: false, reason: "ok" }), citations: null }],
          stop_reason: "end_turn",
          model: "claude-sonnet-5-5",
          usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, iterations: null },
        } as never;
      },
    },
  },
};

const cases: GoldenCase[] = [1, 2, 3, 4, 5].map((n) =>
  caseOf({ id: `c${n}`, category: n % 2 ? "lookup" : "waiver", expect: { tools: [] } }),
);
const dir = () => mkdtempSync(join(tmpdir(), "evals-"));
const base = (resultsDir: string, over: object = {}) => ({
  models: ["haiku" as ModelKey],
  trials: 1,
  budget: 1,
  label: "t",
  concurrency: 1,
  resultsDir,
  cases,
  date: "2026-12-23",
  ...over,
});
const agent = { beta: { messages: { create: async () => { throw new Error("unused"); } } } } as never;

describe("runner", () => {
  it("stops before budget", async () => {
    const out = dir();
    const runAgent = async (): Promise<RunResult> => resultOf({ answer: "ok", costUsd: 0.4 });
    const reports = await runEvals(base(out), { runAgent, agentClient: agent, judgeClient: judge });
    const rep = reports[0]!;
    expect(rep.cases).toHaveLength(2);
    expect(rep.summary.stoppedForBudget).toBe(true);
    expect(rep.summary.stoppedReason).toBe("budget");
    expect(rep.summary.totalCostUsd).toBeCloseTo(0.8, 6);
    expect(readdirSync(out)).toContain("2026-12-23-t-haiku.json");
    expect(readdirSync(out)).toContain("latest.md");
    expect(JSON.parse(readFileSync(join(out, "2026-12-23-t-haiku.json"), "utf8")).cases).toHaveLength(2);
  });

  it("holds the budget under concurrency by reserving the estimate", async () => {
    const out = dir();
    let started = 0;
    const runAgent = async (): Promise<RunResult> => {
      started++;
      await new Promise((r) => setTimeout(r, 5));
      return resultOf({ answer: "ok", costUsd: 0.4 });
    };
    // default estimate 0.5: two reservations fit in $1, a third would not
    const reports = await runEvals(base(out, { concurrency: 4 }), { runAgent, agentClient: agent, judgeClient: judge });
    expect(started).toBeLessThanOrEqual(2);
    expect(reports[0]!.summary.stoppedReason).toBe("budget");
  });

  it("stops cleanly on a credit error and still writes the report", async () => {
    const out = dir();
    let n = 0;
    const runAgent = async (o: RunOpts): Promise<RunResult> => {
      n++;
      if (n === 2) {
        o.onEvent?.({ type: "error", kind: "credit", message: "spend limit" } satisfies AgentEvent);
        return resultOf({ stopReason: "credit" });
      }
      return resultOf({ answer: "ok", costUsd: 0.01 });
    };
    const reports = await runEvals(base(out, { budget: 50 }), { runAgent, agentClient: agent, judgeClient: judge });
    expect(reports[0]!.cases).toHaveLength(1);
    expect(reports[0]!.summary.stoppedReason).toBe("credit");
    expect(reports[0]!.summary.stoppedForBudget).toBe(false);
    expect(readdirSync(out)).toContain("2026-12-23-t-haiku.json");
  });

  it("stops on an authentication error with a partial report", async () => {
    const out = dir();
    const runAgent = async (o: RunOpts): Promise<RunResult> => {
      o.onEvent?.({ type: "error", kind: "api", message: '401 {"type":"error","error":{"type":"authentication_error"}}' });
      return resultOf({ stopReason: "api_error" });
    };
    const reports = await runEvals(base(out, { budget: 50 }), { runAgent, agentClient: agent, judgeClient: judge });
    expect(reports[0]!.cases).toHaveLength(0);
    expect(reports[0]!.summary.stoppedReason).toBe("auth");
    expect(readdirSync(out)).toContain("2026-12-23-t-haiku.json");
  });

  it("passes the golden ctx to runAgent and grades pass = tools && grounding && judge", async () => {
    const out = dir();
    const seen: RunOpts[] = [];
    const runAgent = async (o: RunOpts): Promise<RunResult> => {
      seen.push(o);
      return resultOf({ answer: "ok" });
    };
    const reports = await runEvals(base(out, { budget: 50, cases: [cases[0]!] }), { runAgent, agentClient: agent, judgeClient: judge });
    expect(seen[0]!.rosterId).toBe(1);
    expect(seen[0]!.ctx).toMatchObject({ week: 10, sport: "nba", season: "2026", leagueId: "900000000000000001" });
    expect(reports[0]!.cases[0]).toMatchObject({ id: "c1", pass: true, trial: 0 });
  });
});

describe("report", () => {
  it("p95 computed over all cases", () => {
    const xs = Array.from({ length: 20 }, (_, i) => (i + 1) * 100);
    expect(percentile(xs, 95)).toBe(1900);
    expect(percentile(xs, 50)).toBe(1000);
    expect(percentile([], 95)).toBe(0);
    const mk = (id: string, trial: number, latencyMs: number) => ({
      id, category: "lookup", trial, pass: true, latencyMs, costUsd: 0.1, fallbackRan: false,
      tools: { pass: true, missing: [], forbiddenUsed: [], argMismatches: [], missingAny: false },
      grounding: { pass: true, ungrounded: [] },
      judge: { pass: true, perRubric: [true], reason: "", costUsd: 0 },
    });
    const s = summarize([mk("a", 0, 100), mk("b", 0, 200), mk("a", 1, 9000)], null);
    expect(s.latencyP95Ms).toBe(9000);
    expect(s.latencyP50Ms).toBe(200);
  });

  it("renders latest.md with one row per label+model, newest first", () => {
    const out = dir();
    const rep = (label: string, model: ModelKey, date: string, pass: boolean): EvalReport => ({
      label, date, model, trials: 1,
      cases: [{
        id: "a", category: "lookup", trial: 0, pass, latencyMs: 4000, costUsd: 0.05, fallbackRan: model === "opus",
        tools: { pass, missing: [], forbiddenUsed: [], argMismatches: [], missingAny: false },
        grounding: { pass: true, ungrounded: [] },
        judge: { pass: true, perRubric: [true], reason: "", costUsd: 0.01 },
      }],
      summary: summarize([], null),
    });
    const a = rep("base", "haiku", "2026-12-22", true);
    a.summary = summarize(a.cases, null);
    const b = rep("base", "opus", "2026-12-23", false);
    b.summary = summarize(b.cases, "budget");
    writeFileSync(join(out, "x.json"), JSON.stringify(a));
    writeFileSync(join(out, "y.json"), JSON.stringify(b));
    const md = renderLatest(out);
    console.log(md);
    const rows = md.split("\n").filter((l) => l.startsWith("| ") && !l.includes("---") && !l.startsWith("| Model"));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("opus");
    expect(rows[1]).toContain("100.0%");
    expect(md).toContain("Fallback runs");
  });
});
