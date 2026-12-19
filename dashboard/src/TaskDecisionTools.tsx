import React, {useEffect, useRef, useState} from "react";
import {api, ApiError} from "./api";
import {DecisionAdvice, decisionSummary, type AdviceResult} from "./DecisionAdvice";
import {DuplicateFinder} from "./DuplicateFinder";
import {REQUEST_NOTE_MAX} from "./task-run-workspace";
import "./task-decision-tools.css";

export type TaskDecisionTask = {
  id: string;
  title: string;
  revision: number;
  status: string;
  blocked?: {
    readiness: string;
    blocker_count?: number;
    blockers?: {code?: string; message?: string}[];
  } | null;
  execution?: {agent_id?: string | null; progress?: number | null; checkpoint?: unknown} | null;
};

export type TaskDecisionAgent = {id: string; display_name: string};

type TriageReviewer = {principal_id?: string; agent_id?: string; display_name?: string};
type TriageAdvice = {
  profile?: string;
  mode?: string;
  status?: string;
  recommendation?: string | null;
  confidence?: number | null;
  reason?: string | null;
  unavailable?: boolean;
};
type TriageItem = {
  verification_id?: string;
  task_id?: string;
  title?: string;
  status?: string;
  producer_agent_id?: string;
  assigned_reviewer_agent_id?: string | null;
  eligible_reviewers?: TriageReviewer[];
  required_checks?: string[];
  triage?: TriageAdvice | null;
  evidence_available?: boolean;
  test_evidence?: {name?: string; outcome?: string}[];
  note?: string | null;
};
type TriagePolicy = {
  enabled?: boolean;
  required_checks?: string[];
  reviewer_pool_size?: number;
  independent_review_required?: boolean;
  self_review_excluded?: boolean;
};
type TriagePreview = {policy?: TriagePolicy; items?: TriageItem[]; note?: string | null};

const HANDOFF_ACTIONS = new Set(["delegate", "nexus", "human", "defer"]);
const REVIEW_PREVIEW_NOTE = "Preview only: no reviewer assigned, no check run, no decision recorded.";
const COMPLEXITY_NOTE = "Suggestion only; no worker was provisioned and no budget changed.";

function label(value?: string | null): string {
  return value ? value.replaceAll("_", " ") : "";
}

function confidencePercent(confidence?: number | null): string {
  if (confidence == null || !Number.isFinite(confidence)) return "unknown";
  return Math.round(confidence * 100) + "%";
}

function agentLabel(agents: TaskDecisionAgent[] | undefined, id?: string | null): string | null {
  if (!id) return null;
  return agents?.find(agent => agent.id === id)?.display_name ?? id;
}

function triageErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return error instanceof Error ? error.message : "Review triage preview is unavailable.";
  }
  if (error.code === "review_automation_disabled") return "Review automation is disabled on this server.";
  if (error.code === "review_operator_required" || error.status === 403) {
    return "Review triage is limited to operators and administrators.";
  }
  if (error.status === 401) return "Sign in again to preview review triage.";
  if (error.status === 404) return "Review triage preview is not available on this server.";
  if (error.status >= 500) return "Review triage preview is temporarily unavailable.";
  return error.message || "Review triage preview is unavailable.";
}

function ComplexityResult({result}: {result: AdviceResult}) {
  const reasoning = result.reasoning;
  const route = reasoning?.review
    ?? ((reasoning?.runtime ?? "unknown") + " / " + (reasoning?.model ?? "unknown"));
  return <div className="tdt-result" data-testid="tdt-complexity-result"
    data-status={result.status}>
    <p className="tdt-line"><strong>{decisionSummary(result)}</strong>{" "}
      <span className={"da-chip da-chip--" + result.status}>{label(result.status)}</span></p>
    <p className="tdt-line">Confidence: {confidencePercent(result.confidence)}
      {result.reason ? " · reason " + label(result.reason) : ""}</p>
    <p className="tdt-line">Reasoning route:{" "}
      <span data-testid="tdt-reasoning-route">{route}</span></p>
    <p className="tdt-note">{COMPLEXITY_NOTE}</p>
  </div>;
}

