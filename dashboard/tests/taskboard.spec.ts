import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  asTaskboardPayload, assigneeName, columnTitle, countByColumn, dropOnCardIndex, filterTasks,
  isOverdue, moveCard, parseLabels, stageDescription, tasksByColumn, visibleStageCounts,
  type TaskboardPayload, type TaskboardTask,
} from "../src/taskboard-model";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5231;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/taskboard.html`;
let harness: ChildProcess | null = null;

const COLUMNS = [
  {id: "backlog", title: "Backlog"}, {id: "todo", title: "To do"},
  {id: "in_progress", title: "In progress"}, {id: "review", title: "Review"},
  {id: "done", title: "Done"},
];

function task(over: Partial<TaskboardTask> = {}): TaskboardTask {
  return {
    id: "t1", project_id: "proj-1", title: "Ship login", description: "Wire the form",
    column: "backlog", position: 0, priority: "medium", labels: [], assignee_id: null,
    due_date: null, revision: 1, created_at: "2026-12-17T10:00:00Z", ...over,
  };
}

function fixture(over: Partial<TaskboardPayload> = {}): TaskboardPayload {
  const tasks = over.tasks ?? [
    task({id: "t1", title: "Ship login", column: "backlog", position: 0, priority: "high",
      labels: ["auth"], assignee_id: "agent-1", due_date: "2026-12-31"}),
    task({id: "t2", title: "Write docs", column: "todo", position: 0, priority: "low"}),
  ];
  const counts: Record<string, number> = Object.fromEntries(COLUMNS.map(column => [column.id, 0]));
  for (const item of tasks) counts[item.column] = (counts[item.column] ?? 0) + 1;
  return {
    project_id: "proj-1", columns: COLUMNS, tasks, counts,
    agents: [{id: "agent-1", display_name: "Ada", zone: "Build"}],
    limits: {tasks: 1000}, truncated: false, generated_at: 1_700_000_000,
    snapshot_cursor: "a".repeat(64), ...over,
  };
}

const FULL_AGENTS = [
  {id: "agent-coordinator", display_name: "Coordinator", zone: "Coordination"},
  {id: "agent-pi", display_name: "Oh my Pi worker", zone: "Build"},
  {id: "agent-droid", display_name: "Droid worker", zone: "Build"},
];

/** Eight-card fixture matching the contract probes: 2/2/2/1/1 across the lanes. */
function fullFixture(): TaskboardPayload {
  const tasks: TaskboardTask[] = [
    task({id: "t1", title: "Audit timer retry copy", column: "backlog", position: 0,
      priority: "low", labels: ["docs"], assignee_id: null}),
    task({id: "t2", title: "Draft whiteboard export spec", column: "backlog", position: 1,
      priority: "medium", labels: ["whiteboard"], assignee_id: "agent-coordinator"}),
    task({id: "t3", title: "Wire task board filters", column: "todo", position: 0,
      priority: "high", labels: ["frontend", "filters"], assignee_id: "agent-droid",
      due_date: "2026-12-22"}),
    task({id: "t4", title: "Review accessibility checklist", column: "todo", position: 1,
      priority: "medium", labels: ["a11y"], assignee_id: "agent-pi"}),
    task({id: "t5", title: "Ship task board detail drawer", column: "in_progress", position: 0,
      priority: "high", labels: ["frontend", "taskboard"], assignee_id: "agent-droid",
      due_date: "2026-12-20"}),
    task({id: "t6", title: "Write standup schedule docs", column: "in_progress", position: 1,
      priority: "low", labels: ["docs"], assignee_id: "agent-coordinator"}),
    task({id: "t7", title: "Test observer read-only guard", column: "review", position: 0,
      priority: "urgent", labels: ["tests", "permissions"], assignee_id: "agent-pi",
      due_date: "2026-12-18"}),
    task({id: "t8", title: "Navigation dropdown pass", column: "done", position: 0,
      priority: "medium", labels: ["nav"], assignee_id: "agent-droid"}),
  ];
  return fixture({tasks, agents: FULL_AGENTS});
}

function renumber(tasks: TaskboardTask[]) {
  const seen = new Map<string, number>();
  for (const item of [...tasks].sort((a, b) => a.position - b.position)) {
    const next = seen.get(item.column) ?? 0;
    item.position = next;
    seen.set(item.column, next + 1);
  }
}

test.describe("taskboard contracts", () => {
  test("moveCard reorders and renumbers both columns without mutating input", () => {
    const tasks = [task({id: "a", column: "backlog", position: 0}),
      task({id: "b", column: "backlog", position: 1}),
      task({id: "c", column: "todo", position: 0})];
    const moved = moveCard(tasks, "a", "todo", 0);
    expect(tasks.find(item => item.id === "a")!.column).toBe("backlog");
    expect(moved.filter(item => item.column === "backlog").map(item => [item.id, item.position]))
      .toEqual([["b", 0]]);
    expect(moved.filter(item => item.column === "todo")
      .sort((x, y) => x.position - y.position).map(item => [item.id, item.position]))
      .toEqual([["a", 0], ["c", 1]]);
    const clamped = moveCard(tasks, "c", "backlog", 99);
    expect(clamped.filter(item => item.column === "backlog").length).toBe(3);
  });

  test("card drop index accounts for the dragged card removal inside one column", () => {
    const tasks = [task({id: "a", column: "backlog", position: 0}),
      task({id: "b", column: "backlog", position: 1}),
      task({id: "c", column: "backlog", position: 2}),
      task({id: "x", column: "todo", position: 0})];
    // Dragging downward onto c places a before c, not after it.
    expect(dropOnCardIndex(tasks, "a", "c")).toBe(1);
    // Dragging upward onto a places c before a.
    expect(dropOnCardIndex(tasks, "c", "a")).toBe(0);
    // Cross-column drop uses the target's index in the destination column.
    expect(dropOnCardIndex(tasks, "x", "b")).toBe(1);
  });

  test("task helpers bound labels, resolve assignees and keep sorted order", () => {
    expect(parseLabels(" api, auth, api ,, ")).toEqual(["api", "auth"]);
    expect(parseLabels(Array.from({length: 12}, (_, i) => `l${i}`).join(",")))
      .toHaveLength(8);
    expect(assigneeName([{id: "a", display_name: "Ada"}], "a")).toBe("Ada");
    expect(assigneeName([], "ghost")).toBe("ghost");
    expect(assigneeName([], null)).toBe("Unassigned");
    const sorted = tasksByColumn({
      columns: COLUMNS,
      tasks: [task({id: "b", position: 2}), task({id: "a", position: 0}),
        task({id: "x", column: "done"})],
    }, "backlog");
    expect(sorted.map(item => item.id)).toEqual(["a", "b"]);
    expect(isOverdue("2026-12-16", new Date(2026, 11, 17))).toBe(true);
    expect(isOverdue("2026-12-17", new Date(2026, 11, 17))).toBe(false);
    expect(isOverdue(null)).toBe(false);
    expect(asTaskboardPayload(fixture())).not.toBeNull();
    expect(asTaskboardPayload({columns: []})).toBeNull();
  });

  test("perspective counts, search and stage copy derive from real tasks", () => {
    const board = fullFixture();
    expect(countByColumn(board.tasks, COLUMNS))
      .toEqual({backlog: 2, todo: 2, in_progress: 2, review: 1, done: 1});
    expect(columnTitle(COLUMNS, "in_progress")).toBe("In progress");
    expect(columnTitle(COLUMNS, "ghost")).toBe("ghost");
    expect(filterTasks(board.tasks, "Timers", board.agents, COLUMNS).map(item => item.id))
      .toEqual(["t1"]);
    expect(filterTasks(board.tasks, "zzzz-no-such-task", board.agents, COLUMNS)).toEqual([]);
    expect(filterTasks(board.tasks, "urgent", board.agents, COLUMNS).map(item => item.id))
      .toEqual(["t7"]);
    expect(filterTasks(board.tasks, "review urgent", board.agents, COLUMNS).map(item => item.id))
      .toEqual(["t7"]);
    const stages = visibleStageCounts(board.tasks,
      filterTasks(board.tasks, "Timers", board.agents, COLUMNS), COLUMNS);
    expect(stages.map(stage => [stage.id, stage.total, stage.visible])).toEqual([
      ["backlog", 2, 1], ["todo", 2, 0], ["in_progress", 2, 0], ["review", 1, 0], ["done", 1, 0],
    ]);
    expect(stageDescription("In progress", 2)).toContain("Move a card to Review");
    expect(stageDescription("Custom lane", 0)).toBe("Stage 1 of the workflow.");
  });
});

test.describe("taskboard (isolated harness)", () => {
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

  test("renders pill perspectives, canonical lanes, cards, counts and metadata", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByRole("tablist")).toBeVisible();
    await expect(page.getByRole("tab")).toHaveCount(6);
    await expect(page.getByTestId("tb-tab-all")).toContainText("All tasks");
    await expect(page.getByTestId("tb-tab-all")).toContainText("2");
    await expect(page.getByTestId("tb-tab-all")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("tb-tab-backlog")).toContainText("1");
    await expect(page.getByTestId("tb-tab-todo")).toContainText("1");
    await expect(page.getByTestId("tb-tab-in_progress")).toContainText("0");
    await expect(page.getByTestId("tb-column")).toHaveCount(5);
    await expect(page.getByTestId("tb-total")).toHaveText("2 cards");
    await expect(page.getByTestId("tb-count-backlog")).toHaveText("1");
    await expect(page.getByTestId("tb-count-todo")).toHaveText("1");
    const card = page.locator('[data-testid="tb-card"][data-task="t1"]');
    await expect(card).toContainText("Ship login");
    await expect(card).toContainText("High");
    await expect(card).toContainText("Ada");
    await expect(card).toContainText("auth");
    await expect(card).toContainText("2026-12-31");
    await expect(page.getByTestId("tb-error")).toHaveCount(0);
    await expect(page.getByTestId("tb-empty")).toHaveCount(0);
  });

  test("lane add opens the contextual create form and reloads the new card", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const todo = page.locator('[data-testid="tb-column"][data-column="todo"]');
    await todo.getByRole("button", {name: "Add task to To do column"}).click();
    await expect(page.locator(".tb-create")).toBeVisible();
    await expect(page.getByLabel("New task column")).toHaveValue("todo");
    await expect(page.getByTestId("tb-new-task")).toHaveAttribute("aria-expanded", "true");
    await page.getByLabel("New task title").fill("Review docs");
    await page.getByRole("button", {name: "Create task"}).click();
    await expect(page.getByTestId("tb-detail")).toBeVisible();
    await expect(todo.getByTestId("tb-card")).toHaveCount(2);
    await page.getByRole("button", {name: "Close task details"}).click();
    await expect(todo.getByTestId("tb-card").filter({hasText: "Review docs"})).toBeVisible();
    const create = api.requests.find(request => request.method === "POST"
      && request.path.endsWith("/taskboard-tasks"));
    expect(create?.body).toEqual({title: "Review docs", column: "todo", priority: "medium"});
  });

  test("header create form creates a task and opens its detail", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByRole("button", {name: "New task"}).click();
    await expect(page.locator(".tb-create")).toBeVisible();
    await page.getByLabel("New task title").fill("Plan release");
    await page.getByLabel("New task column").selectOption("in_progress");
    await page.getByLabel("New task priority").selectOption("urgent");
    await page.getByRole("button", {name: "Create task"}).click();
    await expect(page.getByTestId("tb-detail")).toBeVisible();
    await expect(page.getByTestId("tb-detail").getByLabel("Title")).toHaveValue("Plan release");
    const create = api.requests.find(request => request.method === "POST"
      && request.path.endsWith("/taskboard-tasks"));
    expect(create?.body).toMatchObject({title: "Plan release", column: "in_progress", priority: "urgent"});
    await expect(page.locator('[data-testid="tb-column"][data-column="in_progress"]'))
      .toContainText("Plan release");
  });

  test("accessible card buttons advance a card, persist the move and report feedback", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const card = page.locator('[data-testid="tb-card"][data-task="t1"]');
    await card.getByRole("button", {name: "Move Ship login to To do"}).click();
    await expect(page.locator('[data-testid="tb-column"][data-column="todo"]')
      .locator('[data-testid="tb-card"][data-task="t1"]')).toBeVisible();
    const move = api.requests.find(request => request.method === "POST"
      && request.path.includes(":move"));
    expect(move?.body).toMatchObject({column: "todo", expected_revision: 1});
    await expect(page.getByTestId("tb-toast")).toHaveText("Moved Ship login to To do");
    await expect(page.getByTestId("tb-count-backlog")).toHaveText("0");
    await expect(page.getByTestId("tb-count-todo")).toHaveText("2");
  });

  test("drag and drop moves a card onto another column", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const card = page.locator('[data-testid="tb-card"][data-task="t1"]');
    const review = page.locator('[data-testid="tb-column"][data-column="review"]');
    await card.dragTo(review);
    await expect(review.locator('[data-testid="tb-card"][data-task="t1"]')).toBeVisible();
    const move = api.requests.find(request => request.method === "POST"
      && request.path.includes(":move"));
    expect(move?.body).toMatchObject({column: "review"});
  });

  test("dragging downward onto a later card inserts before the target", async ({page}) => {
    const state = {payload: fixture({tasks: [
      task({id: "a", title: "Alpha", column: "backlog", position: 0}),
      task({id: "b", title: "Beta", column: "backlog", position: 1}),
      task({id: "c", title: "Gamma", column: "backlog", position: 2}),
    ]})};
    const api = await stub(page, state);
    await page.goto(HARNESS);
    await page.locator('[data-testid="tb-card"][data-task="a"]')
      .dragTo(page.locator('[data-testid="tb-card"][data-task="c"]'));
    await expect.poll(() => api.requests.filter(request => request.method === "POST"
      && request.path.includes(":move")).length).toBe(1);
    const move = api.requests.find(request => request.method === "POST"
      && request.path.includes(":move"));
    expect(move?.body).toMatchObject({column: "backlog", index: 1});
    const order = state.payload.tasks.filter(item => item.column === "backlog")
      .sort((left, right) => left.position - right.position).map(item => item.id);
    expect(order).toEqual(["b", "a", "c"]);
  });

  test("detail edits and deletes with revision fencing", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.locator('[data-testid="tb-card"][data-task="t1"] .tb-card-main').click();
    const detail = page.getByTestId("tb-detail");
    await expect(detail).toBeVisible();
    await detail.getByLabel("Title").fill("Ship login v2");
    await detail.getByLabel("Priority").selectOption("urgent");
    await detail.getByLabel("Column").selectOption("done");
    await detail.getByLabel("Labels").fill("auth, api, auth");
    await detail.getByLabel("Assignee").selectOption("agent-1");
    await detail.getByRole("button", {name: "Save changes"}).click();
    await expect(detail.getByLabel("Title")).toHaveValue("Ship login v2");
    const patch = api.requests.find(request => request.method === "PATCH"
      && request.path.startsWith("taskboard-tasks/"));
    expect(patch?.body).toMatchObject({
      expected_revision: 1, title: "Ship login v2", column: "done", priority: "urgent",
      labels: ["auth", "api"], assignee_id: "agent-1",
    });
    await expect(page.locator('[data-testid="tb-column"][data-column="done"] [data-testid="tb-card"][data-task="t1"]'))
      .toContainText("Ship login v2");
    await detail.getByRole("button", {name: "Delete"}).click();
    const dialog = page.getByRole("dialog", {name: /Delete "Ship login v2"\?/});
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", {name: "Cancel"})).toBeFocused();
    await dialog.getByRole("button", {name: "Delete task"}).click();
    await expect(page.getByTestId("tb-detail")).toHaveCount(0);
    await expect(page.locator('[data-testid="tb-card"][data-task="t1"]')).toHaveCount(0);
    const remove = api.requests.find(request => request.method === "DELETE");
    expect(remove?.path).toBe("taskboard-tasks/t1");
  });

  test("an unsaved edit survives switching cards and a revision-only refresh", async ({page}) => {
    const state = {payload: fixture()};
    await stub(page, state);
    await page.goto(HARNESS);
    const card = (title: string) => page.getByTestId("tb-card").filter({hasText: title})
      .locator(".tb-card-main");
    await card("Ship login").click();
    await page.getByTestId("tb-detail").getByLabel("Title").fill("Ship login v2");
    await card("Write docs").click();
    await expect(page.getByTestId("tb-detail").getByLabel("Title")).toHaveValue("Write docs");
    await card("Ship login").click();
    await expect(page.getByTestId("tb-detail").getByLabel("Title")).toHaveValue("Ship login v2");
    state.payload.tasks[0].revision = 4;
    await page.getByTestId("harness-refresh").click();
    await expect(page.getByTestId("tb-detail").getByLabel("Title")).toHaveValue("Ship login v2");
  });

  test("detail drawer anchors to the right and the page never overflows horizontally", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page, {payload: fullFixture()});
    await page.goto(HARNESS);
    await page.locator('[data-testid="tb-card"][data-task="t1"] .tb-card-main').click();
    await expect(page.getByTestId("tb-detail")).toBeVisible();
    await expect.poll(() => page.evaluate(() => {
      const box = document.querySelector(".tb-detail")!.getBoundingClientRect();
      return Math.abs(document.documentElement.clientWidth - box.right);
    })).toBeLessThanOrEqual(1);
    const desktop = await page.evaluate(() => {
      const node = document.querySelector(".tb-detail")!;
      const box = node.getBoundingClientRect();
      const cs = getComputedStyle(node);
      return {position: cs.position, rightGap: document.documentElement.clientWidth - box.right,
        width: box.width, top: box.top, height: box.height,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth};
    });
    expect(desktop.position).toBe("fixed");
    expect(Math.abs(desktop.rightGap)).toBeLessThanOrEqual(1);
    expect(desktop.width).toBeGreaterThan(300);
    expect(desktop.width).toBeLessThanOrEqual(440);
    expect(desktop.top).toBe(0);
    expect(desktop.height).toBeGreaterThanOrEqual(880);
    expect(desktop.overflow).toBeLessThanOrEqual(0);
    await page.setViewportSize({width: 390, height: 844});
    const mobile = await page.evaluate(() => {
      const box = document.querySelector(".tb-detail")!.getBoundingClientRect();
      return {width: box.width, rightGap: document.documentElement.clientWidth - box.right,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth};
    });
    expect(mobile.width).toBeLessThanOrEqual(390.5);
    expect(Math.abs(mobile.rightGap)).toBeLessThanOrEqual(1);
    expect(mobile.overflow).toBeLessThanOrEqual(0);
  });

  test("a failed read clears the board instead of showing stale cards", async ({page}) => {
    const state: StubState = {payload: fixture()};
    await stub(page, state);
    await page.goto(HARNESS);
    await expect(page.getByTestId("tb-card")).toHaveCount(2);
    state.fail = true;
    await page.getByTestId("harness-refresh").click();
    await expect(page.getByTestId("tb-error")).toContainText("boom");
    await expect(page.getByTestId("tb-card")).toHaveCount(0);
    await expect(page.getByTestId("tb-empty")).toHaveCount(0);
  });

  test("a failed move reloads authoritative state instead of keeping the optimistic move", async ({page}) => {
    const state: StubState = {payload: fixture(), failMove: true};
    await stub(page, state);
    await page.goto(HARNESS);
    const card = page.locator('[data-testid="tb-card"][data-task="t1"]');
    await card.getByRole("button", {name: "Move Ship login to To do"}).click();
    await expect(page.getByTestId("tb-error")).toContainText("move failed");
    await expect(page.locator('[data-testid="tb-column"][data-column="backlog"] [data-testid="tb-card"][data-task="t1"]'))
      .toBeVisible();
    await expect(page.locator('[data-testid="tb-column"][data-column="todo"] [data-testid="tb-card"][data-task="t1"]'))
      .toHaveCount(0);
  });

  test("observer role is read-only in the board, cards and detail panel", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByTestId("harness-observer-role").click();
    await expect(page.getByTestId("tb-readonly")).toContainText("Observer view is read-only");
    await expect(page.getByTestId("tb-new-task")).toBeDisabled();
    await expect(page.getByRole("button", {name: "Add task to Backlog column"})).toBeDisabled();
    await expect(page.locator('[data-testid="tb-card"][data-task="t1"] .tb-card-move button')).toBeDisabled();
    await expect(page.locator(".tb-add")).toHaveCount(0);
    await page.locator('[data-testid="tb-card"][data-task="t1"] .tb-card-main').click();
    const detail = page.getByTestId("tb-detail");
    await expect(detail.getByTestId("tb-readonly")).toBeVisible();
    await expect(detail.getByLabel("Title")).toBeDisabled();
    await expect(detail.getByLabel("Column")).toBeDisabled();
    await expect(detail.getByRole("button", {name: "Save changes"})).toHaveCount(0);
    await expect(detail.getByRole("button", {name: "Delete"})).toHaveCount(0);
  });

  test("a project switch drops the previous board and reports the failure", async ({page}) => {
    const state: StubState = {payload: fixture(), failProject: "proj-2"};
    await stub(page, state);
    await page.goto(HARNESS);
    await expect(page.getByTestId("tb-card")).toHaveCount(2);
    await page.getByTestId("harness-switch-project").click();
    await expect(page.getByTestId("tb-card")).toHaveCount(0);
    await expect(page.getByTestId("tb-error")).toBeVisible();
    await expect(page.getByRole("tab")).toHaveCount(1);
    await expect(page.getByTestId("tb-tab-all")).toHaveAttribute("aria-selected", "true");
  });

  test("empty lanes keep a soft caption and desktop lanes sit side by side", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const caption = page.locator(".tb-column-empty").first();
    await expect(caption).toBeVisible();
    await expect(caption).toContainText("No cards here yet.");
    const layout = await page.evaluate(() => {
      const board = document.querySelector(".tb-columns")!;
      const lanes = [...document.querySelectorAll(".tb-column")].map(el => el.getBoundingClientRect());
      return {tracks: getComputedStyle(board).gridTemplateColumns.split(" ").length,
        count: lanes.length, lefts: lanes.map(box => Math.round(box.left)),
        widths: lanes.map(box => box.width),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth};
    });
    expect(layout.count).toBe(5);
    expect(layout.tracks).toBe(5);
    expect(Math.max(...layout.widths) - Math.min(...layout.widths)).toBeLessThanOrEqual(2);
    expect(layout.lefts).toEqual([...layout.lefts].sort((a, b) => a - b));
    expect(layout.overflow).toBeLessThanOrEqual(0);
    await page.setViewportSize({width: 390, height: 844});
    const mobile = await page.evaluate(() => {
      const board = document.querySelector(".tb-columns")!;
      const lanes = [...document.querySelectorAll(".tb-column")].map(el => el.getBoundingClientRect());
      return {tracks: getComputedStyle(board).gridTemplateColumns.split(" ").length,
        lefts: lanes.map(box => Math.round(box.left)), tops: lanes.map(box => Math.round(box.top)),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth};
    });
    expect(mobile.tracks).toBe(1);
    expect(new Set(mobile.lefts).size).toBe(1);
    expect(new Set(mobile.tops).size).toBe(5);
    expect(mobile.overflow).toBeLessThanOrEqual(0);
  });

  test("an empty board says so without an error", async ({page}) => {
    await stub(page, {payload: fixture({tasks: []})});
    await page.goto(HARNESS);
    await expect(page.getByTestId("tb-empty")).toContainText("No cards yet.");
    await expect(page.getByTestId("tb-error")).toHaveCount(0);
    await expect(page.getByTestId("tb-column")).toHaveCount(5);
  });

  test("zero cards renders one empty state with a primary add action and no column stubs", async ({page}) => {
    await stub(page, {payload: fixture({tasks: []})});
    await page.goto(HARNESS);
    await expect(page.getByTestId("tb-column")).toHaveCount(5);
    await expect(page.locator(".tb-column-empty")).toHaveCount(0);
    await expect(page.locator('[data-testid="tb-empty"]')).toHaveCount(1);
    await expect(page.getByTestId("tb-empty")).toContainText("No cards yet");
    const add = page.getByRole("button", {name: "Add your first task"});
    await expect(add).toBeVisible();
    await add.click();
    await expect(page.locator(".tb-create")).toBeVisible();
    await expect(page.getByLabel("New task title")).toBeVisible();
  });

  test("a failed board read renders one inline alert and clears it on a good refresh", async ({page}) => {
    const state = {payload: fixture(), fail: true};
    await stub(page, state);
    await page.goto(HARNESS);
    await expect(page.getByTestId("tb-error")).toBeVisible();
    await expect(page.locator('[role="alert"]')).toHaveCount(1);
    state.fail = false;
    await page.getByTestId("harness-refresh").click();
    await expect(page.getByTestId("tb-error")).toHaveCount(0);
    await expect(page.locator('[role="alert"]')).toHaveCount(0);
  });

  test("pill perspectives carry real counts and a column perspective shows flow and contextual add", async ({page}) => {
    const api = await stub(page, {payload: fullFixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("tb-tab-all")).toContainText("All tasks");
    await expect(page.getByTestId("tb-tab-all")).toContainText("8");
    await expect(page.getByTestId("tb-tab-backlog")).toContainText("Backlog");
    await expect(page.getByTestId("tb-tab-backlog")).toContainText("2");
    await expect(page.getByTestId("tb-tab-todo")).toContainText("2");
    await expect(page.getByTestId("tb-tab-in_progress")).toContainText("2");
    await expect(page.getByTestId("tb-tab-review")).toContainText("1");
    await expect(page.getByTestId("tb-tab-done")).toContainText("1");
    await expect(page.getByTestId("tb-count-in_progress")).toHaveText("2");
    await page.getByTestId("tb-tab-in_progress").click();
    await expect(page.getByTestId("tb-tab-in_progress")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("tb-tab-all")).toHaveAttribute("aria-selected", "false");
    await expect(page.getByTestId("tb-column")).toHaveCount(0);
    const focus = page.locator(".tb-focus");
    await expect(focus).toBeVisible();
    await expect(page.locator("#tb-focus-title")).toHaveText("In progress");
    await expect(page.getByTestId("tb-focus-count")).toContainText("2 cards");
    await expect(page.getByTestId("tb-flow-step")).toHaveCount(5);
    const current = page.locator('.tb-flow-step[aria-current="step"]');
    await expect(current).toHaveCount(1);
    await expect(current).toContainText("In progress");
    await expect(current.locator(".tb-flow-n")).toHaveText("2");
    await expect(focus).toContainText("Ship task board detail drawer");
    await expect(focus).toContainText("Write standup schedule docs");
    await expect(focus).not.toContainText("Audit timer retry copy");
    const add = page.getByRole("button", {name: "Add task to In progress"});
    await expect(add).toBeVisible();
    await add.click();
    await expect(page.getByTestId("tb-new-task")).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByLabel("New task column")).toHaveValue("in_progress");
    await expect(page.locator(".tb-newtask-hint")).toContainText("In progress");
    await page.getByLabel("New task title").fill("Context task");
    await page.getByRole("button", {name: "Create task"}).click();
    await expect(page.getByTestId("tb-detail").getByLabel("Title")).toHaveValue("Context task");
    await expect(page.getByTestId("tb-focus-count")).toContainText("3 cards");
    const create = api.requests.find(request => request.method === "POST"
      && request.path.endsWith("/taskboard-tasks"));
    expect(create?.body).toEqual({title: "Context task", column: "in_progress", priority: "medium"});
  });

  test("a focused move pill advances the card and updates counts with visible feedback", async ({page}) => {
    const api = await stub(page, {payload: fullFixture()});
    await page.goto(HARNESS);
    await page.getByTestId("tb-tab-in_progress").click();
    const focus = page.locator(".tb-focus");
    await focus.getByRole("button", {name: "Move Ship task board detail drawer to Review"}).click();
    await expect(page.getByTestId("tb-toast"))
      .toHaveText("Moved Ship task board detail drawer to Review");
    await expect(page.locator(".tb-focus")).not.toContainText("Ship task board detail drawer");
    await expect(page.getByTestId("tb-tab-in_progress")).toContainText("1");
    await expect(page.getByTestId("tb-tab-review")).toContainText("2");
    const move = api.requests.find(request => request.method === "POST"
      && request.path.includes(":move"));
    expect(move?.body).toMatchObject({column: "review", expected_revision: 1});
  });

  test("search narrows cards, updates perspective counts and offers a no-results clear", async ({page}) => {
    await stub(page, {payload: fullFixture()});
    await page.goto(HARNESS);
    const search = page.getByLabel("Search tasks");
    await search.fill("Timers");
    await expect(page.getByTestId("tb-card")).toHaveCount(1);
    await expect(page.getByTestId("tb-card")).toContainText("Audit timer retry copy");
    await expect(page.locator(".tb-matchcount")).toContainText("1 of 8 shown");
    await expect(page.getByTestId("tb-tab-all")).toContainText("1");
    await expect(page.getByTestId("tb-tab-backlog")).toContainText("1");
    await expect(page.getByTestId("tb-tab-todo")).toContainText("0");
    await page.getByRole("button", {name: "Clear search input"}).click();
    await expect(page.getByTestId("tb-card")).toHaveCount(8);
    await search.fill("zzzz-no-such-task");
    const noResults = page.getByTestId("tb-no-results");
    await expect(noResults).toBeVisible();
    await expect(noResults).toContainText("No matching tasks");
    await expect(noResults).toContainText("0 of 8 cards match");
    await noResults.getByRole("button", {name: "Clear search"}).click();
    await expect(page.getByTestId("tb-card")).toHaveCount(8);
    await expect(page.getByTestId("tb-tab-all")).toContainText("8");
    await expect(search).toHaveValue("");
  });

  test("the dominant New task bar validates an empty title and creates into Backlog", async ({page}) => {
    const api = await stub(page, {payload: fullFixture()});
    await page.goto(HARNESS);
    const bar = page.getByTestId("tb-new-task");
    await expect(bar).toBeVisible();
    const geometry = await page.evaluate(() => {
      const node = document.querySelector('[data-testid="tb-new-task"]')!;
      const box = node.getBoundingClientRect();
      const deck = document.querySelector(".tb-deck")!.getBoundingClientRect();
      const style = getComputedStyle(node);
      const label = document.querySelector(".tb-newtask-label")!;
      return {widthRatio: box.width / deck.width, height: box.height,
        background: style.backgroundColor, labelSize: parseFloat(getComputedStyle(label).fontSize)};
    });
    expect(geometry.widthRatio).toBeGreaterThan(0.85);
    expect(geometry.height).toBeGreaterThanOrEqual(54);
    expect(geometry.background).not.toBe("rgba(0, 0, 0, 0)");
    expect(geometry.labelSize).toBeGreaterThanOrEqual(14);
    await bar.click();
    await expect(page.locator(".tb-create")).toBeVisible();
    await expect(page.getByLabel("New task column")).toHaveValue("backlog");
    await page.getByRole("button", {name: "Create task"}).click();
    await expect(page.getByText("A task needs a title.")).toBeVisible();
    await expect(page.locator(".tb-create")).toBeVisible();
    await page.getByPlaceholder("What needs doing?").fill("Verification probe task");
    await page.getByRole("button", {name: "Create task"}).click();
    await expect(page.getByTestId("tb-total")).toHaveText("9 cards");
    await expect(page.getByTestId("tb-detail").getByLabel("Title")).toHaveValue("Verification probe task");
    const create = api.requests.find(request => request.method === "POST"
      && request.path.endsWith("/taskboard-tasks"));
    expect(create?.body).toEqual({title: "Verification probe task", column: "backlog", priority: "medium"});
  });

  test("perspective tabs support arrow, Home and End keyboard navigation", async ({page}) => {
    await stub(page, {payload: fullFixture()});
    await page.goto(HARNESS);
    await page.getByTestId("tb-tab-all").focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("tb-tab-backlog")).toBeFocused();
    await expect(page.getByTestId("tb-tab-backlog")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("End");
    await expect(page.getByTestId("tb-tab-done")).toBeFocused();
    await expect(page.getByTestId("tb-tab-done")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Home");
    await expect(page.getByTestId("tb-tab-all")).toBeFocused();
    await expect(page.getByTestId("tb-column")).toHaveCount(5);
  });

  test("observer read-only disables focused-stage add and advance controls", async ({page}) => {
    await stub(page, {payload: fullFixture()});
    await page.goto(HARNESS + "?role=observer");
    await expect(page.getByTestId("tb-readonly")).toContainText("Observer view is read-only");
    await expect(page.getByTestId("tb-new-task")).toBeDisabled();
    await page.getByTestId("tb-tab-review").click();
    const focus = page.locator(".tb-focus");
    await expect(focus).toBeVisible();
    await expect(page.getByRole("button", {name: "Add task to Review"})).toBeDisabled();
    await expect(focus.getByRole("button", {name: "Move Test observer read-only guard to Done"}))
      .toBeDisabled();
    await expect(focus.getByRole("button", {name: "Move Test observer read-only guard to In progress"}))
      .toBeDisabled();
    await page.locator('[data-testid="tb-card"][data-task="t7"] .tb-card-main').click();
    const detail = page.getByTestId("tb-detail");
    await expect(detail.getByTestId("tb-readonly")).toBeVisible();
    await expect(detail.getByLabel("Title")).toBeDisabled();
  });

  test("mobile 390 stacks lanes and focused stage without horizontal overflow", async ({page}) => {
    await page.setViewportSize({width: 390, height: 844});
    await stub(page, {payload: fullFixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("tb-column")).toHaveCount(5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0);
    await page.getByTestId("tb-tab-in_progress").click();
    const focus = page.locator(".tb-focus");
    await expect(focus).toBeVisible();
    const geometry = await page.evaluate(() => ({
      flowDisplay: getComputedStyle(document.querySelector(".tb-stage-flow")!).display,
      focusWidth: document.querySelector(".tb-focus")!.getBoundingClientRect().width,
      overflow: document.documentElement.scrollWidth - innerWidth,
    }));
    expect(geometry.flowDisplay).toBe("none");
    expect(geometry.focusWidth).toBeLessThanOrEqual(390.5);
    expect(geometry.overflow).toBeLessThanOrEqual(0);
    await page.getByTestId("tb-new-task").click();
    await expect(page.locator(".tb-create")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBeLessThanOrEqual(0);
  });

  test("operator triage opens the intake drawer with the card source and creates a task", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.locator('[data-testid="tb-card"][data-task="t1"] .tb-card-main').click();
    await expect(page.getByTestId("tb-detail")).toBeVisible();
    const trigger = page.getByTestId("taskboard-triage");
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveText("Triage to task");
    await trigger.click();
    await expect(page.getByTestId("intake-title")).toHaveValue("Drafted from card");
    const draft = api.requests.find(request => request.path === "projects/proj-1/intake:draft");
    expect(draft).toEqual({
      method: "POST", path: "projects/proj-1/intake:draft",
      body: {source: {kind: "taskboard_task", id: "t1", revision: 1}},
    });
    await page.getByTestId("intake-submit").click();
    await expect(page.getByTestId("intake-created")).toContainText("task_intake_1");
    await expect(page.getByTestId("intake-created")).toContainText("Task queued; nothing was dispatched.");
    const create = api.requests.find(request => request.path === "projects/proj-1/intake:create-task");
    expect(create).toEqual({
      method: "POST", path: "projects/proj-1/intake:create-task",
      body: {
        source: {kind: "taskboard_task", id: "t1", revision: 1},
        expected_source_revision: 1,
        title: "Drafted from card",
        description: "Card details",
        priority: "medium",
        scope_ids: [],
        required_capabilities: ["review"],
      },
    });
  });

  test("triage is visible for admin on a card detail", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS + "?role=admin");
    await page.locator('[data-testid="tb-card"][data-task="t1"] .tb-card-main').click();
    await expect(page.getByTestId("tb-detail")).toBeVisible();
    await expect(page.getByTestId("taskboard-triage")).toBeVisible();
  });

  for (const role of ["observer", "agent"]) {
    test(`triage is hidden for ${role} on a card detail`, async ({page}) => {
      const api = await stub(page, {payload: fixture()});
      await page.goto(`${HARNESS}?role=${role}`);
      await page.locator('[data-testid="tb-card"][data-task="t1"] .tb-card-main').click();
      await expect(page.getByTestId("tb-detail")).toBeVisible();
      await expect(page.getByTestId("taskboard-triage")).toHaveCount(0);
      expect(api.requests.some(request => request.path.includes("intake:"))).toBe(false);
    });
  }
});

type RequestRecord = {method: string; path: string; body: unknown};
type IntakeFailure = {status: number; code: string; message: string};
type StubState = {payload: TaskboardPayload; fail?: boolean; failMove?: boolean; failProject?: string;
  intakeDraftFailure?: IntakeFailure | null; intakeCreateFailure?: IntakeFailure | null;
  requests?: RequestRecord[]};
type Stubbed = Omit<StubState, "requests"> & {requests: RequestRecord[]};

async function stub(page: Page, state: StubState): Promise<Stubbed> {
  state.requests = state.requests ?? [];
  const requests = state.requests;
  await page.route("**/v1/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/v1\//, "");
    let body: unknown = null;
    try { body = request.postDataJSON(); } catch { body = null; }
    requests.push({method: request.method(), path, body});
    if (state.fail) return fail(route, 500, "boom");
    if (request.method() === "GET" && /^projects\/[^/]+\/taskboard$/.test(path)) {
      const project = decodeURIComponent(path.split("/")[1]);
      if (project === state.failProject) return fail(route, 404, "not found");
      return ok(route, {...state.payload, project_id: project});
    }
    if (request.method() === "POST" && /^projects\/[^/]+\/taskboard-tasks$/.test(path)) {
      const payload = body as Record<string, unknown>;
      const column = String(payload.column ?? "backlog");
      const project = decodeURIComponent(path.split("/")[1]);
      const created = task({
        ...payload, id: `new-${state.payload.tasks.length + 1}`, project_id: project,
        title: String(payload.title), description: String(payload.description ?? ""),
        column, position: state.payload.tasks.filter(item => item.column === column).length,
        priority: (payload.priority as TaskboardTask["priority"]) ?? "medium",
        labels: (payload.labels as string[]) ?? [], assignee_id: (payload.assignee_id as string) ?? null,
        due_date: (payload.due_date as string) ?? null, revision: 1,
      });
      state.payload.tasks.push(created);
      state.payload.counts[column] = (state.payload.counts[column] ?? 0) + 1;
      return ok(route, created);
    }
    const patch = path.match(/^taskboard-tasks\/([^/]+)$/);
    if (request.method() === "PATCH" && patch) {
      const id = decodeURIComponent(patch[1]);
      const item = state.payload.tasks.find(candidate => candidate.id === id);
      const payload = body as Record<string, unknown>;
      if (!item) return fail(route, 404, "not found");
      if (payload.expected_revision !== item.revision) return fail(route, 412, "revision conflict");
      Object.assign(item, payload);
      item.revision += 1;
      item.updated_at = "2026-12-17T11:00:00Z";
      return ok(route, item);
    }
    const move = path.match(/^taskboard-tasks\/([^/]+):move$/);
    if (request.method() === "POST" && move) {
      if (state.failMove) return fail(route, 500, "move failed");
      const id = decodeURIComponent(move[1]);
      const item = state.payload.tasks.find(candidate => candidate.id === id);
      const payload = body as Record<string, unknown>;
      if (!item) return fail(route, 404, "not found");
      if (payload.expected_revision !== item.revision) return fail(route, 412, "revision conflict");
      state.payload.tasks = moveCard(state.payload.tasks, id, String(payload.column), Number(payload.index));
      renumber(state.payload.tasks);
      for (const column of COLUMNS) state.payload.counts[column.id] = 0;
      for (const candidate of state.payload.tasks) {
        state.payload.counts[candidate.column] = (state.payload.counts[candidate.column] ?? 0) + 1;
      }
      const updated = state.payload.tasks.find(candidate => candidate.id === id)!;
      updated.revision += 1;
      return ok(route, updated);
    }
    const remove = path.match(/^taskboard-tasks\/([^/]+)$/);
    if (request.method() === "DELETE" && remove) {
      const id = decodeURIComponent(remove[1]);
      const item = state.payload.tasks.find(candidate => candidate.id === id);
      if (!item) return fail(route, 404, "not found");
      const payload = body as Record<string, unknown>;
      if (payload.expected_revision !== item.revision) return fail(route, 412, "revision conflict");
      state.payload.tasks = state.payload.tasks.filter(candidate => candidate.id !== id);
      state.payload.counts[item.column] = Math.max(0, (state.payload.counts[item.column] ?? 1) - 1);
      return ok(route, {deleted: true, id});
    }
    if (request.method() === "POST" && /^projects\/[^/]+\/intake:draft$/.test(path)) {
      if (state.intakeDraftFailure) {
        const failure = state.intakeDraftFailure;
        return fail(route, failure.status, failure.message, failure.code);
      }
      const payload = body as {source?: {kind?: string; id?: string; revision?: number}};
      return ok(route, {
        source: payload.source,
        draft: {
          title: "Drafted from card", description: "Card details",
          suggested_priority: "medium", required_capabilities: ["review"],
          note: "Draft only. No task was created.",
        },
      });
    }
    if (request.method() === "POST" && /^projects\/[^/]+\/intake:create-task$/.test(path)) {
      if (state.intakeCreateFailure) {
        const failure = state.intakeCreateFailure;
        return fail(route, failure.status, failure.message, failure.code);
      }
      return ok(route, {id: "task_intake_1"});
    }
    return fail(route, 404, "not found");
  });
  return {...state, requests};
}

async function ok(route: Route, data: unknown) {
  await route.fulfill({status: 200, contentType: "application/json",
    body: JSON.stringify({data})});
}

async function fail(route: Route, status: number, message: string, code = "failed") {
  await route.fulfill({status, contentType: "application/json",
    body: JSON.stringify({error: {code, message, retryable: false}})});
}

async function waitForHarness() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(HARNESS);
      if (response.ok) return;
    } catch { /* not ready */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error("taskboard harness did not start");
}
