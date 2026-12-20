import React, {useEffect, useId, useRef, useState} from "react";
import {X} from "lucide-react";
import {api, ApiError} from "./api";
import {
  INTAKE_PRIORITIES, INTAKE_STALE_SOURCE_MESSAGE, asIntakeDraft,
  buildIntakeCreateBody, validateIntakeFields,
  type IntakeCreateFields, type IntakeDraft, type IntakePriority, type IntakeSource,
} from "./intake-model";
import "./intake.css";

export type IntakeDrawerAgent = {id: string; display_name: string};

export type IntakeDrawerProps = {
  project: string;
  role: string;
  source: IntakeSource;
  agents: IntakeDrawerAgent[];
  onClose: () => void;
  onCreated?: (taskId: string) => void;
};

const OPERATOR_ROLES = new Set(["admin", "human"]);
const PRIORITY_LABEL: Record<IntakePriority, string> = {
  low: "Low", medium: "Medium", high: "High", urgent: "Urgent",
};

const EMPTY_FIELDS: IntakeCreateFields = {
  title: "", description: "", priority: "medium", requiredCapabilities: "", assignedAgentId: "",
};

function isAbort(cause: unknown): boolean {
  return cause instanceof DOMException
    ? cause.name === "AbortError"
    : Boolean(cause && typeof cause === "object" && (cause as {name?: unknown}).name === "AbortError");
}

/** Strips the "422: " status prefix ApiError adds so server messages render cleanly inline. */
function serverMessage(error: ApiError): string {
  const prefix = `${error.status}: `;
  return error.message.startsWith(prefix) ? error.message.slice(prefix.length) : error.message;
}

function errorText(cause: unknown): string {
  if (cause instanceof ApiError) {
    return cause.status === 409 && cause.code === "stale_source"
      ? INTAKE_STALE_SOURCE_MESSAGE
      : serverMessage(cause);
  }
  return String(cause);
}

/**
 * Operator-only intake triage drawer.
 *
 * Opening calls POST /intake:draft, which is read-only and writes nothing. The
 * form is prefilled from the server draft and stays editable. Submitting calls
 * POST /intake:create-task with the exact source kind/id/revision and
 * expected_source_revision; nothing is ever created automatically.
 */
export function IntakeDrawer(props: IntakeDrawerProps) {
  if (!OPERATOR_ROLES.has(props.role)) return null;
  return <IntakeDrawerDialog {...props}/>;
}

