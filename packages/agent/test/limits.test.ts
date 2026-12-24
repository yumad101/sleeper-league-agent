import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import type { SleeperSource } from "sleeper";
import type { ToolContext } from "tools";
import { capToolResult, RUN_LIMITS, runAgent, type AgentClient, type AgentEvent } from "../src/index.js";

type Msg = Anthropic.Beta.BetaMessage;
type Params = Anthropic.Beta.MessageCreateParamsNonStreaming;
const LEAGUE = "900000000000000001";

const league = (name = "Demo League") => ({
  league_id: LEAGUE, name, sport: "nba", season: "2026", status: "in_season", total_rosters: 12,
  roster_positions: [], scoring_settings: {}, settings: {},
});
const src = (name?: string): SleeperSource => ({ get: async <T,>() => league(name) as T });
const ctx = (name?: string): ToolContext => ({ src: src(name), sport: "nba", season: "2026", week: 10, leagueId: LEAGUE });

function msg(content: unknown[], stop_reason: string, input_tokens = 10): Msg {
  return {
    id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", content, stop_reason, stop_sequence: null,
    usage: { input_tokens, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, iterations: null },
  } as unknown as Msg;
}
const toolUse = (id: string) => ({ type: "tool_use", id, name: "get_league", input: { league_id: LEAGUE } });
const text = (t: string) => ({ type: "text", text: t, citations: null });

function fake(script: Msg[]) {
  const sent: string[] = [];
  const params: Params[] = [];
  let i = 0;
  const client: AgentClient = {
    beta: {
      messages: {
        async create(p) {
          params.push(p);
          sent.push(JSON.stringify(p.messages));
          const next = script[i++];
          if (!next) throw new Error("script exhausted");
          return next;
        },
      },
    },
  };
  return { client, params, sent: (n: number) => JSON.parse(sent[n]!) as Params["messages"] };
}

describe("RUN_LIMITS", () => {
  it("are the shared limits, and runAgent defaults to them", async () => {
    expect(RUN_LIMITS).toEqual({ maxTurns: 6, maxTokens: 4000, effort: "medium", maxToolCallsPerTurn: 6, maxToolResultChars: 24_000, contextBudgetTokens: 80_000 });
    const f = fake(Array.from({ length: 10 }, () => msg([toolUse("t")], "tool_use")));
    const events: AgentEvent[] = [];
    const r = await runAgent({ client: f.client, model: "haiku", question: "q?", ctx: ctx(), onEvent: (e) => events.push(e) });
    expect(f.params).toHaveLength(6);
    expect(r.stopReason).toBe("max_turns");
    expect(f.params[0]).toMatchObject({ max_tokens: 4000, output_config: { effort: "medium" } });
  });
});

describe("tool fan-out cap", () => {
  it("runs the first 6 tool_use blocks; each extra one gets an is_error tool_result", async () => {
    const uses = Array.from({ length: 9 }, (_, i) => toolUse(`t${i + 1}`));
    const f = fake([msg(uses, "tool_use"), msg([text("Done.")], "end_turn")]);
    const events: AgentEvent[] = [];
    const r = await runAgent({ client: f.client, model: "haiku", question: "q?", ctx: ctx(), onEvent: (e) => events.push(e) });
    expect(r.answer).toBe("Done.");
    expect(events.filter((e) => e.type === "tool_call")).toHaveLength(6);
    expect(r.toolCalls).toHaveLength(6);
    const blocks = f.sent(1)[2]!.content as Anthropic.Beta.BetaToolResultBlockParam[];
    expect(blocks.map((b) => b.tool_use_id)).toEqual(uses.map((u) => u.id));
    for (const b of blocks.slice(0, 6)) expect(b.is_error).toBeUndefined();
    for (const b of blocks.slice(6)) {
      expect(b.is_error).toBe(true);
      expect(JSON.parse(b.content as string)).toEqual({ ok: false, reason: "too many parallel tool calls (max 6)" });
    }
  });
});