function BlockerResult({result, onUse, canRequestHelp = true}: {
  result: AdviceResult;
  onUse?: (action: string, note: string) => void;
  canRequestHelp?: boolean;
}) {
  const escalation = result.escalation;
  const escalationLabel = escalation ? (label(escalation.label) || "unclassified") : "";
  const draft = escalation
    ? ("Model-classified blocker: " + escalationLabel +
      ". Review and choose an authorized owner before requesting help.").slice(0, REQUEST_NOTE_MAX)
    : "";
  return <div className="tdt-result" data-testid="tdt-blocker-result">
    {escalation
      ? <>
          <p className="tdt-line">Escalation draft: <strong>{escalationLabel}</strong></p>
          <p className="tdt-line">Owner: {label(escalation.owner) || "unknown"}</p>
          <p className="tdt-line">Request action: <code>{escalation.request_action}</code></p>
          {escalation.note && <p className="tdt-note">{escalation.note}</p>}
        </>
      : <p className="tdt-line">No escalation draft was returned. Nothing was classified.</p>}
    {escalation && canRequestHelp && onUse && <div className="tdt-actions">
      <button type="button" data-testid="tdt-use-blocker-draft"
        onClick={() => onUse(escalation.request_action, draft)}>
        Use draft in Request help
      </button>
    </div>}
    {escalation && !canRequestHelp && <p className="tdt-note" data-testid="tdt-request-unavailable">
      Request help is not available for this task state or policy.</p>}
    {escalation && canRequestHelp && <p className="tdt-note">
      The draft prefills the request form for review; nothing is filed until you click File request.
    </p>}
  </div>;
}

function HandoffResult({result, agents, onOpenHandoff, canHandoff = true}: {
  result: AdviceResult;
  agents?: TaskDecisionAgent[];
  onOpenHandoff?: () => void;
  canHandoff?: boolean;
}) {
  const handoff = result.handoff;
  const ownerId = handoff?.current_owner_agent_id ?? null;
  const ownerName = ownerId ? (agentLabel(agents, ownerId) ?? ownerId) : "unknown";
  const actionable = Boolean(handoff && HANDOFF_ACTIONS.has(handoff.action));
  return <div className="tdt-result" data-testid="tdt-handoff-result">
    {handoff
      ? <>
          <p className="tdt-line">Handoff action: <strong>{label(handoff.action) || "unknown"}</strong></p>
          <p className="tdt-line">Owner kind: {label(handoff.owner_kind) || "unknown"}</p>
          <p className="tdt-line">Current owner:{" "}
            <span data-testid="tdt-handoff-owner">{ownerName}</span></p>
          <p className="tdt-line">Progress: {handoff.progress_known ? "reported" : "unknown"}
            {" · "}Checkpoint: {handoff.checkpoint_available ? "available" : "unavailable"}</p>
          {handoff.note && <p className="tdt-note">{handoff.note}</p>}
        </>
      : <p className="tdt-line">No handoff hint was returned.</p>}
    {handoff && onOpenHandoff && actionable && canHandoff && <div className="tdt-actions">
      <button type="button" data-testid="tdt-open-handoff" onClick={onOpenHandoff}>
        Open handoff...
      </button>
    </div>}
    {handoff && actionable && !canHandoff && <p className="tdt-note" data-testid="tdt-handoff-unavailable">
      The handoff dialog is not available for this task state.</p>}
    <p className="tdt-note">
      Suggestion only. The operator handoff dialog stays revision-fenced and is the only way to hand off.
    </p>
  </div>;
}

