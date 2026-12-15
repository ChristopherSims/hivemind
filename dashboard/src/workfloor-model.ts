/**
 * Pure derivation for the Workfloor view. Reuses the studio's measured rules
 * (isLive / needsAttention in agent-studio.ts) so the workfloor, the fleet bar and
 * the studio can never disagree. Nothing here shows an unmeasured value as zero.
 */
import {
  activityLine, isLive, needsAttention,
  type StudioAgent, type StudioTool,
} from "./agent-studio";

export type WorkfloorState = "working" | "attention" | "idle" | "offline" | "unknown";
export const WORKFLOOR_STATES: WorkfloorState[] = ["working", "attention", "idle", "offline", "unknown"];
export const WORKFLOOR_STATE_LABEL: Record<WorkfloorState, string> = {
  working: "Working", attention: "Attention", idle: "Idle", offline: "Offline", unknown: "Unknown",
};
export type WorkfloorFilter = "all" | WorkfloorState;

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
  colorToken: string;
  state: WorkfloorState;
  agent: StudioAgent;
  task: string | null;          // current_task.title, null when none is reported
  line: string;                 // activityLine(agent)
  tool: StudioTool | null;      // current_tool, null when none is reported
  progress: number | null;      // self-reported, never defaulted to 0
  progressKnown: boolean;
  lastActiveAt: string | null;  // recent_activity.at, null when unreported
};

export function initialsOf(name: string, fallback: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const text = words.length >= 2 ? words[0][0] + words[1][0] : (words[0] ?? fallback).slice(0, 2);
  return text.toUpperCase();
}

export function workfloorCard(agent: StudioAgent): WorkfloorCard {
  const name = agent.display_name || agent.id;
  const progress = typeof agent.current_task?.progress === "number" ? agent.current_task.progress : null;
  return {
    id: agent.id,
    name,
    initials: initialsOf(name, agent.id),
    role: agent.effective_role === "nexus" ? "Coordinator" : "Agent",
    colorToken: agent.base_color_token ?? "",
    state: workfloorState(agent),
    agent,
    task: agent.current_task?.title ?? null,
    line: activityLine(agent),
    tool: agent.current_tool ?? null,
    progress,
    progressKnown: progress !== null,
    lastActiveAt: agent.recent_activity?.at ?? null,
  };
}

const STATE_ORDER: Record<WorkfloorState, number> = {
  working: 0, attention: 1, idle: 2, offline: 3, unknown: 4,
};

export function sortCards(cards: readonly WorkfloorCard[]): WorkfloorCard[] {
  return [...cards].sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]);
}

export function roomName(agent: Pick<StudioAgent, "effective_role">): string {
  return agent.effective_role === "nexus" ? "Coordination" : "Studio";
}

export type WorkfloorRoom = {name: string; cards: WorkfloorCard[]};

/** Coordination first when present, then Studio. Generic over future zones. */
export function buildRooms(agents: readonly StudioAgent[]): WorkfloorRoom[] {
  const byRoom = new Map<string, WorkfloorCard[]>();
  for (const agent of agents) {
    const room = roomName(agent);
    const list = byRoom.get(room) ?? [];
    list.push(workfloorCard(agent));
    byRoom.set(room, list);
  }
  const order = ["Coordination", "Studio"];
  const rank = (name: string) => {
    const index = order.indexOf(name);
    return index === -1 ? order.length : index;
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

/** Value for the SVG progress ring; unknown progress draws nothing, never 0%. */
export function ringFraction(card: Pick<WorkfloorCard, "progressKnown" | "progress">): number | null {
  if (!card.progressKnown || card.progress === null) return null;
  return Math.max(0, Math.min(100, card.progress)) / 100;
}

export type WorkfloorTheme = "studio" | "neon";
export const WORKFLOOR_THEMES: WorkfloorTheme[] = ["studio", "neon"];
export const WORKFLOOR_THEME_KEY = "hivemind.workfloor.theme";

type ReadableStorage = {getItem(key: string): string | null};
type WritableStorage = {setItem(key: string, value: string): void};

/** Theme is a per-browser preference (like the Viewer tab pref), never server state. */
export function readWorkfloorTheme(storage: ReadableStorage | null | undefined): WorkfloorTheme {
  try {
    return storage?.getItem(WORKFLOOR_THEME_KEY) === "neon" ? "neon" : "studio";
  } catch { return "studio"; }
}

export function writeWorkfloorTheme(storage: WritableStorage | null | undefined, theme: WorkfloorTheme): void {
  try { storage?.setItem(WORKFLOOR_THEME_KEY, theme); } catch { /* private mode: keep the in-memory choice */ }
}

/** Deterministic 8x8 pixel portrait rows for the Neon theme; `#` = ink, `s` = shirt/hair colour, `o` = accent. */
const SPRITES: string[][] = [
  ["..####..", ".######.", ".#o##o#.", ".######.", "..####..", ".s####s.", "ss####ss", ".ss..ss."],
  ["..#oo#..", ".######.", ".#o##o#.", ".######.", "..####..", ".s####s.", "ss####ss", ".ss..ss."],
  ["########", ".######.", ".#o##o#.", ".######.", "..####..", "..s##s..", ".s####s.", "ss....ss"],
  ["..####..", ".######.", ".#o##o#.", ".######.", ".s####s.", "ss####ss", ".ss..ss.", "..s..s.."],
];

function hashId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export function pixelSprite(id: string): string[] {
  return [...SPRITES[hashId(id) % SPRITES.length]];
}
