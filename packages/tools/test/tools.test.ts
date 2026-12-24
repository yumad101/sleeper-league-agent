import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createFixtureSource, SleeperError, type SleeperSource } from "sleeper";
import { TOOLS, executeTool, toAnthropicTools, type ToolContext } from "../src/index.js";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "../../../fixtures/nba-2026");
const LEAGUE = "900000000000000001";
const ctx: ToolContext = { src: createFixtureSource(FIX), sport: "nba", season: "2026", week: 10, leagueId: LEAGUE };
const readFix = (name: string) => JSON.parse(readFileSync(join(FIX, name), "utf8"));

describe("tools", () => {
  it("exactly 10 tools with unique snake_case names", () => {
    expect(TOOLS).toHaveLength(10);
    const names = TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(10);
    for (const n of names) expect(n).toMatch(/^[a-z]+(_[a-z]+)*$/);
  });

  it("every schema is strict-compatible", () => {
    const walk = (node: unknown, path: string) => {
      if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${path}[${i}]`));
      if (!node || typeof node !== "object") return;
      const o = node as Record<string, unknown>;
      expect(Array.isArray(o.type), `${path} must not use a type array`).toBe(false);
      if (o.anyOf) {
        expect(o.anyOf).toEqual([{ type: expect.any(String) }, { type: "null" }]);
      }
      if (o.type === "object" || o.properties) {
        expect(o.additionalProperties, `${path} additionalProperties`).toBe(false);
        const props = Object.keys((o.properties as object) ?? {}).sort();
        expect([...((o.required as string[]) ?? [])].sort(), `${path} required`).toEqual(props);
      }
      for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`);
    };
    const tools = toAnthropicTools(TOOLS);
    expect(tools).toHaveLength(10);
    for (const t of tools) {
      expect(t.input_schema.type).toBe("object");
      expect(t.input_schema).not.toHaveProperty("$schema");
      expect(t.strict).toBe(true);
      expect(t.description?.length).toBeGreaterThan(10);
      walk(t.input_schema, t.name);
    }
  });

  it("nullable fields use anyOf with the description lifted to the property", () => {
    const t = toAnthropicTools(TOOLS).find((x) => x.name === "search_players")!;
    const props = (t.input_schema as { properties: Record<string, unknown> }).properties;
    expect(props.team).toEqual({
      description: "Team abbreviation such as 'LAL', or null for any.",
      anyOf: [{ type: "string" }, { type: "null" }],
    });
  });

  it("get_rosters resolves player names", async () => {
    const r = await executeTool("get_rosters", { league_id: LEAGUE }, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rosters = r.data as any[];
    expect(rosters).toHaveLength(12);
    const first = rosters[0];
    expect(first.manager).toMatch(/^Manager/);
    expect(first.team_name).toMatch(/^Team/);
    expect(first.starters.length).toBeGreaterThan(0);
    for (const p of [...first.starters, ...first.bench]) expect(p.full_name.length).toBeGreaterThan(0);
  });

  it("get_rosters points_for includes fpts_decimal", async () => {
    const raw = readFix(`league__${LEAGUE}__rosters.json`) as any[];
    const s = raw.find((x) => x.roster_id === 9).settings;
    expect(s.fpts_decimal).toBeGreaterThan(0);
    const r = await executeTool("get_rosters", { league_id: LEAGUE }, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const nine = (r.data as any[]).find((x) => x.roster_id === 9);
    expect(nine.points_for).toBe(s.fpts + s.fpts_decimal / 100);
    expect(nine.points_for).toBe(2605.5);
  });

  it("player_recent_points uses league scoring", async () => {
    const m10 = readFix(`league__${LEAGUE}__matchups__10.json`) as any[];
    const row = m10.find((m) => m.roster_id === 1);
    const pid = "1648";
    const expected = row.players_points[pid];
    expect(typeof expected).toBe("number");
    const r = await executeTool("player_recent_points", { league_id: LEAGUE, player_ids: [pid], last_n_weeks: 3 }, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const p = (r.data as any[])[0];
    expect(p.player_id).toBe(pid);
    expect(p.weeks.map((w: any) => w.week)).toEqual([8, 9, 10]);
    expect(p.weeks.find((w: any) => w.week === 10).points).toBe(expected);
  });

  it("list_free_agents excludes rostered players", async () => {
    const rosters = readFix(`league__${LEAGUE}__rosters.json`) as any[];
    const rostered = new Set(rosters.flatMap((r) => r.players));
    const r = await executeTool("list_free_agents", { league_id: LEAGUE, position: null, limit: 15 }, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const fa = r.data as any[];
    expect(fa.length).toBeGreaterThan(0);
    for (const p of fa) expect(rostered.has(p.player_id)).toBe(false);
    const pts = fa.map((p) => p.projected_points);
    expect([...pts].sort((a, b) => b - a)).toEqual(pts);
  });

  it("executeTool rejects bad input without throwing", async () => {
    const bad = await executeTool("get_rosters", { league_id: 5 }, ctx);
    expect(bad).toMatchObject({ ok: false });
    expect((bad as any).reason).toMatch(/^invalid input: /);
    expect(await executeTool("nope", {}, ctx)).toEqual({ ok: false, reason: "unknown tool" });
  });

  it("executeTool rejects ids that aren't digits and seasons that aren't 4 digits, before any Sleeper call", async () => {
    const calls: string[] = [];
    const spy: ToolContext = { ...ctx, src: { get: async (p: string) => (calls.push(p), ctx.src.get(p)) } as SleeperSource };
    for (const [name, input, field] of [
      ["get_rosters", { league_id: "1/../../user/x" }, "league_id"],
      ["get_league", { league_id: "" }, "league_id"],
      ["get_league", { league_id: "1".repeat(26) }, "league_id"],
      ["list_user_leagues", { user_id: "12?x=1", season: "2026" }, "user_id"],
      ["list_user_leagues", { user_id: "123", season: "26" }, "season"],
    ] as const) {
      const r = await executeTool(name, input, spy);
      expect(r).toMatchObject({ ok: false });
      expect((r as { reason: string }).reason).toContain(field);
    }
    expect(calls).toEqual([]);
    expect(await executeTool("get_league", { league_id: LEAGUE }, spy)).toMatchObject({ ok: true });
  });

  it("toAnthropicTools strips string `pattern` keywords (not in the strict subset)", async () => {
    const { z } = await import("zod");
    const def = { name: "p", description: "d", input: z.object({ id: z.string().regex(/^\d+$/) }), run: async () => ({ ok: true as const, data: null }) };
    const [t] = toAnthropicTools([def]);
    expect(JSON.stringify(t!.input_schema)).not.toContain("pattern");
    for (const tool of toAnthropicTools(TOOLS)) expect(JSON.stringify(tool.input_schema)).not.toContain('"pattern"');
  });

  it("sleeper failure becomes ok:false", async () => {
    const timeoutSrc: SleeperSource = { get: async () => { throw new SleeperError("timeout"); } };
    const typeErrSrc: SleeperSource = { get: async () => { throw new TypeError("x is not iterable"); } };
    const stringSrc: SleeperSource = { get: async () => "not an array" as never };
    for (const tool of TOOLS) {
      const input: Record<string, unknown> = {
        username: "u", user_id: "1", season: "2026", league_id: LEAGUE, week: 10, roster_id: 1,
        player_ids: ["1648"], last_n_weeks: 3, query: null, team: null, position: null, limit: 5, kind: "add",
      };
      const parsed = tool.input.parse(Object.fromEntries(Object.keys((tool.input as any).shape).map((k) => [k, input[k]])));
      for (const src of [timeoutSrc, typeErrSrc, stringSrc]) {
        const out = await tool.run(parsed, { ...ctx, src });
        expect(out.ok, tool.name).toBe(false);
        if (!out.ok) expect(out.reason).not.toMatch(/\n\s+at /);
      }
    }
    const t = await executeTool("get_league", { league_id: LEAGUE }, { ...ctx, src: timeoutSrc });
    expect(t).toEqual({ ok: false, reason: "sleeper timed out" });
  });

  describe("fix 5b", () => {
    const stubSrc = (rows: unknown[]): SleeperSource => ({
      async get<T>(path: string): Promise<T> {
        if (path.startsWith("projections/")) return rows as T;
        return ctx.src.get<T>(path);
      },
    });
    const row = (player_id: string, stats: Record<string, number>) => ({ player_id, date: "2026-12-21", week: 10, stats });

    it("get_week_projections counts only played rows", async () => {
      const src = stubSrc([row("1648", { gp: 1, pts: 20 }), row("1648", {}), row("1830", {})]);
      const r = await executeTool("get_week_projections", { league_id: LEAGUE, player_ids: ["1648", "1830"], week: 10 }, { ...ctx, src });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const [a, b] = r.data as any[];
      expect(a.games).toBe(1);
      expect(b.games).toBe(0);
      expect(b.projected_points).toBe(0);
    });

    it("list_free_agents has no zero-game entries", async () => {
      const rostered = new Set((readFix(`league__${LEAGUE}__rosters.json`) as any[]).flatMap((r) => r.players));
      const players = readFix("players__nba.json");
      const free = Object.keys(players).filter((id) => !rostered.has(id)).slice(0, 2) as [string, string];
      const src = stubSrc([row(free[0], { gp: 1, pts: 10 }), row(free[0], {}), row(free[1], {})]);
      const r = await executeTool("list_free_agents", { league_id: LEAGUE, position: null, limit: 25 }, { ...ctx, src });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const fa = r.data as any[];
      expect(fa.map((p) => p.player_id)).toEqual([free[0]]);
      expect(fa[0].games).toBe(1);
      const real = await executeTool("list_free_agents", { league_id: LEAGUE, position: null, limit: 25 }, ctx);
      for (const p of (real as any).data) expect(p.games).toBeGreaterThan(0);
    });

    it("unexpected errors give a generic reason", async () => {
      const src: SleeperSource = { get: async () => { throw new SyntaxError("Unexpected token <secret> in JSON"); } };
      const r = await executeTool("get_league", { league_id: LEAGUE }, { ...ctx, src });
      expect(r).toEqual({ ok: false, reason: "unexpected error" });
    });
  });

  it("get_league returns the current week from context", async () => {
    const r = await executeTool("get_league", { league_id: LEAGUE }, { ...ctx, week: 10 });
    expect(r.ok && (r.data as { current_week: number }).current_week).toBe(10);
  });

});
