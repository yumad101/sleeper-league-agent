import type { SleeperSource, Sport } from "sleeper";
import { SleeperError } from "sleeper";
import type { z } from "zod";

export interface ToolContext {
  src: SleeperSource;
  sport: Sport;
  season: string;
  week: number;
  leagueId?: string;
}

export type ToolOutput = { ok: true; data: unknown } | { ok: false; reason: string };

export interface ToolDef<I> {
  name: string;
  description: string;
  input: z.ZodType<I>;
  run(input: I, ctx: ToolContext): Promise<ToolOutput>;
}

export const ok = (data: unknown): ToolOutput => ({ ok: true, data });
export const fail = (reason: string): ToolOutput => ({ ok: false, reason });

/** Short, human-readable reason for any thrown value. Never includes a stack trace. */
export function reasonFor(e: unknown): string {
  if (e instanceof SleeperError) {
    switch (e.kind) {
      case "not_found":
        return "not found";
      case "timeout":
        return "sleeper timed out";
      case "network":
        return "sleeper unreachable";
      case "http":
        return e.status ? `sleeper returned HTTP ${e.status}` : "sleeper returned an error";
    }
  }
  const msg = e instanceof Error ? e.message : String(e);
  const first = msg.split("\n")[0] ?? "";
  return `unexpected error: ${first.slice(0, 120)}`;
}

/** Builds a ToolDef whose run() never throws: any error becomes { ok: false, reason }. */
export function defineTool<I>(def: {
  name: string;
  description: string;
  input: z.ZodType<I>;
  run: (input: I, ctx: ToolContext) => Promise<ToolOutput>;
}): ToolDef<I> {
  return {
    name: def.name,
    description: def.description,
    input: def.input,
    async run(input, ctx) {
      try {
        return await def.run(input, ctx);
      } catch (e) {
        return fail(reasonFor(e));
      }
    },
  };
}
