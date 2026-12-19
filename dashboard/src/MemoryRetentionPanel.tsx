import React, {useEffect, useRef, useState} from "react";
import {api} from "./api";
import {adviceErrorMessage, type AdviceResult} from "./DecisionAdvice";
import type {MemoryAdviceMemory} from "./MemoryCardAdvice";
import "./memory-decision-tools.css";

const GROUP_ORDER = ["temporary", "candidate", "review", "unresolved"] as const;
type RetentionGroup = (typeof GROUP_ORDER)[number];
type RetentionRow = {memory: MemoryAdviceMemory; decision: AdviceResult};

function rowKey(memory: MemoryAdviceMemory): string {
  return memory.id + ":" + memory.revision;
}

function groupFor(decision: AdviceResult): RetentionGroup {
  const recommendation = typeof decision.recommendation === "string" ? decision.recommendation : "";
  if (decision.status === "recommended"
    && (recommendation === "temporary" || recommendation === "candidate" || recommendation === "review")) {
    return recommendation;
  }
  return "unresolved";
}

function confidenceText(value: number | null | undefined): string {
  return value == null ? "unknown" : Math.round(value * 100) + "%";
}

/**
 * Admin-only advisory retention grouping. Evaluation is explicit (button
 * click), sequential, bounded to six eligible memories and never mutates a
 * memory; opening the version form only prefills the host form.
 */
export function MemoryRetentionPanel({project, memories, onOpenVersion}: {
  project: string;
  memories: MemoryAdviceMemory[];
  onOpenVersion: (memory: MemoryAdviceMemory) => void;
}) {
  const [rows, setRows] = useState<RetentionRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const live = useRef(true);
  const generation = useRef(0);
  const dismissed = useRef<Set<string>>(new Set());
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; generation.current += 1; };
  }, []);
  const eligible = memories.filter(memory =>
    ["proposed", "verified"].includes(memory.effective_status ?? "")).slice(0, 6);
  const scopeKey = JSON.stringify([project,
    eligible.map(memory => [memory.id, memory.revision])]);
  useEffect(() => {
    generation.current += 1;
    dismissed.current = new Set();
    setRows([]);
    setError("");
    setBusy(false);
  }, [project, scopeKey]);

  async function run() {
    if (busy || eligible.length === 0) return;
    const runId = ++generation.current;
    setBusy(true);
    setError("");
    const collected: RetentionRow[] = [];
    setRows([]);
    for (const memory of eligible) {
      try {
        const decision = await api<AdviceResult>(
          "projects/" + encodeURIComponent(project) + "/decisions:evaluate", "POST",
          {strategy: "retention", source: {kind: "memory", id: memory.id, revision: memory.revision}});
        if (!live.current || generation.current !== runId) return;
        if (dismissed.current.has(rowKey(memory))) continue;
        collected.push({memory, decision});
        setRows(collected.filter(row => !dismissed.current.has(rowKey(row.memory))));
      } catch (cause) {
        if (!live.current || generation.current !== runId) return;
        setError(adviceErrorMessage(cause));
        break;
      }
    }
    if (live.current && generation.current === runId) setBusy(false);
  }

  function dismiss(memory: MemoryAdviceMemory) {
    dismissed.current.add(rowKey(memory));
    setRows(current => current.filter(row => rowKey(row.memory) !== rowKey(memory)));
  }

  const grouped = GROUP_ORDER.map(group => ({
    group,
    rows: rows.filter(row => groupFor(row.decision) === group),
  })).filter(entry => entry.rows.length > 0);

  return <section className="memory-panel mdt-panel" data-testid="memory-retention-panel"
    aria-label="Retention suggestions">
    <h2>Retention suggestions</h2>
    <p className="mdt-note">Advisory grouping only. Nothing is deleted, extended, promoted or synchronized.</p>
    <div className="mdt-controls">
      <button type="button" className="mdt-run" disabled={busy || eligible.length === 0}
        aria-busy={busy} onClick={() => void run()}>Suggest retention for up to 6 memories</button>
    </div>
    {eligible.length === 0 && <p className="mdt-note">
      No proposed or verified memories are eligible for retention suggestions.</p>}
    {busy && <p className="mdt-note" role="status">Evaluating retention suggestions...</p>}
    {error && <p className="mdt-error" role="alert">{error}</p>}
    {grouped.length > 0 && <div className="mdt-groups">
      {grouped.map(({group, rows: groupRows}) => <section className="mdt-group" key={group}
        data-testid="retention-group" data-group={group} aria-label={"Retention group " + group}>
        <h3>{group}</h3>
        <ul className="mdt-list">
          {groupRows.map(row => {
            const titleId = "retention-title-" + row.memory.id.replace(/[^A-Za-z0-9_-]/g, "_");
            return <li className="mdt-row" key={rowKey(row.memory)}
              data-testid="retention-row" data-memory-id={row.memory.id} data-group={group}>
            <p><strong id={titleId}>{row.memory.title}</strong></p>
            <p className="mdt-line">Expires: {row.memory.expires_at ?? "never"}</p>
            <p className="mdt-line">Confidence: {confidenceText(row.decision.confidence)}</p>
            <p className="mdt-line">Reason: {row.decision.reason
              ? row.decision.reason.replaceAll("_", " ") : "not provided"}</p>
            <div className="mdt-actions">
              <button type="button" aria-describedby={titleId}
                onClick={() => onOpenVersion(row.memory)}>Open version form</button>
              <button type="button" aria-describedby={titleId}
                onClick={() => dismiss(row.memory)}>Dismiss</button>
            </div>
          </li>;
          })}
        </ul>
      </section>)}
    </div>}
  </section>;
}
