/**
 * Inline creation for the two canonical create endpoints the dashboard reaches.
 *
 * Both forms exist because the views they sit in were read-only while the
 * server already accepted the writes. They add no protocol surface: one POST,
 * the canonical `Idempotency-Key` header, and the server's own role rules.
 *
 * Failure discipline (see `quick-create.ts`): a local validation failure, a
 * definitive 4xx, and an ambiguous outcome are three different things. Only the
 * ambiguous one offers Retry, and it replays the frozen payload under the
 * original key so a retry can never create a duplicate.
 */
import React, {useCallback, useEffect, useId, useRef, useState} from "react";
import {Plus, X} from "lucide-react";
import {api} from "./api";
import {
  DESCRIPTION_MAX, STATEMENT_MAX, TITLE_MAX, classifyCreateFailure, failureCopy,
  goalPayload, mintKey, nextSubmission, retryable, taskPayload, validateGoalInput,
  validateTaskInput, type CreateFailure, type CreateKind, type FrozenSubmission,
} from "./quick-create";
import "./quick-create.css";

type CommonProps = {
  project: string;
  /** Called with the created id; the host reloads and selects it. */
  onCreated: (id: string) => void;
  onError?: (message: string) => void;
  disabled?: boolean;
  /** Shown on the closed control. */
  label?: string;
};

function useCreateForm(kind: CreateKind, project: string, onCreated: (id: string) => void,
  onError?: (message: string) => void) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<CreateFailure | null>(null);
  const [notice, setNotice] = useState("");
  const frozen = useRef<FrozenSubmission | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // A different project is a different create: never replay a key across it.
  useEffect(() => { frozen.current = null; setFailure(null); setNotice(""); }, [project]);

  const submit = useCallback(async (payload: Record<string, unknown>,
    validate: () => string | null) => {
    setFailure(null); setNotice("");
    const problem = validate();
    if (problem) { setFailure({kind: "validation", message: problem}); return false; }
    // A definitive 4xx released the key; a retry of the SAME intent reuses it.
    const submission = nextSubmission(frozen.current, payload, mintKey);
    frozen.current = submission;
    setBusy(true);
    try {
      const created = await api<{id?: string}>(kind === "task" ? "tasks" : "goals", "POST",
        submission.payload, undefined, submission.key);
      if (!mounted.current) return true;
      frozen.current = null;
      setOpen(false); setNotice("");
      const id = typeof created?.id === "string" ? created.id : "";
      if (id) onCreated(id);
      return true;
    } catch (cause) {
      if (!mounted.current) return false;
      const next = classifyCreateFailure(cause);
      // Definitive refusals create nothing, so the frozen key is released and a
      // corrected form is a new intent. Ambiguous outcomes keep payload + key.
      if (next.kind === "refused") frozen.current = null;
      setFailure(next);
      if (next.kind === "refused") onError?.(failureCopy(next));
      return false;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [kind, onCreated, onError]);

  return {open, setOpen, busy, failure, setFailure, notice, setNotice, submit};
}

function CreateError({failure}: {failure: CreateFailure}) {
  return <p className={`qc-error qc-error--${failure.kind}`} role="alert" data-testid="qc-error"
    data-kind={failure.kind} data-code={failure.kind === "refused" ? failure.code ?? "" : ""}>
    {failureCopy(failure)}
    {retryable(failure) && <span className="qc-error-note">
      {" "}Nothing was confirmed either way; retrying reuses the same request key, so a duplicate cannot be created.
    </span>}
  </p>;
}

export function NewTaskForm({project, onCreated, onError, disabled = false, label = "New task"}: CommonProps) {
  const form = useCreateForm("task", project, onCreated, onError);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const uid = useId();
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (form.open) titleRef.current?.focus();
  }, [form.open]);

  function close() {
    if (form.busy) return;
    form.setOpen(false); form.setFailure(null); form.setNotice("");
  }

  async function send(event: React.FormEvent) {
    event.preventDefault();
    const done = await form.submit(taskPayload(project, title, description),
      () => validateTaskInput(title, description));
    if (done) { setTitle(""); setDescription(""); }
  }

  if (!form.open) return <div className="qc">
    <button type="button" className="outline-button" data-testid="qc-open-task"
      disabled={disabled} onClick={() => form.setOpen(true)}>
      <Plus className="ui-icon" aria-hidden="true"/>{label}
    </button>
  </div>;

  return <form className="qc" onSubmit={send} aria-label="Create a task" data-testid="qc-task-form">
    <div className="qc-head">
      <h3>New task</h3>
      <button type="button" className="qc-close" onClick={close} disabled={form.busy}
        aria-label="Close the new task form"><X className="ui-icon" aria-hidden="true"/></button>
    </div>
    <p className="qc-note">
      The task is created in this project and starts queued. Dispatch stays with the
      scheduling policy -- creating a task does not start a run.
    </p>
    <label className="qc-field" htmlFor={`${uid}-title`}>
      <span>Title</span>
      <input id={`${uid}-title`} ref={titleRef} type="text" value={title} maxLength={TITLE_MAX}
        required disabled={form.busy} autoComplete="off"
        onChange={event => setTitle(event.target.value)}/>
    </label>
    <label className="qc-field" htmlFor={`${uid}-description`}>
      <span>Description <small>(optional)</small></span>
      <textarea id={`${uid}-description`} value={description} rows={3} maxLength={DESCRIPTION_MAX}
        disabled={form.busy} onChange={event => setDescription(event.target.value)}/>
    </label>
    {form.failure && <CreateError failure={form.failure}/>}
    {form.notice && <p className="qc-notice" role="status">{form.notice}</p>}
    <div className="qc-actions">
      <button type="button" className="outline-button" onClick={close} disabled={form.busy}>Cancel</button>
      <button className="primary" disabled={form.busy || !title.trim()}>
        {form.busy ? "Creating…" : "Create task"}
      </button>
    </div>
  </form>;
}

