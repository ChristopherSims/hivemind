/**
 * Pure contracts for the live agent studio: the bounded projection returned by
 * `GET /v1/projects/{id}/agent-studio`, plus the display rules the fleet view,
 * the per-agent live strip, and the operator preview rely on.
 *
 * Ground truth (mirrors `hivemind/agent_studio.py`):
 * - Presence is heartbeat recency only (`last_seen_at` thresholds the server
 *   reports explicitly); an online run is never proof of capture or work.
 * - Summaries and tool details are *agent-reported* text, shown as attributed
 *   reports, never as verified outcomes.
 * - The preview is operator-configured and client-side: the operator types a
 *   loopback/HTTPS URL, it is stored in this browser per project+agent, and it
 *   loads in a sandboxed frame only on an explicit click. The server never
 *   carries, resolves, or authorizes a preview location.
 * - Anything unmeasured stays unknown; no label here invents a healthy state.
 */
import {api} from "./api";
import type {RuntimeBindingSummary} from "./runtime-binding";
export type {RuntimeBindingSummary} from "./runtime-binding";

export type StudioTool = {name: string; state: string; detail?: string | null};

export type StudioTaskRef = {task_id: string; title: string; status: string; progress: number | null};

export type StudioCurrentTask = {
  id: string;
  title: string | null;
  status: string;
  progress: number | null;
  summary: string | null;
};

export type StudioEdit = {
  path: string | null;
  change: string | null;
  attribution?: string | null;
  event_id?: string | null;
  at?: string | null;
};

export type StudioActivity = {
  agent_id: string;
  run_id: string;
  kind: string;
  label: string;
  at: string | null;
  attribution?: string | null;
  event_id?: string | null;
};

export type StudioAgent = {
  id: string;
  display_name: string;
  base_color_token?: string;
  effective_role?: string;
  /** Optional human room/group label; the Workfloor groups rooms by it when set. */
  zone?: string | null;
  description?: string | null;
  /** The agent's configured runtime; "noca" marks a computer-use agent. */
  runtime?: string | null;
  status: string;
  presence: "online" | "stale" | "offline" | "unknown";
  run_id: string | null;
  run_status: string | null;
  /** Measured capture health; distinct from presence and never an inference. */
  capture_health?: CaptureHealth;
  /** Optional safe runtime binding summary when the payload carries it. */
  runtime_binding?: RuntimeBindingSummary | null;
  current_task: StudioCurrentTask | null;
  tasks: StudioTaskRef[];
  summary: string | null;
  summary_origin?: string | null;
  tools: StudioTool[];
  current_tool: StudioTool | null;
  recent_edits: StudioEdit[];
  recent_activity: StudioActivity | null;
  screenshots: StudioScreenshot[];
};

export const CAPTURE_STATES = ["healthy", "gaps", "unknown"] as const;
export type CaptureState = (typeof CAPTURE_STATES)[number];

/**
 * What the runtime measured about capture for this run.
 *
 * `unknown` means nothing was measured -- an unheartbeated or pre-capture run -- and is
 * never folded into `healthy`. `gaps` carries the measured detail so the UI can say
 * *what* is missing instead of only that something is.
 */
export type CaptureHealth = {
  state: CaptureState;
  quarantined_event_count: number | null;
  missing_sources: number;
  reason: "missing_source_sequences" | "quarantined_events" | "reported" | null;
};

export const CAPTURE_LABEL: Record<CaptureState, string> = {
  healthy: "Capture healthy",
  gaps: "Capture gaps",
  unknown: "Capture unmeasured",
};

/** Short, truthful description of what is actually missing. */
export function captureDetail(health: CaptureHealth | undefined): string | null {
  if (!health || health.state !== "gaps") return null;
  const parts: string[] = [];
  if (health.missing_sources > 0) {
    parts.push(`${health.missing_sources} source sequence gap${health.missing_sources === 1 ? "" : "s"}`);
  }
  if (typeof health.quarantined_event_count === "number" && health.quarantined_event_count > 0) {
    parts.push(`${health.quarantined_event_count} quarantined event${health.quarantined_event_count === 1 ? "" : "s"}`);
  }
  return parts.length ? parts.join(" · ") : "Runtime reported gaps without detail";
}

