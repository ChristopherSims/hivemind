/**
 * Built-in sticky-note whiteboard with context tabs and perspectives.
 *
 * Notes are independent whiteboard_note resources. Dragging updates local
 * coordinates during the gesture and queues one PATCH on pointerup; arrow keys
 * nudge the focused note without dragging. Mutations are serialized through a
 * per-view chain so a blur save, a rapid nudge and a drag finish cannot drop
 * each other or race the same revision. Text saves on blur and failed writes
 * clear the rejected draft and resync from the server.
 *
 * Perspectives are derived from the real note colors in the project payload:
 * All notes defaults to the Canvas view and each color perspective defaults to
 * the List view. Add note presets the active perspective color, or the next
 * color in the cycle while All notes is active.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {GripVertical, Plus, RefreshCw, Search, StickyNote, Trash2} from "lucide-react";
import {api, ApiError} from "./api";
import {ConfirmDialog} from "./ConfirmDialog";
import {
  CANVAS_HEIGHT, CANVAS_WIDTH, WHITEBOARD_COLORS, WHITEBOARD_COLOR_LABEL,
  WHITEBOARD_DEFAULT_VIEWS, WHITEBOARD_VIEW_LABEL, WHITEBOARD_VIEW_MODES,
  WHITEBOARD_PERSPECTIVES, asWhiteboardPayload, clampNotePosition, countNotesByColor,
  nextNoteColor, nextNotePosition, noteMatchesText,
  type WhiteboardColor, type WhiteboardNote, type WhiteboardPayload,
  type WhiteboardPerspective, type WhiteboardViewMode,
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

type NoteScope = "focused" | "other";

function errorMessage(cause: unknown) {
  return cause instanceof ApiError ? cause.message : String(cause);
}

function plural(count: number) {
  return count === 1 ? "note" : "notes";
}

export function WhiteboardView({project, role, refreshVersion = 0, permissionKey = ""}: WhiteboardViewProps) {
  const [board, setBoard] = useState<WhiteboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [perspective, setPerspective] = useState<WhiteboardPerspective>("all");
  const [views, setViews] = useState<Record<WhiteboardPerspective, WhiteboardViewMode>>(
    () => ({...WHITEBOARD_DEFAULT_VIEWS}));
  const [query, setQuery] = useState("");
  const [scrollPos, setScrollPos] = useState({left: 0, top: 0});
  const [viewportHeight, setViewportHeight] = useState(0);
  const generation = useRef(0);
  const mounted = useRef(true);
  const lastProject = useRef("");
  const dragRef = useRef<DragState | null>(null);
  const notesRef = useRef<WhiteboardNote[]>([]);
  const canonicalRef = useRef<Map<string, WhiteboardNote>>(new Map());
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const filterRef = useRef<HTMLInputElement>(null);
  const readOnly = role === "observer";

  const notes = useMemo(() => board?.notes ?? [], [board]);
  notesRef.current = notes;
  const colorCounts = useMemo(() => countNotesByColor(notes), [notes]);
  const currentView = views[perspective] ?? WHITEBOARD_DEFAULT_VIEWS[perspective];
  const activeQuery = query.trim();
  const trimmedQuery = activeQuery.toLowerCase();
  const matchCount = useMemo(
    () => notes.reduce((count, note) => count + (noteMatchesText(note, trimmedQuery, drafts[note.id]) ? 1 : 0), 0),
    [notes, trimmedQuery, drafts]);
  const effectiveColor = nextNoteColor(notes, perspective);
  const busy = pending > 0;

  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [fit, setFit] = useState(() => typeof window !== "undefined" && window.innerWidth <= 800);
  const [zoom, setZoom] = useState(1);
  const fitScale = viewportWidth > 0 ? Math.min(1, Math.max(0.2, viewportWidth / CANVAS_WIDTH)) : 1;
  const scale = fit ? fitScale : zoom;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  const syncScroll = useCallback(() => {
    const node = viewportRef.current;
    if (!node) return;
    setScrollPos(current => (
      current.left === node.scrollLeft && current.top === node.scrollTop
        ? current
        : {left: node.scrollLeft, top: node.scrollTop}
    ));
  }, []);

  useEffect(() => {
    const node = viewportRef.current;
    if (!node) return;
    const update = () => {
      setViewportWidth(node.clientWidth);
      setViewportHeight(node.clientHeight);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [board, notes.length, currentView]);

  useEffect(() => {
    syncScroll();
  }, [scale, fit, currentView, syncScroll]);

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
      setPerspective("all");
      setViews({...WHITEBOARD_DEFAULT_VIEWS});
      setQuery("");
      setScrollPos({left: 0, top: 0});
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

  async function addNote(colorOverride?: WhiteboardColor) {
    if (readOnly) return;
    setError("");
    await enqueue(async () => {
      const position = nextNotePosition(notesRef.current.length);
      const color = colorOverride ?? nextNoteColor(notesRef.current, perspective);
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

  function chooseView(next: WhiteboardViewMode) {
    if (next === currentView) return;
    setViews(current => ({...current, [perspective]: next}));
  }

  function choosePerspective(next: WhiteboardPerspective) {
    if (next === perspective) return;
    setPerspective(next);
  }

  function onTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % WHITEBOARD_PERSPECTIVES.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + WHITEBOARD_PERSPECTIVES.length) % WHITEBOARD_PERSPECTIVES.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = WHITEBOARD_PERSPECTIVES.length - 1;
    else return;
    event.preventDefault();
    const key = WHITEBOARD_PERSPECTIVES[next];
    choosePerspective(key);
    requestAnimationFrame(() => document.getElementById(`wb-tab-${key}`)?.focus());
  }

  function clearFilter(focusInput: boolean) {
    setQuery("");
    if (focusInput) requestAnimationFrame(() => filterRef.current?.focus());
  }

  function saveText(note: WhiteboardNote) {
    return drafts[note.id] !== undefined && drafts[note.id] !== note.text
      ? "Unsaved"
      : busy ? "Saving..." : "Saved";
  }

  function noteFlags(note: WhiteboardNote) {
    const matches = noteMatchesText(note, trimmedQuery, drafts[note.id]);
    const hasQuery = trimmedQuery.length > 0;
    const colorMode = perspective !== "all";
    const colorOn = colorMode && note.color === perspective;
    const colorOff = colorMode && note.color !== perspective;
    const receded = colorOff || (hasQuery && !matches);
    const spot = !receded && (colorOn || (hasQuery && matches));
    return {receded, spot};
  }

  function colorOptions() {
    return WHITEBOARD_COLORS.map(color => <option key={color} value={color}>
      {WHITEBOARD_COLOR_LABEL[color]}</option>);
  }

  function deleteButton(note: WhiteboardNote) {
    if (readOnly) return null;
    return <button type="button" className="wb-icon-btn" aria-label="Delete note"
      disabled={busy} onClick={() => setConfirmDelete(note.id)}>
      <Trash2 className="ui-icon" aria-hidden="true"/></button>;
  }

  function colorSelect(note: WhiteboardNote) {
    return <select aria-label="Note color" value={note.color} disabled={readOnly}
      onChange={event => changeColor(note, event.target.value as WhiteboardColor)}>
      {colorOptions()}</select>;
  }

  function noteTextarea(note: WhiteboardNote, rows: number) {
    const draft = drafts[note.id] ?? note.text;
    return <textarea className="wb-note-text" aria-label="Sticky note text" maxLength={2000} rows={rows}
      placeholder="Write a note…" value={draft} readOnly={readOnly}
      onChange={event => {
        const value = event.target.value;
        setDrafts(current => ({...current, [note.id]: value}));
      }}
      onBlur={event => leaveText(note, event.target.value)}/>;
  }

  function coordinate(note: WhiteboardNote) {
    return <span className="wb-note-meta" aria-hidden="true">x{note.x} · y{note.y}</span>;
  }

  function saveChip(note: WhiteboardNote) {
    return <span className="wb-note-save" data-testid="wb-save-state">{saveText(note)}</span>;
  }

  function noteCardClass(note: WhiteboardNote, variant: "canvas" | "lane" | "row") {
    const flags = noteFlags(note);
    return ["wb-note-card", `wb-note--${variant}`,
      flags.receded ? "is-receded" : "", flags.spot ? "is-spot" : ""].filter(Boolean).join(" ");
  }

  function renderCanvasNote(note: WhiteboardNote) {
    return <article key={note.id} className={noteCardClass(note, "canvas")} data-testid="wb-note"
      data-note={note.id} data-color={note.color} data-dragging={draggingId === note.id ? "true" : "false"}
      data-readonly={readOnly ? "true" : "false"}
      style={{left: note.x, top: note.y, width: note.width, height: note.height}}
      tabIndex={readOnly ? -1 : 0} onKeyDown={event => nudge(event, note)}
      aria-label={`Sticky note ${note.text || "empty"}`} aria-describedby="wb-move-hint">
      <div className="wb-note-head">
        <span className="wb-grip" data-testid="wb-grip" aria-hidden="true"
          onPointerDown={event => startDrag(event, note)}>
          <GripVertical className="ui-icon" aria-hidden="true"/></span>
        {colorSelect(note)}
        {deleteButton(note)}
      </div>
      {noteTextarea(note, 3)}
      <div className="wb-note-foot">{coordinate(note)}{saveChip(note)}</div>
    </article>;
  }

  function renderLaneNote(note: WhiteboardNote) {
    return <article key={note.id} className={noteCardClass(note, "lane")} data-testid="wb-note"
      data-note={note.id} data-color={note.color} data-readonly={readOnly ? "true" : "false"}
      tabIndex={readOnly ? -1 : 0} onKeyDown={event => nudge(event, note)}
      aria-label={`Sticky note ${note.text || "empty"}`}>
      <div className="wb-note-head">
        <span className="wb-grip" aria-hidden="true"><GripVertical className="ui-icon" aria-hidden="true"/></span>
        {colorSelect(note)}
        {deleteButton(note)}
      </div>
      {noteTextarea(note, 3)}
      <div className="wb-note-foot">{coordinate(note)}{saveChip(note)}</div>
    </article>;
  }

  function renderListRow(note: WhiteboardNote, scope: NoteScope = "focused") {
    return <article key={note.id} className="wb-note-card wb-note--row" data-testid="wb-note"
      data-note={note.id} data-color={note.color}
      data-readonly={readOnly ? "true" : "false"} data-list-scope={scope}
      tabIndex={readOnly ? -1 : 0} onKeyDown={event => nudge(event, note)}
      aria-label={`Sticky note ${note.text || "empty"}`}>
      <span className="wb-grip" aria-hidden="true"><GripVertical className="ui-icon" aria-hidden="true"/></span>
      <span className="wb-row-color">
        <span className="wb-sw" data-color={note.color} aria-hidden="true"/>
        {colorSelect(note)}
      </span>
      {noteTextarea(note, 2)}
      {coordinate(note)}
      {saveChip(note)}
      {deleteButton(note)}
    </article>;
  }

  function renderMinimap() {
    const planeWidth = CANVAS_WIDTH * scale;
    const planeHeight = CANVAS_HEIGHT * scale;
    const left = planeWidth > 0 ? Math.min(100, Math.max(0, (scrollPos.left / planeWidth) * 100)) : 0;
    const top = planeHeight > 0 ? Math.min(100, Math.max(0, (scrollPos.top / planeHeight) * 100)) : 0;
    const width = planeWidth > 0 ? Math.min(100, (viewportWidth / planeWidth) * 100) : 100;
    const height = planeHeight > 0 ? Math.min(100, (viewportHeight / planeHeight) * 100) : 100;
    return <div className="wb-minimap" data-testid="wb-minimap" aria-hidden="true">
      <div className="wb-mini-map">
        {notes.map(note => <span key={note.id} className="wb-mini-note" data-color={note.color}
          style={{
            left: `${(note.x / CANVAS_WIDTH) * 100}%`,
            top: `${(note.y / CANVAS_HEIGHT) * 100}%`,
            width: `${(note.width / CANVAS_WIDTH) * 100}%`,
            height: `${(note.height / CANVAS_HEIGHT) * 100}%`,
          }}/>)}
        <span className="wb-mini-view" style={{
          left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%`,
        }}/>
      </div>
      <p className="wb-mini-cap">Board map · 1600 x 1000</p>
    </div>;
  }

  function renderCanvasView() {
    return <>
      <div className="wb-viewport" data-testid="wb-viewport" ref={viewportRef}
        data-fit={fit ? "true" : "false"} onScroll={syncScroll}>
        <p id="wb-move-hint" className="wb-sr-only">Arrow keys move this note; hold Shift for larger
          steps. Text saves when you leave the field.</p>
        <div className="wb-canvas" data-testid="wb-canvas"
          style={{width: CANVAS_WIDTH * scale, height: CANVAS_HEIGHT * scale}}>
          <div className="wb-canvas-inner" style={{width: CANVAS_WIDTH, height: CANVAS_HEIGHT,
            transform: `scale(${scale})`, transformOrigin: "top left"}}>
            {notes.map(renderCanvasNote)}
          </div>
        </div>
      </div>
      {renderMinimap()}
    </>;
  }

  function renderBoardView() {
    return <div className="wb-board-view" data-testid="wb-board">
      <div className="wb-board-grid">
        {WHITEBOARD_COLORS.map(color => {
          const mine = notes.filter(note => note.color === color);
          const colorOff = perspective !== "all" && perspective !== color;
          const spot = perspective === color;
          return <section key={color}
            className={`wb-lane${colorOff ? " is-receded" : ""}${spot ? " is-spot" : ""}`}
            data-lane={color} data-testid={`wb-lane-${color}`}
            aria-label={`${WHITEBOARD_COLOR_LABEL[color]} lane, ${mine.length} ${plural(mine.length)}`}>
            <header className="wb-lane-head">
              <span className="wb-sw" data-color={color} aria-hidden="true"/>
              <h3 className="wb-lane-name">{WHITEBOARD_COLOR_LABEL[color]}</h3>
              <span className="wb-lane-count">{mine.length}</span>
              <button type="button" className="wb-lane-add" disabled={readOnly || busy || loading || !board}
                onClick={() => void addNote(color)}>+ Add {color} note</button>
            </header>
            <div className="wb-lane-body">
              {mine.length
                ? mine.map(renderLaneNote)
                : <p className="wb-lane-empty">No {color} notes yet. Use the button above to start one.</p>}
            </div>
          </section>;
        })}
      </div>
    </div>;
  }

  function renderListView() {
    const perspectiveColor: WhiteboardColor | null = perspective === "all" ? null : perspective;
    const pool: WhiteboardNote[] = perspectiveColor
      ? notes.filter(note => note.color === perspectiveColor) : notes;
    const otherPool: WhiteboardNote[] = perspectiveColor
      ? notes.filter(note => note.color !== perspectiveColor) : [];
    const mine = pool.filter(note => noteMatchesText(note, trimmedQuery, drafts[note.id]));
    const others = otherPool.filter(note => noteMatchesText(note, trimmedQuery, drafts[note.id]));
    const hidden = notes.length - mine.length - others.length;
    const title = perspectiveColor ? `${WHITEBOARD_COLOR_LABEL[perspectiveColor]} desk` : "All notes";
    const countText = trimmedQuery
      ? `${mine.length + others.length} of ${notes.length} match`
      : `${mine.length} ${plural(mine.length)}`;
    const sub = perspectiveColor
      ? `Focused rows for the ${WHITEBOARD_COLOR_LABEL[perspectiveColor]} perspective. Text saves when you leave the field.`
      : "Every note on the board, in board order. Text saves when you leave the field.";
    const listHead = <div className="wb-list-head" aria-hidden="true">
      <span></span><span>Color</span><span>Note text</span><span>Position</span><span>State</span><span></span>
    </div>;
    return <div className="wb-list-view" data-testid="wb-list">
      <div className="wb-list-top">
        <div className="wb-list-top-text">
          <h3 className="wb-list-title">{title} <span className="wb-list-count">{countText}</span></h3>
          <p className="wb-list-sub">{sub}</p>
        </div>
        {perspectiveColor && <button type="button" className="wb-btn wb-btn-primary wb-btn-sm"
          disabled={readOnly || busy || loading || !board}
          onClick={() => void addNote(perspectiveColor)}>+ Add {perspectiveColor} note</button>}
      </div>
      <div className="wb-list-panel">
        {mine.length > 0 && listHead}
        {mine.length
          ? mine.map(note => renderListRow(note, "focused"))
          : <p className="wb-list-empty">{trimmedQuery
            ? `No notes match the filter in this ${perspectiveColor ? "perspective" : "view"}.`
            : "No notes here yet."}</p>}
      </div>
      {others.length > 0 && <details className="wb-others" data-testid="wb-list-others">
        <summary>Other notes in this project · {others.length}</summary>
        <div className="wb-list-panel">
          {listHead}
          {others.map(note => renderListRow(note, "other"))}
        </div>
      </details>}
      {hidden > 0 && <p className="wb-list-hidden" data-testid="wb-list-hidden">
        {hidden} {plural(hidden)} hidden by the filter.{" "}
        <button type="button" className="wb-link-btn" onClick={() => clearFilter(true)}>Clear filter</button>
      </p>}
    </div>;
  }

  function renderPerspectiveEmpty() {
    const color = perspective as WhiteboardColor;
    const label = WHITEBOARD_COLOR_LABEL[color];
    return <div className="wb-state-panel" data-testid="wb-perspective-empty" role="status">
      <p className="wb-state-kicker">{label} perspective</p>
      <p className="wb-state-title">No {color} notes yet.</p>
      <p className="wb-state-sub">This perspective is empty. Add a {color} note, or switch to All notes to
        see the other {notes.length} {plural(notes.length)}.</p>
      <div className="wb-state-actions">
        <button type="button" className="wb-btn wb-btn-primary"
          disabled={readOnly || busy || loading || !board}
          onClick={() => void addNote(color)}>+ Add {color} note</button>
        <button type="button" className="wb-btn wb-btn-quiet"
          onClick={() => choosePerspective("all")}>Show all notes</button>
      </div>
    </div>;
  }

  function renderNoResults() {
    return <div className="wb-state-panel" data-testid="wb-no-results" role="status">
      <p className="wb-state-kicker">Filter</p>
      <p className="wb-state-title">No notes match &quot;{activeQuery}&quot;.</p>
      <p className="wb-state-sub">0 of {notes.length} notes contain that text. Clear the filter to see the
        whole board again.</p>
      <div className="wb-state-actions">
        <button type="button" className="wb-btn wb-btn-primary"
          onClick={() => clearFilter(true)}>Clear filter</button>
      </div>
    </div>;
  }

  function renderStage() {
    if (loading && !board) {
      return <div className="wb-state-panel" data-testid="wb-loading" role="status">
        <p className="wb-state-kicker">Whiteboard</p>
        <p className="wb-state-title">Loading whiteboard...</p>
        <p className="wb-state-sub">Reading sticky notes for this project. Positions, colors and text come
          from the project store.</p>
      </div>;
    }
    if (!board && error) {
      return <div className="wb-state-panel wb-state-error" data-testid="wb-load-error" role="status">
        <p className="wb-state-kicker">Whiteboard</p>
        <p className="wb-state-title">The whiteboard could not be loaded.</p>
        <p className="wb-state-sub">{error}</p>
        <div className="wb-state-actions">
          <button type="button" className="wb-btn wb-btn-primary" onClick={() => void load()}>Retry</button>
        </div>
      </div>;
    }
    if (board && notes.length === 0) {
      return <div className="wb-state-panel wb-empty" data-testid="wb-empty" role="status">
        <p className="wb-state-kicker">Whiteboard</p>
        <p className="wb-state-title">The whiteboard is empty.</p>
        <p className="wb-state-sub">Add a sticky note to sketch ideas, questions or links beside the task board.</p>
        {!readOnly && <div className="wb-state-actions">
          <button type="button" className="wb-btn wb-btn-primary" disabled={busy || loading}
            onClick={() => void addNote()}><Plus className="ui-icon" aria-hidden="true"/>Add note</button>
        </div>}
      </div>;
    }
    if (board && notes.length > 0) {
      if (perspective !== "all" && colorCounts[perspective] === 0) return renderPerspectiveEmpty();
      if (trimmedQuery && matchCount === 0) return renderNoResults();
      if (currentView === "canvas") return renderCanvasView();
      if (currentView === "board") return renderBoardView();
      return renderListView();
    }
    return null;
  }

  const canvasReady = currentView === "canvas" && Boolean(board) && notes.length > 0;
  const lensText = perspective === "all"
    ? `All notes · ${notes.length} ${plural(notes.length)}`
    : `${WHITEBOARD_COLOR_LABEL[perspective]} spotlight · ${colorCounts[perspective]} of ${notes.length} notes`;
  const zoomHint = canvasReady ? undefined : "Canvas zoom controls apply in the Canvas note view";

  return <section className="whiteboard-view" data-testid="whiteboard" data-project={project}
    data-role={role} data-perspective={perspective} data-view={currentView}
    aria-busy={loading || busy} aria-label="Whiteboard">
    {readOnly && <p className="wb-readonly" data-testid="wb-readonly">
      <strong>Observer view is read-only.</strong> Note text, colors, positions, Add note and Delete note
      stay disabled.
    </p>}
    <header className="wb-head">
      <div className="wb-head-text">
        <p className="wb-eyebrow"><span className="wb-eyebrow-mark" aria-hidden="true"/>Work · Whiteboard</p>
        <h2 className="wb-title"><StickyNote className="ui-icon" aria-hidden="true"/>Whiteboard
          {board && <span className="wb-count count-pill" data-testid="wb-total"
            title="Sticky notes in this window">{notes.length}</span>}</h2>
        <p className="wb-note wb-helper">Drag a sticky note by its grip, or focus one and use the arrow keys
          (Shift moves in larger steps). Text saves when you leave the field.</p>
      </div>
      <div className="wb-head-actions">
        <button type="button" className="wb-btn wb-btn-fit" aria-label="Fit board width"
          aria-pressed={fit} disabled={!canvasReady} title={zoomHint}
          onClick={() => { setFit(true); setZoom(1); }}>Fit</button>
        <button type="button" className="wb-btn" aria-label="Zoom out"
          disabled={!canvasReady || (!fit && zoom <= 0.3)} title={zoomHint}
          onClick={() => { setFit(false); setZoom(value => Math.max(0.3, (fit ? fitScale : value) - 0.1)); }}>
          Zoom out</button>
        <button type="button" className="wb-btn" aria-label="Zoom in"
          disabled={!canvasReady || (!fit && zoom >= 1.6)} title={zoomHint}
          onClick={() => { setFit(false); setZoom(value => Math.min(1.6, (fit ? fitScale : value) + 0.1)); }}>
          Zoom in</button>
        <span className="wb-ha-sep" aria-hidden="true"/>
        <button type="button" className="wb-btn wb-btn-primary"
          disabled={readOnly || loading || !board || busy}
          title={readOnly ? "Observer view is read-only" : undefined}
          onClick={() => void addNote()}>
          <span className="wb-sw wb-add-dot" data-color={effectiveColor} aria-hidden="true"/>
          <Plus className="ui-icon" aria-hidden="true"/>Add note</button>
        <button type="button" className="wb-btn" disabled={loading}
          onClick={() => void load()}><RefreshCw className="ui-icon" aria-hidden="true"/>Refresh</button>
      </div>
    </header>
    {error && <p className="wb-error" role="alert" data-testid="wb-error">{error}</p>}
    {board?.truncated && <p className="wb-truncated wb-trunc-note" data-testid="wb-truncated">
      <span className="wb-demo-tag">Window</span>Showing the first {board.limits.notes} notes; this project has more.
    </p>}

    <div className="wb-persp" role="tablist" aria-label="Note perspectives" data-testid="wb-persp-tabs">
      <button id="wb-tab-all" type="button" role="tab"
        className={`wb-ptab${perspective === "all" ? " is-active" : ""}`}
        data-testid="wb-tab-all" data-persp="all"
        aria-selected={perspective === "all"} aria-controls="wb-stage"
        tabIndex={perspective === "all" ? 0 : -1}
        onClick={() => choosePerspective("all")} onKeyDown={event => onTabKeyDown(event, 0)}>
        <span className="wb-allglyph" aria-hidden="true">
          {WHITEBOARD_COLORS.map(color => <i key={color} data-color={color}/>)}
        </span>
        <span className="wb-ptab-name">All notes</span>
        <span className={`wb-ptab-count${notes.length === 0 ? " is-zero" : ""}`}>{notes.length}</span>
      </button>
      {WHITEBOARD_COLORS.map((color, index) => (
        <button key={color} id={`wb-tab-${color}`} type="button" role="tab"
          className={`wb-ptab${perspective === color ? " is-active" : ""}`}
          data-testid={`wb-tab-${color}`} data-persp={color}
          aria-selected={perspective === color} aria-controls="wb-stage"
          tabIndex={perspective === color ? 0 : -1}
          onClick={() => choosePerspective(color)} onKeyDown={event => onTabKeyDown(event, index + 1)}>
          <span className="wb-sw" data-color={color} aria-hidden="true"/>
          <span className="wb-ptab-name">{WHITEBOARD_COLOR_LABEL[color]}</span>
          <span className={`wb-ptab-count${colorCounts[color] === 0 ? " is-zero" : ""}`}>
            {colorCounts[color]}</span>
        </button>
      ))}
    </div>

    <div className="wb-toolbar" role="group" aria-label="Persistent canvas and editor controls"
      data-testid="wb-toolbar">
      <div className="wb-tb-group">
        <span className="wb-tb-label" id="wb-view-label">Note view</span>
        <div className="wb-seg" role="group" aria-labelledby="wb-view-label">
          {WHITEBOARD_VIEW_MODES.map(mode => (
            <button key={mode} type="button"
              className={`wb-seg-btn${currentView === mode ? " is-on" : ""}`}
              data-testid={`wb-view-${mode}`} data-view={mode}
              aria-pressed={currentView === mode}
              onClick={() => chooseView(mode)}>{WHITEBOARD_VIEW_LABEL[mode]}</button>
          ))}
        </div>
      </div>
      <div className="wb-tb-group wb-tb-lens-group">
        <span className="wb-lens" data-testid="wb-lens">{lensText}</span>
      </div>
      <div className="wb-tb-group wb-tb-filter-group">
        <label className="wb-tb-label" htmlFor="wb-filter-input">Filter</label>
        <span className="wb-filter-box">
          <Search className="wb-filter-ico ui-icon" aria-hidden="true"/>
          <input id="wb-filter-input" ref={filterRef} data-testid="wb-filter" type="text"
            placeholder="Find note text" aria-label="Filter notes by text" autoComplete="off"
            spellCheck={false} value={query} onChange={event => setQuery(event.target.value)}/>
        </span>
        {trimmedQuery && <span className="wb-filter-count" data-testid="wb-filter-count">
          {matchCount} of {notes.length}</span>}
        {trimmedQuery && <button type="button" className="wb-filter-clear" data-testid="wb-filter-clear"
          onClick={() => clearFilter(true)}>Clear</button>}
      </div>
      <div className="wb-tb-group">
        <span className="wb-tb-label">New note color</span>
        <span className="wb-sw" data-color={effectiveColor} aria-hidden="true" data-testid="wb-new-color-sw"/>
        <span className="wb-tb-value" data-testid="wb-new-color-name">{WHITEBOARD_COLOR_LABEL[effectiveColor]}</span>
        <span className="wb-tb-src">{perspective === "all" ? "next in cycle" : "follows perspective"}</span>
      </div>
      <div className="wb-tb-group wb-tb-right">
        <span className="wb-readout" data-testid="wb-zoom-readout">Zoom {Math.round(scale * 100)}%{fit ? " · fit width" : ""}</span>
      </div>
    </div>

    <div className="wb-stage" id="wb-stage" role="tabpanel" data-testid="wb-stage"
      aria-labelledby={`wb-tab-${perspective}`}>
      {renderStage()}
    </div>
    <ConfirmDialog open={confirmDelete !== null} title="Delete this note?"
      body="The note text is removed for everyone in this project."
      confirmLabel="Delete note" danger busy={busy}
      onConfirm={() => { const note = notes.find(item => item.id === confirmDelete);
        setConfirmDelete(null); if (note) void deleteNote(note); }}
      onCancel={() => { if (!busy) setConfirmDelete(null); }}/>
  </section>;
}
