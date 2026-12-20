import {test, expect, type Page} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {expectTabCurrent, openTab} from "./nav";

function fixture() {
  return JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
}

async function login(page: Page, token?: string) {
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(token ?? fixture().token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
  await expectTabCurrent(page, "Main board");
}

test("live studio shows queue triage, dossier, feeds, and an operator preview", async ({page}) => {
  const data = fixture();
  await page.setViewportSize({width: 1280, height: 900});
  await login(page);
  await openTab(page, "Live studio");
  const studio = page.getByTestId("agent-studio");
  await expect(studio).toBeVisible();
  await expect(studio).toHaveAttribute("data-project", data.project_id);
  // The route is durable: reloading lands back on the studio.
  await expect(page).toHaveURL(new RegExp(`/projects/${data.project_id}/studio$`));
  await page.reload();
  await expect(page.getByTestId("agent-studio")).toBeVisible();

  // The header bar counts the same agents the studio shows and opens a panel.
  const bar = page.getByTestId("agent-status-bar");
  await expect(bar).toBeVisible();
  const trigger = bar.locator(".agent-status-trigger");
  await trigger.click();
  const panel = page.getByTestId("agent-status-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(`${data.agents.length} registered`);
  await expect(panel.locator("[data-agent]")).toHaveCount(data.agents.length);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(panel).toBeVisible();
  await panel.getByRole("button", {name: /Open live studio/}).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId("agent-studio")).toBeVisible();

  // Queue: every seeded agent gets a row; presence is heartbeat-derived.
  const cards = page.getByTestId("studio-agent");
  await expect(cards).toHaveCount(data.agents.length);
  for (const agent of data.agents) {
    const row = page.locator(`[data-testid="studio-agent"][data-agent="${agent.id}"]`);
    await expect(row).toBeVisible();
    await expect(row.getByTestId("studio-agent-presence"))
      .toContainText(/Online|Stale heartbeat|Presence unknown|Offline/);
  }
  // Visible keyboard hints and a focused dossier for the selected agent.
  const hint = page.locator(".sq-q-hint");
  await expect(hint).toContainText("J");
  await expect(hint).toContainText("K");
  await expect(hint).toContainText("Enter");
  await expect(hint).toContainText("M");
  const dossier = page.getByTestId("studio-dossier");
  await expect(dossier).toBeVisible();
  await expect(dossier.getByTestId("studio-dossier-name")).toBeVisible();
  await expect(page.getByTestId("studio-counts")).toContainText("online");
  // Capture is reported as its own measurement. A fixture run that never sent a
  // capture heartbeat reads "unmeasured", never healthy.
  await expect(page.getByTestId("studio-capture-unknown")).toContainText("3");
  await expect(page.getByTestId("studio-capture-gaps")).toContainText("0");
  await expect(page.getByTestId("studio-no-activity")).toBeVisible();

  // The fixture seeds one run-attached screenshot: it renders from canonical
  // bytes, is labeled agent-provided, and never claims to be evidence.
  const shots = page.getByTestId("studio-screenshot-feed");
  await expect(shots).toBeVisible();
  const gallery = shots.locator("li[data-image-id]");
  await expect(gallery).toHaveCount(1);
  await expect(gallery.first()).toContainText("Studio build preview");
  await expect(shots).toContainText("not evidence");
  const img = gallery.first().locator("img");
  await expect(img).toHaveAttribute("alt", "Studio build preview");
  await expect(img).toHaveAttribute("src", /^\/v1\/chat-images\/chat_image_/);
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);

  // The studio lists assignments through the canonical workspace, not a copy.
  await expect(studio.getByRole("heading", {name: "Assignments"})).toBeVisible();

  // Desktop geometry: queue, dossier and preview drawer share one row, no overflow.
  expect(await page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth))
    .toBeLessThanOrEqual(0);
  const queueBox = await page.locator(".sq-queue").boundingBox();
  const dossierBox = await dossier.boundingBox();
  const drawerBox = await page.getByTestId("studio-preview").boundingBox();
  expect(queueBox && dossierBox && drawerBox).toBeTruthy();
  if (queueBox && dossierBox && drawerBox) {
    expect(queueBox.x + queueBox.width).toBeLessThanOrEqual(dossierBox.x + 1);
    expect(dossierBox.x + dossierBox.width).toBeLessThanOrEqual(drawerBox.x + 1);
    expect(Math.abs(queueBox.y - dossierBox.y)).toBeLessThan(10);
    expect(Math.abs(drawerBox.y - dossierBox.y)).toBeLessThan(10);
  }

  // Operator preview: unsafe URLs rejected, loopback URL loads only after a click.
  const url = page.getByLabel("Agent preview URL");
  // Plain http on a non-loopback host is refused; https stays allowed by design.
  await url.fill("http://example.com/preview");
  await page.getByRole("button", {name: "Attach URL"}).click();
  await expect(page.getByTestId("studio-preview-error")).toContainText("loopback");
  await expect(page.getByTestId("studio-preview-frame")).toHaveCount(0);
  await url.fill("javascript:alert(1)");
  await page.getByRole("button", {name: "Attach URL"}).click();
  await expect(page.getByTestId("studio-preview-error")).toBeVisible();
  await expect(page.getByTestId("studio-preview-frame")).toHaveCount(0);
  await url.fill("http://127.0.0.1:8766/.well-known/hivemind");
  await page.getByRole("button", {name: "Attach URL"}).click();
  await page.getByRole("button", {name: "Load preview"}).click();
  const frame = page.getByTestId("studio-preview-frame");
  await expect(frame).toBeVisible();
  await expect(frame).toHaveAttribute("sandbox", /allow-scripts/);
  await expect(frame).toHaveAttribute("referrerpolicy", "no-referrer");
});

