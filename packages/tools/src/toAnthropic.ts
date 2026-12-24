import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { ToolDef } from "./types.js";

/**
 * Rewrites nullable `type: [X, "null"]` into `anyOf: [{type: X}, {type: "null"}]` (anyOf is the documented
 * form for strict tool schemas). Any `description` stays at the property level, beside `anyOf`.
 */
function anyOfNullable(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(anyOfNullable);
  if (!node || typeof node !== "object") return node;
  const o = Object.fromEntries(
    Object.entries(node)
      // `pattern` is not in the documented strict-schema subset; such rules are enforced in executeTool.
      .filter(([k, v]) => !(k === "pattern" && typeof v === "string"))
      .map(([k, v]) => [k, anyOfNullable(v)]),
  ) as Record<string, unknown>;
  const t = o.type;
  if (Array.isArray(t) && t.length === 2 && t.includes("null")) {
    const { type: _t, ...rest } = o;
    const other = t.find((x) => x !== "null");
    return { ...rest, anyOf: [{ type: other }, { type: "null" }] };
  }
  return o;
}

/** Strict-mode tool definitions: top-level object, additionalProperties:false and all properties required. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toAnthropicTools(defs: ToolDef<any>[]): Anthropic.Tool[] {
  return defs.map((d) => {
    const { $schema: _drop, ...schema } = z.toJSONSchema(d.input) as Record<string, unknown>;
    return {
      name: d.name,
      description: d.description,
      strict: true,
      input_schema: anyOfNullable(schema) as Anthropic.Tool.InputSchema,
    };
  });
}
