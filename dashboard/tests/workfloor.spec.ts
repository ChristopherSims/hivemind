import {expect, test, type ElementHandle, type Page, type Route} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {
  buildRooms, deskSprite, filterMatches, NEON_WINDOW_DEFAULT, NEON_WINDOW_PLAN, pixelSprite,
  plateStatus, roleLabelOf, roomName, sortCards, spriteRects, stateCounts, stateSince,
  taskElapsed, taskIsComplete, taskStartAt, windowPlan, workfloorCard, workfloorState,
  WORKFLOOR_STATES, type WorkfloorHistoryRow,
} from "../src/workfloor-model";
import type {StudioAgent, StudioSnapshot} from "../src/agent-studio";

function agent(over: Partial<StudioAgent>): StudioAgent {
  return {
    id: "a1", display_name: "Ada", effective_role: "worker", status: "idle",
    presence: "online", run_id: null, run_status: null, current_task: null, tasks: [],
    summary: null, tools: [], current_tool: null, recent_edits: [], recent_activity: null,
    screenshots: [], ...over,
  };
}

test("state derivation reuses the studio's measured rules", () => {
  expect(workfloorState(agent({status: "idle"}))).toBe("idle");
  expect(workfloorState(agent({run_id: "r1", run_status: "running", presence: "online"}))).toBe("working");
  // live run with stale heartbeat needs attention (needsAttention rule)
  expect(workfloorState(agent({run_id: "r1", run_status: "running", presence: "stale"}))).toBe("attention");
  expect(workfloorState(agent({status: "blocked"}))).toBe("attention");
  expect(workfloorState(agent({status: "failed"}))).toBe("attention");
  expect(workfloorState(agent({presence: "offline"}))).toBe("offline");
  expect(workfloorState(agent({presence: "unknown"}))).toBe("unknown");
  expect(WORKFLOOR_STATES).toEqual(["working", "attention", "idle", "offline", "unknown"]);
});

test("cards never invent progress, ETA or tokens", () => {
  const unknown = workfloorCard(agent({run_id: "r1", run_status: "running"}));
  expect(unknown.progress).toBeNull();
  expect(unknown.progressKnown).toBe(false);
  const known = workfloorCard(agent({
    run_id: "r1", run_status: "running",
    current_task: {id: "t1", title: "Token rotation", status: "running", progress: 40, summary: null},
  }));
  expect(known.progress).toBe(40);
  expect(known.progressKnown).toBe(true);
  expect(known.task).toBe("Token rotation");
  expect("tokens" in known).toBe(false);
  expect("eta" in known).toBe(false);
});

test("roleLabelOf reads the leading description clause, caps at two words, falls back honestly", () => {
  expect(roleLabelOf(agent({description: "Ops Analyst -- example agent (seeded demo data)"})))
    .toBe("Ops Analyst");
  expect(roleLabelOf(agent({description: "Frontend Engineer - builds layout"}))).toBe("Frontend Engineer");
  expect(roleLabelOf(agent({description: "Data Engineer · owns pipelines"}))).toBe("Data Engineer");
  expect(roleLabelOf(agent({description: "Security Reviewer: audits"}))).toBe("Security Reviewer");
  expect(roleLabelOf(agent({description: "Technical Writer\nwrites docs"}))).toBe("Technical Writer");
  // Whitespace is collapsed and extra words beyond two are dropped.
  expect(roleLabelOf(agent({description: "  Lead   Data   Science   Engineer  -- x "}))).toBe("Lead Data");
  // Absent, null, blank or empty leading clause falls back to the role rule.
  for (const description of [undefined, null, "", "   ", " -- no role"]) {
    expect(roleLabelOf(agent({description, effective_role: "worker"}))).toBe("Agent");
    expect(roleLabelOf(agent({description, effective_role: "nexus"}))).toBe("Coordinator");
  }
  // workfloorCard exposes the derived label.
  expect(workfloorCard(agent({description: "Ops Analyst -- example agent"})).roleLabel)
    .toBe("Ops Analyst");
});

