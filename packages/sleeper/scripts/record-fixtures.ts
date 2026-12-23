import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  createHttpSource,
  fantasyPoints,
  getLeague,
  getLeagueUsers,
  getMatchups,
  getPlayers,
  getProjections,
  getRosters,
  getState,
  getTransactions,
  getTrending,
  type Player,
  type Sport,
} from "../src/index.js";
import { AliasMap, FAKE_LEAGUE_ID, anonymize, assertClean } from "../src/anonymize.js";

const argv = process.argv.slice(2).filter((a) => a !== "--");
const { values } = parseArgs({
  args: argv,
  options: {
    league: { type: "string" },
    weeks: { type: "string", default: "1-10" },
    sport: { type: "string", default: "nba" },
    season: { type: "string", default: "2026" },
    out: { type: "string" },
    "top-n": { type: "string", default: "400" },
  },
});
if (!values.league || !values.out) {
  console.error("usage: record --league <id> --out <dir> [--weeks 1-10] [--sport nba] [--season 2026]");
  process.exit(2);
}
const realLeague = values.league;
const sport = values.sport as Sport;
const season = values.season as string;
const [from, to] = (values.weeks as string).split("-").map(Number) as [number, number];
const weeks = Array.from({ length: (to ?? from) - from + 1 }, (_, i) => from + i);
const projectionWeek = weeks[weeks.length - 1]!;
const topN = Number(values["top-n"]);
const outDir = resolve(values.out);

const fileName = (path: string) => `${path.replaceAll("/", "__").replaceAll("?", "--")}.json`;

async function main() {
  const src = createHttpSource({ timeoutMs: 60000 });
  const map = new AliasMap("sleeper-league-agent-fixtures");
  map.note(realLeague);
  const files = new Map<string, unknown>();
  const fake = (path: string) => path.replace(realLeague, FAKE_LEAGUE_ID);
  const put = (path: string, body: unknown) => {
    files.set(fileName(fake(path)), anonymize(path, structuredClone(body), map));
  };

  const state = await getState(src, sport);
  put(`state/${sport}`, state);
  const league = await getLeague(src, realLeague);
  put(`league/${realLeague}`, league);
  const rosters = await getRosters(src, realLeague);
  put(`league/${realLeague}/rosters`, rosters);
  put(`league/${realLeague}/users`, await getLeagueUsers(src, realLeague));
  for (const w of weeks) {
    put(`league/${realLeague}/matchups/${w}`, await getMatchups(src, realLeague, w));
    put(`league/${realLeague}/transactions/${w}`, await getTransactions(src, realLeague, w));
  }

  const keep = new Set<string>();
  for (const r of rosters) for (const p of r.players ?? []) keep.add(String(p));
  for (const kind of ["add", "drop"] as const) {
    const trending = await getTrending(src, sport, kind);
    put(`players/${sport}/trending/${kind}?lookback_hours=24&limit=25`, trending);
    for (const t of trending) keep.add(String(t.player_id));
  }

  // Projections (undocumented endpoint): rank players, then keep only the kept rows.
  const projPath = `projections/${sport}/${season}/${projectionWeek}?season_type=regular`;
  let projRows: Record<string, any>[] = [];
  try {
    const rows = await src.get<Record<string, any>[]>(projPath);
    const totals = new Map<string, number>();
    for (const r of rows) {
      const id = r.player_id ?? r.player?.player_id;
      if (!id) continue;
      totals.set(String(id), (totals.get(String(id)) ?? 0) + fantasyPoints(r.stats ?? {}, league.scoring_settings));
    }
    const top = [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, topN);
    for (const [id] of top) keep.add(id);
    projRows = rows;
  } catch (e) {
    console.warn(`warning: projections unavailable (${e instanceof Error ? e.message : e}); players = rostered + trending only`);
  }

  const all = await getPlayers(src, sport);
  const trimmed: Record<string, Pick<Player, "player_id" | "full_name" | "team" | "fantasy_positions" | "injury_status">> = {};
  const rosteredIds = new Set(rosters.flatMap((r) => (r.players ?? []).map(String)));
  const dropped = new Set<string>();
  for (const id of keep) {
    const p = all[id];
    if (!p) continue;
    const rec = {
      player_id: p.player_id,
      full_name: p.full_name,
      team: p.team ?? null,
      fantasy_positions: p.fantasy_positions ?? [],
      injury_status: p.injury_status ?? null,
    };
    // A player whose name equals a real team/user name would trip the privacy check
    // (e.g. a team named after a player). Drop such players unless they are rostered.
    try {
      assertClean(JSON.stringify(rec), map);
    } catch {
      if (rosteredIds.has(id)) throw new Error("a rostered player's record collides with a real identifier");
      dropped.add(id);
      continue;
    }
    trimmed[id] = rec;
  }
  put(`players/${sport}`, trimmed);
  if (dropped.size) console.log(`dropped ${dropped.size} non-rostered player(s) whose name collides with a real identifier`);
  if (projRows.length) {
    put(
      projPath,
      projRows.filter((r) => {
        const id = String(r.player_id ?? r.player?.player_id);
        return keep.has(id) && !dropped.has(id);
      }),
    );
  }

  // Every serialized file must be clean before anything is written.
  const serialized = new Map<string, string>();
  for (const [name, body] of files) {
    const text = JSON.stringify(body);
    try {
      assertClean(text, map);
    } catch (e) {
      throw new Error(`${name}: ${e instanceof Error ? e.message : e}`);
    }
    serialized.set(name, text);
  }
  await mkdir(outDir, { recursive: true });
  for (const [name, text] of serialized) await writeFile(join(outDir, name), text + "\n");
  console.log(`wrote ${serialized.size} files, ${Object.keys(trimmed).length} players`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
