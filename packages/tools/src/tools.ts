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
  const bad = badIdField(parsed.data);
  if (bad) return fail(bad);
  try {
    return await tool.run(parsed.data, ctx);
  } catch (e) {
    return fail(reasonFor(e));
  }
}

const ID_RE = /^\d{1,25}$/;
const SEASON_RE = /^\d{4}$/;

/**
 * Ids and seasons end up in Sleeper URL paths, so they are checked here, at execute time, rather than
 * with a schema `pattern` (not in the documented strict-tool-use subset): league_id, user_id and a
 * string roster_id must be 1-25 digits; season must be 4 digits.
 */
function badIdField(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  for (const k of ["league_id", "user_id", "roster_id"]) {
    const v = o[k];
    if (typeof v === "string" && !ID_RE.test(v)) return `invalid input: ${k} must be 1-25 digits`;
  }
  if (typeof o.season === "string" && !SEASON_RE.test(o.season)) return "invalid input: season must be 4 digits";
  return null;
}
