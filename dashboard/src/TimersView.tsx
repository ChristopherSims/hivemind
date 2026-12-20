/**
 * Timers page: interval check-ins that queue one assigned task per target agent
 * each time they fire. Operators (admin/human) create, edit, pause, fire and
 * delete timers; every other role reads the list. The server owns schedule math,
 * authorization and the preset catalogue; this view renders the payload and
 * mirrors the same bounds before a submit. It never polls: it reloads on the
 * shell's invalidation, the explicit Refresh button and after each mutation.
 *
 * Layout follows the Ledger / Table Console: sticky-header sortable ledger with
 * a derived stats band, a modal detail drawer, a recent fires ledger and a
 * docked create/edit rail.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {
  ChevronDown, ChevronUp, Lock, Pause, Pencil, Play, Plus, RefreshCw, Search,
  Timer, Trash2, TriangleAlert, X, Zap,
} from "lucide-react";
import {api, ApiError} from "./api";
import {ConfirmDialog} from "./ConfirmDialog";
import {
  MAX_CRON, MAX_INSTRUCTIONS, MAX_TIMEZONE, MAX_TITLE, MAX_WEBHOOK_URL, asTimerDigestPayload,
  asTimersPayload, filterTimers, fireStatusLabel, fireTimeLabel, instructionPreview,
  intervalToDraft, lastFireLabel, nextFireAbsolute, ownerLabel, relativeFireLabel, scheduleLabel,
  sortTimers, targetLabel, timerFromPayloadForEdit, timerRequestDraft, timerStats,
  webhookResultLabel,
  type TimerDigestPayload, type TimerDraft, type TimerFilter, type TimerFire, type TimerRecord,
  type TimerSortDir, type TimerSortKey, type TimerStatusFilter, type TimersPayload,
} from "./timers-model";
import "./timers.css";
import "./primitives.css";

export type TimersViewProps = {
  project: string;
  role: string;
  refreshVersion?: number;
  permissionKey?: string;
  onError?: (message: string) => void;
};

const OPERATOR_ROLES = new Set(["admin", "human"]);

function emptyDraft(): TimerDraft {
  return {
    title: "", instructions: "", intervalValue: "1", intervalUnit: "hours",
    targetMode: "all", agentIds: [], enabled: true,
    scheduleMode: "interval", cron: "", timezone: "UTC", skipIfAgentBusy: false, webhookUrl: "",
  };
}

function errorMessage(cause: unknown) {
  return cause instanceof ApiError ? cause.message : String(cause);
}

/** Strips the "422: " status prefix ApiError adds so server messages render cleanly inline. */
function serverMessage(cause: unknown): string {
  if (!(cause instanceof ApiError)) return String(cause);
  const prefix = `${cause.status}: `;
  return cause.message.startsWith(prefix) ? cause.message.slice(prefix.length) : cause.message;
}

function webhookBadgeClass(result?: {status?: string} | null): string {
  const status = result && typeof result.status === "string" ? result.status : "";
  if (status === "sent") return "timer-webhook-badge is-sent";
  if (status === "failed") return "timer-webhook-badge is-failed";
  if (status === "attempted") return "timer-webhook-badge is-attempted";
  return "timer-webhook-badge";
}

