import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  asTimerDigestPayload, asTimersPayload, draftToMinutes, filterTimers, fireStatusLabel, fireTimeLabel,
  formatInterval, instructionPreview, intervalToDraft, lastFireLabel, nextFireAbsolute,
  ownerLabel, relativeFireLabel, scheduleLabel, sortTimers, targetCount, targetLabel,
  timerFromPayloadForEdit, timerRequestDraft, timerStats, validateTimerDraft, webhookResultLabel,
  type TimerAgent, type TimerDigestPayload, type TimerDraft, type TimerFire, type TimerPreset,
  type TimerRecord, type TimersPayload,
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

function draft(over: Partial<TimerDraft> = {}): TimerDraft {
  return {
    title: "Check in", instructions: "Write a note", intervalValue: "24",
    intervalUnit: "hours", targetMode: "all", agentIds: [], enabled: true,
    scheduleMode: "interval", cron: "", timezone: "UTC", skipIfAgentBusy: false, webhookUrl: "",
    ...over,
  };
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
    const base: TimerDraft = draft({title: "  Check in  ", instructions: "  Write a note  "});
    expect(validateTimerDraft(base)).toEqual({
      ok: true,
      body: {title: "Check in", instructions: "Write a note", interval_minutes: 1440,
        target_mode: "all", agent_ids: [], enabled: true},
    });
    const selected = validateTimerDraft(draft({
      title: "Build check-in", instructions: "Post a status.", intervalValue: "30",
      intervalUnit: "minutes", targetMode: "agents", agentIds: ["agent-1"], enabled: false,
    }));
    expect(selected).toEqual({
      ok: true,
      body: {title: "Build check-in", instructions: "Post a status.", interval_minutes: 30,
        target_mode: "agents", agent_ids: ["agent-1"], enabled: false},
    });
    if (selected.ok) {
      expect(Object.keys(selected.body).sort()).toEqual([
        "agent_ids", "enabled", "instructions", "interval_minutes", "target_mode", "title"]);
    }
    const rejected = (candidate: TimerDraft) => {
      const result = validateTimerDraft(candidate);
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
      scheduleMode: "interval", cron: "", timezone: "UTC", skipIfAgentBusy: false, webhookUrl: "",
    });
    const twoHours = timerFromPayloadForEdit(timer({interval_minutes: 120}));
    expect(twoHours.draft.intervalValue).toBe("2");
    expect(twoHours.draft.intervalUnit).toBe("hours");
    expect(twoHours.draft.targetMode).toBe("all");
    expect(twoHours.draft.agentIds).toEqual([]);
  });

  test("scheduleLabel shows cron with timezone and interval otherwise", () => {
    expect(scheduleLabel(timer())).toBe("Every hour");
    expect(scheduleLabel(timer({interval_minutes: 90}))).toBe("Every 90 min");
    expect(scheduleLabel(timer({cron: "0 9 * * 1-5", timezone: "America/New_York"})))
      .toBe("cron 0 9 * * 1-5 (America/New_York)");
    expect(scheduleLabel(timer({cron: "0 9 * * *", timezone: null})))
      .toBe("cron 0 9 * * * (UTC)");
  });

  test("timerRequestDraft builds interval and cron bodies without extra keys", () => {
    const interval = timerRequestDraft(draft());
    expect(interval.error).toBe("");
    expect(interval.body).toEqual({
      title: "Check in", instructions: "Write a note", interval_minutes: 1440,
      target_mode: "all", agent_ids: [], enabled: true,
    });
    expect(Object.keys(interval.body).sort()).toEqual([
      "agent_ids", "enabled", "instructions", "interval_minutes", "target_mode", "title"]);
    expect(Object.keys(interval.body)).not.toContain("cron");
    expect(Object.keys(interval.body)).not.toContain("timezone");
    expect(Object.keys(interval.body)).not.toContain("conditions");
    expect(Object.keys(interval.body)).not.toContain("webhook_url");

    const cron = timerRequestDraft(draft({
      scheduleMode: "cron", cron: " 0 9 * * 1-5 ", timezone: " Europe/Berlin ",
      skipIfAgentBusy: true, webhookUrl: " http://127.0.0.1:9000/hook ",
    }));
    expect(cron.error).toBe("");
    expect(cron.body).toEqual({
      title: "Check in", instructions: "Write a note", cron: "0 9 * * 1-5",
      timezone: "Europe/Berlin", target_mode: "all", agent_ids: [], enabled: true,
      conditions: {skip_if_agent_busy: true},
      webhook_url: "http://127.0.0.1:9000/hook",
    });
    expect(Object.keys(cron.body)).not.toContain("interval_minutes");

    const cronDefaults = timerRequestDraft(draft({scheduleMode: "cron", cron: "*/5 * * * *", timezone: " UTC "}));
    expect(cronDefaults.error).toBe("");
    expect(cronDefaults.body.timezone).toBe("UTC");
    expect(Object.keys(cronDefaults.body)).not.toContain("conditions");
    expect(Object.keys(cronDefaults.body)).not.toContain("webhook_url");
    const blankZone = timerRequestDraft(draft({scheduleMode: "cron", cron: "*/5 * * * *", timezone: "   "}));
    expect(blankZone.body).toEqual({});
    expect(blankZone.error.startsWith("Timezone ")).toBe(true);

    const editingCron = timer({cron: "0 9 * * 1-5", timezone: "UTC"});
    const backToInterval = timerRequestDraft(
      draft({intervalValue: "30", intervalUnit: "minutes"}), editingCron);
    expect(backToInterval.error).toBe("");
    expect(backToInterval.body).toEqual({
      title: "Check in", instructions: "Write a note", interval_minutes: 30,
      target_mode: "all", agent_ids: [], enabled: true, cron: "",
    });
    expect(Object.keys(backToInterval.body)).not.toContain("timezone");

    const editingInterval = timer();
    const keepInterval = timerRequestDraft(draft({intervalValue: "30", intervalUnit: "minutes"}), editingInterval);
    expect(Object.keys(keepInterval.body)).not.toContain("cron");

    const unchecked = timerRequestDraft(draft({skipIfAgentBusy: false, webhookUrl: "   "}));
    expect(Object.keys(unchecked.body)).not.toContain("conditions");
    expect(Object.keys(unchecked.body)).not.toContain("webhook_url");

    const bad = timerRequestDraft(draft({title: ""}));
    expect(bad.body).toEqual({});
    expect(bad.error.startsWith("Title")).toBe(true);
  });

  test("timerRequestDraft clears a stored skip_if_agent_busy condition but omits it when false", () => {
    const storedTrue = timer({conditions: {skip_if_agent_busy: true}});
    const storedFalse = timer({conditions: {skip_if_agent_busy: false}});

    const turnedOff = timerRequestDraft(draft({skipIfAgentBusy: false}), storedTrue);
    expect(turnedOff.error).toBe("");
    expect(turnedOff.body.conditions).toEqual({skip_if_agent_busy: false});

    const keptTrue = timerRequestDraft(draft({skipIfAgentBusy: true}), storedTrue);
    expect(keptTrue.error).toBe("");
    expect(keptTrue.body.conditions).toEqual({skip_if_agent_busy: true});

    const stayedFalse = timerRequestDraft(draft({skipIfAgentBusy: false}), storedFalse);
    expect(stayedFalse.error).toBe("");
    expect(Object.keys(stayedFalse.body)).not.toContain("conditions");

    const createdFalse = timerRequestDraft(draft({skipIfAgentBusy: false}));
    expect(createdFalse.error).toBe("");
    expect(Object.keys(createdFalse.body)).not.toContain("conditions");
  });

  test("timerRequestDraft switching an existing interval timer to cron sends interval_minutes 60", () => {
    const fromFifteen = timerRequestDraft(
      draft({scheduleMode: "cron", cron: "0 9 * * 1-5", timezone: "Europe/Berlin"}),
      timer({interval_minutes: 15}));
    expect(fromFifteen.error).toBe("");
    expect(fromFifteen.body).toEqual({
      title: "Check in", instructions: "Write a note",
      cron: "0 9 * * 1-5", timezone: "Europe/Berlin", interval_minutes: 60,
      target_mode: "all", agent_ids: [], enabled: true,
    });

    const fromHour = timerRequestDraft(
      draft({scheduleMode: "cron", cron: "*/5 * * * *", timezone: "UTC"}),
      timer({interval_minutes: 60}));
    expect(fromHour.error).toBe("");
    expect(fromHour.body.interval_minutes).toBe(60);

    const cronCreate = timerRequestDraft(
      draft({scheduleMode: "cron", cron: "0 9 * * 1-5", timezone: "UTC"}));
    expect(cronCreate.error).toBe("");
    expect(Object.keys(cronCreate.body)).not.toContain("interval_minutes");

    const cronToCron = timerRequestDraft(
      draft({scheduleMode: "cron", cron: "0 10 * * 1-5", timezone: "UTC"}),
      timer({cron: "0 9 * * 1-5", timezone: "UTC"}));
    expect(cronToCron.error).toBe("");
    expect(Object.keys(cronToCron.body)).not.toContain("interval_minutes");

    const cronToInterval = timerRequestDraft(
      draft({intervalValue: "15", intervalUnit: "minutes"}),
      timer({cron: "0 9 * * 1-5", timezone: "UTC"}));
    expect(cronToInterval.error).toBe("");
    expect(cronToInterval.body.interval_minutes).toBe(15);
    expect(cronToInterval.body.cron).toBe("");
  });

  test("timerRequestDraft refuses clearing a stored webhook URL and allows replacements", () => {
    const stored = timer({webhook_url: "http://127.0.0.1:9000/hook"});
    const cleared = timerRequestDraft(draft({webhookUrl: "   "}), stored);
    expect(cleared.body).toEqual({});
    expect(cleared.error.startsWith("Webhook")).toBe(true);
    expect(cleared.error).toContain("cannot be removed");

    const replaced = timerRequestDraft(
      draft({webhookUrl: "http://127.0.0.1:9100/other"}), stored);
    expect(replaced.error).toBe("");
    expect(replaced.body.webhook_url).toBe("http://127.0.0.1:9100/other");

    const createdEmpty = timerRequestDraft(draft({webhookUrl: ""}));
    expect(createdEmpty.error).toBe("");
    expect(Object.keys(createdEmpty.body)).not.toContain("webhook_url");

    const noStored = timerRequestDraft(draft({webhookUrl: ""}), timer());
    expect(noStored.error).toBe("");
    expect(Object.keys(noStored.body)).not.toContain("webhook_url");
  });

  test("validateTimerDraft validates cron, timezone and webhook bounds", () => {
    const errorFor = (candidate: TimerDraft): string => {
      const result = validateTimerDraft(candidate);
      expect(result.ok).toBe(false);
      return result.ok ? "" : result.error;
    };
    const cronDraft = (over: Partial<TimerDraft> = {}) =>
      draft({scheduleMode: "cron", cron: "0 9 * * 1-5", timezone: "UTC", ...over});

    expect(errorFor(cronDraft({cron: ""})).startsWith("Cron ")).toBe(true);
    expect(errorFor(cronDraft({cron: "0 9 * *"})).startsWith("Cron ")).toBe(true);
    expect(errorFor(cronDraft({cron: "0 9 * * 1-5 6"})).startsWith("Cron ")).toBe(true);
    expect(errorFor(cronDraft({cron: `0 9 * * ${"1".repeat(130)}`})).startsWith("Cron ")).toBe(true);
    expect(errorFor(cronDraft({cron: "x".repeat(129)})).startsWith("Cron ")).toBe(true);
    expect(validateTimerDraft(cronDraft({cron: "  " + "0 9 * * 1-5" + "  "})).ok).toBe(true);

    expect(errorFor(cronDraft({timezone: ""})).startsWith("Timezone ")).toBe(true);
    expect(errorFor(cronDraft({timezone: "America/New York"})).startsWith("Timezone ")).toBe(true);
    expect(errorFor(cronDraft({timezone: "9UTC"})).startsWith("Timezone ")).toBe(true);
    expect(errorFor(cronDraft({timezone: "x".repeat(65)})).startsWith("Timezone ")).toBe(true);
    for (const zone of ["UTC", "America/New_York", "Etc/GMT+5", "Asia/Kolkata", "Europe/Berlin"]) {
      expect(validateTimerDraft(cronDraft({timezone: zone})).ok).toBe(true);
    }

    expect(errorFor(draft({webhookUrl: "ftp://127.0.0.1:9000/hook"})).startsWith("Webhook ")).toBe(true);
    expect(errorFor(draft({webhookUrl: "http://127.0.0.1:9000/a b"})).startsWith("Webhook ")).toBe(true);
    expect(errorFor(draft({webhookUrl: "http://127.0.0.1:9000/hook?x=1"})).startsWith("Webhook ")).toBe(true);
    expect(errorFor(draft({webhookUrl: "http://127.0.0.1:9000/hook#frag"})).startsWith("Webhook ")).toBe(true);
    expect(errorFor(draft({webhookUrl: "http://127.0.0.1:9000/" + "x".repeat(2030)})).startsWith("Webhook "))
      .toBe(true);
    expect(validateTimerDraft(draft({webhookUrl: "http://127.0.0.1:9000/hook"})).ok).toBe(true);
    expect(validateTimerDraft(draft({webhookUrl: "https://example.com/hook"})).ok).toBe(true);
    expect(validateTimerDraft(draft({webhookUrl: "   "})).ok).toBe(true);
  });

  test("webhookResultLabel reports delivery outcomes honestly", () => {
    expect(webhookResultLabel(undefined)).toBe("not recorded");
    expect(webhookResultLabel(null)).toBe("not recorded");
    expect(webhookResultLabel({})).toBe("not recorded");
    expect(webhookResultLabel({status: "sent", http_status: 200})).toBe("delivered (HTTP 200)");
    expect(webhookResultLabel({status: "sent", http_status: null})).toBe("delivered");
    expect(webhookResultLabel({status: "failed", http_status: 500})).toBe("failed (HTTP 500)");
    expect(webhookResultLabel({status: "failed"})).toBe("failed");
    expect(webhookResultLabel({status: "attempted", http_status: null})).toBe("attempted; outcome unknown");
    expect(webhookResultLabel({status: "other"})).toBe("other");
  });

  test("asTimerDigestPayload accepts the digest shape and rejects malformed payloads", () => {
    const valid: TimerDigestPayload = {
      timer_id: "timer_1",
      fires: [
        {fire_id: "fire_2", fired_at: iso(SERVER_TIME - 100), trigger: "manual", status: "fired",
          tasks: [{task_id: "task-2", status: "queued", execution_status: "running"}]},
        {fire_id: "fire_1", fired_at: iso(SERVER_TIME - 300), trigger: "schedule", status: "skipped",
          tasks: [{task_id: "task-1", status: "missing"}]},
      ],
      truncated: true,
    };
    expect(asTimerDigestPayload(valid)).toEqual(valid);
    expect(asTimerDigestPayload({timer_id: "timer_1", fires: [], truncated: false}))
      .toEqual({timer_id: "timer_1", fires: [], truncated: false});

    const reject = (raw: unknown) => expect(asTimerDigestPayload(raw)).toBeNull();
    reject(null);
    reject(undefined);
    reject([]);
    reject("nope");
    reject({fires: [], truncated: false});
    reject({timer_id: 1, fires: [], truncated: false});
    reject({timer_id: "timer_1", fires: {}, truncated: false});
    reject({timer_id: "timer_1", fires: []});
    reject({timer_id: "timer_1", fires: [], truncated: "true"});
    reject({timer_id: "timer_1", fires: [{fire_id: "f"}], truncated: false});
    reject({timer_id: "timer_1", fires: [{fire_id: "f", fired_at: iso(SERVER_TIME), trigger: "manual",
      status: "fired", tasks: "none"}], truncated: false});
    reject({timer_id: "timer_1", fires: [{fire_id: "f", fired_at: iso(SERVER_TIME), trigger: "manual",
      status: "fired", tasks: [{task_id: "t"}]}], truncated: false});
    reject({timer_id: "timer_1", fires: [{fire_id: "f", fired_at: iso(SERVER_TIME), trigger: "manual",
      status: "fired", tasks: [{task_id: "t", status: "queued", execution_status: 7}]}], truncated: false});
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

  test("create stub rejects a cron timer whose interval_minutes is not the 60-minute default", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    const result = await page.evaluate(async () => {
      const response = await fetch("/v1/projects/proj-1/timers", {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({title: "Bad cron", instructions: "Do it.", cron: "0 9 * * 1-5",
          timezone: "UTC", interval_minutes: 15, target_mode: "all", agent_ids: [], enabled: true}),
      });
      return {status: response.status, body: await response.json()};
    });
    expect(result.status).toBe(422);
    expect(result.body.error.code).toBe("invalid_request");
    expect(result.body.error.message).toContain("interval_minutes must be 60");
  });

  test("cron creation sends cron and timezone, omits interval_minutes, and renders in the ledger", async ({page}) => {
    const errors: string[] = [];
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    page.on("pageerror", error => errors.push(String(error)));
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByTestId("timer-card")).toHaveCount(2);
    await expect(page.getByTestId("timer-schedule-mode-interval")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("timer-schedule-mode-cron")).toHaveAttribute("aria-checked", "false");
    await page.getByTestId("timer-schedule-mode-cron").click();
    await expect(page.getByTestId("timer-schedule-mode-cron")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("timer-cron")).toBeVisible();
    await expect(page.getByTestId("timer-timezone")).toHaveValue("UTC");
    await expect(page.getByTestId("timer-interval-value")).toHaveCount(0);

    await page.getByTestId("timer-title").fill("Weekday standup");
    await page.getByTestId("timer-instructions").fill("Post a standup.");
    await page.getByTestId("timer-cron").fill("0 9 * * 1-5");
    await page.getByTestId("timer-timezone").fill("Europe/Berlin");
    await page.getByTestId("timer-skip-busy").check();
    await page.getByTestId("timer-webhook").fill("http://127.0.0.1:9000/hook");
    await page.getByRole("button", {name: "Save timer"}).click();
    await expect(page.getByTestId("timers-notice")).toHaveText("Timer saved.");

    const post = api.requests.find(request => request.method === "POST");
    expect(post?.path).toBe("projects/proj-1/timers");
    expect(post?.body).toEqual({
      title: "Weekday standup", instructions: "Post a standup.",
      cron: "0 9 * * 1-5", timezone: "Europe/Berlin",
      target_mode: "all", agent_ids: [], enabled: true,
      conditions: {skip_if_agent_busy: true},
      webhook_url: "http://127.0.0.1:9000/hook",
    });
    expect(Object.keys(post?.body as object)).not.toContain("interval_minutes");
    const row = page.locator('[data-testid="timer-card"]').first();
    await expect(row.locator(".timer-card-title")).toHaveText("Weekday standup");
    await expect(row.locator('td[data-label="Schedule"]')).toContainText("cron 0 9 * * 1-5 (Europe/Berlin)");
    expect(errors).toEqual([]);
  });

  test("interval creation keeps the request body free of cron, timezone, conditions and webhook keys", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByTestId("timer-title").fill("Plain interval");
    await page.getByTestId("timer-instructions").fill("Say hello.");
    await page.getByTestId("timer-interval-value").fill("15");
    await page.getByTestId("timer-interval-unit").selectOption("minutes");
    await page.getByRole("button", {name: "Save timer"}).click();
    await expect(page.getByTestId("timers-notice")).toHaveText("Timer saved.");
    const post = api.requests.find(request => request.method === "POST");
    expect(post?.body).toEqual({
      title: "Plain interval", instructions: "Say hello.", interval_minutes: 15,
      target_mode: "all", agent_ids: [], enabled: true,
    });
    const keys = Object.keys(post?.body as Record<string, unknown>);
    expect(keys).not.toContain("cron");
    expect(keys).not.toContain("timezone");
    expect(keys).not.toContain("conditions");
    expect(keys).not.toContain("webhook_url");
  });

  test("editing a cron timer prefill shows schedule details and switching to interval sends cron empty", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    const cronTimer = timer({
      id: "timer_cron", title: "Weekday standup", cron: "0 9 * * 1-5", timezone: "Europe/Berlin",
      schedule_kind: "cron", conditions: {skip_if_agent_busy: true},
      webhook_url: "http://127.0.0.1:9000/hook", revision: 2,
    });
    api.payload.timers = [cronTimer, ...api.payload.timers];
    await page.goto(HARNESS);
    const row = page.locator('[data-testid="timer-card"][data-timer="timer_cron"]');
    await expect(row.locator('td[data-label="Schedule"]')).toContainText("cron 0 9 * * 1-5 (Europe/Berlin)");
    await row.locator(".timer-rowopen").click();
    const drawer = page.getByRole("dialog", {name: "Weekday standup"});
    await expect(drawer).toBeVisible();
    await expect(drawer.locator(".timer-dgrid")).toContainText("cron 0 9 * * 1-5 (Europe/Berlin)");
    await expect(drawer.locator(".timer-dgrid")).toContainText("Europe/Berlin");
    await expect(drawer.locator(".timer-dgrid")).toContainText("Skip agents with an active execution");
    await expect(drawer.locator(".timer-dgrid")).toContainText("http://127.0.0.1:9000/hook");
    await page.getByTestId("timer-drawer-close").click();

    await page.getByRole("button", {name: "Edit Weekday standup"}).click();
    await expect(page.getByTestId("timer-schedule-mode-cron")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("timer-cron")).toHaveValue("0 9 * * 1-5");
    await expect(page.getByTestId("timer-timezone")).toHaveValue("Europe/Berlin");
    await expect(page.getByTestId("timer-skip-busy")).toBeChecked();
    await expect(page.getByTestId("timer-webhook")).toHaveValue("http://127.0.0.1:9000/hook");

    await page.getByTestId("timer-schedule-mode-interval").click();
    await expect(page.getByTestId("timer-interval-value")).toBeVisible();
    await expect(page.getByTestId("timer-cron")).toHaveCount(0);
    await page.getByTestId("timer-interval-value").fill("30");
    await page.getByTestId("timer-interval-unit").selectOption("minutes");
    await page.getByRole("button", {name: "Save changes"}).click();
    await expect(page.getByTestId("timers-notice")).toHaveText("Timer updated.");
    const patch = api.requests.find(request => request.method === "PATCH");
    expect(patch?.path).toBe("timers/timer_cron");
    expect(patch?.body).toEqual({
      expected_revision: 2, title: "Weekday standup", instructions: DEFAULT_INSTRUCTIONS,
      interval_minutes: 30, cron: "", target_mode: "all", agent_ids: [], enabled: true,
      conditions: {skip_if_agent_busy: true},
      webhook_url: "http://127.0.0.1:9000/hook",
    });
    expect(Object.keys(patch?.body as object)).not.toContain("timezone");
    await expect(page.locator('[data-testid="timer-card"][data-timer="timer_cron"] td[data-label="Schedule"]'))
      .toContainText("Every 30 min");
  });

  test("unchecking skip_if_agent_busy on an existing timer sends conditions false", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    api.payload.timers = [
      timer({id: "timer_skip", title: "Busy skip", conditions: {skip_if_agent_busy: true}, revision: 2}),
      ...api.payload.timers,
    ];
    await page.goto(HARNESS);
    await expect(page.getByTestId("timer-card")).toHaveCount(3);
    await page.getByRole("button", {name: "Edit Busy skip"}).click();
    await expect(page.getByTestId("timer-skip-busy")).toBeChecked();
    await page.getByTestId("timer-skip-busy").uncheck();
    await page.getByRole("button", {name: "Save changes"}).click();
    await expect(page.getByTestId("timers-notice")).toHaveText("Timer updated.");
    const patch = api.requests.find(request => request.method === "PATCH");
    expect(patch?.path).toBe("timers/timer_skip");
    expect(patch?.body).toEqual({
      expected_revision: 2, title: "Busy skip", instructions: DEFAULT_INSTRUCTIONS,
      interval_minutes: 60, target_mode: "all", agent_ids: [], enabled: true,
      conditions: {skip_if_agent_busy: false},
    });
  });

  test("switching an existing 15-minute interval timer to cron sends interval_minutes 60 and succeeds", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    api.payload.timers = [
      timer({id: "timer_quarter", title: "Quarter pulse", interval_minutes: 15, revision: 2}),
      ...api.payload.timers,
    ];
    await page.goto(HARNESS);
    await expect(page.getByTestId("timer-card")).toHaveCount(3);
    await page.getByRole("button", {name: "Edit Quarter pulse"}).click();
    await expect(page.getByTestId("timer-interval-value")).toHaveValue("15");
    await page.getByTestId("timer-schedule-mode-cron").click();
    await page.getByTestId("timer-cron").fill("0 9 * * 1-5");
    await page.getByTestId("timer-timezone").fill("Europe/Berlin");
    await page.getByRole("button", {name: "Save changes"}).click();
    await expect(page.getByTestId("timers-notice")).toHaveText("Timer updated.");
    await expect(page.getByTestId("timer-form-error")).toHaveCount(0);
    const patch = api.requests.find(request => request.method === "PATCH");
    expect(patch?.path).toBe("timers/timer_quarter");
    expect(patch?.body).toEqual({
      expected_revision: 2, title: "Quarter pulse", instructions: DEFAULT_INSTRUCTIONS,
      cron: "0 9 * * 1-5", timezone: "Europe/Berlin", interval_minutes: 60,
      target_mode: "all", agent_ids: [], enabled: true,
    });
    await expect(page.locator('[data-testid="timer-card"][data-timer="timer_quarter"] td[data-label="Schedule"]'))
      .toContainText("cron 0 9 * * 1-5 (Europe/Berlin)");
  });

  test("clearing a stored webhook URL is refused inline without a PATCH and replacements still save", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    api.payload.timers = [
      timer({id: "timer_hook", title: "Hooked", webhook_url: "http://127.0.0.1:9000/hook", revision: 2}),
      ...api.payload.timers,
    ];
    await page.goto(HARNESS);
    await page.getByRole("button", {name: "Edit Hooked"}).click();
    await expect(page.getByTestId("timer-webhook")).toHaveValue("http://127.0.0.1:9000/hook");
    await page.getByTestId("timer-webhook").fill("");
    await page.getByRole("button", {name: "Save changes"}).click();
    await expect(page.getByTestId("timer-form-error")).toContainText("Webhook URL cannot be removed here");
    await expect(page.getByTestId("timer-form-error")).toHaveAttribute("role", "alert");
    await expect(page.getByTestId("timer-webhook")).toHaveAttribute("aria-invalid", "true");
    expect(api.requests.some(request => request.method === "PATCH")).toBe(false);

    await page.getByTestId("timer-webhook").fill("http://127.0.0.1:9100/other");
    await page.getByRole("button", {name: "Save changes"}).click();
    await expect(page.getByTestId("timers-notice")).toHaveText("Timer updated.");
    const patch = api.requests.find(request => request.method === "PATCH");
    expect(patch?.body).toEqual({
      expected_revision: 2, title: "Hooked", instructions: DEFAULT_INSTRUCTIONS,
      interval_minutes: 60, target_mode: "all", agent_ids: [], enabled: true,
      webhook_url: "http://127.0.0.1:9100/other",
    });
  });

  test("invalid cron, timezone and webhook fields block saving with inline errors before any request", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByTestId("timer-title").fill("Bad schedule");
    await page.getByTestId("timer-instructions").fill("Do the thing.");
    await page.getByTestId("timer-schedule-mode-cron").click();

    await page.getByTestId("timer-cron").fill("0 9 * *");
    await page.getByRole("button", {name: "Save timer"}).click();
    await expect(page.getByTestId("timer-form-error")).toContainText("Cron must be 5 whitespace-separated fields");
    await expect(page.getByTestId("timer-cron")).toHaveAttribute("aria-invalid", "true");

    await page.getByTestId("timer-cron").fill("0 9 * * 1-5");
    await page.getByTestId("timer-timezone").fill("America/New York");
    await page.getByRole("button", {name: "Save timer"}).click();
    await expect(page.getByTestId("timer-form-error")).toContainText("Timezone");
    await expect(page.getByTestId("timer-timezone")).toHaveAttribute("aria-invalid", "true");

    await page.getByTestId("timer-timezone").fill("UTC");
    await page.getByTestId("timer-webhook").fill("ftp://127.0.0.1:9000/hook");
    await page.getByRole("button", {name: "Save timer"}).click();
    await expect(page.getByTestId("timer-form-error")).toContainText("Webhook");
    await expect(page.getByTestId("timer-webhook")).toHaveAttribute("aria-invalid", "true");

    await page.getByTestId("timer-webhook").fill("http://127.0.0.1:9000/hook?token=1");
    await page.getByRole("button", {name: "Save timer"}).click();
    await expect(page.getByTestId("timer-form-error")).toContainText("Webhook");
    expect(api.requests.some(request => request.method !== "GET")).toBe(false);
  });

  test("webhook helper text and busy skip label are visible in the form", async ({page}) => {
    await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await expect(page.getByLabel("Webhook URL (optional)")).toBeVisible();
    await expect(page.getByTestId("timer-webhook-hint")).toHaveText(
      "Loopback http://127.0.0.1:<port>/... works by default; remote https URLs work only when the "
      + "operator allowlisted the URL prefix. Delivery is attempted once after the fire commits.");
    await expect(page.getByLabel("Skip agents with an active execution")).toBeVisible();
    await page.getByTestId("timer-schedule-mode-cron").click();
    await expect(page.getByLabel("IANA timezone; UTC works everywhere, non-UTC needs tzdata on Windows"))
      .toBeVisible();
  });

  test("server 422 invalid_request and invalid_webhook_url render inline in the form", async ({page}) => {
    const api = await stub(page, {payload: fixture()});
    await page.goto(HARNESS);
    await page.getByTestId("timer-title").fill("Remote hook");
    await page.getByTestId("timer-instructions").fill("Do the thing.");
    await page.getByTestId("timer-webhook").fill("https://example.com/hook");
    api.nextError = {status: 422, code: "invalid_webhook_url",
      message: "invalid_webhook_url: remote URL is not allowlisted"};
    await page.getByRole("button", {name: "Save timer"}).click();
    await expect(page.getByTestId("timer-form-error"))
      .toHaveText("invalid_webhook_url: remote URL is not allowlisted");
    await expect(page.getByTestId("timer-form-error")).toHaveAttribute("role", "alert");
    await expect(page.getByTestId("timer-title")).toHaveValue("Remote hook");
    await expect(page.getByTestId("timer-card")).toHaveCount(2);

    await page.getByTestId("timer-schedule-mode-cron").click();
    await page.getByTestId("timer-cron").fill("0 9 * * 1-5");
    await page.getByTestId("timer-timezone").fill("Mars/Olympus");
    api.nextError = {status: 422, code: "invalid_request",
      message: "invalid_request: invalid cron expression or timezone"};
    await page.getByRole("button", {name: "Save timer"}).click();
    await expect(page.getByTestId("timer-form-error"))
      .toHaveText("invalid_request: invalid cron expression or timezone");
    await expect(page.getByTestId("timer-card")).toHaveCount(2);
    expect(api.requests.filter(request => request.method === "POST").length).toBe(2);
  });

  test("fires ledger shows honest webhook_result badges", async ({page}) => {
    const payload = fixture();
    payload.fires = [
      fire({id: "fire_sent", webhook_result: {status: "sent", http_status: 200}}),
      fire({id: "fire_failed", webhook_result: {status: "failed", http_status: 500}}),
      fire({id: "fire_attempted", webhook_result: {status: "attempted", http_status: null}}),
      fire({id: "fire_none"}),
    ];
    await stub(page, {payload});
    await page.goto(HARNESS);
    await expect(page.getByRole("columnheader", {name: "Webhook"})).toBeVisible();
    await expect(page.getByTestId("timer-webhook-result")).toHaveCount(4);
    await expect(page.locator('[data-testid="timer-fire"][data-fire="fire_sent"] [data-testid="timer-webhook-result"]'))
      .toHaveText("delivered (HTTP 200)");
    await expect(page.locator('[data-testid="timer-fire"][data-fire="fire_failed"] [data-testid="timer-webhook-result"]'))
      .toHaveText("failed (HTTP 500)");
    await expect(page.locator('[data-testid="timer-fire"][data-fire="fire_attempted"] [data-testid="timer-webhook-result"]'))
      .toHaveText("attempted; outcome unknown");
    await expect(page.locator('[data-testid="timer-fire"][data-fire="fire_none"] [data-testid="timer-webhook-result"]'))
      .toHaveText("not recorded");
  });

  test("digest button fetches limit 20 and renders newest-first fires, tasks and truncation", async ({page}) => {
    const digest: TimerDigestPayload = {
      timer_id: "timer_1",
      fires: [
        {fire_id: "fire_old", fired_at: iso(SERVER_TIME - 900), trigger: "schedule", status: "fired",
          tasks: [{task_id: "task-old", status: "completed"}]},
        {fire_id: "fire_new", fired_at: iso(SERVER_TIME - 100), trigger: "manual", status: "fired",
          tasks: [
            {task_id: "task-1", status: "queued", execution_status: "running"},
            {task_id: "task-2", status: "missing"},
          ]},
      ],
      truncated: true,
    };
    const api = await stub(page, {payload: fixture(), digest});
    await page.goto(HARNESS);
    await expect(page.getByTestId("timer-card")).toHaveCount(2);
    const row = page.locator('[data-testid="timer-card"][data-timer="timer_1"]');
    await row.getByTestId("timer-digest").click();
    const panel = page.getByTestId("timer-digest-panel");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("Status check-in");
    const digestRequest = api.requests.find(request => request.path.endsWith("/digest"));
    expect(digestRequest?.method).toBe("GET");
    expect(digestRequest?.path).toBe("projects/proj-1/timers/timer_1/digest");
    expect(digestRequest?.search).toBe("?limit=20");
    expect(digestRequest?.key).toBeNull();
    const fireIds = await panel.locator('[data-testid="timer-digest-fire"]')
      .evaluateAll(nodes => nodes.map(node => node.getAttribute("data-fire-id")));
    expect(fireIds).toEqual(["fire_new", "fire_old"]);
    const newFire = panel.locator('[data-testid="timer-digest-fire"][data-fire-id="fire_new"]');
    const tasks = newFire.locator('[data-testid="timer-digest-task"]');
    await expect(tasks).toHaveCount(2);
    await expect(tasks.nth(0)).toContainText("task-1");
    await expect(tasks.nth(0)).toContainText("queued");
    await expect(tasks.nth(0)).toContainText("running");
    await expect(tasks.nth(1)).toContainText("task-2");
    await expect(tasks.nth(1)).toContainText("missing");
    await expect(tasks.nth(1)).not.toContainText("execution");
    await expect(page.getByTestId("timer-digest-truncated")).toContainText("Truncated");
    await expect(page.getByTestId("timers-error")).toHaveCount(0);
    // Read-only and no polling: exactly one digest GET and no mutations.
    expect(api.requests.some(request => request.method !== "GET")).toBe(false);
    const countBefore = api.requests.length;
    await page.waitForTimeout(250);
    expect(api.requests.length).toBe(countBefore);
  });

  test("digest errors render inline and unexpected routes fail", async ({page}) => {
    const api = await stub(page, {payload: fixture(), digestFail: {status: 500, message: "boom"}});
    await page.goto(HARNESS);
    const row = page.locator('[data-testid="timer-card"][data-timer="timer_1"]');
    await row.getByTestId("timer-digest").click();
    await expect(page.getByTestId("timer-digest-error")).toHaveText("boom");
    await expect(page.getByTestId("timer-digest-error")).toHaveAttribute("role", "alert");
    await expect(page.getByTestId("timer-digest-panel")).toHaveCount(0);
    expect(api.requests.filter(request => request.path.endsWith("/digest")).length).toBe(1);
    const unexpected = await page.evaluate(async () => {
      const response = await fetch("/v1/projects/proj-1/not-a-timer-route");
      return response.status;
    });
    expect(unexpected).toBe(404);
  });

  test("phone and desktop widths stay overflow free with cron, webhook badges and digest open", async ({page}) => {
    for (const width of [390, 1280]) {
      const errors: string[] = [];
      page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
      page.on("pageerror", error => errors.push(String(error)));
      await page.setViewportSize({width, height: 844});
      await page.unroute("**/v1/**");
      const payload = fixture();
      payload.timers = [
        timer({id: "timer_cron", title: "Weekday standup with a very long title ".repeat(2),
          cron: "0 9 * * 1-5", timezone: "America/New_York", schedule_kind: "cron",
          conditions: {skip_if_agent_busy: true},
          webhook_url: "http://127.0.0.1:9000/hooks/a-very-long-webhook-path/segment/segment"}),
        ...payload.timers,
      ];
      payload.fires = [fire({id: "fire_hook", webhook_result: {status: "failed", http_status: 500}})];
      const digest: TimerDigestPayload = {
        timer_id: "timer_cron",
        fires: [{fire_id: "fire_hook", fired_at: iso(SERVER_TIME - 300), trigger: "schedule",
          status: "fired", tasks: [{task_id: "task-with-a-long-id-1234567890", status: "queued",
            execution_status: "running"}]}],
        truncated: true,
      };
      await stub(page, {payload, digest});
      await page.goto(HARNESS);
      await expect(page.getByTestId("timer-card")).toHaveCount(3);
      await page.getByTestId("timer-schedule-mode-cron").click();
      await page.getByTestId("timer-cron").fill("0 9 * * 1-5");
      await page.getByTestId("timer-timezone").fill("America/New_York");
      await page.getByTestId("timer-webhook").fill("http://127.0.0.1:9000/hooks/test");
      await expect(page.getByTestId("timer-webhook-hint")).toBeVisible();
      const cronRow = page.locator('[data-testid="timer-card"][data-timer="timer_cron"]');
      await cronRow.getByTestId("timer-digest").click();
      await expect(page.getByTestId("timer-digest-panel")).toBeVisible();
      await expect(page.getByTestId("timer-webhook-result")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
        .toBeLessThanOrEqual(0);
      await cronRow.locator(".timer-rowopen").click();
      const drawer = page.getByTestId("timer-drawer");
      await expect(drawer).toBeVisible();
      const box = await drawer.boundingBox();
      expect(box!.width).toBeLessThanOrEqual(width + 1);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(50);
      expect(errors).toEqual([]);
    }
  });
});

