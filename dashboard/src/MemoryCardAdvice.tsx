import React, {useEffect, useRef, useState} from "react";
import {api, ApiError} from "./api";
import {DecisionAdvice, type AdviceResult} from "./DecisionAdvice";
import "./memory-decision-tools.css";

export type MemoryAdviceRef = {kind: string; id: string; revision?: number};

export type MemoryAdviceValidity = {
  valid_from?: string | null;
  valid_until?: string | null;
  repository_id?: string | null;
  branch?: string | null;
  observed_commit?: string | null;
};

export type MemoryAdviceMemory = {
  id: string;
  title: string;
  revision: number;
  content?: {media_type?: string; text?: string} | null;
  evidence_refs?: MemoryAdviceRef[];
  validity?: MemoryAdviceValidity | null;
  expires_at?: string | null;
  labels?: string[];
  effective_status?: string;
};

/** Trim, drop blanks and keep the first occurrence of each label. */
export function uniqueLabels(values: string[]): string[] {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const value of values) {
    const label = value.trim();
    if (!label || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels;
}

/** Parse the comma-separated labels input used by the version form. */
export function parseLabelsInput(raw: string): string[] {
  return uniqueLabels(raw.split(","));
}

function recommendationText(value: AdviceResult["recommendation"]): string {
  return typeof value === "string" ? value : "";
}

function confidenceText(value: number | null | undefined): string {
  return value == null ? "unknown" : Math.round(value * 100) + "%";
}

function reasonText(reason?: string): string {
  return reason ? reason.replaceAll("_", " ") : "not provided";
}

function LabelSuggestion({memory, result, onChanged, onAcceptLabel, onDismiss}: {
  memory: MemoryAdviceMemory;
  result: AdviceResult;
  onChanged?: () => void;
  onAcceptLabel?: (label: string) => void;
  onDismiss: () => void;
}) {
  const [edited, setEdited] = useState(() => recommendationText(result.recommendation));
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  async function accept() {
    if (busy) return;
    const label = edited.trim();
    if (!label) {
      setError("");
      setNote("Enter a label before accepting a tag.");
      return;
    }
    setBusy(true);
    setNote("");
    setError("");
    const content = {media_type: "text/plain", ...(memory.content ?? {})};
    const body = {
      expected_revision: memory.revision,
      title: memory.title,
      content,
      evidence_refs: (memory.evidence_refs ?? []).map(ref => ref.revision == null
        ? {kind: ref.kind, id: ref.id}
        : {kind: ref.kind, id: ref.id, revision: ref.revision}),
      validity: memory.validity ?? {},
      expires_at: memory.expires_at ?? null,
      labels: uniqueLabels([...(memory.labels ?? []), label]),
    };
    try {
      await api("memories/" + encodeURIComponent(memory.id) + "/versions", "POST", body);
      if (!live.current) return;
      setNote("Tag version proposal created; a human must approve it before it applies.");
      onAcceptLabel?.(label);
      onChanged?.();
    } catch (cause) {
      if (!live.current) return;
      if (cause instanceof ApiError && (cause.status === 412 || cause.code === "revision_conflict")) {
        setError("Memory changed; refresh before retrying.");
      } else {
        setError(cause instanceof Error && cause.message
          ? cause.message : "Could not create the tag version proposal.");
      }
    } finally {
      if (live.current) setBusy(false);
    }
  }

  const modelLabel = recommendationText(result.recommendation);
  return <div className="da-result mdt-result" data-testid="memory-label-suggestion">
    <p className="da-line"><strong>Model label suggestion: {modelLabel || "none"}</strong></p>
    <p className="da-line"><span className="da-tag mdt-tag">unverified model suggestion</span>{" "}
      -- not an operator decision.</p>
    <p className="da-line">Confidence: {confidenceText(result.confidence)}
      {result.margin != null ? " · margin " + (result.margin * 100).toFixed(1) + " points" : ""}</p>
    <p className="da-line">Reason: {reasonText(result.reason)}</p>
    {result.status !== "recommended" && <p className="da-note">Model status: {result.status}.
      Treat this label as a weak suggestion only.</p>}
    <label className="mdt-field">Proposed label
      <input className="mdt-input" aria-label="Proposed label" value={edited} disabled={busy}
        onChange={event => { setEdited(event.target.value); setNote(""); setError(""); }}/>
    </label>
    <div className="da-actions">
      <button type="button" data-testid="memory-accept-tag" disabled={busy}
        onClick={() => void accept()}>{busy ? "Creating proposal..." : "Accept tag"}</button>
      <button type="button" data-testid="memory-dismiss-tag" disabled={busy}
        onClick={onDismiss}>Dismiss</button>
    </div>
    {note && <p className="da-note" role="status">{note}</p>}
    {error && <p className="da-error" role="alert">{error}</p>}
  </div>;
}

function RetentionSuggestion({memory, result, onOpenVersion, onDismiss}: {
  memory: MemoryAdviceMemory;
  result: AdviceResult;
  onOpenVersion?: (memory: MemoryAdviceMemory) => void;
  onDismiss: () => void;
}) {
  const modelLabel = recommendationText(result.recommendation);
  return <div className="da-result mdt-result" data-testid="memory-retention-suggestion">
    <p className="da-line"><strong>Model retention suggestion: {modelLabel || "none"}</strong>{" "}
      <span className="da-tag mdt-tag">advisory</span></p>
    <p className="da-line">Advisory model suggestion -- not an operator decision.
      Confidence: {confidenceText(result.confidence)}</p>
    <p className="da-line">Reason: {reasonText(result.reason)}</p>
    <p className="da-line">Expires: {memory.expires_at ?? "never"}</p>
    <p className="da-line">Valid from: {memory.validity?.valid_from ?? "now"}
      {" · "}valid until: {memory.validity?.valid_until ?? "unbounded"}</p>
    <p className="da-note">Retention suggestion never deletes, extends or promotes memory.</p>
    <div className="da-actions">
      <button type="button" data-testid="memory-open-version" disabled={!onOpenVersion}
        onClick={() => onOpenVersion?.(memory)}>Open version form</button>
      <button type="button" data-testid="memory-dismiss-retention" onClick={onDismiss}>Dismiss</button>
    </div>
  </div>;
}

/**
 * Admin-only label and retention suggestions for one memory card. Suggestions
 * stay advisory: accepting a tag creates a version proposal for human review
 * and never verifies, approves or extends the memory itself.
 */
export function MemoryCardAdvice({project, memory, admin = true, onAcceptLabel, onOpenVersion, onChanged}: {
  project: string;
  memory: MemoryAdviceMemory;
  admin?: boolean;
  onAcceptLabel?: (label: string) => void;
  onOpenVersion?: (memory: MemoryAdviceMemory) => void;
  onChanged?: () => void;
}) {
  const [dismissedLabel, setDismissedLabel] = useState("");
  const [dismissedRetention, setDismissedRetention] = useState("");
  if (!admin) return null;
  const labels = memory.labels ?? [];
  const source = {kind: "memory", id: memory.id, revision: memory.revision};
  const labelKey = JSON.stringify([project, memory.id, memory.revision, "memory_classification"]);
  const retentionKey = JSON.stringify([project, memory.id, memory.revision, "retention"]);
  return <div className="memory-card-tools" data-testid="memory-card-advice">
    <p className="mdt-labels" data-testid="memory-labels">
      {labels.length ? "Labels: " + labels.join(", ") : "No labels yet"}</p>
    <div className="mdt-advice-block" data-testid="memory-label-advice">
      <DecisionAdvice project={project} strategy="memory_classification" source={source}
        label="Suggest memory label"
        renderResult={result => dismissedLabel === labelKey ? null :
          <LabelSuggestion
            key={result.id + ":" + String(result.recommendation) + ":" + labelKey}
            memory={memory} result={result} onChanged={onChanged} onAcceptLabel={onAcceptLabel}
            onDismiss={() => setDismissedLabel(labelKey)}/>}/>
    </div>
    <div className="mdt-advice-block" data-testid="memory-retention-advice">
      <DecisionAdvice project={project} strategy="retention" source={source}
        label="Suggest retention"
        renderResult={result => dismissedRetention === retentionKey ? null :
          <RetentionSuggestion
            key={result.id + ":" + String(result.recommendation) + ":" + retentionKey}
            memory={memory} result={result} onOpenVersion={onOpenVersion}
            onDismiss={() => setDismissedRetention(retentionKey)}/>}/>
    </div>
  </div>;
}
