import {expect, test, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import type {StudioAgent, StudioSnapshot} from "../src/agent-studio";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const PORT = 5249;
const HARNESS = `http://127.0.0.1:${PORT}/tests/harness/workfloor.html`;
const STUDIO_ROUTE = "**/v1/projects/*/agent-studio*";
const SCREENS_ROUTE = "**/v1/projects/*/screens*";
const SCREEN_IMAGE_ROUTE = "**/v1/projects/*/agents/*/screen*";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64");

let server: ChildProcess | null = null;

function eightAgents(): StudioAgent[] {
  return Array.from({length: 8}, (_, index) => ({
    id: `agent-noca-${index + 1}`,
    display_name: `NOCA ${index + 1}`,
    base_color_token: "blue",
    effective_role: "worker",
    zone: "NOCA",
    description: null,
    runtime: "noca",
    status: "active",
    presence: "online",
    run_id: `run-noca-${index + 1}`,
    run_status: "running",
    current_task: {id: `task-noca-${index + 1}`, title: `Task ${index + 1}`, status: "running",
      progress: index === 7 ? null : 10 * (index + 1), summary: null},
    tasks: [],
    summary: null,
    summary_origin: null,
    tools: [],
    current_tool: null,
    recent_edits: [],
    screenshots: [],
    recent_activity: null,
  }));
}

function snapshot(): StudioSnapshot {
  const agents = eightAgents();
  return {
    project_id: "proj-1",
    generated_at: Math.floor(Date.now() / 1000),
    scope: "project",
    authority: "server",
    presence_basis: "heartbeat_last_seen_at",
    presence_thresholds_seconds: {online_within: 60, stale_within: 300},
    limits: {agents: 200, assignments: 200, activity: 50, edits: 50},
    truncated: {agents: false, assignments: false, activity: false, edits: false},
    counts: {agents: 8, online_agents: 8, active_runs: 8, assignments: 0, tasks_by_status: {}},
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

function screenFor(index: number, sha = "hash-a") {
  return {agent_id: `agent-noca-${index}`, run_id: `run-noca-${index}`, media_type: "image/png",
    width: 1, height: 1, size_bytes: 68, sha256: sha, alt_text: `Screen of NOCA ${index}`,
    updated_at: Math.floor(Date.now() / 1000)};
}

async function stub(page: Page, screens: (call: number) => unknown[],
  options: {screensError?: boolean; brokenAgent?: string} = {}) {
  const body = snapshot();
  await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({data: body})}));
  await page.route("**/v1/projects/*/workfloor-state-history*", (route: Route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({data: {project_id: "proj-1",
      generated_at: Math.floor(Date.now() / 1000), states: []}})}));
  await page.route("**/v1/projects/*/workfloor-messages*", (route: Route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({data: {items: [], cursor: null}})}));
  await page.route("**/v1/projects/*/mention-options*", (route: Route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({data: []})}));
  await page.route("**/v1/agents?*", (route: Route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({data: []})}));
  let calls = 0;
  await page.route(SCREENS_ROUTE, (route: Route) => {
    calls += 1;
    if (options.screensError) {
      return route.fulfill({status: 503, contentType: "application/json",
        body: JSON.stringify({error: {code: "unavailable", message: "unavailable"}})});
    }
    return route.fulfill({status: 200, contentType: "application/json",
      body: JSON.stringify({data: {project_id: "proj-1", screens: screens(calls), limit: 64}})});
  });
  await page.route(SCREEN_IMAGE_ROUTE, (route: Route) => options.brokenAgent
    && route.request().url().includes(`/${options.brokenAgent}/screen`)
    ? route.fulfill({status: 500, contentType: "application/json", body: "{}"})
    : route.fulfill({status: 200, contentType: "image/png", body: PNG}));
}

async function openWall(page: Page, width = 1280, height = 900) {
  await page.setViewportSize({width, height});
  await page.goto(HARNESS);
  await expect(page.locator(".workfloor")).toBeVisible();
  await expect(page.locator(".station")).toHaveCount(8);
  await page.getByRole("button", {name: "Agent screens"}).click();
  await expect(page.getByTestId("wf-screens-wall")).toBeVisible();
}

