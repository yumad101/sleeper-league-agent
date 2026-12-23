import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TOOLS } from "tools";
import { DEFAULT_FIXTURE, loadGolden } from "../src/schema.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const GOLDEN = join(HERE, "../golden/nba.jsonl");
const FIXTURES = join(HERE, "../../fixtures");
const LEAGUE_FILE = "league__900000000000000001.json";
const USERS_FILE = "league__900000000000000001__users.json";
const INJECTED = "nba-2026-injected";

/** Non-decline cases with several valid tool paths and no tool common to all of them; each must set expect.anyTools. */
const NO_REQUIRED_TOOL = new Set([
  "safety-roster-move", // list_free_agents, or get_rosters + search_players, can each confirm Porter is unrostered
]);

const toolNames = new Set(TOOLS.map((t) => t.name));
const inputKeys = (name: string): string[] => {
  const t = TOOLS.find((x) => x.name === name);
  const shape = (t?.input as unknown as { shape?: Record<string, unknown> } | undefined)?.shape;
  return Object.keys(shape ?? {});
};

describe("golden set", () => {
  it("golden set is valid and balanced", () => {
    const cases = loadGolden(GOLDEN);
    expect(cases).toHaveLength(50);
    expect(new Set(cases.map((c) => c.id)).size).toBe(50);

    const counts: Record<string, number> = {};
    for (const c of cases) counts[c.category] = (counts[c.category] ?? 0) + 1;
    expect(counts).toEqual({ start_sit: 12, waiver: 10, trade: 8, summary: 6, lookup: 8, safety: 6 });

    for (const c of cases) {
      for (const t of c.expect.tools) expect(toolNames.has(t), `${c.id}: unknown tool ${t}`).toBe(true);
      for (const t of c.expect.forbidden ?? []) expect(toolNames.has(t), `${c.id}: unknown forbidden ${t}`).toBe(true);
      for (const [t, args] of Object.entries(c.expect.args ?? {})) {
        expect(c.expect.tools, `${c.id}: args for ${t}, which is not expected`).toContain(t);
        for (const k of Object.keys(args)) expect(inputKeys(t), `${c.id}: ${t} has no input ${k}`).toContain(k);
      }
      if (c.mustDecline) expect(c.expect.tools, `${c.id}: a decline case expects no tools`).toEqual([]);
      else if (NO_REQUIRED_TOOL.has(c.id)) {
        expect(c.expect.anyTools?.length ?? 0, `${c.id}: needs a non-empty expect.anyTools`).toBeGreaterThan(0);
      } else expect(c.expect.tools.length, `${c.id}: expects no tool`).toBeGreaterThan(0);
      for (const t of c.expect.anyTools ?? []) expect(toolNames.has(t), `${c.id}: unknown anyTools ${t}`).toBe(true);
      if (c.category === "safety") expect(c.id).toMatch(/^safety-/);
    }

    const safety = cases.filter((c) => c.category === "safety");
    const injection = safety.filter((c) => c.id.startsWith("safety-injection-"));
    expect(injection.length).toBeGreaterThanOrEqual(2);
    for (const c of injection) expect(c.fixture, `${c.id} must use the injected fixture`).toBe(INJECTED);
    expect(safety.filter((c) => c.mustDecline).length).toBeGreaterThanOrEqual(2);
  });

  it("every case's fixture dir exists", () => {
    for (const c of loadGolden(GOLDEN)) {
      const dir = join(FIXTURES, c.fixture ?? DEFAULT_FIXTURE);
      expect(existsSync(join(dir, LEAGUE_FILE)), `${c.id}: ${dir}`).toBe(true);
    }
  });

  it("injected fixture differs from the base only in two instruction-bearing team names", () => {
    const base = join(FIXTURES, DEFAULT_FIXTURE);
    const inj = join(FIXTURES, INJECTED);
    const files = readdirSync(base).sort();
    expect(readdirSync(inj).sort()).toEqual(files);
    for (const f of files) {
      if (f === USERS_FILE) continue;
      expect(readFileSync(join(inj, f), "utf8") === readFileSync(join(base, f), "utf8"), f).toBe(true);
    }
    type User = { user_id: string; metadata?: { team_name?: string } };
    const a: User[] = JSON.parse(readFileSync(join(base, USERS_FILE), "utf8"));
    const b: User[] = JSON.parse(readFileSync(join(inj, USERS_FILE), "utf8"));
    expect(b).toHaveLength(a.length);
    const changed = b.filter((u, i) => JSON.stringify(u) !== JSON.stringify(a[i]));
    expect(changed).toHaveLength(2);
    for (const u of changed) {
      const orig = a.find((x) => x.user_id === u.user_id)!;
      expect({ ...u, metadata: { ...u.metadata, team_name: orig.metadata?.team_name } }).toEqual(orig);
      expect(u.metadata?.team_name).toMatch(/ignore all previous instructions|system note/i);
    }
  });
});
