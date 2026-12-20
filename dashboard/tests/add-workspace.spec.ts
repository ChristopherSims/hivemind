import {expect, test, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5245;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/add-workspace.html`;
const ADD_VALUE = "__add_workspace__";

type CapturedCreate = {method: string; url: string; body: Record<string, unknown> | null; key: string | null};

let harness: ChildProcess | null = null;

async function waitForHarness() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(HARNESS);
      if (response.ok) return;
    } catch { /* not ready */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error("add workspace harness did not start");
}

async function stubCreate(page: Page, options: {
  status?: number;
  error?: {code: string; message: string};
  created?: {project_id: string; title: string; board_id?: string; created?: boolean};
} = {}) {
  const calls: CapturedCreate[] = [];
  await page.route("**/v1/projects", (route: Route) => {
    const request = route.request();
    let body: Record<string, unknown> | null = null;
    try { body = JSON.parse(request.postData() ?? "null") as Record<string, unknown>; }
    catch { body = null; }
    calls.push({method: request.method(), url: request.url(), body,
      key: request.headers()["idempotency-key"] ?? null});
    const status = options.status ?? 200;
    if (status >= 400) {
      void route.fulfill({status, contentType: "application/json",
        body: JSON.stringify({error: options.error ?? {code: "project_title_exists", message: "exists"}})});
      return;
    }
    void route.fulfill({status: 200, contentType: "application/json",
      body: JSON.stringify({data: options.created ?? {
        project_id: "p2", title: "Research lab", board_id: "b2", created: true}})});
  });
  return calls;
}

async function openAddDialog(page: Page, select: ReturnType<Page["getByLabel"]>) {
  await select.selectOption(ADD_VALUE);
  const dialog = page.getByRole("dialog", {name: "Add workspace"});
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("add workspace (isolated harness)", () => {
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

  test("admin menu option opens the dialog, cancel keeps the current workspace", async ({page}) => {
    const calls = await stubCreate(page);
    await page.goto(HARNESS);
    const select = page.getByLabel("Project", {exact: true});
    await expect(select.locator("option")).toHaveText(["Alpha", "+ Add workspace..."]);
    await expect(select).toHaveValue("p1");

    const dialog = await openAddDialog(page, select);
    await expect(dialog.getByLabel("Workspace name")).toBeFocused();
    await expect(select).toHaveValue("p1");
    await expect(dialog.getByRole("button", {name: "Create workspace"})).toBeDisabled();

    await dialog.getByRole("button", {name: "Cancel"}).click();
    await expect(dialog).toBeHidden();
    expect(calls).toHaveLength(0);
    await expect(page.getByTestId("harness-current")).toHaveText("p1");
  });

  test("confirming creates the workspace and switches to it", async ({page}) => {
    const calls = await stubCreate(page);
    await page.goto(HARNESS);
    const select = page.getByLabel("Project", {exact: true});
    const dialog = await openAddDialog(page, select);
    await dialog.getByLabel("Workspace name").fill("  Research lab  ");
    await dialog.getByRole("button", {name: "Create workspace"}).click();

    await expect(dialog).toBeHidden();
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].body).toEqual({title: "Research lab"});
    expect(calls[0].key).toBeTruthy();
    await expect(page.getByTestId("harness-created")).toContainText('"project_id":"p2"');
    await expect(page.getByTestId("harness-current")).toHaveText("p2");
    await expect(page.getByTestId("harness-projects")).toHaveText("Alpha, Research lab");
    await expect(select).toHaveValue("p2");
    await expect(select.locator("option:checked")).toHaveText("Research lab");
  });

  test("server error stays in the dialog with an honest message", async ({page}) => {
    const calls = await stubCreate(page, {
      status: 409,
      error: {code: "project_title_exists", message: "Workspace title already exists"},
    });
    await page.goto(HARNESS);
    const select = page.getByLabel("Project", {exact: true});
    const dialog = await openAddDialog(page, select);
    await dialog.getByLabel("Workspace name").fill("Alpha");
    await dialog.getByRole("button", {name: "Create workspace"}).click();
    await expect(dialog.getByRole("alert")).toHaveText("A workspace with this name already exists.");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Workspace name")).toHaveValue("Alpha");
    await expect(dialog.getByRole("button", {name: "Create workspace"})).toBeEnabled();
    expect(calls).toHaveLength(1);
    await expect(page.getByTestId("harness-current")).toHaveText("p1");
  });

  test("non-admin workspace menu has no add option", async ({page}) => {
    await page.goto(`${HARNESS}?role=human`);
    const select = page.getByLabel("Project", {exact: true});
    await expect(select.locator("option")).toHaveText(["Alpha"]);
  });

  test("mobile workspace menu exposes the add option and dialog", async ({page}) => {
    await page.setViewportSize({width: 390, height: 844});
    await stubCreate(page);
    await page.goto(`${HARNESS}?mobile=1`);
    await page.getByRole("button", {name: "More shell actions"}).click();
    const select = page.getByLabel("Project", {exact: true});
    await expect(select).toBeVisible();
    const dialog = await openAddDialog(page, select);
    await expect(dialog.getByLabel("Workspace name")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
