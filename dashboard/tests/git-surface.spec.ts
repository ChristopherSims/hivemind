import {test, expect, type Page} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  auditBoundNote, auditDetail, auditLabel, gitAvailability, mergeRequestBoundNote,
  mergeRequestCounts, mergeRequestLabel, shortOid,
} from "../src/git-surface";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5220;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/git-surface.html`;

// ---- pure contracts ---------------------------------------------------------

test.describe("git surface contracts", () => {
  test("a missing route, a missing repository and a refusal stay distinct", () => {
    // Disabled capability: bare 404, no protocol envelope.
    expect(gitAvailability({status: 404})).toBe("disabled");
    // Installed but this project has no repository yet.
    expect(gitAvailability({status: 409, code: "git_repository_not_initialized"}))
      .toBe("uninitialized");
    // A coded 404 is a real answer, and a 403 is a decision: both are failures here.
    expect(gitAvailability({status: 404, code: "not_found"})).toBe("failed");
    expect(gitAvailability({status: 403, code: "forbidden"})).toBe("failed");
    expect(gitAvailability(null)).toBe("ready");
  });

  test("oids are shortened, and an absent one says unknown rather than empty", () => {
    const oid = "a".repeat(40);
    expect(shortOid(oid)).toBe("a".repeat(10));
    expect(shortOid("abc")).toBe("abc");
    expect(shortOid(null)).toBe("unknown");
    expect(shortOid("")).toBe("unknown");
  });

  test("audit labels are the recorded action, not an invented summary", () => {
    expect(auditLabel({id: "x", action: "workspace:commit", at: ""})).toBe("workspace commit");
    expect(auditLabel({id: "x", action: "", at: ""})).toBe("Recorded action");
    expect(auditDetail({id: "x", action: "a", at: "", data: {ref: "refs/heads/main"}}))
      .toBe("ref=refs/heads/main");
    expect(auditDetail({id: "x", action: "a", at: ""})).toBe("");
  });

  test("merge requests name both branches and never invent a title", () => {
    expect(mergeRequestLabel({id: "m1", title: "Add retry", source_branch: "agents/a",
      target_branch: "main"})).toBe("Add retry (agents/a → main)");
    expect(mergeRequestLabel({id: "m2"})).toBe("Untitled change (an unknown branch → an unknown branch)");
    expect(mergeRequestCounts([
      {id: "1", status: "open"}, {id: "2", status: "submitted"},
      {id: "3", status: "merged"}, {id: "4", status: "closed"},
    ])).toEqual({open: 2, merged: 1, other: 1});
  });

  test("a full page of rows says it may be cut", () => {
    expect(auditBoundNote(3, 50)).toBeNull();
    expect(auditBoundNote(50, 50)).toContain("newest 50");
    expect(mergeRequestBoundNote(1)).toBeNull();
    expect(mergeRequestBoundNote(1000)).toContain("newest 1000");
  });
});

// ---- isolated harness ------------------------------------------------------

test.describe("git surface (isolated harness)", () => {
  let harness: ChildProcess | null = null;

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

  test("a ready repository shows its facts and both lists", async ({page}) => {
    await stubGit(page, {
      repository: {project_id: "proj-1", protected_branch: "main",
        main_oid: "b".repeat(40), transport: "local-only"},
      audit: [{id: "ck1", action: "workspace:commit", at: "2026-01-02T00:00:00Z",
        data: {ref: "refs/heads/main"}}],
      requests: [{id: "mr-1", title: "Add retry", source_branch: "agents/a",
        target_branch: "main", status: "open"}],
    });
    await page.goto(HARNESS);
    await expect(page.getByTestId("git-facts")).toContainText("main");
    await expect(page.getByTestId("git-facts")).toContainText("b".repeat(10));
    await expect(page.getByTestId("git-facts")).toContainText("local-only");
    await expect(page.getByTestId("git-audit")).toContainText("workspace commit");
    await expect(page.getByTestId("git-audit")).toContainText("ref=refs/heads/main");
    await expect(page.getByTestId("git-request-counts")).toHaveText("1 open, 0 merged.");
    await expect(page.getByTestId("git-requests")).toContainText("Add retry (agents/a → main)");
  });

  test("an uninitialized project says so and offers no fake history", async ({page}) => {
    await stubGit(page, {uninitialized: true});
    await page.goto(HARNESS);
    await expect(page.getByTestId("git-uninitialized")).toContainText("no repository yet");
    await expect(page.getByTestId("git-facts")).toHaveCount(0);
    await expect(page.getByTestId("git-audit")).toHaveCount(0);
    // Nothing failed: a project without a repository is a state, not an error.
    await expect(page.getByTestId("harness-error")).toHaveCount(0);
  });

  test("a disabled capability renders nothing and reports nothing", async ({page}) => {
    await page.route("**/v1/projects/*/git**", route =>
      route.fulfill({status: 404, json: {detail: "Not Found"}}));
    await page.goto(HARNESS);
    await expect(page.getByTestId("git-surface")).toHaveCount(0);
    await expect(page.getByTestId("harness-error")).toHaveCount(0);
  });

  test("a coded refusal is an error, not a disabled feature", async ({page}) => {
    await page.route("**/v1/projects/*/git**", route =>
      route.fulfill({status: 403, json: {error: {message: "forbidden", code: "forbidden"}}}));
    await page.goto(HARNESS);
    await expect(page.getByTestId("git-error")).toContainText("could not be read");
    await expect(page.getByTestId("harness-error")).toContainText("403 forbidden");
  });
});

async function stubGit(page: Page, options: {
  repository?: Record<string, unknown> | null;
  audit?: Record<string, unknown>[];
  requests?: Record<string, unknown>[];
  uninitialized?: boolean;
}) {
  await page.route("**/v1/projects/*/git:audit**", route =>
    route.fulfill({json: {data: options.audit ?? []}}));
  await page.route("**/v1/merge-requests**", route =>
    route.fulfill({json: {data: options.requests ?? []}}));
  await page.route("**/v1/projects/*/git", route => {
    if (options.uninitialized) {
      return route.fulfill({status: 409, json: {error: {
        message: "git repository not initialized", code: "git_repository_not_initialized"}}});
    }
    return route.fulfill({json: {data: options.repository}});
  });
}

async function waitForHarness() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(HARNESS);
      if (response.ok) return;
    } catch { /* not up yet */ }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error("harness did not start");
}