test("plateStatus maps states and task completion without inventing progress", () => {
  const working = (over: Partial<StudioAgent>) => workfloorCard(agent({
    run_id: "r1", run_status: "running", presence: "online", ...over}));
  expect(plateStatus(working({
    current_task: {id: "t1", title: "Token rotation", status: "running", progress: 40, summary: null},
  }))).toEqual({kind: "progress", label: "40%", progress: 40});
  expect(plateStatus(working({
    current_task: {id: "t1", title: "Token rotation", status: "running", progress: 140, summary: null},
  }))).toEqual({kind: "progress", label: "100%", progress: 100});
  expect(plateStatus(working({}))).toEqual({kind: "indeterminate", label: "PROGRESS UNKNOWN", progress: null});
  expect(plateStatus(working({current_task: {id: "t1", title: "Ship", status: "running",
    progress: null, summary: null}})))
    .toEqual({kind: "indeterminate", label: "PROGRESS UNKNOWN", progress: null});

  for (const status of ["completed", "complete", "done", "Completed"]) {
    expect(plateStatus(working({current_task: {id: "t1", title: "Ship", status,
      progress: 100, summary: null}})))
      .toEqual({kind: "complete", label: "COMPLETE", progress: null});
    expect(taskIsComplete(agent({current_task: {id: "t1", title: "Ship", status,
      progress: 100, summary: null}}))).toBe(true);
  }
  expect(plateStatus(workfloorCard(agent({status: "idle", presence: "online"}))))
    .toEqual({kind: "idle", label: "IDLE", progress: null});
  expect(plateStatus(workfloorCard(agent({status: "failed", presence: "offline"}))))
    .toEqual({kind: "attention", label: "ATTENTION", progress: null});
  expect(plateStatus(workfloorCard(agent({presence: "offline"}))))
    .toEqual({kind: "offline", label: "OFFLINE", progress: null});
  expect(plateStatus(workfloorCard(agent({presence: "unknown"}))))
    .toEqual({kind: "unknown", label: "UNKNOWN", progress: null});
});

test("taskStartAt uses the earliest finite history row for the agent's current task_id", () => {
  const row = (agent_id: string, task_id: string | null, observed_at: number): WorkfloorHistoryRow => ({
    agent_id, state: "working", reason: "run_running", run_id: "run-x", run_status: "running",
    presence: "online", task_id, progress: 40, observed_at,
  });
  const rows = [
    row("a", "task-1", 300), row("a", "task-1", 100), row("a", "task-old", 50),
    row("b", "task-1", 20), row("a", "task-1", Number.NaN),
  ];
  expect(taskStartAt(rows, "a", "task-1")).toBe(100);
  expect(taskStartAt(rows, "b", "task-1")).toBe(20);
  expect(taskStartAt(rows, "a", "task-missing")).toBeNull();
  expect(taskStartAt(rows, "a", null)).toBeNull();
  expect(taskStartAt([], "a", "task-1")).toBeNull();
});

test("taskElapsed formats durations like ageLabel without 'ago'", () => {
  const now = 1_000_000_000;
  expect(taskElapsed(now - 2, now * 1000)).toBe("just now");
  expect(taskElapsed(now - 45, now * 1000)).toBe("45s");
  expect(taskElapsed(now - 240, now * 1000)).toBe("4m");
  expect(taskElapsed(now - 4320, now * 1000)).toBe("1h 12m");
  expect(taskElapsed(now - 3600, now * 1000)).toBe("1h");
  expect(taskElapsed(now - 2 * 86400 - 3 * 3600, now * 1000)).toBe("2d 3h");
  expect(taskElapsed(Number.NaN, now * 1000)).toBeNull();
});

test("rooms: zoneless fallback keeps coordination then studio", () => {
  const workers = [agent({id: "w1"}), agent({id: "w2"})];
  const nexus = agent({id: "n1", effective_role: "nexus", presence: "offline"});
  expect(roomName(nexus)).toBe("Coordination");
  expect(roomName(agent({}))).toBe("Studio");
  expect(buildRooms(workers).map(r => r.name)).toEqual(["Studio"]);
  expect(buildRooms([...workers, nexus]).map(r => r.name)).toEqual(["Coordination", "Studio"]);
  const counts = stateCounts(buildRooms([...workers, nexus]));
  expect(counts.idle).toBe(2);
  expect(counts.offline).toBe(1);
});

