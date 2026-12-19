/*
 * ContextDecisionPanel -- explicit, admin-visible explanation of how a context
 * assembly packet was selected and ranked.
 *
 * Contract:
 * - The panel never fires on typing or on mount. It only posts one bounded
 *   `context:assemble` request when the operator clicks "Explain context selection".
 * - Assembly reads and ranks only; it never starts work, claims tasks or mutates
 *   state. Decision rerank metadata is advisory evidence reported by the server.
 * - Nothing is fabricated: missing decision metadata renders an explicit baseline
 *   note, missing intent renders nothing beyond what the packet returned, and
 *   degradation flags/warnings are shown verbatim.
 * - A generation counter fences late responses across project, query, agent and
 *   unmount changes, and previous evidence is dropped when those inputs change.
 */
import React, {useEffect, useRef, useState} from "react";
import {api, ApiError} from "./api";
import {adviceErrorMessage} from "./DecisionAdvice";
import type {ExplorerAgent} from "./context-explorer";
import "./context-decision-panel.css";

export type ContextSelectionDecision = {
  strategy?: string;
  applied?: boolean;
  mode?: string;
  profile?: string;
  skipped?: string | null;
  evaluated?: number;
  reasons?: Record<string, string>;
};

export type ContextAssembleItem = {
  resource_id: string;
  kind: string;
  category?: string;
  rank?: number;
  decision_reason?: string | null;
};

export type ContextAssemblePacket = {
  items?: ContextAssembleItem[];
  omitted?: {count?: number; resource_ids?: string[]; reasons?: Record<string, number>} | null;
  selection?: {decision?: ContextSelectionDecision | null} | null;
  token_count?: number;
  token_budget?: number;
  token_budget_remaining?: number;
  truncated?: boolean;
  warnings?: string[];
};

/** Include list requested by the explanation panel (server validates the same literals). */
export const CONTEXT_DECISION_INCLUDE = [
  "tasks", "work_claims", "board", "memory", "artifacts", "graph",
] as const;

export const CONTEXT_DECISION_TOKEN_BUDGET = 2000;

/** One bounded request body for `POST /v1/context:assemble`. */
export function contextAssembleBody(project: string, agentId: string, query: string) {
  return {
    project_id: project,
    agent_selector: {agent_ids: [agentId]},
    query,
    token_budget: CONTEXT_DECISION_TOKEN_BUDGET,
    include: [...CONTEXT_DECISION_INCLUDE],
  };
}

export function contextDecisionErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "token_budget_too_small") {
      return "The context token budget is too small to assemble this packet.";
    }
    if (error.status === 503 || error.code === "token_counter_unstable") {
      return "Context assembly is temporarily unavailable.";
    }
    if (error.status === 403) {
      return "You do not have access to explain context selection for this workspace.";
    }
    return adviceErrorMessage(error);
  }
  return adviceErrorMessage(error);
}

function codeLabel(value: string): string {
  return value.replaceAll("_", " ");
}

function numberLabel(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "unknown";
}

function reasonFor(item: ContextAssembleItem, decision: ContextSelectionDecision | null): string | null {
  if (item.decision_reason) return item.decision_reason;
  const mapped = decision?.reasons?.[item.resource_id];
  return mapped ? mapped : null;
}

