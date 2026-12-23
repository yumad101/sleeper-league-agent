import type { RunResult } from "agent";
import type { GoldenCase } from "../src/schema.js";

export function caseOf(over: Partial<GoldenCase> = {}): GoldenCase {
  return {
    id: "c1",
    category: "lookup",
    question: "What is Ausar Thompson projected for?",
    ctx: { week: 10, rosterId: 1 },
    expect: { tools: ["get_week_projections"] },
    rubric: ["States the projection.", "Names the player."],
    ...over,
  };
}

export function resultOf(over: Partial<RunResult> = {}): RunResult {
  return {
    answer: "",
    toolCalls: [],
    toolOutputs: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    costUsd: 0,
    costApprox: false,
    latencyMs: 1000,
    turns: 1,
    stopReason: "end_turn",
    servedBy: "claude-haiku-5-5",
    fallbackRan: false,
    ...over,
  };
}
