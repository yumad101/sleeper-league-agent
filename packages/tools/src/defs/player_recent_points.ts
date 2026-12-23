import { getMatchups, SleeperError } from "sleeper";
import { z } from "zod";
import { defineTool, ok } from "../types.js";
import { asArray, clamp, loadPlayers, playerView, round2 } from "../util.js";

export const playerRecentPoints = defineTool({
  name: "player_recent_points",
  description:
    "Returns each player's points in your league's scoring for each of the last N weeks, plus the average over weeks with data. A week is null when the player was on no roster that week. Use it to judge form.",
  input: z.object({
    league_id: z.string().describe("The Sleeper league_id."),
    player_ids: z.array(z.string()).describe("Sleeper player ids (up to 15)."),
    last_n_weeks: z.number().describe("How many recent weeks to include, ending at the current week (1 to 10)."),
  }),
  async run({ league_id, player_ids, last_n_weeks }, ctx) {
    const n = clamp(last_n_weeks, 1, 10);
    const ids = player_ids.slice(0, 15);
    const first = Math.max(1, ctx.week - n + 1);
    const weeks: number[] = [];
    for (let w = first; w <= ctx.week; w++) weeks.push(w);
    const [byWeek, players] = await Promise.all([
      Promise.all(
        weeks.map(async (w) => {
          try {
            return asArray<import("sleeper").Matchup>(await getMatchups(ctx.src, league_id, w), "matchups");
          } catch (e) {
            if (e instanceof SleeperError && e.kind === "not_found") return [];
            throw e;
          }
        }),
      ),
      loadPlayers(ctx),
    ]);
    return ok(
      ids.map((id) => {
        const perWeek = weeks.map((week, i) => {
          let points: number | null = null;
          for (const m of byWeek[i] ?? []) {
            const v = m.players_points?.[id];
            if (typeof v === "number") {
              points = v;
              break;
            }
          }
          return { week, points };
        });
        const have = perWeek.filter((w) => w.points !== null).map((w) => w.points as number);
        return {
          player_id: id,
          full_name: playerView(players, id).full_name,
          weeks: perWeek,
          average: have.length ? round2(have.reduce((a, b) => a + b, 0) / have.length) : null,
        };
      }),
    );
  },
});