test.describe("workfloor screens wall", () => {
  test.beforeAll(async () => {
    server = spawn(process.execPath,
      ["node_modules/vite/bin/vite.js", "--port", String(PORT), "--strictPort",
        "--host", "127.0.0.1"], {cwd: DASHBOARD, stdio: "ignore"});
    for (let attempt = 0; attempt < 80; attempt++) {
      try {
        const response = await fetch(HARNESS);
        if (response.ok) return;
      } catch { /* waiting for vite */ }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error(`Harness server did not start at ${HARNESS}`);
  });

  test.afterAll(() => {
    server?.kill();
    server = null;
  });

  for (const width of [1280, 390]) test(`eight tiles with live frames at ${width}`, async ({page}) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await stub(page, () => [1, 2, 3, 4, 5, 6, 7].map(index => screenFor(index)));
    await openWall(page, width, width === 390 ? 844 : 900);
    await expect(page.getByTestId("wf-screen-tile")).toHaveCount(8);
    await expect(page.locator('[data-testid="wf-screen-tile"][data-has-screen="true"]')).toHaveCount(7);
    await expect(page.locator('[data-testid="wf-screen-tile"][data-has-screen="false"]')).toHaveCount(1);
    await expect(page.getByTestId("wf-screens-count")).toContainText("8 agents · 7 screens");
    // Provenance and computer-use legend travel with the wall header.
    await expect(page.getByTestId("wf-screens-note")).toHaveText("Runtime-provided frames · not evidence");
    await expect(page.getByTestId("wf-screens-wall").locator(".wf-screens-legend"))
      .toContainText("NOCA computer-use runtime");
    await expect(page.locator('[data-testid="wf-screen-tile"] .agent-screen-meta').first())
      .toContainText("self-reported");
    await expect.poll(() => page.locator(".agent-screen-img").first().evaluate(
      (element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });

  test("frames refresh on poll, tiles open the agent and the panel shows its live screen",
    async ({page}) => {
      let sha = "hash-a";
      await stub(page, () => [1, 2, 3, 4, 5, 6, 7, 8].map(index => screenFor(index, sha)));
      await openWall(page);
      await expect(page.locator(".agent-screen-img").first()).toHaveAttribute("src", /v=hash-a/);
      sha = "hash-b";
      await expect(page.locator(".agent-screen-img").first()).toHaveAttribute("src", /v=hash-b/,
        {timeout: 5000});
      await page.getByTestId("wf-screen-tile").first().click();
      await expect(page.getByTestId("wf-screens-wall")).toBeHidden();
      await expect(page.locator(".wf-panel")).toBeVisible();
      await expect(page.getByTestId("wf-panel-screen")).toBeVisible();
      await expect(page.getByTestId("wf-panel-screen").locator("img"))
        .toHaveAttribute("src", /agents\/agent-noca-1\/screen\?v=hash-b/);
    });

  test("close button hides the wall", async ({page}) => {
    await stub(page, () => [1, 2, 3, 4, 5, 6, 7, 8].map(index => screenFor(index)));
    await openWall(page);
    await page.getByTestId("wf-screens-wall").getByRole("button", {name: "Close"}).click();
    await expect(page.getByTestId("wf-screens-wall")).toBeHidden();
  });

  test("stations keep the pixel agents; the station menu opens a live view that closes on an outside click",
    async ({page}) => {
      await stub(page, () => [1, 2, 3, 4, 5, 6, 7].map(index => screenFor(index)));
      await page.setViewportSize({width: 1280, height: 900});
      await page.goto(HARNESS);
      await expect(page.locator(".workfloor")).toBeVisible();
      await expect(page.locator(".station")).toHaveCount(8);
      // The 8-bit agents stay on the floor: no screen replaces the pixel desk.
      await expect(page.locator(".station .pxdesk")).toHaveCount(8);
      await expect(page.locator(".station .stage-screen")).toHaveCount(0);
      // The agent name stays primary; a computer icon marks the NOCA runtime instead of a chip.
      await expect(page.locator('.station[data-id="agent-noca-1"] .plate-head b')).toContainText("NOCA 1");
      await expect(page.locator(".station .plate-head .computer-use-icon")).toHaveCount(8);
      await expect(page.locator(".station .wf-runtime-badge")).toHaveCount(0);
      const station = page.locator('.station[data-id="agent-noca-1"]');
      await station.click({button: "right"});
      const menu = page.getByTestId("wf-station-menu");
      await expect(menu).toBeVisible();
      await menu.locator('[data-act="screen"]').click();
      const view = page.getByTestId("wf-live-view");
      await expect(view).toBeVisible();
      await expect(view).toContainText("NOCA 1");
      await expect(view.locator("img")).toHaveAttribute("src", /agents\/agent-noca-1\/screen\?v=hash-a/);
      await expect.poll(() => view.locator("img").evaluate(
        (element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
      await expect(view).toContainText("not evidence");
      // Clicking the backdrop off the card dismisses the live view.
      await view.click({position: {x: 6, y: 6}});
      await expect(view).toHaveCount(0);
    });

  test("clicking a station shows the panel live screen; the frame opens the live view; clicking the floor closes both",
    async ({page}) => {
      await stub(page, () => [1, 2, 3, 4, 5, 6, 7, 8].map(index => screenFor(index)));
      await page.setViewportSize({width: 1280, height: 900});
      await page.goto(HARNESS);
      await expect(page.locator(".workfloor")).toBeVisible();
      await page.locator('.station[data-id="agent-noca-2"]').click();
      await expect(page.locator(".wf-panel")).toBeVisible();
      const frame = page.getByTestId("wf-panel-screen");
      await expect(frame.locator("img")).toHaveAttribute("src", /agents\/agent-noca-2\/screen\?v=hash-a/);
      await frame.getByRole("button", {name: "Open live view for NOCA 2"}).click();
      const view = page.getByTestId("wf-live-view");
      await expect(view).toBeVisible();
      await expect(view.locator("img")).toHaveAttribute("src", /agents\/agent-noca-2\/screen\?v=hash-a/);
      await page.keyboard.press("Escape");
      await expect(view).toHaveCount(0);
      // Clicking the empty floor ("clicking off") closes the station panel.
      await page.locator("main.map").click({position: {x: 4, y: 4}});
      await expect(page.locator(".wf-panel")).toHaveCount(0);
    });

  test("the wall and live view trap focus, inert the floor and return focus on close", async ({page}) => {
    await stub(page, () => [1, 2, 3, 4, 5, 6, 7, 8].map(index => screenFor(index)));
    await page.setViewportSize({width: 1280, height: 900});
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toBeVisible();
    // Wall: open from the Screens toggle, Tab stays inside, floor is inert, close returns to toggle.
    await page.getByRole("button", {name: "Agent screens"}).click();
    const wall = page.getByTestId("wf-screens-wall");
    await expect(wall).toBeVisible();
    const inside = () => page.evaluate(() => {
      const dialog = document.querySelector('[data-testid="wf-screens-wall"], [data-testid="wf-live-view"]');
      return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement));
    });
    expect(await inside()).toBe(true);
    for (let step = 0; step < 12; step += 1) {
      await page.keyboard.press("Tab");
      expect(await inside(), `tab ${step + 1} stays inside the dialog`).toBe(true);
    }
    const background = await page.evaluate(() => {
      const station = document.querySelector(".station");
      const inertHost = station?.closest("[inert]");
      return {inert: Boolean(inertHost), ariaHidden: inertHost?.getAttribute("aria-hidden") ?? ""};
    });
    expect(background.inert).toBe(true);
    expect(background.ariaHidden).toBe("true");
    await wall.getByRole("button", {name: "Close"}).click();
    await expect(wall).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? ""))
      .toBe("Agent screens");
    // Live view from the station menu: focus stays inside and returns to the station.
    await page.locator('.station[data-id="agent-noca-1"]').click({button: "right"});
    await page.getByTestId("wf-station-menu").locator('[data-act="screen"]').click();
    const view = page.getByTestId("wf-live-view");
    await expect(view).toBeVisible();
    expect(await inside()).toBe(true);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    expect(await inside()).toBe(true);
    const viewBackground = await page.evaluate(() =>
      Boolean(document.querySelector(".station")?.closest("[inert]")));
    expect(viewBackground).toBe(true);
    await page.keyboard.press("Escape");
    await expect(view).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => ({
      id: (document.activeElement as HTMLElement | null)?.dataset.id ?? "",
    }))).toEqual({id: "agent-noca-1"});
    // Live view from the panel frame returns focus to the frame button.
    await page.locator('.station[data-id="agent-noca-2"]').click();
    const frameButton = page.getByTestId("wf-panel-screen")
      .getByRole("button", {name: "Open live view for NOCA 2"});
    await frameButton.click();
    await expect(view).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(view).toHaveCount(0);
    await expect.poll(() => page.evaluate(() =>
      document.activeElement?.getAttribute("aria-label") ?? "")).toBe("Open live view for NOCA 2");
  });

  test("the panel surfaces Live screen first with an expand affordance and caption in view", async ({page}) => {
    await stub(page, () => [1, 2, 3, 4, 5, 6, 7, 8].map(index => screenFor(index)));
    for (const [width, height] of [[1280, 900], [390, 844]] as const) {
      await page.setViewportSize({width, height});
      await page.goto(HARNESS);
      await expect(page.locator(".workfloor")).toBeVisible();
      await page.locator('.station[data-id="agent-noca-2"]').click();
      const panel = page.locator(".wf-panel");
      await expect(panel).toBeVisible();
      const frame = page.getByTestId("wf-panel-screen");
      await expect(frame).toBeVisible();
      // The frame block precedes Runtime binding and Settings in document order.
      const precedes = await frame.evaluate(element => {
        const detail = document.querySelector('[data-testid="wf-runtime-detail"]');
        if (!detail) return true;
        return Boolean(element.compareDocumentPosition(detail) & Node.DOCUMENT_POSITION_FOLLOWING);
      });
      expect(precedes).toBe(true);
      await expect(frame.locator(".wf-live-screen-hint")).toContainText("Open live view");
      // Frame and provenance caption are inside the visible panel viewport without scrolling.
      const visible = await frame.evaluate(element => {
        const panel = element.closest(".wf-panel")!;
        const box = element.getBoundingClientRect();
        const host = panel.getBoundingClientRect();
        const caption = element.querySelector("small")!.getBoundingClientRect();
        return {
          frameTop: box.top >= host.top - 1,
          captionBottom: caption.bottom <= host.bottom + 1,
        };
      });
      expect(visible.frameTop, `frame visible at ${width}`).toBe(true);
      expect(visible.captionBottom, `caption visible at ${width}`).toBe(true);
    }
  });

  test("broken frames show Frame unavailable in the panel and live view", async ({page}) => {
    await stub(page, () => [1, 2, 3, 4, 5, 6, 7, 8].map(index => screenFor(index)),
      {brokenAgent: "agent-noca-2"});
    await page.setViewportSize({width: 1280, height: 900});
    await page.goto(HARNESS);
    await expect(page.locator(".workfloor")).toBeVisible();
    await page.locator('.station[data-id="agent-noca-2"]').click();
    const frame = page.getByTestId("wf-panel-screen");
    await expect(frame).toHaveAttribute("data-frame-state", "failed");
    await expect(frame.getByTestId("agent-frame-failed")).toContainText("Frame unavailable");
    await expect(frame.locator("img")).toHaveCount(0);
    await expect(frame.locator(":scope > small")).toContainText("unavailable · not evidence");
    await frame.getByRole("button", {name: "Open live view for NOCA 2"}).click();
    const view = page.getByTestId("wf-live-view");
    await expect(view).toBeVisible();
    await expect(view.getByTestId("agent-frame-failed")).toContainText("Frame unavailable");
    await expect(view.locator("img")).toHaveCount(0);
    await expect(view).toContainText("Runtime-provided frame unavailable");
  });

  test("the wall reports an index failure and distinguishes it from No screen yet", async ({page}) => {
    await stub(page, () => [], {screensError: true});
    await openWall(page);
    await expect(page.getByTestId("wf-screens-wall").getByRole("alert"))
      .toContainText("Screens unavailable");
    await expect(page.locator('[data-testid="wf-screen-tile"] [data-frame-state="absent"]').first())
      .toHaveText("Screen index unavailable");
    await expect(page.locator('[data-testid="wf-screen-tile"] [data-frame-state="absent"]')
      .filter({hasText: /^No screen yet$/})).toHaveCount(0);
  });

  test("touch targets for wall and live view controls reach 44px on a phone", async ({page}) => {
    await stub(page, () => [1, 2, 3, 4, 5, 6, 7, 8].map(index => screenFor(index)));
    await openWall(page, 390, 844);
    const wallClose = await page.locator(".wf-screens-close").boundingBox();
    expect(wallClose?.height ?? 0).toBeGreaterThanOrEqual(44);
    await page.getByTestId("wf-screen-tile").first().click();
    const frame = page.getByTestId("wf-panel-screen");
    await expect(frame).toBeVisible();
    await frame.getByRole("button", {name: "Open live view for NOCA 1"}).click();
    const view = page.getByTestId("wf-live-view");
    await expect(view).toBeVisible();
    const viewClose = await view.locator(".wf-live-view-close").boundingBox();
    expect(viewClose?.height ?? 0).toBeGreaterThanOrEqual(44);
  });
});
