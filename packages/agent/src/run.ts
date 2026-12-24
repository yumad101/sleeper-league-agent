import Anthropic from "@anthropic-ai/sdk";
import { executeTool, toAnthropicTools, TOOLS, type ToolContext, type ToolOutput } from "tools";
import { costUsd, MODELS, modelKeyFor, type ModelKey, type Usage } from "./models.js";
import { SYSTEM_PROMPT } from "./prompt.js";

type BetaMessage = Anthropic.Beta.BetaMessage;
type CreateParams = Anthropic.Beta.MessageCreateParamsNonStreaming;

/** The only part of the SDK client the loop uses, so tests can pass a plain fake. */
export interface AgentClient {
  beta: { messages: { create(params: CreateParams): PromiseLike<BetaMessage> } };
}

export type ErrorKind = "refusal" | "max_turns" | "api" | "credit" | "auth" | "rate_limit" | "transient";

/**
 * Classifies an SDK error by class, never by message text. Spend-limit classes are RateLimitError
 * subclasses, so they come first. Returns null for anything that is not an API/credential error (a bug).
 */
export function classifyApiError(e: unknown): "credit" | "auth" | "rate_limit" | "transient" | "api" | null {
  if (
    e instanceof Anthropic.EnforcedSpendLimitReachedError ||
    e instanceof Anthropic.ContractSpendLimitReachedError ||
    e instanceof Anthropic.PaymentRequiredError
  )
    return "credit";
  if (e instanceof Anthropic.BadRequestError && e.message.includes("credit balance")) return "credit";
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError || e instanceof Anthropic.CredentialsError)
    return "auth";
  if (e instanceof Anthropic.RateLimitError) return "rate_limit";
  // Transient = worth one retry: connection failures (including timeouts), 5xx (529 overloaded included), 408 and 409.
  // Every other APIError (400 invalid request, 404 model not found, 413, 422...) is deterministic: "api".
  if (
    e instanceof Anthropic.APIConnectionError ||
    e instanceof Anthropic.InternalServerError ||
    e instanceof Anthropic.RequestTimeoutError ||
    e instanceof Anthropic.ConflictError
  )
    return "transient";
  if (e instanceof Anthropic.APIError) return "api";
  return null;
}

export type AgentEvent =
  | { type: "tool_call"; name: string; input: unknown }
  | { type: "tool_result"; name: string; ok: boolean; ms: number }
  | { type: "final"; answer: string }
  | { type: "error"; kind: ErrorKind; message: string };

export interface RunResult {
  answer: string;
  toolCalls: { name: string; input: unknown; ok: boolean; ms: number }[];
  toolOutputs: ToolOutput[];
  usage: Usage;
  costUsd: number;
  /** True when some usage was priced at the requested model's rates because its served model is not one of ours. */
  costApprox: boolean;
  latencyMs: number;
  turns: number;
  stopReason: string;
  servedBy: string;
  fallbackRan: boolean;
}

export interface RunOpts {
  client: AgentClient;
  model: ModelKey;
  question: string;
  ctx: ToolContext;
  /** The caller's roster; evals pass the golden case's rosterId, the demo may omit it. */
  rosterId?: number;
  maxTurns?: number;
  maxTokens?: number;
  effort?: "low" | "medium" | "high";
  onEvent?: (e: AgentEvent) => void;
}

const REFUSAL_ANSWER = "I can't help with that one.";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export function userMessage(ctx: ToolContext, question: string, rosterId?: number): string {
  const parts = [
    ...(ctx.leagueId ? [`League: ${ctx.leagueId}`] : []),
    `Sport: ${ctx.sport}`,
    `Season: ${ctx.season}`,
    `Week: ${ctx.week}`,
    ...(rosterId !== undefined ? [`Your roster_id: ${rosterId}`] : []),
  ];
  return `${parts.join(" · ")}\n\n${question}`;
}

