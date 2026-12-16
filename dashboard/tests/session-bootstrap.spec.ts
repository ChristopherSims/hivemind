import {expect, test, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5241;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/session-bootstrap.html`;
let server: ChildProcess | null = null;

async function waitForHarness() {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const response = await fetch(HARNESS);
      if (response.ok) return;
    } catch {
      // The dev server is still starting.
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`Harness server did not start at ${HARNESS}`);
}

test.describe("session bootstrap fallback", () => {
  test.beforeAll(async () => {
    server = spawn(process.execPath,
      ["node_modules/vite/bin/vite.js", "--port", String(HARNESS_PORT), "--strictPort",
        "--host", "127.0.0.1"], {cwd: DASHBOARD, stdio: "ignore"});
    await waitForHarness();
  });

  test.afterAll(() => {
    server?.kill();
    server = null;
  });

  test("two pages without navigator.locks share one session and keep CSRF bound", async ({context}) => {
    await context.addInitScript(() => {
      try {
        Object.defineProperty(navigator, "locks", {value: undefined, configurable: true});
      } catch { /* older browser: nothing to disable */ }
    });
    let currentSession: string | null = null;
    let sessionSeq = 0;
    let posts = 0;
    let probes = 0;
    const handle = async (route: Route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const instance = request.headers()["x-hivemind-instance"] ?? "";
      const cookie = request.headers()["cookie"] ?? "";
      const match = cookie.match(/(?:^|;\s*)hivemind_session=([^;]+)/);
      const session = match ? match[1] : null;
      if (path === "/v1/session" && request.method() === "GET") {
        if (!session || session !== currentSession) {
          return route.fulfill({status: 401, json: {
            error: {code: "authentication_required", message: "authentication_required"}}});
        }
        return route.fulfill({json: {data: {
          csrf_token: `${session}:${instance}`, role: "admin",
          user_hash: "u1", instance_hash: instance.slice(0, 8)}}});
      }
      if (path === "/v1/session" && request.method() === "POST") {
        posts += 1;
        await new Promise(done => setTimeout(done, 120));
        const next = `s${++sessionSeq}`;
        currentSession = next;
        return route.fulfill({
          headers: {"set-cookie": `hivemind_session=${next}; Path=/; HttpOnly; SameSite=Strict`},
          json: {data: {
            csrf_token: `${next}:${instance}`, role: "admin",
            user_hash: "u1", instance_hash: instance.slice(0, 8)}},
        });
      }
      if (path === "/v1/probe" && request.method() === "POST") {
        probes += 1;
        const csrf = request.headers()["x-csrf-token"] ?? "";
        if (!session || session !== currentSession || csrf !== `${session}:${instance}`) {
          return route.fulfill({status: 403, json: {
            error: {code: "csrf_required", message: "csrf_required"}}});
        }
        return route.fulfill({json: {data: {ok: true}}});
      }
      return route.fulfill({status: 404, json: {error: {message: "not_found"}}});
    };
    const pageA = await context.newPage();
    const pageB = await context.newPage();
    await pageA.route("**/v1/**", handle);
    await pageB.route("**/v1/**", handle);
    await Promise.all([pageA.goto(HARNESS), pageB.goto(HARNESS)]);
    expect(await pageA.evaluate(() => !navigator.locks)).toBe(true);
    expect(await pageB.evaluate(() => !navigator.locks)).toBe(true);
    for (const page of [pageA, pageB]) {
      await expect(page.getByTestId("state")).toHaveText("done");
      await expect(page.getByTestId("probe")).toHaveText("ok");
      expect(await page.getByTestId("open-token").textContent())
        .toBe(await page.getByTestId("verify-token").textContent());
    }
    expect(posts).toBe(1);
    expect(probes).toBe(2);
    expect(currentSession).toBe("s1");
  });
});
