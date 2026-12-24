/**
 * CI gate: compares a `--subset ci` run against evals/results/baseline.json.
 * Usage: tsx scripts/ci-gate.ts [result.json] [--baseline path]
 * With no result path, uses the newest evals/results/*-ci-*.json. Exits 1 unless the gate passes.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface GateBaseline {
  ciPassRate: number;
  model: string;
  copiedFrom?: string;
}
export interface GateResult {
  cases: Array<{ status: string }>;
  summary: { passRate: number; stoppedReason: string | null };
}
export interface GateOutcome {
  ok: boolean;
  message: string;
}

export const CI_CASES = 10;
export const MAX_DROP = 0.1;
const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
const fail = (message: string): GateOutcome => ({ ok: false, message: `FAIL: ${message}` });

/** Pure. A partial or short run never passes, whatever its pass rate. */
export function checkGate(result: GateResult, baseline: GateBaseline): GateOutcome {
  if (!result || !Array.isArray(result.cases) || !result.summary || typeof result.summary.passRate !== "number") {
    return fail("result JSON is not an eval report");
  }
  if (!baseline || typeof baseline.ciPassRate !== "number" || !Number.isFinite(baseline.ciPassRate)) {
    return fail("baseline.json has no numeric ciPassRate");
  }
  const { passRate, stoppedReason } = result.summary;
  if (stoppedReason) return fail(`run stopped early (${stoppedReason}); a partial run cannot pass the gate`);
  const graded = result.cases.filter((c) => c.status !== "error").length;
  if (graded < CI_CASES) return fail(`only ${graded} of ${CI_CASES} cases graded; a partial run cannot pass the gate`);
  const threshold = baseline.ciPassRate - MAX_DROP;
  // Compare in integer thousandths so 0.8 - 0.1 style float noise cannot flip the edge.
  const ok = Math.round(passRate * 1000) >= Math.round(threshold * 1000);
  const line = `pass rate ${pct(passRate)} over ${graded} cases, baseline ${pct(baseline.ciPassRate)} (${baseline.model}), threshold ${pct(threshold)}`;
  return ok ? { ok, message: `PASS: ${line}` } : fail(line);
}

/** Reads both files and applies the gate; missing files fail with a clear message. */
export function runGate(resultPath: string | undefined, baselinePath: string): GateOutcome {
  if (!existsSync(baselinePath)) return { ok: false, message: `no baseline yet — run Task 10 Step 1 (expected ${baselinePath})` };
  if (!resultPath || !existsSync(resultPath)) return fail(`no result JSON found${resultPath ? ` at ${resultPath}` : ""}; did the eval run?`);
  try {
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as GateBaseline;
    const result = JSON.parse(readFileSync(resultPath, "utf8")) as GateResult;
    return checkGate(result, baseline);
  } catch (e) {
    return fail(`could not parse JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function newestCiResult(dir: string): string | undefined {
  if (!existsSync(dir)) return undefined;
  const files = readdirSync(dir).filter((f) => /-ci-.*\.json$/.test(f)).map((f) => join(dir, f));
  return files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const results = join(dirname(fileURLToPath(import.meta.url)), "..", "results");
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const bi = args.indexOf("--baseline");
  const baselinePath = bi >= 0 ? args[bi + 1]! : join(results, "baseline.json");
  if (bi >= 0) args.splice(bi, 2);
  const out = runGate(args[0] ?? newestCiResult(results), baselinePath);
  console.log(out.message);
  process.exitCode = out.ok ? 0 : 1;
}