/** An online heartbeat is not evidence of capture. */
export function captureIsTrustworthy(agent: Pick<StudioAgent, "run_id" | "capture_health">): boolean {
  return Boolean(agent.run_id) && agent.capture_health?.state === "healthy";
}

/** One short phrase for a compact strip; `null` when the run has no capture story. */
export function captureNote(agent: Pick<StudioAgent, "run_id" | "capture_health">):
  {state: CaptureState; label: string; detail: string | null} | null {
  if (!agent.run_id) return null;
  const health = agent.capture_health;
  const state = health?.state ?? "unknown";
  return {state, label: CAPTURE_LABEL[state], detail: captureDetail(health)};
}

/**
 * A run-attached attachment: either an image the browser may render or an
 * opaque file that must be downloaded. `kind` comes from the canonical resource,
 * never from the file's own type, so a viewer can't be tricked into rendering
 * something the server classified as a download.
 */
export type StudioScreenshot = {
  kind: "chat_image" | "chat_file" | "chat_media";
  image_id: string | null;
  file_id: string | null;
  media_id: string | null;
  run_id: string;
  agent_id: string | null;
  alt_text: string | null;
  width: number | null;
  height: number | null;
  media_type: string | null;
  filename: string | null;
  size_bytes: number | null;
  at: string | null;
};

export type StudioAssignment = {
  task_id: string;
  title: string;
  status: string;
  agent_id: string | null;
  progress: number | null;
  progress_basis: string;
  summary: string | null;
  updated_at?: string | null;
};

export type StudioSnapshot = {
  project_id: string;
  generated_at: number;
  scope: string;
  authority: string;
  presence_basis: string;
  presence_thresholds_seconds: {online_within: number; stale_within: number};
  limits: Record<string, number>;
  truncated: Record<string, boolean>;
  counts: {
    agents: number;
    online_agents: number;
    active_runs: number;
    assignments: number;
    tasks_by_status: Record<string, number>;
  };
  agents: StudioAgent[];
  assignments: StudioAssignment[];
  recent_activity: StudioActivity[];
  recent_edits: StudioEdit[];
  recent_screenshots: StudioScreenshot[];
  /** Fleet tally of measured capture states; absent on older payloads. */
  capture_counts?: Record<CaptureState, number> & {no_run?: number};
  preview: {mode: string; authority: string; note: string};
  honesty: Record<string, boolean>;
  snapshot_cursor?: string;
};

export async function fetchStudio(project: string, signal?: AbortSignal): Promise<StudioSnapshot> {
  return api<StudioSnapshot>(`projects/${encodeURIComponent(project)}/agent-studio`, "GET",
    undefined, undefined, undefined, {signal});
}

/** Coarse, honest label; an unmeasured agent is never shown as active. */
export function presenceLabel(agent: Pick<StudioAgent, "presence">): string {
  return agent.presence === "online" ? "Online"
    : agent.presence === "stale" ? "Stale heartbeat"
    : agent.presence === "offline" ? "Offline" : "Presence unknown";
}

const TERMINAL_RUN = new Set(["completed", "failed", "cancelled"]);

/** True while the agent has a non-terminal run: the only "working" condition. */
export function isLive(agent: Pick<StudioAgent, "run_id" | "run_status">): boolean {
  return Boolean(agent.run_id) && !TERMINAL_RUN.has(agent.run_status ?? "");
}

/**
 * One-line "what is it doing" summary. Reported text stays attributed; a live
 * run with no report says so instead of implying progress.
 */
export function activityLine(agent: StudioAgent): string {
  if (agent.current_tool) return `Running ${agent.current_tool.name}`;
  if (agent.summary) return agent.summary;
  if (agent.current_task?.summary) return agent.current_task.summary;
  if (agent.recent_activity) return agent.recent_activity.label;
  if (isLive(agent)) return "Live run, no reported summary yet";
  return "No reported activity";
}

