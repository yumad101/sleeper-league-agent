import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { runAgent } from "agent";
import { createHttpSource } from "sleeper";
import { DEMO_SDK_MAX_RETRIES, DEMO_SDK_TIMEOUT_MS, GLOBAL_RUNS_PER_HOUR } from "../demo.config";
import { abortableClient, createAskHandler, stubAllowed, type AskDeps } from "./ask";
import { FIXTURE_JSON } from "./fixture-data.generated";
import { createMemorySource } from "./fixture-source";
import { createRateLimiter, LIMITS } from "./guard";
import { stubRunAgent } from "./stub";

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
  // The anonymized snapshot is bundled into the server code: no filesystem path to get wrong.
  fixtureSource: createMemorySource(FIXTURE_JSON),
  limiter: createRateLimiter({ max: LIMITS.rateMax, windowMs: LIMITS.rateWindowMs }),
  globalLimiter: createRateLimiter({ max: GLOBAL_RUNS_PER_HOUR, windowMs: 60 * 60 * 1000 }),
  stub,
};

export const handleAsk = createAskHandler(deps);
