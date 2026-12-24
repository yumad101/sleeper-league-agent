import Anthropic from "@anthropic-ai/sdk";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { classifyApiError, MODELS, type ErrorKind, runAgent as realRunAgent, type AgentClient, type AgentEvent, type ModelKey, type RunOpts, type RunResult } from "agent";
import { createFixtureSource, type SleeperSource } from "sleeper";
import type { ToolContext } from "tools";
import { gradeGrounding, gradeJudge, gradeTools, JudgeSchemaError, LEAGUE_ID, SEASON, type JudgeClient, type JudgeResult } from "./graders.js";
import { renderLatest, summarize, type CaseResult, type EvalReport, type StoppedReason } from "./report.js";
import { DEFAULT_FIXTURE, loadGolden, type GoldenCase } from "./schema.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const EVALS_DIR = join(HERE, "..");
const REPO = join(EVALS_DIR, "..");
const DEFAULT_ESTIMATE_USD = 0.5;

export interface EvalOpts {
  models: ModelKey[];
  trials: number;
  /** Total USD cap across all models in this run (agent + judge). */
  budget: number;
  label: string;
  concurrency?: number;
  /** Where reports go; default evals/results. */
  resultsDir?: string;
  /** Cases to run; default evals/golden/nba.jsonl. */
  cases?: GoldenCase[];
  /** YYYY-MM-DD; default today, local. */
  date?: string;
  /** Wait before the single retry of a transient API failure; default 1000. */
  retryDelayMs?: number;
  /** Exact report path; only valid with a single model. Default: <resultsDir>/<date>-<label>-<model>.json. */
  outFile?: string;
  /** Aborting stops the run after in-flight cases settle; the partial report is still written. */
  signal?: AbortSignal;
}

export interface EvalDeps {
  runAgent: (opts: RunOpts) => Promise<RunResult>;
  agentClient: AgentClient;
  judgeClient: JudgeClient;
}

const localDate = (d = new Date()): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

type Fatal = "credit" | "auth" | "rate_limit";
const isFatal = (k: string | null | undefined): k is Fatal => k === "credit" || k === "auth" || k === "rate_limit";

/** What one case did: a recorded result, or a reason to stop the run (the case is then not recorded). */
interface Outcome {
  result?: CaseResult;
  stop?: Exclude<StoppedReason, null>;
  message?: string;
  /** Everything this case spent, retries included. */
  spend: number;
}

const blankResult = (): RunResult => ({
  answer: "",
  toolCalls: [],
  toolOutputs: [],
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  costUsd: 0,
  costApprox: false,
  latencyMs: 0,
  turns: 0,
  stopReason: "api_error",
  servedBy: "",
  fallbackRan: false,
});