function ReviewTriageSection({project, task, agents}: {
  project: string;
  task: TaskDecisionTask;
  agents?: TaskDecisionAgent[];
}) {
  const [data, setData] = useState<TriagePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const live = useRef(true);
  const ticket = useRef(0);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  // A different task or revision is a different preview; drop old items and
  // invalidate any in-flight response so it can never land on the new task.
  useEffect(() => {
    ticket.current += 1;
    setData(null);
    setError("");
    setBusy(false);
  }, [project, task.id, task.revision]);

  async function run() {
    if (busy) return;
    const current = ++ticket.current;
    setBusy(true);
    setError("");
    try {
      const result = await api<TriagePreview>("review-automation:preview", "POST",
        {project_id: project, task_id: task.id, limit: 8});
      if (!live.current || current !== ticket.current) return;
      setData(result ?? {});
    } catch (cause) {
      if (!live.current || current !== ticket.current) return;
      setError(triageErrorMessage(cause));
    } finally {
      if (live.current && current === ticket.current) setBusy(false);
    }
  }

  const policy = data?.policy;
  const items = data?.items ?? [];
  const checks = policy?.required_checks ?? [];

  return <section className="tdt-section" data-testid="review-triage">
    <h5>Review triage</h5>
    <p className="tdt-note">
      Preview only. Nothing is assigned or decided from this view.
    </p>
    <div className="tdt-actions">
      <button type="button" data-testid="review-triage-run" disabled={busy}
        onClick={() => void run()}>
        {busy ? "Loading review triage..." : "Review triage"}
      </button>
    </div>
    {error && <p className="tdt-error" role="alert" data-testid="review-triage-error">{error}</p>}
    {data && <div className="tdt-policy" data-testid="review-triage-preview">
      {policy && <p className="tdt-line" data-testid="review-triage-policy">
        Review automation: {policy.enabled ? "enabled" : "disabled"}
        {" · "}Required checks: {checks.length > 0 ? checks.join(", ") : "none declared"}
        {" · "}Reviewer pool: {policy.reviewer_pool_size == null ? "unknown" : policy.reviewer_pool_size}
        {" · "}Independent review required: {policy.independent_review_required ? "yes" : "no"}
        {" · "}Self review excluded: {policy.self_review_excluded ? "yes" : "no"}
      </p>}
      {items.length === 0
        ? <p className="tdt-line">No pending review items were found for this task.</p>
        : <ul className="tdt-list">
            {items.map((item, index) => {
              const reviewers = item.eligible_reviewers ?? [];
              const tests = item.test_evidence ?? [];
              const producer = item.producer_agent_id
                ? (agentLabel(agents, item.producer_agent_id) ?? item.producer_agent_id)
                : "unknown";
              const assigned = item.assigned_reviewer_agent_id
                ? (agentLabel(agents, item.assigned_reviewer_agent_id)
                  ?? item.assigned_reviewer_agent_id)
                : null;
              const triage = item.triage ?? null;
              const unavailable = Boolean(triage && triage.unavailable);
              const scored = triage && !unavailable ? triage : null;
              return <li className="tdt-item" key={item.verification_id ?? ("item-" + index)}
                data-testid="review-triage-item"
                data-verification-id={item.verification_id ?? ""}>
                <p><strong>{item.title ?? item.task_id ?? "Review item"}</strong>{" · "}
                  <span className="tdt-chip">{label(item.status) || "unknown"}</span></p>
                <p className="tdt-line" data-testid="review-triage-reviewers">
                  Eligible reviewers: {reviewers.length > 0
                    ? reviewers.map(reviewer =>
                        reviewer.display_name ?? reviewer.agent_id ?? "unknown").join(", ")
                    : "none"}
                </p>
                <p className="tdt-line">
                  {policy?.self_review_excluded === false
                    ? "Producer: " + producer
                    : "Producer " + producer + " is excluded from reviewing this item."}
                </p>
                {assigned && <p className="tdt-line">Assigned reviewer: {assigned}</p>}
                {unavailable
                  ? <p className="tdt-line" data-testid="review-triage-advice">
                      Model triage unavailable: {(triage?.reason && label(triage.reason)) || "unknown reason"}
                    </p>
                  : scored
                    ? <p className="tdt-line" data-testid="review-triage-advice">
                        Triage: {label(scored.status) || "unknown"}
                        {" · "}Recommendation: {label(scored.recommendation) || "none"}
                        {" · "}Confidence: {confidencePercent(scored.confidence)}
                        {scored.reason ? " · " + label(scored.reason) : ""}
                        {(scored.profile || scored.mode)
                          ? " · " + [scored.profile, scored.mode].filter(Boolean).join(" / ")
                          : ""}
                      </p>
                    : <p className="tdt-line" data-testid="review-triage-advice">
                        No model triage was recorded for this item.
                      </p>}
                <p className="tdt-line" data-testid="review-triage-evidence">
                  Evidence: {item.evidence_available ? "available" : "unavailable"}
                  {" · "}{tests.length > 0
                    ? "Tests: " + tests.map(test =>
                        (test.name ?? "check") + ": " + (test.outcome ?? "unknown")).join(", ")
                    : "No test evidence recorded"}
                </p>
                {item.note && <p className="tdt-note">{item.note}</p>}
              </li>;
            })}
          </ul>}
      {data.note && <p className="tdt-note" data-testid="review-triage-server-note">{data.note}</p>}
      <p className="tdt-note" data-testid="review-triage-note">{REVIEW_PREVIEW_NOTE}</p>
    </div>}
  </section>;
}

