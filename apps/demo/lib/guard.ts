import { getLeague, getRosters, getState, getUser, getUserLeagues, SleeperError, type League, type SleeperSource } from "sleeper";
import type { ToolContext } from "tools";
import { z } from "zod";

export const LIMITS = {
  questionMin: 3,
  questionMax: 500,
  bodyMaxBytes: 4096,
  /** Best-effort, per server instance, in memory. The hard limit is the Console workspace spend cap. */
  rateMax: 10,
  rateWindowMs: 10 * 60 * 1000,
} as const;

/** The anonymized snapshot league bundled in fixtures/nba-2026 (a fake id). */
export const FIXTURE_LEAGUE_ID = "900000000000000001";
/** The roster the example questions are written for. */
export const FIXTURE_ROSTER_ID = 1;

const LEAGUE_ID_RE = /^\d{5,25}$/;
const USERNAME_RE = /^[A-Za-z0-9_]{1,40}$/;

export interface AskRequest {
  question: string;
  /** A league id (digits) or a Sleeper username; absent means the bundled snapshot. */
  league?: string;
}

export type Invalid = { ok: false; status: 400 | 429; message: string };

// ---------------------------------------------------------------------------------------------
// Rate limit

export interface RateLimiter {
  /** Records a request and returns false when the IP is over the limit. */
  hit(ip: string, now?: number): boolean;
}

/**
 * A sliding-window, in-memory limiter. Best-effort only: each serverless instance has its own map
 * and a cold start empties it. The Console workspace spend cap is the hard limit.
 */
export function createRateLimiter(opts: { max: number; windowMs: number; maxKeys?: number }): RateLimiter {
  const { max, windowMs, maxKeys = 10_000 } = opts;
  const hits = new Map<string, number[]>();
  return {
    hit(ip, now = Date.now()) {
      const since = now - windowMs;
      if (hits.size >= maxKeys) {
        for (const [k, ts] of hits) if ((ts.at(-1) ?? 0) <= since) hits.delete(k);
        if (hits.size >= maxKeys) hits.clear(); // still full: forget everyone rather than grow without bound
      }
      const recent = (hits.get(ip) ?? []).filter((t) => t > since);
      if (recent.length >= max) {
        hits.set(ip, recent);
        return false;
      }
      recent.push(now);
      hits.set(ip, recent);
      return true;
    },
  };
}

const defaultLimiter = createRateLimiter({ max: LIMITS.rateMax, windowMs: LIMITS.rateWindowMs });

/**
 * The rate-limit key: the first x-forwarded-for hop (Vercel sets this header), else "unknown".
 * IPv6 addresses are keyed by their /64, since one client usually holds a whole /64; an IPv4-mapped
 * IPv6 address is keyed as IPv4. Capped so it can't bloat the map.
 */
export function clientIp(headers: Headers): string {
  let first = (headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() ?? "";
  if (!first) return "unknown";
  first = first.replace(/^\[([^\]]+)\](?::\d+)?$/, "$1"); // [v6]:port
  if (first.includes(":")) return ipv6Prefix64(first) ?? first.slice(0, 64);
  return first.slice(0, 64);
}

/** "2001:db8:a:b:1:2:3:4" → "2001:db8:a:b::/64"; "::ffff:1.2.3.4" → "1.2.3.4"; null if not IPv6. */
function ipv6Prefix64(raw: string): string | null {
  const addr = raw.split("%")[0]!.toLowerCase(); // drop a zone id
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(addr);
  if (mapped) return mapped[1]!;
  if (!/^[0-9a-f:]+$/.test(addr) || addr.split("::").length > 2) return null;
  const [head, tail] = addr.includes("::") ? addr.split("::") : [addr, undefined];
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  if (tail === undefined && h.length !== 8) return null;
  const groups = tail === undefined ? h : [...h, ...Array<string>(8 - h.length - t.length).fill("0"), ...t];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

// ---------------------------------------------------------------------------------------------
// Body and request validation

/** Reads at most 4 KB of body and parses it as JSON. */
export async function readJsonBody(
  req: Request,
  maxBytes: number = LIMITS.bodyMaxBytes,
): Promise<{ ok: true; body: unknown } | { ok: false; status: 400 | 413; message: string }> {
  const tooBig = { ok: false as const, status: 413 as const, message: "That request is too large." };
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return tooBig;
  if (!req.body) return { ok: false, status: 400, message: "Send a JSON body." };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return tooBig;
    }
    chunks.push(value);
  }
  const text = new TextDecoder().decode(Buffer.concat(chunks));
  try {
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400, message: "Send a JSON body." };
  }
}

const Body = z.strictObject({ question: z.string(), league: z.string().optional() });

/** Shape, lengths and the per-IP rate limit. Every request counts toward the limit, valid or not. */
export function validateRequest(
  body: unknown,
  ip: string,
  opts: { limiter?: RateLimiter; now?: number } = {},
): { ok: true; value: AskRequest } | Invalid {
  const limiter = opts.limiter ?? defaultLimiter;
  if (!limiter.hit(ip, opts.now)) {
    return { ok: false, status: 429, message: "Too many questions from your network. Try again in a few minutes." };
  }
  const parsed = Body.safeParse(body);
  if (!parsed.success) return { ok: false, status: 400, message: "Send a question (and optionally a league)." };
  const question = parsed.data.question.trim();
  if (question.length < LIMITS.questionMin || question.length > LIMITS.questionMax) {
    return { ok: false, status: 400, message: `Questions must be ${LIMITS.questionMin}–${LIMITS.questionMax} characters.` };
  }
  const league = (parsed.data.league ?? "").trim();
  if (!league) return { ok: true, value: { question } };
  if (/^\d+$/.test(league)) {
    if (!LEAGUE_ID_RE.test(league)) return { ok: false, status: 400, message: "A Sleeper league ID is 5–25 digits." };
  } else if (!USERNAME_RE.test(league)) {
    return { ok: false, status: 400, message: "Enter a Sleeper league ID (digits) or a username (letters, digits, _; up to 40)." };
  }
  return { ok: true, value: { question, league } };
}

