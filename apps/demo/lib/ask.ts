import Anthropic from "@anthropic-ai/sdk";
import type { AgentClient, RunOpts, RunResult } from "agent";
import type { SleeperSource } from "sleeper";
import { DEMO_MAX_TOKENS, DEMO_MAX_TURNS, DEMO_MODEL, DEMO_RUN_DEADLINE_MS } from "../demo.config";
import { RESTING, scrubEvent, type PublicEvent } from "./events";
import { clientIp, readJsonBody, resolveLeague, validateRequest, type RateLimiter } from "./guard";

export interface AskDeps {
  runAgent: (opts: RunOpts) => Promise<RunResult>;
  /** Read per request so a missing key is a resting message, not a crash at import time. */
  apiKey: () => string | undefined;
  makeClient: (apiKey: string, signal: AbortSignal) => AgentClient;
  liveSource: SleeperSource;
  fixtureSource: SleeperSource;
  limiter: RateLimiter;
  /** Stub mode: `runAgent` is the canned replay and no key is needed. See stubAllowed. */
  stub?: boolean;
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

export function createAskHandler(deps: AskDeps): (req: Request) => Promise<Response> {
  return async function handle(req: Request): Promise<Response> {
    const ip = clientIp(req.headers);
    const read = await readJsonBody(req);
    if (!read.ok) {
      if (!deps.limiter.hit(ip)) return json(429, { error: "Too many questions from your network. Try again in a few minutes." });
      return json(read.status, { error: read.message });
    }
    const valid = validateRequest(read.body, ip, { limiter: deps.limiter });
    if (!valid.ok) return json(valid.status, { error: valid.message });

    const apiKey = deps.stub ? "" : (deps.apiKey() ?? "").trim();
    if (!deps.stub && !apiKey) return json(503, { error: RESTING });

    // Every league check happens here, before any Claude call.
    const league = await resolveLeague(deps.liveSource, valid.value.league, { fixture: deps.fixtureSource });
    if (!league.ok) return json(400, { error: league.message });

    const ctl = new AbortController();
    const abort = () => ctl.abort();
    if (req.signal.aborted) abort();
    req.signal.addEventListener("abort", abort, { once: true });
    const deadline = setTimeout(abort, DEMO_RUN_DEADLINE_MS);
    const client = deps.stub ? unusedClient : deps.makeClient(apiKey, ctl.signal);
    const enc = new TextEncoder();
    let closed = false;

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
        let ended = false;
        const run = async () => {
          try {
            await deps.runAgent({
              client,
              model: DEMO_MODEL,
              question: valid.value.question,
              ctx: league.ctx,
              ...(league.rosterId !== undefined ? { rosterId: league.rosterId } : {}),
              maxTurns: DEMO_MAX_TURNS,
              maxTokens: DEMO_MAX_TOKENS,
              onEvent: (e) => {
                if (ended) return;
                const p = scrubEvent(e);
                if (p.type === "final" || p.type === "error") ended = true;
                send(p);
              },
            });
          } catch (e) {
            // A bug, not an API failure. Log the class only: never the message (it could quote input).
            console.error(`ask: agent run failed (${e instanceof Error ? e.name : typeof e})`);
          } finally {
            if (!ended) send({ type: "error", kind: "api", message: RESTING });
            clearTimeout(deadline);
            req.signal.removeEventListener("abort", abort);
            if (!closed) {
              closed = true;
              try {
                controller.close();
              } catch {
                // already closed by a cancel
              }
            }
          }
        };
        void run();
      },
      cancel() {
        closed = true;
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
