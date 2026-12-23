import { z } from "zod";
import { defineTool, ok } from "../types.js";
import { clamp, loadPlayers, playerView } from "../util.js";

export const searchPlayers = defineTool({
  name: "search_players",
  description:
    "Searches the player list by name, NBA team and/or position and returns player ids, teams, positions and injury status. Use it to turn a player name into a player_id.",
  input: z.object({
    query: z.string().nullable().describe("Part of the player's name, case-insensitive, or null for any."),
    team: z.string().nullable().describe("Team abbreviation such as 'LAL', or null for any."),
    position: z.string().nullable().describe("Position such as 'PG' or 'C', or null for any."),
    limit: z.number().describe("Maximum number of results (1 to 25)."),
  }),
  async run({ query, team, position, limit }, ctx) {
    const players = await loadPlayers(ctx);
    const q = query?.trim().toLowerCase();
    const t = team?.trim().toUpperCase();
    const pos = position?.trim().toUpperCase();
    const out = Object.keys(players)
      .map((id) => playerView(players, id))
      .filter(
        (p) =>
          (!q || p.full_name.toLowerCase().includes(q)) &&
          (!t || p.team === t) &&
          (!pos || p.positions.includes(pos)),
      )
      .sort((a, b) => a.full_name.localeCompare(b.full_name))
      .slice(0, clamp(limit, 1, 25));
    return ok(out);
  },
});
