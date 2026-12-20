import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  asTimersPayload, draftToMinutes, filterTimers, fireStatusLabel, fireTimeLabel,
  formatInterval, instructionPreview, intervalToDraft, lastFireLabel, nextFireAbsolute,
  ownerLabel, relativeFireLabel, sortTimers, targetCount, targetLabel, timerFromPayloadForEdit,
  timerStats, validateTimerDraft,
  type TimerAgent, type TimerDraft, type TimerFire, type TimerPreset, type TimerRecord,
  type TimersPayload,
} from "../src/timers-model";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5234;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/timers.html`;
let harness: ChildProcess | null = null;

const SERVER_TIME = 1_766_000_000;

function iso(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

const NEXT_1 = iso(SERVER_TIME + 20 * 60);
const DEFAULT_INSTRUCTIONS = "Check in with a short status report.";

const PRESETS: TimerPreset[] = [
  {
    id: "status-checkin", label: "Status check-in",
    description: "Ask each agent for a short progress note.",
    title: "Status check-in", interval_minutes: 60,
    instructions: "Check in with a short status report:\n\n1. What you finished since the last check-in.\n2. What you are working on now.\n3. Anything blocked or waiting on someone.\n\nKeep it short (under 150 words). Post it as a standup brief with `POST /v1/agents/<your agent id>/standups` using a markdown body, then complete this task with a one-line summary.",
  },
  {
    id: "standup-nudge", label: "Standup nudge",
    description: "Ask each agent to write its standup brief now.",
    title: "Write your standup", interval_minutes: 1440,
    instructions: "Write your standup brief now in markdown with these sections: Done, Next, Blockers. Post it with `POST /v1/agents/<your agent id>/standups` and body `{\"markdown\": \"<your brief>\"}`. Then complete this task with a one-line summary of what you posted.",
  },
];

function timer(over: Partial<TimerRecord> = {}): TimerRecord {
  return {
    id: "timer_1", project_id: "proj-1", title: "Status check-in",
    instructions: DEFAULT_INSTRUCTIONS,
    interval_minutes: 60, anchor_at: iso(SERVER_TIME - 3600), target_mode: "all",
    agent_ids: [], enabled: true, next_fire_at: NEXT_1,
    last_fire: {id: "fire_1", fired_at: iso(SERVER_TIME - 300), trigger: "schedule",
      status: "fired", reason: null, task_count: 2},
    last_fired_at: iso(SERVER_TIME - 300),
    owner: {kind: "operator"}, can_manage: true, can_delete: true,
    created_at: iso(SERVER_TIME - 7200), updated_at: iso(SERVER_TIME - 7200), revision: 1,
    ...over,
  };
}

function fire(over: Partial<TimerFire> = {}): TimerFire {
  return {
    id: "fire_1", timer_id: "timer_1", project_id: "proj-1", trigger: "schedule",
    scheduled_for: iso(SERVER_TIME - 300), fired_at: iso(SERVER_TIME - 300),
    status: "fired", reason: null, task_count: 2,
    task_ids: ["task-1", "task-2"],
    targets: [
      {task_id: "task-1", agent_id: "agent-1", agent_name: "Ada"},
      {task_id: "task-2", agent_id: "agent-2", agent_name: "Bram"},
    ],
    skipped_agents: [], instructions_sha256: "a".repeat(64),
    ...over,
  };
}

function fixture(over: Partial<TimersPayload> = {}): TimersPayload {
  return {
    project_id: "proj-1",
    timers: [
      timer(),
      timer({
        id: "timer_2", title: "Review nudge", instructions: "Ask Bram for a review note.",
        interval_minutes: 90, target_mode: "agents", agent_ids: ["agent-2"], enabled: false,
        next_fire_at: null, last_fire: null, last_fired_at: null, can_delete: false,
        created_at: iso(SERVER_TIME - 9000), revision: 3,
      }),
    ],
    fires: [fire()],
    agents: [
      {id: "agent-1", display_name: "Ada", zone: "Build"},
      {id: "agent-2", display_name: "Bram", zone: "Review"},
      {id: "agent-3", display_name: "Cleo", zone: "Build"},
    ],
    presets: PRESETS,
    limits: {timers: 50, fires: 20, targets: 64, instructions: 8000,
      interval_minutes: {min: 1, max: 43200}},
    truncated: false, fires_truncated: false,
    server_time: SERVER_TIME, generated_at: SERVER_TIME,
    snapshot_cursor: "c".repeat(64),
    ...over,
  };
}

function ids(rows: TimerRecord[]): string[] {
  return rows.map(row => row.id);
}

