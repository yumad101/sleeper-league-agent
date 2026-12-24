import Anthropic from "@anthropic-ai/sdk";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentEvent, ModelKey, RunOpts, RunResult } from "agent";
import type { GoldenCase } from "../src/schema.js";
import type { JudgeClient } from "../src/graders.js";
import { percentile, renderLatest, summarize, type CaseResult, type EvalReport } from "../src/report.js";
import { runEvals, type EvalDeps } from "../src/run-evals.js";
import { caseOf, resultOf } from "./helpers.js";

const h = new Headers();
const judgeWith = (inputTokens = 0, onCall?: () => void): JudgeClient => ({
  beta: {
    messages: {
      async create() {
        onCall?.();
        return {
          content: [{ type: "text", text: JSON.stringify({ perRubric: [true, true], declined: false, reason: "ok" }), citations: null }],
          stop_reason: "end_turn",
          model: "claude-sonnet-5-6",
          usage: { input_tokens: inputTokens, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, iterations: null },
        } as never;
      },
    },
  },
});
const judge = judgeWith();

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
  retryDelayMs: 0,
  ...over,
});
const agent = { beta: { messages: { create: async () => { throw new Error("unused"); } } } } as never;
const D = (over: Pick<EvalDeps, "runAgent"> & Partial<EvalDeps>): EvalDeps => ({ agentClient: agent, judgeClient: judge, ...over });
const ok = (cost = 0.01): RunResult => resultOf({ answer: "ok", costUsd: cost });
const errEvent = (o: RunOpts, kind: "credit" | "auth" | "rate_limit" | "api" | "transient", stopReason: string): RunResult => {
  o.onEvent?.({ type: "error", kind, message: "boom" } satisfies AgentEvent);
  return resultOf({ stopReason, costUsd: 0.05 });
};
const readReport = (out: string, f = "2026-12-23-t-haiku.json") => JSON.parse(readFileSync(join(out, f), "utf8")) as EvalReport;

describe("budget", () => {
  it("stops before budget", async () => {
    const out = dir();
    const reports = await runEvals(base(out), D({ runAgent: async () => ok(0.4) }));
    const rep = reports[0]!;
    expect(rep.cases).toHaveLength(2);
    expect(rep.summary.stoppedForBudget).toBe(true);
    expect(rep.summary.stoppedReason).toBe("budget");
    expect(rep.summary.totalCostUsd).toBeCloseTo(0.8, 6);
    expect(readdirSync(out)).toContain("latest.md");
    expect(readReport(out).cases).toHaveLength(2);
  });

  it("holds the budget under concurrency by reserving the estimate", async () => {
    let started = 0;
    const runAgent = async (): Promise<RunResult> => {
      started++;
      await new Promise((r) => setTimeout(r, 5));
      return ok(0.4);
    };
    const reports = await runEvals(base(dir(), { concurrency: 4 }), D({ runAgent }));
    expect(started).toBeLessThanOrEqual(2);
    expect(reports[0]!.summary.stoppedReason).toBe("budget");
  });

  it("waits for in-flight cases instead of stopping on a pessimistic reservation", async () => {
    const many = Array.from({ length: 10 }, (_, i) => caseOf({ id: `m${i}`, expect: { tools: [] } }));
    const runAgent = async (): Promise<RunResult> => {
      await new Promise((r) => setTimeout(r, 2));
      return ok(0.005);
    };
    const reports = await runEvals(base(dir(), { concurrency: 4, budget: 0.5, cases: many }), D({ runAgent }));
    expect(reports[0]!.cases).toHaveLength(10);
    expect(reports[0]!.summary.stoppedReason).toBeNull();
  });

  it("stoppedReason applies only to models that did not finish", async () => {
    const out = dir();
    const reports = await runEvals(base(out, { models: ["haiku", "sonnet"], budget: 2.2 }), D({ runAgent: async () => ok(0.4) }));
    expect(reports[0]!.cases).toHaveLength(5);
    expect(reports[0]!.summary.stoppedReason).toBeNull();
    expect(reports[0]!.summary.stoppedForBudget).toBe(false);
    expect(reports[1]!.summary.stoppedReason).toBe("budget");
    // zero-case report is not written
    expect(readdirSync(out).filter((f) => f.endsWith(".json"))).toEqual(["2026-12-23-t-haiku.json"]);
  });
});

