// Types and pure logic for the task/run workspace. Nothing here performs I/O;
// every function is deterministic so the component and the tests share one
// source of truth. Progress and completion are NEVER inferred from the
// presence of executions, history, or assignments -- only the canonical
// task.status (and explicitly labelled agent self-reports) are displayed.

export interface WorkspaceAgent {
  id: string;
  display_name: string;
  base_color_token?: string;
  effective_role?: string;
}

export interface SchedulingView {
  state: string;
  attempts: number;
  dispatches: number;
  reassignments: number;
  assigned_agent_id: string | null;
  escalated: boolean;
  escalation: {reason?: string; detail?: string; at?: string; agent_id?: string | null} | null;
  retry_after: number | null;
  last_outcome: {outcome?: string; summary?: string; at?: string} | null;
  last_reconcile: {action?: string; reason?: string; at?: string; by?: string} | null;
  attempt_history_count: number;
}

export interface ExecutionSummary {
  id: string | null;
  run_id: string | null;
  agent_id: string | null;
  started_at: number | null;
  progress: number | null;
  progress_basis: string;
  checkpoint?: {id: string | null; summary?: string; evidence_unavailable: boolean};
}

export interface BlockedView {
  readiness: string;
  readiness_scope: string;
  blocker_count: number;
  blockers: {code?: string; action?: string; source?: string; message?: string}[];
  suggested_actions: string[];
  authority: string;
}

export interface WorkspaceTask {
  id: string;
  revision: number;
  title: string;
  status: string;
  created_at: string | null;
  priority: number;
  max_attempts: number;
  required_capabilities: string[];
  plan_id: string | null;
  plan_key: string | null;
  plan_order: number;
  depends_on: string[];
  external_dependency_ids: string[];
  scheduling: SchedulingView;
  execution: ExecutionSummary | null;
  execution_history_count: number;
  latest_execution: ExecutionSummary | null;
  blocked?: BlockedView | null;
}

export interface WorkspacePlan {
  id: string;
  revision: number;
  title: string;
  task_ids: string[];
  task_count: number;
}

export interface BlockedRequestView {
  id: string;
  task_id: string;
  state: string;
  action?: string;
  note?: string;
  close_note?: string | null;
  created_at?: string;
  closed_at?: string | null;
  [key: string]: unknown;
}

export interface WorkspaceCounts {
  total: number;
  by_status: Record<string, number>;
  truncated: boolean;
}

export interface WorkspacePage {
  project_id: string;
  snapshot_cursor: string;
  tasks: WorkspaceTask[];
  task_count: number;
  tasks_has_more: boolean;
  next_offset: number | null;
  counts: WorkspaceCounts;
  plans: WorkspacePlan[];
  plans_truncated: boolean;
  blocked_requests: BlockedRequestView[] | null;
}

export interface HistoryEntry {
  kind: "execution" | "attempt";
  at?: string | number;
  started_at?: string | number;
  [key: string]: unknown;
}

export interface TaskHistoryPage {
  task_id: string;
  revision: number;
  /** Checked snapshot binding for this page; required on follow-up pages. */
  snapshot_cursor: string;
  entries: HistoryEntry[];
  count: number;
  total: number;
  has_more: boolean;
  next_offset: number | null;
  basis: string;
}

// ---- status semantics ------------------------------------------------------

export const TERMINAL_STATUSES = new Set(["completed", "cancelled"]);

/** Display order for statuses; unknown statuses sort after known ones. */
const STATUS_ORDER = ["failed", "running", "paused", "queued", "completed", "cancelled"];

export function isTerminal(status: string): boolean {
  return TERMINAL_STATUSES.has(status);
}

// ---- pure derivations ------------------------------------------------------

/** Canonical actions exist only for non-terminal tasks and operator roles. */
export function canReconcile(task: WorkspaceTask, role: string): boolean {
  return (role === "admin" || role === "human") && !isTerminal(task.status);
}

/** Handoff additionally requires a current execution (canonical requirement). */
export function canHandoff(task: WorkspaceTask, role: string): boolean {
  return canReconcile(task, role) && task.execution !== null;
}

export function sortTasks(tasks: WorkspaceTask[]): WorkspaceTask[] {
  return [...tasks].sort((a, b) => {
    const orderA = STATUS_ORDER.indexOf(a.status);
    const orderB = STATUS_ORDER.indexOf(b.status);
    const rankA = orderA === -1 ? STATUS_ORDER.length : orderA;
    const rankB = orderB === -1 ? STATUS_ORDER.length : orderB;
    if (rankA !== rankB) return rankA - rankB;
    if (a.priority !== b.priority) return b.priority - a.priority;
    return (a.created_at ?? "").localeCompare(b.created_at ?? "");
  });
}

