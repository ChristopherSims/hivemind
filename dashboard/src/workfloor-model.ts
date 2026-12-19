/**
 * Pure derivation for the Workfloor view. Reuses the studio's measured rules
 * (isLive / needsAttention in agent-studio.ts) so the workfloor, the fleet bar and
 * the studio can never disagree. Nothing here shows an unmeasured value as zero.
 */
import {
  activityLine, isLive, needsAttention,
  type StudioAgent, type StudioTool,
} from "./agent-studio";
import {
  bindingBadge, bindingInfoFromAgent,
  type RuntimeBindingBadge, type RuntimeBindingInfo,
} from "./runtime-binding";

export type WorkfloorState = "working" | "attention" | "idle" | "offline" | "unknown";
export const WORKFLOOR_STATES: WorkfloorState[] = ["working", "attention", "idle", "offline", "unknown"];
export const WORKFLOOR_STATE_LABEL: Record<WorkfloorState, string> = {
  working: "Working", attention: "Attention", idle: "Idle", offline: "Offline", unknown: "Unknown",
};
export type WorkfloorFilter = "all" | WorkfloorState;

export const FLOOR_LAYOUT_KEY = "hivemind.floor.layout";
export type WorkfloorLayout = "immersive" | "balanced" | "compact";

function layoutMode(value: string | null): WorkfloorLayout | null {
  return value === "immersive" || value === "balanced" || value === "compact" ? value : null;
}

/** Per-profile layout key; falls back to the legacy shared key when no profile hash exists. */
export function floorLayoutKey(userHash?: string): string {
  return userHash ? `${FLOOR_LAYOUT_KEY}.${userHash}` : FLOOR_LAYOUT_KEY;
}

/**
 * Read the floor layout for this profile, importing the legacy shared preference into the
 * per-profile key the first time the new key is absent so existing users keep their layout.
 */
export function readFloorLayout(userHash?: string): WorkfloorLayout {
  try {
    if (userHash) {
      const key = floorLayoutKey(userHash);
      const own = localStorage.getItem(key);
      if (own !== null) return layoutMode(own) ?? "balanced";
      const legacy = layoutMode(localStorage.getItem(FLOOR_LAYOUT_KEY));
      if (legacy) {
        try {
          localStorage.setItem(key, legacy);
          try { localStorage.removeItem(FLOOR_LAYOUT_KEY); } catch { /* leave legacy */ }
        } catch { /* storage unavailable: use the imported value for this session */ }
        return legacy;
      }
      return "balanced";
    }
    return layoutMode(localStorage.getItem(FLOOR_LAYOUT_KEY)) ?? "balanced";
  } catch {
    return "balanced";
  }
}

/**
 * Derivation order: a measured problem wins, then a non-terminal run, then
 * heartbeat-online idle, then offline, and anything unmeasured stays unknown.
 */
export function workfloorState(agent: StudioAgent): WorkfloorState {
  if (needsAttention(agent)) return "attention";
  if (isLive(agent)) return "working";
  if (agent.presence === "online" || agent.presence === "stale") return "idle";
  if (agent.presence === "offline") return "offline";
  return "unknown";
}

export type WorkfloorCard = {
  id: string;
  name: string;
  initials: string;
  role: string;
  roleLabel: string;            // two-word role from description, else Coordinator/Agent
  zone: string | null;          // trimmed agent zone, null when unset or blank
  colorToken: string;
  state: WorkfloorState;
  agent: StudioAgent;
  task: string | null;          // current_task.title, null when none is reported
  line: string;                 // activityLine(agent)
  tool: StudioTool | null;      // current_tool, null when none is reported
  progress: number | null;      // self-reported, never defaulted to 0
  progressKnown: boolean;
  lastActiveAt: string | null;  // recent_activity.at, null when unreported
  runtimeBinding: RuntimeBindingInfo;
  runtimeBadge: RuntimeBindingBadge;
  demo: boolean;                // seeded example data flag from the roster entry
};

export function initialsOf(name: string, fallback: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const text = words.length >= 2 ? words[0][0] + words[1][0] : (words[0] ?? fallback).slice(0, 2);
  return text.toUpperCase();
}

/** Trimmed non-empty zone label, or null when absent/blank. */
export function zoneOf(agent: Pick<StudioAgent, "zone">): string | null {
  const zone = typeof agent.zone === "string" ? agent.zone.trim() : "";
  return zone ? zone : null;
}

