import React, {useEffect, useId, useRef, useState} from "react";
import {api, ApiError} from "./api";
import "./workspace-delete.css";

/**
 * Danger zone for Administration: delete this workspace after typing its exact title.
 *
 * The backend refuses to delete the last project in a data directory, so the trigger
 * is disabled when the shell knows only one workspace exists (`projectsCount <= 1`),
 * and a 409 `last_project_requires_reinit` from the API is mapped to the same guard.
 * Deletion is administrator-only; a human operator sees the section but cannot open
 * the dialog.
 *
 * `title` must be the real project title. While the shell has not resolved
 * GET /v1/projects it passes nothing, and the trigger stays disabled: sending the
 * project id as `expected_title` would always fail with a 409 title mismatch.
 */
export type WorkspaceDeleteProps = {
  projectId: string;
  /** Real workspace title; undefined or empty while the project list is still loading. */
  title?: string;
  role: string;
  /** Number of workspaces in this data directory; 1 (or fewer) disables deletion. */
  projectsCount: number;
  /** Called after a DELETE that leaves the caller's credential alive; the parent re-reads GET /v1/projects and reloads. */
  onDeleted?: () => void | Promise<void>;
};

const LAST_WORKSPACE_GUARD =
  "This data directory holds one workspace per project row; the last workspace cannot be deleted. " +
  "Re-initialize the data directory instead.";

const LAST_WORKSPACE_ERROR =
  "The last workspace cannot be deleted: this data directory holds one workspace per project row. " +
  "Re-initialize the data directory instead.";

const WIPED_SUMMARY =
  "Deleting this workspace removes these records and cannot be undone. " +
  "Retained: audit history, the projection journal (titles and ids) and telemetry.";

const WIPED_ITEMS = [
  "Agents and their runs, including active leases held by runs",
  "Board posts, replies and threads, plus board reads",
  "Tasks, assignments and execution records",
  "Memories, their extracted claims, mirrors and provider imports",
  "Principals with their sessions and credentials",
  "Search/index rows, activity-stream and message-push rows, and graph rows",
];

const SIGNED_OUT_NOTICE =
  "Workspace deleted. Your credential belonged to it, so sign in again with another workspace's credential.";

const LOADING_DETAILS = "Loading workspace details...";

function deleteErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "last_project_requires_reinit") return LAST_WORKSPACE_ERROR;
    return error.code ? `${error.message} (${error.code})` : error.message;
  }
  return String(error);
}

