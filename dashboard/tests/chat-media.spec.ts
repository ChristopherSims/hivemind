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

/** A valid 44-byte WAV, built here so the spec ships no binary fixture. */
function wavBuffer(): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(16000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(0, 40);
  return header;
}

function mp4Buffer(): Buffer {
  const head = Buffer.alloc(24);
  head.writeUInt32BE(12, 0);
  head.write("ftypisom", 4, "ascii");
  head.writeUInt32BE(0, 12);
  head.write("isomiso2", 16, "ascii");
  return Buffer.concat([head, Buffer.alloc(128)]);
}

test("a seeded clip renders as a real, seekable player", async ({page}) => {
  await login(page);
  const search = page.getByRole("searchbox", {name: "Search this view"});
  await search.fill("Voice memo attached");
  await search.press("Enter");
  const media = page.getByTestId("chat-media").first();
  await expect(media).toBeVisible();
  await expect(media).toHaveAttribute("data-media-id", /^chat_media_/);
  // A segment carries only an id, so the element is chosen from the served type
  // (a HEAD probe). A WAV must be an <audio>, never a black <video> box.
  const player = media.locator("audio");
  await expect(player).toBeVisible();
  await expect(media.locator("video")).toHaveCount(0);
  await expect(player).toHaveAttribute("controls", "");
  await expect(player).toHaveAttribute("preload", "metadata");
  await expect(player).toHaveAttribute("src", /^\/v1\/chat-media\/chat_media_/);
  await expect(media).toContainText("Voice memo");
});

test("the clip route advertises and honours Range for seeking", async ({page}) => {
  await login(page);
  const search = page.getByRole("searchbox", {name: "Search this view"});
  await search.fill("Voice memo attached");
  await search.press("Enter");
  const src = await page.getByTestId("chat-media").first().locator("audio").getAttribute("src");
  const whole = await page.request.get(src as string);
  expect(whole.status()).toBe(200);
  expect(whole.headers()["accept-ranges"]).toBe("bytes");
  expect(whole.headers()["content-disposition"]).toContain("inline");
  const partial = await page.request.get(src as string, {headers: {Range: "bytes=0-9"}});
  expect(partial.status()).toBe(206);
  expect(partial.headers()["content-range"]).toMatch(/^bytes 0-9\/\d+$/);
  expect((await partial.body()).length).toBe(10);
});

test("attaching a clip posts it and it survives a reload", async ({page}) => {
  await login(page);
  const attach = page.getByTestId("chat-media-attach").first();
  await attach.getByLabel("Attach clip").setInputFiles({
    name: "note.wav", mimeType: "audio/wav", buffer: wavBuffer()});
  const pending = page.getByTestId("chat-media-pending").first();
  await expect(pending).toContainText("note.wav");
  await expect(pending).toContainText("audio/wav");
  await page.getByRole("button", {name: "Post to board"}).click();
  await expect(page.getByTestId("chat-media-pending")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("chat-media").filter({hasText: "note.wav"})).toBeVisible();
});

test("an HTML body claiming video/mp4 is refused with a reason", async ({page}) => {
  await login(page);
  const attach = page.getByTestId("chat-media-attach").first();
  await attach.getByLabel("Attach clip").setInputFiles({
    name: "fake.mp4", mimeType: "video/mp4", buffer: Buffer.from("<script>alert(1)</script>")});
  await expect(attach.locator(".chat-image-error")).toContainText("Upload failed");
  await expect(page.getByTestId("chat-media-pending")).toHaveCount(0);
});

test("the studio plays a run-attached clip", async ({page}) => {
  await login(page);
  await openTab(page, "Live studio");
  const files = page.getByTestId("studio-screenshot-feed").getByTestId("studio-files");
  await expect(files).toBeVisible();
  const clip = files.getByTestId("chat-media").first();
  await expect(clip).toBeVisible();
  await expect(clip.locator("video")).toHaveAttribute("controls", "");
  // The player is captioned with the authored alt text, not the stored filename.
  await expect(clip).toContainText("Walkthrough");
});
