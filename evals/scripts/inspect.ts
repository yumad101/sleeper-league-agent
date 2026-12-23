// Runs one tool against a fixture and prints its output, for checking golden-case values.
// Usage: pnpm --filter evals inspect -- <tool> '<json input>' [--fixture nba-2026] [--week 10]
// league_id defaults to the fixture league when the tool takes one.
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createFixtureSource } from "sleeper";
import { executeTool, TOOLS } from "tools";

const args = process.argv.slice(2).filter((a) => a !== "--");
const flag = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args.splice(i, 2)[1] ?? def) : def;
};
const fixture = flag("fixture", "nba-2026");
const week = Number(flag("week", "10"));
const [name, json = "{}"] = args;
if (!name || !TOOLS.some((t) => t.name === name)) {
  console.error(`usage: inspect <tool> '<json>' [--fixture dir] [--week n]; tools: ${TOOLS.map((t) => t.name).join(", ")}`);
  process.exit(1);
}

const LEAGUE = "900000000000000001";
const dir = join(dirname(fileURLToPath(import.meta.url)), "../../fixtures", fixture);
const input = JSON.parse(json) as Record<string, unknown>;
const shape = (TOOLS.find((t) => t.name === name)!.input as unknown as { shape?: Record<string, unknown> }).shape ?? {};
if ("league_id" in shape && !("league_id" in input)) input.league_id = LEAGUE;

const out = await executeTool(name, input, { src: createFixtureSource(dir), sport: "nba", season: "2026", week, leagueId: LEAGUE });
console.log(JSON.stringify(out, null, 1));