export function filterTasks(tasks: WorkspaceTask[], query: string, status: string): WorkspaceTask[] {
  const needle = query.trim().toLowerCase();
  return tasks.filter(task => {
    if (status && task.status !== status) return false;
    if (!needle) return true;
    return task.title.toLowerCase().includes(needle) || task.id.toLowerCase().includes(needle);
  });
}

// ---- ledger sorting and display derivations ---------------------------------

export const TASK_SORT_COLUMNS: ReadonlyArray<{key: TaskSortKey; label: string}> = [
  {key: "title", label: "Task"},
  {key: "status", label: "Status"},
  {key: "priority", label: "Priority"},
  {key: "assignee", label: "Assignee"},
  {key: "plan", label: "Plan"},
  {key: "blockers", label: "Blockers"},
];

export type TaskSortKey = "title" | "status" | "priority" | "assignee" | "plan" | "blockers";

/** Counts band display order; unknown server statuses follow after these. */
export const TASK_STATUS_DISPLAY_ORDER = [
  "completed", "failed", "queued", "running", "paused", "cancelled",
] as const;

export function orderedStatuses(byStatus: Record<string, number>): string[] {
  const seen = new Set(Object.keys(byStatus));
  const ordered: string[] = [];
  for (const status of TASK_STATUS_DISPLAY_ORDER) {
    if (seen.delete(status)) ordered.push(status);
  }
  return [...ordered, ...[...seen].sort()];
}

export function assigneeLabel(task: WorkspaceTask, agents: WorkspaceAgent[] | undefined): {
  label: string;
  assigned: boolean;
} {
  const id = task.scheduling.assigned_agent_id ?? task.execution?.agent_id ?? null;
  const name = agentName(agents, id);
  if (name) return {label: name, assigned: true};
  if (task.status === "completed" || task.status === "failed" || task.status === "cancelled") {
    return {label: "no current execution", assigned: false};
  }
  return {label: "unassigned", assigned: false};
}

/** Plan title plus optional plan key, or null when the task has no plan. */
export function planLabel(task: WorkspaceTask, plans: WorkspacePlan[]): string | null {
  if (!task.plan_id) return null;
  const title = planTitle(task, plans) ?? "Plan";
  return task.plan_key ? `${title} · ${task.plan_key}` : title;
}

export function blockerCount(task: WorkspaceTask): number {
  return task.blocked?.blocker_count ?? 0;
}

/** Default direction when a column is first chosen, matching the console. */
export function initialSortDirection(key: TaskSortKey): 1 | -1 {
  return key === "priority" || key === "blockers" ? -1 : 1;
}

export function sortLabel(key: TaskSortKey, direction: number): string {
  if (key === "status") return "status, " + (direction > 0 ? "failed first" : "completed first");
  if (key === "title") return "title " + (direction > 0 ? "A to Z" : "Z to A");
  if (key === "priority") return "priority " + (direction > 0 ? "low to high" : "high to low");
  if (key === "blockers") return "blockers " + (direction > 0 ? "fewest first" : "most first");
  return key + (direction > 0 ? " ascending" : " descending");
}

function statusSort(a: WorkspaceTask, b: WorkspaceTask): number {
  const rank = (status: string) => {
    const index = STATUS_ORDER.indexOf(status);
    return index === -1 ? STATUS_ORDER.length : index;
  };
  return (rank(a.status) - rank(b.status))
    || (b.priority - a.priority)
    || a.title.localeCompare(b.title);
}

/**
 * Ledger sort comparator. Every column falls back to canonical status order so
 * ties stay deterministic and failed rows remain easy to find.
 */
export function sortWorkspaceTasks(
  tasks: WorkspaceTask[],
  key: TaskSortKey,
  direction: number,
  agents: WorkspaceAgent[] | undefined,
  plans: WorkspacePlan[],
): WorkspaceTask[] {
  const compare = (a: WorkspaceTask, b: WorkspaceTask): number => {
    switch (key) {
      case "title":
        return a.title.localeCompare(b.title) || statusSort(a, b);
      case "status":
        return statusSort(a, b);
      case "priority":
        return (a.priority - b.priority) || statusSort(a, b);
      case "assignee":
        return assigneeLabel(a, agents).label.localeCompare(assigneeLabel(b, agents).label)
          || statusSort(a, b);
      case "plan":
        return (planLabel(a, plans) ?? "").localeCompare(planLabel(b, plans) ?? "")
          || statusSort(a, b);
      case "blockers":
        return (blockerCount(a) - blockerCount(b)) || statusSort(a, b);
      default:
        return statusSort(a, b);
    }
  };
  return [...tasks].sort((a, b) => direction * compare(a, b));
}

