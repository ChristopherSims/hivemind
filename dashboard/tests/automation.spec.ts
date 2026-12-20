import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  buildRuleBody, emptyRuleDraft,
  type RuleDraft, type SupervisorStatus, type SupervisorTickReport, type TriggerFiring,
  type TriggerRule, type TriggerTickReport,
} from "../src/automation-model";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5235;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/automation.html`;
let harness: ChildProcess | null = null;

function rule(over: Partial<TriggerRule> = {}): TriggerRule {
  return {
    id: "rule_1", project_id: "proj-1", title: "Follow up completed tasks",
    event: "task.status_changed", match: {task_status: "completed"},
    action: {type: "create_task", title: "Review the task", description: "Review the completed task."},
    enabled: true, revision: 1, created_seq: 3, ...over,
  };
}

function firing(over: Partial<TriggerFiring> = {}): TriggerFiring {
  return {
    id: "firing_old", project_id: "proj-1", rule_id: "rule_1", event: "task.status_changed",
    source_kind: "task", source_id: "task_old", source_revision: 1, trigger_seq: 5,
    action: "create_task", outcome: "applied", result_id: "task_created_old", error_code: null,
    fired_at: "2026-12-20T10:00:00Z", ...over,
  };
}

const SUPERVISOR_OFF: SupervisorStatus = {
  enabled: false, project_id: "proj-1", dispatch_limit: 8, escalate_conversations: true,
  standup_reminders: false, last_report: null,
};

const DRY_RUN: TriggerTickReport = {
  project_id: "proj-1", as_of_seq: 42, evaluated: 1, duplicates: 0, truncated: false,
  planned: [
    {rule_id: "rule_1", title: "Follow up completed tasks", action: "create_task",
      source_kind: "task", source_id: "task_1", source_revision: 2, would_fire: true},
    {rule_id: "rule_1", title: "Follow up completed tasks", action: "create_task",
      source_kind: "task", source_id: "task_2", source_revision: 1, would_fire: false,
      skip_reason: "target_unavailable"},
  ],
  fired: [],
};

const TICK_REPORT: TriggerTickReport = {
  project_id: "proj-1", as_of_seq: 43, evaluated: 1, duplicates: 1, truncated: false, planned: [],
  fired: [{rule_id: "rule_1", firing_id: "firing_new", outcome: "applied", result_id: "task_9",
    source_kind: "task", source_id: "task_1", source_revision: 2, action: "create_task"}],
};

const SUPERVISOR_REPORT: SupervisorTickReport = {
  project_id: "proj-1",
  dispatched: [{task_id: "task_7", run_id: "run_2", agent_id: "agt_1"}],
  skipped: [{task_id: "task_8", reason: "no_live_run"}],
  escalated: [{request_id: "conv_req_3", escalation_id: "conv_esc_4"}],
  conversation_skipped: [{request_id: "conv_req_5", reason: "forbidden"}],
  standups: [{task_id: "task_9", agent_id: "agt_2"}],
};

type RequestRecord = {method: string; path: string; body: unknown; key: string | null};
type StubState = {
  rules: TriggerRule[];
  rulesEnabled: boolean;
  firings: TriggerFiring[];
  playbooks: {id: string; title: string; status: string}[];
  supervisor: SupervisorStatus;
  dryRun: TriggerTickReport | null;
  tick: TriggerTickReport | null;
  supervisorTick: SupervisorTickReport | null;
};
type Stubbed = StubState & {requests: RequestRecord[]; unexpected: string[]};

function baseState(over: Partial<StubState> = {}): StubState {
  return {
    rules: [], rulesEnabled: true, firings: [firing()], playbooks: [],
    supervisor: {...SUPERVISOR_OFF}, dryRun: null, tick: null, supervisorTick: null, ...over,
  };
}

async function stub(page: Page, state: StubState): Promise<Stubbed> {
  const self: Stubbed = {...state, requests: [], unexpected: []};
  await page.route("**/v1/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const bare = url.pathname.replace(/^\/v1\//, "");
    const path = bare + url.search;
    const method = request.method();
    let body: unknown = null;
    try { body = request.postDataJSON(); } catch { body = null; }
    self.requests.push({method, path, body, key: request.headers()["idempotency-key"] ?? null});

    if (method === "GET" && /^projects\/[^/]+\/trigger-rules$/.test(bare)) {
      return ok(route, {enabled: self.rulesEnabled, rules: self.rules});
    }
    const createMatch = bare.match(/^projects\/([^/]+)\/trigger-rules$/);
    if (method === "POST" && createMatch) {
      const input = (body ?? {}) as Record<string, unknown>;
      const created: TriggerRule = {
        id: `rule_new_${self.rules.length + 1}`, project_id: decodeURIComponent(createMatch[1]),
        title: String(input.title ?? ""), event: input.event as TriggerRule["event"],
        match: (input.match ?? {}) as TriggerRule["match"],
        action: input.action as TriggerRule["action"], enabled: input.enabled !== false,
        revision: 1, created_seq: 100,
      };
      self.rules = [created, ...self.rules];
      return ok(route, created);
    }
    if (method === "GET" && /^projects\/[^/]+\/trigger-firings$/.test(bare)) {
      return ok(route, {firings: self.firings});
    }
    if (method === "POST" && /^projects\/[^/]+\/trigger-rules:dry-run$/.test(bare)) {
      return ok(route, self.dryRun);
    }
    if (method === "POST" && /^projects\/[^/]+\/trigger-rules:tick$/.test(bare)) {
      const report = self.tick;
      if (report) {
        for (const item of report.fired) {
          self.firings = [{
            id: item.firing_id, project_id: "proj-1", rule_id: item.rule_id,
            event: "task.status_changed", source_kind: item.source_kind, source_id: item.source_id,
            source_revision: item.source_revision, action: item.action, outcome: "applied",
            result_id: item.result_id, error_code: null, fired_at: "2026-12-20T12:00:00Z",
          }, ...self.firings];
        }
      }
      return ok(route, report);
    }
    const patchMatch = bare.match(/^trigger-rules\/([^/]+)$/);
    if (method === "PATCH" && patchMatch) {
      const id = decodeURIComponent(patchMatch[1]);
      const found = self.rules.find(item => item.id === id);
      if (!found) return fail(route, 404, "not found");
      const input = (body ?? {}) as Record<string, unknown>;
      if (Number(input.expected_revision) !== found.revision) return fail(route, 412, "revision conflict");
      if (input.title !== undefined) found.title = String(input.title);
      if (input.enabled !== undefined) found.enabled = Boolean(input.enabled);
      if (input.action !== undefined) found.action = input.action as TriggerRule["action"];
      found.revision += 1;
      return ok(route, found);
    }
    if (method === "DELETE" && patchMatch) {
      const id = decodeURIComponent(patchMatch[1]);
      const found = self.rules.find(item => item.id === id);
      if (!found) return fail(route, 404, "not found");
      const expected = Number(url.searchParams.get("expected_revision"));
      if (expected !== found.revision) return fail(route, 412, "revision conflict");
      self.rules = self.rules.filter(item => item.id !== id);
      return ok(route, {rule_id: id, deleted: true});
    }
    if (method === "GET" && /^projects\/[^/]+\/supervisor$/.test(bare)) {
      return ok(route, self.supervisor);
    }
    if (method === "POST" && /^projects\/[^/]+\/supervisor:tick$/.test(bare)) {
      if (self.supervisorTick) self.supervisor = {...self.supervisor, last_report: self.supervisorTick};
      return ok(route, self.supervisorTick);
    }
    if (method === "GET" && /^projects\/[^/]+\/playbooks$/.test(bare)) {
      const status = url.searchParams.get("status");
      const playbooks = self.playbooks.filter(item => !status || item.status === status);
      return ok(route, {enabled: true, playbooks});
    }
    self.unexpected.push(`${method} ${path}`);
    return fail(route, 599, "unexpected call");
  });
  return self;
}

async function ok(route: Route, data: unknown) {
  await route.fulfill({status: 200, contentType: "application/json", body: JSON.stringify({data})});
}

async function fail(route: Route, status: number, message: string) {
  await route.fulfill({status, contentType: "application/json",
    body: JSON.stringify({error: {code: "failed", message, retryable: false}})});
}

function track(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", error => errors.push(String(error)));
  return errors;
}

async function waitForHarness() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(HARNESS);
      if (response.ok) return;
    } catch { /* not ready */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error("automation harness did not start");
}

async function overflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

test.describe("automation (isolated harness)", () => {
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

  test("disabled rules and supervisor show honest notices and hide create and tick controls", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({rulesEnabled: false}));
    await page.goto(HARNESS);
    await expect(page.getByTestId("automation-view")).toBeVisible();
    await expect(page.getByRole("heading", {name: /Automation/})).toBeVisible();
    await expect(page.getByTestId("rules-disabled"))
      .toContainText("Trigger rules are disabled. Enable the trigger_rules policy in the integration configuration.");
    await expect(page.getByTestId("rule-create")).toHaveCount(0);
    await expect(page.getByTestId("rules-tick")).toHaveCount(0);
    await expect(page.getByTestId("rules-preview")).toHaveCount(0);
    await expect(page.getByTestId("rule-form")).toHaveCount(0);
    await expect(page.getByTestId("automation-refresh")).toBeVisible();

    await page.getByTestId("automation-tab-supervisor").click();
    await expect(page.getByTestId("supervisor-disabled"))
      .toContainText("The floor supervisor is disabled. Enable the floor_supervisor policy with an admin operator.");
    await expect(page.getByTestId("supervisor-tick")).toHaveCount(0);
    await expect(page.getByTestId("supervisor-report")).toHaveCount(0);

    // Playbooks are not queried while trigger rules are disabled.
    expect(api.requests.some(request => request.path.includes("playbooks"))).toBe(false);

    // Observer and agent roles never see the operator panels.
    await page.getByTestId("harness-observer-role").click();
    await expect(page.getByTestId("automation-unavailable"))
      .toContainText("Automation is available to admin and human operators only.");
    await expect(page.getByTestId("rules-panel")).toHaveCount(0);
    await expect(page.getByTestId("supervisor-panel")).toHaveCount(0);
    await page.getByTestId("harness-agent-role").click();
    await expect(page.getByTestId("automation-view")).toHaveAttribute("data-role", "agent");
    await expect(page.getByTestId("automation-unavailable")).toBeVisible();
    expect(api.requests.every(request => request.method === "GET")).toBe(true);
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("create task rule sends the strict body and the toggle sends PATCH with expected_revision", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rules: [],
      playbooks: [{id: "pb_1", title: "Triage", status: "approved"},
        {id: "pb_2", title: "Draft only", status: "draft"}],
    }));
    await page.goto(HARNESS);
    await expect(page.getByTestId("rules-panel")).toBeVisible();
    await expect(page.getByTestId("rule-row")).toHaveCount(0);
    await expect(page.getByTestId("rules-empty")).toContainText("No trigger rules yet.");
    await expect(page.getByTestId("rules-firing-row")).toHaveCount(1);
    await expect(page.getByTestId("rules-firing-row")).toContainText("applied");
    await expect(page.getByTestId("rules-firing-row")).toContainText("rule_1");
    await expect(page.getByTestId("rules-firing-row")).toContainText("task_old");
    await expect(page.getByTestId("rules-firing-row")).toContainText("task_created_old");
    await expect(page.getByTestId("rules-firing-row").locator('td[data-label="Error"]')).toHaveText("-");

    await page.getByTestId("rule-create").click();
    await expect(page.getByTestId("rule-form")).toBeVisible();
    await expect(page.getByTestId("rule-event")).toHaveValue("task.status_changed");
    await expect(page.getByTestId("rule-match-status")).toBeVisible();
    await expect(page.getByTestId("rule-match-decision")).toHaveCount(0);
    await expect(page.getByTestId("rule-action-type")).toBeVisible();
    // Only approved playbooks reach the picker.
    await expect(page.getByTestId("rule-playbook").locator("option")).toHaveCount(2);
    await expect(page.getByTestId("rule-playbook").locator("option").first()).toHaveText("No playbook");
    await expect(page.getByTestId("rule-playbook").locator("option").nth(1)).toHaveText("Triage");

    await page.getByTestId("rule-title").fill("Follow up failed tasks");
    await page.getByTestId("rule-match-status").selectOption("failed");
    await page.getByTestId("rule-task-title").fill("Follow up the failure");
    await page.getByTestId("rule-description").fill("Check the failed task and record next steps.");
    await page.getByTestId("rule-priority").selectOption("high");
    await page.getByTestId("rule-assigned-agent").selectOption("agt_1");
    await page.getByTestId("rule-playbook").selectOption("pb_1");
    await page.getByTestId("rule-save").click();
    await expect(page.getByTestId("rules-notice")).toHaveText("Rule created.");
    await expect(page.getByTestId("rule-form")).toHaveCount(0);
    await expect(page.getByTestId("rule-row")).toHaveCount(1);

    const post = api.requests.find(request => request.method === "POST");
    const expectedDraft: RuleDraft = {
      ...emptyRuleDraft(), title: "Follow up failed tasks", event: "task.status_changed",
      matchTaskStatus: "failed", actionType: "create_task", taskTitle: "Follow up the failure",
      description: "Check the failed task and record next steps.", assignedAgentId: "agt_1",
      priority: "high", playbookId: "pb_1",
    };
    expect(post?.path).toBe("projects/proj-1/trigger-rules");
    expect(post?.body).toEqual(buildRuleBody(expectedDraft));
    expect(post?.body).toEqual({
      title: "Follow up failed tasks", event: "task.status_changed", match: {task_status: "failed"},
      action: {type: "create_task", title: "Follow up the failure",
        description: "Check the failed task and record next steps.",
        assigned_agent_id: "agt_1", priority: "high", playbook_id: "pb_1"},
      enabled: true,
    });
    expect((post?.key ?? "").length).toBeGreaterThan(0);

    const row = page.locator('[data-testid="rule-row"][data-rule="rule_new_1"]');
    await expect(row).toContainText("Follow up failed tasks");
    await expect(row).toContainText("task.status_changed / status failed");
    await expect(row).toContainText("Create task: Follow up the failure (playbook pb_1) -> agt_1");
    await expect(row).toContainText("Enabled");
    await row.getByTestId("rule-toggle").click();
    await expect(page.getByTestId("rules-notice")).toHaveText("Rule paused.");
    await expect.poll(() => api.requests.filter(request => request.method === "PATCH").length).toBe(1);
    const patch = api.requests.find(request => request.method === "PATCH");
    expect(patch?.path).toBe("trigger-rules/rule_new_1");
    expect(patch?.body).toEqual({expected_revision: 1, enabled: false});
    expect((patch?.key ?? "").length).toBeGreaterThan(0);
    await expect(row).toContainText("Paused");
    await expect(row.getByTestId("rule-toggle")).toHaveText("Enable");
    await expect(row.getByTestId("rule-toggle")).toHaveAttribute("aria-label", "Enable Follow up failed tasks");
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("notify rule validates the message and posts a notify_agent action", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({rules: []}));
    await page.goto(HARNESS);
    await page.getByTestId("rule-create").click();
    await expect(page.getByTestId("rule-playbook").locator("option").first())
      .toHaveText("No approved playbooks");
    await page.getByTestId("rule-title").fill("Notify on rejected verification");
    await page.getByTestId("rule-event").selectOption("verification.decided");
    await expect(page.getByTestId("rule-match-decision")).toBeVisible();
    await expect(page.getByTestId("rule-match-status")).toHaveCount(0);
    await page.getByTestId("rule-match-decision").selectOption("rejected");
    await page.getByTestId("rule-match-agent").selectOption("agt_2");
    await page.getByTestId("rule-action-notify").check();
    await expect(page.getByTestId("rule-task-title")).toHaveCount(0);
    await page.getByTestId("rule-save").click();
    await expect(page.getByTestId("rules-form-error")).toContainText("Pick an agent to notify.");
    await expect(page.getByTestId("rule-agent")).toBeVisible();
    await page.getByTestId("rule-agent").selectOption("agt_1");
    await page.getByTestId("rule-save").click();
    await expect(page.getByTestId("rules-form-error")).toContainText("Message is required.");
    await page.getByTestId("rule-message").fill("Fix the rejected verification.");
    await page.getByTestId("rule-save").click();
    await expect(page.getByTestId("rules-notice")).toHaveText("Rule created.");
    const post = api.requests.find(request => request.method === "POST");
    expect(post?.path).toBe("projects/proj-1/trigger-rules");
    expect(post?.body).toEqual({
      title: "Notify on rejected verification", event: "verification.decided",
      match: {verification_decision: "rejected", agent_id: "agt_2"},
      action: {type: "notify_agent", agent_id: "agt_1", message: "Fix the rejected verification."},
      enabled: true,
    });
    await expect(page.getByTestId("rule-row"))
      .toContainText("verification.decided / decision rejected / agent agt_2");
    await expect(page.getByTestId("rule-row")).toContainText("Notify agt_1");
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("dry-run renders planned rows, tick renders fired outcomes and delete confirms with expected revision", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({rules: [rule()], dryRun: DRY_RUN, tick: TICK_REPORT}));
    await page.goto(HARNESS);
    await expect(page.getByTestId("rule-row")).toHaveCount(1);
    await expect(page.getByTestId("rules-fired")).toHaveCount(0);
    await expect(page.getByTestId("rules-planned")).toHaveCount(0);

    await page.getByTestId("rules-preview").click();
    await expect(page.getByTestId("rules-planned")).toBeVisible();
    const planned = page.getByTestId("rules-planned-row");
    await expect(planned).toHaveCount(2);
    await expect(planned.nth(0)).toContainText("would_fire");
    await expect(planned.nth(0)).toContainText("task_1");
    await expect(planned.nth(1)).toContainText("skipped");
    await expect(planned.nth(1)).toContainText("The target agent or approved playbook is unavailable");
    const dry = api.requests.find(request => request.method === "POST"
      && request.path === "projects/proj-1/trigger-rules:dry-run");
    expect(dry?.body).toEqual({});

    await page.getByTestId("rules-tick").click();
    await expect(page.getByTestId("rules-fired")).toBeVisible();
    await expect(page.getByTestId("rules-fired-row")).toHaveCount(1);
    await expect(page.getByTestId("rules-fired-row")).toContainText("applied");
    await expect(page.getByTestId("rules-fired-row")).toContainText("task_9");
    await expect(page.getByTestId("rules-fired-summary")).toContainText("duplicates skipped 1");
    const tick = api.requests.find(request => request.method === "POST"
      && request.path === "projects/proj-1/trigger-rules:tick");
    expect(tick?.body).toEqual({limit: 8});
    expect((tick?.key ?? "").length).toBeGreaterThan(0);
    await expect(page.getByTestId("rules-firing-row")).toHaveCount(2);
    await expect(page.locator('[data-testid="rules-firing-row"][data-firing="firing_new"]'))
      .toContainText("task_9");

    // No firing was caused by the dry-run: only the tick and the stub ledger wrote rows.
    expect(api.requests.filter(request => request.path.endsWith(":dry-run"))).toHaveLength(1);

    const row = page.locator('[data-testid="rule-row"][data-rule="rule_1"]');
    await row.getByTestId("rule-delete").click();
    const dialog = page.getByRole("dialog", {name: /Delete rule "Follow up completed tasks"/});
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", {name: "Cancel"})).toBeFocused();
    await expect(dialog).toContainText("Firings already recorded stay in the audit log.");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(api.requests.some(request => request.method === "DELETE")).toBe(false);
    await row.getByTestId("rule-delete").click();
    await page.getByRole("dialog").getByRole("button", {name: "Delete rule"}).click();
    await expect(page.getByTestId("rules-notice")).toHaveText("Rule deleted.");
    const remove = api.requests.find(request => request.method === "DELETE");
    expect(remove?.path).toBe("trigger-rules/rule_1?expected_revision=1");
    expect((remove?.key ?? "").length).toBeGreaterThan(0);
    await expect(page.getByTestId("rule-row")).toHaveCount(0);
    await expect(page.getByTestId("rules-empty")).toBeVisible();
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("supervisor reports last_report null honestly and renders a tick report", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rulesEnabled: false,
      supervisor: {...SUPERVISOR_OFF, enabled: true},
      supervisorTick: SUPERVISOR_REPORT,
    }));
    await page.goto(HARNESS);
    await page.getByTestId("automation-tab-supervisor").click();
    await expect(page.getByTestId("supervisor-panel")).toBeVisible();
    await expect(page.getByTestId("supervisor-disabled")).toHaveCount(0);
    await expect(page.getByTestId("supervisor-dispatch-limit")).toHaveText("8");
    await expect(page.getByTestId("supervisor-escalate")).toHaveText("Enabled");
    await expect(page.getByTestId("supervisor-standups-policy")).toHaveText("Disabled");
    await expect(page.getByTestId("supervisor-last-report")).toContainText("No tick report in this process yet.");
    await expect(page.getByTestId("supervisor-report")).toHaveCount(0);

    await page.getByTestId("supervisor-tick").click();
    await expect(page.getByTestId("supervisor-notice")).toContainText("1 dispatched");
    const tick = api.requests.find(request => request.method === "POST");
    expect(tick?.path).toBe("projects/proj-1/supervisor:tick");
    expect(tick?.body).toEqual({});
    expect((tick?.key ?? "").length).toBeGreaterThan(0);
    await expect(page.getByTestId("supervisor-last-report")).toHaveCount(0);
    await expect(page.getByTestId("supervisor-report")).toBeVisible();
    const dispatched = page.getByTestId("supervisor-dispatched-row");
    await expect(dispatched).toHaveCount(1);
    await expect(dispatched).toContainText("task_7");
    await expect(dispatched).toContainText("run_2");
    await expect(dispatched).toContainText("agt_1");
    await expect(dispatched.locator('td[data-label="Execution"]')).toHaveText("-");
    const skipped = page.getByTestId("supervisor-skipped-row");
    await expect(skipped).toContainText("task_8");
    await expect(skipped).toContainText("No live idle run for the assigned agent");
    await expect(skipped).toContainText("no_live_run");
    await expect(page.getByTestId("supervisor-escalated-row")).toContainText("conv_req_3");
    await expect(page.getByTestId("supervisor-escalated-row")).toContainText("conv_esc_4");
    await expect(page.getByTestId("supervisor-conversation-skipped-row"))
      .toContainText("The configured operator may not act for the target");
    await expect(page.getByTestId("supervisor-standup-row")).toContainText("task_9");
    await expect(page.getByTestId("supervisor-standup-row")).toContainText("agt_2");
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("keyboard tabs switch panes and both widths stay overflow free without console errors", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rules: [rule()],
      supervisor: {...SUPERVISOR_OFF, enabled: true, last_report: SUPERVISOR_REPORT},
    }));
    await page.goto(HARNESS);
    const rulesTab = page.getByTestId("automation-tab-rules");
    const supervisorTab = page.getByTestId("automation-tab-supervisor");
    await expect(rulesTab).toHaveAttribute("aria-selected", "true");
    await expect(rulesTab).toHaveAttribute("tabindex", "0");
    await expect(supervisorTab).toHaveAttribute("tabindex", "-1");
    await expect(page.getByTestId("automation-pane-rules")).toBeVisible();
    await expect(page.getByTestId("automation-pane-supervisor")).toBeHidden();
    await expect(page.getByRole("tablist", {name: "Automation perspectives"})).toBeVisible();

    await rulesTab.focus();
    await page.keyboard.press("ArrowRight");
    await expect(supervisorTab).toHaveAttribute("aria-selected", "true");
    await expect(supervisorTab).toBeFocused();
    await expect(rulesTab).toHaveAttribute("aria-selected", "false");
    await expect(page.getByTestId("automation-pane-supervisor")).toBeVisible();
    await expect(page.getByTestId("automation-pane-rules")).toBeHidden();
    await page.keyboard.press("Home");
    await expect(rulesTab).toHaveAttribute("aria-selected", "true");
    await expect(rulesTab).toBeFocused();
    await page.keyboard.press("End");
    await expect(supervisorTab).toHaveAttribute("aria-selected", "true");
    await expect(supervisorTab).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(rulesTab).toHaveAttribute("aria-selected", "true");
    await expect(rulesTab).toBeFocused();
    await expect(page.getByTestId("automation-pane-rules")).toBeVisible();

    for (const width of [1280, 390]) {
      await page.setViewportSize({width, height: width === 390 ? 844 : 900});
      await page.getByTestId("automation-tab-rules").click();
      await expect(page.getByTestId("rule-row")).toHaveCount(1);
      if (await page.getByTestId("rule-form").count() === 0) await page.getByTestId("rule-create").click();
      await expect(page.getByTestId("rule-form")).toBeVisible();
      await page.getByTestId("rule-event").selectOption("verification.decided");
      await expect(page.getByTestId("rule-match-decision")).toBeVisible();
      expect(await overflow(page), `rules tab overflow at ${width}px`).toBeLessThanOrEqual(0);
      await page.getByTestId("automation-tab-supervisor").click();
      await expect(page.getByTestId("supervisor-report")).toBeVisible();
      await expect(page.getByTestId("supervisor-dispatched-row")).toHaveCount(1);
      expect(await overflow(page), `supervisor tab overflow at ${width}px`).toBeLessThanOrEqual(0);
    }
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });
});