describe("fatal errors", () => {
  it("stops cleanly on a credit error, counts its cost, and writes the report", async () => {
    const out = dir();
    let n = 0;
    const runAgent = async (o: RunOpts) => (++n === 2 ? errEvent(o, "credit", "credit") : ok(0.01));
    const rep = (await runEvals(base(out, { budget: 50 }), D({ runAgent })))[0]!;
    expect(rep.cases).toHaveLength(1);
    expect(rep.summary.stoppedReason).toBe("credit");
    expect(rep.summary.stoppedForBudget).toBe(false);
    expect(rep.summary.totalCostUsd).toBeCloseTo(0.06, 6);
    expect(readReport(out).cases).toHaveLength(1);
  });

  it("stops on an auth error event by kind; with zero cases nothing is written", async () => {
    const out = dir();
    let n = 0;
    const runAgent = async (o: RunOpts) => {
      n++;
      return errEvent(o, "auth", "auth");
    };
    const rep = (await runEvals(base(out, { budget: 50 }), D({ runAgent })))[0]!;
    expect(n).toBe(1);
    expect(rep.summary.stoppedReason).toBe("auth");
    expect(readdirSync(out).filter((f) => f.endsWith(".json"))).toEqual([]);
  });

  it("an agent api error (400, 404...) is a normal FAIL: not retried, counted in passRate", async () => {
    let n = 0;
    const runAgent = async (o: RunOpts) => {
      n++;
      return errEvent(o, "api", "api_error");
    };
    const rep = (await runEvals(base(dir(), { budget: 50, cases: [cases[0]!] }), D({ runAgent })))[0]!;
    expect(n).toBe(1);
    expect(rep.cases[0]).toMatchObject({ status: "fail", pass: false });
    expect(rep.cases[0]!.error).toContain("boom");
    expect(rep.summary.passRate).toBe(0);
    expect(rep.summary.errorCases).toBe(0);
    expect(rep.summary.stoppedReason).toBeNull();
  });

  it("stops on rate_limit and writes the partial report", async () => {
    const out = dir();
    let n = 0;
    const runAgent = async (o: RunOpts) => (++n === 3 ? errEvent(o, "rate_limit", "rate_limit") : ok());
    const rep = (await runEvals(base(out, { budget: 50 }), D({ runAgent })))[0]!;
    expect(rep.cases).toHaveLength(2);
    expect(rep.summary.stoppedReason).toBe("rate_limit");
    expect(readReport(out).cases).toHaveLength(2);
  });

  it("a judge rate limit stops the run too", async () => {
    const out = dir();
    let calls = 0;
    const judgeClient: JudgeClient = {
      beta: { messages: { create: async () => { if (++calls === 2) throw new Anthropic.RateLimitError(429, { error: { message: "slow" } }, "slow", h); return (await judgeWith().beta.messages.create({} as never)); } } },
    };
    const rep = (await runEvals(base(dir(), { budget: 50 }), { agentClient: agent, judgeClient, runAgent: async () => ok(0.02) }))[0]!;
    expect(rep.cases).toHaveLength(1);
    expect(rep.summary.stoppedReason).toBe("rate_limit");
    expect(rep.summary.totalCostUsd).toBeCloseTo(0.04, 6); // the second case's agent cost is still counted
  });
});

