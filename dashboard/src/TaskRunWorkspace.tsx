import {Decisions} from "./Decisions";
// Task/run workspace: ledger console of assignments, dependencies, progress,
// blockers, and execution history for one project, with explicit operator
// actions routed through the canonical scheduling / blocked-task endpoints only.
//
// Refresh is driven ENTIRELY by the parent-owned SSE stream via
// `refreshVersion`; this component never opens its own stream. Reads are
// fenced by a read-generation counter; writes use an INDEPENDENT write-ticket
// counter plus a synchronous (project, role, permissionKey) scope guard, so a
// read reload can never strand or cancel an in-flight mutation and a scope
// change can never let a stale write commit UI state. Protected evidence
// (detail, checkpoint summaries, history) is cleared before every
// authoritative reload, on scope/selection loss, and on any authorization or
// snapshot failure. Mutation payloads are frozen in full on first submit --
// reason and target included -- and a retry replays the exact frozen payload
// under the original idempotency key; a changed command is never silently
// sent. Revision conflicts are surfaced, never retried.
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {
  ChevronDown, ChevronsUpDown, ChevronUp, Lock, Search, X,
} from "lucide-react";
import {api, ApiError} from "./api";
import {GraphView} from "./GraphView";
import {NewTaskForm} from "./QuickCreate";
import {TaskBudgetPanel} from "./TaskBudgetPanel";
import {
  BlockedRequestView,
  HistoryEntry,
  REQUEST_ACTIONS,
  REQUEST_NOTE_MAX,
  TASK_SORT_COLUMNS,
  TaskHistoryPage,
  TaskSortKey,
  WorkspaceAgent,
  WorkspacePage,
  WorkspaceTask,
  agentName,
  assigneeLabel,
  blockedRequestPayload,
  blockerCount,
  canFileRequest,
  canHandoff,
  canReconcile,
  describeHistoryEntry,
  filterTasks,
  freezePayload,
  historyEntryKey,
  initialSortDirection,
  isTerminal,
  orderedStatuses,
  planLabel,
  progressLabel,
  requestActionLabel,
  sortLabel,
  sortWorkspaceTasks,
  unmetDependencies,
} from "./task-run-workspace";
import {classifyCreateFailure, failureCopy, mintKey, nextSubmission,
  type CreateFailure, type FrozenSubmission} from "./quick-create";
import {ContractsPanel} from "./ContractsPanel";
import {PriorityPreview} from "./PriorityPreview";
import {TaskDecisionTools} from "./TaskDecisionTools";
import "./task-run-workspace.css";
import "./primitives.css";

export interface TaskRunWorkspaceProps {
  project: string;
  role: string;
  agents?: WorkspaceAgent[];
  refreshVersion?: number;
  permissionKey?: string;
  onError?: (message: string) => void;
  onOpenAgent?: (id: string) => void;
  /** Opens the live run cockpit for a selected task's current run. */
  onOpenRun?: (runId: string) => void;
  /**
   * Task to select after the next load. Used by the goal board to open a plan
   * task inside the canonical workspace rather than re-implementing its detail
   * pane. Consuming it resets it through `onFocusConsumed`.
   */
  focusTask?: string | null;
  onFocusConsumed?: () => void;
}

const TASK_PAGE_SIZE = 100;
const HISTORY_PAGE_SIZE = 50;

interface FrozenCommand {
  payload: Readonly<Record<string, unknown>>;
  key: string;
}

interface PendingAction {
  kind: "reconcile" | "handoff";
  task: WorkspaceTask;
  /** Frozen intent base (expected_revision + action) minted at dialog open. */
  base: Readonly<Record<string, unknown>>;
  /** Idempotency key minted once per explicit operator intent. */
  key: string;
  /** Complete frozen first-submitted command; retries replay this exactly. */
  submitted: FrozenCommand | null;
}

/**
 * File one durable resolution request for the selected task.
 *
 * The server refuses `POST .../blocked-tasks:request` entirely when the operator
 * policy disables requests, so this renders only when the page says the feature
 * exists (`blocked_requests` is a list, not `null`). A request never raises a
 * budget, releases a hold, or reassigns anything: it records that somebody asked.
 *
 * Retry discipline matches the other mutations here: the payload and its key are
 * frozen at first submit, a definitive 4xx releases the key (nothing was created),
 * and an ambiguous outcome keeps both so a retry replays the exact request.
 */
