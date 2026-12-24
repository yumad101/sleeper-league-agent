import { createHttpSource, SleeperError, type SleeperSource } from "sleeper";
import { describe, expect, it } from "vitest";
import { createAskHandler, type AskDeps } from "../lib/ask";
import { RESTING, toUserMessage } from "../lib/events";
import { clientIp, createRateLimiter, FIXTURE_LEAGUE_ID, readJsonBody, resolveLeague, validateRequest } from "../lib/guard";
import { createMemorySource } from "../lib/fixture-source";
import { FIXTURE_JSON } from "../lib/fixture-data.generated";
import { fakeSource, nbaLeague, neverAgent, STATE } from "./helpers";

const fresh = () => ({ limiter: createRateLimiter({ max: 10, windowMs: 600_000 }) });

function handler(over: Partial<AskDeps> = {}) {
  return createAskHandler({
    runAgent: neverAgent(),
    apiKey: () => "sk-test-key",
    makeClient: () => ({ beta: { messages: { create: () => Promise.reject(new Error("no API calls in tests")) } } }),
    liveSource: fakeSource({ "state/nba": STATE }),
    fixtureSource: createMemorySource(FIXTURE_JSON),
    limiter: createRateLimiter({ max: 10, windowMs: 600_000 }),
    globalLimiter: createRateLimiter({ max: 60, windowMs: 3_600_000 }),
    ...over,
  });
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/ask", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("validateRequest", () => {
  it("rejects 600-char question", () => {
    const r = validateRequest({ question: "a".repeat(600) }, "1.1.1.1", fresh());
    expect(r).toMatchObject({ ok: false, status: 400 });
  });

  it("accepts 3–500 chars after trimming, and rejects shorter", () => {
    expect(validateRequest({ question: "  a".padEnd(500, "b") + "   " }, "ip", fresh())).toMatchObject({ ok: true });
    expect(validateRequest({ question: "  hi  " }, "ip", fresh())).toMatchObject({ ok: false, status: 400 });
    expect(validateRequest({ question: "a".repeat(501) }, "ip", fresh())).toMatchObject({ ok: false, status: 400 });
    const ok = validateRequest({ question: "  Who is hot?  " }, "ip", fresh());
    expect(ok).toEqual({ ok: true, value: { question: "Who is hot?" } });
  });

  it("rejects wrong shapes, wrong types and extra keys", () => {
    for (const body of [null, "q", 42, [], {}, { question: 5 }, { question: "valid q", league: 5 }, { question: "valid q", extra: 1 }]) {
      expect(validateRequest(body, "ip", fresh())).toMatchObject({ ok: false, status: 400 });
    }
  });

  it("checks league ids (5–25 digits) and usernames ([A-Za-z0-9_], ≤ 40)", () => {
    const v = (league: string) => validateRequest({ question: "Who is hot?", league }, "ip", fresh());
    expect(v("12345")).toMatchObject({ ok: true, value: { league: "12345" } });
    expect(v("1".repeat(25))).toMatchObject({ ok: true });
    expect(v("1234")).toMatchObject({ ok: false, status: 400 });
    expect(v("1".repeat(26))).toMatchObject({ ok: false, status: 400 });
    expect(v("some_user9")).toMatchObject({ ok: true, value: { league: "some_user9" } });
    expect(v("a".repeat(40))).toMatchObject({ ok: true });
    expect(v("a".repeat(41))).toMatchObject({ ok: false, status: 400 });
    for (const bad of ["bad-name", "a b", "../x", "x?y=1", "名前"]) expect(v(bad)).toMatchObject({ ok: false, status: 400 });
    // Blank means the default league.
    expect(v("   ")).toEqual({ ok: true, value: { question: "Who is hot?" } });
  });

  it("rate limits 11th request", () => {
    const opts = { ...fresh(), now: 1_000 };
    for (let i = 0; i < 10; i++) expect(validateRequest({ question: "Who is hot?" }, "9.9.9.9", opts)).toMatchObject({ ok: true });
    expect(validateRequest({ question: "Who is hot?" }, "9.9.9.9", opts)).toMatchObject({ ok: false, status: 429 });
    // Another IP is unaffected; the window slides.
    expect(validateRequest({ question: "Who is hot?" }, "8.8.8.8", opts)).toMatchObject({ ok: true });
    expect(validateRequest({ question: "Who is hot?" }, "9.9.9.9", { ...opts, now: 1_000 + 600_001 })).toMatchObject({ ok: true });
  });
});

