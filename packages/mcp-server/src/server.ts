import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { TOOLS, executeTool, type ToolContext } from "tools";

/** Builds an MCP server exposing the shared Sleeper tools. Every call goes through executeTool. */
export function createServer(ctx: ToolContext): McpServer {
  const server = new McpServer({ name: "sleeper-league-tools", version: "0.0.0" });
  for (const tool of TOOLS) {
    server.registerTool(tool.name, { description: tool.description, inputSchema: tool.input }, async (args: unknown) => {
      const out = await executeTool(tool.name, args, ctx);
      return out.ok
        ? { content: [{ type: "text" as const, text: JSON.stringify(out.data) }] }
        : { content: [{ type: "text" as const, text: out.reason }], isError: true };
    });
  }
  return server;
}