function agentInitials(name: string): string {
  const parts = (name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function fireTaskCount(fire: TimerFire): number {
  if (typeof fire.task_count === "number" && Number.isFinite(fire.task_count)) return fire.task_count;
  return Array.isArray(fire.task_ids) ? fire.task_ids.length : 0;
}

type FireResponse = {
  id?: string;
  timer_id?: string;
  fire?: {status?: string; reason?: string | null} | null;
  tasks?: unknown[] | null;
};

function invalidFieldFor(formError: string): "title" | "instructions" | "interval" | "targets" | "schedule" | "webhook" | "" {
  if (formError.startsWith("Title")) return "title";
  if (formError.startsWith("Instructions")) return "instructions";
  if (formError.startsWith("Interval")) return "interval";
  if (formError.startsWith("Pick at least")) return "targets";
  if (formError.startsWith("Cron") || formError.startsWith("Timezone")) return "schedule";
  if (formError.startsWith("Webhook")) return "webhook";
  return "";
}

const SORT_COLUMNS: {key: TimerSortKey; label: string}[] = [
  {key: "title", label: "Title"},
  {key: "status", label: "Status"},
  {key: "schedule", label: "Schedule"},
  {key: "targets", label: "Targets"},
  {key: "next", label: "Next"},
  {key: "last", label: "Last fire"},
];

const STATUS_OPTIONS: {key: TimerStatusFilter; label: string; id: string}[] = [
  {key: "", label: "All", id: "all"},
  {key: "active", label: "Active", id: "active"},
  {key: "paused", label: "Paused", id: "paused"},
  {key: "never", label: "Never fired", id: "never"},
];

export function TimersView({project, role, refreshVersion = 0, permissionKey = ""}: TimersViewProps) {
  const [payload, setPayload] = useState<TimersPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [presetId, setPresetId] = useState("custom");
  const [draft, setDraft] = useState<TimerDraft>(emptyDraft);
  const [editing, setEditing] = useState<{id: string; revision: number} | null>(null);
  const [formError, setFormError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<TimerRecord | null>(null);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<TimerStatusFilter>("");
  const [targetFilter, setTargetFilter] = useState("");
  const [sortKey, setSortKey] = useState<TimerSortKey | null>(null);
  const [sortDir, setSortDir] = useState<TimerSortDir>("asc");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [digestTimerId, setDigestTimerId] = useState<string | null>(null);
  const [digest, setDigest] = useState<TimerDigestPayload | null>(null);
  const [digestLoading, setDigestLoading] = useState(false);
  const [digestError, setDigestError] = useState("");
  const generation = useRef(0);
  const digestTicket = useRef(0);
  const mounted = useRef(true);
  const lastProject = useRef("");
  const abortRef = useRef<AbortController | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const drawerCloseRef = useRef<HTMLButtonElement | null>(null);
  const drawerOpenerRef = useRef<HTMLElement | null>(null);
  const canManage = OPERATOR_ROLES.has(role);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    const ticket = ++generation.current;
    setLoading(true);
    try {
      const data = await api<unknown>(
        `projects/${encodeURIComponent(project)}/timers`, "GET", undefined,
        undefined, undefined, {signal});
      if (!mounted.current || ticket !== generation.current) return;
      const next = asTimersPayload(data);
      if (!next) {
        const message = "The timers response was not understood.";
        setPayload(null);
        setError(message);
        return;
      }
      setPayload(next);
      setError("");
      // A reload after a conflict or a pause must refresh the edited timer's revision so
      // the preserved draft can be resubmitted against the latest state.
      setEditing(current => {
        if (!current) return current;
        const latest = next.timers.find(timer => timer.id === current.id);
        if (!latest || latest.revision === current.revision) return current;
        return {id: current.id, revision: latest.revision};
      });
    } catch (cause) {
      if (!mounted.current || ticket !== generation.current) return;
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      setPayload(null);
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
      setPayload(null);
      setNotice("");
      setEditing(null);
      setPresetId("custom");
      setDraft(emptyDraft());
      setFormError("");
      setQuery("");
      setStatusFilter("");
      setTargetFilter("");
      setSortKey(null);
      setSortDir("asc");
      drawerOpenerRef.current = null;
      setSelectedId(null);
      digestTicket.current += 1;
      setDigestTimerId(null);
      setDigest(null);
      setDigestLoading(false);
      setDigestError("");
    }
    setError("");
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    void load(controller.signal);
    return () => { controller.abort(); };
  }, [load, permissionKey, refreshVersion]);

  const pickedPreset = payload?.presets.find(preset => preset.id === presetId) ?? null;
  const timerTitles = useMemo(
    () => new Map((payload?.timers ?? []).map(timer => [timer.id, timer.title] as const)),
    [payload]);
  const sortedAgents = useMemo(
    () => [...(payload?.agents ?? [])].sort((a, b) =>
      (a.display_name || "").localeCompare(b.display_name || "") || a.id.localeCompare(b.id)),
    [payload]);
  const stats = useMemo(() => timerStats(payload?.timers ?? []), [payload]);
  const visibleTimers = useMemo(() => {
    const filter: TimerFilter = {query, status: statusFilter, targetId: targetFilter};
    const filtered = filterTimers(payload?.timers ?? [], payload?.agents ?? [], filter);
    return sortTimers(filtered, sortKey, sortDir, payload?.agents ?? []);
  }, [payload, query, statusFilter, targetFilter, sortKey, sortDir]);
  const selectedTimer = selectedId
    ? (payload?.timers.find(timer => timer.id === selectedId) ?? null)
    : null;
  const editingTimer = editing
    ? (payload?.timers.find(timer => timer.id === editing.id) ?? null)
    : null;
  const invalidField = invalidFieldFor(formError);
  const digestTitle = digest ? (timerTitles.get(digest.timer_id) ?? digestTimerId ?? "") : "";
  const sortedDigestFires = useMemo(() => {
    if (!digest) return [];
    return [...digest.fires].sort((a, b) => {
      const left = Date.parse(a.fired_at);
      const right = Date.parse(b.fired_at);
      const leftMs = Number.isFinite(left) ? left : Number.NEGATIVE_INFINITY;
      const rightMs = Number.isFinite(right) ? right : Number.NEGATIVE_INFINITY;
      if (leftMs === rightMs) return 0;
      return rightMs > leftMs ? 1 : -1;
    });
  }, [digest]);

  function closeDrawer(restoreFocus = true) {
    const opener = drawerOpenerRef.current;
    drawerOpenerRef.current = null;
    setSelectedId(null);
    if (restoreFocus && opener) {
      requestAnimationFrame(() => { if (opener.isConnected) opener.focus(); });
    }
  }

  useEffect(() => {
    if (!selectedId) return;
    requestAnimationFrame(() => drawerCloseRef.current?.focus());
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      closeDrawer(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  useEffect(() => {
    if (!selectedId || !payload) return;
    if (!payload.timers.some(timer => timer.id === selectedId)) {
      drawerOpenerRef.current = null;
      setSelectedId(null);
    }
  }, [payload, selectedId]);

  useEffect(() => {
    if (!digestTimerId || !payload) return;
    if (!payload.timers.some(timer => timer.id === digestTimerId)) {
      digestTicket.current += 1;
      setDigestTimerId(null);
      setDigest(null);
      setDigestLoading(false);
      setDigestError("");
    }
  }, [payload, digestTimerId]);

  function openDrawer(timer: TimerRecord, opener: HTMLElement | null) {
    drawerOpenerRef.current = opener;
    setSelectedId(timer.id);
  }

  async function loadDigest(timer: TimerRecord) {
    const ticket = ++digestTicket.current;
    setDigestTimerId(timer.id);
    setDigest(null);
    setDigestError("");
    setDigestLoading(true);
    try {
      const data = await api<unknown>(
        `projects/${encodeURIComponent(project)}/timers/${encodeURIComponent(timer.id)}/digest?limit=20`,
        "GET");
      if (!mounted.current || ticket !== digestTicket.current) return;
      const next = asTimerDigestPayload(data);
      if (!next) {
        setDigest(null);
        setDigestError("The digest response was not understood.");
        return;
      }
      setDigest(next);
    } catch (cause) {
      if (!mounted.current || ticket !== digestTicket.current) return;
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      setDigest(null);
      setDigestError(serverMessage(cause));
    } finally {
      if (mounted.current && ticket === digestTicket.current) setDigestLoading(false);
    }
  }

  function closeDigest() {
    digestTicket.current += 1;
    setDigestTimerId(null);
    setDigest(null);
    setDigestLoading(false);
    setDigestError("");
  }

  function choosePreset(id: string) {
    setPresetId(id);
    if (id === "custom") {
      setFormError("");
      return;
    }
    const preset = payload?.presets.find(item => item.id === id);
    if (!preset) return;
    const interval = intervalToDraft(preset.interval_minutes);
    setDraft(current => ({
      ...current,
      title: preset.title,
      instructions: preset.instructions,
      intervalValue: String(interval.value),
      intervalUnit: interval.unit,
      scheduleMode: "interval",
    }));
    setFormError("");
  }

  function toggleAgent(agentId: string) {
    setFormError("");
    setDraft(current => ({
      ...current,
      agentIds: current.agentIds.includes(agentId)
        ? current.agentIds.filter(id => id !== agentId)
        : [...current.agentIds, agentId],
    }));
  }

  function resetForm() {
    setEditing(null);
    setPresetId("custom");
    setDraft(emptyDraft());
    setFormError("");
  }

  function cancelEdit() {
    resetForm();
  }

  function newTimerAction() {
    if (!canManage) return;
    resetForm();
    setNotice("");
    requestAnimationFrame(() => {
      formRef.current?.scrollIntoView?.({block: "nearest"});
      titleInputRef.current?.focus();
    });
  }

  function noteFailure(cause: unknown): string {
    return errorMessage(cause);
  }

  function focusForm() {
    requestAnimationFrame(() => {
      formRef.current?.scrollIntoView?.({block: "nearest"});
      titleInputRef.current?.focus();
    });
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const result = timerRequestDraft(draft, editingTimer);
    if (result.error) {
      setFormError(result.error);
      return;
    }
    setFormError("");
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (editing) {
        await api(`timers/${encodeURIComponent(editing.id)}`, "PATCH",
          {expected_revision: editing.revision, ...result.body}, undefined, crypto.randomUUID());
        setNotice("Timer updated.");
      } else {
        await api(`projects/${encodeURIComponent(project)}/timers`, "POST",
          result.body, undefined, crypto.randomUUID());
        setNotice("Timer saved.");
      }
      resetForm();
      await load();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 412) {
        await load();
        setError("The timer changed elsewhere. Reloaded the latest state.");
      } else if (cause instanceof ApiError && cause.status === 422
        && (cause.code === "invalid_request" || cause.code === "invalid_webhook_url")) {
        setFormError(serverMessage(cause));
      } else {
        setError(noteFailure(cause));
      }
    } finally {
      setBusy(false);
    }
  }

  async function patchEnabled(timer: TimerRecord) {
    if (busy) return;
    const wasEditing = editing && editing.id === timer.id ? editing : null;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const saved = await api<{id?: string; revision?: number}>(
        `timers/${encodeURIComponent(timer.id)}`, "PATCH",
        {expected_revision: timer.revision, enabled: !timer.enabled},
        undefined, crypto.randomUUID());
      setNotice(timer.enabled ? "Timer paused." : "Timer resumed.");
      if (wasEditing && typeof saved?.revision === "number") {
        setEditing({id: wasEditing.id, revision: saved.revision});
      }
      await load();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 412) {
        await load();
        setError("The timer changed elsewhere. Reloaded the latest state.");
      } else {
        setError(noteFailure(cause));
      }
    } finally {
      setBusy(false);
    }
  }

  async function fireNow(timer: TimerRecord) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api<FireResponse>(
        `timers/${encodeURIComponent(timer.id)}:fire`, "POST", {},
        undefined, crypto.randomUUID());
      const tasks = Array.isArray(result?.tasks) ? result.tasks.length : 0;
      if (result?.fire?.status === "skipped") {
        setNotice("Skipped: no active target agents.");
      } else if (tasks > 0) {
        setNotice(`Fired: ${tasks} ${tasks === 1 ? "task" : "tasks"} created.`);
      } else {
        setNotice("Fired: no tasks created.");
      }
      await load();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 412) {
        await load();
        setError("The timer changed elsewhere. Reloaded the latest state.");
      } else {
        setError(noteFailure(cause));
      }
    } finally {
      setBusy(false);
    }
  }

  function startEdit(timer: TimerRecord) {
    if (busy) return;
    const prepared = timerFromPayloadForEdit(timer);
    if (selectedId === timer.id) closeDrawer(false);
    setEditing({id: prepared.id, revision: prepared.revision});
    setDraft(prepared.draft);
    setPresetId("custom");
    setFormError("");
    setNotice("");
    focusForm();
  }

  async function removeTimer(timer: TimerRecord) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(`timers/${encodeURIComponent(timer.id)}`, "DELETE",
        {expected_revision: timer.revision});
      setNotice("Timer deleted.");
      if (editing && editing.id === timer.id) resetForm();
      if (selectedId === timer.id) closeDrawer(false);
      await load();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 412) {
        await load();
        setError("The timer changed elsewhere. Reloaded the latest state.");
      } else {
        setError(noteFailure(cause));
      }
    } finally {
      setBusy(false);
    }
  }

  function toggleSort(key: TimerSortKey) {
    if (sortKey === key) {
      setSortDir(current => (current === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  }

  function applyStat(key: TimerStatusFilter) {
    setStatusFilter(current => (key !== "" && current === key ? "" : key));
  }

  function clearFilters() {
    setQuery("");
    setStatusFilter("");
    setTargetFilter("");
    requestAnimationFrame(() => filterInputRef.current?.focus());
  }

  function renderForm() {
    return <form className="timer-form" data-testid="timer-form" ref={formRef}
      aria-label={editing ? "Edit timer" : "New timer"} aria-busy={busy} noValidate
      onSubmit={event => void handleSubmit(event)}>
      <div className="timer-form-head">
        <h2>{editing ? "Edit timer" : "New timer"}</h2>
        <span className="timer-editor-tag">{editing ? "Edit mode" : "Create"}</span>
      </div>
      {editingTimer && <p className="timer-edit-note" data-testid="timer-edit-note">
        {`Editing ${editingTimer.title} (${editingTimer.enabled ? "Active" : "Paused"}). Changes apply when you save.`}
      </p>}
      <div className="timer-field">
        <label className="timer-flabel" htmlFor="timer-preset">Preset</label>
        <select id="timer-preset" data-testid="timer-preset" aria-label="Preset" value={presetId}
          disabled={busy} onChange={event => choosePreset(event.target.value)}>
          <option value="custom">Custom instructions</option>
          {(payload?.presets ?? []).map(preset => (
            <option key={preset.id} value={preset.id}>{preset.label}</option>
          ))}
        </select>
      </div>
      {pickedPreset && <p className="timer-preset-description" data-testid="timer-preset-description">
        {pickedPreset.description}</p>}
      <div className="timer-field">
        <label className="timer-flabel" htmlFor="timer-title">Title</label>
        <input id="timer-title" ref={titleInputRef} type="text" data-testid="timer-title"
          aria-label="Title" maxLength={MAX_TITLE} autoComplete="off" spellCheck={false}
          value={draft.title} disabled={busy} placeholder="Name this timer"
          aria-invalid={invalidField === "title" ? true : undefined}
          onChange={event => { setFormError(""); setDraft(current => ({...current, title: event.target.value})); }}/>
      </div>
      <div className="timer-field">
        <label className="timer-flabel" htmlFor="timer-instructions">Instructions (markdown)</label>
        <textarea id="timer-instructions" data-testid="timer-instructions" aria-label="Instructions markdown"
          rows={5} maxLength={MAX_INSTRUCTIONS} value={draft.instructions} disabled={busy}
          placeholder="What each agent should do, in markdown. Sent verbatim as the task description."
          aria-invalid={invalidField === "instructions" ? true : undefined}
          onChange={event => { setFormError(""); setDraft(current => ({...current, instructions: event.target.value})); }}/>
      </div>
      <div className="timer-field">
        <span className="timer-flabel" id="timer-schedule-label">Schedule</span>
        <div className="timer-schedmode" role="radiogroup" aria-labelledby="timer-schedule-label">
          <button type="button" role="radio" aria-checked={draft.scheduleMode === "interval"}
            className={draft.scheduleMode === "interval" ? "timer-schedbtn is-on" : "timer-schedbtn"}
            data-testid="timer-schedule-mode-interval" disabled={busy}
            onClick={() => { setFormError(""); setDraft(current => ({...current, scheduleMode: "interval"})); }}>
            Interval</button>
          <button type="button" role="radio" aria-checked={draft.scheduleMode === "cron"}
            className={draft.scheduleMode === "cron" ? "timer-schedbtn is-on" : "timer-schedbtn"}
            data-testid="timer-schedule-mode-cron" disabled={busy}
            onClick={() => { setFormError(""); setDraft(current => ({...current, scheduleMode: "cron"})); }}>
            Cron</button>
        </div>
        {draft.scheduleMode === "cron" ? <>
          <div className="timer-field">
            <label className="timer-flabel" htmlFor="timer-cron">Cron expression (5 fields)</label>
            <input id="timer-cron" type="text" data-testid="timer-cron" aria-label="Cron expression"
              maxLength={MAX_CRON} autoComplete="off" spellCheck={false}
              value={draft.cron} disabled={busy} placeholder="0 9 * * 1-5"
              aria-invalid={invalidField === "schedule" && formError.startsWith("Cron") ? true : undefined}
              onChange={event => { setFormError(""); setDraft(current => ({...current, cron: event.target.value})); }}/>
            <p className="timer-fhint">Five whitespace-separated fields: minute hour day-of-month month
              day-of-week. Example: 0 9 * * 1-5 runs at 09:00 on weekdays.</p>
          </div>
          <div className="timer-field">
            <label className="timer-flabel" htmlFor="timer-timezone">
              IANA timezone; UTC works everywhere, non-UTC needs tzdata on Windows</label>
            <input id="timer-timezone" type="text" data-testid="timer-timezone"
              aria-label="IANA timezone; UTC works everywhere, non-UTC needs tzdata on Windows"
              maxLength={MAX_TIMEZONE} autoComplete="off" spellCheck={false}
              value={draft.timezone} disabled={busy} placeholder="UTC"
              aria-invalid={invalidField === "schedule" && formError.startsWith("Timezone") ? true : undefined}
              onChange={event => { setFormError(""); setDraft(current => ({...current, timezone: event.target.value})); }}/>
            <p className="timer-fhint">Defaults to UTC. The server validates the zone name.</p>
          </div>
        </> : <>
          <div className="timer-schedule-fields" role="group" aria-label="Interval schedule">
            <span className="timer-schedule-every">Every</span>
            <input type="number" data-testid="timer-interval-value" aria-label="Interval value"
              min={1} step={1} inputMode="numeric" value={draft.intervalValue} disabled={busy}
              aria-invalid={invalidField === "interval" ? true : undefined}
              onChange={event => { setFormError(""); setDraft(current => ({...current, intervalValue: event.target.value})); }}/>
            <select data-testid="timer-interval-unit" aria-label="Interval unit" value={draft.intervalUnit}
              disabled={busy}
              onChange={event => { setFormError(""); setDraft(current => ({
                ...current, intervalUnit: event.target.value === "minutes" ? "minutes" : "hours",
              })); }}>
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
            </select>
          </div>
          <p className="timer-fhint">Interval value is a whole number; server bounds are 1 to 43200 minutes.</p>
        </>}
      </div>
      <label className="timer-toggle" htmlFor="timer-skip-busy">
        <input id="timer-skip-busy" type="checkbox" data-testid="timer-skip-busy"
          checked={draft.skipIfAgentBusy} disabled={busy}
          onChange={event => { setFormError(""); setDraft(current => ({
            ...current, skipIfAgentBusy: event.target.checked,
          })); }}/>
        <span>Skip agents with an active execution</span>
      </label>
      <label className="timer-toggle" htmlFor="timer-enabled">
        <input id="timer-enabled" type="checkbox" data-testid="timer-enabled" checked={draft.enabled}
          disabled={busy}
          onChange={event => setDraft(current => ({...current, enabled: event.target.checked}))}/>
        <span>Enabled</span>
      </label>
      <div className="timer-field">
        <label className="timer-flabel" htmlFor="timer-webhook">Webhook URL (optional)</label>
        <input id="timer-webhook" type="text" data-testid="timer-webhook" aria-label="Webhook URL (optional)"
          maxLength={MAX_WEBHOOK_URL} autoComplete="off" spellCheck={false}
          value={draft.webhookUrl} disabled={busy} placeholder="http://127.0.0.1:9000/hook"
          aria-invalid={invalidField === "webhook" ? true : undefined}
          onChange={event => { setFormError(""); setDraft(current => ({...current, webhookUrl: event.target.value})); }}/>
        <p className="timer-fhint" data-testid="timer-webhook-hint">
          {"Loopback http://127.0.0.1:<port>/... works by default; remote https URLs work only when the operator allowlisted the URL prefix. Delivery is attempted once after the fire commits."}
        </p>
      </div>
      <div className="timer-field">
        <span className="timer-flabel" id="timer-targets-label">Target agents</span>
        <div className="timer-targets" role="group" aria-label="Target agents">
          <button type="button" data-testid="timer-targets-all"
            className={draft.targetMode === "all" ? "timer-target-option selected" : "timer-target-option"}
            aria-pressed={draft.targetMode === "all"} disabled={busy}
            onClick={() => { setFormError(""); setDraft(current => ({...current, targetMode: "all"})); }}>All agents</button>
          <button type="button" data-testid="timer-targets-agents"
            className={draft.targetMode === "agents" ? "timer-target-option selected" : "timer-target-option"}
            aria-pressed={draft.targetMode === "agents"} disabled={busy}
            aria-invalid={invalidField === "targets" ? true : undefined}
            onClick={() => { setFormError(""); setDraft(current => ({...current, targetMode: "agents"})); }}>Selected agents</button>
        </div>
        {draft.targetMode === "agents" && <div className="timer-agent-chips" data-testid="timer-agent-chips">
          {sortedAgents.map(agent => {
            const selected = draft.agentIds.includes(agent.id);
            return <button key={agent.id} type="button"
              className={selected ? "timer-agent-chip selected" : "timer-agent-chip"}
              data-testid="timer-agent-chip" data-agent={agent.id} aria-pressed={selected}
              disabled={busy} onClick={() => toggleAgent(agent.id)}>
              <span className="timer-chip-initials" aria-hidden="true">{agentInitials(agent.display_name)}</span>
              <span className="timer-chip-name">{agent.display_name}{agent.zone ? ` · ${agent.zone}` : ""}</span>
            </button>;
          })}
          {sortedAgents.length === 0 && <p className="timer-chip-empty">No live agents in this project.</p>}
        </div>}
      </div>
      {formError && <p className="timer-form-error" role="alert" data-testid="timer-form-error">{formError}</p>}
      <div className="timer-form-actions">
        <button type="submit" className="timer-btn timer-btn-primary" data-testid="timer-save" disabled={busy}>
          {busy ? "Saving..." : editing ? "Save changes" : "Save timer"}</button>
        {editing && <button type="button" className="timer-btn" data-testid="timer-cancel-edit"
          disabled={busy} onClick={cancelEdit}>Cancel edit</button>}
      </div>
    </form>;
  }

  function renderRow(timer: TimerRecord) {
    const canAct = !busy && timer.can_manage;
    const selected = selectedId === timer.id;
    const nextText = !timer.enabled
      ? "Paused"
      : timer.next_fire_at
        ? `Next ${relativeFireLabel(timer.next_fire_at, payload?.server_time ?? Number.NaN)}`
        : "Next unknown";
    const active = timer.enabled;
    return <tr key={timer.id} className={selected ? "timer-row is-selected" : "timer-row"}
      data-testid="timer-card" data-timer={timer.id}>
      <td data-label="Title">
        <div className="timer-titlecell">
          <button type="button" className="timer-rowopen" aria-haspopup="dialog"
            aria-controls="timer-drawer" aria-expanded={selected}
            onClick={event => openDrawer(timer, event.currentTarget)}>
            <span className="timer-card-title">{timer.title}</span>
            <span className="timer-card-owner">{ownerLabel(timer.owner)}</span>
            <span className="timer-rowpreview">{instructionPreview(timer.instructions)}</span>
          </button>
          <button type="button" className="timer-digestbtn" data-testid="timer-digest"
            aria-label={`Digest ${timer.title}`} disabled={busy}
            onClick={() => void loadDigest(timer)}>Digest</button>
        </div>
      </td>
      <td data-label="Status">
        <span className={`timer-badge chip ${active ? "chip--accent" : "chip--warn"}`}>
          {active ? "Active" : "Paused"}
        </span>
      </td>
      <td data-label="Schedule">
        <div className="timer-cell"><span className="timer-cellmain">{scheduleLabel(timer)}</span></div>
      </td>
      <td data-label="Targets">
        <div className="timer-cell"><span className="timer-cellmain">{targetLabel(timer, payload?.agents ?? [])}</span></div>
      </td>
      <td data-label="Next">
        <div className="timer-cell timer-card-next" title={timer.next_fire_at ?? ""}>
          <span className="timer-cellmain">{nextText}</span>
          {active && timer.next_fire_at && <span className="timer-cellsub timer-next-absolute"
            data-testid="timer-next-absolute">{nextFireAbsolute(timer.next_fire_at)}</span>}
        </div>
      </td>
      <td data-label="Last fire">
        <div className="timer-cell"><span className="timer-cellmain timer-card-last">{lastFireLabel(timer.last_fire)}</span></div>
      </td>
      {canManage && <td data-label="Actions">
        <div className="timer-cell">
          <span className="timer-rowacts">
            <button type="button" className="timer-iconbtn"
              aria-label={`${active ? "Pause" : "Resume"} ${timer.title}`} disabled={!canAct}
              onClick={() => void patchEnabled(timer)}>
              {active ? <Pause className="timer-ico" aria-hidden="true"/> : <Play className="timer-ico" aria-hidden="true"/>}
              <span className="timer-sr-only">{active ? "Pause" : "Resume"}</span>
            </button>
            <button type="button" className="timer-iconbtn" aria-label={`Run now ${timer.title}`}
              disabled={!canAct} onClick={() => void fireNow(timer)}>
              <Zap className="timer-ico" aria-hidden="true"/><span className="timer-sr-only">Run now</span>
            </button>
            <button type="button" className="timer-iconbtn" aria-label={`Edit ${timer.title}`}
              disabled={!canAct} onClick={() => startEdit(timer)}>
              <Pencil className="timer-ico" aria-hidden="true"/><span className="timer-sr-only">Edit</span>
            </button>
            {timer.can_delete && <button type="button" className="timer-iconbtn timer-iconbtn-danger"
              aria-label={`Delete ${timer.title}`} disabled={busy}
              onClick={() => setConfirmDelete(timer)}>
              <Trash2 className="timer-ico" aria-hidden="true"/><span className="timer-sr-only">Delete</span>
            </button>}
          </span>
        </div>
      </td>}
    </tr>;
  }

  function renderDrawer(timer: TimerRecord) {
    const active = timer.enabled;
    const canAct = !busy && timer.can_manage;
    const timerFires = payload?.fires.filter(fire => fire.timer_id === timer.id) ?? [];
    const nextRel = active
      ? (timer.next_fire_at
        ? `Next ${relativeFireLabel(timer.next_fire_at, payload?.server_time ?? Number.NaN)}`
        : "Next unknown")
      : "Paused";
    const nextAbs = active && timer.next_fire_at ? nextFireAbsolute(timer.next_fire_at) : "";
    const targets = targetLabel(timer, payload?.agents ?? []);
    const badge = <span className={`timer-badge chip ${active ? "chip--accent" : "chip--warn"}`}>
      {active ? "Active" : "Paused"}</span>;
    return <>
      <div className="timer-drawer-scrim" data-testid="timer-drawer-scrim" onClick={() => closeDrawer(true)}/>
      <aside className="timer-drawer" id="timer-drawer" role="dialog" aria-modal="true"
        aria-labelledby="timer-drawer-title" data-testid="timer-drawer">
        <div className="timer-drawer-head">
          <p className="timer-drawer-kicker">{"Timer detail · Ledger row"}</p>
          <button ref={drawerCloseRef} type="button" className="timer-iconbtn"
            aria-label="Close timer detail" data-testid="timer-drawer-close" onClick={() => closeDrawer(true)}>
            <X className="timer-ico" aria-hidden="true"/>
          </button>
        </div>
        <div className="timer-drawer-scroll">
          <div className="timer-drawer-titlewrap">
            <h2 id="timer-drawer-title">{timer.title}</h2>
            {badge}
          </div>
          <p className="timer-drawer-owner">{ownerLabel(timer.owner)}</p>
          <dl className="timer-dgrid">
            <div><dt>Status</dt><dd>{active ? "Active" : "Paused"}</dd></div>
            <div><dt>Owner</dt><dd>{ownerLabel(timer.owner)}</dd></div>
            <div><dt>Schedule</dt><dd>{scheduleLabel(timer)}
              {timer.cron
                ? <span className="timer-dsub">{`Timezone ${timer.timezone || "UTC"}`}</span>
                : <span className="timer-dsub">{`Interval ${timer.interval_minutes} min`}</span>}</dd></div>
            <div><dt>Targets</dt><dd>{targets}
              {timer.target_mode === "agents" && <span className="timer-dsub">Selected agents</span>}</dd></div>
            <div><dt>Next</dt><dd>{nextRel}
              {nextAbs && <span className="timer-dsub">{nextAbs}</span>}
              {!active && <span className="timer-dsub">Scheduled runs stop while paused; Run now still works.</span>}</dd></div>
            <div><dt>Last fire</dt><dd>{lastFireLabel(timer.last_fire)}
              {timer.last_fire && timer.last_fire.status === "fired"
                && <span className="timer-dsub">{timer.last_fire.trigger === "manual" ? "Manual fire" : "Scheduled fire"}</span>}</dd></div>
            {timer.conditions && timer.conditions.skip_if_agent_busy && <div>
              <dt>Conditions</dt><dd>Skip agents with an active execution</dd></div>}
            {timer.webhook_url && <div><dt>Webhook</dt>
              <dd className="timer-dwebhook">{timer.webhook_url}
                <span className="timer-dsub">Delivery is attempted once after the fire commits.</span></dd></div>}
          </dl>
          <h3 className="timer-dsec">Instructions (markdown)</h3>
          <pre className="timer-dcode">{timer.instructions}</pre>
          <p className="timer-dnote">Sent verbatim as the task description. Tasks stay queued until the target agent's worker polls for them.</p>
          {canManage ? <>
            <h3 className="timer-dsec">Actions</h3>
            <div className="timer-dacts">
              <button type="button" className="timer-btn timer-btn-sm" disabled={!canAct}
                onClick={() => void patchEnabled(timer)}>{active ? "Pause" : "Resume"}</button>
              <button type="button" className="timer-btn timer-btn-sm" disabled={!canAct}
                onClick={() => void fireNow(timer)}>Run now</button>
              <button type="button" className="timer-btn timer-btn-sm" disabled={!canAct}
                onClick={() => startEdit(timer)}>Edit</button>
              {timer.can_delete && <button type="button" className="timer-btn timer-btn-sm timer-btn-danger"
                disabled={busy} onClick={() => setConfirmDelete(timer)}>Delete</button>}
            </div>
            {!timer.can_delete && <p className="timer-dnote">Delete is not available for this timer. Pause stops scheduled runs.</p>}
          </> : <p className="timer-dnote" data-testid="timer-drawer-readonly">
            Read-only view: only admin and human operator roles can create or edit timers.
          </p>}
          <h3 className="timer-dsec">Fires for this timer</h3>
          {timerFires.length === 0
            ? <p className="timer-dnote">No fires recorded for this timer yet.</p>
            : <ul className="timer-dfires">
              {timerFires.map(fire => <li key={fire.id}>
                <span className="timer-fire-trigger">{fire.trigger === "manual" ? "Manual" : "Schedule"}</span>
                <span>{fireStatusLabel({...fire, task_count: fireTaskCount(fire)})}</span>
                <span className="timer-dfire-time">{fireTimeLabel(fire.fired_at)}</span>
              </li>)}
            </ul>}
        </div>
      </aside>
    </>;
  }

  function renderStat(key: TimerStatusFilter, label: string, value: number) {
    const on = statusFilter === key;
    return <button key={key || "all"} type="button" className={on ? "timer-stat is-on" : "timer-stat"}
      data-testid={`timer-stat-${key || "all"}`} data-stat={key} aria-pressed={on}
      onClick={() => applyStat(key)}>
      <span className="timer-stat-k">{label}</span>
      <b className="timer-stat-v">{value}</b>
    </button>;
  }

  const columnCount = canManage ? 7 : 6;
  const resultCount = payload
    ? (payload.timers.length === 0 ? "0 timers" : `Showing ${visibleTimers.length} of ${payload.timers.length} timers`)
    : "";

  return <section className="timers-view" data-testid="timers" data-project={project} data-role={role}
    aria-busy={loading || busy} aria-label="Timers">
    <header className="surface-head timers-head timer-vhead">
      <div className="surface-head-text timers-head-text timer-vhead-text">
        <p className="timer-crumb">
          <span>Agents</span><span className="timer-csep" aria-hidden="true">/</span>
          <span>Timers</span><span className="timer-csep" aria-hidden="true">{"·"}</span>
          <span className="timer-crumb-dir">Ledger console</span>
        </p>
        <div className="timer-vtitle">
          <h2><Timer className="ui-icon" aria-hidden="true"/>Timers</h2>
          {payload && <span className="surface-count count-pill" data-testid="timers-count"
            title="Timers in this project">{payload.timers.length}</span>}
        </div>
        <p className="timer-note timers-note">Timers create one assigned task per target agent each time they fire.
          Tasks stay queued until that agent's worker polls for them.</p>
      </div>
      <div className="surface-head-actions timers-head-actions timer-vhead-tools">
        <button type="button" className={loading ? "timer-btn is-busy" : "timer-btn"}
          disabled={loading || busy} onClick={() => void load()}>
          <RefreshCw className="timer-ico" aria-hidden="true"/>Refresh
        </button>
        {canManage && payload && <button type="button" className="timer-btn timer-btn-primary"
          data-testid="timer-new" onClick={newTimerAction}>
          <Plus className="timer-ico" aria-hidden="true"/>New timer
        </button>}
      </div>
    </header>

    {error && <p className="timers-error timer-alertbar" role="alert" data-testid="timers-error">
      <TriangleAlert className="timer-ico" aria-hidden="true"/><span>{error}</span></p>}
    {notice && <p className="timers-notice timer-msgbar" role="status" data-testid="timers-notice">{notice}</p>}

    {loading && !payload && <div className="timer-statepanel" data-testid="timers-loading">
      <p className="timer-state-kicker">Loading</p>
      <p className="timer-state-title" role="status">Loading timers...</p>
      <p className="timer-state-sub">Reading timers, recent fires and agent targets for this project.
        Nothing is listed until the read resolves.</p>
    </div>}

    {!canManage && payload && <div className="timers-readonly timer-robar" data-testid="timers-readonly">
      <Lock className="timer-ico" aria-hidden="true"/>
      <p>{"Read-only view: only admin and human operator roles can create or edit timers."}</p>
    </div>}

    {payload && <div className={canManage ? "timer-workbench" : "timer-workbench timer-workbench--no-rail"}>
      <div className="timer-maincol">
        <section className="timer-panel timer-ledger-panel" aria-labelledby="timer-ledger-title">
          <div className="timer-panel-head">
            <h3 id="timer-ledger-title">Timer ledger</h3>
            <p className="timer-rescount" data-testid="timers-result-count" aria-live="polite">{resultCount}</p>
          </div>

          {payload.timers.length === 0 && <div className="timers-empty" data-testid="timers-empty">
            <Timer className="empty-icon" aria-hidden="true"/>
            <p className="timer-empty-title">No timers yet.</p>
            <small>Nothing fires until a target agent is connected and running.
              {canManage && " You can create a timer now; its tasks wait for that agent."}</small>
          </div>}

          {payload.timers.length > 0 && <>
            <div className="timer-stats" data-testid="timers-stats" role="group"
              aria-label="Derived totals from the ledger">
              {renderStat("", "Timers", stats.total)}
              {renderStat("active", "Active", stats.active)}
              {renderStat("paused", "Paused", stats.paused)}
              {renderStat("never", "Never fired", stats.never)}
            </div>

            <div className="timer-toolbar" role="group" aria-label="Filter and sort timers">
              <span className="timer-searchbox">
                <Search className="timer-ico" aria-hidden="true"/>
                <label className="timer-sr-only" htmlFor="timer-filter">Filter timers</label>
                <input id="timer-filter" ref={filterInputRef} type="text" data-testid="timer-filter"
                  placeholder="Filter timers by title, instructions, or target" autoComplete="off"
                  spellCheck={false} value={query} onChange={event => setQuery(event.target.value)}/>
              </span>
              <div className="timer-seg" role="group" aria-label="Filter by status">
                {STATUS_OPTIONS.map(option => {
                  const on = statusFilter === option.key;
                  return <button key={option.id} type="button"
                    className={on ? "timer-segbtn is-on" : "timer-segbtn"}
                    data-testid={`timer-status-${option.id}`} data-status={option.key}
                    aria-pressed={on} onClick={() => setStatusFilter(option.key)}>{option.label}</button>;
                })}
              </div>
              <label className="timer-tfilter" htmlFor="timer-target-filter">Target</label>
              <select id="timer-target-filter" data-testid="timer-target-filter" aria-label="Filter by target"
                value={targetFilter} onChange={event => setTargetFilter(event.target.value)}>
                <option value="">All targets</option>
                {sortedAgents.map(agent => (
                  <option key={agent.id} value={agent.id}>{agent.display_name}</option>
                ))}
              </select>
            </div>

            <div className="timer-list" data-testid="timer-list">
              <table className="timer-ledger" aria-labelledby="timer-ledger-title">
                <colgroup>
                  {canManage
                    ? <><col style={{width: "21%"}}/><col style={{width: "9%"}}/><col style={{width: "11%"}}/>
                      <col style={{width: "11%"}}/><col style={{width: "14%"}}/><col style={{width: "16%"}}/>
                      <col style={{width: "18%"}}/></>
                    : <><col style={{width: "28%"}}/><col style={{width: "10%"}}/><col style={{width: "12%"}}/>
                      <col style={{width: "16%"}}/><col style={{width: "17%"}}/><col style={{width: "17%"}}/></>}
                </colgroup>
                <thead>
                  <tr>
                    {SORT_COLUMNS.map(column => {
                      const active = sortKey === column.key;
                      const ariaSort = active ? (sortDir === "asc" ? "ascending" : "descending") : "none";
                      return <th key={column.key} scope="col" aria-sort={ariaSort as "ascending" | "descending" | "none"}>
                        <button type="button" className={active ? "timer-sortbtn is-sorted" : "timer-sortbtn"}
                          data-testid={`timer-sort-${column.key}`} data-sort={column.key}
                          onClick={() => toggleSort(column.key)}>
                          {column.label}
                          <span className="timer-smark" aria-hidden="true">
                            {active ? (sortDir === "asc"
                              ? <ChevronUp className="timer-smark-ico"/>
                              : <ChevronDown className="timer-smark-ico"/>) : null}
                          </span>
                        </button>
                      </th>;
                    })}
                    {canManage && <th scope="col"><span className="timer-thplain">Actions</span></th>}
                  </tr>
                </thead>
                {visibleTimers.length === 0
                  ? <tbody>
                    <tr className="timer-norow">
                      <td colSpan={columnCount}>
                        <div className="timer-noresults">
                          <b>No timers match this filter.</b>
                          <p>{`Clear the search, status or target filter to see all ${payload.timers.length} timers.`}</p>
                          <button type="button" className="timer-btn timer-btn-sm"
                            data-testid="timer-clear-filters" onClick={clearFilters}>Clear filters</button>
                        </div>
                      </td>
                    </tr>
                  </tbody>
                  : <tbody>{visibleTimers.map(timer => renderRow(timer))}</tbody>}
              </table>
            </div>

            {payload.truncated && <p className="timers-truncated timer-truncnote" data-testid="timers-truncated">
              Showing the first {payload.limits.timers} timers; this project has more.</p>}
            <p className="timer-ledger-hint">{canManage
              ? "Column headings sort the ledger. Row actions: pause or resume, run now, edit, delete. Select a timer title to open its detail drawer."
              : "Column headings sort the ledger. Select a timer title to open its detail drawer. Row actions are hidden for this role."}</p>
          </>}
        </section>

        {payload.fires.length > 0 && <section className="timer-panel timer-fires-panel" data-testid="timer-fires"
          aria-label="Recent fires">
          <div className="timer-panel-head">
            <h3 id="timer-fires-title">Recent fires</h3>
            <p className="timer-rescount" data-testid="timers-fires-count">
              {`${payload.fires.length} ${payload.fires.length === 1 ? "fire" : "fires"} shown`}</p>
          </div>
          <table className="timer-fires-table" aria-labelledby="timer-fires-title">
            <colgroup>
              <col style={{width: "34%"}}/><col style={{width: "12%"}}/>
              <col style={{width: "18%"}}/><col style={{width: "21%"}}/>
              <col style={{width: "15%"}}/>
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Timer</th>
                <th scope="col">Trigger</th>
                <th scope="col">When</th>
                <th scope="col">Result</th>
                <th scope="col">Webhook</th>
              </tr>
            </thead>
            <tbody>
              {payload.fires.map(fire => {
                const skippedTargets = Array.isArray(fire.skipped_agents) ? fire.skipped_agents.length : 0;
                return <tr key={fire.id} className="timer-fire" data-testid="timer-fire" data-fire={fire.id}>
                  <td data-label="Timer">
                    <span className="timer-fire-timer">{timerTitles.get(fire.timer_id) ?? "Removed timer"}</span>
                  </td>
                  <td data-label="Trigger">
                    <span className="timer-fire-trigger">{fire.trigger === "manual" ? "Manual" : "Schedule"}</span>
                  </td>
                  <td data-label="When">
                    <span className="timer-fire-time">{fireTimeLabel(fire.fired_at)}</span>
                  </td>
                  <td data-label="Result">
                    <span className="timer-fire-status">
                      {fireStatusLabel({...fire, task_count: fireTaskCount(fire)})}
                      {skippedTargets > 0 && <span className="timer-fire-skipped">
                        {` · ${skippedTargets} ${skippedTargets === 1 ? "target" : "targets"} unavailable`}</span>}
                    </span>
                  </td>
                  <td data-label="Webhook">
                    <span className={webhookBadgeClass(fire.webhook_result)} data-testid="timer-webhook-result">
                      {webhookResultLabel(fire.webhook_result)}
                    </span>
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
          {payload.fires_truncated && <p className="timers-truncated timer-truncnote"
            data-testid="timers-fires-truncated">
            Showing the latest {payload.limits.fires} fires; this project has more.</p>}
        </section>}

        {digestError && <p className="timers-error timer-alertbar" role="alert"
          data-testid="timer-digest-error">
          <TriangleAlert className="timer-ico" aria-hidden="true"/><span>{digestError}</span></p>}
        {digestLoading && <p className="timer-state-kicker" role="status"
          data-testid="timer-digest-loading">Loading digest...</p>}
        {digest && <section className="timer-panel timer-digest-panel" data-testid="timer-digest-panel"
          aria-labelledby="timer-digest-title">
          <div className="timer-panel-head">
            <h3 id="timer-digest-title">{`Fire digest: ${digestTitle}`}</h3>
            <button type="button" className="timer-btn timer-btn-sm" data-testid="timer-digest-close"
              onClick={closeDigest}>Close</button>
          </div>
          <p className="timer-dnote">Read-only snapshot from GET digest (limit 20, newest fires first).
            Tasks omit execution status when the server did not record one.</p>
          {sortedDigestFires.length === 0
            ? <p className="timer-dnote">No fires recorded for this timer in the digest.</p>
            : <ol className="timer-digest-fires">
              {sortedDigestFires.map(fire => <li key={fire.fire_id} className="timer-digest-fire"
                data-testid="timer-digest-fire" data-fire-id={fire.fire_id}>
                <div className="timer-digest-firehead">
                  <span className="timer-fire-trigger">{fire.trigger === "manual" ? "Manual" : "Schedule"}</span>
                  <span className="timer-digest-status">{`${fire.status} · ${fireTimeLabel(fire.fired_at)}`}</span>
                </div>
                {fire.tasks.length === 0
                  ? <p className="timer-dnote">No tasks recorded for this fire.</p>
                  : <ul className="timer-digest-tasks">
                    {fire.tasks.map(task => <li key={task.task_id} className="timer-digest-task"
                      data-testid="timer-digest-task" data-task-id={task.task_id}>
                      <span className="timer-digest-taskid">{task.task_id}</span>
                      <span className="timer-digest-taskstatus">{task.status}</span>
                      {typeof task.execution_status === "string" && task.execution_status
                        && <span className="timer-digest-exec" data-testid="timer-digest-execution">
                          {`execution: ${task.execution_status}`}</span>}
                    </li>)}
                  </ul>}
              </li>)}
            </ol>}
          {digest.truncated && <p className="timer-truncnote" data-testid="timer-digest-truncated">
            Truncated: the server limited the fires or tasks in this digest.</p>}
        </section>}
      </div>

      {canManage && <aside className="timer-rail" data-testid="timer-rail" aria-label="Timer editor">
        {renderForm()}
      </aside>}
    </div>}

    {selectedTimer && renderDrawer(selectedTimer)}

    <ConfirmDialog open={Boolean(confirmDelete)}
      title={`Delete timer "${confirmDelete?.title ?? ""}"?`}
      body="Scheduled runs stop and the timer is removed. Its past fires stay in the history below."
      confirmLabel="Delete timer" danger busy={busy}
      onConfirm={() => { const timer = confirmDelete; setConfirmDelete(null); if (timer) void removeTimer(timer); }}
      onCancel={() => { if (!busy) setConfirmDelete(null); }}/>
  </section>;
}
