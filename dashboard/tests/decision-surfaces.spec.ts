import {expect, test, type Locator, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import type {StudioAgent, StudioSnapshot} from "../src/agent-studio";
import type {TaskboardPayload, TaskboardTask} from "../src/taskboard-model";

/*
 * Decision surfaces: context selection reasons, taskboard card advice and the
 * workfloor recipient intent hint. Every request is stubbed in-spec; the spec
 * only mounts the isolated Vite harness pages on port 5244 (clear of the other
 * harness ports) and never reaches a real Hivemind store.
 */

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5244;
const ORIGIN = `http://127.0.0.1:${HARNESS_PORT}`;
const CONTEXT_HARNESS = `${ORIGIN}/tests/harness/context-explorer.html`;
const BOARD_HARNESS = `${ORIGIN}/tests/harness/taskboard.html`;
const FLOOR_HARNESS = `${ORIGIN}/tests/harness/workfloor.html`;
let harness: ChildProcess | null = null;

async function waitForHarness() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(CONTEXT_HARNESS);
      if (response.ok) return;
    } catch { /* the dev server is still starting */ }
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  throw new Error(`decision surfaces harness did not start at ${CONTEXT_HARNESS}`);
}

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  return errors;
}

async function noHorizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

/* ---------------------------------------------------------------------------
 * Part 1: context assembly explanation panel
 * ------------------------------------------------------------------------- */

type ContextItemStub = {
  resource_id: string; kind: string; category: string; rank: number;
  decision_reason?: string | null;
};
type ContextPacketStub = {
  items: ContextItemStub[];
  omitted: {count: number; resource_ids: string[]; reasons: Record<string, number>};
  selection: Record<string, unknown>;
  token_count: number; token_budget: number; token_budget_remaining: number;
  truncated: boolean; warnings: string[];
};

function statusFixture() {
  return {
    project_id: "proj-1", available: true, semantic_available: false,
    graph_available: false, modes: ["lexical"],
    freshness: {canonical_through_ingestion_seq: 7, vector_pending_ingestion_seq: 7,
      vector_pending_jobs: 0, graph_pending_jobs: 0},
    projections: {vector_pending_jobs: 0, graph_pending_jobs: 0, stale: false, recheck: "x"},
    limits: {max_results: 50, max_graph_seeds: 8, max_hops: 3, max_nodes: 100, max_edges: 200},
    evidence_policy: "results_and_graph_include_only_currently_authorized_resources",
  };
}

function exploreFixture() {
  return {
    project_id: "proj-1", mode_requested: "hybrid", mode_effective: "lexical_fallback",
    results: [], result_count: 0, graph: null,
    freshness: {canonical_through_ingestion_seq: 7, vector_pending_jobs: 0, graph_pending_jobs: 0},
    projections: {vector_pending_jobs: 0, graph_pending_jobs: 0, stale: false, recheck: "x"},
    embedding_profile: null, semantic_available: false, graph_available: false,
    truncated: false, scan: null, warnings: [],
    limits: {max_results: 50, max_graph_seeds: 8, max_hops: 3, max_nodes: 100, max_edges: 200},
    evidence_policy: "results_and_graph_include_only_currently_authorized_resources",
  };
}

function packetFixture(): ContextPacketStub {
  return {
    items: [
      {resource_id: "memory_1", kind: "memory", category: "memory", rank: 1,
        decision_reason: "pinned_memory"},
      {resource_id: "task_1", kind: "task", category: "tasks", rank: 2, decision_reason: null},
      {resource_id: "artifact_1", kind: "artifact", category: "artifacts", rank: 3},
    ],
    omitted: {count: 2, resource_ids: ["board_post_9"], reasons: {memory: 1, graph: 1}},
    selection: {
      selected_agents: [{agent_id: "agent_explorer", reasons: ["explicit_id"]}],
      decision: {
        strategy: "context", applied: true, mode: "advisory", profile: "laya-local",
        skipped: null, evaluated: 3, reasons: {task_1: "baseline_kept"},
      },
    },
    token_count: 1200, token_budget: 2000, token_budget_remaining: 800,
    truncated: true, warnings: ["decision timeout; baseline order kept"],
  };
}

