import {test, expect, Page} from "@playwright/test";
import {spawn, ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";

// Task decision tools are exercised through the isolated task/run workspace
// harness: every API call is stubbed with page.route and no real Hivemind
// store is touched.
const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
// 5243 is reserved for this spec (clear of 5241 session-bootstrap, 5242
// confirm-dialog, 5210 task-run-workspace); cleaned up in afterAll.
const HARNESS_PORT = 5243;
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
        blockers: [{code: "dependency_incomplete", action: "wait", source: "scheduling",
          message: "Execute the migration has not finished."}],
        suggested_actions: ["wait"], authority: "explanation_snapshot_not_execution_permission"},
    }),
    mockTask("task-done-1", "Draft the plan", "completed", {
      execution_history_count: 3,
      latest_execution: {id: "exec-0", run_id: "run-0", agent_id: "agent-pi000002",
        started_at: 1767220000, progress: 100, progress_basis: "agent_self_report"},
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

// ---- frozen advisory fixtures ----------------------------------------------

const PRIORITY_RESPONSE = {
  advisory_only: true,
  baseline: ["task-run-1", "task-blocked-1", "task-done-1"],
  groups: [
    {group: "urgent", tasks: [
      {task_id: "task-blocked-1", title: "Provision credentials", revision: 3,
        operator_priority: 0, model_recommendation: "urgent", model_status: "recommended",
        group: "urgent", confidence: 0.81, decision_id: "dec-priority-1"},
    ]},
    {group: "high", tasks: [
      {task_id: "task-run-1", title: "Execute the migration", revision: 3,
        operator_priority: 10, model_recommendation: "high", model_status: "recommended",
        group: "high", confidence: 0.64, decision_id: "dec-priority-2"},
    ]},
    {group: "routine", tasks: [
      {task_id: "task-done-1", title: "Draft the plan", revision: 3,
        operator_priority: 0, model_recommendation: null, model_status: "abstained",
        group: "routine", confidence: null, decision_id: "dec-priority-3"},
    ]},
    {group: "normal", tasks: []},
  ],
  evaluations: {
    "task-blocked-1": {decision_id: "dec-priority-1", status: "recommended",
      recommendation: "urgent", confidence: 0.81, reason: "dependency_wait"},
  },
  note: "Advisory ordering preview only; no task priority was changed.",
};

const EVALUATIONS: Record<string, Record<string, unknown>> = {
  complexity: {
    id: "dec-complexity-1", strategy: "complexity", mode: "advisory", status: "recommended",
    recommendation: "high", confidence: 0.78, reason: "scope_and_risk",
    reasoning: {runtime: "local-runtime", model: "qwen3-4b"},
  },
  blocker: {
    id: "dec-blocker-1", strategy: "blocker", mode: "advisory", status: "recommended",
    recommendation: "dependency_review", confidence: 0.66, reason: "dependency_incomplete",
    escalation: {label: "dependency_incomplete", owner: "dependency_owner",
      request_action: "dependency_review", note: "A visible dependency has not completed."},
  },
  handoff: {
    id: "dec-handoff-1", strategy: "handoff", mode: "advisory", status: "recommended",
    recommendation: "delegate", confidence: 0.71, reason: "progress_known",
    handoff: {action: "delegate", owner_kind: "agent",
      current_owner_agent_id: "agent-droid0001", progress_known: true,
      checkpoint_available: true, note: "A checkpoint is available."},
  },
};

const DUPLICATES_RESPONSE = {
  advisory_only: true,
  note: "Advisory suggestions only.",
  candidates: [
    {candidate: {kind: "task", id: "task-dup-1", revision: 7,
      title: "Execute the database migration"},
      decision: {id: "dec-dup-1", strategy: "duplicate", mode: "advisory",
        status: "recommended", recommendation: "duplicate", confidence: 0.83,
        reason: "title_and_scope"}},
  ],
};

const TRIAGE_RESPONSE = {
  policy: {enabled: true, required_checks: ["unit_tests", "secret_scan"],
    reviewer_pool_size: 2, independent_review_required: true, self_review_excluded: true},
  items: [
    {verification_id: "ver-1", task_id: "task-run-1", title: "Release evidence review",
      status: "pending", producer_agent_id: "agent-droid0001",
      assigned_reviewer_agent_id: null,
      eligible_reviewers: [{principal_id: "pr-2", agent_id: "agent-pi000002",
        display_name: "Oh my Pi worker"}],
      required_checks: ["unit_tests"],
      triage: {profile: "local-model", mode: "advisory", status: "recommended",
        recommendation: "approve", confidence: 0.74, reason: "evidence_complete"},
      evidence_available: true,
      test_evidence: [{name: "unit_tests", outcome: "passed"}],
      note: "Triage is advisory."},
    {verification_id: "ver-2", task_id: "task-run-1", title: "Design notes review",
      status: "pending", producer_agent_id: "agent-pi000002",
      assigned_reviewer_agent_id: null,
      eligible_reviewers: [{principal_id: "pr-1", agent_id: "agent-droid0001",
        display_name: "Droid worker"}],
      required_checks: ["secret_scan"],
      triage: {unavailable: true, reason: "model_disabled"},
      evidence_available: false, test_evidence: [], note: null},
  ],
  note: "Preview generated from visible pending verifications.",
};

type Recorded = {path: string; body: unknown; key: string | null};

type MockOptions = {
  tasks?: MockTask[];
  /** `null` models a disabled feature; an empty list models an enabled one. */
  blockedRequests?: Record<string, unknown>[] | null;
  /** HTTP status for review-automation:preview; 0 means succeed. */
  triageStatus?: number;
  triageCode?: string;
  /** HTTP status for the first blocked-tasks:request; 0 means succeed. */
  failFirstRequest?: number;
};

type MockHandles = {
  posts: () => Recorded[];
  workspaceCalls: () => string[];
};

async function installMocks(page: Page, options: MockOptions = {}): Promise<MockHandles> {
  const tasks = options.tasks ?? fixtureTasks();
  const posts: Recorded[] = [];
  const workspaceCalls: string[] = [];
  let requestAttempts = 0;
  const record = (route: Parameters<Parameters<Page["route"]>[1]>[0]) => {
    const request = route.request();
    posts.push({path: request.url(), body: request.postDataJSON(),
      key: request.headers()["idempotency-key"] ?? null});
  };

  await page.route("**/v1/projects/*/decision-settings**", route =>
    route.fulfill({json: {data: {revision: 1, mode: "off", profile: "local",
      strategies: {}, effective: {mode: "off", strategies: {}},
      policy_digest: "digest"}}}));
  await page.route("**/v1/projects/*/task-workspace**", async route => {
    const url = route.request().url();
    workspaceCalls.push(url);
    const project = url.includes("proj-2") ? "proj-2" : "proj-1";
    const visible = project === "proj-2"
      ? [mockTask("task-other-1", "Other project task", "queued")]
      : tasks;
    await route.fulfill({json: {data: workspacePage(visible, project, {
      blocked_requests: options.blockedRequests !== undefined ? options.blockedRequests : []})}});
  });
  await page.route("**/v1/tasks/*/workspace-history**", async route => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get("offset") ?? "0");
    const entries = [
      {kind: "execution", id: "exec-2", outcome: "failed", progress: 80, started_at: 1767230000},
      {kind: "attempt", outcome: "failed", summary: "Verifier timed out", at: "2026-01-02T00:00:00Z"},
    ];
    const slice = entries.slice(offset, offset + 2);
    await route.fulfill({json: {data: {
      task_id: "task-run-1", revision: 3, entries: slice, count: slice.length,
      total: entries.length, has_more: false, next_offset: null,
      snapshot_cursor: "b".repeat(64),
      basis: "agent_self_reports_and_operator_actions",
    }}});
  });
  await page.route("**/v1/tasks/*", async route => {
    const url = route.request().url();
    if (url.includes(":reconcile") || url.includes(":handoff")) {
      record(route);
      await route.fulfill({json: {data: tasks[0]}});
      return;
    }
    const id = url.split("/v1/tasks/")[1];
    const task = tasks.find(item => item.id === id) ?? tasks[0];
    await route.fulfill({json: {data: {...task, description: "Detail body"}}});
  });
  await page.route("**/v1/projects/*/budgets/**", route =>
    route.fulfill({json: {data: {}}}));
  await page.route("**/v1/projects/*/artifact-contracts**", route =>
    route.fulfill({json: {data: []}}));
  await page.route("**/v1/runs/*/artifacts", route =>
    route.fulfill({json: {data: []}}));
  await page.route("**/v1/projects/*/decisions:priority", async route => {
    record(route);
    await route.fulfill({json: {data: PRIORITY_RESPONSE}});
  });
  await page.route("**/v1/projects/*/decisions:evaluate", async route => {
    record(route);
    const body = route.request().postDataJSON() as {strategy?: string};
    const row = EVALUATIONS[body.strategy ?? ""] ?? EVALUATIONS.complexity;
    await route.fulfill({json: {data: row}});
  });
  await page.route("**/v1/projects/*/decisions:duplicates", async route => {
    record(route);
    await route.fulfill({json: {data: DUPLICATES_RESPONSE}});
  });
  await page.route("**/v1/projects/*/relations", async route => {
    record(route);
    await route.fulfill({json: {data: {created: true}}});
  });
  await page.route("**/v1/review-automation:preview", async route => {
    record(route);
    if (options.triageStatus) {
      await route.fulfill({status: options.triageStatus,
        json: {error: {message: "preview refused", code: options.triageCode ?? "error"}}});
      return;
    }
    await route.fulfill({json: {data: TRIAGE_RESPONSE}});
  });
  await page.route("**/v1/blocked-task-requests/*", route =>
    route.fulfill({json: {data: {id: "req-1", state: "acknowledged"}}}));
  await page.route("**/v1/projects/*/blocked-tasks:request", async route => {
    requestAttempts += 1;
    record(route);
    if (options.failFirstRequest && requestAttempts === 1) {
      await route.fulfill({status: options.failFirstRequest,
        json: {error: {message: "temporary failure", code: "unavailable"}}});
      return;
    }
    await route.fulfill({json: {data: {id: "req-new", state: "open"}}});
  });
  return {posts: () => posts, workspaceCalls: () => workspaceCalls};
}

