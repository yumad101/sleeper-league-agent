// Live smoke test (spends cents). Needs ANTHROPIC_API_KEY.
// Usage: pnpm --filter agent smoke -- "Who should I start at C this week?"
import Anthropic from "@anthropic-ai/sdk";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createFixtureSource } from "sleeper";
import { runAgent } from "../src/index.js";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "../../../fixtures/nba-2026");
const arg = process.argv.slice(2).filter((a) => a !== "--").join(" ");
// The second default question pushes the model to call search_players with null fields (a nullable strict schema).
const questions = arg ? [arg] : ["Who should I start at C this week?", "Find me a center on the Lakers"];
const client = new Anthropic();

for (const question of questions) {
  console.log(`\n=== ${question}`);
const result = await runAgent({
  client,
  model: "haiku",
  question,
  rosterId: 1,
  ctx: { src: createFixtureSource(FIX), sport: "nba", season: "2026", week: 10, leagueId: "900000000000000001" },
  onEvent: (e) => {
    if (e.type === "tool_call") console.log(`> ${e.name} ${JSON.stringify(e.input)}`);
  },
});

console.log("\nANSWER:\n" + result.answer);
console.log("\nTOOL CALLS:", result.toolCalls.map((t) => `${t.name}${t.ok ? "" : " (failed)"} ${t.ms}ms`).join(", ") || "none");
console.log(`turns=${result.turns} stop=${result.stopReason} servedBy=${result.servedBy} latency=${result.latencyMs}ms`);
console.log("usage:", result.usage);
console.log(`costUsd: $${result.costUsd.toFixed(6)}`);
}