function baselinePacketFixture(): ContextPacketStub {
  return {
    items: [{resource_id: "task_2", kind: "task", category: "tasks", rank: 1}],
    omitted: {count: 0, resource_ids: [], reasons: {}},
    selection: {selected_agents: [{agent_id: "agent_explorer", reasons: ["explicit_id"]}]},
    token_count: 300, token_budget: 2000, token_budget_remaining: 1700,
    truncated: false, warnings: [],
  };
}

type AssembleCall = {url: string; body: Record<string, unknown>};

async function stubContextExplorer(page: Page, server: {
  assembles: AssembleCall[];
  packet: ContextPacketStub;
  fail: {status: number; code: string; message: string} | null;
}) {
  await page.route(/\/v1\/projects\/[^/]+\/context-explore:status/,
    route => route.fulfill({json: {data: statusFixture()}}));
  await page.route(/\/v1\/projects\/[^/]+\/context-explore$/,
    route => route.fulfill({json: {data: exploreFixture()}}));
  await page.route("**/v1/context:assemble", async route => {
    const request = route.request();
    server.assembles.push({url: request.url(), body: request.postDataJSON() as Record<string, unknown>});
    if (server.fail) {
      return route.fulfill({status: server.fail.status, contentType: "application/json",
        body: JSON.stringify({error: {code: server.fail.code, message: server.fail.message,
          retryable: false}})});
    }
    return route.fulfill({json: {data: server.packet}});
  });
}

