import { readdirSync, readFileSync } from "node:fs";
import { createFixtureSource } from "sleeper";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs script without types
import { FIXTURE_DIR, OUT_FILE, renderFixtureModule } from "../scripts/gen-fixture-data.mjs";
import { FIXTURE_JSON } from "../lib/fixture-data.generated";
import { createMemorySource } from "../lib/fixture-source";

describe("bundled fixture league", () => {
  it("the committed generated module matches fixtures/nba-2026 on disk (run scripts/gen-fixture-data.mjs)", () => {
    expect(readFileSync(OUT_FILE, "utf8")).toBe(renderFixtureModule());
    const names = readdirSync(FIXTURE_DIR).filter((f) => f.endsWith(".json")).sort();
    expect(Object.keys(FIXTURE_JSON).sort()).toEqual(names);
    expect(names).toHaveLength(28);
    for (const n of names) expect(FIXTURE_JSON[n]).toBe(readFileSync(FIXTURE_DIR + n, "utf8"));
    expect(Object.keys(FIXTURE_JSON).some((n) => n.includes("injected"))).toBe(false);
  });

  it("the memory source serves the same bodies as the fs fixture source", async () => {
    const mem = createMemorySource(FIXTURE_JSON);
    const fs = createFixtureSource(FIXTURE_DIR);
    for (const p of ["state/nba", "league/900000000000000001", "league/900000000000000001/rosters", "players/nba/trending/add?lookback_hours=24&limit=25"]) {
      expect(await mem.get(p)).toEqual(await fs.get(p));
    }
    await expect(mem.get("league/123")).rejects.toMatchObject({ name: "SleeperError", kind: "not_found" });
    await expect(mem.get("__proto__")).rejects.toMatchObject({ kind: "not_found" });
  });
});
