/**
 * Timers page: interval check-ins that queue one assigned task per target agent
 * each time they fire. Operators (admin/human) create, edit, pause, fire and
 * delete timers; every other role reads the list. The server owns schedule math,
 * authorization and the preset catalogue; this view renders the payload and
 * mirrors the same bounds before a submit. It never polls: it reloads on the
 * shell's invalidation, the explicit Refresh button and after each mutation.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {RefreshCw, Timer} from "lucide-react";
import {api, ApiError} from "./api";
import {ConfirmDialog} from "./ConfirmDialog";
import {
  MAX_INSTRUCTIONS, MAX_TITLE, asTimersPayload,
  fireStatusLabel, formatInterval, intervalToDraft, lastFireLabel, ownerLabel,
  relativeFireLabel, targetLabel, timerFromPayloadForEdit, validateTimerDraft,
  type TimerDraft, type TimerFire, type TimerRecord, type TimersPayload,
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
  };
}

function errorMessage(cause: unknown) {
  return cause instanceof ApiError ? cause.message : String(cause);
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

function fireTimeLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "unknown";
  return date.toLocaleString([], {month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"});
}

function nextFireAbsolute(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "time unknown";
  return date.toLocaleString([], {weekday: "short", month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit"});
}

type FireResponse = {
  id?: string;
  timer_id?: string;
  fire?: {status?: string; reason?: string | null} | null;
  tasks?: unknown[] | null;
};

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
  const generation = useRef(0);
  const mounted = useRef(true);
  const lastProject = useRef("");
  const abortRef = useRef<AbortController | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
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

  function choosePreset(id: string) {
    setPresetId(id);
    if (id === "custom") return;
    const preset = payload?.presets.find(item => item.id === id);
    if (!preset) return;
    const interval = intervalToDraft(preset.interval_minutes);
    setDraft(current => ({
      ...current,
      title: preset.title,
      instructions: preset.instructions,
      intervalValue: String(interval.value),
      intervalUnit: interval.unit,
    }));
    setFormError("");
  }

  function toggleAgent(agentId: string) {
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

  function noteFailure(cause: unknown): string {
    return errorMessage(cause);
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const result = validateTimerDraft(draft);
    if (!result.ok) {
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
    const prepared = timerFromPayloadForEdit(timer);
    setEditing({id: prepared.id, revision: prepared.revision});
    setDraft(prepared.draft);
    setPresetId("custom");
    setFormError("");
    setNotice("");
    formRef.current?.scrollIntoView?.({block: "nearest"});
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

  function renderForm() {
    return <form className="timer-form" data-testid="timer-form" ref={formRef}
      aria-label={editing ? "Edit timer" : "New timer"} onSubmit={event => void handleSubmit(event)}>
      <div className="timer-form-head">
        <h3>{editing ? "Edit timer" : "New timer"}</h3>
      </div>
      <div className="timer-form-row">
        <label className="timer-field">Preset
          <select data-testid="timer-preset" aria-label="Preset" value={presetId}
            disabled={busy} onChange={event => choosePreset(event.target.value)}>
            <option value="custom">Custom instructions</option>
            {(payload?.presets ?? []).map(preset => (
              <option key={preset.id} value={preset.id}>{preset.label}</option>
            ))}
          </select>
        </label>
      </div>
      {pickedPreset && <p className="timer-preset-description" data-testid="timer-preset-description">
        {pickedPreset.description}</p>}
      <div className="timer-form-row">
        <label className="timer-field timer-field-grow">Title
          <input type="text" data-testid="timer-title" aria-label="Title" maxLength={MAX_TITLE}
            value={draft.title} disabled={busy} placeholder="Name this timer"
            onChange={event => setDraft(current => ({...current, title: event.target.value}))}/>
        </label>
      </div>
      <div className="timer-form-row">
        <label className="timer-field timer-field-grow">Instructions (markdown)
          <textarea data-testid="timer-instructions" aria-label="Instructions markdown" rows={7}
            maxLength={MAX_INSTRUCTIONS} value={draft.instructions} disabled={busy}
            placeholder="What each agent should do, in markdown. Sent verbatim as the task description."
            onChange={event => setDraft(current => ({...current, instructions: event.target.value}))}/>
        </label>
      </div>
      <div className="timer-form-row">
        <div className="timer-field timer-schedule-field">
          <span className="timer-field-label">Schedule</span>
          <div className="timer-schedule-fields">
            <span className="timer-schedule-every">Every</span>
            <input type="number" data-testid="timer-interval-value" aria-label="Interval value"
              min={1} step={1} value={draft.intervalValue} disabled={busy}
              onChange={event => setDraft(current => ({...current, intervalValue: event.target.value}))}/>
            <select data-testid="timer-interval-unit" aria-label="Interval unit" value={draft.intervalUnit}
              disabled={busy}
              onChange={event => setDraft(current => ({
                ...current, intervalUnit: event.target.value === "minutes" ? "minutes" : "hours",
              }))}>
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
            </select>
          </div>
        </div>
        <label className="timer-toggle">
          <input type="checkbox" data-testid="timer-enabled" checked={draft.enabled} disabled={busy}
            onChange={event => setDraft(current => ({...current, enabled: event.target.checked}))}/>
          <span>Enabled</span>
        </label>
      </div>
      <div className="timer-form-row">
        <div className="timer-field timer-field-grow">
          <span className="timer-field-label">Target agents</span>
          <div className="timer-targets" role="group" aria-label="Target agents">
            <button type="button" data-testid="timer-targets-all"
              className={draft.targetMode === "all" ? "timer-target-option selected" : "timer-target-option"}
              aria-pressed={draft.targetMode === "all"} disabled={busy}
              onClick={() => setDraft(current => ({...current, targetMode: "all"}))}>All agents</button>
            <button type="button" data-testid="timer-targets-agents"
              className={draft.targetMode === "agents" ? "timer-target-option selected" : "timer-target-option"}
              aria-pressed={draft.targetMode === "agents"} disabled={busy}
              onClick={() => setDraft(current => ({...current, targetMode: "agents"}))}>Selected agents</button>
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
            {sortedAgents.length === 0 && <p className="timers-note">No live agents in this project.</p>}
          </div>}
        </div>
      </div>
      {formError && <p className="timer-form-error" role="alert" data-testid="timer-form-error">{formError}</p>}
      <div className="timer-form-actions">
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "Saving…" : editing ? "Save changes" : "Save timer"}</button>
        {editing && <button type="button" className="outline-button" disabled={busy}
          onClick={cancelEdit}>Cancel edit</button>}
      </div>
    </form>;
  }

  function renderCard(timer: TimerRecord) {
    const canAct = !busy && timer.can_manage;
    const nextText = !timer.enabled
      ? "Paused"
      : timer.next_fire_at
        ? `Next ${relativeFireLabel(timer.next_fire_at, payload?.server_time ?? Number.NaN)}`
        : "Next unknown";
    return <article key={timer.id} className="timer-card" data-testid="timer-card" data-timer={timer.id}>
      <div className="timer-card-head">
        <h3 className="timer-card-title">{timer.title}</h3>
        <span className={`timer-badge chip ${timer.enabled ? "chip--accent" : "chip--warn"}`}>
          {timer.enabled ? "Active" : "Paused"}</span>
      </div>
      <p className="timer-card-owner">{ownerLabel(timer.owner)}</p>
      <p className="timer-card-schedule">
        {formatInterval(timer.interval_minutes)} · {targetLabel(timer, payload?.agents ?? [])}</p>
      <p className="timer-card-next" title={timer.next_fire_at ?? ""}>{nextText}
        {timer.enabled && timer.next_fire_at && <span className="timer-next-absolute"
          data-testid="timer-next-absolute">{" \u00b7 "}{nextFireAbsolute(timer.next_fire_at)}</span>}</p>
      <p className="timer-card-last">{lastFireLabel(timer.last_fire)}</p>
      {canManage && <div className="timer-actions">
        <button type="button" aria-label={`${timer.enabled ? "Pause" : "Resume"} ${timer.title}`}
          disabled={!canAct} onClick={() => void patchEnabled(timer)}>
          {timer.enabled ? "Pause" : "Resume"}</button>
        <button type="button" aria-label={`Run now ${timer.title}`} disabled={!canAct}
          onClick={() => void fireNow(timer)}>Run now</button>
        <button type="button" aria-label={`Edit ${timer.title}`} disabled={!canAct}
          onClick={() => startEdit(timer)}>Edit</button>
        {timer.can_delete && <button type="button" className="timer-action-danger"
          aria-label={`Delete ${timer.title}`} disabled={busy}
          onClick={() => setConfirmDelete(timer)}>Delete</button>}
      </div>}
    </article>;
  }

  return <section className="timers-view" data-testid="timers" data-project={project} data-role={role}
    aria-busy={loading || busy} aria-label="Timers">
    <header className="surface-head timers-head">
      <div className="surface-head-text timers-head-text">
        <h2><Timer className="ui-icon" aria-hidden="true"/>Timers
          {payload && <span className="surface-count count-pill" data-testid="timers-count"
            title="Timers in this project">{payload.timers.length}</span>}</h2>
        <p className="surface-head-note timers-note">Timers create one assigned task per target agent each time they fire.
          Tasks stay queued until that agent's worker polls for them.</p>
      </div>
      <div className="surface-head-actions timers-head-actions">
        <button type="button" className="outline-button" disabled={loading || busy}
          onClick={() => void load()}><RefreshCw className="ui-icon" aria-hidden="true"/>Refresh</button>
      </div>
    </header>

    {error && <p className="timers-error" role="alert" data-testid="timers-error">{error}</p>}
    {notice && <p className="timers-notice" role="status" data-testid="timers-notice">{notice}</p>}
    {payload?.truncated && <span className="timers-truncated" data-testid="timers-truncated">
      Showing the first {payload.limits.timers} timers; this project has more.</span>}

    {loading && !payload && <p className="timers-note" role="status">Loading timers…</p>}
    {!canManage && <p className="timers-readonly" data-testid="timers-readonly">
      {"Read-only view: only admin and human operator roles can create or edit timers."}
    </p>}

    {payload && payload.timers.length === 0 && <div className="timers-empty" data-testid="timers-empty">
      <Timer className="empty-icon" aria-hidden="true"/>
      <p>No timers yet.</p>
      <small>Nothing fires until a target agent is connected and running.
        {canManage && " You can create a timer now; its tasks wait for that agent."}</small>
    </div>}
    {payload && payload.timers.length > 0 && <div className="timer-list" data-testid="timer-list">
      {payload.timers.map(timer => renderCard(timer))}
    </div>}

    {canManage && renderForm()}

    {payload && payload.fires.length > 0 && <section className="timers-fires" data-testid="timer-fires"
      aria-label="Recent fires">
      <h3>Recent fires</h3>
      {payload.fires_truncated && <p className="timers-truncated" data-testid="timers-fires-truncated">
        Showing the latest {payload.limits.fires} fires; this project has more.</p>}
      <ol className="timer-fires-list">
        {payload.fires.map(fire => {
          const skippedTargets = Array.isArray(fire.skipped_agents) ? fire.skipped_agents.length : 0;
          return <li key={fire.id} className="timer-fire" data-testid="timer-fire" data-fire={fire.id}>
            <div className="timer-fire-head">
              <strong className="timer-fire-timer">{timerTitles.get(fire.timer_id) ?? "Removed timer"}</strong>
              <span className="timer-fire-trigger">{fire.trigger === "manual" ? "Manual" : "Schedule"}</span>
              <span className="timer-fire-time">{fireTimeLabel(fire.fired_at)}</span>
            </div>
            <div className="timer-fire-status">
              {fireStatusLabel({...fire, task_count: fireTaskCount(fire)})}
              {skippedTargets > 0 && <span className="timer-fire-skipped">
                {` · ${skippedTargets} ${skippedTargets === 1 ? "target" : "targets"} unavailable`}</span>}
            </div>
          </li>;
        })}
      </ol>
    </section>}
    <ConfirmDialog open={Boolean(confirmDelete)}
      title={`Delete timer "${confirmDelete?.title ?? ""}"?`}
      body="Scheduled runs stop and the timer is removed. Its past fires stay in the history below."
      confirmLabel="Delete timer" danger busy={busy}
      onConfirm={() => { const timer = confirmDelete; setConfirmDelete(null); if (timer) void removeTimer(timer); }}
      onCancel={() => { if (!busy) setConfirmDelete(null); }}/>
  </section>;
}
