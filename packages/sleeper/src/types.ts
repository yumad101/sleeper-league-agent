export type Sport = "nba" | "nfl";

export interface SleeperState {
  season: string;
  week: number;
  [key: string]: unknown;
}

export interface SleeperUser {
  user_id: string;
  display_name: string;
}

export interface League {
  league_id: string;
  name: string;
  sport: string;
  season: string;
  status: string;
  total_rosters: number;
  roster_positions: string[];
  scoring_settings: Record<string, number>;
  settings: { leg?: number; playoff_week_start?: number };
}

export interface Roster {
  roster_id: number;
  owner_id: string;
  players: string[];
  starters: string[];
  settings: { wins: number; losses: number; fpts: number };
}

export interface LeagueUser {
  user_id: string;
  display_name: string;
  metadata?: { team_name?: string };
}

export interface Matchup {
  roster_id: number;
  matchup_id: number;
  points: number;
  starters: string[];
  players_points: Record<string, number>;
}

export interface Player {
  player_id: string;
  full_name: string;
  team: string | null;
  fantasy_positions: string[];
  injury_status: string | null;
}

export interface Projection {
  player_id: string;
  date: string;
  week: number;
  stats: Record<string, number>;
}
