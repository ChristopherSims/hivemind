import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  asMemoryStewardPayload, STEWARD_THRESHOLDS, stewardThresholdLabel,
} from "../src/memory-steward-model";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5238;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/memory-review.html`;
let harness: ChildProcess | null = null;

type Json = Record<string, any>;
type RecordedCall = {method: string; path: string; search: string; body: Json | null};
type SuggestionReply = {status: number; payload: unknown};
type StubOptions = {suggestions?: (url: URL, callIndex: number) => SuggestionReply};

const CLUSTERS = [
  {
    memory_ids: ["mem-a", "mem-b"],
    titles: ["Deploy uses blue-green", "Release branch uses blue-green"],
    shared_tokens: ["blue", "deploy", "green"],
  },
  {
    memory_ids: ["mem-c", "mem-d"],
    titles: ["Unrelated memory", "Another unrelated memory"],
    shared_tokens: ["shared"],
  },
];

function fixtureMemory(id: string, title: string): Json {
  return {
    id,
    title,
    content: {media_type: "text/plain", text: title + " content."},
    revision: 1,
    status: "verified",
    effective_status: "verified",
    memory_version_id: "memver-" + id,
    evidence_refs: [{kind: "board_post", id: "post-1", revision: 2}],
    expires_at: null,
    validity: {},
    labels: [],
  };
}

function fixtureMemories(): Json[] {
  return [
    fixtureMemory("mem-a", "Deploy uses blue-green"),
    fixtureMemory("mem-b", "Release branch uses blue-green"),
    fixtureMemory("mem-c", "Unrelated memory"),
  ];
}

function defaultSuggestions(): Json {
  return {enabled: true, threshold: 0.5, clusters: CLUSTERS};
}

async function installStubs(page: Page, options: StubOptions = {}) {
  const calls: RecordedCall[] = [];
  const suggestionsCalls: RecordedCall[] = [];
  const unexpected: RecordedCall[] = [];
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
    const call: RecordedCall = {method, path, search: url.search, body};
    calls.push(call);
    if (path === "/v1/memories/review-queue" && method === "GET") {
      await json(route, 200, {data: {memories: fixtureMemories(), proposals: [], disputes: []}});
      return;
    }
    if (path === "/v1/boards" && method === "GET") {
      await json(route, 200, {data: [{id: "board-1", title: "Main board"}]});
      return;
    }
    if (path === "/v1/boards/board-1/posts" && method === "GET") {
      await json(route, 200, {data: {items: [
        {id: "post-1", revision: 2, content: {text: "Evidence post from main board"}},
      ]}});
      return;
    }
    if (path === "/v1/projects/proj-1/memory-steward:suggestions" && method === "GET") {
      suggestionsCalls.push(call);
      const reply = options.suggestions
        ? options.suggestions(url, suggestionsCalls.length - 1)
        : {status: 200, payload: {data: defaultSuggestions()}};
      await json(route, reply.status, reply.payload);
      return;
    }
    unexpected.push(call);
    await json(route, 404, {error: {
      code: "not_found", message: "Unhandled stub " + method + " " + path, retryable: false,
    }});
  });
  return {calls, suggestionsCalls, unexpected};
}

async function openHarness(
  page: Page,
  query = "",
  options: StubOptions = {},
  allowHttpFailures = false,
) {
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
  await page.goto(HARNESS + query);
  await expect(page.getByTestId("memory-card").first()).toBeVisible();
  return {...stub, errors};
}

test.describe("memory steward model", () => {
  test("asMemoryStewardPayload handles disabled, valid and malformed payloads", () => {
    expect(asMemoryStewardPayload({enabled: false, clusters: CLUSTERS}))
      .toEqual({enabled: false});
    expect(asMemoryStewardPayload({enabled: false})).toEqual({enabled: false});
    expect(asMemoryStewardPayload(null)).toBeNull();
    expect(asMemoryStewardPayload(undefined)).toBeNull();
    expect(asMemoryStewardPayload([])).toBeNull();
    expect(asMemoryStewardPayload("nope")).toBeNull();
    expect(asMemoryStewardPayload({enabled: "true", clusters: []})).toBeNull();
    expect(asMemoryStewardPayload({enabled: true})).toBeNull();
    expect(asMemoryStewardPayload({enabled: true, clusters: null})).toBeNull();
    expect(asMemoryStewardPayload({enabled: true, clusters: {}})).toBeNull();

    expect(asMemoryStewardPayload({enabled: true, threshold: 0.5, clusters: CLUSTERS}))
      .toEqual({enabled: true, threshold: 0.5, clusters: CLUSTERS});
    expect(asMemoryStewardPayload({enabled: true, clusters: CLUSTERS}))
      .toEqual({enabled: true, threshold: undefined, clusters: CLUSTERS});

    const mixed = asMemoryStewardPayload({
      enabled: true,
      threshold: 0.7,
      clusters: [
        null,
        {memory_ids: ["m1", "m2"], titles: ["One", "Two"], shared_tokens: ["deploy"]},
        {memory_ids: [1], titles: ["Bad"], shared_tokens: []},
        {memory_ids: ["m3"], titles: ["Three"]},
        {memory_ids: ["m4"], titles: ["Four"], shared_tokens: [7]},
      ],
    });
    expect(mixed).toEqual({
      enabled: true,
      threshold: 0.7,
      clusters: [{memory_ids: ["m1", "m2"], titles: ["One", "Two"], shared_tokens: ["deploy"]}],
    });
  });

  test("threshold options and labels stay within the server bounds", () => {
    expect([...STEWARD_THRESHOLDS]).toEqual([0.3, 0.5, 0.7, 1.0]);
    expect(stewardThresholdLabel(0.3)).toBe("30% shared wording");
    expect(stewardThresholdLabel(0.5)).toBe("50% shared wording");
    expect(stewardThresholdLabel(0.7)).toBe("70% shared wording");
    expect(stewardThresholdLabel(1.0)).toBe("100% shared wording");
  });
});

test.describe("memory steward perspective (isolated harness)", () => {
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

  test("observer role hides the Duplicates tab and never calls suggestions", async ({page}) => {
    const {suggestionsCalls, unexpected, errors} = await openHarness(page, "?role=observer");
    await expect(page.getByRole("tablist", {name: "Memory review perspectives"})).toBeVisible();
    await expect(page.getByRole("tab")).toHaveCount(5);
    await expect(page.getByRole("tab", {name: /Duplicates/})).toHaveCount(0);
    await expect(page.locator('[data-tab="duplicates"]')).toHaveCount(0);
    await page.locator('#tab-contradictions').click();
    await expect(page.getByRole("tabpanel", {name: "Contradictions"})).toBeVisible();
    expect(suggestionsCalls).toEqual([]);
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("human role sees the Duplicates tab without admin-only tools", async ({page}) => {
    const {suggestionsCalls, unexpected, errors} = await openHarness(page, "?role=human");
    await expect(page.locator('#tab-duplicates')).toBeVisible();
    await expect(page.getByTestId("memory-admin-tools")).toHaveCount(0);
    await page.locator('#tab-duplicates').click();
    await expect.poll(() => suggestionsCalls.length).toBe(1);
    expect(suggestionsCalls[0].search).toBe("?threshold=0.5&limit=20");
    await expect(page.getByTestId("steward-cluster")).toHaveCount(2);
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("admin sees the Duplicates tab, exact request and rendered clusters at 390px", async ({page}) => {
    const {calls, suggestionsCalls, unexpected, errors} = await openHarness(page, "?role=admin");
    const duplicatesTab = page.locator("#tab-duplicates");
    await expect(duplicatesTab).toBeVisible();
    await expect(duplicatesTab).toContainText("Duplicates");
    await expect(duplicatesTab.locator(".mr-tab-count")).toHaveText("?");
    await duplicatesTab.click();
    await expect.poll(() => suggestionsCalls.length).toBe(1);
    expect(suggestionsCalls[0].method).toBe("GET");
    expect(suggestionsCalls[0].path).toBe("/v1/projects/proj-1/memory-steward:suggestions");
    expect(suggestionsCalls[0].search).toBe("?threshold=0.5&limit=20");
    await expect(page.getByTestId("steward-pane")).toBeVisible();
    await expect(page.getByTestId("steward-cluster")).toHaveCount(2);
    await expect(duplicatesTab.locator(".mr-tab-count")).toHaveText("2");
    const pane = page.getByTestId("steward-pane");
    await expect(pane).toContainText("Advisory only. No memory was changed, merged or verified.");
    const first = page.getByTestId("steward-cluster").first();
    await expect(first).toContainText("Deploy uses blue-green");
    await expect(first).toContainText("Release branch uses blue-green");
    await expect(first).toContainText("mem-a");
    await expect(first).toContainText("mem-b");
    await expect(first).toContainText("blue");
    await expect(first).toContainText("deploy");
    await expect(first).toContainText("green");
    const threshold = pane.getByLabel("Wording overlap threshold");
    await expect(threshold).toHaveValue("0.5");
    await expect(threshold.locator("option")).toHaveCount(4);
    expect(await threshold.locator("option").allTextContents())
      .toEqual(["30% shared wording", "50% shared wording", "70% shared wording", "100% shared wording"]);
    await expect(pane.getByRole("button", {name: /Verify|Reject|Approve|Merge|Delete/i})).toHaveCount(0);
    expect(calls.filter(call => call.method !== "GET")).toEqual([]);
    expect(unexpected).toEqual([]);

    await page.setViewportSize({width: 390, height: 844});
    await expect(page.getByTestId("steward-cluster").first()).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, "document scrollWidth must not exceed innerWidth at 390px").toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });

  test("changing threshold and Refresh re-request suggestions with the selected threshold", async ({page}) => {
    const {suggestionsCalls, unexpected, errors} = await openHarness(page, "?role=admin", {
      suggestions: (_url, index) => index === 0
        ? {status: 200, payload: {data: {enabled: true, threshold: 0.5, clusters: CLUSTERS}}}
        : {status: 200, payload: {data: {enabled: true, threshold: 0.7, clusters: [CLUSTERS[0]]}}},
    });
    await page.locator("#tab-duplicates").click();
    await expect.poll(() => suggestionsCalls.length).toBe(1);
    await expect(page.getByTestId("steward-cluster")).toHaveCount(2);
    await page.getByLabel("Wording overlap threshold").selectOption("0.7");
    await expect.poll(() => suggestionsCalls.length).toBe(2);
    expect(suggestionsCalls[1].search).toBe("?threshold=0.7&limit=20");
    await expect(page.getByTestId("steward-cluster")).toHaveCount(1);
    await expect(page.getByLabel("Wording overlap threshold")).toHaveValue("0.7");
    await page.getByTestId("steward-pane").getByRole("button", {name: "Refresh", exact: true}).click();
    await expect.poll(() => suggestionsCalls.length).toBe(3);
    expect(suggestionsCalls[2].search).toBe("?threshold=0.7&limit=20");
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("disabled policy shows the honest disabled notice", async ({page}) => {
    const {suggestionsCalls, unexpected, errors} = await openHarness(page, "?role=admin", {
      suggestions: () => ({status: 200, payload: {data: {enabled: false, clusters: []}}}),
    });
    await page.locator("#tab-duplicates").click();
    const notice = page.getByTestId("steward-disabled");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(
      "Memory steward is disabled. Enable the memory_steward policy in the integration configuration.");
    await expect(page.getByTestId("steward-clusters")).toHaveCount(0);
    await expect(page.locator("#tab-duplicates .mr-tab-count")).toHaveText("?");
    expect(suggestionsCalls).toHaveLength(1);
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("empty enabled response shows the empty message and an honest zero count", async ({page}) => {
    const {unexpected, errors} = await openHarness(page, "?role=admin", {
      suggestions: () => ({status: 200, payload: {data: {enabled: true, threshold: 0.5, clusters: []}}}),
    });
    await page.locator("#tab-duplicates").click();
    const pane = page.getByTestId("steward-pane");
    await expect(pane).toContainText("Advisory only. No memory was changed, merged or verified.");
    await expect(pane).toContainText(
      "No duplicate wording candidates met this threshold. Nothing was changed.");
    await expect(page.getByTestId("steward-clusters")).toHaveCount(0);
    await expect(page.locator("#tab-duplicates .mr-tab-count")).toHaveText("0");
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("Open memory switches to the Memories tab filtered to that memory id", async ({page}) => {
    const {calls, unexpected, errors} = await openHarness(page, "?role=admin");
    await page.locator("#tab-duplicates").click();
    await expect(page.getByTestId("steward-cluster").first()).toBeVisible();
    const firstCluster = page.getByTestId("steward-cluster").first();
    await firstCluster.getByTestId("steward-open-memory").first().click();
    await expect(page.locator("#tab-memories")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel", {name: "Memories"})).toBeVisible();
    const cards = page.getByTestId("memory-card");
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toHaveAttribute("data-memory-id", "mem-a");
    await expect(cards.first()).toContainText("Deploy uses blue-green");
    const filterInput = page.getByLabel("Filter memories");
    await expect(filterInput).toHaveValue("mem-a");
    await page.getByRole("button", {name: "Clear memory filter"}).click();
    await expect(cards).toHaveCount(3);
    await expect(filterInput).toHaveValue("");
    expect(calls.filter(call => call.method !== "GET")).toEqual([]);
    expect(unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  for (const [status, code, message] of [
    [403, "forbidden", "observer role cannot read steward suggestions"],
    [500, "failed", "steward request failed"],
  ] as const) {
    test(`suggestions ${status} renders an inline alert without retrying`, async ({page}) => {
      const {suggestionsCalls, unexpected, errors} = await openHarness(page, "?role=admin", {
        suggestions: () => ({status, payload: {error: {code, message, retryable: false}}}),
      }, true);
      await page.locator("#tab-duplicates").click();
      const alert = page.getByTestId("steward-pane").getByRole("alert");
      await expect(alert).toBeVisible();
      await expect(alert).toContainText(String(status));
      await expect(page.getByTestId("steward-disabled")).toHaveCount(0);
      await expect(page.getByTestId("steward-clusters")).toHaveCount(0);
      await expect.poll(() => suggestionsCalls.length).toBe(1);
      expect(unexpected).toEqual([]);
      expect(errors).toEqual([]);
    });
  }

  test("malformed suggestions response shows an honest parse error", async ({page}) => {
    const {unexpected, errors} = await openHarness(page, "?role=admin", {
      suggestions: () => ({status: 200, payload: {data: {enabled: true, clusters: "bad"}}}),
    });
    await page.locator("#tab-duplicates").click();
    const alert = page.getByTestId("steward-pane").getByRole("alert");
    await expect(alert).toContainText("The steward response was not understood.");
    await expect(page.getByTestId("steward-clusters")).toHaveCount(0);
    expect(unexpected).toEqual([]);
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