/** Formats with the browser's own locale so assertions do not depend on Node ICU. */
async function browserTime(page: Page, isoString: string, kind: "fire" | "next"): Promise<string> {
  const options: Intl.DateTimeFormatOptions = kind === "fire"
    ? {month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"}
    : {weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"};
  return page.evaluate(([value, opts]) => new Date(value).toLocaleString([], opts),
    [isoString, options] as [string, Intl.DateTimeFormatOptions]);
}

test.describe("timers contracts", () => {
  test("interval formatting, draft conversion and bounds", () => {
    expect(formatInterval(1)).toBe("Every 1 min");
    expect(formatInterval(30)).toBe("Every 30 min");
    expect(formatInterval(60)).toBe("Every hour");
    expect(formatInterval(120)).toBe("Every 2 hours");
    expect(formatInterval(1440)).toBe("Every day");
    expect(formatInterval(2880)).toBe("Every 2 days");
    expect(formatInterval(90)).toBe("Every 90 min");
    expect(intervalToDraft(60)).toEqual({value: 1, unit: "hours"});
    expect(intervalToDraft(120)).toEqual({value: 2, unit: "hours"});
    expect(intervalToDraft(1440)).toEqual({value: 24, unit: "hours"});
    expect(intervalToDraft(90)).toEqual({value: 90, unit: "minutes"});
    expect(draftToMinutes("30", "minutes")).toBe(30);
    expect(draftToMinutes("24", "hours")).toBe(1440);
    expect(draftToMinutes("43200", "minutes")).toBe(43200);
    expect(draftToMinutes("43201", "minutes")).toBeNull();
    expect(draftToMinutes("0", "minutes")).toBeNull();
    expect(draftToMinutes("1.5", "minutes")).toBeNull();
    expect(draftToMinutes("", "minutes")).toBeNull();
    expect(draftToMinutes("  ", "hours")).toBeNull();
    expect(draftToMinutes("721", "hours")).toBeNull();
    expect(draftToMinutes("-5", "minutes")).toBeNull();
  });

  test("relative fire labels round up and stay honest about unknown states", () => {
    const now = SERVER_TIME;
    expect(relativeFireLabel(iso(now - 30), now)).toBe("due now");
    expect(relativeFireLabel(iso(now), now)).toBe("due now");
    expect(relativeFireLabel(iso(now + 30), now)).toBe("in 1 min");
    expect(relativeFireLabel(iso(now + 20 * 60), now)).toBe("in 20 min");
    expect(relativeFireLabel(iso(now + 7200), now)).toBe("in 2 h");
    expect(relativeFireLabel(iso(now + 3 * 86400), now)).toBe("in 3 d");
    expect(relativeFireLabel(null, now)).toBe("Paused");
    expect(relativeFireLabel("not-a-date", now)).toBe("unknown");
    expect(relativeFireLabel(iso(now + 60), Number.NaN)).toBe("unknown");
  });

  test("target labels resolve live agents, fall back to ids and collapse overflow", () => {
    const agents = fixture().agents;
    expect(targetLabel({target_mode: "all", agent_ids: []}, agents)).toBe("All agents");
    expect(targetLabel({target_mode: "agents", agent_ids: ["agent-1", "agent-3"]}, agents))
      .toBe("Ada, Cleo");
    expect(targetLabel({target_mode: "agents", agent_ids: ["agent-1", "agent-9"]}, agents))
      .toBe("Ada, agent-9");
    expect(targetLabel({target_mode: "agents", agent_ids: ["agent-1", "agent-2", "agent-3", "agent-9"]}, agents))
      .toBe("Ada, Bram +2 more");
    expect(targetLabel({target_mode: "agents", agent_ids: []}, agents)).toBe("No target agents");
    expect(targetCount({target_mode: "all", agent_ids: []}, agents)).toBe(3);
    expect(targetCount({target_mode: "agents", agent_ids: ["agent-1", "agent-2", "agent-2"]}, agents)).toBe(2);
  });

  test("last fire, owner and fire status labels use the contract strings", () => {
    const clock = new Date(SERVER_TIME * 1000).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"});
    expect(lastFireLabel(null)).toBe("Never fired");
    expect(lastFireLabel({id: "f", fired_at: iso(SERVER_TIME), trigger: "schedule", status: "skipped",
      reason: "no_agents", task_count: 0})).toBe("Last: skipped (no agents)");
    expect(lastFireLabel({id: "f", fired_at: iso(SERVER_TIME), trigger: "schedule", status: "skipped",
      reason: "owner_unavailable", task_count: 0})).toBe("Last: skipped (owner unavailable)");
    expect(lastFireLabel({id: "f", fired_at: iso(SERVER_TIME), trigger: "manual", status: "skipped",
      reason: "other", task_count: 0})).toBe("Last: skipped");
    expect(lastFireLabel({id: "f", fired_at: iso(SERVER_TIME), trigger: "schedule", status: "fired",
      reason: null, task_count: 2})).toBe(`Last: fired 2 tasks at ${clock}`);
    expect(lastFireLabel({id: "f", fired_at: iso(SERVER_TIME), trigger: "manual", status: "fired",
      reason: null, task_count: 1})).toBe(`Last: fired 1 task at ${clock} (manual)`);
    expect(ownerLabel({kind: "operator"})).toBe("Created by operator");
    expect(ownerLabel({kind: "agent", agent_id: "agent-1", agent_name: "Ada"})).toBe("Created by Ada");
    expect(ownerLabel({kind: "agent", agent_id: "agent-1", agent_name: null})).toBe("Created by agent-1");
    expect(fireStatusLabel({status: "fired", reason: null, task_count: 2, trigger: "schedule"}))
      .toBe("fired · 2 tasks");
    expect(fireStatusLabel({status: "fired", reason: null, task_count: 1, trigger: "manual"}))
      .toBe("fired · 1 task");
    expect(fireStatusLabel({status: "fired", reason: null, task_count: undefined, trigger: "manual"}))
      .toBe("fired · task count unknown");
    expect(fireStatusLabel({status: "skipped", reason: "no_agents", task_count: 0, trigger: "schedule"}))
      .toBe("skipped · no agents");
    expect(fireStatusLabel({status: "skipped", reason: "owner_unavailable", task_count: 0, trigger: "schedule"}))
      .toBe("skipped · owner unavailable");
    expect(fireStatusLabel({status: "skipped", reason: null, task_count: 0, trigger: "manual"}))
      .toBe("skipped · unknown");
  });

  test("fire time, absolute next fire and preview helpers format local and honest labels", () => {
    const fireClock = new Date(SERVER_TIME * 1000).toLocaleString([], {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"});
    const absolute = new Date(NEXT_1).toLocaleString([], {
      weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"});
    expect(fireTimeLabel(iso(SERVER_TIME))).toBe(fireClock);
    expect(fireTimeLabel("not-a-date")).toBe("unknown");
    expect(nextFireAbsolute(NEXT_1)).toBe(absolute);
    expect(nextFireAbsolute("not-a-date")).toBe("time unknown");
    expect(instructionPreview("  one\n two\tthree  ")).toBe("one two three");
    expect(instructionPreview("x".repeat(130))).toHaveLength(120);
    expect(instructionPreview("x".repeat(130)).endsWith("...")).toBe(true);
  });

  test("stats, filtering and sorting derive only from payload rows", () => {
    const base = fixture();
    const list = base.timers;
    const agents = base.agents;
    expect(timerStats(list)).toEqual({total: 2, active: 1, paused: 1, never: 1});
    expect(timerStats([])).toEqual({total: 0, active: 0, paused: 0, never: 0});

    expect(ids(filterTimers(list, agents, {}))).toEqual(["timer_1", "timer_2"]);
    expect(ids(filterTimers(list, agents, {status: "active"}))).toEqual(["timer_1"]);
    expect(ids(filterTimers(list, agents, {status: "paused"}))).toEqual(["timer_2"]);
    expect(ids(filterTimers(list, agents, {status: "never"}))).toEqual(["timer_2"]);
    expect(ids(filterTimers(list, agents, {query: "review"}))).toEqual(["timer_2"]);
    expect(ids(filterTimers(list, agents, {query: "EVERY 90 MIN"}))).toEqual(["timer_2"]);
    expect(ids(filterTimers(list, agents, {query: "  "}))).toEqual(["timer_1", "timer_2"]);
    expect(ids(filterTimers(list, agents, {targetId: "agent-1"}))).toEqual(["timer_1"]);
    expect(ids(filterTimers(list, agents, {targetId: "agent-2"}))).toEqual(["timer_1", "timer_2"]);
    expect(ids(filterTimers(list, agents, {targetId: "missing"}))).toEqual([]);
    expect(ids(filterTimers(list, agents, {status: "active", query: "review"}))).toEqual([]);

    const original = ids(sortTimers(list, null, "asc", agents));
    expect(original).toEqual(["timer_1", "timer_2"]);
    expect(ids(sortTimers(list, "title", "asc", agents))).toEqual(["timer_2", "timer_1"]);
    expect(ids(sortTimers(list, "title", "desc", agents))).toEqual(["timer_1", "timer_2"]);
    expect(ids(sortTimers(list, "status", "asc", agents))).toEqual(["timer_1", "timer_2"]);
    expect(ids(sortTimers(list, "status", "desc", agents))).toEqual(["timer_2", "timer_1"]);
    expect(ids(sortTimers(list, "schedule", "asc", agents))).toEqual(["timer_1", "timer_2"]);
    expect(ids(sortTimers(list, "schedule", "desc", agents))).toEqual(["timer_2", "timer_1"]);
    expect(ids(sortTimers(list, "targets", "asc", agents))).toEqual(["timer_2", "timer_1"]);
    expect(ids(sortTimers(list, "targets", "desc", agents))).toEqual(["timer_1", "timer_2"]);
    expect(ids(sortTimers(list, "next", "asc", agents))).toEqual(["timer_1", "timer_2"]);
    expect(ids(sortTimers(list, "last", "asc", agents))).toEqual(["timer_2", "timer_1"]);
    expect(ids(sortTimers(list, "last", "desc", agents))).toEqual(["timer_1", "timer_2"]);
    // Stable tie-break keeps payload order for equal keys.
    const tied = [timer({id: "a", title: "Same"}), timer({id: "b", title: "same"})];
    expect(ids(sortTimers(tied, "title", "asc", agents))).toEqual(["a", "b"]);
  });

  test("validateTimerDraft trims, converts hours and mirrors the server bounds", () => {
    const base: TimerDraft = {
      title: "  Check in  ", instructions: "  Write a note  ", intervalValue: "24",
      intervalUnit: "hours", targetMode: "all", agentIds: [], enabled: true,
    };
    expect(validateTimerDraft(base)).toEqual({
      ok: true,
      body: {title: "Check in", instructions: "Write a note", interval_minutes: 1440,
        target_mode: "all", agent_ids: [], enabled: true},
    });
    const selected = validateTimerDraft({
      title: "Build check-in", instructions: "Post a status.", intervalValue: "30",
      intervalUnit: "minutes", targetMode: "agents", agentIds: ["agent-1"], enabled: false,
    });
    expect(selected).toEqual({
      ok: true,
      body: {title: "Build check-in", instructions: "Post a status.", interval_minutes: 30,
        target_mode: "agents", agent_ids: ["agent-1"], enabled: false},
    });
    if (selected.ok) {
      expect(Object.keys(selected.body).sort()).toEqual([
        "agent_ids", "enabled", "instructions", "interval_minutes", "target_mode", "title"]);
    }
    const rejected = (draft: TimerDraft) => {
      const result = validateTimerDraft(draft);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
    };
    rejected({...base, title: "   "});
    rejected({...base, title: "x".repeat(201)});
    rejected({...base, instructions: "   "});
    rejected({...base, instructions: "x".repeat(8001)});
    rejected({...base, intervalValue: "0", intervalUnit: "minutes"});
    rejected({...base, intervalValue: "721", intervalUnit: "hours"});
    rejected({...base, intervalValue: "1.5", intervalUnit: "minutes"});
    rejected({...base, targetMode: "agents", agentIds: []});
  });

  test("asTimersPayload accepts the server shape and rejects malformed payloads", () => {
    expect(asTimersPayload(fixture())).not.toBeNull();
    expect(asTimersPayload(null)).toBeNull();
    expect(asTimersPayload(undefined)).toBeNull();
    expect(asTimersPayload([])).toBeNull();
    expect(asTimersPayload("nope")).toBeNull();
    const {timers: _timers, ...withoutTimers} = fixture();
    expect(asTimersPayload(withoutTimers)).toBeNull();
    expect(asTimersPayload({...fixture(), fires: null})).toBeNull();
    expect(asTimersPayload({...fixture(), agents: {}})).toBeNull();
    expect(asTimersPayload({...fixture(), presets: undefined})).toBeNull();
    expect(asTimersPayload({...fixture(), limits: null})).toBeNull();
    expect(asTimersPayload({...fixture(), limits: []})).toBeNull();
    expect(asTimersPayload({...fixture(), server_time: "1766000000"})).toBeNull();
    expect(asTimersPayload({...fixture(), generated_at: Number.NaN})).toBeNull();
  });

  test("timerFromPayloadForEdit round-trips minutes and hours drafts", () => {
    const ninety = timerFromPayloadForEdit(
      timer({interval_minutes: 90, target_mode: "agents", agent_ids: ["agent-2"], revision: 4}));
    expect(ninety.id).toBe("timer_1");
    expect(ninety.revision).toBe(4);
    expect(ninety.draft).toEqual({
      title: "Status check-in", instructions: DEFAULT_INSTRUCTIONS, intervalValue: "90",
      intervalUnit: "minutes", targetMode: "agents", agentIds: ["agent-2"], enabled: true,
    });
    const twoHours = timerFromPayloadForEdit(timer({interval_minutes: 120}));
    expect(twoHours.draft.intervalValue).toBe("2");
    expect(twoHours.draft.intervalUnit).toBe("hours");
    expect(twoHours.draft.targetMode).toBe("all");
    expect(twoHours.draft.agentIds).toEqual([]);
  });
});

test.describe("timers (isolated harness)", () => {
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

  test("reads the ledger: sticky sortable header, rows, derived cells and recent fires", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const expectedNext = await browserTime(page, NEXT_1, "next");
    const expectedFire = await browserTime(page, iso(SERVER_TIME - 300), "fire");
    await expect(page.getByTestId("timers")).toBeVisible();
    await expect(page.getByRole("heading", {name: /Timers/})).toBeVisible();
    await expect(page.getByTestId("timers-count")).toHaveText("2");
    await expect(page.getByTestId("timers")).toContainText("Tasks stay queued until that agent's worker polls for them.");
    await expect(page.getByTestId("timers-result-count")).toHaveText("Showing 2 of 2 timers");
    await expect(page.getByTestId("timer-card")).toHaveCount(2);
    await expect(page.locator(".timer-ledger")).toBeVisible();
    for (const key of ["title", "status", "schedule", "targets", "next", "last"]) {
      await expect(page.getByTestId(`timer-sort-${key}`)).toBeVisible();
    }
    await expect(page.getByRole("columnheader", {name: "Actions"})).toBeVisible();
    const sticky = await page.locator(".timer-ledger thead th").first()
      .evaluate(el => getComputedStyle(el).position);
    expect(sticky).toBe("sticky");

    const first = page.locator('[data-testid="timer-card"][data-timer="timer_1"]');
    await expect(first.locator(".timer-card-title")).toHaveText("Status check-in");
    await expect(first.locator(".timer-card-owner")).toHaveText("Created by operator");
    await expect(first.locator(".timer-rowpreview")).toContainText("Check in with a short status report.");
    await expect(first.locator(".timer-badge")).toHaveText("Active");
    await expect(first.locator('td[data-label="Schedule"]')).toHaveText("Every hour");
    await expect(first.locator('td[data-label="Targets"]')).toHaveText("All agents");
    await expect(first.locator(".timer-card-next")).toContainText("Next in 20 min");
    await expect(first.locator(".timer-card-next")).toHaveAttribute("title", NEXT_1);
    await expect(first.getByTestId("timer-next-absolute")).toHaveText(expectedNext);
    await expect(first.locator(".timer-card-last")).toContainText(/Last: fired 2 tasks at /);

    const second = page.locator('[data-testid="timer-card"][data-timer="timer_2"]');
    await expect(second.locator(".timer-card-title")).toHaveText("Review nudge");
    await expect(second.locator(".timer-badge")).toHaveText("Paused");
    await expect(second.locator('td[data-label="Schedule"]')).toHaveText("Every 90 min");
    await expect(second.locator('td[data-label="Targets"]')).toHaveText("Bram");
    await expect(second.locator(".timer-card-next")).toHaveText("Paused");
    await expect(second.locator(".timer-card-last")).toHaveText("Never fired");
    await expect(page.getByRole("button", {name: "Pause Status check-in"})).toBeVisible();
    await expect(page.getByRole("button", {name: "Resume Review nudge"})).toBeVisible();
    await expect(page.getByRole("button", {name: "Delete Review nudge"})).toHaveCount(0);

    await expect(page.getByTestId("timer-fires")).toBeVisible();
    await expect(page.getByTestId("timers-fires-count")).toHaveText("1 fire shown");
    await expect(page.getByRole("columnheader", {name: "Timer"})).toBeVisible();
    await expect(page.getByTestId("timer-fire")).toHaveCount(1);
    const fireRow = page.locator('[data-testid="timer-fire"][data-fire="fire_1"]');
    await expect(fireRow).toContainText("Status check-in");
    await expect(fireRow.locator(".timer-fire-trigger")).toHaveText("Schedule");
    await expect(fireRow.locator(".timer-fire-time")).toHaveText(expectedFire);
    await expect(fireRow.locator(".timer-fire-status")).toContainText("fired · 2 tasks");

    await expect(page.getByTestId("timers-error")).toHaveCount(0);
    expect(api.requests.every(request => request.method === "GET")).toBe(true);
  });

  test("stats band derives totals and filters the ledger, including the no-results state", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("timers-stats")).toBeVisible();
    await expect(page.getByTestId("timer-stat-all").locator(".timer-stat-v")).toHaveText("2");
    await expect(page.getByTestId("timer-stat-active").locator(".timer-stat-v")).toHaveText("1");
    await expect(page.getByTestId("timer-stat-paused").locator(".timer-stat-v")).toHaveText("1");
    await expect(page.getByTestId("timer-stat-never").locator(".timer-stat-v")).toHaveText("1");

    await page.getByTestId("timer-stat-paused").click();
    await expect(page.getByTestId("timer-stat-paused")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("timer-card")).toHaveCount(1);
    await expect(page.locator('[data-testid="timer-card"][data-timer="timer_2"]')).toBeVisible();
    await expect(page.getByTestId("timers-result-count")).toHaveText("Showing 1 of 2 timers");

    await page.getByTestId("timer-stat-never").click();
    await expect(page.getByTestId("timer-stat-never")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("timer-card")).toHaveCount(1);
    await expect(page.locator('[data-testid="timer-card"][data-timer="timer_2"]')).toBeVisible();

    await page.getByTestId("timer-stat-active").click();
    await expect(page.getByTestId("timer-card")).toHaveCount(1);
    await expect(page.locator('[data-testid="timer-card"][data-timer="timer_1"]')).toBeVisible();

    await page.getByTestId("timer-stat-all").click();
    await expect(page.getByTestId("timer-card")).toHaveCount(2);

    await page.getByTestId("timer-status-paused").click();
    await expect(page.getByTestId("timer-card")).toHaveCount(1);
    await expect(page.getByTestId("timer-status-paused")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("timer-status-active").click();
    await expect(page.getByTestId("timer-card")).toHaveCount(1);
    await expect(page.locator('[data-testid="timer-card"][data-timer="timer_1"]')).toBeVisible();
    await page.getByTestId("timer-status-all").click();
    await expect(page.getByTestId("timer-card")).toHaveCount(2);

    await page.getByTestId("timer-target-filter").selectOption("agent-1");
    await expect(page.getByTestId("timer-card")).toHaveCount(1);
    await expect(page.locator('[data-testid="timer-card"][data-timer="timer_1"]')).toBeVisible();
    await page.getByTestId("timer-target-filter").selectOption("");
    await expect(page.getByTestId("timer-card")).toHaveCount(2);

    await page.getByTestId("timer-filter").fill("review");
    await expect(page.getByTestId("timer-card")).toHaveCount(1);
    await expect(page.locator('[data-testid="timer-card"][data-timer="timer_2"]')).toBeVisible();
    await page.getByTestId("timer-filter").fill("no-such-timer");
    await expect(page.getByTestId("timer-card")).toHaveCount(0);
    await expect(page.locator(".timer-noresults")).toContainText("No timers match this filter.");
    await expect(page.getByTestId("timers-result-count")).toHaveText("Showing 0 of 2 timers");
    await page.getByTestId("timer-clear-filters").click();
    await expect(page.getByTestId("timer-card")).toHaveCount(2);
    await expect(page.getByTestId("timer-filter")).toHaveValue("");
    await expect(page.getByTestId("timers-result-count")).toHaveText("Showing 2 of 2 timers");
  });

  test("column headers sort the ledger and reflect aria-sort", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("timer-card")).toHaveCount(2);
    const order = () => page.locator('[data-testid="timer-card"]')
      .evaluateAll(rows => rows.map(row => row.getAttribute("data-timer")));
    expect(await order()).toEqual(["timer_1", "timer_2"]);
    await expect(page.getByTestId("timer-sort-title").locator(".."))
      .toHaveAttribute("aria-sort", "none");

    await page.getByTestId("timer-sort-title").click();
    expect(await order()).toEqual(["timer_2", "timer_1"]);
    await expect(page.locator('th:has([data-testid="timer-sort-title"])'))
      .toHaveAttribute("aria-sort", "ascending");
    await page.getByTestId("timer-sort-title").click();
    expect(await order()).toEqual(["timer_1", "timer_2"]);
    await expect(page.locator('th:has([data-testid="timer-sort-title"])'))
      .toHaveAttribute("aria-sort", "descending");

    await page.getByTestId("timer-sort-schedule").click();
    expect(await order()).toEqual(["timer_1", "timer_2"]);
    await expect(page.locator('th:has([data-testid="timer-sort-schedule"])'))
      .toHaveAttribute("aria-sort", "ascending");
    await expect(page.locator('th:has([data-testid="timer-sort-title"])'))
      .toHaveAttribute("aria-sort", "none");
    await page.getByTestId("timer-sort-schedule").click();
    expect(await order()).toEqual(["timer_2", "timer_1"]);

    await page.getByTestId("timer-sort-status").click();
    expect(await order()).toEqual(["timer_1", "timer_2"]);
    await page.getByTestId("timer-sort-status").click();
    expect(await order()).toEqual(["timer_2", "timer_1"]);

    await page.getByTestId("timer-sort-targets").click();
    expect(await order()).toEqual(["timer_2", "timer_1"]);
    await page.getByTestId("timer-sort-targets").click();
    expect(await order()).toEqual(["timer_1", "timer_2"]);

    await page.getByTestId("timer-sort-next").click();
    expect(await order()).toEqual(["timer_1", "timer_2"]);

    await page.getByTestId("timer-sort-last").click();
    expect(await order()).toEqual(["timer_2", "timer_1"]);
    await page.getByTestId("timer-sort-last").click();
    expect(await order()).toEqual(["timer_1", "timer_2"]);
  });

  test("detail drawer shows the ledger row, closes with Escape and returns focus", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const expectedNext = await browserTime(page, NEXT_1, "next");
    const expectedFire = await browserTime(page, iso(SERVER_TIME - 300), "fire");
    const row = page.locator('[data-testid="timer-card"][data-timer="timer_1"]');
    const opener = row.locator(".timer-rowopen");
    await expect(opener).toHaveAttribute("aria-expanded", "false");
    await opener.click();
    const drawer = page.getByRole("dialog", {name: "Status check-in"});
    await expect(drawer).toBeVisible();
    await expect(opener).toHaveAttribute("aria-expanded", "true");
    await expect(row).toHaveClass(/is-selected/);
    await expect(page.getByTestId("timer-drawer-close")).toBeFocused();
    await expect(drawer).toContainText("Timer detail · Ledger row");
    await expect(drawer.locator(".timer-drawer-owner")).toHaveText("Created by operator");
    await expect(drawer.locator(".timer-dgrid")).toContainText("Every hour");
    await expect(drawer.locator(".timer-dgrid")).toContainText("Interval 60 min");
    await expect(drawer.locator(".timer-dgrid")).toContainText("All agents");
    await expect(drawer.locator(".timer-dgrid")).toContainText("Next in 20 min");
    await expect(drawer.locator(".timer-dgrid")).toContainText(expectedNext);
    await expect(drawer.locator(".timer-dgrid")).toContainText("Scheduled fire");
    await expect(drawer.locator(".timer-dcode")).toHaveText(DEFAULT_INSTRUCTIONS);
    await expect(drawer).toContainText("Sent verbatim as the task description.");
    await expect(drawer.getByRole("button", {name: "Pause", exact: true})).toBeVisible();
    await expect(drawer.getByRole("button", {name: "Run now", exact: true})).toBeVisible();
    await expect(drawer.getByRole("button", {name: "Edit", exact: true})).toBeVisible();
    await expect(drawer.getByRole("button", {name: "Delete", exact: true})).toBeVisible();
    const drawerFire = drawer.locator(".timer-dfires li");
    await expect(drawerFire).toHaveCount(1);
    await expect(drawerFire).toContainText("Schedule");
    await expect(drawerFire).toContainText("fired · 2 tasks");
    await expect(drawerFire).toContainText(expectedFire);

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("timer-drawer")).toHaveCount(0);
    await expect(page.getByTestId("timer-drawer-scrim")).toHaveCount(0);
    await expect(opener).toHaveAttribute("aria-expanded", "false");
    await expect(opener).toBeFocused();

    const second = page.locator('[data-testid="timer-card"][data-timer="timer_2"]');
    await second.locator(".timer-rowopen").click();
    const pausedDrawer = page.getByRole("dialog", {name: "Review nudge"});
    await expect(pausedDrawer).toBeVisible();
    await expect(pausedDrawer.locator(".timer-badge")).toHaveText("Paused");
    await expect(pausedDrawer.locator(".timer-dgrid")).toContainText("Paused");
    await expect(pausedDrawer.locator(".timer-dgrid"))
      .toContainText("Scheduled runs stop while paused; Run now still works.");
    await expect(pausedDrawer.locator(".timer-dgrid")).toContainText("Bram");
    await expect(pausedDrawer.locator(".timer-dgrid")).toContainText("Selected agents");
    await expect(pausedDrawer.locator(".timer-dgrid")).toContainText("Never fired");
    await expect(pausedDrawer.getByRole("button", {name: "Delete", exact: true})).toHaveCount(0);
    await expect(pausedDrawer).toContainText("Delete is not available for this timer.");
    await expect(pausedDrawer).toContainText("No fires recorded for this timer yet.");
    await page.getByTestId("timer-drawer-scrim").click({position: {x: 10, y: 10}});
    await expect(page.getByTestId("timer-drawer")).toHaveCount(0);
  });

  test("edit from the drawer opens the docked rail and cancel returns to New timer", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.locator('[data-testid="timer-card"][data-timer="timer_1"] .timer-rowopen').click();
    const drawer = page.getByRole("dialog", {name: "Status check-in"});
    await expect(drawer).toBeVisible();
    await drawer.getByRole("button", {name: "Edit", exact: true}).click();
    await expect(page.getByTestId("timer-drawer")).toHaveCount(0);
    const form = page.getByTestId("timer-form");
    await expect(form).toHaveAttribute("aria-label", "Edit timer");
    await expect(form.getByRole("heading", {name: "Edit timer"})).toBeVisible();
    await expect(page.getByTestId("timer-edit-note"))
      .toHaveText("Editing Status check-in (Active). Changes apply when you save.");
    await expect(page.getByTestId("timer-title")).toHaveValue("Status check-in");
    await expect(page.getByRole("button", {name: "Save changes"})).toBeVisible();
    await expect(page.getByRole("button", {name: "Cancel edit"})).toBeVisible();
    await page.getByRole("button", {name: "Cancel edit"}).click();
    await expect(form.getByRole("heading", {name: "New timer"})).toBeVisible();
    await expect(page.getByTestId("timer-title")).toHaveValue("");
    await expect(page.getByRole("button", {name: "Save timer"})).toBeVisible();
    await expect(page.getByRole("button", {name: "Save changes"})).toHaveCount(0);
    await expect(page.getByTestId("timer-edit-note")).toHaveCount(0);

    // Header New timer resets an in-progress edit back to the create form.
    await page.getByRole("button", {name: "Edit Status check-in"}).click();
    await expect(page.getByTestId("timer-edit-note")).toBeVisible();
    await page.getByTestId("timer-new").click();
    await expect(form.getByRole("heading", {name: "New timer"})).toBeVisible();
    await expect(page.getByTestId("timer-title")).toHaveValue("");
    await expect(page.getByTestId("timer-title")).toBeFocused();
    await expect(page.getByRole("button", {name: "Save changes"})).toHaveCount(0);
  });

  test("preset dropdown fills editable markdown and derived interval", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("timer-card")).toHaveCount(2);
    const preset = page.getByTestId("timer-preset");
    await expect(preset.locator("option")).toHaveCount(3);
    await expect(preset.locator("option").first()).toHaveText("Custom instructions");
    await preset.selectOption("standup-nudge");
    await expect(page.getByTestId("timer-title")).toHaveValue("Write your standup");
    await expect(page.getByTestId("timer-instructions")).toHaveValue(PRESETS[1].instructions);
    await expect(page.getByTestId("timer-interval-value")).toHaveValue("24");
    await expect(page.getByTestId("timer-interval-unit")).toHaveValue("hours");
    await expect(page.getByTestId("timer-preset-description"))
      .toContainText("Ask each agent to write its standup brief now.");

    // Preset-filled fields stay editable; the preset only fills them once.
    await page.getByTestId("timer-title").fill("Standup check-in");
    await expect(page.getByTestId("timer-title")).toHaveValue("Standup check-in");
    await expect(page.getByTestId("timer-instructions")).toHaveValue(PRESETS[1].instructions);
    // Switching back to Custom keeps the typed text and hides the preset note.
    await preset.selectOption("custom");
    await expect(page.getByTestId("timer-title")).toHaveValue("Standup check-in");
    await expect(page.getByTestId("timer-preset-description")).toHaveCount(0);
    expect(api.requests.some(request => request.method !== "GET")).toBe(false);
  });

  test("creates a timer for selected agents with an idempotency key", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("timer-card")).toHaveCount(2);
    await page.getByRole("button", {name: "Selected agents"}).click();
    const ada = page.locator('[data-testid="timer-agent-chip"][data-agent="agent-1"]');
    await expect(ada).toHaveAttribute("aria-pressed", "false");
    await ada.click();
    await expect(ada).toHaveAttribute("aria-pressed", "true");

    await page.getByTestId("timer-title").fill("Build check-in");
    await page.getByTestId("timer-instructions").fill("Post a short build status.\n\nThen finish.");
    await page.getByTestId("timer-interval-value").fill("30");
    await page.getByTestId("timer-interval-unit").selectOption("minutes");
    await page.getByRole("button", {name: "Save timer"}).click();
    await expect(page.getByTestId("timers-notice")).toHaveText("Timer saved.");
    await expect(page.getByTestId("timer-card")).toHaveCount(3);

    const post = api.requests.find(request => request.method === "POST");
    expect(post?.path).toBe("projects/proj-1/timers");
    expect(post?.body).toEqual({
      title: "Build check-in", instructions: "Post a short build status.\n\nThen finish.",
      interval_minutes: 30, target_mode: "agents", agent_ids: ["agent-1"], enabled: true,
    });
    expect((post?.key ?? "").length).toBeGreaterThan(0);
    // The form resets after a save and the new timer leads the ledger.
    await expect(page.getByTestId("timer-title")).toHaveValue("");
    await expect(page.getByTestId("timer-instructions")).toHaveValue("");
    await expect(page.getByTestId("timer-preset")).toHaveValue("custom");
    await expect(page.locator('[data-testid="timer-card"]').first().locator(".timer-card-title"))
      .toHaveText("Build check-in");
  });

  test("validation blocks bad drafts without sending a request and marks invalid fields", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByTestId("timer-instructions").fill("Do the thing.");
    await page.getByRole("button", {name: "Save timer"}).click();
    await expect(page.getByTestId("timer-form-error")).toContainText("Title must be between 1 and 200");
    await expect(page.getByTestId("timer-title")).toHaveAttribute("aria-invalid", "true");

    await page.getByTestId("timer-title").fill("Check in");
    await expect(page.getByTestId("timer-title")).not.toHaveAttribute("aria-invalid", "true");
    await page.getByTestId("timer-instructions").fill("   ");
    await page.getByRole("button", {name: "Save timer"}).click();
    await expect(page.getByTestId("timer-form-error")).toContainText("Instructions are required.");
    await expect(page.getByTestId("timer-instructions")).toHaveAttribute("aria-invalid", "true");

    await page.getByTestId("timer-instructions").fill("Do the thing.");
    await page.getByRole("button", {name: "Selected agents"}).click();
    await page.getByRole("button", {name: "Save timer"}).click();
    await expect(page.getByTestId("timer-form-error")).toContainText("Pick at least one target agent");
    await expect(page.getByTestId("timer-targets-agents")).toHaveAttribute("aria-invalid", "true");

    await page.locator('[data-testid="timer-agent-chip"][data-agent="agent-1"]').click();
    await page.getByTestId("timer-interval-value").fill("721");
    await page.getByTestId("timer-interval-unit").selectOption("hours");
    await page.getByRole("button", {name: "Save timer"}).click();
    await expect(page.getByTestId("timer-form-error"))
      .toContainText("Interval must be a whole number of minutes between 1 and 43200");
    await expect(page.getByTestId("timer-interval-value")).toHaveAttribute("aria-invalid", "true");

    await page.getByTestId("timer-interval-value").fill("0");
    await page.getByTestId("timer-interval-unit").selectOption("minutes");
    await page.getByRole("button", {name: "Save timer"}).click();
    await expect(page.getByTestId("timer-form-error")).toContainText("Interval must be");
    expect(api.requests.some(request => request.method !== "GET")).toBe(false);
  });

  test("edit prefills the form and saves with expected_revision", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByRole("button", {name: "Edit Status check-in"}).click();
    await expect(page.getByTestId("timer-title")).toHaveValue("Status check-in");
    await expect(page.getByTestId("timer-instructions")).toHaveValue(DEFAULT_INSTRUCTIONS);
    await expect(page.getByTestId("timer-interval-value")).toHaveValue("1");
    await expect(page.getByTestId("timer-interval-unit")).toHaveValue("hours");
    await expect(page.getByRole("button", {name: "Save changes"})).toBeVisible();
    await expect(page.getByRole("button", {name: "Cancel edit"})).toBeVisible();

    await page.getByTestId("timer-title").fill("Renamed check-in");
    await page.getByRole("button", {name: "Save changes"}).click();
    await expect(page.getByTestId("timers-notice")).toHaveText("Timer updated.");
    const patch = api.requests.find(request => request.method === "PATCH");
    expect(patch?.path).toBe("timers/timer_1");
    expect(patch?.body).toEqual({
      expected_revision: 1, title: "Renamed check-in", instructions: DEFAULT_INSTRUCTIONS,
      interval_minutes: 60, target_mode: "all", agent_ids: [], enabled: true,
    });
    expect((patch?.key ?? "").length).toBeGreaterThan(0);
    await expect(page.locator('[data-testid="timer-card"][data-timer="timer_1"] .timer-card-title'))
      .toHaveText("Renamed check-in");

    // Cancel edit clears the form and leaves the ledger untouched.
    await page.getByRole("button", {name: "Edit Renamed check-in"}).click();
    await expect(page.getByTestId("timer-title")).toHaveValue("Renamed check-in");
    await page.getByRole("button", {name: "Cancel edit"}).click();
    await expect(page.getByTestId("timer-title")).toHaveValue("");
    await expect(page.getByTestId("timer-instructions")).toHaveValue("");
    await expect(page.getByTestId("timer-preset")).toHaveValue("custom");
    await expect(page.getByRole("button", {name: "Save timer"})).toBeVisible();
    await expect(page.getByTestId("timer-card")).toHaveCount(2);
  });

  test("pause and resume PATCH enabled with the current revision", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByRole("button", {name: "Pause Status check-in"}).click();
    await expect(page.getByTestId("timers-notice")).toHaveText("Timer paused.");
    const firstPatch = api.requests.filter(request => request.method === "PATCH")[0];
    expect(firstPatch?.path).toBe("timers/timer_1");
    expect(firstPatch?.body).toEqual({expected_revision: 1, enabled: false});
    expect((firstPatch?.key ?? "").length).toBeGreaterThan(0);

    const row = page.locator('[data-testid="timer-card"][data-timer="timer_1"]');
    await expect(row.locator(".timer-badge")).toHaveText("Paused");
    await expect(row.locator(".timer-card-next")).toHaveText("Paused");
    await expect(page.getByRole("button", {name: "Resume Status check-in"})).toBeVisible();

    await page.getByRole("button", {name: "Resume Status check-in"}).click();
    await expect(page.getByTestId("timers-notice")).toHaveText("Timer resumed.");
    await expect.poll(() => api.requests.filter(request => request.method === "PATCH").length).toBe(2);
    const secondPatch = api.requests.filter(request => request.method === "PATCH")[1];
    expect(secondPatch?.body).toEqual({expected_revision: 2, enabled: true});
    await expect(row.locator(".timer-badge")).toHaveText("Active");
    await expect(row.locator(".timer-card-next")).toContainText("Next in 20 min");
  });

  test("run now fires the timer and reports tasks or a skipped fire", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    api.nextFire = {status: "fired", reason: null, task_count: 2};
    await page.getByRole("button", {name: "Run now Status check-in"}).click();
    await expect(page.getByTestId("timers-notice")).toHaveText("Fired: 2 tasks created.");
    const fireRequest = api.requests.find(request => request.method === "POST");
    expect(fireRequest?.path).toBe("timers/timer_1:fire");
    expect(fireRequest?.body).toEqual({});
    expect((fireRequest?.key ?? "").length).toBeGreaterThan(0);
    await expect(page.getByTestId("timer-fire")).toHaveCount(2);

    api.nextFire = {status: "skipped", reason: "no_agents", task_count: 0};
    await page.getByRole("button", {name: "Run now Status check-in"}).click();
    await expect(page.getByTestId("timers-notice")).toHaveText("Skipped: no active target agents.");
    await expect.poll(() => api.requests.filter(request => request.method === "POST").length).toBe(2);
  });

  test("delete opens the shared confirm dialog, focuses Cancel, and Escape sends nothing", async ({page}) => {
    await page.addInitScript(() => {
      (window as unknown as {confirm: () => boolean}).confirm = () => {
        throw new Error("window.confirm must not be called");
      };
    });
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByRole("button", {name: "Delete Status check-in"}).click();
    const dialog = page.getByRole("dialog", {name: /Delete timer "Status check-in"/});
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", {name: "Cancel"})).toBeFocused();
    await expect(dialog).toContainText("Scheduled runs stop and the timer is removed.");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(api.requests.some(request => request.method === "DELETE")).toBe(false);
    await page.getByRole("button", {name: "Delete Status check-in"}).click();
    await page.getByRole("dialog").getByRole("button", {name: "Delete timer"}).click();
    await expect(page.getByTestId("timers-notice")).toHaveText("Timer deleted.");
    const remove = api.requests.find(request => request.method === "DELETE");
    expect(remove?.path).toBe("timers/timer_1");
    expect(remove?.body).toEqual({expected_revision: 1});
  });

  test("a 412 conflict reloads the latest state and keeps the draft", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByRole("button", {name: "Edit Status check-in"}).click();
    await page.getByTestId("timer-title").fill("My edit");
    // Another tab changed the timer before this save landed.
    api.payload.timers[0].title = "Renamed elsewhere";
    api.payload.timers[0].revision = 5;
    api.failNextMutation = 412;
    const getsBefore = api.requests.filter(request => request.method === "GET").length;
    await page.getByRole("button", {name: "Save changes"}).click();
    await expect(page.getByTestId("timers-error")).toContainText("The timer changed elsewhere");
    await expect.poll(() => api.requests.filter(request => request.method === "GET").length)
      .toBe(getsBefore + 1);
    await expect(page.locator('[data-testid="timer-card"][data-timer="timer_1"] .timer-card-title'))
      .toHaveText("Renamed elsewhere");
    // The conflict message must survive the reload that follows the 412 (not be cleared by it).
    await expect(page.getByTestId("timers-error")).toContainText("The timer changed elsewhere");
    await expect(page.getByTestId("timer-title")).toHaveValue("My edit");

    // Resubmitting sends the refreshed revision.
    await page.getByRole("button", {name: "Save changes"}).click();
    await expect(page.getByTestId("timers-notice")).toHaveText("Timer updated.");
    const patches = api.requests.filter(request => request.method === "PATCH");
    expect((patches[0].body as {expected_revision: number}).expected_revision).toBe(1);
    expect((patches[1].body as {expected_revision: number}).expected_revision).toBe(5);
  });

  test("observer and agent roles read the ledger without the rail, row actions or drawer actions", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("timer-form")).toBeVisible();
    await expect(page.getByTestId("timer-new")).toBeVisible();
    await expect(page.getByRole("columnheader", {name: "Actions"})).toBeVisible();

    await page.getByTestId("harness-observer-role").click();
    await expect(page.getByTestId("timers")).toHaveAttribute("data-role", "observer");
    await expect(page.getByTestId("timer-form")).toHaveCount(0);
    await expect(page.getByTestId("timer-rail")).toHaveCount(0);
    await expect(page.getByTestId("timer-new")).toHaveCount(0);
    await expect(page.getByTestId("timers-readonly")).toBeVisible();
    await expect(page.getByTestId("timers-readonly")).toContainText("Read-only view");
    await expect(page.getByTestId("timer-card")).toHaveCount(2);
    await expect(page.getByRole("columnheader", {name: "Actions"})).toHaveCount(0);
    await expect(page.getByRole("button", {name: /^(Pause|Resume|Run now|Edit|Delete) /})).toHaveCount(0);

    await page.locator('[data-testid="timer-card"][data-timer="timer_1"] .timer-rowopen').click();
    const drawer = page.getByTestId("timer-drawer");
    await expect(drawer).toBeVisible();
    await expect(page.getByTestId("timer-drawer-readonly")).toContainText("Read-only view");
    await expect(drawer.getByRole("button", {name: /^(Pause|Resume|Run now|Edit|Delete)$/})).toHaveCount(0);
    await page.getByTestId("timer-drawer-close").click();
    await expect(drawer).toHaveCount(0);

    await page.getByTestId("harness-agent-role").click();
    await expect(page.getByTestId("timers")).toHaveAttribute("data-role", "agent");
    await expect(page.getByTestId("timer-form")).toHaveCount(0);
    await expect(page.getByTestId("timers-readonly"))
      .toContainText("only admin and human operator roles can create or edit timers");
    await expect(page.getByTestId("timer-card")).toHaveCount(2);
    await expect(page.getByRole("button", {name: /^(Pause|Resume|Run now|Edit|Delete) /})).toHaveCount(0);
    expect(api.requests.some(request => request.method !== "GET")).toBe(false);
  });

  test("empty payload is explicit and a failed refresh clears the loaded data", async ({page}) => {
    await stub(page, {payload: fixture({timers: [], fires: []})});
    await page.goto(HARNESS);
    await expect(page.getByTestId("timers-empty")).toContainText("No timers yet.");
    await expect(page.getByTestId("timers-count")).toHaveText("0");
    await expect(page.getByTestId("timers-result-count")).toHaveText("0 timers");
    await expect(page.getByTestId("timer-list")).toHaveCount(0);
    await expect(page.getByTestId("timers-stats")).toHaveCount(0);
    await expect(page.getByTestId("timer-fires")).toHaveCount(0);
    await expect(page.getByTestId("timers-error")).toHaveCount(0);

    await page.unroute("**/v1/**");
    const state: StubState = {payload: fixture()};
    const api = await stub(page, state);
    await page.goto(HARNESS);
    await expect(page.getByTestId("timer-card")).toHaveCount(2);
    await expect(page.getByTestId("timer-fires")).toBeVisible();
    api.fail = true;
    await page.getByTestId("harness-refresh").click();
    await expect(page.getByTestId("timers-error")).toContainText("boom");
    await expect(page.getByTestId("timer-card")).toHaveCount(0);
    await expect(page.getByTestId("timer-fires")).toHaveCount(0);
    await expect(page.getByTestId("timer-form")).toHaveCount(0);
  });

  test("a failed timer read renders exactly one alert and does not raise the shell error", async ({page}) => {
    await stub(page, {payload: fixture(), fail: true});
    await page.goto(HARNESS);
    await expect(page.getByTestId("timers-error")).toBeVisible();
    await expect(page.locator('[role="alert"]')).toHaveCount(1);
    await expect(page.getByTestId("harness-error")).toHaveCount(0);
    await expect(page.getByTestId("timer-form")).toHaveCount(0);
    await expect(page.getByTestId("timer-list")).toHaveCount(0);
    await expect(page.getByTestId("timers-loading")).toHaveCount(0);
  });

  test("read-only timer copy names operators, not an API route", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(`${HARNESS}?role=observer`);
    await expect(page.getByTestId("timers-readonly")).not.toContainText("/v1/");
    await expect(page.getByTestId("timers-readonly")).toContainText("Read-only view");
  });

  test("admin empty timer copy does not name API routes", async ({page}) => {
    await stub(page, {payload: fixture({timers: [], fires: []})});
    await page.goto(HARNESS);
    const empty = page.getByTestId("timers-empty");
    await expect(empty).toBeVisible();
    await expect(empty).not.toContainText("/v1/");
    await expect(empty).toContainText("Nothing fires until a target agent is connected and running");
  });

  test("fits phone and desktop widths with long titles, many agents and the drawer", async ({page}) => {
    const longTitle = `${"Long running check-in about migration and release readiness ".repeat(2)}${"A".repeat(50)}`;
    const extraAgents: TimerAgent[] = Array.from({length: 12}, (_, index) => ({
      id: `agent-extra-${index + 1}`,
      display_name: `Agent ${index + 1} Longname-With-A-Hyphenated-Suffix`,
      zone: "Build",
    }));
    const payload = fixture({
      agents: [...fixture().agents, ...extraAgents],
      timers: [
        timer({id: "timer_long", title: longTitle, target_mode: "agents",
          agent_ids: extraAgents.slice(0, 6).map(agent => agent.id)}),
        ...fixture().timers,
      ],
    });
    for (const width of [390, 1280]) {
      await page.setViewportSize({width, height: 900});
      await page.unroute("**/v1/**");
      await stub(page, {payload: structuredClone(payload)});
      await page.goto(HARNESS);
      await expect(page.getByTestId("timer-card")).toHaveCount(3);
      await page.getByRole("button", {name: "Selected agents"}).click();
      await expect(page.getByTestId("timer-agent-chip")).toHaveCount(15);
      const longRow = page.locator('[data-testid="timer-card"][data-timer="timer_long"]');
      await expect(longRow).toBeVisible();
      await expect(longRow.locator('td[data-label="Targets"]')).toContainText("+4 more");
      await expect(longRow.locator(".timer-card-title")).toBeVisible();
      const ledgerDisplay = await page.locator(".timer-ledger")
        .evaluate(el => getComputedStyle(el).display);
      expect(ledgerDisplay).toBe(width <= 760 ? "block" : "table");
      await longRow.locator(".timer-rowopen").click();
      const drawer = page.getByTestId("timer-drawer");
      await expect(drawer).toBeVisible();
      const drawerBox = await drawer.boundingBox();
      expect(drawerBox!.width).toBeLessThanOrEqual(width + 1);
      await page.keyboard.press("Escape");
      await expect(drawer).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
        .toBeLessThanOrEqual(0);
    }
  });

  test("count and state pills share the chip primitives", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const count = await page.getByTestId("timers-count").evaluate(el => {
      const cs = getComputedStyle(el);
      return {fontSize: cs.fontSize, radius: cs.borderTopLeftRadius,
        numeric: cs.fontVariantNumeric, minWidth: cs.minWidth};
    });
    expect(count).toEqual({fontSize: "11px", radius: "999px", numeric: "tabular-nums", minWidth: "20px"});
    const chip = await page.locator(".timer-badge").first().evaluate(el => {
      const cs = getComputedStyle(el);
      return {fontSize: cs.fontSize, radius: cs.borderTopLeftRadius, padding: cs.padding};
    });
    expect(chip).toEqual({fontSize: "11px", radius: "999px", padding: "2px 8px"});
  });

  test("empty ledger sits beside the docked editor rail and keeps a neutral title placeholder", async ({page}) => {
    await page.setViewportSize({width: 1280, height: 900});
    await stub(page, {payload: fixture({timers: [], fires: []})});
    await page.goto(HARNESS);
    const empty = page.getByTestId("timers-empty");
    await expect(empty).toBeVisible();
    await expect(empty).toBeInViewport();
    const emptyBox = await empty.boundingBox();
    const formBox = await page.getByTestId("timer-form").boundingBox();
    expect(emptyBox!.x).toBeLessThan(formBox!.x);
    expect(emptyBox!.y).toBeLessThan(formBox!.y + 80);
    const placeholder = await page.getByTestId("timer-title").getAttribute("placeholder");
    expect(PRESETS.map(preset => preset.title)).not.toContain(placeholder ?? "");
    await expect(page.locator(".timers-note").filter({hasText: /one (assigned )?task/i})).toHaveCount(1);
  });

  test("ledger rows show the absolute local next fire beside the relative label", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const expectedNext = await browserTime(page, NEXT_1, "next");
    const row = page.locator('[data-testid="timer-card"][data-timer="timer_1"]');
    await expect(row.locator(".timer-card-next")).toContainText("Next in 20 min");
    const absolute = row.getByTestId("timer-next-absolute");
    await expect(absolute).toHaveText(expectedNext);
    await expect(absolute).not.toContainText("Invalid Date");
  });

  test("paused timers show no absolute next fire", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.locator('[data-testid="timer-card"][data-timer="timer_2"]')
      .getByTestId("timer-next-absolute")).toHaveCount(0);
  });
});

