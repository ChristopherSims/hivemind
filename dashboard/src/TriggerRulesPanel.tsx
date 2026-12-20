/**
 * Trigger rules panel: list, create, edit, enable/pause, delete, dry-run preview and
 * tick for the opt-in trigger_rules policy. Server payloads are untrusted JSON and
 * are normalized by automation-model; every mutation refreshes from the server.
 */
import React, {useEffect, useRef, useState} from "react";
import {Lock, Pencil, Play, Plus, Trash2, TriangleAlert, Zap} from "lucide-react";
import {api, ApiError} from "./api";
import {ConfirmDialog} from "./ConfirmDialog";
import {
  asTriggerFirings, asTriggerRulePayload, asTriggerTickReport, buildRuleBody, buildRuleUpdate,
  emptyRuleDraft, ruleActionSummary, ruleFromPayloadForEdit, ruleMatchSummary, supervisorSkippedReason,
  validateRuleDraft,
  type RuleDraft, type RuleEvent, type RulePriority, type TriggerFiring, type TriggerRule,
  type TriggerRulePayload, type TriggerTickReport,
} from "./automation-model";
import type {AutomationAgent} from "./AutomationView";

export type TriggerRulesPanelProps = {
  project: string;
  refreshVersion?: number;
  permissionKey?: string;
  agents: AutomationAgent[];
  onLoaded?: () => void;
};

const EVENTS: {value: RuleEvent; label: string}[] = [
  {value: "task.status_changed", label: "Task status changed"},
  {value: "verification.decided", label: "Verification decided"},
  {value: "memory_dispute.created", label: "Memory dispute created"},
];

const TASK_STATUSES = ["completed", "failed", "paused"] as const;
const DECISIONS = ["verified", "rejected", "needs_corrections"] as const;
const PRIORITIES: RulePriority[] = ["low", "medium", "high", "urgent"];

type PlaybookOption = {id: string; title: string};

function errorMessage(cause: unknown) {
  return cause instanceof ApiError ? cause.message : String(cause);
}

