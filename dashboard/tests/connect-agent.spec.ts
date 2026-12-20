import {expect, test, type Page} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5236;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/connect-agent.html`;
let harness: ChildProcess | null = null;

async function stub(page: Page, role: string) {
  const posts: unknown[] = [];
  await page.route("**/v1/agents", async route => {
    if (route.request().method() === "POST") {
      posts.push(route.request().postDataJSON());
      return route.fulfill({status: 200, contentType: "application/json",
        body: JSON.stringify({data: {id: "agent-new-1", display_name: "Nova", revision: 1}})});
    }
    return route.fulfill({status: 200, contentType: "application/json",
      body: JSON.stringify({data: [{id: "agent-1", display_name: "Ada"}]})});
  });
  await page.goto(`${HARNESS}?role=${role}`);
  await expect(page.locator("main")).toBeVisible();
  return posts;
}

test.describe("connect an agent panel", () => {
  test.beforeAll(async () => {
    harness = spawn(process.execPath,
      ["node_modules/vite/bin/vite.js", "--port", String(HARNESS_PORT), "--strictPort",
        "--host", "127.0.0.1"], {cwd: DASHBOARD, stdio: "ignore"});
    for (let attempt = 0; attempt < 80; attempt++) {
      try { if ((await fetch(HARNESS)).ok) break; } catch { /* starting */ }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  });
  test.afterAll(() => { harness?.kill(); harness = null; });

  test("an admin registers an agent and sees the exact credential command", async ({page}) => {
    const posts = await stub(page, "admin");
    const panel = page.getByTestId("connect-agent");
    await expect(panel).toBeVisible();
    await expect(page.getByRole("heading", {name: "Connect an agent"})).toBeVisible();
    const box = await panel.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(1280);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await expect(page.getByRole("button", {name: "Register agent", exact: true})).toBeDisabled();
    await page.getByLabel("Agent name", {exact: true}).fill("Nova");
    await page.getByLabel("Runtime", {exact: true}).selectOption("generic");
    await page.getByRole("button", {name: "Register agent", exact: true}).click();
    await expect(page.getByTestId("connect-result")).toBeVisible();
    expect(posts).toEqual([{project_id: "proj-1", display_name: "Nova", runtime: "generic",
      description: "", supported_actions: [], scope_permit_enforcement: false, zone: null}]);
    await expect(page.getByTestId("connect-command")).toContainText(
      "hivemind issue-token --project proj-1 --agent agent-new-1 --role agent --out agent-credential.json");
    await expect(page.getByTestId("connect-result")).toContainText("never shown here");
    const resultBox = await page.getByTestId("connect-result").boundingBox();
    expect(resultBox).not.toBeNull();
    expect(resultBox!.y).toBeGreaterThanOrEqual(box!.y);
    expect(await page.locator("body").innerText()).not.toMatch(/agt_|token_hash/);
  });

  test("an observer sees no connect panel", async ({page}) => {
    await stub(page, "observer");
    await expect(page.getByTestId("connect-agent")).toHaveCount(0);
  });

  test("a human operator sees no connect panel", async ({page}) => {
    await stub(page, "human");
    await expect(page.getByTestId("connect-agent")).toHaveCount(0);
  });
});
