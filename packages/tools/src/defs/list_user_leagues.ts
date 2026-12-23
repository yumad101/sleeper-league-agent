import { getUserLeagues } from "sleeper";
import { z } from "zod";
import { defineTool, ok } from "../types.js";
import { asArray } from "../util.js";

export const listUserLeagues = defineTool({
  name: "list_user_leagues",
  description:
    "Lists the leagues a Sleeper user plays in for one season (name, league_id, status, team count). Use it to find the league_id the other tools need.",
  input: z.object({
    user_id: z.string().describe("The Sleeper user_id returned by find_user."),
    season: z.string().describe("Season year as a string, e.g. '2026'."),
  }),
  async run({ user_id, season }, ctx) {
    const leagues = asArray<import("sleeper").League>(await getUserLeagues(ctx.src, user_id, ctx.sport, season), "leagues");
    return ok(
      leagues.map((l) => ({
        league_id: l.league_id,
        name: l.name,
        season: l.season,
        status: l.status,
        total_rosters: l.total_rosters,
      })),
    );
  },
});