/** Separators that end the leading role clause of an agent description. */
const ROLE_CLAUSE_SPLIT = /(?: -- | - | · |:|\r?\n)/;

/** Two-word role from the leading description clause, else the honest role fallback
 *  (Coordinator for the nexus holder, Agent otherwise). Never invents a role. */
export function roleLabelOf(agent: Pick<StudioAgent, "description" | "effective_role">): string {
  const description = typeof agent.description === "string" ? agent.description : "";
  const clause = (description.split(ROLE_CLAUSE_SPLIT)[0] ?? "").replace(/\s+/g, " ").trim();
  if (clause) return clause.split(" ").slice(0, 2).join(" ");
  return agent.effective_role === "nexus" ? "Coordinator" : "Agent";
}

export function workfloorCard(agent: StudioAgent, runtimeBinding?: RuntimeBindingInfo, demo = false): WorkfloorCard {
  const name = agent.display_name || agent.id;
  const progress = typeof agent.current_task?.progress === "number" ? agent.current_task.progress : null;
  const binding = runtimeBinding ?? bindingInfoFromAgent(agent);
  return {
    id: agent.id,
    name,
    initials: initialsOf(name, agent.id),
    role: agent.effective_role === "nexus" ? "Coordinator" : "Agent",
    roleLabel: roleLabelOf(agent),
    zone: zoneOf(agent),
    colorToken: agent.base_color_token ?? "",
    state: workfloorState(agent),
    agent,
    task: agent.current_task?.title ?? null,
    line: activityLine(agent),
    tool: agent.current_tool ?? null,
    progress,
    progressKnown: progress !== null,
    lastActiveAt: agent.recent_activity?.at ?? null,
    runtimeBinding: binding,
    runtimeBadge: bindingBadge(binding),
    demo,
  };
}

const COMPLETE_TASK_STATUSES = new Set(["completed", "complete", "done"]);

/** True when the reported current task carries a completed task status. */
export function taskIsComplete(agent: Pick<StudioAgent, "current_task">): boolean {
  const status = agent.current_task?.status;
  return typeof status === "string" && COMPLETE_TASK_STATUSES.has(status.trim().toLowerCase());
}

export type PlateStatusKind =
  | "progress" | "indeterminate" | "complete" | "idle" | "attention" | "offline" | "unknown";

export type PlateStatus = {
  kind: PlateStatusKind;
  label: string;
  progress: number | null;      // clamped 0..100 only for kind "progress"
};

/** Second row of the station nameplate: state/progress label, never inventing a percentage. */
export function plateStatus(card: Pick<WorkfloorCard, "state" | "progress" | "progressKnown" | "agent">): PlateStatus {
  if (card.state === "attention") return {kind: "attention", label: "ATTENTION", progress: null};
  if (card.state === "offline") return {kind: "offline", label: "OFFLINE", progress: null};
  if (card.state === "unknown") return {kind: "unknown", label: "UNKNOWN", progress: null};
  if (taskIsComplete(card.agent)) return {kind: "complete", label: "COMPLETE", progress: null};
  if (card.state === "working") {
    if (card.progressKnown && card.progress !== null && Number.isFinite(card.progress)) {
      const pct = Math.max(0, Math.min(100, card.progress));
      return {kind: "progress", label: `${pct}%`, progress: pct};
    }
    return {kind: "indeterminate", label: "PROGRESS UNKNOWN", progress: null};
  }
  return {kind: "idle", label: "IDLE", progress: null};
}

const STATE_ORDER: Record<WorkfloorState, number> = {
  working: 0, attention: 1, idle: 2, offline: 3, unknown: 4,
};

export function sortCards(cards: readonly WorkfloorCard[]): WorkfloorCard[] {
  return [...cards].sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]);
}

/** Explicit zone wins (even for a nexus holder); otherwise Coordination for the nexus
 *  holder and Studio for everyone else. */
export function roomName(agent: Pick<StudioAgent, "effective_role" | "zone">): string {
  const zone = zoneOf(agent);
  if (zone) return zone;
  return agent.effective_role === "nexus" ? "Coordination" : "Studio";
}

export type WorkfloorRoom = {name: string; cards: WorkfloorCard[]};

