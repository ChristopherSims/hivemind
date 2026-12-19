import {test, expect} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5242;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/confirm-dialog.html`;
let harness: ChildProcess | null = null;

async function waitForHarness() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(HARNESS);
      if (response.ok) return;
    } catch { /* not ready */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error("confirm dialog harness did not start");
}

test.describe("confirm dialog accessible names", () => {
  test.beforeAll(async () => {
    harness = spawn(process.execPath,
      ["node_modules/vite/bin/vite.js", "--port", String(HARNESS_PORT), "--strictPort",
        "--host", "127.0.0.1"], {cwd: DASHBOARD, stdio: "ignore"});
    await waitForHarness();
  });

  test.afterAll(() => {
    harness?.kill();
    harness = null;
  });

  test("two mounted dialogs keep distinct accessible names", async ({page}) => {
    await page.goto(HARNESS);
    await page.getByRole("button", {name: "Open target dialog"}).click();
    const dialog = page.getByRole("dialog", {name: "Delete timer"});
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", {name: "Delete timer"})).toBeVisible();
    await expect(page.locator("[id='confirm-dialog-title']")).toHaveCount(0);
    const named = await dialog.evaluate(el => {
      const id = el.getAttribute("aria-labelledby") ?? "";
      return document.getElementById(id)?.textContent ?? "";
    });
    expect(named).toBe("Delete timer");
  });
});