test.describe("decision surfaces (isolated harness)", () => {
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

  for (const width of [1280, 390]) {
    test(`context explanation posts one bounded request and renders reasons at ${width}`, async ({page}, info) => {
      const errors = trackErrors(page);
      await page.setViewportSize({width, height: width === 390 ? 844 : 900});
      const server = {assembles: [] as AssembleCall[], packet: packetFixture(), fail: null};
      const writes: string[] = [];
      page.on("request", request => {
        if (request.method() === "GET" || request.method() === "HEAD") return;
        const url = new URL(request.url());
        writes.push(request.method() + " " + url.pathname);
      });
      await stubContextExplorer(page, server);
      await page.goto(CONTEXT_HARNESS);
      await expect(page.getByTestId("context-decision-panel")).toBeVisible();
      const explain = page.getByRole("button", {name: "Explain context selection"});
      await expect(explain).toBeDisabled();
      await expect(page.getByLabel("Context assembly agent")).toHaveValue("agent_explorer");
      await expect(page.getByTestId("context-decision-panel"))
        .toContainText("does not start work or change state");

      await page.getByTestId("context-explorer-query").fill("quasar lattice");
      await expect(explain).toBeEnabled();
      expect(server.assembles).toEqual([]);
      await explain.click();

      await expect(page.getByTestId("context-decision-item")).toHaveCount(3);
      expect(server.assembles).toHaveLength(1);
      expect(server.assembles[0].url).toContain("/v1/context:assemble");
      expect(server.assembles[0].body).toEqual({
        project_id: "proj-1",
        agent_selector: {agent_ids: ["agent_explorer"]},
        query: "quasar lattice",
        token_budget: 2000,
        include: ["tasks", "work_claims", "board", "memory", "artifacts", "graph"],
      });

      const first = page.locator('[data-testid="context-decision-item"]').nth(0);
      await expect(first).toContainText("memory_1");
      await expect(first).toContainText("pinned memory");
      await expect(first).toHaveAttribute("data-reason", "pinned_memory");
      const second = page.locator('[data-testid="context-decision-item"]').nth(1);
      await expect(second).toContainText("baseline kept");
      await expect(second).toHaveAttribute("data-reason", "baseline_kept");
      const third = page.locator('[data-testid="context-decision-item"]').nth(2);
      await expect(third).toContainText("baseline");
      await expect(third).toHaveAttribute("data-reason", "baseline");

      const meta = page.getByTestId("context-decision-meta");
      await expect(meta).toHaveAttribute("data-applied", "true");
      await expect(meta).toContainText("applied");
      await expect(meta).toContainText("mode: advisory");
      await expect(meta).toContainText("profile: laya-local");
      await expect(meta).toContainText("skipped: none");
      await expect(meta).toContainText("evaluated: 3");
      await expect(meta).toContainText("mandatory/control items are never");
      await expect(page.getByTestId("context-decision-omitted")).toContainText("omitted: 2");
      await expect(page.getByTestId("context-decision-omitted")).toContainText("memory: 1, graph: 1");
      await expect(page.getByTestId("context-decision-tokens"))
        .toContainText("tokens 1200 / 2000 (remaining 800)");
      await expect(page.getByTestId("context-decision-truncated")).toBeVisible();
      await expect(page.getByTestId("context-decision-warnings"))
        .toContainText("decision timeout; baseline order kept");
      await expect(page.getByTestId("context-decision-baseline")).toHaveCount(0);

      // Only the explicit assemble POST left the page; no state-changing write.
      expect(writes).toEqual(["POST /v1/context:assemble"]);
      expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0);
      await page.screenshot({path: info.outputPath(`context-explain-${width}.png`)});
      expect(errors).toEqual([]);
    });
  }

  test("agent selector controls the assembly agent", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    const server = {assembles: [] as AssembleCall[], packet: packetFixture(), fail: null};
    await stubContextExplorer(page, server);
    await page.goto(CONTEXT_HARNESS);
    const select = page.getByLabel("Context assembly agent");
    await expect(select.locator("option")).toHaveText(["Explorer", "Reviewer"]);
    await select.selectOption("agent_reviewer");
    await page.getByTestId("context-explorer-query").fill("quasar");
    await page.getByRole("button", {name: "Explain context selection"}).click();
    await expect(page.getByTestId("context-decision-result")).toBeVisible();
    expect(server.assembles[0].body.agent_selector).toEqual({agent_ids: ["agent_reviewer"]});
  });

  test("packet without selection.decision reports baseline honestly", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    const server = {assembles: [] as AssembleCall[], packet: baselinePacketFixture(), fail: null};
    await stubContextExplorer(page, server);
    await page.goto(CONTEXT_HARNESS);
    await page.getByTestId("context-explorer-query").fill("quasar");
    await page.getByRole("button", {name: "Explain context selection"}).click();
    await expect(page.getByTestId("context-decision-baseline"))
      .toContainText("No decision rerank metadata in this packet (context strategy off, shadow-only, or baseline).");
    await expect(page.getByTestId("context-decision-meta")).toHaveCount(0);
    await expect(page.getByTestId("context-decision-item")).toHaveCount(1);
    await expect(page.getByTestId("context-decision-item").first()).toContainText("baseline");
    await expect(page.getByTestId("context-decision-omitted")).toContainText("omitted: 0");
    await expect(page.getByTestId("context-decision-truncated")).toHaveCount(0);
  });

  test("422 token_budget_too_small and 503 render friendly errors", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    const server = {
      assembles: [] as AssembleCall[], packet: packetFixture(),
      fail: {status: 422, code: "token_budget_too_small", message: "token budget too small"} as
        {status: number; code: string; message: string} | null,
    };
    await stubContextExplorer(page, server);
    await page.goto(CONTEXT_HARNESS);
    await page.getByTestId("context-explorer-query").fill("quasar");
    const explain = page.getByRole("button", {name: "Explain context selection"});
    await explain.click();
    await expect(page.getByTestId("context-decision-error"))
      .toContainText("The context token budget is too small to assemble this packet.");
    await expect(page.getByTestId("context-decision-result")).toHaveCount(0);

    server.fail = {status: 503, code: "unavailable", message: "overloaded"};
    await explain.click();
    await expect(page.getByTestId("context-decision-error"))
      .toContainText("Context assembly is temporarily unavailable.");
    await expect(page.locator('[data-testid="context-decision-panel"] [role="alert"]')).toHaveCount(1);
  });

  test("non-admin roles never see or call the context explanation panel", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    for (const role of ["human", "observer", "agent"]) {
      const server = {assembles: [] as AssembleCall[], packet: packetFixture(), fail: null};
      await stubContextExplorer(page, server);
      await page.goto(CONTEXT_HARNESS + "?role=" + role);
      await expect(page.getByTestId("context-explorer-query")).toBeVisible();
      await expect(page.getByTestId("context-decision-panel")).toHaveCount(0);
      await expect(page.getByRole("button", {name: "Explain context selection"})).toHaveCount(0);
      await page.getByTestId("context-explorer-query").fill("quasar");
      await page.getByRole("button", {name: "Explore"}).click();
      await expect(page.getByTestId("context-explorer-status")).toBeVisible();
      expect(server.assembles).toEqual([]);
    }
  });

  test("missing packet counts and ranks show unknown rather than invented zeros", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    const sparse = {items: [{resource_id: "task_sparse", kind: "task", category: "tasks"}],
      selection: {decision: {strategy: "context", applied: false, mode: "advisory",
        profile: "laya-local", skipped: "no_recommendations"}},
      warnings: []} as unknown as ContextPacketStub;
    const server = {assembles: [] as AssembleCall[], packet: sparse, fail: null};
    await stubContextExplorer(page, server);
    await page.goto(CONTEXT_HARNESS);
    await page.getByTestId("context-explorer-query").fill("quasar");
    await page.getByRole("button", {name: "Explain context selection"}).click();
    await expect(page.getByTestId("context-decision-tokens"))
      .toHaveText("tokens unknown / unknown (remaining unknown)");
    await expect(page.getByTestId("context-decision-omitted")).toHaveText("omitted: unknown");
    await expect(page.getByTestId("context-decision-item")).toContainText("rank unknown");
    await expect(page.getByTestId("context-decision-item")).not.toContainText("rank 1");
  });

  test("a late explanation response is dropped after the query changes", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    let calls = 0;
    let completed = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(/\/v1\/projects\/[^/]+\/context-explore:status/,
      route => route.fulfill({json: {data: statusFixture()}}));
    await page.route(/\/v1\/projects\/[^/]+\/context-explore$/,
      route => route.fulfill({json: {data: exploreFixture()}}));
    await page.route("**/v1/context:assemble", async route => {
      calls += 1;
      const index = calls;
      const body = route.request().postDataJSON() as {query: string};
      if (index === 1) await gate;
      const packet = baselinePacketFixture();
      packet.items = [{resource_id: `item_${body.query.replace(/\s+/g, "_")}`, kind: "task",
        category: "tasks", rank: 1}];
      await route.fulfill({json: {data: packet}});
      completed += 1;
    });
    await page.goto(CONTEXT_HARNESS);
    const query = page.getByTestId("context-explorer-query");
    const explain = page.getByRole("button", {name: "Explain context selection"});
    await query.fill("first query");
    await explain.click();
    await query.fill("second query");
    await expect(explain).toBeEnabled();
    await explain.click();
    await expect.poll(() => calls).toBe(2);
    release();
    await expect.poll(() => completed).toBe(2);
    await expect(page.getByTestId("context-decision-item")).toHaveCount(1);
    await expect(page.getByTestId("context-decision-item").first())
      .toContainText("item_second_query");
    expect(calls).toBe(2);
  });

  /* -------------------------------------------------------------------------
   * Part 2: taskboard card advice
   * ------------------------------------------------------------------------- */

  test("taskboard card advice: admin gating, strategy evaluation, duplicates and reset", async ({page}) => {
    const errors = trackErrors(page);
    await page.setViewportSize({width: 1280, height: 900});
    const server = boardServer();
    await stubBoard(page, server);

    // Default harness role is human: selecting a card shows no advisory tools.
    await page.goto(BOARD_HARNESS);
    await page.locator('[data-testid="tb-card"][data-task="t1"] .tb-card-main').click();
    await expect(page.getByTestId("tb-detail")).toBeVisible();
    await expect(page.getByTestId("taskboard-decision-advice")).toHaveCount(0);
    await expect(page.getByLabel("Card decision strategy")).toHaveCount(0);

    // Admin role exposes the strategy and duplicate advisory tools in the detail pane.
    await page.goto(BOARD_HARNESS + "?role=admin");
    await page.locator('[data-testid="tb-card"][data-task="t1"] .tb-card-main').click();
    const advice = page.getByTestId("taskboard-decision-advice");
    await expect(advice).toBeVisible();
    await expect(advice).toContainText("Advisory only; card not changed.");
    const strategy = page.getByLabel("Card decision strategy");
    await expect(strategy).toHaveValue("complexity");
    await expect(strategy.locator("option")).toHaveText(["complexity", "priority", "decomposition"]);
    await expect(advice.getByRole("button", {name: "Suggest for card"})).toBeVisible();
    await expect(advice.getByRole("button", {name: "Find duplicate cards"})).toBeVisible();

    // Strategy evaluation posts the taskboard_task source and shows the generic result.
    await strategy.selectOption("priority");
    await advice.getByRole("button", {name: "Suggest for card"}).click();
    const adviceResult = advice.locator(".da-advice").first().locator(".da-result");
    await expect(adviceResult).toContainText("recommended");
    await expect(adviceResult).toContainText("Suggestion: high");
    await expect(adviceResult).toContainText("Advisory model suggestion, not execution evidence.");
    const evaluate = server.calls.find(call => call.path.endsWith("/decisions:evaluate"));
    expect(evaluate?.body).toEqual({
      strategy: "priority",
      source: {kind: "taskboard_task", id: "t1", revision: 1},
    });

    // Duplicate finder lists candidates and associates through the relation command.
    await advice.getByRole("button", {name: "Find duplicate cards"}).click();
    const candidate = advice.getByTestId("duplicate-candidate");
    await expect(candidate).toHaveCount(1);
    await expect(candidate).toContainText("Write docs");
    const duplicates = server.calls.find(call => call.path.endsWith("/decisions:duplicates"));
    expect(duplicates?.body).toEqual({
      source: {kind: "taskboard_task", id: "t1", revision: 1}, limit: 4,
    });
    const getsBefore = server.taskboardGets;
    await candidate.getByRole("button", {name: "Associate as duplicate"}).click();
    await expect(advice).toContainText("Associated: Write docs");
    const relation = server.calls.find(call => call.path.endsWith("/relations"));
    expect(relation?.body).toEqual({
      kind: "DUPLICATE_OF",
      source: {kind: "taskboard_task", id: "t1", revision: 1},
      target: {kind: "taskboard_task", id: "t2", revision: 1},
    });
    await expect.poll(() => server.taskboardGets).toBeGreaterThan(getsBefore);

    // Advisory actions never mutate the card itself.
    expect(server.calls.some(call => call.method === "PATCH" || call.method === "DELETE")).toBe(false);
    expect(server.payload.tasks.find(item => item.id === "t1")?.revision).toBe(1);

    // Switching cards resets the strategy and clears the previous result.
    await page.locator('[data-testid="tb-card"][data-task="t2"] .tb-card-main').click();
    await expect(page.getByTestId("tb-detail")).toHaveAttribute("data-task", "t2");
    await expect(page.getByLabel("Card decision strategy")).toHaveValue("complexity");
    await expect(page.getByTestId("taskboard-decision-advice").locator(".da-result")).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Suggest for card"})).toBeVisible();
    expect(errors).toEqual([]);
  });

  for (const width of [1280, 390]) {
    test(`taskboard advice fits without horizontal overflow at ${width}`, async ({page}, info) => {
      const errors = trackErrors(page);
      await page.setViewportSize({width, height: width === 390 ? 844 : 900});
      const server = boardServer();
      await stubBoard(page, server);
      await page.goto(BOARD_HARNESS + "?role=admin");
      await page.locator('[data-testid="tb-card"][data-task="t1"] .tb-card-main').click();
      const advice = page.getByTestId("taskboard-decision-advice");
      await expect(advice).toBeVisible();
      await advice.getByRole("button", {name: "Suggest for card"}).click();
      await expect(advice.locator(".da-advice").first().locator(".da-result")).toBeVisible();
      await advice.getByRole("button", {name: "Find duplicate cards"}).click();
      await expect(advice.getByTestId("duplicate-candidate")).toHaveCount(1);
      expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0);
      await page.screenshot({path: info.outputPath(`taskboard-advice-${width}.png`)});
      expect(errors).toEqual([]);
    });
  }

  /* -------------------------------------------------------------------------
   * Part 3: workfloor recipient intent hint
   * ------------------------------------------------------------------------- */

  test("workfloor shows the intent suggestion without applying the recipient before Use", async ({page}) => {
    const errors = trackErrors(page);
    await page.setViewportSize({width: 1280, height: 900});
    const floor = floorServer({agent_id: "agent-w1", status: "recommended", intent: "question",
      intent_status: {status: "model"}});
    await stubWorkfloor(page, floor);
    await page.goto(FLOOR_HARNESS + "?role=admin");
    await expect(page.locator(".station")).toHaveCount(3);
    const input = page.getByTestId("wf-dock-composer").getByLabel("Workfloor message");
    await input.fill("Can you review the login task?");
    const expand = page.getByRole("button", {name: "Expand", exact: true});
    if (await expand.isVisible()) await expand.click();
    await page.evaluate(() => {
      const store = window as unknown as {__wfPrivateDetail?: unknown; __wfOpPacket?: boolean};
      store.__wfPrivateDetail = null;
      store.__wfOpPacket = false;
      document.querySelector(".workfloor")!.addEventListener("private-decision",
        event => { store.__wfPrivateDetail = (event as CustomEvent).detail; });
      const observer = new MutationObserver(() => {
        if (document.querySelector(".fx-packet.operator")) store.__wfOpPacket = true;
      });
      observer.observe(document.body, {childList: true, subtree: true});
    });
    await page.getByRole("button", {name: "Suggest recipient"}).click();
    await expect(page.getByTestId("wf-suggest-intent")).toHaveText("Intent suggestion: question");
    await expect(page.getByRole("button", {name: "Use Ada"})).toBeVisible();
    // Nothing was applied or sent before the explicit Use click.
    await expect(page.getByLabel("Recipient", {exact: true})).toHaveValue("");
    expect(floor.posts).toHaveLength(0);
    expect(await page.evaluate(() => (window as unknown as {__wfOpPacket?: boolean}).__wfOpPacket)).toBe(false);
    expect(await page.evaluate(() => (window as unknown as {__wfPrivateDetail?: unknown}).__wfPrivateDetail))
      .toEqual({agent_id: "agent-w1", status: "recommended"});
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => (window as unknown as {__wfOpPacket?: boolean}).__wfOpPacket)).toBe(false);

    await page.getByRole("button", {name: "Use Ada"}).click();
    await expect(page.getByLabel("Recipient", {exact: true})).toHaveValue("agent-w1");
    expect(floor.posts).toHaveLength(0);
    await input.press("Enter");
    await expect.poll(() => floor.posts.length).toBe(1);
    expect(floor.posts[0]).toEqual({to: "agent-w1", text: "Can you review the login task?"});
    expect(errors).toEqual([]);
  });

  test("workfloor shows Intent: unknown when the model returns no intent", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    const floor = floorServer({agent_id: "agent-w2", status: "recommended", intent: null,
      intent_status: {status: "abstained"}});
    await stubWorkfloor(page, floor);
    await page.goto(FLOOR_HARNESS + "?role=admin");
    await expect(page.locator(".station")).toHaveCount(3);
    const input = page.getByTestId("wf-dock-composer").getByLabel("Workfloor message");
    await input.fill("Ping the reviewer");
    const expand = page.getByRole("button", {name: "Expand", exact: true});
    if (await expand.isVisible()) await expand.click();
    await page.getByRole("button", {name: "Suggest recipient"}).click();
    await expect(page.getByTestId("wf-suggest-intent")).toHaveText("Intent: unknown");
    await expect(page.getByRole("button", {name: "Use Bram"})).toBeVisible();
    expect(floor.posts).toHaveLength(0);
    // Editing the draft still clears the pending suggestion as before.
    await input.fill("Ping the reviewer now");
    await expect(page.getByTestId("wf-suggest-intent")).toHaveCount(0);
    await expect(page.getByRole("button", {name: "Suggest recipient"})).toBeVisible();
  });

  for (const width of [1280, 390]) {
    test(`workfloor intent hint fits without horizontal overflow at ${width}`, async ({page}, info) => {
      const errors = trackErrors(page);
      await page.setViewportSize({width, height: width === 390 ? 844 : 900});
      const floor = floorServer({agent_id: "agent-w1", status: "recommended", intent: "ask_review"});
      await stubWorkfloor(page, floor);
      await page.goto(FLOOR_HARNESS + "?role=admin");
      await expect(page.locator(".station")).toHaveCount(3);
      const input = page.getByTestId("wf-dock-composer").getByLabel("Workfloor message");
      await input.fill("Please look at the payment bug");
      const expand = page.getByRole("button", {name: "Expand", exact: true});
      if (await expand.isVisible()) await expand.click();
      const suggest = page.getByRole("button", {name: "Suggest recipient"});
      await expect(suggest).toBeVisible();
      await suggest.click();
      const intent = page.getByTestId("wf-suggest-intent");
      await expect(intent).toHaveText("Intent suggestion: ask review");
      const use = page.getByRole("button", {name: "Use Ada"});
      await expect(use).toBeVisible();
      const fits = (locator: Locator) => locator.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return rect.left >= -1 && rect.right <= innerWidth + 1;
      });
      expect(await fits(use)).toBe(true);
      expect(await fits(intent)).toBe(true);
      expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0);
      const filtersOverflow = await page.locator(".wf-console-dock .wf-filters")
        .evaluate(el => el.scrollWidth - el.clientWidth);
      expect(filtersOverflow).toBeLessThanOrEqual(1);
      await page.screenshot({path: info.outputPath(`workfloor-intent-${width}.png`)});
      await use.click();
      await expect(page.getByLabel("Recipient", {exact: true})).toHaveValue("agent-w1");
      expect(await noHorizontalOverflow(page)).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    });
  }
});

