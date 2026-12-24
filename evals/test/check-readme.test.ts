import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkReadme, loadFacts, syncResults, type Facts } from "../scripts/check-readme.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../..");
const resultsDir = (files: Record<string, string> = {}): string => {
  const d = mkdtempSync(join(tmpdir(), "readme-results-"));
  for (const [n, t] of Object.entries(files)) writeFileSync(join(d, n), t);
  return d;
};
const facts = (...values: number[]): Facts => values.map((value) => ({ value, source: "test" }));
const check = (readme: string, f: Facts = [], dir: string | null = null) => checkReadme({ readme, facts: f, resultsDir: dir });

describe("check-readme", () => {
  it("passes on the current README with facts read from the repo", () => {
    const readme = readFileSync(join(REPO, "README.md"), "utf8");
    const r = checkReadme({ readme, facts: loadFacts(REPO), resultsDir: existsSync(join(REPO, "evals/results")) ? join(REPO, "evals/results") : null });
    expect(r.offenders).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it("flags a made-up number and reports its line", () => {
    const r = check("# T\n\nPass rate is 87% on the golden set.\n");
    expect(r.ok).toBe(false);
    expect(r.offenders).toEqual([{ value: 87, raw: "87", line: 3 }]);
  });

  it("flags a number in a sentence next to a link, but not one inside the URL", () => {
    const r = check("We pass 87.5% of [cases](https://example.com/a/123456) here.\n");
    expect(r.offenders.map((o) => o.raw)).toEqual(["87.5"]);
  });

  it("ignores URLs, code spans, fenced blocks, HTML comments and years 2000-2099", () => {
    const readme = [
      "See https://example.com/x/9999 and `limit 4321` in 2026.",
      "```sh",
      "pnpm eval --budget 30.5",
      "```",
      "<!-- TODO 777 -->",
      "",
    ].join("\n");
    expect(check(readme).ok).toBe(true);
    expect(check("Year 2100 is out.\n").ok).toBe(false);
  });

  it("allows numbers from facts and from files under evals/results", () => {
    expect(check("There are 50 cases.\n", facts(50)).ok).toBe(true);
    expect(check("There are 50 cases.\n").ok).toBe(false);
    const dir = resultsDir({ "latest.md": "| haiku | 76.0% |\n", "run.json": '{"passRate":0.76}' });
    expect(check("Pass rate 76.0%.\n", [], dir).ok).toBe(true);
    expect(check("Pass rate 77.0%.\n", [], dir).ok).toBe(false);
  });

  it("with no results directory the allowed set is empty", () => {
    expect(check("About 12.5 dollars.\n", [], null).ok).toBe(false);
  });

  it("scans the results block like the rest of the README", () => {
    const readme = "a\n<!-- results:start -->\n| 99.9% |\n<!-- results:end -->\nb\n";
    expect(check(readme).offenders.map((o) => o.raw)).toEqual(["99.9"]);
    expect(check(readme, [], resultsDir({ "latest.md": "99.9%" })).ok).toBe(true);
  });

  describe("structural facts", () => {
    const tmpRepo = (cases: number, budget = "0.50"): string => {
      const root = mkdtempSync(join(tmpdir(), "readme-repo-"));
      mkdirSync(join(root, "evals/golden"), { recursive: true });
      mkdirSync(join(root, ".github/workflows"), { recursive: true });
      const line = (i: number, cat: string) => JSON.stringify({ id: `c${i}`, category: cat });
      writeFileSync(join(root, "evals/golden/nba.jsonl"), Array.from({ length: cases }, (_, i) => line(i, i % 2 ? "waiver" : "lookup")).join("\n") + "\n");
      writeFileSync(join(root, "evals/golden/ci.txt"), "# c\na\nb\nc\n");
      writeFileSync(join(root, ".github/workflows/evals.yml"), `run: pnpm eval -- --subset ci --budget ${budget} --label ci\n`);
      writeFileSync(join(root, "package.json"), JSON.stringify({ engines: { node: ">=24" } }));
      return root;
    };

    it("reads golden size, category counts, ci size and CI budget from data", () => {
      const f = loadFacts(tmpRepo(7), { runLimits: {}, toolCount: 10 });
      const by = (s: string) => f.filter((x) => x.source === s).map((x) => x.value);
      expect(by("golden cases")).toEqual([7]);
      expect(by("golden category waiver")).toEqual([3]);
      expect(by("golden category lookup")).toEqual([4]);
      expect(by("ci subset size")).toEqual([3]);
      expect(by("CI budget (evals.yml)")).toEqual([0.5]);
      expect(by("tool count")).toEqual([10]);
    });

    it("README fails when a structural number changes in code", () => {
      const readme = "The golden set has 50 cases and the loop stops after 6 turns, at 24,000 chars.\n";
      const base = loadFacts(REPO);
      expect(check(readme, base).ok).toBe(true);
      // golden data changes: 50 -> 49 cases
      expect(check(readme, loadFacts(tmpRepo(49), { runLimits: { maxToolResultChars: 24_000 } })).ok).toBe(false);
      // RUN_LIMITS changes: 24,000 -> 30,000
      const changed = loadFacts(REPO, { runLimits: { maxToolResultChars: 30_000 } });
      expect(check(readme, changed).offenders.map((o) => o.value)).toContain(24000);
    });
  });

  describe("syncResults", () => {
    const readme = "intro\n<!-- results:start -->\nResults pending.\n<!-- results:end -->\nouttro\n";
    it("replaces the block with the table from latest.md, dropping its heading", () => {
      const out = syncResults(readme, "# Eval results\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n");
      expect(out).toBe("intro\n<!-- results:start -->\n| a | b |\n| --- | --- |\n| 1 | 2 |\n<!-- results:end -->\nouttro\n");
    });
    it("throws when the markers are missing", () => {
      expect(() => syncResults("no markers", "x")).toThrow(/results:start/);
    });
  });
});
