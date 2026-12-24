import { handleAsk } from "../../../lib/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** POST { question, league? } → application/x-ndjson, one scrubbed AgentEvent per line. */
export async function POST(req: Request): Promise<Response> {
  return handleAsk(req);
}
