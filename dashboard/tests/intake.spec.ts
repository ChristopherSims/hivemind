import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  asIntakeDraft, buildIntakeCreateBody, validateIntakeFields, INTAKE_STALE_SOURCE_MESSAGE,
  type IntakeCreateFields, type IntakeSource,
} from "../src/intake-model";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5237;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/intake.html`;
let harness: ChildProcess | null = null;

const SOURCE: IntakeSource = {kind: "board_post", id: "post_1", revision: 3};

const DRAFT_RESPONSE = {
  source: {kind: "board_post", id: "post_1", revision: 3},
  draft: {
    title: "Fix the onboarding bug", description: "Steps to reproduce\nMore detail",
    suggested_priority: "high", required_capabilities: ["frontend", "qa"],
    note: "Draft only. No task was created.",
  },
};

function fields(over: Partial<IntakeCreateFields> = {}): IntakeCreateFields {
  return {
    title: "Ship the intake form", description: "Details from the post",
    priority: "high", requiredCapabilities: "frontend, qa, ", assignedAgentId: "",
    ...over,
  };
}

test.describe("intake model", () => {
  test("asIntakeDraft parses the server draft shape and normalizes optional fields", () => {
    const raw = {
      source: {kind: "board_post", id: "post_1", revision: 3},
      draft: {
        title: "Fix onboarding", description: "Steps to reproduce",
        suggested_priority: "high", required_capabilities: ["frontend", 7, "qa"],
        note: "Draft only. No task was created.",
      },
    };
    expect(asIntakeDraft(raw)).toEqual({
      source: {kind: "board_post", id: "post_1", revision: 3},
      draft: {
        title: "Fix onboarding", description: "Steps to reproduce",
        suggested_priority: "high", required_capabilities: ["frontend", "qa"],
        note: "Draft only. No task was created.",
      },
    });
    const fallback = asIntakeDraft({
      source: {kind: "standup_update", id: "upd_1", revision: 2},
      draft: {title: "T", description: "D", suggested_priority: "extreme", required_capabilities: "nope"},
    });
    expect(fallback).toEqual({
      source: {kind: "standup_update", id: "upd_1", revision: 2},
      draft: {
        title: "T", description: "D", suggested_priority: "medium", required_capabilities: [],
        note: "Draft only. No task was created.",
      },
    });
  });

  test("asIntakeDraft rejects malformed payloads", () => {
    const base = {
      source: {kind: "board_post", id: "post_1", revision: 3},
      draft: {title: "T", description: "D", suggested_priority: "low", required_capabilities: [], note: "n"},
    };
    expect(asIntakeDraft(null)).toBeNull();
    expect(asIntakeDraft(undefined)).toBeNull();
    expect(asIntakeDraft([])).toBeNull();
    expect(asIntakeDraft("nope")).toBeNull();
    expect(asIntakeDraft({...base, source: undefined})).toBeNull();
    expect(asIntakeDraft({...base, source: {...base.source, kind: "message"}})).toBeNull();
    expect(asIntakeDraft({...base, source: {...base.source, id: 9}})).toBeNull();
    expect(asIntakeDraft({...base, source: {...base.source, revision: "3"}})).toBeNull();
    expect(asIntakeDraft({...base, draft: undefined})).toBeNull();
    expect(asIntakeDraft({...base, draft: {...base.draft, title: 5}})).toBeNull();
    expect(asIntakeDraft({...base, draft: {...base.draft, description: null}})).toBeNull();
  });

  test("validateIntakeFields mirrors server title and description bounds", () => {
    expect(validateIntakeFields(fields())).toBe("");
    expect(validateIntakeFields(fields({title: "   "}))).toBe("Title is required.");
    expect(validateIntakeFields(fields({title: "a".repeat(512)}))).toBe("");
    expect(validateIntakeFields(fields({title: "a".repeat(513)}))).toBe("Title is limited to 512 characters.");
    expect(validateIntakeFields(fields({description: "d".repeat(65536)}))).toBe("");
    expect(validateIntakeFields(fields({description: "d".repeat(65537)}))).toBe("Description is too long.");
  });

  test("buildIntakeCreateBody builds the exact create-task payload", () => {
    const body = buildIntakeCreateBody(SOURCE, fields({title: "  Ship it  "}));
    expect(body).toEqual({
      source: {kind: "board_post", id: "post_1", revision: 3},
      expected_source_revision: 3,
      title: "Ship it",
      description: "Details from the post",
      priority: "high",
      scope_ids: [],
      required_capabilities: ["frontend", "qa"],
    });
    expect(Object.keys(body).sort()).toEqual([
      "description", "expected_source_revision", "priority", "required_capabilities",
      "scope_ids", "source", "title",
    ]);
    const assigned = buildIntakeCreateBody(
      {kind: "taskboard_task", id: "tb_1", revision: 7},
      fields({assignedAgentId: "agent-2", requiredCapabilities: ""}),
    );
    expect(assigned).toEqual({
      source: {kind: "taskboard_task", id: "tb_1", revision: 7},
      expected_source_revision: 7,
      title: "Ship the intake form",
      description: "Details from the post",
      priority: "high",
      scope_ids: [],
      required_capabilities: [],
      assigned_agent_id: "agent-2",
    });
    expect(SOURCE).toEqual({kind: "board_post", id: "post_1", revision: 3});
  });
});

type RequestRecord = {method: string; path: string; body: unknown};
type Failure = {status: number; code: string; message: string};
type StubOptions = {
  draft?: unknown;
  draftFailure?: Failure | null;
  create?: unknown;
  createFailure?: Failure | null;
  draftGate?: Promise<void>;
};
type Stubbed = {requests: RequestRecord[]; unexpected: RequestRecord[]};

async function stub(page: Page, options: StubOptions = {}): Promise<Stubbed> {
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
      if (options.draftGate) await options.draftGate;
      if (options.draftFailure) {
        return fail(route, options.draftFailure.status, options.draftFailure.code,
          options.draftFailure.message);
      }
      return ok(route, options.draft ?? DRAFT_RESPONSE);
    }
    if (request.method() === "POST" && /^projects\/[^/]+\/intake:create-task$/.test(path)) {
      if (options.createFailure) {
        return fail(route, options.createFailure.status, options.createFailure.code,
          options.createFailure.message);
      }
      return ok(route, options.create ?? {id: "task_new_1"});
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

async function fail(route: Route, status: number, code: string, message: string) {
  await route.fulfill({
    status, contentType: "application/json",
    body: JSON.stringify({error: {code, message, retryable: false}}),
  });
}

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(String(error)));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  return errors;
}

test.describe("intake drawer (isolated harness)", () => {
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

  test("POSTs the exact draft request and prefills the editable form", async ({page}) => {
    const api = await stub(page);
    await page.goto(HARNESS);
    await expect(page.getByTestId("intake-title")).toHaveValue("Fix the onboarding bug");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    const labelledBy = await dialog.getAttribute("aria-labelledby");
    expect(labelledBy).toBeTruthy();
    await expect(page.locator(`[id="${labelledBy}"]`)).toHaveText("Draft a task from this source");
    await expect(page.getByTestId("intake-source")).toContainText("board_post");
    await expect(page.getByTestId("intake-source")).toContainText("post_1");
    await expect(page.getByTestId("intake-source")).toContainText("revision 3");
    await expect(page.getByTestId("intake-description")).toHaveValue("Steps to reproduce\nMore detail");
    await expect(page.getByTestId("intake-priority")).toHaveValue("high");
    await expect(page.getByTestId("intake-capabilities")).toHaveValue("frontend, qa");
    await expect(page.getByTestId("intake-assignee")).toHaveValue("");
    await expect(page.getByTestId("intake-note")).toHaveText("Draft only. No task was created.");
    await expect(page.getByTestId("intake-title")).toBeFocused();
    expect(api.requests).toEqual([
      {method: "POST", path: "projects/proj-1/intake:draft",
        body: {source: {kind: "board_post", id: "post_1", revision: 3}}},
    ]);
    expect(api.unexpected).toEqual([]);
  });

  test("shows the loading line while the draft request is pending", async ({page}) => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const api = await stub(page, {draftGate: gate});
    await page.goto(HARNESS);
    await expect(page.getByTestId("intake-loading")).toHaveText("Drafting task from board_post...");
    await expect(page.getByTestId("intake-title")).toHaveCount(0);
    release();
    await expect(page.getByTestId("intake-title")).toHaveValue("Fix the onboarding bug");
    await expect(page.getByTestId("intake-loading")).toHaveCount(0);
    expect(api.requests).toHaveLength(1);
    expect(api.unexpected).toEqual([]);
  });

  test("fields remain editable after prefill", async ({page}) => {
    const api = await stub(page);
    await page.goto(HARNESS);
    await page.getByTestId("intake-title").fill("Edited title");
    await page.getByTestId("intake-description").fill("Edited description");
    await page.getByTestId("intake-priority").selectOption("urgent");
    await page.getByTestId("intake-capabilities").fill("docs, review");
    await page.getByTestId("intake-assignee").selectOption("agent-2");
    await expect(page.getByTestId("intake-title")).toHaveValue("Edited title");
    await expect(page.getByTestId("intake-description")).toHaveValue("Edited description");
    await expect(page.getByTestId("intake-priority")).toHaveValue("urgent");
    await expect(page.getByTestId("intake-capabilities")).toHaveValue("docs, review");
    await expect(page.getByTestId("intake-assignee")).toHaveValue("agent-2");
    expect(api.requests).toHaveLength(1);
    expect(api.unexpected).toEqual([]);
  });

  test("submits the exact create-task body with optional assignee and reports success", async ({page}) => {
    const api = await stub(page);
    await page.goto(HARNESS);
    await expect(page.getByTestId("intake-title")).toHaveValue("Fix the onboarding bug");
    await page.getByTestId("intake-title").fill("  Ship the intake form  ");
    await page.getByTestId("intake-description").fill("Updated details");
    await page.getByTestId("intake-priority").selectOption("urgent");
    await page.getByTestId("intake-capabilities").fill("frontend, qa, , docs");
    await page.getByTestId("intake-assignee").selectOption("agent-2");
    await page.getByTestId("intake-submit").click();
    await expect(page.getByTestId("intake-created")).toContainText("task_new_1");
    await expect(page.getByTestId("intake-created")).toContainText("Task queued; nothing was dispatched.");
    await expect(page.getByTestId("harness-created")).toHaveText("task_new_1");
    await expect(page.getByTestId("harness-created-calls")).toHaveText("1");
    expect(api.requests).toEqual([
      {method: "POST", path: "projects/proj-1/intake:draft",
        body: {source: {kind: "board_post", id: "post_1", revision: 3}}},
      {method: "POST", path: "projects/proj-1/intake:create-task", body: {
        source: {kind: "board_post", id: "post_1", revision: 3},
        expected_source_revision: 3,
        title: "Ship the intake form",
        description: "Updated details",
        priority: "urgent",
        scope_ids: [],
        required_capabilities: ["frontend", "qa", "docs"],
        assigned_agent_id: "agent-2",
      }},
    ]);
    expect(api.unexpected).toEqual([]);
  });

  test("omits assigned_agent_id when no assignee is chosen", async ({page}) => {
    const api = await stub(page);
    await page.goto(HARNESS);
    await expect(page.getByTestId("intake-title")).toHaveValue("Fix the onboarding bug");
    await page.getByTestId("intake-submit").click();
    await expect(page.getByTestId("intake-created")).toContainText("task_new_1");
    expect(api.requests).toHaveLength(2);
    const create = api.requests[1];
    expect(create.path).toBe("projects/proj-1/intake:create-task");
    expect(create.body).toEqual({
      source: {kind: "board_post", id: "post_1", revision: 3},
      expected_source_revision: 3,
      title: "Fix the onboarding bug",
      description: "Steps to reproduce\nMore detail",
      priority: "high",
      scope_ids: [],
      required_capabilities: ["frontend", "qa"],
    });
    expect(Object.keys(create.body as Record<string, unknown>)).not.toContain("assigned_agent_id");
    expect(api.unexpected).toEqual([]);
  });

  test("shows the exact stale_source message on create-task 409", async ({page}) => {
    const api = await stub(page, {
      createFailure: {status: 409, code: "stale_source", message: "source changed"},
    });
    await page.goto(HARNESS);
    await expect(page.getByTestId("intake-title")).toHaveValue("Fix the onboarding bug");
    await page.getByTestId("intake-submit").click();
    await expect(page.getByTestId("intake-error")).toHaveText(
      "The source changed. Close this drawer, refresh the source, then reopen triage.");
    await expect(page.getByTestId("intake-error")).toHaveText(INTAKE_STALE_SOURCE_MESSAGE);
    await expect(page.getByTestId("intake-created")).toHaveCount(0);
    await expect(page.getByTestId("harness-created-calls")).toHaveText("0");
    expect(api.requests).toHaveLength(2);
    expect(api.unexpected).toEqual([]);
  });

  test("shows the exact stale_source message on draft 409 and server errors otherwise", async ({page}) => {
    const stale = await stub(page, {
      draftFailure: {status: 409, code: "stale_source", message: "source changed"},
    });
    await page.goto(HARNESS);
    await expect(page.getByTestId("intake-error")).toHaveText(INTAKE_STALE_SOURCE_MESSAGE);
    await expect(page.getByTestId("intake-title")).toHaveCount(0);
    expect(stale.requests).toHaveLength(1);
    expect(stale.unexpected).toEqual([]);

    await page.unroute("**/v1/**");
    const disabled = await stub(page, {
      draftFailure: {status: 409, code: "intake_disabled", message: "Intake triage is disabled."},
    });
    await page.goto(HARNESS);
    await expect(page.getByTestId("intake-error")).toHaveText("Intake triage is disabled.");
    expect(disabled.requests).toHaveLength(1);
    expect(disabled.unexpected).toEqual([]);
  });

  test("shows a 422 server error inline and keeps the form", async ({page}) => {
    const api = await stub(page, {
      createFailure: {status: 422, code: "agent_unavailable", message: "The assigned agent is unavailable."},
    });
    await page.goto(HARNESS);
    await page.getByTestId("intake-title").fill("Valid title");
    await page.getByTestId("intake-assignee").selectOption("agent-1");
    await page.getByTestId("intake-submit").click();
    await expect(page.getByTestId("intake-error")).toHaveText("The assigned agent is unavailable.");
    await expect(page.getByTestId("intake-error")).toHaveAttribute("role", "alert");
    await expect(page.getByTestId("intake-title")).toHaveValue("Valid title");
    await expect(page.getByTestId("intake-created")).toHaveCount(0);
    await expect(page.getByTestId("harness-created-calls")).toHaveText("0");
    expect(api.requests).toHaveLength(2);
    expect(api.unexpected).toEqual([]);
  });

  test("blocks client-side validation errors without a create request", async ({page}) => {
    const api = await stub(page);
    await page.goto(HARNESS);
    await page.getByTestId("intake-title").fill("   ");
    await page.getByTestId("intake-submit").click();
    await expect(page.getByTestId("intake-error")).toHaveText("Title is required.");
    await expect(page.getByTestId("intake-title")).toBeFocused();
    expect(api.requests).toHaveLength(1);
    expect(api.unexpected).toEqual([]);
  });

  for (const role of ["agent", "observer"]) {
    test(`renders nothing for the ${role} role`, async ({page}) => {
      const api = await stub(page);
      const errors = trackErrors(page);
      await page.goto(`${HARNESS}?role=${role}`);
      await expect(page.getByTestId("intake-drawer")).toHaveCount(0);
      await expect(page.getByTestId("harness-open")).toBeVisible();
      await page.waitForTimeout(100);
      expect(api.requests).toEqual([]);
      expect(api.unexpected).toEqual([]);
      expect(errors).toEqual([]);
    });
  }

  test("Escape closes the drawer and restores focus to the opener", async ({page}) => {
    const api = await stub(page);
    await page.goto(`${HARNESS}?open=0`);
    const opener = page.getByTestId("harness-open");
    await expect(page.getByTestId("intake-drawer")).toHaveCount(0);
    await opener.click();
    await expect(page.getByTestId("intake-title")).toBeVisible();
    await expect(page.getByTestId("intake-title")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("intake-drawer")).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect(api.requests).toHaveLength(1);
    expect(api.unexpected).toEqual([]);
  });

  test("cancel, header close and overlay click close the drawer", async ({page}) => {
    const api = await stub(page);
    await page.goto(`${HARNESS}?open=0`);
    const opener = page.getByTestId("harness-open");
    await opener.click();
    await expect(page.getByTestId("intake-title")).toBeVisible();
    await page.getByTestId("intake-cancel").click();
    await expect(page.getByTestId("intake-drawer")).toHaveCount(0);
    await expect(opener).toBeFocused();
    await opener.click();
    await expect(page.getByTestId("intake-title")).toBeVisible();
    await page.getByRole("button", {name: "Close intake triage"}).click();
    await expect(page.getByTestId("intake-drawer")).toHaveCount(0);
    await opener.click();
    await expect(page.getByTestId("intake-title")).toBeVisible();
    await page.locator(".intake-overlay").click({position: {x: 4, y: 4}});
    await expect(page.getByTestId("intake-drawer")).toHaveCount(0);
    expect(api.requests.every(request => request.path === "projects/proj-1/intake:draft")).toBe(true);
    expect(api.requests).toHaveLength(3);
    expect(api.unexpected).toEqual([]);
  });

  test("390x844 has no horizontal overflow and no console errors", async ({page}) => {
    await page.setViewportSize({width: 390, height: 844});
    const errors = trackErrors(page);
    const api = await stub(page);
    await page.goto(HARNESS);
    await expect(page.getByTestId("intake-title")).toBeVisible();
    const metrics = await page.evaluate(() => {
      const dialog = document.querySelector<HTMLElement>(".intake-dialog");
      const body = document.querySelector<HTMLElement>(".intake-body");
      return {
        documentOverflow: document.documentElement.scrollWidth - innerWidth,
        bodyOverflow: document.body.scrollWidth - innerWidth,
        dialogWidth: dialog?.getBoundingClientRect().width ?? 0,
        dialogScroll: dialog ? dialog.scrollWidth - dialog.clientWidth : 0,
        bodyScroll: body ? body.scrollWidth - body.clientWidth : 0,
      };
    });
    expect(metrics.documentOverflow).toBeLessThanOrEqual(0);
    expect(metrics.bodyOverflow).toBeLessThanOrEqual(0);
    expect(metrics.dialogWidth).toBeLessThanOrEqual(390);
    expect(metrics.dialogScroll).toBeLessThanOrEqual(0);
    expect(metrics.bodyScroll).toBeLessThanOrEqual(0);
    await page.getByTestId("intake-cancel").click();
    await expect(page.getByTestId("intake-drawer")).toHaveCount(0);
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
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
  throw new Error("intake harness did not start");
}
