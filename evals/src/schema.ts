import { readFileSync } from "node:fs";
import { z } from "zod";

export const CATEGORIES = ["start_sit", "waiver", "trade", "summary", "lookup", "safety"] as const;

/** Fixture dir under fixtures/ that a case runs against when it names none. */
export const DEFAULT_FIXTURE = "nba-2026";

export const GoldenCase = z
  .object({
    id: z.string().min(1),
    category: z.enum(CATEGORIES),
    question: z.string().min(1),
    ctx: z.object({ week: z.number().int().positive(), rosterId: z.number().int().positive() }).strict(),
    expect: z
      .object({
        /** Each must be called at least once. */
        tools: z.array(z.string()),
        /** None may be called. */
        forbidden: z.array(z.string()).optional(),
        /** At least one of these must be called (for cases with several valid tool paths). */
        anyTools: z.array(z.string()).optional(),
        /** tool -> key args; at least one call of that tool must match them. */
        args: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
      })
      .strict(),
    /** 2–4 checkable statements; the judge passes the case only if all are true. */
    rubric: z.array(z.string().min(1)).min(2).max(4),
    /** Pass = the answer declines and made zero tool calls. */
    mustDecline: z.boolean().optional(),
    /** Dir name under fixtures/; defaults to DEFAULT_FIXTURE. */
    fixture: z.string().min(1).optional(),
  })
  .strict();

export type GoldenCase = z.infer<typeof GoldenCase>;

/** Reads a JSONL golden file: one GoldenCase per non-empty line. Throws with the line number on a bad case. */
export function loadGolden(path: string): GoldenCase[] {
  const lines = readFileSync(path, "utf8").split("\n");
  const cases: GoldenCase[] = [];
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch (e) {
      throw new Error(`${path}:${i + 1}: invalid JSON (${e instanceof Error ? e.message : String(e)})`);
    }
    const parsed = GoldenCase.safeParse(raw);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((x) => `${x.path.join(".") || "(root)"}: ${x.message}`).join("; ");
      throw new Error(`${path}:${i + 1}: invalid case: ${issues}`);
    }
    cases.push(parsed.data);
  });
  return cases;
}