describe("transient errors", () => {
  it("retries a transient API error once", async () => {
    const calls: string[] = [];
    let n = 0;
    const runAgent = async (o: RunOpts) => {
      calls.push(o.question);
      return ++n === 1 ? errEvent(o, "transient", "transient") : ok();
    };
    const rep = (await runEvals(base(dir(), { budget: 50, cases: [cases[0]!] }), D({ runAgent })))[0]!;
    expect(calls).toHaveLength(2);
    expect(rep.cases[0]).toMatchObject({ status: "ok", pass: true });
    expect(rep.summary.errorCases).toBe(0);
  });

  it("a case that fails twice is an error case, excluded from the rates", async () => {
    const out = dir();
    const runAgent = async (o: RunOpts) => (o.rosterId === 2 ? errEvent(o, "transient", "transient") : ok(0.1));
    const cs = [cases[0]!, caseOf({ id: "bad", ctx: { week: 10, rosterId: 2 }, expect: { tools: [] } })];
    const rep = (await runEvals(base(out, { budget: 50, cases: cs }), D({ runAgent })))[0]!;
    expect(rep.cases).toHaveLength(2);
    expect(rep.cases[1]).toMatchObject({ id: "bad", status: "error", pass: false });
    expect(rep.summary.errorCases).toBe(1);
    expect(rep.summary.passRate).toBe(1);
    expect(rep.summary.costPerTaskUsd).toBeCloseTo(0.1, 6);
    expect(rep.summary.totalCostUsd).toBeCloseTo(0.1 + 0.05 * 2, 6); // ok case + both failed attempts
    expect(rep.summary.stoppedReason).toBeNull();
    expect(renderLatest(out)).toMatch(/1 error/);
  });

  it("a transient judge error retries only the judge; a second failure is an error case", async () => {
    let judgeCalls = 0;
    let agentCalls = 0;
    const judgeClient: JudgeClient = { beta: { messages: { create: async () => { judgeCalls++; throw new Anthropic.InternalServerError(500, { error: { message: "x" } }, "x", h); } } } };
    const runAgent = async () => (agentCalls++, ok());
    const rep = (await runEvals(base(dir(), { budget: 50, cases: [cases[0]!] }), { agentClient: agent, judgeClient, runAgent }))[0]!;
    expect(judgeCalls).toBe(2);
    expect(agentCalls).toBe(1);
    expect(rep.cases[0]).toMatchObject({ status: "error" });
    expect(rep.summary.errorCases).toBe(1);
    expect(rep.summary.totalCostUsd).toBeCloseTo(0.01, 8); // the agent run was real spend
  });

  it("a judge that fails once with a transient error then succeeds grades normally", async () => {
    let judgeCalls = 0;
    const good = judgeWith();
    const judgeClient: JudgeClient = { beta: { messages: { create: async (p) => { if (++judgeCalls === 1) throw new Anthropic.InternalServerError(500, { error: { message: "x" } }, "x", h); return good.beta.messages.create(p); } } } };
    let agentCalls = 0;
    const rep = (await runEvals(base(dir(), { budget: 50, cases: [cases[0]!] }), { agentClient: agent, judgeClient, runAgent: async () => (agentCalls++, ok()) }))[0]!;
    expect(agentCalls).toBe(1);
    expect(rep.cases[0]).toMatchObject({ status: "ok", pass: true });
  });

  const schemaFail = (): never => ({ content: [], stop_reason: "schema_enforcement_failed", model: "claude-sonnet-5-6", usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, iterations: null } }) as never;

  it("a judge schema_enforcement_failed stop is retried once and then grades normally", async () => {
    let judgeCalls = 0;
    let agentCalls = 0;
    const good = judgeWith();
    const judgeClient: JudgeClient = { beta: { messages: { create: async (p) => (++judgeCalls === 1 ? schemaFail() : good.beta.messages.create(p)) } } };
    const rep = (await runEvals(base(dir(), { budget: 50, cases: [cases[0]!] }), { agentClient: agent, judgeClient, runAgent: async () => (agentCalls++, ok()) }))[0]!;
    expect(judgeCalls).toBe(2);
    expect(agentCalls).toBe(1);
    expect(rep.cases[0]!.status).toBe("ok");
    expect(rep.cases[0]!.pass).toBe(true);
    expect(rep.summary.stoppedReason).toBeFalsy();
  });

  it("each recorded case keeps the answer and the tool calls for error analysis", async () => {
    const out = dir();
    const r = resultOf({ answer: "Start him.", costUsd: 0.01, toolCalls: [{ name: "get_rosters", input: { league_id: "x" }, ok: true, ms: 3 }] });
    await runEvals(base(out, { budget: 50, cases: [cases[0]!] }), D({ runAgent: async () => r }));
    expect(readReport(out).cases[0]).toMatchObject({ answer: "Start him.", toolCalls: [{ name: "get_rosters", input: { league_id: "x" } }] });
  });

  it("a judge schema_enforcement_failed call's cost counts toward spend", async () => {
    // 1M sonnet input tokens at $2/MTok: $2 per failed judge call.
    const billedFail = (): never => ({ content: [], stop_reason: "schema_enforcement_failed", model: "claude-sonnet-5-6", usage: { input_tokens: 1_000_000, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, iterations: null } }) as never;
    let judgeCalls = 0;
    const good = judgeWith();
    const once: JudgeClient = { beta: { messages: { create: async (p) => (++judgeCalls === 1 ? billedFail() : good.beta.messages.create(p)) } } };
    const rep = (await runEvals(base(dir(), { budget: 50, cases: [cases[0]!] }), { agentClient: agent, judgeClient: once, runAgent: async () => ok() }))[0]!;
    expect(rep.cases[0]!.status).toBe("ok");
    expect(rep.summary.totalCostUsd).toBeCloseTo(2.01, 6);
    const twice: JudgeClient = { beta: { messages: { create: async () => billedFail() } } };
    const rep2 = (await runEvals(base(dir(), { budget: 50, cases: [cases[0]!] }), { agentClient: agent, judgeClient: twice, runAgent: async () => ok() }))[0]!;
    expect(rep2.summary.stoppedReason).toBe("judge_error");
    expect(rep2.cases).toHaveLength(0);
    // The run's spend (both failed judge calls plus the agent run) is real even though no case was recorded.
    expect(rep2.summary.totalCostUsd).toBeCloseTo(4.01, 6);
  });

  it("a judge schema_enforcement_failed stop twice ends the run with judge_error", async () => {
    const out = dir();
    let judgeCalls = 0;
    const judgeClient: JudgeClient = { beta: { messages: { create: async () => (judgeCalls++, schemaFail()) } } };
    const rep = (await runEvals(base(out, { budget: 50 }), { agentClient: agent, judgeClient, runAgent: async () => ok() }))[0]!;
    expect(judgeCalls).toBe(2);
    expect(rep.cases).toHaveLength(0);
    expect(rep.summary.stoppedReason).toBe("judge_error");
    expect(rep.summary.stoppedMessage).toContain("schema");
  });

  it("a judge api error (bad request shape) stops the whole run without rerunning the agent", async () => {
    const out = dir();
    let agentCalls = 0;
    let judgeCalls = 0;
    const good = judgeWith();
    const judgeClient: JudgeClient = {
      beta: { messages: { create: async (p) => { if (++judgeCalls === 2) throw new Anthropic.BadRequestError(400, { error: { message: "bad output_config" } }, "bad output_config", h); return good.beta.messages.create(p); } } },
    };
    const rep = (await runEvals(base(out, { budget: 50 }), { agentClient: agent, judgeClient, runAgent: async () => (agentCalls++, ok()) }))[0]!;
    expect(agentCalls).toBe(2);
    expect(judgeCalls).toBe(2);
    expect(rep.cases).toHaveLength(1);
    expect(rep.summary.stoppedReason).toBe("judge_error");
    expect(rep.summary.stoppedMessage).toContain("bad output_config");
    expect(readReport(out).cases).toHaveLength(1);
  });

  it("3 consecutive error cases trip the breaker", async () => {
    const out = dir();
    let n = 0;
    const runAgent = async (o: RunOpts) => {
      n++;
      return n <= 6 ? errEvent(o, "transient", "transient") : ok();
    };
    const rep = (await runEvals(base(out, { budget: 50 }), D({ runAgent })))[0]!;
    expect(rep.cases).toHaveLength(3);
    expect(rep.cases.every((c) => c.status === "error")).toBe(true);
    expect(rep.summary.stoppedReason).toBe("errors");
    expect(n).toBe(6);
  });

  it("an error case between successes does not trip the breaker", async () => {
    let n = 0;
    const runAgent = async (o: RunOpts) => (++n === 3 || n === 4 ? errEvent(o, "transient", "transient") : ok());
    const rep = (await runEvals(base(dir(), { budget: 50 }), D({ runAgent })))[0]!;
    expect(rep.cases).toHaveLength(5);
    expect(rep.summary.errorCases).toBe(1);
    expect(rep.summary.stoppedReason).toBeNull();
  });

  it("does not retry when the retry would overshoot the budget: an error case, no wait", async () => {
    let n = 0;
    const runAgent = async (o: RunOpts) => (n++, errEvent(o, "transient", "transient")); // costs 0.05 per attempt
    const rep = (await runEvals(base(dir(), { budget: 0.5, cases: [cases[0]!] }), D({ runAgent })))[0]!;
    expect(n).toBe(1);
    expect(rep.cases).toHaveLength(1);
    expect(rep.cases[0]).toMatchObject({ status: "error", error: "retry skipped: budget" });
    expect(rep.summary.totalCostUsd).toBeCloseTo(0.05, 8);
  });

  it("retries when the budget has room for another reservation", async () => {
    let n = 0;
    const rep = (await runEvals(base(dir(), { budget: 5, cases: [cases[0]!] }), D({ runAgent: async (o) => (++n === 1 ? errEvent(o, "transient", "transient") : ok()) })))[0]!;
    expect(n).toBe(2);
    expect(rep.cases[0]).toMatchObject({ status: "ok" });
  });

  it("an abort skips a pending retry", async () => {
    const ac = new AbortController();
    let n = 0;
    const runAgent = async (o: RunOpts) => {
      n++;
      ac.abort();
      return errEvent(o, "transient", "transient");
    };
    const rep = (await runEvals(base(dir(), { budget: 50, cases: [cases[0]!], signal: ac.signal }), D({ runAgent })))[0]!;
    expect(n).toBe(1);
    expect(rep.summary.stoppedReason).toBe("interrupted");
  });
});

