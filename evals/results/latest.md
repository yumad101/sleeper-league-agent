# Eval results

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
