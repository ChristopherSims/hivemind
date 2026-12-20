/**
 * Reflection panel: decided verifications become proposed, agent-private memories and
 * optionally draft playbooks. The policy is opt-in and admin-operated. Records are
 * labelled as proposals; nothing here is verified automatically. No polling.
 */
import React, {useEffect, useRef, useState} from "react";
import {Lock, Play, TriangleAlert} from "lucide-react";
import {api, ApiError} from "./api";
import {
  asReflectionsPayload, asReflectionTickReport,
  type ReflectionsPayload, type ReflectionTickReport,
} from "./automation-model";
import type {AutomationAgent} from "./AutomationView";

export type ReflectionPanelProps = {
  project: string;
  role?: string;
  refreshVersion?: number;
  permissionKey?: string;
  agents?: AutomationAgent[];
  onLoaded?: () => void;
};

function errorMessage(cause: unknown) {
  return cause instanceof ApiError ? cause.message : String(cause);
}

function timeLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function decisionTone(decision: string) {
  return decision === "verified" ? "on" : decision === "rejected" ? "alert" : "off";
}

export function ReflectionPanel({project, role = "", refreshVersion = 0, permissionKey = "",
  agents = [], onLoaded}: ReflectionPanelProps) {
  const [payload, setPayload] = useState<ReflectionsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tickReport, setTickReport] = useState<ReflectionTickReport | null>(null);
  const [tickError, setTickError] = useState("");

  const generation = useRef(0);
  const mounted = useRef(true);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      abortRef.current?.abort();
    };
  }, []);

  async function load(signal?: AbortSignal) {
    const ticket = ++generation.current;
    setLoading(true);
    try {
      const raw = await api<unknown>(`projects/${encodeURIComponent(project)}/reflections`,
        "GET", undefined, undefined, undefined, {signal});
      if (!mounted.current || ticket !== generation.current) return;
      const parsed = asReflectionsPayload(raw);
      if (!parsed) {
        setError("The reflection response was not understood.");
        setPayload(null);
        return;
      }
      setPayload(parsed);
      setError("");
      onLoaded?.();
    } catch (cause) {
      if (!mounted.current || ticket !== generation.current) return;
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      setError(errorMessage(cause));
      setPayload(null);
    } finally {
      if (mounted.current && ticket === generation.current) setLoading(false);
    }
  }

  useEffect(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    void load(controller.signal);
    return () => { controller.abort(); };
    // Refresh is driven by the shell invalidation, the Refresh button and mutations; no polling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, permissionKey, refreshVersion]);

  async function tick() {
    setBusy(true);
    setTickError("");
    setNotice("");
    setTickReport(null);
    try {
      const raw = await api<unknown>(
        `projects/${encodeURIComponent(project)}/reflections:tick`, "POST", {limit: 8});
      const report = asReflectionTickReport(raw);
      if (!report) {
        setTickReport(null);
        setNotice("");
        setTickError("The reflection tick response was not understood.");
        return;
      }
      setTickReport(report);
      setNotice(`Reflection tick finished: ${report.created.length} created, ` +
        `${report.skipped.length} skipped.`);
      await load();
    } catch (cause) {
      setTickReport(null);
      setNotice("");
      setTickError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const enabled = Boolean(payload?.enabled);
  const isAdmin = role === "admin";
  const records = payload?.records ?? [];
  const agentNames = new Map(agents.map(agent => [agent.id, agent.display_name]));

  return <section className="reflection-panel" data-testid="reflection-panel"
    aria-busy={loading && !payload}>
    {error && <p className="auto-alert" role="alert" data-testid="reflection-error">
      <TriangleAlert className="auto-ico" aria-hidden="true"/><span>{error}</span></p>}
    {notice && <p className="auto-msg" role="status" data-testid="reflection-notice">{notice}</p>}
    {loading && !payload && <p className="auto-muted" data-testid="reflection-loading">
      Loading reflection...</p>}
    {payload && !payload.enabled && <div className="auto-notice" data-testid="reflection-disabled">
      <Lock className="auto-ico" aria-hidden="true"/>
      <p>Reflection is disabled. Enable the reflection policy with an admin operator.</p>
    </div>}
    {enabled && <>
      <div className="reflection-toolbar">
        {isAdmin
          ? <button type="button" className="auto-btn auto-btn-primary" data-testid="reflection-tick"
            onClick={() => void tick()} disabled={busy}>
            <Play className="auto-ico" aria-hidden="true"/>Run reflection tick</button>
          : <p className="auto-muted reflection-toolbar-note" data-testid="reflection-admin-required">
            Running a reflection tick requires an admin operator.
          </p>}
        <span className="auto-muted reflection-toolbar-note">
          One explicit tick reads decided verifications. Nothing runs until you tick.
        </span>
      </div>
      <p className="reflection-note" data-testid="reflection-note">
        Memories are proposed for human review; nothing is verified automatically.
      </p>
      {payload?.playbook_proposals === false &&
        <div className="auto-notice" data-testid="reflection-no-playbooks">
          <TriangleAlert className="auto-ico" aria-hidden="true"/>
          <p>Playbook proposals are unavailable: the playbooks capability is not installed, its policy is disabled, or the reflection policy disables playbook proposals.
            Verified outcomes still create proposed memories.</p>
        </div>}

      {(tickReport || tickError) && <div className="auto-card" data-testid="reflection-tick-result">
        <div className="auto-card-head">
          <h2>Reflection tick report</h2>
          {tickReport && <span className="auto-muted">{tickReport.created.length} created ·{" "}
            {tickReport.skipped.length} skipped</span>}
        </div>
        {tickError ? <p className="auto-alert" role="alert" data-testid="reflection-tick-error">
          <TriangleAlert className="auto-ico" aria-hidden="true"/><span>{tickError}</span></p>
          : tickReport && <>
            <section className="reflection-section" data-testid="reflection-created-section">
              <h3>Created proposals</h3>
              {tickReport.created.length === 0
                ? <p className="auto-empty">No verification was reflected in this tick.</p>
                : <ul className="reflection-list">{tickReport.created.map((item, index) =>
                  <li key={`${item.record_id}:${index}`} data-testid="reflection-created">
                    <span className="sup-id">{item.verification_id}</span>
                    <span>Proposed memory <span className="sup-id">{item.memory_id}</span></span>
                    <span>Proposed playbook <span className="sup-id">{item.playbook_id ?? "-"}</span></span>
                  </li>)}</ul>}
            </section>
            <section className="reflection-section" data-testid="reflection-skipped-section">
              <h3>Skipped verifications</h3>
              {tickReport.skipped.length === 0
                ? <p className="auto-empty">No verification was skipped.</p>
                : <ul className="reflection-list">{tickReport.skipped.map((item, index) =>
                  <li key={`${item.verification_id ?? "none"}:${item.reason}:${index}`}
                    data-testid="reflection-skipped">
                    <span className="sup-id">{item.verification_id ?? "-"}</span>
                    <span>{item.reason}</span>
                  </li>)}</ul>}
            </section>
          </>}
      </div>}

      <div className="auto-card">
        <div className="auto-card-head">
          <h2>Reflection records</h2>
          <span className="auto-muted">{records.length} shown · newest first</span>
        </div>
        {records.length === 0
          ? <p className="auto-empty" data-testid="reflection-empty">No reflection records yet.</p>
          : <div className="auto-tablewrap">
            <table className="auto-table" aria-label="Reflection records">
              <thead><tr><th>Verification decision</th><th>Verification</th><th>Task</th>
                <th>Producer</th><th>Proposed memory</th><th>Proposed playbook</th>
                <th>Created</th></tr></thead>
              <tbody>{records.map(record => <tr key={record.id}
                data-testid="reflection-row" data-record={record.id}>
                <td data-label="Verification decision">
                  <span className={`auto-chip auto-chip-${decisionTone(record.decision)}`}>
                    {record.decision}</span></td>
                <td data-label="Verification">
                  <span className="sup-id">{record.verification_id}</span>
                  <span className="auto-muted rules-id">revision {record.verification_revision}</span></td>
                <td data-label="Task"><span className="sup-id">{record.task_id}</span></td>
                <td data-label="Producer">{agentNames.get(record.producer_agent_id) ?? record.producer_agent_id}</td>
                <td data-label="Proposed memory">
                  <span className="auto-muted">Proposed memory</span>{" "}
                  <span className="sup-id">{record.memory_id}</span></td>
                <td data-label="Proposed playbook">{record.playbook_id
                  ? <span className="sup-id">{record.playbook_id}</span> : "-"}</td>
                <td data-label="Created">{timeLabel(record.created_at)}</td>
              </tr>)}</tbody>
            </table>
          </div>}
      </div>
    </>}
  </section>;
}
