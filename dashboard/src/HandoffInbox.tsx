/**
 * Handoff inbox: the recipient-side view of structured handoffs.
 *
 * Read-only listing plus the two decisions the server allows: the recipient may
 * accept or reject a pending offer; the sender may revoke. Nothing here creates
 * offers or consumes context — those stay on their canonical endpoints.
 *
 * Every decision is fenced the canonical way: the exact offer revision the row was
 * read at, and, for accept, an explicit live recipient run. The response is the
 * server's reauthorized view, so the row updates from it rather than from a guess.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {Inbox, RefreshCw, ShieldQuestion, TriangleAlert} from "lucide-react";
import {api, ApiError} from "./api";
import {
  contextState, contextSummary, decisionLabel, decisionsFor, defaultScope, filterHandoffs,
  inboxCounts, listIsCapped, scopeHandoffs, sortHandoffs, transferLabel, HANDOFF_STATE_LABEL,
  type HandoffRow, type InboxFilter, type InboxScope,
} from "./handoff-inbox";
import "./handoff-inbox.css";
import "./primitives.css";

const HANDOFF_TONE: Record<string, string> = {pending: "chip--warn", accepted: "chip--ok",
  rejected: "chip--danger", revoked: ""};

export type HandoffInboxProps = {
  project: string;
  role: string;
  /** The signed-in principal's agent id, when it represents one. */
  viewerAgentId?: string | null;
  agents?: {id: string; display_name: string}[];
  /** Live runs the operator may accept with; the recipient's own runs. */
  runs?: {id: string; agent_id: string; status: string}[];
  refreshVersion?: number;
  permissionKey?: string;
  onError?: (message: string) => void;
  onOpenAgent?: (id: string) => void;
  onOpenTask?: (taskId: string) => void;
  /** The shell owns the only Refresh control for the goals tab. */
  hideRefresh?: boolean;
  /** Called after each successful handoff read, for the shell's updated timestamp. */
  onLoaded?: () => void;
};

