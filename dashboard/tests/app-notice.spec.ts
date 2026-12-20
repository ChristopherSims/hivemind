import {test, expect, type Page} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";

/*
 * The shell's error notice.
 *
 * These run against the real fixture app, like the other app-level specs here: the failure
 * is injected at the network (one endpoint refuses) but the path from "the read failed" to
 * "the reader is told" is the product's own. That path used to end inside the workspace
 * pane, which meant a failure raised while looking elsewhere was invisible.
 */

function fixture() {
  return JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
}

async function login(page: Page, token = fixture().token) {
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.getByRole("heading", {name: "A shared view of the work."})).toBeVisible();
}

/** Make the timeline's next read fail, without touching anything else. */
async function refuseTimeline(page: Page) {
  const refuse = async (route: import("@playwright/test").Route) =>
    route.fulfill({status: 500, json: {error: {message: "The timeline could not be read.",
      code: "timeline_unavailable"}}});
  await page.route("**/v1/boards/*/posts*", refuse);
  await page.route("**/v1/projects/*/conversations*", refuse);
}

async function triggerRead(page: Page) {
  // The search submit re-reads the current view; a refused read is what the reader has to
  // be told about.
  await page.locator("main").getByRole("button", {name: "Search", exact: true}).click();
}

test.describe("shell error notice", () => {
  test("a failed read is announced at shell level, outside the pane", async ({page}) => {
    await login(page);
    await refuseTimeline(page);
    await triggerRead(page);

    const notice = page.getByTestId("app-notice");
    await expect(notice).toBeVisible();
    await expect(notice).toHaveAttribute("role", "alert");
    // Outside every tab panel: a failure from a surface the reader is not looking at still
    // has to reach them, so the notice lives under the header, not inside the workspace.
    expect(await notice.evaluate(node => !!node.closest("[role='tabpanel'], main, aside")))
      .toBe(false);
  });

  test("the notice can be dismissed and stays dismissed", async ({page}) => {
    await login(page);
    await refuseTimeline(page);
    await triggerRead(page);
    const notice = page.getByTestId("app-notice");
    await expect(notice).toBeVisible();
    await page.getByRole("button", {name: "Dismiss this error"}).click();
    await expect(notice).toHaveCount(0);
    // Nothing re-renders it from stale state.
    await page.waitForTimeout(300);
    await expect(page.getByTestId("app-notice")).toHaveCount(0);
  });
});
