import type { AgentEvent, ErrorKind } from "agent";
import { describe, expect, it } from "vitest";
import { MAX_TURNS_TEXT, PUBLIC_ERROR_KIND, REFUSAL_TEXT, RESTING, scrubEvent, summarizeArgs, toUserMessage } from "../lib/events";

const SECRET = "sk-ant-api03-SECRETSECRET";

const cases: [ErrorKind, string][] = [
  ["credit", RESTING],
  ["auth", RESTING],
  ["rate_limit", RESTING],
  ["api", RESTING],
  ["transient", RESTING],
  ["refusal", REFUSAL_TEXT],
  ["max_turns", MAX_TURNS_TEXT],
  ["context_budget", MAX_TURNS_TEXT],
];

describe("toUserMessage", () => {
  it.each(cases)("%s → fixed text, never the raw message", (kind, text) => {
    const msg = toUserMessage({ type: "error", kind, message: `boom ${SECRET} at Object.<anonymous> (/var/task/x.js:1:1)` });
    expect(msg).toBe(text);
    expect(msg).not.toContain(SECRET);
  });

  it("uses the exact fixed sentences", () => {
    expect(RESTING).toBe("The demo is resting, try again later.");
    expect(REFUSAL_TEXT).toBe("I can't help with that one.");
    expect(MAX_TURNS_TEXT).toBe("That question needed too many steps; try a narrower one.");
  });

  it("falls back to resting for an unknown kind", () => {
    expect(toUserMessage({ type: "error", kind: "weird" as ErrorKind, message: SECRET })).toBe(RESTING);
  });
});

describe("scrubEvent", () => {
  it("replaces error text with the visitor message", () => {
    expect(scrubEvent({ type: "error", kind: "auth", message: `invalid x-api-key ${SECRET}` })).toEqual({ type: "error", kind: "unavailable", message: RESTING });
  });

  it.each(cases)("%s → the one public kind, so a browser can't tell kinds apart", (kind, text) => {
    expect(PUBLIC_ERROR_KIND).toBe("unavailable");
    expect(scrubEvent({ type: "error", kind, message: "x" })).toEqual({ type: "error", kind: "unavailable", message: text });
  });

  it("sends a tool call's name and a short args summary, never the raw input", () => {
    const e: AgentEvent = { type: "tool_call", name: "get_week_projections", input: { week: 10, player_ids: Array.from({ length: 50 }, (_, i) => `p${i}`), note: "z".repeat(500) } };
    const out = scrubEvent(e);
    expect(out).toMatchObject({ type: "tool_call", name: "get_week_projections" });
    expect(out).not.toHaveProperty("input");
    if (out.type !== "tool_call") throw new Error("wrong type");
    expect(out.args.length).toBeLessThanOrEqual(120);
    expect(out.args).toContain("week: 10");
    expect(out.args).toContain("player_ids: [50 items]");
    expect(out.args).not.toContain("note"); // not a get_week_projections parameter
  });

  it("labels an unknown tool name generically", () => {
    expect(scrubEvent({ type: "tool_call", name: "<script>alert(1)</script>", input: {} })).toMatchObject({ name: "unknown_tool" });
  });

  it("keeps a tool result's name, ok and ms, and drops any other field", () => {
    const e = { type: "tool_result", name: "get_rosters", ok: false, ms: 12.6, output: { data: "full rows" } } as unknown as AgentEvent;
    expect(scrubEvent(e)).toEqual({ type: "tool_result", name: "get_rosters", ok: false, ms: 13 });
  });

  it("passes the answer as text and caps its length", () => {
    expect(scrubEvent({ type: "final", answer: "Start Ausar." })).toEqual({ type: "final", answer: "Start Ausar." });
    const long = scrubEvent({ type: "final", answer: "a".repeat(20_000) });
    if (long.type !== "final") throw new Error("wrong type");
    expect(long.answer.length).toBeLessThanOrEqual(8_001);
  });
});

describe("summarizeArgs", () => {
  it("summarizes primitives, arrays and nested objects briefly", () => {
    expect(summarizeArgs({ week: 10, position: "C", injured: null })).toBe("week: 10, position: C, injured: null");
    expect(summarizeArgs({ ids: ["a", "b", "c"] })).toBe("ids: [3 items]");
    expect(summarizeArgs({ filter: { a: 1 } })).toBe("filter: {…}");
    expect(summarizeArgs({})).toBe("");
    expect(summarizeArgs({ league_id: "123456", week: 3 })).toBe("week: 3");
    expect(summarizeArgs("nope")).toBe("");
    expect(summarizeArgs({ q: "line\nbreak\u0000ctl" })).toBe("q: line break ctl");
  });
});