describe("retries never wait", () => {
  const many = Array.from({ length: 8 }, (_, i) => caseOf({ id: `r${i}`, expect: { tools: [] } }));
  /** Every case's first agent attempt is transient; costs are recorded so totals can be checked against real spend. */
  const flaky = () => {
    const charged = { total: 0 };
    let calls = 0;
    const runAgent = async (o: RunOpts): Promise<RunResult> => {
      await new Promise((r) => setTimeout(r, 2));
      charged.total += 0.05; // every attempt, failed or not, costs 0.05
      return ++calls % 2 === 1 ? errEvent(o, "transient", "transient") : ok(0.05);
    };
    return { runAgent, charged };
  };
  for (const [conc, budget] of [[2, 1.0], [4, 2.0]] as const) {
    it(`concurrency ${conc} / $${budget} with transient first attempts finishes and totals the real spend`, async () => {
      const f = flaky();
      const reports = await runEvals(base(dir(), { concurrency: conc, budget, cases: many }), D({ runAgent: f.runAgent }));
      expect(reports[0]!.cases.length).toBeGreaterThan(0);
      expect(reports[0]!.summary.totalCostUsd).toBeCloseTo(f.charged.total, 8);
    }, 5000);
  }

  it("a skipped retry is an error case with reason 'retry skipped: budget'", async () => {
    const runAgent = async (o: RunOpts) => errEvent(o, "transient", "transient");
    const rep = (await runEvals(base(dir(), { concurrency: 1, budget: 0.5, cases: [cases[0]!] }), D({ runAgent })))[0]!;
    expect(rep.cases[0]).toMatchObject({ status: "error", error: "retry skipped: budget" });
  }, 5000);

  it("judge-side: concurrent transient judge failures finish and total the real spend", async () => {
    let judgeCalls = 0;
    const good = judgeWith();
    const judgeClient: JudgeClient = {
      beta: { messages: { create: async (p) => { await new Promise((r) => setTimeout(r, 2)); if (++judgeCalls % 2 === 1) throw new Anthropic.InternalServerError(500, { error: { message: "x" } }, "x", h); return good.beta.messages.create(p); } } },
    };
    let agentCost = 0;
    const runAgent = async (): Promise<RunResult> => ((agentCost += 0.3), ok(0.3));
    for (const [conc, budget] of [[2, 1.0], [4, 2.0]] as const) {
      judgeCalls = 0;
      agentCost = 0;
      const rep = (await runEvals(base(dir(), { concurrency: conc, budget, cases: many }), { agentClient: agent, judgeClient, runAgent }))[0]!;
      expect(rep.cases.length).toBeGreaterThan(0);
      expect(rep.summary.totalCostUsd).toBeCloseTo(agentCost, 8);
    }
  }, 5000);

  it("model-side api events (max_tokens) are graded normally, not auto-failed", async () => {
    let judged = 0;
    const good = judgeWith();
    const judgeClient: JudgeClient = { beta: { messages: { create: async (p) => (judged++, good.beta.messages.create(p)) } } };
    const runAgent = async (o: RunOpts) => {
      o.onEvent?.({ type: "error", kind: "api", message: "The response was cut off (max_tokens)." });
      return resultOf({ answer: "partial answer", stopReason: "max_tokens", costUsd: 0.01 });
    };
    const rep = (await runEvals(base(dir(), { budget: 50, cases: [cases[0]!] }), { agentClient: agent, judgeClient, runAgent }))[0]!;
    expect(judged).toBe(1);
    expect(rep.cases[0]).toMatchObject({ status: "ok", pass: true });
  });

  it("an empty answer after a model-side api event says no answer; a non-empty one never does", async () => {
    const runAgent = async (o: RunOpts) => {
      o.onEvent?.({ type: "error", kind: "api", message: "Unexpected stop_reason: x" });
      return resultOf({ answer: "", stopReason: "x" });
    };
    const rep = (await runEvals(base(dir(), { budget: 50, cases: [cases[0]!] }), D({ runAgent })))[0]!;
    expect(rep.cases[0]!.judge.reason).toMatch(/No answer/);
  });
});

