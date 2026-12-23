import { fantasyPoints, getLeague, getProjections } from "sleeper";
import { z } from "zod";
import { defineTool, fail, ok } from "../types.js";
import { asObject, loadPlayers, playerView, round2 } from "../util.js";

export const getWeekProjections = defineTool({
  name: "get_week_projections",
  description:
    "Returns each player's projected fantasy points for a week in your league's scoring, summed over that week's games. Use it to compare start/sit or add candidates; it can be unavailable.",
  input: z.object({
    league_id: z.string().describe("The Sleeper league_id."),
    player_ids: z.array(z.string()).describe("Sleeper player ids (up to 15)."),
    week: z.number().describe("Week number, starting at 1."),
  }),
  async run({ league_id, player_ids, week }, ctx) {
    const league = asObject<import("sleeper").League>(await getLeague(ctx.src, league_id), "league");
    let rows: Awaited<ReturnType<typeof getProjections>>;
    try {
      rows = await getProjections(ctx.src, ctx.sport, ctx.season, Math.round(week));
      if (!Array.isArray(rows)) return fail("projections unavailable");
    } catch {
      return fail("projections unavailable");
    }
    const players = await loadPlayers(ctx);
    const ids = player_ids.slice(0, 15);
    return ok(
      ids.map((id) => {
        const all = rows.filter((r) => r.player_id === id);
        const mine = all.filter((r) => (r.stats?.gp ?? 0) > 0);
        const total = mine.reduce((s, r) => s + fantasyPoints(r.stats, league.scoring_settings), 0);
        return {
          player_id: id,
          full_name: playerView(players, id).full_name,
          week: Math.round(week),
          games: mine.length,
          projected_points: all.length ? round2(total) : null,
        };
      }),
    );
  },
});