export async function runEvals(opts: EvalOpts, deps: EvalDeps): Promise<EvalReport[]> {
  const { models, trials, budget, label } = opts;
  const concurrency = Math.max(1, opts.concurrency ?? 4);
  const resultsDir = opts.resultsDir ?? join(EVALS_DIR, "results");
  const date = opts.date ?? localDate();
  const retryDelayMs = opts.retryDelayMs ?? 1000;
  const cases = opts.cases ?? loadGolden(join(EVALS_DIR, "golden", "nba.jsonl"));
  mkdirSync(resultsDir, { recursive: true });

  const sources = new Map<string, SleeperSource>();
  const ctxFor = (c: GoldenCase): ToolContext => {
    const fx = c.fixture ?? DEFAULT_FIXTURE;
    let src = sources.get(fx);
    if (!src) sources.set(fx, (src = createFixtureSource(join(REPO, "fixtures", fx))));
    return { src, sport: "nba", season: SEASON, week: c.ctx.week, leagueId: LEAGUE_ID };
  };

  const jobs = models.flatMap((model) => Array.from({ length: trials }, (_, trial) => cases.map((c) => ({ model, trial, c }))).flat());
  const results = new Map<ModelKey, CaseResult[]>(models.map((m) => [m, []]));
  /** Per-model running mean of (agent + judge) cost per graded case, for the budget estimate. */
  const done = new Map<ModelKey, { n: number; cost: number }>(models.map((m) => [m, { n: 0, cost: 0 }]));
  /** Per-model spend that is not in any recorded case: failed attempts and cases cut short by a stop. */
  const extra = new Map<ModelKey, number>(models.map((m) => [m, 0]));
  let spent = 0;
  let reserved = 0;
  let inFlight = 0;
  let stopped: StoppedReason = null;
  let stopMessage: string | undefined;
  const errStreak = new Map<ModelKey, number>(models.map((m) => [m, 0]));
  let crash: { e: unknown } | undefined;
  let next = 0;
  const waiters: Array<() => void> = [];
  const wake = (): void => void waiters.splice(0).forEach((f) => f());
  opts.signal?.addEventListener("abort", wake);

  const estimate = (m: ModelKey): number => {
    const d = done.get(m)!;
    return d.n ? d.cost / d.n : DEFAULT_ESTIMATE_USD;
  };

  const writeModel = (model: ModelKey, final: boolean): EvalReport => {
    const cs = [...results.get(model)!];
    // Concurrency finishes cases out of order; report them in golden order.
    cs.sort((a, b) => a.trial - b.trial || cases.findIndex((x) => x.id === a.id) - cases.findIndex((x) => x.id === b.id));
    const incomplete = cs.length < cases.length * trials;
    const reason: StoppedReason = incomplete ? (final ? stopped : (stopped ?? "interrupted")) : null;
    const report: EvalReport = { label, date, model, trials, cases: cs, summary: summarize(cs, reason, extra.get(model)!, reason === "judge_error" ? stopMessage : undefined) };
    if (cs.length > 0) {
      const file = opts.outFile ?? join(resultsDir, `${date}-${label}-${model}.json`);
      writeFileSync(`${file}.tmp`, `${JSON.stringify(report, null, 2)}\n`);
      renameSync(`${file}.tmp`, file);
    }
    return report;
  };

  /** Runs the agent once. A thrown API error is folded into the same shape as an error event. */
  async function agentOnce(model: ModelKey, c: GoldenCase): Promise<{ r: RunResult; kind: ErrorKind | null; message: string }> {
    let errorEvent: Extract<AgentEvent, { type: "error" }> | undefined;
    try {
      const r = await deps.runAgent({
        client: deps.agentClient,
        model,
        question: c.question,
        ctx: ctxFor(c),
        rosterId: c.ctx.rosterId,
        onEvent: (e) => {
          if (e.type === "error") errorEvent = e;
        },
      });
      return { r, kind: errorEvent?.kind ?? null, message: errorEvent?.message ?? "" };
    } catch (e) {
      const kind = classifyApiError(e);
      if (!kind) throw e; // a bug
      return { r: blankResult(), kind, message: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Waits retryDelayMs, then reports whether an abort arrived meanwhile. */
  const sleepThenAborted = async (): Promise<boolean> => {
    if (retryDelayMs > 0) await new Promise((res) => setTimeout(res, retryDelayMs));
    return opts.signal?.aborted === true;
  };

  async function runCase(model: ModelKey, trial: number, c: GoldenCase, releaseOwn: () => void): Promise<Outcome> {
    const res: { held: number | null } = { held: null }; // the retry's reservation, kept until the case ends
    try {
      return await runCaseBody(model, trial, c, releaseOwn, res);
    } finally {
      if (res.held !== null) reserved -= res.held;
    }
  }

  async function runCaseBody(
    model: ModelKey,
    trial: number,
    c: GoldenCase,
    releaseOwn: () => void,
    res: { held: number | null },
  ): Promise<Outcome> {
    let spend = 0;
    /**
     * Never waits. The case's own reservation is dropped first (its first attempt is already charged), then one
     * more estimate is reserved if it fits right now. `pending` is cost not yet in `spent` (the agent run, on the judge side).
     */
    const tryReserveRetry = (pending: number): boolean => {
      releaseOwn();
      if (res.held !== null) {
        reserved -= res.held;
        res.held = null;
      }
      const est = estimate(model);
      if (spent + pending + reserved + est > budget) return false;
      reserved += est;
      res.held = est;
      return true;
    };
    const charge = (amount: number, wasted: boolean): void => {
      spent += amount;
      spend += amount;
      if (wasted) extra.set(model, extra.get(model)! + amount);
    };
    /** Stop the run without recording the case; the agent cost it incurred is real spend. */
    const stop = (reason: Exclude<StoppedReason, null>, wastedCost: number, message?: string): Outcome => {
      charge(wastedCost, true);
      return { stop: reason, message, spend };
    };
    const record = (status: CaseResult["status"], r: RunResult, judge: JudgeResult, error?: string): Outcome => {
      const tools = gradeTools(c, r);
      const grounding = gradeGrounding(c, r);
      const costUsd = r.costUsd + judge.costUsd;
      charge(costUsd, false);
      return {
        spend,
        result: {
          id: c.id,
          category: c.category,
          trial,
          status,
          ...(error ? { error } : {}),
          pass: status === "ok" && tools.pass && grounding.pass && judge.pass,
          tools,
          grounding,
          judge,
          latencyMs: r.latencyMs,
          costUsd,
          agentCostUsd: r.costUsd,
          judgeCostUsd: judge.costUsd,
          fallbackRan: r.fallbackRan,
          answer: r.answer,
          toolCalls: r.toolCalls.map((t) => ({ name: t.name, input: t.input })),
        },
      };
    };
    const failedJudge = (reason: string): JudgeResult => ({
      pass: false,
      perRubric: c.rubric.map(() => false),
      reason,
      costUsd: 0,
      judgeInputTruncated: false,
    });

    const skipped = (r: RunResult): Outcome =>
      opts.signal?.aborted
        ? stop("interrupted", r.costUsd)
        : record("error", r, failedJudge("retry skipped: budget"), "retry skipped: budget");

    // ---- agent: a transient failure is retried once; anything deterministic is graded as it stands
    let run = await agentOnce(model, c);
    if (run.kind === "transient") {
      charge(run.r.costUsd, true);
      if (!tryReserveRetry(0)) return skipped(blankResult());
      if (await sleepThenAborted()) return stop("interrupted", 0);
      run = await agentOnce(model, c);
      if (run.kind === "transient") {
        charge(run.r.costUsd, true);
        return record("error", blankResult(), failedJudge(`API error: ${run.message}`), run.message);
      }
    }
    if (isFatal(run.kind)) return stop(run.kind, run.r.costUsd);
    const r = run.r;
    if (run.kind === "api" && r.stopReason === "api_error") {
      // An HTTP error (400, 404, 413...): the agent could not answer. A normal failure, counted in the rates.
      return record("fail", r, failedJudge(`API error: ${run.message}`), run.message);
    }
    // Model-side events (max_tokens, unexpected stop_reason) fall through: grade whatever answer exists.
    if (!r.answer.trim()) {
      return record("ok", r, failedJudge(`No answer (${run.kind ? `${run.kind}: ${run.message}` : r.stopReason}).`));
    }

    // ---- judge: a transient failure retries the judge only; a deterministic one means the request is wrong
    for (let tries = 0; ; tries++) {
      try {
        return record("ok", r, await gradeJudge(deps.judgeClient, c, r));
      } catch (e) {
        if (e instanceof JudgeSchemaError) {
          // The judge's schema enforcement failed: retry once like a transient error, then end the run as judge_error.
          // The failed judge call was billed, and it is in no recorded case, so it counts as extra spend.
          charge(e.cost, true);
          if (tries === 1) return stop("judge_error", r.costUsd, `Judge failed schema enforcement twice: ${e.message}`);
          if (!tryReserveRetry(r.costUsd)) return skipped(r);
          if (await sleepThenAborted()) return stop("interrupted", r.costUsd);
          continue;
        }
        const kind = classifyApiError(e);
        const message = e instanceof Error ? e.message : String(e);
        if (isFatal(kind)) return stop(kind, r.costUsd);
        if (kind === "api") return stop("judge_error", r.costUsd, `Judge request rejected: ${message}`);
        if (kind !== "transient") throw e; // a bug
        if (tries === 1) return record("error", r, failedJudge(`Judge API error: ${message}`), message);
        if (!tryReserveRetry(r.costUsd)) return skipped(r);
        if (await sleepThenAborted()) return stop("interrupted", r.costUsd);
      }
    }
  }

  async function worker(): Promise<void> {
    try {
      for (;;) {
        if (stopped) return;
        if (opts.signal?.aborted) {
          stopped = "interrupted";
          return;
        }
        const job = jobs[next];
        if (!job) return;
        // Check and reserve with no await in between, so concurrent workers cannot overspend.
        const est = estimate(job.model);
        if (spent + reserved + est > budget) {
          // Reservations are pessimistic: wait for in-flight cases to settle and re-check before giving up.
          if (inFlight > 0) {
            await new Promise<void>((res) => waiters.push(res));
            continue;
          }
          stopped = "budget";
          return;
        }
        next++;
        reserved += est;
        inFlight++;
        let own = true;
        const releaseOwn = (): void => {
          if (own) {
            own = false;
            reserved -= est;
          }
        };
        let out: Outcome;
        try {
          out = await runCase(job.model, job.trial, job.c, releaseOwn);
        } finally {
          releaseOwn();
          inFlight--;
          wake();
        }
        if (out.stop) {
          stopped ??= out.stop;
          stopMessage ??= out.message;
          return;
        }
        const result = out.result!;
        results.get(job.model)!.push(result);
        // Every recorded case, errors included, feeds the estimate with what it actually spent.
        const d = done.get(job.model)!;
        d.n++;
        d.cost += out.spend;
        errStreak.set(job.model, result.status === "error" ? errStreak.get(job.model)! + 1 : 0);
        if (errStreak.get(job.model)! >= 3) stopped ??= "errors";
        writeModel(job.model, false);
      }
    } catch (e) {
      // Set before waking anyone, so no waiting worker can start one more case after a crash.
      crash ??= { e };
      stopped ??= "error";
    } finally {
      wake();
    }
  }

  try {
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  } finally {
    opts.signal?.removeEventListener("abort", wake);
  }
  const reports = models.map((m) => writeModel(m, true));
  writeFileSync(join(resultsDir, "latest.md"), renderLatest(resultsDir));
  if (crash) throw crash.e;
  return reports;
}

// ---------------------------------------------------------------- CLI

const USAGE =
  "Usage: pnpm eval -- --models haiku,sonnet,opus --trials 1 --budget 30 --label baseline [--subset ci] [--out file.json] [--concurrency 4] [--dry-run]";

export function parseCli(argv: string[]): { opts: Omit<EvalOpts, "cases">; subset?: string; dryRun: boolean } {
  const { values } = parseArgs({
    args: argv.filter((a) => a !== "--"),
    options: {
      models: { type: "string" },
      trials: { type: "string", default: "1" },
      budget: { type: "string" },
      label: { type: "string" },
      subset: { type: "string" },
      out: { type: "string" },
      concurrency: { type: "string", default: "4" },
      "dry-run": { type: "boolean", default: false },
    },
  });
  const need = (v: string | undefined, name: string): string => {
    if (!v) throw new Error(`Missing --${name}. ${USAGE}`);
    return v;
  };
  const models = need(values.models, "models").split(",").map((m) => m.trim());
  for (const m of models) if (!Object.hasOwn(MODELS, m)) throw new Error(`Unknown model "${m}" (use ${Object.keys(MODELS).join(", ")}).`);
  const num = (v: string, name: string, int = false): number => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0 || (int && !Number.isInteger(n))) throw new Error(`--${name} must be a positive ${int ? "integer" : "number"}, got "${v}".`);
    return n;
  };
  const label = need(values.label, "label");
  if (!/^[\w.-]+$/.test(label)) throw new Error(`--label may only contain letters, digits, ".", "_" and "-".`);
  if (values.out && models.length !== 1) throw new Error("--out needs exactly one model.");
  if (values.subset && values.subset !== "ci") throw new Error(`Unknown --subset "${values.subset}" (only "ci").`);
  return {
    opts: {
      models: models as ModelKey[],
      trials: num(values.trials!, "trials", true),
      budget: num(need(values.budget, "budget"), "budget"),
      label,
      concurrency: num(values.concurrency!, "concurrency", true),
      ...(values.out ? { outFile: values.out } : {}),
    },
    subset: values.subset,
    dryRun: values["dry-run"]!,
  };
}

function loadCases(subset: string | undefined): GoldenCase[] {
  const all = loadGolden(join(EVALS_DIR, "golden", "nba.jsonl"));
  if (!subset) return all;
  const file = join(EVALS_DIR, "golden", "ci.txt");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new Error(`--subset ci needs ${file}, which does not exist yet (it is created in Task 10).`);
  }
  const ids = text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  const byId = new Map(all.map((c) => [c.id, c]));
  return ids.map((id) => {
    const c = byId.get(id);
    if (!c) throw new Error(`${file}: unknown case id "${id}".`);
    return c;
  });
}

