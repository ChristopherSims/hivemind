/**
 * Pure helpers and payload guard for the Timers view; kept separate from the
 * component so contract tests can exercise every label and validation rule
 * without a browser. The server owns schedule math, bounds, auth and the
 * presets; nothing here grants authority -- it only renders what the payload
 * reports and mirrors the same bounds before a submit.
 */

export type TimerLastFire = {
  id: string | null; fired_at: string; trigger: "schedule" | "manual";
  status: "fired" | "skipped"; reason: string | null; task_count: number;
};
export type TimerOwner = {kind: "operator"} | {kind: "agent"; agent_id: string; agent_name?: string | null};
export type TimerAgent = {id: string; display_name: string; zone?: string | null};
export type TimerRecord = {
  id: string; project_id: string; title: string; instructions: string;
  interval_minutes: number; anchor_at: string; target_mode: "all" | "agents";
  agent_ids: string[]; enabled: boolean; next_fire_at: string | null;
  last_fire: TimerLastFire | null; last_fired_at: string | null; owner: TimerOwner;
  can_manage: boolean; can_delete: boolean; created_at: string; updated_at?: string | null;
  revision: number;
};
export type TimerFireTarget = {task_id: string; agent_id: string; agent_name: string};
export type TimerFire = {
  id: string; timer_id: string; project_id: string; trigger: "schedule" | "manual";
  scheduled_for: string | null; fired_at: string; status: "fired" | "skipped";
  reason: string | null; task_ids: string[]; task_count?: number; targets: TimerFireTarget[];
  skipped_agents: {agent_id: string; reason: string}[]; instructions_sha256: string;
};
export type TimerPreset = {
  id: string; label: string; description: string; title: string;
  interval_minutes: number; instructions: string;
};
export type TimerLimits = {
  timers: number; fires: number; targets: number; instructions: number;
  interval_minutes: {min: number; max: number};
};
export type TimersPayload = {
  project_id: string; timers: TimerRecord[]; fires: TimerFire[]; agents: TimerAgent[];
  presets: TimerPreset[]; limits: TimerLimits; truncated: boolean; fires_truncated: boolean;
  server_time: number; generated_at: number; snapshot_cursor?: string;
};
export type TimerDraft = {
  title: string; instructions: string; intervalValue: string; intervalUnit: "minutes" | "hours";
  targetMode: "all" | "agents"; agentIds: string[]; enabled: boolean;
};
export type TimerWriteBody = {
  title: string; instructions: string; interval_minutes: number;
  target_mode: "all" | "agents"; agent_ids: string[]; enabled: boolean;
};
export const MAX_TITLE = 200;
export const MAX_INSTRUCTIONS = 8000;
export const MAX_INTERVAL_MINUTES = 43200;

/**
 * Returns null unless data is an object with arrays timers/fires/agents/presets,
 * an object limits, and finite numeric server_time and generated_at; throws nothing.
 */
export function asTimersPayload(data: unknown): TimersPayload | null {
  try {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const record = data as Record<string, unknown>;
    if (!Array.isArray(record.timers) || !Array.isArray(record.fires)
      || !Array.isArray(record.agents) || !Array.isArray(record.presets)) return null;
    const limits = record.limits;
    if (!limits || typeof limits !== "object" || Array.isArray(limits)) return null;
    if (typeof record.server_time !== "number" || !Number.isFinite(record.server_time)) return null;
    if (typeof record.generated_at !== "number" || !Number.isFinite(record.generated_at)) return null;
    return record as unknown as TimersPayload;
  } catch {
    return null;
  }
}

/** 1 -> "Every 1 min", 60 -> "Every hour", 120 -> "Every 2 hours", 1440 -> "Every day". */
export function formatInterval(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "Every 1 min";
  const whole = Math.round(minutes);
  if (whole % 1440 === 0) {
    const days = whole / 1440;
    return days === 1 ? "Every day" : `Every ${days} days`;
  }
  if (whole % 60 === 0) {
    const hours = whole / 60;
    return hours === 1 ? "Every hour" : `Every ${hours} hours`;
  }
  return `Every ${whole} min`;
}