/* ---------------------------------------------------------------------------
 * Taskboard stubs
 * ------------------------------------------------------------------------- */

const COLUMNS = [
  {id: "backlog", title: "Backlog"}, {id: "todo", title: "To do"},
  {id: "in_progress", title: "In progress"}, {id: "review", title: "Review"},
  {id: "done", title: "Done"},
];

function boardTask(over: Partial<TaskboardTask> = {}): TaskboardTask {
  return {
    id: "t1", project_id: "proj-1", title: "Ship login", description: "Wire the form",
    column: "backlog", position: 0, priority: "medium", labels: [], assignee_id: null,
    due_date: null, revision: 1, created_at: "2026-12-17T10:00:00Z", ...over,
  };
}

function boardFixture(): TaskboardPayload {
  const tasks = [
    boardTask({id: "t1", title: "Ship login", column: "backlog", position: 0, priority: "high"}),
    boardTask({id: "t2", title: "Write docs", column: "todo", position: 0, priority: "low"}),
  ];
  const counts: Record<string, number> = Object.fromEntries(COLUMNS.map(column => [column.id, 0]));
  for (const item of tasks) counts[item.column] = (counts[item.column] ?? 0) + 1;
  return {
    project_id: "proj-1", columns: COLUMNS, tasks, counts,
    agents: [{id: "agent-1", display_name: "Ada", zone: "Build"}],
    limits: {tasks: 1000}, truncated: false, generated_at: 1_700_000_000,
    snapshot_cursor: "a".repeat(64),
  };
}

