import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { MODELS, RUN_LIMITS, runAgent, type AgentClient, type AgentEvent, type RunOpts } from "agent";
import { createFixtureSource, type SleeperSource } from "sleeper";
import { describe, expect, it } from "vitest";
import { DEMO_MODEL } from "../demo.config";
import { abortableClient, createAskHandler, stubAllowed, type AskDeps } from "../lib/ask";
import { MAX_TURNS_TEXT, RESTING } from "../lib/events";
import { createRateLimiter, FIXTURE_LEAGUE_ID } from "../lib/guard";
import { STUB_EVENTS, stubRunAgent } from "../lib/stub";
import { createMemorySource } from "../lib/fixture-source";
import { FIXTURE_JSON } from "../lib/fixture-data.generated";
import { fakeSource, neverAgent, readLines, replayAgent, STATE } from "./helpers";

const FIXTURES = join(import.meta.dirname, "../../../fixtures/nba-2026");
const KEY = "sk-ant-api03-TOPSECRETKEY";
const noClient: AgentClient = { beta: { messages: { create: () => Promise.reject(new Error("no API calls in tests")) } } };

function handler(over: Partial<AskDeps> = {}) {
  return createAskHandler({
    runAgent: neverAgent(),
    apiKey: () => KEY,
    makeClient: () => noClient,
    liveSource: fakeSource({ "state/nba": STATE }),
    fixtureSource: createMemorySource(FIXTURE_JSON),
    limiter: createRateLimiter({ max: 10, windowMs: 600_000 }),
    globalLimiter: createRateLimiter({ max: 60, windowMs: 3_600_000 }),
    ...over,
  });
}

const post = (body: unknown, signal?: AbortSignal) =>
  new Request("http://localhost/api/ask", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.4" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });

describe("POST /api/ask: key and stub mode", () => {
  it("returns the resting message, not a crash, when ANTHROPIC_API_KEY is missing", async () => {
    for (const apiKey of [undefined, "", "   "]) {
      const never = neverAgent();
      const res = await handler({ apiKey: () => apiKey, runAgent: never })(post({ question: "Who should I start?" }));
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: RESTING });
      expect(never.calls).toBe(0);
    }
  });

  it("stub mode needs DEMO_STUB_AGENT=1 and a non-production NODE_ENV", () => {
    expect(stubAllowed("development", "1")).toBe(true);
    expect(stubAllowed("test", "1")).toBe(true);
    expect(stubAllowed(undefined, "1")).toBe(true);
    expect(stubAllowed("production", "1")).toBe(false);
    expect(stubAllowed("development", undefined)).toBe(false);
    expect(stubAllowed("development", "true")).toBe(false);
  });

  it("stub agent replays 2 tool calls then an answer, without a key", async () => {
    const res = await handler({ stub: true, apiKey: () => undefined, runAgent: stubRunAgent })(post({ question: "Who should I start?" }));
    expect(res.status).toBe(200);
    const lines = (await readLines(res)) as { type: string }[];
    expect(lines.filter((l) => l.type === "tool_call")).toHaveLength(2);
    expect(lines.at(-1)?.type).toBe("final");
    expect(STUB_EVENTS.filter((e) => e.type === "tool_call")).toHaveLength(2);
  });
});

