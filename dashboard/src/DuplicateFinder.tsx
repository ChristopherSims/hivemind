import React, {useEffect, useRef, useState} from "react";
import {api, ApiError} from "./api";
import {adviceErrorMessage, choiceLabel, type AdviceResult, type AdviceTarget} from "./DecisionAdvice";
import "./decision-advice.css";

type DuplicateCandidate = {
  candidate: {kind: string; id: string; revision: number; title?: string;
    created_at?: string; updated_at?: string; scope_kind?: string; scope_owner_id?: string;
    validity?: {valid_from?: string; valid_until?: string}};
  decision: AdviceResult;
};

type DuplicateResponse = {candidates: DuplicateCandidate[]; note?: string; advisory_only?: boolean};

/**
 * Find visible duplicate/related candidates for one task or memory and let the
 * operator associate them through the authorized relation command. Nothing is
 * merged, closed or suppressed; the records stay independent.
 */
export function DuplicateFinder({project, source, label = "Find duplicates", disabled = false,
  onAssociated}: {
  project: string;
  source: AdviceTarget;
  label?: string;
  disabled?: boolean;
  onAssociated?: () => void;
}) {
  const [rows, setRows] = useState<DuplicateCandidate[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [associating, setAssociating] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const live = useRef(true);
  const ticket = useRef(0);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; ticket.current += 1; };
  }, []);
  const scopeKey = JSON.stringify([project, source.kind, source.id, source.revision]);
  useEffect(() => {
    ticket.current += 1;
    setRows(null); setError(""); setNote(""); setBusy(false); setAssociating("");
  }, [scopeKey]);

  async function find() {
    if (busy || disabled) return;
    const current = ++ticket.current;
    setBusy(true); setError(""); setNote("");
    try {
      const data = await api<DuplicateResponse>(
        "projects/" + encodeURIComponent(project) + "/decisions:duplicates", "POST",
        {source, limit: 4});
      if (!live.current || current !== ticket.current) return;
      setRows(data.candidates ?? []);
    } catch (cause) {
      if (!live.current || current !== ticket.current) return;
      setError(adviceErrorMessage(cause));
    } finally {
      if (live.current && current === ticket.current) setBusy(false);
    }
  }

  async function associate(candidate: DuplicateCandidate, kind: "DUPLICATE_OF" | "RELATED_TO") {
    if (associating) return;
    const current = ticket.current;
    const key = candidate.candidate.kind + ":" + candidate.candidate.id;
    setAssociating(key); setError(""); setNote("");
    try {
      const result = await api<{created?: boolean}>(
        "projects/" + encodeURIComponent(project) + "/relations", "POST",
        {kind, source, target: {kind: candidate.candidate.kind, id: candidate.candidate.id,
          revision: candidate.candidate.revision}});
      if (!live.current || current !== ticket.current) return;
      setNote((result.created === false ? "Association already existed: " : "Associated: ")
        + (candidate.candidate.title ?? candidate.candidate.id));
      onAssociated?.();
    } catch (cause) {
      if (!live.current || current !== ticket.current) return;
      if (cause instanceof ApiError && cause.code === "revision_conflict") {
        setError("A record changed before the association could be saved; run Find duplicates again.");
      } else if (cause instanceof ApiError && cause.status === 403) {
        setError("An operator role is required to associate records.");
      } else {
        setError(cause instanceof Error ? cause.message : "Association unavailable.");
      }
    } finally {
      if (live.current && current === ticket.current) setAssociating("");
    }
  }

  return <div className="da-advice da-duplicates" data-testid="duplicate-finder">
    <button type="button" className="da-run" disabled={busy || disabled}
      onClick={() => void find()}>{busy ? "Searching duplicates..." : label}</button>
    {error && <p className="da-error" role="alert">{error}</p>}
    {note && <p className="da-note" role="status">{note}</p>}
    {rows && <div className="da-result">
      {rows.length === 0 && <p className="da-line">No visible duplicate candidates were found.</p>}
      {rows.length > 0 && <p className="da-line">Advisory suggestions only. No record was merged, closed or suppressed.</p>}
      <ul className="da-list">
        {rows.map(({candidate, decision}) => {
          const key = candidate.kind + ":" + candidate.id;
          const titleId = "dup-title-" + key.replace(/[^A-Za-z0-9_-]/g, "_");
          const rec = typeof decision.recommendation === "string" ? decision.recommendation : "";
          const actionable = decision.status === "recommended" && (rec === "duplicate" || rec === "related");
          return <li className="da-item" key={key} data-testid="duplicate-candidate" data-candidate={candidate.id}>
            <p><strong id={titleId}>{candidate.title ?? candidate.id}</strong>{" · "}{candidate.kind} · rev {candidate.revision}</p>
            {candidate.created_at && <p className="da-note">created {candidate.created_at}</p>}
            <p className="da-line">{decision.status} · {choiceLabel(decision.recommendation)}
              {decision.confidence == null ? " · confidence unknown" : " · confidence " + Math.round(decision.confidence * 100) + "%"}
              {decision.reason ? " · " + decision.reason.replaceAll("_", " ") : ""}</p>
            {actionable && <div className="da-actions">
              <button type="button" disabled={!!associating} aria-describedby={titleId}
                onClick={() => void associate({candidate, decision}, "DUPLICATE_OF")}>
                {associating === key ? "Associating..." : "Associate as duplicate"}</button>
              <button type="button" disabled={!!associating} aria-describedby={titleId}
                onClick={() => void associate({candidate, decision}, "RELATED_TO")}>Mark related</button>
            </div>}
          </li>;
        })}
      </ul>
    </div>}
  </div>;
}
