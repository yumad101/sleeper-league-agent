import type { AgentEvent, ErrorKind } from "agent";
import { TOOLS } from "tools";

/** Every API/credential failure looks the same to a visitor. Raw error text never leaves the server. */
export const RESTING = "The demo is resting, try again later.";
export const REFUSAL_TEXT = "I can't help with that one.";
export const MAX_TURNS_TEXT = "That question needed too many steps; try a narrower one.";
/** The only error kind a browser ever sees, so it can't tell a credit problem from an auth one. */
export const PUBLIC_ERROR_KIND = "unavailable";

const ANSWER_MAX = 8_000;
const ARGS_MAX = 120;
const VALUE_MAX = 40;
const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));
/** The input keys each tool declares; a summary shows only these. */
const TOOL_KEYS = new Map(
  TOOLS.map((t) => {
    const shape = (t.input as { shape?: Record<string, unknown> }).shape;
    return [t.name, new Set(shape ? Object.keys(shape) : [])] as const;
  }),
);

/** What a visitor's browser receives: one of these per NDJSON line. */
export type PublicEvent =
  | { type: "tool_call"; name: string; args: string }
  | { type: "tool_result"; name: string; ok: boolean; ms: number }
  | { type: "final"; answer: string }
  | { type: "error"; kind: typeof PUBLIC_ERROR_KIND; message: string };

const MESSAGES: Record<ErrorKind, string> = {
  credit: RESTING,
  auth: RESTING,
  rate_limit: RESTING,
  api: RESTING,
  transient: RESTING,
  refusal: REFUSAL_TEXT,
  max_turns: MAX_TURNS_TEXT,
  context_budget: MAX_TURNS_TEXT,
};

/** The fixed sentence a visitor sees for an error event. Never includes `e.message`. */
export function toUserMessage(e: AgentEvent): string {
  if (e.type !== "error") return RESTING;
  return Object.hasOwn(MESSAGES, e.kind) ? MESSAGES[e.kind] : RESTING;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
// Control characters (newlines included) become spaces so a summary stays on one line.
// eslint-disable-next-line no-control-regex
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

/**
 * A short, one-line summary of a tool call's input: `week: 10, ids: [3 items]`. With `allowed`,
 * keys the tool doesn't declare are left out.
 */
export function summarizeArgs(input: unknown, allowed?: ReadonlySet<string>): string {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return "";
  const parts: string[] = [];
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (allowed && !allowed.has(k)) continue;
    if (k === "league_id") continue; // always the visitor's own league; noise in the log
    let shown: string;
    if (v === null || v === undefined) shown = "null";
    else if (Array.isArray(v)) shown = `[${v.length} item${v.length === 1 ? "" : "s"}]`;
    else if (typeof v === "object") shown = "{…}";
    else shown = clip(oneLine(String(v)), VALUE_MAX);
    parts.push(`${clip(oneLine(k), 24)}: ${shown}`);
  }
  return clip(parts.join(", "), ARGS_MAX);
}

/**
 * Copies only the fields a visitor may see. Tool inputs become a short summary; error text becomes
 * the fixed visitor message. Tool outputs are never in an AgentEvent, and any field added to the
 * event type later is dropped here until it is allowed on purpose.
 */
export function scrubEvent(e: AgentEvent): PublicEvent {
  switch (e.type) {
    case "tool_call":
      if (!TOOL_NAMES.has(e.name)) return { type: "tool_call", name: "unknown_tool", args: "" };
      return { type: "tool_call", name: e.name, args: summarizeArgs(e.input, TOOL_KEYS.get(e.name)) };
    case "tool_result":
      return { type: "tool_result", name: TOOL_NAMES.has(e.name) ? e.name : "unknown_tool", ok: e.ok === true, ms: Math.max(0, Math.round(Number(e.ms) || 0)) };
    case "final":
      return { type: "final", answer: clip(String(e.answer), ANSWER_MAX + 1) };
    case "error":
      return { type: "error", kind: PUBLIC_ERROR_KIND, message: toUserMessage(e) };
    default:
      return { type: "error", kind: PUBLIC_ERROR_KIND, message: RESTING };
  }
}
