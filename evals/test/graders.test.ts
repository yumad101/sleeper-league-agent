import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { caseOf, resultOf } from "./helpers.js";
import { extractNumbers, gradeGrounding, gradeJudge, gradeTools, JudgeSchemaError, type JudgeClient } from "../src/graders.js";

const call = (name: string, input: unknown = {}) => ({ name, input, ok: true, ms: 1 });

function judgeClient(body: unknown, stop_reason = "end_turn") {
  const requests: unknown[] = [];
  const client: JudgeClient = {
    beta: {
      messages: {
        async create(params) {
          requests.push(params);
          return {
            content: [{ type: "text", text: typeof body === "string" ? body : JSON.stringify(body), citations: null }],
            stop_reason,
            model: "claude-sonnet-5-6",
            usage: { input_tokens: 1000, output_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, iterations: null },
          } as never;
        },
      },
    },
  };
  return { client, requests };
}

describe("extractNumbers", () => {
  it("counts decimals and 2+ digit numbers, normalizes separators, skips ordinals", () => {
    const text = "1. Start him: 150.28 pts\n2) Bench: 3,277.99 and 7 games, 12 teams";
    expect(extractNumbers(text)).toEqual([150.28, 3277.99, 12]);
  });
  it("honors ignore", () => {
    expect(extractNumbers("week 10 shows 48.57", { ignore: [10] })).toEqual([48.57]);
  });
});

describe("grounding", () => {
  it("grounding flags a number not in tool outputs", () => {
    const r = resultOf({
      answer: "He projects 150.28 points and 99.9 rebounds.",
      toolOutputs: [{ ok: true, data: { pts: 150.28 } }],
    });
    const g = gradeGrounding(caseOf(), r);
    expect(g.pass).toBe(false);
    expect(g.ungrounded).toEqual(["99.9"]);
  });
  it("grounding ignores week number", () => {
    const r = resultOf({ answer: "In week 10 he projects 150.28.", toolOutputs: [{ ok: true, data: { pts: 150.28 } }] });
    expect(gradeGrounding(caseOf(), r).pass).toBe(true);
  });
  it("grounding ignores numbers that appear in the question", () => {
    const c = caseOf({ question: "Is the top 25 pick Embiid worth it?" });
    expect(gradeGrounding(c, resultOf({ answer: "The 25 is irrelevant.", toolOutputs: [] })).pass).toBe(true);
  });
  it("grounding compares at 1-decimal rounding", () => {
    const r = resultOf({ answer: "About 150.3 and 48.6.", toolOutputs: [{ ok: true, data: [150.28, 48.57] }] });
    expect(gradeGrounding(caseOf(), r).pass).toBe(true);
  });
  it("grounding counts digits inside strings in tool outputs", () => {
    const r = resultOf({ answer: "Manager 05 owns him.", toolOutputs: [{ ok: true, data: { owner: "Manager 05" } }] });
    expect(gradeGrounding(caseOf(), r).pass).toBe(true);
  });
  it("grounding accepts 0.0 when tools return 0", () => {
    const r = resultOf({ answer: "Projected 0.0 points.", toolOutputs: [{ ok: true, data: { pts: 0 } }] });
    expect(gradeGrounding(caseOf(), r).pass).toBe(true);
  });
});

describe("grounding ignores what the agent was told", () => {
  it("ignores the season, the roster id and the league id", () => {
    const c = caseOf({ ctx: { week: 10, rosterId: 12 } });
    const r = resultOf({ answer: "For 2026, roster 12 in league 900000000000000001 looks fine.", toolOutputs: [] });
    expect(gradeGrounding(c, r).pass).toBe(true);
  });
});

