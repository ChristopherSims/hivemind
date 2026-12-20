/**
 * Playbooks panel: approved templates that create queued canonical tasks. The policy is
 * opt-in; a disabled policy shows an honest notice and no create controls. Server
 * payloads are untrusted JSON and are normalized by automation-model. Editing any
 * playbook resets it to draft on the server, so the panel says so. No polling.
 */
import React, {useEffect, useRef, useState} from "react";
import {
  Archive, Check, Eye, Lock, Pencil, Plus, Play, Search, Trash2, TriangleAlert, X,
} from "lucide-react";
import {api, ApiError} from "./api";
import {ConfirmDialog} from "./ConfirmDialog";
import {
  asPlaybookSuggestions, asPlaybooksPayload, buildPlaybookApply, buildPlaybookBody,
  buildPlaybookUpdate, draftFromPlaybook, emptyPlaybookDraft, validatePlaybookDraft,
  type Playbook, type PlaybookDraft, type PlaybookStatus, type PlaybooksPayload,
} from "./automation-model";
import type {AutomationAgent} from "./AutomationView";

export type PlaybooksPanelProps = {
  project: string;
  refreshVersion?: number;
  permissionKey?: string;
  agents: AutomationAgent[];
  onLoaded?: () => void;
};

const FILTERS: {id: "all" | PlaybookStatus; label: string}[] = [
  {id: "all", label: "All"},
  {id: "draft", label: "Draft"},
  {id: "approved", label: "Approved"},
  {id: "archived", label: "Archived"},
];

function errorMessage(cause: unknown) {
  return cause instanceof ApiError ? cause.message : String(cause);
}

function statusTone(status: PlaybookStatus) {
  return status === "approved" ? "on" : status === "archived" ? "off" : "";
}

function parseApplyResult(raw: unknown): {id: string; revision: number | null; title: string} | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as {id?: unknown; revision?: unknown; title?: unknown};
  if (typeof value.id !== "string") return null;
  return {
    id: value.id,
    revision: typeof value.revision === "number" ? value.revision : null,
    title: typeof value.title === "string" ? value.title : "",
  };
}

