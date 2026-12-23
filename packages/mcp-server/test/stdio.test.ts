import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";

const DIST = new URL("../dist/index.js", import.meta.url).pathname;
const FIXTURES = new URL("../../../fixtures/nba-2026", import.meta.url).pathname;

describe("built stdio server", () => {
  it("lists tools over stdio from dist/index.js", async () => {
    expect(existsSync(DIST), "run `pnpm build` first").toBe(true);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [DIST],
      env: { ...process.env, SLEEPER_FIXTURES: FIXTURES } as Record<string, string>,
      stderr: "pipe",
    });
    const client = new Client({ name: "smoke", version: "0.0.0" });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(10);
    } finally {
      await client.close();
    }
  }, 20000);
});
