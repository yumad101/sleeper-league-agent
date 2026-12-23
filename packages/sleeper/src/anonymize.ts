import { createHash } from "node:crypto";

export const FAKE_LEAGUE_ID = "900000000000000001";
const LONG_ID = /^\d{15,}$/;
const UNMAPPED_LONG_ID = /\b[1-8]\d{14,}\b/;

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

  knownReal(): string[] {
    return [...this.seen];
  }
}

const USER_ID_KEYS = new Set(["user_id", "owner_id", "creator"]);

function aliasValue(key: string, value: string, inMetadata: boolean, path: string, map: AliasMap): string | null {
  if (key === "avatar") {
    map.note(value);
    return null;
  }
  if (key === "league_id") {
    map.note(value);
    return FAKE_LEAGUE_ID;
  }
  if (USER_ID_KEYS.has(key)) return map.userId(value);
  if (key === "display_name" || key === "username") return map.userName(value);
  if (inMetadata && key.toLowerCase().includes("name")) return map.teamName(value);
  if (key === "name" && /^league\/[^/]+$/.test(path)) return map.leagueName(value);
  if (LONG_ID.test(value)) return map.userId(value);
  return value;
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
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      const newKey = LONG_ID.test(k) ? map.userId(k) : k;
      if (k === "avatar" && v !== null && typeof v !== "string") out[newKey] = null;
      else out[newKey] = walk(v, path, map, k, key === "metadata");
    }
    return out;
  }
  return node;
}

/** Returns a rewritten copy; the caller must pass a structuredClone of shared bodies. */
export function anonymize(path: string, body: unknown, map: AliasMap): unknown {
  return walk(body, path, map, "", false);
}

export function assertClean(text: string, map: AliasMap): void {
  const lower = text.toLowerCase();
  for (const real of map.knownReal()) {
    if (real && lower.includes(real.toLowerCase())) {
      throw new Error("anonymizer leak: a known real identifier remains in the output");
    }
  }
  if (UNMAPPED_LONG_ID.test(text)) {
    throw new Error("anonymizer leak: an unmapped long id remains in the output");
  }
}
