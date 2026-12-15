import {expect, test, type Page} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {
  buildRooms, filterMatches, pixelSprite, readWorkfloorTheme, roomName, ringFraction,
  sortCards, stateCounts, workfloorCard, workfloorState, writeWorkfloorTheme,
  WORKFLOOR_STATES, WORKFLOOR_THEME_KEY,
} from "../src/workfloor-model";
import type {StudioAgent} from "../src/agent-studio";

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
  expect(ringFraction(unknown)).toBeNull();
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

test("rooms: coordination first, studio second, generic when empty", () => {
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

test("workfloor theme defaults to studio and round-trips through storage", () => {
  const mem = new Map<string, string>();
  const storage = {getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v)};
  expect(readWorkfloorTheme(storage)).toBe("studio");
  writeWorkfloorTheme(storage, "neon");
  expect(mem.get(WORKFLOOR_THEME_KEY)).toBe("neon");
  expect(readWorkfloorTheme(storage)).toBe("neon");
  mem.set(WORKFLOOR_THEME_KEY, "garbage");
  expect(readWorkfloorTheme(storage)).toBe("studio");
  const throwing = {getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }};
  expect(readWorkfloorTheme(throwing)).toBe("studio");
  expect(() => writeWorkfloorTheme(throwing, "neon")).not.toThrow();
});

test("pixel sprites are deterministic per agent id and 8x8", () => {
  const a = pixelSprite("agent-1");
  expect(a).toEqual(pixelSprite("agent-1"));
  expect(a).toHaveLength(8);
  for (const row of a) expect(row).toHaveLength(8);
});

/**
 * App-level contracts: the Workfloor tab is a project view (its URL says so), reloading that
 * URL boots the shell rather than a JSON 404, and the Studio/Neon preference is per-browser
 * state that survives a reload. The fixture project may hold zero agents, so these tests never
 * assume cards exist -- the populated rendering is owned by workfloor-harness.spec.ts.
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

test("the Workfloor tab is a project view and renders its panel", async ({page}) => {
  await signIn(page);
  const project = page.url().match(/projects\/([^/]+)/)?.[1];
  expect(project).toBeTruthy();

  await page.getByRole("button", {name: "Workfloor", exact: true}).click();

  await expect(page).toHaveURL(new RegExp(`/projects/${project}/workfloor`));
  await expect(page.locator(".workfloor")).toBeVisible({timeout: 10_000});
  await expect(page.getByText(/404: not found/)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});

test("the theme choice persists across reload and the URL reload boots the shell", async ({page}) => {
  await signIn(page);
  const project = page.url().match(/projects\/([^/]+)/)?.[1];
  expect(project).toBeTruthy();

  const response = await page.goto(`/projects/${project}/workfloor`);
  expect(response?.status()).toBe(200);
  await expect(page.locator(".workfloor")).toBeVisible({timeout: 10_000});

  await page.locator(".wf-theme button", {hasText: "Neon"}).click();
  await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");

  await page.reload();
  await expect(page.locator(".workfloor")).toBeVisible({timeout: 10_000});
  await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "neon");

  await page.locator(".wf-theme button", {hasText: "Studio"}).click();
  await expect(page.locator(".workfloor")).toHaveAttribute("data-wf-theme", "studio");
});