/**
 * Visible unresolved dependencies. The server already dropped dependencies
 * the caller may not read, so this never reveals hidden task IDs; a
 * dependency missing from the visible page is treated as unresolved only
 * when it is listed but absent (e.g. on another page) -- never guessed.
 */
export function unmetDependencies(task: WorkspaceTask, byId: Map<string, WorkspaceTask>): {
  visible: WorkspaceTask[];
  unresolved: number;
} {
  const ids = [...task.depends_on, ...task.external_dependency_ids];
  const visible: WorkspaceTask[] = [];
  let unresolved = 0;
  for (const id of new Set(ids)) {
    const dependency = byId.get(id);
    if (dependency) {
      visible.push(dependency);
      if (dependency.status !== "completed") unresolved += 1;
    } else {
      unresolved += 1; // Listed dependency outside the current page: not known-met.
    }
  }
  return {visible, unresolved};
}

export function planTitle(task: WorkspaceTask, plans: WorkspacePlan[]): string | null {
  if (!task.plan_id) return null;
  return plans.find(plan => plan.id === task.plan_id)?.title ?? null;
}

/** Explicit status label; progress is attributed to the self-report, never implied. */
export function progressLabel(task: WorkspaceTask): string {
  if (task.status === "running" && task.execution && task.execution.progress !== null) {
    return `Running -- ${task.execution.progress}% self-reported`;
  }
  return task.status.charAt(0).toUpperCase() + task.status.slice(1);
}

export function agentName(agents: WorkspaceAgent[] | undefined, id: string | null): string | null {
  if (!id) return null;
  return agents?.find(agent => agent.id === id)?.display_name ?? id;
}

/** Stable frozen mutation payloads; created once per explicit user action. */
export function freezePayload<T extends Record<string, unknown>>(payload: T): Readonly<T> {
  return Object.freeze({...payload});
}

export function historyEntryKey(entry: HistoryEntry, index: number): string {
  return `${entry.kind}:${String(entry.id ?? entry.execution_id ?? index)}:${String(entry.at ?? entry.started_at ?? "")}`;
}

export function describeHistoryEntry(entry: HistoryEntry): string {
  if (entry.kind === "attempt") {
    const outcome = typeof entry.outcome === "string" ? entry.outcome : "recorded";
    const summary = typeof entry.summary === "string" ? entry.summary : "";
    return `Attempt ${outcome}${summary ? ` -- ${summary}` : ""}`;
  }
  const progress = typeof entry.progress === "number" ? ` (${entry.progress}% self-reported)` : "";
  const summary = typeof entry.summary === "string" ? entry.summary
    : typeof entry.outcome === "string" ? entry.outcome : "Execution record";
  return `${summary}${progress}`;
}

// ---- blocked-task resolution requests (filing) -------------------------------

/** Allowlisted corrective-action codes. The server refuses anything else. */
export const REQUEST_ACTIONS = [
  "artifact_needed", "budget_review", "dependency_review",
  "permission_review", "recovery_review", "operator_attention",
] as const;

export const REQUEST_NOTE_MAX = 1024;

export const REQUEST_ACTION_LABEL: Record<string, string> = {
  artifact_needed: "Artifact needed",
  budget_review: "Budget review",
  dependency_review: "Dependency review",
  permission_review: "Permission review",
  recovery_review: "Recovery review",
  operator_attention: "Operator attention",
};

/**
 * The workspace page reports `blocked_requests: null` when the operator policy
 * disables durable requests (the server then publishes no route at all). That is
 * the only capability signal the view gets, so the affordance is gated on it
 * rather than on a guessed default that would 404.
 */
export function canFileRequest(page: WorkspacePage | null): boolean {
  return Boolean(page && Array.isArray(page.blocked_requests));
}

/**
 * Exact body for `POST /projects/{id}/blocked-tasks:request`.
 *
 * The frozen candidate binding is all-or-nothing: the model refuses an agent
 * without its run, so a half-known execution binds nothing rather than inventing
 * the missing half. A binding is not authority; the server re-authorizes it.
 */
export function blockedRequestPayload(task: WorkspaceTask, action: string,
  note: string): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    task_id: task.id,
    expected_task_revision: task.revision,
    action,
  };
  const trimmed = note.trim().slice(0, REQUEST_NOTE_MAX);
  if (trimmed) payload.note = trimmed;
  const runId = task.execution?.run_id ?? null;
  const agentId = task.execution?.agent_id ?? null;
  if (runId && agentId) { payload.run_id = runId; payload.agent_id = agentId; }
  return payload;
}

/** Human-readable action label; an unknown code is shown verbatim, not guessed. */
export function requestActionLabel(action: string): string {
  return REQUEST_ACTION_LABEL[action] ?? action;
}
