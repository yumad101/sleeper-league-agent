# Demo app

A small Next.js app where visitors ask the league agent about an anonymized snapshot league (bundled) or
their own public Sleeper league. `POST /api/ask` runs `runAgent` from `packages/agent`, the same loop
the evals measure, and streams scrubbed events as NDJSON.

```sh
pnpm --filter demo dev                      # http://localhost:3000, needs ANTHROPIC_API_KEY for real answers
DEMO_STUB_AGENT=1 pnpm --filter demo dev    # canned answer, no API call (refused when NODE_ENV=production)
pnpm --filter demo test                     # unit tests
pnpm --filter demo build && pnpm --filter demo e2e   # stub E2E + production-build checks
DEMO_E2E_LIVE=1 ANTHROPIC_API_KEY=... pnpm --filter demo e2e   # adds the live E2E (spends cents)
```

After re-recording `fixtures/nba-2026`, run `pnpm --filter demo gen:fixtures`; a test fails until the
generated `lib/fixture-data.generated.ts` matches the files.

## Same limits as the evals

Turns, max tokens, effort, tool fan-out per turn, tool-result size and the context budget all come from
`RUN_LIMITS` in `packages/agent/src/limits.ts`. Neither the demo nor the eval runner overrides them
(tests check both). What still differs:

| | demo | evals |
|---|---|---|
| SDK retries per request | 1 (`DEMO_SDK_MAX_RETRIES`) | SDK default (2) |
| SDK timeout per request | 50 s | SDK default |
| Whole-request deadline | 110 s from handler entry, under `maxDuration` 120 s; league checks have 20 s of it | none |
| Transient API failure | shown as "The demo is resting" | the case is retried once |
| Model | `DEMO_MODEL` in `demo.config.ts` (haiku, chosen in `evals/results/latest.md`) | every model in the run |

`test/cost.test.ts` bounds the worst-case cost of one request from `RUN_LIMITS` and `PRICES`
(`lib/cost.ts`): $0.0792 on haiku, under the $0.10 cap. Switching `DEMO_MODEL` to sonnet or opus fails
that test until the limits or the cap change on purpose.

## Abuse limits

- Per IP: 10 requests per 10 minutes (IPv6 keyed by /64), in memory, per instance.
- Per instance: 60 model runs per hour, all visitors together; over it, visitors see the resting message.
- Both are best-effort: serverless instances don't share memory and a cold start resets them.
- The platform-wide layer is a Vercel WAF rate-limit rule on `/api/ask`, configured at deploy time
  (not in this repo).
- The hard limit is the Anthropic Console workspace spend cap for the demo key.

## Deploying on Vercel

- Root directory `apps/demo`, with **Include files outside the root directory** enabled (the workspace
  packages live in `packages/`).
- Node 24 (`engines` in `package.json`). If the build can't run the pinned pnpm, set
  `ENABLE_EXPERIMENTAL_COREPACK=1`.
- Build command: the `build` script (`next build --webpack`; Turbopack can't resolve the packages'
  `./x.js` imports of `.ts` files).
- `ANTHROPIC_API_KEY` is a server-only env var. Never prefix it with `NEXT_PUBLIC_`.
- The CSP allows only same-origin resources, so the Vercel preview toolbar is blocked on previews.