test("roomName: an explicit zone wins over role, blank zone falls back", () => {
  // An explicit zone wins even for the nexus holder.
  expect(roomName(agent({effective_role: "nexus", zone: "Coordination"}))).toBe("Coordination");
  expect(roomName(agent({effective_role: "nexus", zone: "Build"}))).toBe("Build");
  expect(roomName(agent({zone: "Platform"}))).toBe("Platform");
  // Zone is trimmed; whitespace-only or empty zones fall back to the role rule.
  expect(roomName(agent({zone: "  Research  "}))).toBe("Research");
  expect(roomName(agent({effective_role: "nexus", zone: "   "}))).toBe("Coordination");
  expect(roomName(agent({zone: "   "}))).toBe("Studio");
  expect(roomName(agent({zone: ""}))).toBe("Studio");
  expect(roomName(agent({zone: null}))).toBe("Studio");
});

test("buildRooms: zoned roster orders Build, Coordination, Review, Research with counts 3/2/3/4", () => {
  const roster = [
    agent({id: "ada", zone: "Build", run_id: "r", run_status: "running", presence: "online"}),
    agent({id: "bram", zone: "Build", run_id: "r", run_status: "running", presence: "online"}),
    agent({id: "cleo", zone: "Build", run_id: "r", run_status: "running", presence: "online"}),
    agent({id: "nexus", effective_role: "nexus", zone: "Coordination", run_id: "r", run_status: "running", presence: "online"}),
    agent({id: "fay", zone: "Coordination"}),
    agent({id: "dax", zone: "Review", status: "failed", presence: "offline"}),
    agent({id: "elin", zone: "Review", run_id: "r", run_status: "running", presence: "stale"}),
    agent({id: "gus", zone: "Review"}),
    agent({id: "hana", zone: "Research", presence: "offline"}),
    agent({id: "ivo", zone: "Research", presence: "offline"}),
    agent({id: "jae", zone: "Research", presence: "unknown"}),
    agent({id: "kai", zone: "Research", presence: "unknown"}),
  ];
  const rooms = buildRooms(roster);
  expect(rooms.map(r => r.name)).toEqual(["Build", "Coordination", "Review", "Research"]);
  expect(rooms.map(r => r.cards.length)).toEqual([3, 2, 3, 4]);
  // Cards are state-sorted inside each room: working -> attention -> idle -> offline -> unknown.
  expect(rooms[0].cards.map(c => c.state)).toEqual(["working", "working", "working"]);
  expect(rooms[1].cards.map(c => c.state)).toEqual(["working", "idle"]);
  expect(rooms[2].cards.map(c => c.state)).toEqual(["attention", "attention", "idle"]);
  expect(rooms[3].cards.map(c => c.state)).toEqual(["offline", "offline", "unknown", "unknown"]);
  const counts = stateCounts(rooms);
  expect(counts).toEqual({working: 4, attention: 2, idle: 2, offline: 2, unknown: 2});
});

test("buildRooms: custom zones sort alphabetically after the known rooms", () => {
  const rooms = buildRooms([
    agent({id: "z1", zone: "Zeta"}),
    agent({id: "s1", zone: "Studio"}),
    agent({id: "a1", zone: "Alpha"}),
    agent({id: "b1", zone: "Build"}),
    agent({id: "r1", zone: "Review"}),
  ]);
  expect(rooms.map(r => r.name)).toEqual(["Build", "Review", "Studio", "Alpha", "Zeta"]);
});

test("buildRooms: unknown or blank zones fall back to Coordination/Studio", () => {
  const nexus = agent({id: "n1", effective_role: "nexus", zone: "  "});
  const worker = agent({id: "w1", zone: ""});
  const rooms = buildRooms([worker, nexus]);
  expect(rooms.map(r => r.name)).toEqual(["Coordination", "Studio"]);
  expect(rooms[0].cards.map(c => c.id)).toEqual(["n1"]);
  expect(rooms[1].cards.map(c => c.id)).toEqual(["w1"]);
});