export function NewGoalForm({project, onCreated, onError, disabled = false, label = "New goal"}: CommonProps) {
  const form = useCreateForm("goal", project, onCreated, onError);
  const [title, setTitle] = useState("");
  const [statement, setStatement] = useState("");
  const [description, setDescription] = useState("");
  const uid = useId();
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (form.open) titleRef.current?.focus();
  }, [form.open]);

  function close() {
    if (form.busy) return;
    form.setOpen(false); form.setFailure(null); form.setNotice("");
  }

  async function send(event: React.FormEvent) {
    event.preventDefault();
    const done = await form.submit(goalPayload(project, title, statement, description),
      () => validateGoalInput(title, statement, description));
    if (done) { setTitle(""); setStatement(""); setDescription(""); }
  }

  if (!form.open) return <div className="qc">
    <button type="button" className="outline-button" data-testid="qc-open-goal"
      disabled={disabled} onClick={() => form.setOpen(true)}>
      <Plus className="ui-icon" aria-hidden="true"/>{label}
    </button>
  </div>;

  return <form className="qc" onSubmit={send} aria-label="Create a goal" data-testid="qc-goal-form">
    <div className="qc-head">
      <h3>New goal</h3>
      <button type="button" className="qc-close" onClick={close} disabled={form.busy}
        aria-label="Close the new goal form"><X className="ui-icon" aria-hidden="true"/></button>
    </div>
    <p className="qc-note">
      The server derives the initial plan from the statement. Nothing is dispatched:
      the plan's tasks are queued and held to the project's usual gates.
    </p>
    <label className="qc-field" htmlFor={`${uid}-title`}>
      <span>Title</span>
      <input id={`${uid}-title`} ref={titleRef} type="text" value={title} maxLength={TITLE_MAX}
        required disabled={form.busy} autoComplete="off"
        onChange={event => setTitle(event.target.value)}/>
    </label>
    <label className="qc-field" htmlFor={`${uid}-statement`}>
      <span>Statement</span>
      <textarea id={`${uid}-statement`} value={statement} rows={4} maxLength={STATEMENT_MAX}
        required disabled={form.busy} aria-describedby={`${uid}-statement-hint`}
        onChange={event => setStatement(event.target.value)}/>
      <small id={`${uid}-statement-hint`}>
        The objective in full. Plan steps are extracted from it when none are supplied.
      </small>
    </label>
    <label className="qc-field" htmlFor={`${uid}-description`}>
      <span>Description <small>(optional)</small></span>
      <textarea id={`${uid}-description`} value={description} rows={2} maxLength={DESCRIPTION_MAX}
        disabled={form.busy} onChange={event => setDescription(event.target.value)}/>
    </label>
    {form.failure && <CreateError failure={form.failure}/>}
    {form.notice && <p className="qc-notice" role="status">{form.notice}</p>}
    <div className="qc-actions">
      <button type="button" className="outline-button" onClick={close} disabled={form.busy}>Cancel</button>
      <button className="primary" disabled={form.busy || !title.trim() || !statement.trim()}>
        {form.busy ? "Creating…" : "Create goal"}
      </button>
    </div>
  </form>;
}
