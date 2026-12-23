import { getMatchups } from "sleeper";
import { z } from "zod";
import { defineTool, fail, ok } from "../types.js";
import { asArray, loadOwners, loadPlayers, playerView } from "../util.js";

export const getMatchup = defineTool({
  name: "get_matchup",
  description:
    "Returns one week's head-to-head matchup for a roster: both teams with total points and each starter's points. Use it to review or compare a specific game week.",
  input: z.object({
    league_id: z.string().describe("The Sleeper league_id."),
    week: z.number().describe("Week number, starting at 1."),
    roster_id: z.number().describe("The roster_id (from get_rosters) of the team to look up."),
  }),
  async run({ league_id, week, roster_id }, ctx) {
    const [rows, { owners }, players] = await Promise.all([
      getMatchups(ctx.src, league_id, Math.round(week)),
      loadOwners(ctx, league_id),
      loadPlayers(ctx),
    ]);
    const matchups = asArray<import("sleeper").Matchup>(rows, "matchups");
    const mine = matchups.find((m) => m.roster_id === roster_id);
    if (!mine) return fail("roster not found in that week's matchups");
    const side = (m: import("sleeper").Matchup) => ({
      roster_id: m.roster_id,
      manager: owners.get(m.roster_id)?.manager ?? null,
      team_name: owners.get(m.roster_id)?.team_name ?? null,
      points: m.points,
      starters: (m.starters ?? []).map((id) => ({
        ...playerView(players, id),
        points: m.players_points?.[id] ?? null,
      })),
    });
    const opp = matchups.find((m) => m.matchup_id === mine.matchup_id && m.roster_id !== mine.roster_id);
    return ok({ week: Math.round(week), team: side(mine), opponent: opp ? side(opp) : null });
  },
});
