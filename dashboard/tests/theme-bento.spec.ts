import {test, expect} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {DEFAULT_MODE, DEFAULT_THEME, UI_THEMES, applyTheme, themeById} from "../src/themes";

test("Bento is the default named theme and mode is separate", () => {
  expect(DEFAULT_THEME).toBe("bento");
  expect(DEFAULT_MODE).toBe("light");
  expect(themeById("bento").label).toBe("Bento");
  expect(UI_THEMES.map(theme => theme.id)).toContain("bento");
  expect(applyTheme("bento", "dark")).toEqual({uiTheme: "bento", mode: "dark"});
});

function fixture() {
  return JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
}

test("app boots into Bento and preserves theme id across mode toggles", async ({page}) => {
  const data = fixture();
  await page.goto("/");
  // First paint before React mounts already carries the Bento default.
  await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "bento");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByLabel("Local human credential").fill(data.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "bento");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
  await expect(page.getByTestId("theme-name")).toContainText("Bento");
  await page.getByRole("button", {name: /Switch to dark theme/}).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "bento");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  await expect(page.getByTestId("theme-name")).toContainText("Bento");
});

test("Workfloor Neon tokens stay isolated from the Bento theme in both modes", async ({page}) => {
  const data = fixture();
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(data.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "bento");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.id = "workfloor-isolation-probe";
    probe.className = "workfloor";
    probe.setAttribute("data-wf-theme", "neon");
    document.body.appendChild(probe);
  });
  const readProbe = () => page.evaluate(() => {
    const style = getComputedStyle(document.getElementById("workfloor-isolation-probe")!);
    const pick = (name: string) => style.getPropertyValue(name).trim();
    return {bg: pick("--bg"), surface: pick("--surface"), text: pick("--text"), accent: pick("--accent"),
      accentSurface: pick("--accent-surface"), radiusPanel: pick("--radius-panel"),
      radiusTile: pick("--radius-tile"), scheme: style.colorScheme};
  });
  const readBento = () => page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    const pick = (name: string) => style.getPropertyValue(name).trim();
    return {bg: pick("--bg"), radiusTile: pick("--radius-tile")};
  });

  const lightProbe = await readProbe();
  expect(lightProbe.bg).toBe("#12151c");
  expect(lightProbe.surface).toBe("#191d26");
  expect(lightProbe.text).toBe("#edf0f7");
  expect(lightProbe.accent).toBe("#8ea6ff");
  expect(lightProbe.accentSurface).toBe("#212842");
  expect(lightProbe.radiusPanel).toBe("20px");
  expect(lightProbe.radiusTile).toBe("26px");
  expect(lightProbe.scheme).toBe("dark");
  expect((await readBento()).bg).toBe("#ece6db");

  await page.getByRole("button", {name: /Switch to dark theme/}).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  const darkProbe = await readProbe();
  expect(darkProbe.bg).toBe("#12151c");
  expect(darkProbe.surface).toBe("#191d26");
  expect(darkProbe.text).toBe("#edf0f7");
  expect(darkProbe.accent).toBe("#8ea6ff");
  expect(darkProbe.radiusPanel).toBe("20px");
  expect(darkProbe.radiusTile).toBe("26px");
  expect(darkProbe.scheme).toBe("dark");
  const bentoDark = await readBento();
  expect(bentoDark.bg).toBe("#100f0e");
  expect(bentoDark.radiusTile).toBe("22px");
});

