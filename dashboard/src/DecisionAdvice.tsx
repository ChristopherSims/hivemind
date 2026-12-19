import React, {useEffect, useRef, useState} from "react";
import {api, ApiError} from "./api";
import "./decision-advice.css";

export type AdviceTarget = {kind: string; id: string; revision: number};

export type AdviceResult = {
  id: string;
  strategy: string;
  mode: string;
  status: string;
  recommendation?: string | {agent_id: string; run_id: string} | null;
  baseline?: {agent_id: string; run_id: string} | null;
  actual?: {agent_id: string; run_id: string; outcome?: string} | null;
  confidence?: number | null;
  margin?: number;
  reason?: string;
  scores?: Record<string, number>;
  reasoning?: {runtime?: string; model?: string; review?: string};
  escalation?: {label: string; owner: string; request_action: string; note?: string};
  handoff?: {action: string; owner_kind: string; current_owner_agent_id?: string | null;
    progress_known: boolean; checkpoint_available: boolean; note?: string};
  profile?: string;
  model_revision?: string;
  latency_ms?: number;
};

export function adviceErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return error instanceof Error ? error.message : "Suggestion unavailable.";
  const code = error.code;
  if (code === "feature_disabled") return "Local decision models are disabled by server policy.";
  if (code === "strategy_disabled") return "This strategy is disabled in Decisions settings.";
  if (code === "decision_profile_unavailable" || code === "unsupported_strategy") {
    return "The selected decision profile is unavailable for this strategy.";
  }
  if (code === "revision_conflict" || error.status === 412) {
    return "The item changed before the suggestion could be recorded; refresh and try again.";
  }
  if (code === "insufficient_candidates") return "Not enough eligible candidates for a suggestion.";
  if (code === "no_recorded_blocker") return "No recorded blocker is available to classify.";
  if (code === "blocked_status_disabled") return "Blocker explanations are disabled on this server.";
  if (code === "routing_disabled") return "Capability routing is disabled on this server.";
  if (code === "invalid_decision_source") return "This item is not supported by the selected strategy.";
  if (code === "decision_pending") return "A previous evaluation is still running; wait and try again.";
  if (code === "decision_expired") return "A previous evaluation expired; try again.";
  if (error.status === 403) return "Administrator approval is required for decision suggestions.";
  if (error.status >= 500) return "Decision suggestion is temporarily unavailable.";
  return error.message || "Suggestion unavailable.";
}

export function choiceLabel(value?: AdviceResult["recommendation"]): string {
  if (value == null) return "None";
  if (typeof value === "string") return value.replaceAll("_", " ");
  return value.agent_id + " / " + value.run_id;
}

export function decisionSummary(result: AdviceResult): string {
  if (result.status === "recommended") return choiceLabel(result.recommendation);
  return result.reason ? result.status + " -- " + result.reason.replaceAll("_", " ") : result.status;
}

/**
 * Explicit, admin-triggered advisory evaluation for one canonical source.
 *
 * The model never mutates the source. Each click sends a bounded evaluation
 * request (no arbitrary prompts or URLs) and renders the recorded result. A
 * caller can pass renderResult to add an apply control that routes through an
 * existing revision-checked command.
 */
export function DecisionAdvice({project, strategy, source, other, label, onResult,
  renderResult, disabled = false, className = "", showDetails = true}: {
  project: string;
  strategy: string;
  source: AdviceTarget;
  other?: AdviceTarget;
  label?: string;
  onResult?: (result: AdviceResult) => void;
  renderResult?: (result: AdviceResult) => React.ReactNode;
  disabled?: boolean;
  className?: string;
  showDetails?: boolean;
}) {
  const [result, setResult] = useState<AdviceResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  const ticket = useRef(0);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; ticket.current += 1; };
  }, []);
  const key = JSON.stringify([project, strategy, source, other ?? null]);
  useEffect(() => {
    ticket.current += 1;
    setResult(null);
    setError("");
    setBusy(false);
  }, [key]);

  async function run() {
    if (busy || disabled) return;
    const current = ++ticket.current;
    setBusy(true);
    setError("");
    try {
      const body = other ? {strategy, source, other} : {strategy, source};
      const row = await api<AdviceResult>(
        "projects/" + encodeURIComponent(project) + "/decisions:evaluate", "POST", body);
      if (!live.current || current !== ticket.current) return;
      setResult(row);
      onResult?.(row);
    } catch (cause) {
      if (!live.current || current !== ticket.current) return;
      setError(adviceErrorMessage(cause));
    } finally {
      if (live.current && current === ticket.current) setBusy(false);
    }
  }

  const buttonText = label ?? ("Suggest " + strategy.replaceAll("_", " "));
  return <div className={"da-advice " + className} data-strategy={strategy}>
    <button type="button" className="da-run" disabled={busy || disabled}
      onClick={() => void run()}>{busy ? "Asking local model..." : buttonText}</button>
    {error && <p className="da-error" role="alert">{error}</p>}
    {result && (renderResult ? renderResult(result) : showDetails && <div className="da-result"
      data-status={result.status} data-strategy={result.strategy}>
      <p className="da-line"><strong>{result.strategy.replaceAll("_", " ")}</strong>{" "}
        <span className={"da-chip da-chip--" + result.status}>{result.status.replaceAll("_", " ")}</span>
        {" "}Advisory model suggestion, not execution evidence.</p>
      <p className="da-line">Suggestion: <strong>{decisionSummary(result)}</strong>
        {result.confidence == null ? " · confidence unknown" : " · confidence " + Math.round(result.confidence * 100) + "%"}</p>
      {result.margin != null && <p className="da-line">Winning margin {(result.margin * 100).toFixed(1)} points</p>}
      {result.reason && <p className="da-line">Reason: {result.reason.replaceAll("_", " ")}</p>}
      {result.reasoning && <p className="da-line">Reasoning route:{" "}
        {result.reasoning.review ?? ((result.reasoning.runtime ?? "unknown") + " / " + (result.reasoning.model ?? "unknown"))}</p>}
      {result.escalation && <p className="da-line">Escalation draft: {result.escalation.label.replaceAll("_", " ")}
        {" -> "}{result.escalation.owner.replaceAll("_", " ")}{" · "}{result.escalation.request_action.replaceAll("_", " ")}</p>}
      {result.handoff && <p className="da-line">Handoff hint: {result.handoff.action.replaceAll("_", " ")}
        {" · "}owner {result.handoff.owner_kind.replaceAll("_", " ")}
        {" · progress "}{result.handoff.progress_known ? "reported" : "unknown"}
        {" · checkpoint "}{result.handoff.checkpoint_available ? "available" : "unavailable"}</p>}
      {result.escalation?.note && <p className="da-note">{result.escalation.note}</p>}
      {result.handoff?.note && <p className="da-note">{result.handoff.note}</p>}
    </div>)}
  </div>;
}