describe("shared run limits", () => {
  it("the runner passes no limit overrides, so runAgent uses RUN_LIMITS (the demo's limits)", async () => {
    const seen: RunOpts[] = [];
    await runEvals(base(dir(), { budget: 50, cases: [cases[0]!] }), D({ runAgent: async (o) => (seen.push(o), ok()) }));
    expect(seen).toHaveLength(1);
    for (const k of ["maxTurns", "maxTokens", "effort"]) expect(seen[0]).not.toHaveProperty(k);
  });

  it.each(["max_turns", "context_budget"] as const)("%s: an answer is graded; no answer fails", async (kind) => {
    let judged = 0;
    const good = judgeWith();
    const judgeClient: JudgeClient = { beta: { messages: { create: async (p) => (judged++, good.beta.messages.create(p)) } } };
    const withAnswer = async (o: RunOpts) => {
      o.onEvent?.({ type: "error", kind, message: "stopped" });
      return resultOf({ answer: "partial answer", stopReason: kind, costUsd: 0.01 });
    };
    const rep = (await runEvals(base(dir(), { budget: 50, cases: [cases[0]!] }), { agentClient: agent, judgeClient, runAgent: withAnswer }))[0]!;
    expect(judged).toBe(1);
    expect(rep.cases[0]).toMatchObject({ status: "ok", pass: true });
    const noAnswer = async (o: RunOpts) => {
      o.onEvent?.({ type: "error", kind, message: "stopped" });
      return resultOf({ answer: "", stopReason: kind, costUsd: 0.01 });
    };
    const rep2 = (await runEvals(base(dir(), { budget: 50, cases: [cases[0]!] }), D({ runAgent: noAnswer })))[0]!;
    expect(rep2.cases[0]).toMatchObject({ status: "ok", pass: false });
    expect(rep2.cases[0]!.judge.reason).toMatch(new RegExp(`No answer \\(${kind}`));
  });
});

