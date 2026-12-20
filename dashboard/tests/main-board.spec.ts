import {test, expect, type APIRequestContext, type Page} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";

function fixture() {
  return JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
}

async function apiGet(request: APIRequestContext, path: string): Promise<any> {
  const data = fixture();
  const response = await request.get(`/v1/${path}`, {
    headers: {Authorization: `Bearer ${data.token}`},
  });
  expect(response.ok(), `GET ${path} -> ${response.status()}`).toBeTruthy();
  return (await response.json()).data;
}

async function login(page: Page, token = fixture().token) {
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
  await expect(page.getByTestId("main-board")).toBeVisible();
}

type StudioAgentLike = {
  id: string; display_name: string; status: string; presence: string;
  run_id: string | null; run_status: string | null; zone?: string | null;
  current_task?: {progress: number | null} | null;
};

function derivedState(agent: StudioAgentLike) {
  const live = Boolean(agent.run_id) && !["completed", "failed", "cancelled"].includes(agent.run_status ?? "");
  const attention = ["blocked", "waiting_input", "paused", "failed"].includes(agent.status)
    || (live && (agent.presence === "stale" || agent.presence === "offline"));
  if (attention) return "attention";
  if (live) return "working";
  if (agent.presence === "online" || agent.presence === "stale") return "idle";
  if (agent.presence === "offline") return "offline";
  return "unknown";
}

test("Chat-First Main board shows real rail presence, drawer data and posts", async ({page, request}) => {
  await page.setViewportSize({width: 1280, height: 900});
  const data = fixture();
  const projects = await apiGet(request, "projects");
  const project = projects.find((item: {id: string}) => item.id === data.project_id) ?? projects[0];
  const studio = await apiGet(request, `projects/${project.id}/agent-studio`);
  const snapshot = await apiGet(request, `projects/${project.id}/dashboard-snapshot`);
  await login(page);

  // Header identity and real workspace/board names.
  await expect(page.locator(".timeline-heading .eyebrow")).toHaveText("MAIN BOARD");
  await expect(page.getByRole("heading", {name: "A shared view of the work."})).toBeVisible();
  await expect(page.locator(".mb-ws-name")).toHaveText(project.title);
  await expect(page.getByTestId("main-board-title")).not.toHaveText("");
  if (snapshot.boards.length > 1) {
    const picker = page.getByLabel("Active board");
    await expect(picker).toBeVisible();
    await expect(picker.locator("option")).toHaveCount(snapshot.boards.length);
  }

  // Three-column geometry: rail / center / drawer.
  const boxes = await page.evaluate(() => {
    const pick = (selector: string) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return {x: rect.x, right: rect.right, width: rect.width, height: rect.height};
    };
    return {rail: pick(".mb-rail"), center: pick(".mb-center"), drawer: pick(".mb-drawer")};
  });
  expect(boxes.rail).not.toBeNull();
  expect(boxes.center).not.toBeNull();
  expect(boxes.drawer).not.toBeNull();
  expect(boxes.rail!.right).toBeLessThanOrEqual(boxes.center!.x + 0.5);
  expect(boxes.center!.right).toBeLessThanOrEqual(boxes.drawer!.x + 0.5);
  expect(boxes.rail!.width).toBeGreaterThan(180);
  expect(boxes.drawer!.width).toBeGreaterThan(220);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();

  // Presence rail renders exactly the studio roster, grouped honestly (no invented zones).
  const agents = studio.agents as StudioAgentLike[];
  await expect(page.locator(".mb-chip")).toHaveCount(agents.length);
  for (const agent of agents) {
    const chip = page.locator(`.mb-chip[data-agent="${agent.id}"]`);
    await expect(chip).toBeVisible();
    await expect(chip).toContainText(agent.display_name);
  }
  const hasZones = agents.some(agent => typeof agent.zone === "string" && agent.zone.trim() !== "");
  await expect(page.locator(".mb-roster")).toHaveAttribute("aria-label", hasZones ? "Agents by zone" : "Agents by state");
  if (!hasZones) {
    for (const invented of ["Build", "Coordination", "Review", "Research"]) {
      await expect(page.locator(".mb-zone-head span:first-child", {hasText: invented})).toHaveCount(0);
    }
  }

  // Presence summary counts match the server-derived states, not mockup numbers.
  const counts = {working: 0, attention: 0, idle: 0, offline: 0, unknown: 0} as Record<string, number>;
  for (const agent of agents) counts[derivedState(agent)] += 1;
  await expect(page.locator(".mb-presence")).toHaveAttribute("aria-label",
    `Live presence: ${counts.working} working, ${counts.attention} attention, ${counts.idle} idle, ${counts.offline} offline, ${counts.unknown} unknown`);

  // Selecting a rail agent opens the drawer with its real identity and derived state.
  const target = agents[0];
  await page.locator(`.mb-chip[data-agent="${target.id}"]`).click();
  await expect(page.locator(`.mb-chip[data-agent="${target.id}"]`)).toHaveAttribute("aria-pressed", "true");
  const drawer = page.getByTestId("agent-drawer");
  await expect(drawer.locator(".mb-agent-card h2")).toHaveText(target.display_name);
  const stateLabel: Record<string, string> = {working: "Working", attention: "Needs attention", idle: "Idle",
    offline: "Offline", unknown: "Unknown"};
  await expect(drawer.locator(".mb-state-pill")).toHaveText(stateLabel[derivedState(target)]);
  await expect(drawer).toContainText("States are derived by the server");

  // No invented progress or ETA: unknown progress stays unknown, never 0%.
  const unknownProgress = !target.current_task || target.current_task.progress === null
    || target.current_task.progress === undefined;
  if (unknownProgress) {
    await expect(drawer).toContainText("Progress unknown");
    const drawerText = (await drawer.innerText());
    expect(drawerText).not.toMatch(/\d+%/);
    expect(drawerText).not.toMatch(/\bETA\b/);
  }

  // Shared vs direct visibility comes from the rendered posts themselves.
  const rows = page.locator("article.message");
  const rendered = await rows.count();
  expect(rendered).toBeGreaterThan(0);
  const labels = await rows.locator(".visibility").allInnerTexts();
  expect(labels.length).toBe(rendered);
  for (const label of labels) {
    expect(["shared board", "agent direct message"]).toContain(label.trim().toLowerCase());
  }

  // Composer posts a real shared-board post and clears the draft.
  const marker = `main-board check ${crypto.randomUUID()}`;
  const composer = page.getByLabel("Shared board message");
  await expect(page.getByRole("button", {name: "Post to board"})).toBeDisabled();
  await composer.fill(marker);
  await page.getByRole("button", {name: "Post to board", exact: true}).click();
  await expect(page.locator("article.message").filter({hasText: marker}).first()).toBeVisible();
  await expect(composer).toHaveValue("");
});