/** Minutes divisible by 60 become hours (minutes / 60), otherwise minutes. */
export function intervalToDraft(minutes: number): {value: number; unit: "minutes" | "hours"} {
  if (Number.isFinite(minutes) && minutes > 0 && Math.round(minutes) % 60 === 0) {
    return {value: Math.round(minutes) / 60, unit: "hours"};
  }
  return {value: Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes) : 0, unit: "minutes"};
}

/** Whole number only (regex /^\d+$/), value >= 1, result 1..43200, otherwise null. */
export function draftToMinutes(value: string, unit: "minutes" | "hours"): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const amount = Number(trimmed);
  if (!Number.isSafeInteger(amount) || amount < 1) return null;
  const minutes = unit === "hours" ? amount * 60 : amount;
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > MAX_INTERVAL_MINUTES) return null;
  return minutes;
}

/**
 * null -> "Paused" (the card shows "Paused" itself for disabled timers);
 * diff <= 0 -> "due now"; < 1h -> "in N min" (round up, min 1); < 24h -> "in N h";
 * otherwise "in N d". Non-finite dates -> "unknown".
 */
export function relativeFireLabel(nextFireAt: string | null, nowEpoch: number): string {
  if (nextFireAt === null) return "Paused";
  const fireMs = Date.parse(nextFireAt);
  if (!Number.isFinite(fireMs) || !Number.isFinite(nowEpoch)) return "unknown";
  const diff = (fireMs - nowEpoch * 1000) / 1000;
  if (diff <= 0) return "due now";
  if (diff < 3600) return `in ${Math.max(1, Math.ceil(diff / 60))} min`;
  if (diff < 86400) return `in ${Math.max(1, Math.ceil(diff / 3600))} h`;
  return `in ${Math.max(1, Math.ceil(diff / 86400))} d`;
}

/**
 * "all" -> "All agents"; "agents" -> display names for live ids (fallback to raw
 * id), joined; more than 3 entries -> first two names + " +N more";
 * empty -> "No target agents".
 */
export function targetLabel(timer: Pick<TimerRecord, "target_mode" | "agent_ids">, agents: TimerAgent[]): string {
  if (timer.target_mode !== "agents") return "All agents";
  const ids = Array.isArray(timer.agent_ids) ? timer.agent_ids : [];
  if (ids.length === 0) return "No target agents";
  const names = ids.map(id => {
    const agent = agents.find(item => item.id === id);
    return agent?.display_name || id;
  });
  if (names.length > 3) return `${names.slice(0, 2).join(", ")} +${names.length - 2} more`;
  return names.join(", ");
}

function localClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "unknown";
  return date.toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"});
}

/**
 * null -> "Never fired"; skipped reasons map to their text; fired reports the
 * task count and local time, adding " (manual)" for a manual trigger.
 */
export function lastFireLabel(lastFire: TimerLastFire | null): string {
  if (!lastFire) return "Never fired";
  if (lastFire.status === "skipped") {
    if (lastFire.reason === "no_agents") return "Last: skipped (no agents)";
    if (lastFire.reason === "owner_unavailable") return "Last: skipped (owner unavailable)";
    return "Last: skipped";
  }
  const clock = localClock(lastFire.fired_at);
  const manual = lastFire.trigger === "manual" ? " (manual)" : "";
  if (typeof lastFire.task_count !== "number" || !Number.isFinite(lastFire.task_count)) {
    return `Last: fired at ${clock}${manual}`;
  }
  const count = lastFire.task_count;
  return `Last: fired ${count} ${count === 1 ? "task" : "tasks"} at ${clock}${manual}`;
}

/** operator -> "Created by operator"; agent -> "Created by <agent_name || agent_id>". */
export function ownerLabel(owner: TimerOwner): string {
  if (!owner || owner.kind !== "agent") return "Created by operator";
  return `Created by ${owner.agent_name || owner.agent_id}`;
}

