import { SleeperError, type SleeperSource } from "sleeper";

/** A SleeperSource over bundled file texts, keyed like createFixtureSource's files. Each get parses afresh. */
export function createMemorySource(files: Readonly<Record<string, string>>): SleeperSource {
  return {
    async get<T>(path: string): Promise<T> {
      const name = `${path.replaceAll("/", "__").replaceAll("?", "--")}.json`;
      const text = Object.hasOwn(files, name) ? files[name] : undefined;
      if (text === undefined) throw new SleeperError("not_found", `no fixture: ${path}`);
      return JSON.parse(text) as T;
    },
  };
}
