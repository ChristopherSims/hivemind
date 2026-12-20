import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {ApiError} from "./api";
import {
  controlEligibility, controlIsPending, controlPhaseLabel,
  fetchConsoleSnapshot, holdReasonLabel, issueControl, overlapsByClaim, pageSlice,
  prepareControlCommand, prepareHoldResolution, redactionNote, reportedStatusLabel,
  resolveHold,
  type ConsoleAction, type ConsoleAgent, type ConsoleControl,
  type ConsoleRun, type ConsoleSnapshot, type ControlAction, type PreparedControl,
  type PreparedHoldResolution, type SteerTarget,
} from "./conflict-control-console";
import "./conflict-control-console.css";
import "./primitives.css";

export * from "./conflict-control-console";

export type ConsoleAgentProp = {
  id: string; display_name: string; base_color_token?: string; effective_role?: string;
};

export type ConflictControlConsoleProps = {
  project: string;
  role: string;
  agents?: ConsoleAgentProp[];
  /** Shared live-invalidation counter owned by the host; a change refetches. */
  refreshVersion?: number;
  /** Changes on session/permission change; stale results are fenced out. */
  permissionKey?: string;
  onError?: (message: string) => void;
  onOpenAgent?: (id: string) => void;
};

type PendingIntent = {
  action: ControlAction;
  run: ConsoleRun;
  agent: ConsoleAgent | undefined;
  steerTarget: SteerTarget | null;
  reason: string;
  /** Set at the first submission: fields lock and retries replay this exactly. */
  prepared: PreparedControl | null;
};

type HoldIntent = {
  hold: ConsoleAction;
  resolution: "reassign" | "escalate" | "dead_letter" | "dismiss";
  reason: string;
  /** Set at the first submission: the frozen key+body replayed verbatim on retry. */
  prepared: PreparedHoldResolution | null;
};

type Perspective = "claims" | "overlaps" | "arbitration" | "holds" | "controls" | "actions";

const PERSPECTIVES: {key: Perspective; label: string}[] = [
  {key: "claims", label: "Claims"},
  {key: "overlaps", label: "Overlaps"},
  {key: "arbitration", label: "Arbitration"},
  {key: "holds", label: "Holds"},
  {key: "controls", label: "Controls"},
  {key: "actions", label: "Actions"},
];

const PERSPECTIVE_TITLES: Record<Perspective, string> = {
  claims: "Active claims",
  overlaps: "Claim overlaps",
  arbitration: "Arbitration decisions",
  holds: "Manual holds",
  controls: "Control requests",
  actions: "Recent coordination actions",
};

const PERSPECTIVE_EMPTY: Record<Perspective, string> = {
  claims: "No active work claims.",
  overlaps: "No claim conflicts recorded.",
  arbitration: "No claim conflicts recorded.",
  holds: "No manual holds.",
  controls: "No control requests recorded.",
  actions: "No coordination actions.",
};

/**
 * Conflict and control console for one project. Read path is the canonical
 * aggregate (hivemind/conflict_control_console.py); every write goes through
 * the canonical control/hold surfaces with frozen payloads and immutable
 * idempotency keys. Consequential actions require an explicit review-and-
 * confirm step; the confirm click mints the idempotency key exactly once.
 *
 * Layout is the Soft Tabbed Workspace: perspective pill rail, record cards,
 * focused detail and actions, and an always-visible holds/controls/actions
 * rail. Perspectives re-focus records and the center; the right rail stays.
 */