/**
 * "fired · N task(s)" or "skipped · <reason text>"; reason no_agents ->
 * "no agents", owner_unavailable -> "owner unavailable", else raw reason or "unknown".
 * The trigger ("Schedule"/"Manual") is rendered separately by the view.
 */
export function fireStatusLabel(fire: Pick<TimerFire, "status" | "reason" | "task_count" | "trigger">): string {
  if (fire.status === "fired") {
    if (typeof fire.task_count !== "number" || !Number.isFinite(fire.task_count)) {
      return "fired · task count unknown";
    }
    const count = fire.task_count;
    return `fired · ${count} ${count === 1 ? "task" : "tasks"}`;
  }
  const reason = fire.reason === "no_agents" ? "no agents"
    : fire.reason === "owner_unavailable" ? "owner unavailable"
    : fire.reason || "unknown";
  return `skipped · ${reason}`;
}

/** Mirrors the server bounds; returns the exact create/PATCH body with no extra keys. */
export function validateTimerDraft(draft: TimerDraft): {ok: true; body: TimerWriteBody} | {ok: false; error: string} {
  const title = draft.title.trim();
  if (title.length < 1 || title.length > MAX_TITLE) {
    return {ok: false, error: `Title must be between 1 and ${MAX_TITLE} characters.`};
  }
  const instructions = draft.instructions.trim();
  if (instructions.length < 1) {
    return {ok: false, error: "Instructions are required."};
  }
  if (instructions.length > MAX_INSTRUCTIONS) {
    return {ok: false, error: `Instructions must be at most ${MAX_INSTRUCTIONS} characters.`};
  }
  const interval = draftToMinutes(draft.intervalValue, draft.intervalUnit);
  if (interval === null) {
    return {ok: false, error: `Interval must be a whole number of minutes between 1 and ${MAX_INTERVAL_MINUTES}.`};
  }
  if (draft.targetMode === "agents") {
    const ids = [...new Set(draft.agentIds.filter(Boolean))];
    if (ids.length === 0) {
      return {ok: false, error: "Pick at least one target agent."};
    }
    return {ok: true, body: {
      title, instructions, interval_minutes: interval, target_mode: "agents",
      agent_ids: ids, enabled: draft.enabled,
    }};
  }
  return {ok: true, body: {
    title, instructions, interval_minutes: interval, target_mode: "all",
    agent_ids: [], enabled: draft.enabled,
  }};
}