type RequestRecord = {method: string; path: string; search: string; body: unknown; key: string | null};
type StubState = {
  payload: TimersPayload;
  requests?: RequestRecord[];
  fail?: boolean;
  /** HTTP status for the next non-GET request (used to exercise 412 conflicts). */
  failNextMutation?: number | null;
  /** Structured 422-style error for the next non-GET request (cleared after one use). */
  nextError?: {status: number; code: string; message: string} | null;
  /** Override the next manual fire's outcome; cleared after one use. */
  nextFire?: {status: "fired" | "skipped"; reason: string | null; task_count?: number} | null;
  /** Digest payload served for GET projects/{project}/timers/{id}/digest. */
  digest?: TimerDigestPayload | null;
  /** Fail the next digest read with this status/message. */
  digestFail?: {status: number; message: string} | null;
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
    self.requests.push({method, path, search: url.search, body,
      key: request.headers()["idempotency-key"] ?? null});
    if (self.fail) return fail(route, 500, "boom");
    if (method === "GET" && /^projects\/[^/]+\/timers$/.test(path)) {
      return ok(route, self.payload);
    }
    const digestMatch = path.match(/^projects\/([^/]+)\/timers\/([^/]+)\/digest$/);
    if (method === "GET" && digestMatch) {
      if (self.digestFail) {
        const failure = self.digestFail;
        self.digestFail = null;
        return fail(route, failure.status, failure.message, "digest_failed");
      }
      const timerId = decodeURIComponent(digestMatch[2]);
      const digest = self.digest ?? {timer_id: timerId, fires: [], truncated: false};
      return ok(route, digest);
    }
    if (method !== "GET" && self.nextError) {
      const failure = self.nextError;
      self.nextError = null;
      return fail(route, failure.status, failure.message, failure.code);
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
      const cron = typeof input.cron === "string" && input.cron ? input.cron : null;
      if (cron && interval !== 60) {
        return fail(route, 422,
          "invalid_request: interval_minutes must be 60 when cron is set", "invalid_request");
      }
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
      if (cron) {
        created.cron = cron;
        created.timezone = typeof input.timezone === "string" && input.timezone ? input.timezone : "UTC";
        created.schedule_kind = "cron";
      }
      if (input.conditions && typeof input.conditions === "object") {
        created.conditions = input.conditions as {skip_if_agent_busy?: boolean};
      }
      if (typeof input.webhook_url === "string") created.webhook_url = input.webhook_url;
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
      const nextInterval = input.interval_minutes !== undefined
        ? Number(input.interval_minutes) : found.interval_minutes;
      const nextCron = input.cron !== undefined
        ? (input.cron === "" ? null : String(input.cron)) : (found.cron ?? null);
      if (nextCron && nextInterval !== 60) {
        return fail(route, 422,
          "invalid_request: interval_minutes must be 60 when cron is set", "invalid_request");
      }
      if (input.title !== undefined) found.title = String(input.title);
      if (input.instructions !== undefined) found.instructions = String(input.instructions);
      if (input.interval_minutes !== undefined) found.interval_minutes = Number(input.interval_minutes);
      if (input.target_mode !== undefined) found.target_mode = input.target_mode === "agents" ? "agents" : "all";
      if (input.agent_ids !== undefined) {
        found.agent_ids = Array.isArray(input.agent_ids) ? input.agent_ids.map(String) : [];
      }
      if (input.enabled !== undefined) found.enabled = Boolean(input.enabled);
      if (input.cron !== undefined) {
        if (input.cron === "") {
          delete found.cron;
          delete found.timezone;
          delete found.schedule_kind;
        } else if (typeof input.cron === "string") {
          found.cron = input.cron;
          found.timezone = typeof input.timezone === "string" && input.timezone ? input.timezone : "UTC";
          found.schedule_kind = "cron";
        }
      } else if (typeof input.timezone === "string" && input.timezone && found.cron) {
        found.timezone = input.timezone;
      }
      if (input.conditions && typeof input.conditions === "object") {
        found.conditions = {...(found.conditions ?? {}), ...(input.conditions as {skip_if_agent_busy?: boolean})};
      }
      if (typeof input.webhook_url === "string") found.webhook_url = input.webhook_url;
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

async function fail(route: Route, status: number, message: string, code = "failed") {
  await route.fulfill({status, contentType: "application/json",
    body: JSON.stringify({error: {code, message, retryable: false}})});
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
