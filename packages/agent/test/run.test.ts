import Anthropic from "@anthropic-ai/sdk";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createFixtureSource } from "sleeper";
import type { ToolContext } from "tools";
import { costUsd, PRICES, runAgent, SYSTEM_PROMPT, type AgentClient, type AgentEvent } from "../src/index.js";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "../../../fixtures/nba-2026");
const LEAGUE = "900000000000000001";
const ctx: ToolContext = { src: createFixtureSource(FIX), sport: "nba", season: "2026", week: 10, leagueId: LEAGUE };

type Msg = Anthropic.Beta.BetaMessage;
type Params = Anthropic.Beta.MessageCreateParamsNonStreaming;

const usage = (o: Partial<Msg["usage"]> = {}) =>
  ({
    input_tokens: 10,
    output_tokens: 5,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    iterations: null,
    ...o,
  }) as Msg["usage"];

function msg(content: unknown[], stop_reason: string, extra: Record<string, unknown> = {}): Msg {
  return {
    id: "msg_x",
    type: "message",
    role: "assistant",
    model: "claude-haiku-5-5",
    content,
    stop_reason,
    stop_sequence: null,
    usage: usage(),
    ...extra,
  } as unknown as Msg;
}
const toolUse = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });
const text = (t: string) => ({ type: "text", text: t, citations: null });

/** A fake client that replays scripted responses (or throws scripted errors) and records every request. */
function fake(script: Array<Msg | Error>) {
  const requests: Params[] = [];
  const snapshots: string[] = [];
  let i = 0;
  const client: AgentClient = {
    beta: {
      messages: {
        async create(params) {
          requests.push(params);
          snapshots.push(JSON.stringify(params.messages));
          const next = script[i++];
          if (!next) throw new Error("script exhausted");
          if (next instanceof Error) throw next;
          return next;
        },
      },
    },
  };
  return { client, requests, snapshots };
}

const run = (client: AgentClient, extra: Partial<Parameters<typeof runAgent>[0]> = {}) =>
  runAgent({ client, model: "haiku", question: "Who should I start?", ctx, ...extra });

