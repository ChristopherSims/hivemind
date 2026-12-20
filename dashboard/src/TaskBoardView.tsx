import {Decisions} from "./Decisions";
/**
 * Built-in kanban taskboard: Soft Perspective Board.
 *
 * Cards are canonical taskboard_task resources. The deck has a pill tablist
 * (All tasks plus one perspective per workflow column) with counts derived
 * from real tasks. All tasks renders five soft lanes; a column perspective
 * renders one focused lane with a stage flow and contextual add. Cards still
 * support native drag and drop, explicit previous/next move buttons and a
 * detail drawer with revision-fenced edit and delete.
 */
import React, {useCallback, useEffect, useId, useMemo, useRef, useState} from "react";
import {
  ChevronLeft, ChevronRight, Eye, Plus, RefreshCw, Search,
  SquareKanban, Trash2, X,
} from "lucide-react";
import {api, ApiError} from "./api";
import {ConfirmDialog} from "./ConfirmDialog";
import {IntakeDrawer} from "./IntakeDrawer";
import type {IntakeSource} from "./intake-model";
import {TaskBoardDecisionAdvice} from "./TaskBoardDecisionAdvice";
import {
  PRIORITY_LABEL, PRIORITY_ORDER, asTaskboardPayload, assigneeName, columnTaskCount,
  columnTitle, countByColumn, dropOnCardIndex, filterTasks, isOverdue, moveCard,
  parseLabels, sortTasks, stageDescription, tasksByColumn, visibleStageCounts,
  type TaskPriority, type TaskboardColumn, type TaskboardPayload, type TaskboardTask,
} from "./taskboard-model";
import "./taskboard.css";
import "./primitives.css";

export type TaskBoardViewProps = {
  project: string;
  role: string;
  refreshVersion?: number;
  permissionKey?: string;
  agents?: {id: string; display_name: string}[];
  onError?: (message: string) => void;
  onOpenAgent?: (id: string) => void;
};

type TaskPayload = {
  column?: string;
  title?: string;
  description?: string;
  priority?: TaskPriority;
  labels?: string[];
  assignee_id?: string | null;
  due_date?: string | null;
  expected_revision?: number;
};

type TaskDraft = {title: string; description: string; column: string; priority: TaskPriority;
  labels: string; assigneeId: string; dueDate: string};

function baseDraft(task: TaskboardTask): TaskDraft {
  return {title: task.title, description: task.description ?? "", column: task.column,
    priority: task.priority, labels: (task.labels ?? []).join(", "),
    assigneeId: task.assignee_id ?? "", dueDate: task.due_date ?? ""};
}

function draftMatchesTask(draft: TaskDraft, task: TaskboardTask): boolean {
  const base = baseDraft(task);
  return draft.title === base.title && draft.description === base.description
    && draft.column === base.column && draft.priority === base.priority
    && draft.assigneeId === base.assigneeId && draft.dueDate === base.dueDate
    && parseLabels(draft.labels).join(", ") === parseLabels(base.labels).join(", ");
}

function errorMessage(cause: unknown) {
  return cause instanceof ApiError ? cause.message : String(cause);
}

function assigneeInitial(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.slice(0, 1).toUpperCase() : "?";
}

