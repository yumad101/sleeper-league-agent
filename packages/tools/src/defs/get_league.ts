import { getLeague } from "sleeper";
import { z } from "zod";
import { defineTool, ok } from "../types.js";
import { asObject } from "../util.js";

const SETTING_KEYS = ["num_teams", "leg", "playoff_teams", "playoff_week_start", "trade_deadline", "waiver_type", "waiver_budget"];

export const getLeagueTool = defineTool({
  name: "get_league",
  description:
    "Returns a league's name, status, the current week (current_week), roster positions, scoring settings and key settings such as playoff start week. Use it to learn how points are scored before judging players.",
  input: z.object({ league_id: z.string().describe("The Sleeper league_id.") }),
  async run({ league_id }, ctx) {
    const l = asObject<import("sleeper").League>(await getLeague(ctx.src, league_id), "league");
    const all = (l.settings ?? {}) as Record<string, unknown>;
    const settings = Object.fromEntries(SETTING_KEYS.filter((k) => k in all).map((k) => [k, all[k]]));
    return ok({
      league_id: l.league_id,
      name: l.name,
      sport: l.sport,
      season: l.season,
      current_week: ctx.week,
      status: l.status,
      total_rosters: l.total_rosters,
      roster_positions: l.roster_positions,
      scoring_settings: l.scoring_settings,
      settings,
    });
  },
});
