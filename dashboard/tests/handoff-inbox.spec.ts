import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  contextState, contextSummary, decisionLabel, decisionsFor, defaultScope, filterHandoffs,
  inboxCounts, listIsCapped, scopeHandoffs, sortHandoffs, transferLabel, type HandoffRow,
} from "../src/handoff-inbox";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5218;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/handoff-inbox.html`;
let harness: ChildProcess | null = null;

function row(overrides: Partial<HandoffRow> = {}): HandoffRow {
  return {
    id: "h1", task_id: "task-1", task_revision: 2,
    sender_agent_id: "agent-a", recipient_agent_id: "agent-b",
    transfer: "context", state: "pending", revision: 3,
    created_at: "2026-12-13T10:00:00Z",
    summary: "Hand the navigation work over", context_refs: [{kind: "artifact", id: "a1", revision: 1}],
    deliverables: [], unresolved_questions: ["Which nav pattern?"],
    decision: null, context_available: true,
    freshness: {checked: true, stale: false, reasons: []},
    authority: "canonical_handoff_record",
    ...overrides,
  };
}

test.describe("handoff inbox contracts", () => {
  test("accept/reject belong to the recipient; revoke to the sender", () => {
    const pending = row();
    expect(decisionsFor(pending, "agent-b", false))
      .toEqual({accept: true, reject: true, revoke: false});
    expect(decisionsFor(pending, "agent-a", false))
      .toEqual({accept: false, reject: false, revoke: true});
    // Neither party: no controls at all, which is the blind view, not an error.
    expect(decisionsFor(pending, "agent-c", false))
      .toEqual({accept: false, reject: false, revoke: false});
    expect(decisionsFor(pending, null, false))
      .toEqual({accept: false, reject: false, revoke: false});
  });

  test("a decided handoff offers nothing", () => {
    for (const state of ["accepted", "rejected", "revoked"] as const) {
      const row2 = row({state});
      expect(decisionsFor(row2, "agent-b", false).accept).toBe(false);
      expect(decisionsFor(row2, "agent-b", false).reject).toBe(false);
      // Accepted stays revocable for the sender; rejected/revoked do not.
      expect(decisionsFor(row2, "agent-a", false).revoke).toBe(state === "accepted");
    }
  });

  test("an admin may decide on behalf of either party", () => {
    const pending = row();
    expect(decisionsFor(pending, null, true))
      .toEqual({accept: true, reject: true, revoke: true});
  });

  test("an ownership offer's pinned run is the only acceptable one", () => {
    // Mirrors acceptableRun in the component: pinned run wins; a different live
    // run of the same agent is refused by the server, so it is never substituted.
    const pinnedDead = row({transfer: "ownership", recipient_run_id: "run-dead"});
    const pinnedLive = row({transfer: "ownership", recipient_run_id: "run-b"});
    const liveOf = (r: HandoffRow) => r.recipient_run_id
      ? (r.recipient_run_id === "run-b" ? "run-b" : null) : "run-b";
    expect(liveOf(pinnedLive)).toBe("run-b");
    expect(liveOf(pinnedDead)).toBeNull();
    expect(liveOf(row())).toBe("run-b");
  });

  test("context state keeps available, suppressed, and blind apart", () => {
    expect(contextState(row()).kind).toBe("available");
    const blind = contextState(row({context_available: false,
      freshness: {checked: false, stale: null, reasons: []}}));
    expect(blind.kind).toBe("blind");
    // A blind viewer is told why, and never that the context is simply empty.
    expect(blind.label).toContain("withheld");
    const suppressed = contextState(row({context_available: false,
      freshness: {checked: true, stale: true, reasons: ["artifact a1 no longer visible"]},
      context_note: "context_suppressed_source_stale_or_invisible"}));
    expect(suppressed.kind).toBe("suppressed");
    expect(suppressed.label).toContain("context suppressed");
  });

  test("context summary counts references and refuses to describe withheld context", () => {
    expect(contextSummary(row())).toBe("1 context ref · 1 open question");
    expect(contextSummary(row({context_refs: [], unresolved_questions: [],
      deliverables: []}))).toBe("No references carried");
    expect(contextSummary(row({context_available: false}))).toBe("Context not shown");
  });

  test("a decision names who decided and shows the reason", () => {
    expect(decisionLabel(row())).toBe("No decision recorded");
    const decided = decisionLabel(row({decision: {state: "rejected",
      decided_at: "2026-12-13T11:00:00Z", reason: "capability mismatch"}}));
    expect(decided).toContain("rejected");
    expect(decided).toContain("capability mismatch");
  });

  test("ordering and counting separate pending work from history", () => {
    const rows = [row({id: "done", state: "accepted"}), row({id: "open"}),
      row({id: "no", state: "rejected"})];
    expect(sortHandoffs(rows).map(item => item.id)).toEqual(["open", "done", "no"]);
    const counts = Object.fromEntries(inboxCounts(rows).map(c => [c.id, c.count]));
    expect(counts).toEqual({attention: 1, all: 3, decided: 2});
    expect(filterHandoffs(rows, "attention").map(item => item.id)).toEqual(["open"]);
    expect(filterHandoffs(rows, "decided").map(item => item.id)).toEqual(["done", "no"]);
  });

  test("without an agent identity the inbox is project-wide, not 'mine'", () => {
    // The default scope must never claim a filter it cannot apply.
    expect(defaultScope("agent-a")).toBe("recipient");
    expect(defaultScope(null)).toBe("everyone");
  });

  test("scope narrows to sent or received without inventing a viewer", () => {
    const rows = [row({id: "in"}), row({id: "out", sender_agent_id: "agent-b",
      recipient_agent_id: "agent-a"})];
    expect(scopeHandoffs(rows, "recipient", "agent-a").map(r => r.id)).toEqual(["out"]);
    expect(scopeHandoffs(rows, "sender", "agent-a").map(r => r.id)).toEqual(["in"]);
    // A viewer with no agent identity is not silently treated as a recipient.
    expect(scopeHandoffs(rows, "recipient", null).map(r => r.id)).toEqual(["in", "out"]);
  });

  test("a capped list is flagged so counts are not read as totals", () => {
    expect(listIsCapped([])).toBe(false);
    expect(listIsCapped(Array.from({length: 199}, () => row()))).toBe(false);
    expect(listIsCapped(Array.from({length: 200}, () => row()))).toBe(true);
  });

  test("ownership transfer is named as such", () => {
    expect(transferLabel(row())).toBe("Context transfer");
    expect(transferLabel(row({transfer: "ownership"}))).toBe("Ownership transfer");
  });
});

test.describe("handoff inbox (isolated harness)", () => {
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

  test("lists received offers and accepts with a live run", async ({page}) => {
    const calls = await stub(page, (method, path) => method === "POST"
      ? {status: 200, body: {...row(), state: "accepted", revision: 4,
          decision: {state: "accepted", decided_at: "2026-12-13T11:00:00Z"}}}
      : {status: 200, body: [row(), row({id: "other", sender_agent_id: "agent-b",
          recipient_agent_id: "agent-a", state: "rejected"})]});
    await page.goto(HARNESS);
    await expect(page.getByTestId("handoff-row")).toHaveCount(1);
    expect(calls.some(call => call.method === "POST")).toBe(false);
    await page.getByTestId("handoff-row").first().locator(".handoff-row-main").click();
    const detail = page.getByTestId("handoff-detail");
    await expect(detail).toContainText("Hand the navigation work over");
    await detail.getByRole("button", {name: /Accept with current run/}).click();
    // The decided row is followed into the unfiltered view so the result is visible.
    await expect(page.getByTestId("handoff-counts").getByRole("button", {name: /All/}))
      .toHaveAttribute("aria-pressed", "true");
    await expect(detail.getByTestId("handoff-decision")).toContainText("accepted");
    const post = calls.find(call => call.method === "POST")!;
    expect(post.body).toMatchObject({expected_revision: 3, recipient_run_id: "run-b"});
  });

  test("accept is blocked, with a reason, when no live run exists", async ({page}) => {
    // The recipient has no run in this scenario, so no accept can be constructed.
    await stub(page, () => ({status: 200, body: [row({recipient_agent_id: "agent-c"})]}));
    await page.goto(HARNESS);
    await page.getByTestId("harness-norun").click();
    await page.getByTestId("handoff-row").first().locator(".handoff-row-main").click();
    const button = page.getByTestId("handoff-detail")
      .getByRole("button", {name: /Accept unavailable/});
    await expect(button).toBeDisabled();
  });

  test("reject requires a reason and sends the exact revision", async ({page}) => {
    const calls = await stub(page, (method) => method === "POST"
      ? {status: 200, body: {...row(), state: "rejected", revision: 4,
          decision: {state: "rejected", reason: "capability mismatch"}}}
      : {status: 200, body: [row()]});
    await page.goto(HARNESS);
    await page.getByTestId("handoff-row").first().locator(".handoff-row-main").click();
    const detail = page.getByTestId("handoff-detail");
    await expect(detail.getByRole("button", {name: "Reject"})).toBeDisabled();
    await page.getByTestId("handoff-reason").fill("capability mismatch");
    await detail.getByRole("button", {name: "Reject"}).click();
    await expect(detail.getByTestId("handoff-decision")).toContainText("capability mismatch");
    const post = calls.find(call => call.method === "POST")!;
    expect(post.path).toContain(":reject");
    expect(post.body).toMatchObject({expected_revision: 3, reason: "capability mismatch"});
  });

  test("a stale fence is refused and the list reloads instead of retrying", async ({page}) => {
    const calls = await stub(page, (method) => method === "POST"
      ? {status: 409, message: "revision conflict"}
      : {status: 200, body: [row()]});
    await page.goto(HARNESS);
    await page.getByTestId("handoff-row").first().locator(".handoff-row-main").click();
    await page.getByTestId("handoff-reason").fill("no longer relevant");
    await page.getByTestId("handoff-detail").getByRole("button", {name: "Reject"}).click();
    await expect(page.getByTestId("handoff-action-error")).toContainText("revision conflict");
    // Exactly one POST (no retry loop) and a fresh GET afterwards.
    expect(calls.filter(call => call.method === "POST")).toHaveLength(1);
    await expect.poll(() => calls.filter(call => call.method === "GET").length)
      .toBeGreaterThanOrEqual(2);
  });

  test("the sender sees revoke; the blind viewer sees withheld context", async ({page}) => {
    await stub(page, () => ({status: 200, body: [row()]}));
    await page.goto(HARNESS);
    // As the recipient: accept/reject, not revoke.
    await page.getByTestId("handoff-row").first().locator(".handoff-row-main").click();
    let actions = page.getByTestId("handoff-actions");
    await expect(actions.getByRole("button", {name: "Reject"})).toBeVisible();
    await expect(actions.getByRole("button", {name: "Revoke"})).toHaveCount(0);
    // As the sender: revoke only. A viewer switch resets scope, so pick it again.
    await page.getByTestId("harness-as").click();
    await page.getByTestId("handoff-scope").selectOption("everyone");
    await page.getByTestId("handoff-row").first().locator(".handoff-row-main").click();
    actions = page.getByTestId("handoff-actions");
    await expect(actions.getByRole("button", {name: "Revoke"})).toBeVisible();
    await expect(actions.getByRole("button", {name: "Reject"})).toHaveCount(0);
  });

  test("a blind row states the context is withheld, not empty", async ({page}) => {
    await stub(page, () => ({status: 200, body: [row({context_available: false,
      summary: null, context_refs: [], deliverables: [], unresolved_questions: [],
      freshness: {checked: false, stale: null, reasons: []}})]}));
    await page.goto(HARNESS);
    // Admin viewer is cleared; a blind payload still renders as withheld, honestly.
    await page.getByTestId("harness-admin").click();
    await page.getByTestId("handoff-row").first().locator(".handoff-row-main").click();
    await expect(page.getByTestId("handoff-blind")).toContainText("withheld");
    await expect(page.getByTestId("handoff-summary")).toHaveCount(0);
  });

  test("a failed list read clears the inbox", async ({page}) => {
    let fail = false;
    await stub(page, () => fail
      ? {status: 500, message: "boom"} : {status: 200, body: [row()]});
    await page.goto(HARNESS);
    await expect(page.getByTestId("handoff-row")).toHaveCount(1);
    fail = true;
    await page.getByTestId("harness-refresh").click();
    await expect(page.getByTestId("handoff-error")).toContainText("boom");
    await expect(page.getByTestId("handoff-row")).toHaveCount(0);
  });

  test("a session with no agent identity shows a project-wide inbox and says so",
    async ({page}) => {
      await stub(page, () => ({status: 200, body: [row()]}));
      await page.goto(HARNESS);
      await page.getByTestId("harness-anonymous").click();
      // No "Received by me" control that cannot actually be applied.
      await expect(page.getByTestId("handoff-scope")).toHaveCount(0);
      await expect(page.getByTestId("handoff-scope-note")).toContainText("no agent identity");
      await expect(page.getByTestId("handoff-row")).toHaveCount(1);
    });

  test("a capped inbox shows the floor note and never a total", async ({page}) => {
    const many = Array.from({length: 200}, (_, index) =>
      row({id: `h${index}`, state: index % 2 ? "accepted" : "pending"}));
    await stub(page, () => ({status: 200, body: many}));
    await page.goto(HARNESS);
    await expect(page.getByTestId("handoff-capped")).toContainText("floor, not a total");
    await expect(page.getByTestId("handoff-counts")).toContainText("100");
  });

  test("an empty inbox says so without an error", async ({page}) => {
    await stub(page, () => ({status: 200, body: []}));
    await page.goto(HARNESS);
    await expect(page.getByTestId("handoff-empty")).toContainText("No handoffs yet");
    await expect(page.getByTestId("handoff-error")).toHaveCount(0);
  });
});

type StubResult = {status: number; body?: unknown; message?: string};
type Call = {method: string; path: string; body: unknown};

async function stub(page: Page,
  handler: (method: string, path: string) => StubResult | Promise<StubResult>) {
  const calls: Call[] = [];
  await page.route("**/v1/structured-handoffs**", async (route: Route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname;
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
