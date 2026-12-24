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
  /** Messages exactly as sent on request i (the loop keeps mutating one array, so never assert on requests[i].messages). */
  const sent = (i: number) => JSON.parse(snapshots[i]!) as Params["messages"];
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
  return { client, requests, snapshots, sent };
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
    const second = f.sent(1);
    expect(second).toHaveLength(3); // user, assistant, ONE user message with both results
    const last = second[2]!;
    expect(last.role).toBe("user");
    const blocks = last.content as Anthropic.Beta.BetaToolResultBlockParam[];
    expect(blocks.map((b) => [b.type, b.tool_use_id])).toEqual([
      ["tool_result", "t1"],
      ["tool_result", "t2"],
    ]);
    expect(events.map((e) => e.type)).toEqual(["tool_call", "tool_call", "tool_result", "tool_result", "final"]);
    const first = f.sent(0)[0]!.content as string;
    expect(first).toBe(`League: ${LEAGUE} · Sport: nba · Season: 2026 · Week: 10 · Your roster_id: 3\n\nWho should I start?`);
  });

  it("appends assistant content unchanged", async () => {
    const content = [
      { type: "thinking", thinking: "", signature: "sig-abc123" },
      { type: "redacted_thinking", data: "opaque-redacted-data" },
      { type: "fallback", from: { model: "claude-opus-5-6" }, to: { model: "claude-sonnet-5-6" }, trigger: { type: "refusal", category: null } },
      text("Let me look."),
      toolUse("t1", "get_league", { league_id: LEAGUE }),
    ];
    const before = structuredClone(content);
    const f = fake([msg(content, "tool_use"), msg([text("Done.")], "end_turn")]);
    await run(f.client);
    const assistant = f.sent(1)[1]!;
    expect(assistant.role).toBe("assistant");
    expect(assistant.content).toEqual(before);
  });

  it("tool failure sent with is_error", async () => {
    const f = fake([
      msg([toolUse("t1", "get_league", { league_id: "no-such-league" }), toolUse("t2", "nope", {})], "tool_use"),
      msg([text("Data unavailable.")], "end_turn"),
    ]);
    const r = await run(f.client);
    expect(r.toolCalls.map((c) => c.ok)).toEqual([false, false]);
    const blocks = f.sent(1)[2]!.content as Anthropic.Beta.BetaToolResultBlockParam[];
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
    // The tool calls on the last allowed turn are not executed or recorded.
    expect(r.toolCalls).toHaveLength(1);
    expect(r.toolOutputs).toHaveLength(1);
    expect(events.filter((e) => e.type === "tool_call")).toHaveLength(1);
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
    expect(seen.opus!.model).toBe("claude-opus-5-6");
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
      for (const m of f.sent(f.requests.indexOf(req))) {
        if (m.role === "user" && typeof m.content === "string") expect(m.content).not.toContain(outText.slice(0, 40));
        if (m.role === "assistant") expect(JSON.stringify(m.content)).not.toContain(outText.slice(0, 40));
      }
    }
    const results = f.sent(1)[2]!.content as Anthropic.Beta.BetaToolResultBlockParam[];
    expect(results[0]!.content).toBe(outText);
  });

  it("costUsd sums usage at model prices", async () => {
    const u = { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 };
    // A 3M-token prompt is on Haiku's long-context card (changed on purpose when the tier was added).
    expect(costUsd("haiku", u)).toBeCloseTo(0.5 + 2.5 + 0.05 + 0.625, 10);
    expect(costUsd("haiku", { input: 20_000, output: 1000, cacheRead: 30_000, cacheWrite: 40_000 })).toBeCloseTo(
      (20_000 * 0.1 + 1000 * 0.5 + 30_000 * PRICES.haiku.cacheRead + 40_000 * PRICES.haiku.cacheWrite) / 1e6,
      12,
    );
    expect(costUsd("sonnet", u)).toBeCloseTo(2 + 10 + 0.1 + 2.5, 10);
    expect(costUsd("opus", u)).toBeCloseTo(4 + 20 + 0.2 + 5, 10);
    expect(costUsd("sonnet", { input: 500, output: 200, cacheRead: 0, cacheWrite: 0 })).toBeCloseTo(0.003, 10);

    const f = fake([
      msg([toolUse("t1", "get_league", { league_id: LEAGUE })], "tool_use", {
        model: "claude-opus-5-6",
        usage: usage({ input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 400 }),
      }),
      msg([text("ok")], "end_turn", {
        model: "claude-opus-5-6",
        usage: usage({ input_tokens: 20, output_tokens: 30, cache_read_input_tokens: 400, iterations: [{ type: "fallback_message", model: "claude-opus-5-6", input_tokens: 20, output_tokens: 30, cache_read_input_tokens: 400, cache_creation_input_tokens: 0 }] as never }),
      }),
    ]);
    const r = await run(f.client, { model: "opus" });
    expect(r.usage).toEqual({ input: 120, output: 80, cacheRead: 400, cacheWrite: 400 });
    expect(r.costUsd).toBeCloseTo(costUsd("opus", r.usage), 12);
    expect(r.servedBy).toBe("claude-opus-5-6");
    expect(r.fallbackRan).toBe(true);
  });
});

