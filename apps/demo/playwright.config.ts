import { execFileSync } from "node:child_process";
import { defineConfig, devices } from "@playwright/test";

/**
 * Two servers:
 * - "stub": `next dev` with DEMO_STUB_AGENT=1. Stub mode replays canned events and makes no API call.
 *   It is refused when NODE_ENV is production, and `next start` always runs production, so the stub
 *   E2E needs the dev server.
 * - "prod": `next start` on the production build (run `pnpm build` first). Also given
 *   DEMO_STUB_AGENT=1, to prove a production build ignores it. The live test runs only with
 *   DEMO_E2E_LIVE=1 plus ANTHROPIC_API_KEY (local) or E2E_BASE_URL (a preview with the key set there).
 * With E2E_BASE_URL (a preview deploy), no server starts and only the "prod" project runs against it.
 */
const freePort = () =>
  execFileSync(process.execPath, [
    "-e",
    "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port));s.close()})",
  ]).toString();
// Picked once in the main process; workers inherit them through the environment.
process.env.E2E_STUB_PORT ??= freePort();
process.env.E2E_PROD_PORT ??= freePort();
const remote = process.env.E2E_BASE_URL;
const stubURL = `http://127.0.0.1:${process.env.E2E_STUB_PORT}`;
const prodURL = remote ?? `http://127.0.0.1:${process.env.E2E_PROD_PORT}`;
const next = "node node_modules/next/dist/bin/next";

export default defineConfig({
  testDir: "e2e",
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? "github" : "list",
  timeout: 90_000,
  use: { ...devices["Desktop Chrome"] },
  projects: [
    ...(remote ? [] : [{ name: "stub", grep: /@stub/, use: { baseURL: stubURL } }]),
    { name: "prod", grep: /@prod/, use: { baseURL: prodURL } },
  ],
  webServer: remote
    ? undefined
    : [
        {
          command: `${next} dev --webpack -H 127.0.0.1 -p ${process.env.E2E_STUB_PORT}`,
          url: stubURL,
          env: { DEMO_STUB_AGENT: "1", ANTHROPIC_API_KEY: "" },
          reuseExistingServer: false,
          timeout: 120_000,
        },
        {
          command: `${next} start -H 127.0.0.1 -p ${process.env.E2E_PROD_PORT}`,
          url: prodURL,
          // The key reaches the server only for the opt-in live run (DEMO_E2E_LIVE=1), so a key that
          // happens to be in the shell can't make the other tests spend.
          env: { DEMO_STUB_AGENT: "1", ANTHROPIC_API_KEY: process.env.DEMO_E2E_LIVE === "1" ? (process.env.ANTHROPIC_API_KEY ?? "") : "" },
          reuseExistingServer: false,
          timeout: 60_000,
        },
      ],
});
