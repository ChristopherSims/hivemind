/**
 * Operations health dashboard (read-only).
 *
 * Action-first command board rendering exactly what
 * GET /v1/projects/{id}/operations-summary measured: a dominant Resample,
 * warning strip, canonical ingestion vs semantic/graph projection watermarks,
 * bounded job and delivery counters, heartbeat presence vs reported capture
 * health, a filterable run sample, and admin node-global metrics/telemetry.
 * Unknown and unavailable sections render as unknown -- never as healthy. The
 * component owns no SSE stream; the parent invalidates it through
 * `refreshVersion`. Wired by the dashboard owner at route /projects/{id}/operations.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {CheckCircle, RefreshCw, TriangleAlert} from "lucide-react";
import {Sparkline} from "./Sparkline";
import {
  CAPTURE_LABELS, DELIVERY_LABELS, DELIVERY_STATES, PRESENCE_LABELS,
  countLabel, derivedSampleLines, fetchOperationsSummary, filterRuns, hitRatio,
  lagLabel, lowerCountLabel, ratioLabel, sampleTimeLabel, secondsLabel, summarizeWarnings,
  unknownLabel, warningTitle, watermarkPercent, windowNote,
  type OperationsSummary, type PresenceState,
} from "./operations-dashboard";
import "./operations-dashboard.css";

export type OperationsDashboardAgent = {
  id: string;
  display_name: string;
  base_color_token?: string;
  effective_role?: string;
};

export type OperationsDashboardProps = {
  project: string;
  role: string;
  agents?: OperationsDashboardAgent[];
  /** Parent-driven invalidation; bump to refetch. No own SSE. */
  refreshVersion?: number;
  /** Changes with the permission context; fenced into the request scope. */
  permissionKey?: string;
  onError?: (message: string) => void;
  onOpenAgent?: (id: string) => void;
};

export function useOperationsSummary(options: {
  project: string; refreshVersion?: number; permissionKey?: string;
  onError?: (message: string) => void;
}) {
  const {project, refreshVersion = 0, permissionKey = "", onError} = options;
  const scope = JSON.stringify([project, permissionKey]);
  const activeScope = useRef(scope);
  activeScope.current = scope;
  const generation = useRef(0);
  const ticket = useRef(0);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const [summary, setSummary] = useState<OperationsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!project) { setSummary(null); setLoading(false); return; }
    const version = generation.current;
    const request = ++ticket.current;
    setLoading(true);
    try {
      const next = await fetchOperationsSummary(project);
      // Drop evidence for a superseded project/session/permission/unmount.
      if (version !== generation.current || request !== ticket.current
          || scope !== activeScope.current) return;
      setSummary(next);
      setError("");
    } catch (e) {
      if (version !== generation.current || request !== ticket.current
          || scope !== activeScope.current) return;
      // 401/403 already clear privileged UI via the shared authorization handler;
      // a failed read drops the previous evidence rather than going stale.
      setSummary(null);
      const message = String(e);
      setError(message);
      onErrorRef.current?.(message);
    } finally {
      if (version === generation.current) setLoading(false);
    }
  }, [project, scope]);

  useEffect(() => {
    generation.current++;
    setSummary(null);
    setError("");
    setLoading(true);
    return () => { generation.current++; };
  }, [scope]);

  useEffect(() => { void load(); }, [load, refreshVersion]);

  return {summary, loading, error, refresh: load};
}

function CountRow({label, value, tone, variant}: {
  label: string; value: number | null | undefined; tone?: string;
  variant?: "mc" | "dg";
}) {
  const className = `operations-count${variant ? ` operations-${variant}` : ""}${tone ? ` ${tone}` : ""}`;
  return <div className={className}>
    <span className="operations-count-label">{label}</span>
    <span className="operations-count-value">{countLabel(value)}</span>
  </div>;
}

function UnknownBox({reason, testId}: {reason?: string; testId?: string}) {
  return <p className="operations-unknown-box" data-testid={testId}>
    <span className="operations-unk-glyph" aria-hidden="true">?</span>{unknownLabel(reason)}
  </p>;
}

