/**
 * Goal plan proposal tools: admin-only decomposition advice, approved plan
 * provider proposal, and apply through the existing goal revision path.
 *
 * Model/provider output is untrusted evidence: the classification is advisory
 * and creates nothing; a proposal records a durable intent only; applying is an
 * explicit operator action that re-reads the current goal revision/epoch and
 * routes through the canonical revision endpoint. The server validates the plan.
 */
import React, {useCallback, useEffect, useRef, useState} from "react";
import {api, ApiError} from "./api";
import {DecisionAdvice, type AdviceResult} from "./DecisionAdvice";
import "./goal-decision-tools.css";

export type GoalPlanGoal = {
  id: string;
  title?: string | null;
  revision?: number | null;
  epoch?: number | null;
  statement?: string | null;
};

type ProposedStep = {
  key?: unknown;
  title?: unknown;
  description?: unknown;
  depends_on?: unknown;
  required_capabilities?: unknown;
  priority?: unknown;
  scope_ids?: unknown;
};

type Proposal = {intentId: string; steps: ProposedStep[]};

type FetchedGoal = {revision: number | null; epoch: number | null};

function text(value: unknown, fallback = ""): string {
  if (value == null) return fallback;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(item => text(item)).filter(item => item.length > 0);
}

function pickNumber(...values: unknown[]): number | null {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return null;
}

/** Accept either the goal view `{id, goal: {revision, epoch}}` or a flat row. */
function freshGoal(data: unknown): FetchedGoal {
  const outer = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const inner = (outer.goal && typeof outer.goal === "object"
    ? outer.goal : {}) as Record<string, unknown>;
  return {
    revision: pickNumber(inner.revision, outer.revision),
    epoch: pickNumber(inner.epoch, outer.epoch),
  };
}

function proposeError(cause: unknown): string {
  if (!(cause instanceof ApiError)) return "Could not propose a plan. Try again.";
  const code = cause.code ?? "";
  if (code === "plan_provider_unavailable") {
    return "No approved plan provider is configured on this server.";
  }
  if (code === "plan_provider_invalid") return "The plan provider returned an invalid proposal.";
  if (code === "plan_intent_held") {
    return "A previous proposal is still held on this server; it is never re-run automatically.";
  }
  if (code === "plan_intent_source_changed") {
    return "The goal changed while the plan was being proposed. No proposal was recorded; try again.";
  }
  if (code === "goal_step_limit_exceeded" || code === "invalid_plan_steps"
    || code === "goal_scope_exceeded") {
    return cause.message || "The proposed plan was rejected by validation.";
  }
  if (cause.status === 403) return "Administrator approval is required to propose plans.";
  if (cause.status >= 500) return "Plan proposal is temporarily unavailable.";
  return cause.message || "Could not propose a plan.";
}

function applyError(cause: unknown): string {
  if (!(cause instanceof ApiError)) return "Could not apply the proposal. Try again.";
  const code = cause.code ?? "";
  if (code === "stale_goal_epoch") {
    return "The goal epoch changed before the plan could be applied. The proposal was kept; reload and review before retrying.";
  }
  if (code === "revision_conflict" || cause.status === 412) {
    return "The goal changed before the plan could be applied. The proposal was kept; reload and review before retrying.";
  }
  if (code === "plan_intent_consumed") {
    return "This proposal was already applied. Reload the goal to see the current plan.";
  }
  if (code === "plan_intent_not_ready") return "This proposal is not ready to apply.";
  if (code === "plan_intent_mismatch") {
    return "The stored proposal no longer matches its digest; propose a fresh plan.";
  }
  if (code === "goal_scope_exceeded") {
    return "The proposed plan uses scopes outside the goal's declared scope.";
  }
  if (code === "goal_already_complete") return "The goal has no remaining tasks to revise.";
  if (cause.status === 409) {
    // `:revise` reports a canonical hold as 409 with `revised: false` and a hold
    // object in the envelope data; the dashboard API helper surfaces only the
    // status (and no server error message) for that shape.
    const serverMessage = cause.message && !/^\d+:\s*Request failed$/.test(cause.message)
      ? cause.message : "";
    return serverMessage
      || "The goal is held (unknown in-flight work blocks revisions). The proposal was kept for explicit retry.";
  }
  if (cause.status === 422) return cause.message || "The proposed plan was rejected by validation.";
  if (cause.status === 403) return "Administrator approval is required to apply plans.";
  if (cause.status >= 500) return "Applying the plan is temporarily unavailable.";
  return cause.message || "Could not apply the proposal.";
}

