import {Decisions} from "./Decisions";
/**
 * Built-in kanban taskboard.
 *
 * Cards are canonical taskboard_task resources. The view supports native drag
 * and drop on desktop, explicit previous/next column buttons on every card
 * (keyboard and touch accessible), and a detail form with column select, edit
 * and delete. Moves are optimistic and revert when the server refuses them.
 */
import React, {useCallback, useEffect, useId, useMemo, useRef, useState} from "react";
import {
  ChevronLeft, ChevronRight, Plus, RefreshCw, SquareKanban, Trash2,
} from "lucide-react";
import {api, ApiError} from "./api";
import {ConfirmDialog} from "./ConfirmDialog";
import {TaskBoardDecisionAdvice} from "./TaskBoardDecisionAdvice";
import {
  PRIORITY_LABEL, PRIORITY_ORDER, asTaskboardPayload, assigneeName, columnTaskCount,
  dropOnCardIndex, isOverdue, moveCard, parseLabels, tasksByColumn,
  type TaskPriority, type TaskboardPayload, type TaskboardTask,
} from "./taskboard-model";
import "./taskboard.css";
import "./primitives.css";

export type TaskBoardViewProps = {
  project: string;
  role: string;
  refreshVersion?: number;
  permissionKey?: string;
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

function errorMessage(cause: unknown) {
  return cause instanceof ApiError ? cause.message : String(cause);
}

const PRIORITY_TONE: Record<TaskPriority, string> = {low: "", medium: "chip--accent",
  high: "chip--warn", urgent: "chip--danger"};

function TaskDetail({task, board, draft, busy, error, readOnly, project, admin, onChanged, onSave, onDraftChange, onDeleteRequest, onClose, onOpenAgent}: {
  task: TaskboardTask;
  board: TaskboardPayload;
  draft: TaskDraft;
  busy: boolean;
  error: string;
  readOnly: boolean;
  project: string;
  admin: boolean;
  onChanged: () => void;
  onSave: (task: TaskboardTask, body: TaskPayload) => Promise<boolean>;
  onDraftChange: (patch: Partial<TaskDraft>) => void;
  onDeleteRequest: () => void;
  onClose: () => void;
  onOpenAgent?: (id: string) => void;
}) {
  const [localError, setLocalError] = useState("");
  const fieldId = useId();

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

  return <aside className="tb-detail" data-testid="tb-detail" data-task={task.id}>
    <header className="tb-detail-head">
      <h3>Task details</h3>
      <button type="button" className="tb-icon-btn" aria-label="Close task details" onClick={onClose}>×</button>
    </header>
    {readOnly && <p className="tb-note" data-testid="tb-readonly">Observer view is read-only.</p>}
    {!readOnly && <p className="tb-draft-note" data-testid="tb-draft-note">Edits are kept if you switch cards; Save changes commits them.</p>}
    {(localError || error) && <p className="tb-error" role="alert">{localError || error}</p>}
    <form className="tb-form" onSubmit={e => void submit(e)}>
      <label htmlFor={`${fieldId}-title`}>Title</label>
      <input id={`${fieldId}-title`} type="text" value={draft.title} maxLength={160} required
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
      <div className="tb-form-row">
        <div>
          <label htmlFor={`${fieldId}-labels`}>Labels</label>
          <input id={`${fieldId}-labels`} type="text" value={draft.labels} maxLength={300}
            placeholder="frontend, auth" disabled={readOnly}
            onChange={e => onDraftChange({labels: e.target.value})}/>
        </div>
        <div>
          <label htmlFor={`${fieldId}-due`}>Due date</label>
          <input id={`${fieldId}-due`} type="date" value={draft.dueDate} disabled={readOnly}
            onChange={e => onDraftChange({dueDate: e.target.value})}/>
        </div>
      </div>
      {!readOnly && <div className="tb-detail-actions">
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "Saving…" : "Save changes"}
        </button>
        <button type="button" className="tb-delete" disabled={busy}
          onClick={onDeleteRequest}><Trash2 className="ui-icon" aria-hidden="true"/>Delete</button>
      </div>}
    </form>
    <TaskBoardDecisionAdvice project={project} task={task} admin={admin} onChanged={onChanged}/>
    <p className="tb-note">Revision {task.revision}{task.created_at ? ` · created ${new Date(task.created_at).toLocaleString()}` : ""}</p>
  </aside>;
}

