import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {utcToLocalInput} from "../src/memory-review-model";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5246;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/memory-review.html`;
let harness: ChildProcess | null = null;

type Json = Record<string, any>;

type MemoryFixture = {
  id: string;
  title: string;
  content: {media_type: string; text: string};
  revision: number;
  status: string;
  effective_status: string;
  memory_version_id: string;
  evidence_refs: {kind: string; id: string; revision?: number}[];
  expires_at?: string | null;
  validity?: {valid_from?: string | null; valid_until?: string | null;
    repository_id?: string | null; branch?: string | null; observed_commit?: string | null};
  labels?: string[];
};

type RecordedCall = {method: string; path: string; body: Json | null};
type RecordedEvent = {phase: "start" | "end"; body: Json | null};
type StubOptions = {failRetentionOn?: string; failVersionStatus?: number; failReviewStatus?: number};

function memory(overrides: Partial<MemoryFixture> & {id: string; title: string}): MemoryFixture {
  return {
    content: {media_type: "text/plain", text: overrides.title + " content."},
    revision: 1,
    status: "verified",
    effective_status: "verified",
    memory_version_id: "memver-" + overrides.id,
    evidence_refs: [{kind: "board_post", id: "post-1", revision: 2}],
    expires_at: null,
    validity: {},
    labels: [],
    ...overrides,
  };
}

function fixtureMemories(): MemoryFixture[] {
  return [
    memory({id: "mem-label", title: "Deploy uses blue-green", revision: 3, labels: ["ops"],
      content: {media_type: "text/plain", text: "Deploy uses blue-green cutover."},
      evidence_refs: [{kind: "board_post", id: "post-1", revision: 2}, {kind: "artifact", id: "art-1"}],
      validity: {valid_from: "2026-01-01T00:00:00Z", valid_until: "2026-12-31T00:00:00Z"},
      expires_at: "2027-01-01T00:00:00Z"}),
    memory({id: "mem-cand", title: "Release branch uses blue-green", revision: 2, labels: ["release"],
      content: {media_type: "text/plain", text: "Release branch uses blue-green."},
      expires_at: "2026-06-01T00:00:00Z"}),
    memory({id: "mem-ret-1", title: "Temporary rollout note", revision: 1,
      status: "proposed", effective_status: "proposed"}),
    memory({id: "mem-ret-2", title: "Review retention note", revision: 4,
      expires_at: "2026-04-01T00:00:00Z"}),
    memory({id: "mem-ret-3", title: "Fallback retention note", revision: 1,
      expires_at: "2026-05-01T00:00:00Z"}),
    memory({id: "mem-ret-4", title: "Abstained retention note", revision: 1,
      expires_at: "2026-07-01T00:00:00Z"}),
    memory({id: "mem-ret-5", title: "Unscored retention note", revision: 1,
      expires_at: "2026-08-01T00:00:00Z"}),
    memory({id: "mem-rejected", title: "Rejected memory", revision: 1,
      status: "rejected", effective_status: "rejected"}),
  ];
}

function evaluateResult(strategy: string, sourceId: string): Json {
  if (strategy === "memory_classification") {
    return {id: "dec-label-" + sourceId, strategy, mode: "advisory", status: "recommended",
      recommendation: "preference", confidence: 0.82, reason: "language_style", margin: 0.31,
      scores: {preference: 0.82, fact: 0.51}};
  }
  if (strategy === "retention") {
    if (sourceId === "mem-label") {
      return {id: "dec-ret-label", strategy, mode: "advisory", status: "recommended",
        recommendation: "candidate", confidence: 0.71, reason: "review_due", margin: 0.2};
    }
    if (sourceId === "mem-cand") {
      return {id: "dec-ret-cand", strategy, mode: "advisory", status: "recommended",
        recommendation: "temporary", confidence: 0.66, reason: "short_lived", margin: 0.18};
    }
    if (sourceId === "mem-ret-1") {
      return {id: "dec-ret-1", strategy, mode: "advisory", status: "recommended",
        recommendation: "temporary", confidence: 0.6, reason: "no_expiry_set"};
    }
    if (sourceId === "mem-ret-2") {
      return {id: "dec-ret-2", strategy, mode: "advisory", status: "recommended",
        recommendation: "review", confidence: 0.61, reason: "needs_operator_review"};
    }
    if (sourceId === "mem-ret-3") {
      return {id: "dec-ret-3", strategy, mode: "advisory", status: "fallback",
        recommendation: null, confidence: null, reason: "below_threshold"};
    }
    if (sourceId === "mem-ret-4") {
      return {id: "dec-ret-4", strategy, mode: "advisory", status: "abstained",
        recommendation: "review", confidence: null, reason: "not_enough_signal"};
    }
    return {id: "dec-ret-" + sourceId, strategy, mode: "advisory", status: "recommended",
      recommendation: "candidate", confidence: 0.5, reason: "default_fixture"};
  }
  throw new Error("Unexpected strategy " + strategy);
}

function conflictResponse(sourceId: string): Json {
  if (sourceId === "mem-ret-5") {
    return {advisory_only: true, strategy: "conflict",
      source: {kind: "memory", id: sourceId, revision: 1}, candidates: [], note: ""};
  }
  return {
    advisory_only: true,
    strategy: "conflict",
    source: {kind: "memory", id: sourceId, revision: 3},
    candidates: [
      {
        candidate: {kind: "memory", id: "mem-cand", revision: 2, title: "Release branch uses blue-green",
          created_at: "2026-02-01T10:00:00Z", updated_at: "2026-02-02T11:30:00Z",
          scope_kind: "project", scope_owner_id: "proj-1",
          validity: {valid_from: "2026-01-01T00:00:00Z", valid_until: "2026-06-01T00:00:00Z"}},
        decision: {id: "dec-conflict-1", strategy: "conflict", mode: "advisory", status: "recommended",
          recommendation: "conflicting", confidence: 0.78, reason: "contradicts_scope", margin: 0.42,
          scores: {conflicting: 0.78, compatible: 0.36}},
      },
      {
        candidate: {kind: "memory", id: "ghost-mem", revision: 9, title: "Hidden candidate"},
        decision: {id: "dec-conflict-2", strategy: "conflict", mode: "advisory", status: "recommended",
          recommendation: "conflicting", confidence: null, reason: "missing_time"},
      },
      {
        candidate: {kind: "memory", id: "mem-ret-1", revision: 1, title: "Temporary rollout note",
          created_at: "2026-03-01T00:00:00Z"},
        decision: {id: "dec-conflict-3", strategy: "conflict", mode: "advisory", status: "recommended",
          recommendation: "compatible", confidence: 0.9, reason: "same_direction"},
      },
    ],
    note: "Conflict suggestions are advisory and record evaluations only.",
  };
}

function delay(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function installStubs(page: Page, options: StubOptions = {}) {
  const calls: RecordedCall[] = [];
  const events: RecordedEvent[] = [];
  const memories = fixtureMemories();
  const proposals: Json[] = [];
  const json = (route: Route, status: number, payload: unknown) =>
    route.fulfill({status, contentType: "application/json", body: JSON.stringify(payload)});

  await page.route("**/v1/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    let body: Json | null = null;
    if (method !== "GET") {
      try { body = request.postDataJSON() as Json; } catch { body = null; }
    }
    if (path === "/v1/memories/review-queue" && method === "GET") {
      calls.push({method, path, body});
      await json(route, 200, {data: {memories, proposals, disputes: []}});
      return;
    }
    if (path === "/v1/boards" && method === "GET") {
      calls.push({method, path, body});
      await json(route, 200, {data: [{id: "board-1", title: "Main board"}]});
      return;
    }
    if (path === "/v1/boards/board-1/posts" && method === "GET") {
      calls.push({method, path, body});
      await json(route, 200, {data: {items: [
        {id: "post-1", revision: 2, content: {text: "Evidence post from main board"}},
      ]}});
      return;
    }
    if (/^\/v1\/memories\/[^/]+\/versions$/.test(path) && method === "GET") {
      calls.push({method, path, body});
      const memoryId = path.split("/")[3];
      const target = memories.find(item => item.id === memoryId);
      const versions: Json[] = [];
      if (target) {
        for (let rev = 1; rev <= target.revision; rev += 1) {
          const current = rev === target.revision;
          versions.push({...target, revision: rev,
            status: current ? target.status : "superseded",
            effective_status: current ? target.effective_status : "superseded",
            memory_version_id: `${target.memory_version_id}-v${rev}`,
            content: {media_type: "text/plain",
              text: current ? target.content.text : `Revision ${rev} of ${target.title}`}});
        }
      }
      await json(route, 200, {data: versions});
      return;
    }
    if (/^\/v1\/memories\/[^/]+:review$/.test(path) && method === "POST") {
      calls.push({method, path, body});
      if (options.failReviewStatus) {
        await json(route, options.failReviewStatus, {error: {
          code: options.failReviewStatus === 412 ? "revision_conflict" : "failed",
          message: "changed elsewhere", retryable: false}});
        return;
      }
      const memoryId = path.split("/")[3].replace(":review", "");
      const target = memories.find(item => item.id === memoryId);
      await json(route, 200, {data: target ?? {id: memoryId}});
      return;
    }
    if (/^\/v1\/memories\/[^/]+\/versions$/.test(path) && method === "POST") {
      calls.push({method, path, body});
      if (options.failVersionStatus) {
        await json(route, options.failVersionStatus, {error: {
          code: options.failVersionStatus === 412 ? "revision_conflict" : "failed",
          message: "changed elsewhere", retryable: false}});
        return;
      }
      const memoryId = path.split("/")[3];
      const target = memories.find(item => item.id === memoryId);
      const proposal = {id: "proposal-1", memory_id: memoryId,
        base_revision: target?.revision ?? 1, revision: 1, status: "proposed",
        title: body?.title ?? target?.title ?? "", content: body?.content ?? {text: ""},
        evidence_refs: body?.evidence_refs ?? [], labels: body?.labels ?? [],
        review_reason: null};
      proposals.unshift(proposal);
      await json(route, 200, {data: proposal});
      return;
    }
    if (path === "/v1/memory-disputes" && method === "POST") {
      calls.push({method, path, body});
      await json(route, 200, {data: {id: "dispute-1", status: "reported", revision: 1,
        reason: body?.reason, left_memory_id: body?.left_memory_id, right_memory_id: body?.right_memory_id}});
      return;
    }
    if (path === "/v1/projects/proj-1/decisions:evaluate" && method === "POST") {
      events.push({phase: "start", body});
      await delay(20);
      calls.push({method, path, body});
      events.push({phase: "end", body});
      if (body?.strategy === "retention" && options.failRetentionOn === body?.source?.id) {
        await json(route, 403, {error: {code: "strategy_disabled", message: "disabled by policy", retryable: false}});
        return;
      }
      await json(route, 200, {data: evaluateResult(String(body?.strategy), String(body?.source?.id))});
      return;
    }
    if (path === "/v1/projects/proj-1/decisions:conflicts" && method === "POST") {
      events.push({phase: "start", body});
      await delay(15);
      calls.push({method, path, body});
      events.push({phase: "end", body});
      await json(route, 200, {data: conflictResponse(String(body?.source?.id))});
      return;
    }
    calls.push({method, path, body});
    await json(route, 404, {error: {code: "not_found", message: "Unhandled stub " + method + " " + path,
      retryable: false}});
  });
  return {calls, events, memories};
}

async function openHarness(page: Page, options: StubOptions = {}, allowHttpFailures = false) {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push("pageerror: " + error.message));
  page.on("console", message => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (allowHttpFailures && /Failed to load resource/.test(text)) return;
    errors.push("console: " + text);
  });
  await page.setViewportSize({width: 1280, height: 900});
  const stub = await installStubs(page, options);
  await page.goto(HARNESS);
  await expect(page.getByTestId("memory-card").first()).toBeVisible();
  return {...stub, errors};
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "document scrollWidth must not exceed innerWidth").toBeLessThanOrEqual(0);
}

async function expectLayoutClean(page: Page) {
  await page.setViewportSize({width: 1280, height: 900});
  await expectNoHorizontalOverflow(page);
  await page.setViewportSize({width: 390, height: 844});
  await expectNoHorizontalOverflow(page);
  await page.setViewportSize({width: 1280, height: 900});
}

function nonGet(calls: RecordedCall[]) {
  return calls.filter(call => call.method !== "GET");
}

test.describe("memory review decision tools (isolated harness)", () => {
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

  test("non-admin memory review hides decision tools and keeps labels visible", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    const {calls} = await installStubs(page);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(HARNESS + "?admin=0");
    const card = page.locator('[data-memory-id="mem-label"]');
    await expect(card).toBeVisible();
    await expect(card.getByTestId("memory-card-labels")).toHaveText("Labels: ops");
    await expect(page.getByTestId("memory-card-advice")).toHaveCount(0);
    await expect(page.getByTestId("memory-retention-panel")).toHaveCount(0);
    await expect(page.getByTestId("conflict-suggestions")).toHaveCount(0);
    await expect(page.getByRole("tablist", {name: "Memory review perspectives"})).toBeVisible();
    await expect(page.getByRole("tab")).toHaveCount(5);
    await expect(card.getByRole("button", {name: "Verify memory"})).toBeVisible();
    await expect(page.getByRole("button", {name: "Decisions"})).toHaveCount(0);
    expect(nonGet(calls)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("perspectives navigate by click and keyboard with derived counts and a sticky panel", async ({page}) => {
    const {errors} = await openHarness(page);
    const tablist = page.getByRole("tablist", {name: "Memory review perspectives"});
    const memoriesTab = tablist.getByRole("tab", {name: "Memories"});
    await expect(tablist.getByRole("tab")).toHaveCount(6);
    await expect(memoriesTab).toContainText("8");
    await expect(tablist.getByRole("tab", {name: "Proposals"})).toContainText("0");
    await expect(tablist.getByRole("tab", {name: "Contradictions"})).toContainText("0");
    await expect(tablist.getByRole("tab", {name: "Duplicates"})).toContainText("?");
    const historyTab = tablist.getByRole("tab", {name: "History perspective: version history"});
    await expect(historyTab).toContainText("History");
    await expect(historyTab).toContainText("?");
    await expect(tablist.getByRole("tab", {name: "Evidence"})).toContainText("9");
    await expect(memoriesTab).toHaveAttribute("aria-selected", "true");
    await expect(memoriesTab).toHaveAttribute("tabindex", "0");
    await expect(tablist.getByRole("tab", {name: "Proposals"})).toHaveAttribute("tabindex", "-1");
    await expect(memoriesTab).toHaveAttribute("aria-controls", "pane-memories");

    await memoriesTab.focus();
    await page.keyboard.press("ArrowRight");
    await expect(tablist.getByRole("tab", {name: "Proposals"})).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel", {name: "Proposals"})).toBeVisible();
    await expect(page.getByRole("tabpanel", {name: "Proposals"})).toContainText("Proposal comparison");
    await page.keyboard.press("ArrowRight");
    await expect(tablist.getByRole("tab", {name: "Contradictions"})).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("End");
    await expect(tablist.getByRole("tab", {name: "Evidence"})).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel", {name: "Evidence"})).toBeVisible();
    await expect(page.getByTestId("memory-evidence-card")).toHaveCount(9);
    await page.keyboard.press("Home");
    await expect(memoriesTab).toHaveAttribute("aria-selected", "true");

    await page.locator('[data-memory-id="mem-label"]').getByRole("button", {name: "View version history"}).click();
    await expect(historyTab).toHaveAttribute("aria-selected", "true");
    const region = page.getByRole("region", {name: "Memory version history"});
    await expect(region).toBeVisible();
    await expect(region).toContainText("Version history");
    await expect(region).toContainText("revision 1");
    await expect(region).toContainText("Diff against previous version");
    await region.getByRole("button", {name: "Close history"}).click();
    await expect(page.getByRole("region", {name: "Memory version history"})).toHaveCount(0);
    await expect(page.getByRole("tabpanel", {name: "History perspective: version history"}))
      .toContainText("Revisions by memory");

    const panel = page.getByRole("complementary", {name: "Persistent review panel"});
    await expect(panel).toBeVisible();
    expect(await panel.evaluate(element => getComputedStyle(element).position)).toBe("sticky");
    const grid = page.locator(".mr-grid");
    expect(await grid.evaluate(element =>
      getComputedStyle(element).gridTemplateColumns.split(" ").filter(Boolean).length)).toBe(2);
    await page.setViewportSize({width: 390, height: 844});
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
    expect(await grid.evaluate(element =>
      getComputedStyle(element).gridTemplateColumns.split(" ").filter(Boolean).length)).toBe(1);
    expect(await panel.evaluate(element => getComputedStyle(element).position)).toBe("static");
    expect(errors).toEqual([]);
  });

  test("memory review 412 conflict keeps the error, does not retry and re-enables the decision", async ({page}) => {
    const {calls, errors} = await openHarness(page, {failReviewStatus: 412}, true);
    const card = page.locator('[data-memory-id="mem-label"]');
    await card.getByLabel("Review reason for Deploy uses blue-green").fill("Checked the source");
    await card.getByRole("button", {name: "Verify memory"}).click();
    await expect(page.getByRole("alert")).toContainText("Refresh before retrying if this record changed.");
    const reviews = calls.filter(call => call.path === "/v1/memories/mem-label:review");
    expect(reviews).toHaveLength(1);
    expect(reviews[0].body).toEqual({expected_revision: 3, decision: "verify", reason: "Checked the source"});
    await expect(card.getByRole("button", {name: "Verify memory"})).toBeEnabled();
    expect(errors).toEqual([]);
  });

  test("label advice accepts a tag as a version proposal and dismissal hides it", async ({page}) => {
    const {calls, errors} = await openHarness(page);
    const card = page.locator('[data-memory-id="mem-label"]');
    await expect(card.getByTestId("memory-labels")).toHaveText("Labels: ops");
    const advice = card.getByTestId("memory-label-advice");
    await advice.getByRole("button", {name: "Suggest memory label"}).click();
    const suggestion = advice.getByTestId("memory-label-suggestion");
    await expect(suggestion).toContainText("Model label suggestion: preference");
    await expect(suggestion).toContainText("unverified model suggestion");
    await expect(suggestion).toContainText("not an operator decision");
    await expect(suggestion).toContainText("Confidence: 82%");
    await expect(suggestion).toContainText("Reason: language style");
    const proposed = suggestion.getByLabel("Proposed label");
    await expect(proposed).toHaveValue("preference");

    await proposed.fill("");
    await suggestion.getByTestId("memory-accept-tag").click();
    await expect(suggestion).toContainText("Enter a label before accepting a tag.");
    expect(calls.filter(call => call.path.endsWith("/versions"))).toHaveLength(0);

    const queueReadsBefore = calls.filter(call => call.path === "/v1/memories/review-queue").length;
    await proposed.fill(" ops-v2 ");
    await suggestion.getByTestId("memory-accept-tag").click();
    await expect(suggestion).toContainText(
      "Tag version proposal created; a human must approve it before it applies.");
    const versionCalls = calls.filter(call => call.path === "/v1/memories/mem-label/versions");
    expect(versionCalls).toHaveLength(1);
    expect(versionCalls[0].body).toEqual({
      expected_revision: 3,
      title: "Deploy uses blue-green",
      content: {media_type: "text/plain", text: "Deploy uses blue-green cutover."},
      evidence_refs: [{kind: "board_post", id: "post-1", revision: 2}, {kind: "artifact", id: "art-1"}],
      validity: {valid_from: "2026-01-01T00:00:00Z", valid_until: "2026-12-31T00:00:00Z"},
      expires_at: "2027-01-01T00:00:00Z",
      labels: ["ops", "ops-v2"],
    });
    expect(versionCalls[0].body?.evidence_refs?.[1]).not.toHaveProperty("revision");
    await expect.poll(() =>
      calls.filter(call => call.path === "/v1/memories/review-queue").length)
      .toBeGreaterThan(queueReadsBefore);
    const proposalCard = page.getByTestId("memory-proposal");
    await expect(proposalCard).toHaveCount(1);
    await expect(proposalCard.getByTestId("memory-proposal-labels"))
      .toHaveText("Proposed labels: ops, ops-v2");
    // Labels stay unchanged on the card until a human approves the version proposal.
    await expect(card.getByTestId("memory-labels")).toHaveText("Labels: ops");
    expect(nonGet(calls).map(call => call.path)).toEqual([
      "/v1/projects/proj-1/decisions:evaluate",
      "/v1/memories/mem-label/versions",
    ]);
    expect(nonGet(calls).some(call => call.path.includes(":review")
      || call.path.startsWith("/v1/memory-proposals/"))).toBeFalsy();

    await suggestion.getByTestId("memory-dismiss-tag").click();
    await expect(advice).not.toContainText("Model label suggestion:");
    await expect(advice.getByLabel("Proposed label")).toHaveCount(0);
    await expect(advice.getByRole("button", {name: "Suggest memory label"})).toBeVisible();
    await expectLayoutClean(page);
    expect(errors).toEqual([]);
  });

  test("label advice reports a 412 conflict without retrying or verifying", async ({page}) => {
    const {calls, errors} = await openHarness(page, {failVersionStatus: 412}, true);
    const card = page.locator('[data-memory-id="mem-label"]');
    const advice = card.getByTestId("memory-label-advice");
    await advice.getByRole("button", {name: "Suggest memory label"}).click();
    const suggestion = advice.getByTestId("memory-label-suggestion");
    await suggestion.getByTestId("memory-accept-tag").click();
    await expect(suggestion.getByRole("alert")).toContainText("Memory changed; refresh before retrying.");
    await expect(suggestion.getByTestId("memory-accept-tag")).toBeEnabled();
    expect(calls.filter(call => call.path === "/v1/memories/mem-label/versions")).toHaveLength(1);
    expect(nonGet(calls).some(call => call.path.includes(":review"))).toBeFalsy();
    await expectLayoutClean(page);
    expect(errors).toEqual([]);
  });

  test("card retention suggestion is advisory and opens the version form without mutation", async ({page}) => {
    const {calls, errors} = await openHarness(page);
    const card = page.locator('[data-memory-id="mem-ret-2"]');
    await expect(card.getByTestId("memory-labels")).toHaveText("No labels yet");
    const advice = card.getByTestId("memory-retention-advice");
    await advice.getByRole("button", {name: "Suggest retention"}).click();
    const suggestion = advice.getByTestId("memory-retention-suggestion");
    await expect(suggestion).toContainText("Model retention suggestion: review");
    await expect(suggestion).toContainText("advisory");
    await expect(suggestion).toContainText("Expires: 2026-04-01T00:00:00Z");
    await expect(suggestion).toContainText("Valid from: now · valid until: unbounded");
    await expect(suggestion).toContainText("Retention suggestion never deletes, extends or promotes memory.");
    const postsBefore = nonGet(calls).length;
    await suggestion.getByTestId("memory-open-version").click();
    const form = page.getByRole("form", {name: "New memory version"});
    await expect(form).toBeVisible();
    await expect(page.getByLabel("Expires at", {exact: true}))
      .toHaveValue(utcToLocalInput("2026-04-01T00:00:00Z"));
    await expect(page.getByLabel("Version labels")).toHaveValue("");
    expect(nonGet(calls)).toHaveLength(postsBefore);
    await suggestion.getByTestId("memory-dismiss-retention").click();
    await expect(advice).not.toContainText("Model retention suggestion:");
    await expect(advice.getByRole("button", {name: "Suggest retention"})).toBeVisible();
    await expectLayoutClean(page);
    expect(errors).toEqual([]);
  });

  test("version labels input serializes unique trimmed labels into the proposal payload", async ({page}) => {
    const {calls, errors} = await openHarness(page);
    const card = page.locator('[data-memory-id="mem-label"]');
    await card.getByRole("button", {name: "Propose new version"}).click();
    const form = page.getByRole("form", {name: "New memory version"});
    await expect(form).toBeVisible();
    const labelsInput = form.getByLabel("Version labels");
    await expect(labelsInput).toHaveValue("ops");
    await expect(page.getByLabel("Version title", {exact: true})).toHaveValue("Deploy uses blue-green");
    await expect(page.getByLabel("Valid from", {exact: true}))
      .toHaveValue(utcToLocalInput("2026-01-01T00:00:00Z"));
    await expect(page.getByLabel("Valid until", {exact: true}))
      .toHaveValue(utcToLocalInput("2026-12-31T00:00:00Z"));
    await expect(page.getByLabel("Expires at", {exact: true}))
      .toHaveValue(utcToLocalInput("2027-01-01T00:00:00Z"));
    await labelsInput.fill(" ops, new-tag, ops , , second ");
    await page.getByLabel("Version evidence", {exact: true}).selectOption("post-1");
    await form.getByRole("button", {name: "Submit version proposal"}).click();
    await expect.poll(() =>
      calls.filter(call => call.path === "/v1/memories/mem-label/versions").length).toBe(1);
    const call = calls.find(item => item.path === "/v1/memories/mem-label/versions")!;
    expect(call.body?.labels).toEqual(["ops", "new-tag", "second"]);
    expect(call.body?.expected_revision).toBe(3);
    expect(call.body?.title).toBe("Deploy uses blue-green");
    expect(call.body?.content).toEqual({media_type: "text/plain", text: "Deploy uses blue-green cutover."});
    expect(call.body?.evidence_refs).toEqual([{kind: "board_post", id: "post-1", revision: 2}]);
    expect(call.body?.validity).toEqual({
      valid_from: "2026-01-01T00:00:00Z", valid_until: "2026-12-31T00:00:00Z"});
    expect(call.body?.expires_at).toBe("2027-01-01T00:00:00Z");
    await expect(form).toHaveCount(0);
    await expect(card.getByTestId("memory-labels")).toHaveText("Labels: ops");
    expect(nonGet(calls).some(call => call.path.includes(":review")
      || call.path.startsWith("/v1/memory-proposals/"))).toBeFalsy();
    await expectLayoutClean(page);
    expect(errors).toEqual([]);
  });

  test("retention panel groups suggestions sequentially and opens the version form without posting", async ({page}) => {
    const {calls, events, errors} = await openHarness(page);
    const panel = page.getByTestId("memory-retention-panel");
    await expect(panel.getByRole("heading", {name: "Retention suggestions"})).toBeVisible();
    await expect(panel).toContainText(
      "Advisory grouping only. Nothing is deleted, extended, promoted or synchronized.");
    expect(calls.filter(call => call.path.endsWith("/decisions:evaluate"))).toHaveLength(0);
    await panel.getByRole("button", {name: "Suggest retention for up to 6 memories"}).click();
    const rows = panel.getByTestId("retention-row");
    await expect(rows).toHaveCount(6);

    const evaluateEvents = events.filter(event => (event.body as Json | null)?.strategy === "retention");
    expect(evaluateEvents.map(event => event.phase + ":" + event.body?.source?.id)).toEqual([
      "start:mem-label", "end:mem-label",
      "start:mem-cand", "end:mem-cand",
      "start:mem-ret-1", "end:mem-ret-1",
      "start:mem-ret-2", "end:mem-ret-2",
      "start:mem-ret-3", "end:mem-ret-3",
      "start:mem-ret-4", "end:mem-ret-4",
    ]);
    const starts = evaluateEvents.filter(event => event.phase === "start");
    expect(starts.map(event => event.body?.source?.revision)).toEqual([3, 2, 1, 4, 1, 1]);
    for (const event of starts) {
      expect(event.body).toEqual({strategy: "retention", source: event.body?.source});
      expect(event.body?.source?.kind).toBe("memory");
    }
    expect(calls.filter(call => call.path.endsWith("/decisions:evaluate"))).toHaveLength(6);

    const groups = panel.getByTestId("retention-group");
    await expect(groups).toHaveCount(4);
    expect(await groups.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-group"))))
      .toEqual(["temporary", "candidate", "review", "unresolved"]);
    const rowFor = (id: string) =>
      panel.locator(`[data-testid="retention-row"][data-memory-id="${id}"]`);
    await expect(rowFor("mem-label")).toHaveAttribute("data-group", "candidate");
    await expect(rowFor("mem-cand")).toHaveAttribute("data-group", "temporary");
    await expect(rowFor("mem-ret-1")).toHaveAttribute("data-group", "temporary");
    await expect(rowFor("mem-ret-2")).toHaveAttribute("data-group", "review");
    await expect(rowFor("mem-ret-3")).toHaveAttribute("data-group", "unresolved");
    await expect(rowFor("mem-ret-4")).toHaveAttribute("data-group", "unresolved");
    await expect(rowFor("mem-ret-1")).toContainText("Temporary rollout note");
    await expect(rowFor("mem-ret-1")).toContainText("Expires: never");
    await expect(rowFor("mem-ret-1")).toContainText("Confidence: 60%");
    await expect(rowFor("mem-ret-1")).toContainText("Reason: no expiry set");
    await expect(rowFor("mem-ret-2")).toContainText("Reason: needs operator review");
    await expect(rowFor("mem-ret-3")).toContainText("Reason: below threshold");
    await expect(rowFor("mem-ret-4")).toContainText("Confidence: unknown");
    await expect(rowFor("mem-ret-4")).toContainText("Reason: not enough signal");
    await expect(rowFor("mem-ret-5")).toHaveCount(0);

    const postsBeforeDismiss = nonGet(calls).length;
    await rowFor("mem-ret-1").getByRole("button", {name: "Dismiss"}).click();
    await expect(rows).toHaveCount(5);
    await expect(rowFor("mem-ret-1")).toHaveCount(0);
    expect(nonGet(calls)).toHaveLength(postsBeforeDismiss);

    await rowFor("mem-label").getByRole("button", {name: "Open version form"}).click();
    const form = page.getByRole("form", {name: "New memory version"});
    await expect(form).toBeVisible();
    await expect(page.getByLabel("Version title", {exact: true})).toHaveValue("Deploy uses blue-green");
    await expect(page.getByLabel("Version content", {exact: true}))
      .toHaveValue("Deploy uses blue-green cutover.");
    await expect(page.getByLabel("Expires at", {exact: true}))
      .toHaveValue(utcToLocalInput("2027-01-01T00:00:00Z"));
    await expect(page.getByLabel("Valid from", {exact: true}))
      .toHaveValue(utcToLocalInput("2026-01-01T00:00:00Z"));
    await expect(page.getByLabel("Valid until", {exact: true}))
      .toHaveValue(utcToLocalInput("2026-12-31T00:00:00Z"));
    await expect(page.getByLabel("Version labels")).toHaveValue("ops");
    expect(nonGet(calls)).toHaveLength(postsBeforeDismiss);
    expect(nonGet(calls).some(call => call.path.includes("/versions")
      || call.path.includes(":review") || call.path.includes("/memory-disputes"))).toBeFalsy();
    await expectLayoutClean(page);
    expect(errors).toEqual([]);
  });

  test("retention panel stops on error and keeps earlier suggestions", async ({page}) => {
    const {calls, errors} = await openHarness(page, {failRetentionOn: "mem-ret-1"}, true);
    const panel = page.getByTestId("memory-retention-panel");
    await panel.getByRole("button", {name: "Suggest retention for up to 6 memories"}).click();
    await expect(panel.getByRole("alert"))
      .toContainText("This strategy is disabled in Decisions settings.");
    await expect(panel.getByTestId("retention-row")).toHaveCount(2);
    await expect(panel.locator('[data-testid="retention-row"][data-memory-id="mem-label"]')).toBeVisible();
    await expect(panel.locator('[data-testid="retention-row"][data-memory-id="mem-cand"]')).toBeVisible();
    const evaluateCalls = calls.filter(call => call.path.endsWith("/decisions:evaluate"));
    expect(evaluateCalls.map(call => call.body?.source?.id)).toEqual(["mem-label", "mem-cand", "mem-ret-1"]);
    await expect(panel.getByRole("button", {name: "Suggest retention for up to 6 memories"})).toBeEnabled();
    await expectLayoutClean(page);
    expect(errors).toEqual([]);
  });

  test("dismissed retention row does not reappear when later evaluations finish", async ({page}) => {
    const {errors} = await openHarness(page);
    const panel = page.getByTestId("memory-retention-panel");
    await panel.getByRole("button", {name: "Suggest retention for up to 6 memories"}).click();
    const labelRow = panel.locator('[data-testid="retention-row"][data-memory-id="mem-label"]');
    await expect(labelRow).toBeVisible();
    await labelRow.getByRole("button", {name: "Dismiss"}).click();
    await expect(labelRow).toHaveCount(0);
    await expect(panel.getByRole("button", {name: "Suggest retention for up to 6 memories"}))
      .toBeEnabled();
    await expect(labelRow).toHaveCount(0);
    await expect(panel.getByTestId("retention-group").first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("conflict suggestions show candidate metadata and prepare a contradiction without submitting", async ({page}) => {
    const {calls, errors} = await openHarness(page);
    const panel = page.getByTestId("conflict-suggestions");
    await expect(panel.getByRole("heading", {name: "Conflict suggestions"})).toBeVisible();
    await expect(panel).toContainText(
      "Advisory only. Verification is unchanged; the operator still chooses evidence and submits any contradiction report.");
    const sourceSelect = panel.getByLabel("Conflict source memory");
    await expect(sourceSelect.locator("option")).toHaveCount(8);
    await expect(sourceSelect.locator('option[value="mem-rejected"]')).toHaveCount(0);
    await sourceSelect.selectOption("mem-label");
    await panel.getByRole("button", {name: "Find conflict suggestions"}).click();
    const rows = panel.getByTestId("conflict-candidate");
    await expect(rows).toHaveCount(3);
    const conflictCalls = calls.filter(call => call.path === "/v1/projects/proj-1/decisions:conflicts");
    expect(conflictCalls).toHaveLength(1);
    expect(conflictCalls[0].body).toEqual({
      source: {kind: "memory", id: "mem-label", revision: 3}, limit: 4});

    const cand = panel.locator('[data-testid="conflict-candidate"][data-candidate-id="mem-cand"]');
    await expect(cand).toContainText("Release branch uses blue-green");
    await expect(cand).toContainText("memory · rev 2");
    await expect(cand).toContainText("Created: 2026-02-01T10:00:00Z");
    await expect(cand).toContainText("Updated: 2026-02-02T11:30:00Z");
    await expect(cand).toContainText("Scope: project · proj-1");
    await expect(cand).toContainText("Valid from: 2026-01-01T00:00:00Z");
    await expect(cand).toContainText("Valid until: 2026-06-01T00:00:00Z");
    await expect(cand).toContainText("Model verdict: recommended · conflicting");
    await expect(cand).toContainText("Confidence: 78%");
    await expect(cand).toContainText("Reason: contradicts scope");
    const ghost = panel.locator('[data-testid="conflict-candidate"][data-candidate-id="ghost-mem"]');
    await expect(ghost).toContainText("Created: time unknown");
    await expect(ghost).toContainText("Updated: time unknown");
    await expect(ghost).toContainText("Scope: scope unknown");
    await expect(ghost).toContainText("Confidence: unknown");
    await expect(ghost).toContainText("Candidate no longer in the visible review queue.");
    await expect(ghost.getByRole("button", {name: "Prepare contradiction report"})).toBeDisabled();
    const compatible = panel.locator('[data-testid="conflict-candidate"][data-candidate-id="mem-ret-1"]');
    await expect(compatible).toContainText("Model verdict: recommended · compatible");
    await expect(compatible.getByRole("button", {name: "Prepare contradiction report"})).toHaveCount(0);
    await expect(panel.getByTestId("conflict-results"))
      .toContainText("Conflict suggestions are advisory and record evaluations only.");

    const reason = "Model suggested conflicting statements; review evidence before reporting.";
    await cand.getByRole("button", {name: "Prepare contradiction report"}).click();
    await expect(page.getByLabel("Left memory", {exact: true})).toHaveValue("mem-label");
    await expect(page.getByLabel("Right memory", {exact: true})).toHaveValue("mem-cand");
    await expect(page.getByLabel("Contradiction reason", {exact: true})).toHaveValue(reason);
    expect(calls.filter(call => call.path === "/v1/memory-disputes")).toHaveLength(0);
    expect(nonGet(calls).every(call => call.path.endsWith("/decisions:conflicts"))).toBeTruthy();

    await sourceSelect.selectOption("mem-ret-5");
    await expect(panel.getByTestId("conflict-candidate")).toHaveCount(0);
    await panel.getByRole("button", {name: "Find conflict suggestions"}).click();
    await expect(panel.getByTestId("conflict-results"))
      .toContainText("No visible conflict candidates were found.");

    await sourceSelect.selectOption("mem-label");
    await expect(panel.getByTestId("conflict-candidate")).toHaveCount(0);
    await panel.getByRole("button", {name: "Find conflict suggestions"}).click();
    await expect(panel.getByTestId("conflict-candidate")).toHaveCount(3);
    await panel.locator('[data-testid="conflict-candidate"][data-candidate-id="mem-cand"]')
      .getByRole("button", {name: "Prepare contradiction report"}).click();
    expect(calls.filter(call => call.path === "/v1/memory-disputes")).toHaveLength(0);
    await expect(page.getByLabel("Left memory", {exact: true})).toHaveValue("mem-label");
    await expect(page.getByLabel("Right memory", {exact: true})).toHaveValue("mem-cand");
    await expect(page.getByLabel("Contradiction reason", {exact: true})).toHaveValue(reason);

    await page.getByLabel("Contradiction evidence", {exact: true}).selectOption("post-1");
    await page.getByRole("button", {name: "Report contradiction", exact: true}).click();
    await expect.poll(() => calls.filter(call => call.path === "/v1/memory-disputes").length).toBe(1);
    const dispute = calls.find(call => call.path === "/v1/memory-disputes")!;
    expect(dispute.body).toEqual({
      project_id: "proj-1",
      left_memory_id: "mem-label",
      right_memory_id: "mem-cand",
      left_revision: 3,
      right_revision: 2,
      reason,
      evidence_refs: [{kind: "board_post", id: "post-1", revision: 2}],
    });
    await expectLayoutClean(page);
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
