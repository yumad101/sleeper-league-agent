import { describe, expect, it } from "vitest";
import { createFixtureSource, getLeague, getLeagueUsers, getMatchups, getPlayers, getProjections, getRosters, getState, getTrending } from "../src/index.js";

const src = createFixtureSource(new URL("../../../fixtures/nba-2026", import.meta.url).pathname);
const L = "900000000000000001";

describe("recorded nba-2026 fixtures", () => {
  it("serve every call the tools make", async () => {
    expect((await getState(src, "nba")).season).toBe("2026");
    expect((await getLeague(src, L)).total_rosters).toBe(12);
    expect((await getRosters(src, L)).length).toBe(12);
    const users = await getLeagueUsers(src, L);
    expect(users.every((u) => /^Manager \d\d$/.test(u.display_name))).toBe(true);
    expect((await getMatchups(src, L, 10)).length).toBeGreaterThan(0);
    expect(Object.keys(await getPlayers(src, "nba")).length).toBeGreaterThan(100);
    expect((await getProjections(src, "nba", "2026", 10)).length).toBeGreaterThan(0);
    await getTrending(src, "nba", "add");
    await getTrending(src, "nba", "drop");
  });
});
