import {test, expect, Page} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";

function fixture() {
  return JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
}

async function login(page: Page, token = fixture().token) {
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.getByRole("heading", {name: "A shared view of the work."})).toBeVisible();
}

test("command palette, theme toggle, and browser Back/Forward navigation work", async ({page}) => {
  await login(page);

  // Theme toggle switches data-theme between light and dark while data-ui-theme stays Bento.
  await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "bento");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.getByTestId("theme-name")).toContainText("Bento");
  await page.getByRole("button", {name: "Switch to dark theme"}).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "bento");
  await page.getByRole("button", {name: "Switch to light theme"}).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("html")).toHaveAttribute("data-ui-theme", "bento");

  // Command palette opens via button, filters, and navigates to Tasks & runs.
  await page.getByRole("button", {name: "Open command palette"}).click();
  const palette = page.getByRole("dialog", {name: "Command palette"});
  await expect(palette).toBeVisible();
  await palette.getByLabel("Filter commands").fill("Tasks");
  await palette.getByRole("option", {name: /Tasks & runs/}).click();
  await expect(page.getByTestId("task-run-workspace")).toBeVisible();

  // Browser Back returns to Main board via pushState + popstate.
  await page.goBack();
  await expect(page.getByRole("heading", {name: "A shared view of the work."})).toBeVisible();
});

test("live run cockpit streams from /runs/:id:stream SSE and safe RichText renders fenced code without executing HTML", async ({page}) => {
  await login(page);

  // Open Live Run Cockpit from the command palette's Live Run entries (the left roster
  // sidebar that used to hold the run pill is gone).
  await page.getByRole("button", {name: "Open command palette"}).click();
  const palette = page.getByRole("dialog", {name: "Command palette"});
  await expect(palette).toBeVisible();
  await palette.getByLabel("Filter commands").fill("Live Run");
  const runOption = palette.getByRole("option").first();
  await expect(runOption).toBeVisible();
  await runOption.click();
  const cockpit = page.getByRole("region", {name: "Live run cockpit"});
  await expect(cockpit).toBeVisible();
  await expect(cockpit.getByRole("status")).toContainText("live");
  await expect(cockpit.getByRole("heading", {name: /Tool Trajectory/})).toBeVisible();
  await expect(cockpit.getByRole("heading", {name: /Artifacts/})).toBeVisible();
  await cockpit.getByRole("button", {name: "Back"}).click();
  await expect(page.getByRole("heading", {name: "A shared view of the work."})).toBeVisible();

  // Post a message with fenced code and an untrusted <script> tag; verify safe rendering.
  const composer = page.locator(".composer textarea");
  await composer.fill("Check <script>window.__xss=1</script> and:\n```ts\nconst ok = true;\n```");
  await page.getByRole("button", {name: "Post to board"}).click();
  await expect(page.locator(".rt-code-block").last()).toContainText("const ok = true;");
  const xssFlag = await page.evaluate(() => (window as unknown as {__xss?: number}).__xss);
  expect(xssFlag).toBeUndefined();
});

test("optional app viewer tab toggles on, validates preview URLs, renders sandboxed iframe, and hides cleanly", async ({page}) => {
  await login(page);

  // Viewer tab is off by default.
  await expect(page.getByRole("button", {name: "Viewer", exact: true})).toHaveCount(0);

  // Enable Viewer tab from header option.
  await page.getByRole("button", {name: "Enable app viewer tab"}).click();
  await expect(page.getByTestId("app-viewer")).toBeVisible();
  await expect(page.getByRole("button", {name: "Viewer", exact: true})).toBeVisible();

  // Reject unsafe URL schemes and insecure non-loopback HTTP.
  const urlInput = page.getByTestId("app-viewer-url");
  await urlInput.fill("javascript:alert(1)");
  await page.getByRole("button", {name: "Load preview"}).click();
  await expect(page.getByTestId("app-viewer-error")).toBeVisible();
  await expect(page.getByTestId("app-viewer-frame")).toHaveCount(0);

  // Load a valid loopback URL and save it as a bookmark.
  await urlInput.fill("http://127.0.0.1:8766/.well-known/hivemind");
  await page.getByRole("button", {name: "Load preview"}).click();
  const frame = page.getByTestId("app-viewer-frame");
  await expect(frame).toBeVisible();
  await expect(frame).toHaveAttribute("sandbox", /allow-scripts/);
  await page.getByLabel("Bookmark label").fill("Local API");
  await page.getByRole("button", {name: "Save target"}).click();
  await expect(page.getByRole("button", {name: "Local API", exact: true})).toBeVisible();

  // Switch viewport presets.
  await page.getByRole("button", {name: "Mobile"}).click();
  await expect(page.getByRole("button", {name: "Mobile"})).toHaveAttribute("aria-pressed", "true");

  // Hide the Viewer tab cleanly.
  await page.getByRole("button", {name: "Hide viewer tab"}).click();
  await expect(page.getByRole("heading", {name: "A shared view of the work."})).toBeVisible();
  await expect(page.getByRole("button", {name: "Viewer", exact: true})).toHaveCount(0);
});
