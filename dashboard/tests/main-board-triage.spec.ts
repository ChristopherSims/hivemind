import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5239;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/main-board.html`;
let harness: ChildProcess | null = null;

type RequestRecord = {method: string; path: string; body: unknown};

async function stub(page: Page): Promise<{requests: RequestRecord[]; unexpected: RequestRecord[]}> {
  const requests: RequestRecord[] = [];
  const unexpected: RequestRecord[] = [];
  await page.route("**/v1/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/v1\//, "");
    let body: unknown = null;
    try { body = request.postDataJSON(); } catch { body = null; }
    const record = {method: request.method(), path, body};
    requests.push(record);
    if (request.method() === "POST" && /^projects\/[^/]+\/intake:draft$/.test(path)) {
      const payload = body as {source?: {kind?: string; id?: string; revision?: number}};
      return ok(route, {
        source: payload.source,
        draft: {
          title: "Drafted from post", description: "Post details",
          suggested_priority: "medium", required_capabilities: ["triage"],
          note: "Draft only. No task was created.",
        },
      });
    }
    if (request.method() === "POST" && /^projects\/[^/]+\/intake:create-task$/.test(path)) {
      return ok(route, {id: "task_intake_1"});
    }
    unexpected.push(record);
    return route.fulfill({
      status: 599, contentType: "application/json",
      body: JSON.stringify({error: {code: "unexpected", message: `unexpected call ${path}`, retryable: false}}),
    });
  });
  return {requests, unexpected};
}

async function ok(route: Route, data: unknown) {
  await route.fulfill({status: 200, contentType: "application/json", body: JSON.stringify({data})});
}

test.describe("main board triage wiring (isolated harness)", () => {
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

  test("operator opens intake from a board post and creates the task with the exact source", async ({page}) => {
    const api = await stub(page);
    await page.goto(HARNESS);
    const trigger = page.getByTestId("post-triage");
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveText("Triage to task");
    await expect(trigger).toHaveAttribute("title", "Create a proposed task from this post");
    await trigger.click();
    await expect(page.getByTestId("intake-title")).toHaveValue("Drafted from post");
    const draft = api.requests.find(request => request.path === "projects/proj-1/intake:draft");
    expect(draft).toEqual({
      method: "POST", path: "projects/proj-1/intake:draft",
      body: {source: {kind: "board_post", id: "post_1", revision: 3}},
    });
    await page.getByTestId("intake-submit").click();
    await expect(page.getByTestId("intake-created")).toContainText("task_intake_1");
    await expect(page.getByTestId("intake-created")).toContainText("Task queued; nothing was dispatched.");
    const create = api.requests.find(request => request.path === "projects/proj-1/intake:create-task");
    expect(create).toEqual({
      method: "POST", path: "projects/proj-1/intake:create-task",
      body: {
        source: {kind: "board_post", id: "post_1", revision: 3},
        expected_source_revision: 3,
        title: "Drafted from post",
        description: "Post details",
        priority: "medium",
        scope_ids: [],
        required_capabilities: ["triage"],
      },
    });
    expect(api.unexpected).toEqual([]);
  });

  test("triage is visible for admin", async ({page}) => {
    const api = await stub(page);
    await page.goto(`${HARNESS}?role=admin`);
    await expect(page.getByTestId("post-triage")).toBeVisible();
    expect(api.unexpected).toEqual([]);
  });

  for (const role of ["observer", "agent"]) {
    test(`triage is hidden for ${role}`, async ({page}) => {
      const api = await stub(page);
      await page.goto(`${HARNESS}?role=${role}`);
      await expect(page.getByTestId("main-board")).toBeVisible();
      await expect(page.getByTestId("post-triage")).toHaveCount(0);
      await page.waitForTimeout(100);
      expect(api.requests).toEqual([]);
      expect(api.unexpected).toEqual([]);
    });
  }

  test("closes the intake drawer when the project changes without refetching the draft", async ({page}) => {
    const api = await stub(page);
    await page.goto(HARNESS);
    await page.getByTestId("post-triage").click();
    await expect(page.getByTestId("intake-title")).toHaveValue("Drafted from post");
    // The modal overlay blocks pointer input; simulate a shell-level project switch.
    await page.getByTestId("harness-switch-project").evaluate((el: HTMLElement) => el.click());
    await expect(page.getByTestId("harness-scope")).toContainText("proj-2");
    await expect(page.getByTestId("intake-drawer")).toHaveCount(0);
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0].path).toBe("projects/proj-1/intake:draft");
    expect(api.unexpected).toEqual([]);
  });
});

async function waitForHarness() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(HARNESS);
      if (response.ok) return;
    } catch { /* not ready */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error("main board harness did not start");
}
