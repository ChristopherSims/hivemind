import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  buildRuleBody, buildRuleUpdate, emptyRuleDraft,
  type Playbook, type ReflectionRecord, type ReflectionTickReport, type RuleDraft,
  type SupervisorTickReport, type TriggerFiring, type TriggerRule, type TriggerTickReport,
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

function playbook(over: Partial<Playbook> = {}): Playbook {
  return {
    id: "pb_1", project_id: "proj-1", title: "Triage checklist", summary: "Sort incoming work.",
    instructions: "Read the report.\nRecord findings.", acceptance_checks: ["Checklist recorded"],
    required_capabilities: ["python"], suggested_runtime: "local", status: "draft", revision: 1,
    created_at: "2026-12-20T10:00:00Z", updated_at: "2026-12-20T10:00:00Z", ...over,
  };
}

function reflectionRecord(over: Partial<ReflectionRecord> = {}): ReflectionRecord {
  return {
    id: "rec_1", project_id: "proj-1", verification_id: "ver_1", verification_revision: 2,
    task_id: "task_1", producer_agent_id: "agt_1", decision: "verified", memory_id: "mem_1",
    playbook_id: "pb_prop_1", created_at: "2026-12-20T10:00:00Z", ...over,
  };
}

const SUPERVISOR_OFF = {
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

const REFLECTION_TICK: ReflectionTickReport = {
  project_id: "proj-1",
  created: [
    {verification_id: "ver_1", memory_id: "mem_new_1", playbook_id: "pb_new_1", record_id: "rec_1"},
    {verification_id: "ver_2", memory_id: "mem_new_2", playbook_id: null, record_id: "rec_2"},
  ],
  skipped: [
    {verification_id: "ver_3", reason: "no_producer"},
    {verification_id: null, reason: "malformed_verification"},
  ],
};

type ReflectionState = {
  enabled: boolean;
  playbookProposals?: boolean;
  records: ReflectionRecord[];
  tick: ReflectionTickReport | null;
  malformed?: boolean;
  tickFailure?: {status: number; code: string; message: string} | null;
};

type RequestRecord = {method: string; path: string; body: unknown; key: string | null};
type StubState = {
  rules: TriggerRule[];
  rulesEnabled: boolean;
  firings: TriggerFiring[];
  playbooks: Playbook[];
  playbooksEnabled: boolean;
  playbooksMalformed: boolean;
  suggestions: Playbook[];
  supervisor: Record<string, unknown>;
  dryRun: TriggerTickReport | null;
  tick: TriggerTickReport | null;
  supervisorTick: SupervisorTickReport | null;
  applyConflict: boolean;
  reflections: ReflectionState;
};
type Stubbed = StubState & {requests: RequestRecord[]; unexpected: string[]};

function baseState(over: Partial<StubState> = {}): StubState {
  return {
    rules: [], rulesEnabled: true, firings: [firing()], playbooks: [], playbooksEnabled: true,
    playbooksMalformed: false, suggestions: [], supervisor: {...SUPERVISOR_OFF}, dryRun: null, tick: null,
    supervisorTick: null, applyConflict: false,
    reflections: {enabled: true, playbookProposals: true, records: [], tick: null}, ...over,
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
    const ruleMatch = bare.match(/^trigger-rules\/([^/]+)$/);
    if (method === "PATCH" && ruleMatch) {
      const id = decodeURIComponent(ruleMatch[1]);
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
    if (method === "DELETE" && ruleMatch) {
      const id = decodeURIComponent(ruleMatch[1]);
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
    if (method === "GET" && /^projects\/[^/]+\/playbooks:suggest$/.test(bare)) {
      if (!self.playbooksEnabled) return ok(route, {enabled: false, suggestions: []});
      const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      const suggestions = query
        ? self.suggestions.filter(book =>
          `${book.title} ${book.summary ?? ""}`.toLowerCase().includes(query))
        : [];
      return ok(route, {enabled: true, suggestions});
    }
    if (method === "GET" && /^projects\/[^/]+\/playbooks$/.test(bare)) {
      if (self.playbooksMalformed) return ok(route, {unexpected: true});
      if (!self.playbooksEnabled) return ok(route, {enabled: false, playbooks: []});
      const status = url.searchParams.get("status");
      const playbooks = self.playbooks.filter(item => !status || item.status === status);
      return ok(route, {enabled: true, playbooks});
    }
    const playbookCreateMatch = bare.match(/^projects\/([^/]+)\/playbooks$/);
    if (method === "POST" && playbookCreateMatch) {
      const input = (body ?? {}) as Record<string, unknown>;
      const created: Playbook = {
        id: `pb_new_${self.playbooks.length + 1}`,
        project_id: decodeURIComponent(playbookCreateMatch[1]),
        title: String(input.title ?? ""),
        summary: typeof input.summary === "string" ? input.summary : null,
        instructions: String(input.instructions ?? ""),
        acceptance_checks: Array.isArray(input.acceptance_checks)
          ? input.acceptance_checks.map(String) : [],
        required_capabilities: Array.isArray(input.required_capabilities)
          ? input.required_capabilities.map(String) : [],
        suggested_runtime: typeof input.suggested_runtime === "string" ? input.suggested_runtime : null,
        status: "draft", revision: 1, created_at: "2026-12-20T12:00:00Z",
        updated_at: "2026-12-20T12:00:00Z",
      };
      self.playbooks = [created, ...self.playbooks];
      return ok(route, created);
    }
    const playbookStatusMatch = bare.match(/^playbooks\/([^/]+):(approve|archive)$/);
    if (method === "POST" && playbookStatusMatch) {
      const id = decodeURIComponent(playbookStatusMatch[1]);
      const found = self.playbooks.find(item => item.id === id);
      if (!found) return fail(route, 404, "not found");
      const input = (body ?? {}) as Record<string, unknown>;
      if (Number(input.expected_revision) !== found.revision) return fail(route, 412, "revision conflict");
      if (found.status === "archived") return fail(route, 409, "playbook is archived", "playbook_archived");
      found.status = playbookStatusMatch[2] === "approve" ? "approved" : "archived";
      found.revision += 1;
      return ok(route, found);
    }
    const playbookApplyMatch = bare.match(/^playbooks\/([^/]+):apply$/);
    if (method === "POST" && playbookApplyMatch) {
      const id = decodeURIComponent(playbookApplyMatch[1]);
      const found = self.playbooks.find(item => item.id === id);
      if (!found) return fail(route, 404, "not found");
      const input = (body ?? {}) as Record<string, unknown>;
      if (Number(input.expected_revision) !== found.revision) return fail(route, 412, "revision conflict");
      if (self.applyConflict || found.status !== "approved") {
        return fail(route, 409, "playbook must be approved before applying", "playbook_not_approved");
      }
      return ok(route, {id: "task_applied_1", revision: 1,
        title: typeof input.title === "string" ? input.title : found.title});
    }
    const playbookMatch = bare.match(/^playbooks\/([^/]+)$/);
    if (method === "PATCH" && playbookMatch) {
      const id = decodeURIComponent(playbookMatch[1]);
      const found = self.playbooks.find(item => item.id === id);
      if (!found) return fail(route, 404, "not found");
      const input = (body ?? {}) as Record<string, unknown>;
      if (Number(input.expected_revision) !== found.revision) return fail(route, 412, "revision conflict");
      if (found.status === "archived") return fail(route, 409, "playbook is archived", "playbook_archived");
      if (typeof input.title === "string") found.title = input.title;
      if (typeof input.summary === "string") found.summary = input.summary;
      if (typeof input.instructions === "string") found.instructions = input.instructions;
      if (Array.isArray(input.acceptance_checks)) found.acceptance_checks = input.acceptance_checks.map(String);
      if (Array.isArray(input.required_capabilities)) {
        found.required_capabilities = input.required_capabilities.map(String);
      }
      if (typeof input.suggested_runtime === "string") found.suggested_runtime = input.suggested_runtime;
      found.status = "draft";
      found.revision += 1;
      return ok(route, found);
    }
    if (method === "DELETE" && playbookMatch) {
      const id = decodeURIComponent(playbookMatch[1]);
      const found = self.playbooks.find(item => item.id === id);
      if (!found) return fail(route, 404, "not found");
      const expected = Number(url.searchParams.get("expected_revision"));
      if (expected !== found.revision) return fail(route, 412, "revision conflict");
      self.playbooks = self.playbooks.filter(item => item.id !== id);
      return ok(route, {playbook_id: id, deleted: true});
    }
    if (method === "GET" && /^projects\/[^/]+\/reflections$/.test(bare)) {
      if (self.reflections.malformed) return ok(route, {unexpected: true});
      if (!self.reflections.enabled) return ok(route, {enabled: false, records: []});
      return ok(route, {enabled: true,
        ...(self.reflections.playbookProposals === undefined
          ? {} : {playbook_proposals: self.reflections.playbookProposals}),
        records: self.reflections.records});
    }
    if (method === "POST" && /^projects\/[^/]+\/reflections:tick$/.test(bare)) {
      if (!self.reflections.enabled) {
        return fail(route, 409, "reflection is disabled", "reflection_disabled");
      }
      if (self.reflections.tickFailure) {
        const failure = self.reflections.tickFailure;
        return fail(route, failure.status, failure.message, failure.code);
      }
      return ok(route, self.reflections.tick);
    }
    self.unexpected.push(`${method} ${path}`);
    return fail(route, 599, "unexpected call");
  });
  return self;
}

async function ok(route: Route, data: unknown) {
  await route.fulfill({status: 200, contentType: "application/json", body: JSON.stringify({data})});
}

async function fail(route: Route, status: number, message: string, code = "failed") {
  await route.fulfill({status, contentType: "application/json",
    body: JSON.stringify({error: {code, message, retryable: false}})});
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
    await expect(page.locator(".rules-toolbar-note")).toHaveCount(0);

    await page.getByTestId("automation-tab-supervisor").click();
    await expect(page.getByTestId("supervisor-disabled"))
      .toContainText("The floor supervisor is disabled. Enable the floor_supervisor policy with an admin operator.");
    await expect(page.getByTestId("supervisor-tick")).toHaveCount(0);
    await expect(page.getByTestId("supervisor-report")).toHaveCount(0);

    // Playbooks and reflection are not queried until their tabs are opened.
    expect(api.requests.some(request => request.path.includes("playbooks"))).toBe(false);
    expect(api.requests.some(request => request.path.includes("reflections"))).toBe(false);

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
      playbooks: [playbook({id: "pb_1", title: "Triage", status: "approved"}),
        playbook({id: "pb_2", title: "Draft only", status: "draft"})],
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
    await expect(page.locator(".rules-toolbar-note"))
      .toHaveText("Preview only scans; a tick can fire rules.");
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

  test("rule edit locks event and match controls and sends PATCH from buildRuleUpdate", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({rules: [rule()]}));
    await page.goto(HARNESS);
    const row = page.locator('[data-testid="rule-row"][data-rule="rule_1"]');
    await expect(row).toBeVisible();
    await row.getByTestId("rule-edit").click();
    await expect(page.getByTestId("rule-form")).toBeVisible();
    await expect(page.getByTestId("rule-title")).toHaveValue("Follow up completed tasks");
    await expect(page.getByTestId("rule-event")).toBeDisabled();
    await expect(page.getByTestId("rule-event")).toHaveValue("task.status_changed");
    await expect(page.getByTestId("rule-match-status")).toBeDisabled();
    await expect(page.getByTestId("rule-match-status")).toHaveValue("completed");
    await expect(page.getByTestId("rule-match-agent")).toBeDisabled();
    await expect(page.getByTestId("rule-task-title")).toHaveValue("Review the task");
    await expect(page.getByTestId("rule-description")).toHaveValue("Review the completed task.");
    await expect(page.getByTestId("rule-priority")).toHaveValue("medium");
    await expect(page.getByTestId("rule-enabled")).toBeChecked();

    await page.getByTestId("rule-title").fill("Edited follow-up");
    await page.getByTestId("rule-enabled").uncheck();
    await page.getByTestId("rule-save").click();
    await expect(page.getByTestId("rules-notice")).toHaveText("Rule updated.");
    await expect.poll(() => api.requests.filter(request => request.method === "PATCH").length).toBe(1);
    const patch = api.requests.find(request => request.method === "PATCH");
    expect(patch?.path).toBe("trigger-rules/rule_1");
    const expectedDraft: RuleDraft = {
      ...emptyRuleDraft(), title: "Edited follow-up", event: "task.status_changed",
      matchTaskStatus: "completed", actionType: "create_task", taskTitle: "Review the task",
      description: "Review the completed task.", priority: "medium", enabled: false,
    };
    expect(patch?.body).toEqual(buildRuleUpdate(rule(), expectedDraft));
    expect(patch?.body).toEqual({
      expected_revision: 1, title: "Edited follow-up", enabled: false,
      action: {type: "create_task", title: "Review the task",
        description: "Review the completed task.", priority: "medium"},
    });
    await expect(page.getByTestId("rule-row")).toContainText("Edited follow-up");
    await expect(page.getByTestId("rule-row")).toContainText("Paused");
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
    await dialog.getByRole("button", {name: "Cancel"}).click();
    await expect(dialog).toHaveCount(0);
    expect(api.requests.some(request => request.method === "DELETE")).toBe(false);
    await row.getByTestId("rule-delete").click();
    await expect(dialog).toBeVisible();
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

  test("supervisor distinguishes an unparsed last_report from a real null", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rulesEnabled: false,
      supervisor: {...SUPERVISOR_OFF, enabled: true,
        last_report: {project_id: "proj-1", bogus: true}},
    }));
    await page.goto(HARNESS);
    await page.getByTestId("automation-tab-supervisor").click();
    await expect(page.getByTestId("supervisor-last-report-text"))
      .toHaveText("The last supervisor report was not understood.");
    await expect(page.getByTestId("supervisor-last-report"))
      .not.toContainText("No tick report in this process yet.");
    await expect(page.getByTestId("supervisor-report")).toHaveCount(0);
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("permissionKey changes refetch mounted panels", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rules: [rule()],
      supervisor: {...SUPERVISOR_OFF, enabled: true},
    }));
    await page.goto(HARNESS);
    await expect(page.getByTestId("rules-panel")).toBeVisible();
    await page.getByTestId("automation-tab-supervisor").click();
    await expect(page.getByTestId("supervisor-panel")).toBeVisible();
    const ruleLoads = () => api.requests.filter(request => request.method === "GET"
      && request.path === "projects/proj-1/trigger-rules").length;
    const supervisorLoads = () => api.requests.filter(request => request.method === "GET"
      && request.path === "projects/proj-1/supervisor").length;
    await expect.poll(ruleLoads).toBe(1);
    await expect.poll(supervisorLoads).toBe(1);
    await page.getByTestId("harness-human-role").click();
    await expect(page.getByTestId("harness-scope")).toContainText("perm-human");
    await expect.poll(ruleLoads).toBe(2);
    await expect.poll(supervisorLoads).toBe(2);
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("playbooks disabled shows an honest notice and hides create", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({rulesEnabled: false, playbooksEnabled: false}));
    await page.goto(HARNESS);
    await page.getByTestId("automation-tab-playbooks").click();
    await expect(page.getByTestId("playbooks-panel")).toBeVisible();
    await expect(page.getByTestId("playbooks-disabled")).toContainText(
      "Playbooks are disabled. Enable the playbooks policy in the integration configuration.");
    await expect(page.getByTestId("playbook-create")).toHaveCount(0);
    await expect(page.getByTestId("playbook-suggest")).toHaveCount(0);
    await expect(page.getByTestId("playbook-row")).toHaveCount(0);
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("playbooks list renders statuses, filters client side, views text safely and creates a draft", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rulesEnabled: false,
      playbooks: [
        playbook({id: "pb_draft", title: "Draft book", status: "draft"}),
        playbook({id: "pb_approved", title: "Approved book", status: "approved",
          instructions: "Step <b>one</b>\nStep two"}),
        playbook({id: "pb_archived", title: "Archived book", status: "archived"}),
      ],
    }));
    await page.goto(HARNESS);
    await page.getByTestId("automation-tab-playbooks").click();
    await expect(page.getByTestId("playbook-row")).toHaveCount(3);
    const draftRow = page.locator('[data-testid="playbook-row"][data-playbook="pb_draft"]');
    const approvedRow = page.locator('[data-testid="playbook-row"][data-playbook="pb_approved"]');
    const archivedRow = page.locator('[data-testid="playbook-row"][data-playbook="pb_archived"]');
    await expect(draftRow).toContainText("draft");
    await expect(approvedRow).toContainText("approved");
    await expect(archivedRow).toContainText("archived");
    await expect(draftRow).toContainText("1");
    await expect(draftRow).toContainText("python");

    await page.getByTestId("playbook-filter-draft").click();
    await expect(page.getByTestId("playbook-row")).toHaveCount(1);
    await expect(draftRow).toBeVisible();
    await page.getByTestId("playbook-filter-approved").click();
    await expect(page.getByTestId("playbook-row")).toHaveCount(1);
    await expect(approvedRow).toBeVisible();
    await page.getByTestId("playbook-filter-all").click();
    await expect(page.getByTestId("playbook-row")).toHaveCount(3);

    // Instructions render as plain text, never as HTML.
    await approvedRow.getByTestId("playbook-view").click();
    const detail = page.getByTestId("playbook-detail");
    await expect(detail).toBeVisible();
    await expect(detail.getByTestId("playbook-detail-instructions")).toContainText("Step <b>one</b>");
    await expect(detail.locator("b")).toHaveCount(0);
    await detail.getByTestId("playbook-detail-close").click();
    await expect(detail).toHaveCount(0);

    await page.getByTestId("playbook-create").click();
    await expect(page.getByTestId("playbook-form")).toBeVisible();
    await page.getByTestId("playbook-save").click();
    await expect(page.getByTestId("playbook-form-error")).toContainText("Title is required.");
    await page.getByTestId("playbook-title").fill("Deploy checklist");
    await page.getByTestId("playbook-summary").fill("Steps before deploy.");
    await page.getByTestId("playbook-instructions").fill("Run tests.\nUpdate docs.");
    await page.getByTestId("playbook-checks").fill("Tests pass\n\nDocs updated");
    await page.getByTestId("playbook-capabilities").fill("python, git");
    await page.getByTestId("playbook-runtime").fill("docker");
    await page.getByTestId("playbook-save").click();
    await expect(page.getByTestId("playbooks-notice")).toHaveText("Playbook created as draft.");
    await expect(page.getByTestId("playbook-form")).toHaveCount(0);
    await expect(page.getByTestId("playbook-row")).toHaveCount(4);
    const post = api.requests.find(request => request.method === "POST"
      && request.path === "projects/proj-1/playbooks");
    expect(post?.body).toEqual({
      title: "Deploy checklist", instructions: "Run tests.\nUpdate docs.",
      acceptance_checks: ["Tests pass", "Docs updated"],
      required_capabilities: ["python", "git"],
      summary: "Steps before deploy.", suggested_runtime: "docker",
    });
    expect((post?.key ?? "").length).toBeGreaterThan(0);
    const created = page.locator('[data-testid="playbook-row"][data-playbook="pb_new_4"]');
    await expect(created).toContainText("Deploy checklist");
    await expect(created).toContainText("draft");
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("playbook edit resets approved to draft and approve, archive and delete send expected_revision", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rulesEnabled: false,
      playbooks: [playbook({id: "pb_1", status: "approved", revision: 2})],
    }));
    await page.goto(HARNESS);
    await page.getByTestId("automation-tab-playbooks").click();
    const row = page.locator('[data-testid="playbook-row"][data-playbook="pb_1"]');
    await expect(row).toContainText("approved");
    await expect(row.getByTestId("playbook-approve")).toHaveCount(0);
    await expect(row.getByTestId("playbook-apply")).toBeVisible();
    await row.getByTestId("playbook-edit").click();
    await expect(page.getByTestId("playbook-form")).toBeVisible();
    await expect(page.getByTestId("playbook-edit-clear-note")).toContainText(
      "Clearing Summary or Suggested runtime is not supported by the server");
    await expect(page.getByTestId("playbook-title")).toHaveValue("Triage checklist");
    await expect(page.getByTestId("playbook-summary")).toHaveValue("Sort incoming work.");
    await expect(page.getByTestId("playbook-instructions")).toHaveValue("Read the report.\nRecord findings.");
    await expect(page.getByTestId("playbook-checks")).toHaveValue("Checklist recorded");
    await expect(page.getByTestId("playbook-capabilities")).toHaveValue("python");
    await expect(page.getByTestId("playbook-runtime")).toHaveValue("local");
    await page.getByTestId("playbook-title").fill("Triage checklist v2");
    await page.getByTestId("playbook-save").click();
    await expect(page.getByTestId("playbooks-notice")).toHaveText("Saved as draft; approve again to apply.");
    await expect.poll(() => api.requests.filter(request => request.method === "PATCH").length).toBe(1);
    const patch = api.requests.find(request => request.method === "PATCH");
    expect(patch?.path).toBe("playbooks/pb_1");
    expect(patch?.body).toEqual({
      expected_revision: 2, title: "Triage checklist v2",
      instructions: "Read the report.\nRecord findings.",
      acceptance_checks: ["Checklist recorded"], required_capabilities: ["python"],
      summary: "Sort incoming work.", suggested_runtime: "local",
    });
    await expect(row).toContainText("draft");
    await expect(row).toContainText("Triage checklist v2");
    await expect(row.getByTestId("playbook-approve")).toBeVisible();
    await expect(row.getByTestId("playbook-apply")).toHaveCount(0);

    await row.getByTestId("playbook-approve").click();
    await expect(page.getByTestId("playbooks-notice")).toHaveText("Playbook approved.");
    const approve = api.requests.find(request => request.path === "playbooks/pb_1:approve");
    expect(approve?.method).toBe("POST");
    expect(approve?.body).toEqual({expected_revision: 3});
    await expect(row).toContainText("approved");

    await row.getByTestId("playbook-archive").click();
    await expect(page.getByTestId("playbooks-notice")).toHaveText("Playbook archived.");
    const archive = api.requests.find(request => request.path === "playbooks/pb_1:archive");
    expect(archive?.method).toBe("POST");
    expect(archive?.body).toEqual({expected_revision: 4});
    await expect(row).toContainText("archived");
    await expect(row.getByTestId("playbook-edit")).toHaveCount(0);
    await expect(row.getByTestId("playbook-apply")).toHaveCount(0);
    await expect(row.getByTestId("playbook-approve")).toHaveCount(0);
    await expect(row.getByTestId("playbook-archive")).toHaveCount(0);

    await row.getByTestId("playbook-delete").click();
    const dialog = page.getByRole("dialog", {name: /Delete playbook "Triage checklist v2"/});
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", {name: "Cancel"}).click();
    await expect(dialog).toHaveCount(0);
    expect(api.requests.some(request => request.method === "DELETE")).toBe(false);
    await row.getByTestId("playbook-delete").click();
    await page.getByRole("dialog").getByRole("button", {name: "Delete playbook"}).click();
    await expect(page.getByTestId("playbooks-notice")).toHaveText("Playbook deleted.");
    const remove = api.requests.find(request => request.method === "DELETE");
    expect(remove?.path).toBe("playbooks/pb_1?expected_revision=5");
    expect((remove?.key ?? "").length).toBeGreaterThan(0);
    await expect(page.getByTestId("playbook-row")).toHaveCount(0);
    await expect(page.getByTestId("playbooks-empty")).toBeVisible();
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("playbook apply posts optional overrides, explains queued not dispatched and surfaces 409", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rulesEnabled: false,
      playbooks: [
        playbook({id: "pb_1", status: "approved", revision: 2}),
        playbook({id: "pb_2", title: "Second book", status: "approved", revision: 1}),
      ],
    }));
    await page.goto(HARNESS);
    await page.getByTestId("automation-tab-playbooks").click();
    const first = page.locator('[data-testid="playbook-row"][data-playbook="pb_1"]');
    await first.getByTestId("playbook-apply").click();
    await expect(page.getByTestId("playbook-apply-form")).toBeVisible();
    await page.getByTestId("playbook-apply-title").fill("Rework triage");
    await page.getByTestId("playbook-apply-agent").selectOption("agt_1");
    await page.getByTestId("playbook-apply-submit").click();
    await expect(page.getByTestId("playbook-apply-result"))
      .toContainText("Queued task created; nothing was dispatched.");
    await expect(page.getByTestId("playbook-apply-result")).toContainText("task_applied_1");
    await expect(page.getByTestId("playbook-apply-result")).toContainText("revision 1");
    const apply = api.requests.find(request => request.path === "playbooks/pb_1:apply");
    expect(apply?.method).toBe("POST");
    expect(apply?.body).toEqual({expected_revision: 2, title: "Rework triage", assigned_agent_id: "agt_1"});
    expect((apply?.key ?? "").length).toBeGreaterThan(0);
    await page.getByTestId("playbook-apply-cancel").click();
    await expect(page.getByTestId("playbook-apply-form")).toHaveCount(0);

    api.applyConflict = true;
    const second = page.locator('[data-testid="playbook-row"][data-playbook="pb_2"]');
    await second.getByTestId("playbook-apply").click();
    await page.getByTestId("playbook-apply-submit").click();
    await expect(page.getByTestId("playbook-apply-error"))
      .toContainText("playbook must be approved before applying");
    await expect(page.getByTestId("playbook-apply-result")).toHaveCount(0);
    const conflict = api.requests.filter(request => request.path === "playbooks/pb_2:apply");
    expect(conflict).toHaveLength(1);
    expect(conflict[0].body).toEqual({expected_revision: 1});
    expect(api.unexpected).toEqual([]);
    // The intentional 409 surfaces as an inline alert; the browser also logs the failed request.
    expect(errors.filter(message => !/Failed to load resource.*409/.test(message))).toEqual([]);
  });

  test("playbook suggest renders ranked titles and an honest empty state", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rulesEnabled: false,
      playbooks: [
        playbook({id: "pb_1", title: "Triage checklist", status: "approved"}),
        playbook({id: "pb_2", title: "Triage follow-up", status: "approved"}),
      ],
      suggestions: [
        playbook({id: "pb_1", title: "Triage checklist", status: "approved"}),
        playbook({id: "pb_2", title: "Triage follow-up", status: "approved"}),
      ],
    }));
    await page.goto(HARNESS);
    await page.getByTestId("automation-tab-playbooks").click();
    await page.getByTestId("playbook-suggest-q").fill("triage");
    await page.getByTestId("playbook-suggest").click();
    const rows = page.getByTestId("playbook-suggestion-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("#1");
    await expect(rows.nth(0)).toContainText("Triage checklist");
    await expect(rows.nth(1)).toContainText("#2");
    await expect(rows.nth(1)).toContainText("Triage follow-up");
    const suggestCall = api.requests.find(request => request.path.includes("playbooks:suggest"));
    expect(suggestCall?.path).toBe("projects/proj-1/playbooks:suggest?q=triage");

    await page.getByTestId("playbook-suggest-q").fill("zzz");
    await page.getByTestId("playbook-suggest").click();
    await expect(page.getByTestId("playbook-suggestion-row")).toHaveCount(0);
    await expect(page.getByTestId("playbook-suggestions-empty"))
      .toHaveText("No approved playbooks matched.");

    await page.getByTestId("playbook-suggest-q").fill("");
    await page.getByTestId("playbook-suggest").click();
    await expect(page.getByTestId("playbook-suggestions-empty"))
      .toHaveText("No approved playbooks matched.");
    expect(api.requests.filter(request => request.path.includes("playbooks:suggest"))).toHaveLength(2);
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("playbook apply disables repeat submission after success until an input changes", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rulesEnabled: false,
      playbooks: [playbook({id: "pb_1", status: "approved", revision: 2})],
    }));
    await page.goto(HARNESS);
    await page.getByTestId("automation-tab-playbooks").click();
    const row = page.locator('[data-testid="playbook-row"][data-playbook="pb_1"]');
    await row.getByTestId("playbook-apply").click();
    const submit = page.getByTestId("playbook-apply-submit");
    await submit.click();
    await expect(page.getByTestId("playbook-apply-result")).toContainText("task_applied_1");
    await expect(submit).toBeDisabled();
    // A programmatic click on the disabled control cannot queue a second task.
    await submit.evaluate((node: HTMLButtonElement) => node.click());
    await page.waitForTimeout(100);
    expect(api.requests.filter(request => request.path === "playbooks/pb_1:apply")).toHaveLength(1);

    await page.getByTestId("playbook-apply-title").fill("Second apply");
    await expect(submit).toBeEnabled();
    await expect(page.getByTestId("playbook-apply-result")).toHaveCount(0);
    await submit.click();
    await expect(page.getByTestId("playbook-apply-result")).toContainText("task_applied_1");
    const applies = api.requests.filter(request => request.path === "playbooks/pb_1:apply");
    expect(applies).toHaveLength(2);
    expect(applies[1].body).toEqual({expected_revision: 2, title: "Second apply"});
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("playbook detail renders the proposal source and malformed playbook payloads show an honest error", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rulesEnabled: false,
      playbooks: [playbook({id: "pb_prop", status: "approved",
        proposal: {task_id: "task_1", task_revision: 3, verification_id: "ver_1"}})],
    }));
    await page.goto(HARNESS);
    await page.getByTestId("automation-tab-playbooks").click();
    const row = page.locator('[data-testid="playbook-row"][data-playbook="pb_prop"]');
    await row.getByTestId("playbook-view").click();
    const proposal = page.getByTestId("playbook-detail-proposal");
    await expect(proposal).toContainText("Proposed from task task_1 (revision 3)");
    await expect(proposal).toContainText("verification ver_1");
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);

    const badErrors = track(page);
    const bad = await stub(page, baseState({rulesEnabled: false, playbooksMalformed: true}));
    await page.goto(HARNESS);
    await page.getByTestId("automation-tab-playbooks").click();
    await expect(page.getByTestId("playbooks-error"))
      .toContainText("The playbooks response was not understood.");
    await expect(page.getByTestId("playbook-row")).toHaveCount(0);
    expect(bad.unexpected).toEqual([]);
    expect(badErrors).toEqual([]);
  });

  test("malformed reflection payloads show an honest error", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rulesEnabled: false,
      reflections: {enabled: true, malformed: true, records: [], tick: null},
    }));
    await page.goto(HARNESS);
    await page.getByTestId("automation-tab-reflection").click();
    await expect(page.getByTestId("reflection-error"))
      .toContainText("The reflection response was not understood.");
    await expect(page.getByTestId("reflection-row")).toHaveCount(0);
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("reflection human role sees no tick control and an admin-required note while records stay visible", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rulesEnabled: false,
      reflections: {enabled: true, playbookProposals: true,
        records: [reflectionRecord()], tick: null},
    }));
    await page.goto(HARNESS);
    await page.getByTestId("automation-tab-reflection").click();
    await expect(page.getByTestId("reflection-panel")).toBeVisible();
    await expect(page.getByTestId("reflection-tick")).toHaveCount(0);
    await expect(page.getByTestId("reflection-admin-required")).toContainText(
      "Running a reflection tick requires an admin operator.");
    await expect(page.getByTestId("reflection-row")).toHaveCount(1);
    await expect(page.getByTestId("reflection-row").first()).toContainText("mem_1");
    expect(api.requests.some(request => request.method === "POST")).toBe(false);

    await page.getByTestId("harness-admin-role").click();
    await expect(page.getByTestId("reflection-tick")).toBeVisible();
    await expect(page.getByTestId("reflection-admin-required")).toHaveCount(0);
    await expect(page.getByTestId("reflection-row")).toHaveCount(1);
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("reflection clears a stale success notice when a later tick fails", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rulesEnabled: false,
      reflections: {enabled: true, playbookProposals: true,
        records: [reflectionRecord()], tick: REFLECTION_TICK},
    }));
    await page.goto(HARNESS);
    await page.getByTestId("harness-admin-role").click();
    await page.getByTestId("automation-tab-reflection").click();
    await page.getByTestId("reflection-tick").click();
    await expect(page.getByTestId("reflection-notice"))
      .toHaveText("Reflection tick finished: 2 created, 2 skipped.");
    await expect(page.getByTestId("reflection-created")).toHaveCount(2);

    api.reflections.tickFailure = {status: 409, code: "reflection_disabled",
      message: "reflection is disabled"};
    await page.getByTestId("reflection-tick").click();
    await expect(page.getByTestId("reflection-tick-error")).toContainText("reflection is disabled");
    await expect(page.getByTestId("reflection-notice")).toHaveCount(0);
    await expect(page.getByTestId("reflection-created")).toHaveCount(0);

    api.reflections.tickFailure = null;
    api.reflections.tick = null;
    await page.getByTestId("reflection-tick").click();
    await expect(page.getByTestId("reflection-tick-error"))
      .toContainText("The reflection tick response was not understood.");
    await expect(page.getByTestId("reflection-notice")).toHaveCount(0);
    expect(api.unexpected).toEqual([]);
    expect(errors.filter(message => !/status of 409/i.test(message))).toEqual([]);
  });

  test("reflection disabled shows an honest notice and hides tick", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rulesEnabled: false,
      reflections: {enabled: false, records: [], tick: null},
    }));
    await page.goto(HARNESS);
    await page.getByTestId("automation-tab-reflection").click();
    await expect(page.getByTestId("reflection-panel")).toBeVisible();
    await expect(page.getByTestId("reflection-disabled"))
      .toContainText("Reflection is disabled. Enable the reflection policy with an admin operator.");
    await expect(page.getByTestId("reflection-tick")).toHaveCount(0);
    await expect(page.getByTestId("reflection-row")).toHaveCount(0);
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("reflection shows the proposal wiring note, proposed memory rows and tick results", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rulesEnabled: false,
      reflections: {
        enabled: true, playbookProposals: false, tick: REFLECTION_TICK,
        records: [
          reflectionRecord(),
          reflectionRecord({id: "rec_2", verification_id: "ver_2", task_id: "task_2",
            producer_agent_id: "agt_2", decision: "needs_corrections", memory_id: "mem_2",
            playbook_id: null}),
        ],
      },
    }));
    await page.goto(HARNESS);
    await page.getByTestId("harness-admin-role").click();
    await page.getByTestId("automation-tab-reflection").click();
    await expect(page.getByTestId("reflection-no-playbooks")).toContainText(
      "Playbook proposals are unavailable: the playbooks capability is not installed, its policy is disabled, or the reflection policy disables playbook proposals. Verified outcomes still create proposed memories.");
    await expect(page.getByTestId("reflection-note"))
      .toContainText("Memories are proposed for human review; nothing is verified automatically.");
    const rows = page.getByTestId("reflection-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("Proposed memory");
    await expect(rows.nth(0)).toContainText("mem_1");
    await expect(rows.nth(0)).toContainText("pb_prop_1");
    await expect(rows.nth(0)).toContainText("Ada");
    await expect(rows.nth(0)).toContainText("verified");
    await expect(rows.nth(0)).not.toContainText("Verified memory");
    await expect(rows.nth(1)).toContainText("Proposed memory");
    await expect(rows.nth(1)).toContainText("mem_2");
    await expect(rows.nth(1)).toContainText("Bram");
    await expect(rows.nth(1)).toContainText("needs_corrections");

    await page.getByTestId("reflection-tick").click();
    await expect(page.getByTestId("reflection-notice"))
      .toHaveText("Reflection tick finished: 2 created, 2 skipped.");
    const tick = api.requests.find(request => request.method === "POST");
    expect(tick?.path).toBe("projects/proj-1/reflections:tick");
    expect(tick?.body).toEqual({limit: 8});
    expect((tick?.key ?? "").length).toBeGreaterThan(0);
    const created = page.getByTestId("reflection-created");
    await expect(created).toHaveCount(2);
    await expect(created.nth(0)).toContainText("ver_1");
    await expect(created.nth(0)).toContainText("mem_new_1");
    await expect(created.nth(0)).toContainText("pb_new_1");
    await expect(created.nth(1)).toContainText("mem_new_2");
    await expect(created.nth(1)).toContainText("Proposed playbook -");
    const skipped = page.getByTestId("reflection-skipped");
    await expect(skipped).toHaveCount(2);
    await expect(skipped.nth(0)).toContainText("ver_3");
    await expect(skipped.nth(0)).toContainText("no_producer");
    await expect(skipped.nth(1)).toContainText("-");
    await expect(skipped.nth(1)).toContainText("malformed_verification");
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("reflection hides the proposal wiring note when playbook proposals are wired", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rulesEnabled: false,
      reflections: {enabled: true, playbookProposals: true, records: [], tick: null},
    }));
    await page.goto(HARNESS);
    await page.getByTestId("automation-tab-reflection").click();
    await expect(page.getByTestId("reflection-no-playbooks")).toHaveCount(0);
    await expect(page.getByTestId("reflection-empty")).toBeVisible();
    await expect(page.getByTestId("reflection-note"))
      .toContainText("Memories are proposed for human review; nothing is verified automatically.");
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("keyboard tabs switch four panes and both widths stay overflow free without console errors", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rules: [rule()],
      supervisor: {...SUPERVISOR_OFF, enabled: true, last_report: SUPERVISOR_REPORT},
      playbooks: [
        playbook({id: "pb_1", status: "approved", revision: 2}),
        playbook({id: "pb_2", title: "Draft book", status: "draft"}),
      ],
      reflections: {
        enabled: true, playbookProposals: false, tick: REFLECTION_TICK,
        records: [reflectionRecord()],
      },
    }));
    await page.goto(HARNESS);
    await page.getByTestId("harness-admin-role").click();
    const rulesTab = page.getByTestId("automation-tab-rules");
    const supervisorTab = page.getByTestId("automation-tab-supervisor");
    const playbooksTab = page.getByTestId("automation-tab-playbooks");
    const reflectionTab = page.getByTestId("automation-tab-reflection");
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
    await expect(page.getByTestId("automation-pane-supervisor")).toBeVisible();
    await expect(page.getByTestId("automation-pane-rules")).toBeHidden();
    await page.keyboard.press("ArrowRight");
    await expect(playbooksTab).toHaveAttribute("aria-selected", "true");
    await expect(playbooksTab).toBeFocused();
    await expect(page.getByTestId("automation-pane-playbooks")).toBeVisible();
    await expect(page.getByTestId("playbook-row")).toHaveCount(2);
    await page.keyboard.press("End");
    await expect(reflectionTab).toHaveAttribute("aria-selected", "true");
    await expect(reflectionTab).toBeFocused();
    await expect(page.getByTestId("automation-pane-reflection")).toBeVisible();
    await expect(page.getByTestId("reflection-row")).toHaveCount(1);
    await page.keyboard.press("Home");
    await expect(rulesTab).toHaveAttribute("aria-selected", "true");
    await expect(rulesTab).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(reflectionTab).toHaveAttribute("aria-selected", "true");
    await expect(reflectionTab).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(rulesTab).toHaveAttribute("aria-selected", "true");
    await expect(rulesTab).toBeFocused();
    await expect(page.getByTestId("automation-pane-rules")).toBeVisible();

    await reflectionTab.click();
    await page.getByTestId("reflection-tick").click();
    await expect(page.getByTestId("reflection-created")).toHaveCount(2);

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
      await page.getByTestId("automation-tab-playbooks").click();
      await expect(page.getByTestId("playbook-row")).toHaveCount(2);
      if (await page.getByTestId("playbook-form").count() === 0) await page.getByTestId("playbook-create").click();
      await expect(page.getByTestId("playbook-form")).toBeVisible();
      if (await page.getByTestId("playbook-detail").count() === 0) {
        await page.locator('[data-testid="playbook-row"][data-playbook="pb_1"]').getByTestId("playbook-view").click();
      }
      await expect(page.getByTestId("playbook-detail")).toBeVisible();
      expect(await overflow(page), `playbooks tab overflow at ${width}px`).toBeLessThanOrEqual(0);
      await page.getByTestId("automation-tab-reflection").click();
      await expect(page.getByTestId("reflection-row")).toHaveCount(1);
      await expect(page.getByTestId("reflection-created")).toHaveCount(2);
      expect(await overflow(page), `reflection tab overflow at ${width}px`).toBeLessThanOrEqual(0);
    }
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });
});
