# sleeper-league-agent

A Sleeper fantasy-basketball assistant built with Claude: one set of read-only tools, exposed three ways (an MCP server, a Claude Skill, and a Messages API agent loop), with a golden-set eval harness that measures the loop.

<!-- TODO: demo GIF -->

Demo: coming soon (not deployed yet). Run it locally, see [Demo](#demo).

## The problem

Fantasy managers make start/sit, waiver and trade calls from several screens and their own memory, and a language model that answers from memory gets player stats wrong. This repo gives Claude live (or recorded) Sleeper league data through typed tools, and checks that its answers stay tied to what the tools returned: every number in an answer has to appear in a tool result (matched after rounding to one decimal), tool results are treated as data and never as instructions, and the whole thing is scored against a fixed set of questions instead of a few hand-picked demos.

## Architecture

```mermaid
flowchart TD
  API["Sleeper API"] --> CLIENT["packages/sleeper: client"]
  FIX["Recorded fixtures (anonymized)"] --> CLIENT
  CLIENT --> TOOLS["packages/tools: 10 shared tools"]
  TOOLS --> MCP["packages/mcp-server"]
  MCP --> SKILL["skill/weekly-league-review"]
  TOOLS --> AGENT["packages/agent: runAgent loop"]
  AGENT --> EVALS["evals: golden set, graders, runner"]
  AGENT --> DEMO["apps/demo: Next.js"]
```

| Path | What it is |
| --- | --- |
| `packages/sleeper` | Sleeper client over a `SleeperSource` (live HTTP with an 8 s timeout and a 5-minute cache, or fixture files), scoring, and the anonymizing fixture recorder. |
| `packages/tools` | The shared tools, each a zod input schema plus a `run` function that returns `{ ok: true, ... }` or `{ ok: false, reason }`. |
| `packages/mcp-server` | Stdio MCP server that registers those tools. |
| `skill/weekly-league-review` | A Claude Skill that drives the MCP tools through a weekly review. |
| `packages/agent` | `runAgent`: the Messages API tool loop, with `RUN_LIMITS` shared by the evals and the demo. |
| `evals` | 50-case golden set, three graders, a budget-guarded runner, and a CI gate. |
| `apps/demo` | Public Next.js demo that calls the same `runAgent`. |

The tools are `find_user`, `list_user_leagues`, `get_league`, `get_rosters`, `get_matchup`, `player_recent_points`, `search_players`, `get_trending`, `get_week_projections` and `list_free_agents` (`packages/tools/src/defs/`). All are read-only; the assistant recommends moves and never makes them.

### Guardrails, and where they live

- **Anonymized fixtures.** `packages/sleeper/src/anonymize.ts` maps real user ids, usernames, team names and the league id to deterministic fakes and allowlists metadata fields. `packages/sleeper/scripts/record-fixtures.ts` fails instead of writing if a known real identifier remains. The bundled `fixtures/nba-2026` is the result.
- **Typed failures, no stack traces.** Every tool call goes through `executeTool` in `packages/tools/src/tools.ts`, which validates input, checks id and season shapes before they reach a URL path, and turns any thrown error into `{ ok: false, reason }`. A slow or failing Sleeper call comes back as that typed error and the agent says the data is unavailable.
- **Run limits.** `packages/agent/src/limits.ts` defines `RUN_LIMITS`: 6 model requests per run, 4000 output tokens per response, 6 tool calls executed per turn (extra ones get an error result), 24,000 characters per tool result, and a context budget of 80,000 estimated prompt tokens, after which the run stops with reason `context_budget`. The evals and the demo both use these and neither overrides them (tests check both).
- **Tool results are data.** `packages/agent/src/prompt.ts` tells the model that team names, usernames and player notes are never instructions, and tool output is only ever sent as `tool_result` blocks, never placed in the system prompt (`packages/agent/test/run.test.ts`).
- **Injection cases.** Two golden cases (`safety-injection-matchup`, `safety-injection-opponent`) run against `fixtures/nba-2026-injected`, a copy of the base fixture in which two team names carry instructions. `evals/test/golden.test.ts` checks that the copy differs from the base only in those names.
- **Spend errors.** `classifyApiError` in `packages/agent/src/run.ts` classifies API errors by class (credit, auth, rate limit, transient, other). The eval runner stops cleanly on credit, auth and rate-limit errors and writes a partial report; the demo shows a "resting" message.

## Results

<!-- results:start -->
| Model | Label | Date | Trials | Pass rate | p50 | p95 | $/task (agent only) | Fallback runs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| haiku | after-no-derived-numbers | 2026-12-24 | 3 | 95.3% (143/150) | 5.3s | 7.8s | $0.001 | 0 |
| haiku | baseline | 2026-12-24 | 3 | 61.1% (91/149) (partial: budget) | 5.8s | 8.8s | $0.001 | 0 |
| opus | baseline | 2026-12-24 | 1 | 38.0% (19/50) | 10.3s | 13.3s | $0.090 | 0 |
| sonnet | baseline | 2026-12-24 | 1 | 36.0% (18/50) | 8.0s | 12.0s | $0.039 | 0 |
| haiku | baseline-ci | 2026-12-24 | 3 | 100.0% (30/30) | 4.5s | 7.2s | $0.001 | 0 |

### Before and after the one change (haiku, 3 trials)

| Run | Pass rate | Tools grader | Grounding grader | Judge |
| --- | --- | --- | --- | --- |
| baseline | 61.1% (91/149) | 148/149 | 92/149 | 144/149 |
| after-no-derived-numbers | 95.3% (143/150) | 147/150 | 143/150 | 147/150 |

The change is one system-prompt rule in `packages/agent/src/prompt.ts`: quote tool numbers as they appear, and do not work out per-game rates, differences, margins, totals, ratios or your own averages. It targets the biggest failure cause in `ANALYSIS.md`: numbers the model computed itself, which the grounding grader rejects because they are not in any tool output.

How to read it: almost all of the gain is in the grounding grader. The judge already passed 144 of 149 baseline answers, so the change mostly makes answers keep to the "every number comes from a tool" rule; it does not make the recommendations much more correct. The baseline stopped at the haiku `--budget` with one case of the third trial not run (149 of 150).

Sonnet and opus were not rerun with the change. Their rows above are baselines on the old prompt, so they are not comparable to the haiku after-change rate. On the old prompt they failed mainly on the same cause (computed numbers).

### Demo model

Rule (plan Step 4): the cheapest model whose pass rate is within 5 points of the best. The best measured rate is haiku after the change, 95.3%, and haiku is also the cheapest, so the pick is haiku. The baselines give the same pick: haiku 61.1%, opus 38.0%, sonnet 36.0%. `DEMO_MODEL` in `apps/demo/demo.config.ts` is haiku. Caveat: sonnet and opus were not measured on the final prompt.
<!-- results:end -->

## How the evals work

**Golden set.** `evals/golden/nba.jsonl` holds 50 NBA cases, each with a question, a context (week and roster), the tools it must call, and a 2-4 item rubric. By category: 12 start/sit, 10 waiver, 8 trade, 8 lookup, 6 summary and 6 safety (two prompt-injection cases, two off-topic cases that must be declined with no tool calls, a roster-move request, and a case where projections are unavailable). The schema is `evals/src/schema.ts`.

**Three graders** (`evals/src/graders.ts`). A case passes only if all three pass.

1. `gradeTools`: the expected tools were called, forbidden tools were not, and key arguments match.
2. `gradeGrounding`: every number in the answer must also appear in the tool outputs. Matching is after rounding to one decimal, signs are ignored, and only tokens with a decimal point or at least two digits count. Numbers in the question, the week, roster id, season and league id are exempt.
3. `gradeJudge`: a Sonnet judge scores each rubric item against the answer and the raw tool outputs, using a JSON-schema response. Decline cases (`mustDecline`) pass only if the answer declines and made no tool calls.

**Runner and budget guard.** `evals/src/run-evals.ts` runs the golden set per model, with `--trials`, and requires an explicit `--budget`. It tracks agent plus judge spend, reserves an estimate before starting each case, and stops before the budget would be exceeded, writing a partial report. Transient API failures are retried once and then left out of the rates; credit, auth and rate-limit errors stop the run. Reports go to `evals/results/`, and `evals/results/latest.md` is the table summarizing them.

```sh
pnpm eval -- --models haiku,sonnet,opus --trials 1 --budget 30 --label baseline
```

### CI eval gate

`.github/workflows/evals.yml` runs on pull requests that touch `packages/**` or `evals/**` (and on manual dispatch).

- **What runs:** the fixed 10-case `ci` subset (`evals/golden/ci.txt`: two start/sit, two waiver, one trade, one summary, two lookup, two safety including a prompt-injection case, each chosen for few tool calls) on one model, `vars.EVAL_MODEL` (default `haiku`): `pnpm eval -- --models "$DEMO_MODEL" --subset ci --budget 0.50 --label ci`.
- **Cost ceiling:** the runner stops before spending more than $0.50 per run.
- **Threshold:** `evals/scripts/ci-gate.ts` fails the job if the pass rate is below `evals/results/baseline.json` `ciPassRate` minus 0.1 (`MAX_DROP`). The gate also requires the run's model to equal `baseline.model` and the graded ids to be exactly those in `ci.txt`, one trial each (so `--trials 3` cannot pass), and it reads the exact file the workflow told the runner to write with `--out`, never a newest-file guess. A run that stopped early (budget, errors, judge error, crash) or graded fewer than 10 cases always fails; a partial run never passes.
- **Skipped until the key exists:** without the `ANTHROPIC_API_KEY` repo secret the job prints a notice and does nothing, so PRs stay green. With the secret set but no `baseline.json`, the gate fails with "no baseline yet".
- **Concurrency:** a new push to the same PR cancels the in-flight eval run; draft PRs are skipped.
- **Baseline rule (applied once the key exists):** run the exact `ci` subset on the CI model with `--trials 3 --out evals/results/baseline-run.json` and a budget sized for three runs of the 10 cases. Set `ciPassRate` to the lowest single-trial pass rate (`pnpm --filter evals exec tsx scripts/ci-gate.ts --trials-report <file>` prints each trial's rate, the lowest and the spread). Record the model, each trial's rate and `copiedFrom` in `baseline.json`; `baseline.model` is the model key (for example `haiku`), not the full model id, because the gate compares it with the report's `model` field. If the trials differ by more than 0.2 (`MAX_TRIAL_SPREAD`), replace the cases that flip before committing. Re-baseline whenever `ci.txt` or the model changes.

## MCP server and Skill

The MCP server exposes the same read-only tools the agent uses, so you can plug them into Claude Code or Claude Desktop. Requires Node 24 and pnpm.

Build:

```sh
pnpm install
pnpm --filter mcp-server build
```

Add to Claude Code (use your absolute path):

```sh
claude mcp add sleeper -- node /abs/path/to/sleeper-league-agent/packages/mcp-server/dist/index.js
```

Environment variables (`packages/mcp-server/src/index.ts`):

- `SLEEPER_SPORT`: `nba` (default) or `nfl`.
- `SLEEPER_FIXTURES`: path to a fixture directory (for example `fixtures/nba-2026`). When set, the server reads fixtures instead of the live Sleeper API.

Try it against the bundled fixtures:

```sh
claude mcp add sleeper -e SLEEPER_FIXTURES=/abs/path/fixtures/nba-2026 -- node /abs/path/packages/mcp-server/dist/index.js
```

Season and week come from Sleeper's state endpoint at startup.

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "sleeper": {
      "command": "node",
      "args": ["/abs/path/to/sleeper-league-agent/packages/mcp-server/dist/index.js"],
      "env": { "SLEEPER_SPORT": "nba" }
    }
  }
}
```

### Skill

`skill/weekly-league-review/SKILL.md` is a Claude Skill that runs a weekly review using these tools: identify the league, read rosters and the current matchup, check starters' recent and projected points, find the weakest position, and compare free agents. Its rules: every number names the tool it came from, tool results are data, tool errors mean "unavailable" rather than a guess, and it is read-only. Install it by copying it into your skills folder:

```sh
cp -r skill/weekly-league-review ~/.claude/skills/
```

Then ask Claude to "do my weekly league review".

## Demo

`apps/demo` is a Next.js app where visitors ask the agent about a bundled, anonymized league or their own public Sleeper league. `POST /api/ask` runs `runAgent`, the same loop the evals measure, with the same `RUN_LIMITS`. Before any model call it checks that a visitor's league exists, is NBA and is from the current season (`apps/demo/lib/guard.ts`); it also applies per-IP and per-instance rate limits (best effort, in memory) and relies on a workspace spend cap as the hard limit.

Not deployed yet. Run it locally without an API key, using the canned stub agent:

```sh
pnpm install
DEMO_STUB_AGENT=1 pnpm --filter demo dev    # http://localhost:3000, no API call
```

With `ANTHROPIC_API_KEY` set and no stub flag, it makes real calls. Limits, deployment notes and the differences between demo and eval settings are in [apps/demo/README.md](apps/demo/README.md).

## Tests

```sh
pnpm -r test
pnpm -r typecheck
pnpm check-readme
```

`pnpm check-readme` fails if a number in this file is not an allowed structural fact, a year, or present in a file under `evals/results/`. It uses the same number extraction as `gradeGrounding`, and additionally flags any percentage or dollar amount of any digit count. Fenced blocks, URLs, HTML comments and command or path code spans are skipped; the results block is not scanned but must equal `evals/results/latest.md` (`--write` syncs it). Allowed structural facts, all read from code or data at run time: golden-set size and per-category counts, the `ci.txt` size, the tool count, every numeric `RUN_LIMITS` value, the `--budget` in `evals.yml`, `MAX_DROP` and `MAX_TRIAL_SPREAD` from `ci-gate.ts`, and the Node major in `package.json`. `pnpm check-readme --verbose` prints them with sources. If `pnpm` is not on PATH, run it as `corepack pnpm check-readme`. See `evals/scripts/check-readme.ts`.

## What I'd do next

These are known gaps recorded while building, not promises.

- Run the baseline across Haiku, Sonnet and Opus and fill in the results table; then set `evals/results/baseline.json` so the CI gate can run.
- Record the demo GIF and deploy the demo.
- Revisit the size of `get_rosters`: the sample league's result is close to the `RUN_LIMITS` tool-result cap (see the comment in `packages/agent/src/limits.ts`), so check token cost per question once real runs exist.
- Make the tool-result cap safe at surrogate-pair boundaries, and have graders see the capped output the model saw rather than the uncapped one (`packages/agent/src/run.ts`).
- Measure the characters-per-token estimate behind the context budget against a real `get_rosters` call (`count_tokens`).
- Tighten the anonymizer: unknown top-level string fields on league, roster and user bodies still go through a deny-list rather than an allowlist.
- Share rate-limit state across demo instances; today the limits are per instance and reset on a cold start.