describe("runAgent", () => {
  it("executes parallel tool calls and returns results in one user message", async () => {
    const f = fake([
      msg([toolUse("t1", "get_league", { league_id: LEAGUE }), toolUse("t2", "get_rosters", { league_id: LEAGUE })], "tool_use"),
      msg([text("Start A.")], "end_turn"),
    ]);
    const events: AgentEvent[] = [];
    const r = await run(f.client, { onEvent: (e) => events.push(e), rosterId: 3 });
    expect(r.answer).toBe("Start A.");
    expect(r.turns).toBe(2);
    expect(r.toolCalls.map((c) => c.name)).toEqual(["get_league", "get_rosters"]);
    expect(r.toolOutputs.every((o) => o.ok)).toBe(true);
    const second = f.requests[1]!.messages;
    expect(second).toHaveLength(3); // user, assistant, ONE user message with both results
    const last = second[2]!;
    expect(last.role).toBe("user");
    const blocks = last.content as Anthropic.Beta.BetaToolResultBlockParam[];
    expect(blocks.map((b) => [b.type, b.tool_use_id])).toEqual([
      ["tool_result", "t1"],
      ["tool_result", "t2"],
    ]);
    expect(events.map((e) => e.type)).toEqual(["tool_call", "tool_call", "tool_result", "tool_result", "final"]);
    const first = f.requests[0]!.messages[0]!.content as string;
    expect(first).toBe(`League: ${LEAGUE} · Sport: nba · Season: 2026 · Week: 10 · Your roster_id: 3\n\nWho should I start?`);
  });

  it("appends assistant content unchanged", async () => {
    const content = [
      { type: "thinking", thinking: "", signature: "sig-abc123" },
      text("Let me look."),
      toolUse("t1", "get_league", { league_id: LEAGUE }),
    ];
    const f = fake([msg(content, "tool_use"), msg([text("Done.")], "end_turn")]);
    await run(f.client);
    const assistant = f.requests[1]!.messages[1]!;
    expect(assistant.role).toBe("assistant");
    expect(assistant.content).toEqual(content);
  });

  it("tool failure sent with is_error", async () => {
    const f = fake([
      msg([toolUse("t1", "get_league", { league_id: "no-such-league" }), toolUse("t2", "nope", {})], "tool_use"),
      msg([text("Data unavailable.")], "end_turn"),
    ]);
    const r = await run(f.client);
    expect(r.toolCalls.map((c) => c.ok)).toEqual([false, false]);
    const blocks = f.requests[1]!.messages[2]!.content as Anthropic.Beta.BetaToolResultBlockParam[];
    expect(blocks.every((b) => b.is_error === true)).toBe(true);
    expect(JSON.parse(blocks[1]!.content as string)).toEqual({ ok: false, reason: "unknown tool" });
  });

  it("stops at maxTurns with error event", async () => {
    const call = () => msg([toolUse("t", "get_league", { league_id: LEAGUE })], "tool_use");
    const f = fake([call(), call(), call()]);
    const events: AgentEvent[] = [];
    const r = await run(f.client, { maxTurns: 2, onEvent: (e) => events.push(e) });
    expect(r.turns).toBe(2);
    expect(r.stopReason).toBe("max_turns");
    expect(f.requests).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ type: "error", kind: "max_turns" });
  });

  it("refusal yields refusal event", async () => {
    const f = fake([msg([], "refusal", { stop_details: { type: "refusal", category: null, explanation: null } })]);
    const events: AgentEvent[] = [];
    const r = await run(f.client, { onEvent: (e) => events.push(e) });
    expect(r.answer).toBe("I can't help with that one.");
    expect(r.stopReason).toBe("refusal");
    expect(events).toEqual([{ type: "error", kind: "refusal", message: "I can't help with that one." }]);
  });

  it("adds fallbacks only for sonnet and opus", async () => {
    const seen: Record<string, Params> = {};
    for (const model of ["haiku", "sonnet", "opus"] as const) {
      const f = fake([msg([text("ok")], "end_turn")]);
      await run(f.client, { model });
      seen[model] = f.requests[0]!;
    }
    for (const m of ["sonnet", "opus"]) {
      expect(seen[m]!.fallbacks).toBe("default");
      expect(seen[m]!.betas).toEqual(["server-side-fallback-2026-07-01"]);
    }
    expect(seen.haiku).not.toHaveProperty("fallbacks");
    expect(seen.haiku).not.toHaveProperty("betas");
    for (const p of Object.values(seen)) {
      expect(p.tool_choice).toEqual({ type: "auto" });
      expect(p.cache_control).toEqual({ type: "ephemeral" });
      expect(p.output_config).toEqual({ effort: "medium" });
      expect(p).not.toHaveProperty("thinking");
      expect(p.max_tokens).toBe(4000);
    }
    expect(seen.opus!.model).toBe("claude-opus-5-5");
  });

  it("tool output never placed in system prompt", async () => {
    const f = fake([
      msg([toolUse("t1", "get_rosters", { league_id: LEAGUE })], "tool_use"),
      msg([toolUse("t2", "get_league", { league_id: LEAGUE })], "tool_use"),
      msg([text("Done.")], "end_turn"),
    ]);
    const r = await run(f.client);
    for (const req of f.requests) expect(req.system).toBe(SYSTEM_PROMPT);
    const outText = JSON.stringify(r.toolOutputs[0]);
    expect(outText.length).toBeGreaterThan(50);
    for (const req of f.requests) {
      expect(String(req.system)).not.toContain(outText.slice(0, 40));
      // Tool output text appears only inside tool_result blocks.
      for (const m of req.messages) {
        if (m.role === "user" && typeof m.content === "string") expect(m.content).not.toContain(outText.slice(0, 40));
        if (m.role === "assistant") expect(JSON.stringify(m.content)).not.toContain(outText.slice(0, 40));
      }
    }
    const results = f.requests[1]!.messages[2]!.content as Anthropic.Beta.BetaToolResultBlockParam[];
    expect(results[0]!.content).toBe(outText);
  });

  it("costUsd sums usage at model prices", async () => {
    const u = { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 };
    expect(costUsd("haiku", u)).toBeCloseTo(0.1 + 0.5 + PRICES.haiku.cacheRead + PRICES.haiku.cacheWrite, 10);
    expect(costUsd("sonnet", u)).toBeCloseTo(2 + 10 + 0.1 + 2.5, 10);
    expect(costUsd("opus", u)).toBeCloseTo(4 + 20 + 0.2 + 5, 10);
    expect(costUsd("sonnet", { input: 500, output: 200, cacheRead: 0, cacheWrite: 0 })).toBeCloseTo(0.003, 10);

    const f = fake([
      msg([toolUse("t1", "get_league", { league_id: LEAGUE })], "tool_use", {
        usage: usage({ input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 400 }),
      }),
      msg([text("ok")], "end_turn", {
        model: "claude-opus-5-5",
        usage: usage({ input_tokens: 20, output_tokens: 30, cache_read_input_tokens: 400, iterations: [{ type: "fallback_message" }] as never }),
      }),
    ]);
    const r = await run(f.client, { model: "opus" });
    expect(r.usage).toEqual({ input: 120, output: 80, cacheRead: 400, cacheWrite: 400 });
    expect(r.costUsd).toBeCloseTo(costUsd("opus", r.usage), 12);
    expect(r.servedBy).toBe("claude-opus-5-5");
    expect(r.fallbackRan).toBe(true);
  });
});

describe("runAgent API errors", () => {
  const h = new Headers();
  const cases: Array<[string, Error, string]> = [
    ["rate limit", new Anthropic.RateLimitError(429, { error: { message: "slow down" } }, "slow down", h), "api"],
    ["auth", new Anthropic.AuthenticationError(401, { error: { message: "bad key" } }, "bad key", h), "api"],
    ["credit", new Anthropic.BadRequestError(400, { error: { message: "Your credit balance is too low" } }, "Your credit balance is too low", h), "credit"],
    ["other bad request", new Anthropic.BadRequestError(400, { error: { message: "nope" } }, "nope", h), "api"],
    ["server", new Anthropic.InternalServerError(500, { error: { message: "boom" } }, "boom", h), "api"],
  ];
  for (const [name, err, kind] of cases) {
    it(`maps ${name} to a ${kind} error event and still returns a result`, async () => {
      const events: AgentEvent[] = [];
      const r = await run(fake([err]).client, { onEvent: (e) => events.push(e) });
      expect(r.answer).toBe("");
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: "error", kind });
    });
  }
  it("rethrows non-API exceptions", async () => {
    await expect(run(fake([new TypeError("bug")]).client)).rejects.toThrow("bug");
  });
});
