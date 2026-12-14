import {useEffect, useRef, useState} from "react";

import {ApiError, api} from "./api";
import {
  CONTRACT_OUTPUT_LIMIT,
  ContractView,
  ExecutionBinding,
  GateVerdict,
  OutputDraft,
  OutputType,
  ProducedArtifact,
  TEXT_MEDIA,
  artifactChoiceLabel,
  blankOutput,
  contractCounts,
  contractListNote,
  contractPayload,
  contractStatusLabel,
  contractStatusNote,
  contractsUnavailable,
  draftsFromContract,
  gateDiagnosticNote,
  gateSummary,
  likelyArtifacts,
  outputBound,
  outputLabel,
  revisePayload,
  submissionCounts,
  submissionOutcome,
  submissionPayload,
} from "./contracts";
import {classifyCreateFailure, failureCopy, mintKey, nextSubmission,
  type CreateFailure, type FrozenSubmission} from "./quick-create";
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
export function ContractsPanel({project, taskId, dependencies, canOperate = false,
  execution = null, onError}: {
  project: string;
  taskId: string | null;
  dependencies: {id: string; title: string}[];
  canOperate?: boolean;
  /** The task's CURRENT execution: what a submission binds. Null when it has none. */
  execution?: ExecutionBinding | null;
  onError?: (message: string) => void;
}) {
  const [state, setState] = useState<PanelState>({kind: "loading"});
  const [gates, setGates] = useState<Record<string, GateState>>({});
  const [reload, setReload] = useState(0);
  // The confirmation lives here, not in the form: a successful declaration reloads the
  // panel, which unmounts the form and would take its own notice with it.
  const [notice, setNotice] = useState("");
  /** The contract being revised; null means the editor is declaring a new one. */
  const [revising, setRevising] = useState<ContractView | null>(null);
  /** The contract whose evidence is being submitted. */
  const [submitting, setSubmitting] = useState<ContractView | null>(null);
  /** Which task the currently held list belongs to. */
  const loadedFor = useRef<string | null>(null);
  const onErrorRef = useRef(onError);
  useEffect(() => { onErrorRef.current = onError; }, [onError]);

  useEffect(() => {
    if (!taskId) return;
    let live = true;
    const controller = new AbortController();
    // A refresh of the SAME task keeps what it had -- blanking would unmount an open
    // submission form and take its verdict with it. A different task must not inherit
    // the previous list, so that transition still blanks.
    const sameTask = loadedFor.current === taskId;
    loadedFor.current = taskId;
    setState(current => sameTask && current.kind === "ready" ? current : {kind: "loading"});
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
  }, [project, taskId, reload]);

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
              {canOperate && contract.status === "active" &&
                <div className="trw-contract-controls">
                  <button type="button" data-testid={`trw-contract-revise-${contract.id}`}
                    onClick={() => setRevising(contract)}>Revise…</button>
                  <button type="button" data-testid={`trw-contract-submit-open-${contract.id}`}
                    onClick={() => setSubmitting(contract)}>Submit evidence…</button>
                  <RevokeContract contract={contract}
                    onDone={message => { setNotice(message); setReload(value => value + 1); }}/>
                </div>}
              {submitting?.id === contract.id &&
                <SubmitEvidence contract={contract} execution={execution}
                  onClose={() => setSubmitting(null)}
                  onSubmitted={() => setReload(value => value + 1)}/>}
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

    {notice && <p className="trw-note" role="status" data-testid="trw-contract-created">
      {notice}</p>}

    {canOperate && taskId && <ContractComposer project={project} taskId={taskId}
      contract={revising} onClose={() => setRevising(null)}
      onCreated={message => {
        setRevising(null); setNotice(message); setReload(value => value + 1);
      }}/>}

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

/**
 * Declare a contract on this task.
 *
 * The output types are discriminated on the wire and each forbids the other's fields,
 * so the form asks only for what the chosen type accepts. Local validation refuses the
 * obvious mistakes (empty names, a schema that is not JSON, a minimum above a maximum)
 * so the operator is not made to discover them through a 422, but the server is still
 * the authority and its refusal is what the operator sees.
 *
 * Idempotency follows the rest of the dashboard: the payload and key freeze at first
 * submit, a definitive refusal releases the key, and an ambiguous outcome keeps both so
 * a retry replays the exact request instead of declaring the contract twice.
 */
function ContractComposer({project, taskId, contract = null, onClose, onCreated}: {
  project: string;
  taskId: string;
  /** When set, the editor revises this contract instead of declaring a new one. */
  contract?: ContractView | null;
  onClose?: () => void;
  onCreated: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [drafts, setDrafts] = useState<OutputDraft[]>([blankOutput()]);
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState("");
  const [failure, setFailure] = useState<CreateFailure | null>(null);
  const frozen = useRef<FrozenSubmission | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Opening the editor on a contract seeds it from what that contract actually declares.
  // A different contract is a different intent, so the frozen submission is dropped.
  useEffect(() => {
    if (!contract) return;
    frozen.current = null;
    setFailure(null); setLocal("");
    setTitle(contract.title ?? "");
    setDrafts(draftsFromContract(contract));
    setOpen(true);
  }, [contract]);

  function edit(index: number, change: Partial<OutputDraft>) {
    setDrafts(current => current.map((draft, position) =>
      position === index ? {...draft, ...change} : draft));
  }

  function reset() {
    frozen.current = null;
    setTitle(""); setDrafts([blankOutput()]);
    setLocal(""); setFailure(null); setOpen(false);
    // Clearing the parent's target is what lets the same contract be reopened later;
    // without it the effect would not fire again for an identical reference.
    onClose?.();
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setLocal(""); setFailure(null);
    const built = contract
      ? revisePayload(contract, title, drafts)
      : contractPayload(project, taskId, title, drafts);
    if (!built.ok) { setLocal(built.message); return; }
    const submission = nextSubmission(frozen.current, built.value, mintKey);
    frozen.current = submission;
    setBusy(true);
    try {
      const path = contract
        ? `artifact-contracts/${encodeURIComponent(contract.id)}:revise`
        : "artifact-contracts";
      await api(path, "POST", submission.payload, undefined, submission.key);
      if (!mounted.current) return;
      reset();
      onCreated(contract
        ? `Contract "${title.trim()}" revised.`
        : "Contract recorded. It binds this task from now on.");
    } catch (cause) {
      if (!mounted.current) return;
      const next = classifyCreateFailure(cause);
      if (next.kind === "refused") frozen.current = null;
      setFailure(next);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  if (!open) return <div className="trw-contract-add">
    <button type="button" data-testid="trw-contract-open"
      onClick={() => setOpen(true)}>New contract…</button>
  </div>;

  return <form className="trw-contract-form" aria-label="Declare an artifact contract"
    data-testid="trw-contract-form" onSubmit={submit}>
    <h5>{contract ? `Revise "${contract.title}"` : "New contract"}</h5>
    <label htmlFor={`contract-title-${taskId}`}>
      <span>Title</span>
      <input id={`contract-title-${taskId}`} value={title} disabled={busy} maxLength={512}
        onChange={event => setTitle(event.target.value)}/>
    </label>

    <ol className="trw-output-drafts">
      {drafts.map((draft, index) => <li key={index} data-testid={`trw-output-${index}`}>
        <div className="trw-output-row">
          <label htmlFor={`output-name-${index}`}>
            <span>Name</span>
            <input id={`output-name-${index}`} value={draft.name} disabled={busy}
              aria-label={`Output ${index + 1} name`}
              onChange={event => edit(index, {name: event.target.value})}/>
          </label>
          <label htmlFor={`output-type-${index}`}>
            <span>Type</span>
            <select id={`output-type-${index}`} value={draft.type} disabled={busy}
              aria-label={`Output ${index + 1} type`}
              onChange={event => edit(index, {
                type: event.target.value as OutputType,
                media_type: event.target.value === "text" ? "text/markdown" : "",
              })}>
              <option value="json">JSON (schema)</option>
              <option value="text">Text</option>
              <option value="file">File</option>
            </select>
          </label>
          <button type="button" disabled={busy || drafts.length === 1}
            aria-label={`Remove output ${index + 1}`}
            onClick={() => setDrafts(current => current.filter((_, at) => at !== index))}>
            Remove</button>
        </div>
        {draft.type === "json"
          ? <label htmlFor={`output-schema-${index}`}>
              <span>Schema (JSON)</span>
              <textarea id={`output-schema-${index}`} rows={3} value={draft.schemaText}
                aria-label={`Output ${index + 1} schema`} disabled={busy}
                onChange={event => edit(index, {schemaText: event.target.value})}/>
            </label>
          : draft.type === "text"
          ? <div className="trw-output-row">
              <label htmlFor={`output-media-${index}`}>
                <span>Media type</span>
                <select id={`output-media-${index}`} value={draft.media_type} disabled={busy}
                  aria-label={`Output ${index + 1} media type`}
                  onChange={event => edit(index, {media_type: event.target.value})}>
                  {TEXT_MEDIA.map(media => <option key={media} value={media}>{media}</option>)}
                </select>
              </label>
              <label htmlFor={`output-min-${index}`}>
                <span>Min length</span>
                <input id={`output-min-${index}`} value={draft.min_length} disabled={busy}
                  aria-label={`Output ${index + 1} minimum length`}
                  onChange={event => edit(index, {min_length: event.target.value})}/>
              </label>
              <label htmlFor={`output-max-${index}`}>
                <span>Max length</span>
                <input id={`output-max-${index}`} value={draft.max_length} disabled={busy}
                  aria-label={`Output ${index + 1} maximum length`}
                  onChange={event => edit(index, {max_length: event.target.value})}/>
              </label>
            </div>
          : <div className="trw-output-row">
              <label htmlFor={`output-file-media-${index}`}>
                <span>Media type</span>
                <input id={`output-file-media-${index}`} value={draft.media_type} disabled={busy}
                  placeholder="application/zip"
                  aria-label={`Output ${index + 1} media type`}
                  onChange={event => edit(index, {media_type: event.target.value})}/>
              </label>
              <label htmlFor={`output-bytes-${index}`}>
                <span>Max bytes</span>
                <input id={`output-bytes-${index}`} value={draft.max_bytes} disabled={busy}
                  aria-label={`Output ${index + 1} maximum bytes`}
                  onChange={event => edit(index, {max_bytes: event.target.value})}/>
              </label>
              <label htmlFor={`output-checks-${index}`}>
                <span>Checks</span>
                <input id={`output-checks-${index}`} value={draft.checks} disabled={busy}
                  placeholder="sha256, nonempty"
                  aria-label={`Output ${index + 1} checks`}
                  onChange={event => edit(index, {checks: event.target.value})}/>
              </label>
            </div>}
      </li>)}
    </ol>

    <div className="trw-contract-actions">
      <button type="button" disabled={busy || drafts.length >= CONTRACT_OUTPUT_LIMIT}
        onClick={() => setDrafts(current => [...current, blankOutput()])}>Add output</button>
      <button type="button" disabled={busy} onClick={reset}>Cancel</button>
      <button className="primary" disabled={busy} data-testid="trw-contract-submit">
        {busy ? "Recording…" : contract ? "Save revision" : "Record contract"}</button>
    </div>
    {local && <p className="trw-error" role="alert" data-testid="trw-contract-local">
      {local}</p>}
    {failure && <p className="trw-error" role="alert" data-testid="trw-contract-error"
      data-kind={failure.kind}>{failureCopy(failure)}</p>}
  </form>;
}

/**
 * Submit exact evidence for one contract.
 *
 * The picker lists only what this run produced, and each option carries the server's own
 * checksum, so the operator chooses a deliverable rather than transcribing an id and a
 * digest. A submission binds the task's CURRENT execution; when the task has none there
 * is nothing to bind and the form says so instead of offering a button that must fail.
 *
 * The verdict that comes back is computed, not claimed, and is shown as a verdict --
 * including its diagnostics, which are the entire point of submitting.
 */
function SubmitEvidence({contract, execution, onClose, onSubmitted}: {
  contract: ContractView;
  execution: ExecutionBinding | null;
  onClose: () => void;
  /** Reload the contract list, without unmounting this form: the verdict must stay. */
  onSubmitted: () => void;
}) {
  const [artifacts, setArtifacts] = useState<ProducedArtifact[] | null>(null);
  const [picks, setPicks] = useState<Record<string, ProducedArtifact>>({});
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState("");
  const [failure, setFailure] = useState<CreateFailure | null>(null);
  const [outcome, setOutcome] = useState<{ok: boolean; label: string; detail: string} | null>(null);
  const frozen = useRef<FrozenSubmission | null>(null);

  useEffect(() => {
    if (!execution?.run_id) { setArtifacts([]); return; }
    let live = true;
    const controller = new AbortController();
    api<ProducedArtifact[]>(`runs/${encodeURIComponent(execution.run_id)}/artifacts`, "GET",
      undefined, undefined, undefined, {signal: controller.signal})
      .then(rows => { if (live) setArtifacts(Array.isArray(rows) ? rows : []); })
      .catch((cause: unknown) => {
        if (!live || (cause instanceof DOMException && cause.name === "AbortError")) return;
        setArtifacts([]);
        setLocal("The artifacts this run produced could not be read, so nothing can be pinned.");
      });
    return () => { live = false; controller.abort(); };
  }, [execution?.run_id]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setLocal(""); setFailure(null); setOutcome(null);
    const built = submissionPayload(contract, execution, picks);
    if (!built.ok) { setLocal(built.message); return; }
    const submission = nextSubmission(frozen.current, built.value, mintKey);
    frozen.current = submission;
    setBusy(true);
    try {
      const result = await api<Record<string, unknown>>(
        `artifact-contracts/${encodeURIComponent(contract.id)}:submit`, "POST",
        submission.payload, undefined, submission.key);
      frozen.current = null;
      setOutcome(submissionOutcome(result));
      onSubmitted();
    } catch (cause) {
      const next = classifyCreateFailure(cause);
      if (next.kind === "refused") frozen.current = null;
      setFailure(next);
    } finally {
      setBusy(false);
    }
  }

  const outputs = Array.isArray(contract.outputs) ? contract.outputs : [];
  return <form className="trw-contract-form trw-submit" onSubmit={submit}
    data-testid={`trw-submit-form-${contract.id}`}
    aria-label={`Submit evidence for ${contract.title}`}>
    <h5>Submit evidence</h5>
    {!execution?.run_id
      ? <p className="trw-note" data-testid="trw-submit-nobinding">
          This task has no current execution. A submission binds the execution that
          produced the work, so start the task, produce the artifacts, then submit.
        </p>
      : artifacts === null
      ? <p className="trw-note">Reading the artifacts this run produced…</p>
      : artifacts.length === 0
      ? <p className="trw-note" data-testid="trw-submit-noartifacts">
          This run has produced no artifacts, so there is nothing to pin to a promise.
        </p>
      : <>
          {outputs.map(output => {
            const options = likelyArtifacts(artifacts, output);
            return <label key={output.name} htmlFor={`submit-${contract.id}-${output.name}`}>
              <span>{output.name} · {output.type}</span>
              <select id={`submit-${contract.id}-${output.name}`}
                aria-label={`Artifact for ${output.name}`} disabled={busy}
                value={picks[output.name]?.id ?? ""}
                onChange={event => {
                  const chosen = artifacts.find(item => item.id === event.target.value);
                  setPicks(current => {
                    const next = {...current};
                    if (chosen) next[output.name] = chosen;
                    else delete next[output.name];
                    return next;
                  });
                }}>
                <option value="">Choose an artifact…</option>
                {options.map(artifact => <option key={artifact.id} value={artifact.id}>
                  {artifactChoiceLabel(artifact)}</option>)}
              </select>
              {options.length === 0 &&
                <span className="trw-note">Nothing this run produced has that media type.</span>}
            </label>;
          })}
          <div className="trw-contract-actions">
            <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
            <button className="primary" disabled={busy} data-testid={`trw-submit-confirm-${contract.id}`}>
              {busy ? "Submitting…" : "Submit for checking"}</button>
          </div>
        </>}
    {local && <p className="trw-error" role="alert" data-testid={`trw-submit-local-${contract.id}`}>
      {local}</p>}
    {failure && <p className="trw-error" role="alert" data-testid={`trw-submit-error-${contract.id}`}
      data-kind={failure.kind}>{failureCopy(failure)}</p>}
    {outcome && <p className={outcome.ok ? "trw-note" : "trw-error"} role="status"
      data-testid={`trw-submit-verdict-${contract.id}`} data-ok={outcome.ok ? "true" : "false"}>
      <strong>{outcome.label}.</strong> {outcome.detail}</p>}
  </form>;
}

/**
 * Revoke one contract, in two steps.
 *
 * Revocation is explicit and irreversible in intent: the contract stops being the
 * promise, and unless the operator policy releases on revocation it holds the task's
 * dependents from then on. So it asks once, names the consequence, and sends the
 * revision it was looking at (a stale revision is refused rather than applied).
 */
function RevokeContract({contract, onDone}: {
  contract: ContractView;
  onDone: (message: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<CreateFailure | null>(null);
  const frozen = useRef<FrozenSubmission | null>(null);

  async function revoke() {
    if (busy) return;
    setFailure(null);
    const payload = {expected_revision: contract.revision};
    const submission = nextSubmission(frozen.current, payload, mintKey);
    frozen.current = submission;
    setBusy(true);
    try {
      await api(`artifact-contracts/${encodeURIComponent(contract.id)}:revoke`, "POST",
        submission.payload, undefined, submission.key);
      frozen.current = null;
      setConfirming(false);
      onDone(`Contract "${contract.title}" revoked. Its dependents are held until the operator policy releases them.`);
    } catch (cause) {
      const next = classifyCreateFailure(cause);
      if (next.kind === "refused") frozen.current = null;
      setFailure(next);
    } finally {
      setBusy(false);
    }
  }

  if (!confirming) return <button type="button" className="trw-contract-revoke"
    data-testid={`trw-contract-revoke-${contract.id}`}
    onClick={() => { setFailure(null); setConfirming(true); }}>Revoke…</button>;

  return <div className="trw-contract-confirm" data-testid={`trw-contract-confirm-${contract.id}`}>
    <p className="trw-note">
      Revoking stops this contract being the promise for rev {contract.revision}. Its
      dependents stay held unless the operator policy releases on revocation.
    </p>
    <button type="button" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
    <button type="button" disabled={busy} className="danger"
      data-testid={`trw-contract-revoke-confirm-${contract.id}`}
      onClick={() => void revoke()}>{busy ? "Revoking…" : "Revoke contract"}</button>
    {failure && <p className="trw-error" role="alert" data-testid="trw-contract-revoke-error"
      data-kind={failure.kind}>{failureCopy(failure)}</p>}
  </div>;
}

