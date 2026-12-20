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
