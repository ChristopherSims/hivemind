import {expect, type Page} from "@playwright/test";

/** Maps each workspace tab label to the header destination group that holds it. */
export const TAB_GROUPS: Record<string, string> = {
  "Main board": "Work",
  "Task board": "Work",
  "Whiteboard": "Work",
  "Goals": "Work",
  "Standup": "Work",
  "Live studio": "Agents",
  "Tasks & runs": "Agents",
  "Agent conversations": "Agents",
  "Timers": "Agents",
  "Coordination": "Agents",
  "Context explorer": "System",
  "Operations": "System",
  "Repository": "System",
  "Privacy & audit": "System",
  "Memory review": "System",
  "Administration": "System",
};

async function waitForShell(page: Page) {
  await page.locator('header[aria-label="Navigation"]').waitFor({state: "visible", timeout: 10000});
  await expect.poll(async () => await page.locator(".app-header .groups").getByRole("button", {name: "Work", exact: true}).count(),
  {timeout: 10000}).toBeGreaterThan(0);
}

async function openGroupMenu(page: Page, name: string) {
  await waitForShell(page);
  const group = TAB_GROUPS[name];
  if (!group) throw new Error(`No nav group registered for ${name}`);
  const trigger = page.locator(".app-header .groups").getByRole("button", {name: group, exact: true});
  if ((await trigger.count()) === 0) return null;
  if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
  return page.locator(`.app-header .group[data-group="${group.toLowerCase()}"] .menu`);
}

/** Opens the named destination through its header group menu. */
export async function openTab(page: Page, name: string) {
  const menu = await openGroupMenu(page, name);
  if (!menu) throw new Error(`Tab ${name} is not available in this workspace`);
  await menu.getByRole("button", {name: `Open ${name}`, exact: true}).click();
}

/** Asserts the named destination is the current view without navigating away from it. */
export async function expectTabCurrent(page: Page, name: string) {
  await waitForShell(page);
  await expect(page.getByTestId("selected-destination")).toContainText(`Selected destination: ${name}`);
  const menu = await openGroupMenu(page, name);
  if (menu) {
    await expect(menu.getByRole("button", {name: `Open ${name}`, exact: true}))
      .toHaveAttribute("aria-current", "page");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  }
}

/** Asserts the named destination is offered by the role-filtered navigation. */
export async function expectTabAvailable(page: Page, name: string) {
  const menu = await openGroupMenu(page, name);
  expect(menu, `group menu for ${name}`).not.toBeNull();
  await expect(menu!.getByRole("button", {name: `Open ${name}`, exact: true})).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu!).toHaveCount(0);
}

/** Asserts the named destination is not offered by the role-filtered navigation. */
export async function expectTabAbsent(page: Page, name: string) {
  const menu = await openGroupMenu(page, name);
  if (!menu) return;
  await expect(menu.getByRole("button", {name: `Open ${name}`, exact: true})).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
}