const BLOCKER_DRAFT_NOTE = "Model-classified blocker: dependency incomplete. "
  + "Review and choose an authorized owner before requesting help.";

test.describe("task decision tools (isolated harness)", () => {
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

  test("priority preview posts limit 6 and renders advisory baseline and groups", async ({page}) => {
    const mocks = await installMocks(page);
    await page.goto(HARNESS);
    const preview = page.getByTestId("priority-preview");
    await expect(preview).toBeVisible();
    await expect(preview).toContainText("Advisory preview only");
    await preview.getByRole("button", {name: "Preview queue priority"}).click();
    await expect(page.getByTestId("priority-note"))
      .toContainText("no task priority was changed");
    expect(mocks.posts()).toHaveLength(1);
    expect(mocks.posts()[0].path).toContain("/v1/projects/proj-1/decisions:priority");
    expect(mocks.posts()[0].body).toEqual({limit: 6});
    // Baseline order resolves task titles from the response, not local state.
    await expect(page.getByTestId("tp-baseline-task")).toHaveText([
      "Execute the migration", "Provision credentials", "Draft the plan"]);
    const groups = page.getByTestId("priority-group");
    await expect(groups).toHaveCount(3); // the empty "normal" group is hidden.
    const urgent = groups.nth(0);
    await expect(urgent).toContainText("urgent (1)");
    const first = urgent.getByTestId("priority-task");
    await expect(first).toContainText("Provision credentials");
    await expect(first).toContainText("Model recommendation: urgent (recommended)");
    await expect(first).toContainText("Operator priority: 0");
    await expect(first).toContainText("Confidence: 81%");
    await expect(first).toContainText("dec-priority-1");
    const routine = groups.nth(2).getByTestId("priority-task");
    await expect(routine).toContainText("Model recommendation: none (abstained)");
    await expect(routine).toContainText("Confidence: unknown");
    await expect(routine).toContainText("dec-priority-3");
    // Preview never mutates: the only POST is the advisory priority request.
    expect(mocks.posts().filter(item => !item.path.includes("decisions:"))).toEqual([]);
  });

  test("complexity advice shows the reasoning route and an advisory-only note", async ({page}) => {
    const mocks = await installMocks(page);
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-run-1").click();
    await page.getByRole("button", {name: "Suggest reasoning runtime"}).click();
    const result = page.getByTestId("tdt-complexity-result");
    await expect(result).toBeVisible();
    await expect(result).toContainText("high");
    await expect(result).toContainText("Confidence: 78%");
    await expect(result).toContainText("reason scope and risk");
    await expect(page.getByTestId("tdt-reasoning-route")).toHaveText("local-runtime / qwen3-4b");
    await expect(result).toContainText(
      "Suggestion only; no worker was provisioned and no budget changed.");
    expect(mocks.posts()).toHaveLength(1);
    expect(mocks.posts()[0].path).toContain("/v1/projects/proj-1/decisions:evaluate");
    expect(mocks.posts()[0].body).toEqual({strategy: "complexity",
      source: {kind: "task", id: "task-run-1", revision: 3}});
  });

  test("blocker draft prefills Request help and files only after an explicit click", async ({page}) => {
    const mocks = await installMocks(page);
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-blocked-1").click();
    const tools = page.getByTestId("task-decision-tools");
    await expect(tools.getByTestId("tdt-blocker")).toBeVisible();
    await tools.getByRole("button", {name: "Classify blocker"}).click();
    const result = page.getByTestId("tdt-blocker-result");
    await expect(result).toContainText("dependency incomplete");
    await expect(result).toContainText("Owner: dependency owner");
    await expect(result).toContainText("Request action: dependency_review");
    await expect(result).toContainText("A visible dependency has not completed.");
    // Nothing is prefilled or filed until the explicit draft click.
    await expect(page.getByTestId("trw-request-form")).toHaveCount(0);
    expect(mocks.posts().filter(item => item.path.includes("blocked-tasks:request"))).toEqual([]);
    await result.getByRole("button", {name: "Use draft in Request help"}).click();
    const form = page.getByTestId("trw-request-form");
    await expect(form).toBeVisible();
    await expect(form.getByLabel("What is needed")).toHaveValue("dependency_review");
    await expect(form.getByLabel(/Note/)).toHaveValue(BLOCKER_DRAFT_NOTE);
    // Still nothing sent: the operator must file the request.
    expect(mocks.posts().filter(item => item.path.includes("blocked-tasks:request"))).toEqual([]);
    await form.getByRole("button", {name: "File request"}).click();
    await expect(page.getByTestId("trw-request-filed")).toContainText("Request recorded");
    const filed = mocks.posts().filter(item => item.path.includes("blocked-tasks:request"));
    expect(filed).toHaveLength(1);
    expect(filed[0].path).toContain("/v1/projects/proj-1/blocked-tasks:request");
    expect(filed[0].body).toEqual({task_id: "task-blocked-1", expected_task_revision: 3,
      action: "dependency_review", note: BLOCKER_DRAFT_NOTE});
    expect(filed[0].key).toBeTruthy();
  });

  test("a failed prefilled request replays the frozen payload and key on retry", async ({page}) => {
    const mocks = await installMocks(page, {failFirstRequest: 503});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-blocked-1").click();
    await page.getByRole("button", {name: "Classify blocker"}).click();
    await page.getByTestId("tdt-use-blocker-draft").click();
    const form = page.getByTestId("trw-request-form");
    await form.getByRole("button", {name: "File request"}).click();
    const error = page.getByTestId("trw-request-error");
    await expect(error).toHaveAttribute("data-kind", "ambiguous");
    // Same draft, same key: the retry cannot mint a new intent.
    await form.getByRole("button", {name: "File request"}).click();
    await expect(page.getByTestId("trw-request-filed")).toContainText("Request recorded");
    const filed = mocks.posts().filter(item => item.path.includes("blocked-tasks:request"));
    expect(filed).toHaveLength(2);
    expect(filed[1].body).toEqual(filed[0].body);
    expect(filed[1].body).toEqual({task_id: "task-blocked-1", expected_task_revision: 3,
      action: "dependency_review", note: BLOCKER_DRAFT_NOTE});
    expect(filed[1].key).toBe(filed[0].key);
  });

  test("handoff advice shows the hint and Open handoff opens the revision-fenced dialog", async ({page}) => {
    const mocks = await installMocks(page);
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-run-1").click();
    await page.getByRole("button", {name: "Suggest handoff"}).click();
    const result = page.getByTestId("tdt-handoff-result");
    await expect(result).toContainText("Handoff action: delegate");
    await expect(result).toContainText("Owner kind: agent");
    await expect(page.getByTestId("tdt-handoff-owner")).toHaveText("Droid worker");
    await expect(result).toContainText("Progress: reported · Checkpoint: available");
    await expect(result).toContainText("A checkpoint is available.");
    expect(mocks.posts()).toHaveLength(1);
    expect(mocks.posts()[0].body).toEqual({strategy: "handoff",
      source: {kind: "task", id: "task-run-1", revision: 3}});
    await expect(page.getByTestId("trw-confirm-dialog")).toHaveCount(0);
    await page.getByTestId("tdt-open-handoff").click();
    const dialog = page.getByTestId("trw-confirm-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Hand off");
    await expect(dialog).toContainText("revision 3");
    // Opening the dialog sends nothing; the existing dialog owns the write.
    expect(mocks.posts()).toHaveLength(1);
  });

  test("duplicate finder associates with the frozen target revision and never mutates the source", async ({page}) => {
    const mocks = await installMocks(page);
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-run-1").click();
    const finder = page.getByTestId("duplicate-finder");
    await expect(finder).toBeVisible();
    await finder.getByRole("button", {name: "Find duplicates"}).click();
    const candidate = page.getByTestId("duplicate-candidate");
    await expect(candidate).toContainText("Execute the database migration");
    await expect(candidate).toContainText("recommended");
    await candidate.getByRole("button", {name: "Associate as duplicate"}).click();
    await expect(page.getByRole("status")).toContainText("Associated: Execute the database migration");
    const posted = mocks.posts();
    expect(posted).toHaveLength(2);
    expect(posted[0].path).toContain("/v1/projects/proj-1/decisions:duplicates");
    expect(posted[0].body).toEqual({source: {kind: "task", id: "task-run-1", revision: 3},
      limit: 4});
    expect(posted[1].path).toContain("/v1/projects/proj-1/relations");
    expect(posted[1].body).toEqual({kind: "DUPLICATE_OF",
      source: {kind: "task", id: "task-run-1", revision: 3},
      target: {kind: "task", id: "task-dup-1", revision: 7}});
    // No source mutation: no reconcile, handoff or task revision write.
    expect(posted.some(item => item.path.includes(":reconcile")
      || item.path.includes(":handoff") || item.path.includes("/v1/tasks/"))).toBe(false);
    // The association refreshes the bounded workspace page.
    await expect.poll(() => mocks.workspaceCalls().length).toBe(2);
  });

  test("review triage renders policy, reviewers and triage from a preview-only request", async ({page}) => {
    const mocks = await installMocks(page);
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-run-1").click();
    const triage = page.getByTestId("review-triage");
    await expect(triage).toBeVisible();
    await triage.getByRole("button", {name: "Review triage"}).click();
    const policy = triage.getByTestId("review-triage-policy");
    await expect(policy).toContainText("Review automation: enabled");
    await expect(policy).toContainText("Required checks: unit_tests, secret_scan");
    await expect(policy).toContainText("Reviewer pool: 2");
    await expect(policy).toContainText("Independent review required: yes");
    await expect(policy).toContainText("Self review excluded: yes");
    const items = triage.getByTestId("review-triage-item");
    await expect(items).toHaveCount(2);
    const first = items.nth(0);
    await expect(first).toContainText("Release evidence review");
    await expect(first).toContainText("pending");
    await expect(first.getByTestId("review-triage-reviewers"))
      .toContainText("Oh my Pi worker");
    await expect(first).toContainText("Producer Droid worker is excluded from reviewing this item.");
    await expect(first.getByTestId("review-triage-advice"))
      .toContainText("Recommendation: approve");
    await expect(first.getByTestId("review-triage-advice")).toContainText("Confidence: 74%");
    await expect(first.getByTestId("review-triage-advice")).toContainText("evidence complete");
    await expect(first.getByTestId("review-triage-advice")).toContainText("local-model / advisory");
    await expect(first.getByTestId("review-triage-evidence")).toContainText("Evidence: available");
    await expect(first.getByTestId("review-triage-evidence")).toContainText("unit_tests: passed");
    await expect(first).toContainText("Triage is advisory.");
    const second = items.nth(1);
    await expect(second.getByTestId("review-triage-advice"))
      .toContainText("Model triage unavailable: model disabled");
    await expect(second.getByTestId("review-triage-evidence")).toContainText("Evidence: unavailable");
    await expect(second.getByTestId("review-triage-evidence"))
      .toContainText("No test evidence recorded");
    await expect(page.getByTestId("review-triage-note")).toHaveText(
      "Preview only: no reviewer assigned, no check run, no decision recorded.");
    // Only the preview request is sent: no assign, decide, tick or check call.
    expect(mocks.posts()).toHaveLength(1);
    expect(mocks.posts()[0].path).toContain("/v1/review-automation:preview");
    expect(mocks.posts()[0].body).toEqual({project_id: "proj-1", task_id: "task-run-1", limit: 8});
  });

  test("review triage reports a 403 refusal and a missing preview route in plain language", async ({page}) => {
    await installMocks(page, {triageStatus: 403, triageCode: "review_operator_required"});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-run-1").click();
    await page.getByTestId("review-triage-run").click();
    await expect(page.getByTestId("review-triage-error"))
      .toContainText("Review triage is limited to operators and administrators.");
  });

  test("review triage reports an unavailable preview route without a dead panel", async ({page}) => {
    await installMocks(page, {triageStatus: 404});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-run-1").click();
    await page.getByTestId("review-triage-run").click();
    await expect(page.getByTestId("review-triage-error"))
      .toContainText("Review triage preview is not available on this server.");
    await expect(page.getByTestId("review-triage-item")).toHaveCount(0);
  });

  test("observer role sees no decision tools and no priority preview", async ({page}) => {
    await installMocks(page);
    await page.goto(`${HARNESS}?role=observer`);
    await page.getByTestId("trw-task-task-run-1").click();
    await expect(page.getByTestId("trw-detail")).toBeVisible();
    await expect(page.getByTestId("priority-preview")).toHaveCount(0);
    await expect(page.getByTestId("task-decision-tools")).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Suggest reasoning runtime"})).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Review triage"})).toHaveCount(0);
  });

  test("human role sees review triage only and never admin decision buttons", async ({page}) => {
    const mocks = await installMocks(page);
    await page.goto(`${HARNESS}?role=human`);
    await page.getByTestId("trw-task-task-run-1").click();
    await expect(page.getByTestId("trw-detail")).toBeVisible();
    await expect(page.getByTestId("priority-preview")).toHaveCount(0);
    const tools = page.getByTestId("task-decision-tools");
    await expect(tools).toBeVisible();
    await expect(tools.getByTestId("review-triage")).toBeVisible();
    await expect(page.getByRole("button", {name: "Suggest reasoning runtime"})).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Classify blocker"})).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Suggest handoff"})).toHaveCount(0);
    await expect(page.getByTestId("duplicate-finder")).toHaveCount(0);
    await tools.getByRole("button", {name: "Review triage"}).click();
    await expect(tools.getByTestId("review-triage-item")).toHaveCount(2);
    expect(mocks.posts()).toHaveLength(1);
    expect(mocks.posts()[0].path).toContain("/v1/review-automation:preview");
  });

  test("in-flight advice response is dropped after switching tasks", async ({page}) => {
    await installMocks(page);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let started = 0;
    let completed = 0;
    await page.route("**/v1/projects/*/decisions:evaluate", async route => {
      const body = route.request().postDataJSON() as {strategy?: string};
      if (body.strategy === "complexity") {
        started += 1;
        if (started === 1) await gate;
      }
      await route.fulfill({json: {data: EVALUATIONS[body.strategy ?? ""] ?? EVALUATIONS.complexity}});
      completed += 1;
    });
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-run-1").click();
    await page.getByRole("button", {name: "Suggest reasoning runtime"}).click();
    await expect.poll(() => started).toBe(1);
    await page.getByTestId("trw-task-task-blocked-1").click();
    await expect(page.getByTestId("trw-detail")).toContainText("Provision credentials");
    release();
    await expect.poll(() => completed).toBe(1);
    await expect(page.getByTestId("tdt-complexity-result")).toHaveCount(0);
    await expect(page.getByTestId("tdt-reasoning-route")).toHaveCount(0);
  });

  test("advisory apply buttons stay absent when the host cannot file or hand off", async ({page}) => {
    await installMocks(page, {blockedRequests: null});
    await page.goto(HARNESS);
    await page.getByTestId("trw-task-task-blocked-1").click();
    await page.getByRole("button", {name: "Classify blocker"}).click();
    await expect(page.getByTestId("tdt-blocker-result")).toBeVisible();
    await expect(page.getByTestId("tdt-request-unavailable")).toBeVisible();
    await expect(page.getByTestId("tdt-use-blocker-draft")).toHaveCount(0);
    await page.getByTestId("trw-task-task-done-1").click();
    await page.getByRole("button", {name: "Suggest handoff"}).click();
    await expect(page.getByTestId("tdt-handoff-result")).toBeVisible();
    await expect(page.getByTestId("tdt-handoff-unavailable")).toBeVisible();
    await expect(page.getByTestId("tdt-open-handoff")).toHaveCount(0);
  });

  for (const viewport of [{width: 1280, height: 900}, {width: 390, height: 844}]) {
    test(`decision tools render without horizontal overflow at ${viewport.width}x${viewport.height}`, async ({page}) => {
      const errors: string[] = [];
      page.on("pageerror", error => errors.push("pageerror: " + error.message));
      page.on("console", message => {
        if (message.type() !== "error") return;
        const text = message.text();
        if (text.includes("favicon")) return;
        errors.push("console: " + text);
      });
      await page.setViewportSize(viewport);
      await installMocks(page);
      await page.goto(HARNESS);
      await page.getByTestId("priority-preview-run").click();
      await expect(page.getByTestId("priority-group")).toHaveCount(3);
      await page.getByTestId("trw-task-task-blocked-1").click();
      await page.getByRole("button", {name: "Suggest reasoning runtime"}).click();
      await expect(page.getByTestId("tdt-complexity-result")).toBeVisible();
      await page.getByRole("button", {name: "Classify blocker"}).click();
      await expect(page.getByTestId("tdt-blocker-result")).toBeVisible();
      await page.getByRole("button", {name: "Suggest handoff"}).click();
      await expect(page.getByTestId("tdt-handoff-result")).toBeVisible();
      await page.getByRole("button", {name: "Find duplicates"}).click();
      await expect(page.getByTestId("duplicate-candidate")).toBeVisible();
      await page.getByTestId("review-triage-run").click();
      await expect(page.getByTestId("review-triage-item")).toHaveCount(2);
      const overflow = await page.evaluate(() =>
        document.documentElement.scrollWidth <= window.innerWidth);
      expect(overflow).toBe(true);
      expect(errors).toEqual([]);
    });
  }
});
