import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { getProjections, getTrending } from "../src/api.js";
import { SleeperError, createFixtureSource, createHttpSource } from "../src/source.js";

const jsonResponse = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

describe("http source", () => {
  it("maps projections path to api.sleeper.com", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request) => jsonResponse([]));
    const src = createHttpSource({ fetchImpl: fetchImpl as unknown as typeof fetch });
    await src.get("projections/nba/2026/10");
    await src.get("stats/nba/2026/9");
    await src.get("state/nba");
    const urls = fetchImpl.mock.calls.map((c) => String(c[0]));
    expect(urls[0]).toMatch(/^https:\/\/api\.sleeper\.com\/projections\/nba\/2026\/10/);
    expect(urls[1]).toBe("https://api.sleeper.com/stats/nba/2026/9");
    expect(urls[2]).toBe("https://api.sleeper.app/v1/state/nba");
  });

  it("caches repeated gets within ttl", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ a: 1 }));
    const src = createHttpSource({ fetchImpl: fetchImpl as unknown as typeof fetch });
    await src.get("state/nba");
    await src.get("state/nba");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("null body throws not_found", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(null));
    const src = createHttpSource({ fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(src.get("league/0")).rejects.toMatchObject({ name: "SleeperError", kind: "not_found" });
  });

  it("timeout yields typed error", async () => {
    const fetchImpl = vi.fn(() => new Promise<Response>(() => {}));
    const src = createHttpSource({ timeoutMs: 50, fetchImpl: fetchImpl as unknown as typeof fetch });
    const err = (await src.get("players/nba").catch((e: unknown) => e)) as SleeperError;
    expect(err).toBeInstanceOf(SleeperError);
    expect(err.kind).toBe("timeout");
  });

  it("maps http and network failures", async () => {
    const http = createHttpSource({ fetchImpl: (async () => new Response("no", { status: 500 })) as typeof fetch });
    await expect(http.get("state/nba")).rejects.toMatchObject({ kind: "http", status: 500 });
    const net = createHttpSource({
      fetchImpl: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    await expect(net.get("state/nba")).rejects.toMatchObject({ kind: "network" });
  });
});

describe("fixture source", () => {
  it("fixture source reads double-underscore file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fx-"));
    writeFileSync(join(dir, "league__1__rosters.json"), JSON.stringify([{ roster_id: 1 }]));
    writeFileSync(join(dir, "players__nba__trending__add--limit=5.json"), JSON.stringify([]));
    const src = createFixtureSource(dir);
    expect(await src.get("league/1/rosters")).toEqual([{ roster_id: 1 }]);
    expect(await src.get("players/nba/trending/add?limit=5")).toEqual([]);
    await expect(src.get("league/2/rosters")).rejects.toMatchObject({ kind: "not_found" });
  });
});

describe("api helpers", () => {
  it("flattens projection rows", async () => {
    const rows = [
      { date: "2026-12-14", week: 10, stats: { pts: 20 }, player: { player_id: "7" }, category: "proj" },
      { date: "2026-12-15", week: 10, stats: { pts: 5 }, player_id: "8", player: {}, category: "proj" },
    ];
    const src = { get: async () => rows } as never;
    expect(await getProjections(src, "nba", "2026", 10)).toEqual([
      { player_id: "7", date: "2026-12-14", week: 10, stats: { pts: 20 } },
      { player_id: "8", date: "2026-12-15", week: 10, stats: { pts: 5 } },
    ]);
  });

  it("builds trending path", async () => {
    const get = vi.fn(async () => []);
    await getTrending({ get } as never, "nba", "add");
    expect(get).toHaveBeenCalledWith("players/nba/trending/add?lookback_hours=24&limit=25");
  });
});

describe("path encoding", () => {
  it("encodes every interpolated segment, so an input can't add segments or query params", async () => {
    const { getLeague, getMatchups, getUserLeagues, getRosters } = await import("../src/index.js");
    const paths: string[] = [];
    const rec = { get: async <T,>(p: string) => (paths.push(p), {} as T) };
    await getLeague(rec, "1/../../user/x?y=1");
    await getRosters(rec, "1#frag");
    await getMatchups(rec, "123", 3);
    await getUserLeagues(rec, "9/x", "nba", "2026&a=b");
    expect(paths).toEqual([
      "league/1%2F..%2F..%2Fuser%2Fx%3Fy%3D1",
      "league/1%23frag/rosters",
      "league/123/matchups/3",
      "user/9%2Fx/leagues/nba/2026%26a%3Db",
    ]);
  });
});
