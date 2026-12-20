import {test, expect, Page} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";

function fixture() { return JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8")); }

async function login(page: Page) {
  const data = fixture();
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(data.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
  return data;
}

for (const [width, height] of [[1280, 900], [390, 844]]) {
  test(`the agent sidebar and details drawer are unmounted at ${width}px and workspace spans the shell`, async ({page}) => {
    await page.setViewportSize({width, height});
    await login(page);
    await expect(page.locator("#agent-roster")).toHaveCount(0);
    await expect(page.locator(".agent-roster")).toHaveCount(0);
    await expect(page.locator(".roster-card")).toHaveCount(0);
    await expect(page.locator(".shell > aside")).toHaveCount(0);
    await expect(page.getByTestId("agent-details-drawer")).toHaveCount(0);
    await expect(page.getByRole("button", {name: /^Details for /})).toHaveCount(0);
    const box = await page.locator("#workspace").boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(-1);
    if (width > 800) {
      const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
      expect(box!.width).toBeGreaterThanOrEqual(clientWidth - 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  });
}

test("agent tabs remain the agent view entry point without the roster drawer", async ({page}) => {
  const data = await login(page);
  const agent = data.agents[0];
  await page.getByRole("button", {name: "Open command palette"}).click();
  const palette = page.getByRole("dialog", {name: "Command palette"});
  await palette.getByLabel("Filter commands").fill(agent.display_name);
  await palette.getByText(agent.display_name, {exact: true}).click();
  await expect(page.locator(".tabs .agent-tab[aria-current='page']")).toContainText(agent.display_name);
  await expect(page.locator(".timeline")).toBeVisible();
  await expect(page.getByTestId("agent-details-drawer")).toHaveCount(0);
});