test("workfloorCard maps zone: trimmed non-empty string else null", () => {
  expect(workfloorCard(agent({zone: " Build "})).zone).toBe("Build");
  expect(workfloorCard(agent({zone: "Research"})).zone).toBe("Research");
  expect(workfloorCard(agent({zone: "   "})).zone).toBeNull();
  expect(workfloorCard(agent({zone: ""})).zone).toBeNull();
  expect(workfloorCard(agent({zone: null})).zone).toBeNull();
  expect(workfloorCard(agent({})).zone).toBeNull();
});

test("cards sort working -> attention -> idle -> offline -> unknown inside a room", () => {
  const cards = [
    workfloorCard(agent({id: "u", presence: "unknown"})),
    workfloorCard(agent({id: "o", presence: "offline"})),
    workfloorCard(agent({id: "i"})),
    workfloorCard(agent({id: "a", status: "blocked"})),
    workfloorCard(agent({id: "w", run_id: "r", run_status: "running", presence: "online"})),
  ];
  expect(sortCards(cards).map(c => c.id)).toEqual(["w", "a", "i", "o", "u"]);
});

test("filter matching is by derived state", () => {
  const card = workfloorCard(agent({run_id: "r", run_status: "running", presence: "online"}));
  expect(filterMatches(card, "all")).toBe(true);
  expect(filterMatches(card, "working")).toBe(true);
  expect(filterMatches(card, "attention")).toBe(false);
});

test("stateSince keeps the newest finite observed_at per agent in any row order", () => {
  expect(stateSince([])).toEqual({});

  const row = (agent_id: string, observed_at: number): WorkfloorHistoryRow => ({
    agent_id, state: "working", reason: "run_running", run_id: "run-x", run_status: "running",
    presence: "online", task_id: "task-x", progress: 40, observed_at,
  });

  expect(stateSince([row("a", 100), row("a", 300), row("a", 200)])).toEqual({a: 300});
  expect(stateSince([row("a", 200), row("b", 50), row("a", 150), row("b", 250)]))
    .toEqual({a: 200, b: 250});
  // A single row per agent is kept as-is.
  expect(stateSince([row("a", 12.5)])).toEqual({a: 12.5});
  // Non-finite observed_at values are ignored, even when they are the only row for an agent.
  expect(stateSince([
    row("a", 100),
    row("a", Number.NaN),
    row("a", Number.POSITIVE_INFINITY),
    row("b", Number.NEGATIVE_INFINITY),
  ])).toEqual({a: 100});
});

