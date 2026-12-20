import {test, expect, Page} from "@playwright/test";
import {spawn, ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";

// The workspace is exercised in an isolated vite dev server so it can be
// verified independently of the app shell. Every network call is stubbed
// with page.route; no real Hivemind store is touched.
const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
// 5210 is reserved for this harness (clear of 5197 thread pane, 5199
// timeline, 8766 python fixture); cleaned up in afterAll.
const HARNESS_PORT = 5210;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/task-run-workspace.html`;
let harness: ChildProcess | null = null;

async function waitForHarness() {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const response = await fetch(HARNESS);
      if (response.ok) return;
    } catch {
      // The dev server is still starting.
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`Harness server did not start at ${HARNESS}`);
}

type MockTask = {
  id: string; revision: number; title: string; status: string;
  created_at: string; priority: number; max_attempts: number;
  required_capabilities: string[]; plan_id: string | null; plan_key: string | null;
  plan_order: number; depends_on: string[]; external_dependency_ids: string[];
  scheduling: Record<string, unknown>; execution: Record<string, unknown> | null;
  execution_history_count: number; latest_execution: Record<string, unknown> | null;
  blocked?: Record<string, unknown> | null;
};

function scheduling(state = "queued", extra: Record<string, unknown> = {}) {
  return {state, attempts: 0, dispatches: 0, reassignments: 0, assigned_agent_id: null,
    escalated: false, escalation: null, retry_after: null, last_outcome: null,
    last_reconcile: null, attempt_history_count: 0, ...extra};
}

function mockTask(id: string, title: string, status: string, extra: Partial<MockTask> = {}): MockTask {
  return {
    id, revision: 3, title, status, created_at: "2026-01-01T00:00:00Z",
    priority: 0, max_attempts: 3, required_capabilities: [], plan_id: null,
    plan_key: null, plan_order: 0, depends_on: [], external_dependency_ids: [],
    scheduling: scheduling(), execution: null, execution_history_count: 0,
    latest_execution: null, ...extra,
  };
}

function fixtureTasks(): MockTask[] {
  return [
    mockTask("task-run-1", "Execute the migration", "running", {
      plan_id: "plan-1", plan_key: "migrate", priority: 10,
      scheduling: scheduling("dispatched", {assigned_agent_id: "agent-droid0001", attempts: 1}),
      execution: {id: "exec-1", run_id: "run-1", agent_id: "agent-droid0001",
        started_at: 1767225600, progress: 40, progress_basis: "agent_self_report"},
    }),
    mockTask("task-blocked-1", "Provision credentials", "queued", {
      depends_on: ["task-run-1"],
      blocked: {readiness: "blocked", readiness_scope: "task_only", blocker_count: 1,
        blockers: [{code: "dependency_incomplete", action: "wait", source: "scheduling"}],
        suggested_actions: ["wait"], authority: "explanation_snapshot_not_execution_permission"},
    }),
    mockTask("task-done-1", "Draft the plan", "completed", {
      execution_history_count: 3,
      latest_execution: {id: "exec-0", run_id: "run-0", agent_id: "agent-pi000002",
        started_at: 1767220000, progress: 100, progress_basis: "agent_self_report"},
    }),
    mockTask("task-failed-1", "Run the verifier", "failed", {
      scheduling: scheduling("queued", {attempts: 3, escalated: true,
        escalation: {reason: "review_requested", detail: "attempt budget exhausted"}}),
    }),
  ];
}

function workspacePage(tasks: MockTask[], project = "proj-1", extra: Record<string, unknown> = {}) {
  const byStatus: Record<string, number> = {};
  for (const task of tasks) byStatus[task.status] = (byStatus[task.status] ?? 0) + 1;
  return {
    project_id: project, snapshot_cursor: "a".repeat(64),
    tasks, task_count: tasks.length, tasks_has_more: false, next_offset: null,
    counts: {total: tasks.length, by_status: byStatus, truncated: false},
    plans: [{id: "plan-1", revision: 1, title: "Release plan",
      task_ids: ["task-run-1", "task-blocked-1"], task_count: 2}],
    plans_truncated: false, blocked_requests: null,
    ...extra,
  };
}

type MockControls = {
  failWorkspace: number;
  failFirstMutation: boolean;
  deferFirstMutation: boolean;
  failHistoryMore: boolean;
  /** HTTP status for the blocked-task request route; 0 means succeed. */
  failRequest: number;
  /** HTTP status for contract declaration; 0 means succeed. */
  failContract: number;
};

type MockHandles = {
  workspaceCalls: () => string[];
  mutations: () => {path: string; body: Record<string, unknown>; key: string | null}[];
  detailReads: () => number;
  historyReads: () => string[];
  releaseMutation: () => void;
};

async function installMocks(page: Page, options: {
  tasks?: MockTask[];
  /** `null` models a disabled feature; an empty list models an enabled one. */
  blockedRequests?: Record<string, unknown>[] | null;
  /** `undefined` models the disabled contract capability: the route is not published. */
  contracts?: Record<string, unknown>[] | undefined;
  gate?: Record<string, unknown>;
  /** What `GET /runs/{id}/artifacts` reports: the artifacts a submission can pin. */
  runArtifacts?: Record<string, unknown>[];
  /** The verdict the submit route answers with. */
  submitResult?: Record<string, unknown>;
  controls?: Partial<MockControls>;
} = {}): Promise<MockHandles> {
  const tasks = options.tasks ?? fixtureTasks();
  const controls: MockControls = {
    failWorkspace: 0, failFirstMutation: false, deferFirstMutation: false,
    failHistoryMore: false, failRequest: 0, failContract: 0, ...options.controls,
  };
  const workspaceCalls: string[] = [];
  const mutations: {path: string; body: Record<string, unknown>; key: string | null}[] = [];
  const historyReads: string[] = [];
  const requestStates = new Map<string, string>();
  const currentBlockedRequests = () => {
    if (!options.blockedRequests) return options.blockedRequests ?? null;
    return options.blockedRequests.map(request => ({
      ...request,
      state: requestStates.get(String(request.id)) ?? request.state,
    }));
  };
  let detailReads = 0;
  let mutationGate: Promise<void> | null = null;
  let releaseGate: (() => void) | null = null;
  await page.route("**/v1/streams**", route => route.abort());
  await page.route("**/v1/projects/*/task-workspace**", async route => {
    const url = route.request().url();
    workspaceCalls.push(url);
    if (controls.failWorkspace) {
      await route.fulfill({status: controls.failWorkspace,
        json: {error: {message: "forbidden", code: "forbidden"}}});
      return;
    }
    const project = url.includes("proj-2") ? "proj-2" : "proj-1";
    const visible = project === "proj-2"
      ? [mockTask("task-other-1", "Other project task", "queued")]
      : tasks;
    await route.fulfill({json: {data: workspacePage(visible, project, {
      blocked_requests: currentBlockedRequests()})}});
  });
  await page.route("**/v1/tasks/*/workspace-history**", async route => {
    const url = new URL(route.request().url());
    historyReads.push(url.toString());
    const offset = Number(url.searchParams.get("offset") ?? "0");
    if (controls.failHistoryMore && offset > 0) {
      await route.fulfill({status: 409,
        json: {error: {message: "snapshot_changed", code: "snapshot_changed"}}});
      return;
    }
    const entries = [
      {kind: "execution", id: "exec-2", outcome: "failed", progress: 80, started_at: 1767230000},
      {kind: "attempt", outcome: "failed", summary: "Verifier timed out", at: "2026-01-02T00:00:00Z"},
      {kind: "execution", id: "exec-1", outcome: "failed", progress: 40, started_at: 1767225000},
    ];
    const slice = entries.slice(offset, offset + 2);
    await route.fulfill({json: {data: {
      task_id: "task-done-1", revision: 3, entries: slice, count: slice.length,
      total: entries.length, has_more: offset + 2 < entries.length,
      next_offset: offset + 2 < entries.length ? offset + 2 : null,
      snapshot_cursor: "b".repeat(64),
      basis: "agent_self_reports_and_operator_actions",
    }}});
  });
  await page.route("**/v1/tasks/*", async route => {
    const url = route.request().url();
    if (url.includes(":reconcile") || url.includes(":handoff")) {
      if (controls.deferFirstMutation && mutations.length === 0) {
        mutationGate = new Promise<void>(resolve => { releaseGate = resolve; });
        await mutationGate;
      }
      if (controls.failFirstMutation && mutations.length === 0) {
        mutations.push({path: url, body: route.request().postDataJSON(),
          key: route.request().headers()["idempotency-key"] ?? null});
        await route.fulfill({status: 412,
          json: {error: {message: "revision_conflict", code: "revision_conflict"}}});
        return;
      }
      mutations.push({path: url, body: route.request().postDataJSON(),
        key: route.request().headers()["idempotency-key"] ?? null});
      await route.fulfill({json: {data: tasks[0]}});
      return;
    }
    detailReads += 1;
    const id = url.split("/v1/tasks/")[1];
    const task = tasks.find(item => item.id === id) ?? tasks[0];
    await route.fulfill({json: {data: {...task, description: "Detail body"}}});
  });
  await page.route("**/v1/runs/*/artifacts", async route => {
    await route.fulfill({json: {data: options.runArtifacts ?? []}});
  });
  await page.route("**/v1/artifact-contracts/*:submit", async route => {
    const request = route.request();
    mutations.push({path: request.url(), body: request.postDataJSON(),
      key: request.headers()["idempotency-key"] ?? null});
    await route.fulfill({json: {data: options.submitResult ?? {verdict: "satisfied",
      diagnostics: []}}});
  });
  await page.route("**/v1/artifact-contracts/*:revise", async route => {
    const request = route.request();
    mutations.push({path: request.url(), body: request.postDataJSON(),
      key: request.headers()["idempotency-key"] ?? null});
    await route.fulfill({json: {data: {id: "contract-a", revision: 3, status: "active"}}});
  });
  await page.route("**/v1/artifact-contracts/*:revoke", async route => {
    const request = route.request();
    mutations.push({path: request.url(), body: request.postDataJSON(),
      key: request.headers()["idempotency-key"] ?? null});
    await route.fulfill({json: {data: {id: "contract-a", revision: 3, status: "revoked"}}});
  });
  await page.route("**/v1/artifact-contracts", async route => {
    const request = route.request();
    mutations.push({path: request.url(), body: request.postDataJSON(),
      key: request.headers()["idempotency-key"] ?? null});
    if (controls.failContract) {
      await route.fulfill({status: controls.failContract, json: {error: {
        message: "contract_frozen", code: "contract_frozen"}}});
      return;
    }
    await route.fulfill({json: {data: {id: "contract-new", revision: 1, status: "active"}}});
  });
  // Artifact contracts. With no `contracts` option the capability is installed
  // disabled, so its routes are not published: a bare 404 with no protocol envelope.
  await page.route("**/v1/artifact-contracts:gate**", async route => {
    const url = new URL(route.request().url());
    const dependency = url.searchParams.get("dependency_id") ?? "";
    await route.fulfill({json: {data: options.gate ?? {
      approved: false, reason: "contract_unsubmitted",
      task_id: url.searchParams.get("task_id"), dependency_id: dependency,
      diagnostics: [{output: "design.json", code: "missing_submission"}],
    }}});
  });
  await page.route("**/v1/projects/*/artifact-contracts**", async route => {
    if (options.contracts === undefined) {
      await route.fulfill({status: 404, json: {detail: "Not Found"}});
      return;
    }
    await route.fulfill({json: {data: options.contracts}});
  });
  await page.route("**/v1/blocked-task-requests/*", async route => {
    const url = route.request().url();
    const body = route.request().postDataJSON() as Record<string, unknown> | null;
    const match = url.match(/blocked-task-requests\/([^:]+):(acknowledge|resolve)/);
    if (match) {
      const [, id, action] = match;
      if (action === "acknowledge") requestStates.set(id, "acknowledged");
      else requestStates.set(id, body?.outcome === "declined" ? "declined" : "resolved");
    }
    if (url.includes(":acknowledge") || url.includes(":resolve")) {
      mutations.push({path: url, body: body ?? {},
        key: route.request().headers()["idempotency-key"] ?? null});
    }
    const id = match?.[1] ?? "req-1";
    await route.fulfill({json: {data: {id, state: requestStates.get(id) ?? "acknowledged"}}});
  });
  // Filing a request. Only reachable when the page reports the feature enabled.
  await page.route("**/v1/projects/*/blocked-tasks:request", async route => {
    const url = route.request().url();
    if (controls.failRequest) {
      mutations.push({path: url, body: route.request().postDataJSON(),
        key: route.request().headers()["idempotency-key"] ?? null});
      await route.fulfill({status: controls.failRequest,
        json: {error: {message: "forbidden", code: "forbidden"}}});
      return;
    }
    mutations.push({path: url, body: route.request().postDataJSON(),
      key: route.request().headers()["idempotency-key"] ?? null});
    await route.fulfill({json: {data: {id: "req-new", state: "open"}}});
  });
  return {
    workspaceCalls: () => workspaceCalls,
    mutations: () => mutations,
    detailReads: () => detailReads,
    historyReads: () => historyReads,
    releaseMutation: () => releaseGate?.(),
  };
}

test.describe("task run workspace (isolated harness)", () => {
  test.beforeAll(async () => {
    harness = spawn(process.execPath,
      ["node_modules/vite/bin/vite.js", "--port", String(HARNESS_PORT), "--strictPort",
        "--host", "127.0.0.1"],
      {cwd: DASHBOARD, stdio: "ignore"});
    await waitForHarness();
  });

  test.afterAll(() => {
    harness?.kill();
    harness = null;
  });

  test("renders assignments, dependencies, blockers, and bounded counts", async ({page}) => {
    await installMocks(page);
    await page.goto(HARNESS);
    const workspace = page.getByTestId("task-run-workspace");
    await expect(workspace).toBeVisible();
    await expect(page.getByTestId("trw-counts")).toContainText("Total");
    await expect(page.getByTestId("trw-counts")).toContainText("4");
    await expect(page.getByTestId("trw-task-task-run-1")).toContainText("Execute the migration");
    await expect(page.getByTestId("trw-task-task-run-1")).toContainText("self-reported");
    await expect(page.getByTestId("trw-task-task-run-1")).toContainText("Droid worker");
    await expect(page.getByTestId("trw-task-task-run-1")).toContainText("Release plan");
    await expect(page.getByTestId("trw-deps-task-blocked-1"))
      .toContainText("Blocked by 1 visible dependency");
    await expect(page.getByTestId("trw-blocked-task-blocked-1")).toContainText("1 blocker");
    await expect(page.getByTestId("trw-task-task-failed-1")).toContainText("Escalated");
  });

  test("selection loads fenced detail and paged history bound to the snapshot", async ({page}) => {
    const mocks = await installMocks(page);
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-done-1").click();
    const detail = page.getByTestId("trw-detail");
    await expect(detail).toBeVisible();
    await expect(detail).toContainText("Draft the plan");
    const history = page.getByTestId("trw-history");
    await expect(history).toContainText("self-reports");
    await expect(history.locator("li")).toHaveCount(2);
    // The first history read is bound to the page's snapshot cursor.
    expect(mocks.historyReads()[0]).toContain(`snapshot_cursor=${"a".repeat(64)}`);
    await page.getByTestId("trw-history-more").click();
    await expect(history.locator("li")).toHaveCount(3);
    // Follow-up pages stay bound to the cursor returned with the first page.
    expect(mocks.historyReads()[1]).toContain(`snapshot_cursor=${"b".repeat(64)}`);
    await page.getByTestId("trw-task-task-done-1").click();
    await expect(page.getByTestId("trw-detail")).toHaveCount(0);
  });

  test("parent-driven refreshVersion re-reads; no stream is opened", async ({page}) => {
    const mocks = await installMocks(page);
    await page.goto(HARNESS);
    await expect(page.getByTestId("trw-task-list")).toBeVisible();
    expect(mocks.workspaceCalls().length).toBe(1);
    await page.getByText("Push refresh").click();
    await expect.poll(() => mocks.workspaceCalls().length).toBe(2);
    expect(mocks.workspaceCalls()[1]).toContain("proj-1");
  });

  test("refresh clears then re-reads the still-visible selection", async ({page}) => {
    const mocks = await installMocks(page);
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-done-1").click();
    await expect(page.getByTestId("trw-detail")).toBeVisible();
    await expect(page.getByTestId("trw-history").locator("li")).toHaveCount(2);
    const detailsBefore = mocks.detailReads();
    const historiesBefore = mocks.historyReads().length;
    await page.getByText("Push refresh").click();
    // The selection survives (task still visible) but detail and history are
    // re-read from scratch, never kept from the previous snapshot.
    await expect.poll(() => mocks.detailReads()).toBe(detailsBefore + 1);
    await expect.poll(() => mocks.historyReads().length).toBe(historiesBefore + 1);
    await expect(page.getByTestId("trw-detail")).toContainText("Draft the plan");
    await expect(page.getByTestId("trw-history").locator("li")).toHaveCount(2);
  });

  test("project and permission switches clear protected evidence and reload", async ({page}) => {
    const mocks = await installMocks(page);
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-done-1").click();
    await expect(page.getByTestId("trw-detail")).toBeVisible();
    await page.getByText("Switch project").click();
    await expect(page.getByTestId("trw-task-task-other-1")).toBeVisible();
    // The previous project's selection and detail are gone.
    await expect(page.getByTestId("trw-detail")).toHaveCount(0);
    await expect(page.getByTestId("trw-task-task-done-1")).toHaveCount(0);
    await page.getByText("Rotate permissions").click();
    await expect.poll(() => mocks.workspaceCalls().length).toBe(3);
  });

  test("authorization failure clears evidence and reports via onError", async ({page}) => {
    await installMocks(page, {controls: {failWorkspace: 403}});
    await page.goto(HARNESS);
    await expect(page.getByRole("alert"))
      .toContainText("not authorized to view this task workspace");
    await expect(page.getByTestId("errors")).toContainText("not authorized");
    await expect(page.getByTestId("trw-task-list")).toHaveCount(0);
  });

  test("history paging failure clears protected history and detail", async ({page}) => {
    await installMocks(page, {controls: {failHistoryMore: true}});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-done-1").click();
    await expect(page.getByTestId("trw-history").locator("li")).toHaveCount(2);
    await page.getByTestId("trw-history-more").click();
    // The 409 snapshot drift drops the selection and all protected content.
    await expect(page.getByTestId("trw-detail")).toHaveCount(0);
    await expect(page.getByRole("alert")).toContainText("snapshot");
  });

  test("reconcile sends one frozen revision-fenced command with a stable key", async ({page}) => {
    const mocks = await installMocks(page);
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-failed-1").click();
    const actions = page.getByTestId("trw-actions");
    await expect(actions).toBeVisible();
    await actions.getByText("Requeue").click();
    const dialog = page.getByTestId("trw-confirm-dialog");
    await expect(dialog).toContainText("revision 3");
    await page.getByTestId("trw-action-reason").fill("Worker host lost power");
    await page.getByTestId("trw-action-confirm").click();
    await expect(dialog).toHaveCount(0);
    expect(mocks.mutations().length).toBe(1);
    const sent = mocks.mutations()[0];
    expect(sent.path).toContain("/v1/tasks/task-failed-1:reconcile");
    expect(sent.body).toEqual({expected_revision: 3, action: "requeue",
      reason: "Worker host lost power"});
    expect(sent.key).toBeTruthy();
  });

  test("a second action works after a successful one (busy never strands)", async ({page}) => {
    const mocks = await installMocks(page);
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-failed-1").click();
    await page.getByTestId("trw-actions").getByText("Requeue").click();
    await page.getByTestId("trw-action-reason").fill("First recovery");
    await page.getByTestId("trw-action-confirm").click();
    await expect(page.getByTestId("trw-confirm-dialog")).toHaveCount(0);
    await expect.poll(() => mocks.mutations().length).toBe(1);
    // The reload/re-read after success must leave actions usable.
    const actions = page.getByTestId("trw-actions");
    await expect(actions).toBeVisible();
    await actions.getByText("Escalate").click();
    await page.getByTestId("trw-action-reason").fill("Second recovery");
    await page.getByTestId("trw-action-confirm").click();
    await expect(page.getByTestId("trw-confirm-dialog")).toHaveCount(0);
    await expect.poll(() => mocks.mutations().length).toBe(2);
    expect(mocks.mutations()[1].body).toEqual({expected_revision: 3, action: "escalate",
      reason: "Second recovery"});
  });

  test("a parent refresh while an action is in flight does not strand the write", async ({page}) => {
    const mocks = await installMocks(page, {controls: {deferFirstMutation: true}});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-failed-1").click();
    await page.getByTestId("trw-actions").getByText("Requeue").click();
    await page.getByTestId("trw-action-reason").fill("In-flight recovery");
    await page.getByTestId("trw-action-confirm").click();
    await expect(page.getByTestId("trw-action-confirm")).toContainText("Working…");
    // The parent SSE bump reloads the page mid-write (dispatched directly:
    // the modal dialog overlays the shell button).
    await page.getByText("Push refresh").dispatchEvent("click");
    mocks.releaseMutation();
    await expect(page.getByTestId("trw-confirm-dialog")).toHaveCount(0);
    await expect.poll(() => mocks.mutations().length).toBe(1);
    // The workspace is usable immediately afterwards; the selection was
    // re-read after the write, so the detail actions are already visible.
    const actions = page.getByTestId("trw-actions");
    await expect(actions).toBeVisible();
    await actions.getByText("Escalate").click();
    await page.getByTestId("trw-action-reason").fill("Post-refresh action");
    await page.getByTestId("trw-action-confirm").click();
    await expect.poll(() => mocks.mutations().length).toBe(2);
  });

  test("a failed action replays the exact frozen payload and key on retry", async ({page}) => {
    const mocks = await installMocks(page, {controls: {failFirstMutation: true}});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-failed-1").click();
    await page.getByTestId("trw-actions").getByText("Requeue").click();
    await page.getByTestId("trw-action-reason").fill("Original reason");
    await page.getByTestId("trw-action-confirm").click();
    const dialog = page.getByTestId("trw-confirm-dialog");
    await expect(dialog).toContainText("revision_conflict");
    await expect(page.getByTestId("trw-frozen-note")).toBeVisible();
    // Fields are locked: no changed command can be produced for this key.
    await expect(page.getByTestId("trw-action-reason")).toBeDisabled();
    await expect(page.getByTestId("trw-action-confirm")).toContainText("Retry exact command");
    await page.getByTestId("trw-action-confirm").click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => mocks.mutations().length).toBe(2);
    const [first, second] = mocks.mutations();
    expect(first.body).toEqual({expected_revision: 3, action: "requeue",
      reason: "Original reason"});
    expect(second.body).toEqual(first.body);
    expect(second.key).toBe(first.key);
  });

  test("handoff freezes the chosen target agent into the command", async ({page}) => {
    const mocks = await installMocks(page);
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-run-1").click();
    await page.getByTestId("trw-actions").getByText("Hand off…").click();
    await page.getByTestId("trw-handoff-target").selectOption("agent-pi000002");
    await page.getByTestId("trw-action-confirm").click();
    const sent = mocks.mutations()[0];
    expect(sent.path).toContain("/v1/tasks/task-run-1:handoff");
    expect(sent.body).toMatchObject({expected_revision: 3,
      target_agent_id: "agent-pi000002"});
  });

  test("non-operator roles see no mutation affordances", async ({page}) => {
    await installMocks(page);
    await page.goto(`${HARNESS}?role=agent`);
    await page.getByTestId("trw-task-task-failed-1").click();
    await expect(page.getByTestId("trw-detail")).toBeVisible();
    await expect(page.getByTestId("trw-actions")).toHaveCount(0);
  });

  test("blocked-task requests can be acknowledged through the canonical route", async ({page}) => {
    const mocks = await installMocks(page, {blockedRequests: [
      {id: "req-1", task_id: "task-blocked-1", state: "open", action: "retry_with_credentials"},
    ]});
    await page.goto(HARNESS);
    const requests = page.getByTestId("trw-requests");
    await expect(requests).toContainText("Provision credentials");
    await page.getByTestId("trw-ack-req-1").click();
    await expect.poll(() => mocks.mutations().length).toBe(1);
    expect(mocks.mutations()[0].path).toContain("/v1/blocked-task-requests/req-1:acknowledge");
  });

  test("a resolution request can be filed, with the exact revision and allowlisted action", async ({page}) => {
    // `blocked_requests: []` is the server's signal that requests are enabled:
    // an empty list is a working feature, `null` is a disabled one.
    const mocks = await installMocks(page, {blockedRequests: []});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-blocked-1").click();
    await page.getByTestId("trw-request-help-task-blocked-1").click();
    const form = page.getByTestId("trw-request-form");
    await expect(form).toBeVisible();
    await form.getByLabel("What is needed").selectOption("dependency_review");
    await form.getByLabel(/Note/).fill("Task-run-1 never finished");
    await form.getByRole("button", {name: "File request"}).click();
    await expect(page.getByTestId("trw-request-filed")).toContainText("Request recorded");
    const sent = mocks.mutations()[0];
    expect(sent.path).toContain("/v1/projects/proj-1/blocked-tasks:request");
    expect(sent.body).toEqual({task_id: "task-blocked-1", expected_task_revision: 3,
      action: "dependency_review", note: "Task-run-1 never finished"});
    expect(sent.key).toBeTruthy();
  });

  test("with requests disabled the affordance is absent, never a dead button", async ({page}) => {
    // `blocked_requests: null` means the server publishes no such route at all.
    await installMocks(page, {blockedRequests: null});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-blocked-1").click();
    await expect(page.getByTestId("trw-detail")).toBeVisible();
    await expect(page.getByTestId("trw-request-help-task-blocked-1")).toHaveCount(0);
    await expect(page.getByTestId("trw-request-form")).toHaveCount(0);
  });

  test("a refused request is reported and the key is released for the corrected attempt", async ({page}) => {
    const mocks = await installMocks(page, {blockedRequests: [], controls: {failRequest: 403}});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-blocked-1").click();
    await page.getByTestId("trw-request-help-task-blocked-1").click();
    await page.getByRole("button", {name: "File request"}).click();
    const error = page.getByTestId("trw-request-error");
    await expect(error).toHaveAttribute("data-kind", "refused");
    await expect(error).toContainText("not allowed to create");
    // Nothing was created, so the next attempt is a new intent under a new key.
    await page.getByTestId("trw-request-form").getByRole("button", {name: "File request"}).click();
    await expect.poll(() => mocks.mutations().length).toBe(2);
    expect(mocks.mutations()[1].key).not.toBe(mocks.mutations()[0].key);
  });

  test("contracts bound to the task are listed with their declared bounds", async ({page}) => {
    await installMocks(page, {contracts: [
      {id: "contract-a", revision: 2, title: "Release evidence", status: "active",
        task_id: "task-blocked-1", outputs: [
          {name: "design.json", type: "json", schema: {type: "object"}},
          {name: "notes.md", type: "text", media_type: "text/markdown", max_length: 4000},
        ]},
      {id: "contract-b", revision: 1, title: "Old shape", status: "revoked",
        task_id: "task-blocked-1", outputs: [{name: "bundle.zip", type: "file",
          media_type: "application/zip", max_bytes: 1048576, checks: ["sha256"]}]},
    ]});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-blocked-1").click();
    const panel = page.getByTestId("trw-contracts");
    await expect(panel).toBeVisible();
    await expect(page.getByTestId("trw-contracts-counts")).toHaveText(
      "1 active, 1 revoked.");
    const first = page.getByTestId("trw-contract-contract-a");
    await expect(first).toContainText("Release evidence");
    await expect(first).toContainText("design.json · json");
    await expect(first).toContainText("schema declared");
    await expect(first).toContainText("text/markdown");
    await expect(first).toContainText("at most 4000 chars");
    const revoked = page.getByTestId("trw-contract-contract-b");
    await expect(revoked).toContainText("Revoked");
    // A revoked contract holds its dependents; that consequence is stated, not implied.
    await expect(revoked).toContainText("holds its dependents");
    await expect(revoked).toContainText("at most 1048576 bytes, checks: sha256");
  });

  test("with contracts disabled the panel is absent, not empty", async ({page}) => {
    // The capability publishes no routes when disabled: a bare 404, no protocol code.
    await installMocks(page);
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-blocked-1").click();
    await expect(page.getByTestId("trw-detail")).toBeVisible();
    await expect(page.getByTestId("trw-contracts")).toHaveCount(0);
    await expect(page.getByTestId("trw-contracts-error")).toHaveCount(0);
  });

  test("a dependency gate is evaluated only when asked", async ({page}) => {
    await installMocks(page, {contracts: []});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-blocked-1").click();
    await expect(page.getByTestId("trw-contracts-empty")).toContainText(
      "Nothing is promised");
    const row = page.getByTestId("trw-gate-task-run-1");
    await expect(row).toContainText("Execute the migration");
    // No verdict exists until the operator asks for one: the panel does not fan out
    // one gate read per dependency on open.
    await expect(page.getByTestId("trw-gate-verdict-task-run-1")).toHaveCount(0);
    await row.getByRole("button", {name: "Check gate"}).click();
    const verdict = page.getByTestId("trw-gate-verdict-task-run-1");
    await expect(verdict).toHaveText("Deferred: contract_unsubmitted (missing_submission)");
    await expect(verdict).toHaveClass(/trw-gate-verdict--deferred/);
  });

  test("declaring a contract sends only the fields its output type accepts", async ({page}) => {
    const mocks = await installMocks(page, {contracts: []});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-blocked-1").click();
    await page.getByTestId("trw-contract-open").click();
    const form = page.getByTestId("trw-contract-form");
    await form.getByLabel("Title").fill("Release evidence");
    await form.getByLabel("Output 1 name").fill("design.json");
    await form.getByLabel("Output 1 schema").fill('{"type":"object"}');
    // A second output of a different type: the form must not carry the json schema over.
    await form.getByRole("button", {name: "Add output"}).click();
    await form.getByLabel("Output 2 name").fill("notes.md");
    await form.getByLabel("Output 2 type").selectOption("text");
    await form.getByLabel("Output 2 maximum length").fill("4000");
    await form.getByTestId("trw-contract-submit").click();
    await expect(page.getByTestId("trw-contract-created")).toContainText("Contract recorded");
    expect(mocks.mutations()).toHaveLength(1);
    expect(mocks.mutations()[0].path).toContain("/v1/artifact-contracts");
    expect(mocks.mutations()[0].body).toEqual({
      project_id: "proj-1", task_id: "task-blocked-1", title: "Release evidence",
      outputs: [
        {name: "design.json", type: "json", schema: {type: "object"}},
        {name: "notes.md", type: "text", media_type: "text/markdown", max_length: 4000},
      ]});
    expect(mocks.mutations()[0].key).toBeTruthy();
  });

  test("revoking asks once, names the consequence, and sends the revision it saw", async ({page}) => {
    const mocks = await installMocks(page, {contracts: [
      {id: "contract-a", revision: 2, title: "Release evidence", status: "active",
        task_id: "task-blocked-1", outputs: [{name: "design.json", type: "json",
          schema: {type: "object"}}]},
    ]});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-blocked-1").click();
    await page.getByTestId("trw-contract-revoke-contract-a").click();
    const confirm = page.getByTestId("trw-contract-confirm-contract-a");
    await expect(confirm).toContainText("dependents stay held");
    // The first click only opens the confirmation; nothing is sent until the second.
    expect(mocks.mutations()).toHaveLength(0);
    await page.getByTestId("trw-contract-revoke-confirm-contract-a").click();
    await expect(page.getByTestId("trw-contract-created")).toContainText("revoked");
    const sent = mocks.mutations()[0];
    expect(sent.path).toContain("/v1/artifact-contracts/contract-a:revoke");
    expect(sent.body).toEqual({expected_revision: 2});
    expect(sent.key).toBeTruthy();
  });

  test("revising seeds the editor from the contract and sends the revision it saw", async ({page}) => {
    const mocks = await installMocks(page, {contracts: [
      {id: "contract-a", revision: 2, title: "Release evidence", status: "active",
        task_id: "task-blocked-1", outputs: [
          {name: "design.json", type: "json", schema: {type: "object"}},
          {name: "notes.md", type: "text", media_type: "text/markdown", max_length: 4000},
        ]},
    ]});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-blocked-1").click();
    await page.getByTestId("trw-contract-revise-contract-a").click();
    const form = page.getByTestId("trw-contract-form");
    // Seeded from the contract: the operator edits a promise, not a blank form.
    await expect(form.getByLabel("Title")).toHaveValue("Release evidence");
    await expect(form.getByLabel("Output 1 name")).toHaveValue("design.json");
    await expect(form.getByLabel("Output 1 schema")).toContainText("\"object\"");
    await expect(form.getByLabel("Output 2 maximum length")).toHaveValue("4000");
    await form.getByLabel("Output 2 maximum length").fill("8000");
    await form.getByTestId("trw-contract-submit").click();
    await expect(page.getByTestId("trw-contract-created")).toContainText("revised");
    const sent = mocks.mutations()[0];
    expect(sent.path).toContain("/v1/artifact-contracts/contract-a:revise");
    // The title is unchanged, so it is not re-sent: a revision must change something else.
    expect(sent.body).toEqual({expected_revision: 2, outputs: [
      {name: "design.json", type: "json", schema: {type: "object"}},
      {name: "notes.md", type: "text", media_type: "text/markdown", max_length: 8000},
    ]});
  });

  test("submitting evidence pins the artifact, its revision and the server's checksum", async ({page}) => {
    const digest = "c".repeat(64);
    const mocks = await installMocks(page, {
      contracts: [{id: "contract-a", revision: 2, title: "Release evidence", status: "active",
        task_id: "task-run-1", outputs: [{name: "report", type: "json",
          schema: {type: "object"}}]}],
      runArtifacts: [{id: "art-1", revision: 4, title: "report.json",
        media_type: "text/plain", sha256: digest}],
    });
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-run-1").click();
    await page.getByTestId("trw-contract-submit-open-contract-a").click();
    const form = page.getByTestId("trw-submit-form-contract-a");
    await form.getByLabel("Artifact for report").selectOption("art-1");
    await form.getByTestId("trw-submit-confirm-contract-a").click();
    await expect(page.getByTestId("trw-submit-verdict-contract-a"))
      .toHaveAttribute("data-ok", "true");
    const sent = mocks.mutations()[0];
    expect(sent.path).toContain("/v1/artifact-contracts/contract-a:submit");
    // The checksum is the one the server reported; the client never computes one.
    expect(sent.body).toEqual({
      contract_revision: 2, task_id: "task-run-1",
      run_id: "run-1", execution_id: "exec-1",
      artifacts: [{name: "report", artifact_id: "art-1", revision: 4, sha256: digest}],
    });
  });

  test("a rejected verdict keeps its diagnostics on screen", async ({page}) => {
    await installMocks(page, {
      contracts: [{id: "contract-a", revision: 2, title: "Release evidence", status: "active",
        task_id: "task-run-1", outputs: [{name: "report", type: "json",
          schema: {type: "object"}}]}],
      runArtifacts: [{id: "art-1", revision: 4, title: "report.json",
        media_type: "text/plain", sha256: "d".repeat(64)}],
      submitResult: {verdict: "rejected",
        diagnostics: ["output 'report': media_type 'text/plain' does not match contract 'x'"]},
    });
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-run-1").click();
    await page.getByTestId("trw-contract-submit-open-contract-a").click();
    await page.getByLabel("Artifact for report").selectOption("art-1");
    await page.getByTestId("trw-submit-confirm-contract-a").click();
    const verdict = page.getByTestId("trw-submit-verdict-contract-a");
    await expect(verdict).toHaveAttribute("data-ok", "false");
    await expect(verdict).toContainText("Rejected");
    await expect(verdict).toContainText("does not match contract");
    // A rejected verdict is recorded, not satisfied: no success notice appears.
    await expect(page.getByTestId("trw-contract-created")).toHaveCount(0);
  });

  test("with no current execution the form says what is missing", async ({page}) => {
    await installMocks(page, {
      contracts: [{id: "contract-a", revision: 2, title: "Release evidence", status: "active",
        task_id: "task-blocked-1", outputs: [{name: "report", type: "json",
          schema: {type: "object"}}]}],
    });
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-blocked-1").click();
    await page.getByTestId("trw-contract-submit-open-contract-a").click();
    await expect(page.getByTestId("trw-submit-nobinding"))
      .toContainText("no current execution");
    await expect(page.getByTestId("trw-submit-confirm-contract-a")).toHaveCount(0);
  });

  test("a malformed schema is refused locally, before any request", async ({page}) => {
    const mocks = await installMocks(page, {contracts: []});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-blocked-1").click();
    await page.getByTestId("trw-contract-open").click();
    const form = page.getByTestId("trw-contract-form");
    await form.getByLabel("Title").fill("Release evidence");
    await form.getByLabel("Output 1 name").fill("design.json");
    await form.getByLabel("Output 1 schema").fill("{not json");
    await form.getByTestId("trw-contract-submit").click();
    await expect(page.getByTestId("trw-contract-local"))
      .toContainText("the schema is not valid JSON");
    expect(mocks.mutations()).toHaveLength(0);
  });

  test("a refused declaration names the server's reason and releases the key", async ({page}) => {
    const mocks = await installMocks(page, {contracts: [], controls: {failContract: 409}});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-blocked-1").click();
    await page.getByTestId("trw-contract-open").click();
    const form = page.getByTestId("trw-contract-form");
    await form.getByLabel("Title").fill("Release evidence");
    await form.getByLabel("Output 1 name").fill("design.json");
    await form.getByLabel("Output 1 schema").fill('{"type":"object"}');
    await form.getByTestId("trw-contract-submit").click();
    const error = page.getByTestId("trw-contract-error");
    await expect(error).toHaveAttribute("data-kind", "refused");
    await expect(error).toContainText("contract_frozen");
    // Nothing was recorded, so the corrected attempt is a new intent under a new key.
    await page.getByTestId("trw-contract-submit").click();
    await expect.poll(() => mocks.mutations().length).toBe(2);
    expect(mocks.mutations()[1].key).not.toBe(mocks.mutations()[0].key);
  });

  test("ledger columns sort deterministically and derived counts filter the rows", async ({page}) => {
    await installMocks(page);
    await page.goto(HARNESS);
    const rows = page.locator(".trw-ltable tbody tr");
    const rowIds = () => rows.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-row")));
    // Default canonical status sort: failed first.
    await expect.poll(rowIds).toEqual([
      "task-failed-1", "task-run-1", "task-blocked-1", "task-done-1",
    ]);
    await expect(page.locator('th[data-col="status"]')).toHaveAttribute("aria-sort", "ascending");

    // Every ledger column is a sortable header button.
    for (const key of ["title", "status", "priority", "assignee", "plan", "blockers"]) {
      await expect(page.locator(`.trw-thbtn[data-sort="${key}"]`)).toBeVisible();
    }

    // Task: A to Z, then Z to A on the second click.
    await page.locator('.trw-thbtn[data-sort="title"]').click();
    await expect(page.locator('th[data-col="title"]')).toHaveAttribute("aria-sort", "ascending");
    await expect.poll(rowIds).toEqual([
      "task-done-1", "task-run-1", "task-blocked-1", "task-failed-1",
    ]);
    await page.locator('.trw-thbtn[data-sort="title"]').click();
    await expect(page.locator('th[data-col="title"]')).toHaveAttribute("aria-sort", "descending");
    await expect.poll(rowIds).toEqual([
      "task-failed-1", "task-blocked-1", "task-run-1", "task-done-1",
    ]);

    // Priority defaults to high to low; blockers defaults to most first.
    await page.locator('.trw-thbtn[data-sort="priority"]').click();
    await expect.poll(async () => (await rowIds())[0]).toBe("task-run-1");
    await page.locator('.trw-thbtn[data-sort="blockers"]').click();
    await expect.poll(async () => (await rowIds())[0]).toBe("task-blocked-1");
    await expect(page.locator('th[data-col="blockers"]')).toHaveAttribute("aria-sort", "descending");

    // Counts band works as a status filter and keeps the canonical selector in sync.
    await page.locator('.trw-count[data-cstatus="failed"]').click();
    await expect.poll(rowIds).toEqual(["task-failed-1"]);
    await expect(page.getByLabel("Filter by status")).toHaveValue("failed");
    await expect(page.locator('.trw-count[data-cstatus="failed"]')).toHaveAttribute("aria-pressed", "true");
    await page.locator('.trw-count[data-cstatus=""]').click();
    await expect.poll(async () => (await rowIds()).length).toBe(4);
    await expect(page.getByLabel("Filter by status")).toHaveValue("");
  });

  test("filter controls narrow rows, show the empty state, and clear", async ({page}) => {
    await installMocks(page);
    await page.goto(HARNESS);
    const search = page.getByPlaceholder("Filter by title or ID");
    await search.fill("migration");
    await expect(page.getByTestId("trw-task-task-run-1")).toBeVisible();
    await expect(page.getByTestId("trw-task-task-done-1")).toHaveCount(0);
    await expect(page.locator(".trw-tcount")).toContainText("filtered");

    await search.fill("zzzz-no-task");
    await expect(page.getByText("No tasks match the current filters.")).toBeVisible();
    await expect(page.locator(".trw-counts")).toContainText("Total");
    await expect(page.locator(".trw-counts")).toContainText("4");

    await search.fill("");
    await page.getByLabel("Filter by status").selectOption("failed");
    await expect(page.getByTestId("trw-task-task-failed-1")).toBeVisible();
    await expect(page.getByTestId("trw-task-task-run-1")).toHaveCount(0);
    await page.getByRole("button", {name: "Clear filters", exact: true}).first().click();
    await expect(page.getByTestId("trw-task-task-run-1")).toBeVisible();
    await expect(search).toHaveValue("");
    await expect(page.getByLabel("Filter by status")).toHaveValue("");
  });

  test("row selection opens the overlay drawer with blockers and history", async ({page}) => {
    await installMocks(page);
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-blocked-1").click();
    const drawer = page.getByTestId("trw-detail");
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText("Provision credentials");
    await expect(drawer).toContainText("Readiness: blocked");
    await expect(drawer).toContainText("dependency_incomplete");
    await expect(drawer).toContainText("Blocked by 1 visible dependency");
    await expect(drawer).toContainText("1 blocker");

    // Overlay geometry: fixed to the right edge and bounded on desktop.
    await expect(drawer).toHaveCSS("position", "fixed");
    const box = await drawer.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeLessThanOrEqual(460);
    expect(Math.round(box!.x + box!.width)).toBe(1280);

    // Switching rows while open reloads the drawer's protected content.
    await page.getByTestId("trw-task-task-done-1").click();
    await expect(drawer).toContainText("Draft the plan");
    await expect(page.getByTestId("trw-history").locator("li")).toHaveCount(2);
    await drawer.getByRole("button", {name: "Close detail"}).click();
    await expect(page.getByTestId("trw-detail")).toHaveCount(0);
  });

  test("blocked-task requests table triages through canonical routes", async ({page}) => {
    const mocks = await installMocks(page, {blockedRequests: [
      {id: "req-1", task_id: "task-blocked-1", state: "open",
        action: "dependency_review", note: "Waiting on migration"},
    ]});
    await page.goto(HARNESS);
    const requests = page.getByTestId("trw-requests");
    await expect(requests).toContainText("Blocked-task requests");
    await expect(requests).toContainText("Provision credentials");
    await expect(requests).toContainText("open");
    await expect(requests).toContainText("dependency_review");
    await expect(requests).toContainText("Waiting on migration");

    await requests.getByTestId("trw-ack-req-1").click();
    await expect.poll(() => mocks.mutations().length).toBe(1);
    await expect(requests).toContainText("acknowledged");
    await requests.getByTestId("trw-resolve-req-1").click();
    await expect.poll(() => mocks.mutations().length).toBe(2);
    await expect(requests).toContainText("resolved");
    const [ack, resolved] = mocks.mutations();
    expect(ack.path).toContain("/v1/blocked-task-requests/req-1:acknowledge");
    expect(resolved.path).toContain("/v1/blocked-task-requests/req-1:resolve");
    expect(resolved.body).toEqual({outcome: "resolved", note: ""});
  });

  for (const viewport of [{width: 1280, height: 900}, {width: 390, height: 844}]) {
    test(`ledger geometry and honest DAG collapse at ${viewport.width}x${viewport.height}`, async ({page}) => {
      await page.setViewportSize(viewport);
      await installMocks(page, {blockedRequests: [
        {id: "req-1", task_id: "task-blocked-1", state: "open",
          action: "dependency_review", note: "Waiting on migration"},
      ]});
      await page.goto(HARNESS);
      const workspace = page.getByTestId("task-run-workspace");
      await expect(workspace).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const fits = await workspace.evaluate(el => el.scrollWidth <= el.clientWidth + 1);
      expect(fits).toBe(true);

      if (viewport.width > 920) {
        const headerCells = page.locator(".trw-ltable thead th");
        await expect(headerCells).toHaveCount(7);
        expect(await headerCells.first().evaluate(el => getComputedStyle(el).position)).toBe("sticky");
        const panel = await page.locator(".trw-ledger").boundingBox();
        const table = await page.getByTestId("trw-task-list").boundingBox();
        expect(panel && table).toBeTruthy();
        expect(table!.x).toBeGreaterThanOrEqual(panel!.x);
        expect(table!.x + table!.width).toBeLessThanOrEqual(panel!.x + panel!.width + 1);
      } else {
        await expect(page.locator(".trw-ltable thead")).toBeHidden();
        const row = page.getByTestId("trw-task-task-run-1");
        await expect(row).toBeVisible();
        const box = await row.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(-1);
        expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
      }

      await page.getByRole("button", {name: "DAG", exact: true}).click();
      await expect(page.getByRole("heading", {name: "Task dependency graph"})).toBeVisible();
      if (viewport.width <= 760) {
        await expect(page.getByTestId("trw-dag-narrow")).toBeVisible();
        await expect(page.getByTestId("trw-dag-narrow"))
          .toContainText("Dependency edges are collapsed at this width");
        await expect(page.locator(".trw-dag-wide")).toBeHidden();
      } else {
        await expect(page.locator(".trw-dag-wide")).toBeVisible();
        await expect(page.getByTestId("trw-dag-narrow")).toBeHidden();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

      await page.getByRole("button", {name: "List", exact: true}).click();
      await page.getByTestId("trw-task-task-run-1").click();
      const drawer = page.getByTestId("trw-detail");
      await expect(drawer).toBeVisible();
      const drawerBox = await drawer.boundingBox();
      expect(drawerBox).not.toBeNull();
      expect(drawerBox!.x).toBeGreaterThanOrEqual(-1);
      expect(drawerBox!.x + drawerBox!.width).toBeLessThanOrEqual(viewport.width + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }
});
