/**
 * CI gate: compares a `--subset ci` run against evals/results/baseline.json.
 * Usage: tsx scripts/ci-gate.ts <result.json> [--baseline path] [--ids path-to-ci.txt] [--trials-report]
 * The result path is required and exact (the workflow passes the file the runner was told to write with --out);
 * there is no "newest file" lookup, so a stale committed result can never be graded. Exits 1 unless the gate passes.
 * `--trials-report` prints per-trial pass rates (for choosing the baseline) and exits 0.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface GateBaseline {
  ciPassRate: number;
  model: string;
  copiedFrom?: string;
}
export interface GateCase {
  id: string;
  trial: number;
  status: string;
  pass: boolean;
}
export interface GateResult {
  model: string;
  cases: GateCase[];
  summary: { passRate: number; stoppedReason: string | null };
}
export interface GateOutcome {
  ok: boolean;
  message: string;
}

export const CI_CASES = 10;
export const MAX_DROP = 0.1;
/** Baseline rule: trials of the ci subset that differ by more than this mean flipping cases that must be replaced. */
export const MAX_TRIAL_SPREAD = 0.2;
const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
const fail = (message: string): GateOutcome => ({ ok: false, message: `FAIL: ${message}` });

/** Pass rate of each trial (graded cases only), in trial order. Step 1 uses the lowest as ciPassRate. */
export function perTrialPassRates(result: GateResult): number[] {
  const by = new Map<number, { pass: number; n: number }>();
  for (const c of result.cases) {
    if (c.status === "error") continue;
    const e = by.get(c.trial) ?? { pass: 0, n: 0 };
    e.n++;
    if (c.pass) e.pass++;
    by.set(c.trial, e);
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([, e]) => e.pass / e.n);
}

/** Pure. A partial or short run never passes, whatever its pass rate. */
export function checkGate(result: GateResult, baseline: GateBaseline, expectedIds: string[]): GateOutcome {
  if (!result || !Array.isArray(result.cases) || !result.summary || typeof result.summary.passRate !== "number") {
    return fail("result JSON is not an eval report");
  }
  if (!baseline || typeof baseline.ciPassRate !== "number" || !Number.isFinite(baseline.ciPassRate)) {
    return fail("baseline.json has no numeric ciPassRate");
  }
  const { passRate, stoppedReason } = result.summary;
  if (result.model !== baseline.model) {
    return fail(`run used model "${result.model}" but the baseline was measured on "${baseline.model}"; re-baseline or set EVAL_MODEL to match`);
  }
  if (stoppedReason) return fail(`run stopped early (${stoppedReason}); a partial run cannot pass the gate`);
  const graded = result.cases.filter((c) => c.status !== "error").length;
  if (graded < CI_CASES) return fail(`only ${graded} of ${CI_CASES} cases graded; a partial run cannot pass the gate`);
  const got = result.cases.map((c) => c.id).sort();
  const want = [...expectedIds].sort();
  if (got.length !== want.length || got.some((id, i) => id !== want[i]) || result.cases.some((c) => c.trial !== 0)) {
    return fail(`graded cases are not exactly the ${want.length} ids in ci.txt with one trial each (got ${got.length} cases); the baseline only applies to that subset`);
  }
  const threshold = baseline.ciPassRate - MAX_DROP;
  // Compare in integer thousandths so 0.8 - 0.1 style float noise cannot flip the edge.
  const ok = Math.round(passRate * 1000) >= Math.round(threshold * 1000);
  const line = `pass rate ${pct(passRate)} over ${graded} cases, baseline ${pct(baseline.ciPassRate)} (${baseline.model}), threshold ${pct(threshold)}`;
  return ok ? { ok, message: `PASS: ${line}` } : fail(line);
}

/** Reads both files and applies the gate; missing files fail with a clear message. */
export function runGate(resultPath: string | undefined, baselinePath: string, expectedIds: string[]): GateOutcome {
  if (!existsSync(baselinePath)) return { ok: false, message: `no baseline yet — run Task 10 Step 1 (expected ${baselinePath})` };
  if (!resultPath || !existsSync(resultPath)) return fail(`no result JSON found${resultPath ? ` at ${resultPath}` : ""}; did the eval run?`);
  try {
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as GateBaseline;
    const result = JSON.parse(readFileSync(resultPath, "utf8")) as GateResult;
    return checkGate(result, baseline, expectedIds);
  } catch (e) {
    return fail(`could not parse JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export function readCiIds(file: string): string[] {
  return readFileSync(file, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const evalsDir = join(dirname(fileURLToPath(import.meta.url)), "..");
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const take = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    if (i < 0) return undefined;
    const v = args[i + 1];
    args.splice(i, 2);
    return v;
  };
  const baselinePath = take("--baseline") ?? join(evalsDir, "results", "baseline.json");
  const idsPath = take("--ids") ?? join(evalsDir, "golden", "ci.txt");
  const ti = args.indexOf("--trials-report");
  if (ti >= 0 && args[ti + 1] !== undefined) {
    const r = JSON.parse(readFileSync(args[ti + 1]!, "utf8")) as GateResult;
    const rates = perTrialPassRates(r);
    console.log(`per-trial pass rates: ${rates.map((x) => pct(x)).join(", ")}; lowest ${pct(Math.min(...rates))}; spread ${pct(Math.max(...rates) - Math.min(...rates))}${Math.max(...rates) - Math.min(...rates) > MAX_TRIAL_SPREAD ? " (over the limit: replace the cases that flip)" : ""}`);
  } else {
    const out = runGate(args[0], baselinePath, readCiIds(idsPath));
    console.log(out.message);
    process.exitCode = out.ok ? 0 : 1;
  }
}
