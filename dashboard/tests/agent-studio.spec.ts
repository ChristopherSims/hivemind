import {test, expect, type Page} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  activityLine, ageLabel, attributionNote, captureDetail, captureIsTrustworthy, captureNote,
  filterAgents, filterEdits, isLive, presenceLabel, needsAttention, progressLabel, progressPct,
  statusBarGroups, statusBarLine, statusBarSummary, unassigned,
  type StudioAgent, type StudioSnapshot,
} from "../src/agent-studio";
import {validatePreviewUrl} from "../src/preview-url";

/*
 * Live agent studio.
 *
 * Part 1 covers the pure contracts in-process. Part 2 mounts the studio and the
 * shared live strip in an isolated vite dev server on port 5214, clear of the
 * other harnesses (5197-5213) and the python fixture (8766). Every request is
 * stubbed here, so no Hivemind store is touched and the spec does not depend on
 * a seeded preview target.
 */

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5214;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/agent-studio.html`;
let harness: ChildProcess | null = null;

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

/** Derived, not hardcoded: the stub tally can then never disagree with its rows. */
function tally(agents: readonly StudioAgent[]) {
  const counts = {healthy: 0, gaps: 0, unknown: 0, no_run: 0};
  for (const item of agents) {
    if (!item.run_id) { counts.no_run += 1; continue; }
    const state = item.capture_health?.state ?? "unknown";
    counts[state] += 1;
  }
  return counts;
}

function agent(overrides: Partial<StudioAgent> = {}): StudioAgent {
  return {
    id: "agent-1", display_name: "Droid worker", base_color_token: "teal", effective_role: "worker",
    description: "Building the navigation", status: "running", presence: "online",
    run_id: "run-1", run_status: "running",
    capture_health: {state: "gaps", quarantined_event_count: 2, missing_sources: 1,
      reason: "missing_source_sequences"},
    current_task: {id: "task-1", title: "Build navigation", status: "running", progress: 40,
      summary: "Navigation in progress"},
    tasks: [{task_id: "task-1", title: "Build navigation", status: "running", progress: 40}],
    summary: "Navigation in progress", summary_origin: "agent_reported",
    tools: [{name: "apply_patch", state: "active", detail: "Patching the header"}],
    current_tool: {name: "apply_patch", state: "active", detail: "Patching the header"},
    recent_edits: [{path: "src/header.tsx", change: "modified", at: "2026-12-13T12:00:00Z"}],
    screenshots: [],
    recent_activity: {agent_id: "agent-1", run_id: "run-1", kind: "tool.progressed",
      label: "Patching the header", at: "2026-12-13T12:00:00Z", attribution: "confirmed"},
    ...overrides,
  };
}

function snapshot(overrides: Partial<StudioSnapshot> = {}): StudioSnapshot {
  const agents = overrides.agents ?? [agent(),
    agent({id: "agent-2", display_name: "Oh my Pi worker", presence: "stale", status: "blocked",
      run_status: "blocked", current_tool: null, tools: [], summary: null, summary_origin: null,
      current_task: null, recent_edits: [], screenshots: [],
      capture_health: {state: "unknown", quarantined_event_count: null, missing_sources: 0,
        reason: null}}),
    agent({id: "agent-3", display_name: "Idle agent", presence: "unknown", run_id: null,
      run_status: null, status: "idle", current_tool: null, tools: [], summary: null,
      summary_origin: null, current_task: null, recent_edits: [], screenshots: [],
      recent_activity: null})];
  return {
    project_id: "proj-1", generated_at: Math.floor(Date.now() / 1000), scope: "authorized_principal",
    authority: "canonical_reported_activity", presence_basis: "last_seen_at_heartbeats",
    presence_thresholds_seconds: {online_within: 15, stale_within: 30},
    limits: {agents: 64, tasks: 200, runs: 200, events_scanned: 240, events: 120,
      recent_edits: 40, tools_per_agent: 4, edits_per_agent: 6,
      screenshots_scanned: 120, screenshots: 40, screenshots_per_agent: 6},
    truncated: {agents: false, tasks: false, runs: false, events: false, screenshots: false},
    counts: {agents: agents.length, online_agents: 1, active_runs: 2, assignments: 2,
      tasks_by_status: {running: 1, queued: 1}},
    agents,
    assignments: [
      {task_id: "task-1", title: "Build navigation", status: "running", agent_id: "agent-1",
        progress: 40, progress_basis: "agent_self_report", summary: "Navigation in progress"},
      {task_id: "task-2", title: "Review the diff", status: "queued", agent_id: null,
        progress: null, progress_basis: "agent_self_report", summary: null},
    ],
    recent_activity: [{agent_id: "agent-1", run_id: "run-1", kind: "tool.progressed",
      label: "Patching the header", at: "2026-12-13T12:00:00Z", attribution: "confirmed"}],
    recent_edits: [{path: "src/header.tsx", change: "modified", at: "2026-12-13T12:00:00Z"},
      {path: "src/footer.tsx", change: "created", at: "2026-12-13T11:58:00Z"}],
    recent_screenshots: [],
    capture_counts: tally(agents),
    preview: {mode: "operator_configured_client_side", authority: "none", note: "operator only"},
    honesty: {presence_is_attestation: false, summary_is_agent_reported: true,
      preview_content_is_untrusted: true, screenshots_are_agent_provided: true},
    snapshot_cursor: "a".repeat(64),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Part 1: pure contracts
// ---------------------------------------------------------------------------

test.describe("live studio contracts", () => {
  test("presence labels never promote an unmeasured agent", () => {
    expect(presenceLabel({presence: "online"})).toBe("Online");
    expect(presenceLabel({presence: "unknown"})).toBe("Presence unknown");
    expect(isLive({run_id: null, run_status: null})).toBe(false);
    expect(isLive({run_id: "run-1", run_status: "completed"})).toBe(false);
    expect(isLive({run_id: "run-1", run_status: "blocked"})).toBe(true);
  });

  test("activity line prefers the live tool, then attributed reports, then absence", () => {
    expect(activityLine(agent())).toBe("Running apply_patch");
    expect(activityLine(agent({current_tool: null}))).toBe("Navigation in progress");
    expect(activityLine(agent({current_tool: null, summary: null, current_task: null})))
      .toBe("Patching the header");
    expect(activityLine(agent({current_tool: null, summary: null, current_task: null,
      recent_activity: null, run_id: "run-1", run_status: "running"})))
      .toBe("Live run, no reported summary yet");
    expect(activityLine(agent({current_tool: null, summary: null, current_task: null,
      recent_activity: null, run_id: null, run_status: null}))).toBe("No reported activity");
  });

  test("progress is a self-report and unknown is never zero", () => {
    expect(progressLabel(40)).toBe("40% self-reported");
    expect(progressLabel(null)).toBe("Progress unknown");
    expect(progressPct(140)).toBe("100%");
    expect(progressPct(-5)).toBe("0%");
    expect(progressPct(null)).toBe("0%");
    expect(attributionNote({summary_origin: "task_checkpoint"})).toContain("checkpoint");
    expect(attributionNote({summary_origin: null})).toBe("Origin unknown");
  });

  test("filters keep unassigned work and measured attention visible", () => {
    const agents = [agent(), agent({id: "agent-2", status: "blocked", presence: "stale"}),
      agent({id: "agent-3", run_id: null, run_status: null, presence: "unknown"})];
    expect(filterAgents(agents, "all")).toHaveLength(3);
    expect(filterAgents(agents, "live").map(item => item.id)).toEqual(["agent-1", "agent-2"]);
    expect(filterAgents(agents, "attention").map(item => item.id)).toEqual(["agent-2"]);
    const tasks = snapshot().assignments;
    expect(unassigned(tasks).map(task => task.task_id)).toEqual(["task-2"]);
    expect(filterEdits(snapshot().recent_edits, "created").map(edit => edit.path))
      .toEqual(["src/footer.tsx"]);
  });

  test("preview admission accepts only loopback HTTP and HTTPS", () => {
    for (const allowed of ["http://localhost:3000", "http://127.0.0.1:5173", "http://[::1]:8080",
      "https://preview.example.com/app", "localhost:3000", "127.0.0.1:8000", "example.com"]) {
      expect(validatePreviewUrl(allowed).ok, allowed).toBe(true);
    }
    for (const refused of ["javascript:alert(1)", "data:text/html,<b>x</b>", "file:///etc/passwd",
      "ftp://example.com/a", "mailto:ops@example.com", "ws://127.0.0.1:9000",
      "http://example.com", "http://10.0.0.5:3000", "  ", "chrome-extension://abc/x"]) {
      expect(validatePreviewUrl(refused).ok, refused).toBe(false);
    }
    const coerced = validatePreviewUrl("localhost:3000");
    expect(coerced.ok && coerced.url).toBe("http://localhost:3000/");
    const secure = validatePreviewUrl("example.com/app");
    expect(secure.ok && secure.url).toBe("https://example.com/app");
  });

  test("the header bar groups agents by measured state only", () => {
    const groups = statusBarGroups([
      agent(),
      agent({id: "blocked", status: "blocked", presence: "stale"}),
      agent({id: "idle", run_id: null, run_status: null, presence: "unknown", status: "idle"}),
    ]);
    expect(groups.map(group => [group.id, group.agents.map(item => item.id)])).toEqual([
      ["attention", ["blocked"]], ["working", ["agent-1"]], ["idle", ["idle"]],
    ]);
    // No agents in a state means no empty section, never a fabricated zero row.
    expect(statusBarGroups([])).toEqual([]);
    expect(statusBarGroups([agent()]).map(group => group.id)).toEqual(["working"]);
    // The header pill and the studio filter share one predicate.
    expect(statusBarGroups([agent({id: "blocked", status: "blocked"})])
      .find(group => group.id === "attention")!.agents.map(item => item.id)).toEqual(["blocked"]);
    expect(needsAttention(agent({status: "paused"}))).toBe(true);
    expect(needsAttention(agent({presence: "stale", run_id: null, run_status: null}))).toBe(false);
  });

  test("the trigger falls back to roster size instead of claiming 0 working", () => {
    expect(statusBarSummary([agent()])).toBe("1 working");
    const idle = agent({run_id: null, run_status: null, presence: "unknown"});
    expect(statusBarSummary([idle])).toBe("1 agent");
    expect(statusBarSummary([idle, idle])).toBe("2 agents");
    expect(statusBarSummary([])).toBe("0 agents");
    // Measured online beats roster size but not working; zero online is not a
    // figure worth showing, so it falls through rather than claiming "0 online".
    expect(statusBarSummary([idle, idle], 2)).toBe("2 online");
    expect(statusBarSummary([idle, idle], 0)).toBe("2 agents");
    expect(statusBarSummary([agent(), idle], 2)).toBe("1 working");
    // A blocked-but-live agent is attention, not working: the pill must agree
    // with the panel's Working group instead of double-counting it.
    expect(statusBarSummary([agent({id: "blocked", status: "blocked"})])).toBe("1 agent");
    expect(statusBarSummary([agent(), agent({id: "blocked", status: "blocked"})])).toBe("1 working");
  });

  test("the header bar line prefers live tool, then task, then report, then presence", () => {
    expect(statusBarLine(agent())).toBe("apply_patch");
    expect(statusBarLine(agent({current_tool: null}))).toBe("Build navigation");
    expect(statusBarLine(agent({current_tool: null, current_task: null}))).toBe("Navigation in progress");
    expect(statusBarLine(agent({current_tool: null, current_task: null, summary: null,
      run_id: null, run_status: null, presence: "offline"}))).toBe("Offline");
  });

  test("capture states are measured and never promoted from silence", () => {
    // No measurement is 'unknown', which is not 'healthy'.
    expect(captureNote(agent({capture_health: undefined}))).toMatchObject({state: "unknown"});
    expect(captureIsTrustworthy(agent({capture_health: undefined}))).toBe(false);
    expect(captureIsTrustworthy(agent({capture_health: {
      state: "healthy", quarantined_event_count: 0, missing_sources: 0, reason: null}}))).toBe(true);
    // A degraded capture path is never trustworthy, even when the run is online.
    expect(captureIsTrustworthy(agent({capture_health: {
      state: "gaps", quarantined_event_count: 1, missing_sources: 0,
      reason: "quarantined_events"}}))).toBe(false);
    // No run means no capture story at all.
    expect(captureNote(agent({run_id: null}))).toBeNull();
  });

  test("capture detail names what the runtime reported missing", () => {
    expect(captureDetail({state: "gaps", quarantined_event_count: 2, missing_sources: 1,
      reason: "missing_source_sequences"})).toBe("1 source sequence gap · 2 quarantined events");
    expect(captureDetail({state: "gaps", quarantined_event_count: 0, missing_sources: 0,
      reason: "reported"})).toBe("Runtime reported gaps without detail");
    expect(captureDetail({state: "healthy", quarantined_event_count: 0,
      missing_sources: 0, reason: null})).toBeNull();
  });

  test("ages are relative or explicitly unknown", () => {
    const now = Date.parse("2026-12-13T12:00:30Z");
    expect(ageLabel("2026-12-13T12:00:00Z", now)).toBe("30s ago");
    expect(ageLabel(null, now)).toBe("unknown");
    expect(ageLabel("not-a-date", now)).toBe("unknown");
  });
});

// ---------------------------------------------------------------------------
// Part 2: isolated harness
// ---------------------------------------------------------------------------

async function installFake(page: Page, bodies: Record<string, StudioSnapshot | "fail">,
                           requests: string[] = []) {
  await page.route("**/v1/projects/*/agent-studio*", async route => {
    const project = new URL(route.request().url()).pathname.split("/")[3];
    requests.push(project);
    const body = bodies[project] ?? "fail";
    if (body === "fail") {
      await route.fulfill({status: 503, contentType: "application/json",
        body: JSON.stringify({error: {code: "studio_unavailable", message: "studio unavailable"}})});
      return;
    }
    await route.fulfill({status: 200, contentType: "application/json",
      body: JSON.stringify({data: body})});
  });
  return requests;
}

test.describe("live studio (isolated harness)", () => {
  test.beforeAll(async () => {
    harness = spawn(process.execPath,
      ["node_modules/vite/bin/vite.js", "--port", String(HARNESS_PORT), "--strictPort", "--host", "127.0.0.1"],
      {cwd: DASHBOARD, stdio: "ignore"});
    await waitForHarness();
  });

  test.afterAll(() => {
    harness?.kill();
    harness = null;
  });

  test.beforeEach(async ({page}) => {
    // Clear the operator preview once per context, not on every navigation:
    // the reload test asserts a saved target survives an in-place reload.
    await page.addInitScript(() => {
      if (!window.sessionStorage.getItem("studio-test-reset")) {
        window.localStorage.clear();
        window.sessionStorage.setItem("studio-test-reset", "1");
      }
    });
  });

  test("fleet renders live indicators, attribution, assignments, and both feeds", async ({page}) => {
    await installFake(page, {"proj-1": snapshot()});
    await page.goto(HARNESS);
    const studio = page.getByTestId("agent-studio");
    await expect(studio).toHaveAttribute("data-project", "proj-1");

    // Header bar: counts working agents, opens a grouped panel, routes a row.
    const bar = page.getByTestId("agent-status-bar");
    await expect(bar.getByTestId("agent-status-count")).toHaveText("1 working");
    await expect(bar.getByTestId("agent-status-dot")).toHaveAttribute("data-online", "true");
    // One agent is blocked with a stale heartbeat: a measured attention signal.
    await expect(bar.getByTestId("agent-status-alert")).toHaveText("1");
    await bar.getByRole("button", {name: "Agent status"}).click();
    const panel = page.getByTestId("agent-status-panel");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("1 online · 3 registered");
    await expect(page.getByTestId("agent-status-group-working")).toContainText("Droid worker");
    await expect(page.getByTestId("agent-status-group-attention")).toContainText("Oh my Pi worker");
    await expect(page.getByTestId("agent-status-group-idle")).toContainText("Idle agent");
    // The studio jump lives in the header, reachable without scrolling the list.
    const jump = panel.getByTestId("agent-status-jump");
    await expect(jump).toBeVisible();
    await expect(panel.locator(".agent-status-head")).toContainText("Studio");
    await panel.locator('[data-agent="agent-2"]').click();
    await expect(page.getByTestId("harness-opened-agent")).toHaveText("agent-2");
    await expect(panel).toHaveCount(0);

    // The strip carries capture health beside presence, never merged into it.
    const first = page.getByTestId("agent-live-strip").first();
    await expect(first.getByTestId("agent-live-capture")).toHaveAttribute("data-state", "gaps");
    const live = page.getByTestId("agent-live-strip").first();
    await expect(live).toHaveAttribute("data-presence", "online");
    await expect(live).toContainText("Online");
    await expect(live.getByTestId("agent-live-tool")).toContainText("apply_patch");

    const cards = page.getByTestId("studio-agent");
    await expect(cards).toHaveCount(3);
    await expect(cards.first()).toContainText("Running apply_patch");
    await expect(cards.first()).toContainText("Agent self-report");
    await expect(cards.nth(1)).toHaveAttribute("data-presence", "stale");
    await expect(cards.nth(2)).toContainText("Presence unknown");

    await expect(page.getByTestId("studio-feed")).toContainText("Patching the header");
    const edits = page.getByTestId("studio-edit-feed");
    await expect(edits).toContainText("src/header.tsx");
    await expect(edits.locator("li").first()).toHaveAttribute("data-change", "modified");

    expect(await page.getByTestId("studio-assignment").count()).toBe(2);
    await expect(page.getByTestId("studio-unassigned")).toContainText("1 assignment");
    await expect(page.getByTestId("studio-counts")).toContainText("1 online");
    // Capture is counted separately from presence; a gap is never folded into healthy.
    // agent-1 gaps, agent-2 unmeasured, agent-3 has no run (counted separately).
    await expect(page.getByTestId("studio-capture-gaps")).toHaveAttribute("data-count", "1");
    await expect(page.getByTestId("studio-capture-unknown")).toHaveAttribute("data-count", "1");
    await expect(page.getByTestId("studio-capture-no-run")).toContainText("1 not running");
    // Each agent card carries its own capture tag, and a no-run agent has none —
    // so the tally counted exactly the rows that render an indicator.
    const cardFor = (id: string) => page.locator(`[data-testid="studio-agent"][data-agent="${id}"]`);
    await expect(cardFor("agent-1").getByTestId("agent-live-capture")).toHaveAttribute("data-state", "gaps");
    await expect(cardFor("agent-2").getByTestId("agent-live-capture")).toHaveAttribute("data-state", "unknown");
    await expect(cardFor("agent-3").getByTestId("agent-live-capture")).toHaveCount(0);
  });

  test("filters narrow the fleet without hiding unassigned work", async ({page}) => {
    await installFake(page, {"proj-1": snapshot()});
    await page.goto(HARNESS);
    await page.getByRole("button", {name: "Live runs"}).click();
    await expect(page.getByTestId("studio-agent")).toHaveCount(2);
    await page.getByRole("button", {name: "Needs attention"}).click();
    await expect(page.getByTestId("studio-agent")).toHaveCount(1);
    await expect(page.getByTestId("studio-agent")).toContainText("Oh my Pi worker");
    await page.getByRole("button", {name: "edited", exact: true}).click();
    await expect(page.getByTestId("studio-edit-feed").locator("li")).toHaveCount(1);
    await expect(page.getByTestId("studio-edit-feed")).toContainText("src/header.tsx");
    await page.getByRole("button", {name: "created", exact: true}).click();
    await expect(page.getByTestId("studio-edit-feed")).toContainText("src/footer.tsx");
    await page.getByRole("button", {name: "All agents"}).click();
    await expect(page.getByTestId("studio-agent")).toHaveCount(3);
  });

  test("the sheet's studio jump is reachable at the top of the list", async ({page}) => {
    await installFake(page, {"proj-1": snapshot()});
    await page.goto(HARNESS);
    const bar = page.getByTestId("agent-status-bar");
    await bar.getByRole("button", {name: "Agent status"}).click();
    const panel = page.getByTestId("agent-status-panel");
    const jump = panel.getByTestId("agent-status-jump");
    const head = await panel.locator(".agent-status-head").boundingBox();
    const button = await jump.boundingBox();
    // Inside the header, not a footer after every group.
    expect(button!.y).toBeGreaterThanOrEqual(head!.y - 1);
    expect(button!.y + button!.height).toBeLessThanOrEqual(head!.y + head!.height + 1);
    await jump.click();
    await expect(page.getByTestId("harness-opened-agent")).toHaveText("studio");
    await expect(panel).toHaveCount(0);
  });

  test("open actions route the live run and the agent view", async ({page}) => {
    await installFake(page, {"proj-1": snapshot()});
    await page.goto(HARNESS);
    await page.getByTestId("agent-live-strip").first().getByRole("button", {name: "Live run"}).click();
    await expect(page.getByTestId("harness-opened-run")).toHaveText("run-1");
    await page.getByTestId("studio-agent").first().getByRole("button", {name: "Agent view"}).click();
    await expect(page.getByTestId("harness-opened-agent")).toHaveText("agent-1");
  });

  test("an attached preview stays sandboxed, click-gated, and rejects unsafe URLs", async ({page}) => {
    const requests = await installFake(page, {"proj-1": snapshot()});
    await page.goto(HARNESS);
    const preview = page.getByTestId("studio-preview");
    await expect(preview).toBeVisible();
    await expect(page.getByTestId("studio-preview-frame")).toHaveCount(0);

    const url = page.getByLabel("Agent preview URL");
    await url.fill("javascript:alert(1)");
    await page.getByRole("button", {name: "Attach URL"}).click();
    await expect(page.getByTestId("studio-preview-error")).toBeVisible();
    await expect(page.getByRole("button", {name: "Load preview"})).toBeDisabled();

    await url.fill("http://localhost:5173");
    await page.getByRole("button", {name: "Attach URL"}).click();
    await expect(page.getByTestId("studio-preview-frame")).toHaveCount(0);
    await page.getByRole("button", {name: "Load preview"}).click();
    const frame = page.getByTestId("studio-preview-frame");
    await expect(frame).toBeVisible();
    await expect(frame).toHaveAttribute("sandbox", /allow-scripts/);
    await expect(frame).toHaveAttribute("referrerpolicy", "no-referrer");
    // The URL never reaches the server: only the studio read was requested.
    expect(requests.every(project => project === "proj-1")).toBe(true);
  });

  test("preview targets are remembered per project but never sent to the server", async ({page}) => {
    await installFake(page, {"proj-1": snapshot(), "proj-2": snapshot({project_id: "proj-2"})});
    await page.goto(HARNESS);
    await page.getByLabel("Agent preview URL").fill("http://127.0.0.1:3000");
    await page.getByRole("button", {name: "Attach URL"}).click();
    await page.getByRole("button", {name: "Load preview"}).click();
    await expect(page.getByTestId("studio-preview-frame")).toBeVisible();
    const stored = await page.evaluate(() => window.localStorage.getItem("hivemind.studio.preview.v1.proj-1.agent-1"));
    expect(stored).toBe("http://127.0.0.1:3000/");
    await page.reload();
    await expect(page.getByTestId("studio-preview-frame")).toHaveCount(0);
    await expect(page.getByLabel("Agent preview URL")).toHaveValue("http://127.0.0.1:3000/");
  });

  test("a parent resync refetches; no background polling; a failed read clears evidence", async ({page}) => {
    const requests = await installFake(page, {"proj-1": snapshot()});
    await page.goto(HARNESS);
    await expect.poll(() => requests.length).toBeGreaterThan(1);
    const before = requests.length;
    await page.getByTestId("simulate-resync").click();
    await expect.poll(() => requests.length).toBeGreaterThan(before);
    // No background polling: once the resync settles, nothing else arrives.
    await page.waitForTimeout(500);
    const settled = requests.length;
    await expect(page.getByTestId("studio-generated-at")).toBeVisible();
    await page.waitForTimeout(500);
    expect(requests.length).toBe(settled);

    await page.unroute("**/v1/projects/*/agent-studio*");
    await installFake(page, {"proj-1": "fail"});
    await page.getByTestId("studio-refresh").click();
    await expect(page.getByTestId("studio-error")).toBeVisible();
    await expect(page.getByTestId("studio-agent")).toHaveCount(0);
  });

  test("switching project drops the previous project's evidence", async ({page}) => {
    let release: (() => void) | null = null;
    const seen: string[] = [];
    await page.route("**/v1/projects/*/agent-studio*", async route => {
      const project = new URL(route.request().url()).pathname.split("/")[3];
      seen.push(project);
      if (project === "proj-1" && seen.length === 1) {
        const gate = Promise.withResolvers<void>();
        release = gate.resolve;
        await gate.promise;
      }
      await route.fulfill({status: 200, contentType: "application/json",
        body: JSON.stringify({data: snapshot({project_id: project})})});
    });
    await page.goto(HARNESS);
    await page.getByTestId("switch-project").click();
    await expect(page.getByTestId("harness-scope")).toHaveAttribute("data-project", "proj-2");
    release!();
    await expect(page.getByTestId("agent-studio")).toHaveAttribute("data-project", "proj-2");
    await expect(page.getByTestId("studio-generated-at")).toBeVisible();
  });

  test("studio badge and header status trigger share the pill primitives", async ({page}) => {
    await installFake(page, {"proj-1": snapshot()});
    await page.goto(HARNESS);
    const trigger = await page.locator(".agent-status-trigger").first().evaluate(el => {
      const cs = getComputedStyle(el);
      return {radius: cs.borderTopLeftRadius, background: cs.backgroundColor};
    });
    expect(trigger.radius).toBe("999px");
    expect(trigger.background).not.toBe("rgb(25, 29, 38)");
    const badge = await page.locator(".studio-badge").first().evaluate(el => {
      const cs = getComputedStyle(el);
      return {fontSize: cs.fontSize, radius: cs.borderTopLeftRadius, padding: cs.padding};
    });
    expect(badge).toEqual({fontSize: "11px", radius: "999px", padding: "2px 8px"});
  });
});