test("pixel people sprites are deterministic per agent id, 10x11 mockup sprites, varied across a roster", () => {
  const a = pixelSprite("agent-1");
  expect(a).toEqual(pixelSprite("agent-1"));
  expect(a.rows).toHaveLength(11);
  for (const row of a.rows) expect(row).toHaveLength(10);

  const allowed = new Set([".", "h", "H", "b", "s", "e", "g", "m", "c"]);
  for (const row of a.rows) for (const ch of row) expect(allowed.has(ch)).toBe(true);

  // Every person has hair, skin, a mouth and a shirt; eyes or glasses cover the face.
  const chars = new Set(a.rows.join(""));
  for (const ch of ["h", "s", "m", "c"]) expect(chars.has(ch)).toBe(true);
  expect(chars.has("e") || chars.has("g")).toBe(true);

  // Palette mirrors the mockup's avatarPal: hair takes the card's --wf-agent colour,
  // light/dark shades are color-mixes of it, and skin/shirt are solid hexes.
  expect(a.palette.h).toContain("var(--wf-agent");
  expect(a.palette.H).toContain("color-mix");
  expect(a.palette.b).toContain("color-mix");
  expect(a.palette.s).toMatch(/^#[0-9a-f]{6}$/);
  expect(a.palette.c).toMatch(/^#[0-9a-f]{6}$/);
  expect(["#3f5bd0", "#237a68", "#6a4bb4", "#b54a47", "#4a7a30", "#9c4580"]).toContain(a.palette.c);

  // A 12-agent roster must not be clones: more than one head variant, skin and shirt appear.
  const roster = Array.from({length: 12}, (_, index) => pixelSprite(`agent-w${index + 1}`));
  const variants = new Set(roster.map(sprite => sprite.rows.slice(0, 8).join("\n")));
  const skins = new Set(roster.map(sprite => sprite.palette.s));
  const shirts = new Set(roster.map(sprite => sprite.palette.c));
  expect(variants.size).toBeGreaterThan(1);
  expect(skins.size).toBeGreaterThan(1);
  expect(shirts.size).toBeGreaterThan(1);
});

test("the neon desk sprite is the mockup 14x6 monitor and keyboard in the agent colour", () => {
  const desk = deskSprite();
  expect(desk.rows).toHaveLength(6);
  for (const row of desk.rows) expect(row).toHaveLength(14);
  expect(desk.palette.l).toBe("#e6b878");
  expect(desk.palette.D).toBe("#7a5442");
  expect(desk.palette.k).toBe("#0a0e1e");
  expect(desk.palette.g).toContain("var(--wf-agent");
  // The screen glyph is present on the desk row and takes the agent colour.
  expect(desk.rows[4]).toContain("gg");
});

test("spriteRects run-length merges rows and never renders dots", () => {
  expect(spriteRects(["..hh..", "s.ss.s"], {h: "#111111", s: "#222222"})).toEqual([
    {x: 2, y: 0, w: 2, fill: "#111111"},
    {x: 0, y: 1, w: 1, fill: "#222222"},
    {x: 2, y: 1, w: 2, fill: "#222222"},
    {x: 5, y: 1, w: 1, fill: "#222222"},
  ]);
  // A glyph missing from the palette falls back to the mockup's magenta, never omitted.
  expect(spriteRects(["x"], {})).toEqual([{x: 0, y: 0, w: 1, fill: "#ff00ff"}]);
  // Merging matches the mockup sprite(): one rect per horizontal run.
  const desk = spriteRects(deskSprite().rows, deskSprite().palette);
  expect(desk.length).toBeGreaterThan(0);
  expect(desk.length).toBeLessThan(6 * 14);
});

test("window plans are data-driven per zone with Research mapped to Discovery and a default", () => {
  for (const zone of ["Build", "Coordination", "Review", "Research", "Discovery"]) {
    expect(windowPlan(zone)).toHaveLength(4);
    expect(windowPlan(zone)).toBe(NEON_WINDOW_PLAN[zone]);
  }
  // Build's right-far window is the only dark one; Coordination has three lit windows.
  expect(windowPlan("Build").filter(win => win.lit)).toHaveLength(3);
  expect(windowPlan("Build").find(win => win.side === "right" && win.offset === 64)?.lit).toBe(false);
  expect(windowPlan("Coordination").filter(win => win.lit)).toHaveLength(3);
  // Research has no mockup zone of its own: it uses the Discovery plan.
  expect(windowPlan("Research")).toEqual(windowPlan("Discovery"));
  // Studio and any unknown room name fall back to the default plan instead of throwing.
  expect(windowPlan("Studio")).toBe(NEON_WINDOW_DEFAULT);
  expect(windowPlan("Some Future Zone")).toBe(NEON_WINDOW_DEFAULT);
});

/**
 * App-level contracts: the Workfloor tab is a project view (its URL says so), reloading that
 * URL boots the shell rather than a JSON 404, and the Workfloor is Neon only (no theme
 * preference, no Studio markup). The fixture project may hold zero agents, so these tests
 * never assume stations exist -- the populated rendering is owned by workfloor-harness.spec.ts.
 */
function fixture() {
  return JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
}

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(fixture().token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
}

test("the Workfloor project view renders its panel without a shell tab", async ({page}) => {
  await signIn(page);
  const project = page.url().match(/projects\/([^/]+)/)?.[1];
  expect(project).toBeTruthy();

  await expect(page.locator(".tabs").getByRole("button", {name: "Workfloor", exact: true}))
    .toHaveCount(0);
  const fullView = page.getByRole("button", {name: "Workfloor full view"});
  await expect(fullView.locator(".wf-pixel-icon")).toBeVisible();
  await expect(fullView).toContainText("Workfloor");

  await page.goto(`/projects/${project}/workfloor`);
  await expect(page).toHaveURL(new RegExp(`/projects/${project}/workfloor`));
  await expect(page.locator(".workfloor")).toBeVisible({timeout: 10_000});
  await expect(page.getByText(/404: not found/)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});

test("the Workfloor is Neon only, stays neon across reload, and the URL reload boots the shell",
  async ({page}) => {
    await signIn(page);
    const project = page.url().match(/projects\/([^/]+)/)?.[1];
    expect(project).toBeTruthy();

    const response = await page.goto(`/projects/${project}/workfloor`);
    expect(response?.status()).toBe(200);
    const root = page.locator(".workfloor");
    await expect(root).toBeVisible({timeout: 10_000});
    await expect(root).toHaveAttribute("data-wf-theme", "neon");
    await expect(page.locator(".wf-neon")).toBeVisible();

    // No theme control and no Studio markup anywhere in the Workfloor.
    await expect(page.locator(".wf-theme")).toHaveCount(0);
    await expect(page.locator(".wf-head")).toHaveCount(0);
    await expect(page.locator(".wf-strip")).toHaveCount(0);
    await expect(page.locator(".wf-card")).toHaveCount(0);
    await expect(page.locator(".wf-rooms")).toHaveCount(0);

    await page.reload();
    await expect(page.locator(".workfloor")).toBeVisible({timeout: 10_000});
    await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
    await expect(page.locator(".wf-neon")).toBeVisible();
    await expect(page.locator(".wf-theme")).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("hivemind.workfloor.theme"))).toBeNull();
  });

/* ---------------------------------------------------------------------------------------
 * Vertical scrolling regression.
 *
 * The Workfloor renders straight into the shell's fixed-height flex column (`.workspace`),
 * which does not scroll on desktop. Every other view owns its vertical scroller
 * (`.timeline`, `.memory-workspace`, `.admin-workspace` use flex:1/min-height:0/overflow:auto).
 * `.workfloor { overflow: hidden }` instead clipped tall rosters and, because an overflow
 * scroll container's automatic minimum size is 0, shrank the section to the pane so neither
 * the section, `.workspace` nor the document could scroll. The fixture has 3 agents, so this
 * stubs a 24-agent roster to make the overflow unambiguous at every test viewport.
 *
 * The test does not hard-code which element scrolls: on the desktop shell that is the
 * Workfloor section (flex:1/min-height:0/overflow-y:auto, like .admin-workspace), while at
 * <=800px the shell's auto-height grid makes the document the scroller (like every other
 * tab). It resolves the nearest real scroll container and drives the wheel and PageDown
 * against it, so a fix that moves the scroller still satisfies the contract and the old
 * `overflow: hidden` CSS fails it.
 * ------------------------------------------------------------------------------------- */

const STUDIO_ROUTE = "**/v1/projects/*/agent-studio*";
const HISTORY_ROUTE = "**/v1/projects/*/workfloor-state-history*";

function snapshot(agents: StudioAgent[]): StudioSnapshot {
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
      online_agents: agents.filter(item => item.presence === "online").length,
      active_runs: agents.filter(item => item.run_id !== null && item.run_status === "running").length,
      assignments: 0,
      tasks_by_status: {},
    },
    agents,
    assignments: [],
    recent_activity: [],
    recent_edits: [],
    recent_screenshots: [],
    preview: {mode: "operator_configured", authority: "client", note: "stubbed for scroll test"},
    honesty: {},
    snapshot_cursor: "cursor-1",
  };
}

