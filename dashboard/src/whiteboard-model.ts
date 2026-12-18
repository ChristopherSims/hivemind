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

export function asWhiteboardPayload(data: unknown): WhiteboardPayload | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (!Array.isArray(record.notes)) return null;
  return record as unknown as WhiteboardPayload;
}
