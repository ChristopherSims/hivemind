/**
 * Delivery-queue inspector.
 *
 * Reads one bounded page of `/v1/conversations` (the messages this principal may
 * read, each with the server's derived `delivery_status`) and lets an authorized
 * operator requeue a dead-letter message. Requeueing is the only mutation: lease
 * renewal and forced attempts are runtime behaviour, not operator knobs.
 *
 * A refusal is rendered as a refusal. `GET /v1/conversations` demands an
 * admin/observer grant or an agent's own conversation, so a plain human principal
 * sees "not permitted", never an empty queue that looks healthy.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {RefreshCw, RotateCcw, Truck} from "lucide-react";
import {api, ApiError} from "./api";
import {
  canInspect, canRequeue, deliveryCounts, filterDelivery, leaseLabel, MAX_PAGES,
  nextAttemptLabel, needsAttention, pageQuery, recentHistory, routeLabel, shouldPage,
  attemptLabel, windowLabel, DELIVERY_LABEL,
  type DeliveryItem, type DeliveryPage, type DeliveryStatus,
} from "./delivery-inspector";
import "./delivery-inspector.css";

export type DeliveryInspectorProps = {
  project: string;
  role: string;
  viewerAgentId?: string | null;
  agents?: {id: string; display_name: string}[];
  refreshVersion?: number;
  permissionKey?: string;
  onError?: (message: string) => void;
};

export function DeliveryInspector({project, role, viewerAgentId = null, agents = [],
  refreshVersion = 0, permissionKey = "", onError}: DeliveryInspectorProps) {
  const [items, setItems] = useState<DeliveryItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [denied, setDenied] = useState(false);
  const [scanned, setScanned] = useState(0);
  const [capped, setCapped] = useState(false);
  const [statuses, setStatuses] = useState<DeliveryStatus[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const generation = useRef(0);
  const mounted = useRef(true);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const permitted = canInspect(role);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    if (!permitted) {
      setItems(null);
      setLoading(false);
      setDenied(true);
      return;
    }
    const ticket = ++generation.current;
    setLoading(true);
    try {
      // Follow the canonical `next_before` cursor up to a stated cap: a count over
      // an unexamined window would misreport the queue it exists to report.
      const collected: DeliveryItem[] = [];
      let cursor: number | null = null;
      let pages = 0;
      let capped = false;
      while (true) {
        const page: DeliveryPage = await api<DeliveryPage>(
          `projects/${encodeURIComponent(project)}/conversations${pageQuery(cursor)}`,
          "GET", undefined, undefined, undefined, {signal});
        if (!mounted.current || ticket !== generation.current) return;
        if (!page || !Array.isArray(page.items)) {
          setItems(null);
          setDenied(false);
          setError("The conversations response was not understood.");
          return;
        }
        // Pages arrive newest-first per page; de-duplicate in case a row moved.
        for (const item of page.items) {
          if (!collected.some(existing => existing.id === item.id)) collected.push(item);
        }
        pages += 1;
        const nextCursor = typeof page.next_before === "number" ? page.next_before : null;
        if (!shouldPage(nextCursor, pages)) {
          capped = nextCursor !== null;
          break;
        }
        cursor = nextCursor;
      }
      setItems(collected);
      setScanned(collected.length);
      setCapped(capped);
      setDenied(false);
      setError("");
    } catch (cause) {
      if (!mounted.current || ticket !== generation.current) return;
      setItems(null);
      setSelected(null);
      if (cause instanceof ApiError && (cause.status === 403 || cause.status === 401)) {
        // A role refusal is not a read fault; the panel must not imply the queue is
        // empty or broken when the truth is "you may not read it".
        setDenied(true);
        setError("");
      } else {
        const message = cause instanceof ApiError ? cause.message : String(cause);
        setDenied(false);
        setError(message);
        onErrorRef.current?.(message);
      }
    } finally {
      if (mounted.current && ticket === generation.current) setLoading(false);
    }
  }, [project, permitted]);

  useEffect(() => {
    setItems(null);
    setSelected(null);
    setStatuses(null);
    setScanned(0);
    setCapped(false);
    void load();
  }, [load, permissionKey, refreshVersion]);

  const all = useMemo(() => items ?? [], [items]);
  const counts = useMemo(() => deliveryCounts(all), [all]);
  const attention = counts.filter(count => count.attention)
    .reduce((total, count) => total + count.count, 0);
  const visible = useMemo(() => filterDelivery(all, statuses), [all, statuses]);
  const current = visible.find(item => item.id === selected) ?? null;
  const agentName = useCallback(
    (id: string) => agents.find(agent => agent.id === id)?.display_name ?? id, [agents]);

  const requeue = useCallback(async (item: DeliveryItem) => {
    setActionError("");
    setBusy(item.id);
    try {
      const updated = await api<DeliveryItem>(
        `messages/${encodeURIComponent(item.id)}:requeue`, "POST",
        {expected_revision: item.revision});
      if (!mounted.current) return;
      setItems(currentItems => currentItems?.map(entry =>
        entry.id === updated.id ? {...entry, ...updated} : entry) ?? [updated]);
    } catch (cause) {
      if (!mounted.current) return;
      const message = cause instanceof ApiError ? cause.message : String(cause);
      setActionError(message);
      // A stale fence means the row moved; reload so the queue reflects reality.
      if (cause instanceof ApiError && (cause.status === 409 || cause.status === 412)) void load();
    } finally {
      if (mounted.current) setBusy(null);
    }
  }, [load]);

  return <section className="delivery-inspector" data-testid="delivery-inspector"
    data-project={project} aria-busy={loading} aria-label="Delivery queue inspector">
    <header className="delivery-head">
      <div>
        <h2><Truck className="ui-icon" aria-hidden="true"/>Delivery queue</h2>
        <p className="delivery-note">
          Messages this principal may read, with the server's derived delivery state.
          Requeue is the only operator action; lease renewal and forced attempts are
          runtime behaviour, not knobs.
        </p>
      </div>
      <button type="button" className="outline-button" disabled={loading || denied}
        onClick={() => void load()}><RefreshCw className="ui-icon" aria-hidden="true"/>Refresh</button>
    </header>

    {denied
      ? <p className="delivery-denied" data-testid="delivery-denied">
          The delivery queue is not readable by this session. Reading it requires an
          administrator or observer grant (or an agent's own conversation). Nothing
          here is measured, so no count is shown.
        </p>
      : <>
          {error && <p className="delivery-error" role="alert" data-testid="delivery-error">{error}</p>}
          {actionError && <p className="delivery-error" role="alert"
            data-testid="delivery-action-error">{actionError}</p>}

          <div className="delivery-chips" role="group" aria-label="Filter delivery state"
            data-testid="delivery-counts">
            <button type="button" className={statuses === null ? "selected" : ""}
              aria-pressed={statuses === null}
              onClick={() => setStatuses(null)}>All<span className="delivery-chip-count">
                {all.length}</span></button>
            {counts.map(count => <button key={count.status} type="button"
              data-attention={count.attention ? "true" : "false"}
              className={statuses?.length === 1 && statuses[0] === count.status ? "selected" : ""}
              aria-pressed={statuses?.length === 1 && statuses[0] === count.status}
              onClick={() => { setStatuses([count.status]); setSelected(null); }}>
              {count.label}<span className="delivery-chip-count">{count.count}</span></button>)}
          </div>

          {items && <p className={`delivery-window${capped ? " capped" : ""}`}
            data-testid="delivery-window" data-capped={capped ? "true" : "false"}>
            {windowLabel(scanned, capped)}
            {capped && ` Examined ${MAX_PAGES} pages.`}</p>}

          {attention > 0 && <p className="delivery-alert" data-testid="delivery-attention">
            {attention} message{attention === 1 ? "" : "s"} need an operator: dead-letter or
            expired. Retry-wait and leased rows are normal operation.
          </p>}

          {loading && !items
            ? <p className="delivery-note" role="status">Reading delivery queue…</p>
            : visible.length === 0
              ? <p className="delivery-empty" data-testid="delivery-empty">
                  {items && items.length > 0
                    ? "No messages match this state."
                    : "No messages are visible to this principal in the current window."}</p>
              : <ul className="delivery-list" data-testid="delivery-list">
                  {visible.map(item => <li key={item.id} className="delivery-row"
                    data-testid="delivery-row" data-message={item.id}
                    data-status={item.delivery_status}>
                    <button type="button" className="delivery-row-main"
                      onClick={() => setSelected(item.id === selected ? null : item.id)}>
                      <span className="delivery-state" data-state={item.delivery_status}>
                        {DELIVERY_LABEL[item.delivery_status]}</span>
                      <span className="delivery-route">{routeLabel(item)}</span>
                      <span className="delivery-meta">{attemptLabel(item)} ·{" "}
                        {nextAttemptLabel(item)}</span>
                    </button>
                  </li>)}
                </ul>}

          {current && <aside className="delivery-detail" data-testid="delivery-detail"
            data-message={current.id}>
            <header>
              <h3>{routeLabel(current)}</h3>
              <button type="button" onClick={() => setSelected(null)}
                aria-label="Close message detail">×</button>
            </header>
            <dl className="delivery-facts">
              <div><dt>State</dt><dd>{DELIVERY_LABEL[current.delivery_status]}</dd></div>
              <div><dt>Attempts</dt><dd>{attemptLabel(current)}</dd></div>
              <div><dt>Next attempt</dt><dd>{nextAttemptLabel(current)}</dd></div>
              <div><dt>Lease</dt><dd>{leaseLabel(current)}</dd></div>
              <div><dt>From</dt><dd>{agentName(current.from)}</dd></div>
              <div><dt>To</dt><dd>{agentName(current.to)}</dd></div>
              {current.claim_run_id && <div><dt>Claimed by run</dt><dd>{current.claim_run_id}</dd></div>}
            </dl>

            <h4>Delivery receipts</h4>
            {recentHistory(current).length === 0
              ? <p className="delivery-note">No delivery receipts recorded yet.</p>
              : <ol className="delivery-history" data-testid="delivery-history">
                  {recentHistory(current).map((entry, index) =>
                    <li key={`${entry.at ?? "entry"}-${index}`}>
                      <span>{entry.action ?? "recorded"}</span>
                      <small>{entry.at ?? "time unknown"}</small>
                    </li>)}
                </ol>}

            {needsAttention(current) && canRequeue(current, role, viewerAgentId) &&
              <div className="delivery-actions" data-testid="delivery-actions">
                <button type="button" disabled={busy === current.id}
                  onClick={() => void requeue(current)}>
                  <RotateCcw className="ui-icon" aria-hidden="true"/>Requeue for delivery</button>
              </div>}
            {needsAttention(current) && !canRequeue(current, role, viewerAgentId) &&
              <p className="delivery-note">Requeueing is limited to an administrator or a party
                to this message.</p>}
            <p className="delivery-note">Requeue is fenced on revision {current.revision ?? "unknown"};
              a stale view is refused rather than applied.</p>
          </aside>}
          {selected && !current &&
            <p className="delivery-note" data-testid="delivery-selection-lost">
              That message is no longer in the current view.</p>}
        </>}
  </section>;
}