test("mobile shows the agent status bar in the tab strip as a bottom sheet", async ({page}) => {
  const data = fixture();
  await page.setViewportSize({width: 390, height: 844});
  await login(page);
  // Exactly one mount: the header bar is desktop-only, the tab-strip one is mobile.
  const bars = page.getByTestId("agent-status-bar");
  await expect(bars).toHaveCount(1);
  const bar = bars.first();
  await expect(bar).toHaveAttribute("data-placement", "tabs");
  await expect(bar).toBeVisible();
  // Reachable at the strip's start; the selected tab's snap offset can push the left slot off-screen.
  await page.evaluate(() => {
    const strip = document.querySelector(".tabs") as HTMLElement;
    strip.style.scrollSnapType = "none";
    strip.scrollLeft = 0;
  });
  const box = await bar.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  // The closed pill carries the measured fleet state, so the sheet is optional.
  const pill = bar.getByTestId("agent-status-count");
  const closed = await pill.innerText();
  expect(closed).toMatch(/^(\d+ working|\d+ online|\d+ agents?)$/);
  expect(closed).not.toBe("Agents");
  // Working count agrees with what the sheet reports, and no dot without online agents.
  const online = await bar.getByTestId("agent-status-dot").count();
  if (closed.endsWith("working") || closed.endsWith("online")) expect(online).toBe(1);
  else expect(online).toBe(0);
  await bar.locator(".agent-status-trigger").click();
  const panel = page.getByTestId("agent-status-panel");
  await expect(panel).toBeVisible();
  await expect(panel.locator("[data-agent]")).toHaveCount(data.agents.length);
  // Bottom sheet: spans the viewport width rather than a 320px anchored popover.
  const sheet = await panel.boundingBox();
  expect(sheet!.width).toBeGreaterThan(300);
  expect(sheet!.y + sheet!.height).toBeLessThanOrEqual(844);
  // The studio jump is in the sticky header, on screen from the first pixel of
  // the sheet -- no scrolling past the agent groups on a phone.
  const jump = panel.getByTestId("agent-status-jump");
  await expect(jump).toBeVisible();
  const box2 = await jump.boundingBox();
  expect(box2!.y).toBeGreaterThanOrEqual(0);
  expect(box2!.y + box2!.height).toBeLessThanOrEqual(844);
  // Stays put after the list scrolls.
  await panel.locator(".agent-status-group").last().scrollIntoViewIfNeeded();
  const afterScroll = await jump.boundingBox();
  expect(afterScroll!.y).toBeCloseTo(box2!.y, 0);
  await jump.click();
  await expect(page.getByTestId("agent-studio")).toBeVisible();
  await expect(page.getByTestId("agent-status-panel")).toHaveCount(0);
});

test("the agent-tab live strip opens the studio focused on that agent and the run cockpit", async ({page}) => {
  const data = fixture();
  await page.setViewportSize({width: 1280, height: 900});
  await login(page);
  const first = data.agents[0];
  await page.getByRole("button", {name: "Open command palette"}).click();
  const palette = page.getByRole("dialog", {name: "Command palette"});
  await palette.getByLabel("Filter commands").fill(first.display_name);
  await palette.getByText(first.display_name, {exact: true}).click();
  const strip = page.locator(`[data-testid="agent-tab-live"] [data-testid="agent-live-strip"][data-agent="${first.id}"]`);
  await expect(strip).toBeVisible();
  await strip.getByRole("button", {name: "Studio"}).click();
  await expect(page.getByTestId("agent-studio")).toBeVisible();
  const focused = page.locator(`[data-testid="studio-agent"][data-agent="${first.id}"]`);
  await expect(focused).toHaveAttribute("data-focused", "true");
  await expect(focused).toHaveAttribute("aria-selected", "true");
  const dossier = page.getByTestId("studio-dossier");
  await expect(dossier.getByTestId("studio-dossier-name")).toHaveText(first.display_name);
  await dossier.getByRole("button", {name: "Live run"}).click();
  await expect(page.getByRole("region", {name: "Live run cockpit"})).toBeVisible();
  await page.getByRole("button", {name: "Back"}).click();
  await expect(page.getByTestId("agent-studio")).toBeVisible();
});
