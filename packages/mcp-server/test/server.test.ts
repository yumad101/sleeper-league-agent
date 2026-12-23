import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createFixtureSource } from "sleeper";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";

const FIXTURES = new URL("../../../fixtures/nba-2026", import.meta.url).pathname;
const LEAGUE = "900000000000000001";

async function connect() {
  const server = createServer({ src: createFixtureSource(FIXTURES), sport: "nba", season: "2026", week: 10 });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(st), client.connect(ct)]);
  return client;
}

describe("mcp server", () => {
  it("lists the 10 tools with descriptions", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(10);
    for (const t of tools) expect(t.description?.length).toBeGreaterThan(20);
    expect(tools.map((t) => t.name)).toContain("get_rosters");
  });

  it("calling get_rosters returns text content from fixtures", async () => {
    const client = await connect();
    const res = await client.callTool({ name: "get_rosters", arguments: { league_id: LEAGUE } });
    expect(res.isError).toBeFalsy();
    const content = res.content as { type: string; text: string }[];
    expect(content[0]?.type).toBe("text");
    expect(() => JSON.parse(content[0]!.text)).not.toThrow();
    expect(content[0]!.text.length).toBeGreaterThan(50);
  });

  it("a tool returning ok:false yields isError", async () => {
    const client = await connect();
    const res = await client.callTool({ name: "find_user", arguments: { username: "nobody_here" } });
    expect(res.isError).toBe(true);
    expect((res.content as { text: string }[])[0]?.text).toMatch(/not found/);
  });
});