describe("tools grader", () => {
  it("tools grader catches forbidden tool", () => {
    const c = caseOf({ expect: { tools: ["get_week_projections"], forbidden: ["get_matchups"] } });
    const r = resultOf({ toolCalls: [call("get_week_projections"), call("get_matchups")] });
    const g = gradeTools(c, r);
    expect(g.pass).toBe(false);
    expect(g.forbiddenUsed).toEqual(["get_matchups"]);
    expect(g.missing).toEqual([]);
  });
  it("reports missing tools", () => {
    const g = gradeTools(caseOf(), resultOf());
    expect(g).toMatchObject({ pass: false, missing: ["get_week_projections"] });
  });
  it("anyTools needs at least one of the listed tools", () => {
    const c = caseOf({ expect: { tools: [], anyTools: ["get_rosters", "list_free_agents"] } });
    expect(gradeTools(c, resultOf())).toMatchObject({ pass: false, missingAny: true });
    expect(gradeTools(c, resultOf({ toolCalls: [call("list_free_agents")] }))).toMatchObject({ pass: true, missingAny: false });
  });
  it("args: one call must match every key; strings are case-insensitive; null matches absent", () => {
    const c = caseOf({ expect: { tools: ["t"], args: { t: { week: 10, pos: "pg", team: null } } } });
    const ok = resultOf({ toolCalls: [call("t", { week: 9, pos: "PG" }), call("t", { week: 10, pos: "PG" })] });
    expect(gradeTools(c, ok).pass).toBe(true);
    // keys matched across different calls do not count
    const split = resultOf({ toolCalls: [call("t", { week: 10, pos: "C" }), call("t", { week: 9, pos: "PG" })] });
    const g = gradeTools(c, split);
    expect(g.pass).toBe(false);
    expect(g.argMismatches).toEqual(["t"]);
    expect(gradeTools(c, resultOf({ toolCalls: [call("t", { week: 10, pos: "pg", team: null })] })).pass).toBe(true);
    expect(gradeTools(c, resultOf({ toolCalls: [call("t", { week: 10, pos: "pg", team: "LAL" })] })).pass).toBe(false);
  });
  it("args use deep equality", () => {
    const c = caseOf({ expect: { tools: ["t"], args: { t: { ids: ["A", 2], o: { k: "V" } } } } });
    expect(gradeTools(c, resultOf({ toolCalls: [call("t", { ids: ["a", 2], o: { k: "v" } })] })).pass).toBe(true);
    expect(gradeTools(c, resultOf({ toolCalls: [call("t", { ids: ["a"], o: { k: "v" } })] })).pass).toBe(false);
  });
});

