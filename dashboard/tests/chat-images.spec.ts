import {test, expect, type Page} from "@playwright/test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {openTab} from "./nav";

function fixture() {
  return JSON.parse(readFileSync(resolve("../.hivemind-test/browser.json"), "utf8"));
}

async function login(page: Page) {
  await page.goto("/");
  await page.getByLabel("Local human credential").fill(fixture().token);
  await page.getByRole("button", {name: "Open workspace"}).click();
  await expect(page.locator("header .connection")).toHaveText("Live");
}

/**
 * The image picker, which now lives behind the composer's `+`.
 *
 * Located by its accept list rather than by label: the file input is display:none, so a role
 * or label query cannot reach it, while `setInputFiles` does not need it to be visible.
 */
function imagePicker(page: Page) {
  return page.locator('.composer input[type=file][accept*="image/png"]').first();
}

/** A tiny PNG built in the browser, so the spec ships no binary fixtures. */
async function pngFile(page: Page, name = "shot.png") {
  const base64 = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 40;
    canvas.height = 24;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#2e9e78";
    context.fillRect(0, 0, 40, 24);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  return {name, mimeType: "image/png", buffer: Buffer.from(base64, "base64")};
}

test("the board shows an image and renders it from the canonical bytes endpoint", async ({page}) => {
  await login(page);
  // The timeline is virtualized and later specs add posts, so locate the seeded
  // post through the app's own search rather than "whatever renders first".
  const search = page.getByRole("searchbox", {name: "Search this view"});
  await search.fill("Latest navigation screenshot");
  await search.press("Enter");
  const boardImage = page.getByTestId("chat-image").first();
  await expect(boardImage).toBeVisible();
  await expect(boardImage).toHaveAttribute("data-image-id", /^chat_image_/);
  const src = await boardImage.locator("img").getAttribute("src");
  expect(src).toMatch(/^\/v1\/chat-images\/chat_image_/);
  // Pixels actually decode; a broken reference would keep naturalWidth at 0.
  await expect.poll(async () => await boardImage.locator("img")
    .evaluate((node: HTMLImageElement) => node.complete && node.naturalWidth)).toBeGreaterThan(0);
  await expect(boardImage).toContainText("Navigation layout");
  // Same-origin, so the session cookie authorizes the read; no credentials in the URL.
  expect(src).not.toContain("token");
});

test("an agent DM carries its image into the per-agent conversation", async ({page}) => {
  const data = fixture();
  await login(page);
  await openTab(page, "Agent conversations");
  const images = page.getByTestId("chat-image");
  await expect(images.first()).toBeVisible();
  // The DM's image is the one uploaded by the agent, not the board's.
  await expect(images.first()).toContainText("Mobile header");
  await page.getByRole("button", {name: data.agents[0].display_name}).first().click();
  await expect(page.getByTestId("chat-image").first()).toBeVisible();
});

test("attaching an image posts it and it survives a reload", async ({page}) => {
  await login(page);
  // The picker is one of three behind the composer's `+`; it is present, in the accessibility
  // tree, and driven directly -- opening the menu is covered by composer-layout.spec.ts.
  await expect(page.locator(".composer input[type=file]").first()).toHaveCount(1);
  await imagePicker(page).setInputFiles(await pngFile(page));
  const staged = page.getByTestId("chat-image-pending");
  await expect(staged).toHaveCount(1);
  await expect(staged).toContainText("shot.png");
  // Byte size is reported in the smallest honest unit.
  await expect(staged).toContainText(/\b\d+ (B|KB)\b/);
  await page.getByLabel("Shared board message").fill("Image attached from the test");
  await page.getByRole("button", {name: "Post to board"}).click();
  await expect(staged).toHaveCount(0);
  const posted = page.locator("article.message").filter({hasText: "Image attached from the test"});
  await expect(posted).toBeVisible();
  await expect(posted.getByTestId("chat-image")).toBeVisible();
  await page.reload();
  await expect(page.locator("article.message").filter({hasText: "Image attached from the test"})
    .getByTestId("chat-image")).toBeVisible();
});

test("an oversized or wrong-typed file is refused with a reason, not silently", async ({page}) => {
  await login(page);
  const input = imagePicker(page);
  await input.setInputFiles({name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hi")});
  await expect(page.locator(".chat-image-error").first()).toContainText("Unsupported image type");
  await expect(page.getByTestId("chat-image-pending")).toHaveCount(0);
  const big = Buffer.alloc(600 * 1024, 1);
  await input.setInputFiles({name: "big.png", mimeType: "image/png", buffer: big});
  await expect(page.locator(".chat-image-error").first()).toContainText("limited to");
});

test("a staged image is cleared by sign-out", async ({page}) => {
  await login(page);
  // The fixture has one board, so the board-switch path cannot be exercised
  // here; sign-out runs the same sensitive-state reset the board/project
  // switches use, and an unsent upload must not survive it.
  await imagePicker(page).setInputFiles(await pngFile(page));
  await expect(page.getByTestId("chat-image-pending")).toHaveCount(1);
  await page.getByRole("button", {name: "Sign out"}).click();
  await expect(page.getByLabel("Local human credential")).toBeVisible();
  await login(page);
  await expect(page.getByTestId("chat-image-pending")).toHaveCount(0);
});
