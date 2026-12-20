import {test, expect, Page, APIRequestContext} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {readViewState, viewPath, writeViewState} from "../src/view-state";
import {expectTabAbsent, expectTabCurrent, openTab} from "./nav";

function fixture() {
  return JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
}

async function login(page: Page, human = false, path = "/") {
  const data = fixture();
  await page.goto(path);
  await page.getByLabel("Local human credential").fill(human ? data.human_token : data.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
  await expect(page.locator(".timeline")).toBeVisible();
  return data;
}

async function openAgent(page: Page, name: string) {
  const opener = page.getByRole("button", {name: "Open command palette"});
  if (!(await opener.isVisible().catch(() => false))) {
    const more = page.getByRole("button", {name: "More shell actions"});
    if (await more.isVisible().catch(() => false)) await more.click();
  }
  await opener.click();
  const palette = page.getByRole("dialog", {name: "Command palette"});
  await palette.getByLabel("Filter commands").fill(name);
  await palette.getByText(name, {exact: true}).click();
  await expect(page.getByRole("button", {name: `Close ${name} tab`})).toBeVisible();
}

async function command(request: APIRequestContext, path: string, body: unknown) {
  const response = await request.post(`/v1/${path}`, {data: body,
    headers: {Authorization: `Bearer ${fixture().token}`, "Idempotency-Key": crypto.randomUUID()}});
  expect(response.ok()).toBeTruthy();
  return (await response.json()).data;
}

test("view-state fragments round-trip bounded navigation settings only", () => {
  const state = {board: "board_one", query: "Unicode ✓ & literal + query", pages: 3};
  expect(readViewState(writeViewState(state))).toEqual(state);
  expect(readViewState("#q=" + "x".repeat(300) + "&pages=999").query).toHaveLength(256);
  expect(readViewState("#pages=999").pages).toBe(20);
  expect(readViewState("#pages=-1").pages).toBe(1);
  expect(readViewState("#pages=2.5").pages).toBe(1);
  expect(readViewState("#board=" + "x".repeat(129)).board).toBe("");
  expect(writeViewState({board: "", query: "", pages: Number.NaN})).toBe("");
  expect(viewPath("project_one", "agent/one")).toBe("/projects/project_one/agents/agent%2Fone");
});

test("agent tabs keep their color and follow the authoritative Nexus lease", async ({page, request}) => {
  const data = await login(page);
  const agent = data.agents[2];
  await openAgent(page, agent.display_name);
  const tab = page.locator(".tabs .agent-tab");
  await expect(tab).toHaveClass(/teal/);
  const baseColor = await tab.evaluate(element => getComputedStyle(element).color);
  const ledger = (await (await request.get(`/v1/ledger?project_id=${data.project_id}`,
    {headers: {Authorization: `Bearer ${data.token}`}})).json()).data;
  const run = ledger.runs.find((item: {agent_id: string}) => item.agent_id === agent.id);
  await command(request, `projects/${data.project_id}/nexus:acquire`, {agent_id: agent.id, run_id: run.id});
  try {
    await expect(tab).toHaveClass(/nexus/);
    await expect(tab).toHaveAttribute("aria-label", `${agent.display_name}, Nexus, main coordinator`);
    await expect(tab.locator("small")).toHaveText("Nexus");
    await expect(tab.locator("svg")).toHaveCount(1);
    expect(await tab.evaluate(element => getComputedStyle(element).color)).not.toBe(baseColor);
    await page.reload();
    await expect(page.locator(".tabs .agent-tab.nexus")).toBeVisible();
  } finally {
    await command(request, `projects/${data.project_id}/nexus:release`, {});
  }
  const restored = page.locator(".tabs .agent-tab");
  await expect(restored).toHaveClass(/teal/);
  await expect(restored.locator("small, svg")).toHaveCount(0);
  await expect.poll(() => restored.evaluate(element => getComputedStyle(element).color)).toBe(baseColor);
});

test("mobile layout has no roster drawer and opens agent tabs from the palette", async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  const data = await login(page);
  await expect(page.locator("#agent-roster")).toHaveCount(0);
  await expect(page.locator(".agent-roster")).toHaveCount(0);
  await expect(page.locator(".roster-card")).toHaveCount(0);
  await expect(page.locator(".mobile-roster-backdrop")).toHaveCount(0);
  await expect(page.locator(".mobile-agents-button")).toHaveCount(0);
  await expect(page.getByRole("button", {name: "Open agent roster"})).toHaveCount(0);
  const agent = data.agents[0];
  await openAgent(page, agent.display_name);
  const tab = page.locator(".tabs .agent-tab[aria-current='page']");
  await expect(tab).toBeVisible();
  await expect(tab).toContainText(agent.display_name);
  await expect(page.locator(".timeline")).toBeVisible();
  await page.getByRole("button", {name: `Close ${agent.display_name} tab`}).click();
  await expectTabCurrent(page, "Main board");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});

