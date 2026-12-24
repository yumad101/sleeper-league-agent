import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const NOTE = "Default league is an anonymized snapshot. Paste your own public Sleeper league ID to try it live.";
const RESTING = "The demo is resting, try again later.";
const shots = process.env.E2E_SCREENSHOT_DIR;
/** Opt-in only: a key alone (say, left in the shell) never starts a spending run. */
const live = process.env.DEMO_E2E_LIVE === "1" && (!!process.env.ANTHROPIC_API_KEY || !!process.env.E2E_BASE_URL);

/** Fails the test on any CSP violation the page reports. */
function watchCsp(page: Page): string[] {
  const violations: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to (execute|load|apply|connect)/i.test(m.text())) violations.push(m.text());
  });
  page.on("pageerror", (e) => violations.push(String(e)));
  return violations;
}

async function noHorizontalScroll(page: Page) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(innerWidth);
}

async function askFirstChip(page: Page, answerTimeout: number) {
  await page.goto("/");
  await expect(page.getByText(NOTE)).toBeVisible();
  const chips = page.getByRole("group", { name: "Example questions" }).getByRole("button");
  await expect(chips).toHaveCount(4);
  await chips.first().click();
  await expect(page.getByTestId("tool-row").first()).toBeVisible({ timeout: answerTimeout });
  await expect(page.getByTestId("answer")).toBeVisible({ timeout: answerTimeout });
}

test.describe("stub mode (no API call)", { tag: "@stub" }, () => {
  test("first chip → tool rows → answer", async ({ page }) => {
    const csp = watchCsp(page);
    await askFirstChip(page, 30_000);
    await expect(page.getByTestId("tool-row")).toHaveCount(2);
    await expect(page.getByTestId("tool-row").first()).toContainText("get_rosters");
    await expect(page.getByTestId("tool-row").first()).toContainText("ok");
    await expect(page.getByTestId("answer")).toContainText("Start Ausar Thompson");
    // Markdown is rendered as elements, never as raw HTML.
    await expect(page.getByTestId("answer").locator("strong")).toHaveText("Start Ausar Thompson.");
    await expect(page.getByTestId("answer").locator("li")).toHaveCount(2);
    expect(csp).toEqual([]);
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, "demo-desktop.png"), fullPage: true });
    }
  });

  test("no horizontal scroll at 390px, before and after an answer", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await noHorizontalScroll(page);
    await askFirstChip(page, 30_000);
    await noHorizontalScroll(page);
    if (shots) await page.screenshot({ path: join(shots, "demo-390.png"), fullPage: true });
  });

  test("dark mode renders", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await askFirstChip(page, 30_000);
    const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bg).toBe("rgb(18, 26, 32)");
    if (shots) await page.screenshot({ path: join(shots, "demo-dark-desktop.png"), fullPage: true });
  });

  test("a bad league is rejected with a clear message", async ({ page }) => {
    await page.goto("/");
    await page.getByLabel("Your question").fill("Who should I start?");
    await page.getByLabel(/League ID or Sleeper username/).fill("1234");
    await page.getByRole("button", { name: "Ask" }).click();
    await expect(page.getByTestId("error")).toContainText("5–25 digits");
    await expect(page.getByTestId("tool-row")).toHaveCount(0);
  });
});

test.describe("production build", { tag: "@prod" }, () => {
  test("ignores DEMO_STUB_AGENT and, without a key, shows the resting message", async ({ page }) => {
    test.skip(live || !!process.env.E2E_BASE_URL, "the server has the key in a live run");
    const csp = watchCsp(page);
    const res = await page.goto("/");
    expect(res?.headers()["content-security-policy"]).toContain("default-src 'self'");
    expect(res?.headers()["content-security-policy"]).not.toContain("unsafe-eval");
    await page.getByRole("group", { name: "Example questions" }).getByRole("button").first().click();
    await expect(page.getByTestId("error")).toHaveText(RESTING);
    await expect(page.getByTestId("tool-row")).toHaveCount(0);
    expect(csp).toEqual([]);
  });

  test("live: first chip → tool rows → answer within 60 s; no horizontal scroll at 390px", async ({ page }) => {
    test.skip(!live, "live E2E needs the demo key (Task 0) and DEMO_E2E_LIVE=1");
    await page.setViewportSize({ width: 390, height: 844 });
    await askFirstChip(page, 60_000);
    await noHorizontalScroll(page);
  });
});
