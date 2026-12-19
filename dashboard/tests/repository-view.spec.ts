import {expect, test, type Page} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {openTab} from "./nav";

/**
 * The Repository tab used to break the whole panel: `repository` was missing from
 * `PROJECT_VIEWS`, so `viewPath()` treated it as an agent id, the app navigated to
 * `/projects/{id}/agents/repository` and fetched `/v1/agents/repository/conversation`, and the
 * 404 replaced the view with "Error: 404: not found".
 *
 * Two halves of the same contract: the tab is a project view (its URL says so), and the panel
 * that renders is the repository panel in whatever state the repo is actually in -- a missing
 * or uninitialised repo is its own labelled state, not a shell-level failure.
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

test("the repository tab stays a project view and renders its own panel", async ({page}) => {
  await signIn(page);
  const project = page.url().match(/projects\/([^/]+)/)?.[1];
  expect(project).toBeTruthy();

  await openTab(page, "Repository");

  await expect(page).toHaveURL(new RegExp(`/projects/${project}/repository`));
  // The regression's fingerprint: the view replaced by a shell-level error banner.
  await expect(page.getByText(/404: not found/)).toHaveCount(0);
  await expect(page.getByText(/agents\/repository/)).toHaveCount(0);
  // The panel owns its state, including "not a repository yet".
  await expect(page.locator(".git-surface")).toBeVisible({timeout: 10_000});
});

test("a reload of the repository URL is the shell, not a JSON 404", async ({page}) => {
  await signIn(page);
  const project = page.url().match(/projects\/([^/]+)/)?.[1];
  const response = await page.goto(`/projects/${project}/repository`);
  expect(response?.status()).toBe(200);
  expect(response?.headers()["content-type"]).toContain("text/html");
  // And it boots into the repository view rather than falling back to the board.
  await expect(page.locator(".git-surface")).toBeVisible({timeout: 10_000});
});
