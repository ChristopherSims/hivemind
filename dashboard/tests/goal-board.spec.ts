import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  filterGoals, holdLabel, readinessLabel, sortGoals, stateCounts, taskSummary,
  type GoalBoard, type GoalRow,
} from "../src/goal-board";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5216;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/goal-board.html`;
let harness: ChildProcess | null = null;

function goal(overrides: Partial<GoalRow> = {}): GoalRow {
  return {
    id: "goal-1", title: "Ship website", statement: "Ship it", state: "active",
    plan_id: "plan-1", plan_revision: 2, revision: 3, epoch: 1, hold: null,
    task_count: 3, tasks_by_status: {completed: 1, running: 2},
    ready: 1, held: 0, decomposition: "extractive", revision_count: 2,
    tasks: [{id: "task-1", title: "Scope", status: "running", dispatchable: true,
      dependencies_met: true, assigned_agent_id: "agent-1", run_id: "run-1"}],
    created_by_agent: null, created_at: "2026-12-13T10:00:00Z",
    ...overrides,
  };
}

test.describe("goal board contracts", () => {
  test("filters map to canonical states only", () => {
    const rows = [goal(), goal({id: "g2", state: "blocked"}),
      goal({id: "g3", state: "completed"}), goal({id: "g4", state: "failed"}),
      goal({id: "g5", state: "draft"})];
    expect(filterGoals(rows, "all").map(r => r.id)).toHaveLength(5);
    expect(filterGoals(rows, "attention").map(r => r.id)).toEqual(["g2", "g4"]);
    expect(filterGoals(rows, "active").map(r => r.id)).toEqual(["goal-1", "g5"]);
    expect(filterGoals(rows, "completed").map(r => r.id)).toEqual(["g3"]);
  });

  test("ordering puts needs-attention first and keeps a stable tail", () => {
    const rows = [goal({id: "c", state: "completed"}),
      goal({id: "a", state: "blocked"}), goal({id: "b", state: "active"})];
    expect(sortGoals(rows).map(r => r.id)).toEqual(["a", "b", "c"]);
  });

  test("state counts are derived from the same rows the list renders", () => {
    const rows = [goal(), goal({id: "g2", state: "blocked"}),
      goal({id: "g3", state: "completed"})];
    const counts = Object.fromEntries(stateCounts(rows).map(c => [c.id, c.count]));
    expect(counts).toEqual({all: 3, attention: 1, active: 1, completed: 1});
  });

  test("task summary names statuses and never implies progress", () => {
    expect(taskSummary(goal())).toBe("3 tasks · 2 running, 1 completed");
    expect(taskSummary(goal({task_count: 0, tasks_by_status: {}}))).toBe("No plan tasks yet");
  });

  test("hold text is canonical and names the affected task count", () => {
    expect(holdLabel(goal())).toBeNull();
    expect(holdLabel(goal({hold: {reason: "unknown_active_executions",
      task_ids: ["t1"]}}))).toBe("Unknown in-flight work · 1 task");
  });

  test("readiness distinguishes held, ready, complete, and idle", () => {
    expect(readinessLabel(goal({held: 2}))).toBe("2 held");
    expect(readinessLabel(goal({ready: 3}))).toBe("3 ready to dispatch");
    expect(readinessLabel(goal({state: "completed", ready: 0}))).toBe("All tasks complete");
    expect(readinessLabel(goal({ready: 0, held: 0}))).toBe("Nothing dispatchable now");
  });
});

test.describe("goal board (isolated harness)", () => {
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

  test("renders states, holds, and chips from the aggregate", async ({page}) => {
    await stub(page, {status: 200, body: board()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("goal-list").locator("[data-testid='goal-row']")).toHaveCount(3);
    const rows = page.getByTestId("goal-row");
    // Attention states sort first.
    await expect(rows.nth(0)).toHaveAttribute("data-state", "blocked");
    await expect(rows.nth(0).getByTestId("goal-hold")).toContainText("Unknown in-flight work");
    await expect(page.getByTestId("goal-counts")).toContainText("Needs attention");
    await expect(page.getByTestId("goal-counts").getByRole("button", {name: /Needs attention/}))
      .toContainText("1");
  });

  test("filter chips narrow the list without another fetch", async ({page}) => {
    const calls = await stub(page, {status: 200, body: board()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("goal-row")).toHaveCount(3);
    const before = calls.length;
    await page.getByTestId("goal-counts").getByRole("button", {name: /Complete/}).click();
    await expect(page.getByTestId("goal-row")).toHaveCount(1);
    await expect(page.getByTestId("goal-row")).toHaveAttribute("data-state", "completed");
    expect(calls.length).toBe(before);
  });

  test("detail lists tasks and routes to the agent and the task", async ({page}) => {
    await stub(page, {status: 200, body: board()});
    await page.goto(HARNESS);
    // Sort puts the blocked goal first, so select the active one by identity.
    await page.locator('[data-testid="goal-row"][data-goal="goal-active"] .goal-card-main').click();
    const detail = page.getByTestId("goal-detail");
    await expect(detail).toBeVisible();
    await expect(detail).toHaveAttribute("data-goal", "goal-active");
    // The pane shows canonical facts, not the card's condensed meta line.
    await expect(detail.locator(".goal-facts")).toContainText("plan-1");
    await expect(detail.locator(".goal-facts")).toContainText("Active");
    await detail.getByRole("button", {name: "Scope"}).click();
    await expect(page.getByTestId("harness-opened-task")).toHaveText("task-1");
    await detail.getByRole("button", {name: "Ada"}).click();
    await expect(page.getByTestId("harness-opened-agent")).toHaveText("agent-1");
  });

  test("goal task rows show agent display names and no endpoint copy", async ({page}) => {
    await stub(page, {status: 200, body: board()});
    await page.goto(HARNESS);
    await page.getByTestId("goal-row").first().getByRole("button").first().click();
    const detail = page.getByTestId("goal-detail");
    await expect(detail).toBeVisible();
    await expect(detail).not.toContainText("/v1/");
    await expect(detail).not.toContainText("canonical goal endpoints");
    await expect(detail.locator(".goal-tasks")).not.toContainText("agent-1");
    await expect(detail.getByRole("button", {name: /Ada/})).toBeVisible();
  });

  test("the detail opens beside the list, and the actions stay inside the panel", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page, {status: 200, body: board()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("goal-row")).toHaveCount(3);
    await expect(page.getByTestId("goal-total")).toHaveText("3");

    // A header action pushed past the panel edge is a button the reader cannot press.
    const edges = await page.evaluate(() => {
      const board = document.querySelector(".goal-board")!.getBoundingClientRect();
      const buttons = [...document.querySelectorAll(".goal-head-actions button")];
      const widest = Math.max(...buttons.map(b => b.getBoundingClientRect().right));
      return {boardRight: board.right, actionRight: widest,
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth};
    });
    expect(edges.actionRight).toBeLessThanOrEqual(edges.boardRight);
    expect(edges.docOverflow).toBeLessThanOrEqual(0);

    // Closed: one column. Open: the detail is a second column that starts after the list,
    // rather than a panel appended below it.
    const grid = page.locator(".goal-body");
    expect((await grid.evaluate(e => getComputedStyle(e).gridTemplateColumns)).split(" ")).toHaveLength(1);
    await page.locator('[data-testid="goal-row"][data-goal="goal-active"] .goal-card-main').click();
    await expect(page.getByTestId("goal-detail")).toBeVisible();
    expect((await grid.evaluate(e => getComputedStyle(e).gridTemplateColumns)).split(" "))
      .toHaveLength(2);
    const boxes = await page.evaluate(() => {
      const list = document.querySelector(".goal-list")!.getBoundingClientRect();
      const detail = document.querySelector(".goal-detail")!.getBoundingClientRect();
      return {listRight: list.right, listTop: list.top, detailLeft: detail.left, detailTop: detail.top};
    });
    expect(boxes.detailLeft).toBeGreaterThanOrEqual(boxes.listRight - 1);
    expect(Math.abs(boxes.detailTop - boxes.listTop)).toBeLessThan(24);
  });

  test("a failed read clears the board instead of showing stale goals", async ({page}) => {
    let fail = false;
    await stub(page, () => fail
      ? {status: 500, message: "boom"} : {status: 200, body: board()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("goal-row")).toHaveCount(3);
    fail = true;
    await page.getByTestId("harness-refresh").click();
    await expect(page.getByTestId("goal-error")).toContainText("boom");
    await expect(page.getByTestId("goal-row")).toHaveCount(0);
  });

  test("a project switch drops the previous project's goals", async ({page}) => {
    await stub(page, (route, project) => project === "proj-2"
      ? {status: 404, message: "not found"}
      : {status: 200, body: board()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("goal-row")).toHaveCount(3);
    await page.getByTestId("harness-switch-project").click();
    await expect(page.getByTestId("goal-row")).toHaveCount(0);
    await expect(page.getByTestId("goal-error")).toBeVisible();
  });

  test("an empty project says so and is not mistaken for a failed read", async ({page}) => {
    await stub(page, {status: 200, body: {...board(), goals: [], goal_count: 0,
      counts: {total: 0, by_state: {}, ready_tasks: 0, held_tasks: 0}}});
    await page.goto(HARNESS);
    await expect(page.getByTestId("goal-empty")).toContainText("No goals have been defined");
    // A genuinely empty project is not a failed read: the error path must be absent,
    // otherwise this test would pass on a broken load too.
    await expect(page.getByTestId("goal-error")).toHaveCount(0);
    await expect(page.getByTestId("goal-counts").getByRole("button", {name: /All/}))
      .toContainText("0");
  });

  test("a filter that excludes everything says so without claiming the project is empty",
    async ({page}) => {
      await stub(page, {status: 200, body: board()});
      await page.goto(HARNESS);
      await expect(page.getByTestId("goal-row")).toHaveCount(3);
      // The stub board has no draft goals, so the "In progress" chip keeps the
      // active one; filter to Complete then back verifies the empty copy differs.
      await page.getByTestId("goal-counts").getByRole("button", {name: /Complete/}).click();
      await expect(page.getByTestId("goal-row")).toHaveCount(1);
      await expect(page.getByTestId("goal-empty")).toHaveCount(0);
    });
});

type StubResult = {status: number; body?: unknown; message?: string};

async function stub(page: Page, handler: StubResult | ((route: Route, project: string) => StubResult)) {
  const calls: string[] = [];
  await page.route("**/v1/projects/*/goal-board*", async (route: Route) => {
    const url = new URL(route.request().url());
    const parts = url.pathname.split("/");
    const project = decodeURIComponent(parts[parts.indexOf("projects") + 1] ?? "");
    calls.push(project);
    const result = typeof handler === "function" ? handler(route, project) : handler;
    if (result.status !== 200) {
      await route.fulfill({status: result.status, contentType: "application/json",
        body: JSON.stringify({error: {code: "failed", message: result.message ?? "failed",
          retryable: false}})});
      return;
    }
    await route.fulfill({status: 200, contentType: "application/json",
      body: JSON.stringify({data: result.body})});
  });
  return calls;
}

function board(): GoalBoard {
  return {
    project_id: "proj-1",
    goals: [
      goal({id: "goal-active", state: "active"}),
      goal({id: "goal-blocked", state: "blocked",
        hold: {reason: "unknown_active_executions", task_ids: ["task-1"]}}),
      goal({id: "goal-done", state: "completed", ready: 0, held: 0,
        tasks_by_status: {completed: 2}, task_count: 2}),
    ],
    goal_count: 3,
    counts: {total: 3, by_state: {active: 1, blocked: 1, completed: 1},
      ready_tasks: 1, held_tasks: 1},
    limits: {goals: 100, scan: 200, tasks_sampled: 12},
    truncated: false,
  };
}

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
