import type { SleeperSource } from "./source.js";
import type { League, LeagueUser, Matchup, Player, Projection, Roster, SleeperState, SleeperUser, Sport } from "./types.js";

export const getState = (src: SleeperSource, sport: Sport) => src.get<SleeperState>(`state/${sport}`);

export const getUser = (src: SleeperSource, nameOrId: string) =>
  src.get<SleeperUser>(`user/${encodeURIComponent(nameOrId)}`);

export const getUserLeagues = (src: SleeperSource, userId: string, sport: Sport, season: string) =>
  src.get<League[]>(`user/${userId}/leagues/${sport}/${season}`);

export const getLeague = (src: SleeperSource, leagueId: string) => src.get<League>(`league/${leagueId}`);

export const getRosters = (src: SleeperSource, leagueId: string) => src.get<Roster[]>(`league/${leagueId}/rosters`);

export const getLeagueUsers = (src: SleeperSource, leagueId: string) =>
  src.get<LeagueUser[]>(`league/${leagueId}/users`);

export const getMatchups = (src: SleeperSource, leagueId: string, week: number) =>
  src.get<Matchup[]>(`league/${leagueId}/matchups/${week}`);

export const getTransactions = (src: SleeperSource, leagueId: string, week: number) =>
  src.get<Record<string, unknown>[]>(`league/${leagueId}/transactions/${week}`);

export const getTrending = (
  src: SleeperSource,
  sport: Sport,
  kind: "add" | "drop",
  lookbackHours = 24,
  limit = 25,
) =>
  src.get<{ player_id: string; count: number }[]>(
    `players/${sport}/trending/${kind}?lookback_hours=${lookbackHours}&limit=${limit}`,
  );

export const getPlayers = (src: SleeperSource, sport: Sport) => src.get<Record<string, Player>>(`players/${sport}`);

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
  const rows = await src.get<ProjectionRow[]>(`projections/${sport}/${season}/${week}?season_type=regular`);
  const out: Projection[] = [];
  for (const r of rows) {
    const player_id = r.player_id ?? r.player?.player_id;
    if (!player_id) continue;
    out.push({ player_id, date: r.date, week: r.week, stats: r.stats ?? {} });
  }
  return out;
}