/** Known room order, followed by any other zone names alphabetically. */
export const ROOM_ORDER = ["Build", "Coordination", "Review", "Research", "Studio"];

export function buildRooms(
  agents: readonly StudioAgent[],
  bindingFor?: (agent: StudioAgent) => RuntimeBindingInfo | undefined,
  demoFor?: (agent: StudioAgent) => boolean,
): WorkfloorRoom[] {
  const byRoom = new Map<string, WorkfloorCard[]>();
  for (const agent of agents) {
    const room = roomName(agent);
    const list = byRoom.get(room) ?? [];
    list.push(workfloorCard(agent, bindingFor?.(agent), demoFor?.(agent) === true));
    byRoom.set(room, list);
  }
  const rank = (name: string) => {
    const index = ROOM_ORDER.indexOf(name);
    return index === -1 ? ROOM_ORDER.length : index;
  };
  return [...byRoom.keys()]
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .map(name => ({name, cards: sortCards(byRoom.get(name)!)}));
}

export function stateCounts(rooms: readonly WorkfloorRoom[]): Record<WorkfloorState, number> {
  const counts: Record<WorkfloorState, number> = {working: 0, attention: 0, idle: 0, offline: 0, unknown: 0};
  for (const room of rooms) for (const card of room.cards) counts[card.state] += 1;
  return counts;
}

export function filterMatches(card: WorkfloorCard, filter: WorkfloorFilter): boolean {
  return filter === "all" || card.state === filter;
}

/** Mockup 19-p1-i2-neon ("Neon night floor") sprite model: 10 columns x 11 rows, drawn by
 *  CSS at 5px per cell = 50x55. Row map characters: h/H/b hair (agent colour / light / dark),
 *  s skin, e eyes, g glasses, m mouth, c shirt; `.` is transparent. */
export const PIXEL_SPRITE_WIDTH = 10;
export const PIXEL_SPRITE_HEIGHT = 11;

export const PIXEL_AVATARS: string[][] = [
  // short hair
  [
    "...hhhh...",
    "..hhhhhh..",
    ".hhsssshh.",
    ".hssssssh.",
    ".sesssses.",
    ".ssssssss.",
    ".sssmmsss.",
    "...ssss...",
    "..cccccc..",
    ".cccccccc.",
    ".cccccccc.",
  ],
  // tall hair with a highlighted crown
  [
    ".HHHHHHHH.",
    ".hhhhhhhh.",
    ".hhsssshh.",
    ".hhsssshh.",
    ".hsessesh.",
    ".hssssssh.",
    ".hssmmssh.",
    ".hhsssshh.",
    "..cccccc..",
    ".cccccccc.",
    ".cccccccc.",
  ],
  // dark band / beanie
  [
    "..hhhhhh..",
    ".hhhhhhhh.",
    ".hbbbbbbh.",
    ".hssssssh.",
    ".sesssses.",
    ".ssssssss.",
    ".sssmmsss.",
    "...ssss...",
    "..cccccc..",
    ".cccccccc.",
    ".cccccccc.",
  ],
  // spiky hair and glasses
  [
    "..h.hh.h..",
    ".hhhhhhhh.",
    ".hssssssh.",
    ".hssssssh.",
    ".ggssssgg.",
    ".ssssssss.",
    ".sssmmsss.",
    "...ssss...",
    "..cccccc..",
    ".cccccccc.",
    ".cccccccc.",
  ],
];

export const PIXEL_SKINS = ["#f2c9a0", "#d8a273", "#a9714b", "#f7d9b8"];
export const PIXEL_SHIRTS = ["#3f5bd0", "#237a68", "#6a4bb4", "#b54a47", "#4a7a30", "#9c4580"];
export const PIXEL_AGENT_FALLBACK = "#7aa2ff";

/** Hair, sleeves and accents take the card's `--wf-agent` colour (set by agentStyle). */
const PIXEL_AGENT_INK = `var(--wf-agent, ${PIXEL_AGENT_FALLBACK})`;

export type PixelSprite = {
  rows: string[];
  palette: Record<string, string>;
};