function OperationsBoard({summary, role, agents, onOpenAgent}: {
  summary: OperationsSummary; role: string; agents: OperationsDashboardAgent[];
  onOpenAgent?: (id: string) => void;
}) {
  const [pendingTrend, setPendingTrend] = useState<number[]>([]);
  const [runFilter, setRunFilter] = useState("");
  const filterRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const count = summary.jobs.project?.total.pending;
    if (typeof count === "number") {
      setPendingTrend(prev => [...prev.slice(-7), count]);
    }
  }, [summary]);

  const agentName = useCallback((id: string | null) =>
    (id && agents.find(agent => agent.id === id)?.display_name) || id || "Unknown agent",
  [agents]);

  const ingestion = summary.ingestion;
  const canonicalSeq = ingestion.canonical_through_ingestion_seq;
  const vector = ingestion.vector;
  const graph = ingestion.graph;
  const ingestionReady = ingestion.available && !!vector && !!graph;
  const canonicalPct = watermarkPercent(canonicalSeq, canonicalSeq);
  const vectorPct = vector ? watermarkPercent(vector.through_ingestion_seq, canonicalSeq) : null;
  const graphPct = graph ? watermarkPercent(graph.through_ingestion_seq, canonicalSeq) : null;
  const vectorLagging = !!vector && vector.available && vector.lag_ingestion_seq > 0;
  const graphLagging = !!graph && graph.available && graph.lag_ingestion_seq > 0;
  const readPath = ingestion.index_read_path === "dedicated" ? "dedicated index connection"
    : ingestion.index_read_path === "canonical_fallback" ? "canonical fallback" : "unknown";
  const graphProjection = ingestion.graph_projection ?? "unknown";
  const semanticEncoder = ingestion.semantic_encoder ?? "unknown";

  const jobs = summary.jobs;
  const delivery = summary.delivery;
  const runs = summary.runs;
  const sample = runs.sample ?? [];
  const filteredRuns = useMemo(
    () => filterRuns(sample, runFilter, agentName),
    [sample, runFilter, agentName],
  );
  const visibleRuns = filteredRuns.length;
  const totalRuns = sample.length;

  const clearFilter = () => {
    setRunFilter("");
    filterRef.current?.focus();
  };

  const metrics = summary.metrics;
  const errorRatioLabel = ratioLabel(metrics.error_ratio);
  const latencyLabel = secondsLabel(metrics.mean_request_seconds);
  const embedHit = hitRatio(metrics.embed_cache_hits, metrics.embed_cache_misses);
  const cursorHit = hitRatio(metrics.stream_cursor_cache_hits, metrics.stream_cursor_cache_misses);

  const warnings = summarizeWarnings(summary.warnings);
  const hasWarnings = summary.warnings.length > 0;

  return <>
    <section className="operations-warn" data-testid="operations-warnings"
             data-kind={hasWarnings ? "warn" : "clear"}
             aria-labelledby="operations-warn-title">
      <span className="operations-warn-mark" aria-hidden="true">
        {hasWarnings
          ? <TriangleAlert/>
          : <CheckCircle/>}
      </span>
      <div className="operations-warn-body" aria-live="polite">
        <h2 className="operations-warn-h" id="operations-warn-title">Degraded-service warnings</h2>
        {warnings.length === 0
          ? <p className="operations-warn-quiet" data-testid="operations-no-warnings">
              No measured warnings in this sample.</p>
          : <ul className="operations-warn-list">
              {warnings.map(warning =>
                <li key={warning.code} className="operations-warning"
                    data-testid="operations-warning" data-code={warning.code}>
                  <p className="operations-warn-title">
                    {warning.title}
                    {warning.count !== null && <span className="operations-warn-count"> · {warning.count}</span>}
                  </p>
                  <p className="operations-warn-msg">{warning.message}</p>
                </li>)}
            </ul>}
      </div>
      <div className="operations-warn-status" role="group" aria-label="Derived status from this sample">
        <span className="operations-warn-cap">Derived from sample</span>
        {derivedSampleLines(summary).map(line =>
          <p key={line} className="operations-warn-row">{line}</p>)}
      </div>
    </section>

    <div className="operations-kpi-grid">
      <section className="operations-card operations-card-ingest" data-testid="operations-ingestion"
               data-available={ingestion.available ? "true" : "false"}
               aria-labelledby="operations-ingest-title">
        <header className="operations-card-head">
          <h2 id="operations-ingest-title">Canonical ingestion and projections</h2>
          <span className="operations-scope-tag">Project scope</span>
        </header>
        {ingestionReady && vector && graph
          ? <div className="operations-known">
              <p className="operations-wm-cap">Watermark vs canonical head at seq {canonicalSeq ?? "Unknown"}</p>
              <ul className="operations-wm-list">
                <li className="operations-wm-row" data-testid="operations-canonical">
                  <div className="operations-wm-top">
                    <span className="operations-wm-name">Canonical ingestion</span>
                    <span className="operations-wm-val">through seq {canonicalSeq ?? "Unknown"}</span>
                  </div>
                  <div className="operations-wm-track" aria-hidden="true">
                    {canonicalPct !== null &&
                      <span className="operations-wm-fill" style={{width: `${canonicalPct.toFixed(1)}%`}}/>}
                  </div>
                </li>
                <li className={`operations-wm-row${vectorLagging ? " is-lag" : ""}`}
                    data-testid="operations-vector">
                  <div className="operations-wm-top">
                    <span className="operations-wm-name">Semantic / vector</span>
                    <span className="operations-wm-val">
                      through seq {vector.available ? vector.through_ingestion_seq : "Unknown"} ·{" "}
                      {lagLabel(vector)}
                    </span>
                  </div>
                  <div className="operations-wm-track" aria-hidden="true">
                    {vector.available && vectorPct !== null &&
                      <span className="operations-wm-fill" style={{width: `${vectorPct.toFixed(1)}%`}}/>}
                  </div>
                </li>
                <li className={`operations-wm-row${graphLagging ? " is-lag" : ""}`}
                    data-testid="operations-graph">
                  <div className="operations-wm-top">
                    <span className="operations-wm-name">Graph projection</span>
                    <span className="operations-wm-val">
                      through seq {graph.available ? graph.through_ingestion_seq : "Unknown"} ·{" "}
                      {lagLabel(graph)}
                    </span>
                  </div>
                  <div className="operations-wm-track" aria-hidden="true">
                    {graph.available && graphPct !== null &&
                      <span className="operations-wm-fill" style={{width: `${graphPct.toFixed(1)}%`}}/>}
                  </div>
                </li>
              </ul>
              <p className="operations-read-path" data-testid="operations-read-path">
                Retrieval read path: {readPath} · graph projection {graphProjection} · semantic encoder{" "}
                {semanticEncoder}.
              </p>
            </div>
          : <UnknownBox reason={ingestion.reason} testId="operations-ingestion-unknown"/>}
      </section>

      <section className="operations-card" data-testid="operations-jobs"
               data-available={jobs.available ? "true" : "false"}
               aria-labelledby="operations-index-title">
        <header className="operations-card-head">
          <h2 id="operations-index-title">Indexing queue</h2>
          <span className="operations-scope-tag">Project scope</span>
        </header>
        {jobs.available && jobs.project
          ? <div className="operations-known" data-testid="operations-jobs-project" data-scope="project">
              <div className="operations-idx-lead">
                <span className="operations-idx-k">Pending (project)</span>
                <span className="operations-idx-v">{countLabel(jobs.project.total.pending)}</span>
              </div>
              <div className="operations-idx-pair">
                <div className="operations-idx-stat">
                  <span className="operations-idx-k">Done (project)</span>
                  <span className="operations-idx-v">{countLabel(jobs.project.total.done)}</span>
                </div>
                <div className={`operations-idx-stat${jobs.project.total.dead ? " is-bad" : ""}`}>
                  <span className="operations-idx-k">Dead (project)</span>
                  <span className="operations-idx-v">{countLabel(jobs.project.total.dead)}</span>
                </div>
              </div>
              <div className="operations-spark-wrap">
                <Sparkline values={pendingTrend} label="Pending indexing jobs trend"/>
                <p className="operations-spark-cap">
                  Pending trend · {pendingTrend.length >= 2
                    ? `last ${pendingTrend.length} samples`
                    : "needs a second sample"}
                </p>
              </div>
              <p className="operations-note">Project scope only.
                {Object.entries(jobs.project.by_kind).map(([kind, counts]) =>
                  <span key={kind} data-testid={`operations-jobs-kind-${kind}`}>
                    {" "}{kind}: {counts.pending} pending / {counts.dead} dead.
                  </span>)}
              </p>
            </div>
          : <UnknownBox reason={jobs.reason} testId="operations-jobs-unknown"/>}
        {role === "admin" && jobs.global &&
          <p className="operations-note" data-testid="operations-jobs-global">
            Global (all projects, administrator only):{" "}
            {Object.entries(jobs.global.by_state)
              .map(([state, count]) => `${state} ${count}`).join(", ") || "no jobs"}.
          </p>}
      </section>

      <section className="operations-card" data-testid="operations-delivery"
               data-available={delivery.available ? "true" : "false"}
               aria-labelledby="operations-delivery-title">
        <header className="operations-card-head">
          <h2 id="operations-delivery-title">Delivery queue</h2>
          <span className="operations-scope-tag">Project scope</span>
        </header>
        {delivery.available && delivery.states
          ? <div className="operations-known">
              <dl className="operations-del-grid" data-testid="operations-delivery-states">
                {DELIVERY_STATES.map(state => {
                  const count = delivery.states![state];
                  const warn = (state === "dead_letter" || state === "expired")
                    && typeof count === "number" && count > 0;
                  return <div key={state} className={`operations-del-item${warn ? " is-warn" : ""}`}>
                    <dt>{DELIVERY_LABELS[state]}</dt>
                    <dd>{countLabel(count)}</dd>
                  </div>;
                })}
              </dl>
              <p className="operations-note">
                Counts cover the newest bounded window of messages visible to the requesting
                principal; they are not a global queue total.
              </p>
              {windowNote(delivery.scanned, delivery.limit, delivery.truncated) &&
                <p className="operations-trunc-note" data-testid="operations-delivery-truncated">
                  {windowNote(delivery.scanned, delivery.limit, delivery.truncated)}
                </p>}
            </div>
          : <UnknownBox reason={delivery.reason} testId="operations-delivery-unknown"/>}
      </section>
    </div>

    <section className="operations-card operations-runs-card" data-testid="operations-runs"
             data-available={runs.available ? "true" : "false"}
             aria-labelledby="operations-runs-title">
      <header className="operations-card-head">
        <h2 id="operations-runs-title">Runs: presence and capture</h2>
        <span className="operations-scope-tag">Project scope</span>
      </header>
      {runs.available && runs.presence && runs.capture
        ? <div className="operations-known">
            <p className="operations-note operations-run-note" data-testid="operations-runs-note">
              {runs.presence_note
                ?? "Presence reflects heartbeat recency only; an online run is not evidence of verified capture."}
            </p>
            <div className="operations-run-groups">
              <div className="operations-run-group" data-testid="operations-presence">
                <p className="operations-group-cap">Presence <span>heartbeat recency only</span></p>
                <dl className="operations-kv-row">
                  {(Object.keys(PRESENCE_LABELS) as PresenceState[]).map(state =>
                    <div key={state} className="operations-kv">
                      <dt>{PRESENCE_LABELS[state]}</dt>
                      <dd>{countLabel(runs.presence![state])}</dd>
                    </div>)}
                </dl>
              </div>
              <div className="operations-run-group" data-testid="operations-capture">
                <p className="operations-group-cap">Capture <span>reported vs measured</span></p>
                <dl className="operations-kv-row">
                  {(Object.keys(CAPTURE_LABELS) as (keyof typeof CAPTURE_LABELS)[]).map(state =>
                    <div key={state}
                         className={`operations-kv${state === "gaps" && runs.capture![state] ? " is-warn" : ""}`}>
                      <dt>Capture: {CAPTURE_LABELS[state].toLowerCase()}</dt>
                      <dd>{countLabel(runs.capture![state])}</dd>
                    </div>)}
                </dl>
              </div>
            </div>
            {runs.sample_truncated &&
              <p className="operations-trunc-note" data-testid="operations-runs-truncated">
                Sample shows the newest {runs.sample_limit} runs; buckets cover {runs.scanned}.
              </p>}
            <div className="operations-runs-tools">
              <label htmlFor="operations-run-filter">Filter runs</label>
              <input id="operations-run-filter" ref={filterRef} data-testid="operations-runs-filter"
                     type="search" autoComplete="off" placeholder="Run id or agent"
                     value={runFilter} onChange={event => setRunFilter(event.target.value)}/>
              <button type="button" className="operations-btn-line operations-btn-sm"
                      data-testid="operations-runs-filter-clear" onClick={clearFilter}>Clear</button>
              <span className="operations-run-count" data-testid="operations-runs-count" aria-live="polite">
                {visibleRuns} of {totalRuns} runs
              </span>
            </div>
            {totalRuns === 0
              ? <p className="operations-no-match" data-testid="operations-runs-empty">
                  No runs in this sample.</p>
              : visibleRuns === 0
                ? <div className="operations-no-match" data-testid="operations-runs-no-match">
                    <p>No runs match this filter.</p>
                    <button type="button" className="operations-btn-line operations-btn-sm"
                            data-testid="operations-runs-filter-clear-2" onClick={clearFilter}>
                      Clear filter</button>
                  </div>
                : <div className="operations-table-wrap">
                    <table className="operations-runs-table" data-testid="operations-runs-sample"
                           aria-label="Run sample: presence and capture">
                      <colgroup>
                        <col style={{width: "34%"}}/><col style={{width: "17%"}}/>
                        <col style={{width: "11%"}}/><col style={{width: "10%"}}/>
                        <col style={{width: "9%"}}/><col style={{width: "19%"}}/>
                      </colgroup>
                      <thead><tr>
                        <th scope="col">Run</th><th scope="col">Agent</th><th scope="col">Status</th>
                        <th scope="col">Presence</th><th scope="col">Capture</th><th scope="col">Last seen</th>
                      </tr></thead>
                      <tbody>{filteredRuns.map(run =>
                        <tr key={run.id} data-testid="operations-run" data-run-id={run.id}
                            data-presence={run.presence} data-capture={run.capture_state}>
                          <td className="operations-cell-run" data-label="Run">
                            <span className="operations-run-id">{run.id}</span></td>
                          <td className="operations-cell-agent" data-label="Agent">
                            {onOpenAgent && run.agent_id
                              ? <button type="button" className="operations-agent-btn"
                                        onClick={() => run.agent_id && onOpenAgent(run.agent_id)}>
                                  {agentName(run.agent_id)}</button>
                              : <span>{agentName(run.agent_id)}</span>}
                          </td>
                          <td data-label="Status">
                            <span className="operations-st">{run.status ?? "unknown"}</span></td>
                          <td data-label="Presence">
                            <span className="operations-st">{PRESENCE_LABELS[run.presence]}</span></td>
                          <td data-label="Capture">
                            <span className={`operations-st${run.capture_state === "unknown" ? " is-unknown" : ""}`}>
                              {CAPTURE_LABELS[run.capture_state]}</span></td>
                          <td className="operations-cell-seen" data-label="Last seen">
                            <span className="operations-seen">{sampleTimeLabel(run.last_seen_at)}</span></td>
                        </tr>)}
                      </tbody>
                    </table>
                  </div>}
          </div>
        : <UnknownBox reason={runs.reason} testId="operations-runs-unknown"/>}
    </section>

    {role === "admin" &&
      <div className="operations-admin-grid">
        <section className="operations-card" data-testid="operations-metrics"
                 data-available={metrics.available ? "true" : "false"}
                 aria-labelledby="operations-metrics-title">
          <header className="operations-card-head">
            <h2 id="operations-metrics-title">Server process metrics</h2>
            <span className="operations-scope-tag is-node">Admin · node-global</span>
          </header>
          {metrics.available
            ? <div className="operations-known">
                <div className="operations-mc-grid" data-testid="operations-metrics-http">
                  <CountRow variant="mc" label="Requests (node)" value={metrics.http_requests_total}/>
                  <CountRow variant="mc" label="5xx responses" value={metrics.http_errors_total}
                            tone={metrics.http_errors_total ? "bad" : ""}/>
                </div>
                <dl className="operations-derived-grid" data-testid="operations-metrics-derived">
                  <div className="operations-derived-row" data-testid="operations-metrics-error-ratio">
                    <dt className="operations-dk">Error ratio</dt>
                    <dd className={`operations-dv${errorRatioLabel === "Unknown" ? " is-unknown" : ""}`}>
                      {errorRatioLabel}</dd>
                  </div>
                  <div className="operations-derived-row" data-testid="operations-metrics-latency">
                    <dt className="operations-dk">Mean request time</dt>
                    <dd className={`operations-dv${latencyLabel === "Unknown" ? " is-unknown" : ""}`}>
                      {latencyLabel}</dd>
                  </div>
                  <div className="operations-derived-row" data-testid="operations-metrics-embed-cache">
                    <dt className="operations-dk">Embedding cache</dt>
                    <dd className={`operations-dv${embedHit === null ? " is-unknown" : ""}`}>
                      {ratioLabel(embedHit)} hit</dd>
                  </div>
                  <div className="operations-derived-row" data-testid="operations-metrics-cursor-cache">
                    <dt className="operations-dk">Stream cursor cache</dt>
                    <dd className={`operations-dv${cursorHit === null ? " is-unknown" : ""}`}>
                      {ratioLabel(cursorHit)} hit</dd>
                  </div>
                </dl>
                <p className="operations-note" data-testid="operations-metrics-queues">
                  Pending index jobs (node):{" "}
                  {Object.entries(metrics.pending_index_jobs ?? {}).map(([kind, count]) =>
                    <span key={kind}>{kind} {lowerCountLabel(count)}. </span>)}
                  Telemetry queued {lowerCountLabel(metrics.telemetry_queued_spans)} ·{" "}
                  dropped {lowerCountLabel(metrics.telemetry_dropped_spans_total)} ·{" "}
                  commit listener failures {lowerCountLabel(metrics.commit_listener_failures_total)}.
                </p>
                <p className="operations-scope-note" data-testid="operations-metrics-scope">
                  {metrics.scope_note
                    ?? "Process-global counters for this server process, not this project."}
                </p>
                <p className="operations-explain">
                  These are process-global counters for this server, not this project's work -- the
                  "Pending (project)" figures above are the project reading. Counters accumulate
                  since process start and reset on restart, so the mean request time is a lifetime
                  average, not a windowed latency. A ratio of "Unknown" means nothing was measured
                  yet; it is never shown as 0%.
                </p>
              </div>
            : <UnknownBox reason={metrics.reason} testId="operations-metrics-unknown"/>}
        </section>

        <section className="operations-card" data-testid="operations-telemetry"
                 data-available={summary.telemetry.available ? "true" : "false"}
                 aria-labelledby="operations-telemetry-title">
          <header className="operations-card-head">
            <h2 id="operations-telemetry-title">Diagnostics (telemetry)</h2>
            <span className="operations-scope-tag is-node">Admin</span>
          </header>
          {summary.telemetry.available
            ? <div className="operations-known">
                <div className="operations-dg-grid">
                  <CountRow variant="dg" label="Queued" value={summary.telemetry.queued}/>
                  <CountRow variant="dg" label="Dropped (node-wide)" value={summary.telemetry.dropped}
                            tone={summary.telemetry.dropped ? "bad" : ""}/>
                </div>
                <p className="operations-dg-note">
                  {summary.telemetry.enabled ? "Enabled" : "Disabled"} ·{" "}
                  {summary.telemetry.content_capture ? "content capture on" : "content capture off"} ·
                  delivery {summary.telemetry.delivery ?? "unknown"}. Diagnostics are not execution evidence.
                </p>
                <p className="operations-note">
                  Null is not zero: a dropped count of Unknown means nothing was measured for this process.
                </p>
              </div>
            : <UnknownBox reason={summary.telemetry.reason} testId="operations-telemetry-unknown"/>}
        </section>
      </div>}
  </>;
}

