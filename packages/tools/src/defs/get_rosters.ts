import { z } from "zod";
import { defineTool, ok } from "../types.js";
import { loadOwners, loadPlayers, playerView } from "../util.js";

export const getRosters = defineTool({
  name: "get_rosters",
  description:
    "Returns every roster in the league: manager, team name, record, and starters and bench with player names, positions and injury status. Use it to see who owns whom and to review a lineup.",
  input: z.object({ league_id: z.string().describe("The Sleeper league_id.") }),
  async run({ league_id }, ctx) {
    const [{ rosters, owners }, players] = await Promise.all([loadOwners(ctx, league_id), loadPlayers(ctx)]);
    return ok(
      rosters.map((r) => {
        const starterIds = (r.starters ?? []).filter((id) => id && id !== "0");
        const starterSet = new Set(starterIds);
        const bench = (r.players ?? []).filter((id) => !starterSet.has(id));
        const s = r.settings as { wins?: number; losses?: number; ties?: number; fpts?: number };
        return {
          roster_id: r.roster_id,
          manager: owners.get(r.roster_id)?.manager ?? null,
          team_name: owners.get(r.roster_id)?.team_name ?? null,
          record: { wins: s?.wins ?? 0, losses: s?.losses ?? 0, ties: s?.ties ?? 0 },
          points_for: s?.fpts ?? null,
          starters: starterIds.map((id) => playerView(players, id)),
          bench: bench.map((id) => playerView(players, id)),
        };
      }),
    );
  },
});
