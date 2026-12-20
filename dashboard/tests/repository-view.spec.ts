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
  await page.waitForURL(/\/projects\/[^/]+/);
  await expect(page.locator("header .connection")).toHaveText("Live");
}

async function waitForReadState(page: Page) {
  const facts = page.getByTestId("git-facts");
  const uninitialized = page.getByTestId("git-uninitialized");
  const failed = page.getByTestId("git-error");
  await expect.poll(async () =>
    (await facts.count()) + (await uninitialized.count()) + (await failed.count()),
  {timeout: 10_000}).toBeGreaterThan(0);
  if (await facts.count()) return "ready";
  if (await uninitialized.count()) return "uninitialized";
  return "failed";
}

async function layoutAt(page: Page, width: number, height: number) {
  await page.setViewportSize({width, height});
  await expect.poll(async () => page.evaluate(() => {
    const surface = document.querySelector(".git-surface") as HTMLElement | null;
    const workspace = document.querySelector("main.workspace") as HTMLElement | null;
    if (!surface || !workspace) return Number.MAX_SAFE_INTEGER;
    return Math.abs(surface.getBoundingClientRect().width - workspace.getBoundingClientRect().width);
  })).toBeLessThanOrEqual(2);
  return page.evaluate(() => {
    const surface = document.querySelector(".git-surface") as HTMLElement;
    const style = getComputedStyle(surface);
    return {
      documentOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      surfaceOverflow: surface.scrollWidth - surface.clientWidth,
      overflowY: style.overflowY,
      width: surface.getBoundingClientRect().width,
      workspaceWidth: (document.querySelector("main.workspace") as HTMLElement)
        .getBoundingClientRect().width,
    };
  });
}

test("the repository tab stays a project view and renders its own panel", async ({page}) => {
  await page.setViewportSize({width: 1280, height: 900});
  const gitWrites: string[] = [];
  page.on("request", request => {
    if (request.url().includes("/git") && request.method() !== "GET") {
      gitWrites.push(`${request.method()} ${request.url()}`);
    }
  });
  await signIn(page);
  const project = page.url().match(/projects\/([^/]+)/)?.[1];
  expect(project).toBeTruthy();

  await openTab(page, "Repository");

  await expect(page).toHaveURL(new RegExp(`/projects/${project}/repository`));
  // The regression's fingerprint: the view replaced by a shell-level error banner.
  await expect(page.getByText(/404: not found/)).toHaveCount(0);
  await expect(page.getByText(/agents\/repository/)).toHaveCount(0);
  // The panel owns its state, including "not a repository yet".
  const surface = page.locator(".git-surface");
  await expect(surface).toBeVisible({timeout: 10_000});
  await expect(surface.locator("h1")).toHaveText("Repository");
  await expect(page.getByTestId("git-readonly")).toHaveText("Read-only");
  await expect(surface).toContainText("No init, commit, merge, delete or push actions.");

  const state = await waitForReadState(page);
  if (state === "uninitialized") {
    await expect(page.getByTestId("git-uninitialized")).toContainText("no repository yet");
    await expect(page.getByTestId("git-uninitialized"))
      .toContainText("no branch, history or audit trail");
    await expect(page.getByTestId("git-facts")).toHaveCount(0);
  } else if (state === "failed") {
    await expect(page.getByTestId("git-error")).toContainText("could not be read");
    await expect(page.getByTestId("git-facts")).toHaveCount(0);
  } else {
    await expect(page.getByTestId("git-facts")).toBeVisible();
    await expect(page.getByTestId("git-graph")).toBeVisible();
    await expect(page.getByTestId("git-dock")).toBeVisible();
    await expect(page.getByTestId("git-filter")).toBeVisible();
  }

  // Read-only surface: no init/commit/merge/push/delete action buttons and no git writes.
  const writeButtons = await surface.locator("button").evaluateAll(nodes =>
    nodes.filter(node => !node.hasAttribute("data-marker"))
      .map(node => (node.textContent ?? "").trim())
      .filter(text => /^(Initialize|Commit|Merge|Push|Delete)\b/i.test(text)));
  expect(writeButtons).toEqual([]);
  expect(gitWrites).toEqual([]);
});

test("repository layout fills the workspace and stays overflow-free at desktop and phone widths", async ({page}) => {
  await page.setViewportSize({width: 1280, height: 900});
  await signIn(page);
  const project = page.url().match(/projects\/([^/]+)/)?.[1];
  expect(project).toBeTruthy();
  await openTab(page, "Repository");
  await expect(page.locator(".git-surface")).toBeVisible({timeout: 10_000});
  await waitForReadState(page);

  const desktop = await layoutAt(page, 1280, 900);
  expect(desktop.documentOverflow).toBeLessThanOrEqual(1);
  expect(desktop.surfaceOverflow).toBeLessThanOrEqual(1);
  expect(desktop.overflowY).toBe("auto");

  const phone = await layoutAt(page, 390, 844);
  expect(phone.documentOverflow).toBeLessThanOrEqual(1);
  expect(phone.surfaceOverflow).toBeLessThanOrEqual(1);
  expect(phone.overflowY).toBe("clip");
  await expect(page.locator(".git-surface h1")).toBeVisible();
});

test("a reload of the repository URL is the shell, not a JSON 404", async ({page}) => {
  await page.setViewportSize({width: 1280, height: 900});
  await signIn(page);
  const project = page.url().match(/projects\/([^/]+)/)?.[1];
  const response = await page.goto(`/projects/${project}/repository`);
  expect(response?.status()).toBe(200);
  expect(response?.headers()["content-type"]).toContain("text/html");
  // And it boots into the repository view rather than falling back to the board.
  const surface = page.locator(".git-surface");
  await expect(surface).toBeVisible({timeout: 10_000});
  await expect(surface.locator("h1")).toHaveText("Repository");
  await waitForReadState(page);
});