function RequestHelpForm({project, task, disabled, onFiled, onError, prefill}: {
  project: string;
  task: WorkspaceTask;
  disabled: boolean;
  onFiled: () => void;
  onError?: (message: string) => void;
  /**
   * Optional draft prefilled from a model-classified blocker suggestion. The
   * token changes once per suggestion; an unchanged token never replays, and
   * the operator still reviews and clicks File request.
   */
  prefill?: {action: string; note: string; token: number} | null;
}) {
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<string>(REQUEST_ACTIONS[0]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<CreateFailure | null>(null);
  const [filed, setFiled] = useState("");
  const frozen = useRef<FrozenSubmission | null>(null);
  const appliedPrefill = useRef<number | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // A different task is a different request; never replay a key across tasks.
  useEffect(() => {
    frozen.current = null; setFailure(null); setFiled(""); setNote(""); setOpen(false);
  }, [task.id]);
  // A new suggestion draft reopens the form with the allowlisted action and
  // bounded note. Declared after the task reset so a draft set in the same
  // commit (task matches by construction in the host) is not wiped. Nothing
  // is sent here; the operator still chooses the note and files the request.
  useEffect(() => {
    if (!prefill || appliedPrefill.current === prefill.token) return;
    appliedPrefill.current = prefill.token;
    const allowed = (REQUEST_ACTIONS as readonly string[]).includes(prefill.action);
    frozen.current = null;
    setAction(allowed ? prefill.action : REQUEST_ACTIONS[0]);
    setNote(prefill.note.slice(0, REQUEST_NOTE_MAX));
    setFailure(null);
    setFiled("");
    setOpen(true);
  }, [prefill]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setFailure(null); setFiled("");
    const submission = nextSubmission(frozen.current,
      blockedRequestPayload(task, action, note), mintKey);
    frozen.current = submission;
    setBusy(true);
    try {
      await api(`projects/${encodeURIComponent(project)}/blocked-tasks:request`, "POST",
        submission.payload, undefined, submission.key);
      if (!mounted.current) return;
      frozen.current = null;
      setOpen(false); setNote("");
      setFiled("Request recorded. An operator can now see that this task needs help.");
      onFiled();
    } catch (cause) {
      if (!mounted.current) return;
      const next = classifyCreateFailure(cause);
      if (next.kind === "refused") frozen.current = null;
      setFailure(next);
      if (next.kind === "refused") onError?.(failureCopy(next));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  if (!open) return <div className="trw-request-help">
    <button type="button" className="trw-btn-line" disabled={disabled}
      data-testid={`trw-request-help-${task.id}`}
      onClick={() => { setFiled(""); setOpen(true); }}>Request help…</button>
    {filed && <p className="trw-note" role="status" data-testid="trw-request-filed">{filed}</p>}
  </div>;

  return <form className="trw-request-form" aria-label="Request help with this task"
    data-testid="trw-request-form" onSubmit={submit}>
    <h4>Request help</h4>
    <p className="trw-note">
      Records a durable request for an operator. It does not raise budgets, release
      holds, verify artifacts, or reassign the task.
    </p>
    <label htmlFor={`request-action-${task.id}`}>
      <span>What is needed</span>
      <select id={`request-action-${task.id}`} value={action} disabled={busy}
        onChange={event => setAction(event.target.value)}>
        {REQUEST_ACTIONS.map(code => <option key={code} value={code}>{requestActionLabel(code)}</option>)}
      </select>
    </label>
    <label htmlFor={`request-note-${task.id}`}>
      <span>Note <small>(optional, {REQUEST_NOTE_MAX} characters)</small></span>
      <textarea id={`request-note-${task.id}`} rows={2} maxLength={REQUEST_NOTE_MAX}
        value={note} disabled={busy} onChange={event => setNote(event.target.value)}/>
    </label>
    {failure && <p className={`trw-error`} role="alert" data-testid="trw-request-error"
      data-kind={failure.kind}>{failureCopy(failure)}</p>}
    <div className="trw-request-actions">
      <button type="button" className="trw-btn-line" disabled={busy}
        onClick={() => { setOpen(false); setFailure(null); }}>Cancel</button>
      <button className="primary" disabled={busy}>{busy ? "Filing…" : "File request"}</button>
    </div>
  </form>;
}

function statusWord(status: string): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function requestDot(state: string): string {
  if (state === "open") return "queued";
  if (state === "acknowledged") return "running";
  if (state === "resolved") return "completed";
  if (state === "declined") return "failed";
  return "queued";
}

function metaText(task: WorkspaceTask): string {
  let text = `${task.id} · rev ${task.revision}`;
  if (task.scheduling.state) text += ` · ${task.scheduling.state}`;
  if (task.scheduling.attempts > 0) {
    text += ` · attempts ${task.scheduling.attempts} / ${task.max_attempts}`;
  } else if (task.execution_history_count > 0) {
    text += ` · ${task.execution_history_count} history entries`;
  }
  return text;
}

export function TaskRunWorkspace(props: TaskRunWorkspaceProps) {
  const {project, role, agents, refreshVersion = 0, permissionKey = "", onError, onOpenAgent,
    onOpenRun, focusTask = null, onFocusConsumed} = props;
  const [page, setPage] = useState<WorkspacePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [layoutMode, setLayoutMode] = useState<"list" | "dag">("list");
  const [sortKey, setSortKey] = useState<TaskSortKey>("status");
  const [sortDirection, setSortDirection] = useState<number>(1);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [historyPage, setHistoryPage] = useState<TaskHistoryPage | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // Blocker-suggestion draft bound to the task it was generated for; the token
  // prevents the same draft from replaying after it was applied.
  const [requestPrefill, setRequestPrefill] = useState<
    {action: string; note: string; token: number; taskId: string} | null>(null);
  // Read fencing: bumped by every authorized read path (page load, selection).
  const generation = useRef(0);
  // Write fencing: independent of reads so load() can never strand a busy
  // flag or fence a mutation response; bumped on scope/selection loss.
  const writeTicket = useRef(0);
  const mounted = useRef(true);
  // Synchronous scope guard captured at write start; compared at write end.
  const scopeRef = useRef("");
  scopeRef.current = `${project}|${role}|${permissionKey}`;
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;
  const pendingRef = useRef<PendingAction | null>(null);
  pendingRef.current = pending;
  // Cursor of the currently displayed authorized page; binds history reads.
  const pageCursorRef = useRef<string | null>(null);
  const selectAllRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Keep the (often inline) callback in a ref so load/effect identities are
  // stable; otherwise every parent render would retrigger a fenced reload.
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const reportError = useCallback((cause: unknown) => {
    const message = cause instanceof ApiError
      ? (cause.status === 401 || cause.status === 403
        ? "You are not authorized to view this task workspace."
        : cause.message)
      : "The task workspace could not be loaded.";
    onErrorRef.current?.(message);
    return message;
  }, []);

  const reportMessage = useCallback((message: string) => { onErrorRef.current?.(message); }, []);

  const clearProtectedDetail = useCallback(() => {
    setDetail(null);
    setHistory([]);
    setHistoryPage(null);
  }, []);

  // ---- bounded authorized reads --------------------------------------------

  /** Authoritative page reload; returns the page so callers can re-validate
   * selection/intent against the current authorized set. */
  const load = useCallback(async (): Promise<WorkspacePage | null> => {
    const ticket = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const result = await api<WorkspacePage>(
        `projects/${project}/task-workspace?limit=${TASK_PAGE_SIZE}`);
      if (!mounted.current || ticket !== generation.current) return null;
      pageCursorRef.current = result.snapshot_cursor;
      setPage(result);
      return result;
    } catch (cause) {
      if (!mounted.current || ticket !== generation.current) return null;
      // Authorization/read failure: drop all protected evidence immediately.
      pageCursorRef.current = null;
      setPage(null);
      clearProtectedDetail();
      setSelectedId(null);
      setError(reportError(cause));
      return null;
    } finally {
      if (mounted.current && ticket === generation.current) setLoading(false);
    }
  }, [project, reportError, clearProtectedDetail]);

  // Project or permission change: clear protected state, invalidate in-flight
  // writes for the old scope, then reload.
  useEffect(() => {
    writeTicket.current += 1;
    setPage(null);
    clearProtectedDetail();
    setSelectedId(null);
    setPicked(new Set());
    setPending(null);
    setActionBusy(false);
    setActionError(null);
    setRequestPrefill(null);
    void load();
  }, [load, permissionKey, clearProtectedDetail]);

  // ---- selection (fenced) ----------------------------------------------------

  const select = useCallback(async (taskId: string | null, cursor?: string | null) => {
    const ticket = ++generation.current;
    // Selection LOSS invalidates writes tied to the previous selection; a
    // re-read of the SAME selection (refresh, post-write) must not fence an
    // in-flight write or discard a still-valid frozen intent.
    if (taskId !== selectedIdRef.current) {
      writeTicket.current += 1;
      setActionBusy(false);
      setPending(null);
      setActionError(null);
      setRequestPrefill(null);
    }
    setSelectedId(taskId);
    clearProtectedDetail();
    if (!taskId) return;
    const boundCursor = cursor ?? pageCursorRef.current;
    try {
      const historyQuery = boundCursor ? `&snapshot_cursor=${boundCursor}` : "";
      const [taskDetail, firstPage] = await Promise.all([
        api<Record<string, unknown>>(`tasks/${taskId}`),
        api<TaskHistoryPage>(
          `tasks/${taskId}/workspace-history?limit=${HISTORY_PAGE_SIZE}${historyQuery}`),
      ]);
      if (!mounted.current || ticket !== generation.current) return;
      setDetail(taskDetail);
      setHistory(firstPage.entries);
      setHistoryPage(firstPage);
    } catch (cause) {
      if (!mounted.current || ticket !== generation.current) return;
      // Never preserve protected detail/history after a failed read.
      clearProtectedDetail();
      setSelectedId(null);
      setError(reportError(cause));
    }
  }, [reportError, clearProtectedDetail]);

  const loadMoreHistory = useCallback(async () => {
    if (!selectedId || !historyPage?.has_more || historyPage.next_offset === null) return;
    const ticket = generation.current;
    try {
      // Fresh authorization + snapshot binding happen server-side per page.
      const next = await api<TaskHistoryPage>(
        `tasks/${selectedId}/workspace-history?limit=${HISTORY_PAGE_SIZE}` +
        `&offset=${historyPage.next_offset}&snapshot_cursor=${historyPage.snapshot_cursor}`);
      if (!mounted.current || ticket !== generation.current) return;
      if (next.revision !== historyPage.revision) {
        // The task changed mid-pagination: old entries are not evidence of
        // the current revision, so they are dropped rather than merged.
        clearProtectedDetail();
        setSelectedId(null);
        setError("The task changed while paging history; select it again to re-read.");
        return;
      }
      setHistory(current => [...current, ...next.entries]);
      setHistoryPage(next);
    } catch (cause) {
      if (!mounted.current || ticket !== generation.current) return;
      // Snapshot drift or authorization loss: clear protected history/detail.
      clearProtectedDetail();
      setSelectedId(null);
      setError(reportError(cause));
    }
  }, [selectedId, historyPage, reportError, clearProtectedDetail]);

  // Parent-owned SSE invalidation: clear protected evidence BEFORE the
  // authoritative reload so stale checkpoint summaries cannot survive a
  // source-access invalidation, then re-read the still-visible selection.
  const firstRefresh = useRef(true);
  useEffect(() => {
    if (firstRefresh.current) {
      firstRefresh.current = false;
      return;
    }
    void (async () => {
      clearProtectedDetail();
      const result = await load();
      if (!result) return;
      // Mask a pending intent whose task fell out of the authorized page.
      const currentIntent = pendingRef.current;
      if (currentIntent && !result.tasks.some(task => task.id === currentIntent.task.id)) {
        writeTicket.current += 1;
        setActionBusy(false);
        setPending(null);
        setActionError(
          "The task left the current authorized page; the pending action was discarded.");
      } // A still-visible frozen review survives the refresh untouched.
      const currentSelection = selectedIdRef.current;
      if (currentSelection && result.tasks.some(task => task.id === currentSelection)) {
        await select(currentSelection, result.snapshot_cursor);
      } else if (currentSelection) {
        setSelectedId(null);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshVersion]);

  // A task handed in from another view (the goal board). Select it through the
  // same fenced path the list uses, then tell the parent it was consumed so a
  // refresh cannot keep re-opening it.
  const consumedFocus = useRef<string | null>(null);
  useEffect(() => {
    if (!focusTask || !page || consumedFocus.current === focusTask) return;
    if (!page.tasks.some(task => task.id === focusTask)) return;
    consumedFocus.current = focusTask;
    void select(focusTask);
    onFocusConsumed?.();
  }, [focusTask, page, select, onFocusConsumed]);

  // ---- explicit canonical mutations ------------------------------------------

  const openReconcile = useCallback((task: WorkspaceTask, action: string) => {
    // Freeze the intent base once; the key is minted once per intent.
    setActionError(null);
    setPending({
      kind: "reconcile",
      task,
      base: freezePayload({expected_revision: task.revision, action}),
      key: crypto.randomUUID(),
      submitted: null,
    });
  }, []);

  const openHandoff = useCallback((task: WorkspaceTask) => {
    setActionError(null);
    setPending({
      kind: "handoff",
      task,
      base: freezePayload({expected_revision: task.revision}),
      key: crypto.randomUUID(),
      submitted: null,
    });
  }, []);

  /** First submit freezes the complete payload (reason/target included);
   * retries replay the exact frozen command under the original key. */
  const submitPending = useCallback(async (draft: Record<string, unknown> | null) => {
    if (!pending || actionBusy) return;
    let command = pending.submitted;
    if (!command) {
      const payload = freezePayload({...pending.base, ...(draft ?? {})});
      if (pending.kind === "handoff" && !payload.target_agent_id) {
        setActionError("Choose a target agent for the handoff.");
        return;
      }
      if (pending.kind === "reconcile" && !String(payload.reason ?? "").trim()) {
        setActionError("A reason is required so the reconcile is auditable.");
        return;
      }
      command = {payload, key: pending.key};
      setPending({...pending, submitted: command});
    }
    const ticket = ++writeTicket.current;
    const scope = scopeRef.current;
    const valid = () => mounted.current && ticket === writeTicket.current
      && scopeRef.current === scope;
    setActionBusy(true);
    setActionError(null);
    try {
      const path = pending.kind === "reconcile"
        ? `tasks/${pending.task.id}:reconcile`
        : `tasks/${pending.task.id}:handoff`;
      await api(path, "POST", command.payload, undefined, command.key);
      if (!valid()) return;
      setPending(null);
      setActionBusy(false);
      const result = await load();
      const currentSelection = selectedIdRef.current;
      if (result && currentSelection
          && result.tasks.some(task => task.id === currentSelection)) {
        await select(currentSelection, result.snapshot_cursor);
      }
    } catch (cause) {
      if (!valid()) return;
      // Revision conflicts and policy rejections are surfaced, never retried
      // with a changed command; the frozen payload stays for explicit replay.
      const message = cause instanceof ApiError ? cause.message : "The action could not be completed.";
      setActionError(message);
      onErrorRef.current?.(message);
      setActionBusy(false);
    }
  }, [pending, actionBusy, load, select]);

  const triageRequest = useCallback(async (request: BlockedRequestView, outcome: "acknowledge" | "resolved" | "declined") => {
    if (actionBusy) return;
    // Frozen exact payload and key minted at click time; never recomputed.
    const command: FrozenCommand = {
      payload: freezePayload(outcome === "acknowledge" ? {note: ""} : {outcome, note: ""}),
      key: crypto.randomUUID(),
    };
    const ticket = ++writeTicket.current;
    const scope = scopeRef.current;
    const valid = () => mounted.current && ticket === writeTicket.current
      && scopeRef.current === scope;
    setActionBusy(true);
    setActionError(null);
    try {
      const path = outcome === "acknowledge"
        ? `blocked-task-requests/${request.id}:acknowledge`
        : `blocked-task-requests/${request.id}:resolve`;
      await api(path, "POST", command.payload, undefined, command.key);
      if (!valid()) return;
      setActionBusy(false);
      await load();
    } catch (cause) {
      if (!valid()) return;
      const message = cause instanceof ApiError ? cause.message : "The triage action could not be completed.";
      setActionError(message);
      onErrorRef.current?.(message);
      setActionBusy(false);
    }
  }, [actionBusy, load]);

  const cancelPending = useCallback(() => {
    writeTicket.current += 1;
    setActionBusy(false);
    setPending(null);
    setActionError(null);
  }, []);

  // ---- derived view state ------------------------------------------------------

  const tasks = useMemo(() => page?.tasks ?? [], [page]);
  const tasksById = useMemo(() => new Map(tasks.map(task => [task.id, task])), [tasks]);
  const filtered = useMemo(
    () => filterTasks(tasks, query, statusFilter),
    [tasks, query, statusFilter]);
  const visible = useMemo(
    () => sortWorkspaceTasks(filtered, sortKey, sortDirection, agents, page?.plans ?? []),
    [filtered, sortKey, sortDirection, agents, page]);
  const selected = selectedId ? tasksById.get(selectedId) ?? null : null;
  const countStatuses = useMemo(() => orderedStatuses(page?.counts.by_status ?? {}), [page]);
  const filterStatuses = useMemo(() => {
    const merged: Record<string, number> = {...(page?.counts.by_status ?? {})};
    for (const task of tasks) {
      if (task.status && merged[task.status] === undefined) merged[task.status] = 0;
    }
    return orderedStatuses(merged);
  }, [page, tasks]);
  const canOperate = role === "admin" || role === "human";
  const hasActiveFilters = Boolean(query.trim() || statusFilter);
  const pickedShown = visible.filter(task => picked.has(task.id));
  const allShownPicked = visible.length > 0 && pickedShown.length === visible.length;
  const someShownPicked = pickedShown.length > 0 && !allShownPicked;
  const firstPicked = visible.find(task => picked.has(task.id))
    ?? tasks.find(task => picked.has(task.id)) ?? null;
  const blockedCount = visible.filter(task =>
    blockerCount(task) > 0 || task.blocked?.readiness === "blocked").length;
  const escalatedCount = visible.filter(task => task.scheduling.escalated).length;
  const latestRequests = page?.blocked_requests ?? null;

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someShownPicked;
  }, [someShownPicked, allShownPicked]);

  const toggleTask = useCallback((taskId: string) => {
    void select(taskId === selectedIdRef.current ? null : taskId);
  }, [select]);

  const toggleSort = useCallback((key: TaskSortKey) => {
    if (key === sortKey) {
      setSortDirection(direction => (direction > 0 ? -1 : 1));
    } else {
      setSortKey(key);
      setSortDirection(initialSortDirection(key));
    }
  }, [sortKey]);

  const togglePicked = useCallback((taskId: string) => {
    setPicked(current => {
      const next = new Set(current);
      if (next.has(taskId)) next.delete(taskId); else next.add(taskId);
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    setPicked(current => {
      const next = new Set(current);
      if (allShownPicked) {
        for (const task of visible) next.delete(task.id);
      } else {
        for (const task of visible) next.add(task.id);
      }
      return next;
    });
  }, [allShownPicked, visible]);

  const clearFilters = useCallback(() => {
    setQuery("");
    setStatusFilter("");
  }, []);

  const latestRequestFor = useCallback((taskId: string) => {
    if (!latestRequests || latestRequests.length === 0) return null;
    const matching = latestRequests.filter(request => request.task_id === taskId);
    return matching.length ? matching[matching.length - 1] : null;
  }, [latestRequests]);

  /** Created task: reload the bounded page, then open it through the canonical
   *  selection path so its detail comes from an authorized read, not the POST. */
  const openCreatedTask = useCallback(async (taskId: string) => {
    await load();
    if (!mounted.current) return;
    await select(taskId);
  }, [load, select]);

  if (loading && !page) {
    return <section className="trw" data-testid="task-run-workspace">
      <div className="trw-statepanel">
        <p className="trw-state-kicker">Loading</p>
        <p className="trw-state-title">Loading task workspace…</p>
        <p className="trw-state-sub">Waiting for the bounded ledger read. Counts, rows and requests stay hidden until it resolves.</p>
      </div>
    </section>;
  }
  if (error && !page) {
    return <section className="trw" data-testid="task-run-workspace">
      <div className="trw-statepanel trw-state-err">
        <p className="trw-state-kicker">Load failed</p>
        <p className="trw-error" role="alert">{error}</p>
      </div>
    </section>;
  }
  if (!page) return null;

  const edgeCount = visible.reduce((total, task) =>
    total + task.depends_on.filter(dependency => visible.some(other => other.id === dependency)).length, 0);
  const selectedDependencies = selected ? unmetDependencies(selected, tasksById) : null;
  const selectedPlan = selected ? planLabel(selected, page.plans) : null;
  const selectedAssignee = selected ? assigneeLabel(selected, agents) : null;
  const selectedRunId = selected?.execution?.run_id ?? null;

  return <section className="trw" data-testid="task-run-workspace">
    <header className="trw-vhead">
      <div className="trw-vhead-text">
        <p className="trw-crumb">
          <span>Agents</span><span className="trw-csep" aria-hidden="true">/</span>
          <span>Tasks &amp; runs</span><span className="trw-csep" aria-hidden="true">·</span>
          <span className="trw-cdir">Ledger console</span>
        </p>
        <h1>Tasks &amp; runs</h1>
        <p className="trw-vsub">
          Canonical task ledger. Counts are derived from the rows below; status is canonical
          and running progress is self-reported.
        </p>
      </div>
      <div className="trw-vhead-tools">
        <NewTaskForm project={project} disabled={!canOperate}
          onCreated={id => void openCreatedTask(id)}
          onError={reportMessage} label="New task"/>
      </div>
    </header>

    {role === "admin" && <PriorityPreview project={project} disabled={loading || actionBusy}/>}

    {!canOperate && <div className="trw-robar" role="status">
      <Lock className="ui-icon" aria-hidden="true"/>
      <p><b>Read-only observer</b> · Operator actions, Request help, request triage and New task
        are hidden or disabled for this session. Records, filters, sorting, the DAG and the detail
        drawer stay available.</p>
    </div>}

    <div className="trw-counts-band">
      <section className="trw-counts" data-testid="trw-counts" aria-label="Task counts derived from the ledger">
        <button type="button" className={`trw-count trw-count-total${statusFilter === "" ? " is-on" : ""}`}
          data-cstatus="" aria-pressed={statusFilter === ""} onClick={() => setStatusFilter("")}>
          <span className="trw-count-label">Total</span>{" "}
          <b>{page.counts.total}{page.counts.truncated ? "+" : ""}</b>
        </button>
        <span className="trw-cdiv" aria-hidden="true"/>
        {countStatuses.map(status => <button key={status} type="button"
          className={`trw-count${statusFilter === status ? " is-on" : ""}`}
          data-cstatus={status} aria-pressed={statusFilter === status}
          onClick={() => setStatusFilter(current => current === status ? "" : status)}>
          <i className={`trw-sdot trw-sdot-${status}`} aria-hidden="true"/>
          <span className="trw-count-label">{status}</span>{" "}
          <b>{page.counts.by_status[status]}</b>
        </button>)}
      </section>
      <p className="trw-counts-note">
        {page.counts.truncated ? "partial bounded read" : "revision-fenced"}
      </p>
    </div>
    {page.counts.truncated && <p className="trw-note">
      This project exceeds the bounded read; counts are partial. Filters apply only to loaded tasks.</p>}

    {error && <p className="trw-error" role="alert" data-testid="trw-read-error">{error}</p>}
    {actionError && !pending &&
      <p className="trw-error" role="alert" data-testid="trw-action-error">{actionError}</p>}

    <section className="trw-panel trw-ledger" aria-labelledby="trw-ledger-head">
      <h2 className="trw-sr-only" id="trw-ledger-head">Task ledger</h2>
      <div className="trw-toolbar">
        <div className="trw-tsearch">
          <Search className="ui-icon trw-tsearch-icon" aria-hidden="true"/>
          <input type="search" placeholder="Filter by title or ID" value={query}
            aria-label="Filter tasks" autoComplete="off" spellCheck={false}
            onChange={event => setQuery(event.target.value)}/>
        </div>
        <div className="trw-tfield">
          <label className="trw-tlabel" htmlFor="trw-status-filter">Status</label>
          <select id="trw-status-filter" value={statusFilter} aria-label="Filter by status"
            onChange={event => setStatusFilter(event.target.value)}>
            <option value="">All statuses</option>
            {filterStatuses.map(status => <option key={status} value={status}>{status}</option>)}
          </select>
        </div>
        <p className="trw-tcount" aria-live="polite">
          {visible.length} of {tasks.length} {tasks.length === 1 ? "row" : "rows"}
          {hasActiveFilters ? " · filtered" : ""}
        </p>
        {hasActiveFilters && <button type="button" className="trw-linkbtn"
          onClick={clearFilters}>Clear filters</button>}
        <div className="trw-view-toggle" role="group" aria-label="Task view mode">
          <button type="button" className={layoutMode === "list" ? "active" : ""}
            aria-pressed={layoutMode === "list"} onClick={() => setLayoutMode("list")}>List</button>
          <button type="button" className={layoutMode === "dag" ? "active" : ""}
            aria-pressed={layoutMode === "dag"} onClick={() => setLayoutMode("dag")}>DAG</button>
        </div>
      </div>

      {layoutMode === "dag" ? (
        <div className="trw-dag" data-testid="trw-dag">
          <div className="trw-dag-head">
            <div>
              <h2>Task dependency graph</h2>
              <p className="trw-dag-sub">
                Nodes are tasks in the current filter; an arrow is a visible dependency that
                blocks its target. Select a node to inspect facts, blockers and operator actions.
              </p>
            </div>
            <p className="trw-dag-meta">
              {visible.length} {visible.length === 1 ? "node" : "nodes"} · {edgeCount}{" "}
              {edgeCount === 1 ? "edge" : "edges"}
            </p>
          </div>
          {visible.length === 0
            ? <div className="trw-dag-empty">
                <p>No tasks match the current filters.</p>
                <button type="button" className="trw-btn-line" onClick={clearFilters}>Clear filters</button>
              </div>
            : <>
                <div className="trw-dag-wide">
                  <GraphView
                    ariaLabel="Task dependency graph"
                    selectedId={selectedId}
                    onSelect={id => void select(id === selectedId ? null : id)}
                    nodes={visible.map(task => ({
                      id: task.id,
                      label: task.title,
                      subtitle: progressLabel(task),
                      status: task.status,
                    }))}
                    edges={visible.flatMap(task =>
                      task.depends_on.map(depId => ({
                        source: depId,
                        target: task.id,
                        label: "blocks",
                      })),
                    )}
                  />
                </div>
                <div className="trw-dag-narrow" data-testid="trw-dag-narrow">
                  <p className="trw-note">
                    Dependency edges are collapsed at this width. Each task lists its visible blockers.
                  </p>
                  <ul className="trw-dag-list">
                    {visible.map(task => {
                      const dependencies = unmetDependencies(task, tasksById);
                      return <li key={task.id}>
                        <button type="button" className="trw-dag-node"
                          onClick={() => toggleTask(task.id)}>
                          <span className="trw-st">
                            <i className={`trw-sdot trw-sdot-${task.status}`} aria-hidden="true"/>
                            {progressLabel(task)}
                          </span>
                          <span className="trw-dag-node-title">{task.title}</span>
                          {dependencies.unresolved > 0 && !isTerminal(task.status) &&
                            <span className="trw-chip trw-chip-block">
                              Blocked by {dependencies.unresolved} visible{" "}
                              {dependencies.unresolved === 1 ? "dependency" : "dependencies"}
                            </span>}
                        </button>
                      </li>;
                    })}
                  </ul>
                </div>
                <ul className="trw-dag-legend">
                  <li>Arrow: a dependency blocks its target.</li>
                  <li>Node left edge: canonical status.</li>
                  <li>Operator actions sit behind the same confirmation dialog as list rows.</li>
                </ul>
              </>}
        </div>
      ) : <>
        <div className="trw-ledger-scroll">
          <table className="trw-ltable" data-testid="trw-task-list" aria-labelledby="trw-ledger-head">
            <caption className="trw-sr-only">
              Task ledger. Columns: task, status, priority, assignee, plan and blockers.
              Sort with the column headers. Select a task title to open the detail drawer.
            </caption>
            <thead>
              <tr>
                <th className="trw-c-sel" scope="col">
                  <input ref={selectAllRef} type="checkbox" className="trw-selall"
                    aria-label="Select all filtered tasks" checked={allShownPicked}
                    disabled={visible.length === 0} onChange={toggleSelectAll}/>
                </th>
                {TASK_SORT_COLUMNS.map(column => {
                  const active = sortKey === column.key;
                  const ariaSort = active ? (sortDirection > 0 ? "ascending" : "descending") : "none";
                  return <th key={column.key} scope="col" className={`trw-c-${column.key}`}
                    data-col={column.key} aria-sort={ariaSort}>
                    <button type="button" className="trw-thbtn" data-sort={column.key}
                      onClick={() => toggleSort(column.key)}>
                      {column.label}
                      <span className="trw-sarrow" aria-hidden="true">
                        {active
                          ? (sortDirection > 0
                            ? <ChevronUp className="ui-icon" aria-hidden="true"/>
                            : <ChevronDown className="ui-icon" aria-hidden="true"/>)
                          : <ChevronsUpDown className="ui-icon" aria-hidden="true"/>}
                      </span>
                    </button>
                  </th>;
                })}
              </tr>
            </thead>
            <tbody>
              {visible.map((task, index) => {
                const dependencies = unmetDependencies(task, tasksById);
                const assignee = assigneeLabel(task, agents);
                const plan = planLabel(task, page.plans);
                const blockers = blockerCount(task);
                const request = latestRequestFor(task.id);
                const isOpen = task.id === selectedId;
                const pick = picked.has(task.id);
                const assignedAgentId = task.scheduling.assigned_agent_id
                  ?? task.execution?.agent_id ?? null;
                const runningProgress = task.status === "running" && task.execution
                  && task.execution.progress !== null ? task.execution.progress : null;
                return <tr key={task.id} data-testid={`trw-task-${task.id}`}
                  data-row={task.id}
                  className={`trw-lrow${isOpen ? " is-open" : ""}${pick ? " is-picked" : ""}`}
                  onClick={event => {
                    const target = event.target as Element | null;
                    if (target?.closest("input, button, a, label, select, textarea")) return;
                    toggleTask(task.id);
                  }}>
                  <td className="trw-c-sel">
                    <input type="checkbox" className="trw-rowsel" checked={pick}
                      aria-label={`Select ${task.title}`} onChange={() => togglePicked(task.id)}/>
                  </td>
                  <td className="trw-c-task" data-label="Task">
                    <div className="trw-taskcell">
                      <span className="trw-lineno" aria-hidden="true">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <div className="trw-taskmain">
                        <button type="button" className="trw-task-title"
                          onClick={() => toggleTask(task.id)}>{task.title}</button>
                        <p className="trw-taskmeta">{metaText(task)}</p>
                        {(dependencies.unresolved > 0 && !isTerminal(task.status) || request) &&
                          <p className="trw-taskdeps">
                            {dependencies.unresolved > 0 && !isTerminal(task.status) &&
                              <span className="trw-chip trw-chip-block" data-testid={`trw-deps-${task.id}`}>
                                Blocked by {dependencies.unresolved} visible{" "}
                                {dependencies.unresolved === 1 ? "dependency" : "dependencies"}
                              </span>}
                            {request && <span className={`trw-chip ${request.state === "open" || request.state === "acknowledged" ? "trw-chip-req" : "trw-chip-muted"}`}>
                              Request {request.state}{request.action ? ` · ${request.action}` : ""}
                            </span>}
                          </p>}
                      </div>
                    </div>
                  </td>
                  <td className="trw-c-status" data-label="Status">
                    <div className="trw-cellstatus">
                      {runningProgress !== null
                        ? <span className="trw-st-line">
                            <span className="trw-st">
                              <i className="trw-sdot trw-sdot-running" aria-hidden="true"/>
                              <span className="trw-st-word">Running</span>
                            </span>
                            <span className="trw-st-rest"> -- {runningProgress}% self-reported</span>
                          </span>
                        : <span className="trw-st-line">
                            <span className="trw-st">
                              <i className={`trw-sdot trw-sdot-${task.status}`} aria-hidden="true"/>
                              <span className="trw-st-word">{statusWord(task.status)}</span>
                            </span>
                          </span>}
                      {task.scheduling.escalated &&
                        <span className="trw-chip trw-chip-warn">Escalated</span>}
                      {task.blocked?.readiness === "blocked" &&
                        <span className="trw-st-sub">readiness blocked</span>}
                      {runningProgress !== null &&
                        <div className="trw-pbar" aria-hidden="true">
                          <span style={{width: `${Math.max(0, Math.min(100, runningProgress))}%`}}/>
                        </div>}
                    </div>
                  </td>
                  <td className="trw-c-priority" data-label="Priority">
                    {task.priority > 0
                      ? <span className="trw-pri">P{task.priority}</span>
                      : <span className="trw-pzero">P0</span>}
                  </td>
                  <td className="trw-c-assignee" data-label="Assignee">
                    {assignee.assigned
                      ? <span className="trw-assignee">{assignee.label}</span>
                      : <span className="trw-muted-small">{assignee.label}</span>}
                    {assignee.assigned && onOpenAgent && assignedAgentId &&
                      <button type="button" className="trw-agent-link"
                        aria-label={`Open agent ${assignee.label}`}
                        onClick={() => onOpenAgent(assignedAgentId)}>Open agent</button>}
                  </td>
                  <td className="trw-c-plan" data-label="Plan">
                    {plan
                      ? <span className="trw-planname">{plan}</span>
                      : <span className="trw-muted-small">no plan</span>}
                  </td>
                  <td className="trw-c-blockers" data-label="Blockers">
                    {blockers > 0
                      ? <span className="trw-chip trw-chip-block"
                          data-testid={task.blocked?.readiness === "blocked"
                            ? `trw-blocked-${task.id}` : undefined}>
                          {blockers} {blockers === 1 ? "blocker" : "blockers"}
                        </span>
                      : <span className="trw-muted-small">none</span>}
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
          {visible.length === 0 && <div className="trw-empty">
            <p className="trw-empty-kicker">0 rows</p>
            <h3>No tasks match the current filters.</h3>
            <p className="trw-empty-sub">
              No task title or ID matches the current query with the selected status. The counts
              above still describe the whole ledger.
            </p>
            <button type="button" className="trw-btn-line" onClick={clearFilters}>Clear filters</button>
          </div>}
        </div>

        {page.tasks_has_more && <p className="trw-trunc-note" data-testid="trw-tasks-truncated">
          Showing the first {page.task_count} tasks; the project has more. Narrow with filters.</p>}

        <footer className="trw-ledger-foot">
          <div className="trw-lf-row">
            <p className="trw-lf-summary">
              {visible.length} of {tasks.length} rows · sort: {sortLabel(sortKey, sortDirection)}
              {" "}· {blockedCount} blocked · {escalatedCount} escalated
            </p>
            {picked.size > 0 && <div className="trw-selbar">
              <span><b>{picked.size}</b> selected</span>
              <button type="button" className="trw-btn-mini" disabled={!firstPicked}
                onClick={() => { if (firstPicked) void select(firstPicked.id); }}>Open first selected</button>
              <button type="button" className="trw-btn-mini"
                onClick={() => setPicked(new Set())}>Clear selection</button>
            </div>}
          </div>
          <div className="trw-lf-row">
            <p className="trw-lf-note">
              Status is canonical. Running progress is self-reported by the agent, never inferred.
            </p>
          </div>
        </footer>
      </>}
    </section>

    {page.blocked_requests !== null &&
      <section className="trw-panel trw-requests-panel" data-testid="trw-requests"
        aria-labelledby="trw-req-title">
        <div className="trw-req-head">
          <h2 id="trw-req-title">Blocked-task requests</h2>
          <span className="trw-req-count">{page.blocked_requests.length}</span>
          <span className="trw-req-scope">admin + human triage</span>
          <p className="trw-req-sub">
            Durable requests filed by agents on blocked tasks. Acknowledge starts review; Resolve
            closes the request.
          </p>
        </div>
        {page.blocked_requests.length === 0
          ? <p className="trw-req-empty">No blocked-task requests in this project.</p>
          : <div className="trw-req-scroll">
              <table className="trw-rtable" aria-labelledby="trw-req-title">
                <caption className="trw-sr-only">
                  Blocked-task requests: task, state, action code, note and triage controls.
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Task</th>
                    <th scope="col">State</th>
                    <th scope="col">Action</th>
                    <th scope="col">Note</th>
                    <th scope="col">Triage</th>
                  </tr>
                </thead>
                <tbody>
                  {page.blocked_requests.map(request => {
                    const title = tasksById.get(request.task_id)?.title;
                    const canTriage = canOperate
                      && (request.state === "open" || request.state === "acknowledged");
                    return <tr key={request.id} data-reqrow={request.id} tabIndex={-1}>
                      <td data-label="Task">
                        {title
                          ? <button type="button" className="trw-req-task"
                              onClick={() => toggleTask(request.task_id)}>{title}</button>
                          : <span className="trw-muted-small">A visible task</span>}
                      </td>
                      <td data-label="State">
                        <span className="trw-rstate">
                          <i className={`trw-sdot trw-sdot-${requestDot(request.state)}`} aria-hidden="true"/>
                          {request.state}
                        </span>
                      </td>
                      <td data-label="Action">
                        {request.action
                          ? <code className="trw-code">{request.action}</code>
                          : <span className="trw-muted-small">not reported</span>}
                      </td>
                      <td data-label="Note">
                        {request.note && request.note.trim()
                          ? request.note
                          : <span className="trw-muted-small">no note</span>}
                      </td>
                      <td data-label="Triage" className="trw-r-ctrl">
                        <div className="trw-reqbtns">
                          {canOperate ? <>
                            {request.state === "open" &&
                              <button type="button" className="trw-btn-mini trw-btn-mini-primary"
                                disabled={actionBusy} data-testid={`trw-ack-${request.id}`}
                                onClick={() => void triageRequest(request, "acknowledge")}>Acknowledge</button>}
                            {(request.state === "open" || request.state === "acknowledged") && <>
                              <button type="button" className="trw-btn-mini" disabled={actionBusy}
                                data-testid={`trw-resolve-${request.id}`}
                                onClick={() => void triageRequest(request, "resolved")}>Resolve</button>
                              <button type="button" className="trw-btn-mini" disabled={actionBusy}
                                data-testid={`trw-decline-${request.id}`}
                                onClick={() => void triageRequest(request, "declined")}>Decline</button>
                            </>}
                            {request.state === "resolved" &&
                              <span className="trw-muted-small">Closed by operator</span>}
                            {request.state === "declined" &&
                              <span className="trw-muted-small">Declined by operator</span>}
                          </> : <span className="trw-muted-small">Read-only observer: triage hidden</span>}
                        </div>
                      </td>
                    </tr>;
                  })}
                </tbody>
              </table>
            </div>}
      </section>}

    {selected && <>
      <div className="trw-scrim" aria-hidden="true"/>
      <aside className="trw-drawer" data-testid="trw-detail" role="dialog"
        aria-labelledby="trw-drawer-title" tabIndex={-1}
        onKeyDown={event => {
          if (event.key === "Escape" && !pending && !actionBusy) {
            event.preventDefault();
            void select(null);
          }
        }}>
        <header className="trw-drawer-head">
          <div className="trw-drawer-headtext">
            <p className="trw-drawer-eyebrow">Task detail · ledger row</p>
            <h3 id="trw-drawer-title">{selected.title}</h3>
            <p className="trw-drawer-id">
              {selected.id} · revision {selected.revision} · {progressLabel(selected)}
            </p>
          </div>
          <button type="button" className="trw-iconbtn" aria-label="Close detail"
            onClick={() => void select(null)}><X className="ui-icon" aria-hidden="true"/></button>
        </header>
        <div className="trw-drawer-body">
          <section className="trw-dsec">
            <h4>Facts</h4>
            <dl className="trw-facts">
              <div><dt>Status</dt><dd>{selected.status}</dd></div>
              <div><dt>Revision</dt><dd>{selected.revision}</dd></div>
              <div><dt>Scheduling</dt><dd>{selected.scheduling.state}</dd></div>
              <div><dt>Attempts</dt><dd>{selected.scheduling.attempts} / {selected.max_attempts}</dd></div>
              <div><dt>Priority</dt><dd>P{selected.priority}</dd></div>
              <div><dt>Plan</dt><dd>{selectedPlan ?? "no plan"}</dd></div>
              <div><dt>Assignee</dt><dd>{selectedAssignee?.label ?? "not reported"}</dd></div>
              {selected.required_capabilities.length > 0 && <div>
                <dt>Capabilities</dt><dd>{selected.required_capabilities.join(", ")}</dd>
              </div>}
              {selected.execution && <div>
                <dt>Current run</dt>
                <dd>
                  {agentName(agents, selected.execution.agent_id) ?? "not reported"}
                  {selected.execution.progress !== null &&
                    ` -- ${selected.execution.progress}% self-reported`}
                </dd>
              </div>}
            </dl>
            {selected.scheduling.escalated && <div className="trw-escline">
              <span className="trw-chip trw-chip-warn">Escalated</span>
              {selected.scheduling.escalation?.reason &&
                <span className="trw-muted-small">
                  reason {selected.scheduling.escalation.reason}
                </span>}
            </div>}
            {selected.scheduling.escalated && <p className="trw-note">
              Escalation is a scheduling fact, not verification.
              {selected.scheduling.escalation?.detail
                ? ` Detail: ${selected.scheduling.escalation.detail}.`
                : ""}
            </p>}
            {selectedRunId && onOpenRun && <div className="trw-actrow">
              <button type="button" className="trw-btn-line" data-testid="trw-open-run"
                onClick={() => onOpenRun(selectedRunId)}>Open run cockpit</button>
            </div>}
          </section>

          <section className="trw-dsec trw-blockers" data-testid="trw-blockers">
            <h4>Readiness and blockers</h4>
            <div className="trw-chiprow">
              {selected.blocked && <span className="trw-chip">
                Readiness: {selected.blocked.readiness}
              </span>}
              {selectedDependencies && selectedDependencies.unresolved > 0 && <span className="trw-chip trw-chip-block">
                Blocked by {selectedDependencies.unresolved} visible{" "}
                {selectedDependencies.unresolved === 1 ? "dependency" : "dependencies"}
              </span>}
              {blockerCount(selected) > 0 && <span className="trw-chip trw-chip-block">
                {blockerCount(selected)} {blockerCount(selected) === 1 ? "blocker" : "blockers"}
              </span>}
            </div>
            {selected.blocked
              ? <>
                  {selected.blocked.blockers.length > 0
                    ? <ul className="trw-blocklist">
                        {selected.blocked.blockers.map((blocker, index) =>
                          <li key={`${blocker.code ?? "blocker"}-${index}`}>
                            {blocker.code && <code className="trw-code">{blocker.code}</code>}
                            {blocker.message ? ` -- ${blocker.message}` : ""}
                            {blocker.action && <span className="trw-muted-small">
                              {" "}· suggested action: {blocker.action}
                            </span>}
                          </li>)}
                      </ul>
                    : <p className="trw-plain">No current blockers.</p>}
                  {selected.blocked.suggested_actions.length > 0 &&
                    <p className="trw-note">Suggested actions: {selected.blocked.suggested_actions.join(", ")}.</p>}
                  {selected.blocked.authority &&
                    <p className="trw-note">
                      Explanation only -- {selected.blocked.authority.replace(/_/g, " ")}.
                    </p>}
                </>
              : <p className="trw-plain">No current blockers.</p>}
          </section>

          <TaskBudgetPanel project={project} taskId={selected.id} refreshVersion={refreshVersion}
            permissionKey={permissionKey} onError={onError}/>

          <section className="trw-dsec trw-history" data-testid="trw-history">
            <h3>Execution &amp; attempt history{" "}
              <span className="trw-hcount">({historyPage?.total ?? selected.execution_history_count})</span>
            </h3>
            {history.length === 0 && <p className="trw-plain">No recorded executions or attempts yet.</p>}
            <ul className="trw-hlist">
              {history.map((entry, index) =>
                <li key={historyEntryKey(entry, index)}>{describeHistoryEntry(entry)}</li>)}
            </ul>
            {historyPage?.has_more &&
              <button type="button" className="trw-btn-line" onClick={() => void loadMoreHistory()}
                data-testid="trw-history-more">Load more history</button>}
            <p className="trw-note">History entries are agent self-reports and operator actions,
              not verification.</p>
          </section>

          {canOperate && (canReconcile(selected, role) || canHandoff(selected, role)) &&
            <section className="trw-actions trw-dsec" data-testid="trw-actions">
              <h4>Operator actions</h4>
              <p className="trw-note">
                Revision-fenced commands at revision {selected.revision}. Each opens a confirmation
                dialog; a stale command is rejected and never retried automatically.
              </p>
              <div className="trw-actrow">
                {canReconcile(selected, role) && <>
                  <button type="button" className="trw-btn-line" disabled={actionBusy}
                    onClick={() => openReconcile(selected, "requeue")}>Requeue</button>
                  <button type="button" className="trw-btn-line" disabled={actionBusy}
                    onClick={() => openReconcile(selected, "reassign")}>Clear assignment</button>
                  <button type="button" className="trw-btn-line" disabled={actionBusy}
                    onClick={() => openReconcile(selected, "escalate")}>Escalate</button>
                </>}
                {canHandoff(selected, role) &&
                  <button type="button" className="trw-btn-line" disabled={actionBusy}
                    onClick={() => openHandoff(selected)}>Hand off…</button>}
              </div>
            </section>}

          {canOperate && canFileRequest(page) &&
            <section className="trw-dsec trw-request-section">
              <h4>Request help</h4>
              <RequestHelpForm project={project} task={selected} disabled={actionBusy}
                prefill={requestPrefill && requestPrefill.taskId === selected.id
                  ? {action: requestPrefill.action, note: requestPrefill.note,
                    token: requestPrefill.token}
                  : null}
                onFiled={() => { void load(); }} onError={reportMessage}/>
            </section>}

          {(role === "admin" || role === "human") &&
            <TaskDecisionTools key={selected.id + ":" + selected.revision} project={project}
              role={role} task={selected} agents={agents}
              canRequestHelp={canOperate && canFileRequest(page)}
              canHandoff={canOperate && canHandoff(selected, role)}
              onUseBlockerDraft={(action, note) => setRequestPrefill(
                {action, note, token: Date.now(), taskId: selected.id})}
              onOpenHandoff={() => openHandoff(selected)}
              onRefresh={() => { void load(); }}/>}

          {role === "admin" && <Decisions project={project}
            source={{kind: "task", id: selected.id, revision: selected.revision}}/>}
          <ContractsPanel project={project} taskId={selected.id} canOperate={canOperate}
            execution={selected.execution
              ? {id: selected.execution.id, run_id: selected.execution.run_id}
              : null}
            dependencies={[...new Set([...selected.depends_on,
              ...selected.external_dependency_ids])]
              .map(id => ({id, title: tasksById.get(id)?.title ?? "A dependency outside this page"}))}
            onError={reportMessage}/>
        </div>
      </aside>
    </>}

    {pending && <div className="trw-dialog" role="dialog" aria-modal="true"
      data-testid="trw-confirm-dialog"
      onKeyDown={event => {
        if (event.key === "Escape" && !actionBusy) {
          event.preventDefault();
          cancelPending();
        }
      }}>
      <PendingDialog pending={pending} agents={agents} busy={actionBusy} error={actionError}
        onCancel={cancelPending} onSubmit={draft => void submitPending(draft)}/>
    </div>}
  </section>;
}

function PendingDialog(props: {
  pending: PendingAction;
  agents?: WorkspaceAgent[];
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (draft: Record<string, unknown> | null) => void;
}) {
  const {pending, agents, busy, error, onCancel, onSubmit} = props;
  const [reason, setReason] = useState("");
  const [target, setTarget] = useState("");
  // After the first submit the command is frozen: fields lock and the
  // confirm button replays the exact payload under the original key.
  const frozen = pending.submitted !== null;
  const title = pending.kind === "reconcile"
    ? `${String(pending.base.action)} "${pending.task.title}"`
    : `Hand off "${pending.task.title}"`;
  return <form className="trw-dialog-card" onSubmit={event => {
    event.preventDefault();
    onSubmit(frozen ? null
      : pending.kind === "reconcile" ? {reason} : {reason, target_agent_id: target});
  }}>
    <h3>{title}</h3>
    <p className="trw-note">This runs the canonical scheduling command at revision{" "}
      {pending.task.revision}. If the task changed since, the command is rejected and
      nothing is retried automatically.</p>
    {frozen && <p className="trw-note" data-testid="trw-frozen-note">
      The command is frozen. Confirm replays the exact same payload and idempotency key.</p>}
    {pending.kind === "handoff" &&
      <label>Target agent
        <select value={frozen ? String(pending.submitted!.payload.target_agent_id) : target}
          required disabled={busy || frozen}
          onChange={event => setTarget(event.target.value)}
          data-testid="trw-handoff-target">
          <option value="">Choose an agent…</option>
          {(agents ?? [])
            .filter(agent => agent.id !== pending.task.execution?.agent_id)
            .map(agent => <option key={agent.id} value={agent.id}>{agent.display_name}</option>)}
        </select>
      </label>}
    <label>Reason
      <textarea
        value={frozen ? String(pending.submitted!.payload.reason ?? "") : reason}
        required={pending.kind === "reconcile"} rows={3} disabled={busy || frozen}
        data-testid="trw-action-reason"
        onChange={event => setReason(event.target.value)}/>
    </label>
    {error && <p className="trw-error" role="alert">{error}</p>}
    <div className="trw-dialog-actions">
      <button type="submit" disabled={busy} data-testid="trw-action-confirm">
        {busy ? "Working…" : frozen ? "Retry exact command" : "Confirm"}
      </button>
      <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
  </form>;
}