function TaskDetail({task, board, draft, busy, error, readOnly, project, admin, canTriage, onTriage, onChanged, onSave, onDraftChange, onDeleteRequest, onClose, onOpenAgent}: {
  task: TaskboardTask;
  board: TaskboardPayload;
  draft: TaskDraft;
  busy: boolean;
  error: string;
  readOnly: boolean;
  project: string;
  admin: boolean;
  canTriage: boolean;
  onTriage: (task: TaskboardTask) => void;
  onChanged: () => void;
  onSave: (task: TaskboardTask, body: TaskPayload) => Promise<boolean>;
  onDraftChange: (patch: Partial<TaskDraft>) => void;
  onDeleteRequest: () => void;
  onClose: () => void;
  onOpenAgent?: (id: string) => void;
}) {
  const [localError, setLocalError] = useState("");
  const fieldId = useId();
  const columnName = columnTitle(board.columns, task.column);
  const inColumn = tasksByColumn(board, task.column);
  const position = Math.max(0, inColumn.findIndex(item => item.id === task.id) + 1);

  useEffect(() => { setLocalError(""); }, [task.id]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!draft.title.trim()) {
      setLocalError("A task needs a title.");
      return;
    }
    setLocalError("");
    await onSave(task, {
      expected_revision: task.revision,
      title: draft.title.trim(),
      description: draft.description,
      column: draft.column,
      priority: draft.priority,
      labels: parseLabels(draft.labels),
      assignee_id: draft.assigneeId || null,
      due_date: draft.dueDate || null,
    });
  }

  return <aside className="tb-detail" data-testid="tb-detail" data-task={task.id} aria-label="Task details">
    <header className="tb-detail-head">
      <div>
        <p className="tb-eyebrow">Task card · revision fenced</p>
        <h3>Task details</h3>
        <p className="tb-lens">Column {columnName} · position {position || 1} of {inColumn.length || 1}</p>
      </div>
      <button type="button" className="tb-icon-btn" aria-label="Close task details"
        title="Close task details" onClick={onClose}><X className="tb-ico" aria-hidden="true"/></button>
    </header>
    <div className="tb-detail-scroll">
      {readOnly && <p className="tb-ro-note" data-testid="tb-readonly">Observer view is read-only.</p>}
      {!readOnly && <p className="tb-draft-note" data-testid="tb-draft-note">Edits are kept if you switch cards; Save changes commits them.</p>}
      {(localError || error) && <p className="tb-field-error" role="alert">{localError || error}</p>}
      <form className="tb-form" noValidate onSubmit={e => void submit(e)}>
        <label htmlFor={`${fieldId}-title`}>Title</label>
        <input id={`${fieldId}-title`} type="text" value={draft.title} maxLength={160} autoComplete="off"
          disabled={readOnly} onChange={e => onDraftChange({title: e.target.value})}/>
        <label htmlFor={`${fieldId}-description`}>Description</label>
        <textarea id={`${fieldId}-description`} rows={4} maxLength={4000} value={draft.description}
          placeholder="Notes, links or acceptance criteria" disabled={readOnly}
          onChange={e => onDraftChange({description: e.target.value})}/>
        <div className="tb-form-row">
          <div>
            <label htmlFor={`${fieldId}-column`}>Column</label>
            <select id={`${fieldId}-column`} value={draft.column} disabled={readOnly}
              onChange={e => onDraftChange({column: e.target.value})}>
              {board.columns.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor={`${fieldId}-priority`}>Priority</label>
            <select id={`${fieldId}-priority`} value={draft.priority} disabled={readOnly}
              onChange={e => onDraftChange({priority: e.target.value as TaskPriority})}>
              {PRIORITY_ORDER.map(item => <option key={item} value={item}>{PRIORITY_LABEL[item]}</option>)}
            </select>
          </div>
        </div>
        <label htmlFor={`${fieldId}-assignee`}>Assignee</label>
        <select id={`${fieldId}-assignee`} value={draft.assigneeId} disabled={readOnly}
          onChange={e => onDraftChange({assigneeId: e.target.value})}>
          <option value="">Unassigned</option>
          {board.agents.map(agent => <option key={agent.id} value={agent.id}>{agent.display_name}</option>)}
        </select>
        {draft.assigneeId && onOpenAgent && <button type="button" className="tb-link"
          onClick={() => onOpenAgent(draft.assigneeId)}>Open assigned agent</button>}
        <label htmlFor={`${fieldId}-labels`}>Labels</label>
        <input id={`${fieldId}-labels`} type="text" value={draft.labels} maxLength={300}
          placeholder="frontend, auth" disabled={readOnly}
          onChange={e => onDraftChange({labels: e.target.value})}/>
        <label htmlFor={`${fieldId}-due`}>Due date</label>
        <input id={`${fieldId}-due`} type="date" value={draft.dueDate} disabled={readOnly}
          onChange={e => onDraftChange({dueDate: e.target.value})}/>
        {!readOnly && <div className="tb-detail-actions">
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Saving..." : "Save changes"}
          </button>
          <button type="button" className="tb-delete" disabled={busy}
            onClick={onDeleteRequest}><Trash2 className="tb-ico" aria-hidden="true"/>Delete</button>
        </div>}
      </form>
      {canTriage && <div className="tb-detail-actions">
        <button type="button" className="tb-btn tb-btn-soft" data-testid="taskboard-triage"
          title="Create a proposed task from this card" onClick={() => onTriage(task)}>Triage to task</button>
      </div>}
      <TaskBoardDecisionAdvice project={project} task={task} admin={admin} onChanged={onChanged}/>
      <p className="tb-note tb-revision-note">Revision {task.revision}{task.created_at ? ` · created ${new Date(task.created_at).toLocaleString()}` : ""}</p>
    </div>
  </aside>;
}

