import { getTrending } from "sleeper";
import { z } from "zod";
import { defineTool, ok } from "../types.js";
import { asArray, clamp, loadPlayers, playerView } from "../util.js";

export const getTrendingTool = defineTool({
  name: "get_trending",
  description:
    "Returns the players most added or most dropped across all Sleeper leagues in the last 24 hours, with add/drop counts. Use it to spot waiver-wire buzz.",
  input: z.object({
    kind: z.enum(["add", "drop"]).describe("'add' for most added, 'drop' for most dropped."),
    limit: z.number().describe("Maximum number of results (1 to 25)."),
  }),
  async run({ kind, limit }, ctx) {
    // Always fetch the default window and slice, so fixtures and live agree.
    const [rows, players] = await Promise.all([getTrending(ctx.src, ctx.sport, kind), loadPlayers(ctx)]);
    const list = asArray<{ player_id: string; count: number }>(rows, "trending").slice(0, clamp(limit, 1, 25));
    return ok(list.map((r) => ({ ...playerView(players, r.player_id), count: r.count })));
  },
});
