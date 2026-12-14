import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {budgetDimensions, burn, classifyBudgetFailure, firedThreshold, holdsNote,
  amount, percent, type BudgetStatus} from "../src/task-budget";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5215;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/task-budget.html`;
let harness: ChildProcess | null = null;

test.describe("budget burn-down contracts", () => {
  const status = (overrides: Partial<BudgetStatus> = {}): BudgetStatus => ({
    task_id: "task-1",
    budget: {
      task_id: "task-1", project_id: "proj-1", model_id: "kimi-k3", counter: "exact",
      token_budget: 1000, seconds_budget: 60, cost_budget: 0, enforce_cost: false,
      currency: "USD", output_reserve: 100, escalation_thresholds: [0.5, 0.8, 1.0],
    },
    spent_tokens: 250, spent_seconds: 15, spent_cost: {}, unknown_holds: 0,
    open_holds: 0, expired_holds: 0, escalations: [], vendor_overhead: "not_observable",
    ...overrides,
  });

  test("a zero cap is 'not governed', never 0% or 100%", () => {
    const unbounded = burn(500, 0);
    expect(unbounded.fraction).toBeNull();
    expect(percent(unbounded)).toBe("not governed");
    expect(unbounded.exhausted).toBe(false);
    // Cost is often deliberately uncapped; that must not read as exhausted.
    const cost = budgetDimensions(status()).find(item => item.id === "cost")!;
    expect(cost.burn.fraction).toBeNull();
  });

  test("unsettled reservations are a worst case overlay, not spend", () => {
    const b = burn(500, 1000, 300);
    expect(b.fraction).toBeCloseTo(0.5);
    expect(b.worstFraction).toBeCloseTo(0.8);
    // Spend itself is never inflated by holds.
    expect(b.spent).toBe(500);
    expect(b.exhausted).toBe(false);
  });

  test("exhaustion is measured, not predicted", () => {
    expect(burn(1000, 1000).exhausted).toBe(true);
    expect(burn(999, 1000, 400).exhausted).toBe(false);
    expect(burn(1200, 1000).fraction).toBeCloseTo(1.2);
  });

  test("NaN and infinities never become a number on screen", () => {
    const bad = burn(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN);
    expect(bad.fraction).toBeNull();
    expect(bad.spent).toBe(0);
    expect(amount(Number.NaN, "tokens")).toBe("0");
    expect(amount(Number.POSITIVE_INFINITY, "USD")).toBe("0.00");
  });

  test("only recorded escalations are reported as fired", () => {
    expect(firedThreshold(status())).toBeNull();
    const fired = status({escalations: [
      {threshold: 0.5, kind: "soft", at: "2026-12-13T12:00:00Z"},
      {threshold: 0.8, kind: "hard", at: "2026-12-13T12:05:00Z"},
    ]});
    expect(firedThreshold(fired)).toBe(0.8);
    // A threshold in the config that never fired is not an escalation.
    expect(firedThreshold(status({escalations: []}))).toBeNull();
  });

  test("holds note separates unknown, open, and expired", () => {
    expect(holdsNote(status())).toBeNull();
    expect(holdsNote(status({unknown_holds: 2}))).toBe("2 unknown-usage holds");
    expect(holdsNote(status({unknown_holds: 1, open_holds: 1, expired_holds: 3})))
      .toBe("1 unknown-usage hold · 1 open reservation · 3 expired");
  });

  test("failure classification keeps none, disabled, and fault apart", () => {
    expect(classifyBudgetFailure(404, "budget_not_configured").state).toBe("none");
    expect(classifyBudgetFailure(403, "task_budgets_disabled").state).toBe("disabled");
    // A disabled policy publishes no route, so the server answers a bare 404 with
    // no protocol error code. That must read as "off", never "this task has none".
    expect(classifyBudgetFailure(404, undefined).state).toBe("disabled");
    // A coded 404 that is not "not configured" means the task is gone or renamed,
    // not that its spend is ungoverned.
    expect(classifyBudgetFailure(404, "not_found").state).toBe("unavailable");
    const fault = classifyBudgetFailure(500, undefined, "boom");
    expect(fault.state).toBe("unavailable");
    expect(fault.state === "unavailable" && fault.message).toBe("boom");
  });

  test("amount formatting is compact but honest", () => {
    expect(amount(950, "tokens")).toBe("950");
    expect(amount(12_500, "tokens")).toBe("12.5k");
    expect(amount(2_000_000, "tokens")).toBe("2.00M");
    expect(amount(2.5, "s")).toBe("2.5s");
    expect(amount(15, "s")).toBe("15s");
  });
});

test.describe("budget burn-down (isolated harness)", () => {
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

  test("a measured budget draws bars and labels reservations as not receipts", async ({page}) => {
    await stub(page, () => ({status: 200, body: measured()}));
    await page.goto(HARNESS);
    const panel = page.getByTestId("task-budget");
    await expect(panel).toBeVisible();
    const bars = page.getByTestId("budget-bars");
    await expect(bars.locator("li")).toHaveCount(3);
    const tokens = bars.locator('[data-dimension="tokens"]');
    await expect(tokens).toHaveAttribute("data-governed", "true");
    await expect(tokens).toContainText("250");
    await expect(tokens).toContainText("25%");
    // Worst-case overlay is drawn from holds, and the note says what it is.
    const worst = tokens.locator(".budget-worst");
    await expect(worst).toHaveCount(1);
    await expect(tokens.locator(".budget-settled")).toHaveAttribute("style", /25%/);
    await expect(worst).toHaveAttribute("style", /45%/);
    await expect(page.getByTestId("budget-holds")).toContainText("not receipts");
    // Cost has no cap, so it is explicitly not governed rather than 0%.
    const cost = bars.locator('[data-dimension="cost"]');
    await expect(cost).toHaveAttribute("data-governed", "false");
    await expect(cost).toContainText("not governed");
  });

  test("an exhausted dimension is flagged from accounted spend only", async ({page}) => {
    await stub(page, () => ({status: 200, body: measured({spent_tokens: 1000})}));
    await page.goto(HARNESS);
    const tokens = page.getByTestId("budget-bars").locator('[data-dimension="tokens"]');
    await expect(tokens).toHaveAttribute("data-exhausted", "true");
    await expect(tokens.locator(".budget-settled")).toHaveAttribute("data-exhausted", "true");
  });

  test("no budget, disabled budgets, and a fault read differently", async ({page}) => {
    await stub(page, () => ({status: 404, code: "budget_not_configured"}));
    await page.goto(HARNESS);
    await expect(page.getByTestId("budget-none")).toContainText("not being governed");
    await expect(page.getByTestId("budget-bars")).toHaveCount(0);

    await stub(page, () => ({status: 403, code: "task_budgets_disabled"}));
    await page.goto(HARNESS);
    await expect(page.getByTestId("budget-disabled")).toContainText("disabled on this server");
    await expect(page.getByTestId("budget-bars")).toHaveCount(0);

    await stub(page, () => ({status: 500, code: "internal", message: "boom"}));
    await page.goto(HARNESS);
    await expect(page.getByTestId("budget-unavailable")).toContainText("boom");
    await expect(page.getByTestId("budget-bars")).toHaveCount(0);
  });

  test("a recorded escalation is shown with its actual threshold", async ({page}) => {
    await stub(page, () => ({status: 200, body: measured({escalations: [
      {threshold: 0.8, kind: "hard", at: "2026-12-13T12:05:00Z"}]})}));
    await page.goto(HARNESS);
    await expect(page.getByTestId("budget-escalation")).toContainText("80%");
  });

  test("switching task clears the old numbers before the new read resolves", async ({page}) => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await stub(page, async (route: Route, task: string) => {
      if (task === "task-2") await gate;
      return {status: 200, body: measured({task_id: task, spent_tokens: task === "task-2" ? 900 : 250})};
    });
    await page.goto(HARNESS);
    await expect(page.getByTestId("budget-bars")).toContainText("250");
    await page.getByTestId("harness-switch-task").click();
    // While task-2 is in flight the previous task's spend must be gone.
    await expect(page.getByTestId("budget-bars")).toHaveCount(0);
    release?.();
    await expect(page.getByTestId("budget-bars")).toContainText("900");
  });

  test("refresh refetches; nothing polls on its own", async ({page}) => {
    const calls = await stub(page, () => ({status: 200, body: measured()}));
    await page.goto(HARNESS);
    await expect(page.getByTestId("budget-bars")).toBeVisible();
    const before = calls.length;
    await page.waitForTimeout(1200);
    expect(calls.length).toBe(before);
    await page.getByTestId("harness-refresh").click();
    await expect.poll(() => calls.length).toBe(before + 1);
  });

  test("a project change drops the previous project's budget", async ({page}) => {
    await stub(page, (route, task, project) => project === "proj-2"
      ? {status: 404, code: "budget_not_configured"}
      : {status: 200, body: measured()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("budget-bars")).toBeVisible();
    await page.getByTestId("harness-switch-project").click();
    await expect(page.getByTestId("budget-none")).toBeVisible();
    await expect(page.getByTestId("budget-bars")).toHaveCount(0);
  });
});

type StubResult = {status: number; body?: unknown; code?: string; message?: string};

/** Route `/budgets/<task>`; records each call so polling can be disproved. */
async function stub(page: Page,
  handler: (route: Route, task: string, project: string) => StubResult | Promise<StubResult>) {
  const calls: {task: string; project: string}[] = [];
  await page.route("**/v1/projects/*/budgets/*", async (route: Route) => {
    const url = new URL(route.request().url());
    const parts = url.pathname.split("/");
    const project = decodeURIComponent(parts[parts.indexOf("projects") + 1] ?? "");
    const task = decodeURIComponent(parts[parts.indexOf("budgets") + 1] ?? "");
    calls.push({task, project});
    const result = await handler(route, task, project);
    if (result.status !== 200) {
      await route.fulfill({status: result.status, contentType: "application/json",
        body: JSON.stringify({error: {code: result.code, message: result.message ?? "failed",
          retryable: false}})});
      return;
    }
    await route.fulfill({status: 200, contentType: "application/json",
      body: JSON.stringify({data: result.body})});
  });
  return calls;
}

function measured(overrides: Partial<BudgetStatus> = {}): BudgetStatus {
  return {
    task_id: "task-1",
    budget: {
      task_id: "task-1", project_id: "proj-1", model_id: "kimi-k3", counter: "exact",
      token_budget: 1000, seconds_budget: 60, cost_budget: 0, enforce_cost: false,
      currency: "USD", output_reserve: 100, escalation_thresholds: [0.5, 0.8, 1.0],
    },
    spent_tokens: 250, spent_seconds: 15, spent_cost: {}, unknown_holds: 200,
    open_holds: 0, expired_holds: 0, escalations: [], vendor_overhead: "not_observable",
    ...overrides,
  };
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
