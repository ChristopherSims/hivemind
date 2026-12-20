import React, {useEffect, useId, useRef, useState} from "react";
import {api, ApiError} from "./api";
import "./add-workspace.css";

export type CreatedWorkspace = {
  project_id: string;
  title: string;
  board_id?: string;
  created?: boolean;
};

export type AddWorkspaceDialogProps = {
  open: boolean;
  onClose: () => void;
  onCreated: (workspace: CreatedWorkspace) => void;
};

function createErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "project_title_exists") return "A workspace with this name already exists.";
    if (error.code === "administrator_required") return "Only an administrator can add a workspace.";
    if (error.code === "idempotency_conflict") return "This create request was already used. Close the dialog and try again.";
    return error.code ? `${error.message} (${error.code})` : error.message;
  }
  return String(error);
}

/**
 * Administrator dialog behind the workspace menu's "+ Add workspace..." option.
 * Submitting creates a project through POST /v1/projects (the server also seeds its
 * Main board); the parent switches to the returned workspace.
 */
export function AddWorkspaceDialog({open, onClose, onCreated}: AddWorkspaceDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const hintId = useId();
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setError("");
    setBusy(false);
    requestAnimationFrame(() => input.current?.focus());
  }, [open]);

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) {
      if (typeof node.showModal === "function") node.showModal();
      else node.setAttribute("open", "");
    } else if (!open && node.open) {
      node.close();
    }
  }, [open]);

  function close() {
    if (busy) return;
    onClose();
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const name = title.trim();
    if (!name || busy) return;
    setBusy(true);
    setError("");
    try {
      const created = await api<CreatedWorkspace>("projects", "POST", {title: name});
      if (!alive.current) return;
      setBusy(false);
      onCreated(created);
    } catch (e) {
      if (!alive.current) return;
      setBusy(false);
      setError(createErrorMessage(e));
    }
  }

  return <dialog ref={dialog} className="add-workspace-dialog" aria-modal="true"
    aria-labelledby={titleId} aria-describedby={hintId}
    onCancel={event => { event.preventDefault(); close(); }}
    onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
    <form className="aw-form" onSubmit={event => void submit(event)}>
      <p className="aw-eyebrow">NEW WORKSPACE</p>
      <h2 id={titleId}>Add workspace</h2>
      <p id={hintId} className="aw-copy">Give the workspace a name. It starts with its own Main board.</p>
      <div className="aw-field">
        <label htmlFor={`${titleId}-input`}>Workspace name</label>
        <input ref={input} id={`${titleId}-input`} className="aw-input" type="text"
          value={title} maxLength={120} autoComplete="off" spellCheck={false}
          placeholder="Research lab" disabled={busy}
          onChange={event => { setTitle(event.target.value); if (error) setError(""); }}/>
      </div>
      {error && <div className="aw-error" role="alert">{error}</div>}
      <div className="aw-actions">
        <button type="button" className="outline-button" disabled={busy} onClick={close}>Cancel</button>
        <button type="submit" className="primary" disabled={busy || !title.trim()}>
          {busy ? "Creating..." : "Create workspace"}
        </button>
      </div>
    </form>
  </dialog>;
}