export function OperationsDashboard({project, role, agents = [], refreshVersion = 0,
  permissionKey = "", onError, onOpenAgent}: OperationsDashboardProps) {
  const {summary, loading, error, refresh} = useOperationsSummary({
    project, refreshVersion, permissionKey: JSON.stringify([role, permissionKey]), onError});

  return <div className="operations-dashboard" data-testid="operations-dashboard"
              data-project={project} data-role={role}>
    <header className="operations-deck" aria-label="Operations command deck">
      <div className="operations-deck-main">
        <p className="operations-eyebrow">
          <span className="operations-eyebrow-mark" aria-hidden="true"/>PROJECT OPERATIONS
        </p>
        <h1>Measured health, and what is unknown.</h1>
        {summary
          ? <p className="operations-sample" data-testid="operations-generated-at">
              Sampled {sampleTimeLabel(summary.generated_at_unix_seconds)} · scope {summary.scope} ·
              role {summary.role}</p>
          : loading
            ? <p className="operations-sample is-busy">Sampling... · scope project · role {role}</p>
            : <p className="operations-sample">No sample · scope project · role {role}</p>}
      </div>
      <div className="operations-deck-controls">
        <div className="operations-resample-wrap">
          <button type="button" data-testid="operations-refresh"
                  className={`operations-resample${loading ? " is-busy" : ""}`}
                  disabled={loading} aria-busy={loading ? "true" : "false"}
                  onClick={() => void refresh()}>
            <RefreshCw className="operations-resample-icon" aria-hidden="true"/>
            <span>{loading ? "Sampling..." : "Resample"}</span>
          </button>
          <p className="operations-resample-hint">Refetches the summary · no live stream</p>
        </div>
      </div>
    </header>

    {error &&
      <section className="operations-panel operations-panel-error" role="alert"
               data-testid="operations-error">
        <p className="operations-panel-title">The operations summary could not be read.</p>
        <p className="operations-panel-note">{error}</p>
      </section>}

    {!summary && loading &&
      <section className="operations-panel" data-testid="operations-loading" aria-live="polite">
        <p className="operations-panel-eyebrow">
          <span className="operations-spinner" aria-hidden="true"/>Operations summary
        </p>
        <p className="operations-panel-title">Sampling...</p>
        <p className="operations-panel-note">
          Refetching the operations summary. Sections are not rendered until the sample returns,
          so nothing here is fabricated or stale.
        </p>
      </section>}

    {!summary && !loading && !error &&
      <section className="operations-panel" data-testid="operations-empty">
        <p className="operations-panel-eyebrow">Operations summary</p>
        <p className="operations-panel-title">No operations evidence.</p>
        <p className="operations-panel-note">
          The summary returned no measured sections for this sample. Nothing is shown as healthy,
          zero or offline in its place.
        </p>
      </section>}

    {summary &&
      <OperationsBoard summary={summary} role={role} agents={agents} onOpenAgent={onOpenAgent}/>}
  </div>;
}

export {warningTitle};