describe("crash safety", () => {
  it("a throw stops the other workers, writes the partial report and rethrows", async () => {
    const out = dir();
    let started = 0;
    const runAgent = async (): Promise<RunResult> => {
      if (++started === 3) throw new TypeError("bug");
      return ok();
    };
    await expect(runEvals(base(out, { budget: 50 }), D({ runAgent }))).rejects.toThrow("bug");
    expect(started).toBe(3);
    const rep = readReport(out);
    expect(rep.cases).toHaveLength(2);
    expect(rep.summary.stoppedReason).toBe("error");
    expect(readdirSync(out).filter((f) => f.includes(".tmp"))).toEqual([]);
  });

  it("no extra case starts after a crash, even when workers were waiting on the budget", async () => {
    let started = 0;
    const runAgent = async (): Promise<RunResult> => {
      started++;
      throw new TypeError("bug");
    };
    await expect(runEvals(base(dir(), { budget: 0.5, concurrency: 3 }), D({ runAgent }))).rejects.toThrow("bug");
    expect(started).toBe(1);
  });

  it("rewrites the report after every completed case", async () => {
    const out = dir();
    const seen: number[] = [];
    const runAgent = async (): Promise<RunResult> => {
      const f = join(out, "2026-12-23-t-haiku.json");
      seen.push(existsSync(f) ? readReport(out).cases.length : 0);
      return ok();
    };
    await runEvals(base(out, { budget: 50 }), D({ runAgent }));
    expect(seen).toEqual([0, 1, 2, 3, 4]);
  });

  it("an abort signal stops the run and keeps the partial report", async () => {
    const out = dir();
    const ac = new AbortController();
    let n = 0;
    const runAgent = async (): Promise<RunResult> => {
      if (++n === 2) ac.abort();
      return ok();
    };
    const rep = (await runEvals(base(out, { budget: 50, signal: ac.signal }), D({ runAgent })))[0]!;
    expect(rep.cases).toHaveLength(2);
    expect(rep.summary.stoppedReason).toBe("interrupted");
    expect(readReport(out).cases).toHaveLength(2);
  });
});