async function signIn(page: import("@playwright/test").Page, token?: string) {
  const data = fixture();
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(token ?? data.token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
}

test("Minimal Header offers role-gated group menus, selected chip, search and shell actions", async ({page}) => {
  await signIn(page);
  const data = fixture();
  const header = page.locator('header[aria-label="Navigation"]');
  await expect(header).toBeVisible();
  await expect(header.locator(".brand")).toHaveText("Hivemind");
  await expect(page.getByLabel("Project", {exact: true})).toBeVisible();
  await expect(page.getByTestId("selected-destination")).toContainText("Selected destination: Main board");
  await expect(page.getByTestId("theme-name")).toContainText("Bento");
  await expect(page.getByRole("button", {name: "Switch to light theme"})).toBeVisible();
  await expect(page.getByRole("button", {name: "Switch to dark theme"})).toBeVisible();

  // Shell action cluster.
  const fullView = page.getByRole("button", {name: "Workfloor full view"});
  await expect(fullView).toBeVisible();
  await expect(fullView).toContainText("Workfloor");
  await expect(fullView.locator(".wf-pixel-icon")).toBeVisible();
  await expect(page.getByRole("button", {name: "Enable app viewer tab"})).toBeVisible();
  await expect(page.getByRole("button", {name: "Open command palette"})).toBeVisible();
  await expect(page.getByRole("button", {name: "Sign out", exact: true})).toBeVisible();

  // Group menus list role-allowed destinations and mark the current one.
  const groupTriggers = page.locator(".app-header .groups");
  for (const [group, expected] of [["Work", 5], ["Agents", 5], ["System", 6]] as const) {
    const trigger = groupTriggers.getByRole("button", {name: group, exact: true});
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    const menu = page.locator(`.app-header .group[data-group="${group.toLowerCase()}"] .menu`);
    await expect(menu.locator(".dest")).toHaveCount(expected);
    await page.keyboard.press("Escape");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
  }
  await groupTriggers.getByRole("button", {name: "Work", exact: true}).click();
  await page.getByRole("button", {name: "Open Goals", exact: true}).click();
  await expect(page.getByTestId("selected-destination")).toContainText("Selected destination: Goals");
  await expect(page).toHaveURL(new RegExp(`/projects/${data.project_id}/goals$`));
  await expect(page.locator(".goal-board")).toBeVisible();

  // Search destinations filters across groups and handles no matches.
  await page.getByRole("button", {name: "Search destinations"}).click();
  const panel = page.getByRole("search", {name: "Destination search"});
  await expect(panel).toBeVisible();
  const filter = panel.getByPlaceholder("Search destinations...");
  await filter.fill("Repository");
  await expect(panel.getByRole("button", {name: "Open Repository", exact: true})).toBeVisible();
  await expect(panel.getByRole("button", {name: "Open Task board", exact: true})).toHaveCount(0);
  await expect(panel.getByRole("button", {name: "Open Live studio", exact: true})).toHaveCount(0);
  await filter.fill("zzzz-no-nav");
  await expect(panel).toContainText("No destinations match");
  await panel.getByRole("button", {name: "Clear", exact: true}).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId("selected-destination")).toContainText("Selected destination: Goals");
  await page.getByRole("button", {name: "Search destinations"}).click();
  await expect(page.getByLabel("Filter destinations")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#header-search-panel")).toHaveCount(0);
  await expect(page.getByRole("button", {name: "Search destinations"})).toBeFocused();
});

test("Minimal Header honours role gates for observer and human roles", async ({page}) => {
  const data = fixture();
  await signIn(page, data.human_token);
  const groupTriggers = page.locator(".app-header .groups");
  await groupTriggers.getByRole("button", {name: "Agents", exact: true}).click();
  const agentsMenu = page.locator('.app-header .group[data-group="agents"] .menu');
  await expect(agentsMenu.getByRole("button", {name: "Open Agent conversations", exact: true})).toHaveCount(0);
  await expect(agentsMenu.getByRole("button", {name: "Open Live studio", exact: true})).toBeVisible();
  await page.keyboard.press("Escape");
  await groupTriggers.getByRole("button", {name: "System", exact: true}).click();
  const systemMenu = page.locator('.app-header .group[data-group="system"] .menu');
  await expect(systemMenu.getByRole("button", {name: "Open Administration", exact: true})).toBeVisible();
  await expect(systemMenu.getByRole("button", {name: "Open Memory review", exact: true})).toBeVisible();
  await page.keyboard.press("Escape");
});

test("Minimal Header stays compact at 1280 and wraps cleanly at 390 without overflow", async ({page}) => {
  await page.setViewportSize({width: 1280, height: 900});
  await signIn(page);
  const desktopMetrics = await page.evaluate(() => {
    const header = document.querySelector(".app-header")!.getBoundingClientRect();
    const chip = document.querySelector("[data-testid='selected-destination']")!.getBoundingClientRect();
    return {headerHeight: header.height, chipRight: chip.right,
      overflow: document.documentElement.scrollWidth - innerWidth};
  });
  expect(desktopMetrics.headerHeight).toBeLessThanOrEqual(120);
  expect(desktopMetrics.overflow).toBeLessThanOrEqual(0);
  expect(desktopMetrics.chipRight).toBeLessThanOrEqual(1280);
  // The old view strip is gone: no .tabs destination navigation remains.
  await expect(page.locator(".nav-group-trigger, .nav-group-menu, .nav-more")).toHaveCount(0);
  await expect(page.locator(".tabs").getByRole("button", {name: "Goals", exact: true})).toHaveCount(0);
  for (const [group, expected] of [["Work", 5], ["Agents", 5], ["System", 6]] as const) {
    await page.locator(".app-header .groups").getByRole("button", {name: group, exact: true}).click();
    await expect(page.locator(`.app-header .group[data-group="${group.toLowerCase()}"] .menu .dest`))
      .toHaveCount(expected);
    await page.keyboard.press("Escape");
  }

  await page.setViewportSize({width: 390, height: 844});
  await expect(page.getByRole("button", {name: "More shell actions"})).toBeVisible();
  const mobileMetrics = await page.evaluate(() => {
    const header = document.querySelector(".app-header")!.getBoundingClientRect();
    const brand = document.querySelector(".app-header .brand-block")!.getBoundingClientRect();
    const right = document.querySelector(".app-header .hdr-right")!.getBoundingClientRect();
    const chip = document.querySelector("[data-testid='selected-destination']")!.getBoundingClientRect();
    return {headerHeight: header.height, brandLeft: brand.left, rightRight: right.right,
      chipRight: chip.right, overflow: document.documentElement.scrollWidth - innerWidth};
  });
  expect(mobileMetrics.headerHeight).toBeLessThanOrEqual(120);
  expect(mobileMetrics.brandLeft).toBeGreaterThanOrEqual(0);
  expect(mobileMetrics.rightRight).toBeLessThanOrEqual(390);
  expect(mobileMetrics.chipRight).toBeLessThanOrEqual(390);
  expect(mobileMetrics.overflow).toBeLessThanOrEqual(0);

  // Destinations stay reachable from the mobile header group menus.
  await page.locator(".app-header .groups").getByRole("button", {name: "Agents", exact: true}).click();
  await page.getByRole("button", {name: "Open Timers", exact: true}).click();
  await expect(page.locator(".timers-view")).toBeVisible();
  await expect(page.getByTestId("selected-destination")).toContainText("Selected destination: Timers");

  // Search panel opens from the mobile header.
  await page.getByRole("button", {name: "Search destinations"}).click();
  await page.getByPlaceholder("Search destinations...").fill("Repository");
  await expect(page.getByRole("button", {name: "Open Repository", exact: true})).toBeVisible();
  await page.keyboard.press("Escape");

  // Shell actions, theme control and workspace identity live in the More sheet.
  await page.getByRole("button", {name: "More shell actions"}).click();
  await expect(page.getByRole("button", {name: "Switch to light theme"})).toBeVisible();
  await expect(page.getByRole("button", {name: "Switch to dark theme"})).toBeVisible();
  await expect(page.getByRole("button", {name: "Enable app viewer tab"})).toBeVisible();
  await expect(page.getByRole("button", {name: "Open command palette"})).toBeVisible();
  await expect(page.getByRole("button", {name: "Sign out", exact: true})).toBeVisible();
  await expect(page.getByLabel("Project", {exact: true})).toBeVisible();
  const sheetOverflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(sheetOverflow).toBeLessThanOrEqual(0);
  await page.keyboard.press("Escape");
});

test("Workfloor route keeps Neon tokens in both app color modes with no old view strip", async ({page}) => {
  const data = fixture();
  await signIn(page);
  await page.goto(`/projects/${data.project_id}/workfloor`);
  const floor = page.locator('.workfloor[data-wf-theme="neon"]');
  await expect(floor).toBeVisible({timeout: 10_000});
  const readFloor = () => page.evaluate(() => {
    const style = getComputedStyle(document.querySelector('.workfloor[data-wf-theme="neon"]')!);
    return {bg: style.getPropertyValue("--bg").trim(), text: style.getPropertyValue("--text").trim()};
  });
  expect(await readFloor()).toEqual({bg: "#12151c", text: "#edf0f7"});
  await expect(page.locator(".nav-group-trigger, .nav-group-menu")).toHaveCount(0);
  await page.getByRole("button", {name: "Switch to dark theme"}).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await readFloor()).toEqual({bg: "#12151c", text: "#edf0f7"});
});