export function TaskBoardView({project, role, refreshVersion = 0, permissionKey = "",
  onOpenAgent}: TaskBoardViewProps) {
  const [board, setBoard] = useState<TaskboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [addingColumn, setAddingColumn] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [createTitle, setCreateTitle] = useState("");
  const [createColumn, setCreateColumn] = useState("backlog");
  const [createPriority, setCreatePriority] = useState<TaskPriority>("medium");
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TaskboardTask | null>(null);
  const [drafts, setDrafts] = useState<Record<string, TaskDraft>>({});
  const generation = useRef(0);
  const mounted = useRef(true);
  const lastProject = useRef("");
  const readOnly = role === "observer";

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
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
      setAddingColumn(null);
      setCreateOpen(false);
      setDrafts({});
    }
    setError("");
    void load();
  }, [load, permissionKey, refreshVersion]);

  const selectedTask = useMemo(
    () => board?.tasks.find(task => task.id === selectedId) ?? null,
    [board, selectedId]);

  function draftFor(task: TaskboardTask): TaskDraft { return drafts[task.id] ?? baseDraft(task); }
  function updateDraft(task: TaskboardTask, patch: Partial<TaskDraft>) {
    setDrafts(current => ({...current, [task.id]: {...(current[task.id] ?? baseDraft(task)), ...patch}}));
  }
  function clearDraft(taskId: string) {
    setDrafts(current => { if (!(taskId in current)) return current;
      const next = {...current}; delete next[taskId]; return next; });
  }

  async function createTask(body: Record<string, unknown>, openDetail = true) {
    if (readOnly) return null;
    setBusy(true);
    setError("");
    try {
      const saved = await api<TaskboardTask>(
        `projects/${encodeURIComponent(project)}/taskboard-tasks`, "POST", body);
      await load();
      if (openDetail && saved?.id) setSelectedId(saved.id);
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

  async function submitQuickAdd(event: React.FormEvent, column: string) {
    event.preventDefault();
    if (readOnly || !newTitle.trim()) return;
    const saved = await createTask({title: newTitle.trim(), column}, false);
    if (saved) {
      setNewTitle("");
      setAddingColumn(null);
    }
  }

  async function submitCreate(event: React.FormEvent) {
    event.preventDefault();
    if (readOnly || !createTitle.trim()) return;
    const saved = await createTask({
      title: createTitle.trim(), column: createColumn, priority: createPriority,
    });
    if (saved) {
      setCreateTitle("");
      setCreateOpen(false);
    }
  }

  return <section className="taskboard-view" data-testid="taskboard" data-project={project}
    data-role={role} aria-busy={loading || busy} aria-label="Task board">
    <header className="surface-head tb-head">
      <div className="surface-head-text tb-head-text">
        <h2><SquareKanban className="ui-icon" aria-hidden="true"/>Task board
          {board && <span className="surface-count count-pill" data-testid="tb-total"
            title="Cards in this window">{board.tasks.length}</span>}</h2>
        <p className="surface-head-note tb-note">Drag cards between columns, or use the arrow buttons on each card.
          Moves are revision-fenced and saved to the project.</p>
      </div>
      <div className="surface-head-actions tb-head-actions">
        {role==="admin" && <Decisions project={project} source={selectedTask?
          {kind:"taskboard_task",id:selectedTask.id,revision:selectedTask.revision}:undefined}/>}
        <button type="button" className="outline-button" disabled={loading || busy || readOnly}
          title={readOnly ? "Observer view is read-only" : undefined}
          onClick={() => setCreateOpen(open => !open)}>
          <Plus className="ui-icon" aria-hidden="true"/>{createOpen ? "Close new task" : "New task"}
        </button>
        <button type="button" className="outline-button" disabled={loading || busy}
          onClick={() => void load()}><RefreshCw className="ui-icon" aria-hidden="true"/>Refresh</button>
      </div>
    </header>

    {readOnly && <p className="tb-note" data-testid="tb-readonly">Observer view is read-only.</p>}
    {createOpen && !readOnly && <form className="tb-create" onSubmit={e => void submitCreate(e)}>
      <input aria-label="New task title" type="text" value={createTitle} maxLength={160}
        placeholder="What needs doing?" required onChange={e => setCreateTitle(e.target.value)}/>
      <select aria-label="New task column" value={createColumn}
        onChange={e => setCreateColumn(e.target.value)}>
        {(board?.columns ?? []).map(column => <option key={column.id} value={column.id}>{column.title}</option>)}
      </select>
      <select aria-label="New task priority" value={createPriority}
        onChange={e => setCreatePriority(e.target.value as TaskPriority)}>
        {PRIORITY_ORDER.map(item => <option key={item} value={item}>{PRIORITY_LABEL[item]}</option>)}
      </select>
      <button type="submit" className="primary" disabled={busy || !createTitle.trim()}>
        {busy ? "Creating…" : "Create task"}
      </button>
    </form>}

    {error && <p className="tb-error" role="alert" data-testid="tb-error">{error}</p>}
    {board?.truncated && <span className="tb-truncated" data-testid="tb-truncated">
      Showing the first {board.limits.tasks} cards; this project has more.</span>}

    <div className="tb-body" data-open={selectedTask ? "true" : "false"}>
      <div className="tb-columns" data-testid="tb-columns">
        {(board?.columns ?? []).map(column => {
          const cards = board ? tasksByColumn(board, column.id) : [];
          return <section key={column.id} className="tb-column" data-testid="tb-column"
            data-column={column.id} aria-label={`${column.title} column`}>
            <header className="tb-column-head">
              <h3>{column.title}</h3>
              <span className="tb-count count-pill" data-testid={`tb-count-${column.id}`}>{cards.length}</span>
            </header>
            <div className="tb-column-cards" onDragOver={event => {
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
            }} onDrop={event => dropOnColumn(event, column.id)}>
              {cards.map(task => {
                const columns = board?.columns ?? [];
                const columnIndex = columns.findIndex(item => item.id === task.column);
                const prev = columnIndex > 0 ? columns[columnIndex - 1] : null;
                const next = columnIndex >= 0 && columnIndex < columns.length - 1
                  ? columns[columnIndex + 1] : null;
                return <article key={task.id} className="tb-card" data-testid="tb-card"
                  data-task={task.id} data-column={task.column} data-priority={task.priority}
                  data-selected={task.id === selectedId ? "true" : "false"}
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
                  <button type="button" className="tb-card-main"
                    onClick={() => setSelectedId(task.id === selectedId ? null : task.id)}>
                    <span className="tb-card-title">{task.title}</span>
                    <span className="tb-card-meta">
                      <span className={`tb-priority chip ${PRIORITY_TONE[task.priority]}`} data-priority={task.priority}>
                        {PRIORITY_LABEL[task.priority]}</span>
                      {task.assignee_id && <span>{assigneeName(board?.agents ?? [], task.assignee_id)}</span>}
                      {task.due_date && <span className={isOverdue(task.due_date) ? "tb-overdue" : ""}>
                        <time dateTime={task.due_date}>{task.due_date}</time></span>}
                    </span>
                    {Boolean(task.labels?.length) && <span className="tb-labels">
                      {task.labels.map(label => <span key={label} className="tb-label chip chip--accent">{label}</span>)}
                    </span>}
                  </button>
                  <div className="tb-card-move">
                    <button type="button" aria-label={`Move ${task.title} to ${prev?.title ?? "previous column"}`}
                      disabled={busy || readOnly || !prev}
                      onClick={() => prev && void moveTask(task, prev.id, columnTaskCount(board?.tasks ?? [], prev.id))}>
                      <ChevronLeft className="ui-icon" aria-hidden="true"/>
                    </button>
                    <button type="button" aria-label={`Move ${task.title} to ${next?.title ?? "next column"}`}
                      disabled={busy || readOnly || !next}
                      onClick={() => next && void moveTask(task, next.id, columnTaskCount(board?.tasks ?? [], next.id))}>
                      <ChevronRight className="ui-icon" aria-hidden="true"/>
                    </button>
                  </div>
                </article>;
              })}
              {cards.length === 0 && (board?.tasks.length ?? 0) > 0 && <p className="tb-column-empty">No cards here yet.</p>}
              {!readOnly && (addingColumn === column.id
                ? <form className="tb-quick-add" onSubmit={e => void submitQuickAdd(e, column.id)}>
                    <input aria-label={`Add task to ${column.title}`} type="text" value={newTitle}
                      maxLength={160} placeholder="Task title" autoFocus
                      onChange={e => setNewTitle(e.target.value)}/>
                    <div>
                      <button type="submit" className="primary" disabled={busy || !newTitle.trim()}>Add</button>
                      <button type="button" onClick={() => { setAddingColumn(null); setNewTitle(""); }}>Cancel</button>
                    </div>
                  </form>
                : <button type="button" className="tb-add" disabled={busy}
                    onClick={() => { setAddingColumn(column.id); setNewTitle(""); }}>
                    <Plus className="ui-icon" aria-hidden="true"/>Add task
                  </button>)}
            </div>
          </section>;
        })}
        {!board && !loading && !error && <div className="tb-empty" data-testid="tb-empty">
          <SquareKanban className="empty-icon" aria-hidden="true"/>
          <p>No taskboard data yet.</p>
          <small>Create a task to start the board.</small>
        </div>}
        {!board && loading && <p className="tb-note" role="status">Loading task board…</p>}
      </div>
      {selectedTask && board && <TaskDetail task={selectedTask} board={board}
        draft={draftFor(selectedTask)} onDraftChange={patch => updateDraft(selectedTask, patch)}
        busy={busy} error={error} readOnly={readOnly} project={project}
        admin={role === "admin"} onChanged={() => { void load(); }} onSave={saveTask}
        onDeleteRequest={() => setDeleteTarget(selectedTask)}
        onClose={() => setSelectedId(null)} onOpenAgent={onOpenAgent}/>}
    </div>
    {board && board.tasks.length === 0 && <div className="tb-empty" data-testid="tb-empty">
      <SquareKanban className="empty-icon" aria-hidden="true"/>
      <p>No cards yet.</p>
      <small>{readOnly ? "Cards created by the team will appear in these columns."
        : "Create the first card; every column stays a drop target."}</small>
      {!readOnly && <button type="button" className="primary" disabled={busy}
        onClick={() => setCreateOpen(true)}><Plus className="ui-icon" aria-hidden="true"/>Add your first task</button>}
    </div>}
    <ConfirmDialog open={deleteTarget !== null}
      title={`Delete "${deleteTarget?.title ?? ""}"?`}
      body="This removes the card from the board for everyone in this project."
      confirmLabel="Delete task" danger busy={busy}
      onConfirm={() => { const task = deleteTarget; setDeleteTarget(null);
        if (task) void deleteTask(task); }}
      onCancel={() => { if (!busy) setDeleteTarget(null); }}/>
  </section>;
}