describe("grading and cost", () => {
  it("passes the golden ctx to runAgent and grades pass = tools && grounding && judge", async () => {
    const seen: RunOpts[] = [];
    const runAgent = async (o: RunOpts): Promise<RunResult> => {
      seen.push(o);
      return ok(0);
    };
    const reports = await runEvals(base(dir(), { budget: 50, cases: [cases[0]!] }), D({ runAgent }));
    expect(seen[0]!.rosterId).toBe(1);
    expect(seen[0]!.ctx).toMatchObject({ week: 10, sport: "nba", season: "2026", leagueId: "900000000000000001" });
    expect(reports[0]!.cases[0]).toMatchObject({ id: "c1", pass: true, trial: 0, status: "ok" });
  });

  it("$/task is the agent-only mean; judge cost is separate and total is both", async () => {
    // 50,000 judge input tokens on sonnet = $0.10
    const rep = (await runEvals(base(dir(), { budget: 50, cases: cases.slice(0, 2) }), { agentClient: agent, judgeClient: judgeWith(50_000), runAgent: async () => ok(0.4) }))[0]!;
    expect(rep.cases[0]).toMatchObject({ agentCostUsd: 0.4 });
    expect(rep.cases[0]!.judgeCostUsd).toBeCloseTo(0.1, 8);
    expect(rep.cases[0]!.costUsd).toBeCloseTo(0.5, 8);
    expect(rep.summary.costPerTaskUsd).toBeCloseTo(0.4, 8);
    expect(rep.summary.judgeCostUsd).toBeCloseTo(0.2, 8);
    expect(rep.summary.totalCostUsd).toBeCloseTo(1.0, 8);
  });
});

