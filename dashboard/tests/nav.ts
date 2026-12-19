import {expect, type Page} from "@playwright/test";

/** Maps each workspace tab label to the desktop dropdown group that holds it. */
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
  await page.locator(".tabs").waitFor({state: "visible", timeout: 10000});
  await expect.poll(async () => (await page.locator(".nav-group-trigger").count()) > 0
    || ((await page.getByRole("button", {name: "More views", exact: true}).count()) > 0
      && await page.getByRole("button", {name: "More views", exact: true}).isVisible()),
  {timeout: 10000}).toBe(true);
}

async function mobileShell(page: Page) {
  const more = page.getByRole("button", {name: "More views", exact: true});
  return (await more.count()) > 0 && await more.isVisible();
}

async function openMobileMore(page: Page) {
  const more = page.getByRole("button", {name: "More views", exact: true});
  if ((await more.getAttribute("aria-expanded")) !== "true") await more.click();
  return {more, panel: page.getByRole("group", {name: "More views", exact: true})};
}

async function openGroupMenu(page: Page, name: string) {
  const group = TAB_GROUPS[name];
  if (!group) throw new Error(`No nav group registered for ${name}`);
  const trigger = page.getByRole("button", {name: `${group} views`, exact: true});
  if ((await trigger.count()) === 0) return null;
  if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
  return page.locator(`.nav-group[data-group="${group.toLowerCase()}"] .nav-group-menu`);
}

/** Clicks a workspace tab whether it sits in the mobile strip/More panel or a desktop group dropdown. */
export async function openTab(page: Page, name: string) {
  await waitForShell(page);
  const direct = page.getByRole("button", {name, exact: true});
  if ((await direct.count()) > 0 && await direct.isVisible()) {
    await direct.click();
    return;
  }
  if (await mobileShell(page)) {
    const {panel} = await openMobileMore(page);
    await panel.getByRole("button", {name, exact: true}).click();
    return;
  }
  const menu = await openGroupMenu(page, name);
  if (!menu) throw new Error(`Tab ${name} is not available in this workspace`);
  await menu.getByRole("button", {name, exact: true}).click();
}

/** Asserts the named tab is the current view without navigating away from it. */
export async function expectTabCurrent(page: Page, name: string) {
  await waitForShell(page);
  if (await mobileShell(page)) {
    const direct = page.getByRole("button", {name, exact: true});
    if ((await direct.count()) > 0 && await direct.isVisible()) {
      await expect(direct).toHaveAttribute("aria-current", "page");
      return;
    }
    const {more, panel} = await openMobileMore(page);
    await expect(panel.getByRole("button", {name, exact: true})).toHaveAttribute("aria-current", "page");
    await more.click();
    return;
  }
  await expect(page.locator('.nav-group-trigger[data-current="page"]')).toContainText(name);
}

/** Asserts the named tab is offered by the role-filtered navigation. */
export async function expectTabAvailable(page: Page, name: string) {
  await waitForShell(page);
  if (await mobileShell(page)) {
    const direct = page.getByRole("button", {name, exact: true});
    if ((await direct.count()) > 0 && await direct.isVisible()) {
      await expect(direct).toBeVisible();
      return;
    }
    const {more, panel} = await openMobileMore(page);
    await expect(panel.getByRole("button", {name, exact: true})).toBeVisible();
    await more.click();
    return;
  }
  const menu = await openGroupMenu(page, name);
  expect(menu, `group menu for ${name}`).not.toBeNull();
  await expect(menu!.getByRole("button", {name, exact: true})).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu!).toHaveCount(0);
}

/** Asserts the named tab is not offered by the role-filtered navigation. */
export async function expectTabAbsent(page: Page, name: string) {
  await waitForShell(page);
  if (await mobileShell(page)) {
    const direct = page.getByRole("button", {name, exact: true});
    if ((await direct.count()) > 0) {
      await expect(direct).toHaveCount(0);
      return;
    }
    const {more, panel} = await openMobileMore(page);
    await expect(panel.getByRole("button", {name, exact: true})).toHaveCount(0);
    await more.click();
    return;
  }
  const menu = await openGroupMenu(page, name);
  if (!menu) return;
  await expect(menu.getByRole("button", {name, exact: true})).toHaveCount(0);
  await page.keyboard.press("Escape");
}
