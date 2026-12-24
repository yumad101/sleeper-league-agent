import Anthropic from "@anthropic-ai/sdk";
import type { AgentClient, RunOpts, RunResult } from "agent";
import type { SleeperSource } from "sleeper";
import { DEMO_MODEL, DEMO_REQUEST_DEADLINE_MS, LEAGUE_RESOLVE_BUDGET_MS } from "../demo.config";
import { MAX_TURNS_TEXT, PUBLIC_ERROR_KIND, RESTING, scrubEvent, type PublicEvent } from "./events";
import { clientIp, readJsonBody, resolveLeague, validateRequest, type RateLimiter } from "./guard";

export interface AskDeps {
  runAgent: (opts: RunOpts) => Promise<RunResult>;
  /** Read per request so a missing key is a resting message, not a crash at import time. */
  apiKey: () => string | undefined;
  makeClient: (apiKey: string, signal: AbortSignal) => AgentClient;
  liveSource: SleeperSource;
  fixtureSource: SleeperSource;
  /** Per IP: 10 requests / 10 min. */
  limiter: RateLimiter;
  /** Per instance, all visitors: model runs per hour. Only requests that reach the model count. */
  globalLimiter: RateLimiter;
  /** Stub mode: `runAgent` is the canned replay and no key is needed. See stubAllowed. */
  stub?: boolean;
  /** Overridable for tests. */
  deadlineMs?: number;
  leagueBudgetMs?: number;
  now?: () => number;
}

/** Stub mode only with DEMO_STUB_AGENT=1 and NODE_ENV other than production. */
export function stubAllowed(nodeEnv: string | undefined, flag: string | undefined): boolean {
  return flag === "1" && nodeEnv !== "production";
}

/**
 * Wraps the SDK client so every request carries the run's AbortSignal, and no new request starts
 * once it has fired. runAgent has no signal option; an aborted request rejects with
 * APIUserAbortError, which classifyApiError maps to "api", so the loop ends cleanly.
 */
export function abortableClient(sdk: Anthropic, signal: AbortSignal): AgentClient {
  return {
    beta: {
      messages: {
        create(params) {
          if (signal.aborted) return Promise.reject(new Anthropic.APIUserAbortError());
          return sdk.beta.messages.create(params, { signal });
        },
      },
    },
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const unusedClient: AgentClient = {
  beta: { messages: { create: () => Promise.reject(new Anthropic.APIUserAbortError({ message: "stub mode makes no API calls" })) } },
};

const TOO_MANY = "Too many questions from your network. Try again in a few minutes.";

export function createAskHandler(deps: AskDeps): (req: Request) => Promise<Response> {
  const now = deps.now ?? Date.now;
  const deadlineMs = deps.deadlineMs ?? DEMO_REQUEST_DEADLINE_MS;
  return async function handle(req: Request): Promise<Response> {
    const startedAt = now();
    const ip = clientIp(req.headers);
    const read = await readJsonBody(req);
    if (!read.ok) {
      if (!deps.limiter.hit(ip)) return json(429, { error: TOO_MANY });
      return json(read.status, { error: read.message });
    }
    const valid = validateRequest(read.body, ip, { limiter: deps.limiter });
    if (!valid.ok) return json(valid.status, { error: valid.message });

    const apiKey = deps.stub ? "" : (deps.apiKey() ?? "").trim();
    if (!deps.stub && !apiKey) return json(503, { error: RESTING });

    // Every league check happens here, before any Claude call, within its own budget.
    const league = await resolveLeague(deps.liveSource, valid.value.league, {
      fixture: deps.fixtureSource,
      budgetMs: deps.leagueBudgetMs ?? LEAGUE_RESOLVE_BUDGET_MS,
    });
    if (!league.ok) return json(400, { error: league.message });

    // The instance-wide cap counts only requests that are about to reach the model.
    if (!deps.stub && !deps.globalLimiter.hit("model-runs")) return json(503, { error: RESTING });

    const ctl = new AbortController();
    const abort = () => ctl.abort();
    if (req.signal.aborted) abort();
    req.signal.addEventListener("abort", abort, { once: true });
    const client = deps.stub ? unusedClient : deps.makeClient(apiKey, ctl.signal);
    const enc = new TextEncoder();
    let closed = false;
    let ended = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (e: PublicEvent) => {
          if (closed) return;
          try {
            controller.enqueue(enc.encode(`${JSON.stringify(e)}\n`));
          } catch {
            closed = true;
          }
        };
        /** Sends the terminal event (once) and closes the stream; a run still in flight is aborted and ignored. */
        const finish = (last?: PublicEvent) => {
          if (!ended) {
            ended = true;
            send(last ?? { type: "error", kind: PUBLIC_ERROR_KIND, message: RESTING });
          }
          clearTimeout(deadline);
          req.signal.removeEventListener("abort", abort);
          abort();
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // already closed by a cancel
            }
          }
        };
        // The deadline counts from handler entry, so league checks plus the run fit in maxDuration.
        const left = startedAt + deadlineMs - now();
        const late: PublicEvent = { type: "error", kind: PUBLIC_ERROR_KIND, message: MAX_TURNS_TEXT };
        if (left <= 0) return finish(late);
        deadline = setTimeout(() => finish(late), left);
        const run = async () => {
          try {
            await deps.runAgent({
              client,
              model: DEMO_MODEL,
              question: valid.value.question,
              ctx: league.ctx,
              ...(league.rosterId !== undefined ? { rosterId: league.rosterId } : {}),
              // No limit overrides: runAgent uses RUN_LIMITS, the same limits the evals measure.
              onEvent: (e) => {
                if (ended) return;
                const p = scrubEvent(e);
                if (p.type === "final" || p.type === "error") finish(p);
                else send(p);
              },
            });
          } catch (e) {
            // A bug, not an API failure. Log the class only: never the message (it could quote input).
            console.error(`ask: agent run failed (${e instanceof Error ? e.name : typeof e})`);
          } finally {
            finish();
          }
        };
        void run();
      },
      cancel() {
        closed = true;
        ended = true;
        clearTimeout(deadline);
        abort();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "application/x-ndjson; charset=utf-8",
        "cache-control": "no-store",
        "x-accel-buffering": "no",
      },
    });
  };
}
