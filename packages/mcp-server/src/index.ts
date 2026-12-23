import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createFixtureSource, createHttpSource, getState, type Sport } from "sleeper";
import { createServer } from "./server.js";

async function main() {
  const fixtures = process.env.SLEEPER_FIXTURES;
  const sport = (process.env.SLEEPER_SPORT ?? "nba") as Sport;
  const src = fixtures ? createFixtureSource(fixtures) : createHttpSource();
  const state = await getState(src, sport);
  const server = createServer({ src, sport, season: state.season, week: state.week });
  await server.connect(new StdioServerTransport());
  console.error(`sleeper-mcp ready (${sport} ${state.season} week ${state.week}${fixtures ? ", fixtures" : ""})`);
}

main().catch((e) => {
  console.error("sleeper-mcp failed to start:", e instanceof Error ? e.message : e);
  process.exit(1);
});
