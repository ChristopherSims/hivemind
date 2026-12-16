import {expect, test, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import type {StudioAgent, StudioSnapshot} from "../src/agent-studio";
import type {WorkfloorChatItem} from "../src/workfloor-chat";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5217;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/workfloor.html`;
const STUDIO_ROUTE = "**/v1/projects/*/agent-studio*";
const HISTORY_ROUTE = "**/v1/projects/*/workfloor-state-history*";
const CHAT_ROUTE = "**/v1/projects/*/workfloor-messages*";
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

/** Stable FNV-1a mirror of workfloor-anims/index.ts so tests can choose ids per animation. */
function animIndex(kind: "added" | "deleted", id: string): number {
  const text = `${kind}:${id}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % 6;
}

/** Six ids whose added/deleted hash lands on each animation slot 0..5. */
function idsCovering(kind: "added" | "deleted", prefix: string): string[] {
  const found: string[] = Array<string>(6).fill("");
  for (let i = 0; i < 600 && found.some(value => !value); i += 1) {
    const id = `${prefix}-${i}`;
    const index = animIndex(kind, id);
    if (!found[index]) found[index] = id;
  }
  if (found.some(value => !value)) throw new Error(`could not find ids covering ${kind} animations`);
  return found;
}

function snapshotOf(agents: StudioAgent[]): StudioSnapshot {
  const base = snapshot();
  return {
    ...base,
    agents,
    counts: {
      ...base.counts,
      agents: agents.length,
      online_agents: agents.filter(agent => agent.presence === "online").length,
      active_runs: 0,
    },
  };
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
  // Default message feed: empty history, POST echoes the created operator item. Messaging
  // tests register their own handler for CHAT_ROUTE after stub(), which wins.
  await page.route(CHAT_ROUTE, async (route: Route) => {
    if (route.request().method() === "POST") {
      const body = JSON.parse(route.request().postData() ?? "{}") as {to?: string; text?: string};
      return route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({data: {
          id: "wfmsg-post", seq: 1, kind: "operator", from: "operator",
          to: body.to ?? null, text: body.text ?? "",
          created_at: new Date().toISOString(),
        }}),
      });
    }
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({data: {items: [], cursor: null}}),
    });
  });
}

type ChatStub = {
  initial: WorkfloorChatItem[];
  /** Queued poll batches: one batch is served per incremental (after=...) request. */
  polls: WorkfloorChatItem[][];
  posts: Array<{to: string; text: string}>;
  postStatus: number;
};

function chatStub(initial: WorkfloorChatItem[] = []): ChatStub {
  return {initial, polls: [], posts: [], postStatus: 200};
}

function chatItem(seq: number, over: Partial<WorkfloorChatItem> = {}): WorkfloorChatItem {
  return {
    id: `wfmsg-${seq}`,
    seq,
    kind: "agent_message",
    from: "agent-w1",
    to: "agent-w2",
    text: `Message ${seq}`,
    created_at: new Date().toISOString(),
    ...over,
  };
}

/** Controllable workfloor-messages stub; register AFTER stub(page) so it takes precedence. */
async function stubChat(page: Page, state: ChatStub) {
  await page.route(CHAT_ROUTE, async (route: Route) => {
    const request = route.request();
    if (request.method() === "POST") {
      if (state.postStatus >= 400) {
        return route.fulfill({
          status: state.postStatus, contentType: "application/json",
          body: JSON.stringify({error: {message: "send failed"}}),
        });
      }
      const body = JSON.parse(request.postData() ?? "{}") as {to: string; text: string};
      state.posts.push(body);
      return route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({data: {
          id: `wfmsg-post-${state.posts.length}`, seq: 900 + state.posts.length,
          kind: "operator", from: "operator", to: body.to, text: body.text,
          created_at: new Date().toISOString(),
        }}),
      });
    }
    const after = new URL(request.url()).searchParams.get("after");
    let items: WorkfloorChatItem[] = [];
    let cursor: number | null = null;
    if (after === null) {
      items = state.initial;
      cursor = items.length > 0 ? Math.max(...items.map(item => item.seq)) : null;
    } else {
      items = state.polls.shift() ?? [];
      cursor = items.length > 0
        ? Math.max(...items.map(item => item.seq))
        : (Number(after) > 0 ? Number(after) : null);
    }
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({data: {items, cursor}}),
    });
  });
}

async function openHarness(page: Page, {width = 1280, height = 900} = {}) {
  await page.setViewportSize({width, height});
  await stub(page);
  await page.goto(HARNESS);
  await expect(page.locator(".workfloor")).toBeVisible();
  await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
  await expect(page.locator(".station")).toHaveCount(12);
}