/** One coordinator (Coordination room) plus 23 workers (Studio room): taller than any viewport. */
function tallRoster(): StudioAgent[] {
  const nexus = agent({
    id: "agent-nexus", display_name: "Nexus", effective_role: "nexus",
    status: "active", presence: "online", run_id: "run-x", run_status: "running",
    current_task: {id: "task-nexus", title: "Coordinate fleet", status: "running",
      progress: null, summary: null},
  });
  const workers = Array.from({length: 23}, (_, index) => agent({
    id: `agent-w${index + 1}`, display_name: `Worker ${index + 1}`,
    status: "active", presence: "online", run_id: "run-x", run_status: "running",
    current_task: {id: `task-w${index + 1}`, title: `Token rotation ${index + 1}`,
      status: "running", progress: 40, summary: null},
    current_tool: {name: "pytest", state: "active"},
  }));
  return [nexus, ...workers];
}

async function stubRoster(page: Page, project: string) {
  await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({data: snapshot(tallRoster())}),
  }));
  await page.route(HISTORY_ROUTE, (route: Route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({data: {
      project_id: project, generated_at: Math.floor(Date.now() / 1000), states: [],
    }}),
  }));
}

/**
 * The nearest vertically scrollable element at or above the Workfloor, or the page's
 * scrolling element if the view itself is not a scroller (the old behaviour).
 */