type BoardCall = {method: string; path: string; body: unknown};
type BoardServer = {calls: BoardCall[]; payload: TaskboardPayload; taskboardGets: number};

function boardServer(): BoardServer {
  return {calls: [], payload: boardFixture(), taskboardGets: 0};
}

async function stubBoard(page: Page, server: BoardServer) {
  await page.route("**/v1/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/v1\//, "");
    let body: unknown = null;
    try { body = request.postDataJSON(); } catch { body = null; }
    server.calls.push({method: request.method(), path, body});
    const reply = (data: unknown) => route.fulfill({json: {data}});
    const reject = (status: number, code: string) =>
      route.fulfill({status, json: {error: {code, message: code, retryable: false}}});

    if (request.method() === "GET" && /^projects\/[^/]+\/taskboard$/.test(path)) {
      server.taskboardGets += 1;
      return reply(server.payload);
    }
    if (request.method() === "POST" && /^projects\/[^/]+\/decisions:evaluate$/.test(path)) {
      const payload = body as {strategy?: string};
      return reply({id: "dec-eval-1", strategy: payload.strategy ?? "complexity", mode: "advisory",
        status: "recommended", recommendation: "high", confidence: 0.8,
        reason: "clear_signal", profile: "laya-local", latency_ms: 12});
    }
    if (request.method() === "POST" && /^projects\/[^/]+\/decisions:duplicates$/.test(path)) {
      return reply({advisory_only: true, note: "advisory", candidates: [
        {candidate: {kind: "taskboard_task", id: "t2", revision: 1, title: "Write docs"},
          decision: {id: "dec-dup-1", strategy: "duplicate", mode: "advisory",
            status: "recommended", recommendation: "duplicate", confidence: 0.9}},
      ]});
    }
    if (request.method() === "POST" && /^projects\/[^/]+\/relations$/.test(path)) {
      return reply({created: true});
    }
    return reject(404, "not_found");
  });
}

