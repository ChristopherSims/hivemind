import {test, expect, type Page} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  activityLine, ageLabel, agentTakeaway, attributionNote, captureDetail, captureIsTrustworthy,
  captureNote, capturePanel, filterAgents, filterEdits, isLive, isObserverRole, presenceLabel,
  needsAttention, orderQueue, progressLabel, progressPct, queueMark, statusBarGroups, statusBarLine,
  statusBarSummary, statusLabel, unassigned,
  type StudioAgent, type StudioSnapshot,
} from "../src/agent-studio";
import {validatePreviewUrl} from "../src/preview-url";

/*
 * Live agent studio (Queue / Inbox Triage).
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
      current_task: null, tasks: [], recent_edits: [], screenshots: [], recent_activity: null,
      capture_health: {state: "unknown", quarantined_event_count: null, missing_sources: 0,
        reason: null}}),
    agent({id: "agent-3", display_name: "Idle agent", presence: "unknown", run_id: null,
      run_status: null, status: "idle", current_tool: null, tools: [], summary: null,
      summary_origin: null, current_task: null, tasks: [], recent_edits: [], screenshots: [],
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

  test("queue order puts measured attention first and keeps server order inside groups", () => {
    const agents = [
      agent({id: "idle-a", run_id: null, run_status: null, status: "idle", presence: "unknown"}),
      agent({id: "live-a"}),
      agent({id: "blocked-a", status: "blocked", presence: "stale"}),
      agent({id: "idle-b", run_id: null, run_status: null, status: "idle", presence: "unknown"}),
      agent({id: "live-b"}),
    ];
    expect(orderQueue(agents).map(item => item.id))
      .toEqual(["blocked-a", "live-a", "live-b", "idle-a", "idle-b"]);
    expect(orderQueue([])).toEqual([]);
    // Filtering never reorders away from the attention-first queue contract.
    expect(orderQueue(filterAgents(agents, "live")).map(item => item.id))
      .toEqual(["blocked-a", "live-a", "live-b"]);
  });

  test("queue marks, status labels and capture panels stay honest", () => {
    expect(queueMark(agent({status: "blocked", presence: "stale"}))).toBe("attention");
    expect(queueMark(agent())).toBe("working");
    expect(queueMark(agent({run_id: null, run_status: null, presence: "unknown"}))).toBe("unknown");
    expect(queueMark(agent({run_id: null, run_status: null, presence: "offline", status: "idle"})))
      .toBe("idle");
    expect(statusLabel({effective_role: "nexus", status: "idle"})).toBe("Nexus · idle");
    expect(statusLabel({effective_role: "worker", status: "running"})).toBe("running");
    expect(statusLabel({effective_role: "worker", status: ""})).toBe("unknown");
    // A run with no measurement is unmeasured, not healthy; no run has no tag.
    expect(capturePanel(agent({capture_health: undefined})))
      .toEqual({clean: false, label: "Capture unmeasured",
        detail: "Capture cannot be measured for this run yet."});
    expect(capturePanel(agent())).toEqual({clean: false, label: "Capture gaps",
      detail: "1 source sequence gap · 2 quarantined events"});
    expect(capturePanel(agent({capture_health: {state: "healthy", quarantined_event_count: 0,
      missing_sources: 0, reason: null}})))
      .toEqual({clean: false, label: "Capture healthy",
        detail: "Runtime reports healthy capture for this run."});
    expect(capturePanel(agent({run_id: null}))).toEqual({clean: true, label: "No capture tag",
      detail: "Nothing to measure while no run is attached."});
  });

  test("takeaway and observer helpers never overclaim", () => {
    const working = agentTakeaway(agent());
    expect(working).toContain("Presence is online");
    expect(working).toContain("1 source sequence gap");
    expect(working).toContain("40% self-reported");
    expect(working).toContain("None of this is an attestation.");
    const attention = agentTakeaway(agent({status: "blocked", presence: "stale",
      run_status: "blocked", current_tool: null, tools: [], summary: null, current_task: null}));
    expect(attention).toContain("attention item");
    expect(attention).toContain("status blocked");
    const idle = agentTakeaway(agent({run_id: null, run_status: null, status: "idle",
      presence: "unknown", current_tool: null, tools: [], summary: null, current_task: null}));
    expect(idle).toContain("No run is attached");
    expect(idle).toContain("None of this is an attestation.");
    expect(isObserverRole("observer")).toBe(true);
    expect(isObserverRole("admin")).toBe(false);
    expect(isObserverRole("human")).toBe(false);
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
  await page.route("**/v1/projects/*/screens*", route => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({data: {project_id: "proj-1", screens: [], limit: 64}})}));
  return requests;
}

const cardFor = (page: Page, id: string) =>
  page.locator(`[data-testid="studio-agent"][data-agent="${id}"]`);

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

  test("queue orders attention first and the dossier renders honest evidence", async ({page}) => {
    await installFake(page, {"proj-1": snapshot()});
    await page.goto(HARNESS);
    const studio = page.getByTestId("agent-studio");
    await expect(studio).toHaveAttribute("data-project", "proj-1");
    await expect(studio).toHaveAttribute("data-role", "admin");
    await expect(studio).toHaveAttribute("data-observer", "false");

    // Header bar: counts working agents, opens a grouped panel, routes a row.
    const bar = page.getByTestId("agent-status-bar");
    await expect(bar.getByTestId("agent-status-count")).toHaveText("1 working");
    await expect(bar.getByTestId("agent-status-dot")).toHaveAttribute("data-online", "true");
    // One agent is blocked with a stale heartbeat: a measured attention signal.
    await expect(bar.getByTestId("agent-status-alert")).toHaveText("1");
    await bar.locator(".agent-status-trigger").click();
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
    await expect(first).toHaveAttribute("data-presence", "online");
    await expect(first).toContainText("Online");
    await expect(first.getByTestId("agent-live-tool")).toContainText("apply_patch");

    // Queue: attention first (blocked + stale), then live run, then idle/unknown.
    const cards = page.getByTestId("studio-agent");
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(0)).toHaveAttribute("data-agent", "agent-2");
    await expect(cards.nth(1)).toHaveAttribute("data-agent", "agent-1");
    await expect(cards.nth(2)).toHaveAttribute("data-agent", "agent-3");
    await expect(cards.nth(0)).toHaveAttribute("data-presence", "stale");
    await expect(cardFor(page, "agent-1")).toContainText("Droid worker");
    await expect(cardFor(page, "agent-1").getByTestId("studio-agent-line"))
      .toHaveText("Running apply_patch");
    await expect(cardFor(page, "agent-2").getByTestId("studio-agent-presence"))
      .toHaveText("Stale heartbeat");
    await expect(cardFor(page, "agent-2").getByTestId("studio-agent-line"))
      .toHaveText("Live run, no reported summary yet");
    await expect(cardFor(page, "agent-3").getByTestId("studio-agent-presence"))
      .toHaveText("Presence unknown");
    await expect(cardFor(page, "agent-3").getByTestId("studio-agent-line"))
      .toHaveText("No reported activity");

    // Default dossier is the top attention item, not the first server row.
    const dossier = page.getByTestId("studio-dossier");
    await expect(dossier.getByTestId("studio-dossier-name")).toHaveText("Oh my Pi worker");
    await expect(dossier.getByTestId("studio-dossier-status")).toHaveText("blocked");
    await expect(dossier.getByTestId("studio-dossier-presence")).toHaveText("Stale heartbeat");
    await expect(dossier.getByTestId("studio-queue-pos")).toHaveText("Queue 1 of 3");
    await expect(dossier).toContainText("No current task reported for this agent.");
    await expect(dossier).toContainText("No reported summary.");
    await expect(dossier).toContainText("No reported tools for this agent.");
    await expect(dossier.getByTestId("studio-capture-box")).toContainText("Capture unmeasured");
    await expect(dossier.getByTestId("studio-capture-box"))
      .toContainText("Capture cannot be measured for this run yet.");
    await expect(dossier).toContainText("None of this is an attestation.");

    // Selecting Droid worker shows its attributed self-report and real evidence.
    await cardFor(page, "agent-1").click();
    await expect(dossier.getByTestId("studio-dossier-name")).toHaveText("Droid worker");
    await expect(dossier.getByTestId("studio-queue-pos")).toHaveText("Queue 2 of 3");
    await expect(dossier).toContainText("Build navigation");
    await expect(dossier).toContainText("40% self-reported");
    await expect(dossier).toContainText("Agent self-report");
    await expect(dossier).toContainText("Self-reported by the agent; not proof of work.");
    await expect(dossier).toContainText("apply_patch");
    await expect(dossier).toContainText("Patching the header");
    await expect(dossier).toContainText("src/header.tsx");
    await expect(dossier).toContainText("1 source sequence gap · 2 quarantined events");
    await expect(dossier.getByRole("button", {name: "Live run"})).toBeVisible();
    await expect(dossier.getByRole("button", {name: "Agent view"})).toBeVisible();
    // Clicking a queue row writes a local read mark, labelled local.
    await expect(cardFor(page, "agent-1")).toHaveAttribute("data-read", "true");
    await expect(cardFor(page, "agent-1").getByTestId("studio-agent-read")).toHaveText("Read · local");
    await expect(dossier.getByTestId("studio-dossier-read")).toHaveText("Read (local)");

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
    // Each agent card carries its own capture tag, and a no-run agent has none --
    // so the tally counted exactly the rows that render an indicator.
    await expect(cardFor(page, "agent-1").getByTestId("agent-live-capture"))
      .toHaveAttribute("data-state", "gaps");
    await expect(cardFor(page, "agent-2").getByTestId("agent-live-capture"))
      .toHaveAttribute("data-state", "unknown");
    await expect(cardFor(page, "agent-3").getByTestId("agent-live-capture")).toHaveCount(0);
  });

  test("the dossier and fleet rows show an agent's live screen when a frame exists", async ({page}) => {
    const base = snapshot();
    base.agents = base.agents.map(item => item.id === "agent-1" ? {...item, runtime: "noca"} : item);
    await installFake(page, {"proj-1": base});
    await page.route("**/v1/projects/*/screens*", route => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({data: {project_id: "proj-1", limit: 64, screens: [{
        agent_id: "agent-1", run_id: "run-1", media_type: "image/png", width: 1, height: 1,
        size_bytes: 68, sha256: "screen-hash", alt_text: "Screen of Droid worker",
        updated_at: Math.floor(Date.now() / 1000)}]}})}));
    await page.route("**/v1/projects/*/agents/*/screen*", route => route.fulfill({
      status: 200, contentType: "image/png",
      body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")}));
    await page.goto(HARNESS, {waitUntil: "domcontentloaded"});
    await cardFor(page, "agent-1").click();
    const live = page.getByTestId("studio-live-screen");
    await expect(live).toBeVisible();
    await expect(live.locator("img")).toHaveAttribute("src", /agents\/agent-1\/screen\?v=screen-hash/);
    await expect(live).toContainText("not evidence");
    await expect(page.locator(".sq-q-item.has-screen")).toHaveCount(1);
    await expect(page.locator('.sq-q-item[data-agent="agent-1"] .sq-qi-screen img')).toHaveCount(1);
    // The agent's name stays primary; the NOCA runtime shows as a computer icon next to it.
    const rowName = page.locator('.sq-q-item[data-agent="agent-1"] .sq-qi-name');
    await expect(rowName).toContainText("Droid worker");
    await expect(rowName.getByTestId("computer-use-icon")).toHaveCount(1);
    const dossierName = page.getByTestId("studio-dossier-name");
    await expect(dossierName).toContainText("Droid worker");
    await expect(dossierName.getByTestId("computer-use-icon")).toHaveCount(1);
    await expect(page.locator('.sq-q-item[data-agent="agent-2"] .computer-use-icon')).toHaveCount(0);
    await expect.poll(() => live.locator("img").evaluate((element: HTMLImageElement) =>
      element.naturalWidth)).toBeGreaterThan(0);
  });

  test("the dossier live screen distinguishes no frame from a failed frame", async ({page}) => {
    await installFake(page, {"proj-1": snapshot()});
    await page.route("**/v1/projects/*/screens*", route => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({data: {project_id: "proj-1", limit: 64, screens: [{
        agent_id: "agent-1", run_id: "run-1", media_type: "image/png", width: 1, height: 1,
        size_bytes: 68, sha256: "bad-hash", alt_text: "Screen of Droid worker",
        updated_at: Math.floor(Date.now() / 1000)}]}})}));
    await page.route("**/v1/projects/*/agents/*/screen*", route => route.fulfill({
      status: 500, contentType: "application/json", body: "{}"}));
    await page.goto(HARNESS, {waitUntil: "domcontentloaded"});
    await cardFor(page, "agent-1").click();
    const live = page.getByTestId("studio-live-screen");
    await expect(live).toHaveAttribute("data-frame-state", "failed");
    await expect(live.getByTestId("agent-frame-failed")).toContainText("Frame unavailable");
    await expect(live).toContainText("unavailable · not evidence");
    // Agent 2 has no frame in the index: an absent frame is not reported as a load failure.
    await cardFor(page, "agent-2").click();
    await expect(live).toHaveAttribute("data-frame-state", "absent");
    await expect(live.getByTestId("agent-frame-absent")).toHaveText("No screen yet");
    await expect(live).toContainText("none yet · not evidence");
  });

  test("filters narrow the fleet without hiding unassigned work", async ({page}) => {
    await installFake(page, {"proj-1": snapshot()});
    await page.goto(HARNESS);
    await page.getByRole("button", {name: "Live runs"}).click();
    await expect(page.getByTestId("studio-agent")).toHaveCount(2);
    await expect(page.getByTestId("studio-agent").nth(0)).toHaveAttribute("data-agent", "agent-2");
    await expect(page.getByTestId("studio-agent").nth(1)).toHaveAttribute("data-agent", "agent-1");
    await page.getByRole("button", {name: "Needs attention"}).click();
    await expect(page.getByTestId("studio-agent")).toHaveCount(1);
    await expect(page.getByTestId("studio-agent")).toContainText("Oh my Pi worker");
    await page.getByRole("button", {name: "edited", exact: true}).click();
    await expect(page.getByTestId("studio-edit-feed").locator("li")).toHaveCount(1);
    await expect(page.getByTestId("studio-edit-feed")).toContainText("src/header.tsx");
    await page.getByRole("button", {name: "created", exact: true}).click();
    await expect(page.getByTestId("studio-edit-feed")).toContainText("src/footer.tsx");
    await page.getByRole("button", {name: "deleted", exact: true}).click();
    await expect(page.getByTestId("studio-no-edits")).toHaveText("No observed file changes.");
    await page.getByRole("button", {name: "all", exact: true}).click();
    await expect(page.getByTestId("studio-edit-feed")).toContainText("src/header.tsx");
    await expect(page.getByTestId("studio-edit-feed")).toContainText("src/footer.tsx");
    await page.getByRole("button", {name: "All agents"}).click();
    await expect(page.getByTestId("studio-agent")).toHaveCount(3);
  });

  test("an empty filter result offers a clear action", async ({page}) => {
    const quiet = snapshot({agents: [
      agent(),
      agent({id: "agent-3", display_name: "Idle agent", presence: "unknown", run_id: null,
        run_status: null, status: "idle", current_tool: null, tools: [], summary: null,
        summary_origin: null, current_task: null, tasks: [], recent_edits: [], screenshots: [],
        recent_activity: null}),
    ]});
    await installFake(page, {"proj-1": quiet});
    await page.goto(HARNESS);
    await page.getByRole("button", {name: "Needs attention"}).click();
    const empty = page.getByTestId("studio-no-agents");
    await expect(empty).toBeVisible();
    await expect(empty).toContainText("No agents match this filter.");
    await expect(page.getByTestId("studio-dossier-empty")).toContainText("No agent selected.");
    await empty.getByRole("button", {name: "Show all agents"}).click();
    await expect(page.getByTestId("studio-agent")).toHaveCount(2);
  });

  test("the sheet's studio jump is reachable at the top of the list", async ({page}) => {
    await installFake(page, {"proj-1": snapshot()});
    await page.goto(HARNESS);
    const bar = page.getByTestId("agent-status-bar");
    await bar.locator(".agent-status-trigger").click();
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
    await cardFor(page, "agent-1").click();
    const dossier = page.getByTestId("studio-dossier");
    await expect(dossier.getByTestId("studio-dossier-name")).toHaveText("Droid worker");
    await dossier.getByRole("button", {name: "Live run"}).click();
    await expect(page.getByTestId("harness-opened-run")).toHaveText("run-1");
    await dossier.getByRole("button", {name: "Agent view"}).click();
    await expect(page.getByTestId("harness-opened-agent")).toHaveText("agent-1");
  });

  test("queue keyboard triage: J/K move, M reads, Enter focuses, P/Esc toggle the drawer", async ({page}) => {
    await installFake(page, {"proj-1": snapshot()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("studio-agent")).toHaveCount(3);

    // Visible state and keyboard hints.
    const hint = page.locator(".sq-q-hint");
    await expect(hint).toContainText("J");
    await expect(hint).toContainText("K");
    await expect(hint).toContainText("Enter");
    await expect(hint).toContainText("M");
    await expect(hint).toContainText("P");
    const foot = page.locator(".sq-q-foot");
    await expect(foot).toContainText("Move");
    await expect(foot).toContainText("Read");
    await expect(foot).toContainText("Preview");
    await expect(foot).toContainText("Close");
    await expect(page.getByTestId("studio-read-note")).toContainText("local to this browser");

    const dossier = page.getByTestId("studio-dossier");
    await expect(dossier.getByTestId("studio-dossier-name")).toHaveText("Oh my Pi worker");
    await expect(dossier.getByTestId("studio-queue-pos")).toHaveText("Queue 1 of 3");

    // J moves down the attention-ordered queue and marks the row read locally.
    await page.keyboard.press("j");
    await expect(cardFor(page, "agent-1")).toHaveAttribute("aria-selected", "true");
    await expect(dossier.getByTestId("studio-dossier-name")).toHaveText("Droid worker");
    await expect(dossier.getByTestId("studio-queue-pos")).toHaveText("Queue 2 of 3");
    await expect(cardFor(page, "agent-1")).toHaveAttribute("data-read", "true");
    await expect(cardFor(page, "agent-1").getByTestId("studio-agent-read"))
      .toHaveText("Read · local");
    await page.keyboard.press("j");
    await expect(dossier.getByTestId("studio-dossier-name")).toHaveText("Idle agent");
    await expect(dossier.getByTestId("studio-queue-pos")).toHaveText("Queue 3 of 3");
    // Wraps past the end and backward past the start.
    await page.keyboard.press("j");
    await expect(dossier.getByTestId("studio-dossier-name")).toHaveText("Oh my Pi worker");
    await page.keyboard.press("k");
    await expect(dossier.getByTestId("studio-dossier-name")).toHaveText("Idle agent");

    // M toggles the local read mark on the selected agent.
    await page.keyboard.press("m");
    await expect(cardFor(page, "agent-3")).toHaveAttribute("data-read", "false");
    await expect(cardFor(page, "agent-3").getByTestId("studio-agent-read")).toHaveCount(0);
    await page.keyboard.press("m");
    await expect(cardFor(page, "agent-3")).toHaveAttribute("data-read", "true");
    const stored = await page.evaluate(() =>
      JSON.parse(window.localStorage.getItem("hivemind.studio.read.v1.proj-1") ?? "{}"));
    expect(stored).toMatchObject({"agent-1": true, "agent-3": true});

    // P hides and shows the preview drawer; Escape closes it and restores focus.
    await expect(page.getByTestId("studio-preview")).toBeVisible();
    await page.keyboard.press("p");
    await expect(page.getByTestId("studio-preview")).toHaveCount(0);
    await expect(page.getByTestId("agent-studio")).toHaveAttribute("data-drawer", "closed");
    const toggle = page.getByTestId("studio-drawer-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toContainText("Show preview drawer");
    await page.keyboard.press("p");
    await expect(page.getByTestId("studio-preview")).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("studio-preview")).toHaveCount(0);
    await expect(toggle).toBeFocused();

    // Enter (outside an interactive control) opens the dossier and marks read.
    await page.locator(".sq-q-list").focus();
    await page.keyboard.press("Enter");
    await expect(dossier).toBeFocused();
    await expect(cardFor(page, "agent-3")).toHaveAttribute("data-read", "true");
  });

  test("local read marks persist per project in this browser only", async ({page}) => {
    await installFake(page, {"proj-1": snapshot()});
    await page.goto(HARNESS);
    await cardFor(page, "agent-1").click();
    await expect(cardFor(page, "agent-1").getByTestId("studio-agent-read"))
      .toHaveText("Read · local");
    const key = "hivemind.studio.read.v1.proj-1";
    expect(await page.evaluate(k => window.localStorage.getItem(k), key)).toContain("agent-1");
    await page.reload();
    await expect(cardFor(page, "agent-1")).toHaveAttribute("data-read", "true");
    await expect(cardFor(page, "agent-1").getByTestId("studio-agent-read"))
      .toHaveText("Read · local");
    await cardFor(page, "agent-1").click();
    await expect(page.getByTestId("studio-dossier").getByTestId("studio-dossier-read"))
      .toHaveText("Read (local)");
    // Nothing about read marks is sent to the server.
    const requests: string[] = [];
    page.on("request", request => {
      if (request.method() !== "GET") requests.push(request.url());
    });
    await cardFor(page, "agent-2").click();
    await page.keyboard.press("m");
    expect(requests).toEqual([]);
  });

  test("empty, loading and error states are honest", async ({page}) => {
    // Empty snapshot: explicit no-activity copy and empty feed messages.
    const empty = snapshot({
      agents: [],
      assignments: [],
      recent_activity: [],
      recent_edits: [],
      recent_screenshots: [],
      counts: {agents: 0, online_agents: 0, active_runs: 0, assignments: 0, tasks_by_status: {}},
      capture_counts: {healthy: 0, gaps: 0, unknown: 0, no_run: 0},
    });
    await installFake(page, {"proj-1": empty});
    await page.goto(HARNESS);
    await expect(page.getByTestId("studio-empty")).toContainText("No authorized live activity.");
    await expect(page.getByTestId("studio-no-agents")).toContainText("No agents in this snapshot.");
    await expect(page.getByTestId("studio-no-activity")).toHaveText("No recent activity events.");
    await expect(page.getByTestId("studio-no-edits")).toHaveText("No observed file changes.");
    await expect(page.getByTestId("studio-no-screenshots"))
      .toHaveText("No run screenshots or files yet.");
    await expect(page.getByTestId("studio-no-assignments")).toHaveText("No open assignments.");
    await expect(page.getByTestId("studio-preview")).toHaveCount(0);

    // Error: honest banner with a retry, no invented rows.
    await page.unroute("**/v1/projects/*/agent-studio*");
    await installFake(page, {"proj-1": "fail"});
    await page.getByTestId("studio-refresh").click();
    const banner = page.getByTestId("studio-error");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("The live studio snapshot could not be refreshed.");
    await expect(banner.getByRole("button", {name: "Retry"})).toBeVisible();
    await expect(page.getByTestId("studio-agent")).toHaveCount(0);

    // Loading: explicit pending copy, then the snapshot replaces it.
    await page.unroute("**/v1/projects/*/agent-studio*");
    const gate = Promise.withResolvers<void>();
    await page.route("**/v1/projects/*/agent-studio*", async route => {
      await gate.promise;
      await route.fulfill({status: 200, contentType: "application/json",
        body: JSON.stringify({data: snapshot()})});
    });
    await page.goto(HARNESS, {waitUntil: "domcontentloaded"});
    const loading = page.getByTestId("studio-loading");
    await expect(loading).toBeVisible();
    await expect(loading).toContainText("Reading the live studio snapshot");
    gate.resolve();
    await expect(page.getByTestId("studio-generated-at")).toBeVisible();
    await expect(loading).toHaveCount(0);
  });

  test("an attached preview stays sandboxed, click-gated, and validates inline", async ({page}) => {
    const requests = await installFake(page, {"proj-1": snapshot()});
    await page.goto(HARNESS);
    const preview = page.getByTestId("studio-preview");
    await expect(preview).toBeVisible();
    await expect(page.getByTestId("studio-preview-frame")).toHaveCount(0);
    await expect(page.getByTestId("studio-preview-error")).toHaveCount(0);
    await expect(preview).toContainText("No preview attached.");

    const url = page.getByLabel("Agent preview URL");
    await page.getByRole("button", {name: "Attach URL"}).click();
    await expect(page.getByTestId("studio-preview-error"))
      .toContainText("Enter a local dev server URL");
    await url.fill("javascript:alert(1)");
    await page.getByRole("button", {name: "Attach URL"}).click();
    await expect(page.getByTestId("studio-preview-error"))
      .toContainText("Only http:// on a loopback host and https://");
    await expect(page.getByRole("button", {name: "Load preview"})).toBeDisabled();

    await url.fill("http://localhost:5173");
    await page.getByRole("button", {name: "Attach URL"}).click();
    await expect(page.getByTestId("studio-preview-error")).toHaveCount(0);
    await expect(preview).toContainText("Preview configured. Load it explicitly");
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
    const select = page.getByTestId("studio-preview").locator("select");
    await select.selectOption("agent-1");
    await expect(cardFor(page, "agent-1")).toHaveAttribute("aria-selected", "true");
    await page.getByLabel("Agent preview URL").fill("http://127.0.0.1:3000");
    await page.getByRole("button", {name: "Attach URL"}).click();
    await page.getByRole("button", {name: "Load preview"}).click();
    await expect(page.getByTestId("studio-preview-frame")).toBeVisible();
    const stored = await page.evaluate(() =>
      window.localStorage.getItem("hivemind.studio.preview.v1.proj-1.agent-1"));
    expect(stored).toBe("http://127.0.0.1:3000/");
    await page.reload();
    await expect(page.getByTestId("studio-preview-frame")).toHaveCount(0);
    await page.getByTestId("studio-preview").locator("select").selectOption("agent-1");
    await expect(page.getByLabel("Agent preview URL")).toHaveValue("http://127.0.0.1:3000/");
    // A different project never sees this project's stored preview.
    await page.getByTestId("switch-project").click();
    await expect(page.getByTestId("agent-studio")).toHaveAttribute("data-project", "proj-2");
    await expect(page.getByLabel("Agent preview URL")).toHaveValue("");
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

  test("layout geometry: desktop triage columns, phone stack, no horizontal overflow", async ({page}) => {
    for (const [width, height] of [[1280, 900], [390, 844]] as const) {
      await page.setViewportSize({width, height});
      await page.unroute("**/v1/projects/*/agent-studio*");
      await installFake(page, {"proj-1": snapshot()});
      await page.goto(HARNESS);
      await expect(page.getByTestId("studio-agent")).toHaveCount(3);
      expect(await page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth))
        .toBeLessThanOrEqual(0);
      const queue = await page.locator(".sq-queue").boundingBox();
      const dossier = await page.getByTestId("studio-dossier").boundingBox();
      const drawer = await page.getByTestId("studio-preview").boundingBox();
      expect(queue).not.toBeNull();
      expect(dossier).not.toBeNull();
      expect(drawer).not.toBeNull();
      if (!queue || !dossier || !drawer) continue;
      if (width === 1280) {
        expect(queue.x + queue.width).toBeLessThanOrEqual(dossier.x + 1);
        expect(dossier.x + dossier.width).toBeLessThanOrEqual(drawer.x + 1);
        expect(queue.width).toBeGreaterThanOrEqual(240);
        expect(queue.width).toBeLessThanOrEqual(290);
        expect(drawer.width).toBeGreaterThanOrEqual(280);
        expect(drawer.width).toBeLessThanOrEqual(330);
        expect(Math.abs(queue.y - dossier.y)).toBeLessThan(10);
        expect(Math.abs(drawer.y - dossier.y)).toBeLessThan(10);
        await expect(page.getByTestId("studio-drawer-toggle")).toContainText("Hide preview drawer");
      } else {
        expect(dossier.y).toBeGreaterThanOrEqual(queue.y + queue.height - 1);
        expect(drawer.y).toBeGreaterThanOrEqual(dossier.y + dossier.height - 1);
        for (const box of [queue, dossier, drawer]) {
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(390.5);
        }
      }
    }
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
