import { existsSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { runAgent } from "agent";
import { createFixtureSource, createHttpSource } from "sleeper";
import { DEMO_SDK_MAX_RETRIES, DEMO_SDK_TIMEOUT_MS } from "../demo.config";
import { abortableClient, createAskHandler, stubAllowed, type AskDeps } from "./ask";
import { createRateLimiter, LIMITS } from "./guard";
import { stubRunAgent } from "./stub";

/** The bundled anonymized snapshot. `next start` runs in apps/demo; the traced Vercel bundle keeps repo paths. */
function fixtureDir(): string {
  const candidates = [join(process.cwd(), "../../fixtures/nba-2026"), join(process.cwd(), "fixtures/nba-2026")];
  return candidates.find((d) => existsSync(join(d, "state__nba.json"))) ?? candidates[0]!;
}

let sdk: { key: string; client: Anthropic } | undefined;
function sdkFor(apiKey: string): Anthropic {
  if (sdk?.key !== apiKey) sdk = { key: apiKey, client: new Anthropic({ apiKey, maxRetries: DEMO_SDK_MAX_RETRIES, timeout: DEMO_SDK_TIMEOUT_MS }) };
  return sdk.client;
}

/** `process.env.NODE_ENV` is inlined by the build, so a production build can never enter stub mode. */
const stub = stubAllowed(process.env.NODE_ENV, process.env.DEMO_STUB_AGENT);

const deps: AskDeps = {
  runAgent: stub ? (opts) => stubRunAgent(opts) : runAgent,
  // Server-only: never sent to the client and never logged.
  apiKey: () => process.env.ANTHROPIC_API_KEY,
  makeClient: (apiKey, signal) => abortableClient(sdkFor(apiKey), signal),
  liveSource: createHttpSource({ timeoutMs: 8000 }),
  fixtureSource: createFixtureSource(fixtureDir()),
  limiter: createRateLimiter({ max: LIMITS.rateMax, windowMs: LIMITS.rateWindowMs }),
  stub,
};

export const handleAsk = createAskHandler(deps);
