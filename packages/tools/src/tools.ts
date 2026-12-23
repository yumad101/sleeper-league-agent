import { findUser } from "./defs/find_user.js";
import { getLeagueTool } from "./defs/get_league.js";
import { getMatchup } from "./defs/get_matchup.js";
import { getRosters } from "./defs/get_rosters.js";
import { getTrendingTool } from "./defs/get_trending.js";
import { getWeekProjections } from "./defs/get_week_projections.js";
import { listFreeAgents } from "./defs/list_free_agents.js";
import { listUserLeagues } from "./defs/list_user_leagues.js";
import { playerRecentPoints } from "./defs/player_recent_points.js";
import { searchPlayers } from "./defs/search_players.js";
import { fail, reasonFor, type ToolContext, type ToolDef, type ToolOutput } from "./types.js";

/** The ten read-only tools shared by the MCP server and the agent loop. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const TOOLS: ToolDef<any>[] = [
  findUser,
  listUserLeagues,
  getLeagueTool,
  getRosters,
  getMatchup,
  playerRecentPoints,
  searchPlayers,
  getTrendingTool,
  getWeekProjections,
  listFreeAgents,
];

export async function executeTool(name: string, rawInput: unknown, ctx: ToolContext): Promise<ToolOutput> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return fail("unknown tool");
  const parsed = tool.input.safeParse(rawInput);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
      .join("; ");
    return fail(`invalid input: ${issues}`);
  }
  try {
    return await tool.run(parsed.data, ctx);
  } catch (e) {
    return fail(reasonFor(e));
  }
}
