import {test, expect, type Page} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  auditBoundNote, auditDetail, auditLabel, branchOwnership, buildDockModel, countsText,
  defaultSelection, filterRecords, gitAvailability, graphBranchRequest, graphCopy,
  graphMarkers, headCaption, mergeRequestBoundNote, mergeRequestCounts, mergeRequestLabel,
  mergeRequestSource, mergeRequestTarget, noResultsText, ownershipSummary,
  primaryMergeRequest, recordsCountText, resolveMergeRequest, resolveMergeRequests,
  resolveSelection, selectionKey, shortOid, transportCaption,
  type AuditEntry, type GitSelection, type MergeRequestView, type RepositoryView,
} from "../src/git-surface";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5220;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/git-surface.html`;

const REPOSITORY: RepositoryView = {
  project_id: "proj-1",
  protected_branch: "main",
  main_oid: "b".repeat(40),
  transport: "local-only",
};
const AUDIT: AuditEntry[] = [
  {id: "ck1", action: "workspace:commit", at: "2026-01-02T00:00:00Z",
    data: {ref: "refs/heads/main"}},
];
const REQUESTS: MergeRequestView[] = [
  {id: "mr-1", title: "Add retry", source_branch: "agents/a",
    target_branch: "main", status: "open"},
];
const COUNTS = {open: 1, merged: 0, other: 0};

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
    expect(headCaption(oid)).toBe("short 10 of 40 characters");
    expect(headCaption(null)).toBe("not reported");
    expect(transportCaption("local-only")).toBe("local transport, no remote");
    expect(transportCaption("")).toBe("not reported");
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
    expect(countsText({open: 1, merged: 0, other: 0})).toBe("1 open, 0 merged.");
    expect(countsText({open: 1, merged: 2, other: 3}))
      .toBe("1 open, 2 merged. 3 in another state.");
  });

  test("a full page of rows says it may be cut", () => {
    expect(auditBoundNote(3, 50)).toBeNull();
    expect(auditBoundNote(50, 50)).toContain("newest 50");
    expect(mergeRequestBoundNote(1)).toBeNull();
    expect(mergeRequestBoundNote(1000)).toContain("newest 1000");
  });

  test("merge-request branches come from reported fields only", () => {
    expect(mergeRequestSource({id: "m", source_branch: "agents/a"})).toBe("agents/a");
    // Real server rows store the workspace branch as `branch`.
    expect(mergeRequestSource({id: "m", branch: "agents/worker"})).toBe("agents/worker");
    // An agent id alone never fabricates a branch name.
    expect(mergeRequestSource({id: "m", agent_id: "agent_1"})).toBeNull();
    expect(mergeRequestTarget({id: "m", target_branch: "main"})).toBe("main");
    expect(mergeRequestTarget({id: "m"}, "main")).toBe("main");
    expect(mergeRequestTarget({id: "m"})).toBeNull();

    const resolved = resolveMergeRequest({
      id: "m", branch: "agents/worker", agent_id: "agent_9", status: "open",
    }, "main");
    expect(resolved).toMatchObject({
      id: "m", title: "Untitled change", sourceBranch: "agents/worker", sourceKnown: true,
      targetBranch: "main", targetKnown: true, status: "open", agentId: "agent_9",
    });
    const bare = resolveMergeRequest({id: "m2"});
    expect(bare).toMatchObject({
      sourceBranch: "an unknown branch", sourceKnown: false,
      targetBranch: "an unknown branch", targetKnown: false,
      status: "unknown", agentId: null,
    });
  });

  test("primary and branch requests prefer open records and real source branches", () => {
    const resolved = resolveMergeRequests([
      {id: "merged", title: "Old", source_branch: "agents/old", target_branch: "main", status: "merged"},
      {id: "open", title: "New", source_branch: "agents/new", target_branch: "main", status: "open"},
    ], "main");
    expect(primaryMergeRequest(resolved)?.id).toBe("open");
    expect(graphBranchRequest(resolved)?.sourceBranch).toBe("agents/new");
    expect(defaultSelection(resolved)).toEqual({kind: "mr", id: "open"});
    expect(defaultSelection([])).toEqual({kind: "head"});

    const noSource = resolveMergeRequests([
      {id: "x", title: "No source", status: "open"},
      {id: "y", title: "Has source", source_branch: "agents/y", status: "merged"},
    ], "main");
    expect(primaryMergeRequest(noSource)?.id).toBe("x");
    expect(graphBranchRequest(noSource)?.id).toBe("y");
  });

  test("branch ownership names main and real sources without inventing agent ids", () => {
    const resolved = resolveMergeRequests([
      {id: "m1", title: "One", source_branch: "agents/a", target_branch: "main", status: "open"},
      {id: "m2", title: "Two", source_branch: "agents/a", target_branch: "main", status: "merged",
        agent_id: "agent_7"},
      {id: "m3", title: "Three", source_branch: "agents/b", target_branch: "main", status: "open"},
      {id: "m4", title: "Main", source_branch: "main", target_branch: "main", status: "closed"},
    ], "main");
    const ownership = branchOwnership(resolved, "main");
    expect(ownership).toEqual([
      {branch: "main", role: "protected", agentId: null},
      {branch: "agents/a", role: "agent", agentId: "agent_7"},
      {branch: "agents/b", role: "agent", agentId: null},
    ]);
    expect(ownershipSummary(ownership[0])).toBe("Protected branch");
    expect(ownershipSummary(ownership[1]))
      .toBe("Agent workspace on agents/a (agent id agent_7)");
    expect(ownershipSummary(ownership[2]))
      .toBe("Agent workspace on agents/b (agent id not reported by this read)");
  });

  test("selections fall back truthfully when the selected record is absent", () => {
    const resolved = resolveMergeRequests(REQUESTS, "main");
    const pick = (selection: GitSelection | null) => resolveSelection(selection, AUDIT, resolved);
    expect(pick(null)).toEqual({kind: "mr", id: "mr-1"});
    expect(pick({kind: "main"})).toEqual({kind: "main"});
    expect(pick({kind: "head"})).toEqual({kind: "head"});
    expect(pick({kind: "commit", id: "missing"})).toEqual({kind: "commit", id: "ck1"});
    expect(pick({kind: "agents", id: "whatever"})).toEqual({kind: "agents", id: "mr-1"});
    expect(pick({kind: "mr", id: "missing"})).toEqual({kind: "mr", id: "mr-1"});
    expect(resolveSelection({kind: "agents"}, [], [])).toEqual({kind: "head"});
    expect(resolveSelection({kind: "commit"}, [], resolved)).toEqual({kind: "mr", id: "mr-1"});
    expect(selectionKey({kind: "mr", id: "mr-1"})).toBe("mr:mr-1");
  });

  test("graph markers exist only for facts this read returned", () => {
    const empty = graphMarkers({auditCount: 0, primary: null, branchRequest: null});
    expect(empty.map(marker => marker.id)).toEqual(["main", "head"]);
    const noSource = resolveMergeRequests([{id: "x", title: "No source", status: "open"}], "main");
    const primary = primaryMergeRequest(noSource);
    const branch = graphBranchRequest(noSource);
    expect(graphMarkers({auditCount: 1, primary, branchRequest: branch}).map(m => m.id))
      .toEqual(["main", "head", "commit", "mr"]);
    const withSource = resolveMergeRequests(REQUESTS, "main");
    expect(graphMarkers({
      auditCount: 1, primary: primaryMergeRequest(withSource),
      branchRequest: graphBranchRequest(withSource),
    }).map(marker => marker.id)).toEqual(["main", "head", "commit", "agents", "mr"]);
    expect(empty.find(marker => marker.id === "head")).toMatchObject({x: 30, y: 68.9});
  });

  test("graph copy never claims a branch point the read does not carry", () => {
    const resolved = resolveMergeRequests(REQUESTS, "main");
    const branchRequest = graphBranchRequest(resolved);
    const ready = graphCopy({resolved, branchRequest, protectedBranch: "main", bounded: false});
    expect(ready.sub).toContain("built only from the records this read returned");
    expect(ready.note).toContain("Agent branch agents/a is drawn from the merge request source branch");
    expect(ready.note).toContain("exact branch point on main is not part of this read");
    const bounded = graphCopy({resolved, branchRequest, protectedBranch: "main", bounded: true});
    expect(bounded.sub).toContain("bounded window");
    const empty = graphCopy({resolved: [], branchRequest: null, protectedBranch: "main", bounded: false});
    expect(empty.sub).toContain("No agent branch is drawn");
    expect(empty.note).toContain("Only the protected branch and its head are known");
  });

  test("record filtering and counts stay precise", () => {
    const resolved = resolveMergeRequests(REQUESTS, "main");
    const hit = filterRecords(AUDIT, resolved, "retry");
    expect(hit.actions).toHaveLength(0);
    expect(hit.requests).toHaveLength(1);
    const refHit = filterRecords(AUDIT, resolved, "refs/heads/main");
    expect(refHit.actions).toHaveLength(1);
    expect(refHit.requests).toHaveLength(0);
    expect(filterRecords(AUDIT, resolved, "   ").actions).toHaveLength(1);
    expect(filterRecords(AUDIT, resolved, "zzz").actions).toHaveLength(0);
    expect(recordsCountText(0, 0)).toBe("No records to filter");
    expect(recordsCountText(2, 1)).toBe("1 of 2 records shown");
    expect(noResultsText(" zzz ")).toBe('No recorded actions or merge requests match "zzz".');
  });

  test("dock model reports unknown fields and never invents an agent id", () => {
    const resolved = resolveMergeRequests(REQUESTS, "main");
    const base = {repository: REPOSITORY, audit: AUDIT, resolved, counts: COUNTS};
    const main = buildDockModel({...base, selection: {kind: "main"}});
    expect(main).toMatchObject({kind: "Branch", title: "main", sub: "Protected branch · main line"});
    expect(main.rows).toContainEqual({label: "Ref", value: "refs/heads/main"});

    const head = buildDockModel({...base, selection: {kind: "head"}});
    expect(head.kind).toBe("Head node");
    expect(head.rows).toContainEqual({label: "Full oid", value: "b".repeat(40), breakAll: true});

    const commit = buildDockModel({...base, selection: {kind: "commit", id: "ck1"}});
    expect(commit.title).toBe("workspace commit");
    expect(commit.rows).toContainEqual({label: "Operation", value: "workspace:commit"});
    expect(commit.rows).toContainEqual({label: "Detail", value: "ref=refs/heads/main"});
    expect(commit.rows).toContainEqual({label: "Source", value: "Operator audit entry"});

    const agents = buildDockModel({...base, selection: {kind: "agents", id: "mr-1"}});
    expect(agents.kind).toBe("Agent branch");
    expect(agents.title).toBe("agents/a");
    expect(agents.rows).toContainEqual({label: "Agent id", value: "Not reported by this read"});
    expect(agents.rows).toContainEqual({label: "Used by",
      value: "Agent workspace on agents/a (agent id not reported by this read)"});
    expect(agents.note).toContain("does not report an agent id");
    expect(JSON.stringify(agents)).not.toContain("agent_");

    const reported = resolveMergeRequests([
      {id: "mr-9", title: "Real row", branch: "agents/worker", agent_id: "agent_42",
        target_branch: "main", status: "open"},
    ], "main");
    const reportedDock = buildDockModel({
      repository: REPOSITORY, audit: [], resolved: reported,
      counts: {open: 1, merged: 0, other: 0}, selection: {kind: "agents", id: "mr-9"},
    });
    expect(reportedDock.rows).toContainEqual({label: "Agent id", value: "agent_42"});
    expect(reportedDock.note).toContain("reports agent id agent_42");

    const mr = buildDockModel({...base, selection: {kind: "mr", id: "mr-1"}});
    expect(mr.kind).toBe("Merge request");
    expect(mr.sub).toBe("Open merge request · agents/a into main");
    expect(mr.rows).toContainEqual({label: "Source branch", value: "agents/a"});
    expect(mr.rows).toContainEqual({label: "Target branch", value: "main"});
    expect(mr.rows).toContainEqual({label: "Counts", value: "1 open, 0 merged."});

    const sparseRepo: RepositoryView = {project_id: "p", protected_branch: "", main_oid: "",
      transport: ""};
    const sparse = buildDockModel({
      repository: sparseRepo, audit: [{id: "a", action: "", at: "", data: null}],
      resolved: resolveMergeRequests([{id: "m", status: "open"}], ""),
      counts: {open: 1, merged: 0, other: 0}, selection: {kind: "mr", id: "m"},
    });
    expect(sparse.rows).toContainEqual({label: "Source branch", value: "an unknown branch"});
    expect(sparse.rows).toContainEqual({label: "Target branch", value: "an unknown branch"});
    expect(sparse.note).toContain("No source branch is reported");
    const sparseHead = buildDockModel({
      repository: sparseRepo, audit: [], resolved: [], counts: {open: 0, merged: 0, other: 0},
      selection: {kind: "head"},
    });
    expect(sparseHead.kind).toBe("Head node");
    expect(sparseHead.rows).toContainEqual({label: "Branch", value: "unknown"});
    expect(sparseHead.rows).toContainEqual({label: "Short oid", value: "unknown"});
    expect(sparseHead.rows).toContainEqual(
      {label: "Full oid", value: "not reported", breakAll: true});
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

  test("a ready repository shows facts, graph nodes, ownership, dock and lists", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stubGit(page, {repository: REPOSITORY, audit: AUDIT, requests: REQUESTS});
    await page.goto(HARNESS);

    await expect(page.getByTestId("git-facts")).toContainText("main");
    await expect(page.getByTestId("git-facts")).toContainText("b".repeat(10));
    await expect(page.getByTestId("git-facts")).toContainText("local-only");
    await expect(page.getByTestId("git-facts")).toContainText("short 10 of 40 characters");
    await expect(page.getByTestId("git-readonly")).toHaveText("Read-only");

    await expect(page.locator(".git-surface line.git-main")).toHaveCount(1);
    await expect(page.locator(".git-surface path.git-branch")).toHaveCount(1);
    const branchPath = await page.locator(".git-surface path.git-branch").getAttribute("d");
    expect(branchPath).toContain("C 420 262 430 112 500 112");
    await expect(page.locator(".git-surface circle.git-junction")).toHaveCount(2);

    for (const id of ["main", "head", "commit", "agents", "mr"]) {
      await expect(page.getByTestId(`git-marker-${id}`)).toBeVisible();
    }

    const key = page.getByTestId("git-branch-key");
    await expect(key).toContainText("main Protected branch");
    await expect(key).toContainText("agents/a Agent branch");
    await expect(key).toContainText(
      "Used by: Agent workspace on agents/a (agent id not reported by this read)");

    const dock = page.getByTestId("git-dock");
    await expect(dock).toContainText("Merge request");
    await expect(dock).toContainText("Add retry");
    await expect(dock).toContainText("Open merge request · agents/a into main");
    await expect(dock).toContainText("agents/a");
    await expect(dock).toContainText("1 open, 0 merged.");
    await expect(dock).toContainText("Where agents/a left main is not part of this read.");

    await expect(page.getByTestId("git-audit")).toContainText("workspace commit");
    await expect(page.getByTestId("git-audit")).toContainText("ref=refs/heads/main");
    await expect(page.getByTestId("git-audit")).toContainText("2026-01-02T00:00:00Z");
    await expect(page.getByTestId("git-request-counts")).toHaveText("1 open, 0 merged.");
    await expect(page.getByTestId("git-requests")).toContainText("Add retry");
    await expect(page.getByTestId("git-requests")).toContainText("agents/a");
    await expect(page.getByTestId("git-requests")).toContainText("main");
    await expect(page.getByTestId("git-records-count")).toHaveText("2 of 2 records shown");
  });

  test("nodes and record rows update the detail dock", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stubGit(page, {repository: REPOSITORY, audit: AUDIT, requests: REQUESTS});
    await page.goto(HARNESS);
    const dock = page.getByTestId("git-dock");

    await page.getByTestId("git-marker-head").click();
    await expect(page.getByTestId("git-marker-head")).toHaveAttribute("aria-pressed", "true");
    await expect(dock).toContainText("Head node");
    await expect(dock).toContainText("b".repeat(40));

    await page.getByTestId("git-marker-commit").click();
    await expect(dock).toContainText("Recorded action");
    await expect(dock).toContainText("workspace:commit");
    await expect(dock).toContainText("ref=refs/heads/main");
    await expect(dock).toContainText("2026-01-02T00:00:00Z");
    await expect(dock).toContainText("Operator audit entry");

    await page.getByTestId("git-marker-main").click();
    await expect(dock).toContainText("Branch");
    await expect(dock).toContainText("refs/heads/main");
    await expect(dock).toContainText("local-only");

    await page.getByTestId("git-marker-agents").click();
    await expect(dock).toContainText("Agent branch");
    await expect(dock).toContainText("Agent id");
    await expect(dock).toContainText("Not reported by this read");
    await expect(dock).toContainText("does not report an agent id");
    await expect(dock).not.toContainText("agent_");

    await page.getByTestId("git-request-row").click();
    await expect(page.getByTestId("git-request-row")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("git-marker-mr")).toHaveAttribute("aria-pressed", "true");
    await expect(dock).toContainText("Merge request");

    await page.getByTestId("git-audit-row").click();
    await expect(page.getByTestId("git-audit-row")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("git-marker-commit")).toHaveAttribute("aria-pressed", "true");
    await expect(dock).toContainText("Recorded action");
  });

  test("filters narrow both record lists and clear cleanly", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stubGit(page, {repository: REPOSITORY, audit: AUDIT, requests: REQUESTS});
    await page.goto(HARNESS);
    const filter = page.getByTestId("git-filter");
    const count = page.getByTestId("git-records-count");

    await expect(page.getByTestId("git-clear-filter")).toBeHidden();
    await filter.fill("retry");
    await expect(count).toHaveText("1 of 2 records shown");
    await expect(page.getByTestId("git-audit-section")).toContainText("No matching entries in this list.");
    await expect(page.getByTestId("git-requests")).toContainText("Add retry");
    await expect(page.getByTestId("git-clear-filter")).toBeVisible();

    await filter.fill("workspace");
    await expect(count).toHaveText("1 of 2 records shown");
    await expect(page.getByTestId("git-audit")).toContainText("workspace commit");
    await expect(page.getByTestId("git-requests-section"))
      .toContainText("No matching entries in this list.");

    await filter.fill("zzz");
    await expect(count).toHaveText("0 of 2 records shown");
    const noResults = page.getByTestId("git-no-results");
    await expect(noResults).toBeVisible();
    await expect(noResults).toContainText('No recorded actions or merge requests match "zzz".');
    await noResults.getByRole("button", {name: "Clear filter"}).click();
    await expect(filter).toHaveValue("");
    await expect(count).toHaveText("2 of 2 records shown");
    await expect(noResults).toHaveCount(0);
  });

  test("marker geometry sits on the rail points and inside the yard", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stubGit(page, {repository: REPOSITORY, audit: AUDIT, requests: REQUESTS});
    await page.goto(HARNESS);
    await expect(page.getByTestId("git-marker-mr")).toBeVisible();

    const measured = await page.evaluate(() => {
      const yard = document.querySelector('[data-testid="git-graph"]')!.getBoundingClientRect();
      const surface = document.querySelector('[data-testid="git-surface"]') as HTMLElement;
      const board = document.querySelector(".git-board")!.getBoundingClientRect();
      const dock = document.querySelector('[data-testid="git-dock"]')!.getBoundingClientRect();
      const markers: Record<string, {relX: number; relY: number; inside: boolean}> = {};
      for (const id of ["main", "head", "commit", "agents", "mr"]) {
        const rect = document.querySelector(`[data-testid="git-marker-${id}"]`)!
          .getBoundingClientRect();
        markers[id] = {
          relX: ((rect.left + rect.width / 2 - yard.left) / yard.width) * 100,
          relY: ((rect.top + rect.height / 2 - yard.top) / yard.height) * 100,
          inside: rect.left >= yard.left - 1 && rect.right <= yard.right + 1 &&
            rect.top >= yard.top - 1 && rect.bottom <= yard.bottom + 1,
        };
      }
      const plates = Array.from(document.querySelectorAll(".git-plate")).map(node => {
        const rect = node.getBoundingClientRect();
        return {
          leftOk: rect.left >= yard.left - 1,
          rightOk: rect.right <= yard.right + 1,
          topOk: rect.top >= yard.top - 1,
          bottomOk: rect.bottom <= yard.bottom + 1,
        };
      });
      return {
        markers,
        plates,
        stacked: dock.top >= board.bottom - 1,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        surfaceOverflow: surface.scrollWidth - surface.clientWidth,
      };
    });

    expect(measured.markers.main.relX).toBeCloseTo(14, 0);
    expect(measured.markers.main.relY).toBeCloseTo(68.9, 0);
    expect(measured.markers.head.relX).toBeCloseTo(30, 0);
    expect(measured.markers.commit.relX).toBeCloseTo(56, 0);
    expect(measured.markers.agents.relX).toBeCloseTo(50, 0);
    expect(measured.markers.agents.relY).toBeCloseTo(29.5, 0);
    expect(measured.markers.mr.relX).toBeCloseTo(80, 0);
    expect(measured.markers.mr.relY).toBeCloseTo(68.9, 0);
    for (const id of ["main", "head", "commit", "agents", "mr"]) {
      expect(measured.markers[id].inside).toBe(true);
    }
    for (const plate of measured.plates) {
      expect(plate).toEqual({leftOk: true, rightOk: true, topOk: true, bottomOk: true});
    }
    expect(measured.stacked).toBe(true);
    expect(measured.overflow).toBeLessThanOrEqual(0);
    expect(measured.surfaceOverflow).toBeLessThanOrEqual(1);
  });

  test("a phone viewport stacks the layout without horizontal overflow", async ({page}) => {
    await page.setViewportSize({width: 390, height: 844});
    await stubGit(page, {repository: REPOSITORY, audit: AUDIT, requests: REQUESTS});
    await page.goto(HARNESS);
    await expect(page.getByTestId("git-marker-mr")).toBeVisible();

    const mobile = await page.evaluate(() => {
      const tracks = (selector: string) => {
        const node = document.querySelector(selector) as HTMLElement;
        return getComputedStyle(node).gridTemplateColumns.trim().split(/\s+/).length;
      };
      const yard = document.querySelector('[data-testid="git-graph"]')!.getBoundingClientRect();
      const surface = document.querySelector('[data-testid="git-surface"]') as HTMLElement;
      const board = document.querySelector(".git-board")!.getBoundingClientRect();
      const dock = document.querySelector('[data-testid="git-dock"]')!.getBoundingClientRect();
      const markersInside = ["main", "head", "commit", "agents", "mr"].every(id => {
        const rect = document.querySelector(`[data-testid="git-marker-${id}"]`)!
          .getBoundingClientRect();
        return rect.left >= yard.left - 1 && rect.right <= yard.right + 1 &&
          rect.top >= yard.top - 1 && rect.bottom <= yard.bottom + 1;
      });
      const platesInside = Array.from(document.querySelectorAll(".git-plate")).every(node => {
        const rect = node.getBoundingClientRect();
        return rect.left >= yard.left - 1 && rect.right <= yard.right + 1 &&
          rect.top >= yard.top - 1 && rect.bottom <= yard.bottom + 1;
      });
      return {
        tileTracks: tracks(".git-tiles"),
        recordTracks: tracks(".git-reclists"),
        boardTracks: tracks(".git-boardrow"),
        stacked: dock.top >= board.bottom - 1,
        markersInside,
        platesInside,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        surfaceOverflow: surface.scrollWidth - surface.clientWidth,
      };
    });

    expect(mobile.tileTracks).toBe(1);
    expect(mobile.recordTracks).toBe(1);
    expect(mobile.boardTracks).toBe(1);
    expect(mobile.stacked).toBe(true);
    expect(mobile.markersInside).toBe(true);
    expect(mobile.platesInside).toBe(true);
    expect(mobile.overflow).toBeLessThanOrEqual(0);
    expect(mobile.surfaceOverflow).toBeLessThanOrEqual(1);
  });

  test("backend-shaped merge request rows report branch and agent id truthfully", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stubGit(page, {
      repository: REPOSITORY,
      audit: AUDIT,
      requests: [{id: "mr-real", title: "Real row", branch: "agents/worker",
        agent_id: "agent_42", status: "open"}],
    });
    await page.goto(HARNESS);
    await expect(page.getByTestId("git-requests")).toContainText("agents/worker");
    await expect(page.getByTestId("git-requests")).toContainText("main");
    const key = page.getByTestId("git-branch-key");
    await expect(key).toContainText("Agent workspace on agents/worker (agent id agent_42)");
    await page.getByTestId("git-marker-agents").click();
    await expect(page.getByTestId("git-dock")).toContainText("agent_42");
    await expect(page.getByTestId("git-dock")).toContainText("reports agent id agent_42");
  });

  test("an uninitialized project says so and offers no fake history", async ({page}) => {
    await stubGit(page, {uninitialized: true});
    await page.goto(HARNESS);
    await expect(page.getByTestId("git-uninitialized")).toContainText("no repository yet");
    await expect(page.getByTestId("git-uninitialized")).toContainText("no branch, history or audit trail");
    await expect(page.getByTestId("git-facts")).toHaveCount(0);
    await expect(page.getByTestId("git-audit")).toHaveCount(0);
    await expect(page.getByTestId("git-graph")).toHaveCount(0);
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
    await expect(page.getByTestId("git-error")).toContainText("403 forbidden");
    await expect(page.getByTestId("harness-error")).toContainText("403 forbidden");
    await expect(page.getByTestId("git-facts")).toHaveCount(0);
  });

  test("a pending read shows the loading state, not stale facts", async ({page}) => {
    await stubGit(page, {
      repository: REPOSITORY, audit: AUDIT, requests: REQUESTS, delayMs: 1500,
    });
    await page.goto(HARNESS);
    const loading = page.getByTestId("git-loading");
    await expect(loading).toBeVisible();
    await expect(loading).toContainText("Reading the repository...");
    await expect(page.getByTestId("git-facts")).toHaveCount(0);
    await expect(page.getByTestId("git-facts")).toBeVisible({timeout: 5000});
  });

  test("an empty repository read draws only the known main line facts", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stubGit(page, {repository: REPOSITORY, audit: [], requests: []});
    await page.goto(HARNESS);
    await expect(page.getByTestId("git-audit-empty"))
      .toHaveText("No actions are recorded for this project.");
    await expect(page.getByTestId("git-requests-empty"))
      .toHaveText("No merge requests have been opened for this project.");
    await expect(page.getByTestId("git-marker-main")).toBeVisible();
    await expect(page.getByTestId("git-marker-head")).toBeVisible();
    await expect(page.getByTestId("git-marker-commit")).toHaveCount(0);
    await expect(page.getByTestId("git-marker-agents")).toHaveCount(0);
    await expect(page.getByTestId("git-marker-mr")).toHaveCount(0);
    await expect(page.locator(".git-surface path.git-branch")).toHaveCount(0);
    await expect(page.getByTestId("git-graph-sub"))
      .toContainText("No agent branch is drawn");
    await expect(page.getByTestId("git-branch-key")).not.toContainText("Agent branch");
    await expect(page.getByTestId("git-dock")).toContainText("Head node");
    await expect(page.getByTestId("git-records-count")).toHaveText("No records to filter");
    await expect(page.getByTestId("git-request-counts")).toHaveText("0 open, 0 merged.");
  });

  test("bounded reads say the windows may be cut", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    const audit: AuditEntry[] = Array.from({length: 50}, (_, index) => ({
      id: `ck-${index}`, action: "workspace:commit", at: "2026-01-02T00:00:00Z",
      data: {ref: "refs/heads/main"},
    }));
    const requests: MergeRequestView[] = Array.from({length: 1000}, (_, index) => ({
      id: `mr-${index}`, title: `Change ${index}`, source_branch: "agents/a",
      target_branch: "main", status: "open",
    }));
    await stubGit(page, {repository: REPOSITORY, audit, requests});
    await page.goto(HARNESS);
    await expect(page.getByTestId("git-audit-bound"))
      .toHaveText("Showing the newest 50 recorded actions; older ones are not shown.");
    await expect(page.getByTestId("git-requests-bound"))
      .toHaveText("Showing the newest 1000 merge requests; older ones are not shown.");
    await expect(page.getByTestId("git-graph-sub")).toContainText("bounded window");
    await expect(page.getByTestId("git-graph-note"))
      .toContainText("Agent branch agents/a is drawn from the merge request source branch");
    await expect(page.getByTestId("git-records-count")).toHaveText("1050 of 1050 records shown");
    await expect(page.getByTestId("git-request-counts")).toHaveText("1000 open, 0 merged.");
  });
});

async function stubGit(page: Page, options: {
  repository?: unknown;
  audit?: unknown[];
  requests?: unknown[];
  uninitialized?: boolean;
  delayMs?: number;
}) {
  await page.route("**/v1/projects/*/git:audit**", route =>
    route.fulfill({json: {data: options.audit ?? []}}));
  await page.route("**/v1/merge-requests**", route =>
    route.fulfill({json: {data: options.requests ?? []}}));
  await page.route("**/v1/projects/*/git", async route => {
    if (options.uninitialized) {
      return route.fulfill({status: 409, json: {error: {
        message: "git repository not initialized", code: "git_repository_not_initialized"}}});
    }
    if (options.delayMs) await new Promise(resolve => setTimeout(resolve, options.delayMs));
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