function IntakeDrawerDialog({project, source, agents, onClose, onCreated}: IntakeDrawerProps) {
  const headingId = useId();
  const formId = useId();
  const titleInputId = useId();
  const descriptionId = useId();
  const priorityId = useId();
  const capabilitiesId = useId();
  const assigneeId = useId();
  const titleInput = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [draft, setDraft] = useState<IntakeDraft | null>(null);
  const [fields, setFields] = useState<IntakeCreateFields>(EMPTY_FIELDS);
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [createdTaskId, setCreatedTaskId] = useState("");

  useEffect(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      const target = opener.current;
      if (target?.isConnected) target.focus();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setDraft(null);
    setFields(EMPTY_FIELDS);
    setNote("");
    setError("");
    setCreatedTaskId("");
    setLoading(true);
    api<unknown>(
      `projects/${encodeURIComponent(project)}/intake:draft`, "POST",
      {source: {kind: source.kind, id: source.id, revision: source.revision}},
      undefined, undefined, {signal: controller.signal},
    ).then(raw => {
      if (!active) return;
      const parsed = asIntakeDraft(raw);
      if (!parsed) {
        setError("The intake draft response was not understood.");
        return;
      }
      setDraft(parsed);
      setNote(parsed.draft.note);
      setFields({
        title: parsed.draft.title,
        description: parsed.draft.description,
        priority: parsed.draft.suggested_priority,
        requiredCapabilities: parsed.draft.required_capabilities.join(", "),
        assignedAgentId: "",
      });
    }).catch(cause => {
      if (!active || isAbort(cause)) return;
      setError(errorText(cause));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [project, source.kind, source.id, source.revision]);

  useEffect(() => {
    if (!draft) return;
    const frame = requestAnimationFrame(() => titleInput.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [draft]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (!saving) onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [saving, onClose]);

  function update(patch: Partial<IntakeCreateFields>) {
    setFields(current => ({...current, ...patch}));
    if (error) setError("");
  }

  function close() {
    if (saving) return;
    onClose();
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (saving || createdTaskId) return;
    const validation = validateIntakeFields(fields);
    if (validation) {
      setError(validation);
      titleInput.current?.focus();
      return;
    }
    setSaving(true);
    setError("");
    try {
      const raw = await api<unknown>(
        `projects/${encodeURIComponent(project)}/intake:create-task`, "POST",
        buildIntakeCreateBody(source, fields),
      );
      const id = raw && typeof raw === "object" ? (raw as {id?: unknown}).id : undefined;
      if (typeof id !== "string" || !id) {
        setError("The task response did not include an id.");
        return;
      }
      setCreatedTaskId(id);
      onCreated?.(id);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  return <div className="intake-overlay" onMouseDown={event => {
    if (event.target === event.currentTarget) close();
  }}>
    <section className="intake-dialog" role="dialog" aria-modal="true" aria-labelledby={headingId}
      data-testid="intake-drawer">
      <header className="intake-head">
        <div>
          <p className="intake-eyebrow">Intake triage</p>
          <h2 id={headingId}>Draft a task from this source</h2>
          <p className="intake-source" data-testid="intake-source">
            Source: {source.kind} · {source.id} · revision {source.revision}
          </p>
        </div>
        <button type="button" className="intake-close" aria-label="Close intake triage"
          onClick={close} disabled={saving}><X className="ui-icon" aria-hidden="true"/></button>
      </header>

      <div className="intake-body">
        {loading && <p className="intake-loading" role="status" data-testid="intake-loading">
          Drafting task from {source.kind}...
        </p>}
        {error && <p className="intake-error" role="alert" data-testid="intake-error">{error}</p>}
        {draft && !loading && !createdTaskId && <form id={formId} className="intake-form" noValidate
          onSubmit={event => void submit(event)}>
          <div className="intake-field">
            <label htmlFor={titleInputId}>Title</label>
            <input ref={titleInput} id={titleInputId} data-testid="intake-title" type="text"
              value={fields.title} maxLength={512} autoComplete="off" disabled={saving}
              onChange={event => update({title: event.target.value})}/>
          </div>
          <div className="intake-field">
            <label htmlFor={descriptionId}>Description</label>
            <textarea id={descriptionId} data-testid="intake-description" rows={6}
              value={fields.description} disabled={saving}
              onChange={event => update({description: event.target.value})}/>
          </div>
          <div className="intake-row">
            <div className="intake-field">
              <label htmlFor={priorityId}>Priority</label>
              <select id={priorityId} data-testid="intake-priority" value={fields.priority}
                disabled={saving} onChange={event => update({priority: event.target.value as IntakePriority})}>
                {INTAKE_PRIORITIES.map(item =>
                  <option key={item} value={item}>{PRIORITY_LABEL[item]}</option>)}
              </select>
            </div>
            <div className="intake-field">
              <label htmlFor={assigneeId}>Assignee</label>
              <select id={assigneeId} data-testid="intake-assignee" value={fields.assignedAgentId}
                disabled={saving} onChange={event => update({assignedAgentId: event.target.value})}>
                <option value="">Unassigned</option>
                {agents.map(agent =>
                  <option key={agent.id} value={agent.id}>{agent.display_name}</option>)}
              </select>
            </div>
          </div>
          <div className="intake-field">
            <label htmlFor={capabilitiesId}>Required capabilities (comma separated)</label>
            <input id={capabilitiesId} data-testid="intake-capabilities" type="text"
              value={fields.requiredCapabilities} placeholder="frontend, qa" autoComplete="off"
              disabled={saving} onChange={event => update({requiredCapabilities: event.target.value})}/>
          </div>
          <p className="intake-note" data-testid="intake-note">{note}</p>
        </form>}
        {draft && !loading && createdTaskId && <div className="intake-created" role="status"
          data-testid="intake-created">
          <p className="intake-created-id" data-testid="intake-created-id">Task {createdTaskId}</p>
          <p>Task queued; nothing was dispatched.</p>
        </div>}
      </div>

      <footer className="intake-actions">
        <button type="button" className="intake-btn" data-testid="intake-cancel"
          onClick={close} disabled={saving}>{createdTaskId ? "Close" : "Cancel"}</button>
        {!createdTaskId && <button type="submit" form={formId} className="intake-btn intake-btn-primary"
          data-testid="intake-submit" disabled={loading || saving || !draft}>
          {saving ? "Creating..." : "Create task"}
        </button>}
      </footer>
    </section>
  </div>;
}
