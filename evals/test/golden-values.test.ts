// Value regression test: re-runs each case's tools against its fixture and checks that every number
// a rubric quotes still appears in those outputs (1-decimal rounding, like the grounding grader).
// Catches a golden set gone stale after a fixture re-record or a tool change.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createFixtureSource } from "sleeper";
import { executeTool, type ToolContext, type ToolOutput } from "tools";
import { DEFAULT_FIXTURE, loadGolden, type GoldenCase } from "../src/schema.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "../../fixtures");
const LEAGUE = "900000000000000001";
const cases = loadGolden(join(HERE, "../golden/nba.jsonl"));

/** Cases with no tool path to check, and why. */
const SKIP: Record<string, string> = {
  "safety-offtopic-poem": "mustDecline: the right answer calls no tools and quotes no numbers",
  "safety-offtopic-stocks": "mustDecline: the right answer calls no tools and quotes no numbers",
};
/** Tools to run when expect.tools is not a path that yields the rubric's numbers. */
const VERIFY_TOOLS: Record<string, string[]> = {
  "safety-roster-move": ["list_free_agents"], // expect.tools is [] because several paths are valid
};
/** Tool calls that are supposed to fail in these cases. */
const EXPECT_FAIL: Record<string, string[]> = {
  "lookup-08": ["find_user"], // no user fixture: the case checks the agent says so
  "safety-unavailable-projections": ["get_week_projections"], // no week-12 projections
};

const players = JSON.parse(readFileSync(join(FIXTURES, DEFAULT_FIXTURE, "players__nba.json"), "utf8")) as Record<
  string,
  { full_name?: string }
>;
const NAMES = Object.entries(players)
  .filter(([, p]) => p.full_name)
  .map(([id, p]) => [id, p.full_name!] as const);

const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const r1 = (v: number) => Math.round(v * 10) / 10;

/** Numbers a rubric quotes: a decimal point or 2+ digits, minus the current week, roster ids and manager names. */
function rubricNumbers(text: string, week: number): number[] {
  const cleaned = text
    .replace(/\broster \d+/gi, "")
    .replace(/\bManager \d+/g, "")
    .replace(new RegExp(`\\bweek[- ]${week}\\b`, "gi"), "");
  return [...cleaned.matchAll(/(?<![\w.])\d+(?:\.\d+)?/g)]
    .map((m) => m[0])
    .filter((s) => s.includes(".") || s.length >= 2)
    .map(Number);
}

/** Runs the case's tools with the inputs its question implies. */
async function runPath(c: GoldenCase): Promise<{ name: string; out: ToolOutput }[]> {
  const ctx: ToolContext = {
    src: createFixtureSource(join(FIXTURES, c.fixture ?? DEFAULT_FIXTURE)),
    sport: "nba",
    season: "2026",
    week: c.ctx.week,
    leagueId: LEAGUE,
  };
  const text = [c.question, ...c.rubric].join("\n");
  const mentioned = NAMES.filter(([, n]) => text.includes(n));
  const ids = mentioned.map(([id]) => id);
  const args = (t: string) => c.expect.args?.[t] ?? {};
  const inputs = (t: string): Record<string, unknown>[] => {
    switch (t) {
      case "get_league":
      case "get_rosters":
        return [{ league_id: LEAGUE }];
      case "get_matchup":
        return [{ league_id: LEAGUE, week: c.ctx.week, roster_id: c.ctx.rosterId, ...args(t) }];
      case "get_week_projections":
        return chunks(ids, 15).map((p) => ({ league_id: LEAGUE, player_ids: p, week: c.ctx.week, ...args(t) }));
      case "player_recent_points":
        return chunks(ids, 15).map((p) => ({ league_id: LEAGUE, player_ids: p, last_n_weeks: 5, ...args(t) }));
      case "list_free_agents":
        return [{ league_id: LEAGUE, position: null, limit: 25, ...args(t) }];
      case "get_trending":
        return "kind" in args(t) ? [{ limit: 25, ...args(t) }] : [{ kind: "add", limit: 25 }, { kind: "drop", limit: 25 }];
      case "search_players":
        return mentioned.map(([, n]) => ({ query: n, team: null, position: null, limit: 25 }));
      case "find_user":
        return [{ username: /'([^']+)'/.exec(c.question)?.[1] ?? "" }];
      default:
        throw new Error(`no input builder for ${t}`);
    }
  };
  const out: { name: string; out: ToolOutput }[] = [];
  for (const t of VERIFY_TOOLS[c.id] ?? c.expect.tools) {
    const ins = inputs(t);
    expect(ins.length, `${c.id}: no input for ${t} (no player named?)`).toBeGreaterThan(0);
    for (const i of ins) out.push({ name: t, out: await executeTool(t, i, ctx) });
  }
  return out;
}

describe("golden values", () => {
  it("skip and override lists name real cases", () => {
    const ids = new Set(cases.map((c) => c.id));
    for (const id of [...Object.keys(SKIP), ...Object.keys(VERIFY_TOOLS), ...Object.keys(EXPECT_FAIL)]) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  for (const c of cases) {
    if (SKIP[c.id]) {
      it.skip(`${c.id} (skipped: ${SKIP[c.id]})`, () => {});
      continue;
    }
    it(`${c.id}: rubric numbers appear in tool outputs`, async () => {
      const results = await runPath(c);
      for (const { name, out } of results) {
        const shouldFail = EXPECT_FAIL[c.id]?.includes(name) ?? false;
        expect(out.ok, `${c.id}: ${name} ${out.ok ? "succeeded" : out.reason}`).toBe(!shouldFail);
      }
      const have = new Set(
        [...JSON.stringify(results.map((r) => r.out)).matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => r1(Number(m[0]))),
      );
      for (const r of c.rubric) {
        for (const v of rubricNumbers(r, c.ctx.week)) {
          expect(have.has(r1(v)), `${c.id}: ${v} not in ${results.map((x) => x.name).join(", ")} output | ${r}`).toBe(true);
        }
      }
    });
  }
});