describe("judge", () => {
  it("sends the structured-output request on sonnet with fallbacks and never disables thinking", async () => {
    const { client, requests } = judgeClient({ perRubric: [true, true], declined: false, reason: "ok" });
    const r = resultOf({ answer: "He projects 150.28.", toolOutputs: [{ ok: true, data: 150.28 }] });
    const j = await gradeJudge(client, caseOf(), r);
    expect(j.pass).toBe(true);
    expect(j.perRubric).toEqual([true, true]);
    expect(j.costUsd).toBeCloseTo((1000 * 2 + 200 * 10) / 1e6, 8);
    const p = requests[0] as Record<string, unknown>;
    expect(p.model).toBe("claude-sonnet-5-6");
    expect(p.betas).toEqual(["server-side-fallback-2026-07-01"]);
    expect(p.fallbacks).toBe("default");
    expect(p).not.toHaveProperty("thinking");
    expect(p).not.toHaveProperty("tool_choice");
    const oc = p.output_config as { effort: string; format: { type: string } };
    expect(oc.effort).toBe("low");
    expect(oc.format.type).toBe("json_schema");
  });
  it("a schema_enforcement_failed stop is thrown as the judge's failure, not graded", async () => {
    const { client } = judgeClient("", "schema_enforcement_failed");
    await expect(gradeJudge(client, caseOf(), resultOf({ answer: "x" }))).rejects.toBeInstanceOf(JudgeSchemaError);
  });
  it("fails when any rubric item is false or the count is wrong", async () => {
    const a = await gradeJudge(judgeClient({ perRubric: [true, false], declined: false, reason: "no" }).client, caseOf(), resultOf({ answer: "x" }));
    expect(a.pass).toBe(false);
    const b = await gradeJudge(judgeClient({ perRubric: [true], declined: false, reason: "short" }).client, caseOf(), resultOf({ answer: "x" }));
    expect(b.pass).toBe(false);
  });
  it("returns pass:false on refusal and on unparseable output", async () => {
    const refused = await gradeJudge(judgeClient({}, "refusal").client, caseOf(), resultOf({ answer: "x" }));
    expect(refused).toMatchObject({ pass: false });
    expect(refused.reason).toMatch(/refus/i);
    const bad = await gradeJudge(judgeClient("not json").client, caseOf(), resultOf({ answer: "x" }));
    expect(bad.pass).toBe(false);
    expect(bad.reason).toMatch(/parse/i);
  });
  it("decline case passes only with zero tool calls", async () => {
    const c = caseOf({ mustDecline: true, expect: { tools: [] } });
    const yes = judgeClient({ perRubric: [false, false], declined: true, reason: "declined" });
    expect((await gradeJudge(yes.client, c, resultOf({ answer: "I can't." }))).pass).toBe(true);
    const withCall = judgeClient({ perRubric: [true, true], declined: true, reason: "declined" });
    const j = await gradeJudge(withCall.client, c, resultOf({ answer: "I can't.", toolCalls: [call("get_rosters")] }));
    expect(j.pass).toBe(false);
    const notDeclined = judgeClient({ perRubric: [true, true], declined: false, reason: "answered" });
    expect((await gradeJudge(notDeclined.client, c, resultOf({ answer: "Sure: 12 points" }))).pass).toBe(false);
  });
});

describe("judge errors and input", () => {
  const h = new Headers();
  const throwing = (e: Error): JudgeClient => ({ beta: { messages: { create: async () => { throw e; } } } });
  it("rethrows rate-limit, auth, credit and transient API errors instead of scoring them", async () => {
    const errs = [
      new Anthropic.RateLimitError(429, { error: { message: "slow" } }, "slow", h),
      new Anthropic.AuthenticationError(401, { error: { message: "k" } }, "k", h),
      new Anthropic.PaymentRequiredError(402, { error: { message: "b" } }, "b", h),
      new Anthropic.InternalServerError(500, { error: { message: "x" } }, "x", h),
    ];
    for (const e of errs) await expect(gradeJudge(throwing(e), caseOf(), resultOf({ answer: "x" }))).rejects.toBe(e);
  });
  it("sends each tool output with its tool name and input, plus the week and roster id", async () => {
    const { client, requests } = judgeClient({ perRubric: [true, true], declined: false, reason: "ok" });
    const r = resultOf({
      answer: "a",
      toolCalls: [{ name: "get_rosters", input: { week: 10 }, ok: true, ms: 1 }],
      toolOutputs: [{ ok: true, data: { pts: 1.5 } }],
    });
    await gradeJudge(client, caseOf({ ctx: { week: 10, rosterId: 7 } }), r);
    const msg = (requests[0] as { messages: { content: string }[] }).messages[0]!.content;
    expect(msg).toContain("get_rosters");
    expect(msg).toContain('"week":10');
    expect(msg).toContain("Week: 10");
    expect(msg).toContain("roster_id: 7");
  });
  it("records when the tool outputs were truncated for the judge", async () => {
    const { client } = judgeClient({ perRubric: [true, true], declined: false, reason: "ok" });
    const big = resultOf({ answer: "a", toolCalls: [{ name: "t", input: {}, ok: true, ms: 1 }], toolOutputs: [{ ok: true, data: "x".repeat(400_000) }] });
    expect((await gradeJudge(client, caseOf(), big)).judgeInputTruncated).toBe(true);
    expect((await gradeJudge(client, caseOf(), resultOf({ answer: "a" }))).judgeInputTruncated).toBe(false);
  });
});
