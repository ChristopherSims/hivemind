/**
 * Floor supervisor panel: reads the opt-in floor_supervisor policy status and runs one
 * explicit tick. A disabled policy is reported honestly with no tick control; the
 * runner's last report is shown only when the server returns one for this project.
 */
import React, {useEffect, useRef, useState} from "react";
import {Lock, Play, TriangleAlert} from "lucide-react";
import {api, ApiError} from "./api";
import {
  asSupervisorStatus, asSupervisorTickReport, supervisorSkippedReason,
  type SupervisorReport, type SupervisorStatus, type SupervisorTickReport,
} from "./automation-model";

export type SupervisorPanelProps = {
  project: string;
  refreshVersion?: number;
  permissionKey?: string;
  onLoaded?: () => void;
};

function errorMessage(cause: unknown) {
  return cause instanceof ApiError ? cause.message : String(cause);
}

function asTickReport(report: SupervisorReport | null): SupervisorTickReport | null {
  return report && "dispatched" in report ? report : null;
}

function SupervisorReportView({report, label}: {report: SupervisorTickReport; label: string}) {
  return <div className="auto-card" data-testid="supervisor-report">
    <div className="auto-card-head">
      <h2>{label}</h2>
      <span className="auto-muted">Project {report.project_id}</span>
    </div>
    <div className="sup-counts">
      <span className="auto-chip auto-chip-on" data-testid="supervisor-count-dispatched">
        Dispatched {report.dispatched.length}</span>
      <span className="auto-chip auto-chip-off" data-testid="supervisor-count-skipped">
        Skipped {report.skipped.length}</span>
      <span className="auto-chip auto-chip-off" data-testid="supervisor-count-escalated">
        Escalated {report.escalated.length}</span>
      <span className="auto-chip auto-chip-off" data-testid="supervisor-count-standups">
        Standups {report.standups.length}</span>
    </div>
    <section className="sup-section" data-testid="supervisor-dispatched">
      <h3>Dispatched tasks</h3>
      {report.dispatched.length === 0
        ? <p className="auto-muted">No task was dispatched.</p>
        : <div className="auto-tablewrap">
          <table className="auto-table" aria-label="Dispatched tasks">
            <thead><tr><th>Task</th><th>Run</th><th>Agent</th><th>Execution</th></tr></thead>
            <tbody>{report.dispatched.map(item =>
              <tr key={`${item.task_id}:${item.run_id}`} data-testid="supervisor-dispatched-row">
                <td data-label="Task">{item.task_id}</td>
                <td data-label="Run">{item.run_id}</td>
                <td data-label="Agent">{item.agent_id}</td>
                <td data-label="Execution">{item.execution_id ?? "-"}</td>
              </tr>)}</tbody>
          </table>
        </div>}
    </section>
    <section className="sup-section" data-testid="supervisor-skipped">
      <h3>Skipped tasks</h3>
      {report.skipped.length === 0
        ? <p className="auto-muted">No dispatch was skipped.</p>
        : <ul className="sup-list">{report.skipped.map((item, index) =>
          <li key={`${item.task_id ?? item.request_id ?? "skip"}:${index}`}
            data-testid="supervisor-skipped-row">
            <span className="sup-id">{item.task_id ?? item.request_id ?? "-"}</span>
            <span>{supervisorSkippedReason(item.reason)}</span>
            <span className="auto-muted">({item.reason})</span>
          </li>)}</ul>}
    </section>
    <section className="sup-section" data-testid="supervisor-escalated">
      <h3>Escalated conversations</h3>
      {report.escalated.length === 0
        ? <p className="auto-muted">No conversation was escalated.</p>
        : <ul className="sup-list">{report.escalated.map((item, index) =>
          <li key={`${item.request_id}:${index}`} data-testid="supervisor-escalated-row">
            <span className="sup-id">{item.request_id}</span>
            <span>Escalation {item.escalation_id ?? "-"}</span>
            {item.reason && <span className="auto-muted">{supervisorSkippedReason(item.reason)}</span>}
          </li>)}</ul>}
    </section>
    <section className="sup-section" data-testid="supervisor-conversation-skipped">
      <h3>Conversations skipped</h3>
      {report.conversation_skipped.length === 0
        ? <p className="auto-muted">No conversation escalation was skipped.</p>
        : <ul className="sup-list">{report.conversation_skipped.map((item, index) =>
          <li key={`${item.request_id}:${index}`} data-testid="supervisor-conversation-skipped-row">
            <span className="sup-id">{item.request_id}</span>
            <span>{supervisorSkippedReason(item.reason)}</span>
            <span className="auto-muted">({item.reason})</span>
          </li>)}</ul>}
    </section>
    <section className="sup-section" data-testid="supervisor-standups">
      <h3>Standup reminder tasks</h3>
      {report.standups.length === 0
        ? <p className="auto-muted">No standup reminder was queued.</p>
        : <ul className="sup-list">{report.standups.map((item, index) =>
          <li key={`${item.task_id}:${index}`} data-testid="supervisor-standup-row">
            <span className="sup-id">{item.task_id}</span>
            <span>For {item.agent_id}</span>
          </li>)}</ul>}
    </section>
  </div>;
}