/**
 * Decision tools for one task inside the task/run workspace detail pane.
 *
 * Every control is explicit and advisory: suggestions come from the local
 * model only when clicked, they never mutate the task, and the one apply path
 * (the blocker draft) only prefills the existing revision-fenced request form.
 * Decision sections render for administrators; the review triage preview is
 * available to operators and administrators; other roles get nothing.
 */
export function TaskDecisionTools({project, role, task, agents, onUseBlockerDraft,
  onOpenHandoff, onRefresh, canRequestHelp = true, canHandoff = true}: {
  project: string;
  role: string;
  task: TaskDecisionTask;
  agents?: TaskDecisionAgent[];
  onUseBlockerDraft?: (action: string, note: string) => void;
  onOpenHandoff?: () => void;
  onRefresh?: () => void;
  canRequestHelp?: boolean;
  canHandoff?: boolean;
}) {
  if (role !== "admin" && role !== "human") return null;
  const showDecisionTools = role === "admin";
  const source = {kind: "task", id: task.id, revision: task.revision};
  const blocked = task.blocked ?? null;
  const blockerActive = Boolean(blocked &&
    (blocked.readiness === "blocked" || (blocked.blocker_count ?? 0) > 0));

  return <section className="tdt" data-testid="task-decision-tools" data-role={role}>
    <h4>Decision tools</h4>
    <p className="tdt-note">
      Advisory model suggestions and previews only. Nothing here changes the task,
      provisions a worker, assigns a reviewer or records a decision on your behalf.
    </p>
    {showDecisionTools && <>
      <section className="tdt-section" data-testid="tdt-complexity">
        <h5>Reasoning complexity</h5>
        <DecisionAdvice project={project} strategy="complexity" source={source}
          label="Suggest reasoning runtime"
          renderResult={result => <ComplexityResult result={result}/>}/>
      </section>

      {blockerActive && <section className="tdt-section" data-testid="tdt-blocker">
        <h5>Blocker classification</h5>
        <DecisionAdvice project={project} strategy="blocker" source={source} label="Classify blocker"
          renderResult={result => <BlockerResult result={result} onUse={onUseBlockerDraft}
            canRequestHelp={canRequestHelp}/>}/>
      </section>}

      <section className="tdt-section" data-testid="tdt-handoff">
        <h5>Handoff suggestion</h5>
        <DecisionAdvice project={project} strategy="handoff" source={source} label="Suggest handoff"
          renderResult={result => <HandoffResult result={result} agents={agents}
            onOpenHandoff={onOpenHandoff} canHandoff={canHandoff}/>}/>
      </section>

      <section className="tdt-section" data-testid="tdt-duplicates">
        <h5>Duplicates</h5>
        <DuplicateFinder project={project} source={source} onAssociated={onRefresh}/>
      </section>
    </>}

    <ReviewTriageSection project={project} task={task} agents={agents}/>
  </section>;
}
