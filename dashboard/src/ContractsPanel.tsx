import {useEffect, useRef, useState} from "react";

import {ApiError, api} from "./api";
import {
  ContractView,
  GateVerdict,
  contractCounts,
  contractListNote,
  contractStatusLabel,
  contractStatusNote,
  contractsUnavailable,
  gateDiagnosticNote,
  gateSummary,
  outputBound,
  outputLabel,
} from "./contracts";
import "./contracts.css";

/** The server's own cap on a contract listing; the panel says so when it is hit. */
const CONTRACT_CAP = 200;

type PanelState =
  | {kind: "loading"}
  | {kind: "disabled"}
  | {kind: "failed"; message: string}
  | {kind: "ready"; contracts: ContractView[]};

type GateState = {kind: "checking"} | {kind: "verdict"; verdict: GateVerdict}
  | {kind: "failed"; message: string};

/**
 * Read-only artifact-contract surface for one task.
 *
 * Contract lifecycle (create/revise/revoke) and submission are deliberately not
 * here yet: each is a governed mutation with its own frozen-intent rules, and a
 * half-built write path is worse than none. What this shows is the promise a task
 * made (its contracts) and, on request, whether that promise is holding for one
 * dependency.
 *
 * Gate verdicts are fetched lazily per dependency. Rendering every dependency's
 * verdict up front would be an N+1 read under one lock for a panel that mostly sits
 * idle -- and the constraint is that a panel over an existing list earns its
 * requests, not that it takes them eagerly.
 */
export function ContractsPanel({project, taskId, dependencies, onError}: {
  project: string;
  taskId: string | null;
  dependencies: {id: string; title: string}[];
  onError?: (message: string) => void;
}) {
  const [state, setState] = useState<PanelState>({kind: "loading"});
  const [gates, setGates] = useState<Record<string, GateState>>({});
  const onErrorRef = useRef(onError);
  useEffect(() => { onErrorRef.current = onError; }, [onError]);

  useEffect(() => {
    if (!taskId) return;
    let live = true;
    const controller = new AbortController();
    setState({kind: "loading"});
    setGates({});
    const query = `projects/${encodeURIComponent(project)}/artifact-contracts`
      + `?task_id=${encodeURIComponent(taskId)}`;
    api<ContractView[]>(query, "GET", undefined, undefined, undefined,
      {signal: controller.signal})
      .then(rows => {
        if (!live) return;
        setState({kind: "ready", contracts: Array.isArray(rows) ? rows : []});
      })
      .catch((cause: unknown) => {
        if (!live || (cause instanceof DOMException && cause.name === "AbortError")) return;
        if (contractsUnavailable(cause as ApiError)) { setState({kind: "disabled"}); return; }
        const message = cause instanceof ApiError
          ? `Contracts could not be read (${cause.status}${cause.code ? ` ${cause.code}` : ""}).`
          : "Contracts could not be read.";
        setState({kind: "failed", message});
        onErrorRef.current?.(message);
      });
    return () => { live = false; controller.abort(); };
  }, [project, taskId]);

  async function checkGate(dependencyId: string) {
    if (!taskId) return;
    setGates(current => ({...current, [dependencyId]: {kind: "checking"}}));
    const query = "artifact-contracts:gate"
      + `?task_id=${encodeURIComponent(taskId)}`
      + `&dependency_id=${encodeURIComponent(dependencyId)}`;
    try {
      const verdict = await api<GateVerdict>(query, "GET");
      setGates(current => ({...current, [dependencyId]: {kind: "verdict", verdict}}));
    } catch (cause) {
      const message = cause instanceof ApiError
        ? `The gate could not be evaluated (${cause.status}${cause.code ? ` ${cause.code}` : ""}).`
        : "The gate could not be evaluated.";
      setGates(current => ({...current, [dependencyId]: {kind: "failed", message}}));
      onErrorRef.current?.(message);
    }
  }

  if (state.kind === "disabled") return null;
  if (state.kind === "loading") {
    return <section className="trw-contracts" aria-busy="true">
      <h4>Artifact contracts</h4>
      <p className="trw-note">Reading the contracts bound to this task…</p>
    </section>;
  }
  if (state.kind === "failed") {
    return <section className="trw-contracts">
      <h4>Artifact contracts</h4>
      <p className="trw-error" role="alert" data-testid="trw-contracts-error">{state.message}</p>
    </section>;
  }

  const counts = contractCounts(state.contracts);
  const note = contractListNote(state.contracts.length, CONTRACT_CAP);
  return <section className="trw-contracts" data-testid="trw-contracts">
    <h4>Artifact contracts</h4>
    {state.contracts.length === 0
      ? <p className="trw-note" data-testid="trw-contracts-empty">
          No contract is bound to this task. Nothing is promised, so nothing is checked.</p>
      : <>
        <p className="trw-note" data-testid="trw-contracts-counts">
          {counts.active} active, {counts.revoked} revoked
          {counts.other ? `, ${counts.other} in another state` : ""}.
        </p>
        <ul className="trw-contract-list">
          {state.contracts.map(contract => {
            const revoked = contractStatusNote(contract.status);
            return <li key={contract.id} data-testid={`trw-contract-${contract.id}`}>
              <p className="trw-contract-title">
                <strong>{contract.title}</strong>
                <span className={`trw-contract-status trw-contract-status--${contract.status}`}>
                  {contractStatusLabel(contract.status)}</span>
                <span className="trw-contract-rev">rev {contract.revision}</span>
              </p>
              {revoked && <p className="trw-note trw-contract-note">{revoked}</p>}
              {Array.isArray(contract.outputs) && contract.outputs.length > 0
                ? <ul className="trw-contract-outputs">
                    {contract.outputs.map(output => <li key={output.name}>
                      <code>{outputLabel(output)}</code>
                      <span className="trw-contract-bound">{outputBound(output)}</span>
                    </li>)}
                  </ul>
                : <p className="trw-note">This contract reports no outputs.</p>}
            </li>;
          })}
        </ul>
      </>}
    {note && <p className="trw-note">{note}</p>}

    {dependencies.length > 0 && <div className="trw-gates" data-testid="trw-gates">
      <h5>Dependency gates</h5>
      <p className="trw-note">
        A gate is answered when asked, not precomputed, so this view costs one read
        per dependency you check.
      </p>
      <ul>
        {dependencies.map(dependency => {
          const gate = gates[dependency.id];
          return <li key={dependency.id} data-testid={`trw-gate-${dependency.id}`}>
            <span className="trw-gate-dep">{dependency.title}</span>
            {!gate && <button type="button" onClick={() => void checkGate(dependency.id)}>
              Check gate</button>}
            {gate?.kind === "checking" && <span className="trw-note">Evaluating…</span>}
            {gate?.kind === "failed" && <span className="trw-error">{gate.message}</span>}
            {gate?.kind === "verdict" && <>
              <span className={`trw-gate-verdict trw-gate-verdict--${gate.verdict.approved
                ? "approved" : "deferred"}`} data-testid={`trw-gate-verdict-${dependency.id}`}>
                {gateSummary(gate.verdict)}</span>
              {gateDiagnosticNote(gate.verdict) &&
                <span className="trw-gate-diagnostics">
                  {gateDiagnosticNote(gate.verdict)}</span>}
              <button type="button" onClick={() => void checkGate(dependency.id)}>Re-check</button>
            </>}
          </li>;
        })}
      </ul>
    </div>}
  </section>;
}
