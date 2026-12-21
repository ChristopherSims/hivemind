import {expect, test, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import type {StudioAgent, StudioSnapshot} from "../src/agent-studio";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const PORT = 5250;
const HARNESS = `http://127.0.0.1:${PORT}/tests/harness/agent-screens.html`;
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

function snapshot(agents: StudioAgent[] = eightAgents()): StudioSnapshot {
  return {
    project_id: "proj-1",
    generated_at: Math.floor(Date.now() / 1000),
    scope: "project",
    authority: "server",
    presence_basis: "heartbeat_last_seen_at",
    presence_thresholds_seconds: {online_within: 60, stale_within: 300},
    limits: {agents: 200, assignments: 200, activity: 50, edits: 50},
    truncated: {agents: false, assignments: false, activity: false, edits: false},
    counts: {agents: agents.length, online_agents: agents.length, active_runs: agents.length,
      assignments: 0, tasks_by_status: {}},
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

type StubOptions = {
  screens?: unknown[] | "error";
  brokenAgent?: string;
  agents?: StudioAgent[];
  imageBody?: Buffer;
};

async function stub(page: Page, options: StubOptions = {}) {
  const state = {screenCalls: 0};
  await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({data: snapshot(options.agents)})}));
  await page.route(SCREENS_ROUTE, (route: Route) => {
    state.screenCalls += 1;
    return options.screens === "error"
      ? route.fulfill({status: 503, contentType: "application/json",
          body: JSON.stringify({error: {code: "unavailable", message: "unavailable"}})})
      : route.fulfill({status: 200, contentType: "application/json",
          body: JSON.stringify({data: {project_id: "proj-1",
            screens: options.screens ?? [1, 2, 3, 4, 5, 6, 7].map(index => screenFor(index)),
            limit: 64}})});
  });
  await page.route(SCREEN_IMAGE_ROUTE, (route: Route) => route.request().url().includes(
    `/${options.brokenAgent}/screen`)
    ? route.fulfill({status: 500, contentType: "application/json", body: "{}"})
    : route.fulfill({status: 200, contentType: "image/png", body: options.imageBody ?? PNG}));
  return state;
}