describe("runAgent edge paths", () => {
  const league = () => toolUse("t1", "get_league", { league_id: LEAGUE });

  it("refusal on turn 2 keeps the turn-1 tool calls", async () => {
    const f = fake([msg([league()], "tool_use"), msg([], "refusal")]);
    const r = await run(f.client);
    expect(r.stopReason).toBe("refusal");
    expect(r.toolCalls.map((c) => c.name)).toEqual(["get_league"]);
    expect(r.toolOutputs).toHaveLength(1);
    expect(r.turns).toBe(2);
    expect(r.usage.input).toBe(20);
  });

  it("API error on turn 2 keeps the turn-1 tool calls and usage", async () => {
    const err = new Anthropic.RateLimitError(429, { error: { message: "slow" } }, "slow", new Headers());
    const f = fake([msg([league()], "tool_use"), err]);
    const events: AgentEvent[] = [];
    const r = await run(f.client, { onEvent: (e) => events.push(e) });
    expect(r.toolCalls.map((c) => c.name)).toEqual(["get_league"]);
    expect(r.turns).toBe(1);
    expect(r.usage.input).toBe(10);
    expect(r.answer).toBe("");
    expect(events.at(-1)).toMatchObject({ type: "error", kind: "rate_limit" });
  });

  it("max_tokens returns the partial text with an error event", async () => {
    const f = fake([msg([text("Partial ans")], "max_tokens")]);
    const events: AgentEvent[] = [];
    const r = await run(f.client, { onEvent: (e) => events.push(e) });
    expect(r.answer).toBe("Partial ans");
    expect(r.stopReason).toBe("max_tokens");
    expect(events).toEqual([{ type: "error", kind: "api", message: "The response was cut off (max_tokens)." }]);
  });

  it("pause_turn appends the assistant turn and resends", async () => {
    const paused = [text("Working...")];
    const f = fake([msg(paused, "pause_turn"), msg([text("Done.")], "end_turn")]);
    const r = await run(f.client);
    expect(r.answer).toBe("Done.");
    expect(r.turns).toBe(2);
    expect(r.toolCalls).toHaveLength(0);
    const second = f.sent(1);
    expect(second).toHaveLength(2);
    expect(second[1]).toEqual({ role: "assistant", content: paused });
  });

  it("unknown stop reason ends with an api error event and keeps the text", async () => {
    const f = fake([msg([text("hm")], "something_new")]);
    const events: AgentEvent[] = [];
    const r = await run(f.client, { onEvent: (e) => events.push(e) });
    expect(r.stopReason).toBe("something_new");
    expect(r.answer).toBe("hm");
    expect(events).toEqual([{ type: "error", kind: "api", message: "Unexpected stop_reason: something_new" }]);
  });

  it("prices each usage iteration at its own model", async () => {
    const it = (model: string | null, type: string, i: number, o: number, cr = 0, cw = 0) => ({
      type,
      model,
      input_tokens: i,
      output_tokens: o,
      cache_read_input_tokens: cr,
      cache_creation_input_tokens: cw,
      cache_creation: null,
    });
    const f = fake([
      msg([text("ok")], "end_turn", {
        model: "claude-sonnet-5-6",
        // top-level usage covers only the serving attempt; the declined opus attempt is in iterations
        usage: usage({
          input_tokens: 1000,
          output_tokens: 100,
          iterations: [it("claude-opus-5-6", "message", 5000, 10, 0, 2000), it("claude-sonnet-5-6", "fallback_message", 1000, 100, 2000)] as never,
        }),
      }),
    ]);
    const r = await run(f.client, { model: "opus" });
    expect(r.usage).toEqual({ input: 6000, output: 110, cacheRead: 2000, cacheWrite: 2000 });
    const expected =
      costUsd("opus", { input: 5000, output: 10, cacheRead: 0, cacheWrite: 2000 }) +
      costUsd("sonnet", { input: 1000, output: 100, cacheRead: 2000, cacheWrite: 0 });
    expect(r.costUsd).toBeCloseTo(expected, 12);
    expect(r.costApprox).toBe(false);
    expect(r.fallbackRan).toBe(true);
    expect(r.servedBy).toBe("claude-sonnet-5-6");
  });

  it("flags costApprox when an iteration's model is not one of ours", async () => {
    const f = fake([
      msg([text("ok")], "end_turn", {
        usage: usage({
          iterations: [{ type: "message", model: "claude-mystery-9", input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }] as never,
        }),
      }),
    ]);
    const r = await run(f.client, { model: "sonnet" });
    expect(r.costApprox).toBe(true);
    expect(r.costUsd).toBeCloseTo(2, 10); // requested model's input price
  });
});