test("Chat-First Main board stays overflow-free on mobile and keeps the rail selectable", async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await login(page);
  await expect(page.locator(".mb-center")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();

  const rail = page.getByTestId("main-board-rail");
  await rail.scrollIntoViewIfNeeded();
  await expect(rail).toBeVisible();
  const firstChip = page.locator(".mb-chip").first();
  await firstChip.scrollIntoViewIfNeeded();
  const name = (await firstChip.locator(".mb-chip-name").innerText()).trim();
  await firstChip.click();
  const drawer = page.getByTestId("agent-drawer");
  await drawer.scrollIntoViewIfNeeded();
  await expect(drawer).toBeVisible();
  await expect(drawer.locator(".mb-agent-card h2")).toHaveText(name);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();

  const post = page.getByRole("button", {name: "Post to board", exact: true});
  await post.scrollIntoViewIfNeeded();
  const box = await post.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(844);
  expect(box!.height).toBeGreaterThanOrEqual(44);
});

test("Chat-First Main board keeps the search empty state and clear recovery", async ({page}) => {
  await page.setViewportSize({width: 1280, height: 900});
  await login(page);
  await page.getByLabel("Search this view", {exact: true}).fill("no-such-history-" + crypto.randomUUID());
  await page.getByRole("button", {name: "Search", exact: true}).click();
  await expect(page.getByRole("heading", {name: "No matching history."})).toBeVisible();
  await page.getByRole("button", {name: "Clear search", exact: true}).click();
  await expect(page.getByLabel("Search this view", {exact: true})).toHaveValue("");
  await expect(page.locator(".timeline-search [role='status']")).toContainText("loaded");
});
