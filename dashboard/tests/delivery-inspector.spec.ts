import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  attemptLabel, canInspect, canRequeue, deliveryCounts, filterDelivery, leaseLabel,
  needsAttention, nextAttemptLabel, pageQuery, recentHistory, routeLabel, shouldPage,
  windowLabel, type DeliveryItem,
} from "../src/delivery-inspector";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5219;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/delivery-inspector.html`;
let harness: ChildProcess | null = null;

function item(overrides: Partial<DeliveryItem> = {}): DeliveryItem {
  return {
    id: "msg-1", revision: 4, from: "agent-a", to: "agent-b", thread_id: "thread-1",
    delivery_status: "dead_letter", attempt_count: 5, total_attempts: 5,
    next_attempt_at: null, claim_run_id: null, delivery_history: [
      {action: "delivery_failed", at: "2026-12-13T10:00:00Z"},
      {action: "dead_lettered", at: "2026-12-13T10:05:00Z"}],
    is_read: false, ...overrides,
  };
}

test.describe("delivery inspector contracts", () => {
  test("only dead-letter and expired need an operator", () => {
    expect(needsAttention(item())).toBe(true);
    expect(needsAttention(item({delivery_status: "expired"}))).toBe(true);
    // Retry-wait and leased are normal operation, not incidents.
    for (const status of ["leased", "available", "retry_wait", "acked"] as const) {
      expect(needsAttention(item({delivery_status: status}))).toBe(false);
    }
  });

  test("counts are per canonical state, in display order", () => {
    const rows = [item(), item({id: "b", delivery_status: "leased"}),
      item({id: "c", delivery_status: "leased"}), item({id: "d", delivery_status: "retry_wait"})];
    const counts = deliveryCounts(rows);
    expect(counts.map(count => count.status)).toEqual(
      ["leased", "available", "retry_wait", "dead_letter", "expired", "acked"]);
    expect(counts.find(c => c.status === "leased")!.count).toBe(2);
    expect(counts.find(c => c.status === "dead_letter")!.attention).toBe(true);
    expect(counts.find(c => c.status === "retry_wait")!.attention).toBe(false);
    expect(filterDelivery(rows, ["leased"]).map(row => row.id)).toEqual(["b", "c"]);
    expect(filterDelivery(rows, null)).toHaveLength(4);
  });

  test("attempts and schedule wording never invent a pending attempt", () => {
    expect(attemptLabel(item({attempt_count: 1}))).toBe("1 attempt");
    expect(attemptLabel(item({attempt_count: 7}))).toBe("7 attempts");
    expect(attemptLabel(item({attempt_count: undefined}))).toBe("attempts unknown");
    expect(nextAttemptLabel(item())).toBe("—");
    expect(nextAttemptLabel(item({delivery_status: "retry_wait", next_attempt_at: undefined})))
      .toBe("next attempt time unknown");
  });

  test("retry and lease labels are relative to now, clamped", () => {
    const soon = Math.floor(Date.now() / 1000) + 30;
    const row = item({delivery_status: "retry_wait", next_attempt_at: soon});
    expect(nextAttemptLabel(row)).toMatch(/^due in \d+s$/);
    expect(nextAttemptLabel(item({delivery_status: "retry_wait",
      next_attempt_at: Math.floor(Date.now() / 1000) - 60}))).toBe("due now");
    expect(leaseLabel(item({delivery_status: "leased",
      claim_until: Math.floor(Date.now() / 1000) - 5}))).toBe("lease expired");
    expect(leaseLabel(item())).toBe("—");
  });

  test("history is newest-first and bounded", () => {
    const many = item({delivery_history: Array.from({length: 10}, (_, i) =>
      ({action: `step${i}`, at: `2026-12-13T10:0${i}:00Z`}))});
    const recent = recentHistory(many, 3);
    expect(recent.map(entry => entry.action)).toEqual(["step9", "step8", "step7"]);
    expect(recentHistory(item({delivery_history: []}))).toEqual([]);
  });

  test("requeue is offered only for dead letters to an admin or a party", () => {
    const dead = item();
    expect(canRequeue(dead, "admin", null)).toBe(true);
    expect(canRequeue(dead, "human", "agent-a")).toBe(true);
    expect(canRequeue(dead, "human", "agent-b")).toBe(true);
    // Neither party: the server would refuse, so no affordance is shown.
    expect(canRequeue(dead, "human", "agent-c")).toBe(false);
    expect(canRequeue(dead, "human", null)).toBe(false);
    // Only dead letters are requeueable.
    expect(canRequeue(item({delivery_status: "expired"}), "admin", null)).toBe(false);
    expect(canRequeue(item({delivery_status: "retry_wait"}), "admin", null)).toBe(false);
  });

  test("reading the queue requires an observer grant; an agent id is not one", () => {
    expect(canInspect("admin")).toBe(true);
    expect(canInspect("observer")).toBe(true);
    // The per-agent route applies the same observer gate, so an agent identity does
    // not grant queue access and the panel must not try.
    expect(canInspect("agent")).toBe(false);
    expect(canInspect("human")).toBe(false);
  });

  test("paging follows the canonical cursor up to a stated cap", () => {
    expect(pageQuery(null)).toBe("?limit=100");
    expect(pageQuery(42)).toBe("?limit=100&before=42");
    // More pages only while a cursor exists and the cap is not reached.
    expect(shouldPage(7, 1)).toBe(true);
    expect(shouldPage(null, 1)).toBe(false);
    expect(shouldPage(7, 5)).toBe(false);
  });

  test("the window label never presents a truncated read as complete", () => {
    expect(windowLabel(37, false)).toBe("All 37 readable messages in this window are shown.");
    const capped = windowLabel(500, true);
    // A capped read must say that counts cover only the window.
    expect(capped).toContain("newest 500");
    expect(capped).toContain("Counts cover this window only");
    // Filtering is client-side, so it must not be offered as a way to reach
    // unexamined messages.
    expect(capped).toContain("not by filtering this list");
    expect(capped).not.toContain("narrow by state");
  });

  test("route label keeps canonical ids", () => {
    expect(routeLabel(item())).toBe("agent-a → agent-b");
  });
});

test.describe("delivery inspector (isolated harness)", () => {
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

  test("lists messages with server states and requeues a dead letter", async ({page}) => {
    const calls = await stub(page, (method) => method === "POST"
      ? {status: 200, body: item({delivery_status: "available", attempt_count: 0,
          revision: 5, next_attempt_at: null})}
      : {status: 200, body: {items: [item(), item({id: "ok", delivery_status: "leased"})]}});
    await page.goto(HARNESS);
    await expect(page.getByTestId("delivery-row")).toHaveCount(2);
    await expect(page.getByTestId("delivery-attention")).toContainText("1 message need");
    await page.locator('[data-testid="delivery-row"][data-message="msg-1"] .delivery-row-main').click();
    const detail = page.getByTestId("delivery-detail");
    await expect(detail).toContainText("agent-a → agent-b");
    await expect(page.getByTestId("delivery-history")).toContainText("dead_lettered");
    await detail.getByRole("button", {name: /Requeue for delivery/}).click();
    // The reply replaces the row, so it leaves the dead-letter view.
    await expect(page.locator('[data-testid="delivery-row"][data-message="msg-1"]'))
      .toHaveAttribute("data-status", "available");
    const post = calls.find(call => call.method === "POST")!;
    expect(post.body).toMatchObject({expected_revision: 4});
  });

  test("a session without a queue grant is refused before any fetch", async ({page}) => {
    let fetches = 0;
    await page.route("**/v1/**", async (route: Route) => {
      fetches += 1;
      await route.fulfill({status: 200, contentType: "application/json",
        body: JSON.stringify({data: {items: []}})});
    });
    await page.goto(HARNESS);
    // An agent principal cannot read this queue; the refusal is stated, not attempted.
    await page.getByTestId("harness-agent").click();
    await expect(page.getByTestId("delivery-denied")).toBeVisible();
    await expect(page.getByTestId("delivery-row")).toHaveCount(0);
    // The admin mount fetched once; the refused scope must add no request at all.
    const before = fetches;
    await page.getByTestId("harness-refresh").click();
    await expect.poll(() => fetches).toBe(before);
  });

  test("a caller without a grant never renders an empty healthy queue", async ({page}) => {
    await stub(page, () => ({status: 403, message: "conversation observer grant required"}));
    await page.goto(HARNESS);
    await page.getByTestId("harness-agent").click();
    await expect(page.getByTestId("delivery-denied")).toContainText("not readable by this session");
    await expect(page.getByTestId("delivery-counts")).toHaveCount(0);
  });

  test("an expired message offers no requeue affordance", async ({page}) => {
    await stub(page, () => ({status: 200, body: {items: [item({delivery_status: "expired"})]}}));
    await page.goto(HARNESS);
    await page.getByTestId("delivery-row").first().locator(".delivery-row-main").click();
    await expect(page.getByTestId("delivery-actions")).toHaveCount(0);
  });

  test("a refused read is named, never rendered as an empty healthy queue", async ({page}) => {
    await stub(page, () => ({status: 403, message: "conversation observer grant required"}));
    await page.goto(HARNESS);
    await expect(page.getByTestId("delivery-denied")).toContainText("not readable by this session");
    await expect(page.getByTestId("delivery-error")).toHaveCount(0);
    await expect(page.getByTestId("delivery-counts")).toHaveCount(0);
  });

  test("a stale requeue fence reports and reloads once", async ({page}) => {
    const calls = await stub(page, (method) => method === "POST"
      ? {status: 412, message: "revision conflict"}
      : {status: 200, body: {items: [item()]}});
    await page.goto(HARNESS);
    await page.getByTestId("delivery-row").first().locator(".delivery-row-main").click();
    await page.getByTestId("delivery-detail").getByRole("button", {name: /Requeue/}).click();
    await expect(page.getByTestId("delivery-action-error")).toContainText("revision conflict");
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1);
    await expect.poll(() => calls.filter(call => call.method === "GET").length)
      .toBeGreaterThanOrEqual(2);
  });

  test("a multi-page read follows the cursor and reports a capped window", async ({page}) => {
    // Five full pages, each advertising another: the sixth is never requested.
    let pageIndex = 0;
    await page.route("**/v1/projects/*/conversations*", async (route: Route) => {
      const url = new URL(route.request().url());
      pageIndex += 1;
      const before = url.searchParams.get("before");
      const items = Array.from({length: 100}, (_, index) =>
        item({id: `msg-${pageIndex}-${index}`, delivery_status: "acked"}));
      const next = pageIndex < 6 ? Number(before ?? 1000) - 100 : null;
      await route.fulfill({status: 200, contentType: "application/json",
        body: JSON.stringify({data: {items, next_before: next}})});
    });
    await page.goto(HARNESS);
    // Bounded: exactly the cap, never the sixth page.
    await expect(page.getByTestId("delivery-window")).toHaveAttribute("data-capped", "true");
    await expect(page.getByTestId("delivery-window")).toContainText("Examined 5 pages");
    expect(pageIndex).toBe(5);
    // The count is labelled as a window, not a queue total.
    await expect(page.getByTestId("delivery-counts")).toContainText("500");
  });

  test("a failed read clears the queue", async ({page}) => {
    let fail = false;
    await stub(page, () => fail
      ? {status: 500, message: "boom"} : {status: 200, body: {items: [item()]}});
    await page.goto(HARNESS);
    await expect(page.getByTestId("delivery-row")).toHaveCount(1);
    fail = true;
    await page.getByTestId("harness-refresh").click();
    await expect(page.getByTestId("delivery-error")).toContainText("boom");
    await expect(page.getByTestId("delivery-row")).toHaveCount(0);
  });

  test("an empty window says so without an error", async ({page}) => {
    await stub(page, () => ({status: 200, body: {items: []}}));
    await page.goto(HARNESS);
    await expect(page.getByTestId("delivery-empty")).toContainText("No messages are visible");
    await expect(page.getByTestId("delivery-error")).toHaveCount(0);
    await expect(page.getByTestId("delivery-attention")).toHaveCount(0);
  });
});

type StubResult = {status: number; body?: unknown; message?: string};
type Call = {method: string; path: string; body: unknown};

async function stub(page: Page,
  handler: (method: string, path: string) => StubResult | Promise<StubResult>) {
  const calls: Call[] = [];
  await page.route("**/v1/**", async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!path.includes("/conversations") && !path.includes(":requeue")) {
      await route.abort();
      return;
    }
    const method = request.method();
    const body = request.postDataJSON?.() ?? null;
    calls.push({method, path, body});
    const result = await handler(method, path);
    if (result.status !== 200) {
      await route.fulfill({status: result.status, contentType: "application/json",
        body: JSON.stringify({error: {code: "failed", message: result.message ?? "failed",
          retryable: false}})});
      return;
    }
    await route.fulfill({status: 200, contentType: "application/json",
      body: JSON.stringify({data: result.body})});
  });
  return calls;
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
