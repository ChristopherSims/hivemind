import {expect, test, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import type {StudioAgent, StudioSnapshot} from "../src/agent-studio";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5217;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/workfloor.html`;
const STUDIO_ROUTE = "**/v1/projects/*/agent-studio*";
const HISTORY_ROUTE = "**/v1/projects/*/workfloor-state-history*";
const STATE_ORDER = ["working", "attention", "idle", "offline", "unknown"];

let harness: ChildProcess | null = null;

function studioAgent(over: Partial<StudioAgent> & {id: string; display_name: string}): StudioAgent {
  return {
    base_color_token: "blue", effective_role: "worker", description: null,
    status: "idle", presence: "online", run_id: null, run_status: null,
    current_task: null, tasks: [], summary: null, summary_origin: null,
    tools: [], current_tool: null, recent_edits: [], recent_activity: null,
    screenshots: [], ...over,
  };
}

/** 12 agents in 4 zoned rooms: working 4, attention 2, idle 2, offline 2, unknown 2. */
function studioAgents(): StudioAgent[] {
  return [
    // Coordination: the nexus plus one idle worker (2).
    studioAgent({id: "agent-nexus", display_name: "Nexus", effective_role: "nexus",
      zone: "Coordination", base_color_token: "violet", status: "active", presence: "online",
      run_id: "run-x", run_status: "running",
      current_task: {id: "task-nexus", title: "Coordinate fleet", status: "running",
        progress: null, summary: null}}),
    // Build: 3 working.
    studioAgent({id: "agent-w1", display_name: "Ada", zone: "Build", base_color_token: "blue",
      status: "active", presence: "online", run_id: "run-x", run_status: "running",
      current_task: {id: "task-w1", title: "Token rotation", status: "running",
        progress: 40, summary: null},
      current_tool: {name: "pytest", state: "active"}}),
    studioAgent({id: "agent-w2", display_name: "Bram", zone: "Build", base_color_token: "teal",
      status: "active", presence: "online", run_id: "run-x", run_status: "running",
      current_task: {id: "task-w2", title: "Patch router", status: "running",
        progress: null, summary: null},
      current_tool: {name: "read_file", state: "active"}}),
    studioAgent({id: "agent-w3", display_name: "Cleo", zone: "Build", base_color_token: "green",
      status: "active", presence: "online", run_id: "run-x", run_status: "running",
      summary: "Watching CI"}),
    // Review: 2 attention -- a failed status and a live run with a stale heartbeat.
    studioAgent({id: "agent-a1", display_name: "Dax", zone: "Review", base_color_token: "coral",
      status: "failed", presence: "offline", run_id: "run-fail", run_status: "failed"}),
    studioAgent({id: "agent-a2", display_name: "Elin", zone: "Review", base_color_token: "magenta",
      status: "active", presence: "stale", run_id: "run-x", run_status: "running",
      current_task: {id: "task-a2", title: "Migrate schema", status: "running",
        progress: null, summary: null}}),
    // Coordination + Review: 2 idle (no run, online heartbeat).
    studioAgent({id: "agent-i1", display_name: "Fay", zone: "Coordination", base_color_token: "blue",
      status: "idle", presence: "online"}),
    studioAgent({id: "agent-i2", display_name: "Gus", zone: "Review", base_color_token: "teal",
      status: "idle", presence: "online"}),
    // Research: 2 offline.
    studioAgent({id: "agent-o1", display_name: "Hana", zone: "Research", base_color_token: "violet",
      status: "idle", presence: "offline"}),
    studioAgent({id: "agent-o2", display_name: "Ivo", zone: "Research", base_color_token: "green",
      status: "idle", presence: "offline"}),
    // Research: 2 with unmeasured presence.
    studioAgent({id: "agent-u1", display_name: "Jae", zone: "Research", base_color_token: "coral",
      status: "idle", presence: "unknown"}),
    studioAgent({id: "agent-u2", display_name: "Kai", zone: "Research", base_color_token: "magenta",
      status: "idle", presence: "unknown"}),
  ];
}

/** Same roster with every zone stripped, to exercise the Coordination/Studio fallback. */
function zonelessSnapshot(): StudioSnapshot {
  const base = snapshot();
  return {...base, agents: base.agents.map(agent => ({...agent, zone: null}))};
}

function snapshot(): StudioSnapshot {
  const agents = studioAgents();
  return {
    project_id: "proj-1",
    generated_at: Math.floor(Date.now() / 1000),
    scope: "project",
    authority: "server",
    presence_basis: "heartbeat_last_seen_at",
    presence_thresholds_seconds: {online_within: 60, stale_within: 300},
    limits: {agents: 200, assignments: 200, activity: 50, edits: 50},
    truncated: {agents: false, assignments: false, activity: false, edits: false},
    counts: {
      agents: agents.length,
      online_agents: agents.filter(agent => agent.presence === "online").length,
      active_runs: agents.filter(agent => agent.run_id !== null && agent.run_status === "running").length,
      assignments: 0,
      tasks_by_status: {},
    },
    agents,
    assignments: [],
    recent_activity: [],
    recent_edits: [],
    recent_screenshots: [],
    preview: {mode: "operator_configured", authority: "client",
      note: "Preview URLs are configured in this browser and never sent to the server."},
    honesty: {},
    snapshot_cursor: "cursor-1",
  };
}

function historyRows() {
  const now = Math.floor(Date.now() / 1000);
  return [
    {agent_id: "agent-w1", state: "working", reason: "run_running", run_id: "run-x",
      run_status: "running", presence: "online", task_id: "task-w1", progress: 40,
      observed_at: now - 120},
    {agent_id: "agent-i1", state: "idle", reason: "heartbeat_online", run_id: null,
      run_status: null, presence: "online", task_id: null, progress: null,
      observed_at: now - 3600},
  ];
}

async function stub(page: Page, body: unknown = snapshot()) {
  await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({data: body}),
  }));
  await page.route(HISTORY_ROUTE, (route: Route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({data: {
      project_id: "proj-1",
      generated_at: Math.floor(Date.now() / 1000),
      states: historyRows(),
    }}),
  }));
}

async function openHarness(page: Page, {width = 1280, height = 900} = {}) {
  await page.setViewportSize({width, height});
  await stub(page);
  await page.goto(HARNESS);
  await expect(page.locator(".workfloor")).toBeVisible();
  await expect(page.locator(".wf-card")).toHaveCount(12);
}

test.describe("workfloor (isolated harness)", () => {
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

  test("renders state counts, four zoned rooms, and no legacy state bars", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page);
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toBeVisible();
    await expect(page.locator(".wf-card")).toHaveCount(12);
    await expect(page.locator(".wf-live")).toHaveAttribute("data-on", "true");

    for (const [state, count] of [["working", "4"], ["attention", "2"], ["idle", "2"],
      ["offline", "2"], ["unknown", "2"]]) {
      await expect(page.locator(`.wf-count[data-filter="${state}"] b`)).toHaveText(count);
    }
    await expect(page.locator(".wf-total b")).toHaveText("12");
    await expect(page.locator(".wf-total")).toContainText("4 rooms");
    // Rooms render in the known zone order with their agent counts.
    const rooms = page.locator(".wf-room");
    await expect(rooms).toHaveCount(4);
    for (const [index, name, count] of [[0, "Build", "3"], [1, "Coordination", "2"],
      [2, "Review", "3"], [3, "Research", "4"]] as const) {
      await expect(rooms.nth(index)).toHaveAttribute("data-zone", name);
      await expect(rooms.nth(index).locator(".wf-room-head h2")).toHaveText(name);
      await expect(rooms.nth(index).locator(".wf-rsub")).toContainText(`${count} agents`);
      await expect(rooms.nth(index).locator(".wf-card")).toHaveCount(Number(count));
    }
    await expect(page.locator('.wf-room[data-zone="Studio"]')).toHaveCount(0);
    // Room heads carry their own summary; a segmented state bar would duplicate the strip.
    await expect(page.locator(".wf-room-head .segbar")).toHaveCount(0);
    await expect(page.locator(".segbar")).toHaveCount(0);
  });

  test("cards are state-sorted inside every room, Build first", async ({page}) => {
    await openHarness(page);

    const rooms = page.locator(".wf-room");
    await expect(rooms).toHaveCount(4);
    await expect(rooms.nth(0)).toHaveAttribute("data-zone", "Build");
    await expect(page.locator('.wf-room[data-zone="Build"] .wf-card').first())
      .toHaveAttribute("data-state", "working");

    // Cards stay grouped in their own room.
    for (const [zone, ids] of [
      ["Build", ["agent-w1", "agent-w2", "agent-w3"]],
      ["Coordination", ["agent-nexus", "agent-i1"]],
      ["Review", ["agent-a1", "agent-a2", "agent-i2"]],
      ["Research", ["agent-o1", "agent-o2", "agent-u1", "agent-u2"]],
    ] as const) {
      const roomIds = await page.locator(`.wf-room[data-zone="${zone}"] .wf-card`)
        .evaluateAll(cards => cards.map(card => card.getAttribute("data-id") ?? ""));
      expect([...roomIds].sort()).toEqual([...ids].sort());
    }

    const roomCount = await rooms.count();
    for (let room = 0; room < roomCount; room += 1) {
      const states = await rooms.nth(room).locator(".wf-card")
        .evaluateAll(cards => cards.map(card => card.getAttribute("data-state") ?? ""));
      expect(states.length).toBeGreaterThan(0);
      for (let index = 1; index < states.length; index += 1) {
        expect(STATE_ORDER.indexOf(states[index]))
          .toBeGreaterThanOrEqual(STATE_ORDER.indexOf(states[index - 1]));
      }
    }
  });

  test("a zoneless roster still falls back to Coordination and Studio rooms", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page, zonelessSnapshot());
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toBeVisible();
    await expect(page.locator(".wf-card")).toHaveCount(12);
    await expect(page.locator(".wf-total")).toContainText("2 rooms");

    const rooms = page.locator(".wf-room");
    await expect(rooms).toHaveCount(2);
    await expect(rooms.nth(0)).toHaveAttribute("data-zone", "Coordination");
    await expect(rooms.nth(0).locator(".wf-card")).toHaveCount(1);
    await expect(rooms.nth(0).locator(".wf-card")).toHaveAttribute("data-id", "agent-nexus");
    await expect(rooms.nth(1)).toHaveAttribute("data-zone", "Studio");
    await expect(rooms.nth(1).locator(".wf-card")).toHaveCount(11);
  });

  test("progress is never invented: unknown draws no arc, 40% draws one", async ({page}) => {
    await openHarness(page);

    const unknown = page.locator('.wf-card[data-id="agent-nexus"]');
    await expect(unknown.locator(".wf-ring-arc")).toHaveCount(0);
    await expect(unknown).toContainText("Progress unknown");

    const known = page.locator('.wf-card[data-id="agent-w1"]');
    await expect(known.locator(".wf-ring-arc")).toHaveCount(1);
    await expect(known.locator(".wf-ring-text")).toContainText("40%");
  });

  test("attention chips and cards open the agent", async ({page}) => {
    await openHarness(page);

    await expect(page.locator(".wf-attn-chip")).toHaveCount(2);
    const chip = page.locator(".wf-attn-chip").first();
    const chipId = await chip.getAttribute("data-id");
    expect(chipId).toBeTruthy();
    await chip.click();
    await expect(page.getByTestId("harness-opened-agent")).toHaveText(chipId!);

    const card = page.locator(".wf-card").first();
    const cardId = await card.getAttribute("data-id");
    expect(cardId).toBeTruthy();
    await card.click();
    await expect(page.getByTestId("harness-opened-agent")).toHaveText(cardId!);
  });

  test("filtering by a count dims every non-matching card and toggles back", async ({page}) => {
    await openHarness(page);

    const attention = page.locator('.wf-count[data-filter="attention"]');
    await attention.click();
    await expect(page.locator(".wf-card.wf-dim")).toHaveCount(10);
    await attention.click();
    await expect(page.locator(".wf-card.wf-dim")).toHaveCount(0);
  });

  test("theme switches, persists in localStorage, survives reload, and reverts", async ({page}) => {
    await openHarness(page);

    const root = page.locator(".workfloor");
    await expect(root).toHaveAttribute("data-wf-theme", "studio");
    await page.locator(".wf-theme button", {hasText: "Neon"}).click();
    await expect(root).toHaveAttribute("data-wf-theme", "neon");
    expect(await page.evaluate(() => localStorage.getItem("hivemind.workfloor.theme"))).toBe("neon");

    await page.reload();
    await expect(page.locator(".workfloor")).toBeVisible();
    await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");

    await page.locator(".wf-theme button", {hasText: "Studio"}).click();
    await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "studio");
  });

  test("neither theme overflows the document at desktop or phone width", async ({page}) => {
    await openHarness(page);
    await page.evaluate(async () => { await document.fonts?.ready; });

    for (const width of [1280, 390]) {
      await page.setViewportSize({width, height: 900});
      for (const [label, theme] of [["Studio", "studio"], ["Neon", "neon"]] as const) {
        await page.locator(".wf-theme button", {hasText: label}).click();
        await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", theme);
        const overflow = await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
      }
    }
  });

  test("reduced motion turns the live indicator animation off", async ({page}) => {
    await page.emulateMedia({reducedMotion: "reduce"});
    await openHarness(page);

    const dot = page.locator(".workfloor .wf-live i").first();
    await expect(dot).toBeAttached();
    expect(await dot.evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  });

  test("a failed read shows the error alert and a refresh recovers", async ({page}) => {
    await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
      status: 500, contentType: "application/json",
      body: JSON.stringify({error: {message: "boom"}}),
    }));
    await page.goto(HARNESS);

    const alert = page.locator(".workfloor .wf-error");
    await expect(alert).toBeVisible();
    await expect(alert).toHaveAttribute("role", "alert");
    await expect(alert).toContainText("boom");
    await expect(page.locator(".wf-card")).toHaveCount(0);
    await expect(page.locator(".wf-live")).toHaveAttribute("data-on", "false");

    await page.unroute(STUDIO_ROUTE);
    await stub(page);
    await page.getByTestId("harness-refresh").click();
    await expect(page.locator(".wf-card")).toHaveCount(12);
  });

  test("an empty roster shows the empty state and keeps the theme toggle", async ({page}) => {
    const empty = {
      ...snapshot(), agents: [],
      counts: {agents: 0, online_agents: 0, active_runs: 0, assignments: 0, tasks_by_status: {}},
    };
    await stub(page, empty);
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor .wf-empty")).toBeVisible();
    await expect(page.locator(".wf-card")).toHaveCount(0);
    await expect(page.locator(".wf-theme button")).toHaveCount(2);
  });

  test("history renders 'in state since' only for agents present in the history", async ({page}) => {
    await openHarness(page);

    const working = page.locator('.wf-card[data-id="agent-w1"] .wf-since');
    await expect(working).toHaveCount(1);
    await expect(working).toContainText("in state since");
    await expect(working).toContainText(/[12]m ago/);

    const idle = page.locator('.wf-card[data-id="agent-i1"] .wf-since');
    await expect(idle).toContainText(/1h ago/);

    // An agent absent from history shows no third line.
    await expect(page.locator('.wf-card[data-id="agent-o1"] .wf-since')).toHaveCount(0);
  });

  test("a failed history read is silent: cards still render without '.wf-since'", async ({page}) => {
    await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify({data: snapshot()}),
    }));
    await page.route(HISTORY_ROUTE, (route: Route) => route.fulfill({
      status: 500, contentType: "application/json",
      body: JSON.stringify({error: {message: "history boom"}}),
    }));
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toBeVisible();
    await expect(page.locator(".wf-card")).toHaveCount(12);
    await expect(page.locator(".wf-since")).toHaveCount(0);
    await expect(page.locator(".workfloor .wf-error")).toHaveCount(0);
  });

  test("the neon HUD filters like the studio strip, styles its title, and All clears the filter",
    async ({page}) => {
      await openHarness(page);
      await page.locator(".wf-theme button", {hasText: "Neon"}).click();
      await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
      await expect(page.locator(".wf-neon")).toBeVisible();

      const title = page.locator(".wf-neon .hud h1");
      await expect(title).toHaveText("HIVEMIND / WORKFLOOR");
      const titleFont = await title.evaluate(el => getComputedStyle(el).fontFamily);
      expect(titleFont).toContain("Press Start 2P");
      const hudPosition = await page.locator(".wf-neon .hud")
        .evaluate(el => getComputedStyle(el).position);
      expect(hudPosition).toBe("sticky");

      const all = page.locator('.fbtn[data-filter="all"]');
      await expect(all).toHaveAttribute("aria-pressed", "true");
      await page.locator('.fbtn[data-filter="attention"]').click();
      await expect(page.locator(".station.dim")).toHaveCount(10);
      // Both attention agents are in Review; the other three rooms have no match.
      await expect(page.locator(".room.no-match")).toHaveCount(3);
      await expect(all).toHaveAttribute("aria-pressed", "false");
      await expect(page.locator('.fbtn[data-filter="attention"]')).toHaveAttribute("aria-pressed", "true");
      // Clicking the active chip again toggles back to all.
      await page.locator('.fbtn[data-filter="attention"]').click();
      await expect(page.locator(".station.dim")).toHaveCount(0);
      await expect(page.locator(".room.no-match")).toHaveCount(0);
      await expect(all).toHaveAttribute("aria-pressed", "true");
    });

  /* -------------------------------------------------------------------------------------
   * Neon theme: DOM/CSS port of sketches/workfloor/19-p1-i2-neon.html wired to the same
   * real roster, filters, history and freshness (no mockup demo data).
   * ----------------------------------------------------------------------------------- */

  async function openNeon(page: Page, {width = 1280, height = 900} = {}) {
    await page.setViewportSize({width, height});
    await stub(page);
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toBeVisible();
    await page.locator(".wf-theme button", {hasText: "Neon"}).click();
    await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
    await expect(page.locator(".wf-neon")).toBeVisible();
    await expect(page.locator(".station")).toHaveCount(12);
  }

  async function preloadNeon(page: Page) {
    await page.addInitScript(() => {
      try { localStorage.setItem("hivemind.workfloor.theme", "neon"); } catch { /* storage blocked */ }
    });
  }

  test("neon HUD, subbar, room decor, legend and rooms come from the real roster",
    async ({page}) => {
      await openNeon(page);

      const live = page.locator(".wf-neon .live");
      await expect(live).toHaveAttribute("data-on", "true");
      await expect(live).toContainText("LIVE");
      await expect(page.locator(".wf-neon .logo svg")).toHaveCount(1);

      // Filter chips: All plus the five real states, each with its count.
      await expect(page.locator(".wf-neon .filters .fbtn")).toHaveCount(6);
      await expect(page.locator('.fbtn[data-filter="all"] .n')).toHaveText("12");
      for (const [state, count] of [["working", "4"], ["attention", "2"], ["idle", "2"],
        ["offline", "2"], ["unknown", "2"]]) {
        await expect(page.locator(`.fbtn[data-filter="${state}"] .n`)).toHaveText(count);
        await expect(page.locator(`.fbtn[data-filter="${state}"] .sw`)).toHaveCount(1);
      }

      await expect(page.locator(".wf-neon .subbar .tag")).toHaveText("STUDIO FLOOR · NEON NIGHT");
      await expect(page.locator(".wf-neon .subbar")).toContainText("4 ROOMS · 12 AGENTS · 1 SHIFT");
      await expect(page.locator(".wf-neon .subbar .hint")).toContainText("CLICK AN AGENT TO OPEN");

      const rooms = page.locator(".wf-neon .map > .room");
      await expect(rooms).toHaveCount(4);
      for (const [index, zone, label, count, colour] of [
        [0, "Build", "BUILD", "3", "#5be7ff"],
        [1, "Coordination", "COORDINATION", "2", "#f2cc8f"],
        [2, "Review", "REVIEW", "3", "#ff8ae0"],
        [3, "Research", "RESEARCH", "4", "#7ff0a8"],
      ] as const) {
        await expect(rooms.nth(index)).toHaveAttribute("data-zone", zone);
        await expect(rooms.nth(index).locator(".sign")).toContainText(label);
        await expect(rooms.nth(index).locator(".sign .sn")).toHaveText(count);
        await expect(rooms.nth(index).locator(".station")).toHaveCount(Number(count));
        // Each zone keeps its own neon tube colour.
        const neon = await rooms.nth(index).evaluate(el =>
          getComputedStyle(el).getPropertyValue("--neon").trim());
        expect(neon).toBe(colour);
      }

      // Room decor: neon tube strip pseudo-element, four windows and two plants per room.
      const strip = await rooms.nth(0).evaluate(el => getComputedStyle(el, "::before").content);
      expect(strip).not.toBe("none");
      await expect(page.locator(".room .win")).toHaveCount(16);
      await expect(page.locator(".room .win.lit")).toHaveCount(12);
      await expect(page.locator(".room .plant")).toHaveCount(8);
      await expect(page.locator(".station .pxav")).toHaveCount(12);
      await expect(page.locator(".station .pxdesk")).toHaveCount(12);
      await expect(page.locator(".station .plate")).toHaveCount(12);
      await expect(page.locator(".station .meta:not(.meta-since)")).toHaveCount(12);

      // Legend: state key incl. the real fifth Unknown state, and the freshness stamp.
      const legend = page.locator(".wf-neon .legend");
      await expect(legend.locator(".lg")).toHaveCount(5);
      await expect(legend).toContainText("STATE KEY");
      await expect(legend).toContainText("Working 4");
      await expect(legend).toContainText("Unknown 2");
      await expect(legend.locator(".stamp")).toContainText("ROOM CAM 1");
      await expect(legend.locator(".stamp")).toContainText("UPDATED");
    });

  test("neon stations are state-sorted inside each room, Build first", async ({page}) => {
    await openNeon(page);
    const rooms = page.locator(".wf-neon .room");
    await expect(rooms).toHaveCount(4);
    await expect(rooms.nth(0)).toHaveAttribute("data-zone", "Build");
    await expect(rooms.nth(0).locator(".station")).toHaveCount(3);
    await expect(rooms.nth(0).locator(".station").first()).toHaveAttribute("data-state", "working");

    const roomCount = await rooms.count();
    for (let room = 0; room < roomCount; room += 1) {
      const states = await rooms.nth(room).locator(".station")
        .evaluateAll(stations => stations.map(st => st.getAttribute("data-state") ?? ""));
      expect(states.length).toBeGreaterThan(0);
      for (let index = 1; index < states.length; index += 1) {
        expect(STATE_ORDER.indexOf(states[index]))
          .toBeGreaterThanOrEqual(STATE_ORDER.indexOf(states[index - 1]));
      }
    }
  });

  test("neon still renders a zoneless roster as Coordination and Studio", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page, zonelessSnapshot());
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toBeVisible();
    await page.locator(".wf-theme button", {hasText: "Neon"}).click();
    await expect(page.locator(".wf-neon")).toBeVisible();
    await expect(page.locator(".station")).toHaveCount(12);

    await expect(page.locator(".wf-neon .subbar")).toContainText("2 ROOMS · 12 AGENTS · 1 SHIFT");
    const rooms = page.locator(".wf-neon .map > .room");
    await expect(rooms).toHaveCount(2);
    await expect(rooms.nth(0)).toHaveAttribute("data-zone", "Coordination");
    await expect(rooms.nth(0).locator(".sign")).toContainText("COORDINATION");
    await expect(rooms.nth(0).locator(".sign .sn")).toHaveText("1");
    await expect(rooms.nth(1)).toHaveAttribute("data-zone", "Studio");
    await expect(rooms.nth(1).locator(".sign")).toContainText("STUDIO");
    await expect(rooms.nth(1).locator(".sign .sn")).toHaveText("11");
    // The two-room floor plan keeps its side-by-side layout.
    const lefts = await rooms.evaluateAll(nodes =>
      nodes.map(node => node.getBoundingClientRect().left));
    expect(lefts[1]).toBeGreaterThan(lefts[0]);
    expect(await page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });

  test("neon progress is never invented: 40% shows a bar, unknown shows no bar and no 0%",
    async ({page}) => {
      await openNeon(page);

      const known = page.locator('.station[data-id="agent-w1"]');
      await expect(known.locator(".bubble.b-work")).toBeVisible();
      await expect(known.locator(".bprog")).toHaveCount(1);
      await expect(known.locator(".pbar i")).toHaveCount(1);
      expect(await known.locator(".pbar i").evaluate(el => (el as HTMLElement).style.width)).toBe("40%");
      await expect(known.locator(".bprog")).toContainText("40%");
      await expect(known.locator(".bprog")).toContainText("self-reported");
      await expect(known).toContainText("Token rotation");

      const unknown = page.locator('.station[data-id="agent-nexus"]');
      await expect(unknown.locator(".bubble.b-work")).toBeVisible();
      await expect(unknown).toContainText("Coordinate fleet");
      await expect(unknown).toContainText("Progress unknown");
      await expect(unknown.locator(".bprog")).toHaveCount(0);
      await expect(unknown.locator(".pbar")).toHaveCount(0);
      await expect(unknown.locator(".bubble")).not.toContainText("0%");

      // Attention carries the bang icon and the task/reason text in an amber bubble.
      const attention = page.locator('.station[data-id="agent-a2"]');
      await expect(attention.locator(".bubble.b-att")).toBeVisible();
      await expect(attention.locator(".bangpx")).toHaveCount(1);
      await expect(attention.locator(".bubble")).toContainText("Migrate schema");
      const failed = page.locator('.station[data-id="agent-a1"]');
      await expect(failed.locator(".bubble.b-att")).toBeVisible();
      await expect(failed.locator(".bubble")).toContainText("No reported activity");
    });

  test("neon stations open the real agent and keep the informative aria-label", async ({page}) => {
    await openNeon(page);

    const station = page.locator('.station[data-id="agent-w1"]');
    const label = await station.getAttribute("aria-label");
    expect(label).toContain("Ada");
    expect(label).toContain("Working");
    expect(label).toContain("Token rotation");
    await station.click();
    await expect(page.getByTestId("harness-opened-agent")).toHaveText("agent-w1");

    const attention = page.locator('.station[data-id="agent-a2"]');
    expect(await attention.getAttribute("aria-label")).toContain("Attention");
    await attention.click();
    await expect(page.getByTestId("harness-opened-agent")).toHaveText("agent-a2");

    // Keyboard: a station is a real button and opens with Enter.
    await station.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("harness-opened-agent")).toHaveText("agent-w1");
    await page.keyboard.press("Space");
    await expect(page.getByTestId("harness-opened-agent")).toHaveText("agent-w1");
  });

  test("neon filters dim stations, mark non-matching rooms and toggle back to all",
    async ({page}) => {
      await openNeon(page);

      await page.locator('.fbtn[data-filter="attention"]').click();
      await expect(page.locator(".station.dim")).toHaveCount(10);
      await expect(page.locator('.room[data-zone="Coordination"]')).toHaveClass(/no-match/);
      await expect(page.locator('.room[data-zone="Review"]')).not.toHaveClass(/no-match/);
      await expect(page.locator('.fbtn[data-filter="attention"]')).toHaveAttribute("aria-pressed", "true");
      // Dimmed stations are inert to the pointer and skipped by keyboard Tab.
      expect(await page.locator(".station.dim").first().evaluate(el =>
        getComputedStyle(el).pointerEvents)).toBe("none");
      await expect(page.locator(".station.dim").first()).toHaveAttribute("tabindex", "-1");

      // The unknown chip exists too and filters the real fifth state.
      await page.locator('.fbtn[data-filter="unknown"]').click();
      await expect(page.locator(".station.dim")).toHaveCount(10);
      await expect(page.locator('.station[data-id="agent-u1"]')).not.toHaveClass(/dim/);
      await expect(page.locator('.fbtn[data-filter="unknown"]')).toHaveAttribute("aria-pressed", "true");

      await page.locator('.fbtn[data-filter="all"]').click();
      await expect(page.locator(".station.dim")).toHaveCount(0);
      await expect(page.locator(".room.no-match")).toHaveCount(0);
      await expect(page.locator('.fbtn[data-filter="all"]')).toHaveAttribute("aria-pressed", "true");
    });

  test("neon idle/offline/unknown stations use the mockup treatments", async ({page}) => {
    await openNeon(page);

    const idle = page.locator('.station[data-id="agent-i1"]');
    await expect(idle.locator(".zzz span")).toHaveCount(3);
    await expect(idle.locator(".bubble")).toHaveCount(0);

    const offline = page.locator('.station[data-id="agent-o1"]');
    await expect(offline.locator(".bubble")).toHaveCount(0);
    await expect(offline.locator(".zzz")).toHaveCount(0);
    expect(await offline.locator(".pxav").evaluate(el => getComputedStyle(el).filter))
      .toContain("grayscale");
    expect(await offline.locator(".plate b").evaluate(el => getComputedStyle(el).color))
      .toBe("rgb(152, 161, 182)");

    const unknown = page.locator('.station[data-id="agent-u1"]');
    await expect(unknown).toHaveAttribute("data-state", "unknown");
    await expect(unknown.locator(".bubble")).toHaveCount(0);
    await expect(unknown.locator(".dot")).toHaveCount(1);
    expect(await unknown.locator(".pxav").evaluate(el => getComputedStyle(el).filter))
      .toContain("grayscale");
  });

  test("neon stations show 'in state since' only for agents present in the history",
    async ({page}) => {
      await openNeon(page);

      const working = page.locator('.station[data-id="agent-w1"] .wf-since');
      await expect(working).toHaveCount(1);
      await expect(working).toContainText("in state since");
      await expect(working).toContainText(/[12]m ago/);

      const idle = page.locator('.station[data-id="agent-i1"] .wf-since');
      await expect(idle).toContainText(/1h ago/);

      // An agent absent from history shows no history line in Neon either.
      await expect(page.locator('.station[data-id="agent-o1"] .wf-since')).toHaveCount(0);
    });

  test("neon keeps the theme toggle in the HUD, bound to localStorage", async ({page}) => {
    await openNeon(page);

    const toggle = page.locator(".wf-neon .hud .wf-theme");
    await expect(toggle.locator("button")).toHaveCount(2);
    await expect(toggle.locator('button[aria-pressed="true"]')).toHaveText("Neon");
    await toggle.locator("button", {hasText: "Studio"}).click();
    await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "studio");
    await expect(page.locator(".wf-card")).toHaveCount(12);

    await page.locator(".wf-theme button", {hasText: "Neon"}).click();
    await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
    expect(await page.evaluate(() => localStorage.getItem("hivemind.workfloor.theme"))).toBe("neon");
    await page.reload();
    await expect(page.locator(".wf-neon")).toBeVisible();
    await expect(page.locator(".station")).toHaveCount(12);
    await expect(page.locator(".wf-neon .wf-theme button[aria-pressed=true]")).toHaveText("Neon");
  });

  test("neon never overflows the document or its rooms at desktop or phone width",
    async ({page}) => {
      await openNeon(page);
      await page.evaluate(async () => { await document.fonts?.ready; });

      for (const width of [1280, 900, 390]) {
        await page.setViewportSize({width, height: 900});
        await expect(page.locator(".wf-neon")).toBeVisible();
        const overflow = await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `document overflow at ${width}`).toBeLessThanOrEqual(0);
        const roomRight = await page.locator(".room").evaluateAll(rooms =>
          Math.max(...rooms.map(room => room.getBoundingClientRect().right)));
        expect(roomRight, `room right edge at ${width}`).toBeLessThanOrEqual(width + 1);
        await expect(page.locator(".station .pxav")).toHaveCount(12);
      }
    });

  test("neon reduced motion turns every new animation off, including pseudo-elements",
    async ({page}) => {
      await page.emulateMedia({reducedMotion: "reduce"});
      await openNeon(page);

      for (const selector of [".wf-neon .live i", '.station[data-id="agent-i1"] .zzz span',
        '.station[data-id="agent-a2"] .bangpx', ".station .stage"]) {
        const el = page.locator(selector).first();
        await expect(el).toBeAttached();
        expect(await el.evaluate(node => getComputedStyle(node).animationName),
          `${selector} animation`).toBe("none");
      }
      const stageGlow = await page.locator(".station .stage").first()
        .evaluate(el => getComputedStyle(el, "::after").animationName);
      expect(stageGlow).toBe("none");
    });

  test("neon error keeps the HUD and theme toggle, and refresh recovers", async ({page}) => {
    await preloadNeon(page);
    await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
      status: 500, contentType: "application/json",
      body: JSON.stringify({error: {message: "boom"}}),
    }));
    await page.goto(HARNESS);

    const alert = page.locator(".workfloor .wf-error");
    await expect(alert).toBeVisible();
    await expect(alert).toHaveAttribute("role", "alert");
    await expect(alert).toContainText("boom");
    await expect(page.locator(".station")).toHaveCount(0);
    await expect(page.locator(".wf-neon .live")).toHaveAttribute("data-on", "false");
    await expect(page.locator(".wf-neon .hud .wf-theme button")).toHaveCount(2);

    await page.unroute(STUDIO_ROUTE);
    await stub(page);
    await alert.getByRole("button", {name: "Retry"}).click();
    await expect(page.locator(".station")).toHaveCount(12);
  });

  test("neon empty roster shows the empty state and keeps the theme toggle", async ({page}) => {
    await preloadNeon(page);
    const empty = {
      ...snapshot(), agents: [],
      counts: {agents: 0, online_agents: 0, active_runs: 0, assignments: 0, tasks_by_status: {}},
    };
    await stub(page, empty);
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor .wf-empty")).toBeVisible();
    await expect(page.locator(".station")).toHaveCount(0);
    await expect(page.locator(".wf-neon .hud .wf-theme button")).toHaveCount(2);
    await expect(page.locator(".wf-neon .filters")).toHaveCount(0);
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