describe("POST /api/ask: streaming", () => {
  it("streams scrubbed NDJSON: no raw input, no raw error text, no key", async () => {
    const events: AgentEvent[] = [
      { type: "tool_call", name: "get_rosters", input: { league_id: FIXTURE_LEAGUE_ID, secret_blob: "x".repeat(2000) } },
      { type: "tool_result", name: "get_rosters", ok: true, ms: 40 },
      { type: "error", kind: "max_turns", message: `Stopped after 6 turns ${KEY}` },
    ];
    const res = await handler({ runAgent: replayAgent(events) })(post({ question: "How is my team?" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/x-ndjson; charset=utf-8");
    expect(res.headers.get("cache-control")).toContain("no-store");
    const text = await res.clone().text();
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("secret_blob");
    expect(text.endsWith("\n")).toBe(true);
    const lines = await readLines(res);
    expect(lines).toEqual([
      { type: "tool_call", name: "get_rosters", args: expect.any(String) },
      { type: "tool_result", name: "get_rosters", ok: true, ms: 40 },
      { type: "error", kind: "unavailable", message: MAX_TURNS_TEXT },
    ]);
  });

  it("runs the demo model on RUN_LIMITS (no overrides, like the evals) with the fixture roster", async () => {
    const seen: RunOpts[] = [];
    const res = await handler({ runAgent: replayAgent([{ type: "final", answer: "ok" }], seen) })(post({ question: "Who should I start?" }));
    await res.text();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ model: DEMO_MODEL, rosterId: 1, question: "Who should I start?" });
    for (const k of ["maxTurns", "maxTokens", "effort"]) expect(seen[0]).not.toHaveProperty(k);
    // runAgent's effective limits are RUN_LIMITS (asserted in packages/agent/test/limits.test.ts).
    expect(RUN_LIMITS).toMatchObject({ maxTurns: 6, maxTokens: 4000, effort: "medium" });
    expect(seen[0]?.ctx).toMatchObject({ leagueId: FIXTURE_LEAGUE_ID, sport: "nba", season: "2026", week: 10 });
    expect(MODELS[DEMO_MODEL]).toMatch(/^claude-(haiku|sonnet|opus)-5-5$/);
  });

  it("a crash inside the agent ends the stream with the resting message, no stack", async () => {
    const crash = async (): Promise<never> => {
      throw new TypeError(`Cannot read properties of undefined ${KEY} at /var/task/route.js:1:1`);
    };
    const res = await handler({ runAgent: crash })(post({ question: "Who should I start?" }));
    const text = await res.clone().text();
    expect(text).not.toMatch(/TypeError|route\.js|TOPSECRET/);
    expect(await readLines(res)).toEqual([{ type: "error", kind: "unavailable", message: RESTING }]);
  });

  it("validation errors are JSON with 400 / 429 and never reach Sleeper or the model", async () => {
    const live = fakeSource({ "state/nba": STATE });
    const h = handler({ liveSource: live, limiter: createRateLimiter({ max: 1, windowMs: 600_000 }), runAgent: replayAgent([{ type: "final", answer: "ok" }]) });
    const bad = await h(post({ question: "x".repeat(600), league: "123456789" }));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: expect.any(String) });
    const limited = await h(post({ question: "Who should I start?", league: "123456789" }));
    expect(limited.status).toBe(429);
    expect(live.calls).toEqual([]);
  });

  it("a client disconnect aborts the run's signal", async () => {
    let signal: AbortSignal | undefined;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slowAgent = async (opts: RunOpts) => {
      opts.onEvent?.({ type: "tool_call", name: "get_rosters", input: {} });
      await gate;
      return (await replayAgent([])(opts));
    };
    const ctl = new AbortController();
    const res = await handler({
      runAgent: slowAgent,
      makeClient: (_k, s) => {
        signal = s;
        return noClient;
      },
    })(post({ question: "Who should I start?" }, ctl.signal));
    const reader = res.body!.getReader();
    await reader.read(); // the first event arrived
    expect(signal?.aborted).toBe(false);
    await reader.cancel();
    expect(signal?.aborted).toBe(true);
    release();
  });
});

