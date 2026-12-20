import {test, expect, type Page} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import type {GoalBoard} from "../src/goal-board";

// Goal plan proposal UI is exercised through an isolated GoalBoardView harness:
// every API call is stubbed with page.route and no real Hivemind store is touched.
const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
// 5244 is reserved for this spec (5243 is task-decision-tools, 5242 confirm-dialog,
// 5241 session-bootstrap); the Vite child is killed in afterAll.
const HARNESS_PORT = 5245;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/goal-plan-proposal.html`;
let harness: ChildProcess | null = null;

type ApiCall = {method: string; path: string; body: Record<string, unknown> | null};

type StubState = {
  revision: number;
  epoch: number;
  planRevision: number;
  /** Values returned by GET goals/<id> when they differ from the board row. */
  freshRevision: number | null;
  freshEpoch: number | null;
  proposeStatus: number;
  reviseMode: "ok" | "held" | "stale";
  adviceStatus: string;
  adviceRecommendation: string;
  longValues: boolean;
  calls: ApiCall[];
  boardCalls: number;
};

function envelope(data: unknown) {
  return {protocol: "hivemind", protocol_version: "0.1.0", request_id: "req-1", data};
}

function goalBoard(state: StubState): GoalBoard {
  return {
    project_id: "proj-1",
    goals: [{
      id: "goal-1", title: "Ship website", statement: "Ship the website", state: "active",
      plan_id: "plan-1", plan_revision: state.planRevision, revision: state.revision,
      epoch: state.epoch, hold: null, task_count: 0, tasks_by_status: {}, ready: 0, held: 0,
      decomposition: "extractive", revision_count: 1, tasks: [],
      created_by_agent: null, created_at: "2026-12-13T10:00:00Z",
    }],
    goal_count: 1,
    counts: {total: 1, by_state: {active: 1}, ready_tasks: 0, held_tasks: 0},
    limits: {goals: 100, scan: 200, tasks_sampled: 12},
    truncated: false,
  };
}

function goalView(state: StubState) {
  const revision = state.freshRevision ?? state.revision;
  const epoch = state.freshEpoch ?? state.epoch;
  return {
    id: "goal-1",
    goal: {id: "goal-1", revision, epoch, plan_revision: state.planRevision,
      title: "Ship website", statement: "Ship the website", project_id: "proj-1"},
    state: "active", plan: null, tasks: [], ready: [], held: [],
  };
}

function proposeResponse(state: StubState) {
  const long = state.longValues;
  return {
    id: "goal-1",
    intent: {id: "intent-1", state: "done", goal_id: "goal-1", goal_revision: state.revision,
      goal_epoch: state.epoch, consumed: false},
    steps: [
      {key: "scope", title: "Scope the work",
        description: "Break the outcome into scoped work."
          + (long ? " " + "detailtoken".repeat(28) : ""),
        depends_on: [], required_capabilities: ["research"], priority: 2,
        scope_ids: [long ? "scope_identifier_" + "a".repeat(90) : "scope-1", 7]},
      {key: "build", title: "Build it", description: "Implement the agreed scope.",
        depends_on: ["scope"], required_capabilities: ["coding", "review"], priority: 1,
        scope_ids: ["scope-1"]},
    ],
  };
}

async function installStubs(page: Page, overrides: Partial<StubState> = {}) {
  const state: StubState = {
    revision: 3, epoch: 1, planRevision: 1, freshRevision: null, freshEpoch: null,
    proposeStatus: 200, reviseMode: "ok", adviceStatus: "recommended",
    adviceRecommendation: "split", longValues: false, calls: [], boardCalls: 0,
    ...overrides,
  };
  await page.route("**/v1/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    let body: Record<string, unknown> | null = null;
    const raw = request.postData();
    if (raw) {
      try { body = JSON.parse(raw) as Record<string, unknown>; } catch { body = null; }
    }
    state.calls.push({method: request.method(), path, body});
    const send = async (status: number, payload: unknown) => {
      await route.fulfill({status, contentType: "application/json", body: JSON.stringify(payload)});
    };

    if (path === "/v1/projects/proj-1/goal-board" && request.method() === "GET") {
      state.boardCalls += 1;
      return send(200, envelope(goalBoard(state)));
    }
    if (path === "/v1/goals/goal-1" && request.method() === "GET") {
      return send(200, envelope(goalView(state)));
    }
    if (path === "/v1/goals/goal-1:propose" && request.method() === "POST") {
      if (state.proposeStatus === 422) {
        return send(422, {error: {code: "plan_provider_unavailable",
          message: "No plan provider configured"}});
      }
      return send(200, envelope(proposeResponse(state)));
    }
    if (path === "/v1/goals/goal-1:revise" && request.method() === "POST") {
      if (state.reviseMode === "held") {
        return send(409, envelope({id: "goal-1", revised: false,
          hold: {reason: "unknown_active_executions", task_ids: ["task-1"]}, goal: {}}));
      }
      if (state.reviseMode === "stale") {
        return send(409, {error: {code: "stale_goal_epoch", message: "Goal epoch moved"}});
      }
      state.revision += 1;
      state.epoch += 1;
      state.planRevision += 1;
      state.freshRevision = null;
      state.freshEpoch = null;
      return send(200, envelope({id: "goal-1", revised: true,
        revision: {revision: state.planRevision}, goal: goalView(state)}));
    }
    if (path === "/v1/projects/proj-1/decisions:evaluate" && request.method() === "POST") {
      const recommended = state.adviceStatus === "recommended";
      return send(200, envelope({
        id: "dec-1", strategy: "decomposition", mode: "advisory",
        status: state.adviceStatus,
        recommendation: recommended ? state.adviceRecommendation : null,
        confidence: 0.82, reason: recommended ? null : "insufficient_context",
        updated_at: "2026-12-19T10:00:00Z",
      }));
    }
    return send(404, {error: {code: "not_found",
      message: "No stub for " + request.method() + " " + path}});
  });
  return state;
}

async function openGoal(page: Page, query = "") {
  await page.goto(HARNESS + query);
  await expect(page.getByTestId("goal-row")).toHaveCount(1);
  await page.locator('[data-testid="goal-row"][data-goal="goal-1"] .goal-card-main').click();
  await expect(page.getByTestId("goal-detail")).toBeVisible();
}

const callsTo = (state: StubState, suffix: string) =>
  state.calls.filter(call => call.path.endsWith(suffix));

function watchConsole(page: Page) {
  const errors: string[] = [];
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", error => errors.push(String(error)));
  return errors;
}

test.describe("goal plan proposal (isolated harness)", () => {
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

  test("decomposition advice is advisory and sends no propose or revise request", async ({page}) => {
    const state = await installStubs(page);
    await openGoal(page);
    const detail = page.getByTestId("goal-detail");
    await expect(detail).toContainText("No plan tasks yet.");

    // Task-count completion is honest: no plan tasks means no percentage, not 0%.
    const bar = page.locator('[data-testid="goal-row"][data-goal="goal-1"]')
      .getByTestId("goal-status-bar");
    await expect(bar.locator(".bar-label")).toHaveText("No plan tasks yet");
    await expect(bar.locator(".bar-fill")).toHaveCount(0);
    await expect(bar).not.toContainText("0%");
    await expect(page.getByTestId("goal-overall-pct")).toHaveText("--");
    await expect(page.getByTestId("goal-overall-tasks")).toHaveText("No plan tasks yet");

    const advice = page.getByTestId("goal-decomposition-advice");
    await expect(advice).toBeVisible();
    await expect(advice.getByRole("button", {name: "Suggest decomposition"})).toBeVisible();
    // Selecting the goal never evaluates on its own.
    expect(callsTo(state, "decisions:evaluate")).toHaveLength(0);

    await advice.getByRole("button", {name: "Suggest decomposition"}).click();
    const result = page.getByTestId("goal-decomposition-result");
    await expect(result).toBeVisible();
    await expect(result).toHaveAttribute("data-status", "recommended");
    await expect(result).toContainText("split");
    await expect(result).toContainText("recommended");
    await expect(result).toContainText("82%");
    await expect(result).toContainText("Advisory classification only: no plan or task was created.");

    const evaluate = callsTo(state, "decisions:evaluate");
    expect(evaluate).toHaveLength(1);
    expect(evaluate[0].body).toEqual({
      strategy: "decomposition",
      source: {kind: "goal", id: "goal-1", revision: 3},
    });
    // No plan, task, proposal or revision request was sent.
    const writes = state.calls.filter(call => call.method === "POST"
      && !call.path.endsWith("decisions:evaluate"));
    expect(writes).toHaveLength(0);
    expect(callsTo(state, ":propose")).toHaveLength(0);
    expect(callsTo(state, ":revise")).toHaveLength(0);
    await expect(detail).toContainText("No plan tasks yet.");
  });

  test("propose plan posts the bounded request and previews steps without revising", async ({page}) => {
    const state = await installStubs(page);
    await openGoal(page);
    await page.getByTestId("goal-propose-plan").click();

    const preview = page.getByTestId("goal-plan-preview");
    await expect(preview).toBeVisible();
    await expect(preview).toContainText(
      "Proposed plan -- not applied yet. Apply creates the plan through the existing goal revision path.");

    const propose = callsTo(state, ":propose");
    expect(propose).toHaveLength(1);
    expect(propose[0].method).toBe("POST");
    expect(propose[0].body).toEqual({limit: 12});

    const steps = preview.locator(".gdp-step");
    await expect(steps).toHaveCount(2);
    await expect(steps.nth(0)).toContainText("scope");
    await expect(steps.nth(0)).toContainText("Scope the work");
    await expect(steps.nth(0)).toContainText("Break the outcome into scoped work.");
    await expect(steps.nth(0)).toContainText("research");
    await expect(steps.nth(0)).toContainText("2");
    await expect(steps.nth(0)).toContainText("scope-1");
    await expect(steps.nth(0)).toContainText("7");
    await expect(steps.nth(1)).toContainText("build");
    await expect(steps.nth(1)).toContainText("Depends on");
    await expect(steps.nth(1)).toContainText("scope");
    await expect(steps.nth(1)).toContainText("coding, review");
    await expect(page.getByTestId("goal-apply-plan")).toBeVisible();

    // Nothing was revised or re-read before an explicit Apply.
    expect(callsTo(state, ":revise")).toHaveLength(0);
    expect(callsTo(state, "/v1/goals/goal-1")).toHaveLength(0);
    expect(state.boardCalls).toBe(1);
    await expect(page.getByTestId("goal-plan-notice")).toHaveCount(0);
  });

  test("apply re-reads the fresh goal and revises with revision, epoch, reason and intent", async ({page}) => {
    const state = await installStubs(page);
    // The board row is stale: the fresh goal read carries the values apply must send.
    state.freshRevision = 7;
    state.freshEpoch = 4;
    await openGoal(page);
    await page.getByTestId("goal-propose-plan").click();
    await expect(page.getByTestId("goal-plan-preview")).toBeVisible();

    await page.getByTestId("goal-apply-plan").click();
    await expect(page.getByTestId("goal-plan-notice")).toContainText("Plan applied.");
    await expect(page.getByTestId("goal-plan-preview")).toHaveCount(0);

    // Fresh GET precedes the revise POST.
    const goalReads = state.calls.filter(call => call.method === "GET"
      && call.path === "/v1/goals/goal-1");
    expect(goalReads).toHaveLength(1);
    const revise = callsTo(state, ":revise");
    expect(revise).toHaveLength(1);
    expect(revise[0].method).toBe("POST");
    expect(revise[0].body).toEqual({
      expected_revision: 7,
      expected_epoch: 4,
      reason: "Apply proposed decomposition plan",
      intent_id: "intent-1",
    });
    const getIndex = state.calls.indexOf(goalReads[0]);
    const reviseIndex = state.calls.indexOf(revise[0]);
    expect(getIndex).toBeGreaterThanOrEqual(0);
    expect(reviseIndex).toBeGreaterThan(getIndex);

    // onChanged reloaded the board (revision bumped in the stub) and kept the notice.
    await expect.poll(() => state.boardCalls).toBe(2);
    await expect(page.getByTestId("goal-row")).toContainText("plan r2");
    await expect(page.getByTestId("goal-detail")).toBeVisible();
    await expect(page.getByTestId("goal-plan-notice")).toContainText("Plan applied.");
  });

  test("held 409 keeps the proposal for explicit retry and shows the failure", async ({page}) => {
    const state = await installStubs(page, {reviseMode: "held"});
    await openGoal(page);
    await page.getByTestId("goal-propose-plan").click();
    await expect(page.getByTestId("goal-plan-preview")).toBeVisible();

    await page.getByTestId("goal-apply-plan").click();
    const error = page.getByTestId("goal-plan-error");
    await expect(error).toBeVisible();
    await expect(error).toContainText("held");
    await expect(error).toContainText("kept for explicit retry");
    // The proposal stays on screen; nothing auto-retries or reloads the board.
    await expect(page.getByTestId("goal-plan-preview")).toBeVisible();
    await expect(page.getByTestId("goal-apply-plan")).toBeVisible();
    await expect(page.getByTestId("goal-plan-notice")).toHaveCount(0);
    expect(callsTo(state, ":revise")).toHaveLength(1);
    expect(state.boardCalls).toBe(1);

    // A second explicit Apply retries with a fresh goal read and succeeds.
    state.reviseMode = "ok";
    await page.getByTestId("goal-apply-plan").click();
    await expect(page.getByTestId("goal-plan-notice")).toContainText("Plan applied.");
    await expect(page.getByTestId("goal-plan-preview")).toHaveCount(0);
    expect(state.calls.filter(call => call.method === "GET"
      && call.path === "/v1/goals/goal-1")).toHaveLength(2);
    expect(callsTo(state, ":revise")).toHaveLength(2);
    expect(state.boardCalls).toBe(2);
  });

  test("stale epoch 409 shows a friendly conflict without dropping the proposal", async ({page}) => {
    const state = await installStubs(page, {reviseMode: "stale"});
    await openGoal(page);
    await page.getByTestId("goal-propose-plan").click();
    await expect(page.getByTestId("goal-plan-preview")).toBeVisible();
    await page.getByTestId("goal-apply-plan").click();
    const error = page.getByTestId("goal-plan-error");
    await expect(error).toBeVisible();
    await expect(error).toContainText("epoch changed");
    await expect(error).toContainText("kept");
    await expect(page.getByTestId("goal-plan-preview")).toBeVisible();
    expect(callsTo(state, ":revise")).toHaveLength(1);
    expect(state.boardCalls).toBe(1);
  });

  test("a missing plan provider shows the friendly unavailable message and no revise", async ({page}) => {
    const state = await installStubs(page, {proposeStatus: 422});
    await openGoal(page);
    await page.getByTestId("goal-propose-plan").click();
    const error = page.getByTestId("goal-plan-error");
    await expect(error).toContainText("No approved plan provider is configured on this server.");
    await expect(page.getByTestId("goal-plan-preview")).toHaveCount(0);
    await expect(page.getByTestId("goal-apply-plan")).toHaveCount(0);
    expect(callsTo(state, ":propose")).toHaveLength(1);
    expect(callsTo(state, ":revise")).toHaveLength(0);
    expect(state.boardCalls).toBe(1);
  });

  test("non-admin roles see no proposal or advice controls", async ({page}) => {
    const state = await installStubs(page);
    await openGoal(page, "?role=human");
    const detail = page.getByTestId("goal-detail");
    await expect(detail).toBeVisible();
    await expect(page.getByTestId("goal-plan-tools")).toHaveCount(0);
    await expect(page.getByTestId("goal-decomposition-advice")).toHaveCount(0);
    await expect(page.getByTestId("goal-propose-plan")).toHaveCount(0);
    await expect(page.getByTestId("goal-apply-plan")).toHaveCount(0);
    await expect(detail.getByRole("button", {name: "Decisions"})).toHaveCount(0);

    // The component also gates on the role prop passed through the board.
    await page.getByTestId("harness-set-observer").click();
    await expect(page.getByTestId("goal-plan-tools")).toHaveCount(0);
    await page.getByTestId("harness-set-admin").click();
    await expect(page.getByTestId("goal-propose-plan")).toBeVisible();
    await expect(page.getByTestId("goal-decomposition-advice")).toBeVisible();
    expect(state.calls.filter(call => call.method === "POST")).toHaveLength(0);
  });

  test("observer can read goals but creation is disabled and no admin tools render",
    async ({page}) => {
      const state = await installStubs(page);
      await openGoal(page, "?role=observer");
      await expect(page.getByTestId("goal-observer")).toContainText("Observer read-only");
      const newGoal = page.getByRole("button", {name: "New goal"});
      await expect(newGoal).toBeDisabled();
      // A disabled control cannot open the create modal.
      await newGoal.evaluate(el => (el as HTMLButtonElement).click());
      await expect(page.getByTestId("goal-new-modal")).toHaveCount(0);
      // Reading the goal and its detail stays available.
      const detail = page.getByTestId("goal-detail");
      await expect(detail).toBeVisible();
      await expect(detail).toContainText("No plan tasks yet.");
      await expect(page.getByTestId("goal-plan-tools")).toHaveCount(0);
      await expect(page.getByTestId("goal-decomposition-advice")).toHaveCount(0);
      await expect(page.getByTestId("goal-status-bar").first().locator(".bar-label"))
        .toHaveText("No plan tasks yet");
      expect(state.calls.filter(call => call.method === "POST")).toHaveLength(0);
    });

  test("plan tools fit at 1280x900 and 390x844 with no horizontal overflow or console errors",
    async ({page}) => {
      const errors = watchConsole(page);
      const state = await installStubs(page, {longValues: true});
      for (const size of [{width: 1280, height: 900}, {width: 390, height: 844}]) {
        await page.setViewportSize(size);
        await openGoal(page);
        await page.getByTestId("goal-propose-plan").click();
        const preview = page.getByTestId("goal-plan-preview");
        await expect(preview).toBeVisible();
        // Advice renders inside the detail too, and the long step values must wrap.
        await page.getByTestId("goal-decomposition-advice")
          .getByRole("button", {name: "Suggest decomposition"}).click();
        await expect(page.getByTestId("goal-decomposition-result")).toBeVisible();
        const metrics = await page.evaluate(() => {
          const doc = document.documentElement;
          const previewBox = document.querySelector('[data-testid="goal-plan-preview"]')!
            .getBoundingClientRect();
          const detailBox = document.querySelector('[data-testid="goal-detail"]')!
            .getBoundingClientRect();
          const toolsBox = document.querySelector('[data-testid="goal-plan-tools"]')!
            .getBoundingClientRect();
          return {
            docOverflow: doc.scrollWidth - doc.clientWidth,
            bodyOverflow: document.body.scrollWidth - document.body.clientWidth,
            viewport: window.innerWidth,
            previewRight: previewBox.right,
            detailRight: detailBox.right,
            toolsRight: toolsBox.right,
            previewHeight: previewBox.height,
          };
        });
        expect(metrics.docOverflow, JSON.stringify({size, metrics})).toBeLessThanOrEqual(0);
        expect(metrics.bodyOverflow, JSON.stringify({size, metrics})).toBeLessThanOrEqual(0);
        expect(metrics.previewRight, JSON.stringify({size, metrics}))
          .toBeLessThanOrEqual(metrics.viewport + 1);
        expect(metrics.toolsRight, JSON.stringify({size, metrics}))
          .toBeLessThanOrEqual(metrics.detailRight + 1);
        expect(metrics.previewHeight).toBeGreaterThan(0);
      }
      expect(state.boardCalls).toBe(2);
      expect(errors).toEqual([]);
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
