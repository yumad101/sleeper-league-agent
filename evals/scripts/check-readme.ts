/**
 * README number check. Every counted number in README.md must be either
 *  - a structural fact about the code or data, read at runtime (see loadFacts), or
 *  - a year 2000-2099, or
 *  - present in some file under evals/results/.
 * "Counted" is decided by extractNumbers from evals/src/graders.ts, the same rule gradeGrounding uses.
 * URLs, code spans, fenced code blocks and HTML comments (other than the results markers) are not scanned.
 *
 * Usage: pnpm check-readme [--write]
 *   --verbose  also print every structural fact with its source.
 *   --root <dir>  check another checkout (tests).
 *   --write  first re-syncs the block between <!-- results:start --> and <!-- results:end --> from
 *            evals/results/latest.md (if it exists), then checks.
 * Without --write it only checks; a stale results block (latest.md exists and differs) is an error.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RUN_LIMITS } from "../../packages/agent/src/limits.js";
import { TOOLS } from "../../packages/tools/src/tools.js";
import { extractNumbers } from "../src/graders.js";
import { MAX_DROP, MAX_TRIAL_SPREAD } from "./ci-gate.js";

export const START = "<!-- results:start -->";
export const END = "<!-- results:end -->";

export type Facts = { value: number; source: string }[];
export interface Offender {
  value: number;
  raw: string;
  line: number;
}
export interface CheckResult {
  ok: boolean;
  offenders: Offender[];
}

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = join(HERE, "..", "..");

// ---------------------------------------------------------------- facts

/**
 * Structural numbers: facts about the code, never typed in here. Golden size and category counts come from
 * evals/golden/nba.jsonl, the CI subset size from ci.txt, the CI budget from .github/workflows/evals.yml,
 * the CI gate drop from ci-gate.ts, the tool count from TOOLS, the run limits from RUN_LIMITS, the Node major from package.json engines.
 * `overrides` is for tests.
 */
export function loadFacts(root: string, overrides: { runLimits?: Record<string, unknown>; toolCount?: number } = {}): Facts {
  const facts: Facts = [];
  const add = (value: number, source: string) => {
    if (Number.isFinite(value)) facts.push({ value, source });
  };
  for (const [k, v] of Object.entries(overrides.runLimits ?? RUN_LIMITS)) if (typeof v === "number") add(v, `RUN_LIMITS.${k}`);
  add(overrides.toolCount ?? TOOLS.length, "tool count");

  const golden = readFileSync(join(root, "evals/golden/nba.jsonl"), "utf8").split("\n").filter((l) => l.trim());
  add(golden.length, "golden cases");
  const byCategory = new Map<string, number>();
  for (const l of golden) {
    const c = (JSON.parse(l) as { category: string }).category;
    byCategory.set(c, (byCategory.get(c) ?? 0) + 1);
  }
  for (const [c, n] of byCategory) add(n, `golden category ${c}`);

  const ci = readFileSync(join(root, "evals/golden/ci.txt"), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  add(ci.length, "ci subset size");

  const wf = readFileSync(join(root, ".github/workflows/evals.yml"), "utf8");
  for (const m of wf.matchAll(/--budget\s+([\d.]+)/g)) add(Number(m[1]), "CI budget (evals.yml)");

  add(MAX_DROP, "ci-gate MAX_DROP");
  add(MAX_TRIAL_SPREAD, "ci-gate MAX_TRIAL_SPREAD");

  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { engines?: { node?: string } };
  const node = pkg.engines?.node?.match(/\d+/);
  if (node) add(Number(node[0]), "Node major (package.json engines)");
  return facts;
}

// ---------------------------------------------------------------- scanning

const blank = (s: string): string => s.replace(/[^\n]/g, " ");

/** A code span that is a command, flag, env var or path (not a claim): blanked. Any other span is scanned. */
const COMMANDISH = /^(?:pnpm|corepack|claude|node|npx|cp|git|tsx|DEMO_|SLEEPER_|[A-Z][A-Z0-9_]*=|[-.~/])|\//;

/** The results block, which is synced from latest.md and checked by the stale check, not scanned. */
function blankResultsBlock(s: string): string {
  const a = s.indexOf(START);
  const b = s.indexOf(END);
  if (a < 0 || b < a) return s;
  return s.slice(0, a) + blank(s.slice(a, b + END.length)) + s.slice(b + END.length);
}

/** README with fences, comments, the results block, link targets and URLs blanked (line numbers kept). Code spans stay. */
function base(readme: string): string {
  return blankResultsBlock(readme)
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, blank)
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/\]\([^)\n]*\)/g, blank)
    .replace(/https?:\/\/[^\s)>\]]+/g, blank);
}

