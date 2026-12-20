/**
 * Reviews destination: verification queue for admin, human and observer roles.
 * Observers are read-only. Operators assign independent reviewers (with quorum),
 * recuse assigned reviewers, record review decisions, inspect auto-review preview
 * and tick results and read reviewer workload counts. Every mutation is a canonical
 * audited command; preview is a read-only POST that writes nothing. No polling.
 */
import React, {useEffect, useState} from "react";
import {Lock, RefreshCw} from "lucide-react";
import {api, ApiError} from "./api";
import {
  asReviewPreview, asReviewerStatsPayload, asReviewTick, asVerificationRow, asVerificationsPayload,
  assignCandidates, assignedReviewers, buildDecideBody, quorumLabel, requiredReviews,
  tickStateLabel, validateDecideForm, verificationStatusLabel, verificationsPath,
  type ReviewAgent, type ReviewPreviewPayload, type ReviewPreviewTriage, type ReviewTickPayload,
  type ReviewerStatsPayload, type TrustedCheckRow, type VerificationDecision, type VerificationFilter,
  type VerificationRow,
} from "./reviews-model";
import "./reviews.css";

export type ReviewsViewProps = {
  project: string;
  role: string;
  refreshVersion?: number;
  permissionKey?: string;
  agents: ReviewAgent[];
};

const VIEW_ROLES = new Set(["admin", "human", "observer"]);
const OPERATOR_ROLES = new Set(["admin", "human"]);
const OPEN_STATUSES = new Set(["pending", "needs_corrections"]);

const FILTERS: {id: VerificationFilter; label: string}[] = [
  {id: "", label: "All"},
  {id: "pending", label: "Pending"},
  {id: "needs_corrections", label: "Needs corrections"},
  {id: "verified", label: "Verified"},
  {id: "rejected", label: "Rejected"},
];

function isAbort(cause: unknown): boolean {
  if (cause instanceof DOMException) return cause.name === "AbortError";
  return Boolean(cause && typeof cause === "object" && (cause as {name?: unknown}).name === "AbortError");
}

function errorText(cause: unknown): string {
  if (cause instanceof ApiError) {
    const prefix = `${cause.status}: `;
    const message = cause.message.startsWith(prefix) ? cause.message.slice(prefix.length) : cause.message;
    if (!cause.code) return message;
    return message === cause.code ? cause.code : `${cause.code}: ${message}`;
  }
  return cause instanceof Error ? cause.message : String(cause);
}

function decisionLabel(decision?: string): string {
  if (decision === "verified") return "Verified";
  if (decision === "needs_corrections") return "Needs corrections";
  if (decision === "rejected") return "Rejected";
  return decision || "Unknown";
}

function trustLabel(trust?: string): string {
  if (trust === "independent_review") return "Independent review";
  if (trust === "self_reported") return "Self-reported";
  return trust || "Unreported";
}

function agentName(agents: ReviewAgent[], id?: string | null): string {
  if (!id) return "-";
  return agents.find(agent => agent.id === id)?.display_name ?? id;
}

function checkReturncode(check: TrustedCheckRow): string {
  const code = check.returncode ?? check.exit_code;
  return code == null ? "-" : String(code);
}

function triageText(triage: ReviewPreviewTriage): string {
  if (triage.unavailable) {
    return `Triage suggestion unavailable: ${triage.reason || "unknown reason"}.`;
  }
  const parts: string[] = [];
  if (typeof triage.recommendation === "string" && triage.recommendation) {
    parts.push(`recommendation ${triage.recommendation}`);
  }
  if (typeof triage.confidence === "number" && Number.isFinite(triage.confidence)) {
    parts.push(`confidence ${Math.round(triage.confidence * 100)}%`);
  }
  if (triage.summary) parts.push(triage.summary);
  return `Advisory triage suggestion: ${parts.length ? parts.join(" / ") : "reported in the preview"}. Model output is advisory evidence only.`;
}

