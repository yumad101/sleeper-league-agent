import { describe, expect, it } from "vitest";
import { AliasMap, anonymize, assertClean } from "../src/anonymize.js";

const REAL_USER = "100000000000000001";
const REAL_LEAGUE = "200000000000000002";

const users = [
  { user_id: REAL_USER, display_name: "TestUser_Alpha", username: "testuser_alpha", avatar: "abc123avatar", metadata: { team_name: "Alpha Squad Zeta", avatar: "meta456avatar" }, league_id: REAL_LEAGUE },
];
const rosters = [{ roster_id: 1, owner_id: REAL_USER, co_owners: null, players: ["1966"], league_id: REAL_LEAGUE }];

describe("anonymize", () => {
  it("same real id maps to same alias across files", () => {
    const map = new AliasMap("seed");
    const u = anonymize(`league/${REAL_LEAGUE}/users`, structuredClone(users), map) as any[];
    const r = anonymize(`league/${REAL_LEAGUE}/rosters`, structuredClone(rosters), map) as any[];
    expect(r[0].owner_id).toBe(u[0].user_id);
    expect(u[0].user_id).toMatch(/^9\d{17}$/);
    expect(u[0].user_id).not.toBe(REAL_USER);
    expect(r[0].roster_id).toBe(1);
    expect(r[0].league_id).toBe("900000000000000001");
  });

  it("strips team_name and avatar", () => {
    const map = new AliasMap("seed");
    const u = anonymize(`league/${REAL_LEAGUE}/users`, structuredClone(users), map) as any[];
    const text = JSON.stringify(u);
    expect(u[0].avatar).toBeNull();
    expect(u[0].metadata.avatar).toBeNull();
    for (const real of ["Alpha Squad Zeta", "TestUser_Alpha", "testuser_alpha", "abc123avatar", "meta456avatar", REAL_LEAGUE, REAL_USER]) {
      expect(text.toLowerCase()).not.toContain(real.toLowerCase());
    }
    expect(() => assertClean(text, map)).not.toThrow();
  });

  it("fails if any known real identifier remains", () => {
    const map = new AliasMap("seed");
    anonymize(`league/${REAL_LEAGUE}/users`, structuredClone(users), map);
    const leaky = { mystery: { nested: { note: "hi testuser_alpha here" } } };
    const out = anonymize("league/x/other", leaky, map);
    expect(() => assertClean(JSON.stringify(out), map)).toThrow();
    expect(() => assertClean("x TESTUSER_ALPHA y", map)).toThrow();
  });

  it("player names untouched", () => {
    const map = new AliasMap("seed");
    const players = { "1966": { player_id: "1966", full_name: "LeBron James", team: "LAL", fantasy_positions: ["SF"], injury_status: null } };
    const out = anonymize("players/nba", structuredClone(players), map);
    expect(out).toEqual(players);
  });

  it("maps unknown nested long ids and flags unmapped ones", () => {
    const map = new AliasMap("seed");
    const body = { league_id: REAL_LEAGUE, previous_league_id: "300000000000000003", deep: { list: [{ weird: "400000000000000004" }] }, short: "1966" };
    const out = anonymize("league/x", structuredClone(body), map) as any;
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/\b[1-8]\d{14,}\b/);
    expect(out.league_id).toBe("900000000000000001");
    expect(out.previous_league_id).toMatch(/^9\d{17}$/);
    expect(out.short).toBe("1966");
    expect(map.knownReal()).toEqual(expect.arrayContaining(["300000000000000003", "400000000000000004", REAL_LEAGUE]));
    expect(() => assertClean('{"x":"500000000000000005"}', new AliasMap("s"))).toThrow();
  });

  it("aliases are deterministic for a seed", () => {
    expect(new AliasMap("a").userId(REAL_USER)).toBe(new AliasMap("a").userId(REAL_USER));
  });
});
