import Anthropic from "@anthropic-ai/sdk";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { MODELS, runAgent as realRunAgent, type AgentClient, type AgentEvent, type ModelKey, type RunOpts, type RunResult } from "agent";
import { createFixtureSource, type SleeperSource } from "sleeper";
import type { ToolContext } from "tools";
import { fatalKind, gradeGrounding, gradeJudge, gradeTools, type JudgeClient, type JudgeResult } from "./graders.js";
import { renderLatest, summarize, type CaseResult, type EvalReport, type StoppedReason } from "./report.js";
import { DEFAULT_FIXTURE, loadGolden, type GoldenCase } from "./schema.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const EVALS_DIR = join(HERE, "..");
const REPO = join(EVALS_DIR, "..");
const LEAGUE_ID = "900000000000000001";
const DEFAULT_ESTIMATE_USD = 0.5;

export interface EvalOpts {
  models: ModelKey[];
  trials: number;
  /** Total USD cap across all models in this run. */
  budget: number;
  label: string;
  concurrency?: number;
  /** Where reports go; default evals/results. */
  resultsDir?: string;
  /** Cases to run; default evals/golden/nba.jsonl. */
  cases?: GoldenCase[];
  /** YYYY-MM-DD; default today, local. */
  date?: string;
}

export interface EvalDeps {
  runAgent: (opts: RunOpts) => Promise<RunResult>;
  agentClient: AgentClient;
  judgeClient: JudgeClient;
}

const localDate = (d = new Date()): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const AUTH_MESSAGE = /\b401\b|authenticat|x-api-key|api[ _-]?key|credential/i;

