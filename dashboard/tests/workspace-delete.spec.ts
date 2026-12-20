import {expect, test, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {openTab} from "./nav";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5228;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/workspace-delete.html`;
const LIST_ROUTE = "**/v1/projects";
const DELETE_ROUTE = "**/v1/projects/*";
const TITLE = "Example workspace";
const CONFIRM_LABEL = "Type the workspace title to confirm";

type CapturedDelete = {method: string; url: string; body: Record<string, unknown> | null};

let harness: ChildProcess | null = null;

async function stub(page: Page, options: {
  projects?: {id: string; title: string}[];
  deleteStatus?: number;
  deleteError?: {code: string; message: string};
  callerRemoved?: boolean;
} = {}) {
  let projects = options.projects ?? [
    {id: "proj-1", title: TITLE},
    {id: "proj-2", title: "Remaining workspace"},
  ];
  const listCalls: string[] = [];
  const deletes: CapturedDelete[] = [];
  await page.route(LIST_ROUTE, (route: Route) => {
    listCalls.push(route.request().url());
    void route.fulfill({status: 200, contentType: "application/json",
      body: JSON.stringify({data: projects})});
  });
  await page.route(DELETE_ROUTE, (route: Route) => {
    const request = route.request();
    let body: Record<string, unknown> | null = null;
    try { body = JSON.parse(request.postData() ?? "null") as Record<string, unknown>; }
    catch { body = null; }
    deletes.push({method: request.method(), url: request.url(), body});
    if (request.method() !== "DELETE") {
      void route.fulfill({status: 404, contentType: "application/json",
        body: JSON.stringify({error: {code: "not_found", message: "Not found"}})});
      return;
    }
    const status = options.deleteStatus ?? 200;
    if (status >= 400) {
      void route.fulfill({status, contentType: "application/json",
        body: JSON.stringify({error: options.deleteError ?? {
          code: "last_project_requires_reinit", message: "last project requires re-init"}})});
      return;
    }
    projects = projects.filter(item => item.id !== "proj-1");
    void route.fulfill({status: 200, contentType: "application/json",
      body: JSON.stringify({data: {deleted: true, project_id: "proj-1", title: TITLE,
        caller_removed: options.callerRemoved === true, wiped: {resources: 3, principals: 2}}})});
  });
  return {listCalls, deletes};
}

async function openDialog(page: Page) {
  await page.getByRole("button", {name: "Delete workspace...", exact: true}).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("workspace delete (isolated harness)", () => {
  test.beforeAll(async () => {
    harness = spawn(process.execPath,
      ["node_modules/vite/bin/vite.js", "--port", String(HARNESS_PORT), "--strictPort",
        "--host", "127.0.0.1"], {cwd: DASHBOARD, stdio: "ignore"});
    await waitForHarness();
  });

  test.afterAll(() => {
    harness?.kill();
    harness = null;
  });

  test("the danger zone explains what is wiped and needs the exact title to enable delete", async ({page}) => {
    const {deletes} = await stub(page);
    await page.setViewportSize({width: 1280, height: 900});
    await page.goto(HARNESS);
    const section = page.locator(".wf-del");
    await expect(section).toBeVisible();
    await expect(section.getByRole("heading", {name: "Delete workspace"})).toBeVisible();
    await expect(section).toContainText(/last workspace cannot be deleted/);
    await expect(section).toContainText(/Re-initialize the data directory/);

    const dialog = await openDialog(page);
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    const labelledBy = await dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    const dialogTitle = dialog.getByRole("heading", {name: new RegExp(TITLE)});
    await expect(dialogTitle).toBeVisible();
    await expect(dialogTitle).toHaveAttribute("id", labelledBy!);
    const dialogBox = await dialog.boundingBox();
    expect(dialogBox).not.toBeNull();
    expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
    for (const word of ["agents", "runs", "leases", "posts", "tasks", "memories", "principals",
      "board reads", "mirrors and provider imports", "activity-stream", "message-push", "graph rows"]) {
      await expect(dialog).toContainText(new RegExp(word, "i"));
    }
    await expect(dialog).toContainText(/search\/index rows/i);
    await expect(dialog).toContainText(/Retained: audit history, the projection journal \(titles and ids\) and telemetry/);
    await expect(dialog).not.toContainText(/permanently wipes every record/i);
    await expect(dialog.getByTestId("wf-del-expected-title")).toHaveText(TITLE);

    const confirm = dialog.getByRole("button", {name: "Delete workspace", exact: true});
    await expect(confirm).toBeDisabled();
    const input = dialog.getByLabel(CONFIRM_LABEL, {exact: true});
    await input.fill("Example");
    await expect(confirm).toBeDisabled();
    await input.fill("example workspace");
    await expect(confirm).toBeDisabled();
    await input.fill(`${TITLE} `);
    // Comparison is exact: trailing or leading whitespace never enables delete.
    await expect(confirm).toBeDisabled();
    await input.fill(` ${TITLE}`);
    await expect(confirm).toBeDisabled();
    await input.fill(`${TITLE}!`);
    await expect(confirm).toBeDisabled();
    await input.fill(TITLE);
    await expect(confirm).toBeEnabled();
    expect(deletes).toHaveLength(0);
  });

  test("Cancel, Escape and scrim close without sending a DELETE and reset the dialog", async ({page}) => {
    const {deletes} = await stub(page);
    await page.goto(HARNESS);

    let dialog = await openDialog(page);
    await dialog.getByLabel(CONFIRM_LABEL, {exact: true}).fill("partial");
    await dialog.getByRole("button", {name: "Cancel", exact: true}).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(deletes).toHaveLength(0);

    dialog = await openDialog(page);
    await expect(dialog.getByLabel(CONFIRM_LABEL, {exact: true})).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(deletes).toHaveLength(0);

    dialog = await openDialog(page);
    await expect(dialog).toBeVisible();
    await page.locator(".wf-del-backdrop").click({position: {x: 5, y: 5}});
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(deletes).toHaveLength(0);
  });

  test("confirm sends the DELETE body and reloads projects on success", async ({page}) => {
    const {deletes, listCalls} = await stub(page);
    await page.goto(HARNESS);
    await expect(page.getByTestId("harness-projects")).toHaveText(`${TITLE}, Remaining workspace`);
    const initialListCalls = listCalls.length;

    const dialog = await openDialog(page);
    await dialog.getByLabel(CONFIRM_LABEL, {exact: true}).fill(TITLE);
    await dialog.getByRole("button", {name: "Delete workspace", exact: true}).click();

    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(deletes).toHaveLength(1);
    expect(deletes[0].method).toBe("DELETE");
    expect(new URL(deletes[0].url).pathname).toBe("/v1/projects/proj-1");
    expect(deletes[0].body).toEqual({confirm: true, expected_title: TITLE});

    await expect(page.getByTestId("harness-deleted")).toHaveAttribute("data-deleted", "yes");
    await expect(page.getByTestId("harness-reloads")).toHaveAttribute("data-reloads", "1");
    expect(listCalls.length).toBeGreaterThan(initialListCalls);
    await expect(page.getByTestId("harness-projects")).toHaveText("Remaining workspace");
  });

  test("caller_removed shows the signed-out notice, keeps the dialog and skips the projects refetch", async ({page}) => {
    const {deletes, listCalls} = await stub(page, {callerRemoved: true});
    await page.goto(HARNESS);
    await expect(page.getByTestId("harness-projects")).toHaveText(`${TITLE}, Remaining workspace`);
    const initialListCalls = listCalls.length;

    const dialog = await openDialog(page);
    await dialog.getByLabel(CONFIRM_LABEL, {exact: true}).fill(TITLE);
    await dialog.getByRole("button", {name: "Delete workspace", exact: true}).click();

    expect(deletes).toHaveLength(1);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", {name: "Workspace deleted", exact: true})).toBeVisible();
    await expect(dialog.getByTestId("wf-del-signed-out")).toHaveText(
      "Workspace deleted. Your credential belonged to it, so sign in again with another workspace's credential.");
    await expect(dialog.getByRole("button", {name: "Go to sign in", exact: true})).toBeVisible();
    await expect(dialog.getByRole("button", {name: "Delete workspace", exact: true})).toHaveCount(0);
    await expect(dialog.getByRole("button", {name: "Cancel", exact: true})).toHaveCount(0);

    // The parent callback must not run: no projects refetch, no deletion/reload counters.
    await page.waitForTimeout(250);
    expect(listCalls.length).toBe(initialListCalls);
    await expect(page.getByTestId("harness-deleted")).toHaveAttribute("data-deleted", "no");
    await expect(page.getByTestId("harness-reloads")).toHaveAttribute("data-reloads", "0");
    await expect(page.getByTestId("harness-projects")).toHaveText(`${TITLE}, Remaining workspace`);

    // The signed-out notice cannot be dismissed by Escape or the scrim.
    await page.keyboard.press("Escape");
    await page.locator(".wf-del-backdrop").click({position: {x: 5, y: 5}});
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("wf-del-signed-out")).toBeVisible();
  });

  test("an undefined or empty workspace title keeps the trigger disabled and shows loading copy", async ({page}) => {
    const {deletes} = await stub(page);
    await page.goto(`${HARNESS}?notitle=1`);
    const section = page.locator(".wf-del");
    await expect(section).toBeVisible();
    const trigger = section.getByRole("button", {name: "Delete workspace...", exact: true});
    await expect(trigger).toBeDisabled();
    await expect(section.getByTestId("wf-del-loading")).toHaveText("Loading workspace details...");
    await trigger.click({force: true});
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await page.goto(`${HARNESS}?title=`);
    await expect(section.getByTestId("wf-del-loading")).toHaveText("Loading workspace details...");
    await expect(section.getByRole("button", {name: "Delete workspace...", exact: true})).toBeDisabled();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(deletes).toHaveLength(0);
  });

  test("a 409 last_project_requires_reinit shows the guard alert and keeps the dialog open", async ({page}) => {
    const {deletes} = await stub(page, {deleteStatus: 409,
      deleteError: {code: "last_project_requires_reinit", message: "last project requires re-init"}});
    await page.goto(HARNESS);

    const dialog = await openDialog(page);
    await dialog.getByLabel(CONFIRM_LABEL, {exact: true}).fill(TITLE);
    await dialog.getByRole("button", {name: "Delete workspace", exact: true}).click();

    const alert = dialog.getByRole("alert");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/last workspace cannot be deleted/);
    await expect(alert).toContainText(/Re-initialize the data directory/);
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId("harness-deleted")).toHaveAttribute("data-deleted", "no");
    await expect(page.getByTestId("harness-reloads")).toHaveAttribute("data-reloads", "0");
    expect(deletes).toHaveLength(1);
  });

  test("another API error surfaces its message and code without closing", async ({page}) => {
    await stub(page, {deleteStatus: 409,
      deleteError: {code: "project_title_mismatch", message: "The workspace title changed."}});
    await page.goto(HARNESS);

    const dialog = await openDialog(page);
    await dialog.getByLabel(CONFIRM_LABEL, {exact: true}).fill(TITLE);
    await dialog.getByRole("button", {name: "Delete workspace", exact: true}).click();
    const alert = dialog.getByRole("alert");
    await expect(alert).toContainText("The workspace title changed.");
    await expect(alert).toContainText("project_title_mismatch");
    await expect(dialog).toBeVisible();
  });

  test("a single workspace disables the trigger and shows the guard copy", async ({page}) => {
    await stub(page, {projects: [{id: "proj-1", title: TITLE}]});
    await page.goto(`${HARNESS}?projects=1`);
    const section = page.locator(".wf-del");
    await expect(section).toBeVisible();
    await expect(section.getByRole("heading", {name: "Delete workspace"})).toBeVisible();
    await expect(section.getByRole("button", {name: "Delete workspace...", exact: true})).toBeDisabled();
    await expect(section).toContainText(/last workspace cannot be deleted/);
    await expect(section).toContainText(/Re-initialize the data directory/);
  });

  test("a human operator sees the danger zone with the admin guard and cannot open the dialog", async ({page}) => {
    const {deletes} = await stub(page);
    await page.goto(`${HARNESS}?role=human`);
    const section = page.locator(".wf-del");
    await expect(section).toBeVisible();
    await expect(section).toContainText("Deleting a workspace requires an administrator credential.");
    await expect(section.getByRole("heading", {name: "Delete workspace"})).toBeVisible();
    const trigger = section.getByRole("button", {name: "Delete workspace...", exact: true});
    await expect(trigger).toBeDisabled();
    await trigger.click({force: true});
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(deletes).toHaveLength(0);
  });

  test("an observer sees no danger zone", async ({page}) => {
    await stub(page);
    await page.goto(`${HARNESS}?role=observer`);
    await expect(page.locator(".wf-del")).toHaveCount(0);
  });

  test("the dialog fits a phone viewport without horizontal overflow", async ({page}) => {
    await stub(page);
    await page.setViewportSize({width: 390, height: 844});
    await page.goto(HARNESS);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    const dialog = await openDialog(page);
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  });
});

test.describe("administration (browser fixture)", () => {
  test("the danger zone is visible and disabled for the single fixture workspace", async ({page}) => {
    const fixture = JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
    await page.setViewportSize({width: 1280, height: 900});
    await page.goto("/");
    await page.getByLabel("Local human credential").fill(fixture.token);
    await page.getByRole("button", {name: "Open workspace"}).click();
    await expect(page.locator("header .connection")).toHaveText("Live");
    await openTab(page, "Administration");
    await expect(page.locator(".admin-workspace")).toBeVisible();
    const section = page.locator(".wf-del");
    await expect(section).toBeVisible();
    await expect(section.getByRole("heading", {name: "Delete workspace"})).toBeVisible();
    await expect(section.getByRole("button", {name: "Delete workspace...", exact: true})).toBeDisabled();
    await expect(section).toContainText(/last workspace cannot be deleted/);
    await expect(section).toContainText(/Re-initialize the data directory/);
    await page.setViewportSize({width: 390, height: 844});
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  });
});

async function waitForHarness() {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const response = await fetch(HARNESS);
      if (response.ok) return;
    } catch {
      // Server still starting.
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`Harness server did not start at ${HARNESS}`);
}
