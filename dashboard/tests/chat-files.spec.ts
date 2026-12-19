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

test("a seeded file attachment renders as a download, never a preview", async ({page}) => {
  await login(page);
  // Virtualized timeline + a shared fixture: search rather than rely on order.
  const search = page.getByRole("searchbox", {name: "Search this view"});
  await search.fill("Build log attached");
  await search.press("Enter");
  const row = page.getByTestId("chat-file").first();
  await expect(row).toBeVisible();
  await expect(row).toContainText("build.log");
  // There is no <img>/<iframe> for the file: the surface cannot render it.
  await expect(row.locator("img, iframe, object, embed")).toHaveCount(0);
  const link = row.getByRole("link");
  await expect(link).toHaveAttribute("href", /^\/v1\/chat-files\/chat_file_/);
  await expect(link).toHaveAttribute("download", "");
  const response = await page.request.get(await link.getAttribute("href") as string);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-disposition"]).toContain("attachment");
  expect(await response.text()).toBe("build finished: ok\n");
});

test("attaching a file posts it, and it survives a reload", async ({page}) => {
  await login(page);
  const attach = page.getByTestId("chat-file-attach").first();
  await attach.getByLabel("Attach file").setInputFiles({
    name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("attachment round trip\n")});
  const pending = page.getByTestId("chat-file-pending").first();
  await expect(pending).toContainText("notes.txt");
  await expect(pending).toContainText("text/plain");
  await page.getByRole("button", {name: "Post to board"}).click();
  await expect(page.getByTestId("chat-file-pending")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("chat-file").filter({hasText: "notes.txt"})).toBeVisible();
});

test("an unsupported attachment type is refused with a reason", async ({page}) => {
  await login(page);
  const attach = page.getByTestId("chat-file-attach").first();
  await attach.getByLabel("Attach file").setInputFiles({
    name: "payload.html", mimeType: "text/html", buffer: Buffer.from("<script>alert(1)</script>")});
  await expect(attach.locator(".chat-image-error")).toContainText("Unsupported file type");
  await expect(page.getByTestId("chat-file-pending")).toHaveCount(0);
});

test("a file name with a path or quote is refused before upload", async ({page}) => {
  await login(page);
  const attach = page.getByTestId("chat-file-attach").first();
  await attach.getByLabel("Attach file").setInputFiles({
    name: 'build"log.txt', mimeType: "text/plain", buffer: Buffer.from("x")});
  await expect(attach.locator(".chat-image-error")).toContainText("not allowed");
  await expect(page.getByTestId("chat-file-pending")).toHaveCount(0);
});

test("a non-ASCII name downloads with the real name preserved", async ({page}) => {
  await login(page);
  const attach = page.getByTestId("chat-file-attach").first();
  await attach.getByLabel("Attach file").setInputFiles({
    name: "报告.txt", mimeType: "text/plain", buffer: Buffer.from("ascii body\n")});
  await expect(page.getByTestId("chat-file-pending").first()).toContainText("报告.txt");
  await page.getByRole("button", {name: "Post to board"}).click();
  const row = page.getByTestId("chat-file").filter({hasText: "报告.txt"}).first();
  await expect(row).toBeVisible();
  const href = await row.getByRole("link").getAttribute("href");
  const response = await page.request.get(href as string);
  expect(response.status()).toBe(200);
  const header = response.headers()["content-disposition"];
  expect(header).toContain("filename*=UTF-8''");
  expect(await response.text()).toBe("ascii body\n");
});

test("the studio lists run-attached files as downloads", async ({page}) => {
  const data = fixture();
  await login(page);
  await openTab(page, "Live studio");
  // The per-agent card and the fleet feed both render a file list; assert the feed.
  const files = page.getByTestId("studio-screenshot-feed").getByTestId("studio-files");
  await expect(files).toBeVisible();
  await expect(files).toContainText("coverage.txt");
  await expect(files).toContainText("text/plain");
  // A file row is not a preview: no <img>, no <iframe>, no player. (Clips in the
  // same list may play; this assertion is scoped to the file row.)
  const row = files.locator("li[data-file-id]").first();
  await expect(row.locator("img, iframe, video, audio")).toHaveCount(0);
  await expect(files).toContainText("are downloads");
  const href = await row.getByRole("link").first().getAttribute("href");
  expect(href).toMatch(/^\/v1\/chat-files\/chat_file_/);
  expect(await page.request.get(href as string).then(r => r.status())).toBe(200);
  void data;
});