/** The text scanned for numbers: base() with command/path-like code spans blanked too. */
export function prose(readme: string): string {
  return base(readme).replace(/(`+)([^`\n]*?)\1/g, (m, _t: string, inner: string) => (COMMANDISH.test(inner.trim()) ? blank(m) : m));
}

const isYear = (n: number) => Number.isInteger(n) && n >= 2000 && n <= 2099;

/** Numbers in the files under dir (any depth, any text file). */
function resultNumbers(dir: string): Set<number> {
  const out = new Set<number>();
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) for (const n of resultNumbers(p)) out.add(n);
    else for (const n of extractNumbers(readFileSync(p, "utf8"))) out.add(n);
  }
  return out;
}

export function checkReadme(opts: { readme: string; facts: Facts; resultsDir: string | null }): CheckResult {
  const allowed = new Set<number>(opts.facts.map((f) => f.value));
  if (opts.resultsDir && existsSync(opts.resultsDir)) for (const n of resultNumbers(opts.resultsDir)) allowed.add(n);
  const offenders: Offender[] = [];
  const seen = new Set<string>();
  const flag = (value: number, raw: string, line: number) => {
    if (allowed.has(value) || isYear(value) || seen.has(`${line}:${raw}`)) return;
    seen.add(`${line}:${raw}`);
    offenders.push({ value, raw, line });
  };
  // Pass 1: the graders' number rule over prose and non-command code spans.
  prose(opts.readme)
    .split("\n")
    .forEach((text, i) => {
      // Per line, because extractNumbers' list-ordinal rule is line-based. Raw tokens come from the same call.
      const values = extractNumbers(text);
      const raws = [...text.replace(/^\s*(?:[-*•]\s*)?\d+[.)]\s+/, "").matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)]
        .map((m) => m[0])
        .filter((r) => extractNumbers(r).length === 1);
      values.forEach((value, j) => flag(value, raws[j] ?? String(value), i + 1));
    });
  // Pass 2: percentages and dollar amounts of any digit count, anywhere outside fences, URLs, comments and the results block.
  base(opts.readme)
    .split("\n")
    .forEach((text, i) => {
      for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*%|\$\s*(\d+(?:\.\d+)?)/g)) flag(Number(m[1] ?? m[2]), m[1] ?? m[2]!, i + 1);
    });
  offenders.sort((x, y) => x.line - y.line);
  return { ok: offenders.length === 0, offenders };
}

// ---------------------------------------------------------------- results block

/** The block's current content (between the markers), without the markers. */
export function resultsBlock(readme: string): string {
  const a = readme.indexOf(START);
  const b = readme.indexOf(END);
  if (a < 0 || b < a) throw new Error(`README.md needs ${START} ... ${END}`);
  return readme.slice(a + START.length, b).replace(/^\n/, "");
}

/** The table part of latest.md: its "# Eval results" heading and blank lines around it are dropped. */
export function tableOf(latest: string): string {
  return latest.replace(/^# .*\n/, "").replace(/^\n+/, "").replace(/\n*$/, "\n");
}

/** README with the results block replaced by the table from latest.md. */
export function syncResults(readme: string, latest: string): string {
  const a = readme.indexOf(START);
  const b = readme.indexOf(END);
  if (a < 0 || b < a) throw new Error(`README.md needs ${START} ... ${END}`);
  return `${readme.slice(0, a + START.length)}\n${tableOf(latest)}${readme.slice(b)}`;
}

// ---------------------------------------------------------------- CLI

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const write = argv.includes("--write");
  const ri = argv.indexOf("--root");
  const root = ri >= 0 ? argv[ri + 1]! : REPO;
  const readmePath = join(root, "README.md");
  const resultsDir = join(root, "evals/results");
  const latestPath = join(resultsDir, "latest.md");
  let readme = readFileSync(readmePath, "utf8");
  const problems: string[] = [];

  if (existsSync(latestPath)) {
    const synced = syncResults(readme, readFileSync(latestPath, "utf8"));
    if (synced !== readme) {
      if (write) {
        writeFileSync(readmePath, synced);
        readme = synced;
        console.log("check-readme: results block synced from evals/results/latest.md");
      } else {
        problems.push("results block differs from evals/results/latest.md (run: pnpm check-readme --write)");
      }
    }
  } else if (write) {
    console.log("check-readme: evals/results/latest.md does not exist yet; results block left as is");
  }

  const facts = loadFacts(root);
  if (argv.includes("--verbose")) for (const f of facts) console.log(`${f.value}\t${f.source}`);
  const r = checkReadme({ readme, facts, resultsDir: existsSync(resultsDir) ? resultsDir : null });
  for (const o of r.offenders) problems.push(`README.md:${o.line}: "${o.raw}" is not a structural fact, a year, or in evals/results/`);
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`check-readme: ok (${facts.length} structural facts, results dir ${existsSync(resultsDir) ? "present" : "absent"})`);
}
