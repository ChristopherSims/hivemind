import React, {useEffect, useRef, useState} from "react";
import {api} from "./api";
import {adviceErrorMessage, type AdviceResult} from "./DecisionAdvice";
import type {MemoryAdviceMemory} from "./MemoryCardAdvice";
import "./memory-decision-tools.css";

type ConflictCandidateMeta = {
  kind: string;
  id: string;
  revision: number;
  title?: string;
  created_at?: string;
  updated_at?: string;
  scope_kind?: string;
  scope_owner_id?: string;
  validity?: {valid_from?: string; valid_until?: string};
};

type ConflictCandidate = {candidate: ConflictCandidateMeta; decision: AdviceResult};
type ConflictResponse = {
  advisory_only?: boolean;
  strategy?: string;
  candidates?: ConflictCandidate[];
  note?: string;
};

function confidenceText(value: number | null | undefined): string {
  return value == null ? "unknown" : Math.round(value * 100) + "%";
}

/**
 * Admin-only advisory conflict finder for one source memory. Candidates are
 * grouped suggestions; preparing a contradiction only fills the host report
 * form with the chosen pair and reason and never submits or mutates anything.
 */
export function ConflictSuggestions({project, memories, onPrepareDispute}: {
  project: string;
  memories: MemoryAdviceMemory[];
  onPrepareDispute: (source: MemoryAdviceMemory, candidate: MemoryAdviceMemory, reason: string) => void;
}) {
  const [sourceId, setSourceId] = useState("");
  const [rows, setRows] = useState<ConflictCandidate[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const live = useRef(true);
  const generation = useRef(0);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  useEffect(() => {
    setSourceId("");
  }, [project]);

  const eligible = memories.filter(memory =>
    ["proposed", "verified"].includes(memory.effective_status ?? ""));
  const source = eligible.find(memory => memory.id === sourceId);
  const scopeKey = JSON.stringify([project, source?.id ?? "", source?.revision ?? 0]);
  useEffect(() => {
    generation.current += 1;
    setRows(null);
    setError("");
    setNote("");
    setBusy(false);
  }, [scopeKey]);

  async function find() {
    if (busy || !source) return;
    const runId = ++generation.current;
    setBusy(true);
    setError("");
    setNote("");
    try {
      const data = await api<ConflictResponse>(
        "projects/" + encodeURIComponent(project) + "/decisions:conflicts", "POST",
        {source: {kind: "memory", id: source.id, revision: source.revision}, limit: 4});
      if (!live.current || generation.current !== runId) return;
      setRows(data.candidates ?? []);
      setNote(data.note ?? "");
    } catch (cause) {
      if (!live.current || generation.current !== runId) return;
      setError(adviceErrorMessage(cause));
    } finally {
      if (live.current && generation.current === runId) setBusy(false);
    }
  }

  function prepare(sourceMemory: MemoryAdviceMemory, candidate: ConflictCandidateMeta) {
    const match = memories.find(memory => memory.id === candidate.id);
    const candidateMemory: MemoryAdviceMemory = match
      ?? {id: candidate.id, revision: candidate.revision, title: candidate.title ?? candidate.id};
    onPrepareDispute(sourceMemory, candidateMemory,
      "Model suggested conflicting statements; review evidence before reporting.");
  }

  return <section className="memory-panel mdt-panel" data-testid="conflict-suggestions"
    aria-label="Conflict suggestions">
    <h2>Conflict suggestions</h2>
    <p className="mdt-note">Advisory only. Verification is unchanged; the operator still chooses evidence
      and submits any contradiction report.</p>
    <div className="mdt-controls">
      <label>Source memory
        <select aria-label="Conflict source memory" value={source ? sourceId : ""} disabled={busy}
          onChange={event => setSourceId(event.target.value)}>
          <option value="">Choose a proposed or verified memory</option>
          {eligible.map(memory => <option key={memory.id} value={memory.id}>{memory.title}</option>)}
        </select>
      </label>
      <button type="button" className="mdt-run" disabled={busy || !source} aria-busy={busy}
        onClick={() => void find()}>{busy ? "Searching conflict suggestions..." : "Find conflict suggestions"}</button>
    </div>
    {eligible.length === 0 && <p className="mdt-note">
      No proposed or verified memories are eligible for conflict comparison.</p>}
    {error && <p className="mdt-error" role="alert">{error}</p>}
    {rows && source && <div className="mdt-result" data-testid="conflict-results">
      {rows.length === 0 && <p className="mdt-line">No visible conflict candidates were found.</p>}
      {rows.length > 0 && <p className="mdt-note">Advisory suggestions only. No memory was changed or disputed.</p>}
      {rows.length > 0 && <ul className="mdt-list">
        {rows.map(({candidate, decision}) => {
          const recommendation = typeof decision.recommendation === "string" ? decision.recommendation : "";
          const match = memories.find(memory => memory.id === candidate.id);
          const scope = [candidate.scope_kind, candidate.scope_owner_id].filter(Boolean).join(" · ");
          const validityParts: string[] = [];
          if (candidate.validity?.valid_from) validityParts.push("Valid from: " + candidate.validity.valid_from);
          if (candidate.validity?.valid_until) validityParts.push("Valid until: " + candidate.validity.valid_until);
          const titleId = "conflict-title-" + candidate.kind + "-" + candidate.id.replace(/[^A-Za-z0-9_-]/g, "_");
          return <li className="mdt-row" key={candidate.kind + ":" + candidate.id}
            data-testid="conflict-candidate" data-candidate-id={candidate.id}>
            <p><strong id={titleId}>{candidate.title ?? candidate.id}</strong>{" · "}{candidate.kind} · rev {candidate.revision}</p>
            <p className="mdt-meta">Created: {candidate.created_at ?? "time unknown"}
              {" · "}Updated: {candidate.updated_at ?? "time unknown"}</p>
            <p className="mdt-meta">Scope: {scope || "scope unknown"}</p>
            {validityParts.length > 0 && <p className="mdt-meta">{validityParts.join(" · ")}</p>}
            <p className="mdt-line">Model verdict: {decision.status}
              {" · "}{recommendation || "no recommendation"}</p>
            <p className="mdt-line">Confidence: {confidenceText(decision.confidence)}</p>
            <p className="mdt-line">Reason: {decision.reason
              ? decision.reason.replaceAll("_", " ") : "not provided"}</p>
            {recommendation === "conflicting" && <>
              <div className="mdt-actions">
                <button type="button" disabled={!match} aria-describedby={titleId}
                  onClick={() => prepare(source, candidate)}>
                  Prepare contradiction report</button>
              </div>
              {!match && <p className="mdt-note">Candidate no longer in the visible review queue.</p>}
            </>}
          </li>;
        })}
      </ul>}
      {note && <p className="mdt-note">{note}</p>}
    </div>}
  </section>;
}
