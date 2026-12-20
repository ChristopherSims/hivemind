/**
 * Standup page: a read-only reader for the markdown briefs written by the
 * project's agents. The user never posts here; agents publish through their own
 * standup route. The view offers two-level perspective tabs (By period, By
 * author) with period or author context tabs and counts, a persistent markdown
 * reader with its .md download, a brief filter, and a docked schedule drawer
 * that is the only place schedule settings are edited. It never polls; it
 * refreshes on the shell's invalidation plus the explicit button.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {ClipboardList, Clock, Download, RefreshCw, Search} from "lucide-react";
import {api, ApiError} from "./api";
import {ConfirmDialog} from "./ConfirmDialog";
import {IntakeDrawer} from "./IntakeDrawer";
import type {IntakeSource} from "./intake-model";
import {SegmentList} from "./SegmentList";
import {MarkdownBrief} from "./markdown-brief";
import {
  INTERVAL_PRESETS, asStandupPayload, authorsAcrossPeriods, authorsInPeriod, briefDownloadName,
  briefHeading, defaultPeriodStart, formatClock, formatTimestamp, intervalLabel, matchesBriefQuery,
  periodLabel, periodsToDisplay, updateInitials,
  type StandupAuthorAcross, type StandupAuthorGroup, type StandupBriefItem,
  type StandupPayload, type StandupPeriod, type StandupUpdate,
} from "./standup-model";
import "./standup.css";
import "./primitives.css";

export type StandupViewProps = {
  project: string;
  role: string;
  refreshVersion?: number;
  permissionKey?: string;
  agents?: {id: string; display_name: string}[];
  onError?: (message: string) => void;
};

function errorMessage(cause: unknown) {
  return cause instanceof ApiError ? cause.message : String(cause);
}

function plural(count: number, one: string, many: string) {
  return count === 1 ? one : many;
}

function zoneKey(zone?: string | null) {
  if (!zone) return undefined;
  const key = zone.trim().toLowerCase();
  return key || undefined;
}

const SCHEDULE_ROLES = new Set(["admin", "human"]);
const INTERVAL_ERROR = "Interval must be a whole number of minutes between 1 and 10080.";

export function StandupView({project, role, refreshVersion = 0, permissionKey = "", agents = []}: StandupViewProps) {
  const [payload, setPayload] = useState<StandupPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [intervalValue, setIntervalValue] = useState("1440");
  const [selectedPeriod, setSelectedPeriod] = useState<string | null>(null);
  const [selectedAuthor, setSelectedAuthor] = useState<string | null>(null);
  const [selectedBriefId, setSelectedBriefId] = useState<string | null>(null);
  const [lens, setLens] = useState<"period" | "author">("period");
  const [query, setQuery] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [intake, setIntake] = useState<{project: string; source: IntakeSource} | null>(null);
  const activeIntake = intake && intake.project === project ? intake.source : null;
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
      setSelectedBriefId(null);
      setLens("period");
      setQuery("");
      setNotice("");
      setIntake(null);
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
  const totalBriefs = useMemo(() => payload
    ? payload.periods.reduce((total, period) => total + period.updates.length, 0) : 0, [payload]);
  const allAuthors = useMemo(() => authorsAcrossPeriods(displayedPeriods), [displayedPeriods]);

  const activePeriod = useMemo(() => {
    if (!payload) return null;
    const fallbackStart = defaultPeriodStart(payload);
    const wanted = selectedPeriod ?? fallbackStart;
    return displayedPeriods.find(period => period.period_start === wanted)
      ?? displayedPeriods.find(period => period.period_start === fallbackStart)
      ?? displayedPeriods[0]
      ?? null;
  }, [payload, displayedPeriods, selectedPeriod]);

  const periodAuthors = useMemo<StandupAuthorGroup[]>(
    () => activePeriod ? authorsInPeriod(activePeriod) : [], [activePeriod]);
  const periodAuthorCounts = useMemo(
    () => new Map<string, number>(periodAuthors.map(group => [group.key, group.updates.length] as [string, number])),
    [periodAuthors]);
  const periodFilteredAuthors = useMemo<StandupAuthorGroup[]>(() => {
    if (!activePeriod) return [];
    if (!query.trim()) return periodAuthors;
    return periodAuthors
      .map(group => ({
        ...group,
        updates: group.updates.filter(update => matchesBriefQuery(update, activePeriod, query)),
      }))
      .filter(group => group.updates.length > 0);
  }, [activePeriod, periodAuthors, query]);
  const periodFilteredCount = useMemo(
    () => periodFilteredAuthors.reduce((total, group) => total + group.updates.length, 0),
    [periodFilteredAuthors]);
  const periodTotalCount = activePeriod ? activePeriod.updates.length : 0;
  const activeAuthor = useMemo<StandupAuthorGroup | null>(() => {
    if (periodFilteredAuthors.length === 0) return null;
    return periodFilteredAuthors.find(author => author.key === selectedAuthor)
      ?? periodFilteredAuthors[0] ?? null;
  }, [periodFilteredAuthors, selectedAuthor]);

  const activeAuthorLens = useMemo<StandupAuthorAcross | null>(() => {
    if (allAuthors.length === 0) return null;
    return allAuthors.find(author => author.key === selectedAuthor) ?? allAuthors[0] ?? null;
  }, [allAuthors, selectedAuthor]);
  const authorFilteredItems = useMemo<StandupBriefItem[]>(() => {
    if (!activeAuthorLens) return [];
    if (!query.trim()) return activeAuthorLens.items;
    return activeAuthorLens.items.filter(item => matchesBriefQuery(item.update, item.period, query));
  }, [activeAuthorLens, query]);
  const activeAuthorBrief = useMemo<StandupBriefItem | null>(() => {
    if (authorFilteredItems.length === 0) return null;
    return authorFilteredItems.find(item => item.update.id === selectedBriefId)
      ?? authorFilteredItems[0];
  }, [authorFilteredItems, selectedBriefId]);

  async function saveSettings(extra: Record<string, unknown> = {}) {
    if (busy) return;
    const minutes = Number(intervalValue);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) {
      setError(INTERVAL_ERROR);
      setNotice("");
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
    setSelectedBriefId(null);
  }

  function chooseAuthorLens(key: string) {
    setSelectedAuthor(key);
    setSelectedBriefId(null);
  }

  function chooseLens(next: "period" | "author") {
    setLens(next);
    if (next === "author") setSelectedBriefId(null);
  }

  function clearFilter() {
    setQuery("");
  }

  function updateCard(update: StandupUpdate, period: StandupPeriod) {
    const isCurrent = payload?.current_period.start === period.period_start;
    const zone = zoneKey(update.agent_zone);
    return <article key={update.id} className="standup-update" data-testid="standup-update"
      data-update={update.id} data-agent={update.agent_id ?? "operator"} data-period={period.period_start}>
      <header className="standup-update-head">
        <span className="standup-avatar standup-avatar-lg" data-zone={zone} aria-hidden="true">
          {updateInitials(update)}
        </span>
        <div className="standup-who">
          <strong className="standup-author-name">{update.agent_name}</strong>
          <span className="standup-meta">
            {update.agent_zone && <span className="standup-zone-tag" data-zone={zone}>{update.agent_zone}</span>}
            {update.agent_zone ? " · " : ""}
            {formatTimestamp(update.created_at)} · {update.word_count} words
          </span>
          <span className="standup-period-line">
            {isCurrent ? "Current · " : ""}{periodLabel(period)}
          </span>
        </div>
        <a className="standup-download" data-testid="standup-download" href={update.markdown_url}
          download={briefDownloadName(update, period)}
          target="_blank" rel="noreferrer noopener"
          aria-label={`Download ${update.agent_name} standup as Markdown`}
          title={`Download ${update.agent_name} standup as Markdown`}>
          <Download className="ui-icon" aria-hidden="true"/> .md
        </a>
      </header>
      <div className="standup-brief"><MarkdownBrief markdown={update.markdown}/></div>
      {Boolean(update.attachments?.length) && <div className="standup-images" data-testid="standup-images">
        <SegmentList segments={update.attachments}/>
      </div>}
      <footer className="standup-foot">
        <span>Read-only brief, written by the agent and kept as a file.</span>
        {canManage && <button type="button" className="outline-button" data-testid="standup-triage"
          title="Create a proposed task from this brief"
          onClick={() => setIntake({project, source: {
            kind: "standup_update", id: update.id, revision: update.revision,
          }})}>Draft task</button>}
        {update.demo && <span className="standup-demo">Demo workspace</span>}
      </footer>
    </article>;
  }

  function authorButton(author: StandupAuthorGroup) {
    const selected = activeAuthor?.key === author.key;
    const count = periodAuthorCounts.get(author.key) ?? author.updates.length;
    const zone = zoneKey(author.agent_zone);
    return <button key={author.key} type="button"
      className={selected ? "standup-author selected" : "standup-author"}
      aria-pressed={selected} data-testid="standup-author" data-author={author.key}
      onClick={() => { setSelectedAuthor(author.key); setSelectedBriefId(null); }}>
      <span className="standup-avatar standup-avatar-sm" data-zone={zone} aria-hidden="true">
        {updateInitials({agent_name: author.agent_name})}
      </span>
      <span className="standup-author-text">
        <strong>{author.agent_name}</strong>
        <span className="standup-meta">
          {author.agent_zone ? `${author.agent_zone} · ` : ""}
          {count} {plural(count, "brief", "briefs")}
        </span>
      </span>
      {selected && <span className="standup-ab-tag">Reading</span>}
    </button>;
  }

  function statePanel(opts: {
    spinner?: boolean; kicker: string; title: string; body?: string;
    actionLabel?: string; onAction?: () => void;
  }) {
    return <div className="standup-state-panel">
      {opts.spinner && <span className="standup-spinner" aria-hidden="true"/>}
      <p className="standup-state-kicker">{opts.kicker}</p>
      <h3 className="standup-state-title">{opts.title}</h3>
      {opts.body && <p className="standup-state-body">{opts.body}</p>}
      {opts.actionLabel && opts.onAction && <button type="button" className="primary"
        onClick={opts.onAction}>{opts.actionLabel}</button>}
    </div>;
  }

  function noMatchPanel(scopeLabel: string) {
    const q = query.trim();
    return statePanel({
      kicker: "No matches",
      title: `No briefs match "${q}" in ${scopeLabel}.`,
      body: `Try a shorter term, or clear the filter to read every brief in ${scopeLabel}.`,
      actionLabel: "Clear filter",
      onAction: clearFilter,
    });
  }

  function renderReader() {
    if (!payload) return null;
    if (lens === "period") {
      if (!activePeriod) return null;
      if (periodFilteredAuthors.length === 0) {
        if (query.trim()) {
          return <div className="standup-reader is-state" id="standup-reader" data-testid="standup-reader">
            {noMatchPanel("this period")}
          </div>;
        }
        return <div className="standup-reader is-state" id="standup-reader" data-testid="standup-reader">
          {statePanel({
            kicker: "No briefs in this period",
            title: "No briefs yet for this period.",
            body: "Agents publish briefs on their own schedule. Choose another period in the history.",
          })}
        </div>;
      }
      if (!activeAuthor) return null;
      const label = `Standup brief reader. ${activeAuthor.agent_name}, ${periodLabel(activePeriod)}.`;
      return <section className="standup-reader" id="standup-reader" data-testid="standup-reader"
        aria-label={label}>
        <div className="standup-updates" data-testid="standup-updates">
          {activeAuthor.updates.map(update => updateCard(update, activePeriod))}
        </div>
      </section>;
    }
    if (!activeAuthorLens) {
      return <div className="standup-reader is-state" id="standup-reader" data-testid="standup-reader">
        {statePanel({
          kicker: "History is empty",
          title: "No standup briefs have been written yet.",
        })}
      </div>;
    }
    if (!activeAuthorBrief) {
      if (query.trim()) {
        return <div className="standup-reader is-state" id="standup-reader" data-testid="standup-reader">
          {noMatchPanel("this author perspective")}
        </div>;
      }
      return <div className="standup-reader is-state" id="standup-reader" data-testid="standup-reader">
        {statePanel({
          kicker: "No briefs by this author",
          title: `No briefs by ${activeAuthorLens.agent_name}.`,
        })}
      </div>;
    }
    const label = `Standup brief reader. ${activeAuthorBrief.update.agent_name}, ${periodLabel(activeAuthorBrief.period)}.`;
    return <section className="standup-reader" id="standup-reader" data-testid="standup-reader"
      aria-label={label}>
      <div className="standup-updates" data-testid="standup-updates">
        {updateCard(activeAuthorBrief.update, activeAuthorBrief.period)}
      </div>
    </section>;
  }

  function renderHistoryTabs() {
    if (!payload || !activePeriod) return null;
    if (lens === "period") {
      return <div className="standup-ptabs" role="tablist" aria-label="Standup periods"
        data-testid="standup-period-tabs">
        {displayedPeriods.map(period => {
          const isCurrent = period.period_start === payload.current_period.start;
          const selected = activePeriod.period_start === period.period_start;
          const count = period.updates.length;
          return <button key={period.period_start} type="button" role="tab"
            aria-selected={selected} aria-controls="standup-reader" tabIndex={selected ? 0 : -1}
            className={selected ? "standup-ptab is-active" : "standup-ptab"}
            data-testid="standup-history-item" data-period={period.period_start}
            data-current={isCurrent ? "true" : "false"} data-briefs={count}
            onClick={() => choosePeriod(period.period_start)}>
            <span className="standup-ptab-label">{periodLabel(period)}</span>
            <span className="standup-ptab-meta">
              {isCurrent && <span className="standup-current-badge">Current</span>}
              <span className="standup-ptab-count">{count} {plural(count, "brief", "briefs")}</span>
              {selected && <span className="standup-viewing">Viewing</span>}
            </span>
          </button>;
        })}
      </div>;
    }
    return <div className="standup-atabs" role="tablist" aria-label="Author perspectives"
      data-testid="standup-author-tabs">
      {allAuthors.map(author => {
        const selected = activeAuthorLens?.key === author.key;
        const count = author.items.length;
        const zone = zoneKey(author.agent_zone);
        return <button key={author.key} type="button" role="tab"
          aria-selected={selected} aria-controls="standup-reader" tabIndex={selected ? 0 : -1}
          className={selected ? "standup-atab is-active" : "standup-atab"}
          data-testid="standup-author-tab" data-author={author.key} data-briefs={count}
          onClick={() => chooseAuthorLens(author.key)}>
          <span className="standup-atab-top">
            <span className="standup-avatar standup-avatar-sm" data-zone={zone} aria-hidden="true">
              {updateInitials({agent_name: author.agent_name})}
            </span>
            <span className="standup-atab-name">{author.agent_name}</span>
          </span>
          <span className="standup-atab-meta">
            {author.agent_zone ? `${author.agent_zone} · ` : ""}
            {count} {plural(count, "brief", "briefs")}
            {selected && <> <span className="standup-viewing">Viewing</span></>}
          </span>
        </button>;
      })}
    </div>;
  }

  function renderContextBody() {
    if (!payload || !activePeriod) return null;
    if (lens === "period") {
      const isCurrent = activePeriod.period_start === payload.current_period.start;
      const noteText = query.trim()
        ? `${periodFilteredCount} of ${periodTotalCount} briefs match`
        : `${periodTotalCount} ${plural(periodTotalCount, "brief", "briefs")} in this period`;
      return <div className="standup-context-body" data-testid="standup-period"
        data-period={activePeriod.period_start} data-current={isCurrent ? "true" : "false"}>
        <p className="standup-ctx-label">
          <span className="standup-ctx-kicker">Agents who wrote a standup</span>
          <span className="standup-ctx-note">{noteText}</span>
        </p>
        {periodFilteredAuthors.length === 0
          ? (query.trim()
            ? <p className="standup-ctx-empty">No authors match the current filter in this period.</p>
            : <p className="standup-none">No briefs yet for this period.</p>)
          : <div className="standup-authors" role="group" aria-label="Agents who wrote a standup"
              data-testid="standup-authors">
            {periodFilteredAuthors.map(authorButton)}
          </div>}
      </div>;
    }
    if (!activeAuthorLens) {
      return <div className="standup-context-body" data-testid="standup-author-rows">
        <p className="standup-ctx-empty">No standup briefs have been written yet.</p>
      </div>;
    }
    const author = activeAuthorLens;
    const periodsTouched = new Set(author.items.map(item => item.period.period_start)).size;
    const noteText = query.trim()
      ? `${authorFilteredItems.length} of ${author.items.length} briefs match`
      : `${author.items.length} ${plural(author.items.length, "brief", "briefs")} across ${periodsTouched} ` +
        `${plural(periodsTouched, "period", "periods")}, most recent first`;
    return <div className="standup-context-body" data-testid="standup-author-rows">
      <p className="standup-ctx-label">
        <span className="standup-ctx-kicker">Briefs by {author.agent_name}</span>
        <span className="standup-ctx-note">{noteText}</span>
      </p>
      {authorFilteredItems.length === 0
        ? <p className="standup-ctx-empty">No briefs by {author.agent_name} match the current filter.</p>
        : <div className="standup-brief-rows" role="group"
            aria-label={`Standup briefs by ${author.agent_name}`} data-testid="standup-brief-rows">
          {authorFilteredItems.map(item => {
            const selected = activeAuthorBrief?.update.id === item.update.id;
            const isCurrent = payload.current_period.start === item.period.period_start;
            const zone = zoneKey(item.update.agent_zone ?? author.agent_zone);
            return <button key={item.update.id} type="button"
              className={selected ? "standup-brief-row is-active" : "standup-brief-row"}
              aria-pressed={selected} data-testid="standup-brief-row"
              data-brief={item.update.id} data-period={item.period.period_start}
              onClick={() => setSelectedBriefId(item.update.id)}>
              <span className="standup-avatar standup-avatar-sm" data-zone={zone} aria-hidden="true">
                {updateInitials(item.update)}
              </span>
              <span className="standup-br-text">
                <span className="standup-br-title">{briefHeading(item.update.markdown)}</span>
                <span className="standup-br-period">
                  {isCurrent ? "Current · " : ""}{periodLabel(item.period)}
                </span>
              </span>
              <span className="standup-br-meta">
                {formatTimestamp(item.update.created_at)} · {item.update.word_count} words
              </span>
              {selected && <span className="standup-viewing">Reading</span>}
            </button>;
          })}
        </div>}
    </div>;
  }

  const current = payload?.current_period;
  const cadenceEnabled = payload?.settings.enabled ?? true;
  const periodSub = `${displayedPeriods.length} ${plural(displayedPeriods.length, "period", "periods")} · history tabs`;
  const authorSub = `${allAuthors.length} ${plural(allAuthors.length, "author", "authors")} · briefs across periods`;
  const scopeText = !payload ? ""
    : lens === "author"
      ? (activeAuthorLens
        ? `${activeAuthorLens.items.length} ${plural(activeAuthorLens.items.length, "brief", "briefs")} by ${activeAuthorLens.agent_name}`
        : "No authors yet")
      : (totalBriefs === 0
        ? `${displayedPeriods.length} ${plural(displayedPeriods.length, "period", "periods")} · no briefs yet`
        : `${displayedPeriods.length} ${plural(displayedPeriods.length, "period", "periods")} · ` +
          `${totalBriefs} ${plural(totalBriefs, "brief", "briefs")} by ` +
          `${allAuthors.map(author => author.agent_name).join(", ")}`);
  const filterCount = !query.trim() ? ""
    : lens === "period"
      ? `${periodFilteredCount} of ${periodTotalCount} match`
      : `${authorFilteredItems.length} of ${activeAuthorLens?.items.length ?? 0} match`;
  const intervalInvalid = error === INTERVAL_ERROR;

  return <section className="standup-view" data-testid="standup" data-project={project} data-role={role}
    aria-busy={loading || busy} aria-label="Standup">
    <header className="surface-head standup-head">
      <div className="surface-head-text standup-head-text">
        <p className="standup-eyebrow"><span className="standup-eyebrow-mark" aria-hidden="true"/>Work · Standup</p>
        <h2><ClipboardList className="ui-icon" aria-hidden="true"/>Standup
          {payload && <span className="surface-count count-pill" data-testid="standup-count"
            title="Briefs in this window">{totalBriefs} {plural(totalBriefs, "brief", "briefs")}</span>}</h2>
        <p className="surface-head-note standup-note">Markdown briefs written by the project's agents, kept as files you can
          read and download. Pick a standup in the history, then pick whose brief to read.</p>
      </div>
      <div className="surface-head-actions standup-head-actions">
        <button type="button" className="outline-button" data-testid="standup-refresh"
          disabled={loading || busy} onClick={() => void load()}>
          <RefreshCw className="ui-icon" aria-hidden="true"/>Refresh</button>
        {payload && <button type="button"
          className={drawerOpen ? "outline-button standup-schedule-toggle is-open" : "outline-button standup-schedule-toggle"}
          aria-expanded={drawerOpen} aria-controls="standup-schedule-drawer"
          data-testid="standup-schedule-toggle" onClick={() => setDrawerOpen(open => !open)}>
          <Clock className="ui-icon" aria-hidden="true"/>Schedule
          <span className="standup-sched-chip">{cadenceEnabled ? intervalLabel(payload.settings.interval_minutes) : "Paused"}</span>
        </button>}
      </div>
    </header>

    {error && <p className="standup-error" role="alert" data-testid="standup-error">{error}</p>}
    {notice && <p className="standup-notice" role="status" data-testid="standup-notice">{notice}</p>}
    {payload && !cadenceEnabled && <p className="standup-paused" data-testid="standup-paused">
      Standup cadence is paused. Enable it and save to accept new briefs; existing briefs stay visible.</p>}

    {loading && !payload && <div className="standup-state-wrap" role="status">
      {statePanel({spinner: true, kicker: "Loading", title: "Loading standups...",
        body: "Reading the project's standup history and schedule."})}
    </div>}

    {payload && payload.periods.length > 0 && <div className="standup-persp-bar" data-testid="standup-persp-bar">
      <div className="standup-mode-tabs" role="tablist" aria-label="Standup perspectives"
        data-testid="standup-lens">
        <button type="button" role="tab" id="standup-lens-period" data-testid="standup-lens-period"
          data-mode="period" aria-selected={lens === "period"} aria-controls="standup-context"
          tabIndex={lens === "period" ? 0 : -1}
          className={lens === "period" ? "standup-mode-tab is-active" : "standup-mode-tab"}
          onClick={() => chooseLens("period")}>
          <span className="standup-mt-name">By period</span>
          <span className="standup-mt-sub">{periodSub}</span>
        </button>
        <button type="button" role="tab" id="standup-lens-author" data-testid="standup-lens-author"
          data-mode="author" aria-selected={lens === "author"} aria-controls="standup-context"
          tabIndex={lens === "author" ? 0 : -1}
          className={lens === "author" ? "standup-mode-tab is-active" : "standup-mode-tab"}
          onClick={() => chooseLens("author")}>
          <span className="standup-mt-name">By author</span>
          <span className="standup-mt-sub">{authorSub}</span>
        </button>
      </div>
      <div className="standup-filter-wrap">
        <Search className="standup-filter-icon" aria-hidden="true"/>
        <input type="search" id="standup-brief-filter" value={query} data-testid="standup-filter"
          placeholder="Filter briefs" aria-label="Filter briefs" autoComplete="off" spellCheck={false}
          onChange={event => setQuery(event.target.value)}/>
        {query.trim() && <span className="standup-filter-count" role="status"
          data-testid="standup-filter-count">{filterCount}</span>}
        {query && <button type="button" className="standup-filter-clear"
          data-testid="standup-clear-filter" onClick={clearFilter}>Clear</button>}
      </div>
    </div>}

    {payload && <div className={drawerOpen ? "standup-work" : "standup-work is-collapsed"}
      data-testid="standup-work">
      <section className="standup-context" id="standup-context" role="tabpanel"
        aria-labelledby={lens === "period" ? "standup-lens-period" : "standup-lens-author"}>
        {payload.periods.length === 0
          ? <div className="standup-empty" data-testid="standup-empty">
            <ClipboardList className="empty-icon" aria-hidden="true"/>
            <p>No standup briefs have been written yet.</p>
            <small>Agents publish their own standup briefs on their schedule; each brief appears here
              by standup period and author. Nothing to do here until an agent is connected.</small>
          </div>
          : <div className="standup-periods" data-testid="standup-periods">
            <div className="standup-history" data-testid="standup-history">
              <div className="standup-history-head">
                <h3>History</h3>
                <span className="standup-history-note">
                  <Clock className="standup-inline-icon" aria-hidden="true"/>Most recent first
                </span>
                <span className="standup-scope" data-testid="standup-scope">{scopeText}</span>
              </div>
              {payload.truncated && <p className="standup-truncated" data-testid="standup-truncated">
                Showing the latest {payload.limits.updates} briefs; this project has more.</p>}
              {renderHistoryTabs()}
            </div>
            {renderContextBody()}
            {renderReader()}
          </div>}
      </section>

      <aside className="standup-drawer" id="standup-schedule-drawer" data-testid="standup-settings"
        aria-label="Standup schedule" hidden={!drawerOpen}>
        <div className="standup-drawer-head">
          <div>
            <p className="standup-eyebrow"><span className="standup-eyebrow-mark" aria-hidden="true"/>Cadence</p>
            <h3>Schedule</h3>
          </div>
        </div>
        <p className="standup-sched-line" data-testid="standup-current">
          {intervalLabel(payload.settings.interval_minutes)} · current {formatTimestamp(current?.start)} to {formatClock(current?.end)}
          {current && <> · next {formatTimestamp(current.next_period_at)}</>}
        </p>
        {dirty && <div className="standup-sched-notes" aria-live="polite">
          <p className="standup-note-unsaved">
            <span className="standup-note-glyph" aria-hidden="true">!</span>
            <span data-testid="standup-unsaved">Unsaved schedule changes</span>
          </p>
        </div>}
        <label className="standup-check-row">
          <input type="checkbox" checked={enabled} disabled={busy || readOnly}
            onChange={event => { setEnabled(event.target.checked); if (error) setError(""); }}/>
          <span>Cadence enabled</span>
        </label>
        <p className="standup-field-help">Agents write briefs while the cadence is on.</p>
        <div className="standup-sched-block">
          <p className="standup-block-label" id="standup-preset-label">Interval presets</p>
          <div className="standup-presets" role="group" aria-label="Interval presets"
            aria-labelledby="standup-preset-label">
            {INTERVAL_PRESETS.map(minutes => {
              const selected = Number(intervalValue) === minutes;
              return <button key={minutes} type="button" aria-pressed={selected}
                className={selected ? "selected" : ""} disabled={busy || readOnly}
                onClick={() => { setIntervalValue(String(minutes)); if (error) setError(""); }}>
                {intervalLabel(minutes)}
              </button>;
            })}
          </div>
        </div>
        <div className="standup-sched-block">
          <label className="standup-interval-row" htmlFor="standup-interval-minutes">
            <span>Interval minutes</span>
            <input id="standup-interval-minutes" type="number" inputMode="numeric" min={1} max={10080} step={1}
              value={intervalValue} aria-label="Interval minutes" aria-invalid={intervalInvalid}
              aria-describedby="standup-interval-help" disabled={busy || readOnly}
              onChange={event => { setIntervalValue(event.target.value); if (error) setError(""); }}/>
          </label>
          <p className="standup-field-help" id="standup-interval-help">
            Whole minutes, 1 to 10080. Changes take effect at the next cycle.
          </p>
        </div>
        <div className="standup-settings-actions">
          <button type="button" className="primary" disabled={busy || readOnly || !dirty}
            onClick={() => void saveSettings()}>{busy ? "Saving..." : "Save schedule"}</button>
          <button type="button" className="outline-button" disabled={busy || readOnly}
            onClick={startCycleNow}>Start cycle now</button>
        </div>
        {readOnly && <p className="standup-readonly-note" data-testid="standup-readonly">
          Read-only view: only admin and human operator roles can change the cadence.</p>}
      </aside>
    </div>}

    <ConfirmDialog open={confirmCycle} title="Start a new standup cycle now?"
      body="This moves the period boundary to now. Existing briefs stay in the history."
      confirmLabel="Start cycle" busy={busy}
      onConfirm={() => { setConfirmCycle(false);
        const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
        void saveSettings({anchor_at: now}); }}
      onCancel={() => { if (!busy) setConfirmCycle(false); }}/>

    {activeIntake && <IntakeDrawer project={project} role={role} source={activeIntake}
      agents={agents.length ? agents : (payload?.agents ?? [])}
      onClose={() => setIntake(null)}/>}
  </section>;
}
