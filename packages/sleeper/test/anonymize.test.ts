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

  describe("allowlists and guards", () => {
    const leagueBody = () => ({
      league_id: REAL_LEAGUE,
      name: "Synthetic Hoops",
      last_author_id: REAL_USER,
      last_author_display_name: "OutsiderPerson",
      last_author_avatar: "outsiderAvatarId",
      last_author_is_bot: false,
      last_message_text_map: { text: "Zed Quux says hi" },
      last_message_time: 1700000000000,
      metadata: { auto_continue: "on", keeper_deadline: "0" },
    });

    it("nulls last_author_* and last_message_* on league bodies", () => {
      const map = new AliasMap("seed");
      const out = anonymize(`league/${REAL_LEAGUE}`, leagueBody(), map) as any;
      expect(out.last_author_display_name).toBeNull();
      expect(out.last_author_avatar).toBeNull();
      expect(out.last_message_text_map).toBeNull();
      expect(out.last_message_time).toBeNull();
      expect(out.metadata).toEqual({ auto_continue: "on", keeper_deadline: "0" });
      const text = JSON.stringify(out);
      expect(text).not.toContain("OutsiderPerson");
      expect(text).not.toContain("Zed Quux");
      expect(() => assertClean(text, map)).not.toThrow();
    });

    it("matches display_name / username / avatar keys by suffix", () => {
      const map = new AliasMap("seed");
      const out = anonymize("league/x/other", { foo_display_name: "Some Person", bar_username: "someperson", baz_avatar: "av999" }, map) as any;
      expect(out.foo_display_name).toMatch(/^Manager \d\d$/);
      expect(out.bar_username).toMatch(/^Manager \d\d$/);
      expect(out.baz_avatar).toBeNull();
    });

    it("throws on unknown roster metadata strings such as nicknames", () => {
      const map = new AliasMap("seed");
      expect(() => anonymize(`league/${REAL_LEAGUE}/rosters`, [{ roster_id: 1, metadata: { p_nick_1966: "Bob Smith's guy" } }], map)).toThrow(/p_nick_1966/);
      const ok = anonymize(`league/${REAL_LEAGUE}/rosters`, [{ roster_id: 1, metadata: { record: "WLW", streak: "1W" } }], map) as any;
      expect(ok[0].metadata).toEqual({ record: "WLW", streak: "1W" });
    });

    it("throws on unknown league and user metadata strings (division names)", () => {
      const map = new AliasMap("seed");
      expect(() => anonymize(`league/${REAL_LEAGUE}`, { metadata: { division_1: "East Wing" } }, map)).toThrow(/division_1/);
      expect(() => anonymize(`league/${REAL_LEAGUE}/users`, [{ user_id: REAL_USER, metadata: { motto: "hello there" } }], map)).toThrow(/motto/);
    });

    it("nulls transaction metadata.notes and throws on other transaction metadata strings", () => {
      const map = new AliasMap("seed");
      const out = anonymize(`league/${REAL_LEAGUE}/transactions/1`, [{ type: "waiver", metadata: { notes: "Your waiver claim was processed" } }], map) as any;
      expect(out[0].metadata.notes).toBeNull();
      expect(() => anonymize(`league/${REAL_LEAGUE}/transactions/1`, [{ metadata: { extra: "free text" } }], map)).toThrow(/extra/);
    });

    it("assertClean catches JSON-escaped and Unicode-normalized names", () => {
      const map = new AliasMap("seed");
      map.note('The "Big" Three');
      expect(() => assertClean(JSON.stringify({ x: 'The "Big" Three' }), map)).toThrow();
      const m2 = new AliasMap("seed");
      m2.note("Jos\u00e9 Team"); // NFC
      expect(() => assertClean(JSON.stringify({ x: "Jose\u0301 Team" }), m2)).toThrow(); // NFD in text
    });

    it("assertClean requires every long digit run to be an issued fake", () => {
      const map = new AliasMap("seed");
      const fake = map.userId(REAL_USER);
      expect(() => assertClean(JSON.stringify({ a: fake, b: "900000000000000001", c: 12.123456789012345 }), map)).not.toThrow();
      expect(() => assertClean('{"u":"u/912345678901234567/x"}', map)).toThrow();
      expect(() => assertClean(JSON.stringify({ n: 9.12e17 }), map)).toThrow();
      expect(() => assertClean('{"u":"u/' + fake + '0/x"}', map)).toThrow();
    });
  });
});