/* ---------------------------------------------------------------------------
 * Workfloor stubs
 * ------------------------------------------------------------------------- */

function floorAgent(over: Partial<StudioAgent> & {id: string; display_name: string}): StudioAgent {
  return {
    base_color_token: "blue", effective_role: "worker", description: null,
    status: "idle", presence: "online", run_id: null, run_status: null,
    current_task: null, tasks: [], summary: null, summary_origin: null,
    tools: [], current_tool: null, recent_edits: [], recent_activity: null,
    screenshots: [], ...over,
  };
}

function floorSnapshot(): StudioSnapshot {
  const agents = [
    floorAgent({id: "agent-nexus", display_name: "Nexus", effective_role: "nexus",
      zone: "Coordination", base_color_token: "violet", status: "active", presence: "online"}),
    floorAgent({id: "agent-w1", display_name: "Ada", zone: "Build", base_color_token: "blue",
      status: "active", presence: "online"}),
    floorAgent({id: "agent-w2", display_name: "Bram", zone: "Review", base_color_token: "teal",
      status: "idle", presence: "online"}),
  ];
  return {
    project_id: "proj-1",
    generated_at: Math.floor(Date.now() / 1000),
    scope: "project", authority: "server", presence_basis: "heartbeat_last_seen_at",
    presence_thresholds_seconds: {online_within: 60, stale_within: 300},
    limits: {agents: 200, assignments: 200, activity: 50, edits: 50},
    truncated: {agents: false, assignments: false, activity: false, edits: false},
    counts: {agents: agents.length, online_agents: agents.length, active_runs: 0,
      assignments: 0, tasks_by_status: {}},
    agents, assignments: [], recent_activity: [], recent_edits: [], recent_screenshots: [],
    preview: {mode: "operator_configured", authority: "client",
      note: "Preview URLs are configured in this browser and never sent to the server."},
    honesty: {}, snapshot_cursor: "cursor-1",
  };
}

