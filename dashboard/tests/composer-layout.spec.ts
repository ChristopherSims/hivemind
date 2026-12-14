import {expect, test, type Page} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";

/**
 * The composer is one row: `+`, the field, Post. It used to be three stacked attachment
 * buttons plus a label row, which made it ~250px tall and left the timeline with a sliver --
 * the panel the reader is actually reading was the smallest thing on screen.
 *
 * These tests pin what replaced it: one control, a menu behind it, drop-to-attach, and a
 * composer that cannot grow tall enough to starve the timeline.
 */
const fixture = () => JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(fixture().token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator(".composer")).toBeVisible();
}

/** A real 1x1 PNG, so the server's sniff has something to accept. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64");

async function drop(page: Page, name: string, type: string, data: string) {
  await page.locator(".composer").evaluate((element, payload) => {
    const bytes = Uint8Array.from(atob(payload.data), char => char.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], payload.name, {type: payload.type}));
    for (const kind of ["dragover", "drop"]) {
      element.dispatchEvent(new DragEvent(kind, {
        dataTransfer: transfer, bubbles: true, cancelable: true,
      }));
    }
  }, {name, type, data});
}

test("the composer offers one attachment control", async ({page}) => {
  await signIn(page);
  await expect(page.locator(".composer-add")).toHaveCount(1);
  // Three pickers are present for the `+` to open, and none of them is drawn: the reader sees
  // one control, not three buttons stacked above the field.
  await expect(page.locator(".composer input[type=file]")).toHaveCount(3);
  // None of the three labels is drawn. They stay in the DOM (the pending lists and errors
  // belong to them), so the assertion is about paint, not about presence.
  const drawn = await page.$$eval(".composer label",
    nodes => nodes.filter(node => node.getBoundingClientRect().width > 4).length);
  expect(drawn).toBe(0);
});

test("the plus opens the three kinds and closes on Escape", async ({page}) => {
  await signIn(page);
  // The control is disabled until the board has loaded; clicking early would test nothing.
  await expect(page.locator(".composer-add")).toBeEnabled();
  await page.locator(".composer-add").click();
  const items = page.locator(".composer-attach-menu [role=menuitem]");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText("Image");
  await expect(items.nth(1)).toContainText("Clip");
  await expect(items.nth(2)).toContainText("File");
  await page.keyboard.press("Escape");
  await expect(page.locator(".composer-attach-menu")).toHaveCount(0);
  // Focus returns to the control that opened it, so the keyboard path does not dead-end.
  await expect(page.locator(".composer-add")).toBeFocused();
});

test("a dropped image attaches through the image control", async ({page}) => {
  await signIn(page);
  await drop(page, "dropped.png", "image/png", PNG.toString("base64"));
  // Attached only after the server accepted it: the pending chip carries the server's id.
  await expect(page.getByTestId("chat-image-pending")).toHaveCount(1);
  await expect(page.getByTestId("chat-file-pending")).toHaveCount(0);
});

test("a dropped text file attaches through the file control", async ({page}) => {
  await signIn(page);
  await drop(page, "notes.txt", "text/plain", Buffer.from("hello").toString("base64"));
  await expect(page.getByTestId("chat-file-pending")).toHaveCount(1);
  await expect(page.getByTestId("chat-image-pending")).toHaveCount(0);
});

test("the composer cannot grow tall enough to starve the timeline", async ({page}) => {
  await signIn(page);
  const heights = await page.evaluate(() => ({
    composer: Math.round(document.querySelector(".composer")!.getBoundingClientRect().height),
    timeline: Math.round(document.querySelector(".timeline")!.getBoundingClientRect().height),
  }));
  expect(heights.composer).toBeLessThan(160);
  expect(heights.timeline).toBeGreaterThanOrEqual(200);
});