/** Explicit self-report attribution for summaries/tool details. */
export function attributionNote(agent: Pick<StudioAgent, "summary_origin">): string {
  return agent.summary_origin === "task_checkpoint"
    ? "Agent self-report (task checkpoint)"
    : agent.summary_origin === "agent_reported" ? "Agent self-report" : "Origin unknown";
}

/** Bounded progress text; a missing self-report reads as unknown, not 0%. */
export function progressLabel(progress: number | null | undefined): string {
  return typeof progress === "number" ? `${progress}% self-reported` : "Progress unknown";
}

/** Clamped bar width; unknown progress draws an empty, labelled bar. */
export function progressPct(progress: number | null | undefined): string {
  return `${typeof progress === "number" ? Math.max(0, Math.min(100, progress)) : 0}%`;
}

/** Canonical watcher changes are created/modified/deleted; "edited" is its label. */
export type EditFilter = "all" | "modified" | "created" | "deleted";

export const EDIT_FILTER_LABELS: Record<EditFilter, string> = {
  all: "all", modified: "edited", created: "created", deleted: "deleted",
};

/** Client-side filter for the observed-edits feed; empty filter means all. */
export function filterEdits(edits: readonly StudioEdit[], filter: EditFilter): StudioEdit[] {
  if (filter === "all") return [...edits];
  return edits.filter(edit => edit.change === filter);
}

/** Stable, collision-free identity for a feed row (event id when recorded). */
export function editKey(edit: StudioEdit, index: number): string {
  return edit.event_id ?? `${edit.path ?? "path"}:${edit.change ?? "change"}:${index}`;
}

/** Unassigned work stays visible: nobody holding it is a fact, not a gap to hide. */
export function unassigned(assignments: readonly StudioAssignment[]): StudioAssignment[] {
  return assignments.filter(task => !task.agent_id);
}

export type StudioFilter = "all" | "live" | "attention";

/**
 * Measured problem: a blocker status, or a live run whose heartbeat went
 * stale/offline. Shared by the fleet filter and the header bar so neither can
 * drift into inferring intent or healthy silence.
 */
export function needsAttention(agent: StudioAgent): boolean {
  return ["blocked", "waiting_input", "paused", "failed"].includes(agent.status)
    || (isLive(agent) && (agent.presence === "stale" || agent.presence === "offline"));
}

/** Fleet filter. `attention` reuses `needsAttention`; `live` is a non-terminal run. */
export function filterAgents(agents: readonly StudioAgent[], filter: StudioFilter): StudioAgent[] {
  if (filter === "live") return agents.filter(isLive);
  if (filter === "attention") return agents.filter(needsAttention);
  return [...agents];
}

/**
 * Trigger label, derived from the panel's own grouping so pill and panel can
 * never disagree: working means live *and not* needing attention. With nothing
 * working the next best measured figure is heartbeat-online agents, and only
 * then the roster size -- the pill never claims "0 working".
 *
 * `online` is the snapshot's measured count; it is omitted (not 0) when the
 * caller has no snapshot, so absence never renders as a measured zero.
 */
export function statusBarSummary(agents: readonly StudioAgent[], online?: number): string {
  const working = statusBarGroups(agents).find(group => group.id === "working")?.agents.length ?? 0;
  if (working > 0) return `${working} working`;
  if (online) return `${online} online`;
  return `${agents.length} agent${agents.length === 1 ? "" : "s"}`;
}

export type StatusBarGroup = {id: "working" | "idle" | "attention"; label: string; agents: StudioAgent[]};

/**
 * Grouping for the header status bar, mirroring the studio's own honesty:
 * "working" means a non-terminal run only, "attention" means a measured
 * problem, and everything else is idle rather than implicitly healthy.
 */
export function statusBarGroups(agents: readonly StudioAgent[]): StatusBarGroup[] {
  const attention = agents.filter(needsAttention);
  const attentionIds = new Set(attention.map(agent => agent.id));
  const working = agents.filter(agent => isLive(agent) && !attentionIds.has(agent.id));
  const idle = agents.filter(agent => !isLive(agent) && !attentionIds.has(agent.id));
  return [
    {id: "attention", label: "Needs attention", agents: attention},
    {id: "working", label: "Working", agents: working},
    {id: "idle", label: "Idle or offline", agents: idle},
  ].filter(group => group.agents.length > 0) as StatusBarGroup[];
}