test.describe("main Agent screens tab", () => {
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

  for (const width of [1280, 390]) test(`grid of agent screens at ${width}`, async ({page}) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.setViewportSize({width, height: width === 390 ? 844 : 900});
    await stub(page);
    await page.goto(HARNESS);
    await expect(page.getByTestId("agent-screens-view")).toBeVisible();
    await expect(page.getByTestId("agent-screen-tile")).toHaveCount(8);
    await expect(page.locator('[data-testid="agent-screen-tile"][data-has-screen="true"]')).toHaveCount(7);
    await expect(page.locator('[data-testid="agent-screen-tile"][data-has-screen="false"]')).toHaveCount(1);
    await expect(page.getByTestId("agent-screens-count")).toContainText("8 agents · 7 screens");
    // The monitor legend decodes the computer-use glyph next to agent names.
    await expect(page.getByTestId("computer-use-legend")).toContainText("NOCA computer-use runtime");
    await expect(page.locator(".agent-screen-tile .agent-screen-name .computer-use-icon")).toHaveCount(8);
    // Shared tile meta labels progress as self-reported and keeps PROGRESS UNKNOWN for null.
    const first = page.getByTestId("agent-screen-tile").first();
    await expect(first.locator(".agent-screen-meta")).toContainText("Running");
    await expect(first.locator(".agent-screen-meta")).toContainText("10% self-reported");
    await expect(page.getByTestId("agent-screen-tile").nth(7).locator(".agent-screen-meta"))
      .toContainText("Progress unknown");
    await expect(first).toHaveAttribute("aria-label", /NOCA 1, NOCA computer-use runtime, Running, 10% self-reported/);
    await expect.poll(() => page.locator(".agent-screen-img").first().evaluate(
      (element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });

  for (const theme of ["bento", "bento-dark"]) {
    test(`tiles keep readable contrast and a visible keyboard focus ring in ${theme}`, async ({page}) => {
      await page.setViewportSize({width: 1280, height: 900});
      await stub(page);
      await page.goto(`${HARNESS}?theme=${theme}`);
      await expect(page.getByTestId("agent-screen-tile")).toHaveCount(8);
      const contrast = await page.evaluate(() => {
        const parse = (value: string) => (value.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
        const luminance = ([r, g, b]: number[]) => {
          const channel = (raw: number) => {
            const v = raw / 255;
            return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
        };
        const opacityOf = (element: Element | null) => {
          let value = 1;
          let node = element;
          while (node instanceof HTMLElement) {
            value *= Number.parseFloat(getComputedStyle(node).opacity || "1");
            node = node.parentElement;
          }
          return value;
        };
        const ratio = (fg: number[], bg: number[], alpha: number) => {
          const blended = [0, 1, 2].map(index => fg[index] * alpha + bg[index] * (1 - alpha));
          const a = luminance(blended);
          const b = luminance(bg);
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        };
        const tile = document.querySelector<HTMLElement>(".agent-screen-tile")!;
        const background = parse(getComputedStyle(tile).backgroundColor);
        const name = tile.querySelector(".agent-screen-name")!;
        const meta = tile.querySelector(".agent-screen-meta")!;
        return {
          tileBackground: getComputedStyle(tile).backgroundColor,
          name: ratio(parse(getComputedStyle(name).color), background, opacityOf(name)),
          meta: ratio(parse(getComputedStyle(meta).color), background, opacityOf(meta)),
        };
      });
      expect(contrast.name, `agent name contrast in ${theme} (bg ${contrast.tileBackground})`)
        .toBeGreaterThanOrEqual(4.5);
      expect(contrast.meta, `meta contrast in ${theme} (bg ${contrast.tileBackground})`)
        .toBeGreaterThanOrEqual(4.5);
      // Keyboard focus on the first tile draws a visible outline.
      await page.keyboard.press("Tab");
      const focus = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement | null;
        const style = element ? getComputedStyle(element) : null;
        return {
          testId: element?.getAttribute("data-testid") ?? "",
          outlineStyle: style?.outlineStyle ?? "",
          outlineWidth: style?.outlineWidth ?? "",
        };
      });
      expect(focus.testId).toBe("agent-screen-tile");
      expect(focus.outlineStyle).not.toBe("none");
      expect(parseFloat(focus.outlineWidth)).toBeGreaterThan(0);
    });
  }

  test("clicking a tile opens the agent", async ({page}) => {
    await stub(page);
    await page.goto(HARNESS);
    await page.getByTestId("agent-screen-tile").first().click();
    await expect(page.getByTestId("harness-opened-agent")).toHaveText("agent-noca-1");
  });

  test("tiles are ordered attention-first like the studio queue", async ({page}) => {
    const agents = eightAgents();
    agents[4] = {...agents[4], status: "blocked"};
    await stub(page, {agents});
    await page.goto(HARNESS);
    await expect(page.getByTestId("agent-screen-tile")).toHaveCount(8);
    await expect(page.getByTestId("agent-screen-tile").first()).toHaveAttribute("data-agent-id", "agent-noca-5");
  });

  test("screen index failure keeps the agent grid and reports a retryable error", async ({page}) => {
    const state = await stub(page, {screens: "error"});
    await page.goto(HARNESS);
    await expect(page.getByTestId("agent-screen-tile")).toHaveCount(8);
    const banner = page.getByTestId("agent-screens-index-error");
    await expect(banner).toHaveAttribute("role", "alert");
    await expect(banner).toContainText("Screens unavailable");
    await expect(banner).toContainText("retrying every 2s");
    await expect(page.locator(".agent-screen-empty").first()).toHaveCount(0);
    await expect(page.getByTestId("agent-frame-absent").first()).toHaveText("Screen index unavailable");
    const before = state.screenCalls;
    await banner.getByRole("button", {name: "Retry now"}).click();
    await expect.poll(() => state.screenCalls).toBeGreaterThan(before);
  });

  test("a broken frame is reported as unavailable without claiming a frame age", async ({page}) => {
    await stub(page, {brokenAgent: "agent-noca-1"});
    await page.goto(HARNESS);
    const tile = page.getByTestId("agent-screen-tile").first();
    await expect(tile).toHaveAttribute("data-frame-state", "failed");
    await expect(tile.getByTestId("agent-frame-failed")).toContainText("Frame unavailable");
    await expect(tile.locator(".agent-screen-img")).toHaveCount(0);
    await expect(tile.locator(".agent-screen-meta")).toContainText("10% self-reported");
    await expect(tile.locator(".agent-screen-meta")).not.toContainText("just now");
  });

  test("a broken frame recovers when the next poll publishes a new frame", async ({page}) => {
    await stub(page, {brokenAgent: "agent-noca-1", screens: [screenFor(1, "hash-broken")]});
    await page.goto(HARNESS);
    const tile = page.getByTestId("agent-screen-tile").first();
    await expect(tile).toHaveAttribute("data-frame-state", "failed");
    // A fresh sha that loads replaces the failed state; reuse the same route with a good image.
    await page.unroute(SCREEN_IMAGE_ROUTE);
    await page.route(SCREEN_IMAGE_ROUTE, (route: Route) =>
      route.fulfill({status: 200, contentType: "image/png", body: PNG}));
    await page.unroute(SCREENS_ROUTE);
    await page.route(SCREENS_ROUTE, (route: Route) => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({data: {project_id: "proj-1", screens: [screenFor(1, "hash-good")], limit: 64}})}));
    await expect(tile).toHaveAttribute("data-frame-state", "loaded", {timeout: 6000});
    await expect(tile.locator(".agent-screen-img")).toHaveAttribute("src", /v=hash-good/);
  });

  test("a long unbroken agent name wraps inside its tile at 390", async ({page}) => {
    await page.setViewportSize({width: 390, height: 844});
    const agents = eightAgents();
    agents[0] = {...agents[0], display_name: `Aleksandra${"x".repeat(54)}`};
    await stub(page, {agents});
    await page.goto(HARNESS);
    const tile = page.getByTestId("agent-screen-tile").first();
    await expect(tile).toBeVisible();
    const fits = await tile.evaluate(element => ({
      tile: element.scrollWidth - element.clientWidth,
      name: element.querySelector(".agent-screen-name")!.scrollWidth
        - element.querySelector(".agent-screen-name")!.clientWidth,
      doc: document.documentElement.scrollWidth - window.innerWidth,
    }));
    expect(fits.tile).toBeLessThanOrEqual(1);
    expect(fits.name).toBeLessThanOrEqual(1);
    expect(fits.doc).toBeLessThanOrEqual(0);
  });
});