/** Local fire timestamp for the recent fires ledger: "Dec 19, 12:34 AM". */
export function fireTimeLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "unknown";
  return date.toLocaleString([], {month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"});
}

/** Local absolute next-fire timestamp: "Sat, Dec 19, 12:59 AM". */
export function nextFireAbsolute(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "time unknown";
  return date.toLocaleString([], {weekday: "short", month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit"});
}

/** Collapsed one-line instruction preview for the ledger title cell. */
export function instructionPreview(instructions: string, max = 120): string {
  const compact = String(instructions ?? "").replace(/\s+/g, " ").trim();
  if (compact.length <= max) return compact;
  return `${compact.slice(0, Math.max(0, max - 3))}...`;
}

export type TimerSortKey = "title" | "status" | "schedule" | "targets" | "next" | "last";
export type TimerSortDir = "asc" | "desc";
export type TimerStatusFilter = "" | "active" | "paused" | "never";
export type TimerFilter = {query?: string; status?: TimerStatusFilter; targetId?: string};
export type TimerStats = {total: number; active: number; paused: number; never: number};

/** Number of agents a timer targets: all live agents, or the listed ids. */
export function targetCount(timer: Pick<TimerRecord, "target_mode" | "agent_ids">, agents: TimerAgent[]): number {
  if (timer.target_mode !== "agents") return agents.length;
  const ids = Array.isArray(timer.agent_ids) ? timer.agent_ids.filter(Boolean) : [];
  return new Set(ids).size;
}

/** True when the timer targets the given live agent id (all-target timers hit every agent). */
export function timerTargetsAgent(
  timer: Pick<TimerRecord, "target_mode" | "agent_ids">, agentId: string, agents: TimerAgent[],
): boolean {
  if (!agentId) return true;
  if (timer.target_mode !== "agents") {
    return agents.length === 0 ? false : agents.some(agent => agent.id === agentId);
  }
  const ids = Array.isArray(timer.agent_ids) ? timer.agent_ids : [];
  return ids.includes(agentId);
}

/** Derived totals for the ledger stats band; counts come only from the payload rows. */
export function timerStats(timers: TimerRecord[]): TimerStats {
  let active = 0;
  let paused = 0;
  let never = 0;
  for (const timer of timers) {
    if (timer.enabled) active += 1; else paused += 1;
    if (!timer.last_fire) never += 1;
  }
  return {total: timers.length, active, paused, never};
}

/** Filters by free text, status and target agent without inventing any fields. */
export function filterTimers(
  timers: TimerRecord[], agents: TimerAgent[], filter: TimerFilter = {},
): TimerRecord[] {
  const query = (filter.query ?? "").trim().toLowerCase();
  const status = filter.status ?? "";
  const targetId = filter.targetId ?? "";
  return timers.filter(timer => {
    if (status === "active" && !timer.enabled) return false;
    if (status === "paused" && timer.enabled) return false;
    if (status === "never" && timer.last_fire) return false;
    if (targetId && !timerTargetsAgent(timer, targetId, agents)) return false;
    if (query) {
      const haystack = [
        timer.title, timer.instructions, targetLabel(timer, agents), formatInterval(timer.interval_minutes),
      ].join(" ").toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

function timerSortValue(timer: TimerRecord, key: TimerSortKey, agents: TimerAgent[]): string | number {
  if (key === "title") return timer.title.toLowerCase();
  if (key === "status") return timer.enabled ? 0 : 1;
  if (key === "schedule") return timer.interval_minutes;
  if (key === "targets") return targetCount(timer, agents);
  if (key === "next") {
    if (!timer.enabled || !timer.next_fire_at) return Number.MAX_SAFE_INTEGER;
    const fireMs = Date.parse(timer.next_fire_at);
    return Number.isFinite(fireMs) ? fireMs : Number.MAX_SAFE_INTEGER;
  }
  if (key === "last") {
    if (!timer.last_fire) return 0;
    const firedMs = Date.parse(timer.last_fire.fired_at);
    return Number.isFinite(firedMs) ? firedMs : 0;
  }
  return 0;
}

/**
 * Returns a stable sorted copy: title asc, active before paused, shorter intervals
 * first, fewer targets first, earliest real next fire first (paused/unknown last),
 * oldest last fire first (never fired first). Null key keeps payload order.
 */
export function sortTimers(
  timers: TimerRecord[], key: TimerSortKey | null, dir: TimerSortDir, agents: TimerAgent[],
): TimerRecord[] {
  if (!key) return timers.slice();
  const sign = dir === "asc" ? 1 : -1;
  return timers
    .map((timer, index) => ({timer, index, value: timerSortValue(timer, key, agents)}))
    .sort((a, b) => {
      let order: number;
      if (typeof a.value === "number" && typeof b.value === "number") {
        order = a.value - b.value;
      } else {
        order = String(a.value).localeCompare(String(b.value));
      }
      return order === 0 ? a.index - b.index : order * sign;
    })
    .map(entry => entry.timer);
}

/** Draft + revision for editing an existing timer, preserving its interval unit. */
export function timerFromPayloadForEdit(timer: TimerRecord): {
  id: string; revision: number; draft: TimerDraft;
} {
  const interval = intervalToDraft(timer.interval_minutes);
  return {
    id: timer.id,
    revision: timer.revision,
    draft: {
      title: timer.title,
      instructions: timer.instructions,
      intervalValue: String(interval.value),
      intervalUnit: interval.unit,
      targetMode: timer.target_mode === "agents" ? "agents" : "all",
      agentIds: timer.target_mode === "agents" ? [...(timer.agent_ids ?? [])] : [],
      enabled: Boolean(timer.enabled),
    },
  };
}