async function main(): Promise<void> {
  const { opts, subset, dryRun } = parseCli(process.argv.slice(2));
  const cases = loadCases(subset);
  if (dryRun) {
    console.log(`dry run: ${cases.length} cases x ${opts.trials} trial(s) x [${opts.models.join(", ")}], budget $${opts.budget}, label ${opts.label}, concurrency ${opts.concurrency}`);
    for (const c of cases) console.log(`  ${c.id} (${c.category})`);
    console.log("spent: $0.00 (no API calls made)");
    return;
  }
  const client = new Anthropic(); // picks up ANTHROPIC_API_KEY or an `ant auth login` profile
  const NO_CREDS = "No valid Anthropic credentials. Set ANTHROPIC_API_KEY or run `ant auth login`, then rerun. Nothing was run or written.";
  try {
    await client.models.list(); // free and cheap: fails fast on missing or bad credentials before any case runs
  } catch (e) {
    if (classifyApiError(e) === "auth") {
      console.error(NO_CREDS);
      process.exitCode = 1;
      return;
    }
    console.error(`Credential preflight skipped (${e instanceof Error ? e.message : String(e)}).`);
  }
  const ac = new AbortController();
  process.once("SIGINT", () => {
    console.error("\nInterrupted: finishing in-flight cases, then writing the partial report. Ctrl-C again to quit now.");
    ac.abort();
    process.once("SIGINT", () => process.exit(130));
  });
  const reports = await runEvals({ ...opts, cases, signal: ac.signal }, { runAgent: realRunAgent, agentClient: client, judgeClient: client });
  for (const r of reports) {
    const s = r.summary;
    if (r.cases.length === 0) {
      console.log(`${r.model}: no cases completed, no report written`);
      continue;
    }
    console.log(
      `${r.model}: ${(s.passRate * 100).toFixed(1)}% over ${r.cases.length - s.errorCases} graded cases (${s.errorCases} errors), p50 ${(s.latencyP50Ms / 1000).toFixed(1)}s, agent $${s.costPerTaskUsd.toFixed(3)}/task, total $${s.totalCostUsd.toFixed(2)}`,
    );
  }
  const reason = reports.map((r) => r.summary.stoppedReason).find(Boolean) ?? null;
  const MESSAGES: Record<string, string> = {
    judge_error: `Stopped: the judge request was rejected (${reports.find((r) => r.summary.stoppedMessage)?.summary.stoppedMessage ?? "see the report"}). The judge request shape needs fixing; a partial report was written.`,
    errors: "Stopped: 3 consecutive cases failed with transient API errors. A partial report was written.",
    auth: NO_CREDS.replace(" Nothing was run or written.", " A partial report was written if any case completed."),
    credit: "Stopped: the API spend limit or credit balance was reached. A partial report was written.",
    rate_limit: "Stopped: the API rate limit was hit (429). A partial report was written; wait and rerun.",
    budget: "Stopped: the --budget cap would have been exceeded. A partial report was written.",
    interrupted: "Interrupted. A partial report was written.",
  };
  if (reason) console.error(MESSAGES[reason] ?? `Stopped: ${reason}.`);
  if (reason && reason !== "budget") process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
