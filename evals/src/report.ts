import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelKey } from "agent";
import type { JudgeResult } from "./graders.js";
import type { gradeGrounding, gradeTools } from "./graders.js";

/**
 * Why a run ended before every case ran. "interrupted" is Ctrl-C; "error" is an unexpected throw;
 * "judge_error" is a deterministic judge request failure (the request shape is wrong); "errors" is the
 * circuit breaker (3 consecutive error cases for a model).
 */
export type StoppedReason =
  | "budget"
  | "credit"
  | "auth"
  | "rate_limit"
  | "error"
  | "interrupted"
  | "judge_error"
  | "errors"
  | null;

export interface CaseResult {
  id: string;
  category: string;
  trial: number;
  /**
   * "ok" = graded. "fail" = the agent could not answer (a deterministic API error such as a 400); graded as a
   * failure and counted in every rate. "error" = a transient API failure twice in a row (agent or judge); the
   * case is left out of rates, latency and $/task.
   */
  status: "ok" | "fail" | "error";
  /** Set on error cases. */
  error?: string;
  pass: boolean;
  tools: ReturnType<typeof gradeTools>;
  grounding: ReturnType<typeof gradeGrounding>;
  judge: JudgeResult;
  latencyMs: number;
  /** Agent plus judge for the final attempt. Failed attempts are not here; they count in summary.totalCostUsd. */
  costUsd: number;
  /** The final attempt's agent cost. */
  agentCostUsd: number;
  judgeCostUsd: number;
  fallbackRan: boolean;
  /** The agent's final answer, kept for error analysis (graders already ran on it). Absent in older reports. */
  answer?: string;
  /** Tool names and inputs the agent sent, in order. Absent in older reports. */
  toolCalls?: { name: string; input: unknown }[];
}

export interface EvalSummary {
  passRate: number;
  byCategory: Record<string, number>;
  latencyP50Ms: number;
  latencyP95Ms: number;
  /** Mean AGENT-only cost per graded case; what a visitor's question costs. Excludes the judge. */
  costPerTaskUsd: number;
  /** Judge cost over graded cases. */
  judgeCostUsd: number;
  /** Everything spent: agent + judge, retries, and cases cut short by a stop. */
  totalCostUsd: number;
  /** Cases left out of the rates because the API failed. */
  errorCases: number;
  fallbackRuns: number;
  stoppedForBudget: boolean;
  /** Why the run ended early; "auth" (no or bad credentials) is an addition to budget/credit. */
  stoppedReason: StoppedReason;
  /** Detail for stoppedReason "judge_error". */
  stoppedMessage?: string;
}

export interface EvalReport {
  label: string;
  date: string;
  model: ModelKey;
  trials: number;
  cases: CaseResult[];
  summary: EvalSummary;
}

/** Nearest-rank percentile (p in 0..100) of unsorted values; 0 for an empty list. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1]!;
}

export function summarize(all: CaseResult[], stoppedReason: StoppedReason, extraCostUsd = 0, stoppedMessage?: string): EvalSummary {
  const cases = all.filter((c) => c.status !== "error");
  const n = cases.length;
  const cats: Record<string, { pass: number; n: number }> = {};
  for (const c of cases) {
    const e = (cats[c.category] ??= { pass: 0, n: 0 });
    e.n++;
    if (c.pass) e.pass++;
  }
  const lat = cases.map((c) => c.latencyMs);
  return {
    passRate: n ? cases.filter((c) => c.pass).length / n : 0,
    byCategory: Object.fromEntries(Object.entries(cats).map(([k, v]) => [k, v.pass / v.n])),
    latencyP50Ms: percentile(lat, 50),
    latencyP95Ms: percentile(lat, 95),
    costPerTaskUsd: n ? cases.reduce((s, c) => s + c.agentCostUsd, 0) / n : 0,
    judgeCostUsd: cases.reduce((s, c) => s + c.judgeCostUsd, 0),
    totalCostUsd: all.reduce((s, c) => s + c.costUsd, 0) + extraCostUsd,
    errorCases: all.length - n,
    fallbackRuns: cases.filter((c) => c.fallbackRan).length,
    stoppedForBudget: stoppedReason === "budget",
    stoppedReason,
    ...(stoppedMessage ? { stoppedMessage } : {}),
  };
}

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
const usd = (x: number): string => `$${x.toFixed(3)}`;
const secs = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

/** Hand-written analysis kept below the generated table; renderLatest appends it so a new run does not drop it. */
export const NOTES_FILE = "notes.md";

/** latest.md: one row per (label, model), newest first, from every report JSON in the dir, then notes.md if present. */
export function renderLatest(resultsDir: string): string {
  const reports: EvalReport[] = [];
  for (const f of readdirSync(resultsDir).filter((x) => x.endsWith(".json")).sort()) {
    try {
      const r = JSON.parse(readFileSync(join(resultsDir, f), "utf8")) as EvalReport;
      if (r && Array.isArray(r.cases) && r.summary && r.model && r.label && r.cases.length > 0) reports.push(r);
    } catch {
      // not a report file
    }
  }
  const newest = new Map<string, EvalReport>();
  for (const r of reports) {
    const key = `${r.label}\u0000${r.model}`;
    const prev = newest.get(key);
    if (!prev || r.date >= prev.date) newest.set(key, r);
  }
  const rows = [...newest.values()].sort(
    (a, b) => b.date.localeCompare(a.date) || a.label.localeCompare(b.label) || a.model.localeCompare(b.model),
  );
  const lines = [
    "# Eval results",
    "",
    "| Model | Label | Date | Trials | Pass rate | p50 | p95 | $/task (agent only) | Fallback runs |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of rows) {
    const s = r.summary;
    const graded = r.cases.filter((c) => c.status !== "error");
    const passed = graded.filter((c) => c.pass).length;
    const errs = s.errorCases ?? 0;
    const partial = (errs ? `, ${errs} error${errs === 1 ? "" : "s"}` : "") + (s.stoppedReason ? ` (partial: ${s.stoppedReason}${s.stoppedMessage ? `, ${s.stoppedMessage}` : ""})` : "");
    lines.push(
      `| ${r.model} | ${r.label} | ${r.date} | ${r.trials} | ${pct(s.passRate)} (${passed}/${graded.length})${partial} | ${secs(s.latencyP50Ms)} | ${secs(s.latencyP95Ms)} | ${usd(s.costPerTaskUsd)} | ${s.fallbackRuns} |`,
    );
  }
  const notesPath = join(resultsDir, NOTES_FILE);
  const notes = existsSync(notesPath) ? readFileSync(notesPath, "utf8").trim() : "";
  return `${lines.join("\n")}\n${notes ? `\n${notes}\n` : ""}`;
}
