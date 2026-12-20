import {test, expect, Page} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";

function fixture() { return JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8")); }

async function login(page: Page, human = false) {
  const data = fixture();
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(human ? data.human_token : data.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
  return data;
}

test("the left Agents sidebar is gone and the workspace spans the shell", async ({page}) => {
  const data = await login(page);
  await expect(page.locator("#agent-roster")).toHaveCount(0);
  await expect(page.locator(".agent-roster")).toHaveCount(0);
  await expect(page.locator(".roster-card")).toHaveCount(0);
  await expect(page.locator(".shell > aside")).toHaveCount(0);
  await expect(page.locator(".aside-note")).toHaveCount(0);
  await expect(page.locator(".mobile-roster-backdrop")).toHaveCount(0);
  await expect(page.locator(".mobile-roster-close")).toHaveCount(0);
  await expect(page.locator(".mobile-agents-button")).toHaveCount(0);
  await expect(page.getByRole("button", {name: "Open agent roster", exact: true})).toHaveCount(0);
  const box = await page.locator("#workspace").boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeLessThanOrEqual(1);
  const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
  expect(box!.width).toBeGreaterThanOrEqual(clientWidth - 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();

  // Agents stay reachable from the command palette and open as in-page tabs.
  const agent = data.agents[0];
  await page.getByRole("button", {name: "Open command palette"}).click();
  const palette = page.getByRole("dialog", {name: "Command palette"});
  await expect(palette.getByText(data.agents[2].display_name, {exact: true})).toBeVisible();
  await palette.getByLabel("Filter commands").fill(agent.display_name);
  await palette.getByText(agent.display_name, {exact: true}).click();
  await expect(page.locator(".tabs .agent-tab[aria-current='page']")).toContainText(agent.display_name);
});

test("mobile has no roster drawer or agents button and agents open from the palette", async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  const data = await login(page);
  await expect(page.locator("#agent-roster")).toHaveCount(0);
  await expect(page.locator(".agent-roster")).toHaveCount(0);
  await expect(page.locator(".roster-card")).toHaveCount(0);
  await expect(page.locator(".mobile-agents-button")).toHaveCount(0);
  await expect(page.getByRole("button", {name: "Open agent roster", exact: true})).toHaveCount(0);
  await expect(page.locator(".mobile-roster-backdrop")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();

  const agent = data.agents[1];
  await page.getByRole("button", {name: "More shell actions"}).click();
  await page.getByRole("button", {name: "Open command palette"}).click();
  const palette = page.getByRole("dialog", {name: "Command palette"});
  await palette.getByLabel("Filter commands").fill(agent.display_name);
  await palette.getByText(agent.display_name, {exact: true}).click();
  await expect(page.locator(".tabs .agent-tab[aria-current='page']")).toContainText(agent.display_name);
  await expect(page.locator(".timeline")).toBeVisible();
});