describe("runAgent API errors", () => {
  const h = new Headers();
  const cases: Array<[string, Error, string]> = [
    ["rate limit", new Anthropic.RateLimitError(429, { error: { message: "slow down" } }, "slow down", h), "rate_limit"],
    ["auth", new Anthropic.AuthenticationError(401, { error: { message: "bad key" } }, "bad key", h), "auth"],
    ["permission denied", new Anthropic.PermissionDeniedError(403, { error: { message: "no" } }, "no", h), "auth"],
    ["missing credentials", new Anthropic.CredentialsError("no key"), "auth"],
    ["overloaded", new Anthropic.OverloadedError(529, { error: { message: "busy" } }, "busy", h), "transient"],
    ["connection", new Anthropic.APIConnectionError({ message: "down" }), "transient"],
    ["connection timeout", new Anthropic.APIConnectionTimeoutError(), "transient"],
    ["request timeout 408", new Anthropic.RequestTimeoutError(408, { error: { message: "t" } }, "t", h), "transient"],
    ["conflict 409", new Anthropic.ConflictError(409, { error: { message: "c" } }, "c", h), "transient"],
    ["model not found 404", new Anthropic.NotFoundError(404, { error: { message: "nf" } }, "nf", h), "api"],
    ["unprocessable 422", new Anthropic.UnprocessableEntityError(422, { error: { message: "u" } }, "u", h), "api"],
    ["too large 413", new Anthropic.ContentTooLargeError(413, { error: { message: "l" } }, "l", h), "api"],
    ["credit", new Anthropic.BadRequestError(400, { error: { message: "Your credit balance is too low" } }, "Your credit balance is too low", h), "credit"],
    ["other bad request", new Anthropic.BadRequestError(400, { error: { message: "nope" } }, "nope", h), "api"],
    ["enforced spend limit", new Anthropic.EnforcedSpendLimitReachedError(429, { error: { message: "monthly cap" } }, "monthly cap", h), "credit"],
    ["contract spend limit", new Anthropic.ContractSpendLimitReachedError(429, { error: { message: "contract cap" } }, "contract cap", h), "credit"],
    ["payment required", new Anthropic.PaymentRequiredError(402, { error: { message: "billing" } }, "billing", h), "credit"],
    ["server", new Anthropic.InternalServerError(500, { error: { message: "boom" } }, "boom", h), "transient"],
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