/** One-line status for the bar: the live tool, else the reported line, else presence. */
export function statusBarLine(agent: StudioAgent): string {
  if (agent.current_tool) return agent.current_tool.name;
  if (agent.current_task?.title) return agent.current_task.title;
  if (agent.summary) return agent.summary;
  return presenceLabel(agent);
}

/**
 * Attention-first queue order: measured problems first, then live runs, then
 * everything else; server order is preserved inside each group so the queue
 * never invents a ranking. Pure so the view and its tests share one order.
 */
export function orderQueue(agents: readonly StudioAgent[]): StudioAgent[] {
  const rank = (agent: StudioAgent) => needsAttention(agent) ? 0 : isLive(agent) ? 1 : 2;
  return agents
    .map((agent, index) => ({agent, index}))
    .sort((a, b) => rank(a.agent) - rank(b.agent) || a.index - b.index)
    .map(entry => entry.agent);
}

export type QueueMark = "attention" | "working" | "unknown" | "idle";

/** Marker kind for a queue row; text labels still carry the state. */
export function queueMark(agent: StudioAgent): QueueMark {
  if (needsAttention(agent)) return "attention";
  if (isLive(agent)) return "working";
  if (agent.presence === "unknown") return "unknown";
  return "idle";
}

/** Status line with the nexus role qualifier, mirroring the fleet contract. */
export function statusLabel(agent: Pick<StudioAgent, "effective_role" | "status">): string {
  const status = agent.status || "unknown";
  return agent.effective_role === "nexus" ? `Nexus · ${status}` : status;
}

export type CapturePanel = {clean: boolean; label: string; detail: string};

/**
 * Dossier capture box copy. A run with no measurement says it cannot be
 * measured yet; no run has nothing to measure rather than a healthy default.
 */
export function capturePanel(agent: Pick<StudioAgent, "run_id" | "capture_health">): CapturePanel {
  if (!agent.run_id) {
    return {clean: true, label: "No capture tag", detail: "Nothing to measure while no run is attached."};
  }
  const health = agent.capture_health;
  const state = health?.state ?? "unknown";
  const detail = captureDetail(health) ?? (state === "healthy"
    ? "Runtime reports healthy capture for this run."
    : "Capture cannot be measured for this run yet.");
  return {clean: false, label: CAPTURE_LABEL[state], detail};
}

/** One derived, honest reading of the selected agent; never an attestation. */
export function agentTakeaway(agent: StudioAgent): string {
  const parts: string[] = [`Presence is ${presenceLabel(agent).toLowerCase()} from heartbeat recency only.`];
  if (needsAttention(agent)) {
    parts.push(`This is an attention item: status ${agent.status || "unknown"}.`);
  } else if (isLive(agent)) {
    parts.push(`A live run is attached with status ${agent.run_status || "unknown"}.`);
  } else if (!agent.run_id) {
    parts.push("No run is attached, so there is nothing to measure.");
  } else {
    parts.push(`The attached run is ${agent.run_status || "in an unknown state"}.`);
  }
  const note = captureNote(agent);
  if (note) parts.push(`${note.label}${note.detail ? `: ${note.detail}` : ""}.`);
  if (agent.current_task) {
    const progress = progressLabel(agent.current_task.progress);
    parts.push(progress === "Progress unknown"
      ? "Task progress is unknown."
      : `Task progress is ${progress.toLowerCase()}.`);
  }
  parts.push("None of this is an attestation.");
  return parts.join(" ");
}

/** Observer sessions are read-only in every view; the studio already only reads. */
export function isObserverRole(role: string): boolean {
  return role === "observer";
}

/** Relative age of a reported timestamp; invalid input is unknown, not now. */
export function ageLabel(value: number | string | null | undefined, now = Date.now()): string {
  if (value === null || value === undefined || value === "") return "unknown";
  const millis = typeof value === "number" ? value * 1000 : Date.parse(value);
  if (!Number.isFinite(millis)) return "unknown";
  const seconds = Math.max(0, Math.round((now - millis) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}