export function HandoffInbox({project, role, viewerAgentId = null, agents = [],
  runs = [], refreshVersion = 0, permissionKey = "", onError, onOpenAgent, onOpenTask,
  hideRefresh = false, onLoaded}: HandoffInboxProps) {
  const [rows, setRows] = useState<HandoffRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<InboxFilter>("attention");
  const [scope, setScope] = useState<InboxScope>(() => defaultScope(viewerAgentId));
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const generation = useRef(0);
  const mounted = useRef(true);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    const ticket = ++generation.current;
    setLoading(true);
    try {
      const data = await api<unknown>(
        `structured-handoffs?project_id=${encodeURIComponent(project)}`, "GET",
        undefined, undefined, undefined, {signal});
      if (!mounted.current || ticket !== generation.current) return;
      setRows(Array.isArray(data) ? data as HandoffRow[] : null);
      if (!Array.isArray(data)) setError("The handoff list response was not understood.");
      else {
        setError("");
        onLoadedRef.current?.();
      }
    } catch (cause) {
      if (!mounted.current || ticket !== generation.current) return;
      // A failed read clears the inbox: stale offers must never look current.
      setRows(null);
      setSelected(null);
      const message = cause instanceof ApiError ? cause.message : String(cause);
      setError(message);
      onErrorRef.current?.(message);
    } finally {
      if (mounted.current && ticket === generation.current) setLoading(false);
    }
  }, [project]);

  useEffect(() => {
    setRows(null);
    setSelected(null);
    setScope(defaultScope(viewerAgentId));
    setFilter("attention");
    void load();
  }, [load, permissionKey, refreshVersion, viewerAgentId]);

  const isAdmin = role === "admin";
  const ordered = useMemo(() => sortHandoffs(rows ?? []), [rows]);
  const counts = useMemo(() => inboxCounts(ordered), [ordered]);
  const visible = useMemo(
    () => filterHandoffs(scopeHandoffs(ordered, scope, viewerAgentId), filter),
    [ordered, scope, viewerAgentId, filter]);
  const current = visible.find(row => row.id === selected) ?? null;
  const agentName = useCallback(
    (id: string) => agents.find(agent => agent.id === id)?.display_name ?? id, [agents]);

  /**
   * Accept needs an explicit live run of the recipient; never inferred.
   *
   * An ownership-transfer offer pins `recipient_run_id`, and the server refuses any
   * other run (`recipient_run_mismatch`), so that exact run must be chosen — a
   * different live run of the same agent is not a substitute. Unpinned context
   * transfers fall back to the recipient's own live run.
   */
  const acceptableRun = useCallback((row: HandoffRow) => {
    const live = (candidate: {id: string; agent_id: string; status: string}) =>
      candidate.agent_id === row.recipient_agent_id &&
      (candidate.status === "running" || candidate.status === "idle");
    if (row.recipient_run_id) {
      const pinned = runs.find(run => run.id === row.recipient_run_id);
      return pinned && live(pinned) ? pinned : null;
    }
    return runs.find(live) ?? null;
  }, [runs]);

  const decide = useCallback(async (row: HandoffRow, action: "accept" | "reject" | "revoke",
    reason?: string) => {
    setActionError("");
    if (action === "accept") {
      const run = acceptableRun(row);
      if (!run) {
        setActionError("Accepting requires a live run of the recipient agent; none is running.");
        return;
      }
    }
    if ((action === "reject" || action === "revoke") && !reason?.trim()) {
      setActionError("A reason is required to " + action + " a handoff.");
      return;
    }
    setBusy(row.id);
    try {
      const body: Record<string, unknown> = {expected_revision: row.revision};
      if (action === "accept") body.recipient_run_id = acceptableRun(row)!.id;
      if (reason) body.reason = reason;
      const updated = await api<HandoffRow>(
        `structured-handoffs/${encodeURIComponent(row.id)}:${action}`, "POST", body);
      if (!mounted.current) return;
      // The reply is the server's reauthorized view; use it, do not refetch.
      setRows(currentRows => currentRows?.map(item => item.id === updated.id ? updated : item)
        ?? [updated]);
      // A decision moves the row out of "Awaiting decision"; follow it so the
      // operator sees the result instead of an empty pane.
      if (filter === "attention" && updated.state !== "pending") setFilter("all");
      setSelected(updated.id);
    } catch (cause) {
      if (!mounted.current) return;
      const message = cause instanceof ApiError ? cause.message : String(cause);
      setActionError(message);
      if (cause instanceof ApiError && cause.status === 409) {
        // Stale fence: reload so the row reflects canonical state, not a retry loop.
        void load();
      }
    } finally {
      if (mounted.current) setBusy(null);
    }
  }, [acceptableRun, load, filter]);

  const [reason, setReason] = useState("");
  useEffect(() => { setReason(""); }, [selected]);

  return <section className="handoff-inbox" data-testid="handoff-inbox" data-project={project}
    aria-busy={loading} aria-label="Handoff inbox">
    <header className="handoff-head">
      <div className="handoff-head-text">
        <h2><Inbox className="ui-icon" aria-hidden="true"/>Handoffs
          {rows && <span className="surface-count count-pill" data-testid="handoff-total"
            title="Handoffs in this window">{rows.length}</span>}</h2>
        <p className="handoff-note">
          Recipient-accepted transfers between agents. Offering and consuming context stay
          on the canonical endpoints; this inbox only lists and decides.
        </p>
      </div>
      {!hideRefresh && <button type="button" className="outline-button" disabled={loading}
        onClick={() => void load()}><RefreshCw className="ui-icon" aria-hidden="true"/>Refresh</button>}
    </header>

    {error && <p className="handoff-error" role="alert" data-testid="handoff-error">{error}</p>}
    {actionError && <p className="handoff-error" role="alert" data-testid="handoff-action-error">
      {actionError}</p>}

    <div className="handoff-controls">
      <div className="handoff-chips" role="group" aria-label="Filter handoffs"
        data-testid="handoff-counts">
        {counts.map(chip => <button key={chip.id} type="button"
          className={filter === chip.id ? "selected" : ""} aria-pressed={filter === chip.id}
          onClick={() => setFilter(chip.id)}>{chip.label}
          <span className="handoff-chip-count">{chip.count}</span></button>)}
      </div>
      {/* Scope needs an agent identity. Without one there is no "me", so the
          control is absent and the inbox is honestly project-wide. */}
      {viewerAgentId || isAdmin
        ? <label className="handoff-scope">
            <span>Show</span>
            <select value={scope} aria-label="Handoff scope" data-testid="handoff-scope"
              onChange={event => { setScope(event.target.value as InboxScope); setSelected(null); }}>
              {viewerAgentId && <option value="recipient">Received by me</option>}
              {viewerAgentId && <option value="sender">Sent by me</option>}
              <option value="everyone">Everyone</option>
            </select>
          </label>
        : <span className="handoff-scope" data-testid="handoff-scope-note">
            All handoffs · this session has no agent identity to scope by
          </span>}
    </div>

    {rows && listIsCapped(rows) &&
      <p className="handoff-capped" data-testid="handoff-capped">
        Showing the first {rows.length} handoffs; the server caps this list, so the counts
        above are a floor, not a total. Narrow by state or task to see more.
      </p>}

    <div className="handoff-body" data-open={current ? "true" : "false"}>
      <div className="handoff-main">
    {loading && !rows
      ? <p className="handoff-note" role="status">Loading handoffs…</p>
      : visible.length === 0
        ? <div className="handoff-empty" data-testid="handoff-empty">
            <Inbox className="empty-icon" aria-hidden="true"/>
            <p>{rows && rows.length > 0
              ? "No handoffs match this view."
              : "No handoffs yet. An agent offers one from its task workspace."}</p>
            <small>{rows && rows.length > 0
              ? "Narrow by another state, or clear the scope."
              : "A handoff carries context one agent accepted from another; it never grants permission."}</small>
          </div>
        : <ul className="handoff-list" data-testid="handoff-list">
            {visible.map(row => {
              const context = contextState(row);
              return <li key={row.id} className="handoff-row" data-testid="handoff-row"
                data-handoff={row.id} data-state={row.state}
                data-context={context.kind}>
                <button type="button" className="handoff-row-main"
                  onClick={() => setSelected(row.id === selected ? null : row.id)}>
                  <span className={`handoff-state chip ${HANDOFF_TONE[row.state] ?? ""}`} data-state={row.state}>
                    {HANDOFF_STATE_LABEL[row.state]}</span>
                  <span className="handoff-route">
                    {agentName(row.sender_agent_id)} <span className="handoff-arrow">→</span>{" "}
                    {agentName(row.recipient_agent_id)}</span>
                  <span className="handoff-meta">{transferLabel(row)} · {context.label}</span>
                  <span className="handoff-context">{contextSummary(row)}</span>
                </button>
              </li>;
            })}
          </ul>}
      </div>

    {current && (() => {
      const context = contextState(current);
      const decisions = decisionsFor(current, viewerAgentId, isAdmin);
      const run = acceptableRun(current);
      return <aside className="handoff-detail" data-testid="handoff-detail"
        data-handoff={current.id} data-context={context.kind}>
        <header>
          <h3>{agentName(current.sender_agent_id)} → {agentName(current.recipient_agent_id)}</h3>
          <button type="button" onClick={() => setSelected(null)}
            aria-label="Close handoff detail">×</button>
        </header>
        <dl className="handoff-facts">
          <div><dt>State</dt><dd>{HANDOFF_STATE_LABEL[current.state]}</dd></div>
          <div><dt>Transfer</dt><dd>{transferLabel(current)}</dd></div>
          <div><dt>Task</dt><dd>
            <button type="button" className="handoff-link"
              onClick={() => onOpenTask?.(current.task_id)}>{current.task_id}</button>
          </dd></div>
          <div><dt>Offered</dt><dd>{current.created_at
            ? new Date(current.created_at).toLocaleString() : "unknown"}</dd></div>
        </dl>

        {context.kind === "blind"
          ? <p className="handoff-withheld" data-testid="handoff-blind">
              <ShieldQuestion className="ui-icon" aria-hidden="true"/>{context.label}.</p>
          : context.kind === "suppressed"
            ? <p className="handoff-withheld" data-testid="handoff-suppressed">
                <TriangleAlert className="ui-icon" aria-hidden="true"/>{context.label}.</p>
            : <>
                {current.summary && <p className="handoff-summary"
                  data-testid="handoff-summary">{current.summary}</p>}
                <p className="handoff-note">{contextSummary(current)}.</p>
                {current.freshness?.stale &&
                  <p className="handoff-withheld">Sources drifted since the offer; context is
                    withheld rather than shown stale.</p>}
              </>}

        <p className="handoff-decision" data-testid="handoff-decision">
          Decision: {decisionLabel(current)}</p>

        {(decisions.accept || decisions.reject || decisions.revoke) &&
          <div className="handoff-actions" data-testid="handoff-actions">
            <label className="handoff-reason">
              <span>Reason (required to reject or revoke)</span>
              <input type="text" value={reason} maxLength={4096} data-testid="handoff-reason"
                onChange={event => setReason(event.target.value)}/>
            </label>
            {decisions.accept &&
              <button type="button" disabled={busy === current.id || !run}
                title={run ? `Accept with run ${run.id}`
                  : current.recipient_run_id
                    ? `The offer is pinned to run ${current.recipient_run_id}, which is not live`
                    : "No live run of the recipient is running"}
                onClick={() => void decide(current, "accept")}>
                {run
                  ? current.recipient_run_id ? "Accept with pinned run" : "Accept with current run"
                  : current.recipient_run_id ? "Accept unavailable — pinned run not live"
                    : "Accept unavailable — no live run"}</button>}
            {decisions.reject &&
              <button type="button" disabled={busy === current.id || !reason.trim()}
                onClick={() => void decide(current, "reject", reason)}>Reject</button>}
            {decisions.revoke &&
              <button type="button" disabled={busy === current.id || !reason.trim()}
                onClick={() => void decide(current, "revoke", reason)}>Revoke</button>}
          </div>}

        <p className="handoff-note">Decisions are fenced on this offer's exact revision
          ({current.revision}); a stale view is refused rather than applied.</p>
      </aside>;
    })()}
    </div>
    {selected && !current && <p className="handoff-note" data-testid="handoff-selection-lost">
      That handoff is no longer in the current view.</p>}
  </section>;
}