async function workfloorScroller(page: Page): Promise<ElementHandle<HTMLElement>> {
  const handle = await page.evaluateHandle(() => {
    let node: HTMLElement | null = document.querySelector(".workfloor");
    while (node) {
      const style = getComputedStyle(node);
      if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1) return node;
      node = node.parentElement;
    }
    return document.scrollingElement;
  });
  const element = handle.asElement();
  if (!element) throw new Error("no scroll container found around .workfloor");
  return element as ElementHandle<HTMLElement>;
}

test("a tall Workfloor scrolls by wheel and keyboard to the last room", async ({page}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({width: 1280, height: 900});
  await signIn(page);
  const project = page.url().match(/projects\/([^/]+)/)?.[1];
  expect(project).toBeTruthy();

  await stubRoster(page, project!);
  await page.goto(`/projects/${project}/workfloor`);
  await expect(page.locator(".station")).toHaveCount(24, {timeout: 10_000});
  await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");
  await expect(page.locator(".wf-theme")).toHaveCount(0);

  for (const [width, height] of [[1280, 900], [1024, 600], [390, 600]] as const) {
    await page.setViewportSize({width, height});
    const context = `neon @ ${width}x${height}`;

    const scroller = await workfloorScroller(page);
    // The roster must clearly overflow whatever element actually scrolls.
    const overflow = await scroller.evaluate(el => el.scrollHeight - el.clientHeight);
    expect(overflow, `content taller than the scroll container (${context})`).toBeGreaterThan(0);

    // Exactly one scrolling box on the path: no nested scrollers to trap the wheel.
    const nested = await scroller.evaluate(el => {
      let node = el.parentElement;
      let count = 0;
      while (node && node !== document.documentElement) {
        const style = getComputedStyle(node);
        if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1) count += 1;
        node = node.parentElement;
      }
      return count;
    });
    expect(nested, `no nested scroll container (${context})`).toBe(0);

    await scroller.evaluate(el => { el.scrollTop = 0; });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    // Mouse wheel over the view must move the scroll container itself.
    const view = await page.locator(".workfloor").boundingBox();
    expect(view).not.toBeNull();
    await page.mouse.move(view!.x + view!.width / 2, view!.y + Math.min(view!.height / 2, 140));
    await page.mouse.wheel(0, 2000);
    await expect.poll(() => scroller.evaluate(el => el.scrollTop),
      {message: `wheel scrolls the container (${context})`}).toBeGreaterThan(0);

    // Keep wheeling to the end of the content.
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const atBottom = await scroller.evaluate(el =>
        el.scrollTop + el.clientHeight >= el.scrollHeight - 1);
      if (atBottom) break;
      await page.mouse.wheel(0, 4000);
      await page.waitForTimeout(50);
    }
    await expect.poll(() => scroller.evaluate(el =>
      Math.ceil(el.scrollTop + el.clientHeight) >= el.scrollHeight),
      {message: `wheel reaches the bottom (${context})`}).toBe(true);

    // The last station and the last room are inside the viewport, not clipped away.
    const lastCard = await page.locator(".station").last().boundingBox();
    expect(lastCard, `last station box (${context})`).not.toBeNull();
    expect(lastCard!.y, `last station top in viewport (${context})`).toBeGreaterThanOrEqual(0);
    expect(lastCard!.y + lastCard!.height, `last station bottom in viewport (${context})`)
      .toBeLessThanOrEqual(height + 1);
    const lastRoom = await page.locator(".room").last().boundingBox();
    expect(lastRoom, `last room box (${context})`).not.toBeNull();
    expect(lastRoom!.y + lastRoom!.height, `last room footer in viewport (${context})`)
      .toBeLessThanOrEqual(height + 1);
    expect(lastRoom!.y + lastRoom!.height).toBeGreaterThan(0);

    // Keyboard: PageDown from a control inside the view scrolls the same container.
    await scroller.evaluate(el => { el.scrollTop = 0; });
    await page.locator('.fbtn[data-filter="all"]').focus();
    await page.keyboard.press("PageDown");
    await expect.poll(() => scroller.evaluate(el => el.scrollTop),
      {message: `PageDown scrolls the container (${context})`}).toBeGreaterThan(0);

    // The no-horizontal-overflow guarantee holds while the section is a scroller.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `no horizontal document overflow (${context})`).toBe(true);
  }
});

