# Error analysis (2026-12-24)

Models: haiku = `claude-haiku-5-5`, sonnet = `claude-sonnet-5-6`, opus = `claude-opus-5-6`. The judge is `claude-sonnet-5-6`. All runs use `--concurrency 2` and the bundled anonymized fixtures.

## Runs

| Run | Command flags | Pass rate | Spend | Wall time |
| --- | --- | --- | --- | --- |
| haiku baseline | `--models haiku --trials 3 --budget 2.5 --label baseline` | 61.1% (91/149), stopped at budget, 1 case not run | $2.50 | 8m49s |
| sonnet baseline | `--models sonnet --trials 1 --budget 8 --label baseline` | 36.0% (18/50) | $2.95 | 3m38s |
| opus baseline | `--models opus --trials 1 --budget 10 --label baseline` | 38.0% (19/50) | $5.72 | 4m22s |
| haiku after the change | `--models haiku --trials 3 --budget 2.5 --label after-no-derived-numbers` | 95.3% (143/150) | $2.36 | 8m06s |
| CI baseline (haiku, `ci` subset) | `--models haiku --subset ci --trials 3 --budget 1.5 --label baseline-ci --out evals/results/baseline-run.json` | 100.0% (30/30) | $0.34 | 1m28s |

Total spend: $13.88. The judge costs more than the haiku agent: about $0.015 per case on the haiku runs, against about $0.0014 for the agent. That is why the haiku baseline ran into its $2.50 budget one case short.

## Per-grader results on the baselines

A case passes only if all three graders pass.

| Run | Tools | Grounding | Judge | Tools and judge (grounding ignored) |
| --- | --- | --- | --- | --- |
| haiku baseline | 148/149 | 92/149 | 144/149 | 144/149 |
| sonnet baseline | 48/50 | 18/50 | 48/50 | 46/50 |
| opus baseline | 50/50 | 19/50 | 49/50 | 49/50 |

The grounding grader decides almost every failure, and it decides the order of the models: with grounding ignored, opus (49/50) and haiku (144/149) are close and sonnet is a little lower. Grounding is a deliberate, strict rule ("every number in the answer must appear in the tool outputs", README "How the evals work"), so these are real failures by the suite's own definition. They are not a harness bug. The causes below show that the flagged numbers are almost always arithmetic the model did on correct tool values, not invented data. The last column is a diagnostic only; it is not a headline number.

## Causes of failure (baselines, all three models)

There were 121 failing case-trials: haiku 58, sonnet 32, opus 31. Each one is counted once, under the first cause in this list that applies to it.

Method: the baseline reports did not store answer text (this task adds `answer` and `toolCalls` to each case record, so the after-change run has them). For the baselines, each ungrounded number the grounding grader reported was checked against the fixture tool outputs. A number counts as computed if it equals a sum, difference, ratio or per-game division of the case's tool values (searched automatically). It also counts as computed if it was checked by hand, for example a recent-points average recomputed without week 10. The after-change answers confirm the patterns: they contain "in the last 24 hours" and "2.5 times a rebound".

| # | Cause | Haiku | Sonnet | Opus | Total | Example |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | **Computed numbers**: per-game rates, gaps and margins, ratios, and averages recomputed by the model | 49 | 30 | 23 | **102** | `start-sit-02` (haiku, all 3 trials): flagged 33.5 and 29.6, which are Dosunmu 134.09 / 4 games and Powell 88.91 / 3 games. The judge passed the answer. |
| 2 | **"24 hours" from the `get_trending` description**: the model repeats the tool's time window, and that number is in no tool output | 4 | 2 | 3 | 9 | `waiver-04` (haiku, 3 trials): flagged "24" (and once "17,150", cause 4). The after-change answers to the same case read "17,154 adds in the last 24 hours". |
| 3 | **Unverified**: ungrounded numbers that could not be matched to a derivation without the answer text | 2 | 0 | 4 | 6 | `start-sit-11` (haiku, trial 0): flagged "42"; the judge passed the answer. |
| 4 | **Tool values rounded to whole numbers**: the grader matches after rounding to one decimal, so "214" for 214.07 fails | 2 | 0 | 1 | 3 | `waiver-04` (haiku): "about 17,150 adds" for the tool's 17154. |
| 5 | **Judge-only failure** | 1 | 0 | 0 | 1 | `summary-03` (haiku, trial 2): the record and points are right, but the answer does not say it is the league's worst record. |

Cause 1 broken down, from the flagged numbers:

