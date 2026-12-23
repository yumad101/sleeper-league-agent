import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { ToolDef } from "./types.js";

/** Strict-mode tool definitions: top-level object, additionalProperties:false and all properties required. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toAnthropicTools(defs: ToolDef<any>[]): Anthropic.Tool[] {
  return defs.map((d) => {
    const { $schema: _drop, ...schema } = z.toJSONSchema(d.input) as Record<string, unknown>;
    return {
      name: d.name,
      description: d.description,
      strict: true,
      input_schema: schema as Anthropic.Tool.InputSchema,
    };
  });
}