export function ContextDecisionPanel({project, query, agents, role}: {
  project: string;
  query: string;
  agents: ExplorerAgent[];
  role?: string;
}) {
  const [agentId, setAgentId] = useState(() => agents[0]?.id ?? "");
  const [packet, setPacket] = useState<ContextAssemblePacket | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    return () => { live.current = false; generation.current += 1; };
  }, []);

  // Keep the selection valid when the roster loads, changes or empties.
  const agentValid = agents.some(agent => agent.id === agentId);
  useEffect(() => {
    if (agents.length === 0) {
      if (agentId) setAgentId("");
    } else if (!agents.some(agent => agent.id === agentId)) {
      setAgentId(agents[0].id);
    }
  }, [agents, agentId]);

  const trimmed = query.trim();
  const selectedAgent = agents.some(agent => agent.id === agentId) ? agentId : "";

  // Input change fence: previous evidence belongs to the old project/query/agent.
  useEffect(() => {
    generation.current += 1;
    setPacket(null);
    setError("");
    setBusy(false);
  }, [project, trimmed, agentId]);

  async function explain() {
    if (busy || !trimmed || !selectedAgent) return;
    const ticket = ++generation.current;
    setBusy(true);
    setError("");
    setPacket(null);
    try {
      const result = await api<ContextAssemblePacket>("context:assemble", "POST",
        contextAssembleBody(project, selectedAgent, trimmed));
      if (!live.current || generation.current !== ticket) return;
      setPacket(result ?? null);
    } catch (cause) {
      if (!live.current || generation.current !== ticket) return;
      setError(contextDecisionErrorMessage(cause));
    } finally {
      if (live.current && generation.current === ticket) setBusy(false);
    }
  }

  const decision = packet?.selection?.decision ?? null;
  const items = packet?.items ?? [];
  const omitted = packet?.omitted ?? null;
  const omittedReasons = Object.entries(omitted?.reasons ?? {});
  const omittedIds = omitted?.resource_ids ?? [];
  const warnings = packet?.warnings ?? [];

  // Administrative decision surface: non-admin roles never see or call it even if a
  // caller mounts the component directly.
  if (role !== "admin") return null;

  return <section className="cdp-panel" data-testid="context-decision-panel"
    data-project={project} data-role={role ?? ""} aria-label="Context selection reasons">
    <h3 className="cdp-title">Context selection reasons</h3>
    <p className="cdp-note">Assemble authorized context to inspect selection reasons. This reads
      and ranks only; it does not start work or change state.</p>
    <div className="cdp-controls">
      <label className="cdp-field">Agent
        <select aria-label="Context assembly agent" value={selectedAgent}
          disabled={busy || agents.length === 0}
          onChange={event => setAgentId(event.target.value)}>
          {agents.map(agent => <option key={agent.id} value={agent.id}>
            {agent.display_name || agent.id}</option>)}
        </select>
      </label>
      <button type="button" className="cdp-run" disabled={busy || !trimmed || !selectedAgent}
        onClick={() => void explain()}>
        {busy ? "Assembling..." : "Explain context selection"}</button>
    </div>
    {error && <p className="cdp-error" role="alert" data-testid="context-decision-error">{error}</p>}
    {packet && <div className="cdp-result" data-testid="context-decision-result">
      {decision
        ? <div className="cdp-decision" data-testid="context-decision-meta"
            data-applied={decision.applied ? "true" : "false"}
            data-mode={decision.mode ?? ""}>
            <p className="cdp-line"><strong>Decision rerank</strong>{" "}
              <span className={"cdp-chip " + (decision.applied ? "cdp-chip--applied" : "cdp-chip--skipped")}>
                {decision.applied ? "applied" : "not applied"}</span></p>
            <p className="cdp-line">
              {"mode: "}{decision.mode ?? "unknown"}
              {" · profile: "}{decision.profile ?? "unknown"}
              {" · skipped: "}{decision.skipped ? codeLabel(decision.skipped) : "none"}
              {" · evaluated: "}{numberLabel(decision.evaluated)}
            </p>
            <p className="cdp-note">Decision rerank is advisory; mandatory/control items are never
              dropped and baseline order is kept on fallback or timeout.</p>
          </div>
        : <p className="cdp-note" data-testid="context-decision-baseline">No decision rerank
            metadata in this packet (context strategy off, shadow-only, or baseline).</p>}
      <p className="cdp-line" data-testid="context-decision-tokens">
        {"tokens "}{numberLabel(packet.token_count)}{" / "}{numberLabel(packet.token_budget)}
        {" (remaining "}{numberLabel(packet.token_budget_remaining)}{")"}
      </p>
      {packet.truncated && <p className="cdp-line cdp-warn" data-testid="context-decision-truncated">
        Packet is truncated at the configured budget or bounds.</p>}
      {warnings.length > 0 && <ul className="cdp-list cdp-warnings" data-testid="context-decision-warnings">
        {warnings.map((warning, index) => <li key={index}>{warning}</li>)}
      </ul>}
      <ol className="cdp-items" data-testid="context-decision-items">
        {items.map((item, index) => {
          const reason = reasonFor(item, decision);
          return <li key={item.resource_id + ":" + index} data-testid="context-decision-item"
            data-resource-id={item.resource_id} data-kind={item.kind}
            data-reason={reason ?? "baseline"}>
            <code>{item.resource_id}</code>
            {" · "}{item.kind}{item.category ? " / " + item.category : ""}
            {" · rank "}{item.rank == null ? "unknown" : numberLabel(item.rank)}
            {" · "}{reason ? codeLabel(reason) : "baseline"}
          </li>;
        })}
      </ol>
      {items.length === 0 && <p className="cdp-note" data-testid="context-decision-empty">
        The packet contains no items.</p>}
      <p className="cdp-line" data-testid="context-decision-omitted">
        {"omitted: "}{numberLabel(omitted?.count)}
        {omittedReasons.length > 0
          ? " (" + omittedReasons.map(([category, count]) => category + ": " + count).join(", ") + ")"
          : ""}
      </p>
      {omittedIds.length > 0 && <p className="cdp-note" data-testid="context-decision-omitted-ids">
        Omitted ids: {omittedIds.join(", ")}</p>}
    </div>}
  </section>;
}

export default ContextDecisionPanel;
