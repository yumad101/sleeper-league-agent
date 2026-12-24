import type { SleeperSource } from "./source.js";
import type { League, LeagueUser, Matchup, Player, Projection, Roster, SleeperState, SleeperUser, Sport } from "./types.js";

/** Every value interpolated into a path is encoded, so a model-chosen input can't add path segments or query params. */
const e = (v: string | number) => encodeURIComponent(String(v));

export const getState = (src: SleeperSource, sport: Sport) => src.get<SleeperState>(`state/${e(sport)}`);

export const getUser = (src: SleeperSource, nameOrId: string) =>
  src.get<SleeperUser>(`user/${e(nameOrId)}`);

export const getUserLeagues = (src: SleeperSource, userId: string, sport: Sport, season: string) =>
  src.get<League[]>(`user/${e(userId)}/leagues/${e(sport)}/${e(season)}`);

export const getLeague = (src: SleeperSource, leagueId: string) => src.get<League>(`league/${e(leagueId)}`);

export const getRosters = (src: SleeperSource, leagueId: string) => src.get<Roster[]>(`league/${e(leagueId)}/rosters`);

export const getLeagueUsers = (src: SleeperSource, leagueId: string) =>
  src.get<LeagueUser[]>(`league/${e(leagueId)}/users`);

export const getMatchups = (src: SleeperSource, leagueId: string, week: number) =>
  src.get<Matchup[]>(`league/${e(leagueId)}/matchups/${e(week)}`);

export const getTransactions = (src: SleeperSource, leagueId: string, week: number) =>
  src.get<Record<string, unknown>[]>(`league/${e(leagueId)}/transactions/${e(week)}`);

export const getTrending = (
  src: SleeperSource,
  sport: Sport,
  kind: "add" | "drop",
  lookbackHours = 24,
  limit = 25,
) =>
  src.get<{ player_id: string; count: number }[]>(
    `players/${e(sport)}/trending/${e(kind)}?lookback_hours=${e(lookbackHours)}&limit=${e(limit)}`,
  );

export const getPlayers = (src: SleeperSource, sport: Sport) => src.get<Record<string, Player>>(`players/${e(sport)}`);

interface ProjectionRow {
  date: string;
  week: number;
  stats?: Record<string, number>;
  player_id?: string;
  player?: { player_id?: string };
}

/** Undocumented endpoint (needs season_type; a bare GET returns 400). Callers must handle failure. */
export async function getProjections(
  src: SleeperSource,
  sport: Sport,
  season: string,
  week: number,
): Promise<Projection[]> {
  const rows = await src.get<ProjectionRow[]>(`projections/${e(sport)}/${e(season)}/${e(week)}?season_type=regular`);
  const out: Projection[] = [];
  for (const r of rows) {
    const player_id = r.player_id ?? r.player?.player_id;
    if (!player_id) continue;
    out.push({ player_id, date: r.date, week: r.week, stats: r.stats ?? {} });
  }
  return out;
}
