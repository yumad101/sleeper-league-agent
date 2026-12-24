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

## CI eval gate
`.github/workflows/evals.yml` runs on pull requests that touch `packages/**` or `evals/**` (and on manual dispatch).
- **What runs:** the fixed 10-case `ci` subset (`evals/golden/ci.txt`: two start/sit, two waiver, one trade, one summary, two lookup, two safety including a prompt-injection case, each chosen for few tool calls) on one model, `vars.EVAL_MODEL` (default `haiku`): `pnpm eval -- --models "$DEMO_MODEL" --subset ci --budget 0.50 --label ci`.
- **Cost ceiling:** the runner stops before spending more than $0.50 per run (the CI share of the API budget is $5 in total).
- **Threshold:** `evals/scripts/ci-gate.ts` fails the job if the pass rate is below `evals/results/baseline.json` `ciPassRate` minus 0.10. A run that stopped early (budget, errors, judge error, crash) or graded fewer than 10 cases always fails; a partial run never passes.
- **Skipped until the key exists:** without the `ANTHROPIC_API_KEY` repo secret the job prints a notice and does nothing, so PRs stay green. With the secret set but no `baseline.json`, the gate fails with "no baseline yet".