type FloorPost = {to: string | null; text: string};
type RecipientStub = {agent_id: string; status: string; intent?: string | null;
  intent_status?: {status: string; reason?: string}};
type FloorServer = {recipient: RecipientStub; posts: FloorPost[]};

function floorServer(recipient: RecipientStub): FloorServer {
  return {recipient, posts: []};
}

async function stubWorkfloor(page: Page, server: FloorServer) {
  await page.route("**/v1/projects/*/agent-studio*", route =>
    route.fulfill({json: {data: floorSnapshot()}}));
  await page.route("**/v1/projects/*/workfloor-state-history*", route =>
    route.fulfill({json: {data: {project_id: "proj-1",
      generated_at: Math.floor(Date.now() / 1000), states: []}}}));
  await page.route("**/v1/agents?*", route => route.fulfill({json: {data: []}}));
  await page.route("**/v1/projects/*/mention-options*", route =>
    route.fulfill({json: {data: []}}));
  await page.route("**/v1/projects/*/decisions:events*", route =>
    route.fulfill({json: {data: {cursor: 0, events: []}}}));
  await page.route("**/v1/projects/*/decisions:recipient", route =>
    route.fulfill({json: {data: server.recipient}}));
  await page.route("**/v1/projects/*/workfloor-messages*", async route => {
    const request = route.request();
    if (request.method() === "POST") {
      const body = JSON.parse(request.postData() ?? "{}") as {to?: string | null; text?: string};
      const posted: FloorPost = {to: body.to ?? null, text: body.text ?? ""};
      server.posts.push(posted);
      return route.fulfill({json: {data: {
        id: "wfmsg-post-1", seq: 900, kind: "operator", from: "operator",
        to: posted.to, text: posted.text, created_at: new Date().toISOString(),
      }}});
    }
    return route.fulfill({json: {data: {items: [], cursor: null}}});
  });
}
