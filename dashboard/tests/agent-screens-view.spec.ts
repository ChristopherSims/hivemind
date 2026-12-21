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
    id: `agent-noca-${index + 1}`, display_name: `NOCA ${index + 1}`, base_color_token: "blue",
    effective_role: "worker", zone: "NOCA", description: null, status: "active",
    presence: "online", run_id: `run-noca-${index + 1}`, run_status: "running",
    current_task: {id: `task-noca-${index + 1}`, title: `Task ${index + 1}`, status: "running",
      progress: index === 7 ? null : 10 * (index + 1), summary: null},
    tasks: [], summary: null, summary_origin: null, tools: [], current_tool: null,
    recent_edits: [], screenshots: [], recent_activity: null,
  }));
}

function snapshot(): StudioSnapshot {
  const agents = eightAgents();
  return {
    project_id: "proj-1", generated_at: Math.floor(Date.now() / 1000), scope: "project",
    authority: "server", presence_basis: "heartbeat_last_seen_at",
    presence_thresholds_seconds: {online_within: 60, stale_within: 300},
    limits: {agents: 200, assignments: 200, activity: 50, edits: 50},
    truncated: {agents: false, assignments: false, activity: false, edits: false},
    counts: {agents: 8, online_agents: 8, active_runs: 8, assignments: 0, tasks_by_status: {}},
    agents, assignments: [], recent_activity: [], recent_edits: [], recent_screenshots: [],
    preview: {mode: "operator_configured", authority: "client",
      note: "Preview URLs are configured in this browser and never sent to the server."},
    honesty: {}, snapshot_cursor: "cursor-1",
  };
}

function screenFor(index: number, sha = "hash-a") {
  return {agent_id: `agent-noca-${index}`, run_id: `run-noca-${index}`, media_type: "image/png",
    width: 1, height: 1, size_bytes: 68, sha256: sha, alt_text: `Screen of NOCA ${index}`,
    updated_at: Math.floor(Date.now() / 1000)};
}

async function stub(page: Page, options: {screens?: unknown[] | "error"; brokenAgent?: string} = {}) {
  await page.route(STUDIO_ROUTE, (route: Route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({data: snapshot()})}));
  await page.route(SCREENS_ROUTE, (route: Route) => options.screens === "error"
    ? route.fulfill({status: 503, contentType: "application/json",
        body: JSON.stringify({error: {code: "unavailable", message: "unavailable"}})})
    : route.fulfill({status: 200, contentType: "application/json",
        body: JSON.stringify({data: {project_id: "proj-1",
          screens: options.screens ?? [1, 2, 3, 4, 5, 6, 7].map(index => screenFor(index)),
          limit: 64}})}));
  await page.route(SCREEN_IMAGE_ROUTE, (route: Route) => route.request().url().includes(
    `/${options.brokenAgent}/screen`)
    ? route.fulfill({status: 500, contentType: "application/json", body: "{}"})
    : route.fulfill({status: 200, contentType: "image/png", body: PNG}));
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
    await expect.poll(() => page.locator(".agent-screen-img").first().evaluate(
      (element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });

  test("clicking a tile opens the agent", async ({page}) => {
    await stub(page);
    await page.goto(HARNESS);
    await page.getByTestId("agent-screen-tile").first().click();
    await expect(page.getByTestId("harness-opened-agent")).toHaveText("agent-noca-1");
  });

  test("screen index failure keeps the agent grid and reports the error", async ({page}) => {
    await stub(page, {screens: "error"});
    await page.goto(HARNESS);
    await expect(page.getByTestId("agent-screen-tile")).toHaveCount(8);
    await expect(page.getByRole("alert")).toContainText("Screens unavailable");
    await expect(page.locator('.agent-screen-empty').first()).toHaveText("No screen yet");
  });

  test("a broken frame falls back to No screen yet", async ({page}) => {
    await stub(page, {brokenAgent: "agent-noca-1"});
    await page.goto(HARNESS);
    const tile = page.getByTestId("agent-screen-tile").first();
    await expect(tile.locator(".agent-screen-empty")).toHaveText("No screen yet");
    await expect(tile.locator(".agent-screen-img")).toHaveCount(0);
  });
});
