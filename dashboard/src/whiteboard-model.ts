/** Pure helpers for the sticky-note whiteboard. */
export const WHITEBOARD_COLORS = ["yellow", "blue", "pink", "green", "purple", "orange"] as const;
export type WhiteboardColor = typeof WHITEBOARD_COLORS[number];
export const WHITEBOARD_COLOR_LABEL: Record<WhiteboardColor, string> = {
  yellow: "Yellow", blue: "Blue", pink: "Pink", green: "Green", purple: "Purple", orange: "Orange",
};
export const CANVAS_WIDTH = 1600;
export const CANVAS_HEIGHT = 1000;
export const NOTE_MIN_WIDTH = 140;
export const NOTE_MIN_HEIGHT = 100;

export const WHITEBOARD_VIEW_MODES = ["canvas", "board", "list"] as const;
export type WhiteboardViewMode = typeof WHITEBOARD_VIEW_MODES[number];
export const WHITEBOARD_VIEW_LABEL: Record<WhiteboardViewMode, string> = {
  canvas: "Canvas", board: "Board", list: "List",
};

export type WhiteboardPerspective = "all" | WhiteboardColor;
export const WHITEBOARD_PERSPECTIVES: WhiteboardPerspective[] = ["all", ...WHITEBOARD_COLORS];
export const WHITEBOARD_DEFAULT_VIEWS: Record<WhiteboardPerspective, WhiteboardViewMode> = {
  all: "canvas",
  yellow: "list", blue: "list", pink: "list",
  green: "list", purple: "list", orange: "list",
};

export type WhiteboardNote = {
  id: string;
  project_id: string;
  text: string;
  color: WhiteboardColor;
  x: number;
  y: number;
  width: number;
  height: number;
  created_at?: string;
  updated_at?: string;
  revision: number;
  created_by?: {kind: string; agent_id?: string | null};
};

export type WhiteboardPayload = {
  project_id: string;
  notes: WhiteboardNote[];
  counts: {total: number; by_color: Record<string, number>};
  limits: {notes: number};
  truncated: boolean;
  snapshot_cursor?: string;
  generated_at: number;
};

export function clampNotePosition(x: number, y: number, width: number, height: number) {
  const maxX = Math.max(0, CANVAS_WIDTH - Math.max(NOTE_MIN_WIDTH, width));
  const maxY = Math.max(0, CANVAS_HEIGHT - Math.max(NOTE_MIN_HEIGHT, height));
  return {
    x: Math.max(0, Math.min(maxX, Math.round(x))),
    y: Math.max(0, Math.min(maxY, Math.round(y))),
  };
}

export function nextNotePosition(count: number) {
  const safe = Math.max(0, Math.trunc(count));
  return clampNotePosition(40 + (safe % 5) * 270, 40 + Math.floor(safe / 5) * 210, 240, 170);
}

export function countNotesByColor(notes: WhiteboardNote[]): Record<WhiteboardColor, number> {
  const counts: Record<WhiteboardColor, number> = {
    yellow: 0, blue: 0, pink: 0, green: 0, purple: 0, orange: 0,
  };
  for (const note of notes) {
    if (note.color in counts) counts[note.color] += 1;
  }
  return counts;
}

export function noteMatchesText(note: WhiteboardNote, query: string, draft?: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const haystack = (draft !== undefined ? draft : note.text).toLowerCase();
  return haystack.includes(needle);
}

export function nextNoteColor(notes: WhiteboardNote[], perspective: WhiteboardPerspective): WhiteboardColor {
  if (perspective !== "all") return perspective;
  return WHITEBOARD_COLORS[notes.length % WHITEBOARD_COLORS.length];
}

export function asWhiteboardPayload(data: unknown): WhiteboardPayload | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (!Array.isArray(record.notes)) return null;
  return record as unknown as WhiteboardPayload;
}