/**
 * App-level messaging contract against the fixture backend: the comms bar renders in flow
 * under the state legend, the standalone link targets /workfloor/<project>, and right-click
 * on a station sends an operator message that lands in the comms bar as a YOU -> AGENT line.
 */
test("the Workfloor project view shows the comms bar, right-click menu and sends an operator message",
  async ({page}) => {
    test.setTimeout(60_000);
    await page.setViewportSize({width: 1280, height: 900});
    await signIn(page);
    const project = page.url().match(/projects\/([^/]+)/)?.[1];
    expect(project).toBeTruthy();

    await page.goto(`/projects/${project}/workfloor`);
    await expect(page.locator(".workfloor")).toBeVisible({timeout: 10_000});
    const station = page.locator(".station").first();
    await expect(station).toBeVisible({timeout: 10_000});

    // Comms bar sits in flow directly under the state legend in DOM order and on screen.
    const legend = page.locator(".wf-neon .legend");
    const dock = page.getByTestId("wf-comms-bar");
    await expect(legend).toBeVisible();
    await expect(dock).toBeVisible();
    const order = await page.evaluate(() => {
      const legendEl = document.querySelector(".wf-neon .legend")!;
      const dockEl = document.querySelector(".comms-dock")!;
      return {
        follows: !!(legendEl.compareDocumentPosition(dockEl) & Node.DOCUMENT_POSITION_FOLLOWING),
        sameWrap: legendEl.parentElement === dockEl.parentElement,
      };
    });
    expect(order.follows).toBe(true);
    expect(order.sameWrap).toBe(true);
    const legendBox = await legend.boundingBox();
    const dockBox = await dock.boundingBox();
    expect(legendBox).not.toBeNull();
    expect(dockBox).not.toBeNull();
    expect(dockBox!.y).toBeGreaterThanOrEqual(legendBox!.y + legendBox!.height - 1);

    // Standalone link points at the standalone Workfloor page for this project.
    const link = page.locator(".wf-standalone-link");
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", `/workfloor/${project}`);
    await expect(link).toHaveAttribute("target", "_blank");

    // Right-click a station: context menu -> SEND MESSAGE -> composer.
    const agentId = await station.getAttribute("data-id");
    const agentName = ((await station.locator(".plate b").textContent()) ?? "").trim();
    expect(agentId).toBeTruthy();
    expect(agentName).toBeTruthy();

    await station.click({button: "right"});
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect(menu.locator('[data-act="message"]')).toContainText("SEND MESSAGE");
    await menu.locator('[data-act="message"]').click();

    const composer = page.getByTestId("wf-chat-composer");
    await expect(composer).toBeVisible();
    const input = composer.getByLabel("Message text");
    await expect(input).toBeFocused();
    const text = `Fixture ping ${Date.now()}`;
    await input.fill(text);
    await input.press("Enter");
    await expect(composer).toHaveCount(0, {timeout: 10_000});

    const line = page.locator(".comms-dock .cd-line", {hasText: text});
    await expect(line).toHaveCount(1, {timeout: 10_000});
    await expect(line.locator(".fromto")).toContainText("YOU");
    await expect(line.locator(".fromto")).toContainText(agentName.toUpperCase());
    await expect(page.locator(".fx-inc.you")).toContainText(`YOU -> ${agentName.toUpperCase()}`);
    await expect(page.locator(".fx-inc.you")).toContainText(text);

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  });