export function TaskBoardView({project, role, refreshVersion = 0, permissionKey = "",
  agents = [], onOpenAgent}: TaskBoardViewProps) {
  const [board, setBoard] = useState<TaskboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tab, setTab] = useState("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createTitle, setCreateTitle] = useState("");
  const [createColumn, setCreateColumn] = useState("backlog");
  const [createPriority, setCreatePriority] = useState<TaskPriority>("medium");
  const [createError, setCreateError] = useState("");
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TaskboardTask | null>(null);
  const [drafts, setDrafts] = useState<Record<string, TaskDraft>>({});
  const [toast, setToast] = useState("");
  const [intake, setIntake] = useState<{project: string; source: IntakeSource} | null>(null);
  const canTriage = role === "admin" || role === "human";
  const activeIntake = intake && intake.project === project ? intake.source : null;
  const generation = useRef(0);
  const mounted = useRef(true);
  const lastProject = useRef("");
  const toastTimer = useRef<number | null>(null);
  const tablistRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const createInputRef = useRef<HTMLInputElement>(null);
  const readOnly = role === "observer";

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => { setToast(""); toastTimer.current = null; }, 6000);
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    };
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    const ticket = ++generation.current;
    setLoading(true);
    try {
      const data = await api<unknown>(
        `projects/${encodeURIComponent(project)}/taskboard`, "GET", undefined,
        undefined, undefined, {signal});
      if (!mounted.current || ticket !== generation.current) return;
      const next = asTaskboardPayload(data);
      if (!next) {
        setBoard(null);
        setError("The taskboard response was not understood.");
        return;
      }
      setBoard(next);
      setError("");
    } catch (cause) {
      if (!mounted.current || ticket !== generation.current) return;
      setBoard(null);
      setSelectedId(null);
      const message = errorMessage(cause);
      setError(message);
    } finally {
      if (mounted.current && ticket === generation.current) setLoading(false);
    }
  }, [project]);

  useEffect(() => {
    const switched = lastProject.current !== project;
    lastProject.current = project;
    if (switched) {
      setBoard(null);
      setSelectedId(null);
      setCreateOpen(false);
      setCreateError("");
      setTab("all");
      setQuery("");
      setDrafts({});
      setToast("");
      setIntake(null);
    }
    setError("");
    void load();
  }, [load, permissionKey, refreshVersion]);

  const columns = useMemo(() => board?.columns ?? [], [board]);
  const visibleTasks = useMemo(
    () => board ? filterTasks(board.tasks, query, board.agents, columns) : [],
    [board, query, columns]);
  const stageCounts = useMemo(
    () => board ? visibleStageCounts(board.tasks, visibleTasks, columns)
      : columns.map(column => ({id: column.id, title: column.title, total: 0, visible: 0})),
    [board, columns, visibleTasks]);

  useEffect(() => {
    if (tab !== "all" && board && !board.columns.some(column => column.id === tab)) setTab("all");
  }, [board, tab]);

  const activeTab = tab === "all" || columns.some(column => column.id === tab) ? tab : "all";
  const focusColumn = activeTab === "all" ? null : columns.find(column => column.id === activeTab) ?? null;
  const totalTasks = board?.tasks.length ?? 0;
  const q = query.trim();
  const allCount = visibleTasks.length;

  const selectedTask = useMemo(
    () => board?.tasks.find(task => task.id === selectedId) ?? null,
    [board, selectedId]);

  const focusTasks = useMemo(
    () => focusColumn && board ? tasksByColumn(board, focusColumn.id) : [],
    [board, focusColumn]);
  const visibleFocus = useMemo(() => {
    if (!q) return focusTasks;
    const visibleIds = new Set(visibleTasks.map(task => task.id));
    return focusTasks.filter(task => visibleIds.has(task.id));
  }, [focusTasks, visibleTasks, q]);

  function hasUnsaved(task: TaskboardTask): boolean {
    const draft = drafts[task.id];
    return !!draft && !draftMatchesTask(draft, task);
  }

  function draftFor(task: TaskboardTask): TaskDraft { return drafts[task.id] ?? baseDraft(task); }
  function updateDraft(task: TaskboardTask, patch: Partial<TaskDraft>) {
    setDrafts(current => ({...current, [task.id]: {...(current[task.id] ?? baseDraft(task)), ...patch}}));
  }
  function clearDraft(taskId: string) {
    setDrafts(current => { if (!(taskId in current)) return current;
      const next = {...current}; delete next[taskId]; return next; });
  }

  function openDetail(id: string) {
    if (!board) return;
    setSelectedId(current => current === id ? current : id);
  }

  function openCreate(columnId?: string) {
    if (readOnly || !board) return;
    const fallback = columns[0]?.id ?? "backlog";
    const requested = columnId && columns.some(column => column.id === columnId) ? columnId : null;
    const contextual = activeTab !== "all" && columns.some(column => column.id === activeTab) ? activeTab : null;
    const chosen = requested ?? contextual ?? fallback;
    setCreateColumn(chosen);
    setCreatePriority("medium");
    setCreateTitle("");
    setCreateError("");
    setCreateOpen(true);
    window.requestAnimationFrame(() => createInputRef.current?.focus());
  }

  function closeCreate() {
    setCreateOpen(false);
    setCreateError("");
    setCreateTitle("");
  }

  async function createTask(body: Record<string, unknown>, openDetailAfter = true) {
    if (readOnly) return null;
    setBusy(true);
    setError("");
    try {
      const saved = await api<TaskboardTask>(
        `projects/${encodeURIComponent(project)}/taskboard-tasks`, "POST", body);
      await load();
      if (openDetailAfter && saved?.id) setSelectedId(saved.id);
      return saved;
    } catch (cause) {
      const message = errorMessage(cause);
      setError(message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function saveTask(task: TaskboardTask, body: TaskPayload) {
    if (readOnly) return false;
    setBusy(true);
    setError("");
    try {
      await api(`taskboard-tasks/${encodeURIComponent(task.id)}`, "PATCH", body);
      await load();
      clearDraft(task.id);
      showToast(`Saved "${body.title ?? task.title}".`);
      return true;
    } catch (cause) {
      const message = errorMessage(cause);
      setError(message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function deleteTask(task: TaskboardTask) {
    if (readOnly) return false;
    setBusy(true);
    setError("");
    try {
      await api(`taskboard-tasks/${encodeURIComponent(task.id)}`, "DELETE",
        {expected_revision: task.revision});
      setSelectedId(null);
      clearDraft(task.id);
      await load();
      showToast(`Deleted "${task.title}".`);
      return true;
    } catch (cause) {
      const message = errorMessage(cause);
      setError(message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function moveTask(task: TaskboardTask, column: string, index: number) {
    if (readOnly || busy || !board) return;
    setBusy(true);
    setError("");
    setBoard(current => current
      ? {...current, tasks: moveCard(current.tasks, task.id, column, index)}
      : current);
    try {
      await api(`taskboard-tasks/${encodeURIComponent(task.id)}:move`, "POST", {
        column, index, expected_revision: task.revision,
      });
      await load();
      showToast(`Moved ${task.title} to ${columnTitle(columns, column)}`);
    } catch (cause) {
      const message = errorMessage(cause);
      // Authoritative reload: never restore a closure snapshot that could
      // overwrite a refresh which landed while the move was in flight.
      await load();
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  function dropOnColumn(event: React.DragEvent, columnId: string) {
    event.preventDefault();
    if (readOnly) return;
    const id = event.dataTransfer.getData("text/plain") || draggingId;
    setDraggingId(null);
    if (!id || !board) return;
    const task = board.tasks.find(item => item.id === id);
    if (!task) return;
    const count = columnTaskCount(board.tasks, columnId);
    const index = task.column === columnId ? Math.max(0, count - 1) : count;
    if (task.column === columnId && task.position === index) return;
    void moveTask(task, columnId, index);
  }

  function dropOnCard(event: React.DragEvent, target: TaskboardTask) {
    event.preventDefault();
    event.stopPropagation();
    if (readOnly) return;
    const id = event.dataTransfer.getData("text/plain") || draggingId;
    setDraggingId(null);
    if (!id || !board || id === target.id) return;
    const task = board.tasks.find(item => item.id === id);
    if (!task) return;
    const index = dropOnCardIndex(board.tasks, id, target.id);
    void moveTask(task, target.column, index);
  }

  async function submitCreate(event: React.FormEvent) {
    event.preventDefault();
    if (readOnly) return;
    const title = createTitle.trim();
    if (!title) {
      setCreateError("A task needs a title.");
      createInputRef.current?.focus();
      return;
    }
    setCreateError("");
    const column = columns.some(item => item.id === createColumn) ? createColumn : (columns[0]?.id ?? "backlog");
    const priority = PRIORITY_ORDER.includes(createPriority) ? createPriority : "medium";
    const saved = await createTask({title, column, priority}, true);
    if (saved) {
      setCreateTitle("");
      setCreatePriority("medium");
      setCreateOpen(false);
      setCreateError("");
      if (activeTab !== "all" && activeTab !== column) setTab(column);
      if (query.trim()) setQuery("");
      showToast(`Created ${title} in ${columnTitle(columns, column)}`);
    }
  }

  function setPerspective(key: string) {
    if (key !== "all" && !columns.some(column => column.id === key)) return;
    setTab(key);
  }

  function onTabKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const buttons = Array.from(tablistRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    let next = index;
    if (event.key === "ArrowLeft") next = (index - 1 + buttons.length) % buttons.length;
    if (event.key === "ArrowRight") next = (index + 1) % buttons.length;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = buttons.length - 1;
    const key = buttons[next]?.dataset.tab;
    if (key) {
      setPerspective(key);
      window.requestAnimationFrame(() => {
        const current = tablistRef.current?.querySelector<HTMLButtonElement>(`[role="tab"][data-tab="${key}"]`);
        current?.focus();
      });
    }
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const typing = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA"
        || target.tagName === "SELECT" || target.isContentEditable);
      if (event.key === "Escape") {
        if (deleteTarget) return;
        if (selectedId) { setSelectedId(null); event.preventDefault(); return; }
        if (createOpen) { closeCreate(); event.preventDefault(); return; }
        if (query.trim()) { setQuery(""); event.preventDefault(); return; }
        return;
      }
      if ((event.ctrlKey || event.metaKey) && (event.key === "k" || event.key === "K")) {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (!typing && !event.ctrlKey && !event.metaKey && !event.altKey && (event.key === "n" || event.key === "N")) {
        if (!readOnly && board && !selectedId && !createOpen && deleteTarget === null && !busy) {
          event.preventDefault();
          openCreate();
        }
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  });

  const tabs: {key: string; label: string; count: number}[] = [
    {key: "all", label: "All tasks", count: allCount},
    ...stageCounts.map(stage => ({key: stage.id, label: stage.title, count: stage.visible})),
  ];

  const targetColumnId = createOpen ? createColumn
    : (activeTab !== "all" ? activeTab : (columns[0]?.id ?? "backlog"));
  const targetColumnLabel = columnTitle(columns, targetColumnId);
  let newTaskHint: string;
  if (readOnly) newTaskHint = "Observer view is read-only. New task is disabled.";
  else if (!board) newTaskHint = loading
    ? "Loading task board... New task is paused until the board is ready."
    : "The board is not ready. Refresh reads it again.";
  else if (activeTab === "all") newTaskHint = `Adds to ${targetColumnLabel} while All tasks is active`;
  else if (targetColumnId === activeTab) newTaskHint = `Adds to ${targetColumnLabel} · the active perspective`;
  else newTaskHint = `Adds to ${targetColumnLabel} · chosen in the form`;

  let createHint = "";
  if (createOpen) {
    if (activeTab === "all") {
      createHint = targetColumnId === (columns[0]?.id ?? "backlog")
        ? `Starts in ${targetColumnLabel}, the default while All tasks is active.`
        : `Starts in ${targetColumnLabel}, chosen from the ${targetColumnLabel} column.`;
    } else if (createColumn === activeTab) {
      createHint = `Starts in ${targetColumnLabel}, the stage of the active ${targetColumnLabel} perspective.`;
    } else {
      createHint = `Starts in ${targetColumnLabel}. After creating, the board opens the ${targetColumnLabel} perspective to show it.`;
    }
  }

  const focusIndex = focusColumn ? columns.findIndex(column => column.id === focusColumn.id) : -1;

  function noResultsState() {
    const scopeTotal = activeTab === "all" ? totalTasks : focusTasks.length;
    const scopeName = activeTab === "all" ? "All tasks" : (focusColumn?.title ?? "this perspective");
    return <div className="tb-state tb-state-noresults" data-testid="tb-no-results">
      <span className="tb-state-icon" aria-hidden="true"><Search className="tb-ico" aria-hidden="true"/></span>
      <p className="tb-state-kicker">No matches</p>
      <h3 className="tb-state-title">No matching tasks</h3>
      <p className="tb-state-sub">0 of {scopeTotal} cards match &quot;{query.trim()}&quot; in {scopeName}. Try another word, or clear the search to bring every card back.</p>
      <div className="tb-state-actions">
        <button type="button" className="tb-btn tb-btn-primary" onClick={() => {
          setQuery("");
          window.requestAnimationFrame(() => searchRef.current?.focus());
        }}>Clear search</button>
        {activeTab !== "all" && <button type="button" className="tb-btn tb-btn-quiet"
          onClick={() => setPerspective("all")}>View all tasks</button>}
      </div>
    </div>;
  }

  function focusEmptyState(column: TaskboardColumn) {
    return <div className="tb-state tb-state-focus" data-testid="tb-focus-empty">
      <span className="tb-state-icon" aria-hidden="true"><Plus className="tb-ico" aria-hidden="true"/></span>
      <p className="tb-state-kicker">{column.title} perspective</p>
      <h3 className="tb-state-title">No cards here yet.</h3>
      <p className="tb-state-sub">This stage is empty. Add a card and it lands in {column.title}.</p>
      <div className="tb-state-actions">
        <button type="button" className="tb-btn tb-btn-primary" disabled={readOnly || busy}
          onClick={() => openCreate(column.id)}>Add task to {column.title}</button>
        <button type="button" className="tb-btn tb-btn-quiet"
          onClick={() => setPerspective("all")}>View all tasks</button>
      </div>
    </div>;
  }

  function renderLane(column: TaskboardColumn) {
    const cards = sortTasks(visibleTasks.filter(task => task.column === column.id));
    const totalInColumn = board ? countByColumn(board.tasks, columns)[column.id] ?? 0 : 0;
    return <section key={column.id} className="tb-column" data-testid="tb-column"
      data-column={column.id} aria-label={`${column.title} column`}
      onDragOver={event => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      }} onDrop={event => dropOnColumn(event, column.id)}>
      <header className="tb-column-head">
        <span className="tb-lane-mark" aria-hidden="true"/>
        <h3 className="tb-lane-name">{column.title}</h3>
        <span className="tb-count count-pill" data-testid={`tb-count-${column.id}`}
          title={`${cards.length} of ${totalInColumn} cards shown`}>{cards.length}</span>
        <button type="button" className="tb-lane-add" disabled={readOnly || busy || !board}
          aria-label={`Add task to ${column.title} column`} title={`Add task to ${column.title}`}
          onClick={() => openCreate(column.id)}><Plus className="tb-ico" aria-hidden="true"/></button>
      </header>
      <div className="tb-column-cards">
        {cards.map(task => {
          const columnIndex = columns.findIndex(item => item.id === task.column);
          const prev = columnIndex > 0 ? columns[columnIndex - 1] : null;
          const next = columnIndex >= 0 && columnIndex < columns.length - 1
            ? columns[columnIndex + 1] : null;
          const assignee = assigneeName(board?.agents ?? [], task.assignee_id);
          const overdue = isOverdue(task.due_date);
          return <article key={task.id} className={`tb-card${draggingId === task.id ? " is-dragging" : ""}`}
            data-testid="tb-card" data-task={task.id} data-column={task.column}
            data-priority={task.priority} data-selected={task.id === selectedId ? "true" : "false"}
            draggable={!busy && !readOnly}
            onDragStart={event => {
              if (readOnly) return;
              event.dataTransfer.setData("text/plain", task.id);
              event.dataTransfer.effectAllowed = "move";
              setDraggingId(task.id);
            }}
            onDragEnd={() => setDraggingId(null)}
            onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; }}
            onDrop={event => dropOnCard(event, task)}>
            <div className="tb-card-top">
              <span className={`tb-priority tb-pri-${task.priority}`} data-priority={task.priority}>
                {task.priority === "urgent" && <span className="tb-bang" aria-hidden="true">!</span>}
                {PRIORITY_LABEL[task.priority]}
              </span>
              {hasUnsaved(task) && <span className="tb-unsaved">unsaved</span>}
              <span className="tb-card-move">
                {prev && <button type="button" aria-label={`Move ${task.title} to ${prev.title}`}
                  title={`Move to ${prev.title}`} disabled={busy || readOnly}
                  onClick={() => void moveTask(task, prev.id, columnTaskCount(board?.tasks ?? [], prev.id))}>
                  <ChevronLeft className="tb-ico" aria-hidden="true"/>
                </button>}
                {next && <button type="button" aria-label={`Move ${task.title} to ${next.title}`}
                  title={`Move to ${next.title}`} disabled={busy || readOnly}
                  onClick={() => void moveTask(task, next.id, columnTaskCount(board?.tasks ?? [], next.id))}>
                  <ChevronRight className="tb-ico" aria-hidden="true"/>
                </button>}
              </span>
            </div>
            <button type="button" className="tb-card-main" onClick={() => openDetail(task.id)}>
              <span className="tb-card-title">{task.title}</span>
              <span className="tb-card-meta">
                <span className={`tb-who${task.assignee_id ? "" : " is-none"}`}>
                  {task.assignee_id && <span className="tb-who-av" aria-hidden="true">{assigneeInitial(assignee)}</span>}
                  {assignee}
                </span>
                {task.due_date && <span className={`tb-due${overdue ? " is-overdue" : ""}`}>
                  <time dateTime={task.due_date}>{task.due_date}</time>{overdue ? " overdue" : ""}
                </span>}
              </span>
              {Boolean(task.labels?.length) && <span className="tb-labels">
                {task.labels.map(label => <span key={label} className="tb-label">{label}</span>)}
              </span>}
            </button>
          </article>;
        })}
        {board && board.tasks.length > 0 && cards.length === 0 && <p className="tb-column-empty">
          {q ? "No matching cards here." : "No cards here yet."}</p>}
      </div>
    </section>;
  }

  function renderFocusCard(task: TaskboardTask) {
    const columnIndex = columns.findIndex(item => item.id === task.column);
    const prev = columnIndex > 0 ? columns[columnIndex - 1] : null;
    const next = columnIndex >= 0 && columnIndex < columns.length - 1 ? columns[columnIndex + 1] : null;
    const assignee = assigneeName(board?.agents ?? [], task.assignee_id);
    const overdue = isOverdue(task.due_date);
    return <article key={task.id} className="tb-fcard" data-testid="tb-card" data-task={task.id}
      data-column={task.column} data-priority={task.priority}
      data-selected={task.id === selectedId ? "true" : "false"}
      onClick={event => {
        const target = event.target as HTMLElement;
        if (target.closest("button")) return;
        openDetail(task.id);
      }}>
      <div className="tb-fcard-body">
        <div className="tb-fcard-top">
          <span className={`tb-priority tb-pri-${task.priority}`} data-priority={task.priority}>
            {task.priority === "urgent" && <span className="tb-bang" aria-hidden="true">!</span>}
            {PRIORITY_LABEL[task.priority]}
          </span>
          {hasUnsaved(task) && <span className="tb-unsaved">unsaved</span>}
          {Boolean(task.labels?.length) && <span className="tb-labels">
            {task.labels.map(label => <span key={label} className="tb-label">{label}</span>)}
          </span>}
        </div>
        <button type="button" className="tb-fcard-title tb-card-main"
          onClick={() => openDetail(task.id)}>{task.title}</button>
        <div className="tb-fcard-meta">
          <span className={`tb-who${task.assignee_id ? "" : " is-none"}`}>
            {task.assignee_id && <span className="tb-who-av" aria-hidden="true">{assigneeInitial(assignee)}</span>}
            {assignee}
          </span>
          {task.due_date ? <span className={`tb-due${overdue ? " is-overdue" : ""}`}>
            <time dateTime={task.due_date}>{task.due_date}</time>{overdue ? " overdue" : ""}
          </span> : <span className="tb-due is-none">No due date</span>}
          <span className="tb-rev">Revision {task.revision}</span>
        </div>
      </div>
      <div className="tb-fcard-side">
        <div className="tb-fcard-moves">
          {prev && <button type="button" className="tb-mvpill" disabled={busy || readOnly}
            aria-label={`Move ${task.title} to ${prev.title}`}
            onClick={() => void moveTask(task, prev.id, columnTaskCount(board?.tasks ?? [], prev.id))}>
            <ChevronLeft className="tb-ico" aria-hidden="true"/>{prev.title}
          </button>}
          {next && <button type="button" className="tb-mvpill tb-mv-next" disabled={busy || readOnly}
            aria-label={`Move ${task.title} to ${next.title}`}
            onClick={() => void moveTask(task, next.id, columnTaskCount(board?.tasks ?? [], next.id))}>
            {next.title}<ChevronRight className="tb-ico" aria-hidden="true"/>
          </button>}
        </div>
        <button type="button" className="tb-fcard-open" onClick={() => openDetail(task.id)}>Open details</button>
      </div>
    </article>;
  }

  const focusCountLabel = q
    ? `${visibleFocus.length} of ${focusTasks.length} cards`
    : `${focusTasks.length} ${focusTasks.length === 1 ? "card" : "cards"}`;

  return <section className="taskboard-view" data-testid="taskboard" data-project={project}
    data-role={role} data-perspective={activeTab} aria-busy={loading || busy} aria-label="Task board">
    {readOnly && <div className="tb-ro-banner" data-testid="tb-readonly" role="status">
      <span className="tb-ro-badge" aria-hidden="true"><Eye className="tb-ico" aria-hidden="true"/></span>
      <p><strong>Observer view is read-only.</strong> New task, move, save and delete controls are disabled. Cards still open for reading.</p>
    </div>}

    <header className="surface-head tb-head">
      <div className="surface-head-text tb-head-text">
        <p className="tb-eyebrow">Work · Task board</p>
        <div className="tb-title-row">
          <h2>Task board</h2>
          {board && <span className="tb-total-badge" data-testid="tb-total" aria-live="polite"
            title="Cards in this window">{board.tasks.length} {board.tasks.length === 1 ? "card" : "cards"}</span>}
        </div>
        <p className="surface-head-note tb-note">Drag cards between columns, or use the arrow buttons on each card.
          Moves are revision-fenced and saved to the project.</p>
      </div>
      <div className="surface-head-actions tb-head-actions">
        {role === "admin" && <Decisions project={project} source={selectedTask
          ? {kind: "taskboard_task", id: selectedTask.id, revision: selectedTask.revision} : undefined}/>}
        <button type="button" className="tb-btn tb-btn-soft" disabled={loading || busy}
          aria-busy={loading} onClick={() => void load()}><RefreshCw className="tb-ico" aria-hidden="true"/>Refresh</button>
      </div>
    </header>

    <section className="tb-deck" aria-label="Task perspectives and actions">
      <div className="tb-deck-top">
        <div className="tb-tabwell" role="tablist" aria-label={`Task perspectives, ${activeTab === "all" ? "All tasks" : columnTitle(columns, activeTab)} selected`}
          ref={tablistRef} onKeyDown={onTabKeyDown}>
          {tabs.map(item => {
            const active = activeTab === item.key;
            return <button key={item.key} type="button" role="tab"
              id={`tb-ptab-${item.key}`} data-tab={item.key} data-testid={`tb-tab-${item.key}`}
              className={`tb-ptab${active ? " is-active" : ""}`} aria-selected={active}
              aria-controls="tb-stage" tabIndex={active ? 0 : -1}
              onClick={() => setPerspective(item.key)}>
              {item.label} <span className="tb-tab-n">{item.count}</span>
            </button>;
          })}
        </div>
        <div className="tb-searchzone">
          {q && board && <span className="tb-matchcount" aria-live="polite">{visibleTasks.length} of {totalTasks} shown</span>}
          <div className="tb-search">
            <Search className="tb-ico" aria-hidden="true"/>
            <input ref={searchRef} type="search" placeholder="Search tasks..." aria-label="Search tasks"
              value={query} autoComplete="off" spellCheck={false} onChange={e => setQuery(e.target.value)}/>
            {q && <button type="button" className="tb-search-clear" aria-label="Clear search input"
              title="Clear search" onClick={() => {
                setQuery("");
                window.requestAnimationFrame(() => searchRef.current?.focus());
              }}>Clear</button>}
          </div>
        </div>
      </div>
      <button type="button" className="tb-newtask" data-testid="tb-new-task"
        aria-expanded={createOpen} aria-controls="tb-create-form" aria-keyshortcuts="N"
        disabled={readOnly || !board || loading} onClick={() => {
          if (createOpen) createInputRef.current?.focus();
          else openCreate();
        }}>
        <span className="tb-newtask-plus" aria-hidden="true"><Plus className="tb-ico" aria-hidden="true"/></span>
        <span className="tb-newtask-text">
          <span className="tb-newtask-label">New task</span>
          <span className="tb-newtask-hint">{newTaskHint}</span>
        </span>
        <span className="tb-newtask-key" aria-hidden="true">N</span>
      </button>
    </section>

    {createOpen && !readOnly && <form id="tb-create-form" className="tb-create" noValidate
      aria-label="New task form" onSubmit={e => void submitCreate(e)}>
      <div className="tb-create-head">
        <div>
          <p className="tb-eyebrow">New task</p>
          <p className="tb-create-hint">{createHint}</p>
        </div>
        <button type="button" className="tb-icon-btn" aria-label="Close new task form"
          title="Close new task form" onClick={closeCreate}><X className="tb-ico" aria-hidden="true"/></button>
      </div>
      <div className="tb-create-fields">
        <input ref={createInputRef} className="tb-field tb-cf-title" type="text" value={createTitle}
          maxLength={160} placeholder="What needs doing?" aria-label="New task title" autoComplete="off"
          disabled={readOnly} onChange={e => {
            setCreateTitle(e.target.value);
            if (e.target.value.trim()) setCreateError("");
          }}/>
        <select className="tb-field tb-cf-col" aria-label="New task column" value={createColumn}
          disabled={readOnly} onChange={e => setCreateColumn(e.target.value)}>
          {columns.map(column => <option key={column.id} value={column.id}>{column.title}</option>)}
        </select>
        <select className="tb-field tb-cf-pri" aria-label="New task priority" value={createPriority}
          disabled={readOnly} onChange={e => setCreatePriority(e.target.value as TaskPriority)}>
          {PRIORITY_ORDER.map(item => <option key={item} value={item}>{PRIORITY_LABEL[item]}</option>)}
        </select>
        <button type="submit" className="tb-btn tb-btn-primary" disabled={busy}>
          {busy ? "Creating..." : "Create task"}
        </button>
        <button type="button" className="tb-btn tb-btn-quiet" onClick={closeCreate}>Cancel</button>
      </div>
      {createError && <p className="tb-field-error" role="alert">{createError}</p>}
    </form>}

    {error && <div className="tb-errorbar" role="alert">
      <p className="tb-error" data-testid="tb-error">{error}</p>
      {!loading && <button type="button" className="tb-btn tb-btn-soft tb-btn-sm"
        onClick={() => void load()}>Retry</button>}
    </div>}
    {board?.truncated && <span className="tb-truncated" data-testid="tb-truncated">
      Showing the first {board.limits.tasks} cards; this project has more.</span>}

    <div className={`tb-stage${loading && board ? " is-busy" : ""}`} id="tb-stage" role="tabpanel"
      aria-label="Task board content" tabIndex={-1} aria-busy={loading}>
      {!board && loading && <div className="tb-state tb-state-loading" role="status">
        <div className="tb-spinner" aria-hidden="true"/>
        <p className="tb-state-kicker">Loading</p>
        <h3 className="tb-state-title">Loading task board...</h3>
        <p className="tb-state-sub">Reading cards from the project store. The last known board stays in memory until the read completes.</p>
      </div>}

      {board && activeTab === "all" && board.tasks.length === 0 && <div className="tb-empty" data-testid="tb-empty">
        <SquareKanban className="tb-empty-icon" aria-hidden="true"/>
        <p>No cards yet.</p>
        <small>{readOnly ? "Cards created by the team will appear in these columns."
          : "Create the first card; every column stays a drop target."}</small>
        {!readOnly && <button type="button" className="tb-btn tb-btn-primary" disabled={busy}
          onClick={() => openCreate()}><Plus className="tb-ico" aria-hidden="true"/>Add your first task</button>}
      </div>}

      {board && activeTab === "all" && board.tasks.length > 0 && q && visibleTasks.length === 0 && noResultsState()}

      {board && activeTab === "all" && (board.tasks.length === 0 || visibleTasks.length > 0)
        && <div className="tb-columns" data-testid="tb-columns">
          {columns.map(column => renderLane(column))}
        </div>}

      {board && focusColumn && focusTasks.length === 0 && focusEmptyState(focusColumn)}

      {board && focusColumn && focusTasks.length > 0 && q && visibleFocus.length === 0 && noResultsState()}

      {board && focusColumn && focusTasks.length > 0 && visibleFocus.length > 0
        && <section className="tb-focus" aria-labelledby="tb-focus-title">
          <div className="tb-focus-head">
            <div className="tb-focus-intro">
              <p className="tb-eyebrow">Focused perspective · stage {focusIndex + 1} of {columns.length}</p>
              <div className="tb-focus-title-row">
                <h3 id="tb-focus-title">{focusColumn.title}</h3>
                <span className="tb-focus-count" data-testid="tb-focus-count">{focusCountLabel}</span>
              </div>
              <p className="tb-focus-desc">{stageDescription(focusColumn.title, focusIndex)}</p>
            </div>
            <div className="tb-focus-side">
              <div className="tb-stage-flow" aria-label={`Stage ${focusIndex + 1} of ${columns.length} in the workflow`}>
                {stageCounts.map((stage, index) => {
                  const current = stage.id === focusColumn.id;
                  return <React.Fragment key={stage.id}>
                    {index > 0 && <span className="tb-flow-sep" aria-hidden="true"/>}
                    <span className={`tb-flow-step${current ? " is-current" : ""}`}
                      data-testid="tb-flow-step" aria-current={current ? "step" : undefined}>
                      {stage.title} <span className="tb-flow-n">{stage.total}</span>
                    </span>
                  </React.Fragment>;
                })}
              </div>
              <button type="button" className="tb-btn tb-btn-primary tb-focus-add" disabled={readOnly || busy || !board}
                aria-label={`Add task to ${focusColumn.title}`}
                onClick={() => openCreate(focusColumn.id)}>
                <Plus className="tb-ico" aria-hidden="true"/>Add task to {focusColumn.title}
              </button>
            </div>
          </div>
          <div className="tb-focus-list">
            {visibleFocus.map(task => renderFocusCard(task))}
          </div>
        </section>}
    </div>

    {selectedTask && board && <TaskDetail task={selectedTask} board={board}
      draft={draftFor(selectedTask)} onDraftChange={patch => updateDraft(selectedTask, patch)}
      busy={busy} error={error} readOnly={readOnly} project={project}
      admin={role === "admin"} canTriage={canTriage}
      onTriage={task => setIntake({project, source: {
        kind: "taskboard_task", id: task.id, revision: task.revision,
      }})}
      onChanged={() => { void load(); }} onSave={saveTask}
      onDeleteRequest={() => setDeleteTarget(selectedTask)}
      onClose={() => setSelectedId(null)} onOpenAgent={onOpenAgent}/>}

    {activeIntake && <IntakeDrawer project={project} role={role} source={activeIntake}
      agents={agents.length ? agents : (board?.agents ?? [])}
      onClose={() => setIntake(null)}/>}

    <ConfirmDialog open={deleteTarget !== null}
      title={`Delete "${deleteTarget?.title ?? ""}"?`}
      body="This removes the card from the board for everyone in this project."
      confirmLabel="Delete task" danger busy={busy}
      onConfirm={() => { const task = deleteTarget; setDeleteTarget(null);
        if (task) void deleteTask(task); }}
      onCancel={() => { if (!busy) setDeleteTarget(null); }}/>

    {toast && <div className="tb-toast" role="status" aria-live="polite" data-testid="tb-toast">{toast}</div>}
  </section>;
}
