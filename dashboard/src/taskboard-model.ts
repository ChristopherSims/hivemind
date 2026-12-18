/** Pure helpers for the built-in taskboard; kept separate for contract tests. */
export type TaskPriority = "low" | "medium" | "high" | "urgent";

export type TaskboardColumn = {id: string; title: string};

export type TaskboardAgent = {id: string; display_name: string; zone?: string | null};

export type TaskboardTask = {
  id: string;
  project_id: string;
  title: string;
  description: string;
  column: string;
  position: number;
  priority: TaskPriority;
  labels: string[];
  assignee_id: string | null;
  due_date: string | null;
  created_at?: string;
  updated_at?: string;
  revision: number;
  created_by?: {kind: string; agent_id?: string | null};
};

export type TaskboardPayload = {
  project_id: string;
  columns: TaskboardColumn[];
  tasks: TaskboardTask[];
  counts: Record<string, number>;
  agents: TaskboardAgent[];
  limits: {tasks: number};
  truncated: boolean;
  snapshot_cursor?: string;
  generated_at: number;
};

export const PRIORITY_ORDER: TaskPriority[] = ["low", "medium", "high", "urgent"];
export const PRIORITY_LABEL: Record<TaskPriority, string> = {
  low: "Low", medium: "Medium", high: "High", urgent: "Urgent",
};

export function isPriority(value: string): value is TaskPriority {
  return (PRIORITY_ORDER as string[]).includes(value);
}

export function sortTasks(tasks: readonly TaskboardTask[]): TaskboardTask[] {
  return [...tasks].sort((a, b) => (
    a.position - b.position || a.id.localeCompare(b.id)
  ));
}

export function tasksByColumn(payload: Pick<TaskboardPayload, "tasks" | "columns">, columnId: string) {
  return sortTasks(payload.tasks.filter(task => task.column === columnId));
}

export function columnTaskCount(tasks: readonly TaskboardTask[], columnId: string) {
  return tasks.filter(task => task.column === columnId).length;
}

/**
 * Optimistically move one card to a column index and renumber affected columns.
 * The server repeats the authoritative reorder on :move; this keeps the UI honest
 * during the request and is replaced by the refreshed payload when it settles.
 */
export function moveCard(tasks: readonly TaskboardTask[], taskId: string, toColumn: string, index: number) {
  const moving = tasks.find(task => task.id === taskId);
  if (!moving) return [...tasks];
  const byColumn = new Map<string, TaskboardTask[]>();
  for (const task of tasks) {
    const list = byColumn.get(task.column) ?? [];
    if (task.id !== taskId) list.push(task);
    byColumn.set(task.column, list);
  }
  for (const [column, list] of byColumn) {
    byColumn.set(column, sortTasks(list).map((task, position) => ({...task, position})));
  }
  const destination = byColumn.get(toColumn) ?? [];
  const at = Math.max(0, Math.min(Math.trunc(index), destination.length));
  destination.splice(at, 0, {...moving, column: toColumn});
  byColumn.set(toColumn, destination.map((task, position) => ({...task, position})));
  const result: TaskboardTask[] = [];
  for (const [column, list] of byColumn) {
    for (const task of list) result.push({...task, column});
  }
  return result;
}

export function assigneeName(agents: readonly TaskboardAgent[], id: string | null) {
  if (!id) return "Unassigned";
  return agents.find(agent => agent.id === id)?.display_name ?? id;
}

export function parseLabels(value: string): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const raw of value.split(",")) {
    const label = raw.trim().slice(0, 32);
    if (label && !seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
    if (labels.length >= 8) break;
  }
  return labels;
}

export function isOverdue(dueDate: string | null, today = new Date()): boolean {
  if (!dueDate) return false;
  const local = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  return dueDate < local;
}

/**
 * Insertion index when dropping a dragged card onto another card's position.
 * Within one column, dropping downward onto a later card adjusts for the
 * dragged card's removal so it lands before the target instead of after it.
 */
export function dropOnCardIndex(tasks: readonly TaskboardTask[], draggedId: string, targetId: string): number {
  const target = tasks.find(task => task.id === targetId);
  if (!target) return 0;
  const list = sortTasks(tasks.filter(task => task.column === target.column));
  const targetIndex = list.findIndex(task => task.id === targetId);
  const dragged = tasks.find(task => task.id === draggedId);
  const draggedIndex = dragged && dragged.column === target.column
    ? list.findIndex(task => task.id === draggedId) : -1;
  if (targetIndex < 0) return 0;
  if (draggedIndex >= 0 && draggedIndex < targetIndex) return Math.max(0, targetIndex - 1);
  return targetIndex;
}

export function asTaskboardPayload(data: unknown): TaskboardPayload | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (!Array.isArray(record.columns) || !Array.isArray(record.tasks) || !Array.isArray(record.agents)) {
    return null;
  }
  return record as unknown as TaskboardPayload;
}
