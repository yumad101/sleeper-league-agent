import { SleeperError, type SleeperSource } from "sleeper";
import type { AgentEvent, RunOpts, RunResult } from "agent";

/** A Sleeper source backed by a path → body map. A missing path is a 404; an Error value is thrown. */
export function fakeSource(routes: Record<string, unknown>): SleeperSource & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async get<T>(path: string): Promise<T> {
      calls.push(path);
      if (!(path in routes)) throw new SleeperError("not_found", `not found: ${path}`);
      const v = routes[path];
      if (v instanceof Error) throw v;
      return structuredClone(v) as T;
    },
  };
}

export const STATE = { season: "2026", week: 10 };

export const nbaLeague = (id: string, over: Record<string, unknown> = {}) => ({
  league_id: id,
  name: "Some League",
  sport: "nba",
  season: "2026",
  status: "in_season",
  total_rosters: 12,
  roster_positions: [],
  scoring_settings: {},
  settings: {},
  ...over,
});

export const blankResult = (over: Partial<RunResult> = {}): RunResult => ({
  answer: "",
  toolCalls: [],
  toolOutputs: [],
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  costUsd: 0,
  costApprox: false,
  latencyMs: 0,
  turns: 0,
  stopReason: "end_turn",
  servedBy: "",
  fallbackRan: false,
  ...over,
});

/** A runAgent stand-in that replays events. */
export function replayAgent(events: AgentEvent[], seen: RunOpts[] = []) {
  return async (opts: RunOpts): Promise<RunResult> => {
    seen.push(opts);
    for (const e of events) opts.onEvent?.(e);
    const final = events.find((e) => e.type === "final");
    return blankResult({ answer: final?.type === "final" ? final.answer : "" });
  };
}

/** A runAgent stand-in that must not be called: it counts calls (assert `.calls === 0`) and throws. */
export function neverAgent(): ((opts: RunOpts) => Promise<RunResult>) & { calls: number } {
  const f = Object.assign(
    async (_opts: RunOpts): Promise<RunResult> => {
      f.calls++;
      throw new Error("runAgent must not be called");
    },
    { calls: 0 },
  );
  return f;
}

export async function readLines(res: Response): Promise<unknown[]> {
  const text = await res.text();
  return text
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l));
}
