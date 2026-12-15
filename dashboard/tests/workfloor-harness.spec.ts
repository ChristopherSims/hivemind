import {expect, test, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import type {StudioAgent, StudioSnapshot} from "../src/agent-studio";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5217;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/workfloor.html`;
const STUDIO_ROUTE = "**/v1/projects/*/agent-studio*";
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

/** 12 agents, 2 rooms: working 4, attention 2, idle 2, offline 2, unknown 2. */
function studioAgents(): StudioAgent[] {
  return [
    // Coordination: the only nexus, working with unknown progress.
    studioAgent({id: "agent-nexus", display_name: "Nexus", effective_role: "nexus",
      base_color_token: "violet", status: "active", presence: "online",
      run_id: "run-x", run_status: "running",
      current_task: {id: "task-nexus", title: "Coordinate fleet", status: "running",
        progress: null, summary: null}}),
    // Studio: 3 working.
    studioAgent({id: "agent-w1", display_name: "Ada", base_color_token: "blue",
      status: "active", presence: "online", run_id: "run-x", run_status: "running",
      current_task: {id: "task-w1", title: "Token rotation", status: "running",
        progress: 40, summary: null},
      current_tool: {name: "pytest", state: "active"}}),
    studioAgent({id: "agent-w2", display_name: "Bram", base_color_token: "teal",
      status: "active", presence: "online", run_id: "run-x", run_status: "running",
      current_task: {id: "task-w2", title: "Patch router", status: "running",
        progress: null, summary: null},
      current_tool: {name: "read_file", state: "active"}}),
    studioAgent({id: "agent-w3", display_name: "Cleo", base_color_token: "green",
      status: "active", presence: "online", run_id: "run-x", run_status: "running",
      summary: "Watching CI"}),
    // Studio: 2 attention -- a failed status and a live run with a stale heartbeat.
    studioAgent({id: "agent-a1", display_name: "Dax", base_color_token: "coral",
      status: "failed", presence: "offline", run_id: "run-fail", run_status: "failed"}),
    studioAgent({id: "agent-a2", display_name: "Elin", base_color_token: "magenta",
      status: "active", presence: "stale", run_id: "run-x", run_status: "running",
      current_task: {id: "task-a2", title: "Migrate schema", status: "running",
        progress: null, summary: null}}),
    // Studio: 2 idle (no run, online heartbeat).
    studioAgent({id: "agent-i1", display_name: "Fay", base_color_token: "blue",
      status: "idle", presence: "online"}),
    studioAgent({id: "agent-i2", display_name: "Gus", base_color_token: "teal",
      status: "idle", presence: "online"}),
    // Studio: 2 offline.
    studioAgent({id: "agent-o1", display_name: "Hana", base_color_token: "violet",
      status: "idle", presence: "offline"}),
    studioAgent({id: "agent-o2", display_name: "Ivo", base_color_token: "green",
      status: "idle", presence: "offline"}),
    // Studio: 2 with unmeasured presence.
    studioAgent({id: "agent-u1", display_name: "Jae", base_color_token: "coral",
      status: "idle", presence: "unknown"}),
    studioAgent({id: "agent-u2", display_name: "Kai", base_color_token: "magenta",
      status: "idle", presence: "unknown"}),
  ];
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

async function stub(page: Page, body: unknown = snapshot()) {
  await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({data: body}),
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

  test("renders state counts, both rooms, and no legacy state bars", async ({page}) => {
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
    await expect(page.locator(".wf-total")).toContainText("2 rooms");
    await expect(page.locator('.wf-room[data-zone="Coordination"]')).toBeVisible();
    await expect(page.locator('.wf-room[data-zone="Studio"]')).toBeVisible();
    // Room heads carry their own summary; a segmented state bar would duplicate the strip.
    await expect(page.locator(".wf-room-head .segbar")).toHaveCount(0);
    await expect(page.locator(".segbar")).toHaveCount(0);
  });

  test("cards are state-sorted inside every room, coordination first", async ({page}) => {
    await openHarness(page);

    const rooms = page.locator(".wf-room");
    await expect(rooms).toHaveCount(2);
    await expect(rooms.nth(0)).toHaveAttribute("data-zone", "Coordination");
    await expect(page.locator('.wf-room[data-zone="Coordination"] .wf-card').first())
      .toHaveAttribute("data-state", "working");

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

  test("the neon HUD filters like the studio strip, styles its title, and All clears the filter",
    async ({page}) => {
      await openHarness(page);
      await page.locator(".wf-theme button", {hasText: "Neon"}).click();
      await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");

      const titleFont = await page.locator(".wf-hud-title h1")
        .evaluate(el => getComputedStyle(el).fontFamily);
      expect(titleFont).toContain("Press Start 2P");

      const all = page.locator('.wf-hud button[data-filter="all"]');
      await expect(all).toHaveAttribute("aria-pressed", "true");
      await page.locator('.wf-hud button[data-filter="attention"]').click();
      await expect(page.locator(".wf-card.wf-dim")).toHaveCount(10);
      await expect(all).toHaveAttribute("aria-pressed", "false");
      await all.click();
      await expect(page.locator(".wf-card.wf-dim")).toHaveCount(0);
      await expect(all).toHaveAttribute("aria-pressed", "true");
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