/** 14 columns x 6 rows desk (monitor + keyboard) the avatar sits behind, as in the mockup. */
export const PIXEL_DESK_WIDTH = 14;
export const PIXEL_DESK_HEIGHT = 6;
export const PIXEL_DESK_ROWS: string[] = [
  "..llllllllll..",
  ".LLLLLLLLLLLL.",
  ".dddddddddddd.",
  ".DDDDDDDDDDDD.",
  ".DDDkkggDDDDD.",
  ".dd........dd.",
];
export const PIXEL_DESK_PALETTE: Record<string, string> = {
  l: "#e6b878", L: "#c9925c", d: "#5a3d3a", D: "#7a5442", k: "#0a0e1e",
  g: PIXEL_AGENT_INK,
};

export function hashId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Stable palette per agent id, mirroring the mockup's avatarPal: hair = agent colour,
 *  highlighted crown = 60% agent + white, band = 50% agent + black, skin/shirt rotate. */
export function pixelPalette(id: string): Record<string, string> {
  const h = hashId(id);
  const skin = PIXEL_SKINS[(h >>> 4) % PIXEL_SKINS.length];
  const shirt = PIXEL_SHIRTS[(h >>> 8) % PIXEL_SHIRTS.length];
  return {
    h: PIXEL_AGENT_INK,
    H: `color-mix(in srgb, ${PIXEL_AGENT_INK} 60%, #ffffff)`,
    b: `color-mix(in srgb, ${PIXEL_AGENT_INK} 50%, #000000)`,
    s: skin,
    e: "#0c1020",
    g: "#0c1020",
    m: "#a35f55",
    c: shirt,
  };
}

/** Deterministic 10x11 people sprite for the Neon theme: variant, skin and shirt all come
 *  from the id hash so every agent keeps one stable person across reloads. */
export function pixelSprite(id: string): PixelSprite {
  const variant = hashId(id) % PIXEL_AVATARS.length;
  return {rows: [...PIXEL_AVATARS[variant]], palette: pixelPalette(id)};
}

/** The 14x6 monitor-and-keyboard desk the pixel person sits behind; the monitor screen (`g`)
 *  takes the agent colour. */
export function deskSprite(): PixelSprite {
  return {rows: [...PIXEL_DESK_ROWS], palette: PIXEL_DESK_PALETTE};
}

export type SpriteRect = {x: number; y: number; w: number; fill: string};

/** Row maps -> horizontal run-length merged SVG rects, the same compression the mockup's
 *  `sprite()` helper applies so crisp pixel art stays a handful of rects. */
export function spriteRects(rows: readonly string[], palette: Record<string, string>): SpriteRect[] {
  const rects: SpriteRect[] = [];
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const ch = row[x];
      if (ch === ".") { x += 1; continue; }
      let n = 1;
      while (x + n < row.length && row[x + n] === ch) n += 1;
      rects.push({x, y, w: n, fill: palette[ch] ?? "#ff00ff"});
      x += n;
    }
  });
  return rects;
}

/* ---------- room decor from the mockup (windows, plants, bang, window plan by zone) ---------- */

export const NEON_WIN_WIDTH = 9;
export const NEON_WIN_HEIGHT = 9;
export const NEON_WIN_ROWS: string[] = [
  "fffffffff", "fhahfhmhf", "fhmhfhahf", "faaafaaaf", "fffffffff",
  "faahfmahf", "fmahfmaaf", "faaafmmmf", "fffffffff",
];
export const NEON_WIN_PAL_LIT: Record<string, string> = {
  f: "#0b1026", h: "#ffe3a1", a: "#ffc058", m: "#d98e36",
};
export const NEON_WIN_PAL_DIM: Record<string, string> = {
  f: "#0b1026", h: "#1a2244", a: "#141c3a", m: "#101733",
};

export const NEON_PLANT_WIDTH = 7;
export const NEON_PLANT_HEIGHT = 8;
export const NEON_PLANT_L_ROWS: string[] = [
  "..L.L..", ".lLlLl.", "lLlllLl", ".lllll.", "..lll..", ".PPPPp.", ".ppppp.", "..ppp..",
];
export const NEON_PLANT_R_ROWS: string[] = [
  "..l.l..", "..lLl..", ".llLll.", "..lLl..", "..lLl..", ".PPPPp.", ".ppppp.", "..ppp..",
];
export const NEON_PLANT_PAL: Record<string, string> = {
  L: "#8ee6a4", l: "#3a9a72", P: "#6b5ab8", p: "#443789",
};

