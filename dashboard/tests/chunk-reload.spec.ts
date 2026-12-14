import {expect, test, type Page} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";

/**
 * A rebuild replaces every hashed chunk name, so a page opened before the rebuild asks for
 * files that no longer exist and the view dies with "Failed to fetch dynamically imported
 * module" -- a network-shaped message for what is really a stale shell. Vite fires
 * `vite:preloadError` in that case; one reload picks up the shell that names the current
 * chunks.
 *
 * These tests dispatch the event rather than deleting files from the server's dist: the
 * handler is what this code owns, and a test that rebuilds mid-run would be testing vite.
 */
function fixture() {
  return JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
}

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(fixture().token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
}

test("a vanished chunk reloads the page once instead of dead-ending the view", async ({page}) => {
  await signIn(page);
  const reload = page.waitForEvent("load", {timeout: 10_000});
  await page.evaluate(() => window.dispatchEvent(new Event("vite:preloadError")));
  await reload;
  // The reload lands on the shell as it is now, and the workspace comes back.
  await expect(page.locator("header .connection")).toHaveText("Live");
  await expect(page.locator(".composer-add")).toHaveCount(1);
});

test("a second failure inside the window does not reload again", async ({page}) => {
  await signIn(page);
  let reload = page.waitForEvent("load", {timeout: 10_000});
  await page.evaluate(() => window.dispatchEvent(new Event("vite:preloadError")));
  await reload;
  await page.waitForLoadState("load");

  // A genuinely broken build would otherwise reload forever, trading a readable error for a
  // flickering page: the guard allows one reload per 30s. Asserted by document identity rather
  // than by counting navigation events -- a reload wipes this marker, nothing else does.
  await page.evaluate(() => { (window as unknown as {__survived: number}).__survived = 1; });
  await page.evaluate(() => window.dispatchEvent(new Event("vite:preloadError")));
  await page.waitForTimeout(1_500);
  expect(await page.evaluate(() => (window as unknown as {__survived?: number}).__survived)).toBe(1);
});
