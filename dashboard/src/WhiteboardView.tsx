/**
 * Built-in sticky-note whiteboard.
 *
 * Notes are independent whiteboard_note resources. Dragging updates local
 * coordinates during the gesture and queues one PATCH on pointerup; arrow keys
 * nudge the focused note without dragging. Mutations are serialized through a
 * per-view chain so a blur save, a rapid nudge and a drag finish cannot drop
 * each other or race the same revision. Text saves on blur and failed writes
 * clear the rejected draft and resync from the server.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {GripVertical, Plus, RefreshCw, StickyNote, Trash2} from "lucide-react";
import {api, ApiError} from "./api";
import {ConfirmDialog} from "./ConfirmDialog";
import {
  CANVAS_HEIGHT, CANVAS_WIDTH, WHITEBOARD_COLORS, WHITEBOARD_COLOR_LABEL,
  asWhiteboardPayload, clampNotePosition, nextNotePosition,
  type WhiteboardColor, type WhiteboardNote, type WhiteboardPayload,
} from "./whiteboard-model";
import "./whiteboard.css";
import "./primitives.css";

export type WhiteboardViewProps = {
  project: string;
  role: string;
  refreshVersion?: number;
  permissionKey?: string;
  onError?: (message: string) => void;
};

type NotePatch = Partial<Pick<WhiteboardNote, "text" | "color" | "x" | "y" | "width" | "height">>;

type DragState = {
  id: string;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  width: number;
  height: number;
  moved: boolean;
  currentX: number;
  currentY: number;
};

function errorMessage(cause: unknown) {
  return cause instanceof ApiError ? cause.message : String(cause);
}

export function WhiteboardView({project, role, refreshVersion = 0, permissionKey = ""}: WhiteboardViewProps) {
  const [board, setBoard] = useState<WhiteboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);
  const lastProject = useRef("");
  const dragRef = useRef<DragState | null>(null);
  const notesRef = useRef<WhiteboardNote[]>([]);
  const canonicalRef = useRef<Map<string, WhiteboardNote>>(new Map());
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const readOnly = role === "observer";

  const notes = useMemo(() => board?.notes ?? [], [board]);
  notesRef.current = notes;

  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [fit, setFit] = useState(() => typeof window !== "undefined" && window.innerWidth <= 800);
  const [zoom, setZoom] = useState(1);
  const fitScale = viewportWidth > 0 ? Math.min(1, Math.max(0.2, viewportWidth / CANVAS_WIDTH)) : 1;
  const scale = fit ? fitScale : zoom;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  useEffect(() => {
    const node = viewportRef.current;
    if (!node) return;
    const update = () => setViewportWidth(node.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [board, notes.length]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    const ticket = ++generation.current;
    setLoading(true);
    try {
      const data = await api<unknown>(
        `projects/${encodeURIComponent(project)}/whiteboard`, "GET", undefined,
        undefined, undefined, {signal});
      if (!mounted.current || ticket !== generation.current) return;
      const next = asWhiteboardPayload(data);
      if (!next) {
        setBoard(null);
        setError("The whiteboard response was not understood.");
        return;
      }
      canonicalRef.current = new Map(next.notes.map(note => [note.id, note]));
      notesRef.current = next.notes;
      setBoard(next);
      setError("");
    } catch (cause) {
      if (!mounted.current || ticket !== generation.current) return;
      canonicalRef.current.clear();
      notesRef.current = [];
      setBoard(null);
      setDrafts({});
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
      canonicalRef.current.clear();
      notesRef.current = [];
      setBoard(null);
      setDrafts({});
      setConfirmDelete(null);
      setDraggingId(null);
    }
    setError("");
    void load();
  }, [load, permissionKey, refreshVersion]);

  /** Serialize whiteboard mutations so revisions never race each other. */
  const enqueue = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const run = chainRef.current.then(task, task);
    chainRef.current = run.then(() => undefined, () => undefined);
    setPending(count => count + 1);
    void run.then(() => undefined, () => undefined).finally(() => {
      if (mounted.current) setPending(count => Math.max(0, count - 1));
    });
    return run;
  }, []);

  function applyLocal(noteId: string, changes: Partial<WhiteboardNote>) {
    const currentNotes = notesRef.current;
    if (!currentNotes.some(note => note.id === noteId)) return;
    notesRef.current = currentNotes.map(note => note.id === noteId ? {...note, ...changes} : note);
    setBoard(current => current ? {
      ...current,
      notes: current.notes.map(note => note.id === noteId ? {...note, ...changes} : note),
    } : current);
  }

  const patchNote = useCallback((note: WhiteboardNote, changes: NotePatch) => {
    if (readOnly || !canonicalRef.current.has(note.id)) return Promise.resolve(null);
    applyLocal(note.id, changes);
    return enqueue(async () => {
      const canonical = canonicalRef.current.get(note.id);
      if (!canonical) return null;
      try {
        const saved = await api<WhiteboardNote>(
          `whiteboard-notes/${encodeURIComponent(note.id)}`, "PATCH", {
            expected_revision: canonical.revision, ...changes,
          });
        canonicalRef.current.set(note.id, saved);
        notesRef.current = notesRef.current.map(item => item.id === note.id ? saved : item);
        setBoard(current => current ? {
          ...current,
          notes: current.notes.map(item => item.id === note.id ? saved : item),
        } : current);
        setDrafts(current => {
          if (!(note.id in current)) return current;
          const next = {...current};
          if (next[note.id] === saved.text) delete next[note.id];
          return next;
        });
        setError("");
        return saved;
      } catch (cause) {
        const message = errorMessage(cause);
        // Drop the rejected draft, then resync canonical state before any
        // queued mutation for this note runs.
        setDrafts(current => {
          if (!(note.id in current)) return current;
          const next = {...current};
          delete next[note.id];
          return next;
        });
        await load();
        setError(message);
        return null;
      }
    });
  }, [enqueue, load, readOnly]);

  async function addNote() {
    if (readOnly) return;
    setError("");
    await enqueue(async () => {
      const position = nextNotePosition(notesRef.current.length);
      const color = WHITEBOARD_COLORS[notesRef.current.length % WHITEBOARD_COLORS.length];
      try {
        await api(`projects/${encodeURIComponent(project)}/whiteboard-notes`, "POST", {
          text: "", color, ...position,
        });
        await load();
        setConfirmDelete(null);
      } catch (cause) {
        const message = errorMessage(cause);
        setError(message);
      }
    });
  }

  async function deleteNote(note: WhiteboardNote) {
    if (readOnly) return;
    setError("");
    await enqueue(async () => {
      const canonical = canonicalRef.current.get(note.id) ?? note;
      try {
        await api(`whiteboard-notes/${encodeURIComponent(note.id)}`, "DELETE",
          {expected_revision: canonical.revision});
        canonicalRef.current.delete(note.id);
        setConfirmDelete(null);
        setDrafts(current => {
          if (!(note.id in current)) return current;
          const next = {...current};
          delete next[note.id];
          return next;
        });
        await load();
      } catch (cause) {
        const message = errorMessage(cause);
        setError(message);
        await load();
      }
    });
  }

  function startDrag(event: React.PointerEvent, note: WhiteboardNote) {
    if (readOnly || !canonicalRef.current.has(note.id)) return;
    event.preventDefault();
    const latest = notesRef.current.find(item => item.id === note.id) ?? note;
    const next: DragState = {
      id: latest.id, startX: event.clientX, startY: event.clientY,
      originX: latest.x, originY: latest.y, width: latest.width, height: latest.height,
      moved: false, currentX: latest.x, currentY: latest.y,
    };
    dragRef.current = next;
    setDraggingId(latest.id);
  }

  useEffect(() => {
    if (!draggingId) return;
    function onMove(event: PointerEvent) {
      const drag = dragRef.current;
      if (!drag) return;
      const rawX = event.clientX - drag.startX;
      const rawY = event.clientY - drag.startY;
      if (Math.abs(rawX) > 1 || Math.abs(rawY) > 1) drag.moved = true;
      const factor = scaleRef.current || 1;
      const dx = rawX / factor;
      const dy = rawY / factor;
      const position = clampNotePosition(drag.originX + dx, drag.originY + dy, drag.width, drag.height);
      drag.currentX = position.x;
      drag.currentY = position.y;
      applyLocal(drag.id, position);
    }
    function finish() {
      const drag = dragRef.current;
      dragRef.current = null;
      setDraggingId(null);
      if (!drag || !drag.moved) return;
      const latest = notesRef.current.find(note => note.id === drag.id);
      if (!latest) return;
      void patchNote({...latest, x: drag.currentX, y: drag.currentY}, {
        x: drag.currentX, y: drag.currentY,
      });
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
  }, [draggingId, patchNote]);

  function nudge(event: React.KeyboardEvent, note: WhiteboardNote) {
    if (readOnly || event.target !== event.currentTarget) return;
    const latest = notesRef.current.find(item => item.id === note.id) ?? note;
    const step = event.shiftKey ? 40 : 10;
    let dx = 0;
    let dy = 0;
    if (event.key === "ArrowLeft") dx = -step;
    else if (event.key === "ArrowRight") dx = step;
    else if (event.key === "ArrowUp") dy = -step;
    else if (event.key === "ArrowDown") dy = step;
    else return;
    event.preventDefault();
    const position = clampNotePosition(latest.x + dx, latest.y + dy, latest.width, latest.height);
    void patchNote(latest, position);
  }

  function changeColor(note: WhiteboardNote, color: WhiteboardColor) {
    if (readOnly) return;
    const latest = notesRef.current.find(item => item.id === note.id) ?? note;
    if (color === latest.color) return;
    void patchNote(latest, {color});
  }

  function leaveText(note: WhiteboardNote, draft: string) {
    if (readOnly) return;
    const latest = notesRef.current.find(item => item.id === note.id) ?? note;
    if (draft === latest.text) return;
    void patchNote(latest, {text: draft});
  }

  const busy = pending > 0;
  return <section className="whiteboard-view" data-testid="whiteboard" data-project={project}
    data-role={role} aria-busy={loading || busy} aria-label="Whiteboard">
    <header className="surface-head wb-head">
      <div className="surface-head-text wb-head-text">
        <h2><StickyNote className="ui-icon" aria-hidden="true"/>Whiteboard
          {board && <span className="surface-count count-pill" data-testid="wb-total"
            title="Sticky notes in this window">{notes.length}</span>}</h2>
        <p className="surface-head-note wb-note">Drag a sticky note by its grip, or focus one and use the arrow keys
          (Shift moves in larger steps). Text saves when you leave the field.</p>
      </div>
      <div className="surface-head-actions wb-head-actions">
        <button type="button" className="outline-button" aria-label="Fit board width" aria-pressed={fit}
          onClick={() => { setFit(true); setZoom(1); }}>Fit</button>
        <button type="button" className="outline-button" aria-label="Zoom out" disabled={!fit && zoom <= 0.3}
          onClick={() => { setFit(false); setZoom(value => Math.max(0.3, (fit ? fitScale : value) - 0.1)); }}>Zoom out</button>
        <button type="button" className="outline-button" aria-label="Zoom in" disabled={!fit && zoom >= 1.6}
          onClick={() => { setFit(false); setZoom(value => Math.min(1.6, (fit ? fitScale : value) + 0.1)); }}>Zoom in</button>
        <button type="button" className="outline-button" disabled={readOnly}
          title={readOnly ? "Observer view is read-only" : undefined}
          onClick={() => void addNote()}><Plus className="ui-icon" aria-hidden="true"/>Add note</button>
        <button type="button" className="outline-button" disabled={loading}
          onClick={() => void load()}><RefreshCw className="ui-icon" aria-hidden="true"/>Refresh</button>
      </div>
    </header>
    {readOnly && <p className="wb-note" data-testid="wb-readonly">Observer view is read-only.</p>}
    {error && <p className="wb-error" role="alert" data-testid="wb-error">{error}</p>}
    {board?.truncated && <span className="wb-truncated" data-testid="wb-truncated">
      Showing the first {board.limits.notes} notes; this project has more.</span>}

    {loading && !board && <p className="wb-note" role="status">Loading whiteboard…</p>}
    {board && notes.length === 0 && <div className="wb-empty" data-testid="wb-empty">
      <StickyNote className="empty-icon" aria-hidden="true"/>
      <p>The whiteboard is empty.</p>
      <small>Add a sticky note to sketch ideas, questions or links beside the task board.</small>
      {!readOnly && <button type="button" className="outline-button" disabled={busy}
        onClick={() => void addNote()}><Plus className="ui-icon" aria-hidden="true"/>Add note</button>}
    </div>}
    {board && notes.length > 0 && <div className="wb-viewport" data-testid="wb-viewport" ref={viewportRef}
      data-fit={fit ? "true" : "false"}>
      <p id="wb-move-hint" className="wb-sr-only">Arrow keys move this note; hold Shift for larger
        steps. Text saves when you leave the field.</p>
      <div className="wb-canvas" data-testid="wb-canvas"
        style={{width: CANVAS_WIDTH * scale, height: CANVAS_HEIGHT * scale}}>
        <div className="wb-canvas-inner" style={{width: CANVAS_WIDTH, height: CANVAS_HEIGHT,
          transform: `scale(${scale})`, transformOrigin: "top left"}}>
        {notes.map(note => {
          const draft = drafts[note.id] ?? note.text;
          return <article key={note.id} className="wb-note-card" data-testid="wb-note"
            data-note={note.id} data-color={note.color} data-dragging={draggingId === note.id ? "true" : "false"}
            data-readonly={readOnly ? "true" : "false"}
            style={{left: note.x, top: note.y, width: note.width, height: note.height}}
            tabIndex={readOnly ? -1 : 0} onKeyDown={event => nudge(event, note)}
            aria-label={`Sticky note ${note.text || "empty"}`} aria-describedby="wb-move-hint">
            <div className="wb-note-head">
              <span className="wb-grip" data-testid="wb-grip" aria-hidden="true"
                onPointerDown={event => startDrag(event, note)}>
                <GripVertical className="ui-icon" aria-hidden="true"/></span>
              <select aria-label="Note color" value={note.color} disabled={readOnly}
                onChange={event => changeColor(note, event.target.value as WhiteboardColor)}>
                {WHITEBOARD_COLORS.map(color => <option key={color} value={color}>
                  {WHITEBOARD_COLOR_LABEL[color]}</option>)}
              </select>
              {!readOnly && <button type="button" className="wb-icon-btn" aria-label="Delete note"
                  disabled={busy} onClick={() => setConfirmDelete(note.id)}>
                  <Trash2 className="ui-icon" aria-hidden="true"/></button>}
            </div>
            <textarea className="wb-note-text" aria-label="Sticky note text" maxLength={2000}
              placeholder="Write a note…" value={draft} readOnly={readOnly}
              onChange={event => {
                const value = event.target.value;
                setDrafts(current => ({...current, [note.id]: value}));
              }}
              onBlur={event => leaveText(note, event.target.value)}/>
            <span className="wb-note-meta" aria-hidden="true" />
            <span className="wb-note-save" data-testid="wb-save-state">
              {drafts[note.id] !== undefined && drafts[note.id] !== note.text ? "Unsaved" : busy ? "Saving..." : "Saved"}
            </span>
          </article>;
        })}
        </div>
      </div>
    </div>}
    <ConfirmDialog open={confirmDelete !== null} title="Delete this note?"
      body="The note text is removed for everyone in this project."
      confirmLabel="Delete note" danger busy={busy}
      onConfirm={() => { const note = notes.find(item => item.id === confirmDelete);
        setConfirmDelete(null); if (note) void deleteNote(note); }}
      onCancel={() => { if (!busy) setConfirmDelete(null); }}/>
  </section>;
}
