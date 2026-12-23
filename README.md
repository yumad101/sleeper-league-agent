# sleeper-league-agent

Work in progress.

## MCP server

The MCP server exposes the same 10 read-only Sleeper tools the agent uses, so you can plug them into Claude Code or Claude Desktop. Requires Node 24 and pnpm.

Build:

```sh
pnpm install
pnpm --filter mcp-server build
```

Add to Claude Code (use your absolute path):

```sh
claude mcp add sleeper -- node /abs/path/to/sleeper-league-agent/packages/mcp-server/dist/index.js
```

Environment variables:

- `SLEEPER_SPORT`: `nba` (default) or `nfl`.
- `SLEEPER_FIXTURES`: path to a fixture directory (for example `fixtures/nba-2026`). When set, the server reads fixtures instead of the live Sleeper API.

Try it against the bundled fixtures:

```sh
claude mcp add sleeper -e SLEEPER_FIXTURES=/abs/path/fixtures/nba-2026 -- node /abs/path/packages/mcp-server/dist/index.js
```

Season and week come from Sleeper's state endpoint at startup.

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "sleeper": {
      "command": "node",
      "args": ["/abs/path/to/sleeper-league-agent/packages/mcp-server/dist/index.js"],
      "env": { "SLEEPER_SPORT": "nba" }
    }
  }
}
```

### Skill

`skill/weekly-league-review` is a Claude Skill that runs a weekly review using these tools. Install it by copying it into your skills folder:

```sh
cp -r skill/weekly-league-review ~/.claude/skills/
```

Then ask Claude to "do my weekly league review".