/** Builds the request. Every field is typed by the SDK (fallbacks, cache_control and output_config included), so no casts. */
export function buildRequest(opts: RunOpts, messages: Anthropic.Beta.BetaMessageParam[]): CreateParams {
  const { model, maxTokens = 4000, effort = "medium" } = opts;
  const withFallback = model === "sonnet" || model === "opus";
  return {
    model: MODELS[model],
    max_tokens: maxTokens,
    system: SYSTEM_PROMPT,
    tools: toAnthropicTools(TOOLS),
    tool_choice: { type: "auto" }, // forced tool_choice is a 400 on these models
    output_config: { effort }, // thinking is left unset (adaptive); "disabled" is a 400
    cache_control: { type: "ephemeral" },
    messages,
    ...(withFallback ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
  };
}

function textOf(m: BetaMessage): string {
  return m.content
    .flatMap((b) => (b.type === "text" ? [b.text] : []))
    .join("\n")
    .trim();
}

export async function runAgent(opts: RunOpts): Promise<RunResult> {
  const { client, model, question, ctx, rosterId, maxTurns = 8, onEvent } = opts;
  const started = Date.now();
  const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const toolCalls: RunResult["toolCalls"] = [];
  const toolOutputs: ToolOutput[] = [];
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: userMessage(ctx, question, rosterId) }];
  let answer = "";
  let stopReason = "";
  let servedBy: string = MODELS[model];
  let fallbackRan = false;
  let costTotal = 0;
  let costApprox = false;
  let turns = 0;

  const finish = (): RunResult => ({
    answer,
    toolCalls,
    toolOutputs,
    usage,
    costUsd: costTotal,
    costApprox,
    latencyMs: Date.now() - started,
    turns,
    stopReason,
    servedBy,
    fallbackRan,
  });
  const fail = (kind: ErrorKind, message: string, reason: string): RunResult => {
    stopReason = reason;
    onEvent?.({ type: "error", kind, message });
    return finish();
  };

  while (turns < maxTurns) {
    let response: BetaMessage;
    try {
      response = await client.beta.messages.create(buildRequest(opts, messages));
    } catch (e) {
      const kind = classifyApiError(e);
      if (!kind) throw e; // a bug, not an API failure
      return fail(kind, e instanceof Error ? e.message : String(e), kind === "api" ? "api_error" : kind);
    }
    turns++;
    // Top-level usage covers only the attempt that produced the returned message. When
    // usage.iterations is present, sum the iterations, each priced at its own model.
    const iterations = response.usage.iterations;
    const parts: Array<{ model: string | null | undefined; u: Usage }> =
      iterations && iterations.length > 0
        ? iterations.map((i) => ({
            model: "model" in i ? i.model : undefined, // compaction iterations carry no model
            u: {
              input: i.input_tokens,
              output: i.output_tokens,
              cacheRead: i.cache_read_input_tokens ?? 0,
              cacheWrite: i.cache_creation_input_tokens ?? 0,
            },
          }))
        : [
            {
              model: response.model,
              u: {
                input: response.usage.input_tokens,
                output: response.usage.output_tokens,
                cacheRead: response.usage.cache_read_input_tokens ?? 0,
                cacheWrite: response.usage.cache_creation_input_tokens ?? 0,
              },
            },
          ];
    for (const { model: m, u } of parts) {
      usage.input += u.input;
      usage.output += u.output;
      usage.cacheRead += u.cacheRead;
      usage.cacheWrite += u.cacheWrite;
      const key = modelKeyFor(m);
      if (!key) costApprox = true;
      costTotal += costUsd(key ?? model, u);
    }
    servedBy = response.model;
    if ((response.usage.iterations ?? []).some((i) => i.type === "fallback_message")) fallbackRan = true;
    stopReason = response.stop_reason ?? "";

    if (response.stop_reason === "refusal") {
      answer = REFUSAL_ANSWER;
      return fail("refusal", REFUSAL_ANSWER, "refusal");
    }
    if (response.stop_reason === "end_turn" || response.stop_reason === "stop_sequence") {
      answer = textOf(response);
      onEvent?.({ type: "final", answer });
      return finish();
    }
    if (response.stop_reason === "max_tokens") {
      answer = textOf(response);
      return fail("api", "The response was cut off (max_tokens).", "max_tokens");
    }

    // Echo the assistant turn back unchanged (thinking blocks must be passed back as received).
    messages.push({ role: "assistant", content: response.content });

    if (response.stop_reason === "pause_turn") continue;

    const uses = response.content.flatMap((b) => (b.type === "tool_use" ? [b] : []));
    if (response.stop_reason !== "tool_use" || uses.length === 0) {
      answer = textOf(response);
      return fail("api", `Unexpected stop_reason: ${response.stop_reason}`, response.stop_reason ?? "unknown");
    }

    // On the last allowed turn there is no next request to use the results, so don't run the tools.
    if (turns >= maxTurns) break;

    const results = await Promise.all(
      uses.map(async (u) => {
        onEvent?.({ type: "tool_call", name: u.name, input: u.input });
        const t0 = Date.now();
        const out = await executeTool(u.name, u.input, ctx);
        const ms = Date.now() - t0;
        onEvent?.({ type: "tool_result", name: u.name, ok: out.ok, ms });
        return { u, out, ms };
      }),
    );
    const blocks: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const { u, out, ms } of results) {
      toolCalls.push({ name: u.name, input: u.input, ok: out.ok, ms });
      toolOutputs.push(out);
      blocks.push({
        type: "tool_result",
        tool_use_id: u.id,
        content: JSON.stringify(out),
        ...(out.ok ? {} : { is_error: true }),
      });
    }
    messages.push({ role: "user", content: blocks });
  }

  return fail("max_turns", `Stopped after ${maxTurns} turns without a final answer.`, "max_turns");
}
