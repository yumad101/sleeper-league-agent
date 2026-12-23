import { readFile } from "node:fs/promises";
import { join } from "node:path";

export interface SleeperSource {
  /** `path` has no leading slash, e.g. `league/123/rosters`. */
  get<T>(path: string): Promise<T>;
}

export type SleeperErrorKind = "not_found" | "timeout" | "http" | "network";

export class SleeperError extends Error {
  kind: SleeperErrorKind;
  status?: number;
  constructor(kind: SleeperErrorKind, message?: string, status?: number) {
    super(message ?? kind);
    this.name = "SleeperError";
    this.kind = kind;
    if (status !== undefined) this.status = status;
  }
}

const API_BASE = "https://api.sleeper.app/v1/";
const COM_BASE = "https://api.sleeper.com/";

function urlFor(path: string): string {
  return path.startsWith("projections/") || path.startsWith("stats/") ? COM_BASE + path : API_BASE + path;
}

export function createHttpSource(
  opts: { timeoutMs?: number; ttlMs?: number; fetchImpl?: typeof fetch } = {},
): SleeperSource {
  const { timeoutMs = 8000, ttlMs = 300000, fetchImpl = fetch } = opts;
  const cache = new Map<string, { at: number; value: unknown }>();

  return {
    async get<T>(path: string): Promise<T> {
      const hit = cache.get(path);
      if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;

      let body: unknown;
      try {
        const signal = AbortSignal.timeout(timeoutMs);
        // Race against the signal so a fetch that ignores abort still times out.
        const aborted = new Promise<never>((_, reject) => {
          signal.addEventListener("abort", () => reject(new SleeperError("timeout", `timed out after ${timeoutMs}ms: ${path}`)));
        });
        const work = (async () => {
          const res = await fetchImpl(urlFor(path), { signal });
          if (!res.ok) {
            throw new SleeperError(res.status === 404 ? "not_found" : "http", `HTTP ${res.status}: ${path}`, res.status);
          }
          return res.json() as Promise<unknown>;
        })();
        work.catch(() => {});
        body = await Promise.race([work, aborted]);
      } catch (e) {
        if (e instanceof SleeperError) throw e;
        if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
          throw new SleeperError("timeout", `timed out after ${timeoutMs}ms: ${path}`);
        }
        throw new SleeperError("network", e instanceof Error ? e.message : String(e));
      }

      if (body === null || body === undefined) throw new SleeperError("not_found", `not found: ${path}`);
      cache.set(path, { at: Date.now(), value: body });
      return body as T;
    },
  };
}

export function createFixtureSource(dir: string): SleeperSource {
  return {
    async get<T>(path: string): Promise<T> {
      const file = join(dir, `${path.replaceAll("/", "__").replaceAll("?", "--")}.json`);
      let text: string;
      try {
        text = await readFile(file, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new SleeperError("not_found", `no fixture: ${path}`);
        throw new SleeperError("network", e instanceof Error ? e.message : String(e));
      }
      return JSON.parse(text) as T;
    },
  };
}
