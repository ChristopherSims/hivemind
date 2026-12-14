import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  DESCRIPTION_MAX, TITLE_MAX, classifyCreateFailure, failureCopy, goalPayload,
  nextSubmission, retryable, submissionSignature, taskPayload, validateGoalInput,
  validateTaskInput,
} from "../src/quick-create";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5219;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/quick-create.html`;
let harness: ChildProcess | null = null;

// ---- pure contracts ---------------------------------------------------------

test.describe("quick create contracts", () => {
  test("a retry of the same intent replays the original key", () => {
    const payload = taskPayload("proj-1", "Ship it");
    let minted = 0;
    const mint = () => `key-${++minted}`;
    const first = nextSubmission(null, payload, mint);
    expect(first.key).toBe("key-1");
    // Identical payload -> same key, so the canonical receipt deduplicates it.
    expect(nextSubmission(first, {...payload}, mint).key).toBe("key-1");
    // An edited form is a new intent and must not reuse the old key.
    expect(nextSubmission(first, taskPayload("proj-1", "Ship it twice"), mint).key).toBe("key-2");
    expect(minted).toBe(2);
  });

  test("payload signatures ignore key order but not values", () => {
    expect(submissionSignature({a: 1, b: 2})).toBe(submissionSignature({b: 2, a: 1}));
    expect(submissionSignature({a: 1})).not.toBe(submissionSignature({a: 2}));
  });

  test("payloads carry only accepted fields and trim", () => {
    expect(taskPayload("proj-1", "  Task  ")).toEqual({project_id: "proj-1", title: "Task"});
    expect(taskPayload("proj-1", "Task", "  ")).not.toHaveProperty("description");
    expect(goalPayload("proj-1", "Goal", "Ship", "")).toEqual(
      {project_id: "proj-1", title: "Goal", statement: "Ship"});
    expect(goalPayload("proj-1", "Goal", "Ship", " why ")).toHaveProperty("description", "why");
  });

  test("local validation refuses blanks and oversize fields before any request", () => {
    expect(validateTaskInput("   ", "")).toBe("A title is required.");
    expect(validateTaskInput("ok", "x".repeat(DESCRIPTION_MAX + 1))).toContain("at most");
    expect(validateGoalInput("ok", "  ", "")).toBe("A goal statement is required.");
    expect(validateTaskInput("x".repeat(TITLE_MAX + 1), "")).toContain("at most");
    expect(validateTaskInput("ok", "fine")).toBeNull();
    expect(validateGoalInput("ok", "ship it", "")).toBeNull();
  });

  test("definitive refusals and ambiguous outcomes stay distinct", () => {
    const apiRefused = Object.assign(new Error("422: A title is required."), {status: 422, code: "validation_error"});
    expect(classifyCreateFailure(apiRefused)).toMatchObject({kind: "refused", status: 422});
    const ambiguous = classifyCreateFailure(new TypeError("Failed to fetch"));
    expect(ambiguous.kind).toBe("ambiguous");
    expect(retryable(ambiguous)).toBe(true);
    expect(retryable(classifyCreateFailure(apiRefused))).toBe(false);
    const server = Object.assign(new Error("503: nope"), {status: 503});
    expect(classifyCreateFailure(server).kind).toBe("ambiguous");
  });

  test("refusal copy names the server's own reason and never invents one", () => {
    expect(failureCopy({kind: "refused", status: 403, code: "forbidden", message: "forbidden"}))
      .toBe("You are not allowed to create this in the project.");
    expect(failureCopy({kind: "refused", status: 401, code: undefined, message: "gone"}))
      .toContain("Your session ended");
    expect(failureCopy({kind: "refused", status: 422, code: undefined, message: "A title is required."}))
      .toBe("A title is required.");
    expect(failureCopy({kind: "ambiguous", message: "boom"})).toBe("boom");
  });
});

// ---- isolated harness -------------------------------------------------------

test.describe("quick create (isolated harness)", () => {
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

  test("a created task posts once and reports the canonical id", async ({page}) => {
    const calls = await stubCreate(page, () => ({status: 200, body: {id: "task-9", project_id: "proj-1"}}));
    await page.goto(HARNESS);
    await page.getByTestId("qc-open-task").click();
    await page.getByLabel("Title").fill("Rebuild the index");
    await page.getByLabel(/Description/).fill("Only the changed rows");
    await page.getByRole("button", {name: "Create task"}).click();
    await expect(page.getByTestId("harness-created-task")).toHaveText("task-9");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/v1/tasks");
    expect(calls[0].body).toEqual({project_id: "proj-1", title: "Rebuild the index",
      description: "Only the changed rows"});
    expect(calls[0].key).toBeTruthy();
    // The form closes on success rather than leaving a stale draft on screen.
    await expect(page.getByTestId("qc-task-form")).toHaveCount(0);
  });

  test("an ambiguous failure keeps the frozen key so a retry cannot duplicate", async ({page}) => {
    let attempt = 0;
    const calls = await stubCreate(page, () => (++attempt === 1
      ? {status: 503, message: "upstream unavailable"}
      : {status: 200, body: {id: "task-10"}}));
    await page.goto(HARNESS);
    await page.getByTestId("qc-open-task").click();
    await page.getByLabel("Title").fill("Long job");
    await page.getByRole("button", {name: "Create task"}).click();
    const error = page.getByTestId("qc-error");
    await expect(error).toHaveAttribute("data-kind", "ambiguous");
    await expect(error).toContainText("Retrying is safe");
    // The same form is still open and re-submittable.
    await page.getByRole("button", {name: "Create task"}).click();
    await expect(page.getByTestId("harness-created-task")).toHaveText("task-10");
    expect(calls).toHaveLength(2);
    expect(calls[1].key).toBe(calls[0].key);
  });

  test("a definitive refusal releases the key and surfaces the server's reason", async ({page}) => {
    let attempt = 0;
    const calls = await stubCreate(page, () => (++attempt === 1
      ? {status: 422, code: "validation_error", message: "A title is required."}
      : {status: 200, body: {id: "task-11"}}));
    await page.goto(HARNESS);
    await page.getByTestId("qc-open-task").click();
    await page.getByLabel("Title").fill("First try");
    await page.getByRole("button", {name: "Create task"}).click();
    const error = page.getByTestId("qc-error");
    await expect(error).toHaveAttribute("data-kind", "refused");
    await expect(error).toContainText("A title is required.");
    await expect(page.getByTestId("harness-error")).toContainText("A title is required.");
    // A corrected form is a new intent: the next submit carries a new key.
    await page.getByLabel("Title").fill("Second try");
    await page.getByRole("button", {name: "Create task"}).click();
    await expect(page.getByTestId("harness-created-task")).toHaveText("task-11");
    expect(calls).toHaveLength(2);
    expect(calls[1].key).not.toBe(calls[0].key);
  });

  test("a blank title is refused locally: no request is sent", async ({page}) => {
    const calls = await stubCreate(page, () => ({status: 200, body: {id: "task-12"}}));
    await page.goto(HARNESS);
    await page.getByTestId("qc-open-task").click();
    const submit = page.getByRole("button", {name: "Create task"});
    await expect(submit).toBeDisabled();
    await page.getByLabel("Title").fill("   ");
    await expect(submit).toBeDisabled();
    expect(calls).toHaveLength(0);
  });

  test("the goal form requires a statement and sends both fields", async ({page}) => {
    const calls = await stubCreate(page, () => ({status: 200, body: {id: "goal-3"}}));
    await page.goto(HARNESS);
    await page.getByTestId("qc-open-goal").click();
    const submit = page.getByRole("button", {name: "Create goal"});
    await page.getByLabel("Title").fill("Ship v1");
    await expect(submit).toBeDisabled();
    await page.getByLabel("Statement").fill("Ship the governed agent workspace to users.");
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(page.getByTestId("harness-created-goal")).toHaveText("goal-3");
    expect(calls[0].url).toContain("/v1/goals");
    expect(calls[0].body).toEqual({project_id: "proj-1", title: "Ship v1",
      statement: "Ship the governed agent workspace to users."});
  });
});

type StubResult = {status: number; body?: unknown; message?: string; code?: string};
type Call = {url: string; method: string; key: string; body: unknown};

async function stubCreate(page: Page, handler: (url: string) => StubResult) {
  const calls: Call[] = [];
  await page.route("**/v1/tasks", (route: Route) => void respond(route, calls, handler));
  await page.route("**/v1/goals", (route: Route) => void respond(route, calls, handler));
  return calls;
}

async function respond(route: Route, calls: Call[], handler: (url: string) => StubResult) {
  const request = route.request();
  const url = request.url();
  const raw = request.postData();
  calls.push({url, method: request.method(),
    key: request.headers()["idempotency-key"] ?? "", body: raw ? JSON.parse(raw) : null});
  const result = handler(url);
  await route.fulfill({
    status: result.status,
    contentType: "application/json",
    body: JSON.stringify(result.status >= 200 && result.status < 300
      ? {data: result.body}
      : {error: {message: result.message ?? "failed", code: result.code}}),
  });
}

async function waitForHarness() {
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      const response = await fetch(HARNESS);
      if (response.ok) return;
    } catch { /* not up yet */ }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`harness did not start on ${HARNESS_PORT}`);
}