describe("POST /api/ask: deadline and global cap", () => {
  it("the deadline counts from handler entry and always ends the stream with a terminal event", async () => {
    let t = 0;
    const slowLive: SleeperSource = {
      get: async <T,>(p: string): Promise<T> => {
        t += 40; // each Sleeper call "takes" 40 ms of the request's time
        return (p === "state/nba" ? STATE : { league_id: "123456789", sport: "nba", season: "2026" }) as T;
      },
    };
    const hang = async (opts: RunOpts) => {
      opts.onEvent?.({ type: "tool_call", name: "get_rosters", input: {} });
      return new Promise<never>(() => {}); // never returns
    };
    const res = await handler({ runAgent: hang, liveSource: slowLive, deadlineMs: 100, now: () => t })(
      post({ question: "Who should I start?", league: "123456789" }),
    );
    // 80 ms went on league checks, so only 20 ms of real time remain for the run.
    const t0 = Date.now();
    const lines = await readLines(res);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(lines.at(-1)).toEqual({ type: "error", kind: "unavailable", message: MAX_TURNS_TEXT });
    expect(lines.filter((l) => (l as { type: string }).type === "error")).toHaveLength(1);
  });

  it("a request already past the deadline never starts the model", async () => {
    let t = 0;
    const never = neverAgent();
    const live: SleeperSource = { get: async <T,>(p: string) => ((t += 1000), (p === "state/nba" ? STATE : { league_id: "123456789", sport: "nba", season: "2026" })) as T };
    const res = await handler({ runAgent: never, liveSource: live, deadlineMs: 500, now: () => t })(post({ question: "Who?", league: "123456789" }));
    expect(await readLines(res)).toEqual([{ type: "error", kind: "unavailable", message: MAX_TURNS_TEXT }]);
    expect(never.calls).toBe(0);
  });

  it("caps model runs per instance; only requests that reach the model count", async () => {
    const globalLimiter = createRateLimiter({ max: 2, windowMs: 3_600_000 });
    const h = handler({ globalLimiter, limiter: createRateLimiter({ max: 100, windowMs: 1000 }), runAgent: replayAgent([{ type: "final", answer: "ok" }]) });
    // Rejected before the model (bad league): not counted.
    for (let i = 0; i < 3; i++) expect((await h(post({ question: "Who should I start?", league: "1234" }))).status).toBe(400);
    expect((await h(post({ question: "Who should I start?" }))).status).toBe(200);
    expect((await h(post({ question: "Who should I start?" }))).status).toBe(200);
    const third = await h(post({ question: "Who should I start?" }));
    expect(third.status).toBe(503);
    expect(await third.json()).toEqual({ error: RESTING });
  });
});

describe("credit error end to end", () => {
  it("a spend-limit error from the SDK, through the real runAgent and the handler, streams only the resting text", async () => {
    const raw = "Your credit balance is too low to access the Anthropic API. request_id=req_011";
    const sdk = {
      beta: { messages: { create: () => Promise.reject(new Anthropic.PaymentRequiredError(402, { type: "error", error: { type: "billing_error", message: raw } }, raw, new Headers())) } },
    } as unknown as Anthropic;
    const res = await handler({ runAgent, makeClient: (_k, s) => abortableClient(sdk, s) })(post({ question: "Who should I start?" }));
    const text = await res.clone().text();
    expect(text).not.toContain("credit");
    expect(text).not.toContain("req_011");
    expect(await readLines(res)).toEqual([{ type: "error", kind: "unavailable", message: RESTING }]);
  });
});

describe("abortableClient", () => {
  it("passes the signal to the SDK and makes no request once aborted (real runAgent loop)", async () => {
    const ctl = new AbortController();
    const calls: { signal?: AbortSignal | null }[] = [];
    const sdk = {
      beta: {
        messages: {
          create(_p: unknown, o?: { signal?: AbortSignal | null }) {
            calls.push({ signal: o?.signal });
            ctl.abort(); // the visitor leaves while the tools run
            return Promise.resolve({
              id: "m1",
              type: "message",
              role: "assistant",
              model: MODELS.haiku,
              content: [{ type: "tool_use", id: "t1", name: "get_league", input: {} }],
              stop_reason: "tool_use",
              stop_sequence: null,
              usage: { input_tokens: 10, output_tokens: 5 },
            });
          },
        },
      },
    } as unknown as Anthropic;
    const events: AgentEvent[] = [];
    const r = await runAgent({
      client: abortableClient(sdk, ctl.signal),
      model: "haiku",
      question: "What league is this?",
      ctx: { src: createFixtureSource(FIXTURES), sport: "nba", season: "2026", week: 10, leagueId: FIXTURE_LEAGUE_ID },
      onEvent: (e) => events.push(e),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.signal).toBe(ctl.signal);
    expect(r.turns).toBe(1);
    expect(events.at(-1)).toMatchObject({ type: "error", kind: "api" });
  });
});