function timeLabel(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function outcomeTone(outcome: string) {
  return outcome === "applied" ? "on" : outcome === "failed" ? "alert" : "off";
}

export function TriggerRulesPanel({project, refreshVersion = 0, permissionKey = "",
  agents, onLoaded}: TriggerRulesPanelProps) {
  const [payload, setPayload] = useState<TriggerRulePayload | null>(null);
  const [firings, setFirings] = useState<TriggerFiring[]>([]);
  const [playbooks, setPlaybooks] = useState<PlaybookOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<TriggerRule | null>(null);
  const [draft, setDraft] = useState<RuleDraft>(emptyRuleDraft);
  const [formError, setFormError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<TriggerRule | null>(null);
  const [previewReport, setPreviewReport] = useState<TriggerTickReport | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [tickReport, setTickReport] = useState<TriggerTickReport | null>(null);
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

  async function loadPlaybooks(signal: AbortSignal | undefined, ticket: number) {
    try {
      const raw = await api<{enabled?: boolean; playbooks?: {id?: unknown; title?: unknown; status?: unknown}[]}>(
        `projects/${encodeURIComponent(project)}/playbooks?status=approved`,
        "GET", undefined, undefined, undefined, {signal});
      if (!mounted.current || ticket !== generation.current) return;
      const list = Array.isArray(raw?.playbooks)
        ? raw.playbooks.filter(item => item && typeof item.id === "string"
            && typeof item.title === "string" && item.status === "approved")
            .map(item => ({id: String(item.id), title: String(item.title)}))
        : [];
      setPlaybooks(list);
    } catch (cause) {
      if (!mounted.current || ticket !== generation.current) return;
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      // The picker is optional: a disabled or failing playbooks policy leaves it empty.
      setPlaybooks([]);
    }
  }

  async function load(signal?: AbortSignal) {
    const ticket = ++generation.current;
    setLoading(true);
    try {
      const [rulesRaw, firingsRaw] = await Promise.all([
        api<unknown>(`projects/${encodeURIComponent(project)}/trigger-rules`,
          "GET", undefined, undefined, undefined, {signal}),
        api<unknown>(`projects/${encodeURIComponent(project)}/trigger-firings?limit=25`,
          "GET", undefined, undefined, undefined, {signal}),
      ]);
      if (!mounted.current || ticket !== generation.current) return;
      const parsed = asTriggerRulePayload(rulesRaw);
      if (!parsed) {
        setError("The trigger rules response was not understood.");
        setPayload(null); setFirings([]); setLoading(false);
        return;
      }
      setPayload(parsed);
      setFirings(asTriggerFirings(firingsRaw));
      setError("");
      setLoading(false);
      onLoaded?.();
      if (parsed.enabled) void loadPlaybooks(signal, ticket); else setPlaybooks([]);
    } catch (cause) {
      if (!mounted.current || ticket !== generation.current) return;
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      setError(errorMessage(cause));
      setPayload(null); setFirings([]); setLoading(false);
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

  function startCreate() {
    setEditing(null); setDraft(emptyRuleDraft()); setFormError(""); setFormOpen(true);
  }

  function startEdit(rule: TriggerRule) {
    const edit = ruleFromPayloadForEdit(rule);
    setEditing(rule); setDraft(edit.draft); setFormError(""); setFormOpen(true);
  }

  function cancelForm() {
    setFormOpen(false); setEditing(null); setDraft(emptyRuleDraft()); setFormError("");
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const problem = validateRuleDraft(draft);
    if (problem) { setFormError(problem); return; }
    setBusy(true); setFormError("");
    try {
      if (editing) {
        await api(`trigger-rules/${encodeURIComponent(editing.id)}`, "PATCH",
          buildRuleUpdate(editing, draft));
        setNotice("Rule updated.");
      } else {
        await api(`projects/${encodeURIComponent(project)}/trigger-rules`, "POST",
          buildRuleBody(draft));
        setNotice("Rule created.");
      }
      setFormOpen(false); setEditing(null); setDraft(emptyRuleDraft());
      await load();
    } catch (cause) {
      setNotice(""); setFormError(errorMessage(cause));
    } finally { setBusy(false); }
  }

  async function toggle(rule: TriggerRule) {
    setBusy(true);
    try {
      await api(`trigger-rules/${encodeURIComponent(rule.id)}`, "PATCH",
        {expected_revision: rule.revision, enabled: !rule.enabled});
      setNotice(rule.enabled ? "Rule paused." : "Rule enabled.");
      await load();
    } catch (cause) {
      setNotice(""); setError(errorMessage(cause));
    } finally { setBusy(false); }
  }

  async function remove(rule: TriggerRule) {
    setBusy(true);
    try {
      await api(`trigger-rules/${encodeURIComponent(rule.id)}?expected_revision=${rule.revision}`,
        "DELETE");
      setConfirmDelete(null);
      setNotice("Rule deleted.");
      await load();
    } catch (cause) {
      setConfirmDelete(null); setNotice(""); setError(errorMessage(cause));
    } finally { setBusy(false); }
  }

  async function preview() {
    setBusy(true); setPreviewError("");
    try {
      const raw = await api<unknown>(
        `projects/${encodeURIComponent(project)}/trigger-rules:dry-run`, "POST", {});
      const report = asTriggerTickReport(raw);
      if (!report) {
        setPreviewReport(null); setPreviewError("The dry-run response was not understood.");
      } else {
        setPreviewReport(report);
      }
    } catch (cause) {
      setPreviewReport(null); setPreviewError(errorMessage(cause));
    } finally { setBusy(false); }
  }

  async function tick() {
    setBusy(true); setTickError("");
    try {
      const raw = await api<unknown>(
        `projects/${encodeURIComponent(project)}/trigger-rules:tick`, "POST", {limit: 8});
      const report = asTriggerTickReport(raw);
      if (!report) {
        setTickReport(null); setTickError("The tick response was not understood.");
      } else {
        setTickReport(report);
        setNotice(`Tick finished: ${report.fired.length} fired, ${report.duplicates} duplicates skipped.`);
        await load();
      }
    } catch (cause) {
      setTickReport(null); setTickError(errorMessage(cause));
    } finally { setBusy(false); }
  }

  const enabled = Boolean(payload?.enabled);

  return <section className="rules-panel" data-testid="rules-panel" aria-busy={loading && !payload}>
    {error && <p className="auto-alert" role="alert" data-testid="rules-error">
      <TriangleAlert className="auto-ico" aria-hidden="true"/><span>{error}</span></p>}
    {notice && <p className="auto-msg" role="status" data-testid="rules-notice">{notice}</p>}
    {loading && !payload && <p className="auto-muted" data-testid="rules-loading">Loading trigger rules...</p>}
    {payload && !payload.enabled && <div className="auto-notice" data-testid="rules-disabled">
      <Lock className="auto-ico" aria-hidden="true"/>
      <p>Trigger rules are disabled. Enable the trigger_rules policy in the integration configuration.</p>
    </div>}
    {enabled && <>
      <div className="rules-toolbar">
        <button type="button" className="auto-btn auto-btn-primary" data-testid="rule-create"
          onClick={startCreate} disabled={busy}>
          <Plus className="auto-ico" aria-hidden="true"/>New rule</button>
        <button type="button" className="auto-btn" data-testid="rules-tick"
          onClick={() => void tick()} disabled={busy}>
          <Play className="auto-ico" aria-hidden="true"/>Run tick</button>
        <button type="button" className="auto-btn" data-testid="rules-preview"
          onClick={() => void preview()} disabled={busy}>
          <Zap className="auto-ico" aria-hidden="true"/>Preview</button>
        <span className="auto-muted rules-toolbar-note">
          Preview only scans; a tick can fire rules.
        </span>
      </div>

      {formOpen && <form className="rules-form auto-card" data-testid="rule-form" noValidate
        aria-label={editing ? "Edit rule" : "New rule"} onSubmit={save}>
        <div className="rules-form-head">
          <h2>{editing ? "Edit rule" : "New rule"}</h2>
          {editing && <p className="auto-muted">Event and match filters stay fixed once a rule exists.</p>}
        </div>
        {formError && <p className="auto-alert" role="alert" data-testid="rules-form-error">
          <TriangleAlert className="auto-ico" aria-hidden="true"/><span>{formError}</span></p>}
        <div className="rules-grid">
          <label className="auto-field"><span>Title</span>
            <input data-testid="rule-title" value={draft.title} maxLength={160} required
              autoComplete="off" onChange={event => setDraft({...draft, title: event.target.value})}/>
          </label>
          <label className="auto-field"><span>Event</span>
            <select data-testid="rule-event" value={draft.event} disabled={Boolean(editing)}
              onChange={event => setDraft({...draft, event: event.target.value as RuleEvent})}>
              {EVENTS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
          </label>
          {draft.event === "task.status_changed" && <label className="auto-field">
            <span>Task status</span>
            <select data-testid="rule-match-status" value={draft.matchTaskStatus}
              disabled={Boolean(editing)}
              onChange={event => setDraft({...draft,
                matchTaskStatus: event.target.value as RuleDraft["matchTaskStatus"]})}>
              {TASK_STATUSES.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>}
          {draft.event === "verification.decided" && <label className="auto-field">
            <span>Verification decision</span>
            <select data-testid="rule-match-decision" value={draft.matchVerificationDecision}
              disabled={Boolean(editing)}
              onChange={event => setDraft({...draft,
                matchVerificationDecision: event.target.value as RuleDraft["matchVerificationDecision"]})}>
              {DECISIONS.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>}
          {draft.event !== "memory_dispute.created" && <label className="auto-field">
            <span>Match agent (optional)</span>
            <select data-testid="rule-match-agent" value={draft.matchAgentId}
              disabled={Boolean(editing)}
              onChange={event => setDraft({...draft, matchAgentId: event.target.value})}>
              <option value="">Any agent</option>
              {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.display_name}</option>)}
            </select>
          </label>}
        </div>
        <fieldset className="rules-actiontype" data-testid="rule-action-type">
          <legend>Action</legend>
          <label className="auto-radio">
            <input type="radio" name="rule-action" value="create_task" data-testid="rule-action-create"
              checked={draft.actionType === "create_task"}
              onChange={() => setDraft({...draft, actionType: "create_task"})}/>Create task
          </label>
          <label className="auto-radio">
            <input type="radio" name="rule-action" value="notify_agent" data-testid="rule-action-notify"
              checked={draft.actionType === "notify_agent"}
              onChange={() => setDraft({...draft, actionType: "notify_agent"})}/>Notify agent
          </label>
        </fieldset>
        {draft.actionType === "create_task" ? <div className="rules-grid">
          <label className="auto-field"><span>Task title</span>
            <input data-testid="rule-task-title" value={draft.taskTitle} maxLength={160}
              autoComplete="off" onChange={event => setDraft({...draft, taskTitle: event.target.value})}/>
          </label>
          <label className="auto-field"><span>Description</span>
            <textarea data-testid="rule-description" rows={3} maxLength={4000} value={draft.description}
              onChange={event => setDraft({...draft, description: event.target.value})}/>
          </label>
          <label className="auto-field"><span>Priority</span>
            <select data-testid="rule-priority" value={draft.priority}
              onChange={event => setDraft({...draft, priority: event.target.value as RulePriority})}>
              {PRIORITIES.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <label className="auto-field"><span>Assigned agent (optional)</span>
            <select data-testid="rule-assigned-agent" value={draft.assignedAgentId}
              onChange={event => setDraft({...draft, assignedAgentId: event.target.value})}>
              <option value="">Unassigned</option>
              {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.display_name}</option>)}
            </select>
          </label>
          <label className="auto-field"><span>Approved playbook (optional)</span>
            <select data-testid="rule-playbook" value={draft.playbookId}
              onChange={event => setDraft({...draft, playbookId: event.target.value})}>
              <option value="">{playbooks.length ? "No playbook" : "No approved playbooks"}</option>
              {playbooks.map(book => <option key={book.id} value={book.id}>{book.title}</option>)}
            </select>
          </label>
        </div> : <div className="rules-grid">
          <label className="auto-field"><span>Notify agent</span>
            <select data-testid="rule-agent" value={draft.agentId}
              onChange={event => setDraft({...draft, agentId: event.target.value})}>
              <option value="">Pick an agent</option>
              {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.display_name}</option>)}
            </select>
          </label>
          <label className="auto-field"><span>Message</span>
            <textarea data-testid="rule-message" rows={3} maxLength={1000} value={draft.message}
              onChange={event => setDraft({...draft, message: event.target.value})}/>
          </label>
        </div>}
        <label className="auto-check">
          <input type="checkbox" data-testid="rule-enabled" checked={draft.enabled}
            onChange={event => setDraft({...draft, enabled: event.target.checked})}/>Enabled
        </label>
        <div className="rules-form-actions">
          <button type="submit" className="auto-btn auto-btn-primary" data-testid="rule-save"
            disabled={busy}>{editing ? "Save changes" : "Save rule"}</button>
          <button type="button" className="auto-btn" data-testid="rule-cancel"
            onClick={cancelForm} disabled={busy}>Cancel</button>
        </div>
      </form>}

      <div className="auto-card">
        <div className="auto-card-head">
          <h2>Rules</h2>
          <span className="auto-muted">{payload ? payload.rules.length : 0} rules</span>
        </div>
        {payload && payload.rules.length === 0
          ? <p className="auto-empty" data-testid="rules-empty">No trigger rules yet. Nothing fires until you
            create a rule and run a tick.</p>
          : <div className="auto-tablewrap">
            <table className="auto-table" aria-label="Trigger rules">
              <thead><tr><th>Rule</th><th>Event / match</th><th>Action</th><th>State</th><th>Actions</th></tr></thead>
              <tbody>{payload?.rules.map(rule => <tr key={rule.id} data-testid="rule-row" data-rule={rule.id}>
                <td data-label="Rule"><span className="rules-name">{rule.title}</span>
                  <span className="auto-muted rules-id">{rule.id}</span></td>
                <td data-label="Event / match">{ruleMatchSummary(rule)}</td>
                <td data-label="Action">{ruleActionSummary(rule)}</td>
                <td data-label="State"><span className={`auto-chip ${rule.enabled ? "auto-chip-on" : "auto-chip-off"}`}>
                  {rule.enabled ? "Enabled" : "Paused"}</span></td>
                <td data-label="Actions"><div className="rules-rowactions">
                  <button type="button" className="auto-btn auto-btn-sm" data-testid="rule-toggle"
                    aria-label={`${rule.enabled ? "Pause" : "Enable"} ${rule.title}`}
                    onClick={() => void toggle(rule)} disabled={busy}>{rule.enabled ? "Pause" : "Enable"}</button>
                  <button type="button" className="auto-btn auto-btn-sm" data-testid="rule-edit"
                    aria-label={`Edit ${rule.title}`} onClick={() => startEdit(rule)} disabled={busy}>
                    <Pencil className="auto-ico" aria-hidden="true"/>Edit</button>
                  <button type="button" className="auto-btn auto-btn-sm auto-btn-danger" data-testid="rule-delete"
                    aria-label={`Delete ${rule.title}`} onClick={() => setConfirmDelete(rule)} disabled={busy}>
                    <Trash2 className="auto-ico" aria-hidden="true"/>Delete</button>
                </div></td>
              </tr>)}</tbody>
            </table>
          </div>}
      </div>

      {(previewReport || previewError) && <div className="auto-card" data-testid="rules-planned">
        <div className="auto-card-head">
          <h2>Dry-run preview</h2>
          <span className="auto-muted">Read-only scan: no action applied, no cursor advanced</span>
        </div>
        {previewError ? <p className="auto-alert" role="alert">
          <TriangleAlert className="auto-ico" aria-hidden="true"/><span>{previewError}</span></p>
          : previewReport && <>
            <p className="auto-muted">Evaluated {previewReport.evaluated} rules · duplicates skipped{" "}
              {previewReport.duplicates}{previewReport.truncated ? " · scan truncated" : ""}</p>
            {previewReport.planned.length === 0
              ? <p className="auto-empty" data-testid="rules-planned-empty">No matches in the scanned window.</p>
              : <div className="auto-tablewrap">
                <table className="auto-table" aria-label="Planned firings">
                  <thead><tr><th>Rule</th><th>Action</th><th>Source</th><th>Result</th></tr></thead>
                  <tbody>{previewReport.planned.map((item, index) =>
                    <tr key={`${item.rule_id}:${item.source_id}:${item.source_revision}:${index}`}
                      data-testid="rules-planned-row">
                      <td data-label="Rule">{item.title}</td>
                      <td data-label="Action">{item.action}</td>
                      <td data-label="Source">{item.source_kind} · {item.source_id} · revision{" "}
                        {item.source_revision}</td>
                      <td data-label="Result">{item.would_fire
                        ? <span className="auto-chip auto-chip-on">would_fire</span>
                        : <><span className="auto-chip auto-chip-off">skipped</span>{" "}
                          <span className="auto-muted">{item.skip_reason
                            ? supervisorSkippedReason(item.skip_reason) : "Reason unknown"}</span></>}</td>
                    </tr>)}</tbody>
                </table>
              </div>}
          </>}
      </div>}

      {(tickReport || tickError) && <div className="auto-card" data-testid="rules-fired">
        <div className="auto-card-head">
          <h2>Tick report</h2>
          <span className="auto-muted">One explicit scan; each rule, source and revision fires at most once</span>
        </div>
        {tickError ? <p className="auto-alert" role="alert">
          <TriangleAlert className="auto-ico" aria-hidden="true"/><span>{tickError}</span></p>
          : tickReport && <>
            <p className="auto-muted" data-testid="rules-fired-summary">Evaluated {tickReport.evaluated} rules ·
              fired {tickReport.fired.length} · duplicates skipped {tickReport.duplicates}
              {tickReport.truncated ? " · truncated" : ""}</p>
            {tickReport.fired.length === 0
              ? <p className="auto-empty" data-testid="rules-fired-empty">No rule fired in this tick.</p>
              : <div className="auto-tablewrap">
                <table className="auto-table" aria-label="Fired rules">
                  <thead><tr><th>Rule</th><th>Action</th><th>Source</th><th>Outcome</th><th>Result</th></tr></thead>
                  <tbody>{tickReport.fired.map(item => <tr key={item.firing_id} data-testid="rules-fired-row">
                    <td data-label="Rule">{item.rule_id}</td>
                    <td data-label="Action">{item.action}</td>
                    <td data-label="Source">{item.source_kind} · {item.source_id} · revision{" "}
                      {item.source_revision}</td>
                    <td data-label="Outcome"><span className={`auto-chip auto-chip-${outcomeTone(item.outcome)}`}>
                      {item.outcome}</span></td>
                    <td data-label="Result">{item.result_id ?? "-"}</td>
                  </tr>)}</tbody>
                </table>
              </div>}
          </>}
      </div>}

      <div className="auto-card" data-testid="rules-firings">
        <div className="auto-card-head">
          <h2>Recent firings</h2>
          <span className="auto-muted">{firings.length} shown · newest first</span>
        </div>
        {firings.length === 0
          ? <p className="auto-empty">No firings recorded yet.</p>
          : <div className="auto-tablewrap">
            <table className="auto-table" aria-label="Recent firings">
              <thead><tr><th>Outcome</th><th>Rule</th><th>Source</th><th>Result</th><th>Error</th><th>Fired</th></tr></thead>
              <tbody>{firings.map(firing => <tr key={firing.id} data-testid="rules-firing-row"
                data-firing={firing.id}>
                <td data-label="Outcome">{firing.outcome}</td>
                <td data-label="Rule">{firing.rule_id}</td>
                <td data-label="Source">{firing.source_kind} · {firing.source_id} · revision{" "}
                  {firing.source_revision}</td>
                <td data-label="Result">{firing.result_id ?? "-"}</td>
                <td data-label="Error">{firing.error_code ?? "-"}</td>
                <td data-label="Fired">{timeLabel(firing.fired_at)}</td>
              </tr>)}</tbody>
            </table>
          </div>}
      </div>
    </>}

    <ConfirmDialog open={Boolean(confirmDelete)}
      title={`Delete rule "${confirmDelete?.title ?? ""}"?`}
      body="The rule stops being evaluated. Firings already recorded stay in the audit log."
      confirmLabel="Delete rule" danger busy={busy}
      onConfirm={() => { if (confirmDelete) void remove(confirmDelete); }}
      onCancel={() => setConfirmDelete(null)}/>
  </section>;
}
