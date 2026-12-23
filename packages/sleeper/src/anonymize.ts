import { createHash } from "node:crypto";

export const FAKE_LEAGUE_ID = "900000000000000001";
const LONG_ID = /^\d{15,}$/;
// A run of 15+ digits (not the fractional part of a decimal).
const LONG_DIGIT_RUN = /(?<![\d.])\d{15,}/g;

const TEAM_NAMES = [
  "Team Comet", "Team Nebula", "Team Quasar", "Team Aurora", "Team Zenith", "Team Vortex",
  "Team Meteor", "Team Pulsar", "Team Eclipse", "Team Orbit", "Team Cosmos", "Team Photon",
];

/** Deterministic real -> fake mapping. Remembers every real value it has seen. */
export class AliasMap {
  private seen = new Set<string>();
  private ids = new Map<string, string>();
  private usedIds = new Set<string>();
  private users = new Map<string, string>();
  private teams = new Map<string, string>();
  private leagues = new Map<string, string>();

  constructor(private seed: string) {}

  /** Record a real value that must never be written (avatar ids, the real league id, ...). */
  note(real: string): void {
    if (real) this.seen.add(real);
  }

  /** Fake 18-digit id starting with 9. Same input, same output. */
  userId(real: string): string {
    this.note(real);
    const known = this.ids.get(real);
    if (known) return known;
    for (let i = 0; ; i++) {
      const h = createHash("sha256").update(`${this.seed}:${real}:${i}`).digest();
      const digits = (BigInt("0x" + h.subarray(0, 8).toString("hex")) % 10n ** 17n).toString().padStart(17, "0");
      const fake = "9" + digits;
      if (fake !== FAKE_LEAGUE_ID && !this.usedIds.has(fake)) {
        this.usedIds.add(fake);
        this.ids.set(real, fake);
        return fake;
      }
    }
  }

  userName(real: string): string {
    this.note(real);
    const key = real.toLowerCase();
    let v = this.users.get(key);
    if (!v) {
      v = `Manager ${String(this.users.size + 1).padStart(2, "0")}`;
      this.users.set(key, v);
    }
    return v;
  }

  teamName(real: string): string {
    this.note(real);
    const key = real.toLowerCase();
    let v = this.teams.get(key);
    if (!v) {
      const n = this.teams.size;
      v = TEAM_NAMES[n] ?? `Team ${n + 1}`;
      this.teams.set(key, v);
    }
    return v;
  }

  leagueName(real: string): string {
    this.note(real);
    const key = real.toLowerCase();
    let v = this.leagues.get(key);
    if (!v) {
      v = this.leagues.size === 0 ? "Demo League" : `Demo League ${this.leagues.size + 1}`;
      this.leagues.set(key, v);
    }
    return v;
  }

  /** Every fake id this map has handed out, plus the fixed fake league id. */
  isIssued(fake: string): boolean {
    return fake === FAKE_LEAGUE_ID || this.usedIds.has(fake);
  }

  knownReal(): string[] {
    return [...this.seen];
  }
}

const USER_ID_KEYS = new Set(["user_id", "owner_id", "creator"]);

const METADATA_ALLOW: Record<string, Set<string>> = {
  user: new Set(["allow_pn", "mention_pn", "archived", "team_name", "avatar"]),
  roster: new Set(["record", "streak"]),
  league: new Set(["auto_continue", "keeper_deadline", "latest_league_winner_roster_id"]),
  // Transaction metadata.notes is always nulled (free text); nothing else is allowed.
  tx: new Set(),
};

type Kind = "user" | "roster" | "league" | "tx" | "other";

function kindOf(path: string): Kind {
  if (/^league\/[^/]+\/users$/.test(path)) return "user";
  if (/^league\/[^/]+\/rosters$/.test(path)) return "roster";
  if (/^league\/[^/]+$/.test(path)) return "league";
  if (/^league\/[^/]+\/transactions\/\d+$/.test(path)) return "tx";
  return "other";
}