describe("clientIp", () => {
  it("reads the first x-forwarded-for hop, else unknown", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": " 203.0.113.7 , 10.0.0.1" }))).toBe("203.0.113.7");
    expect(clientIp(new Headers())).toBe("unknown");
    expect(clientIp(new Headers({ "x-forwarded-for": " , " }))).toBe("unknown");
    expect(clientIp(new Headers({ "x-forwarded-for": "x".repeat(500) })).length).toBeLessThanOrEqual(64);
  });

  it("keys IPv6 by /64 and IPv4-mapped IPv6 as IPv4", () => {
    const ip = (v: string) => clientIp(new Headers({ "x-forwarded-for": v }));
    expect(ip("2001:db8:aaaa:bbbb:1:2:3:4")).toBe("2001:db8:aaaa:bbbb::/64");
    expect(ip("2001:0db8:aaaa:bbbb:ffff:ffff:ffff:ffff")).toBe("2001:db8:aaaa:bbbb::/64");
    expect(ip("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(ip("[2001:db8:aaaa:bbbb::9]:443")).toBe("2001:db8:aaaa:bbbb::/64");
    expect(ip("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(ip("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(ip("not:an::ip::x")).toBe("not:an::ip::x");
    // Two addresses in one /64 share a limit.
    const limiter = createRateLimiter({ max: 1, windowMs: 1000 });
    expect(limiter.hit(ip("2001:db8:1:2::a"), 0)).toBe(true);
    expect(limiter.hit(ip("2001:db8:1:2::b"), 0)).toBe(false);
    expect(limiter.hit(ip("2001:db8:1:3::a"), 0)).toBe(true);
  });
});

describe("readJsonBody", () => {
  it("rejects a non-JSON body and a body over 4 KB", async () => {
    expect(await readJsonBody(post("{not json"))).toMatchObject({ ok: false, status: 400 });
    expect(await readJsonBody(post({ question: "x".repeat(5000) }))).toMatchObject({ ok: false, status: 413 });
    // A lying (small) content-length still can't get more than 4 KB through.
    const big = new Request("http://localhost/api/ask", { method: "POST", body: "x".repeat(5000), headers: { "content-length": "10" } });
    expect(await readJsonBody(big)).toMatchObject({ ok: false, status: 413 });
    expect(await readJsonBody(post({ question: "fine" }))).toEqual({ ok: true, body: { question: "fine" } });
  });
});

describe("resolveLeague", () => {
  const fixture = createMemorySource(FIXTURE_JSON);

  it("no league → the bundled anonymized fixture league, roster 1", async () => {
    const r = await resolveLeague(fakeSource({}), undefined, { fixture });
    expect(r).toMatchObject({ ok: true, ctx: { sport: "nba", season: "2026", week: 10, leagueId: FIXTURE_LEAGUE_ID }, rosterId: 1 });
  });

  it("rejects nfl league", async () => {
    const src = fakeSource({ "state/nba": STATE, "league/123456789": nbaLeague("123456789", { sport: "nfl" }) });
    const r = await resolveLeague(src, "123456789", { fixture });
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.message).toMatch(/NBA/);
  });

  it("rejects a league from another season (compared with /v1/state/nba)", async () => {
    const src = fakeSource({ "state/nba": STATE, "league/123456789": nbaLeague("123456789", { season: "2025" }) });
    const r = await resolveLeague(src, "123456789", { fixture });
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.message).toMatch(/2026/);
  });

  it("accepts a current NBA league", async () => {
    const src = fakeSource({ "state/nba": STATE, "league/123456789": nbaLeague("123456789") });
    expect(await resolveLeague(src, "123456789", { fixture })).toMatchObject({
      ok: true,
      ctx: { sport: "nba", season: "2026", week: 10, leagueId: "123456789", src },
    });
  });

  it("username → that user's first current NBA league, with their roster", async () => {
    const src = fakeSource({
      "state/nba": STATE,
      "user/some_user": { user_id: "55555", display_name: "x" },
      "user/55555/leagues/nba/2026": [nbaLeague("777777", { sport: "nfl" }), nbaLeague("888888"), nbaLeague("999999")],
      "league/888888/rosters": [{ roster_id: 3, owner_id: "1" }, { roster_id: 4, owner_id: "55555" }],
    });
    expect(await resolveLeague(src, "some_user", { fixture })).toMatchObject({ ok: true, ctx: { leagueId: "888888" }, rosterId: 4 });
  });

  it("rejects an unknown user and a user with no current NBA league", async () => {
    expect(await resolveLeague(fakeSource({ "state/nba": STATE }), "nobody_here", { fixture })).toMatchObject({ ok: false });
    const src = fakeSource({ "state/nba": STATE, "user/some_user": { user_id: "55555", display_name: "x" }, "user/55555/leagues/nba/2026": [] });
    const r = await resolveLeague(src, "some_user", { fixture });
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.message).toMatch(/no NBA league/i);
  });

  it("gives all league checks one overall budget (20 s in production; 30 ms here)", async () => {
    // Each call answers just inside its own timeout; together they would take far longer.
    const slow: SleeperSource = { get: () => new Promise((r) => setTimeout(() => r(STATE as never), 20)) };
    const t0 = Date.now();
    const r = await resolveLeague(slow, "some_user", { fixture, budgetMs: 30 });
    expect(r).toEqual({ ok: false, message: "Sleeper didn't respond in time. Try again in a minute." });
    expect(Date.now() - t0).toBeLessThan(200);
  });

  it("turns a Sleeper timeout into a clear message (8 s in production; 20 ms here)", async () => {
    const hang: typeof fetch = () => new Promise(() => {});
    const r = await resolveLeague(createHttpSource({ timeoutMs: 20, fetchImpl: hang }), "123456789", { fixture });
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.message).toMatch(/didn't respond/);
    const r2 = await resolveLeague(fakeSource({ "state/nba": new SleeperError("network", "ECONNRESET 10.0.0.3") }), "123456789", { fixture });
    expect(r2).toMatchObject({ ok: false });
    if (!r2.ok) expect(r2.message).not.toMatch(/ECONNRESET|10\.0\.0\.3/);
  });
});

describe("POST /api/ask", () => {
  it("rejects unknown league before calling the model", async () => {
    const live = fakeSource({ "state/nba": STATE }); // league/123456789 is a 404
    const never = neverAgent();
    const res = await handler({ runAgent: never, liveSource: live })(post({ question: "How is my team doing?", league: "123456789" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.stringMatching(/No Sleeper league/) });
    expect(live.calls).toContain("league/123456789");
    expect(never.calls).toBe(0);
  });
});

describe("toUserMessage", () => {
  it("maps credit error to resting", () => {
    const raw = "400 Your credit balance is too low to access the Anthropic API. request_id=req_123";
    expect(toUserMessage({ type: "error", kind: "credit", message: raw })).toBe(RESTING);
    expect(RESTING).toBe("The demo is resting, try again later.");
  });
});
