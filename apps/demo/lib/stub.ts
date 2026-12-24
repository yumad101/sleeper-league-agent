import type { AgentEvent, RunOpts, RunResult } from "agent";
import { FIXTURE_LEAGUE_ID } from "./guard";

/**
 * Canned events for stub mode (DEMO_STUB_AGENT=1, never in production): 2 tool calls, then an
 * answer. No API call. The numbers are the snapshot league's week-10 projections from the golden set.
 */
export const STUB_EVENTS: AgentEvent[] = [
  { type: "tool_call", name: "get_rosters", input: { league_id: FIXTURE_LEAGUE_ID } },
  { type: "tool_result", name: "get_rosters", ok: true, ms: 42 },
  { type: "tool_call", name: "get_week_projections", input: { league_id: FIXTURE_LEAGUE_ID, player_ids: ["1111", "2222"], week: 10 } },
  { type: "tool_result", name: "get_week_projections", ok: true, ms: 57 },
  {
    type: "final",
    answer:
      "**Start Ausar Thompson.** (Stub answer: no model was called.)\n\n" +
      "- Ausar Thompson: 150.28 projected points in week 10\n" +
      "- Peyton Watson: 48.57 projected points in week 10",
  },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A runAgent stand-in that replays STUB_EVENTS with short pauses, so the UI shows live progress. */
export async function stubRunAgent(opts: RunOpts, delayMs = 150): Promise<RunResult> {
  const started = Date.now();
  for (const e of STUB_EVENTS) {
    if (delayMs) await sleep(delayMs);
    opts.onEvent?.(e);
  }
  const final = STUB_EVENTS.find((e) => e.type === "final");
  return {
    answer: final?.type === "final" ? final.answer : "",
    toolCalls: [],
    toolOutputs: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    costUsd: 0,
    costApprox: false,
    latencyMs: Date.now() - started,
    turns: 0,
    stopReason: "end_turn",
    servedBy: "stub",
    fallbackRan: false,
  };
}
