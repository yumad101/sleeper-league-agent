import { getLeagueUsers, getPlayers, getRosters, type Player } from "sleeper";
import type { ToolContext } from "./types.js";

export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));
export const round2 = (n: number) => Math.round(n * 100) / 100;

export function asArray<T>(v: unknown, what: string): T[] {
  if (!Array.isArray(v)) throw new TypeError(`${what} was not a list`);
  return v as T[];
}

export function asObject<T extends object>(v: unknown, what: string): T {
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw new TypeError(`${what} was not an object`);
  return v as T;
}

export async function loadPlayers(ctx: ToolContext): Promise<Record<string, Player>> {
  return asObject<Record<string, Player>>(await getPlayers(ctx.src, ctx.sport), "players");
}

export interface PlayerView {
  player_id: string;
  full_name: string;
  team: string | null;
  positions: string[];
  injury_status: string | null;
}

export function playerView(players: Record<string, Player>, id: string): PlayerView {
  const p = players[id];
  return {
    player_id: id,
    full_name: p?.full_name ?? `Unknown player ${id}`,
    team: p?.team ?? null,
    positions: p?.fantasy_positions ?? [],
    injury_status: p?.injury_status ?? null,
  };
}

export interface Owner {
  manager: string | null;
  team_name: string | null;
}

/** roster_id -> manager display name and team name. */
export async function loadOwners(ctx: ToolContext, leagueId: string) {
  const [rosters, users] = await Promise.all([getRosters(ctx.src, leagueId), getLeagueUsers(ctx.src, leagueId)]);
  const rs = asArray<import("sleeper").Roster>(rosters, "rosters");
  const us = asArray<import("sleeper").LeagueUser>(users, "league users");
  const byUser = new Map(us.map((u) => [u.user_id, u]));
  const owners = new Map<number, Owner>();
  for (const r of rs) {
    const u = byUser.get(r.owner_id);
    owners.set(r.roster_id, { manager: u?.display_name ?? null, team_name: u?.metadata?.team_name ?? null });
  }
  return { rosters: rs, owners };
}