export function ReviewsView({project, role, refreshVersion = 0, permissionKey = "", agents}: ReviewsViewProps) {
  const allowed = VIEW_ROLES.has(role);
  const canOperate = OPERATOR_ROLES.has(role);
  const canAdmin = role === "admin";
  const [filter, setFilter] = useState<VerificationFilter>("");
  const [rows, setRows] = useState<VerificationRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [detailError, setDetailError] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<VerificationRow | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [stats, setStats] = useState<ReviewerStatsPayload | null>(null);
  const [statsError, setStatsError] = useState("");
  const [statsLoading, setStatsLoading] = useState(false);
  const [preview, setPreview] = useState<ReviewPreviewPayload | null>(null);
  const [tickReport, setTickReport] = useState<ReviewTickPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [assignAgent, setAssignAgent] = useState("");
  const [recuseAgent, setRecuseAgent] = useState("");
  const [decision, setDecision] = useState<VerificationDecision>("verified");
  const [reason, setReason] = useState("");
  const [correctionItems, setCorrectionItems] = useState("");
  const [reviewerAgentId, setReviewerAgentId] = useState("");
  const [reload, setReload] = useState(0);
  const version = refreshVersion + reload;

  const assigned = detail ? assignedReviewers(detail) : [];
  const assignedKey = assigned.join("|");
  const required = detail ? requiredReviews(detail) : null;
  const quorumFull = required != null && assigned.length >= required;

  useEffect(() => {
    setFilter("");
    setRows([]);
    setLoading(false);
    setError("");
    setNotice("");
    setActionError("");
    setDetailError("");
    setSelectedId("");
    setDetail(null);
    setDetailLoading(false);
    setStats(null);
    setStatsError("");
    setStatsLoading(false);
    setPreview(null);
    setTickReport(null);
    setBusy(false);
    setAssignAgent("");
    setRecuseAgent("");
    setDecision("verified");
    setReason("");
    setCorrectionItems("");
    setReviewerAgentId("");
  }, [project, role, permissionKey]);

  useEffect(() => {
    setAssignAgent("");
    setRecuseAgent("");
    setReviewerAgentId("");
    setDecision("verified");
    setReason("");
    setCorrectionItems("");
    setActionError("");
    setNotice("");
  }, [detail?.id]);

  useEffect(() => {
    setAssignAgent("");
    setRecuseAgent("");
    setReviewerAgentId("");
  }, [assignedKey]);

  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError("");
    api<unknown>(verificationsPath(project, filter), "GET", undefined, undefined, undefined, {signal: controller.signal})
      .then(raw => {
        if (!active) return;
        const parsed = asVerificationsPayload(raw);
        if (!parsed) {
          setRows([]);
          setError("The verification list response was not understood.");
          return;
        }
        setRows(parsed.verifications);
      })
      .catch(cause => {
        if (!active || isAbort(cause)) return;
        setRows([]);
        setError(errorText(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [allowed, project, filter, role, version, permissionKey]);

  useEffect(() => {
    if (!allowed || !canOperate) {
      setStats(null);
      setStatsError("");
      setStatsLoading(false);
      return;
    }
    const controller = new AbortController();
    let active = true;
    setStatsLoading(true);
    setStatsError("");
    api<unknown>(`projects/${encodeURIComponent(project)}/reviewer-stats`, "GET", undefined, undefined, undefined,
      {signal: controller.signal})
      .then(raw => {
        if (!active) return;
        const parsed = asReviewerStatsPayload(raw);
        if (!parsed) {
          setStats(null);
          setStatsError("The reviewer stats response was not understood.");
          return;
        }
        setStats(parsed);
      })
      .catch(cause => {
        if (!active || isAbort(cause)) return;
        setStats(null);
        setStatsError(errorText(cause));
      })
      .finally(() => {
        if (active) setStatsLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [allowed, canOperate, project, role, version, permissionKey]);

  useEffect(() => {
    if (!allowed || !selectedId) {
      setDetailError("");
      setDetailLoading(false);
      return;
    }
    const controller = new AbortController();
    let active = true;
    setDetailLoading(true);
    setDetailError("");
    api<unknown>(`verifications/${encodeURIComponent(selectedId)}`, "GET", undefined, undefined, undefined,
      {signal: controller.signal})
      .then(raw => {
        if (!active) return;
        const parsed = asVerificationRow(raw, project);
        if (!parsed) {
          setDetail(null);
          setDetailError("The verification response was not understood.");
          return;
        }
        setDetail(parsed);
      })
      .catch(cause => {
        if (!active || isAbort(cause)) return;
        setDetail(null);
        setDetailError(errorText(cause));
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [allowed, project, selectedId, role, version, permissionKey]);

  function selectRow(id: string) {
    if (id === selectedId) return;
    setSelectedId(id);
    setDetail(null);
    setDetailError("");
    setDetailLoading(true);
    setNotice("");
    setActionError("");
  }

  async function assignReviewer() {
    if (!detail || !assignAgent || busy) return;
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      const raw = await api<unknown>(`verifications/${encodeURIComponent(detail.id)}:assign-reviewer`, "POST",
        {expected_revision: detail.revision, reviewer_agent_id: assignAgent},
        undefined, undefined, {skipForbiddenRevocation: true});
      const updated = asVerificationRow(raw, project);
      if (!updated) {
        setActionError("The verification response was not understood.");
        return;
      }
      setDetail(updated);
      setAssignAgent("");
      setNotice("Reviewer assigned.");
      setReload(value => value + 1);
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function recuseReviewer() {
    if (!detail || busy) return;
    const assignedNow = assignedReviewers(detail);
    if (assignedNow.length === 0) return;
    if (assignedNow.length > 1 && !recuseAgent) {
      setActionError("Choose which assigned reviewer is recusing.");
      return;
    }
    const body: Record<string, unknown> = {expected_revision: detail.revision};
    if (assignedNow.length > 1) body.reviewer_agent_id = recuseAgent;
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      const raw = await api<unknown>(`verifications/${encodeURIComponent(detail.id)}:recuse`, "POST", body,
        undefined, undefined, {skipForbiddenRevocation: true});
      const updated = asVerificationRow(raw, project);
      if (!updated) {
        setActionError("The verification response was not understood.");
        return;
      }
      setDetail(updated);
      setRecuseAgent("");
      setNotice("Reviewer recused.");
      setReload(value => value + 1);
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function submitDecision(event: React.FormEvent) {
    event.preventDefault();
    if (!detail || busy) return;
    setActionError("");
    setNotice("");
    const assignedNow = assignedReviewers(detail);
    if (assignedNow.length === 0) {
      setActionError("Assign a reviewer before deciding.");
      return;
    }
    const validation = validateDecideForm({
      decision, reason, correctionItems, reviewerAgentId,
      assignedCount: assignedNow.length, required: requiredReviews(detail),
    });
    if (validation) {
      setActionError(validation);
      return;
    }
    const body = buildDecideBody({
      decision, reason, correctionItems,
      reviewerAgentId: assignedNow.length > 1 ? reviewerAgentId : undefined,
      expectedRevision: detail.revision,
    });
    setBusy(true);
    try {
      const raw = await api<unknown>(`verifications/${encodeURIComponent(detail.id)}:decide`, "POST", body,
        undefined, undefined, {skipForbiddenRevocation: true});
      const updated = asVerificationRow(raw, project);
      if (!updated) {
        setActionError("The verification response was not understood.");
        return;
      }
      setDetail(updated);
      if (updated.status === "pending") {
        setNotice(`Vote recorded. ${quorumLabel(updated)}`);
      } else {
        setNotice(`Decision recorded: ${verificationStatusLabel(updated)}.`);
      }
      setDecision("verified");
      setReason("");
      setCorrectionItems("");
      setReviewerAgentId("");
      setReload(value => value + 1);
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function runPreview() {
    if (busy) return;
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      const raw = await api<unknown>("review-automation:preview", "POST", {project_id: project, limit: 8},
        undefined, undefined, {skipForbiddenRevocation: true});
      const parsed = asReviewPreview(raw);
      if (!parsed) {
        setPreview(null);
        setActionError("The preview response was not understood.");
        return;
      }
      setPreview(parsed);
    } catch (cause) {
      setPreview(null);
      setActionError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function runTick() {
    if (busy) return;
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      const raw = await api<unknown>("review-automation:tick", "POST", {project_id: project, limit: 4},
        undefined, undefined, {skipForbiddenRevocation: true});
      const parsed = asReviewTick(raw);
      if (!parsed) {
        setTickReport(null);
        setActionError("The tick response was not understood.");
        return;
      }
      setTickReport(parsed);
      setReload(value => value + 1);
    } catch (cause) {
      setTickReport(null);
      setActionError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  function renderDetail(row: VerificationRow) {
    const rowAssigned = assignedReviewers(row);
    const rowRequired = requiredReviews(row);
    const rowOpen = OPEN_STATUSES.has(row.status);
    const rowCandidates = assignCandidates(row, agents);
    const rowQuorumFull = rowRequired != null && rowAssigned.length >= rowRequired;
    const votes = Array.isArray(row.review_votes) ? row.review_votes : [];
    const recused = Array.isArray(row.recused_reviewer_agent_ids) ? row.recused_reviewer_agent_ids : [];
    const evidenceUnavailable = row.evidence_unavailable === true || row.evidence_available === false;
    const reportedSummary = !evidenceUnavailable && typeof row.reported?.summary === "string"
      ? row.reported.summary : "";
    const reportedClaim = row.reported_completion ?? row.reported?.completion_claimed;
    const correctionOpen = row.corrections?.open_ids ?? [];
    const checks = row.checks ?? [];
    const tests = evidenceUnavailable ? [] : (row.test_evidence ?? []);
    const statusValue = row.effective_status || row.status;
    const effectivePendingFromEvidence = !rowOpen && evidenceUnavailable && statusValue === "pending";
    return <>
      <div className="rv-detail-head">
        <div className="rv-detail-heading">
          <p className="rv-eyebrow">VERIFICATION</p>
          <h2 className="rv-detail-title">{row.title || row.task_id}</h2>
          <p className="rv-detail-sub">Task {row.task_id} / verification {row.id} / revision {row.revision}</p>
        </div>
        <span className="rv-chip rv-chip-status" data-status={statusValue} data-testid="review-status">
          {verificationStatusLabel(row)}
        </span>
      </div>
      <div className="rv-detail-meta">
        <p><span className="rv-meta-label">Producer</span> {agentName(agents, row.agent_id)}</p>
        <p><span className="rv-meta-label">Assigned reviewers</span> {rowAssigned.length ? rowAssigned.map(id => agentName(agents, id)).join(", ") : "None"}</p>
        <p><span className="rv-meta-label">Quorum</span> <span data-testid="review-quorum">{quorumLabel(row)}</span></p>
        <p><span className="rv-meta-label">Corrections</span> {row.corrections
          ? `${row.corrections.cycles ?? 0} cycle(s)${correctionOpen.length ? `, open: ${correctionOpen.join(", ")}` : ""}`
          : "None"}</p>
      </div>
      {evidenceUnavailable && <div className="rv-warning" role="status" data-testid="review-evidence-warning">
        <strong>Evidence unavailable.</strong> The pinned evidence cannot be read, so reported claims cannot support
        verification; this verification is shown as pending until the evidence is readable.
      </div>}
      <div className="rv-section">
        <h3>{row.independently_verified ? "Producer-reported summary (independently reviewed)" : "Producer-reported summary (self-report)"}</h3>
        {reportedSummary
          ? <p className="rv-reported">{reportedSummary}</p>
          : <p className="rv-muted">{evidenceUnavailable ? "The producer summary is withheld while evidence is unavailable." : "No producer-reported summary."}</p>}
        <p className="rv-muted">Producer claimed completion: {reportedClaim === true ? "yes (self-report)" : reportedClaim === false ? "no" : "unknown"}</p>
      </div>
      <div className="rv-section">
        <h3>Producer-reported test evidence (self-report)</h3>
        {tests.length ? <div className="rv-tablewrap">
          <table className="rv-table">
            <thead><tr><th>Name</th><th>Outcome</th><th>Trust</th><th>Objective</th></tr></thead>
            <tbody>{tests.map((item, index) => <tr key={`${item.name ?? "test"}-${index}`}>
              <td>{item.name || "-"}</td>
              <td>{item.outcome || "unknown"}</td>
              <td>{item.trust === "self_reported" ? "Self-reported" : item.trust || "Self-reported"}</td>
              <td>{item.objective === true ? "Yes" : "No"}</td>
            </tr>)}</tbody>
          </table>
        </div> : <p className="rv-muted">{evidenceUnavailable ? "Test evidence unavailable." : "No producer-reported test evidence."}</p>}
      </div>
      <div className="rv-section">
        <h3>Trusted local checks</h3>
        {checks.length ? <div className="rv-tablewrap">
          <table className="rv-table">
            <thead><tr><th>Check</th><th>Result</th><th>Return code</th></tr></thead>
            <tbody>{checks.map((check, index) => <tr key={`${check.name ?? "check"}-${index}`}>
              <td>{check.name || "-"}</td>
              <td>{check.ok === true ? "Passed" : check.ok === false ? "Failed" : "Unknown"}</td>
              <td data-testid="review-check-returncode">{checkReturncode(check)}</td>
            </tr>)}</tbody>
          </table>
        </div> : <p className="rv-muted">No trusted checks recorded yet.</p>}
      </div>
      <div className="rv-section" data-testid="review-votes">
        <h3>Review votes</h3>
        {votes.length ? <div className="rv-tablewrap">
          <table className="rv-table">
            <thead><tr><th>Reviewer</th><th>Decision</th><th>Reason</th><th>Decided at</th><th>Trust</th></tr></thead>
            <tbody>{votes.map((vote, index) => <tr key={`${vote.reviewer_agent_id}-${index}`}>
              <td>{agentName(agents, vote.reviewer_agent_id)}</td>
              <td>{decisionLabel(vote.decision)}</td>
              <td>{vote.reason || "-"}</td>
              <td>{vote.decided_at || "-"}</td>
              <td>{trustLabel(vote.trust)}</td>
            </tr>)}</tbody>
          </table>
        </div> : <p className="rv-muted">No review votes recorded yet.</p>}
      </div>
      {recused.length > 0 && <div className="rv-section" data-testid="review-recused">
        <h3>Recused reviewers</h3>
        <ul className="rv-list">{recused.map(id => <li key={id}>{agentName(agents, id)} ({id})</li>)}</ul>
      </div>}
      {row.review && row.review.decision && <div className="rv-section">
        <h3>Recorded review</h3>
        <p>{decisionLabel(row.review.decision)}
          {row.review.reviewer_agent_id ? ` by ${agentName(agents, row.review.reviewer_agent_id)}` : ""}
          {row.review.decided_at ? ` at ${row.review.decided_at}` : ""}</p>
        {row.review.reason && <p className="rv-muted">{row.review.reason}</p>}
      </div>}
      {!canOperate ? null : !rowOpen
        ? <p className="rv-note" data-testid="review-decided-note">
          {effectivePendingFromEvidence
            ? "Stored decision is closed; evidence is unavailable, so the effective status is pending."
            : "This verification is decided. Reviewer actions are closed."}
        </p>
        : <>
          <div className="rv-section rv-action">
            <h3>Assign independent reviewer</h3>
            {rowQuorumFull && <p className="rv-note" data-testid="review-assign-full">Quorum assignments full</p>}
            {rowCandidates.length === 0 && !rowQuorumFull && <p className="rv-muted">No eligible reviewers available.</p>}
            <div className="rv-form-row">
              <label className="rv-field" htmlFor="rv-assign-select">Reviewer
                <select id="rv-assign-select" data-testid="review-assign-select" value={assignAgent}
                  disabled={busy || rowQuorumFull || rowCandidates.length === 0}
                  onChange={event => setAssignAgent(event.target.value)}>
                  <option value="">{rowCandidates.length ? "Choose reviewer" : "No eligible reviewers"}</option>
                  {rowCandidates.map(agent => <option key={agent.id} value={agent.id}>
                    {agent.display_name} ({agent.id})
                  </option>)}
                </select>
              </label>
              <button type="button" className="rv-btn rv-btn-primary" data-testid="review-assign"
                disabled={busy || !assignAgent || rowQuorumFull || rowCandidates.length === 0}
                onClick={() => void assignReviewer()}>Assign reviewer</button>
            </div>
          </div>
          {!canAdmin && <p className="rv-note" data-testid="review-human-limits">Recusal and review decisions require an
            admin operator or the assigned reviewer's own credentials.</p>}
          {canAdmin && <>
          <div className="rv-section rv-action">
            <h3>Recuse reviewer</h3>
            {rowAssigned.length === 0
              ? <p className="rv-muted">No reviewer is assigned to recuse.</p>
              : <>
                {rowAssigned.length > 1 && <label className="rv-field" htmlFor="rv-recuse-select">Assigned reviewer
                  <select id="rv-recuse-select" data-testid="review-recuse-select" value={recuseAgent}
                    disabled={busy} onChange={event => setRecuseAgent(event.target.value)}>
                    <option value="">Choose assigned reviewer</option>
                    {rowAssigned.map(id => <option key={id} value={id}>{agentName(agents, id)} ({id})</option>)}
                  </select>
                </label>}
                <div className="rv-form-row">
                  <button type="button" className="rv-btn rv-btn-danger" data-testid="review-recuse"
                    disabled={busy || (rowAssigned.length > 1 && !recuseAgent)}
                    onClick={() => void recuseReviewer()}>
                    {rowAssigned.length > 1 ? "Recuse selected reviewer" : `Recuse ${agentName(agents, rowAssigned[0])}`}
                  </button>
                </div>
              </>}
          </div>
          <form className="rv-section rv-action" data-testid="review-decide-form" onSubmit={submitDecision}>
            <h3>Record review decision</h3>
            {rowAssigned.length === 0 && <p className="rv-muted">Assign a reviewer before deciding.</p>}
            <div className="rv-form-grid">
              <label className="rv-field" htmlFor="rv-decision">Decision
                <select id="rv-decision" data-testid="review-decision" value={decision} disabled={busy}
                  onChange={event => setDecision(event.target.value as VerificationDecision)}>
                  <option value="verified">Verified</option>
                  <option value="needs_corrections">Needs corrections</option>
                  <option value="rejected">Rejected</option>
                </select>
              </label>
              {rowAssigned.length > 1 && <label className="rv-field" htmlFor="rv-reviewer">Deciding reviewer
                <select id="rv-reviewer" data-testid="review-reviewer" value={reviewerAgentId} disabled={busy}
                  onChange={event => setReviewerAgentId(event.target.value)}>
                  <option value="">Choose assigned reviewer</option>
                  {rowAssigned.map(id => <option key={id} value={id}>{agentName(agents, id)} ({id})</option>)}
                </select>
              </label>}
              <label className="rv-field rv-field-full" htmlFor="rv-reason">Reason
                <textarea id="rv-reason" data-testid="review-reason" value={reason} disabled={busy}
                  onChange={event => setReason(event.target.value)} rows={3}/>
              </label>
              {decision === "needs_corrections" && <label className="rv-field rv-field-full" htmlFor="rv-corrections">
                Correction items (one per line)
                <textarea id="rv-corrections" data-testid="review-corrections" value={correctionItems}
                  disabled={busy} onChange={event => setCorrectionItems(event.target.value)} rows={3}/>
              </label>}
            </div>
            <div className="rv-form-row">
              <button type="submit" className="rv-btn rv-btn-primary" data-testid="review-decide"
                disabled={busy || rowAssigned.length === 0}>Record decision</button>
            </div>
          </form>
          </>}
        </>}
    </>;
  }

  return <section className="rv-workspace" data-testid="reviews-view" data-role={role}>
    <header className="rv-header">
      <div className="rv-header-text">
        <p className="rv-eyebrow">INDEPENDENT VERIFICATION</p>
        <h1 className="rv-title">Reviews</h1>
        <p className="rv-subtitle">Independent verification evidence. Producer reports are self-reported; only trusted
          checks and independent reviewer decisions can verify.</p>
      </div>
      <div className="rv-header-tools">
        <button type="button" className="rv-btn" data-testid="reviews-refresh"
          onClick={() => setReload(value => value + 1)}>
          <RefreshCw className="rv-ico" aria-hidden="true"/>Refresh
        </button>
        {loading && <span role="status" className="rv-muted">Loading...</span>}
      </div>
    </header>
    {!allowed ? <div className="rv-unavailable" data-testid="reviews-unavailable">
      <Lock className="rv-ico" aria-hidden="true"/>
      <p>Reviews is available to admin, human and observer roles only.</p>
    </div> : <>
      {error && <div className="rv-alert" role="alert" data-testid="reviews-error">{error}</div>}
      {actionError && <div className="rv-alert" role="alert" data-testid="review-action-error">{actionError}</div>}
      {notice && <div className="rv-notice" role="status" data-testid="reviews-notice">{notice}</div>}
      {role === "observer" && <p className="rv-readonly" data-testid="review-readonly">Observer: read-only.</p>}
      <div className="rv-filters" role="group" aria-label="Filter verifications by status">
        {FILTERS.map(item => <button key={item.id || "all"} type="button" className="rv-filter"
          data-testid={`reviews-filter-${item.id || "all"}`} aria-pressed={filter === item.id}
          onClick={() => {
            setFilter(item.id);
            setNotice("");
            setActionError("");
          }}>{item.label}</button>)}
      </div>
      <div className="rv-grid">
        <section className="rv-card rv-list" aria-label="Verification queue">
          <div className="rv-card-head">
            <h2>Verification queue</h2>
            <span className="rv-muted">{rows.length} shown</span>
          </div>
          {loading && rows.length === 0 ? <p className="rv-empty">Loading verifications...</p>
            : rows.length === 0 ? <p className="rv-empty">No verifications match this filter.</p>
            : <div className="rv-tablewrap">
              <table className="rv-table">
                <thead><tr>
                  <th>Title / task</th><th>Status</th><th>Producer</th><th>Reviewers</th><th>Quorum</th><th>Updated</th>
                </tr></thead>
                <tbody>{rows.map(row => {
                  const reviewers = assignedReviewers(row);
                  const statusValue = row.effective_status || row.status;
                  return <tr key={row.id} data-testid="review-row" data-verification={row.id}
                    data-selected={selectedId === row.id ? "true" : undefined}>
                    <td>
                      <button type="button" className="rv-row-open" data-testid="review-open"
                        aria-pressed={selectedId === row.id} onClick={() => selectRow(row.id)}>
                        <span className="rv-row-title">{row.title || row.task_id}</span>
                        <span className="rv-row-sub">{row.task_id}</span>
                      </button>
                    </td>
                    <td><span className="rv-chip rv-chip-status" data-status={statusValue}>
                      {verificationStatusLabel(row)}
                    </span></td>
                    <td>{agentName(agents, row.agent_id)}</td>
                    <td>{reviewers.length ? reviewers.map(id => agentName(agents, id)).join(", ") : "-"}</td>
                    <td>{quorumLabel(row)}</td>
                    <td>{row.updated_at || "-"}</td>
                  </tr>;
                })}</tbody>
              </table>
            </div>}
        </section>
        <section className="rv-card rv-detail-card" aria-label="Verification detail">
          {!selectedId ? <p className="rv-empty">Select a verification to inspect evidence and review actions.</p>
            : detailError ? <div className="rv-alert" role="alert" data-testid="review-detail-error">{detailError}</div>
              : detail ? <div className="rv-detail" data-testid="review-detail" data-verification={detail.id}>
                {renderDetail(detail)}
              </div>
                : <p className="rv-empty">{detailLoading ? "Loading verification..." : "Verification unavailable."}</p>}
        </section>
      </div>
      {canOperate && <section className="rv-card rv-autoreview" aria-label="Auto review">
        <div className="rv-card-head">
          <h2>Auto-review</h2>
          <span className="rv-muted">Preview is read-only; tick assigns reviewers, records configured trusted checks
            and records decisions.</span>
        </div>
        <div className="rv-toolbar">
          <button type="button" className="rv-btn" data-testid="review-preview" disabled={busy}
            onClick={() => void runPreview()}>Preview pending reviews</button>
          <button type="button" className="rv-btn" data-testid="review-tick" disabled={busy}
            onClick={() => void runTick()}>Run review tick</button>
        </div>
        {preview && <div className="rv-preview" data-testid="review-preview-results">
          <p className="rv-advisory" data-testid="review-preview-note">
            <strong>Advisory preview.</strong> {preview.note || "Preview only: no reviewer was assigned, no check was run, no decision was recorded."}
          </p>
          {preview.policy && <p className="rv-muted">Policy: {preview.policy.enabled ? "enabled" : "disabled"} / required
            checks: {preview.policy.required_checks?.length ? preview.policy.required_checks.join(", ") : "none"} / reviewer
            pool: {preview.policy.reviewer_pool_size ?? "unknown"}</p>}
          {preview.items.length === 0 ? <p className="rv-muted">No pending verifications were previewed.</p>
            : <ul className="rv-list">{preview.items.map(item => <li key={item.verification_id}
              data-testid="review-preview-item" data-state={item.status}>
              <div className="rv-preview-item">
                <p><strong>{item.title || item.task_id || item.verification_id}</strong>{" "}
                  <span className="rv-chip">{tickStateLabel(item.status)}</span>{" "}
                  <span className="rv-mono" data-testid="review-preview-state">{item.status}</span>
                </p>
                <p className="rv-muted">Verification {item.verification_id}{item.task_id ? ` / task ${item.task_id}` : ""}
                  {" "}/ producer {agentName(agents, item.producer_agent_id)} / assigned{" "}
                  {item.assigned_reviewer_agent_id ? agentName(agents, item.assigned_reviewer_agent_id) : "none"}</p>
                <p className="rv-muted">Eligible reviewers: {item.eligible_reviewers?.length
                  ? item.eligible_reviewers.map(reviewer => reviewer.display_name || reviewer.agent_id).join(", ")
                  : "none"} / required checks: {item.required_checks?.length ? item.required_checks.join(", ") : "none"}
                  {" "}/ evidence {item.evidence_available === false ? "unavailable" : "available"}
                  {item.required_reviews && item.required_reviews > 1 ? ` / quorum ${item.required_reviews}` : ""}</p>
                {item.triage && <p className="rv-muted">{triageText(item.triage)}</p>}
                {item.note && <p className="rv-muted">{item.note}</p>}
              </div>
            </li>)}</ul>}
        </div>}
        {tickReport && <div className="rv-preview" data-testid="review-tick-results">
          <h3>Tick results</h3>
          {tickReport.results.length === 0 ? <p className="rv-muted">No pending verifications were processed.</p>
            : <ul className="rv-list">{tickReport.results.map(result => <li key={result.id}
              data-testid="review-tick-result" data-state={result.state}>
              <span className="rv-chip">{tickStateLabel(result.state)}</span>
              {["waiting_review_quorum", "waiting_independent_reviewer", "evidence_unavailable"].includes(result.state)
                && <span className="rv-mono"> {result.state}</span>}
              <span> {result.id}</span>
              {typeof result.eligible === "number" && typeof result.required === "number"
                && <span className="rv-muted"> / eligible {result.eligible} of {result.required} required</span>}
              {typeof result.votes === "number" && typeof result.required === "number"
                && <span className="rv-muted"> / votes {result.votes} of {result.required}</span>}
              {result.correction_ids && result.correction_ids.length > 0
                && <span className="rv-muted"> / correction ids: {result.correction_ids.join(", ")}</span>}
            </li>)}</ul>}
        </div>}
      </section>}
      {canOperate && <section className="rv-card rv-stats" data-testid="reviewer-stats" aria-label="Reviewer workload">
        <div className="rv-card-head">
          <h2>Reviewer workload</h2>
          <span className="rv-muted">Read-only counts from visible verifications. No ranking or score.</span>
        </div>
        {statsError && <div className="rv-alert" role="alert" data-testid="reviewer-stats-error">{statsError}</div>}
        {statsLoading && !stats && !statsError ? <p className="rv-empty">Loading reviewer stats...</p>
          : stats ? <>
            {stats.truncated && <p className="rv-warning" data-testid="reviewer-stats-truncated">
              Counts are truncated: only the most recent verifications were scanned.
            </p>}
            {stats.reviewers.length === 0 ? <p className="rv-empty">No reviewer assignments recorded.</p>
              : <div className="rv-tablewrap">
                <table className="rv-table">
                  <thead><tr>
                    <th>Reviewer</th><th>Assigned</th><th>Verified</th><th>Rejected</th>
                    <th>Needs corrections</th><th>Pending</th>
                  </tr></thead>
                  <tbody>{stats.reviewers.map(entry => <tr key={entry.agent_id} data-testid="reviewer-stats-row">
                    <td>{agentName(agents, entry.agent_id)}</td>
                    <td>{entry.assigned}</td>
                    <td>{entry.decisions.verified}</td>
                    <td>{entry.decisions.rejected}</td>
                    <td>{entry.decisions.needs_corrections}</td>
                    <td>{entry.decisions.pending}</td>
                  </tr>)}</tbody>
                </table>
              </div>}
          </> : !statsError ? <p className="rv-empty">No reviewer stats yet.</p> : null}
      </section>}
    </>}
  </section>;
}