export default function WorkspaceDelete({projectId, title, role, projectsCount, onDeleted}: WorkspaceDeleteProps) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [signedOut, setSignedOut] = useState(false);
  const alive = useRef(true);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const inputId = useId();
  const hintId = useId();

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  // Reset every dialog-local field each time it opens so a previous typo or error never leaks in.
  useEffect(() => {
    if (!open) return;
    setTyped("");
    setError("");
    setBusy(false);
    setSignedOut(false);
    requestAnimationFrame(() => input.current?.focus());
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || busy || signedOut) return;
      event.preventDefault();
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // close() only reads refs and state setters; busy/signedOut gate the Escape path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, busy, signedOut]);

  function close() {
    if (busy || signedOut) return;
    setOpen(false);
    setTyped("");
    setError("");
    requestAnimationFrame(() => trigger.current?.focus());
  }

  function openDialog() {
    if (projectsCount <= 1 || role !== "admin" || !projectId || typeof title !== "string" || !title) return;
    setOpen(true);
  }

  async function confirmDelete() {
    if (busy || typeof title !== "string" || !title || typed !== title) return;
    setBusy(true);
    setError("");
    let callerRemoved = false;
    try {
      const result = await api<{caller_removed?: boolean}>(
        `projects/${encodeURIComponent(projectId)}`, "DELETE", {confirm: true, expected_title: title});
      callerRemoved = result?.caller_removed === true;
    } catch (e) {
      if (alive.current) {
        setBusy(false);
        setError(deleteErrorMessage(e));
      }
      return;
    }
    if (!alive.current) return;
    setBusy(false);
    setTyped("");
    if (callerRemoved) {
      // The delete also removed the acting principal and its sessions, so GET /v1/projects
      // would answer 401. Keep the dialog open with a sign-in path instead of refetching.
      setError("");
      setSignedOut(true);
      return;
    }
    setOpen(false);
    try {
      await onDeleted?.();
    } catch {
      // The parent owns reload failures; the workspace is already gone.
    }
  }

  if (role !== "admin" && role !== "human") return null;

  const isAdmin = role === "admin";
  const singleWorkspace = projectsCount <= 1;
  const titleReady = typeof title === "string" && title.length > 0;
  const disabled = singleWorkspace || !isAdmin || !projectId || !titleReady;
  const canConfirm = !busy && titleReady && typed === title;

  return <section className="admin-panel wf-del" aria-label="Danger zone" data-testid="workspace-delete">
    <p className="wf-del-eyebrow">DANGER ZONE</p>
    <h2>Delete workspace</h2>
    <p className="wf-del-copy">{WIPED_SUMMARY}</p>
    <ul className="wf-del-inventory" aria-label="Data removed with this workspace">
      {WIPED_ITEMS.map(item => <li key={item}>{item}</li>)}
    </ul>
    <p className="wf-del-guard">{LAST_WORKSPACE_GUARD}</p>
    {!isAdmin && <p className="wf-del-guard">Deleting a workspace requires an administrator credential.</p>}
    {isAdmin && !titleReady && <p className="wf-del-guard" role="status"
      data-testid="wf-del-loading">{LOADING_DETAILS}</p>}
    <div className="wf-del-actions">
      <button ref={trigger} type="button" className="wf-del-trigger" disabled={disabled} onClick={openDialog}>
        Delete workspace...
      </button>
    </div>
    {open && <div className="wf-del-backdrop"
      onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
      <div className="wf-del-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        {signedOut ? <>
          <p className="wf-del-eyebrow">DELETED</p>
          <h2 id={titleId}>Workspace deleted</h2>
          <p className="wf-del-copy" role="status" data-testid="wf-del-signed-out">{SIGNED_OUT_NOTICE}</p>
          <div className="wf-del-actions">
            <button type="button" className="wf-del-confirm"
              onClick={() => window.location.assign("/")}>Go to sign in</button>
          </div>
        </> : <>
          <p className="wf-del-eyebrow">IRREVERSIBLE</p>
          <h2 id={titleId}>Delete workspace “{title}”</h2>
          <p className="wf-del-copy">{WIPED_SUMMARY}</p>
          <ul className="wf-del-wiped" aria-label="Data removed with this workspace">
            {WIPED_ITEMS.map(item => <li key={item}>{item}</li>)}
          </ul>
          <p className="wf-del-guard">{LAST_WORKSPACE_GUARD}</p>
          <div className="wf-del-field">
            <p className="wf-del-expected-line">
              Current workspace title:{" "}
              <code className="wf-del-expected" data-testid="wf-del-expected-title">{title}</code>
            </p>
            <label htmlFor={inputId}>Type the workspace title to confirm</label>
            <input ref={input} id={inputId} type="text" autoComplete="off" spellCheck={false}
              aria-describedby={hintId} value={typed} disabled={busy}
              onChange={event => {
                setTyped(event.target.value);
                if (error) setError("");
              }}/>
            <span id={hintId} className="wf-del-hint">The title must match exactly, including case and every space.</span>
          </div>
          {error && <div className="wf-del-alert" role="alert">{error}</div>}
          <div className="wf-del-actions">
            <button type="button" className="wf-del-cancel" disabled={busy} onClick={close}>Cancel</button>
            <button type="button" className="wf-del-confirm" disabled={!canConfirm}
              onClick={() => void confirmDelete()}>{busy ? "Deleting…" : "Delete workspace"}</button>
          </div>
        </>}
      </div>
    </div>}
  </section>;
}