export const NEON_BANG_WIDTH = 4;
export const NEON_BANG_HEIGHT = 8;
export const NEON_BANG_ROWS: string[] = [".bb.", ".bb.", ".bb.", ".bb.", ".bb.", "....", ".bb.", ".bb."];
export const NEON_BANG_PAL: Record<string, string> = {b: "#6b3d0c"};

export type WindowPlacement = {side: "left" | "right"; offset: number; lit: boolean};

/** Window layout per room zone, mirroring the mockup's WIN_PLAN. Research reuses the
 *  Discovery plan (the mockup has no Research zone); any other room (e.g. Studio) uses the
 *  default plan. */
export const NEON_WINDOW_PLAN: Record<string, WindowPlacement[]> = {
  Build: [
    {side: "left", offset: 42, lit: true}, {side: "left", offset: 64, lit: true},
    {side: "right", offset: 42, lit: true}, {side: "right", offset: 64, lit: false},
  ],
  Coordination: [
    {side: "left", offset: 42, lit: true}, {side: "left", offset: 64, lit: false},
    {side: "right", offset: 42, lit: true}, {side: "right", offset: 64, lit: true},
  ],
  Review: [
    {side: "left", offset: 42, lit: true}, {side: "left", offset: 64, lit: false},
    {side: "right", offset: 42, lit: true}, {side: "right", offset: 64, lit: true},
  ],
  Research: [
    {side: "left", offset: 42, lit: false}, {side: "left", offset: 64, lit: true},
    {side: "right", offset: 42, lit: true}, {side: "right", offset: 64, lit: true},
  ],
  Discovery: [
    {side: "left", offset: 42, lit: false}, {side: "left", offset: 64, lit: true},
    {side: "right", offset: 42, lit: true}, {side: "right", offset: 64, lit: true},
  ],
};
export const NEON_WINDOW_DEFAULT: WindowPlacement[] = NEON_WINDOW_PLAN.Build;

/** Data-driven decor lookup: every zone gets a window plan; unknown rooms fall back. */
export function windowPlan(zone: string): WindowPlacement[] {
  return Object.hasOwn(NEON_WINDOW_PLAN, zone) ? NEON_WINDOW_PLAN[zone] : NEON_WINDOW_DEFAULT;
}

export type WorkfloorHistoryRow = {
  agent_id: string;
  state: string;
  reason: string;
  run_id: string | null;
  run_status: string | null;
  presence: string | null;
  task_id: string | null;
  progress: number | null;
  observed_at: number;
};

/** Newest observed_at per agent from history rows (rows may be oldest or newest first). */
export function stateSince(rows: readonly WorkfloorHistoryRow[]): Record<string, number> {
  const since: Record<string, number> = {};
  for (const row of rows) {
    if (!Number.isFinite(row.observed_at)) continue;
    const current = since[row.agent_id];
    if (current === undefined || row.observed_at > current) since[row.agent_id] = row.observed_at;
  }
  return since;
}

/** Earliest observed_at for an agent's current task in history, or null when the history
 *  has no finite row with that exact task_id (never invents a task start). */
export function taskStartAt(
  rows: readonly WorkfloorHistoryRow[],
  agentId: string,
  taskId: string | null | undefined,
): number | null {
  if (!taskId) return null;
  let earliest: number | null = null;
  for (const row of rows) {
    if (row.agent_id !== agentId || row.task_id !== taskId) continue;
    if (!Number.isFinite(row.observed_at)) continue;
    if (earliest === null || row.observed_at < earliest) earliest = row.observed_at;
  }
  return earliest;
}

/** Elapsed time on a task in the ageLabel style without "ago": 45s, 4m, 1h 12m, 2d 3h. */
export function taskElapsed(startAt: number, now = Date.now()): string | null {
  if (!Number.isFinite(startAt)) return null;
  const seconds = Math.max(0, Math.round((now - startAt * 1000) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}

/** Explain the same measured conditions as needsAttention. */
export function attentionReason({agent}: WorkfloorCard): string {
  if (agent.run_status === "failed") return "Run failed";
  if (agent.status === "failed") return "Agent failed";
  if (agent.status === "blocked") return "Blocked";
  if (agent.status === "paused") return "Paused";
  if (agent.status === "waiting_input") return "Awaiting input";
  return agent.presence === "stale" ? "Heartbeat stale" : "Heartbeat offline";
}
