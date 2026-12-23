import { fantasyPoints, getLeague, getProjections } from "sleeper";
import { z } from "zod";
import { defineTool, fail, ok } from "../types.js";
import { asObject, clamp, loadOwners, loadPlayers, playerView, round2 } from "../util.js";

export const listFreeAgents = defineTool({
  name: "list_free_agents",
  description:
    "Lists players on no roster in the league, ranked by projected points this week in your league's scoring, optionally for one position. Use it to find waiver pickups.",
  input: z.object({
    league_id: z.string().describe("The Sleeper league_id."),
    position: z.string().nullable().describe("Position such as 'PG' or 'C', or null for any."),
    limit: z.number().describe("Maximum number of results (1 to 25)."),
  }),
  async run({ league_id, position, limit }, ctx) {
    const [league, { rosters }, players] = await Promise.all([
      getLeague(ctx.src, league_id),
      loadOwners(ctx, league_id),
      loadPlayers(ctx),
    ]);
    const scoring = asObject<import("sleeper").League>(league, "league").scoring_settings;
    let rows: Awaited<ReturnType<typeof getProjections>>;
    try {
      rows = await getProjections(ctx.src, ctx.sport, ctx.season, ctx.week);
      if (!Array.isArray(rows)) return fail("projections unavailable");
    } catch {
      return fail("projections unavailable");
    }
    const rostered = new Set(rosters.flatMap((r) => r.players ?? []));
    const pos = position?.trim().toUpperCase();
    const totals = new Map<string, { points: number; games: number }>();
    for (const r of rows) {
      if (rostered.has(r.player_id) || !players[r.player_id] || !((r.stats?.gp ?? 0) > 0)) continue;
      const t = totals.get(r.player_id) ?? { points: 0, games: 0 };
      t.points += fantasyPoints(r.stats, scoring);
      t.games += 1;
      totals.set(r.player_id, t);
    }
    const out = [...totals.entries()]
      .map(([id, t]) => ({ ...playerView(players, id), games: t.games, projected_points: round2(t.points) }))
      .filter((p) => !pos || p.positions.includes(pos))
      .sort((a, b) => b.projected_points - a.projected_points)
      .slice(0, clamp(limit, 1, 25));
    return ok(out);
  },
});