export function SupervisorPanel({project, refreshVersion = 0, permissionKey = "", onLoaded}: SupervisorPanelProps) {
  const [status, setStatus] = useState<SupervisorStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tickReport, setTickReport] = useState<SupervisorTickReport | null>(null);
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
      const raw = await api<unknown>(`projects/${encodeURIComponent(project)}/supervisor`,
        "GET", undefined, undefined, undefined, {signal});
      if (!mounted.current || ticket !== generation.current) return;
      const parsed = asSupervisorStatus(raw);
      if (!parsed) {
        setError("The supervisor response was not understood.");
        setStatus(null); setLoading(false);
        return;
      }
      setStatus(parsed);
      setError("");
      setLoading(false);
      onLoaded?.();
    } catch (cause) {
      if (!mounted.current || ticket !== generation.current) return;
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      setError(errorMessage(cause));
      setStatus(null); setLoading(false);
    }
  }

  useEffect(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    void load(controller.signal);
    // Refresh is driven by the shell invalidation, the Refresh button and mutations; no polling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, permissionKey, refreshVersion]);

  async function tick() {
    setBusy(true); setTickError("");
    try {
      const raw = await api<unknown>(
        `projects/${encodeURIComponent(project)}/supervisor:tick`, "POST", {});
      const report = asSupervisorTickReport(raw);
      if (!report) {
        setTickReport(null); setTickError("The tick response was not understood.");
      } else {
        setTickReport(report);
        setNotice(`Supervisor tick finished: ${report.dispatched.length} dispatched, ` +
          `${report.skipped.length} skipped, ${report.escalated.length} escalated, ` +
          `${report.standups.length} standup reminders.`);
        await load();
      }
    } catch (cause) {
      setTickReport(null); setTickError(errorMessage(cause));
    } finally { setBusy(false); }
  }

  const last = status?.last_report ?? null;
  const report = tickReport ?? asTickReport(last);
  const lastError = last && "error" in last ? last : null;
  const lastUnparsed = Boolean(status?.last_report_unparsed);

  return <section className="sup-panel" data-testid="supervisor-panel" aria-busy={loading && !status}>
    {error && <p className="auto-alert" role="alert" data-testid="supervisor-error">
      <TriangleAlert className="auto-ico" aria-hidden="true"/><span>{error}</span></p>}
    {notice && <p className="auto-msg" role="status" data-testid="supervisor-notice">{notice}</p>}
    {loading && !status && <p className="auto-muted" data-testid="supervisor-loading">
      Loading floor supervisor...</p>}
    {status && !status.enabled && <div className="auto-notice" data-testid="supervisor-disabled">
      <Lock className="auto-ico" aria-hidden="true"/>
      <p>The floor supervisor is disabled. Enable the floor_supervisor policy with an admin operator.</p>
    </div>}
    {status && status.enabled && <>
      <div className="sup-toolbar">
        <button type="button" className="auto-btn auto-btn-primary" data-testid="supervisor-tick"
          onClick={() => void tick()} disabled={busy}>
          <Play className="auto-ico" aria-hidden="true"/>Run tick now</button>
        <span className="auto-muted sup-toolbar-note">One explicit tick: bounded dispatch, escalation
          and reminders. Nothing runs until you tick.</span>
      </div>
      <div className="auto-card">
        <div className="auto-card-head"><h2>Policy</h2>
          <span className="auto-muted">Configured on the server; this view never changes it</span></div>
        <dl className="sup-policy">
          <div><dt>Dispatch limit</dt><dd data-testid="supervisor-dispatch-limit">{status.dispatch_limit}</dd></div>
          <div><dt>Escalate overdue conversations</dt>
            <dd data-testid="supervisor-escalate">{status.escalate_conversations ? "Enabled" : "Disabled"}</dd></div>
          <div><dt>Standup reminders</dt>
            <dd data-testid="supervisor-standups-policy">{status.standup_reminders ? "Enabled" : "Disabled"}</dd></div>
        </dl>
      </div>
      {lastError && !tickReport && <div className="auto-notice" data-testid="supervisor-last-error">
        <TriangleAlert className="auto-ico" aria-hidden="true"/>
        <p>Last scheduled tick failed: {lastError.error}{typeof lastError.status === "number"
          ? ` (status ${lastError.status})` : ""}</p>
      </div>}
      {(tickError || (tickReport === null && status.last_report === null)) &&
        <div className="auto-card" data-testid="supervisor-last-report">
          {tickError
            ? <p className="auto-alert" role="alert">
              <TriangleAlert className="auto-ico" aria-hidden="true"/><span>{tickError}</span></p>
            : <p className="auto-empty" data-testid="supervisor-last-report-text">
              {lastUnparsed ? "The last supervisor report was not understood."
                : "No tick report in this process yet."}</p>}
        </div>}
      {report && <SupervisorReportView report={report}
        label={tickReport ? "Tick report" : "Last scheduled tick report"}/>}
    </>}
  </section>;
}
