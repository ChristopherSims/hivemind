import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  asTaskboardPayload, assigneeName, dropOnCardIndex, isOverdue, moveCard, parseLabels,
  tasksByColumn, type TaskboardPayload, type TaskboardTask,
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

  test("renders canonical columns, cards, counts and metadata", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("tb-column")).toHaveCount(5);
    await expect(page.getByTestId("tb-total")).toHaveText("2");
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

  test("quick-add creates a card in the column and shows it after reload", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const todo = page.locator('[data-testid="tb-column"][data-column="todo"]');
    await todo.getByRole("button", {name: "Add task"}).click();
    await todo.getByLabel("Add task to To do").fill("Review docs");
    await todo.getByRole("button", {name: "Add", exact: true}).click();
    await expect(todo.getByTestId("tb-card")).toHaveCount(2);
    await expect(todo.getByTestId("tb-card").filter({hasText: "Review docs"})).toBeVisible();
    const create = api.requests.find(request => request.method === "POST"
      && request.path.endsWith("/taskboard-tasks"));
    expect(create?.body).toEqual({title: "Review docs", column: "todo"});
  });

  test("header create form creates a task and opens its detail", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByRole("button", {name: "New task"}).click();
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

  test("accessible column buttons move a card and persist the move", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const card = page.locator('[data-testid="tb-card"][data-task="t1"]');
    await card.getByRole("button", {name: "Move Ship login to To do"}).click();
    await expect(page.locator('[data-testid="tb-column"][data-column="todo"]')
      .locator('[data-testid="tb-card"][data-task="t1"]')).toBeVisible();
    const move = api.requests.find(request => request.method === "POST"
      && request.path.includes(":move"));
    expect(move?.body).toMatchObject({column: "todo", expected_revision: 1});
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
      .getByRole("button").first();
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

  test("detail opens beside the board and the page never overflows horizontally", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.locator('[data-testid="tb-card"][data-task="t1"] .tb-card-main').click();
    await expect(page.getByTestId("tb-detail")).toBeVisible();
    const grid = page.locator(".tb-body");
    expect((await grid.evaluate(e => getComputedStyle(e).gridTemplateColumns)).split(" ")).toHaveLength(2);
    const boxes = await page.evaluate(() => {
      const columns = document.querySelector(".tb-columns")!.getBoundingClientRect();
      const detail = document.querySelector(".tb-detail")!.getBoundingClientRect();
      const panel = document.querySelector(".taskboard-view")!.getBoundingClientRect();
      const buttons = [...document.querySelectorAll(".tb-head-actions button")];
      return {
        columnsRight: columns.right, detailLeft: detail.left,
        panelRight: panel.right,
        actionRight: Math.max(...buttons.map(button => button.getBoundingClientRect().right)),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(boxes.detailLeft).toBeGreaterThanOrEqual(boxes.columnsRight - 1);
    expect(boxes.actionRight).toBeLessThanOrEqual(boxes.panelRight + 1);
    expect(boxes.overflow).toBeLessThanOrEqual(0);
    await page.setViewportSize({width: 390, height: 844});
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
      .toBeLessThanOrEqual(0);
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

  test("observer role is read-only in the board and detail panel", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByTestId("harness-observer-role").click();
    await expect(page.getByTestId("tb-readonly")).toContainText("Observer view is read-only");
    await expect(page.getByRole("button", {name: "New task"})).toBeDisabled();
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
  });

  test("empty column captions are plain text and mobile columns carry a scroll cue", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const caption = page.locator(".tb-column-empty").first();
    await expect(caption).toBeVisible();
    const style = await caption.evaluate(el => {
      const cs = getComputedStyle(el);
      return {border: cs.borderTopStyle, radius: cs.borderTopLeftRadius};
    });
    expect(style.border).toBe("none");
    await page.setViewportSize({width: 390, height: 844});
    const board = await page.evaluate(() => {
      const columns = document.querySelector(".tb-columns")!;
      const column = document.querySelector(".tb-column")!;
      const cs = getComputedStyle(columns);
      return {snap: cs.scrollSnapType, mask: cs.maskImage,
        align: getComputedStyle(column).scrollSnapAlign,
        overflow: document.documentElement.scrollWidth - innerWidth};
    });
    expect(board.snap).toBe("x mandatory");
    expect(board.mask).not.toBe("none");
    expect(board.align).toBe("start");
    expect(board.overflow).toBeLessThanOrEqual(0);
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
});

type RequestRecord = {method: string; path: string; body: unknown};
type StubState = {payload: TaskboardPayload; fail?: boolean; failMove?: boolean; failProject?: string; requests?: RequestRecord[]};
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
    return fail(route, 404, "not found");
  });
  return {...state, requests};
}

async function ok(route: Route, data: unknown) {
  await route.fulfill({status: 200, contentType: "application/json",
    body: JSON.stringify({data})});
}

async function fail(route: Route, status: number, message: string) {
  await route.fulfill({status, contentType: "application/json",
    body: JSON.stringify({error: {code: "failed", message, retryable: false}})});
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
