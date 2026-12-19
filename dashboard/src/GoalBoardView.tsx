import {Decisions} from "./Decisions";
import {GoalPlanProposal} from "./GoalPlanProposal";
/**
 * Goal board: an authorized, read-only view of operator-owned objectives.
 *
 * The board never creates or mutates goals — create/revise/tick/propose stay on
 * their canonical endpoints, invoked elsewhere. It reads one bounded aggregate and
 * renders five canonical states, the ready/held split, and the plan's task status
 * counts. It polls nothing: a parent snapshot invalidation is the only refresh.
 *
 * A goal the server could not fully re-authorize is absent from the payload. The
 * board therefore never shows a row whose state was computed from evidence the
 * viewer cannot see; absence is reported as absence, not as "no goals".
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {ArrowUpRight, Flag, RefreshCw, TriangleAlert} from "lucide-react";
import {api, ApiError} from "./api";
import {AgentIdentity} from "./AgentIdentity";
import {NewGoalForm} from "./QuickCreate";
import {
  filterGoals, holdLabel, readinessLabel, sortGoals, stateCounts, taskSummary,
  STATE_LABEL, type GoalBoard, type GoalFilter,
} from "./goal-board";
import "./goal-board.css";
import "./primitives.css";

export type GoalBoardViewProps = {
  project: string;
  role: string;
  refreshVersion?: number;
  permissionKey?: string;
  onError?: (message: string) => void;
  /** Roster for resolving assigned agent display names. */
  agents?: {id: string; display_name: string; base_color_token?: string; effective_role?: string}[];
  /** Open the owning agent, when the board knows one. */
  onOpenAgent?: (id: string) => void;
  /** Open the first task of a goal in Tasks & runs. */
  onOpenTask?: (taskId: string) => void;
  /** The shell owns the only Refresh control for the goals tab. */
  hideRefresh?: boolean;
  /** Called after each successful board read, for the shell's updated timestamp. */
  onLoaded?: () => void;
};

function asBoard(data: unknown): GoalBoard | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (!Array.isArray(record.goals)) return null;
  return record as unknown as GoalBoard;
}

const GOAL_TONE: Record<string, string> = {blocked: "chip--warn", failed: "chip--danger",
  active: "chip--accent", completed: "chip--ok"};