export function ConflictControlConsole({
  project, role, agents = [], refreshVersion = 0, permissionKey = "",
  onError, onOpenAgent,
}: ConflictControlConsoleProps) {
  // Role is part of the access scope: a role change must mask and refetch.
  const scope = JSON.stringify([project, role, permissionKey]);
  const activeScope = useRef(scope);
  activeScope.current = scope;
  const generation = useRef(0);
  // Latest-read ticket: overlapping same-scope reads apply strictly in issue
  // order, so a slow older read can never overwrite a newer snapshot.
  const readTicket = useRef(0);
  const [snapshot, setSnapshot] = useState<ConsoleSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [intent, setIntent] = useState<PendingIntent | null>(null);
  const [holdIntent, setHoldIntent] = useState<HoldIntent | null>(null);
  const [sending, setSending] = useState(false);
  const [receipt, setReceipt] = useState<{id: string; phase: string} | null>(null);
  const [claimsPage, setClaimsPage] = useState(1);
  const [actionsPage, setActionsPage] = useState(1);
  const [controlsPage, setControlsPage] = useState(1);
  const [perspective, setPerspectiveState] = useState<Perspective>("claims");
  const [filter, setFilter] = useState("");
  const [selectedClaimId, setSelectedClaimId] = useState<string | null>(null);
  const [selectedOverlap, setSelectedOverlap] = useState<number | null>(null);
  const [selectedConflictId, setSelectedConflictId] = useState<string | null>(null);
  const [selectedHoldId, setSelectedHoldId] = useState<string | null>(null);
  const [selectedControlId, setSelectedControlId] = useState<string | null>(null);
  const [selectedActionId, setSelectedActionId] = useState<string | null>(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const intentRef = useRef(intent);
  intentRef.current = intent;
  const holdIntentRef = useRef(holdIntent);
  holdIntentRef.current = holdIntent;

  // Synchronous scope-change masking: a render under a new project/role/
  // permission scope never paints the previous scope's protected data, review
  // dialogs, or receipts, and an in-flight send's stale finally cannot strand
  // the new view in `sending`.
  const [renderedScope, setRenderedScope] = useState(scope);
  if (renderedScope !== scope) {
    setRenderedScope(scope);
    setSnapshot(null); setError(""); setIntent(null); setHoldIntent(null);
    setReceipt(null); setSending(false);
    setClaimsPage(1); setActionsPage(1); setControlsPage(1);
    setPerspectiveState("claims"); setFilter("");
    setSelectedClaimId(null); setSelectedOverlap(null); setSelectedConflictId(null);
    setSelectedHoldId(null); setSelectedControlId(null); setSelectedActionId(null);
    setLoading(true);
  }

  const load = useCallback(async (silent = false) => {
    if (!project) { setSnapshot(null); setLoading(false); return; }
    const version = generation.current;
    const ticket = ++readTicket.current;
    if (!silent) setLoading(true);
    try {
      const next = await fetchConsoleSnapshot(project);
      if (version !== generation.current || ticket !== readTicket.current
          || scope !== activeScope.current) return;
      setSnapshot(next); setError("");
      // A healthy refresh keeps legitimate frozen retries intact; it only
      // drops review state whose protected references vanished or were
      // redacted out of the fresh snapshot.
      const pending = intentRef.current;
      if (pending && (!next.runs.some(r => r.id === pending.run.id)
          || (pending.steerTarget
              && !next.steer_targets.some(t => t.id === pending.steerTarget!.id)))) {
        setIntent(null);
      }
      const pendingHold = holdIntentRef.current;
      if (pendingHold && !next.holds.some(h => h.id === pendingHold.hold.id
          && h.revision === pendingHold.hold.revision)) {
        setHoldIntent(null);
      }
    } catch (e) {
      if (version !== generation.current || ticket !== readTicket.current
          || scope !== activeScope.current) return;
      // Authorization/read failures clear protected data, review dialogs, and
      // receipts: they retain hidden target/hold metadata otherwise.
      setSnapshot(null); setIntent(null); setHoldIntent(null); setReceipt(null);
      const message = e instanceof ApiError && (e.status === 401 || e.status === 403)
        ? "You are not authorized to read coordination state for this project."
        : String(e);
      setError(message); onErrorRef.current?.(message);
    } finally {
      if (!silent && version === generation.current && ticket === readTicket.current) {
        setLoading(false);
      }
    }
  }, [project, scope]);

  useEffect(() => {
    generation.current++;
    readTicket.current++;
    setSnapshot(null); setError(""); setIntent(null); setHoldIntent(null); setReceipt(null);
    setSending(false);
    setClaimsPage(1); setActionsPage(1); setControlsPage(1);
    setPerspectiveState("claims"); setFilter("");
    setSelectedClaimId(null); setSelectedOverlap(null); setSelectedConflictId(null);
    setSelectedHoldId(null); setSelectedControlId(null); setSelectedActionId(null);
    setLoading(true);
    return () => { generation.current++; readTicket.current++; };
  }, [scope]);

  useEffect(() => { void load(false); }, [refreshVersion, load]);

  const overlapIndex = useMemo(
    () => overlapsByClaim(snapshot?.claim_overlaps ?? []), [snapshot]);
  const agentIndex = useMemo(() => {
    const map = new Map<string, ConsoleAgent>();
    for (const agent of snapshot?.agents ?? []) map.set(agent.id, agent);
    return map;
  }, [snapshot]);
  const runIndex = useMemo(() => {
    const map = new Map<string, ConsoleRun>();
    for (const run of snapshot?.runs ?? []) map.set(run.id, run);
    return map;
  }, [snapshot]);
  const nameOf = useCallback((id: string | null | undefined) => {
    if (!id) return "Unknown agent";
    return agents.find(a => a.id === id)?.display_name
      ?? agentIndex.get(id)?.display_name ?? id;
  }, [agents, agentIndex]);

  const canOperate = role === "admin" || role === "human";
  const nowSeconds = Date.now() / 1000;

  function openIntent(action: ControlAction, run: ConsoleRun) {
    const agent = agentIndex.get(run.agent_id);
    setReceipt(null);
    setIntent({action, run, agent, steerTarget: null, reason: "", prepared: null});
  }

  async function confirmIntent() {
    if (!intent || !snapshot || intent.prepared) return;
    // Freeze once at the first submission: fields lock and every retry replays
    // this exact key and body, so the displayed confirmation matches the wire.
    const current = prepareControlCommand({
      projectId: project, targetRunId: intent.run.id, action: intent.action,
      replacementTaskId: intent.steerTarget?.id ?? null,
      targetRunRevision: intent.run.control_revision,
      coordinatorEpoch: snapshot.lease!.coordinator_epoch, reason: intent.reason.trim(),
    });
    setIntent({...intent, prepared: current});
    const version = generation.current;
    setSending(true);
    try {
      const control = await issueControl(current);
      if (version !== generation.current || scope !== activeScope.current) return;
      setIntent(null);
      setReceipt({id: control.id, phase: controlPhaseLabel(control)});
      await load(true);
    } catch (e) {
      if (version !== generation.current) return;
      const message = String(e);
      setError(message); onErrorRef.current?.(message);
    } finally {
      if (version === generation.current) setSending(false);
    }
  }

  async function retryIntent() {
    const prepared = intent?.prepared;
    if (!intent || !prepared) return;
    const version = generation.current;
    setSending(true);
    try {
      // Legitimate retry: replay the frozen payload with its immutable key.
      const control = await issueControl(prepared);
      if (version !== generation.current || scope !== activeScope.current) return;
      setIntent(null);
      setReceipt({id: control.id, phase: controlPhaseLabel(control)});
      await load(true);
    } catch (e) {
      if (version !== generation.current) return;
      const message = String(e);
      setError(message); onErrorRef.current?.(message);
    } finally {
      if (version === generation.current) setSending(false);
    }
  }

  async function confirmHold() {
    if (!holdIntent) return;
    // Freeze the complete resolution (key and body) at the first submission.
    const current = holdIntent.prepared ?? prepareHoldResolution({
      actionId: holdIntent.hold.id, expectedRevision: holdIntent.hold.revision,
      resolution: holdIntent.resolution, reason: holdIntent.reason.trim(),
    });
    if (!holdIntent.prepared) setHoldIntent({...holdIntent, prepared: current});
    const version = generation.current;
    setSending(true);
    try {
      await resolveHold(current);
      if (version !== generation.current || scope !== activeScope.current) return;
      setHoldIntent(null);
      await load(true);
    } catch (e) {
      if (version !== generation.current) return;
      const message = String(e);
      setError(message); onErrorRef.current?.(message);
    } finally {
      if (version === generation.current) setSending(false);
    }
  }

  function selectPerspective(key: Perspective) {
    setPerspectiveState(key);
    setFilter("");
    setClaimsPage(1); setControlsPage(1); setActionsPage(1);
  }

  function openClaim(id: string) {
    setSelectedClaimId(id);
    setPerspectiveState("claims");
    setFilter("");
  }

  function openHold(id: string) {
    setSelectedHoldId(id);
    setPerspectiveState("holds");
    setFilter("");
  }

  function pickHoldResolution(hold: ConsoleAction, resolution: HoldIntent["resolution"]) {
    setHoldIntent({hold, resolution, reason: "", prepared: null});
  }

  if (!project) return null;

  const redaction = snapshot ? redactionNote(snapshot.redactions) : null;
  const normalizedFilter = filter.trim().toLowerCase();
  const matchesFilter = (text: string) =>
    !normalizedFilter || text.toLowerCase().includes(normalizedFilter);
  const overlapsList = snapshot?.claim_overlaps ?? [];

  function countFor(key: Perspective): number {
    if (!snapshot) return 0;
    switch (key) {
      case "claims": return snapshot.claims.length;
      case "overlaps": return overlapsList.length;
      case "arbitration": return snapshot.conflicts.length;
      case "holds": return snapshot.holds.length;
      case "controls": return snapshot.controls.length;
      case "actions": return snapshot.actions.length;
      default: return 0;
    }
  }

  const claimRows = (snapshot?.claims ?? []).map(claim => {
    const run = runIndex.get(claim.run_id);
    const agentName = nameOf(run?.agent_id);
    const overlaps = overlapIndex.get(claim.id) ?? [];
    const scopeLine = `${claim.scope_ids.length} visible scope${claim.scope_ids.length === 1 ? "" : "s"}`
      + `${claim.hidden_scope_count > 0 ? ` · ${claim.hidden_scope_count} protected scope${claim.hidden_scope_count === 1 ? "" : "s"} redacted` : ""}`
      + `${claim.task_id ? ` · task ${claim.task_id}` : ""}`;
    const overlapLine = overlaps.length > 0
      ? `Overlaps ${overlaps.length} other active claim${overlaps.length === 1 ? "" : "s"} (canonical scope overlap).`
      : "";
    const presenceLine = `Presence: ${run?.presence ?? "unknown"} (presence is not an acknowledgment of any control).`;
    const text = [agentName, claim.mode ?? "claim", claim.state ?? "", scopeLine,
      overlapLine, presenceLine, claim.run_id, claim.task_id ?? ""].join(" ");
    return {claim, run, agentName, overlaps, scopeLine, overlapLine, presenceLine, text};
  });
  const filteredClaimRows = claimRows.filter(row => matchesFilter(row.text));
  const claimPageInfo = pageSlice(filteredClaimRows, claimsPage);
  const safeClaimsPage = Math.min(claimsPage, claimPageInfo.pages);

  const overlapRows = overlapsList.map((overlap, index) => {
    const names = overlap.claim_ids.map(id => {
      const claim = snapshot?.claims.find(item => item.id === id);
      const run = claim ? runIndex.get(claim.run_id) : undefined;
      return nameOf(run?.agent_id);
    });
    const text = ["Claim overlap", overlap.kind, ...overlap.claim_ids, ...names,
      ...overlap.run_ids, ...overlap.modes].join(" ");
    return {overlap, index, names, text};
  });
  const filteredOverlapRows = overlapRows.filter(row => matchesFilter(row.text));

  const conflictRows = (snapshot?.conflicts ?? []).map(conflict => {
    const detail = `Winner claim ${conflict.winner_claim_id} · requesting run ${conflict.requesting_run_id}`
      + ` · ${conflict.scope_ids.length} visible scope${conflict.scope_ids.length === 1 ? "" : "s"}`
      + `${conflict.hidden_scope_count > 0 ? ` · ${conflict.hidden_scope_count} redacted` : ""}`;
    const text = [conflict.state, conflict.enforcement ?? "policy", detail,
      conflict.id].join(" ");
    return {conflict, detail, text};
  });
  const filteredConflictRows = conflictRows.filter(row => matchesFilter(row.text));

  const holdRows = (snapshot?.holds ?? []).map(hold => {
    const reason = holdReasonLabel(hold.reason);
    const taskLine = hold.task_redacted
      ? "Task reference redacted (not visible to you)"
      : hold.task_id ? `Task ${hold.task_id}` : "No task reference";
    const text = ["Held", hold.id, hold.state, hold.action, reason, taskLine,
      hold.task_id ?? "", hold.reason ?? ""].join(" ");
    return {hold, reason, taskLine, text};
  });
  const filteredHoldRows = holdRows.filter(row => matchesFilter(row.text));

  const controlRows = (snapshot?.controls ?? []).map(control => {
    const phase = controlPhaseLabel(control);
    const reported = reportedStatusLabel(control);
    const targetName = control.target_redacted ? "redacted target" : nameOf(control.target_agent_id);
    const text = [control.action, targetName, phase, reported ?? "", control.reason ?? "",
      control.target_run_id ?? "", control.state, control.id].join(" ");
    return {control, phase, reported, targetName, text};
  });
  const filteredControlRows = controlRows.filter(row => matchesFilter(row.text));
  const controlRecordPage = pageSlice(filteredControlRows, controlsPage);
  const railControlPage = pageSlice(controlRows, controlsPage);
  const safeControlsPage = Math.min(controlsPage, railControlPage.pages);
  const safeControlRecordPageNumber = Math.min(controlsPage, controlRecordPage.pages);

  const actionRows = (snapshot?.actions ?? []).map(action => {
    const taskLine = action.task_redacted ? "Task reference redacted"
      : action.task_id ?? "No task";
    const text = [action.action, action.state, taskLine, action.id, action.reason ?? ""].join(" ");
    return {action, taskLine, text};
  });
  const filteredActionRows = actionRows.filter(row => matchesFilter(row.text));
  const actionRecordPage = pageSlice(filteredActionRows, actionsPage);
  const railActionPage = pageSlice(actionRows, actionsPage);
  const safeActionsPage = Math.min(actionsPage, railActionPage.pages);
  const safeActionRecordPageNumber = Math.min(actionsPage, actionRecordPage.pages);

  let recordTotal = 0;
  let recordFiltered = 0;
  if (perspective === "claims") {
    recordTotal = claimRows.length; recordFiltered = filteredClaimRows.length;
  } else if (perspective === "overlaps") {
    recordTotal = overlapRows.length; recordFiltered = filteredOverlapRows.length;
  } else if (perspective === "arbitration") {
    recordTotal = conflictRows.length; recordFiltered = filteredConflictRows.length;
  } else if (perspective === "holds") {
    recordTotal = holdRows.length; recordFiltered = filteredHoldRows.length;
  } else if (perspective === "controls") {
    recordTotal = controlRows.length; recordFiltered = filteredControlRows.length;
  } else {
    recordTotal = actionRows.length; recordFiltered = filteredActionRows.length;
  }

  const selectedClaim = snapshot
    ? (snapshot.claims.find(c => c.id === selectedClaimId) ?? snapshot.claims[0] ?? null)
    : null;
  const selectedHold = snapshot
    ? (snapshot.holds.find(h => h.id === selectedHoldId) ?? snapshot.holds[0] ?? null)
    : null;
  const selectedControl = snapshot
    ? (snapshot.controls.find(c => c.id === selectedControlId) ?? snapshot.controls[0] ?? null)
    : null;
  const selectedAction = snapshot
    ? (snapshot.actions.find(a => a.id === selectedActionId) ?? snapshot.actions[0] ?? null)
    : null;
  const selectedConflict = snapshot
    ? (snapshot.conflicts.find(c => c.id === selectedConflictId) ?? snapshot.conflicts[0] ?? null)
    : null;
  const selectedOverlapIndex = overlapsList.length
    ? Math.min(selectedOverlap ?? 0, overlapsList.length - 1) : null;
  const activeOverlap = selectedOverlapIndex != null ? overlapsList[selectedOverlapIndex] : null;
  const activeOverlapRow = selectedOverlapIndex != null ? overlapRows[selectedOverlapIndex] : null;
  const focusClaimRun = selectedClaim ? runIndex.get(selectedClaim.run_id) : undefined;
  const focusClaimOverlaps = selectedClaim ? (overlapIndex.get(selectedClaim.id) ?? []) : [];
  const selectedControlRow = selectedControl
    ? controlRows.find(row => row.control.id === selectedControl.id) ?? null : null;
  const selectedActionRow = selectedAction
    ? actionRows.find(row => row.action.id === selectedAction.id) ?? null : null;

  const focusTitle = selectedClaim ? nameOf(focusClaimRun?.agent_id) : "";
  const focusClaimScopeLine = selectedClaim
    ? `${selectedClaim.scope_ids.length} visible scope${selectedClaim.scope_ids.length === 1 ? "" : "s"}`
      + `${selectedClaim.hidden_scope_count > 0 ? ` · ${selectedClaim.hidden_scope_count} protected scope${selectedClaim.hidden_scope_count === 1 ? "" : "s"} redacted` : ""}`
      + `${selectedClaim.task_id ? ` · task ${selectedClaim.task_id}` : ""}`
    : "";

  const holdActions = (hold: ConsoleAction, testIds: boolean) => {
    if (!canOperate || hold.task_redacted) return null;
    return <div className="conflict-console-controls">
      {(["dismiss", "escalate"] as const).map(resolution =>
        <button key={resolution} type="button"
          data-testid={testIds ? `hold-${resolution}` : undefined}
          disabled={sending}
          title={resolution === "dismiss"
            ? "Close the hold without altering ownership"
            : "Escalate for attention; never alters ownership"}
          onClick={() => pickHoldResolution(hold, resolution)}>
          {resolution[0].toUpperCase() + resolution.slice(1)}</button>)}
    </div>;
  };

  return <section className="conflict-console" aria-label="Conflict and control console"
    data-testid="conflict-console" data-project={project}>
    <header className="conflict-console-header">
      <div className="conflict-console-header-main">
        <p className="conflict-console-eyebrow">Agents · Coordination</p>
        <h1>Conflicts &amp; control</h1>
        <p className="conflict-console-lede">Canonical work-claim overlaps, arbitration records, holds, and
          control requests. A request is not an applied outcome; presence is never an
          acknowledgment.</p>
      </div>
      <div className="conflict-console-header-side">
        {snapshot && (snapshot.lease
          ? <p className="conflict-console-pill conflict-console-pill-lease" data-testid="console-lease">
              Coordination lease held by {nameOf(snapshot.lease.agent_id)} · epoch {snapshot.lease.coordinator_epoch}</p>
          : <p className="conflict-console-pill conflict-console-pill-muted" data-testid="console-lease-empty">
              No active coordination lease visible. Control requests are disabled.</p>)}
        {snapshot && !snapshot.issuer_hint.principal_may_issue
          && snapshot.issuer_hint.lease_visible
          && <p className="conflict-console-hint" data-testid="console-issuer-hint">
            {snapshot.issuer_hint.explanation}</p>}
        {redaction && <p className="conflict-console-hint" data-testid="console-redaction">{redaction}</p>}
      </div>
    </header>

    {error && <p className="conflict-console-error" role="alert" data-testid="console-error">{error}</p>}
    {loading && !snapshot && <div className="conflict-console-state" role="status" data-testid="console-loading">
      <span className="conflict-console-spinner" aria-hidden="true"/>
      <span>Loading coordination state...</span>
    </div>}
    {snapshot && !canOperate && <p className="conflict-console-banner" data-testid="console-readonly">
      Read-only session. Control requests and hold resolutions are disabled with their reasons shown on each control.</p>}
    {receipt && <p className="conflict-console-receipt" role="status" data-testid="console-receipt">
      Control {receipt.id}: {receipt.phase}. Accepted for delivery is not an applied outcome.</p>}

    {snapshot && <div className="conflict-console-cols" data-testid="console-cols">
      <aside className="conflict-console-persp" aria-label="Perspectives" data-testid="console-persp">
        <div className="conflict-console-tablist" role="tablist" aria-orientation="vertical"
          aria-label="Coordination perspectives">
          {PERSPECTIVES.map(item =>
            <button key={item.key} type="button" role="tab" id={`console-tab-${item.key}`}
              data-testid={`perspective-tab-${item.key}`}
              className="conflict-console-tab"
              aria-selected={perspective === item.key}
              aria-controls="console-records"
              tabIndex={perspective === item.key ? 0 : -1}
              onClick={() => selectPerspective(item.key)}>
              {item.label} <span className="conflict-console-tab-count">{countFor(item.key)}</span>
            </button>)}
        </div>
        <p className="conflict-console-persp-hint">Perspectives re-focus the records and the center. The right rail stays in view.</p>
      </aside>

      <section className="conflict-console-records" id="console-records" role="tabpanel"
        aria-labelledby={`console-tab-${perspective}`} data-testid="console-records">
        <div className="conflict-console-records-head">
          <h2 className="conflict-console-sec">{PERSPECTIVE_TITLES[perspective]}</h2>
          <span className="conflict-console-count-badge" data-testid="console-record-count">
            {recordFiltered} of {recordTotal}</span>
        </div>
        <div className="conflict-console-filter">
          <input type="search" data-testid="console-filter" aria-label="Filter records"
            placeholder="Filter records" autoComplete="off" value={filter}
            onChange={event => {
              setFilter(event.target.value);
              setClaimsPage(1); setControlsPage(1); setActionsPage(1);
            }}/>
        </div>
        <div className="conflict-console-record-list">
          {recordFiltered === 0 && normalizedFilter.length > 0 && !recordTotal
            ? <p className="conflict-console-empty">{PERSPECTIVE_EMPTY[perspective]}</p>
            : recordFiltered === 0 && normalizedFilter.length > 0
              ? <div className="conflict-console-noresults">
                  <p className="conflict-console-empty-title">No records match this filter.</p>
                  <p className="conflict-console-empty-sub">Nothing in {PERSPECTIVE_TITLES[perspective].toLowerCase()} matches &quot;{filter.trim()}&quot;.</p>
                  <button type="button" className="conflict-console-btn" data-testid="console-clear-filter"
                    onClick={() => { setFilter(""); setClaimsPage(1); setControlsPage(1); setActionsPage(1); }}>
                    Clear filter</button>
                </div>
              : recordTotal === 0
                ? <p className="conflict-console-empty">{PERSPECTIVE_EMPTY[perspective]}</p>
                : null}

          {perspective === "claims" && claimPageInfo.page.map(row => {
            const selected = selectedClaim?.id === row.claim.id;
            return <button key={row.claim.id} type="button"
              className={`conflict-console-record${selected ? " is-selected" : ""}`}
              data-testid="console-claim" data-claim-id={row.claim.id}
              data-overlapping={row.overlaps.length ? "true" : "false"}
              aria-current={selected ? "true" : undefined}
              onClick={() => setSelectedClaimId(row.claim.id)}>
              <span className="conflict-console-record-top">
                <strong className="conflict-console-record-title">{row.agentName}</strong>
                <span className="conflict-console-chip">{row.claim.mode ?? "claim"} · {row.claim.state ?? "unknown"}</span>
              </span>
              <span className="conflict-console-record-line">{row.scopeLine}</span>
              {row.overlapLine && <span className="conflict-console-record-line conflict-console-warning">{row.overlapLine}</span>}
              <span className="conflict-console-record-presence">{row.presenceLine}</span>
              <span className="conflict-console-record-foot">
                <span className="conflict-console-meta">run {row.claim.run_id} · control_revision {row.claim.revision}</span>
                {selected && <span className="conflict-console-selected-chip">Focused</span>}
              </span>
            </button>;
          })}

          {perspective === "overlaps" && filteredOverlapRows.map(row => {
            const selected = selectedOverlapIndex === row.index;
            return <button key={`overlap-${row.index}`} type="button"
              className={`conflict-console-record${selected ? " is-selected" : ""}`}
              data-testid="console-overlap" data-overlap-kind={row.overlap.kind}
              aria-current={selected ? "true" : undefined}
              onClick={() => setSelectedOverlap(row.index)}>
              <span className="conflict-console-record-top">
                <strong className="conflict-console-record-title">Claim overlap</strong>
                <span className="conflict-console-chip">{row.overlap.kind}</span>
              </span>
              <span className="conflict-console-record-line">{row.names.join(" / ")}</span>
              <span className="conflict-console-record-line">{row.overlap.claim_ids.join(" · ")}</span>
              <span className="conflict-console-record-foot">
                <span className="conflict-console-meta">derived from claimed scopes</span>
                {selected && <span className="conflict-console-selected-chip">Focused</span>}
              </span>
            </button>;
          })}

          {perspective === "arbitration" && filteredConflictRows.map(row => {
            const selected = selectedConflict?.id === row.conflict.id;
            return <button key={row.conflict.id} type="button"
              className={`conflict-console-record${selected ? " is-selected" : ""}`}
              data-testid="console-conflict"
              aria-current={selected ? "true" : undefined}
              onClick={() => setSelectedConflictId(row.conflict.id)}>
              <span className="conflict-console-record-top">
                <strong className="conflict-console-record-title">Arbitration decision</strong>
                <span className="conflict-console-chip">{row.conflict.state}</span>
              </span>
              <span className="conflict-console-record-line">{row.conflict.state} · enforcement: {row.conflict.enforcement ?? "policy"}</span>
              <span className="conflict-console-record-line">{row.detail}</span>
              <span className="conflict-console-record-foot">
                <span className="conflict-console-meta">arbitration record</span>
                {selected && <span className="conflict-console-selected-chip">Focused</span>}
              </span>
            </button>;
          })}

          {perspective === "holds" && filteredHoldRows.map(row => {
            const selected = selectedHold?.id === row.hold.id;
            return <button key={row.hold.id} type="button"
              className={`conflict-console-record${selected ? " is-selected" : ""}`}
              data-testid="console-hold-record" data-action-id={row.hold.id}
              aria-current={selected ? "true" : undefined}
              onClick={() => setSelectedHoldId(row.hold.id)}>
              <span className="conflict-console-record-top">
                <strong className="conflict-console-record-title">Held</strong>
                <span className="conflict-console-chip">{row.hold.state}</span>
              </span>
              <span className="conflict-console-record-line">{row.reason}</span>
              <span className="conflict-console-record-line">{row.taskLine}</span>
              <span className="conflict-console-record-foot">
                <span className="conflict-console-meta">{row.hold.id} · rev {row.hold.revision}</span>
                {selected && <span className="conflict-console-selected-chip">Focused</span>}
              </span>
            </button>;
          })}

          {perspective === "controls" && controlRecordPage.page.map(row => {
            const selected = selectedControl?.id === row.control.id;
            return <button key={row.control.id} type="button"
              className={`conflict-console-record${selected ? " is-selected" : ""}`}
              data-testid="console-control-record" data-control-id={row.control.id}
              data-state={row.control.state}
              aria-current={selected ? "true" : undefined}
              onClick={() => setSelectedControlId(row.control.id)}>
              <span className="conflict-console-record-top">
                <strong className="conflict-console-record-title">{row.control.action} {"->"} {row.targetName}</strong>
                <span className="conflict-console-chip conflict-console-chip-phase">{row.phase}</span>
              </span>
              {row.control.reason && <span className="conflict-console-record-line">Reason: {row.control.reason}</span>}
              {row.reported && <span className="conflict-console-record-line">{row.reported}</span>}
              {controlIsPending(row.control) && <span className="conflict-console-record-presence">Pending; outcome is not yet known.</span>}
              <span className="conflict-console-record-foot">
                <span className="conflict-console-meta">{row.control.id} · {row.control.state} · target run {row.control.target_run_id ?? "unknown"}</span>
                {selected && <span className="conflict-console-selected-chip">Focused</span>}
              </span>
            </button>;
          })}
          {perspective === "controls" && controlRecordPage.pages > 1 && <Pager
            page={safeControlRecordPageNumber} pages={controlRecordPage.pages}
            onPage={setControlsPage} label="control-records"/>}

          {perspective === "actions" && actionRecordPage.page.map(row => {
            const selected = selectedAction?.id === row.action.id;
            return <button key={row.action.id} type="button"
              className={`conflict-console-record${selected ? " is-selected" : ""}`}
              data-testid="console-action-record"
              aria-current={selected ? "true" : undefined}
              onClick={() => setSelectedActionId(row.action.id)}>
              <span className="conflict-console-record-top">
                <strong className="conflict-console-record-title">{row.action.action} · {row.action.state}</strong>
                <span className="conflict-console-chip">action</span>
              </span>
              <span className="conflict-console-record-line">{row.taskLine}</span>
              <span className="conflict-console-record-foot">
                <span className="conflict-console-meta">action {row.action.id} · state {row.action.state}</span>
                {selected && <span className="conflict-console-selected-chip">Focused</span>}
              </span>
            </button>;
          })}
          {perspective === "actions" && actionRecordPage.pages > 1 && <Pager
            page={safeActionRecordPageNumber} pages={actionRecordPage.pages}
            onPage={setActionsPage} label="action-records"/>}
        </div>
        {perspective === "claims" && claimPageInfo.pages > 1 && <Pager
          page={safeClaimsPage} pages={claimPageInfo.pages}
          onPage={setClaimsPage} label="claims"/>}
        {perspective === "claims" && snapshot.truncated.claims
          && <small className="conflict-console-meta">Showing first {snapshot.limits.claims}; truncated</small>}
      </section>

      <section className="conflict-console-focus" aria-label="Focused record" data-testid="console-focus">
        {perspective === "claims" && (selectedClaim
          ? <article className="conflict-console-card conflict-console-focus-card" data-testid="console-claim-detail">
              <div className="conflict-console-focus-head">
                <div>
                  <p className="conflict-console-eyebrow">Focused claim</p>
                  <h2 className="conflict-console-focus-title">{focusTitle}</h2>
                  <p className="conflict-console-focus-sub">{selectedClaim.mode ?? "claim"} · {selectedClaim.state ?? "unknown"}</p>
                </div>
                <span className="conflict-console-chip">Presence: {focusClaimRun?.presence ?? "unknown"}</span>
              </div>
              <div className="conflict-console-facts">
                <p className="conflict-console-fact conflict-console-fact-strong">{focusClaimScopeLine}</p>
                {focusClaimOverlaps.length > 0 && <p className="conflict-console-warning">
                  Overlaps {focusClaimOverlaps.length} other active claim{focusClaimOverlaps.length === 1 ? "" : "s"} (canonical scope overlap).
                </p>}
                <p className="conflict-console-fact">Presence: {focusClaimRun?.presence ?? "unknown"} (presence is not an
                  acknowledgment of any control).</p>
              </div>
              <dl className="conflict-console-metagrid">
                <div><dt>Underlying run</dt><dd>{selectedClaim.run_id}</dd></div>
                <div><dt>Control revision</dt><dd>{selectedClaim.revision}</dd></div>
                <div><dt>Task id</dt><dd>{selectedClaim.task_id ?? "none recorded"}</dd></div>
                <div><dt>Claim id</dt><dd>{selectedClaim.id}</dd></div>
              </dl>
              {focusClaimRun && <div className="conflict-console-controls"
                role="group" aria-label={`Request a control for ${focusTitle}`}>
                {(["pause", "resume", "steer"] as ControlAction[]).map(action => {
                  const eligibility = controlEligibility({
                    action, run: focusClaimRun, agent: agentIndex.get(focusClaimRun.agent_id),
                    lease: snapshot.lease, issuerHint: snapshot.issuer_hint, nowSeconds,
                    steerTarget: snapshot.steer_targets[0] ?? null,
                  });
                  return <button key={action} type="button"
                    data-testid={`control-${action}`} data-run-id={focusClaimRun.id}
                    disabled={!canOperate || !eligibility.allowed || sending}
                    title={eligibility.allowed ? `${action} ${focusTitle} -- requires confirmation`
                      : eligibility.reason}
                    onClick={() => openIntent(action, focusClaimRun)}>
                    {action[0].toUpperCase() + action.slice(1)}</button>;
                })}
              </div>}
              <p className="conflict-console-hint">Each button opens a review dialog. Queued means requested
                {" "}-- not delivered, acknowledged, or applied. Presence is not an acknowledgment.</p>
              <section className="conflict-console-card conflict-console-subcard" aria-label="Arbitration decisions">
                <div className="conflict-console-card-head">
                  <h2 className="conflict-console-sec">Arbitration decisions</h2>
                  <span className="conflict-console-count-badge">{snapshot.conflicts.length}</span>
                </div>
                {snapshot.conflicts.length === 0 && <p className="conflict-console-empty">No claim conflicts recorded.</p>}
                {snapshot.conflicts.map(conflict =>
                  <article key={conflict.id} className="conflict-console-arb" data-testid="console-conflict">
                    <p><strong>{conflict.state}</strong> · enforcement: {conflict.enforcement ?? "policy"}</p>
                    <p className="conflict-console-meta">Winner claim {conflict.winner_claim_id} · requesting run
                      {" "}{conflict.requesting_run_id} · {conflict.scope_ids.length} visible scope
                      {conflict.scope_ids.length === 1 ? "" : "s"}
                      {conflict.hidden_scope_count > 0 && ` · ${conflict.hidden_scope_count} redacted`}</p>
                  </article>)}
                <p className="conflict-console-hint">An arbitration decision is a record about a claim request. It is not a control over a run.</p>
              </section>
            </article>
          : <article className="conflict-console-card conflict-console-focus-card">
              <p className="conflict-console-empty-title">No active work claims.</p>
              <p className="conflict-console-empty-sub">Claims appear here once a run holds a canonical work claim.</p>
            </article>)}

        {perspective === "overlaps" && (activeOverlap && activeOverlapRow
          ? <article className="conflict-console-card conflict-console-focus-card">
              <p className="conflict-console-eyebrow">Focused overlap</p>
              <h2 className="conflict-console-focus-title">Claim overlap</h2>
              <p className="conflict-console-fact">Both active claims hold a claim on a canonical scope. The overlap is
                derived from claimed scopes, not from run presence.</p>
              <div className="conflict-console-pair">
                {activeOverlap.claim_ids.map((claimId, index) =>
                  <div key={claimId} className="conflict-console-pair-item">
                    <span className="conflict-console-pair-name">{activeOverlapRow.names[index] ?? "Unknown agent"}</span>
                    <span className="conflict-console-pair-sub">claim {claimId} · {activeOverlap.modes[index] ?? activeOverlap.kind}</span>
                    <button type="button" className="conflict-console-btn" data-testid={`open-claim-${claimId}`}
                      onClick={() => openClaim(claimId)}>Open claim {claimId}</button>
                  </div>)}
              </div>
              <p className="conflict-console-meta">Run ids: {activeOverlap.run_ids.join(" · ") || "unknown"} · kind: {activeOverlap.kind}</p>
            </article>
          : <article className="conflict-console-card conflict-console-focus-card">
              <p className="conflict-console-empty-title">No claim conflicts recorded.</p>
              <p className="conflict-console-empty-sub">Overlaps appear here when two active claims hold a canonical scope in common.</p>
            </article>)}

        {perspective === "arbitration" && (selectedConflict
          ? <article className="conflict-console-card conflict-console-focus-card">
              <p className="conflict-console-eyebrow">Focused arbitration</p>
              <h2 className="conflict-console-focus-title">Arbitration decision</h2>
              <p className="conflict-console-decision">{selectedConflict.state} · enforcement: {selectedConflict.enforcement ?? "policy"}</p>
              <p className="conflict-console-fact conflict-console-fact-strong">Winner claim {selectedConflict.winner_claim_id} · requesting run
                {" "}{selectedConflict.requesting_run_id} · {selectedConflict.scope_ids.length} visible scope
                {selectedConflict.scope_ids.length === 1 ? "" : "s"}
                {selectedConflict.hidden_scope_count > 0 && ` · ${selectedConflict.hidden_scope_count} redacted`}</p>
              <dl className="conflict-console-metagrid">
                <div><dt>Winner</dt><dd>claim {selectedConflict.winner_claim_id}</dd></div>
                <div><dt>Requesting run</dt><dd>{selectedConflict.requesting_run_id}</dd></div>
                <div><dt>Redacted</dt><dd>{selectedConflict.hidden_scope_count} scope{selectedConflict.hidden_scope_count === 1 ? "" : "s"}</dd></div>
                <div><dt>Revision</dt><dd>{selectedConflict.revision}</dd></div>
              </dl>
              <div className="conflict-console-controls">
                <button type="button" className="conflict-console-btn"
                  onClick={() => openClaim(selectedConflict.winner_claim_id)}>Open winning claim</button>
              </div>
              <p className="conflict-console-hint">The requesting run was denied a new claim. Enforcement refuses the
                claim; it does not pause or steer any run.</p>
            </article>
          : <article className="conflict-console-card conflict-console-focus-card">
              <p className="conflict-console-empty-title">No claim conflicts recorded.</p>
              <p className="conflict-console-empty-sub">Arbitration records appear here when a claim request is denied or enforced.</p>
            </article>)}

        {perspective === "holds" && (selectedHold
          ? <article className="conflict-console-card conflict-console-focus-card" data-testid="console-hold-detail">
              <p className="conflict-console-eyebrow">Focused hold</p>
              <h2 className="conflict-console-focus-title">Held</h2>
              <p className="conflict-console-focus-sub">{selectedHold.id} · {selectedHold.state}</p>
              <p className="conflict-console-fact conflict-console-fact-strong">{holdReasonLabel(selectedHold.reason)}</p>
              <p className="conflict-console-fact">{selectedHold.task_redacted
                ? "Task reference redacted (not visible to you)"
                : selectedHold.task_id ? `Task ${selectedHold.task_id}` : "No task reference"}</p>
              <dl className="conflict-console-metagrid">
                <div><dt>Hold id</dt><dd>{selectedHold.id}</dd></div>
                <div><dt>Reason</dt><dd>{selectedHold.reason ?? "unknown"}</dd></div>
                <div><dt>State</dt><dd>{selectedHold.state}</dd></div>
                <div><dt>Revision</dt><dd>{selectedHold.revision}</dd></div>
              </dl>
              {holdActions(selectedHold, true)}
              <p className="conflict-console-hint">Closing or escalating a hold never changes claim ownership. Ownership
                changes stay with the canonical hold-resolution policy.</p>
            </article>
          : <article className="conflict-console-card conflict-console-focus-card">
              <p className="conflict-console-empty-title">No manual holds.</p>
              <p className="conflict-console-empty-sub">Holds appear here when a runtime goes silent past its attempt deadline. Nothing is held right now.</p>
            </article>)}

        {perspective === "controls" && (selectedControl && selectedControlRow
          ? <article className="conflict-console-card conflict-console-focus-card" data-testid="console-control-detail">
              <p className="conflict-console-eyebrow">Focused control request</p>
              <h2 className="conflict-console-focus-title">{selectedControl.action} {"->"} {selectedControlRow.targetName}</h2>
              <p className="conflict-console-chip conflict-console-chip-phase">{selectedControlRow.phase}</p>
              {selectedControlRow.reported && <p className="conflict-console-fact conflict-console-fact-strong">{selectedControlRow.reported}</p>}
              <dl className="conflict-console-metagrid">
                <div><dt>Control id</dt><dd>{selectedControl.id}</dd></div>
                <div><dt>State</dt><dd>{selectedControl.state}</dd></div>
                <div><dt>Action</dt><dd>{selectedControl.action}</dd></div>
                <div><dt>Target run</dt><dd>{selectedControl.target_run_id ?? "unknown"}</dd></div>
                <div><dt>Target task</dt><dd>{selectedControl.replacement_task_id ?? "not set"}</dd></div>
              </dl>
              {selectedControl.reason && <p className="conflict-console-fact">Reason: {selectedControl.reason}</p>}
              {controlIsPending(selectedControl) && <p className="conflict-console-hint">Pending; outcome is not yet known.</p>}
              <p className="conflict-console-hint">A queued request never means paused or steered. Delivery and receipts
                are shown exactly as recorded by the canonical control record.</p>
            </article>
          : <article className="conflict-console-card conflict-console-focus-card">
              <p className="conflict-console-empty-title">No control requests recorded.</p>
              <p className="conflict-console-empty-sub">Control requests appear here after an operator confirms a pause, resume or steer request.</p>
            </article>)}

        {perspective === "actions" && (selectedAction && selectedActionRow
          ? <article className="conflict-console-card conflict-console-focus-card">
              <p className="conflict-console-eyebrow">Focused coordination action</p>
              <h2 className="conflict-console-focus-title">{selectedAction.action} · {selectedAction.state}</h2>
              <p className="conflict-console-fact conflict-console-fact-strong">{selectedActionRow.taskLine}</p>
              <dl className="conflict-console-metagrid">
                <div><dt>Action id</dt><dd>{selectedAction.id}</dd></div>
                <div><dt>State</dt><dd>{selectedAction.state}</dd></div>
                <div><dt>Action</dt><dd>{selectedAction.action}</dd></div>
                <div><dt>Revision</dt><dd>{selectedAction.revision}</dd></div>
              </dl>
              {selectedAction.reason && <p className="conflict-console-fact">Reason: {selectedAction.reason}</p>}
              <p className="conflict-console-hint">Coordination actions record what happened in the console. They do not
                by themselves change claim ownership.</p>
              {snapshot.holds.length > 0 && <div className="conflict-console-controls">
                <button type="button" className="conflict-console-btn" data-testid="open-manual-hold"
                  onClick={() => openHold(snapshot.holds[0].id)}>Open manual hold</button>
              </div>}
            </article>
          : <article className="conflict-console-card conflict-console-focus-card">
              <p className="conflict-console-empty-title">No coordination actions.</p>
              <p className="conflict-console-empty-sub">Actions record claims, holds and control requests handled in this console.</p>
            </article>)}
      </section>

      <aside className="conflict-console-rail" aria-label="Coordination rail" data-testid="console-rail">
        <section className="conflict-console-card conflict-console-rail-card" aria-labelledby="console-rail-holds">
          <div className="conflict-console-card-head">
            <h2 className="conflict-console-sec" id="console-rail-holds">Manual holds</h2>
            <span className="conflict-console-count-badge">{snapshot.holds.length}</span>
          </div>
          {snapshot.holds.length === 0
            ? <p className="conflict-console-empty">No manual holds.</p>
            : snapshot.holds.map(hold => {
              const reason = holdReasonLabel(hold.reason);
              const taskLine = hold.task_redacted
                ? "Task reference redacted (not visible to you)"
                : hold.task_id ? `Task ${hold.task_id}` : "No task reference";
              return <article key={hold.id} className="conflict-console-rail-item"
                data-testid="console-hold" data-action-id={hold.id}>
                <p className="conflict-console-rail-line"><strong>Held</strong> · {reason}</p>
                <p className="conflict-console-rail-sub">{taskLine}</p>
                {perspective !== "holds" && holdActions(hold, true)}
                <p className="conflict-console-meta">{hold.id} · {hold.action} · rev {hold.revision}</p>
              </article>;
            })}
        </section>

        <section className="conflict-console-card conflict-console-rail-card" aria-labelledby="console-rail-controls">
          <div className="conflict-console-card-head">
            <h2 className="conflict-console-sec" id="console-rail-controls">Control requests</h2>
            <span className="conflict-console-count-badge">{snapshot.controls.length}</span>
          </div>
          {snapshot.controls.length === 0
            ? <p className="conflict-console-empty">No control requests recorded.</p>
            : railControlPage.page.map(row =>
              <article key={row.control.id} className="conflict-console-rail-item"
                data-testid="console-control" data-control-id={row.control.id}
                data-state={row.control.state}>
                <p className="conflict-console-rail-line"><strong>{row.control.action}</strong> {"->"} {row.targetName}</p>
                <p className="conflict-console-rail-sub" data-testid="control-phase">{row.phase}</p>
                {row.reported && <p className="conflict-console-meta">{row.reported}</p>}
                {row.control.reason && <p className="conflict-console-rail-sub">Reason: {row.control.reason}</p>}
                {controlIsPending(row.control) && <p className="conflict-console-rail-sub">Pending; outcome is not yet known.</p>}
                <p className="conflict-console-meta">{row.control.id} · {row.control.state} · target run {row.control.target_run_id ?? "unknown"}</p>
              </article>)}
          {railControlPage.pages > 1 && <Pager page={safeControlsPage} pages={railControlPage.pages}
            onPage={setControlsPage} label="controls"/>}
        </section>

        <section className="conflict-console-card conflict-console-rail-card" aria-labelledby="console-rail-actions">
          <div className="conflict-console-card-head">
            <h2 className="conflict-console-sec" id="console-rail-actions">Recent coordination actions</h2>
            <span className="conflict-console-count-badge">{snapshot.actions.length}</span>
          </div>
          {snapshot.actions.length === 0
            ? <p className="conflict-console-empty">No coordination actions.</p>
            : railActionPage.page.map(row =>
              <article key={row.action.id} className="conflict-console-rail-item" data-testid="console-action">
                <p className="conflict-console-rail-line"><strong>{row.action.action}</strong> · {row.action.state}</p>
                <p className="conflict-console-rail-sub">{row.taskLine}</p>
                <p className="conflict-console-meta">action {row.action.id} · state {row.action.state}</p>
              </article>)}
          {railActionPage.pages > 1 && <Pager page={safeActionsPage} pages={railActionPage.pages}
            onPage={setActionsPage} label="actions"/>}
        </section>
      </aside>
    </div>}

    {intent && snapshot && <div className="conflict-console-dialog-backdrop">
      <div role="dialog" aria-modal="true" aria-label="Confirm control request"
        className="conflict-console-dialog" data-testid="control-dialog">
        <h2>Review control request</h2>
        <p>You are requesting <strong>{intent.action}</strong> for
          {" "}{nameOf(intent.run.agent_id)} (run {intent.run.id}).</p>
        <p className="muted">Submitting sends a control request through the canonical Nexus
          path. Queued means requested -- not delivered, acknowledged, or applied. There is no
          atomic reassignment; steering redirects the run to the selected queued task only
          after the target runtime confirms.</p>
        {intent.prepared && <p className="muted" data-testid="control-locked">
          Submitted. Reason and target are locked; a retry replays the exact same
          request (idempotency key {intent.prepared.idempotencyKey.slice(0, 8)}...).</p>}
        {intent.action === "steer" && <label className="conflict-console-field">Target task
          <select data-testid="steer-target" value={intent.steerTarget?.id ?? ""}
            disabled={Boolean(intent.prepared)}
            onChange={event => setIntent({...intent,
              steerTarget: snapshot.steer_targets.find(t => t.id === event.target.value) ?? null})}>
            <option value="">Select a queued task...</option>
            {snapshot.steer_targets.map(target =>
              <option key={target.id} value={target.id}>{target.title ?? target.id}</option>)}
          </select></label>}
        <label className="conflict-console-field">Reason (recorded on the control record)
          <textarea data-testid="control-reason" maxLength={4096}
            value={intent.prepared ? intent.prepared.payload.reason : intent.reason}
            disabled={Boolean(intent.prepared)}
            onChange={event => setIntent({...intent, reason: event.target.value})}/></label>
        <div className="conflict-console-controls">
          {intent.prepared
            ? <button type="button" data-testid="control-retry" disabled={sending}
                onClick={() => void retryIntent()}>
                {sending ? "Retrying..." : "Retry the same request"}</button>
            : <button type="button" data-testid="control-confirm" disabled={sending
                || !intent.reason.trim()
                || ((intent.action === "steer" || intent.action === "assign_task")
                    && !intent.steerTarget)}
                onClick={() => void confirmIntent()}>
                {sending ? "Sending..." : `Confirm ${intent.action} request`}</button>}
          <button type="button" data-testid="control-cancel" disabled={sending}
            onClick={() => setIntent(null)}>Cancel</button>
        </div>
      </div>
    </div>}

    {holdIntent && <div className="conflict-console-dialog-backdrop">
      <div role="dialog" aria-modal="true" aria-label="Confirm hold resolution"
        className="conflict-console-dialog" data-testid="hold-dialog">
        <h2>Review hold resolution</h2>
        <p><strong>{holdIntent.resolution}</strong> -- {holdIntent.resolution === "dismiss"
          ? "closes the hold without altering ownership."
          : "escalates for attention; ownership is unchanged."}</p>
        <p className="muted">Reassignment and dead-lettering of ambiguous executions stay with
          the canonical hold-resolution policy and are not offered here.</p>
        {holdIntent.prepared && <p className="muted" data-testid="hold-locked">
          Submitted. The reason is locked; a retry replays the exact same resolution.</p>}
        <label className="conflict-console-field">Reason
          <textarea data-testid="hold-reason" maxLength={4096}
            value={holdIntent.prepared ? holdIntent.prepared.payload.reason : holdIntent.reason}
            disabled={Boolean(holdIntent.prepared)}
            onChange={event => setHoldIntent({...holdIntent, reason: event.target.value})}/></label>
        <div className="conflict-console-controls">
          <button type="button" data-testid="hold-confirm"
            disabled={sending || (!holdIntent.prepared && !holdIntent.reason.trim())}
            onClick={() => void confirmHold()}>
            {holdIntent.prepared
              ? (sending ? "Retrying..." : "Retry the same resolution")
              : (sending ? "Sending..." : `Confirm ${holdIntent.resolution}`)}</button>
          <button type="button" data-testid="hold-cancel" disabled={sending}
            onClick={() => setHoldIntent(null)}>Cancel</button>
        </div>
      </div>
    </div>}
  </section>;
}

function Pager({page, pages, onPage, label}: {
  page: number; pages: number; onPage: (page: number) => void; label: string;
}) {
  return <nav className="conflict-console-pager" aria-label={`${label} pages`}
    data-testid={`pager-${label}`}>
    <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)}>Newer</button>
    <span>{page} / {pages}</span>
    <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)}>Older</button>
  </nav>;
}