export type GoalPlanProposalProps = {
  project: string;
  goal: GoalPlanGoal;
  role: string;
  onChanged?: () => void;
};

export function GoalPlanProposal({project, goal, role, onChanged}: GoalPlanProposalProps) {
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [fetched, setFetched] = useState<FetchedGoal | null>(null);
  const [busy, setBusy] = useState<"propose" | "apply" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const live = useRef(true);
  const busyRef = useRef(false);
  const ticketRef = useRef(0);
  const lastScope = useRef("");
  const keepNotice = useRef(false);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  const scopeKey = JSON.stringify([project, goal.id]);
  const revisionKey = JSON.stringify([project, goal.id, goal.revision ?? null, goal.epoch ?? null]);
  const baseRevision = goal.revision ?? null;
  const adviceRevision = baseRevision ?? fetched?.revision ?? null;

  // Goal id, revision, epoch or project changes invalidate the draft and any in-flight reply.
  useEffect(() => {
    const scopeChanged = lastScope.current !== scopeKey;
    lastScope.current = scopeKey;
    ticketRef.current += 1;
    busyRef.current = false;
    setBusy(null);
    setProposal(null);
    setError("");
    if (scopeChanged || !keepNotice.current) setNotice("");
    keepNotice.current = false;
    setFetched(null);
  }, [scopeKey, revisionKey]);

  // Only needed when the board row did not carry a revision for the advice source.
  useEffect(() => {
    if (role !== "admin" || baseRevision != null) return;
    const ticket = ticketRef.current;
    let cancelled = false;
    void (async () => {
      try {
        const view = await api<unknown>("goals/" + encodeURIComponent(goal.id), "GET");
        if (cancelled || !live.current || ticket !== ticketRef.current) return;
        setFetched(freshGoal(view));
      } catch {
        // Classification stays unavailable until a revision is known; no mutation.
      }
    })();
    return () => { cancelled = true; };
  }, [role, project, goal.id, baseRevision]);

  const propose = useCallback(async () => {
    if (busyRef.current) return;
    const ticket = ticketRef.current;
    busyRef.current = true;
    setBusy("propose");
    setError("");
    setNotice("");
    try {
      const data = await api<{intent?: {id?: unknown} | null; steps?: unknown}>(
        "goals/" + encodeURIComponent(goal.id) + ":propose", "POST", {limit: 12});
      if (!live.current || ticket !== ticketRef.current) return;
      const intentId = text(data?.intent?.id);
      const steps = Array.isArray(data?.steps) ? data.steps as ProposedStep[] : [];
      if (!intentId) {
        setProposal(null);
        setError("The server did not return a proposal intent; no plan was recorded.");
        return;
      }
      setProposal({intentId, steps});
    } catch (cause) {
      if (!live.current || ticket !== ticketRef.current) return;
      setError(proposeError(cause));
    } finally {
      busyRef.current = false;
      if (live.current && ticket === ticketRef.current) setBusy(null);
    }
  }, [goal.id]);

  const apply = useCallback(async () => {
    if (!proposal || busyRef.current) return;
    const ticket = ticketRef.current;
    busyRef.current = true;
    setBusy("apply");
    setError("");
    setNotice("");
    try {
      // Always re-read the current revision/epoch: the board row may be stale.
      const view = await api<unknown>("goals/" + encodeURIComponent(goal.id), "GET");
      if (!live.current || ticket !== ticketRef.current) return;
      const current = freshGoal(view);
      if (current.revision == null) {
        setError("The server did not return the current goal revision; reload the goal and try again.");
        return;
      }
      const body: Record<string, unknown> = {
        expected_revision: current.revision,
        reason: "Apply proposed decomposition plan",
        intent_id: proposal.intentId,
      };
      if (current.epoch != null) body.expected_epoch = current.epoch;
      const result = await api<{revised?: unknown} | null>(
        "goals/" + encodeURIComponent(goal.id) + ":revise", "POST", body);
      if (!live.current || ticket !== ticketRef.current) return;
      if (result && result.revised === false) {
        setError("The goal is held; the plan was not applied. The proposal was kept for explicit retry.");
        return;
      }
      keepNotice.current = true;
      setProposal(null);
      setNotice("Plan applied.");
      onChangedRef.current?.();
    } catch (cause) {
      if (!live.current || ticket !== ticketRef.current) return;
      // Preserve the proposal for an explicit retry; never auto-retry a changed revision.
      setError(applyError(cause));
    } finally {
      busyRef.current = false;
      if (live.current && ticket === ticketRef.current) setBusy(null);
    }
  }, [goal.id, proposal]);

  if (role !== "admin") return null;

  const renderClassification = (result: AdviceResult) => {
    const recommendation = typeof result.recommendation === "string"
      ? result.recommendation : null;
    const statusLabel = result.status.replaceAll("_", " ");
    const confidence = result.confidence == null
      ? "unknown" : Math.round(result.confidence * 100) + "%";
    const reason = result.reason ? result.reason.replaceAll("_", " ") : "";
    return <div className="gdp-advice-result" data-testid="goal-decomposition-result"
      data-status={result.status} data-recommendation={recommendation ?? ""}>
      {result.status === "recommended"
        ? <p className="gdp-line">Recommendation:{" "}
            <strong>{recommendation ?? "unknown"}</strong>{" "}
            <span className={"gdp-chip gdp-chip--" + (recommendation ?? "unknown")}>
              {recommendation ?? "unknown"}</span></p>
        : <p className="gdp-line">Status: <strong>{statusLabel}</strong>
            {reason && <> · Reason: {reason}</>}</p>}
      <p className="gdp-line">Status: {statusLabel} · Confidence: {confidence}
        {reason && <> · Reason: {reason}</>}</p>
      <p className="gdp-note">Advisory classification only: no plan or task was created.</p>
    </div>;
  };

  return <section className="gdp" data-testid="goal-plan-tools" data-project={project}
    data-goal={goal.id} aria-label="Goal plan tools">
    <div className="gdp-block" data-testid="goal-decomposition-advice">
      <h4 className="gdp-heading">Decomposition advice</h4>
      {adviceRevision != null
        ? <DecisionAdvice project={project} strategy="decomposition"
            source={{kind: "goal", id: goal.id, revision: adviceRevision}}
            label="Suggest decomposition" renderResult={renderClassification}/>
        : <p className="gdp-note">The current goal revision is not known yet; reload the goal to classify decomposition.</p>}
    </div>

    <div className="gdp-block">
      <h4 className="gdp-heading">Plan proposal</h4>
      <p className="gdp-note">Ask the approved plan provider for a draft plan. Proposing records a durable
        intent only; no plan or task is created until you apply it.</p>
      <button type="button" className="gdp-button" data-testid="goal-propose-plan"
        disabled={busy !== null} onClick={() => void propose()}>
        {busy === "propose" ? "Proposing..." : "Propose plan"}</button>

      {proposal && <div className="gdp-preview" data-testid="goal-plan-preview">
        <p className="gdp-note">Proposed plan -- not applied yet. Apply creates the plan through the
          existing goal revision path.</p>
        {proposal.steps.length === 0
          ? <p className="gdp-note">The proposal contains no steps.</p>
          : <ol className="gdp-steps">
              {proposal.steps.map((step, index) => {
                const key = text(step.key, "step-" + (index + 1));
                const dependsOn = stringList(step.depends_on);
                const capabilities = stringList(step.required_capabilities);
                const scopes = stringList(step.scope_ids);
                const description = text(step.description);
                return <li key={key + ":" + index} className="gdp-step" data-key={key}>
                  <p className="gdp-step-head">
                    <span className="gdp-step-key">{key}</span>
                    <strong className="gdp-step-title">{text(step.title, "Untitled step")}</strong>
                  </p>
                  {description && <p className="gdp-line">{description}</p>}
                  <dl className="gdp-meta">
                    <div><dt>Depends on</dt>
                      <dd>{dependsOn.length ? dependsOn.join(", ") : "none"}</dd></div>
                    <div><dt>Capabilities</dt>
                      <dd>{capabilities.length ? capabilities.join(", ") : "none"}</dd></div>
                    <div><dt>Priority</dt>
                      <dd>{text(step.priority, "default")}</dd></div>
                    <div><dt>Scopes</dt>
                      <dd>{scopes.length ? scopes.join(", ") : "none"}</dd></div>
                  </dl>
                </li>;
              })}
            </ol>}
        <button type="button" className="gdp-button gdp-apply" data-testid="goal-apply-plan"
          disabled={busy !== null} onClick={() => void apply()}>
          {busy === "apply" ? "Applying..." : "Apply proposed plan"}</button>
      </div>}
    </div>

    {error && <p className="gdp-error" role="alert" data-testid="goal-plan-error">{error}</p>}
    {notice && <p className="gdp-notice" role="status" data-testid="goal-plan-notice">{notice}</p>}
  </section>;
}