function hasString(node: unknown): boolean {
  if (typeof node === "string") return node.length > 0;
  if (Array.isArray(node)) return node.some(hasString);
  if (node && typeof node === "object") return Object.values(node).some(hasString);
  return false;
}

const lowerKey = (k: string) => k.toLowerCase();

function aliasValue(key: string, value: string, inMetadata: boolean, path: string, map: AliasMap): string | null {
  const k = lowerKey(key);
  if (k.startsWith("last_author_") || k.startsWith("last_message_") || k.endsWith("avatar")) {
    map.note(value);
    return null;
  }
  if (key === "league_id") {
    map.note(value);
    return FAKE_LEAGUE_ID;
  }
  if (USER_ID_KEYS.has(key)) return map.userId(value);
  if (k.endsWith("display_name") || k.endsWith("username")) return map.userName(value);
  if (inMetadata && k.includes("name")) return map.teamName(value);
  if (key === "name" && /^league\/[^/]+$/.test(path)) return map.leagueName(value);
  if (LONG_ID.test(value)) return map.userId(value);
  return value;
}

function walkMetadata(kind: Exclude<Kind, "other">, node: Record<string, unknown>, path: string, map: AliasMap): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (lowerKey(k).endsWith("avatar")) {
      if (typeof v === "string") map.note(v);
      out[k] = null;
    } else if (kind === "tx" && k === "notes") {
      out[k] = null;
    } else if (METADATA_ALLOW[kind]!.has(k)) {
      out[k] = typeof v === "string" && k === "team_name" ? map.teamName(v) : walk(v, path, map, k, false);
    } else if (hasString(v)) {
      throw new Error(`unexpected ${kind} metadata key "${k}" holds text; refusing to record (add it to the allowlist only if it is safe)`);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function nullKey(k: string): boolean {
  const l = lowerKey(k);
  return l.startsWith("last_author_") || l.startsWith("last_message_") || l.endsWith("avatar");
}

function walk(node: unknown, path: string, map: AliasMap, key: string, inMetadata: boolean): unknown {
  if (typeof node === "string") return aliasValue(key, node, inMetadata, path, map);
  if (Array.isArray(node)) {
    // co_owners[] and any other array of strings: long ids are mapped by the string rule.
    return node.map((v) => {
      if (typeof v !== "string") return walk(v, path, map, key, inMetadata);
      return key === "co_owners" ? map.userId(v) : aliasValue(key, v, inMetadata, path, map);
    });
  }
  if (node && typeof node === "object") {
    const kind = kindOf(path);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      const newKey = LONG_ID.test(k) ? map.userId(k) : k;
      if (nullKey(k) && typeof v !== "string") {
        // Objects/numbers under last_author_*/last_message_* (chat text maps, timestamps) and non-string avatars.
        out[newKey] = null;
      } else if (k === "metadata" && kind !== "other" && v && typeof v === "object" && !Array.isArray(v)) {
        out[newKey] = walkMetadata(kind, v as Record<string, unknown>, path, map);
      } else out[newKey] = walk(v, path, map, k, key === "metadata");
    }
    return out;
  }
  return node;
}

/** Returns a rewritten copy; the caller must pass a structuredClone of shared bodies. */
export function anonymize(path: string, body: unknown, map: AliasMap): unknown {
  return walk(body, path, map, "", false);
}

function variants(s: string): string[] {
  const out = new Set<string>();
  for (const f of [s, JSON.stringify(s).slice(1, -1)]) {
    out.add(f.normalize("NFC").toLowerCase());
    out.add(f.normalize("NFD").toLowerCase());
  }
  return [...out];
}

export function assertClean(text: string, map: AliasMap): void {
  const hay = variants(text);
  for (const real of map.knownReal()) {
    if (!real) continue;
    for (const needle of variants(real)) {
      if (hay.some((h) => h.includes(needle))) {
        throw new Error("anonymizer leak: a known real identifier remains in the output");
      }
    }
  }
  for (const run of text.match(LONG_DIGIT_RUN) ?? []) {
    if (!map.isIssued(run)) throw new Error("anonymizer leak: a long id that is not an issued fake remains in the output");
  }
}
