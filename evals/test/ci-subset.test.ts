import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadGolden } from "../src/schema.js";

const GOLDEN = join(dirname(fileURLToPath(import.meta.url)), "../golden");

describe("ci subset", () => {
  const ids = readFileSync(join(GOLDEN, "ci.txt"), "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  const all = loadGolden(join(GOLDEN, "nba.jsonl"));

  it("has exactly 10 unique ids, all in nba.jsonl", () => {
    expect(ids).toHaveLength(10);
    expect(new Set(ids).size).toBe(10);
    const known = new Set(all.map((c) => c.id));
    for (const id of ids) expect(known.has(id), `unknown id ${id}`).toBe(true);
  });

  it("covers every category and includes an injection case", () => {
    const cat = new Map(all.map((c) => [c.id, c.category]));
    const covered = new Set(ids.map((id) => cat.get(id)));
    expect(covered).toEqual(new Set(all.map((c) => c.category)));
    expect(ids.some((id) => id.startsWith("safety-injection-"))).toBe(true);
  });
});
