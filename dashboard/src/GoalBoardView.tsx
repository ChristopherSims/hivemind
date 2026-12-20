/**
 * Goal board: an authorized, read-only view of operator-owned objectives.
 *
 * The board never creates or mutates goals outside the canonical create
 * endpoint. It reads one bounded aggregate and renders the five canonical
 * states as a state station rail beside a soft goal card stack. Revisions,
 * ticks and dispatch stay on their canonical endpoints.
 *
 * Completion percentages are task-count completion derived from real plan task
 * counts. They are never agent progress, never an estimate, and never reported
 * as 0% when a goal has no plan tasks yet.
 *
 * A goal the server could not fully re-authorize is absent from the payload. The
 * board therefore never shows a row whose state was computed from evidence the
 * viewer cannot see; absence is reported as absence, not as "no goals".
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {ArrowUpRight, Flag, Info, Plus, RefreshCw, Search, TriangleAlert, X} from "lucide-react";
import {api, ApiError} from "./api";
import {AgentIdentity} from "./AgentIdentity";
import {Decisions} from "./Decisions";
import {GoalPlanProposal} from "./GoalPlanProposal";
import {
  filterGoals, goalBarTone, goalCompletion, holdLabel, matchesGoalQuery,
  overallCompletion, readinessLabel, sortGoals, stateCounts, stationCounts,
  taskSummary, STATE_LABEL,
  type GoalBoard, type GoalFilter, type GoalRow, type GoalState,
} from "./goal-board";
import {
  DESCRIPTION_MAX, STATEMENT_MAX, TITLE_MAX, classifyCreateFailure, failureCopy,
  goalPayload, mintKey, nextSubmission, retryable, validateGoalInput,
  type CreateFailure, type FrozenSubmission,
} from "./quick-create";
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

const TASK_STATUS_LABEL: Record<string, string> = {
  running: "Running", queued: "Queued", completed: "Completed",
  failed: "Failed", blocked: "Blocked", cancelled: "Cancelled",
};

const STATION_TONE: Record<GoalState, string> = {
  blocked: "stop", failed: "stop", active: "go", draft: "idle", completed: "complete",
};

function readyKind(goal: GoalRow): "held" | "go" | "done" | "idle" {
  if (goal.held > 0) return "held";
  if (goal.ready > 0) return "go";
  if (goal.state === "completed") return "done";
  return "idle";
}

function planMeta(goal: GoalRow): string {
  if (goal.plan_revision == null) return "no plan yet";
  return `plan r${goal.plan_revision}${goal.epoch != null ? ` · epoch ${goal.epoch}` : ""}`;
}

function goalsCountLabel(count: number): string {
  return `${count} goal${count === 1 ? "" : "s"}`;
}

function BarMarkup({goal}: {goal: GoalRow}) {
  const completion = goalCompletion(goal);
  const tone = goalBarTone(goal.state);
  return <>
    <span className={`bar-track goal-bar-track${completion.pct === null ? " track-idle" : ""}`}>
      {completion.pct !== null && <span className={`bar-fill goal-bar-fill goal-bar-fill--${tone}`}
        style={{width: `${completion.pct}%`}}/>}
    </span>
    <span className="bar-label goal-bar-label">{completion.label}</span>
  </>;
}

export function GoalBoardView({project, role, refreshVersion = 0, permissionKey = "",
  onError, agents = [], onOpenAgent, onOpenTask, hideRefresh = false, onLoaded}: GoalBoardViewProps) {
  const [board, setBoard] = useState<GoalBoard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<GoalFilter>("all");
  const [station, setStation] = useState<GoalState | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [createTitle, setCreateTitle] = useState("");
  const [createStatement, setCreateStatement] = useState("");
  const [createDescription, setCreateDescription] = useState("");
  const [createBusy, setCreateBusy] = useState(false);
  const [createFailure, setCreateFailure] = useState<CreateFailure | null>(null);

  const generation = useRef(0);
  const mounted = useRef(true);
  const onLoadedRef = useRef(onLoaded);
  const frozenCreate = useRef<FrozenSubmission | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  onLoadedRef.current = onLoaded;

  const isObserver = role === "observer";
  const isAdmin = role === "admin";

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (modalOpen) titleRef.current?.focus();
  }, [modalOpen]);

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
    setStation(null);
    setQuery("");
    frozenCreate.current = null;
    setCreateFailure(null);
    setModalOpen(false);
    void load();
  }, [load, permissionKey, refreshVersion]);

  const goals = useMemo(() => sortGoals(board?.goals ?? []), [board]);
  const counts = useMemo(() => stateCounts(goals), [goals]);
  const stations = useMemo(() => stationCounts(goals), [goals]);
  const overall = useMemo(() => overallCompletion(goals), [goals]);
  const visible = useMemo(() => filterGoals(goals, filter)
    .filter(goal => !station || goal.state === station)
    .filter(goal => matchesGoalQuery(goal, query)), [goals, filter, station, query]);
  const current = visible.find(goal => goal.id === selected) ?? null;

  /** A created goal: reload, clear any filter that would hide it, then select. */
  const openCreatedGoal = useCallback(async (goalId: string) => {
    setFilter("all");
    setStation(null);
    setQuery("");
    await load();
    if (mounted.current) setSelected(goalId);
  }, [load]);

  const openModal = useCallback(() => {
    if (isObserver || loading) return;
    setCreateFailure(null);
    setModalOpen(true);
  }, [isObserver, loading]);

  const closeModal = useCallback(() => {
    if (createBusy) return;
    setModalOpen(false);
    setCreateFailure(null);
  }, [createBusy]);

  useEffect(() => {
    if (!modalOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !createBusy) closeModal();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modalOpen, createBusy, closeModal]);

  const submitCreate = useCallback(async (event: React.FormEvent) => {
    event.preventDefault();
    if (createBusy || isObserver) return;
    setCreateFailure(null);
    const problem = validateGoalInput(createTitle, createStatement, createDescription);
    if (problem) {
      setCreateFailure({kind: "validation", message: problem});
      return;
    }
    const payload = goalPayload(project, createTitle, createStatement, createDescription);
    const submission = nextSubmission(frozenCreate.current, payload, mintKey);
    frozenCreate.current = submission;
    setCreateBusy(true);
    try {
      const created = await api<{id?: string}>("goals", "POST", submission.payload,
        undefined, submission.key);
      if (!mounted.current) return;
      frozenCreate.current = null;
      setModalOpen(false);
      setCreateTitle("");
      setCreateStatement("");
      setCreateDescription("");
      setCreateFailure(null);
      const id = typeof created?.id === "string" ? created.id : "";
      if (id) await openCreatedGoal(id);
      else await load();
    } catch (cause) {
      if (!mounted.current) return;
      const next = classifyCreateFailure(cause);
      // Definitive refusals create nothing, so the frozen key is released and a
      // corrected form is a new intent. Ambiguous outcomes keep payload + key.
      if (next.kind === "refused") frozenCreate.current = null;
      setCreateFailure(next);
      if (next.kind === "refused") onError?.(failureCopy(next));
    } finally {
      if (mounted.current) setCreateBusy(false);
    }
  }, [createBusy, isObserver, createTitle, createStatement, createDescription, project,
    openCreatedGoal, load, onError]);

  function resetFilters() {
    setFilter("all");
    setStation(null);
    setQuery("");
    requestAnimationFrame(() => document.getElementById("goal-tab-all")?.focus());
  }

  function selectFilter(next: GoalFilter) {
    setFilter(next);
    setStation(null);
  }

  function onTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    let nextIndex = index;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % counts.length;
    if (event.key === "ArrowLeft") nextIndex = (index - 1 + counts.length) % counts.length;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = counts.length - 1;
    const next = counts[nextIndex];
    selectFilter(next.id);
    requestAnimationFrame(() => document.getElementById(`goal-tab-${next.id}`)?.focus());
  }

  // Overall meter: same real task-count rule, and honest unavailable states.
  let overallPct: number | null = null;
  let overallPctText = "--";
  let overallTasksText = "No plan tasks yet";
  let overallAriaText = "No plan tasks yet";
  if (!board && loading) {
    overallTasksText = "Loading...";
    overallAriaText = "Loading task counts";
  } else if (!board && error) {
    overallTasksText = "Task counts unavailable";
    overallAriaText = "Task counts unavailable";
  } else if (board && goals.length === 0) {
    overallTasksText = "No goals yet";
    overallAriaText = "No goals yet";
  } else if (board) {
    overallPct = overall.pct;
    overallPctText = overall.pct === null ? "--" : `${overall.pct}%`;
    overallTasksText = overall.label;
    overallAriaText = overall.label;
  }

  const filterParts: string[] = [];
  if (station) filterParts.push(`Station: ${STATE_LABEL[station]}`);
  if (filter === "attention") filterParts.push("Needs attention");
  if (filter === "active") filterParts.push("In progress");
  if (filter === "completed") filterParts.push("Complete");
  if (query.trim()) filterParts.push(`search "${query.trim()}"`);
  const resultSummary = `Showing ${visible.length} of ${goals.length} goals` +
    (filterParts.length ? ` · ${filterParts.join(" · ")}` : "");
  const anyFilter = filter !== "all" || station !== null || query.trim().length > 0;

  return <section className="goal-board" data-testid="goal-board" data-project={project}
    data-role={role} aria-busy={loading} aria-label="Goal board">
    <header className="surface-head goal-head">
      <div className="surface-head-text goal-head-text">
        <h2><Flag className="ui-icon" aria-hidden="true"/>Goals
          {board && <span className="surface-count count-pill goal-total" data-testid="goal-total"
            title="Goals in this window">{goalsCountLabel(goals.length)}</span>}</h2>
        <p className="surface-head-note goal-note">
          Objectives and their derived plan state. Create a goal here; revisions, ticks and dispatch
          happen where the work is run.
        </p>
      </div>
      <div className="surface-head-actions goal-head-actions">
        <button type="button" className="goal-btn goal-btn--primary" data-testid="qc-open-goal"
          disabled={loading || isObserver} aria-disabled={loading || isObserver}
          onClick={openModal}>
          <Plus className="ui-icon" aria-hidden="true"/>New goal
        </button>
        {!hideRefresh && <button type="button" className="goal-btn" disabled={loading}
          onClick={() => void load()}><RefreshCw className="ui-icon" aria-hidden="true"/>Refresh</button>}
      </div>
    </header>

    <section className="goal-overall" aria-labelledby="goal-overall-label" data-testid="goal-overall">
      <div className="goal-overall-copy">
        <span className="goal-overall-label" id="goal-overall-label">Overall task completion</span>
        <span className="goal-overall-note">derived from task counts, not agent progress</span>
      </div>
      <div className="goal-overall-meter">
        <div className="goal-overall-track" role="progressbar" aria-label="Overall task completion"
          aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={overallPct ?? undefined} aria-valuetext={overallAriaText}>
          {overallPct !== null && <div className="goal-overall-fill" style={{width: `${overallPct}%`}}/>}
        </div>
      </div>
      <div className="goal-overall-figure">
        <span className="goal-overall-pct" data-testid="goal-overall-pct">{overallPctText}</span>
        <span className="goal-overall-tasks" data-testid="goal-overall-tasks">{overallTasksText}</span>
      </div>
    </section>

    {isObserver && <div className="goal-observer" role="status" data-testid="goal-observer">
      <Info className="ui-icon" aria-hidden="true"/>
      <span>Observer read-only. You can read goals and open goal details; creating a goal is disabled for observers.</span>
    </div>}

    {error && <p className="goal-error" role="alert" data-testid="goal-error">{error}</p>}

    <div className="goal-layout" data-open={current ? "true" : "false"} data-testid="goal-layout">
      <aside className="goal-stations" aria-label="State stations">
        <div className="goal-stations-card">
          <div className="goal-panel-head">
            <h3 className="goal-panel-title">State stations</h3>
            <span className="goal-panel-tag">goal states</span>
          </div>
          <p className="goal-panel-sub">Pick a station to filter the card stack. Pick it again to clear the station.</p>
          <div className="goal-station-list" role="group" aria-label="Filter by goal state"
            data-testid="goal-stations">
            {stations.map(item => {
              const pressed = station === item.id;
              const countText = board ? String(item.count) : "-";
              const label = `Station: ${item.label}, ${board
                ? goalsCountLabel(item.count) : "count unavailable"}`;
              return <button key={item.id} type="button"
                className={`goal-station goal-station--${STATION_TONE[item.id]}`}
                data-station={item.id} aria-pressed={pressed} aria-label={label}
                onClick={() => {
                  setStation(pressed ? null : item.id);
                  setFilter("all");
                }}>
                <span className="goal-station-mark" aria-hidden="true"/>
                <span className="goal-station-main">
                  <span className="goal-station-name">{item.label}</span>
                  <span className="goal-station-sep" aria-hidden="true">·</span>
                  <span className="goal-station-count">{countText}</span>
                </span>
              </button>;
            })}
          </div>
        </div>
        <p className="goal-rail-note">Board order is Blocked, Failed, Active, Draft, Complete.
          This board reads state; it does not move goals between stations.</p>
      </aside>

      <section className="goal-stack-panel" id="goal-board-main" aria-label="Goal stack">
        <div className="goal-filter-bar" data-testid="goal-filter-bar">
          <div className="goal-tabs" role="tablist" aria-label="Goal perspectives"
            data-testid="goal-counts">
            {counts.map((item, index) => {
              const active = filter === item.id;
              return <button key={item.id} type="button" role="tab" id={`goal-tab-${item.id}`}
                className="goal-tab" data-persp={item.id} aria-selected={active}
                aria-controls="goal-content" tabIndex={active ? 0 : -1}
                onClick={() => selectFilter(item.id)}
                onKeyDown={event => onTabKeyDown(event, index)}>
                {item.label} <span className="goal-tab-count">{board ? item.count : "-"}</span>
              </button>;
            })}
          </div>
          <div className="goal-search">
            <Search className="goal-search-ico" aria-hidden="true"/>
            <input ref={searchRef} className="goal-search-input" type="search"
              aria-label="Search goals" placeholder="Search goals..." autoComplete="off"
              spellCheck={false} value={query} onChange={event => setQuery(event.target.value)}/>
            {query && <button type="button" className="goal-clear-search" aria-label="Clear search"
              onClick={() => { setQuery(""); searchRef.current?.focus(); }}>
              <X className="ui-icon" aria-hidden="true"/>
            </button>}
          </div>
        </div>

        {board && <div className="goal-result-line">
          <span data-testid="goal-result-summary" aria-live="polite">{resultSummary}</span>
          {anyFilter && <button type="button" className="goal-link-btn" data-testid="goal-reset-filters"
            onClick={resetFilters}>Reset filters</button>}
        </div>}

        {board && board.truncated && <span className="goal-truncated" data-testid="goal-truncated">
          Showing the first {board.limits.goals} goals; the project has more.</span>}

        <div id="goal-content" className="goal-content" role="tabpanel"
          aria-labelledby={`goal-tab-${filter}`} aria-busy={loading} data-testid="goal-content">
          {loading && !board
            ? <div className="goal-state-block" role="status">
                <span className="goal-spinner" aria-hidden="true"/>
                <div>
                  <h3 className="goal-state-heading">Loading goals...</h3>
                  <p className="goal-state-text">Reading the goal board for this project.</p>
                </div>
              </div>
            : !board
              ? <div className="goal-state-block goal-state-block--error">
                  <span className="goal-state-ico" aria-hidden="true">
                    <TriangleAlert className="ui-icon"/></span>
                  <div>
                    <h3 className="goal-state-heading">The goal board could not be read.</h3>
                    <p className="goal-state-text">Retry the request, or reload the workspace.</p>
                    <div className="goal-empty-actions">
                      <button type="button" className="goal-btn" onClick={() => void load()}>Retry</button>
                    </div>
                  </div>
                </div>
              : visible.length === 0
                ? <div className="goal-empty" data-testid="goal-empty">
                    <Flag className="empty-icon" aria-hidden="true"/>
                    <p>{board.goal_count > 0
                      ? "No goals match this filter."
                      : "No goals have been defined for this project yet."}</p>
                    <small>{board.goal_count > 0
                      ? "Switch the filter to see the rest of the board."
                      : "A goal names an outcome; its plan state follows the tasks underneath it."}</small>
                    <div className="goal-empty-actions">
                      {board.goal_count > 0
                        ? <button type="button" className="goal-btn" onClick={resetFilters}>Show every goal</button>
                        : <button type="button" className="goal-btn goal-btn--primary"
                            disabled={loading || isObserver} onClick={openModal}>Create the first goal</button>}
                    </div>
                  </div>
                : <ul className="goal-list" data-testid="goal-list">
                    {visible.map(goal => {
                      const tone = goalBarTone(goal.state);
                      const hold = holdLabel(goal);
                      const selectedNow = goal.id === selected;
                      return <li key={goal.id}
                        className={`goal-card${selectedNow ? " is-selected" : ""}`}
                        data-testid="goal-row" data-goal={goal.id} data-state={goal.state}
                        data-selected={selectedNow ? "true" : "false"}>
                        <div className="goal-card-head">
                          <span className={`goal-state-chip goal-chip--${STATION_TONE[goal.state]}`}
                            data-state={goal.state}>{STATE_LABEL[goal.state]}</span>
                          <span className="goal-card-meta">{planMeta(goal)}</span>
                        </div>
                        <h3 className="goal-card-title">
                          <button type="button" className="goal-card-main"
                            onClick={() => setSelected(selectedNow ? null : goal.id)}>
                            {goal.title ?? "Untitled goal"}
                          </button>
                        </h3>
                        <p className="goal-card-tasks">{taskSummary(goal)}</p>
                        <div className="goal-ready-row">
                          <span className={`goal-ready-pill goal-ready-pill--${readyKind(goal)}`}>
                            {readinessLabel(goal)}
                          </span>
                          {hold && <span className="goal-hold-chip" data-testid="goal-hold">
                            <TriangleAlert className="ui-icon" aria-hidden="true"/>{hold}</span>}
                        </div>
                        <button type="button" className="status-bar goal-status-bar"
                          data-testid="goal-status-bar" data-bar-goal={goal.id}
                          data-bar-tone={tone} data-state={goal.state}
                          aria-label={`Open goal details: ${goal.title ?? "Untitled goal"}`}
                          onClick={() => setSelected(goal.id)}>
                          <BarMarkup goal={goal}/>
                        </button>
                      </li>;
                    })}
                  </ul>}
        </div>
      </section>

      {current && <aside className="goal-detail" data-testid="goal-detail" data-goal={current.id}>
        <header className="goal-detail-head">
          <div className="goal-detail-head-copy">
            <h3 className="goal-detail-heading" id="goal-detail-title">Goal details</h3>
            <p className="goal-detail-kicker">Read-only · task-count completion</p>
          </div>
          <button type="button" className="goal-close-detail" aria-label="Close goal detail"
            onClick={() => setSelected(null)}>
            <X className="ui-icon" aria-hidden="true"/><span>Close goal detail</span>
          </button>
        </header>
        <div className="goal-detail-scroll">
          <section className="goal-soft-card goal-detail-summary" aria-label="Goal summary">
            <div className="goal-summary-top">
              <span className={`goal-state-chip goal-chip--${STATION_TONE[current.state]}`}>
                {STATE_LABEL[current.state]}</span>
              <span className="goal-summary-tag">task-count completion</span>
            </div>
            <h4 className="goal-detail-title">{current.title ?? "Untitled goal"}</h4>
            <div className="goal-detail-bar">
              <BarMarkup goal={current}/>
            </div>
            <div className="goal-ready-row">
              <span className={`goal-ready-pill goal-ready-pill--${readyKind(current)}`}>
                {readinessLabel(current)}</span>
              {holdLabel(current) && <span className="goal-hold-chip">
                <TriangleAlert className="ui-icon" aria-hidden="true"/>{holdLabel(current)}</span>}
            </div>
          </section>

          {isAdmin && current.revision != null &&
            <Decisions project={project} source={{kind: "goal", id: current.id, revision: current.revision}}/>}
          {isAdmin && <GoalPlanProposal project={project}
            goal={{id: current.id, title: current.title ?? "", revision: current.revision,
              epoch: current.epoch, statement: current.statement}}
            role={role} onChanged={() => void load()}/>}

          <section className="goal-soft-card" aria-label="Plan facts">
            <h4 className="goal-soft-h">Plan facts</h4>
            <dl className="goal-facts">
              <div><dt>State</dt><dd>{STATE_LABEL[current.state]}</dd></div>
              <div><dt>Plan</dt><dd>{current.plan_id ?? "none yet"}</dd></div>
              <div><dt>Revisions</dt><dd>{current.revision_count}</dd></div>
              <div><dt>Decomposition</dt><dd>{current.decomposition ?? "unknown"}</dd></div>
            </dl>
          </section>

          <section className="goal-soft-card" aria-label="Statement">
            <h4 className="goal-soft-h">Statement</h4>
            <p className="goal-statement">{current.statement ?? ""}</p>
          </section>

          <section className="goal-soft-card" aria-label="Tasks">
            <h4 className="goal-soft-h">Tasks ({current.tasks.length} shown of {current.task_count})</h4>
            {current.tasks.length === 0
              ? <p className="goal-no-tasks">No plan tasks yet.</p>
              : <ul className="goal-tasks">
                  {current.tasks.map(task => <li key={task.id} data-status={task.status}>
                    <button type="button" className="goal-task-link"
                      onClick={() => onOpenTask?.(task.id)}>{task.title ?? task.id}</button>
                    <span className="goal-task-status" data-status={task.status}>
                      {TASK_STATUS_LABEL[task.status] ?? task.status}</span>
                    {task.assigned_agent_id && <small className="goal-task-agent">
                      <button type="button" className="goal-link"
                        onClick={() => onOpenAgent?.(task.assigned_agent_id!)}>
                        <AgentIdentity agent={agents.find(a => a.id === task.assigned_agent_id)}
                          fallback="Assigned agent"/></button></small>}
                  </li>)}
                </ul>}
            {current.task_count > current.tasks.length && <p className="goal-note">
              The board samples {current.tasks.length} tasks; open Tasks &amp; runs for the full plan.</p>}
          </section>

          <section className="goal-soft-card goal-honesty-card" aria-label="How to read these counts">
            <h4 className="goal-soft-h">How to read these counts</h4>
            <p className="goal-honesty-text">Ready and held are counts of tasks in that state now --
              not progress toward completion, and never evidence that an agent is working.</p>
          </section>

          <p className="goal-drawer-foot"><ArrowUpRight className="ui-icon" aria-hidden="true"/>
            Percentages on this board are task-count completion, not agent progress. The Goals
            board is read-only apart from creating a goal.</p>
        </div>
      </aside>}
    </div>

    {selected && !current && <p className="goal-note" data-testid="goal-selection-lost">
      That goal is no longer in the current view.</p>}

    {modalOpen && <div className="goal-scrim" data-scrim="new-goal"
      onMouseDown={event => { if (event.target === event.currentTarget) closeModal(); }}>
      <div className="goal-modal" role="dialog" aria-modal="true"
        aria-labelledby="goal-new-heading" data-testid="goal-new-modal">
        <div className="goal-modal-head">
          <div>
            <h2 className="goal-modal-title" id="goal-new-heading">New goal</h2>
            <p className="goal-modal-sub">Create an objective; the server derives its initial plan.</p>
          </div>
          <button type="button" className="goal-icon-btn" onClick={closeModal}
            disabled={createBusy} aria-label="Close new goal form">
            <X className="ui-icon" aria-hidden="true"/></button>
        </div>
        <p className="goal-modal-note">The server derives the initial plan from the statement.
          Nothing is dispatched: the plan's tasks are queued and held to the project's usual gates.</p>
        <form className="goal-form" data-testid="qc-goal-form" aria-label="Create a goal"
          onSubmit={submitCreate} noValidate>
          <div className="goal-field">
            <div className="goal-field-top">
              <label htmlFor="goal-new-title">Title</label>
              <span className="goal-field-tag">required</span>
            </div>
            <input id="goal-new-title" ref={titleRef} className="goal-text-input" type="text"
              value={createTitle} maxLength={TITLE_MAX} autoComplete="off" disabled={createBusy}
              aria-describedby="goal-new-title-error"
              onChange={event => { setCreateTitle(event.target.value); if (createFailure) setCreateFailure(null); }}/>
            {createFailure?.kind === "validation" && !createTitle.trim() &&
              <p className="goal-field-err" id="goal-new-title-error" role="alert">A title is required.</p>}
          </div>
          <div className="goal-field">
            <div className="goal-field-top">
              <label htmlFor="goal-new-statement">Statement</label>
              <span className="goal-field-tag">required</span>
            </div>
            <textarea id="goal-new-statement" className="goal-text-input" rows={3}
              value={createStatement} maxLength={STATEMENT_MAX} disabled={createBusy}
              aria-describedby="goal-new-statement-hint goal-new-statement-error"
              onChange={event => { setCreateStatement(event.target.value); if (createFailure) setCreateFailure(null); }}/>
            <p className="goal-field-hint" id="goal-new-statement-hint">The objective in full. Plan
              steps are extracted from it when none are supplied.</p>
            {createFailure?.kind === "validation" && !createStatement.trim() &&
              <p className="goal-field-err" id="goal-new-statement-error" role="alert">A goal statement is required.</p>}
          </div>
          <div className="goal-field">
            <div className="goal-field-top">
              <label htmlFor="goal-new-description">Description (optional)</label>
            </div>
            <textarea id="goal-new-description" className="goal-text-input" rows={2}
              value={createDescription} maxLength={DESCRIPTION_MAX} disabled={createBusy}
              onChange={event => setCreateDescription(event.target.value)}/>
          </div>
          {createFailure && !(createFailure.kind === "validation" &&
            (!createTitle.trim() || !createStatement.trim())) &&
            <p className={`goal-form-error goal-form-error--${createFailure.kind}`} role="alert"
              data-testid="qc-error" data-kind={createFailure.kind}
              data-code={createFailure.kind === "refused" ? createFailure.code ?? "" : ""}>
              {failureCopy(createFailure)}
              {retryable(createFailure) && <span className="goal-form-error-note"> Nothing was
                confirmed either way; retrying reuses the same request key, so a duplicate cannot be created.</span>}
            </p>}
          <div className="goal-modal-actions">
            <button type="button" className="goal-btn" onClick={closeModal}
              disabled={createBusy}>Cancel</button>
            <button type="submit" className="goal-btn goal-btn--primary"
              data-testid="goal-create-submit"
              disabled={createBusy || !createTitle.trim() || !createStatement.trim()}
              aria-disabled={createBusy || !createTitle.trim() || !createStatement.trim()}>
              {createBusy ? "Creating..." : "Create goal"}
            </button>
          </div>
        </form>
      </div>
    </div>}
  </section>;
}
