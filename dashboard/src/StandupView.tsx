/**
 * Standup page: a read-only reader for the markdown briefs written by the
 * project's agents. The user never posts here; agents publish through their own
 * standup route. The view shows the schedule, a history of standup periods, a
 * switcher between the agents who wrote in the selected period, and that
 * agent's rendered markdown with its .md download. It never polls; it refreshes
 * on the shell's invalidation plus the explicit button.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {ClipboardList, Download, RefreshCw} from "lucide-react";
import {api, ApiError} from "./api";
import {ConfirmDialog} from "./ConfirmDialog";
import {SegmentList} from "./SegmentList";
import {MarkdownBrief} from "./markdown-brief";
import {
  INTERVAL_PRESETS, asStandupPayload, authorsInPeriod, defaultPeriodStart, formatClock,
  formatTimestamp, intervalLabel, periodLabel, periodsToDisplay, updateInitials,
  type StandupAuthorGroup, type StandupPayload, type StandupUpdate,
} from "./standup-model";
import "./standup.css";
import "./primitives.css";

export type StandupViewProps = {
  project: string;
  role: string;
  refreshVersion?: number;
  permissionKey?: string;
  onError?: (message: string) => void;
};

function errorMessage(cause: unknown) {
  return cause instanceof ApiError ? cause.message : String(cause);
}

const SCHEDULE_ROLES = new Set(["admin", "human"]);

export function StandupView({project, role, refreshVersion = 0, permissionKey = ""}: StandupViewProps) {
  const [payload, setPayload] = useState<StandupPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [intervalValue, setIntervalValue] = useState("1440");
  const [selectedPeriod, setSelectedPeriod] = useState<string | null>(null);
  const [selectedAuthor, setSelectedAuthor] = useState<string | null>(null);
  const generation = useRef(0);
  const mounted = useRef(true);
  const lastProject = useRef("");
  const lastSettingsKey = useRef("");
  const canManage = SCHEDULE_ROLES.has(role);
  const readOnly = !canManage;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    const ticket = ++generation.current;
    setLoading(true);
    try {
      const data = await api<unknown>(
        `projects/${encodeURIComponent(project)}/standups`, "GET", undefined,
        undefined, undefined, {signal});
      if (!mounted.current || ticket !== generation.current) return;
      const next = asStandupPayload(data);
      if (!next) {
        setPayload(null);
        setError("The standup response was not understood.");
        return;
      }
      setPayload(next);
      setError("");
    } catch (cause) {
      if (!mounted.current || ticket !== generation.current) return;
      setPayload(null);
      const message = errorMessage(cause);
      setError(message);
    } finally {
      if (mounted.current && ticket === generation.current) setLoading(false);
    }
  }, [project]);

  useEffect(() => {
    const switched = lastProject.current !== project;
    lastProject.current = project;
    if (switched) {
      setPayload(null);
      setSelectedPeriod(null);
      setSelectedAuthor(null);
      setNotice("");
      lastSettingsKey.current = "";
    }
    setError("");
    void load();
  }, [load, permissionKey, refreshVersion]);

  const settingsKey = payload ? `${project}:${payload.settings.revision ?? "default"}` : "";
  useEffect(() => {
    if (!payload || settingsKey === lastSettingsKey.current) return;
    lastSettingsKey.current = settingsKey;
    setEnabled(payload.settings.enabled);
    setIntervalValue(String(payload.settings.interval_minutes));
  }, [payload, settingsKey]);

  const [confirmCycle, setConfirmCycle] = useState(false);
  const dirty = Boolean(payload) && (enabled !== payload!.settings.enabled
    || Number(intervalValue) !== payload!.settings.interval_minutes);

  const displayedPeriods = useMemo(() => payload ? periodsToDisplay(payload) : [], [payload]);
  const activePeriod = useMemo(() => {
    if (!payload) return null;
    const fallbackStart = defaultPeriodStart(payload);
    const wanted = selectedPeriod ?? fallbackStart;
    return displayedPeriods.find(period => period.period_start === wanted)
      ?? displayedPeriods.find(period => period.period_start === fallbackStart)
      ?? displayedPeriods[0]
      ?? null;
  }, [payload, displayedPeriods, selectedPeriod]);
  const authors = useMemo(() => activePeriod ? authorsInPeriod(activePeriod) : [], [activePeriod]);
  const activeAuthor = useMemo(() => {
    if (authors.length === 0) return null;
    return authors.find(author => author.key === selectedAuthor) ?? authors[0];
  }, [authors, selectedAuthor]);

  async function saveSettings(extra: Record<string, unknown> = {}) {
    if (busy) return;
    const minutes = Number(intervalValue);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) {
      setError("Interval must be a whole number of minutes between 1 and 10080.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const request: Record<string, unknown> = {
        enabled, interval_minutes: minutes, ...extra,
      };
      if (payload?.settings.revision != null) request.expected_revision = payload.settings.revision;
      await api(`projects/${encodeURIComponent(project)}/standup-settings`, "PUT", request);
      setNotice("Standup schedule saved.");
      await load();
    } catch (cause) {
      const message = errorMessage(cause);
      if (cause instanceof ApiError && cause.status === 412) {
        await load();
        setError("The schedule changed in another tab. Reloaded the latest settings.");
      } else {
        setError(message);
      }
    } finally {
      setBusy(false);
    }
  }

  function startCycleNow() {
    setConfirmCycle(true);
  }

  function choosePeriod(periodStart: string) {
    setSelectedPeriod(periodStart);
    setSelectedAuthor(null);
  }

  function updateCard(update: StandupUpdate) {
    return <li key={update.id} className="standup-update" data-testid="standup-update"
      data-update={update.id} data-agent={update.agent_id ?? "operator"}>
      <header className="standup-update-head">
        <span className="standup-avatar" aria-hidden="true">{updateInitials(update)}</span>
        <div className="standup-who">
          <strong>{update.agent_name}</strong>
          <span className="standup-meta">
            {update.agent_zone ? `${update.agent_zone} · ` : ""}
            {formatTimestamp(update.created_at)} · {update.word_count} words
          </span>
        </div>
        <a className="standup-download" href={update.markdown_url} download
          target="_blank" rel="noreferrer noopener" aria-label={`Download ${update.agent_name} standup as Markdown`}>
          <Download className="ui-icon" aria-hidden="true"/> .md
        </a>
      </header>
      <div className="standup-brief"><MarkdownBrief markdown={update.markdown}/></div>
      {Boolean(update.attachments?.length) && <div className="standup-images" data-testid="standup-images">
        <SegmentList segments={update.attachments}/>
      </div>}
    </li>;
  }

  function authorButton(author: StandupAuthorGroup) {
    const selected = activeAuthor?.key === author.key;
    return <button key={author.key} type="button"
      className={selected ? "standup-author selected" : "standup-author"}
      aria-pressed={selected} data-testid="standup-author" data-author={author.key}
      onClick={() => setSelectedAuthor(author.key)}>
      <span className="standup-avatar" aria-hidden="true">{updateInitials({agent_name: author.agent_name})}</span>
      <span className="standup-author-text">
        <strong>{author.agent_name}</strong>
        <span className="standup-meta">
          {author.agent_zone ? `${author.agent_zone} · ` : ""}
          {author.updates.length} {author.updates.length === 1 ? "brief" : "briefs"}
        </span>
      </span>
    </button>;
  }

  const current = payload?.current_period;
  const cadenceEnabled = payload?.settings.enabled ?? true;
  return <section className="standup-view" data-testid="standup" data-project={project} data-role={role}
    aria-busy={loading || busy} aria-label="Standup">
    <header className="surface-head standup-head">
      <div className="surface-head-text standup-head-text">
        <h2><ClipboardList className="ui-icon" aria-hidden="true"/>Standup
          {payload && <span className="surface-count count-pill" data-testid="standup-count"
            title="Briefs in this window">{payload.periods.reduce((total, period) => total + period.updates.length, 0)}</span>}</h2>
        <p className="surface-head-note standup-note">Markdown briefs written by the project's agents, kept as files you can
          read and download. Pick a standup in the history, then pick whose brief to read.</p>
      </div>
      <div className="surface-head-actions standup-head-actions">
        <button type="button" className="outline-button" disabled={loading || busy}
          onClick={() => void load()}><RefreshCw className="ui-icon" aria-hidden="true"/>Refresh</button>
      </div>
    </header>

    {error && <p className="standup-error" role="alert" data-testid="standup-error">{error}</p>}
    {notice && <p className="standup-notice" role="status" data-testid="standup-notice">{notice}</p>}
    {payload?.truncated && <span className="standup-truncated" data-testid="standup-truncated">
      Showing the latest {payload.limits.updates} briefs; this project has more.</span>}

    {payload && <section className="standup-settings" data-testid="standup-settings" aria-label="Standup schedule">
      <div className="standup-settings-head">
        <h3>Schedule</h3>
        <span className="standup-current" data-testid="standup-current">
          {intervalLabel(payload.settings.interval_minutes)} · current {formatTimestamp(current?.start)} to {formatClock(current?.end)}
          {current && <> · next {formatTimestamp(current.next_period_at)}</>}
        </span>
      </div>
      <div className="standup-settings-row">
        <label className="standup-toggle">
          <input type="checkbox" checked={enabled} disabled={busy || readOnly}
            onChange={event => setEnabled(event.target.checked)}/>
          <span>Cadence enabled</span>
        </label>
        <div className="standup-presets" role="group" aria-label="Interval presets">
          {INTERVAL_PRESETS.map(minutes => <button key={minutes} type="button"
            aria-pressed={Number(intervalValue) === minutes}
            className={Number(intervalValue) === minutes ? "selected" : ""}
            disabled={busy || readOnly}
            onClick={() => setIntervalValue(String(minutes))}>{intervalLabel(minutes)}</button>)}
        </div>
        <label className="standup-interval">Minutes
          <input type="number" min={1} max={10080} step={1} value={intervalValue}
            aria-label="Interval minutes" disabled={busy || readOnly}
            onChange={event => setIntervalValue(event.target.value)}/>
        </label>
        <div className="standup-settings-actions">
          <button type="button" className="primary" disabled={busy || readOnly || !dirty}
            onClick={() => void saveSettings()}>{busy ? "Saving…" : "Save schedule"}</button>
          {dirty && <span className="standup-unsaved" role="status" data-testid="standup-unsaved">Unsaved schedule changes</span>}
          <button type="button" className="outline-button" disabled={busy || readOnly}
            onClick={startCycleNow}>Start cycle now</button>
        </div>
      </div>
      {readOnly && <p className="standup-note" data-testid="standup-readonly">Read-only view: only admin and human operator roles can change the cadence.</p>}
    </section>}
    {payload && !cadenceEnabled && <p className="standup-paused" data-testid="standup-paused">
      Standup cadence is paused. Enable it and save to accept new briefs; existing briefs stay visible.</p>}

    {loading && !payload && <p className="standup-note" role="status">Loading standups…</p>}
    {payload && payload.periods.length === 0 && <div className="standup-empty" data-testid="standup-empty">
      <ClipboardList className="empty-icon" aria-hidden="true"/>
      <p>No standup briefs have been written yet.</p>
      <small>Agents publish their own standup briefs on their schedule; each brief appears here
        by standup period and author. Nothing to do here until an agent is connected.</small>
    </div>}
    {payload && payload.periods.length > 0 && <div className="standup-periods" data-testid="standup-periods">
      <section className="standup-history" data-testid="standup-history" aria-label="Standup history">
        <div className="standup-history-head">
          <h3>History</h3>
          <span className="standup-note">Most recent first</span>
        </div>
        <ol className="standup-history-list">
          {displayedPeriods.map(period => {
            const isCurrent = period.period_start === payload.current_period.start;
            const selected = activePeriod?.period_start === period.period_start;
            const count = period.updates.length;
            return <li key={period.period_start}>
              <button type="button" className={selected ? "standup-history-item selected" : "standup-history-item"}
                aria-pressed={selected} data-testid="standup-history-item"
                data-period={period.period_start} data-current={isCurrent ? "true" : "false"}
                onClick={() => choosePeriod(period.period_start)}>
                <span className="standup-history-label">{periodLabel(period)}</span>
                {isCurrent && <span className="standup-badge chip chip--accent">Current</span>}
                <span className="standup-history-count">{count} {count === 1 ? "brief" : "briefs"}</span>
              </button>
            </li>;
          })}
        </ol>
      </section>
      {activePeriod && <section className="standup-period" data-testid="standup-period"
        data-period={activePeriod.period_start}
        data-current={activePeriod.period_start === payload.current_period.start ? "true" : "false"}>
        <header className="standup-period-head">
          <h3>{periodLabel(activePeriod)}</h3>
          {activePeriod.period_start === payload.current_period.start && <span className="standup-badge chip chip--accent">Current</span>}
          <span className="standup-pcount">{activePeriod.updates.length} {activePeriod.updates.length === 1 ? "brief" : "briefs"}</span>
        </header>
        {authors.length === 0
          ? <p className="standup-none">No briefs yet for this period.</p>
          : <>
            <div className="standup-authors" role="group" aria-label="Agents who wrote a standup" data-testid="standup-authors">
              {authors.map(authorButton)}
            </div>
            {activeAuthor && <ul className="standup-updates" data-testid="standup-updates">
              {activeAuthor.updates.map(update => updateCard(update))}
            </ul>}
          </>}
      </section>}
    </div>}
    <ConfirmDialog open={confirmCycle} title="Start a new standup cycle now?"
      body="This moves the period boundary to now. Existing briefs stay in the history."
      confirmLabel="Start cycle" busy={busy}
      onConfirm={() => { setConfirmCycle(false);
        const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
        void saveSettings({anchor_at: now}); }}
      onCancel={() => { if (!busy) setConfirmCycle(false); }}/>
  </section>;
}