// ---------------------------------------------------------------------------------------------
// League resolution: every check runs before any Claude call.

export type Resolved = { ok: true; ctx: ToolContext; rosterId?: number } | { ok: false; message: string };

const SLOW: { ok: false; message: string } = { ok: false, message: "Sleeper didn't respond in time. Try again in a minute." };

function sleeperFailure(e: unknown): { ok: false; message: string } {
  if (e instanceof SleeperError && e.kind === "timeout") return SLOW;
  return { ok: false, message: "Couldn't reach Sleeper right now. Try again later." };
}

const isNotFound = (e: unknown) => e instanceof SleeperError && e.kind === "not_found";
const SEASON_RE = /^\d{4}$/;

/**
 * Turns the visitor's league field into a tool context.
 * - none → the bundled anonymized snapshot (`opts.fixture`), as roster 1
 * - digits → that league; it must be NBA and in the current season (from /v1/state/nba)
 * - a username → that user's first current-season NBA league, as their roster when found
 * Messages are fixed sentences; Sleeper error text is never shown.
 */
export async function resolveLeague(
  src: SleeperSource,
  league: string | undefined,
  opts: { fixture: SleeperSource; budgetMs?: number },
): Promise<Resolved> {
  // One budget for all the checks together (each Sleeper call also has its own 8 s timeout).
  let timer: ReturnType<typeof setTimeout> | undefined;
  const overBudget = new Promise<Resolved>((resolve) => {
    timer = setTimeout(() => resolve(SLOW), opts.budgetMs ?? 20_000);
  });
  try {
    return await Promise.race([resolveUnbounded(src, league, opts.fixture), overBudget]);
  } finally {
    clearTimeout(timer);
  }
}

async function resolveUnbounded(src: SleeperSource, league: string | undefined, fixture: SleeperSource): Promise<Resolved> {
  const opts = { fixture };
  if (!league) {
    try {
      const state = await getState(opts.fixture, "nba");
      return { ok: true, ctx: { src: opts.fixture, sport: "nba", season: state.season, week: state.week, leagueId: FIXTURE_LEAGUE_ID }, rosterId: FIXTURE_ROSTER_ID };
    } catch {
      return { ok: false, message: "The sample league is unavailable right now." };
    }
  }

  let season: string;
  let week: number;
  try {
    const state = await getState(src, "nba");
    if (!SEASON_RE.test(String(state.season)) || !Number.isInteger(state.week)) return { ok: false, message: "Sleeper didn't say which NBA season is current. Try again later." };
    season = state.season;
    week = state.week;
  } catch (e) {
    return sleeperFailure(e);
  }
  const ctxFor = (l: League): ToolContext => ({ src, sport: "nba", season, week, leagueId: l.league_id });
  const isCurrentNba = (l: League) => l?.sport === "nba" && String(l?.season) === season;

  if (/^\d+$/.test(league)) {
    let l: League;
    try {
      l = await getLeague(src, league);
    } catch (e) {
      if (isNotFound(e)) return { ok: false, message: "No Sleeper league has that ID. Check it and try again." };
      return sleeperFailure(e);
    }
    if (!l || typeof l !== "object") return { ok: false, message: "No Sleeper league has that ID. Check it and try again." };
    if (l.sport !== "nba") return { ok: false, message: "That isn't an NBA league. This demo works with NBA leagues only." };
    if (String(l.season) !== season) return { ok: false, message: `That league isn't from the current NBA season (${season}).` };
    return { ok: true, ctx: { ...ctxFor(l), leagueId: league } };
  }

  let userId: string;
  try {
    const u = await getUser(src, league);
    if (!u || typeof u.user_id !== "string" || !/^\d+$/.test(u.user_id)) return { ok: false, message: "No Sleeper user has that username." };
    userId = u.user_id;
  } catch (e) {
    if (isNotFound(e)) return { ok: false, message: "No Sleeper user has that username." };
    return sleeperFailure(e);
  }
  let leagues: League[];
  try {
    leagues = await getUserLeagues(src, userId, "nba", season);
  } catch (e) {
    if (isNotFound(e)) leagues = [];
    else return sleeperFailure(e);
  }
  const found = Array.isArray(leagues) ? leagues.find(isCurrentNba) : undefined;
  if (!found || !/^\d+$/.test(String(found.league_id))) return { ok: false, message: `That user has no NBA league in the current season (${season}).` };
  let rosterId: number | undefined;
  try {
    const rosters = await getRosters(src, found.league_id);
    rosterId = rosters.find((r) => r.owner_id === userId)?.roster_id;
  } catch {
    // The roster is a convenience; without it the agent just doesn't know which team is "mine".
  }
  return { ok: true, ctx: ctxFor(found), ...(rosterId !== undefined ? { rosterId } : {}) };
}