export function PlaybooksPanel({project, refreshVersion = 0, permissionKey = "",
  agents, onLoaded}: PlaybooksPanelProps) {
  const [payload, setPayload] = useState<PlaybooksPayload | null>(null);
  const [filter, setFilter] = useState<"all" | PlaybookStatus>("all");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Playbook | null>(null);
  const [draft, setDraft] = useState<PlaybookDraft>(emptyPlaybookDraft);
  const [formError, setFormError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Playbook | null>(null);
  const [applyFor, setApplyFor] = useState<Playbook | null>(null);
  const [applyTitle, setApplyTitle] = useState("");
  const [applyAgent, setApplyAgent] = useState("");
  const [applyError, setApplyError] = useState("");
  const [applyResult, setApplyResult] = useState<{id: string; revision: number | null; title: string} | null>(null);
  const [suggestQ, setSuggestQ] = useState("");
  const [suggestions, setSuggestions] = useState<Playbook[] | null>(null);
  const [suggestError, setSuggestError] = useState("");
  const [suggestBusy, setSuggestBusy] = useState(false);

  const generation = useRef(0);
  const mounted = useRef(true);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      abortRef.current?.abort();
    };
  }, []);

  async function load(signal?: AbortSignal) {
    const ticket = ++generation.current;
    setLoading(true);
    try {
      const raw = await api<unknown>(`projects/${encodeURIComponent(project)}/playbooks`,
        "GET", undefined, undefined, undefined, {signal});
      if (!mounted.current || ticket !== generation.current) return;
      const parsed = asPlaybooksPayload(raw);
      if (!parsed) {
        setError("The playbooks response was not understood.");
        setPayload(null);
        return;
      }
      setPayload(parsed);
      setError("");
      onLoaded?.();
    } catch (cause) {
      if (!mounted.current || ticket !== generation.current) return;
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      setError(errorMessage(cause));
      setPayload(null);
    } finally {
      if (mounted.current && ticket === generation.current) setLoading(false);
    }
  }

  useEffect(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    void load(controller.signal);
    return () => { controller.abort(); };
    // Refresh is driven by the shell invalidation, the Refresh button and mutations; no polling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, permissionKey, refreshVersion]);

  function startCreate() {
    setEditing(null);
    setDraft(emptyPlaybookDraft());
    setFormError("");
    setFormOpen(true);
  }

  function startEdit(book: Playbook) {
    setEditing(book);
    setDraft(draftFromPlaybook(book));
    setFormError("");
    setFormOpen(true);
  }

  function cancelForm() {
    setFormOpen(false);
    setEditing(null);
    setDraft(emptyPlaybookDraft());
    setFormError("");
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const problem = validatePlaybookDraft(draft);
    if (problem) { setFormError(problem); return; }
    setBusy(true);
    setFormError("");
    try {
      if (editing) {
        await api(`playbooks/${encodeURIComponent(editing.id)}`, "PATCH",
          buildPlaybookUpdate(editing, draft));
        setNotice("Saved as draft; approve again to apply.");
      } else {
        await api(`projects/${encodeURIComponent(project)}/playbooks`, "POST",
          buildPlaybookBody(draft));
        setNotice("Playbook created as draft.");
      }
      setFormOpen(false);
      setEditing(null);
      setDraft(emptyPlaybookDraft());
      await load();
    } catch (cause) {
      setNotice("");
      setFormError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function changeStatus(book: Playbook, action: "approve" | "archive") {
    setBusy(true);
    try {
      await api(`playbooks/${encodeURIComponent(book.id)}:${action}`, "POST",
        {expected_revision: book.revision});
      setNotice(action === "approve" ? "Playbook approved." : "Playbook archived.");
      if (applyFor?.id === book.id) closeApply();
      await load();
    } catch (cause) {
      setNotice("");
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function remove(book: Playbook) {
    setBusy(true);
    try {
      await api(`playbooks/${encodeURIComponent(book.id)}?expected_revision=${book.revision}`, "DELETE");
      setConfirmDelete(null);
      if (selectedId === book.id) setSelectedId(null);
      if (applyFor?.id === book.id) closeApply();
      setNotice("Playbook deleted.");
      await load();
    } catch (cause) {
      setConfirmDelete(null);
      setNotice("");
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function startApply(book: Playbook) {
    setApplyFor(book);
    setApplyTitle("");
    setApplyAgent("");
    setApplyError("");
    setApplyResult(null);
  }

  function closeApply() {
    setApplyFor(null);
    setApplyTitle("");
    setApplyAgent("");
    setApplyError("");
    setApplyResult(null);
  }

  async function submitApply(event: React.FormEvent) {
    event.preventDefault();
    if (!applyFor || applyResult) return;
    if (applyTitle.trim().length > 512) {
      setApplyError("Title override is limited to 512 characters.");
      return;
    }
    setBusy(true);
    setApplyError("");
    try {
      const raw = await api<unknown>(`playbooks/${encodeURIComponent(applyFor.id)}:apply`, "POST",
        buildPlaybookApply(applyFor, applyTitle, applyAgent));
      const result = parseApplyResult(raw);
      if (!result) {
        setApplyResult(null);
        setApplyError("The apply response was not understood.");
        return;
      }
      setApplyResult(result);
      setNotice("Queued task created; nothing was dispatched.");
      await load();
    } catch (cause) {
      setApplyResult(null);
      setApplyError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function suggest(event: React.FormEvent) {
    event.preventDefault();
    const query = suggestQ.trim();
    setSuggestError("");
    if (!query) {
      setSuggestions([]);
      return;
    }
    setSuggestBusy(true);
    try {
      const raw = await api<unknown>(
        `projects/${encodeURIComponent(project)}/playbooks:suggest?q=${encodeURIComponent(query)}`);
      const parsed = asPlaybookSuggestions(raw);
      if (!parsed) {
        setSuggestions(null);
        setSuggestError("The playbook suggestions response was not understood.");
        return;
      }
      setSuggestions(parsed.suggestions);
    } catch (cause) {
      setSuggestions(null);
      setSuggestError(errorMessage(cause));
    } finally {
      setSuggestBusy(false);
    }
  }

  const enabled = Boolean(payload?.enabled);
  const allPlaybooks = payload?.playbooks ?? [];
  const visible = allPlaybooks.filter(book => filter === "all" || book.status === filter);
  const selected = selectedId ? (allPlaybooks.find(book => book.id === selectedId) ?? null) : null;

  return <section className="playbooks-panel" data-testid="playbooks-panel"
    aria-busy={loading && !payload}>
    {error && <p className="auto-alert" role="alert" data-testid="playbooks-error">
      <TriangleAlert className="auto-ico" aria-hidden="true"/><span>{error}</span></p>}
    {notice && <p className="auto-msg" role="status" data-testid="playbooks-notice">{notice}</p>}
    {loading && !payload && <p className="auto-muted" data-testid="playbooks-loading">
      Loading playbooks...</p>}
    {payload && !payload.enabled && <div className="auto-notice" data-testid="playbooks-disabled">
      <Lock className="auto-ico" aria-hidden="true"/>
      <p>Playbooks are disabled. Enable the playbooks policy in the integration configuration.</p>
    </div>}
    {enabled && <>
      <div className="playbooks-toolbar">
        <button type="button" className="auto-btn auto-btn-primary" data-testid="playbook-create"
          onClick={startCreate} disabled={busy}>
          <Plus className="auto-ico" aria-hidden="true"/>New playbook</button>
        <div className="playbooks-filters" role="group" aria-label="Filter playbooks by status">
          {FILTERS.map(item => <button key={item.id} type="button"
            className="auto-btn auto-btn-sm playbooks-filter"
            data-testid={`playbook-filter-${item.id}`}
            aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>
            {item.label}
          </button>)}
        </div>
        <span className="auto-muted playbooks-toolbar-note">
          Drafts and edits stay drafts until an operator approves them; applying creates one queued task.
        </span>
      </div>

      <form className="playbooks-suggest" data-testid="playbook-suggest-form" onSubmit={suggest}>
        <label className="auto-field"><span>Find an approved playbook</span>
          <input data-testid="playbook-suggest-q" value={suggestQ} maxLength={500}
            autoComplete="off" placeholder="Keywords from the task"
            onChange={event => setSuggestQ(event.target.value)}/>
        </label>
        <button type="submit" className="auto-btn" data-testid="playbook-suggest" disabled={suggestBusy}>
          <Search className="auto-ico" aria-hidden="true"/>Suggest</button>
      </form>
      {(suggestions !== null || suggestError) && <div className="auto-card" data-testid="playbook-suggestions">
        <div className="auto-card-head"><h2>Suggestions</h2>
          <span className="auto-muted">Ranked by keyword overlap; no model calls</span></div>
        {suggestError ? <p className="auto-alert" role="alert">
          <TriangleAlert className="auto-ico" aria-hidden="true"/><span>{suggestError}</span></p>
          : suggestions && suggestions.length === 0
            ? <p className="auto-empty" data-testid="playbook-suggestions-empty">
              No approved playbooks matched.</p>
            : suggestions && <ol className="playbooks-suggestions">
              {suggestions.map((book, index) => <li key={book.id}
                data-testid="playbook-suggestion-row" data-playbook={book.id}>
                <span className="playbooks-suggest-rank">#{index + 1}</span>
                <span className="playbook-name">{book.title}</span>
                {book.summary && <span className="playbook-summary">{book.summary}</span>}
                <span className="auto-muted rules-id">{book.id}</span>
              </li>)}
            </ol>}
      </div>}

      {formOpen && <form className="playbooks-form auto-card" data-testid="playbook-form" noValidate
        aria-label={editing ? "Edit playbook" : "New playbook"} onSubmit={save}>
        <div className="playbooks-form-head">
          <h2>{editing ? "Edit playbook" : "New playbook"}</h2>
          {editing && <p className="auto-muted">Saving an edit resets the playbook to draft; approve it again to apply.</p>}
          {editing && <p className="auto-muted" data-testid="playbook-edit-clear-note">
            Clearing Summary or Suggested runtime is not supported by the server; leave them
            unchanged or enter new text.</p>}
        </div>
        {formError && <p className="auto-alert" role="alert" data-testid="playbook-form-error">
          <TriangleAlert className="auto-ico" aria-hidden="true"/><span>{formError}</span></p>}
        <div className="playbooks-grid">
          <label className="auto-field"><span>Title</span>
            <input data-testid="playbook-title" value={draft.title} maxLength={160} required
              autoComplete="off" onChange={event => setDraft({...draft, title: event.target.value})}/>
          </label>
          <label className="auto-field"><span>Suggested runtime (optional)</span>
            <input data-testid="playbook-runtime" value={draft.suggestedRuntime} maxLength={64}
              autoComplete="off" onChange={event => setDraft({...draft, suggestedRuntime: event.target.value})}/>
          </label>
          <label className="auto-field auto-field-full"><span>Summary (optional)</span>
            <textarea data-testid="playbook-summary" rows={2} maxLength={2000} value={draft.summary}
              onChange={event => setDraft({...draft, summary: event.target.value})}/>
          </label>
          <label className="auto-field auto-field-full"><span>Instructions</span>
            <textarea data-testid="playbook-instructions" rows={5} maxLength={8000} required
              value={draft.instructions}
              onChange={event => setDraft({...draft, instructions: event.target.value})}/>
          </label>
          <label className="auto-field auto-field-full"><span>Acceptance checks (one per line)</span>
            <textarea data-testid="playbook-checks" rows={4} value={draft.acceptanceChecks}
              placeholder="Tests pass"
              onChange={event => setDraft({...draft, acceptanceChecks: event.target.value})}/>
          </label>
          <label className="auto-field auto-field-full"><span>Required capabilities (comma separated)</span>
            <input data-testid="playbook-capabilities" value={draft.requiredCapabilities}
              autoComplete="off" placeholder="python, git"
              onChange={event => setDraft({...draft, requiredCapabilities: event.target.value})}/>
          </label>
        </div>
        <div className="playbooks-form-actions">
          <button type="submit" className="auto-btn auto-btn-primary" data-testid="playbook-save"
            disabled={busy}>{editing ? "Save changes" : "Save playbook"}</button>
          <button type="button" className="auto-btn" data-testid="playbook-cancel"
            onClick={cancelForm} disabled={busy}>Cancel</button>
        </div>
      </form>}

      {applyFor && <form className="playbooks-apply auto-card" data-testid="playbook-apply-form"
        aria-label={`Apply ${applyFor.title}`} onSubmit={submitApply}>
        <h2>Apply: {applyFor.title}</h2>
        <p className="auto-muted">Revision {applyFor.revision}. Applying creates one queued task
          pinned to this playbook and revision; it does not start a run.</p>
        {applyError && <p className="auto-alert" role="alert" data-testid="playbook-apply-error">
          <TriangleAlert className="auto-ico" aria-hidden="true"/><span>{applyError}</span></p>}
        <div className="playbooks-grid">
          <label className="auto-field"><span>Title override (optional)</span>
            <input data-testid="playbook-apply-title" value={applyTitle} maxLength={512}
              autoComplete="off" placeholder={applyFor.title}
              onChange={event => { setApplyTitle(event.target.value); setApplyResult(null); }}/>
          </label>
          <label className="auto-field"><span>Assignee (optional)</span>
            <select data-testid="playbook-apply-agent" value={applyAgent}
              onChange={event => { setApplyAgent(event.target.value); setApplyResult(null); }}>
              <option value="">Unassigned</option>
              {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.display_name}</option>)}
            </select>
          </label>
        </div>
        {applyResult && <p className="auto-msg" data-testid="playbook-apply-result">
          Queued task created; nothing was dispatched. Task {applyResult.id} · revision{" "}
          {applyResult.revision ?? "-"}.</p>}
        <div className="playbooks-form-actions">
          <button type="submit" className="auto-btn auto-btn-primary" data-testid="playbook-apply-submit"
            disabled={busy || Boolean(applyResult)}>Create queued task</button>
          <button type="button" className="auto-btn" data-testid="playbook-apply-cancel"
            onClick={closeApply} disabled={busy}>Close</button>
        </div>
      </form>}

      {selected && <div className="auto-card" data-testid="playbook-detail">
        <div className="playbooks-detail-head">
          <h2>{selected.title}</h2>
          <div className="rules-rowactions">
            <span className={`auto-chip ${statusTone(selected.status) ? `auto-chip-${statusTone(selected.status)}` : ""}`}>
              {selected.status}</span>
            <button type="button" className="auto-btn auto-btn-sm" data-testid="playbook-detail-close"
              onClick={() => setSelectedId(null)} aria-label={`Close ${selected.title} detail`}>
              <X className="auto-ico" aria-hidden="true"/>Close</button>
          </div>
        </div>
        <div className="playbooks-detail">
          <p className="auto-muted">Revision {selected.revision} · {selected.id}</p>
          {selected.summary && <p>{selected.summary}</p>}
          <div>
            <h3>Instructions</h3>
            <pre className="playbook-instructions" data-testid="playbook-detail-instructions">
              {selected.instructions}</pre>
          </div>
          <div>
            <h3>Acceptance checks</h3>
            {selected.acceptance_checks.length === 0
              ? <p className="auto-muted">No acceptance checks.</p>
              : <ul className="playbooks-list">{selected.acceptance_checks.map((check, index) =>
                <li key={`${check}:${index}`}>{check}</li>)}</ul>}
          </div>
          <div>
            <h3>Required capabilities</h3>
            {selected.required_capabilities.length === 0
              ? <p className="auto-muted">No required capabilities.</p>
              : <p>{selected.required_capabilities.join(", ")}</p>}
          </div>
          {selected.suggested_runtime && <p className="auto-muted">
            Suggested runtime: {selected.suggested_runtime}</p>}
          {selected.proposal && (selected.proposal.task_id || selected.proposal.verification_id) &&
            <p className="auto-muted" data-testid="playbook-detail-proposal">
              Proposed from{selected.proposal.task_id ? ` task ${selected.proposal.task_id}` : ""}
              {typeof selected.proposal.task_revision === "number"
                ? ` (revision ${selected.proposal.task_revision})` : ""}
              {selected.proposal.verification_id ? ` · verification ${selected.proposal.verification_id}` : ""}
            </p>}
        </div>
      </div>}

      <div className="auto-card">
        <div className="auto-card-head">
          <h2>Playbooks</h2>
          <span className="auto-muted">{visible.length} shown · {allPlaybooks.length} total</span>
        </div>
        {visible.length === 0
          ? <p className="auto-empty" data-testid="playbooks-empty">
            {allPlaybooks.length === 0 ? "No playbooks yet." : "No playbooks match this status filter."}</p>
          : <div className="auto-tablewrap">
            <table className="auto-table" aria-label="Playbooks">
              <thead><tr><th>Status</th><th>Playbook</th><th>Checks</th><th>Capabilities</th>
                <th>Revision</th><th>Actions</th></tr></thead>
              <tbody>{visible.map(book => <tr key={book.id} data-testid="playbook-row"
                data-playbook={book.id} data-status={book.status}>
                <td data-label="Status"><span className={`auto-chip ${statusTone(book.status)
                  ? `auto-chip-${statusTone(book.status)}` : ""}`}>{book.status}</span></td>
                <td data-label="Playbook">
                  <span className="playbook-name">{book.title}</span>
                  {book.summary && <span className="playbook-summary">{book.summary}</span>}
                  <span className="auto-muted rules-id">{book.id}</span>
                </td>
                <td data-label="Checks">{book.acceptance_checks.length}</td>
                <td data-label="Capabilities">{book.required_capabilities.length
                  ? book.required_capabilities.join(", ") : "-"}</td>
                <td data-label="Revision">{book.revision}</td>
                <td data-label="Actions"><div className="playbooks-rowactions">
                  <button type="button" className="auto-btn auto-btn-sm" data-testid="playbook-view"
                    aria-label={`View ${book.title}`}
                    onClick={() => setSelectedId(selectedId === book.id ? null : book.id)}>
                    <Eye className="auto-ico" aria-hidden="true"/>View</button>
                  {book.status === "draft" && <button type="button" className="auto-btn auto-btn-sm"
                    data-testid="playbook-approve" aria-label={`Approve ${book.title}`}
                    onClick={() => void changeStatus(book, "approve")} disabled={busy}>
                    <Check className="auto-ico" aria-hidden="true"/>Approve</button>}
                  {book.status !== "archived" && <button type="button" className="auto-btn auto-btn-sm"
                    data-testid="playbook-edit" aria-label={`Edit ${book.title}`}
                    onClick={() => startEdit(book)} disabled={busy}>
                    <Pencil className="auto-ico" aria-hidden="true"/>Edit</button>}
                  {book.status === "approved" && <button type="button" className="auto-btn auto-btn-sm"
                    data-testid="playbook-apply" aria-label={`Apply ${book.title}`}
                    onClick={() => startApply(book)} disabled={busy}>
                    <Play className="auto-ico" aria-hidden="true"/>Apply</button>}
                  {book.status !== "archived" && <button type="button"
                    className="auto-btn auto-btn-sm" data-testid="playbook-archive"
                    aria-label={`Archive ${book.title}`}
                    onClick={() => void changeStatus(book, "archive")} disabled={busy}>
                    <Archive className="auto-ico" aria-hidden="true"/>Archive</button>}
                  <button type="button" className="auto-btn auto-btn-sm auto-btn-danger"
                    data-testid="playbook-delete" aria-label={`Delete ${book.title}`}
                    onClick={() => setConfirmDelete(book)} disabled={busy}>
                    <Trash2 className="auto-ico" aria-hidden="true"/>Delete</button>
                </div></td>
              </tr>)}</tbody>
            </table>
          </div>}
      </div>
    </>}

    <ConfirmDialog open={Boolean(confirmDelete)}
      title={`Delete playbook "${confirmDelete?.title ?? ""}"?`}
      body="The playbook is removed. Tasks already created from it keep their own pinned record."
      confirmLabel="Delete playbook" danger busy={busy}
      onConfirm={() => { if (confirmDelete) void remove(confirmDelete); }}
      onCancel={() => setConfirmDelete(null)}/>
  </section>;
}
