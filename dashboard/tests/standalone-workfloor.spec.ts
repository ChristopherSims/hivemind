import {expect, test, type Page, type Request} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";

/**
 * Standalone Workfloor page (`/workfloor/{project_id}`): the Neon floor without any shell
 * chrome, still authenticated through the normal session handshake, refreshing on its own
 * interval because it owns no stream.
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

test("standalone Workfloor renders without the shell and keeps refreshing", async ({page}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({width: 1280, height: 900});
  await signIn(page);
  const project = page.url().match(/projects\/([^/]+)/)?.[1];
  expect(project).toBeTruthy();

  const studioRequests: string[] = [];
  page.on("request", (request: Request) => {
    if (/\/v1\/projects\/[^/]+\/agent-studio(?:\?|$)/.test(request.url())) {
      studioRequests.push(request.url());
    }
  });

  const response = await page.goto(`/workfloor/${project}`);
  expect(response?.status()).toBe(200);

  const floor = page.locator('.workfloor[data-wf-theme="neon"]');
  await expect(floor).toBeVisible({timeout: 15_000});
  await expect(page.locator(".wf-neon")).toBeVisible();

  // No shell: no header brand block, no tabs, no roster sidebar.
  await expect(page.locator("header .brand-block")).toHaveCount(0);
  await expect(page.locator(".tabs")).toHaveCount(0);
  await expect(page.locator("#agent-roster")).toHaveCount(0);

  const title = page.locator(".workfloor .hud h1");
  await expect(title).toBeVisible();
  await expect(title).toContainText("HIVEMIND");
  await expect(title).toContainText("WORKFLOOR");

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // The floor bumps refreshVersion every 4s, so the studio projection is requested again.
  await expect.poll(() => studioRequests.length, {timeout: 9_000}).toBeGreaterThan(0);
  const before = studioRequests.length;
  await expect.poll(() => studioRequests.length, {timeout: 9_000}).toBeGreaterThan(before);

  // Reloading the standalone URL boots the page again, still without the shell.
  await page.reload();
  await expect(page.locator('.workfloor[data-wf-theme="neon"]')).toBeVisible({timeout: 15_000});
  await expect(page.locator(".wf-neon")).toBeVisible();
  await expect(page.locator("header .brand-block")).toHaveCount(0);
  await expect(page.locator(".tabs")).toHaveCount(0);
  await expect(page.locator("#agent-roster")).toHaveCount(0);
});

test("the header Workfloor button opens the full view and Overview returns to the overview", async ({page}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({width: 1280, height: 900});
  await signIn(page);
  const project = page.url().match(/projects\/([^/]+)/)?.[1];
  expect(project).toBeTruthy();
  await expect(page.getByRole("heading", {name: "A shared view of the work."})).toBeVisible();

  // Top-bar Workfloor button (visible text "Workfloor", aria-label "Workfloor full view")
  // switches to the standalone full view with no shell chrome.
  const fullView = page.getByRole("button", {name: "Workfloor full view"});
  await expect(fullView).toBeVisible();
  await expect(fullView).toContainText("Workfloor");
  await expect(page.locator(".tabs").getByRole("button", {name: "Workfloor", exact: true}))
    .toHaveCount(0);
  const pixel = fullView.locator(".wf-pixel-icon");
  await expect(pixel).toBeVisible();
  await expect(pixel).toHaveAttribute("shape-rendering", "crispEdges");
  await fullView.click();
  await expect(page).toHaveURL(new RegExp(`/workfloor/${project}$`));
  await expect(page.locator('.workfloor[data-wf-theme="neon"]')).toBeVisible({timeout: 15_000});
  await expect(page.locator("header .brand-block")).toHaveCount(0);
  await expect(page.locator(".tabs")).toHaveCount(0);
  await expect(page.locator("#agent-roster")).toHaveCount(0);

  // The same top-bar toggle now reads Overview and returns to the main website overview.
  const overview = page.getByRole("link", {name: "Overview"});
  await expect(overview).toBeVisible();
  await expect(overview).toHaveAttribute("href", `/projects/${project}/board`);
  await overview.click();
  await expect(page).toHaveURL(new RegExp(`/projects/${project}/board`));
  await expect(page.locator("header .brand-block")).toBeVisible();
  await expect(page.locator(".tabs")).toBeVisible();
  await expect(page.getByRole("heading", {name: "A shared view of the work."})).toBeVisible();
  await expect(page.getByRole("button", {name: "Workfloor full view"})).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