export function GoalBoardView({project, role, refreshVersion = 0, permissionKey = "",
  onError, agents = [], onOpenAgent, onOpenTask, hideRefresh = false, onLoaded}: GoalBoardViewProps) {
  const [board, setBoard] = useState<GoalBoard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<GoalFilter>("all");
  const [selected, setSelected] = useState<string | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    const ticket = ++generation.current;
    setLoading(true);
    try {
      const data = await api<unknown>(
        `projects/${encodeURIComponent(project)}/goal-board`, "GET", undefined,
        undefined, undefined, {signal});
      if (!mounted.current || ticket !== generation.current) return;
      const next = asBoard(data);
      if (!next) {
        // A malformed payload is a failed read, never an empty board.
        setBoard(null);
        setError("The goal board response was not understood.");
        return;
      }
      setBoard(next);
      setError("");
      onLoadedRef.current?.();
    } catch (cause) {
      if (!mounted.current || ticket !== generation.current) return;
      // Never leave a previous scope's goals on screen after a failed read.
      setBoard(null);
      setSelected(null);
      const message = cause instanceof ApiError ? cause.message : String(cause);
      setError(message);
    } finally {
      if (mounted.current && ticket === generation.current) setLoading(false);
    }
  }, [project]);

  // Scope changes drop every goal before the new read lands.
  useEffect(() => {
    setBoard(null);
    setSelected(null);
    setFilter("all");
    void load();
  }, [load, permissionKey, refreshVersion]);

  const goals = useMemo(() => sortGoals(board?.goals ?? []), [board]);
  const counts = useMemo(() => stateCounts(goals), [goals]);
  const visible = useMemo(() => filterGoals(goals, filter), [goals, filter]);
  const current = visible.find(goal => goal.id === selected) ?? null;

  /** A created goal: reload, clear any filter that would hide it, then select. */
  const openCreatedGoal = useCallback(async (goalId: string) => {
    setFilter("all");
    await load();
    if (mounted.current) setSelected(goalId);
  }, [load]);

  return <section className="goal-board" data-testid="goal-board" data-project={project}
    data-role={role} aria-busy={loading} aria-label="Goal board">
    <header className="surface-head goal-head">
      <div className="surface-head-text goal-head-text">
        <h2><Flag className="ui-icon" aria-hidden="true"/>Goals
          {board && <span className="surface-count count-pill" data-testid="goal-total"
            title="Goals in this window">{goals.length}</span>}</h2>
        <p className="surface-head-note goal-note">
          Objectives and their derived plan state. Create a goal here; revisions, ticks and dispatch
          happen where the work is run.
        </p>
      </div>
      <div className="surface-head-actions goal-head-actions">
        <NewGoalForm project={project} onCreated={id => void openCreatedGoal(id)}
          onError={onError} disabled={loading} label="New goal"/>
        {!hideRefresh && <button type="button" className="outline-button" disabled={loading}
          onClick={() => void load()}><RefreshCw className="ui-icon" aria-hidden="true"/>Refresh</button>}
      </div>
    </header>

    {error && <p className="goal-error" role="alert" data-testid="goal-error">{error}</p>}

    <div className="goal-chips" role="group" aria-label="Filter goals"
      data-testid="goal-counts">
      {counts.map(chip => <button key={chip.id} type="button"
        className={filter === chip.id ? "selected" : ""} aria-pressed={filter === chip.id}
        onClick={() => setFilter(chip.id)}>{chip.label}
        <span className="goal-chip-count">{chip.count}</span></button>)}
    </div>

    {board && board.truncated &&
      <span className="goal-truncated" data-testid="goal-truncated">
        Showing the first {board.limits.goals} goals; the project has more.</span>}

    {/* The detail sits beside the list on a wide window: opening a goal should not push the
        reader to the bottom of a long page. */}
    <div className="goal-body" data-open={current ? "true" : "false"}>
      <div className="goal-main">
        {loading && goals.length === 0
          ? <p className="goal-note" role="status">Loading goals…</p>
          : visible.length === 0
            ? <div className="goal-empty" data-testid="goal-empty">
                <Flag className="empty-icon" aria-hidden="true"/>
                <p>{board && board.goal_count > 0
                  ? "No goals match this filter."
                  : "No goals have been defined for this project yet."}</p>
                <small>{board && board.goal_count > 0
                  ? "Switch the filter to see the rest of the board."
                  : "A goal names an outcome; its plan state follows the tasks underneath it."}</small>
              </div>
            : <ul className="goal-list" data-testid="goal-list">
                {visible.map(goal => {
                  const hold = holdLabel(goal);
                  return <li key={goal.id} className="goal-card" data-testid="goal-row"
                    data-goal={goal.id} data-state={goal.state}
                    data-selected={goal.id === selected ? "true" : "false"}>
                    <button type="button" className="goal-card-main"
                      onClick={() => setSelected(goal.id === selected ? null : goal.id)}>
                      <span className={`goal-state chip ${GOAL_TONE[goal.state] ?? ""}`} data-state={goal.state}>
                        {STATE_LABEL[goal.state]}</span>
                      <span className="goal-title">{goal.title ?? "Untitled goal"}</span>
                      <span className="goal-meta">
                        {taskSummary(goal)}
                        {goal.plan_revision != null && ` · plan r${goal.plan_revision}`}
                        {goal.epoch != null && ` · epoch ${goal.epoch}`}
                      </span>
                      <span className="goal-readiness">{readinessLabel(goal)}</span>
                    </button>
                    {hold && <p className="goal-hold" data-testid="goal-hold">
                      <TriangleAlert className="ui-icon" aria-hidden="true"/>{hold}</p>}
                  </li>;
                })}
              </ul>}
      </div>

      {current && <aside className="goal-detail" data-testid="goal-detail" data-goal={current.id}>
        <header>
          {role==="admin" && current.revision!=null && <Decisions project={project} source={{kind:"goal",id:current.id,revision:current.revision}}/>}
          <h3>{current.title ?? "Untitled goal"}</h3>
          <button type="button" onClick={() => setSelected(null)} aria-label="Close goal detail">×</button>
        </header>
        {role === "admin" && <GoalPlanProposal project={project}
          goal={{id: current.id, title: current.title ?? "", revision: current.revision,
            epoch: current.epoch, statement: current.statement}}
          role={role} onChanged={() => void load()}/>}
        <dl className="goal-facts">
          <div><dt>State</dt><dd>{STATE_LABEL[current.state]}</dd></div>
          <div><dt>Plan</dt><dd>{current.plan_id ?? "none yet"}</dd></div>
          <div><dt>Revisions</dt><dd>{current.revision_count}</dd></div>
          <div><dt>Decomposition</dt><dd>{current.decomposition ?? "unknown"}</dd></div>
        </dl>
        <p className="goal-statement">{current.statement ?? ""}</p>
        <h4>Tasks ({current.tasks.length} shown of {current.task_count})</h4>
        {current.tasks.length === 0
          ? <p className="goal-note">No plan tasks yet.</p>
          : <ul className="goal-tasks">
              {current.tasks.map(task => <li key={task.id} data-status={task.status}>
                <button type="button" className="goal-task-link"
                  onClick={() => onOpenTask?.(task.id)}>{task.title ?? task.id}</button>
                <span>{task.status}</span>
                {task.assigned_agent_id && <small>
                  <button type="button" className="goal-link"
                    onClick={() => onOpenAgent?.(task.assigned_agent_id!)}>
                    <AgentIdentity agent={agents.find(a => a.id === task.assigned_agent_id)} fallback="Assigned agent"/>
                  </button></small>}
              </li>)}
            </ul>}
        {current.task_count > current.tasks.length &&
          <p className="goal-note">The board samples {current.tasks.length} tasks; open
            Tasks &amp; runs for the full plan.</p>}
        <p className="goal-note"><ArrowUpRight className="ui-icon" aria-hidden="true"/>
          Ready and held are counts of tasks in that state now — not progress toward
          completion, and never evidence that an agent is working.</p>
      </aside>}
    </div>
    {selected && !current && <p className="goal-note" data-testid="goal-selection-lost">
      That goal is no longer in the current view.</p>}
  </section>;
}
