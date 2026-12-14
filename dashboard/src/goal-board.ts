/**
 * Goal board contracts and pure logic.
 *
 * A goal is an operator-owned objective that compiles into a canonical task DAG.
 * The board is read-only: create/revise/tick/propose stay on their own endpoints.
 *
 * Five states are reported by the server and rendered verbatim — never inferred:
 * `draft` (no plan yet), `active`, `blocked` (a canonical hold), `completed`, and
 * `failed` (a recorded escalation). `ready` and `held` are *counts of tasks in that
 * state right now*, not progress toward completion: a goal with 3 ready and 0
 * completed is not "0% done".
 *
 * A hold is the interesting case: it means unknown in-flight work blocks
 * orchestration. Silence and a stale heartbeat are not quiescence, so the board
 * shows the hold rather than assuming the work died.
 */

export type GoalState = "draft" | "active" | "blocked" | "completed" | "failed";

export type GoalTaskBrief = {
  id: string;
  title: string | null;
  status: string;
  dispatchable: boolean;
  dependencies_met: boolean;
  assigned_agent_id: string | null;
  run_id: string | null;
};

export type GoalHold = {
  reason?: string;
  task_ids?: string[];
  at?: string;
  by?: string;
} | null;

export type GoalRow = {
  id: string;
  title: string | null;
  statement: string | null;
  state: GoalState;
  plan_id: string | null;
  plan_revision: number | null;
  /** Canonical resource revision: the `expected_revision` a revise accepts. */
  revision: number | null;
  epoch: number | null;
  hold: GoalHold;
  task_count: number;
  tasks_by_status: Record<string, number>;
  ready: number;
  held: number;
  decomposition: string | null;
  revision_count: number;
  tasks: GoalTaskBrief[];
  created_by_agent: string | null;
  created_at: string | null;
};

export type GoalBoard = {
  project_id: string;
  goals: GoalRow[];
  goal_count: number;
  counts: {
    total: number;
    by_state: Partial<Record<GoalState, number>>;
    ready_tasks: number;
    held_tasks: number;
  };
  limits: {goals: number; scan: number; tasks_sampled: number};
  truncated: boolean;
  snapshot_cursor?: string;
};

export const GOAL_STATES: GoalState[] = ["blocked", "failed", "active", "draft", "completed"];

export const STATE_LABEL: Record<GoalState, string> = {
  blocked: "Blocked", failed: "Failed", active: "Active",
  draft: "Draft", completed: "Complete",
};

export type GoalFilter = "all" | "attention" | "active" | "completed";

/** Which states each filter admits; `attention` is blocked plus failed. */
const FILTER_STATES: Record<GoalFilter, GoalState[] | null> = {
  all: null,
  attention: ["blocked", "failed"],
  active: ["active", "draft"],
  completed: ["completed"],
};

export function filterGoals(goals: readonly GoalRow[], filter: GoalFilter): GoalRow[] {
  const states = FILTER_STATES[filter];
  if (!states) return [...goals];
  return goals.filter(goal => states.includes(goal.state));
}

/** Stable ordering: needs-attention first, then active, then the rest, newest last. */
const ORDER: Record<GoalState, number> = {
  blocked: 0, failed: 1, active: 2, draft: 3, completed: 4,
};

export function sortGoals(goals: readonly GoalRow[]): GoalRow[] {
  return [...goals].sort((a, b) => (ORDER[a.state] - ORDER[b.state]) ||
    String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));
}

/** Counts for the header chips, derived from the same filter the list uses. */
export function stateCounts(goals: readonly GoalRow[]): {id: GoalFilter; label: string;
  count: number}[] {
  const attention = goals.filter(goal => goal.state === "blocked" || goal.state === "failed").length;
  return [
    {id: "all", label: "All", count: goals.length},
    {id: "attention", label: "Needs attention", count: attention},
    {id: "active", label: "In progress",
      count: goals.filter(goal => goal.state === "active" || goal.state === "draft").length},
    {id: "completed", label: "Complete",
      count: goals.filter(goal => goal.state === "completed").length},
  ];
}

/**
 * One line of honest task summary. Counts come from the canonical status map; a
 * goal with no tasks says so instead of showing "0 of 0 complete".
 */
export function taskSummary(goal: GoalRow): string {
  if (goal.task_count === 0) return "No plan tasks yet";
  const parts = Object.entries(goal.tasks_by_status)
    .sort((a, b) => b[1] - a[1])
    .map(([status, count]) => `${count} ${status}`);
  return `${goal.task_count} task${goal.task_count === 1 ? "" : "s"} · ${parts.join(", ")}`;
}

/**
 * Why a goal is held, in operator terms. A hold is a canonical fact, so the text
 * never speculates about the agents; it names the reason and how many tasks are
 * implicated.
 */
export function holdLabel(goal: GoalRow): string | null {
  if (!goal.hold) return null;
  const count = goal.hold.task_ids?.length ?? 0;
  const reason = goal.hold.reason === "unknown_active_executions"
    ? "Unknown in-flight work"
    : goal.hold.reason?.replace(/_/g, " ") ?? "Hold";
  return `${reason}${count ? ` · ${count} task${count === 1 ? "" : "s"}` : ""}`;
}

/** Ready/held are live counts, not progress. Keep the wording that makes that clear. */
export function readinessLabel(goal: GoalRow): string {
  if (goal.held > 0) return `${goal.held} held`;
  if (goal.ready > 0) return `${goal.ready} ready to dispatch`;
  if (goal.state === "completed") return "All tasks complete";
  return "Nothing dispatchable now";
}