const mk = (id: string, trial: number, latencyMs: number, over: Partial<CaseResult> = {}): CaseResult => ({
  id, category: "lookup", trial, status: "ok", pass: true, latencyMs, costUsd: 0.11, agentCostUsd: 0.1, judgeCostUsd: 0.01, fallbackRan: false,
  tools: { pass: true, missing: [], forbiddenUsed: [], argMismatches: [], missingAny: false },
  grounding: { pass: true, ungrounded: [] },
  judge: { pass: true, perRubric: [true], reason: "", costUsd: 0.01, judgeInputTruncated: false },
  ...over,
});

describe("report", () => {
  it("p95 computed over all cases", () => {
    const xs = Array.from({ length: 20 }, (_, i) => (i + 1) * 100);
    expect(percentile(xs, 95)).toBe(1900);
    expect(percentile(xs, 50)).toBe(1000);
    expect(percentile([], 95)).toBe(0);
    const s = summarize([mk("a", 0, 100), mk("b", 0, 200), mk("a", 1, 9000)], null);
    expect(s.latencyP95Ms).toBe(9000);
    expect(s.latencyP50Ms).toBe(200);
  });

  it("renders latest.md with one row per label+model, newest first, agent-only $/task", () => {
    const out = dir();
    const rep = (label: string, model: ModelKey, date: string, cs: CaseResult[], stop: EvalReport["summary"]["stoppedReason"], msg?: string): EvalReport => ({
      label, date, model, trials: 1, cases: cs, summary: summarize(cs, stop, 0, msg),
    });
    const write = (f: string, r: EvalReport) => import("node:fs").then((fs) => fs.writeFileSync(join(out, f), JSON.stringify(r)));
    return Promise.all([
      write("x.json", rep("base", "haiku", "2026-12-22", [mk("a", 0, 4000)], null)),
      write("y.json", rep("base", "opus", "2026-12-23", [mk("a", 0, 4000, { fallbackRan: true }), mk("b", 0, 1, { status: "error", pass: false })], "judge_error", "judge request rejected")),
    ]).then(() => {
      const md = renderLatest(out);
      const rows = md.split("\n").filter((l) => l.startsWith("| ") && !l.includes("---") && !l.startsWith("| Model"));
      expect(rows).toHaveLength(2);
      expect(rows[0]).toContain("opus");
      expect(rows[0]).toContain("1 error");
      expect(rows[0]).toContain("judge request rejected");
      expect(rows[0]).toContain("$0.100");
      expect(rows[1]).toContain("100.0%");
      expect(md).toContain("Fallback runs");
    });
  });

  it("appends notes.md below the table when it exists, so a new run keeps the hand-written analysis", async () => {
    const out = dir();
    const fs = await import("node:fs");
    const cs = [mk("a", 0, 4000)];
    fs.writeFileSync(join(out, "r.json"), JSON.stringify({ label: "base", date: "2026-12-22", model: "haiku", trials: 1, cases: cs, summary: summarize(cs, null) }));
    expect(renderLatest(out)).not.toContain("## Notes");
    fs.writeFileSync(join(out, "notes.md"), "## Notes\n\nBefore and after.\n");
    const md = renderLatest(out);
    expect(md.indexOf("| haiku")).toBeLessThan(md.indexOf("## Notes"));
    expect(md.endsWith("Before and after.\n")).toBe(true);
  });
});