export async function runEvals(opts: EvalOpts, deps: EvalDeps): Promise<EvalReport[]> {
  const { models, trials, budget, label } = opts;
  const concurrency = Math.max(1, opts.concurrency ?? 4);
  const resultsDir = opts.resultsDir ?? join(EVALS_DIR, "results");
  const date = opts.date ?? localDate();
  const cases = opts.cases ?? loadGolden(join(EVALS_DIR, "golden", "nba.jsonl"));
  mkdirSync(resultsDir, { recursive: true });

  const sources = new Map<string, SleeperSource>();
  const ctxFor = (c: GoldenCase): ToolContext => {
    const fx = c.fixture ?? DEFAULT_FIXTURE;
    let src = sources.get(fx);
    if (!src) sources.set(fx, (src = createFixtureSource(join(REPO, "fixtures", fx))));
    return { src, sport: "nba", season: "2026", week: c.ctx.week, leagueId: LEAGUE_ID };
  };

  const jobs = models.flatMap((model) => Array.from({ length: trials }, (_, trial) => cases.map((c) => ({ model, trial, c }))).flat());
  const results = new Map<ModelKey, CaseResult[]>(models.map((m) => [m, []]));
  const done = new Map<ModelKey, { n: number; cost: number }>(models.map((m) => [m, { n: 0, cost: 0 }]));
  let spent = 0;
  let reserved = 0;
  let stopped: StoppedReason = null;
  let next = 0;

  const estimate = (m: ModelKey): number => {
    const d = done.get(m)!;
    return d.n ? d.cost / d.n : DEFAULT_ESTIMATE_USD;
  };

  async function worker(): Promise<void> {
    for (;;) {
      if (stopped) return;
      const job = jobs[next];
      if (!job) return;
      // Single synchronous section: check and reserve before any await, so concurrent workers cannot overspend.
      const est = estimate(job.model);
      if (spent + reserved + est > budget) {
        stopped = "budget";
        return;
      }
      next++;
      reserved += est;
      let outcome: { result: CaseResult; cost: number } | { fatal: "auth" | "credit"; cost: number };
      try {
        outcome = await runOne(job.model, job.trial, job.c);
      } catch (e) {
        const kind = fatalKind(e);
        if (!kind) throw e;
        outcome = { fatal: kind, cost: 0 };
      }
      reserved -= est;
      spent += outcome.cost;
      if ("fatal" in outcome) {
        stopped ??= outcome.fatal;
        return;
      }
      results.get(job.model)!.push(outcome.result);
      const d = done.get(job.model)!;
      d.n++;
      d.cost += outcome.cost;
    }
  }

  async function runOne(
    model: ModelKey,
    trial: number,
    c: GoldenCase,
  ): Promise<{ result: CaseResult; cost: number } | { fatal: "auth" | "credit"; cost: number }> {
    let errorEvent: Extract<AgentEvent, { type: "error" }> | undefined;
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
    if (errorEvent?.kind === "credit" || r.stopReason === "credit") return { fatal: "credit", cost: r.costUsd };
    if (errorEvent?.kind === "api" && AUTH_MESSAGE.test(errorEvent.message)) return { fatal: "auth", cost: r.costUsd };

    const tools = gradeTools(c, r);
    const grounding = gradeGrounding(c, r);
    const judge: JudgeResult = r.answer.trim()
      ? await gradeJudge(deps.judgeClient, c, r)
      : {
          pass: false,
          perRubric: c.rubric.map(() => false),
          reason: `No answer (${errorEvent ? `${errorEvent.kind}: ${errorEvent.message}` : r.stopReason}).`,
          costUsd: 0,
        };
    const cost = r.costUsd + judge.costUsd;
    return {
      cost,
      result: {
        id: c.id,
        category: c.category,
        trial,
        pass: tools.pass && grounding.pass && judge.pass,
        tools,
        grounding,
        judge,
        latencyMs: r.latencyMs,
        costUsd: cost,
        fallbackRan: r.fallbackRan,
      },
    };
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const reports: EvalReport[] = models.map((model) => {
    const cs = results.get(model)!;
    // Concurrency finishes cases out of order; report them in golden order.
    cs.sort((a, b) => a.trial - b.trial || cases.findIndex((x) => x.id === a.id) - cases.findIndex((x) => x.id === b.id));
    return { label, date, model, trials, cases: cs, summary: summarize(cs, stopped) };
  });
  for (const r of reports) writeFileSync(join(resultsDir, `${r.date}-${r.label}-${r.model}.json`), `${JSON.stringify(r, null, 2)}\n`);
  writeFileSync(join(resultsDir, "latest.md"), renderLatest(resultsDir));
  return reports;
}

// ---------------------------------------------------------------- CLI

const USAGE =
  "Usage: pnpm eval -- --models haiku,sonnet,opus --trials 1 --budget 30 --label baseline [--subset ci] [--concurrency 4] [--dry-run]";

export function parseCli(argv: string[]): { opts: Omit<EvalOpts, "cases">; subset?: string; dryRun: boolean } {
  const { values } = parseArgs({
    args: argv.filter((a) => a !== "--"),
    options: {
      models: { type: "string" },
      trials: { type: "string", default: "1" },
      budget: { type: "string" },
      label: { type: "string" },
      subset: { type: "string" },
      concurrency: { type: "string", default: "4" },
      "dry-run": { type: "boolean", default: false },
    },
  });
  const need = (v: string | undefined, name: string): string => {
    if (!v) throw new Error(`Missing --${name}. ${USAGE}`);
    return v;
  };
  const models = need(values.models, "models").split(",").map((m) => m.trim());
  for (const m of models) if (!(m in MODELS)) throw new Error(`Unknown model "${m}" (use ${Object.keys(MODELS).join(", ")}).`);
  const num = (v: string, name: string, int = false): number => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0 || (int && !Number.isInteger(n))) throw new Error(`--${name} must be a positive ${int ? "integer" : "number"}, got "${v}".`);
    return n;
  };
  const label = need(values.label, "label");
  if (!/^[\w.-]+$/.test(label)) throw new Error(`--label may only contain letters, digits, ".", "_" and "-".`);
  if (values.subset && values.subset !== "ci") throw new Error(`Unknown --subset "${values.subset}" (only "ci").`);
  return {
    opts: {
      models: models as ModelKey[],
      trials: num(values.trials!, "trials", true),
      budget: num(need(values.budget, "budget"), "budget"),
      label,
      concurrency: num(values.concurrency!, "concurrency", true),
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
    return;
  }
  const client = new Anthropic(); // picks up ANTHROPIC_API_KEY or an `ant auth login` profile
  const reports = await runEvals({ ...opts, cases }, { runAgent: realRunAgent, agentClient: client, judgeClient: client });
  for (const r of reports) {
    const s = r.summary;
    console.log(`${r.model}: ${(s.passRate * 100).toFixed(1)}% over ${r.cases.length} cases, p50 ${(s.latencyP50Ms / 1000).toFixed(1)}s, $${s.totalCostUsd.toFixed(2)}`);
  }
  const reason = reports[0]?.summary.stoppedReason;
  if (reason === "auth") {
    console.error("No valid Anthropic credentials. Set ANTHROPIC_API_KEY or run `ant auth login`, then rerun. A partial report was written.");
    process.exitCode = 1;
  } else if (reason === "credit") {
    console.error("Stopped: the API spend limit or credit balance was reached. A partial report was written.");
    process.exitCode = 1;
  } else if (reason === "budget") {
    console.error("Stopped: the --budget cap would have been exceeded. A partial report was written.");
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
}
