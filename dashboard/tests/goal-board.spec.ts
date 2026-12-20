import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  filterGoals, goalBarTone, goalCompletion, holdLabel, matchesGoalQuery,
  overallCompletion, readinessLabel, sortGoals, stateCounts, stationCounts,
  taskSummary, type GoalBoard, type GoalRow,
} from "../src/goal-board";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5216;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/goal-board.html`;
const ADMIN_HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/goal-plan-proposal.html`;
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

function taskBrief(id: string, title: string, status: string,
  agent: string | null = null) {
  return {id, title, status, dispatchable: status === "queued" || status === "running",
    dependencies_met: status !== "queued", assigned_agent_id: agent,
    run_id: status === "running" ? "run-" + id : null};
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

  test("station counts keep canonical board order and real counts", () => {
    const rows = [goal(), goal({id: "g2", state: "blocked"}),
      goal({id: "g3", state: "failed"}), goal({id: "g4", state: "completed"}),
      goal({id: "g5", state: "draft"})];
    expect(stationCounts(rows).map(s => [s.id, s.label, s.count])).toEqual([
      ["blocked", "Blocked", 1], ["failed", "Failed", 1], ["active", "Active", 1],
      ["draft", "Draft", 1], ["completed", "Complete", 1],
    ]);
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

  test("task-count completion is honest and never reports 0% for draft without tasks", () => {
    expect(goalCompletion(goal({state: "draft", task_count: 0, tasks_by_status: {}})))
      .toEqual({pct: null, completed: 0, total: 0, label: "No plan tasks yet"});
    expect(goalCompletion(goal({task_count: 3, tasks_by_status: {completed: 1, running: 2}})))
      .toEqual({pct: 33, completed: 1, total: 3, label: "33% · 1 of 3 tasks"});
    expect(goalCompletion(goal({task_count: 4, tasks_by_status: {completed: 1, queued: 3}})))
      .toEqual({pct: 25, completed: 1, total: 4, label: "25% · 1 of 4 tasks"});
    expect(goalCompletion(goal({state: "completed", task_count: 2, tasks_by_status: {completed: 2}})))
      .toEqual({pct: 100, completed: 2, total: 2, label: "100% · 2 of 2 tasks"});
    // A completed count that exceeds the plan total is clamped, never over 100%.
    expect(goalCompletion(goal({task_count: 1, tasks_by_status: {completed: 4}})).pct).toBe(100);
    // Non-completed statuses never count as completion.
    expect(goalCompletion(goal({task_count: 2, tasks_by_status: {running: 2}})))
      .toEqual({pct: 0, completed: 0, total: 2, label: "0% · 0 of 2 tasks"});
  });

  test("overall completion uses the same task-count rule across goals", () => {
    const rows = [
      goal({id: "a", task_count: 3, tasks_by_status: {completed: 1, running: 2}}),
      goal({id: "b", state: "completed", task_count: 2, tasks_by_status: {completed: 2}}),
      goal({id: "c", state: "draft", task_count: 0, tasks_by_status: {}}),
    ];
    expect(overallCompletion(rows)).toEqual({pct: 60, completed: 3, total: 5,
      label: "3 of 5 tasks"});
    expect(overallCompletion([goal({state: "draft", task_count: 0, tasks_by_status: {}})]))
      .toEqual({pct: null, completed: 0, total: 0, label: "No plan tasks yet"});
    expect(overallCompletion([])).toEqual({pct: null, completed: 0, total: 0,
      label: "No plan tasks yet"});
  });

  test("search matches rendered fields by token", () => {
    const sample = goal({title: "Ship website", statement: "Landing page release"});
    expect(matchesGoalQuery(sample, "")).toBe(true);
    expect(matchesGoalQuery(sample, "website")).toBe(true);
    expect(matchesGoalQuery(sample, "active landing")).toBe(true);
    expect(matchesGoalQuery(sample, "landing nomatch")).toBe(false);
  });

  test("status bar tone maps states to stop, go, done and neutral", () => {
    expect(goalBarTone("blocked")).toBe("stop");
    expect(goalBarTone("failed")).toBe("stop");
    expect(goalBarTone("active")).toBe("go");
    expect(goalBarTone("completed")).toBe("done");
    expect(goalBarTone("draft")).toBe("neutral");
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

  test("renders station rail, card stack, tabs and overall meter from the aggregate",
    async ({page}) => {
      await stub(page, {status: 200, body: board()});
      await page.goto(HARNESS);
      await expect(page.getByTestId("goal-list").locator("[data-testid='goal-row']")).toHaveCount(5);
      await expect(page.getByTestId("goal-total")).toHaveText("5 goals");

      const rows = page.getByTestId("goal-row");
      await expect(rows.nth(0)).toHaveAttribute("data-state", "blocked");
      await expect(rows.nth(1)).toHaveAttribute("data-state", "failed");
      await expect(rows.nth(2)).toHaveAttribute("data-state", "active");
      await expect(rows.nth(3)).toHaveAttribute("data-state", "draft");
      await expect(rows.nth(4)).toHaveAttribute("data-state", "completed");
      await expect(rows.nth(0).getByTestId("goal-hold")).toContainText("Unknown in-flight work");

      const stations = page.getByTestId("goal-stations");
      for (const [state, label] of [["blocked", "Blocked"], ["failed", "Failed"],
        ["active", "Active"], ["draft", "Draft"], ["completed", "Complete"]]) {
        const button = stations.locator(`[data-station="${state}"]`);
        await expect(button).toHaveAttribute("aria-label", new RegExp(`Station: ${label}, 1 goal`));
        await expect(button).toContainText(label);
        await expect(button.locator(".goal-station-count")).toHaveText("1");
      }

      const tabs = page.getByTestId("goal-counts");
      await expect(tabs.getByRole("tab")).toHaveCount(4);
      await expect(tabs.getByRole("tab", {name: /All/})).toContainText("5");
      await expect(tabs.getByRole("tab", {name: /Needs attention/})).toContainText("2");
      await expect(tabs.getByRole("tab", {name: /In progress/})).toContainText("2");
      await expect(tabs.getByRole("tab", {name: /Complete/})).toContainText("1");

      await expect(page.getByTestId("goal-overall-pct")).toHaveText("42%");
      await expect(page.getByTestId("goal-overall-tasks")).toHaveText("5 of 12 tasks");
      await expect(page.getByRole("progressbar", {name: "Overall task completion"}))
        .toHaveAttribute("aria-valuenow", "42");
    });

  test("station rail filters and toggles without another fetch", async ({page}) => {
    const handle = await stub(page, {status: 200, body: board()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("goal-row")).toHaveCount(5);
    const before = handle.boardCalls().length;

    const blocked = page.getByTestId("goal-stations").locator('[data-station="blocked"]');
    await blocked.click();
    await expect(blocked).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("goal-row")).toHaveCount(1);
    await expect(page.getByTestId("goal-row")).toHaveAttribute("data-state", "blocked");
    await expect(page.getByTestId("goal-result-summary")).toContainText("Station: Blocked");

    await blocked.click();
    await expect(blocked).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("goal-row")).toHaveCount(5);
    expect(handle.boardCalls().length).toBe(before);
  });

  test("perspective tabs and search narrow the stack without another fetch", async ({page}) => {
    const handle = await stub(page, {status: 200, body: board()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("goal-row")).toHaveCount(5);
    const before = handle.boardCalls().length;
    const tabs = page.getByTestId("goal-counts");

    await tabs.getByRole("tab", {name: /Complete/}).click();
    await expect(page.getByTestId("goal-row")).toHaveCount(1);
    await expect(page.getByTestId("goal-row")).toHaveAttribute("data-state", "completed");
    await expect(tabs.getByRole("tab", {name: /Complete/})).toHaveAttribute("aria-selected", "true");

    await tabs.getByRole("tab", {name: /Needs attention/}).click();
    await expect(page.getByTestId("goal-row")).toHaveCount(2);
    await expect(page.getByTestId("goal-row").nth(0)).toHaveAttribute("data-state", "blocked");
    await expect(page.getByTestId("goal-row").nth(1)).toHaveAttribute("data-state", "failed");

    await tabs.getByRole("tab", {name: /In progress/}).click();
    await expect(page.getByTestId("goal-row")).toHaveCount(2);
    await expect(page.getByTestId("goal-row").nth(0)).toHaveAttribute("data-state", "active");
    await expect(page.getByTestId("goal-row").nth(1)).toHaveAttribute("data-state", "draft");

    await tabs.getByRole("tab", {name: /All/}).click();
    await page.getByLabel("Search goals").fill("website");
    await expect(page.getByTestId("goal-row")).toHaveCount(1);
    await expect(page.getByTestId("goal-row")).toContainText("Ship website");
    await expect(page.getByTestId("goal-result-summary")).toContainText('search "website"');

    await page.getByRole("button", {name: "Clear search"}).click();
    await expect(page.getByTestId("goal-row")).toHaveCount(5);

    await page.getByLabel("Search goals").fill("no-such-goal");
    await expect(page.getByTestId("goal-row")).toHaveCount(0);
    await expect(page.getByTestId("goal-empty")).toContainText("No goals match this filter.");
    await page.getByTestId("goal-reset-filters").click();
    await expect(page.getByTestId("goal-row")).toHaveCount(5);
    expect(handle.boardCalls().length).toBe(before);
  });

  test("status bars show honest task-count states and open detail on click", async ({page}) => {
    await stub(page, {status: 200, body: board()});
    await page.goto(HARNESS);

    const row = (id: string) => page.locator(`[data-testid="goal-row"][data-goal="${id}"]`);
    const bar = (id: string) => row(id).getByTestId("goal-status-bar");

    // Blocked and failed are red.
    await expect(bar("goal-blocked")).toHaveAttribute("data-bar-tone", "stop");
    await expect(bar("goal-blocked").locator(".goal-bar-fill--stop")).toHaveCount(1);
    await expect(bar("goal-blocked").locator(".bar-label")).toHaveText("25% · 1 of 4 tasks");
    await expect(bar("goal-failed")).toHaveAttribute("data-bar-tone", "stop");
    await expect(bar("goal-failed").locator(".goal-bar-fill--stop")).toHaveCount(1);
    await expect(bar("goal-failed").locator(".bar-label")).toHaveText("33% · 1 of 3 tasks");

    // Active is blue and animated.
    await expect(bar("goal-active")).toHaveAttribute("data-bar-tone", "go");
    await expect(bar("goal-active").locator(".goal-bar-fill--go")).toHaveCount(1);
    await expect(bar("goal-active").locator(".bar-label")).toHaveText("33% · 1 of 3 tasks");
    const animation = await bar("goal-active").locator(".goal-bar-fill--go")
      .evaluate(el => getComputedStyle(el).animationName);
    expect(animation).toContain("goal-bar-sweep");

    // Complete is green.
    await expect(bar("goal-complete")).toHaveAttribute("data-bar-tone", "done");
    await expect(bar("goal-complete").locator(".goal-bar-fill--done")).toHaveCount(1);
    await expect(bar("goal-complete").locator(".bar-label")).toHaveText("100% · 2 of 2 tasks");

    // Draft with no plan tasks is neutral and never 0%.
    await expect(bar("goal-draft")).toHaveAttribute("data-bar-tone", "neutral");
    await expect(bar("goal-draft").locator(".bar-fill")).toHaveCount(0);
    await expect(bar("goal-draft").locator(".track-idle")).toHaveCount(1);
    await expect(bar("goal-draft").locator(".bar-label")).toHaveText("No plan tasks yet");
    await expect(bar("goal-draft")).not.toContainText("0%");

    // The whole bar is a focusable button that opens the detail drawer.
    const activeBar = page.getByRole("button", {name: "Open goal details: Ship website"});
    await expect(activeBar).toBeVisible();
    await activeBar.focus();
    await expect(activeBar).toBeFocused();
    await activeBar.click();
    const detail = page.getByTestId("goal-detail");
    await expect(detail).toBeVisible();
    await expect(detail).toHaveAttribute("data-goal", "goal-active");
    await expect(detail).toContainText("33% · 1 of 3 tasks");
    await page.getByRole("button", {name: "Close goal detail"}).click();
    await expect(page.getByTestId("goal-detail")).toHaveCount(0);
  });

  test("active bar animation has a prefers-reduced-motion fallback", async ({page}) => {
    await page.emulateMedia({reducedMotion: "reduce"});
    await stub(page, {status: 200, body: board()});
    await page.goto(HARNESS);
    const style = await page.locator('[data-testid="goal-row"][data-goal="goal-active"]')
      .locator(".goal-bar-fill--go").evaluate(el => {
        const cs = getComputedStyle(el);
        return {animationName: cs.animationName, backgroundImage: cs.backgroundImage};
      });
    expect(style.animationName).toBe("none");
    expect(style.backgroundImage).toBe("none");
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
    await expect(detail).toContainText("Tasks (2 shown of 3)");
    await expect(detail).toContainText(
      "Ready and held are counts of tasks in that state now -- not progress toward completion, and never evidence that an agent is working.");
    await detail.getByRole("button", {name: "Scope"}).click();
    await expect(page.getByTestId("harness-opened-task")).toHaveText("task-1");
    await detail.getByRole("button", {name: "Ada"}).click();
    await expect(page.getByTestId("harness-opened-agent")).toHaveText("agent-1");
  });

  test("goal task rows show agent display names and no endpoint copy", async ({page}) => {
    await stub(page, {status: 200, body: board()});
    await page.goto(HARNESS);
    await page.locator('[data-testid="goal-row"][data-goal="goal-active"] .goal-card-main').click();
    const detail = page.getByTestId("goal-detail");
    await expect(detail).toBeVisible();
    await expect(detail).not.toContainText("/v1/");
    await expect(detail).not.toContainText("canonical goal endpoints");
    await expect(detail.locator(".goal-tasks")).not.toContainText("agent-1");
    await expect(detail.getByRole("button", {name: /Ada/})).toBeVisible();
  });

  test("create goal modal posts the canonical payload and selects the new goal", async ({page}) => {
    let created = false;
    const handle = await stub(page, () => ({status: 200, body: created ? boardWithCreated() : board()}),
      () => {
        created = true;
        return {status: 200, body: {id: "goal-created"}};
      });
    await page.goto(HARNESS);
    await expect(page.getByTestId("goal-row")).toHaveCount(5);

    await page.getByRole("button", {name: "New goal"}).click();
    const dialog = page.getByRole("dialog", {name: "New goal"});
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("qc-goal-form")).toBeVisible();
    await expect(dialog.getByTestId("goal-create-submit")).toBeDisabled();

    await dialog.getByLabel("Title", {exact: true}).fill("Verification probe goal");
    await dialog.getByLabel("Statement", {exact: true}).fill("Prove goal creation");
    await dialog.getByRole("button", {name: "Create goal", exact: true}).click();

    await expect(page.getByTestId("goal-total")).toHaveText("6 goals");
    await expect(page.getByTestId("goal-new-modal")).toHaveCount(0);
    const detail = page.getByTestId("goal-detail");
    await expect(detail).toBeVisible();
    await expect(detail).toHaveAttribute("data-goal", "goal-created");
    await expect(detail).toContainText("Verification probe goal");
    await expect(detail).toContainText("No plan tasks yet.");

    const posts = handle.createCalls();
    expect(posts).toHaveLength(1);
    expect(posts[0].method).toBe("POST");
    expect(posts[0].path).toBe("/v1/goals");
    expect(posts[0].body).toEqual({project_id: "proj-1",
      title: "Verification probe goal", statement: "Prove goal creation"});
    expect(posts[0].key.length).toBeGreaterThan(0);
    expect(handle.boardCalls().length).toBe(2);
  });

  test("a creation error keeps the modal open and reuses the request key on retry", async ({page}) => {
    let attempts = 0;
    const handle = await stub(page, {status: 200, body: board()}, () => {
      attempts += 1;
      return attempts === 1
        ? {status: 500, message: "temporary failure"}
        : {status: 200, body: {id: "goal-created"}};
    });
    await page.goto(HARNESS);
    await page.getByRole("button", {name: "New goal"}).click();
    const dialog = page.getByRole("dialog", {name: "New goal"});
    await dialog.getByLabel("Title", {exact: true}).fill("Retry probe goal");
    await dialog.getByLabel("Statement", {exact: true}).fill("Retry the same intent");
    await dialog.getByRole("button", {name: "Create goal", exact: true}).click();

    const error = dialog.getByTestId("qc-error");
    await expect(error).toBeVisible();
    await expect(error).toHaveAttribute("data-kind", "ambiguous");
    await expect(error).toContainText("Retrying is safe");
    await expect(dialog).toBeVisible();

    await dialog.getByRole("button", {name: "Create goal", exact: true}).click();
    await expect(page.getByTestId("goal-new-modal")).toHaveCount(0);
    const posts = handle.createCalls();
    expect(posts).toHaveLength(2);
    expect(posts[1].key).toBe(posts[0].key);
    expect(posts[1].body).toEqual(posts[0].body);
  });

  test("geometry at 1280x900 and 390x844 has no overflow and keeps the drawer in view",
    async ({page}) => {
      const errors: string[] = [];
      page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
      page.on("pageerror", error => errors.push(String(error)));
      await stub(page, {status: 200, body: board()});
      for (const size of [{width: 1280, height: 900}, {width: 390, height: 844}]) {
        await page.setViewportSize(size);
        await page.goto(HARNESS);
        await expect(page.getByTestId("goal-row")).toHaveCount(5);
        const before = await page.evaluate(() => {
          const board = document.querySelector(".goal-board")!.getBoundingClientRect();
          const stations = document.querySelector(".goal-stations")!.getBoundingClientRect();
          const stack = document.querySelector(".goal-stack-panel")!.getBoundingClientRect();
          const buttons = [...document.querySelectorAll(".goal-head-actions button")]
            .map(b => b.getBoundingClientRect());
          return {
            docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            boardLeft: board.left, boardRight: board.right,
            stationsRight: stations.right, stationsBottom: stations.bottom,
            stackLeft: stack.left, stackTop: stack.top, stackRight: stack.right,
            actionRight: Math.max(...buttons.map(b => b.right)),
          };
        });
        expect(before.docOverflow, JSON.stringify({size, before})).toBeLessThanOrEqual(0);
        expect(before.boardLeft).toBeGreaterThanOrEqual(-1);
        expect(before.actionRight).toBeLessThanOrEqual(before.boardRight + 1);
        expect(before.stackRight).toBeLessThanOrEqual(size.width + 1);
        if (size.width === 1280) {
          // The harness container is wide enough for the station rail beside the stack.
          expect(before.stationsRight).toBeLessThanOrEqual(before.stackLeft + 1);
        } else {
          expect(before.stationsBottom).toBeLessThanOrEqual(before.stackTop + 1);
        }

        await page.locator('[data-testid="goal-row"][data-goal="goal-active"]')
          .getByTestId("goal-status-bar").click();
        await expect(page.getByTestId("goal-detail")).toBeVisible();
        const after = await page.evaluate(() => {
          const board = document.querySelector(".goal-board")!.getBoundingClientRect();
          const detail = document.querySelector('[data-testid="goal-detail"]')!.getBoundingClientRect();
          const bar = document.querySelector('[data-testid="goal-row"][data-goal="goal-active"] [data-testid="goal-status-bar"]')!.getBoundingClientRect();
          const card = document.querySelector('[data-testid="goal-row"][data-goal="goal-active"]')!.getBoundingClientRect();
          return {
            docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            detailLeft: detail.left, detailRight: detail.right,
            boardLeft: board.left, boardRight: board.right,
            barLeft: bar.left, barRight: bar.right, cardLeft: card.left, cardRight: card.right,
          };
        });
        expect(after.docOverflow, JSON.stringify({size, after})).toBeLessThanOrEqual(0);
        expect(after.detailLeft).toBeGreaterThanOrEqual(after.boardLeft - 1);
        expect(after.detailRight).toBeLessThanOrEqual(Math.min(after.boardRight, size.width) + 1);
        expect(after.barLeft).toBeGreaterThanOrEqual(after.cardLeft - 1);
        expect(after.barRight).toBeLessThanOrEqual(after.cardRight + 1);
      }
      expect(errors).toEqual([]);
    });

  test("a failed read clears the board instead of showing stale goals", async ({page}) => {
    let fail = false;
    await stub(page, () => fail
      ? {status: 500, message: "boom"} : {status: 200, body: board()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("goal-row")).toHaveCount(5);
    fail = true;
    await page.getByTestId("harness-refresh").click();
    await expect(page.getByTestId("goal-error")).toContainText("boom");
    await expect(page.getByTestId("goal-row")).toHaveCount(0);
    await expect(page.getByTestId("goal-overall-pct")).toHaveText("--");
    await expect(page.getByTestId("goal-overall-tasks")).toHaveText("Task counts unavailable");
  });

  test("a project switch drops the previous project's goals", async ({page}) => {
    await stub(page, (_route, project) => project === "proj-2"
      ? {status: 404, message: "not found"}
      : {status: 200, body: board()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("goal-row")).toHaveCount(5);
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
    await expect(page.getByTestId("goal-counts").getByRole("tab", {name: /All/}))
      .toContainText("0");
    await expect(page.getByTestId("goal-overall-pct")).toHaveText("--");
    await expect(page.getByTestId("goal-overall-tasks")).toHaveText("No goals yet");
  });

  test("a filter that excludes everything says so without claiming the project is empty",
    async ({page}) => {
      await stub(page, {status: 200, body: board()});
      await page.goto(HARNESS);
      await expect(page.getByTestId("goal-row")).toHaveCount(5);
      await page.getByLabel("Search goals").fill("definitely-not-a-goal");
      await expect(page.getByTestId("goal-row")).toHaveCount(0);
      await expect(page.getByTestId("goal-empty")).toContainText("No goals match this filter.");
      await expect(page.getByTestId("goal-empty")).not.toContainText("No goals have been defined");
      await page.getByRole("button", {name: "Show every goal"}).click();
      await expect(page.getByTestId("goal-row")).toHaveCount(5);
    });

  test("observer role sees a read-only board with goal creation disabled", async ({page}) => {
    const handle = await stub(page, {status: 200, body: board()});
    await page.goto(ADMIN_HARNESS + "?role=observer");
    await expect(page.getByTestId("goal-row")).toHaveCount(5);
    await expect(page.getByTestId("goal-observer")).toContainText("Observer read-only");
    const newGoal = page.getByRole("button", {name: "New goal"});
    await expect(newGoal).toBeDisabled();
    await newGoal.evaluate(el => (el as HTMLButtonElement).click());
    await expect(page.getByTestId("goal-new-modal")).toHaveCount(0);
    // Reading details is still allowed.
    await page.locator('[data-testid="goal-row"][data-goal="goal-active"] .goal-card-main').click();
    await expect(page.getByTestId("goal-detail")).toBeVisible();
    await expect(page.getByTestId("goal-plan-tools")).toHaveCount(0);
    expect(handle.createCalls()).toHaveLength(0);
  });
});

type StubResult = {status: number; body?: unknown; message?: string};
type StubCall = {method: string; path: string; project: string;
  body: Record<string, unknown> | null; key: string};

async function stub(
  page: Page,
  boardHandler: StubResult | ((route: Route, project: string) => StubResult),
  createHandler?: (body: Record<string, unknown>, key: string) => StubResult,
) {
  const calls: StubCall[] = [];
  await page.route("**/v1/projects/*/goal-board*", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const parts = url.pathname.split("/");
    const project = decodeURIComponent(parts[parts.indexOf("projects") + 1] ?? "");
    calls.push({method: request.method(), path: url.pathname, project, body: null, key: ""});
    const result = typeof boardHandler === "function" ? boardHandler(route, project) : boardHandler;
    await fulfill(route, result);
  });
  await page.route("**/v1/goals", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== "POST") {
      await route.fulfill({status: 404, contentType: "application/json",
        body: JSON.stringify({error: {code: "not_found", message: "No stub", retryable: false}})});
      return;
    }
    const raw = request.postData();
    let body: Record<string, unknown> | null = null;
    if (raw) {
      try { body = JSON.parse(raw) as Record<string, unknown>; } catch { body = null; }
    }
    const key = request.headers()["idempotency-key"] ?? "";
    calls.push({method: request.method(), path: url.pathname,
      project: typeof body?.project_id === "string" ? body.project_id : "", body, key});
    const result = createHandler
      ? createHandler(body ?? {}, key)
      : {status: 200, body: {id: "goal-created"}};
    await fulfill(route, result);
  });
  return {
    calls,
    boardCalls: () => calls.filter(call => call.path.endsWith("/goal-board")),
    createCalls: () => calls.filter(call => call.method === "POST"),
  };
}

async function fulfill(route: Route, result: StubResult) {
  if (result.status >= 400) {
    await route.fulfill({status: result.status, contentType: "application/json",
      body: JSON.stringify({error: {code: "failed", message: result.message ?? "failed",
        retryable: false}})});
    return;
  }
  await route.fulfill({status: result.status, contentType: "application/json",
    body: JSON.stringify({data: result.body})});
}

function board(): GoalBoard {
  const goals: GoalRow[] = [
    goal({
      id: "goal-blocked", state: "blocked", title: "Ship the task board filters",
      statement: "Deliver search and filtering across the task board without hiding work or losing card state.",
      plan_id: "plan-taskboard", plan_revision: 2, revision: 3, epoch: 1,
      hold: {reason: "unknown_active_executions", task_ids: ["task-b1", "task-b2"]},
      task_count: 4, tasks_by_status: {queued: 2, completed: 1, running: 1},
      ready: 0, held: 2, decomposition: "extractive", revision_count: 2,
      tasks: [
        taskBrief("task-b1", "Wire task board filters", "running", "agent-1"),
        taskBrief("task-b2", "Verify task board filter UX", "queued"),
      ],
      created_at: "2026-12-13T10:00:00Z",
    }),
    goal({
      id: "goal-failed", state: "failed", title: "Cut release 0.2 without regressions",
      statement: "Ship the 0.2 dashboard release with no regressions in task board or timers.",
      plan_id: "plan-release02", plan_revision: 1, revision: 2, epoch: 1,
      task_count: 3, tasks_by_status: {blocked: 1, completed: 1, failed: 1},
      ready: 0, held: 0, decomposition: "supplied", revision_count: 1,
      tasks: [
        taskBrief("task-f1", "Run release regression suite", "failed", "agent-2"),
        taskBrief("task-f2", "Publish release notes", "completed", "agent-1"),
      ],
      created_at: "2026-12-13T10:01:00Z",
    }),
    goal({
      id: "goal-active", state: "active", title: "Ship website",
      statement: "Ship the public landing page and verify the release path.",
      plan_id: "plan-1", plan_revision: 2, revision: 3, epoch: 1,
      task_count: 3, tasks_by_status: {running: 2, completed: 1},
      ready: 1, held: 0, decomposition: "extractive", revision_count: 2,
      tasks: [
        taskBrief("task-1", "Scope", "running", "agent-1"),
        taskBrief("task-2", "Build landing page", "running", "agent-2"),
      ],
      created_at: "2026-12-13T10:02:00Z",
    }),
    goal({
      id: "goal-draft", state: "draft", title: "Publish the memory review guide",
      statement: "Write and publish the operator guide for memory review, proposals and contradictions.",
      plan_id: null, plan_revision: null, revision: 1, epoch: null,
      task_count: 0, tasks_by_status: {}, ready: 0, held: 0,
      decomposition: null, revision_count: 0, tasks: [],
      created_at: "2026-12-13T10:03:00Z",
    }),
    goal({
      id: "goal-complete", state: "completed", title: "Navigation dropdown pass",
      statement: "Group the workspace tabs into accessible dropdowns and verify the mobile More views panel.",
      plan_id: "plan-nav", plan_revision: 3, revision: 4, epoch: 2,
      task_count: 2, tasks_by_status: {completed: 2}, ready: 0, held: 0,
      decomposition: "supplied", revision_count: 3,
      tasks: [
        taskBrief("task-c1", "Group navigation tabs", "completed", "agent-1"),
        taskBrief("task-c2", "Verify mobile More views", "completed", "agent-2"),
      ],
      created_at: "2026-12-13T10:04:00Z",
    }),
  ];
  return {
    project_id: "proj-1",
    goals,
    goal_count: goals.length,
    counts: {total: goals.length,
      by_state: {blocked: 1, failed: 1, active: 1, draft: 1, completed: 1},
      ready_tasks: 1, held_tasks: 2},
    limits: {goals: 100, scan: 200, tasks_sampled: 12},
    truncated: false,
  };
}

function boardWithCreated(): GoalBoard {
  const base = board();
  const created = goal({
    id: "goal-created", state: "draft", title: "Verification probe goal",
    statement: "Prove goal creation", plan_id: null, plan_revision: null,
    revision: 1, epoch: null, task_count: 0, tasks_by_status: {}, ready: 0, held: 0,
    decomposition: null, revision_count: 0, tasks: [],
    created_at: "2026-12-13T10:05:00Z",
  });
  const goals = [...base.goals, created];
  return {...base, goals, goal_count: goals.length,
    counts: {total: goals.length,
      by_state: {blocked: 1, failed: 1, active: 1, draft: 2, completed: 1},
      ready_tasks: base.counts.ready_tasks, held_tasks: base.counts.held_tasks}};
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