test("applied search, selected board, and loaded page depth survive reload", async ({page, request}) => {
  const data = fixture();
  const board = await command(request, "boards", {project_id: data.project_id,
    title: `Reload board ${crypto.randomUUID().slice(0, 8)}`});
  const query = `Polish archive ${crypto.randomUUID().slice(0, 8)}`;
  for (let index = 0; index < 120; index++) {
    await command(request, `boards/${board.id}/posts`, {client_post_id: crypto.randomUUID(),
      content: {media_type: "text/plain", text: `${query} ${String(index).padStart(3, "0")}`}});
  }
  await login(page);
  await page.getByLabel("Active board").selectOption(board.id);
  await page.getByLabel("Search this view", {exact: true}).fill(query);
  await page.getByRole("button", {name: "Search", exact: true}).click();
  await expect(page.locator(".timeline")).toHaveAttribute("data-vt-total", "100");
  await page.getByRole("button", {name: "Load earlier posts", exact: true}).click();
  await expect(page.locator(".timeline")).toHaveAttribute("data-vt-total", "120");
  await expect.poll(() => readViewState(new URL(page.url()).hash).pages).toBe(2);
  await page.getByLabel("Shared board message").fill("An unsent draft must not be stored");
  await page.reload();
  await expect(page.getByLabel("Active board")).toHaveValue(board.id);
  await expect(page.getByLabel("Search this view", {exact: true})).toHaveValue(query);
  await expect(page.locator(".timeline")).toHaveAttribute("data-vt-total", "120");
  await expect(page.getByLabel("Shared board message")).toHaveValue("");
  expect(new URL(page.url()).search).toBe("");
  expect(readViewState(new URL(page.url()).hash)).toEqual({board: board.id, query, pages: 2});
  // Only the named theme preference is persisted; drafts, credentials and view state never are.
  const storage = await page.evaluate(() => ({
    localKeys: Object.keys(localStorage).sort(),
    mode: localStorage.getItem("hivemind.mode"),
    uiTheme: localStorage.getItem("hivemind.uiTheme"),
    sessionKeys: Object.keys(sessionStorage),
  }));
  expect(storage).toEqual({localKeys: ["hivemind.mode", "hivemind.uiTheme"], mode: "light",
    uiTheme: "bento", sessionKeys: []});
  await page.getByRole("button", {name: "Sign out"}).click();
  await expect(page.getByLabel("Local human credential")).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
});

test("agent-tab searches survive reload but changing tabs resets the filter", async ({page}) => {
  const data = await login(page);
  await openAgent(page, data.agents[0].display_name);
  await page.getByLabel("Search this view", {exact: true}).fill("navigation breakpoint");
  await page.getByRole("button", {name: "Search", exact: true}).click();
  await expect(page.locator(".timeline")).toHaveAttribute("data-vt-total", "1");
  await page.reload();
  await expect(page.locator(".tabs .agent-tab[aria-current='page']")).toHaveText(data.agents[0].display_name);
  await expect(page.getByLabel("Search this view", {exact: true})).toHaveValue("navigation breakpoint");
  await expect(page.locator(".timeline")).toHaveAttribute("data-vt-total", "1");
  await openTab(page, "Main board");
  await expect(page.getByLabel("Search this view", {exact: true})).toHaveValue("");
  expect(readViewState(new URL(page.url()).hash).query).toBe("");
  expect(new URL(page.url()).pathname).toBe(`/projects/${data.project_id}/board`);
});

test("inaccessible saved views and boards are discarded before restoring search", async ({page}) => {
  const data = fixture();
  await login(page, true, `/projects/${data.project_id}/conversations#q=private+filter&pages=20`);
  await expect(page.getByLabel("Search this view", {exact: true})).toHaveValue("");
  await expectTabAbsent(page, "Agent conversations");
  expect(readViewState(new URL(page.url()).hash).pages).toBe(1);
  await page.goto(`/projects/${data.project_id}/board#board=board_hidden&q=hidden+filter&pages=20`);
  await page.reload();
  await expect(page.getByLabel("Search this view", {exact: true})).toHaveValue("");
  await expect.poll(() => readViewState(new URL(page.url()).hash).board).toBe(data.board_id);
  expect(readViewState(new URL(page.url()).hash).pages).toBe(1);
});