describe("tool result cap", () => {
  it("capToolResult cuts to the cap and says how much was left out", () => {
    expect(capToolResult("short")).toBe("short");
    const s = "x".repeat(30_000);
    const out = capToolResult(s);
    expect(out.length).toBeLessThanOrEqual(24_000);
    const m = /…\[truncated: (\d+) chars omitted\]$/.exec(out)!;
    expect(m).not.toBeNull();
    const kept = out.length - m[0].length;
    expect(Number(m[1])).toBe(30_000 - kept);
    expect(out.slice(0, kept)).toBe(s.slice(0, kept));
    expect(capToolResult("abcdefghij".repeat(10), 50).length).toBeLessThanOrEqual(50);
  });

  it("a huge tool output reaches the model capped", async () => {
    const f = fake([msg([toolUse("t1")], "tool_use"), msg([text("ok")], "end_turn")]);
    const r = await runAgent({ client: f.client, model: "haiku", question: "q?", ctx: ctx("n".repeat(50_000)) });
    const block = (f.sent(1)[2]!.content as Anthropic.Beta.BetaToolResultBlockParam[])[0]!;
    expect((block.content as string).length).toBeLessThanOrEqual(RUN_LIMITS.maxToolResultChars);
    expect(block.content as string).toMatch(/…\[truncated: \d+ chars omitted\]$/);
    // What the graders see (toolOutputs) is the full output.
    expect(JSON.stringify(r.toolOutputs[0]).length).toBeGreaterThan(50_000);
  });
});

describe("context budget", () => {
  it("stops before a request estimated over 80k tokens and keeps the text so far", async () => {
    const f = fake([msg([text("Checking the league."), toolUse("t1")], "tool_use", 79_990), msg([text("never")], "end_turn")]);
    const events: AgentEvent[] = [];
    const r = await runAgent({ client: f.client, model: "haiku", question: "q?", ctx: ctx(), onEvent: (e) => events.push(e) });
    expect(f.params).toHaveLength(1);
    expect(r.stopReason).toBe("context_budget");
    expect(r.answer).toBe("Checking the league.");
    expect(events.at(-1)).toMatchObject({ type: "error", kind: "context_budget" });
  });

  it("counts new tool-result chars at 3 per token", async () => {
    // 60k prompt + 5 output + a ~20k-char result / 3 ≈ 66.8k: under budget, so the next request goes out.
    const f = fake([msg([toolUse("t1")], "tool_use", 60_000), msg([text("fine")], "end_turn")]);
    const r = await runAgent({ client: f.client, model: "haiku", question: "q?", ctx: ctx("n".repeat(20_000)) });
    expect(r.answer).toBe("fine");
    // 75k prompt + a capped 24k-char result (8k tokens) = ~83k: over, so it stops.
    const g = fake([msg([toolUse("t1")], "tool_use", 75_000), msg([text("no")], "end_turn")]);
    const r2 = await runAgent({ client: g.client, model: "haiku", question: "q?", ctx: ctx("n".repeat(50_000)) });
    expect(r2.stopReason).toBe("context_budget");
    expect(r2.answer).toBe("");
  });
});

describe("long-context price tier", () => {
  it("prices a Haiku request whose prompt is above 100K tokens at 0.50 / 2.50", async () => {
    const { costUsd, PRICES } = await import("../src/index.js");
    expect(costUsd("haiku", { input: 100_000, output: 1000, cacheRead: 0, cacheWrite: 0 })).toBeCloseTo((100_000 * 0.1 + 1000 * 0.5) / 1e6, 12);
    // The prompt counts cache reads and writes too.
    expect(costUsd("haiku", { input: 50_000, output: 1000, cacheRead: 40_000, cacheWrite: 10_001 })).toBeCloseTo(
      (50_000 * 0.5 + 1000 * 2.5 + 40_000 * 0.05 + 10_001 * 0.625) / 1e6,
      12,
    );
    expect(PRICES.sonnet.longContext).toBeUndefined();
    expect(PRICES.opus.longContext).toBeUndefined();
    expect(costUsd("sonnet", { input: 500_000, output: 0, cacheRead: 0, cacheWrite: 0 })).toBeCloseTo(1, 12);
  });
});