async function routeStudio(page: Page, state: {current: StudioSnapshot}) {
  await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({data: state.current}),
  }));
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

  test("renders state counts and four zoned rooms in the Neon HUD, with no legacy state bars",
    async ({page}) => {
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await page.goto(HARNESS);
      await expect(page.locator(".workfloor")).toBeVisible();
      await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
      await expect(page.locator(".station")).toHaveCount(12);
      await expect(page.locator(".wf-live")).toHaveAttribute("data-on", "true");

      for (const [state, count] of [["working", "4"], ["attention", "2"], ["idle", "2"],
        ["offline", "2"], ["unknown", "2"]]) {
        await expect(page.locator(`.fbtn[data-filter="${state}"] .n`)).toHaveText(count);
      }
      await expect(page.locator('.fbtn[data-filter="all"] .n')).toHaveText("12");
      await expect(page.locator(".wf-neon .subbar")).toContainText("4 ROOMS · 12 AGENTS");
      // Rooms render in the known zone order with their agent counts.
      const rooms = page.locator(".wf-neon .map > .room");
      await expect(rooms).toHaveCount(4);
      for (const [index, name, count] of [[0, "Build", "3"], [1, "Coordination", "2"],
        [2, "Review", "3"], [3, "Research", "4"]] as const) {
        await expect(rooms.nth(index)).toHaveAttribute("data-zone", name);
        await expect(rooms.nth(index).locator(".sign")).toContainText(name.toUpperCase());
        await expect(rooms.nth(index).locator(".sign .sn")).toHaveText(count);
        await expect(rooms.nth(index).locator(".station")).toHaveCount(Number(count));
      }
      await expect(page.locator('.wf-neon .room[data-zone="Studio"]')).toHaveCount(0);
      // A segmented state bar would duplicate the HUD filter chips.
      await expect(page.locator(".segbar")).toHaveCount(0);
      // No Studio theme markup or toggle is rendered.
      await expect(page.locator(".wf-theme, .wf-head, .wf-strip, .wf-card, .wf-rooms"))
        .toHaveCount(0);
    });

  test("the Workfloor is Neon only: no theme toggle, no Studio markup, stays neon on reload",
    async ({page}) => {
      await openHarness(page);

      const root = page.locator(".workfloor");
      await expect(root).toHaveAttribute("data-wf-theme", "neon");
      await expect(page.locator(".wf-theme")).toHaveCount(0);
      await expect(page.locator(".wf-neon .hud .wf-theme")).toHaveCount(0);
      for (const selector of [".wf-head", ".wf-strip", ".wf-card", ".wf-rooms", ".wf-room"]) {
        await expect(page.locator(selector), `${selector} is Studio-only`).toHaveCount(0);
      }
      expect(await page.evaluate(() => localStorage.getItem("hivemind.workfloor.theme"))).toBeNull();

      await page.reload();
      await expect(page.locator(".workfloor")).toBeVisible();
      await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
      await expect(page.locator(".station")).toHaveCount(12);
      await expect(page.locator(".wf-theme")).toHaveCount(0);
      expect(await page.evaluate(() => localStorage.getItem("hivemind.workfloor.theme"))).toBeNull();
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
    await expect(page.locator(".station")).toHaveCount(0);
    await expect(page.locator(".wf-live")).toHaveAttribute("data-on", "false");

    await page.unroute(STUDIO_ROUTE);
    await stub(page);
    await page.getByTestId("harness-refresh").click();
    await expect(page.locator(".station")).toHaveCount(12);
  });

  test("an empty roster shows the empty state without any theme control", async ({page}) => {
    const empty = {
      ...snapshot(), agents: [],
      counts: {agents: 0, online_agents: 0, active_runs: 0, assignments: 0, tasks_by_status: {}},
    };
    await stub(page, empty);
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
    await expect(page.locator(".workfloor .wf-empty")).toBeVisible();
    await expect(page.locator(".station")).toHaveCount(0);
    await expect(page.locator(".wf-theme")).toHaveCount(0);
    await expect(page.locator(".wf-neon .filters")).toHaveCount(0);
  });

  test("a failed history read is silent: stations still render without 'ON TASK'", async ({page}) => {
    await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
      status: 200, contentType: "application/json", body: JSON.stringify({data: snapshot()}),
    }));
    await page.route(HISTORY_ROUTE, (route: Route) => route.fulfill({
      status: 500, contentType: "application/json",
      body: JSON.stringify({error: {message: "history boom"}}),
    }));
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toBeVisible();
    await expect(page.locator(".station")).toHaveCount(12);
    await expect(page.locator(".ontask")).toHaveCount(0);
    await expect(page.locator(".workfloor .wf-error")).toHaveCount(0);
  });

  test("the Neon HUD styles its title, filters, and All clears the filter",
    async ({page}) => {
      await openHarness(page);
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
   * Neon floor: DOM/CSS port of sketches/workfloor/19-p1-i2-neon.html wired to the same
   * real roster, filters, history and freshness (no mockup demo data). This is the only
   * Workfloor rendering; the Studio theme and its toggle are gone.
   * ----------------------------------------------------------------------------------- */

  async function openNeon(page: Page, {width = 1280, height = 900} = {}) {
    await page.setViewportSize({width, height});
    await stub(page);
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toBeVisible();
    await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
    await expect(page.locator(".wf-neon")).toBeVisible();
    await expect(page.locator(".station")).toHaveCount(12);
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
      await expect(page.locator(".station .plate .plate-status")).toHaveCount(12);
      await expect(page.locator(".station .plate .role")).toHaveCount(12);
      await expect(page.locator(".station .meta")).toHaveCount(0);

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
    await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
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

  test("neon stations show 'ON TASK' only when history contains the current task", async ({page}) => {
    await openNeon(page);

    const working = page.locator('.station[data-id="agent-w1"] .ontask');
    await expect(working).toHaveCount(1);
    await expect(working).toHaveText(/ON TASK [12]m/);

    // No history row for task-w2: the elapsed time is omitted, not invented.
    await expect(page.locator('.station[data-id="agent-w2"] .ontask')).toHaveCount(0);
    // No current task: no task-time text either.
    await expect(page.locator('.station[data-id="agent-i1"] .ontask')).toHaveCount(0);
  });

  test("nameplate shows the two-word role from description and the honest fallback",
    async ({page}) => {
      const base = snapshot();
      const agents = base.agents.map(agent => {
        if (agent.id === "agent-w1") {
          return {...agent, description: "Ops Analyst -- example agent (seeded demo data)"};
        }
        if (agent.id === "agent-w2") {
          return {...agent, description: "Platform Engineer : builds pipelines"};
        }
        if (agent.id === "agent-w3") {
          return {...agent, description: "Lead Data Science Engineer - longer clause"};
        }
        return agent;
      });
      await stub(page, {...base, agents});
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      const roleOf = (id: string) => page.locator(`.station[data-id="${id}"] .plate .role`);
      await expect(roleOf("agent-w1")).toHaveText("OPS ANALYST");
      await expect(roleOf("agent-w2")).toHaveText("PLATFORM ENGINEER");
      // More than two words are capped at two; the rest of the clause is dropped.
      await expect(roleOf("agent-w3")).toHaveText("LEAD DATA");
      // Null descriptions fall back to the role rule (never invented).
      await expect(roleOf("agent-nexus")).toHaveText("COORDINATOR");
      await expect(roleOf("agent-i1")).toHaveText("AGENT");
      expect(await roleOf("agent-w1").evaluate(el => getComputedStyle(el).color))
        .toBe("rgb(143, 163, 177)");
      expect(await page.locator('.station[data-id="agent-w1"]').getAttribute("aria-label"))
        .toContain("Ops Analyst");
    });

  test("nameplate status row shows progress bars, PROGRESS UNKNOWN, COMPLETE and state labels",
    async ({page}) => {
      const base = snapshot();
      const agents = base.agents.map(agent => {
        if (agent.id === "agent-i2") {
          return {...agent, current_task: {id: "task-c", title: "Done task",
            status: "completed", progress: 100, summary: null}};
        }
        if (agent.id === "agent-w3") {
          return {...agent, current_task: {id: "task-d", title: "Done run task",
            status: "done", progress: null, summary: null}};
        }
        return agent;
      });
      await stub(page, {...base, agents});
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      const plateOf = (id: string) => page.locator(`.station[data-id="${id}"] .plate`);
      // Working with self-reported progress: bar filled to 40% plus percentage text.
      const working = plateOf("agent-w1");
      await expect(working.locator(".sbar i")).toHaveCount(1);
      expect(await working.locator(".sbar i").evaluate(el => (el as HTMLElement).style.width))
        .toBe("40%");
      await expect(working.locator(".stext")).toHaveText("40%");
      // Working without progress: striped indeterminate bar + PROGRESS UNKNOWN, no 0%.
      const unknownProgress = plateOf("agent-nexus");
      await expect(unknownProgress.locator(".sbar.indet")).toHaveCount(1);
      await expect(unknownProgress.locator(".stext")).toHaveText("PROGRESS UNKNOWN");
      await expect(unknownProgress).not.toContainText("0%");
      // Completed task wins over the working/idle label, whether reported completed or done.
      await expect(plateOf("agent-i2").locator(".stext")).toHaveText("COMPLETE");
      await expect(plateOf("agent-w3").locator(".stext")).toHaveText("COMPLETE");
      await expect(plateOf("agent-i1").locator(".stext")).toHaveText("IDLE");
      await expect(plateOf("agent-a1").locator(".stext")).toHaveText("ATTENTION");
      await expect(plateOf("agent-o1").locator(".stext")).toHaveText("OFFLINE");
      await expect(plateOf("agent-u1").locator(".stext")).toHaveText("UNKNOWN");
    });

  test("ON TASK uses the earliest history row for the current task_id and omits unknown starts",
    async ({page}) => {
      const now = Math.floor(Date.now() / 1000);
      const rows = [
        {agent_id: "agent-w1", state: "working", reason: "run_running", run_id: "run-x",
          run_status: "running", presence: "online", task_id: "task-w1", progress: 40,
          observed_at: now - 120},
        {agent_id: "agent-w1", state: "working", reason: "run_running", run_id: "run-x",
          run_status: "running", presence: "online", task_id: "task-w1", progress: 30,
          observed_at: now - 4322},
        {agent_id: "agent-w2", state: "working", reason: "run_running", run_id: "run-x",
          run_status: "running", presence: "online", task_id: "task-old", progress: 10,
          observed_at: now - 600},
      ];
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await page.route(HISTORY_ROUTE, (route: Route) => route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({data: {
          project_id: "proj-1", generated_at: now, states: rows,
        }}),
      }));
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      await expect(page.locator('.station[data-id="agent-w1"] .ontask'))
        .toContainText("ON TASK 1h 12m");
      // A history row for another task_id does not start the current task.
      await expect(page.locator('.station[data-id="agent-w2"] .ontask')).toHaveCount(0);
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

  test("neon error keeps the HUD without a theme toggle, and refresh recovers", async ({page}) => {
    await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
      status: 500, contentType: "application/json",
      body: JSON.stringify({error: {message: "boom"}}),
    }));
    await page.goto(HARNESS);

    const alert = page.locator(".workfloor .wf-error");
    await expect(alert).toBeVisible();
    await expect(alert).toHaveAttribute("role", "alert");
    await expect(alert).toContainText("boom");
    await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
    await expect(page.locator(".station")).toHaveCount(0);
    await expect(page.locator(".wf-neon .live")).toHaveAttribute("data-on", "false");
    await expect(page.locator(".wf-theme")).toHaveCount(0);

    await page.unroute(STUDIO_ROUTE);
    await stub(page);
    await alert.getByRole("button", {name: "Retry"}).click();
    await expect(page.locator(".station")).toHaveCount(12);
  });

  test("neon empty roster shows the empty state without a theme toggle", async ({page}) => {
    const empty = {
      ...snapshot(), agents: [],
      counts: {agents: 0, online_agents: 0, active_runs: 0, assignments: 0, tasks_by_status: {}},
    };
    await stub(page, empty);
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor .wf-empty")).toBeVisible();
    await expect(page.locator(".station")).toHaveCount(0);
    await expect(page.locator(".wf-theme")).toHaveCount(0);
    await expect(page.locator(".wf-neon .filters")).toHaveCount(0);
  });

  /* -------------------------------------------------------------------------------------
   * Messaging integration (wave 2): right-click menu, composer, quick bubbles, courier
   * packet and the comms history bar wired into Workfloor.tsx.
   * ----------------------------------------------------------------------------------- */

  type FxWindow = {__wfFxSeen?: string[]};

  async function watchStationFx(page: Page) {
    await page.evaluate(() => {
      const w = window as unknown as FxWindow;
      const seen: string[] = [];
      w.__wfFxSeen = seen;
      const observer = new MutationObserver(() => {
        document.querySelectorAll(".station").forEach(station => {
          const id = station.getAttribute("data-id") ?? "";
          for (const cls of ["fx-send", "fx-flash", "fx-incoming"]) {
            if (station.classList.contains(cls)) seen.push(`${id}:${cls}`);
          }
        });
      });
      const map = document.querySelector(".map");
      if (map) observer.observe(map, {subtree: true, attributes: true, attributeFilter: ["class"]});
    });
  }

  async function seenStationFx(page: Page): Promise<string[]> {
    return page.evaluate(() => Array.from(new Set(
      (window as unknown as FxWindow).__wfFxSeen ?? [])));
  }

  test("right-click opens the station menu and SEND MESSAGE posts {to, text} with a YOU bubble and dock line",
    async ({page}) => {
      const state = chatStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);
      await expect(page.getByTestId("wf-comms-bar")).toBeVisible();

      const station = page.locator('.station[data-id="agent-w1"]');
      await station.click({button: "right"});
      const menu = page.getByRole("menu", {name: "Actions for Ada"});
      await expect(menu).toBeVisible();
      await expect(menu.locator('[data-act="message"]')).toContainText("SEND MESSAGE");
      await expect(page.getByTestId("wf-station-menu")).toBeVisible();
      await menu.locator('[data-act="message"]').click();
      await expect(page.getByTestId("wf-station-menu")).toHaveCount(0);

      const composer = page.getByTestId("wf-chat-composer");
      await expect(composer).toBeVisible();
      await expect(composer).toHaveAttribute("aria-label", "Message Ada");
      expect(await composer.evaluate(el => !!el.closest(".map"))).toBe(true);
      // Anchored near the station inside the map (above its station).
      const composerBox = await composer.boundingBox();
      const stationBox = await station.boundingBox();
      expect(composerBox).not.toBeNull();
      expect(stationBox).not.toBeNull();
      expect(composerBox!.y).toBeLessThan(stationBox!.y);
      expect(composerBox!.x).toBeGreaterThanOrEqual(stationBox!.x - 120);

      const input = composer.getByLabel("Message text");
      await expect(input).toBeFocused();
      await input.fill("  Check the token rotation  ");
      await input.press("Enter");

      await expect(composer).toHaveCount(0);
      await expect.poll(() => state.posts.length, {timeout: 5000}).toBe(1);
      // Text is normalised to one trimmed line before it is posted.
      expect(state.posts[0]).toEqual({to: "agent-w1", text: "Check the token rotation"});

      const bubble = page.locator(".fx-inc.you");
      await expect(bubble).toHaveCount(1);
      await expect(bubble).toContainText("YOU → ADA");
      await expect(bubble).toContainText("Check the token rotation");
      expect(await bubble.evaluate(el => !!el.closest(".wf-fx-layer"))).toBe(true);
      expect(await bubble.evaluate(el => getComputedStyle(el).borderTopColor))
        .toBe("rgb(242, 204, 143)");

      const line = page.locator(".comms-dock .cd-line");
      await expect(line).toHaveCount(1);
      await expect(line.locator(".fromto")).toContainText("YOU");
      await expect(line.locator(".fromto")).toContainText("ADA");
      await expect(line.locator(".msg")).toContainText("Check the token rotation");
      await expect(page.locator(".comms-dock")).toHaveClass(/flash/);
      await expect(page.locator(".station.fx-incoming")).toHaveCount(1);

      // The next poll replays the sent item id: it must not duplicate the line or the bubble.
      state.polls.push([chatItem(901, {id: "wfmsg-post-1", kind: "operator", from: "operator",
        to: "agent-w1", text: "Check the token rotation"})]);
      await page.waitForTimeout(900);
      await expect(line).toHaveCount(1);
      await expect(bubble).toHaveCount(1);
    });

  test("a failed send keeps the composer open with the text and shows the inline error",
    async ({page}) => {
      const state = chatStub();
      state.postStatus = 500;
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      await page.locator('.station[data-id="agent-w1"]').click({button: "right"});
      await page.getByRole("menu", {name: "Actions for Ada"}).locator('[data-act="message"]').click();
      const composer = page.getByTestId("wf-chat-composer");
      const input = composer.getByLabel("Message text");
      await input.fill("Will fail");
      await input.press("Enter");

      const alert = composer.getByRole("alert");
      await expect(alert).toBeVisible();
      await expect(alert).toContainText("500");
      await expect(input).toHaveValue("Will fail");
      await expect(composer.locator(".csend")).toBeEnabled();
      await expect(page.locator(".comms-dock .cd-line")).toHaveCount(0);
      await expect(page.locator(".fx-inc")).toHaveCount(0);
    });

  test("Shift+F10 opens the station menu, Escape dismisses menu and composer without sending",
    async ({page}) => {
      const state = chatStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);

      const station = page.locator('.station[data-id="agent-w2"]');
      await station.focus();
      await page.keyboard.press("Shift+F10");
      const menu = page.getByRole("menu", {name: "Actions for Bram"});
      await expect(menu).toBeVisible();
      const menuBox = await menu.boundingBox();
      const stationBox = await station.boundingBox();
      expect(menuBox).not.toBeNull();
      expect(stationBox).not.toBeNull();
      expect(menuBox!.x).toBeGreaterThanOrEqual(stationBox!.x - 1);
      expect(menuBox!.x).toBeLessThan(stationBox!.x + 80);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(page.getByTestId("harness-opened-agent")).toHaveText("");

      // Escape unmounted the menu, so focus the station again before reopening from the keyboard.
      await station.focus();
      await page.keyboard.press("Shift+F10");
      await expect(menu).toBeVisible();
      await menu.locator('[data-act="message"]').click();
      const composer = page.getByTestId("wf-chat-composer");
      await expect(composer).toBeVisible();
      await composer.getByLabel("Message text").fill("Never mind");
      await page.keyboard.press("Escape");
      await expect(composer).toHaveCount(0);
      await expect.poll(() => state.posts.length).toBe(0);
    });

  test("an agent_message poll flies the courier and lands a FROM bubble plus dock line",
    async ({page}) => {
      const state = chatStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);
      await expect(page.locator(".cd-empty"))
        .toHaveText("NO MESSAGES YET · RIGHT-CLICK AN AGENT TO SEND ONE");
      await watchStationFx(page);

      state.polls.push([chatItem(1, {kind: "agent_message", from: "agent-w1", to: "agent-w2",
        text: "Token endpoint is green"})]);

      const packet = page.locator(".wf-fx-layer .fx-packet");
      await expect(packet).toBeVisible({timeout: 5000});
      await expect(packet.locator(".pkv")).toContainText("ADA → BRAM");
      // While the packet is still in flight the dock line and bubble wait for landing.
      const early = await page.evaluate(() => ({
        packet: !!document.querySelector(".wf-fx-layer .fx-packet"),
        lines: document.querySelectorAll(".comms-dock .cd-line").length,
        bubbles: document.querySelectorAll(".fx-inc").length,
      }));
      if (early.packet) {
        expect(early.lines, "dock line lands with the packet").toBe(0);
        expect(early.bubbles, "incoming bubble lands with the packet").toBe(0);
      }

      await expect(page.locator(".comms-dock .cd-line")).toHaveCount(1, {timeout: 5000});
      await expect(page.locator(".fx-packet")).toHaveCount(0);
      const line = page.locator(".comms-dock .cd-line").first();
      await expect(line).toHaveClass(/latest/);
      await expect(line.locator(".fromto")).toContainText("ADA");
      await expect(line.locator(".fromto")).toContainText("BRAM");
      await expect(line.locator(".msg")).toContainText("Token endpoint is green");

      const bubble = page.locator(".wf-fx-layer .fx-inc");
      await expect(bubble).toHaveCount(1);
      await expect(bubble).toHaveClass(/^fx-inc$/);
      await expect(bubble.locator(".ifrom")).toContainText("FROM ADA");
      await expect(bubble.locator(".itext")).toHaveText("Token endpoint is green");
      expect(await bubble.evaluate(el => getComputedStyle(el).borderTopColor))
        .toBe("rgb(122, 162, 255)");
      // The receiver's own bubble is hidden while the incoming bubble is up.
      expect(await page.locator('.station[data-id="agent-w2"] .bub-slot > .bubble')
        .evaluate(el => getComputedStyle(el).visibility)).toBe("hidden");
      const seen = await seenStationFx(page);
      expect(seen).toContain("agent-w1:fx-send");
      expect(seen).toContain("agent-w2:fx-flash");
      expect(seen).toContain("agent-w2:fx-incoming");

      // The bubble is transient: it leaves after ~4.2s and the station bubble returns.
      await expect(bubble).toHaveCount(0, {timeout: 8000});
      await expect(page.locator(".station.fx-incoming")).toHaveCount(0);
      expect(await page.locator('.station[data-id="agent-w2"] .bub-slot > .bubble')
        .evaluate(el => getComputedStyle(el).visibility)).toBe("visible");
    });

  test("an agent_chat poll shows a CHAT bubble and a dock line without a courier",
    async ({page}) => {
      const state = chatStub();
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(12);
      await expect(page.locator(".cd-empty")).toBeVisible();

      state.polls.push([chatItem(1, {kind: "agent_chat", from: "agent-w1", to: null,
        text: "Quick note from Ada"})]);

      const bubble = page.locator(".fx-inc.chat");
      await expect(bubble).toContainText("CHAT", {timeout: 5000});
      await expect(bubble).toContainText("Quick note from Ada");
      expect(await bubble.evaluate(el => getComputedStyle(el).borderTopColor))
        .toBe("rgb(127, 240, 168)");
      await expect(page.locator(".fx-packet")).toHaveCount(0);
      const line = page.locator(".comms-dock .cd-line");
      await expect(line).toHaveCount(1);
      await expect(line.locator(".fromto")).toContainText("ADA");
      await expect(line.locator(".fromto")).toContainText("CHAT");
      await expect(line.locator(".fromto .arr")).toHaveCount(0);
      await expect(line.locator(".msg")).toContainText("Quick note from Ada");
    });

  test("comms dock sits after the legend, CLEAR outside bottom-right, history scrollable, no overflow",
    async ({page}) => {
      const initial = Array.from({length: 15}, (_, index) => chatItem(index + 1, {
        kind: "agent_message", from: "agent-w1", to: "agent-w2",
        text: `History line ${index + 1}`,
      }));
      const state = chatStub(initial);
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await stubChat(page, state);
      await page.goto(HARNESS);
      await expect(page.locator(".comms-dock .cd-line")).toHaveCount(15);
      await expect(page.locator(".cd-empty")).toHaveCount(0);
      // Historic rows load without any courier or bubble animation.
      await expect(page.locator(".fx-packet")).toHaveCount(0);
      await expect(page.locator(".fx-inc")).toHaveCount(0);

      const order = await page.evaluate(() => {
        const legend = document.querySelector(".wf-neon .legend")!;
        const dock = document.querySelector(".comms-dock")!;
        const tip = document.querySelector(".comms-tip")!;
        const before = (a: Node, b: Node) =>
          !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
        return {
          legendBeforeDock: before(legend, dock),
          dockBeforeTip: before(dock, tip),
          sameWrap: dock.parentElement === legend.parentElement,
          linkHref: document.querySelector(".wf-standalone-link")?.getAttribute("href") ?? "",
          linkTarget: document.querySelector(".wf-standalone-link")?.getAttribute("target") ?? "",
        };
      });
      expect(order.legendBeforeDock).toBe(true);
      expect(order.dockBeforeTip).toBe(true);
      expect(order.sameWrap).toBe(true);
      expect(order.linkHref).toBe("/workfloor/proj-1");
      expect(order.linkTarget).toBe("_blank");
      await expect(page.locator(".wf-standalone-link")).toContainText("OPEN STANDALONE");

      const legendBox = await page.locator(".wf-neon .legend").boundingBox();
      const dockBox = await page.getByTestId("wf-comms-bar").boundingBox();
      expect(legendBox).not.toBeNull();
      expect(dockBox).not.toBeNull();
      expect(dockBox!.y).toBeGreaterThanOrEqual(legendBox!.y + legendBox!.height - 1);

      // History is scrollable, has a honey scrollbar and auto-followed to the newest line.
      const metrics = await page.locator(".comms-dock .cd-lines").evaluate(el => ({
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        gap: el.scrollHeight - el.scrollTop - el.clientHeight,
        overflowY: getComputedStyle(el).overflowY,
        maxHeight: getComputedStyle(el).maxHeight,
      }));
      expect(metrics.overflowY).toBe("auto");
      expect(metrics.maxHeight).toBe("148px");
      expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
      expect(metrics.gap).toBeLessThanOrEqual(2);
      await expect(page.locator(".cd-line.latest")).toHaveCount(1);
      await expect(page.locator(".comms-dock .cd-line").last()).toContainText("History line 15");
      await expect(page.locator(".cd-jump")).toBeHidden();

      // CLEAR sits right-aligned just outside (below) the dock; the tooltip is below it too.
      const clearBox = await page.locator(".cd-clear").boundingBox();
      const tipBox = await page.locator(".comms-tip").boundingBox();
      expect(clearBox).not.toBeNull();
      expect(tipBox).not.toBeNull();
      expect(Math.abs((clearBox!.x + clearBox!.width) - (dockBox!.x + dockBox!.width)))
        .toBeLessThanOrEqual(5);
      expect(clearBox!.y).toBeGreaterThanOrEqual(dockBox!.y + dockBox!.height);
      expect(tipBox!.y).toBeGreaterThanOrEqual(dockBox!.y + dockBox!.height);
      const overlap = !(tipBox!.x + tipBox!.width <= clearBox!.x
        || clearBox!.x + clearBox!.width <= tipBox!.x
        || tipBox!.y + tipBox!.height <= clearBox!.y
        || clearBox!.y + clearBox!.height <= tipBox!.y);
      expect(overlap).toBe(false);

      // CLEAR clears the local dock only: the feed history is not re-fetched.
      await page.locator(".cd-clear").click();
      await expect(page.locator(".comms-dock .cd-line")).toHaveCount(0);
      await expect(page.locator(".cd-empty"))
        .toHaveText("NO MESSAGES YET · RIGHT-CLICK AN AGENT TO SEND ONE");
      await page.waitForTimeout(700);
      await expect(page.locator(".comms-dock .cd-line")).toHaveCount(0);

      for (const [width, height] of [[1280, 900], [390, 844]] as const) {
        await page.setViewportSize({width, height});
        await expect(page.locator(".comms-dock")).toBeVisible();
        await expect(page.locator(".wf-standalone-link")).toBeVisible();
        const overflow = await page.evaluate(() =>
          document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `document overflow at ${width}`).toBeLessThanOrEqual(0);
        const dockRight = await page.locator(".comms-dock")
          .evaluate(el => el.getBoundingClientRect().right);
        expect(dockRight, `dock right edge at ${width}`).toBeLessThanOrEqual(width + 1);
        const tipRight = await page.locator(".comms-tip")
          .evaluate(el => el.getBoundingClientRect().right);
        expect(tipRight, `tooltip right edge at ${width}`).toBeLessThanOrEqual(width + 1);
        const linkRight = await page.locator(".wf-standalone-link")
          .evaluate(el => el.getBoundingClientRect().right);
        expect(linkRight, `standalone link right edge at ${width}`).toBeLessThanOrEqual(width + 1);
      }
    });

  test("the HUD Overview toggle appears only when overviewHref is provided", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page);
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toBeVisible();
    await expect(page.getByRole("link", {name: "Overview"})).toHaveCount(0);
    await expect(page.locator(".workfloor .hud .wf-overview-link")).toHaveCount(0);

    await page.goto(`${HARNESS}?overview=1`);
    await expect(page.locator(".workfloor")).toBeVisible();
    const link = page.getByRole("link", {name: "Overview"});
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "/projects/proj-1/board");
    const hud = await page.locator(".workfloor .hud").boundingBox();
    const box = await link.boundingBox();
    expect(hud && box && box.x >= hud.x && box.x + box.width <= hud.x + hud.width + 1).toBe(true);
    for (const [width, height] of [[1280, 900], [390, 844]] as const) {
      await page.setViewportSize({width, height});
      await expect(link).toBeVisible();
      const overflow = await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `document overflow with Overview toggle at ${width}`).toBeLessThanOrEqual(0);
    }
  });

  /* -------------------------------------------------------------------------------------
   * Admin DELETE AGENT: confirmation, backend delete/pending, toast, refresh + despawn FX.
   * ----------------------------------------------------------------------------------- */

  type DeleteStubState = {
    requests: Array<{method: string; body: {expected_revision?: number} | null}>;
    mode: "deleted" | "pending" | "error";
  };

  function deleteAgentStub(page: Page, state: DeleteStubState & {current: StudioSnapshot}) {
    return page.route("**/v1/agents/agent-w1", async (route: Route) => {
      const request = route.request();
      if (request.method() === "GET") {
        state.requests.push({method: "GET", body: null});
        return route.fulfill({
          status: 200, contentType: "application/json",
          body: JSON.stringify({data: {id: "agent-w1", display_name: "Ada", revision: 3}}),
        });
      }
      if (request.method() === "DELETE") {
        const body = JSON.parse(request.postData() ?? "{}") as {expected_revision?: number};
        state.requests.push({method: "DELETE", body});
        if (state.mode === "error") {
          return route.fulfill({
            status: 409, contentType: "application/json",
            body: JSON.stringify({error: {
              code: "agent_has_active_runs", message: "agent has active runs", retryable: false,
            }}),
          });
        }
        if (state.mode === "pending") {
          return route.fulfill({
            status: 202, contentType: "application/json",
            body: JSON.stringify({data: {
              deleted: false, pending: true, status: "delete_pending",
              agent_id: "agent-w1", control_ids: ["ctl-delete-1"], run_ids: ["run-w1"],
            }}),
          });
        }
        state.current = snapshotOf(baseAgents().filter(agent => agent.id !== "agent-w1"));
        return route.fulfill({
          status: 200, contentType: "application/json",
          body: JSON.stringify({data: {
            deleted: true, pending: false, status: "deleted",
            agent_id: "agent-w1", principals_removed: 1,
          }}),
        });
      }
      return route.fallback();
    });
  }

  function baseAgents(): StudioAgent[] {
    return studioAgents();
  }

  test("non-admin Workfloor menu never offers DELETE AGENT", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page);
    await page.goto(HARNESS);
    await expect(page.locator(".station")).toHaveCount(12);
    await page.locator('.station[data-id="agent-w1"]').click({button: "right"});
    const menu = page.getByRole("menu", {name: "Actions for Ada"});
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem")).toHaveCount(3);
    await expect(menu.locator('[data-act="delete"]')).toHaveCount(0);
  });

  test("admin DELETE AGENT confirms, deletes immediately, shows AGENT DELETED and plays despawn",
    async ({page}) => {
      const state: DeleteStubState & {current: StudioSnapshot} = {
        requests: [], mode: "deleted", current: snapshot(),
      };
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({data: state.current}),
      }));
      await deleteAgentStub(page, state);
      await page.goto(`${HARNESS}?role=admin`);
      await expect(page.locator(".station")).toHaveCount(12);

      const station = page.locator('.station[data-id="agent-w1"]');
      await station.click({button: "right"});
      const menu = page.getByRole("menu", {name: "Actions for Ada"});
      const del = menu.locator('[data-act="delete"]');
      await expect(del).toBeVisible();
      await del.click();
      // Confirmation is a separate click; nothing is sent yet.
      await expect(menu.locator('[data-act="delete-confirm"]')).toContainText("CONFIRM DELETE ADA");
      expect(state.requests).toEqual([]);
      await menu.locator('[data-act="delete-confirm"]').click();

      await expect.poll(() => state.requests.filter(item => item.method === "DELETE").length)
        .toBe(1);
      const deleteRequest = state.requests.find(item => item.method === "DELETE");
      expect(deleteRequest?.body).toEqual({expected_revision: 3});
      await expect(page.getByTestId("wf-workfloor-notice")).toHaveText("AGENT DELETED");
      await expect(page.getByTestId("wf-workfloor-notice")).toHaveAttribute("role", "status");
      await expect(page.getByTestId("wf-station-menu")).toHaveCount(0);

      // studio.refresh() pulls the post-delete roster and the existing despawn ghost plays.
      await expect(page.locator('.station.wf-ghost[data-id="agent-w1"]')).toHaveCount(1);
      await expect(page.locator('.station.wf-ghost[data-id="agent-w1"]'))
        .toHaveAttribute("data-anim", /^deleted-/);
      await expect(page.locator('.station[data-id="agent-w1"]:not(.wf-ghost)')).toHaveCount(0);
      await expect(page.locator(".station.wf-ghost")).toHaveCount(0, {timeout: 5000});
      await expect(page.locator(".station")).toHaveCount(11);
    });

  test("admin DELETE AGENT with an active run shows DELETE SENT TO HARNESS and keeps the station",
    async ({page}) => {
      const state: DeleteStubState & {current: StudioSnapshot} = {
        requests: [], mode: "pending", current: snapshot(),
      };
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await routeStudio(page, state);
      await deleteAgentStub(page, state);
      await page.goto(`${HARNESS}?role=admin`);
      await expect(page.locator(".station")).toHaveCount(12);

      await page.locator('.station[data-id="agent-w1"]').click({button: "right"});
      const menu = page.getByRole("menu", {name: "Actions for Ada"});
      await menu.locator('[data-act="delete"]').click();
      await menu.locator('[data-act="delete-confirm"]').click();

      await expect.poll(() => state.requests.filter(item => item.method === "DELETE").length)
        .toBe(1);
      await expect(page.getByTestId("wf-workfloor-notice")).toHaveText("DELETE SENT TO HARNESS");
      await expect(page.getByTestId("wf-station-menu")).toHaveCount(0);
      // Pending means the harness still owns the run: the station stays, no ghost.
      await expect(page.locator(".station")).toHaveCount(12);
      await expect(page.locator(".station.wf-ghost")).toHaveCount(0);
    });

  test("admin DELETE AGENT error keeps the station and menu open for retry or cancel",
    async ({page}) => {
      const state: DeleteStubState & {current: StudioSnapshot} = {
        requests: [], mode: "error", current: snapshot(),
      };
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await routeStudio(page, state);
      await deleteAgentStub(page, state);
      await page.goto(`${HARNESS}?role=admin`);
      await expect(page.locator(".station")).toHaveCount(12);

      await page.locator('.station[data-id="agent-w1"]').click({button: "right"});
      const menu = page.getByRole("menu", {name: "Actions for Ada"});
      await menu.locator('[data-act="delete"]').click();
      const confirm = menu.locator('[data-act="delete-confirm"]');
      await confirm.click();

      const alert = menu.getByRole("alert");
      await expect(alert).toContainText("409: agent has active runs");
      await expect(menu).toBeVisible();
      await expect(confirm).toBeEnabled();
      await expect(page.locator(".station")).toHaveCount(12);
      await expect(page.locator(".station.wf-ghost")).toHaveCount(0);
      await expect(page.getByTestId("wf-workfloor-notice")).toHaveCount(0);

      // Retrying after the conflict settles deletes through the same confirmation step.
      state.mode = "deleted";
      await confirm.click();
      await expect.poll(() => state.requests.filter(item => item.method === "DELETE").length)
        .toBe(2);
      await expect(page.getByTestId("wf-workfloor-notice")).toHaveText("AGENT DELETED");
      await expect(page.locator('.station.wf-ghost[data-id="agent-w1"]')).toHaveCount(1);
    });

  test("spawn and despawn animations cover all six added and six deleted agents, then clean up",
    async ({page}) => {
      await page.setViewportSize({width: 1280, height: 900});
      const deletedIds = idsCovering("deleted", "gone");
      const addedIds = idsCovering("added", "fresh");
      const baseAgents = deletedIds.map((id, i) => studioAgent({
        id, display_name: `Leaver ${i}`, zone: "Build",
        description: "Test Engineer -- example agent", status: "idle", presence: "online",
      }));
      const nextAgents = addedIds.map((id, i) => studioAgent({
        id, display_name: `Joiner ${i}`, zone: "Review",
        description: "Ops Analyst -- example agent", status: "idle", presence: "online",
      }));
      const state = {current: snapshotOf(baseAgents)};
      await stub(page);
      await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({data: state.current}),
      }));
      await page.goto(HARNESS);
      await expect(page.locator(".station")).toHaveCount(6);
      await expect(page.locator(".station[data-anim]")).toHaveCount(0);
      expect(await page.evaluate(() =>
        Array.from(document.querySelectorAll(".station"))
          .every(el => !/wf-anim-/.test(el.className)))).toBe(true);

      state.current = snapshotOf(nextAgents);
      await page.getByTestId("harness-refresh").click();
      await expect(page.locator(".station[data-anim^='added-']")).toHaveCount(6, {timeout: 5000});
      await expect(page.locator(".station.wf-ghost[data-anim^='deleted-']")).toHaveCount(6);
      const running = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".station[data-anim]")).map(el => ({
          key: el.getAttribute("data-anim"),
          anims: el.getAnimations({subtree: true}).length,
          children: el.querySelectorAll(".stage > .wf-anim-root, .stage > span").length,
        })));
      expect(running).toHaveLength(12);
      for (const entry of running) {
        expect(entry.anims, `animations for ${entry.key}`).toBeGreaterThan(0);
      }
      const addedKeys = await page.locator(".station[data-anim^='added-']").evaluateAll(
        els => els.map(el => el.getAttribute("data-anim")));
      const deletedKeys = await page.locator(".station.wf-ghost[data-anim^='deleted-']").evaluateAll(
        els => els.map(el => el.getAttribute("data-anim")));
      expect(new Set(addedKeys)).toEqual(new Set([
        "added-beam", "added-crt", "added-print", "added-hex", "added-rain", "added-swarm"]));
      expect(new Set(deletedKeys)).toEqual(new Set([
        "deleted-crt", "deleted-dissolve", "deleted-beam", "deleted-vhs",
        "deleted-packet", "deleted-portal"]));
      // The emptied Build room stays on the floor while the despawn ghosts play.
      await expect(page.locator('.room[data-zone="Build"] .station.wf-ghost')).toHaveCount(6);
      await expect(page.locator('.room[data-zone="Build"]')).toHaveCount(1);
      // Ghosts disappear and added stations settle once each animation's duration passes.
      await expect(page.locator(".station.wf-ghost")).toHaveCount(0, {timeout: 4000});
      await expect(page.locator(".station[data-anim]")).toHaveCount(0, {timeout: 4000});
      await expect(page.locator(".station")).toHaveCount(6);
      await expect(page.locator('.room[data-zone="Build"]')).toHaveCount(0);
      await expect(page.locator('.room[data-zone="Review"] .station')).toHaveCount(6);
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