type RequestRecord = {method: string; path: string; body: unknown; key: string | null};
type StubState = {
  payload: TimersPayload;
  requests?: RequestRecord[];
  fail?: boolean;
  /** HTTP status for the next non-GET request (used to exercise 412 conflicts). */
  failNextMutation?: number | null;
  /** Override the next manual fire's outcome; cleared after one use. */
  nextFire?: {status: "fired" | "skipped"; reason: string | null; task_count?: number} | null;
};
type Stubbed = StubState & {requests: RequestRecord[]};

async function stub(page: Page, state: StubState): Promise<Stubbed> {
  const self: Stubbed = {...state, requests: state.requests ?? []};
  await page.route("**/v1/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/v1\//, "");
    const method = request.method();
    let body: unknown = null;
    try { body = request.postDataJSON(); } catch { body = null; }
    self.requests.push({method, path, body, key: request.headers()["idempotency-key"] ?? null});
    if (self.fail) return fail(route, 500, "boom");
    if (method === "GET" && /^projects\/[^/]+\/timers$/.test(path)) {
      return ok(route, self.payload);
    }
    if (method !== "GET" && self.failNextMutation) {
      const status = self.failNextMutation;
      self.failNextMutation = null;
      return fail(route, status, status === 412 ? "revision conflict" : "failed");
    }
    const createMatch = path.match(/^projects\/([^/]+)\/timers$/);
    if (method === "POST" && createMatch) {
      const input = body as Record<string, unknown>;
      const interval = Number(input.interval_minutes ?? 60);
      const created: TimerRecord = {
        id: `timer_new_${self.payload.timers.length + 1}`,
        project_id: decodeURIComponent(createMatch[1]),
        title: String(input.title ?? ""),
        instructions: String(input.instructions ?? ""),
        interval_minutes: interval,
        anchor_at: iso(self.payload.server_time),
        target_mode: input.target_mode === "agents" ? "agents" : "all",
        agent_ids: Array.isArray(input.agent_ids) ? input.agent_ids.map(String) : [],
        enabled: input.enabled !== false,
        next_fire_at: iso(self.payload.server_time + interval * 60),
        last_fire: null, last_fired_at: null, owner: {kind: "operator"},
        can_manage: true, can_delete: true,
        created_at: iso(self.payload.server_time), updated_at: null, revision: 1,
      };
      self.payload.timers = [created, ...self.payload.timers];
      return ok(route, created);
    }
    const timerMatch = path.match(/^timers\/([^/]+)$/);
    if (method === "PATCH" && timerMatch) {
      const id = decodeURIComponent(timerMatch[1]);
      const found = self.payload.timers.find(item => item.id === id);
      if (!found) return fail(route, 404, "not found");
      const input = body as Record<string, unknown>;
      if (Number(input.expected_revision) !== found.revision) return fail(route, 412, "revision conflict");
      if (input.title !== undefined) found.title = String(input.title);
      if (input.instructions !== undefined) found.instructions = String(input.instructions);
      if (input.interval_minutes !== undefined) found.interval_minutes = Number(input.interval_minutes);
      if (input.target_mode !== undefined) found.target_mode = input.target_mode === "agents" ? "agents" : "all";
      if (input.agent_ids !== undefined) {
        found.agent_ids = Array.isArray(input.agent_ids) ? input.agent_ids.map(String) : [];
      }
      if (input.enabled !== undefined) found.enabled = Boolean(input.enabled);
      found.revision += 1;
      found.updated_at = iso(self.payload.server_time);
      return ok(route, {...found, id: found.id});
    }
    const fireMatch = path.match(/^timers\/([^/]+):fire$/);
    if (method === "POST" && fireMatch) {
      const id = decodeURIComponent(fireMatch[1]);
      const found = self.payload.timers.find(item => item.id === id);
      if (!found) return fail(route, 404, "not found");
      const plan = self.nextFire ?? {status: "fired" as const, reason: null};
      self.nextFire = null;
      const fireId = `fire_${self.payload.fires.length + 1}`;
      let taskCount = plan.task_count;
      if (taskCount === undefined) {
        taskCount = plan.status === "skipped" ? 0
          : found.target_mode === "agents"
            ? found.agent_ids.filter(agentId => self.payload.agents.some(agent => agent.id === agentId)).length
            : self.payload.agents.length;
      }
      const tasks = Array.from({length: taskCount}, (_, index) => ({id: `task_new_${index + 1}`}));
      const firedAt = iso(self.payload.server_time);
      const fireRecord: TimerFire = {
        id: fireId, timer_id: found.id, project_id: found.project_id, trigger: "manual",
        scheduled_for: null, fired_at: firedAt, status: plan.status, reason: plan.reason,
        task_ids: tasks.map(task => task.id), targets: [],
        skipped_agents: [], instructions_sha256: "b".repeat(64),
      };
      self.payload.fires = [fireRecord, ...self.payload.fires];
      found.last_fire = {id: fireId, fired_at: firedAt, trigger: "manual",
        status: plan.status, reason: plan.reason, task_count: taskCount};
      found.last_fired_at = firedAt;
      found.revision += 1;
      return ok(route, {id: fireId, timer_id: found.id, timer: found, fire: fireRecord, tasks});
    }
    if (method === "DELETE" && timerMatch) {
      const id = decodeURIComponent(timerMatch[1]);
      const found = self.payload.timers.find(item => item.id === id);
      if (!found) return fail(route, 404, "not found");
      const input = body as Record<string, unknown>;
      if (Number(input.expected_revision) !== found.revision) return fail(route, 412, "revision conflict");
      self.payload.timers = self.payload.timers.filter(item => item.id !== id);
      return ok(route, {id, deleted: true});
    }
    return fail(route, 404, "not found");
  });
  return self;
}

async function ok(route: Route, data: unknown) {
  await route.fulfill({status: 200, contentType: "application/json", body: JSON.stringify({data})});
}

async function fail(route: Route, status: number, message: string) {
  await route.fulfill({status, contentType: "application/json",
    body: JSON.stringify({error: {code: "failed", message, retryable: false}})});
}

async function waitForHarness() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(HARNESS);
      if (response.ok) return;
    } catch { /* not ready */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error("timers harness did not start");
}
