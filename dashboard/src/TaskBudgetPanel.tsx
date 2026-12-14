/**
 * Task budget burn-down panel.
 *
 * Reads the canonical `GET /budgets/{task_id}` surface once per selection. Four
 * outcomes are rendered distinctly, because they authorize different conclusions:
 *
 * - measured: a bar per governed dimension, with unsettled reservations drawn as a
 *   separate worst-case overlay rather than added to spend;
 * - no budget: stated plainly — the task is not governed, which is not "0% used";
 * - disabled: the server has the feature off, which is different from "none";
 * - unavailable: the read failed, so nothing is claimed about the task.
 *
 * Spend is what the ledger accounted. It is not a live meter and it is not evidence
 * that the agent will stop; the escalation marks shown are the ones the ledger
 * recorded, not projections.
 */
import React, {useEffect, useRef, useState} from "react";
import {Gauge, TriangleAlert} from "lucide-react";
import {api, ApiError} from "./api";
import {
  amount, budgetDimensions, classifyBudgetFailure, firedThreshold, holdsNote, percent,
  type BudgetRead, type BudgetStatus,
} from "./task-budget";
import "./task-budget.css";

export type TaskBudgetPanelProps = {
  project: string;
  taskId: string;
  /** Parent invalidation; a resync refetches, the panel polls nothing. */
  refreshVersion?: number;
  permissionKey?: string;
  onError?: (message: string) => void;
};

function asStatus(data: unknown): BudgetStatus | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  const budget = record.budget;
  if (!budget || typeof budget !== "object") return null;
  return record as unknown as BudgetStatus;
}

export function TaskBudgetPanel({project, taskId, refreshVersion = 0, permissionKey = "",
  onError}: TaskBudgetPanelProps) {
  const [read, setRead] = useState<BudgetRead | null>(null);
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const mounted = useRef(true);
  // Keep the often-inline callback out of the effect identity.
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const ticket = ++generation.current;
    setLoading(true);
    // A failed read must never leave the previous task's numbers on screen.
    setRead(null);
    void (async () => {
      try {
        const data = await api<unknown>(
          `projects/${encodeURIComponent(project)}/budgets/${encodeURIComponent(taskId)}`);
        if (!mounted.current || ticket !== generation.current) return;
        const status = asStatus(data);
        setRead(status ? {state: "measured", status} : {
          state: "unavailable", message: "The budget read did not include a budget."});
      } catch (cause) {
        if (!mounted.current || ticket !== generation.current) return;
        if (cause instanceof ApiError) {
          setRead(classifyBudgetFailure(cause.status, cause.code, cause.message));
          if (cause.status >= 500) onErrorRef.current?.(cause.message);
        } else {
          setRead({state: "unavailable", message: String(cause)});
        }
      } finally {
        if (mounted.current && ticket === generation.current) setLoading(false);
      }
    })();
  }, [project, taskId, refreshVersion, permissionKey]);

  const body = (() => {
    if (loading) return <p className="budget-note" role="status">Reading budget…</p>;
    if (!read) return <p className="budget-note" role="status">Reading budget…</p>;
    if (read.state === "none") {
      return <p className="budget-note" data-testid="budget-none">
        No budget is configured for this task. Spend is not being governed.</p>;
    }
    if (read.state === "disabled") {
      return <p className="budget-note" data-testid="budget-disabled">
        Task budgets are disabled on this server. Nothing here is measured.</p>;
    }
    if (read.state === "unavailable") {
      return <p className="budget-note budget-error" role="alert" data-testid="budget-unavailable">
        Budget unavailable: {read.message}</p>;
    }
    const status = read.status;
    const dimensions = budgetDimensions(status);
    const holds = holdsNote(status);
    const fired = firedThreshold(status);
    return <>
      <ul className="budget-bars" data-testid="budget-bars">
        {dimensions.map(dimension => {
          const burned = dimension.burn;
          const worst = burned.worstFraction === null ? 0
            : Math.min(1, Math.max(0, burned.worstFraction));
          const settled = burned.fraction === null ? 0 : Math.min(1, Math.max(0, burned.fraction));
          return <li key={dimension.id} data-dimension={dimension.id}
            data-exhausted={burned.exhausted ? "true" : "false"}
            data-governed={burned.fraction === null ? "false" : "true"}>
            <div className="budget-bar-head">
              <span>{dimension.label}</span>
              <span className="budget-bar-value">
                {amount(burned.spent, dimension.unit)}
                <span className="budget-bar-cap"> / {amount(burned.cap, dimension.unit)}</span>
                <span className="budget-bar-percent"> · {percent(burned)}</span>
              </span>
            </div>
            <div className="budget-track" role="img"
              aria-label={`${dimension.label}: ${percent(burned)} of ${amount(burned.cap, dimension.unit)} used`}>
              {/* Worst case (settled + unsettled holds) sits behind the settled bar. */}
              {worst > settled && <span className="budget-worst" style={{width: `${worst * 100}%`}}/>}
              <span className="budget-settled" style={{width: `${settled * 100}%`}}
                data-exhausted={burned.exhausted ? "true" : "false"}/>
            </div>
          </li>;
        })}
      </ul>
      <dl className="budget-facts">
        <div><dt>Model</dt><dd>{status.budget?.model_id}</dd></div>
        <div><dt>Counter</dt><dd>{status.budget?.counter}</dd></div>
        <div><dt>Output reserve</dt><dd>{amount(status.budget?.output_reserve ?? 0, "tokens")} tokens</dd></div>
      </dl>
      {holds && <p className="budget-note" data-testid="budget-holds">{holds} — reservations,
        not receipts.</p>}
      {fired !== null && <p className="budget-note budget-escalation" data-testid="budget-escalation">
        <TriangleAlert className="ui-icon" aria-hidden="true"/>
        Escalation recorded at {Math.round(fired * 100)}%.</p>}
      {status.vendor_overhead && status.vendor_overhead !== "not_observable"
        ? null
        : <p className="budget-note">Vendor overhead is not observable from here.</p>}
      <p className="budget-note">Spend is ledger-accounted history, not a live meter or a
        guarantee the agent will stop.</p>
    </>;
  })();

  return <section className="task-budget" data-testid="task-budget" data-task={taskId}
    aria-busy={loading} aria-label="Task budget burn-down">
    <h4><Gauge className="ui-icon" aria-hidden="true"/>Budget</h4>
    {body}
  </section>;
}