- **Per-game rates.** The most common kind (start/sit, trade, waiver). Example: `trade-01`, 25.2 = 75.46 / 3 games.
- **Gaps and margins.** Example: `summary-01`, 62.5 = 359.6 - 297.1; `trade-05`, 0.74 = 102.97 - 102.23.
- **Averages recomputed without the in-progress week 10.** Week 10 shows 0 for players whose games are not scored yet, and `player_recent_points` averages that 0 in. The models notice and recompute. Example: `trade-02`, Wembanyama 71.9 = mean of weeks 6–9, where the tool's average is 57.52 (`start-sit-01`, `start-sit-09` and `trade-05` show the same pattern on sonnet). Sonnet and opus stated more computed numbers per failing answer than haiku: about 2.3 and 2.2 flagged numbers, against 1.8 for haiku. They also failed grounding on more cases (32 and 31 of 50, against haiku's 57 of 149).
- **Ratios.** Example: `lookup-02`, "a steal is worth 2.5 times a rebound" = 3 / 1.2.

Other failures that come after a grounding failure (their own counts, not added to the 121):

- The judge failed 7 case-trials that also failed grounding:
  - `trade-02` haiku: reported the recomputed averages instead of the tool's
  - `summary-03` haiku and sonnet: did not say it is the worst record
  - `waiver-07` haiku: did not establish that the player is a free agent
  - `start-sit-02` sonnet and opus: recommended Powell over Dosunmu against a 134.09 vs 88.91 projection
- The tools grader failed 3:
  - `waiver-07` haiku: never called `list_free_agents`
  - `trade-07` and `trade-08` sonnet: called `player_recent_points` with a different `last_n_weeks` than the question asked, then computed the requested averages itself

No golden case was found to contradict the fixtures. The ones checked:

- `summary-03` (roster 9 is 0-9; every other roster has a win)
- `start-sit-02` (projections 134.09 vs 88.91)
- `trade-02` (the tool's 5-week averages are 57.52 and 35.86, which include the week-10 zero)

No case or rubric was changed.

## The change

- **Target:** cause 1, computed numbers (102 of 121 failing case-trials).
- **Kind:** one system-prompt rule, added to `packages/agent/src/prompt.ts` after the existing "every number must come from a tool result" rule:

  > Quote tool numbers as they appear (rounding to one decimal is fine). Do not work out new numbers such as per-game rates, differences, margins, totals, ratios or your own averages; compare values in words instead.

  It also covers cause 4 ("rounding to one decimal is fine"). It does not touch `RUN_LIMITS`, the graders, the tools or the golden set.

- **Result (haiku, 3 trials each):**

| Run | Pass rate | Tools | Grounding | Judge |
| --- | --- | --- | --- | --- |
| baseline | 61.1% (91/149) | 148/149 | 92/149 | 144/149 |
| after-no-derived-numbers | 95.3% (143/150) | 147/150 | 143/150 | 147/150 |

Per trial: baseline 33/50, 31/50, 27/49; after 47/50, 48/50, 48/50.

What this does and does not show: the gain is almost all in grounding compliance. Judge passes went from 144/149 to 147/150, so the recommendations were already mostly right. The answers now quote the tools' numbers and compare them in words. That is what the agent's contract asks for, but it also drops some useful context, such as per-game rates. Sonnet and opus were not rerun with the change.

## Remaining failures after the change (haiku, 7 of 150)

| Cause | Count | Example |
| --- | --- | --- |
| "24 hours" from the `get_trending` description (cause 2) | 2 | `waiver-04`, trials 0 and 2: "17,154 adds in the last 24 hours"; otherwise correct. |
| `list_free_agents` not called, so availability is never checked | 3 | `waiver-07`, all trials: the answer tells the user to check whether Kevin Porter Jr. is a free agent instead of calling the tool. The 3 "24" flags in these answers are cause 2. |
| Ratio still computed | 2 | `lookup-02`, trials 0 and 1: "a steal is worth about 2.5 times a rebound". |

## What the next change would be

- Cause 2 is the largest remaining one. A plain grader fix would be to treat numbers in tool descriptions as known. An output-field fix would be for `get_trending` to return its window, for example `window_hours: 24`. Neither was done here, because this task allowed one change and no grader edits.
- `player_recent_points` averages in the current, partly played week, which is what pushed sonnet and opus to recompute averages. Leaving the in-progress week out would change the expected values in several golden cases, so it needs a deliberate golden-set update.
- The `ci` subset scored 100% on all three trials. It is cheap and stable, but it is easy, so the gate catches a drop of two or more cases out of 10 rather than small regressions.
